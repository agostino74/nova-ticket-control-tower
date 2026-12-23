import type Database from "better-sqlite3";
import type { Express } from "express";
import { z } from "zod";
import { extractSogeiId, type AzureDevOpsConfiguration, type DevOpsDataCheck, type Ticket } from "@nova/shared";
import { requireApplicationSession } from "../auth/operatorSession";
import { getOperationalConfiguration } from "../config/operational";
import { getTicket, listTickets } from "../tickets/repository";
import {
  AzureDevOpsError, getAzureDevOpsSeverity, inspectOmittedWorkItems, patchAzureDevOpsWorkItem, projectKey, readAzureDevOpsWorkItem,
} from "./azureDevOps";
import { isDevOpsWorkItemDetached } from "./detachedWorkItems";
import { matchesProject, readBatches } from "./recoverTcsLinks";

const systems = ["TCS", "SOGEI"] as const;
type SystemResult = DevOpsDataCheck["systems"][number];
const workItemTypeField = "System.WorkItemType";
const proposedSystemsSchema = z.array(z.object({
  system: z.enum(systems),
  workItemId: z.number().int().positive(),
  differences: z.array(z.object({
    field: z.enum(["severity", "workItemType"]),
    actual: z.string().nullable(),
    expected: z.string(),
  })).min(1).max(2),
})).min(1).max(2);

function compareData(ticket: Ticket, config: AzureDevOpsConfiguration, fields: Record<string, unknown>, workItemTypeOnly = false) {
  const differences: SystemResult["differences"] = [];
  const compare = (field: SystemResult["differences"][number]["field"], remoteField: string, expected: string) => {
    const value = fields[remoteField];
    const actual = typeof value === "string" ? value.trim() : null;
    if (actual?.toLowerCase() !== expected.toLowerCase()) differences.push({ field, actual, expected });
  };
  if (ticket.assignment_group.trim().replace(/\s+/g, " ").toUpperCase() === "NOVA MEV ADS") {
    compare("workItemType", workItemTypeField, "User Story");
  }
  if (!workItemTypeOnly) {
    try {
      compare("severity", config.fieldMappings.severity, getAzureDevOpsSeverity(ticket, config));
    } catch (error) {
      if (!(error instanceof AzureDevOpsError)) throw error;
      return { differences, error: error.message };
    }
  }
  return { differences };
}

export function registerDevOpsDataRoutes(app: Express, db: Database.Database, env: NodeJS.ProcessEnv, request: typeof fetch) {
  const session = requireApplicationSession(env);
  const linkedProject = db.prepare(`
    SELECT project_url FROM ticket_devops_links
    WHERE ticket_id = ? AND target_key = ? AND work_item_id = ? AND status = 'created'
  `).pluck();
  const readTargets = () => {
    const config = getOperationalConfiguration(db);
    return {
      TCS: { config: config.azureDevOps, token: env.AZURE_DEVOPS_PAT?.trim(), key: "primary" as const },
      SOGEI: { config: config.azureDevOpsSogei, token: env.AZURE_DEVOPS_SOGEI_PAT?.trim(), key: "sogei" as const },
    };
  };
  function references(ticket: Ticket, targets: ReturnType<typeof readTargets>) {
    return systems.flatMap((system) => {
      const { config, key } = targets[system];
      const value = system === "TCS" ? ticket.ado_id : ticket.sogei_work_item_id ?? extractSogeiId(ticket.contracts_ci);
      const workItemId = Number(value);
      if (!Number.isSafeInteger(workItemId) || workItemId <= 0
        || (config?.projectUrl && isDevOpsWorkItemDetached(db, ticket.id, key, config.projectUrl, workItemId))) return [];
      const storedProject = linkedProject.get(ticket.id, key, String(workItemId));
      const error = !config?.projectUrl || !targets[system].token ? "Progetto o credenziali DevOps da configurare."
        : typeof storedProject === "string" && projectKey(storedProject) !== projectKey(config.projectUrl)
          ? "Il work item è associato a un altro progetto DevOps." : undefined;
      return [{ system, workItemId, differences: [] as SystemResult["differences"], error }];
    });
  }
  const report = (ticket: Ticket, results: SystemResult[]): DevOpsDataCheck => ({
    ticketId: ticket.id, ticketNumber: ticket.number, priority: ticket.priority, assignmentGroup: ticket.assignment_group, systems: results,
  });
  const failureMessage = (error: unknown) =>
    error instanceof AzureDevOpsError ? error.message : "Operazione DevOps non riuscita.";

  async function checkTickets(mevOnly: boolean) {
      const targets = readTargets();
      const tickets = listTickets(db, {}).filter(({ source, assignment_group }) => source === "servicenow"
        && (!mevOnly || assignment_group.trim().replace(/\s+/g, " ").toUpperCase() === "NOVA MEV ADS"))
        .map((ticket) => ({ ticket, references: references(ticket, targets) }))
        .filter((entry) => entry.references.length);
      const remote = await Promise.all(systems.map(async (system) => {
        const { config, token } = targets[system];
        const ids = tickets.flatMap((entry) => entry.references
          .filter((ref) => ref.system === system && !ref.error).map((ref) => ref.workItemId));
        if (!ids.length || !config?.projectUrl || !token) return {};
        try {
          const fieldNames = [...new Set(["System.TeamProject", workItemTypeField, ...(mevOnly ? [] : [config.fieldMappings.severity])])];
          const fields = await readBatches(config.projectUrl, ids, fieldNames, token, request);
          const omitted = await inspectOmittedWorkItems(config.projectUrl, ids.filter((id) => !fields.has(id)), token, request, fieldNames);
          return { fields, omitted };
        } catch (error) {
          return { error: failureMessage(error) };
        }
      }));
      return tickets.flatMap(({ ticket, references }) => {
        const results = references.flatMap((ref): SystemResult[] => {
          if (ref.error) return [ref];
          const result = remote[systems.indexOf(ref.system)];
          const omitted = result.omitted?.get(ref.workItemId);
          if (omitted?.recycled) return [];
          const fields = result.fields?.get(ref.workItemId) ?? omitted?.fields;
          const config = targets[ref.system].config;
          return [fields && config && matchesProject(fields, config.projectUrl)
            ? { ...ref, ...compareData(ticket, config, fields, mevOnly) }
            : { ...ref, error: result.error ?? omitted?.reason ?? "Work item non verificabile nel progetto configurato." }];
        });
        return results.length ? [report(ticket, results)] : [];
      });
  }

  app.post("/api/devops/data/check", session, async (_req, res, next) => {
    try {
      return res.json(await checkTickets(false));
    } catch (error) {
      return next(error);
    }
  });

  app.post("/api/devops/mev/check", session, async (_req, res, next) => {
    try {
      return res.json(await checkTickets(true));
    } catch (error) {
      return next(error);
    }
  });

  app.post("/api/tickets/:id/devops/data/align", session, async (req, res, next) => {
    try {
      const proposed = proposedSystemsSchema.safeParse(req.body);
      if (!proposed.success || new Set(proposed.data.map(({ system }) => system)).size !== proposed.data.length) {
        return res.status(400).json({ error: "Selezione dei dati DevOps non valida." });
      }
      const ticket = getTicket(db, Number(req.params.id));
      if (!ticket || ticket.source !== "servicenow") return res.status(404).json({ error: "Ticket ServiceNow non trovato." });
      const targets = readTargets();
      const refs = references(ticket, targets);
      if (proposed.data.some(({ system, workItemId }) => !refs.some((ref) => ref.system === system && ref.workItemId === workItemId))) {
        return res.status(409).json({ error: "I collegamenti sono cambiati. Ripeti il controllo dei dati DevOps." });
      }
      const results = await Promise.all(proposed.data.map(async ({ system, workItemId, differences }): Promise<SystemResult> => {
        const ref = refs.find((ref) => ref.system === system)!;
        const { config, token } = targets[system];
        if (ref.error || !config || !token) return ref;
        let current: SystemResult["differences"] = [];
        try {
          const remote = await readAzureDevOpsWorkItem(config, workItemId, token, request);
          if (!matchesProject(remote.fields, config.projectUrl)) throw new AzureDevOpsError("Work item non verificabile nel progetto configurato.");
          const comparison = compareData(ticket, config, remote.fields);
          current = comparison.differences;
          if (!current.every((change) => differences.some((shown) =>
            shown.field === change.field && shown.expected === change.expected && shown.actual === change.actual))) {
            throw new AzureDevOpsError("I dati sono cambiati dopo il controllo. Verifica le nuove differenze.");
          }
          if (!current.length) return { ...ref, ...comparison };
          await patchAzureDevOpsWorkItem(config, workItemId, remote.rev, current.map(({ field, expected }) => ({
            op: "add",
            path: `/fields/${field === "severity" ? config.fieldMappings.severity : workItemTypeField}`,
            value: expected,
          })), token, request);
          const confirmed = await readAzureDevOpsWorkItem(config, workItemId, token, request);
          return { ...ref, ...compareData(ticket, config, confirmed.fields) };
        } catch (error) {
          return { ...ref, differences: current, error: failureMessage(error) };
        }
      }));
      return res.json(report(ticket, results));
    } catch (error) {
      return next(error);
    }
  });
}

import type { Express } from "express";
import type Database from "better-sqlite3";
import { extractSogeiId, serviceNowTagCode, splitServiceNowTags, type DevOpsTagCheck, type Ticket } from "@nova/shared";
import { requireApplicationSession } from "../auth/operatorSession";
import { getOperationalConfiguration } from "../config/operational";
import { getTicket, listTickets } from "../tickets/repository";
import {
  alignAzureDevOpsWorkItem, AzureDevOpsError, DEFAULT_WARRANTY_TAG, isWarrantyTag, parseTags, readAzureDevOpsFields, type DevOpsWarrantyTag,
} from "./azureDevOps";
import { matchesProject } from "./recoverTcsLinks";

type System = DevOpsTagCheck["systems"][number]["system"];

function getPair(ticket: Ticket) {
  const tcs = Number(ticket.ado_id);
  const sogei = Number(ticket.sogei_work_item_id ?? extractSogeiId(ticket.contracts_ci));
  if (ticket.source !== "servicenow" || !Number.isSafeInteger(tcs) || tcs <= 0
    || !Number.isSafeInteger(sogei) || sogei <= 0
    || ticket.sogei_detached_ids?.split(",").includes(String(sogei))) return null;
  const tags = splitServiceNowTags(ticket.tag).map(serviceNowTagCode);
  const isMev = ticket.assignment_group.trim().replace(/\s+/g, " ").toUpperCase() === "NOVA MEV ADS";
  const hasGar = tags.includes("GAR");
  const hasNoGar = tags.includes("NO_GAR");
  const warrantyTag: DevOpsWarrantyTag | null | undefined = isMev ? null : hasGar === hasNoGar ? undefined
    : hasGar ? "IN_GARANZIA" : "NON_IN_GARANZIA";
  return { ticket, TCS: tcs, SOGEI: sogei, warrantyTag };
}

type Pair = NonNullable<ReturnType<typeof getPair>>;

export function registerDevOpsTagRoutes(app: Express, db: Database.Database, env: NodeJS.ProcessEnv, request: typeof fetch) {
  function targets() {
    const config = getOperationalConfiguration(db);
    return {
      TCS: { config: config.azureDevOps, token: env.AZURE_DEVOPS_PAT?.trim() },
      SOGEI: { config: config.azureDevOpsSogei, token: env.AZURE_DEVOPS_SOGEI_PAT?.trim() },
    };
  }

  async function check(pairs: Pair[], projects: ReturnType<typeof targets>): Promise<DevOpsTagCheck[]> {
    const systems = ["TCS", "SOGEI"] as const;
    const controlMarker = db.prepare(`
      SELECT correlation_tag FROM ticket_devops_links
      WHERE ticket_id = ? AND target_key = ? AND work_item_id = ? AND status = 'created'
    `).pluck();
    const results = await Promise.all(systems.map(async (system) => {
      const { config, token } = projects[system];
      const ids = [...new Set(pairs.map((pair) => pair[system]))];
      const items = new Map<number, { tags?: Set<string>; error?: string }>();
      for (let offset = 0; offset < ids.length; offset += 200) {
        const batch = ids.slice(offset, offset + 200);
        try {
          if (!config?.projectUrl || !token) throw new AzureDevOpsError("Progetto o credenziali DevOps da configurare.");
          const fields = await readAzureDevOpsFields(config.projectUrl, batch, ["System.Tags", "System.TeamProject"], token, request);
          for (const id of batch) {
            const item = fields.get(id);
            if (!matchesProject(item, config.projectUrl)) {
              items.set(id, { error: "BUG non verificabile nel progetto configurato." });
            } else {
              try {
                items.set(id, { tags: new Set(parseTags(item?.["System.Tags"]).map((tag) => tag.toUpperCase())) });
              } catch {
                items.set(id, { error: "Formato dei tag DevOps non valido." });
              }
            }
          }
        } catch (error) {
          const message = error instanceof AzureDevOpsError ? error.message : "Lettura DevOps non riuscita.";
          for (const id of batch) items.set(id, { error: message });
        }
      }
      return items;
    }));

    return pairs.map((pair) => ({
      ticketId: pair.ticket.id,
      ticketNumber: pair.ticket.number,
      closed: pair.ticket.l2_monitoring_status === "closed",
      systems: systems.map((system, index) => {
        const other: System = system === "TCS" ? "SOGEI" : "TCS";
        const workItemId = String(pair[system]);
        const actual = results[index].get(pair[system]);
        const expected = new Map<string, string>();
        for (const tag of [...(projects[system].config?.tags ?? "").split(/[,\n]+/), pair.ticket.number, `${other}_${pair[other]}`]) {
          const trimmed = tag.trim();
          if (trimmed && !isWarrantyTag(trimmed)) expected.set(trimmed.toUpperCase(), trimmed);
        }
        const missing = actual?.tags
          ? [...expected].filter(([key]) => !actual.tags?.has(key)).map(([, tag]) => tag)
          : [];
        const warrantyTags = actual?.tags ? [...actual.tags].filter(isWarrantyTag) : [];
        if (actual?.tags && (pair.warrantyTag ? !actual.tags.has(pair.warrantyTag)
          : pair.warrantyTag === undefined && !warrantyTags.length)) {
          missing.push(pair.warrantyTag ?? DEFAULT_WARRANTY_TAG);
        }
        const incorrectWarrantyTag = pair.warrantyTag === null ? warrantyTags[0]
          : pair.warrantyTag ? warrantyTags.find((tag) => tag !== pair.warrantyTag) : undefined;
        const marker = controlMarker.get(pair.ticket.id, system === "TCS" ? "primary" : "sogei", workItemId);
        const controlTag = typeof marker === "string" && actual?.tags?.has(marker.toUpperCase()) ? marker : undefined;
        return { system, workItemId, missing, incorrectWarrantyTag, controlTag, error: actual?.error };
      }),
    }));
  }

  app.post("/api/devops/tags/check", requireApplicationSession(env), async (_req, res, next) => {
    try {
      const pairs = listTickets(db, {}).map(getPair).filter((pair) => pair !== null);
      return res.json(await check(pairs, targets()));
    } catch (error) {
      return next(error);
    }
  });

  app.get("/api/tickets/:id/devops/tags", requireApplicationSession(env), async (req, res, next) => {
    try {
      const ticket = getTicket(db, Number(req.params.id));
      const pair = ticket && getPair(ticket);
      if (!pair) return res.status(404).json({ error: "Coppia DevOps non disponibile." });
      const [result] = await check([pair], targets());
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  });

  app.post("/api/tickets/:id/devops/tags/align", requireApplicationSession(env), async (req, res, next) => {
    try {
      const ticket = getTicket(db, Number(req.params.id));
      const pair = ticket && getPair(ticket);
      if (!pair) return res.status(404).json({ error: "Coppia DevOps non disponibile." });
      if (ticket.l2_monitoring_status === "closed") return res.status(409).json({ error: "Il ticket è chiuso." });
      const projects = targets();
      const [result] = await check([pair], projects);
      if (result.systems.some(({ error }) => error)) {
        return res.status(409).json({ error: "Verifica entrambi i BUG prima di allineare i tag." });
      }
      for (const { system, workItemId, missing, incorrectWarrantyTag, controlTag } of result.systems) {
        const { config, token } = projects[system];
        if ((missing.length || controlTag || incorrectWarrantyTag) && config && token) {
          await alignAzureDevOpsWorkItem(config, workItemId, missing, token, request, {
            correlationTag: controlTag, warrantyTag: pair.warrantyTag ?? undefined, clearWarrantyTags: pair.warrantyTag === null,
          });
        }
      }
      const [updated] = await check([pair], projects);
      return res.json(updated);
    } catch (error) {
      if (error instanceof AzureDevOpsError) return res.status(502).json({ error: error.message });
      return next(error);
    }
  });
}

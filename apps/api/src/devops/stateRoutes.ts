import type Database from "better-sqlite3";
import type { Express } from "express";
import type { DevOpsStateSyncIssue } from "@nova/shared";
import { getOperationalConfiguration } from "../config/operational";
import { requireApplicationSession } from "../auth/operatorSession";
import { AzureDevOpsError, inspectOmittedWorkItems, projectKey, readAzureDevOpsStates } from "./azureDevOps";
import { recoverTcsLinks } from "./recoverTcsLinks";
import { refreshSogeiCiStates } from "./sogeiCiStates";
import { detachDevOpsWorkItem } from "./detachedWorkItems";

interface WorkItemLink {
  ticket_id: number;
  number: string;
  work_item_id: string;
  work_item_url: string;
}

export function registerDevOpsStateRoute(app: Express, db: Database.Database, env: NodeJS.ProcessEnv, request: typeof fetch, system: "tcs" | "sogei") {
  const isTcs = system === "tcs";
  const target = isTcs ? "primary" : "sogei";
  const label = isTcs ? "TCS" : "SOGEI";
  const tokenName = isTcs ? "AZURE_DEVOPS_PAT" : "AZURE_DEVOPS_SOGEI_PAT";
  let running = false;
  const refreshPath = `/api/devops/${system}/states/refresh`;
  app.post(isTcs ? [refreshPath, "/api/tickets/:ticketId/devops/tcs/state/refresh"] : refreshPath,
    requireApplicationSession(env), async (req, res, next) => {
    const ticketId = req.params.ticketId === undefined ? null : Number(req.params.ticketId);
    if (ticketId !== null && (!Number.isSafeInteger(ticketId) || ticketId <= 0)) {
      return res.status(400).json({ error: "ID ticket non valido." });
    }
    if (ticketId === null && running) return res.status(409).json({ error: `Aggiornamento degli stati ${label} già in corso.` });
    if (ticketId === null) running = true;
    try {
      const config = getOperationalConfiguration(db);
      const projectUrl = (isTcs ? config.azureDevOps : config.azureDevOpsSogei)?.projectUrl;
      const token = env[tokenName]?.trim();
      const links = db.prepare(`
        SELECT link.ticket_id, tickets.number, link.work_item_id, link.work_item_url
        FROM ticket_devops_links link JOIN tickets ON tickets.id = link.ticket_id
        WHERE link.target_key = @target AND link.status = 'created' AND link.work_item_url IS NOT NULL
          AND link.work_item_id IS NOT NULL AND tickets.source != 'superseded'
          AND (link.ticket_id = @ticketId OR (@ticketId IS NULL AND tickets.l2_monitoring_status != 'closed'))
      `).all({ target, ticketId }) as WorkItemLink[];
      let updated = 0;
      let failure: string | null = null;
      let failed = 0;
      const issues: DevOpsStateSyncIssue[] = [];
      const removed: DevOpsStateSyncIssue[] = [];
      const result = () => ({
        updated, failed, failure, ...(issues.length ? { issues } : {}), ...(removed.length ? { removed } : {}),
      });
      if (isTcs && ticketId === null) {
        try {
          updated = await recoverTcsLinks(db, config, env, request);
        } catch (error) {
          failure = error instanceof AzureDevOpsError ? error.message : "Impossibile recuperare gli ID TCS dai tag SOGEI.";
        }
      } else if (!isTcs) {
        try {
          const sogei = await refreshSogeiCiStates(db, projectUrl, token, request);
          ({ updated, failed, failure } = sogei);
          issues.push(...(sogei.issues ?? []));
          removed.push(...(sogei.removed ?? []));
        } catch (error) {
          failure = error instanceof AzureDevOpsError ? error.message : "Impossibile leggere gli stati SOGEI da Contratti CI.";
        }
      }
      if (!links.length) return res.json(result());
      if (!projectUrl || !token) {
        return res.status(400).json({ error: `Configura il progetto ${label} nelle Impostazioni e il PAT ${tokenName} sul backend.` });
      }
      const currentProject = projectKey(projectUrl);
      const byId = new Map<number, WorkItemLink[]>();
      for (const link of links) {
        const path = link.work_item_url.match(/^(https:\/\/[^?#]+)\/_workitems\/edit\/(\d+)\/?$/i);
        const id = Number(link.work_item_id);
        if (!path || path[2] !== link.work_item_id || !Number.isSafeInteger(id) || id <= 0) continue;
        try {
          if (projectKey(path[1]) !== currentProject) continue;
        } catch {
          continue;
        }
        const matchingLinks = byId.get(id);
        if (matchingLinks) matchingLinks.push(link);
        else byId.set(id, [link]);
      }

      const update = db.prepare(`
        UPDATE ticket_devops_links SET work_item_state = ?, state_synced_at = ?, state_sync_failed = 0, state_sync_project_url = ?
        WHERE ticket_id = ? AND target_key = ? AND status = 'created' AND work_item_id = ? AND work_item_url = ?
      `);
      const markFailed = db.prepare(`
        UPDATE ticket_devops_links SET state_sync_failed = 1
        WHERE ticket_id = ? AND target_key = ? AND status = 'created' AND work_item_id = ? AND work_item_url = ?
      `);
      const save = db.transaction((ids: number[], states: Map<number, string>, reasons: Map<number, string>,
        missing: Set<number>, batchReason?: string) => {
        const checkedAt = new Date().toISOString();
        for (const id of ids) {
          const state = states.get(id);
          for (const link of byId.get(id) ?? []) {
            const key = [link.ticket_id, target, link.work_item_id, link.work_item_url];
            if (state) updated += update.run(state, checkedAt, projectUrl, ...key).changes;
            else if (ticketId === null && missing.has(id)) {
              const reason = reasons.get(id) ?? "HTTP 404.";
              if (detachDevOpsWorkItem(db, link.ticket_id, target, projectUrl, link.work_item_id, { workItemUrl: link.work_item_url }, reason)) {
                removed.push({ ticketNumber: link.number, workItemId: link.work_item_id, reason });
              }
            }
            else if (markFailed.run(...key).changes) {
              failed += 1;
              issues.push({
                ticketNumber: link.number, workItemId: link.work_item_id,
                reason: batchReason ?? reasons.get(id) ?? "Azure DevOps non ha restituito il campo Stato.",
              });
            }
          }
        }
      });
      const ids = [...byId.keys()];
      for (let offset = 0; offset < ids.length; offset += 200) {
        const batch = ids.slice(offset, offset + 200);
        let states: Map<number, string>;
        try {
          states = ticketId === null ? await readAzureDevOpsStates(projectUrl, batch, token, request) : new Map();
        } catch (error) {
          const reason = error instanceof AzureDevOpsError ? error.message : "Impossibile leggere gli stati da Azure DevOps.";
          failure = failure ? `${failure} ${reason}` : reason;
          save(ids.slice(offset), new Map(), new Map(), new Set(), reason);
          break;
        }
        const reasons = new Map<number, string>();
        const missing = new Set<number>();
        const checks = await inspectOmittedWorkItems(projectUrl, batch.filter((id) => !states.has(id)), token, request);
        for (const [id, check] of checks) {
          const state = check.fields?.["System.State"];
          if (check.missing) missing.add(id);
          if (typeof state === "string" && state.trim()) states.set(id, state.trim());
          else if (check.reason) reasons.set(id, check.reason);
        }
        save(batch, states, reasons, missing);
      }
      return res.json(result());
    } catch (error) {
      return next(error);
    } finally {
      if (ticketId === null) running = false;
    }
  });
}

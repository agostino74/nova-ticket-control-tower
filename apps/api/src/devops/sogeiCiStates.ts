import type Database from "better-sqlite3";
import { extractSogeiId, type DevOpsStateSyncResult } from "@nova/shared";
import { AzureDevOpsError, inspectOmittedWorkItems } from "./azureDevOps";
import { matchesProject, readBatches } from "./recoverTcsLinks";
import { detachDevOpsWorkItem, isDevOpsWorkItemDetached } from "./detachedWorkItems";

export async function refreshSogeiCiStates(
  db: Database.Database, projectUrl: string | undefined, token: string | undefined, request: typeof fetch,
): Promise<DevOpsStateSyncResult> {
  const rows = db.prepare(`
    SELECT tickets.id, tickets.number, tickets.contracts_ci FROM tickets
    WHERE tickets.source = 'servicenow' AND tickets.l2_monitoring_status != 'closed'
      AND TRIM(tickets.contracts_ci) != ''
      AND NOT EXISTS (SELECT 1 FROM ticket_devops_links link WHERE link.ticket_id = tickets.id
        AND link.target_key = 'sogei' AND link.status = 'created')
  `).all() as Array<{ id: number; number: string; contracts_ci: string }>;
  const candidates = rows.flatMap((row) => {
    const workItemId = Number(extractSogeiId(row.contracts_ci));
    return Number.isSafeInteger(workItemId) && workItemId > 0
      && (!projectUrl || !isDevOpsWorkItemDetached(db, row.id, "sogei", projectUrl, workItemId))
      ? [{ ...row, workItemId }] : [];
  });
  if (!candidates.length) return { updated: 0, failed: 0, failure: null };
  if (!projectUrl || !token) throw new AzureDevOpsError("Configura il progetto SOGEI e AZURE_DEVOPS_SOGEI_PAT per leggere gli ID in Contratti CI.");

  let items = new Map<number, Record<string, unknown>>();
  let failure: string | null = null;
  try {
    items = await readBatches(projectUrl, candidates.map(({ workItemId }) => workItemId),
      ["System.State", "System.TeamProject"], token, request);
  } catch (error) {
    failure = error instanceof AzureDevOpsError ? error.message : "Impossibile leggere gli stati SOGEI da Contratti CI.";
  }
  const missingIds = failure ? [] : candidates.map(({ workItemId }) => workItemId).filter((id) => !items.has(id));
  const checks = await inspectOmittedWorkItems(projectUrl, missingIds, token, request);
  for (const [id, check] of checks) {
    if (check.fields) items.set(id, check.fields);
  }
  const save = db.prepare(`
    INSERT INTO ticket_sogei_ci_states (ticket_id, contracts_ci, project_url, work_item_state, synced_at, sync_failed)
    SELECT id, @ci, @project, @state, @syncedAt, @failed FROM tickets
    WHERE id = @id AND source = 'servicenow' AND l2_monitoring_status != 'closed' AND contracts_ci = @ci
    ON CONFLICT(ticket_id) DO UPDATE SET
      contracts_ci = excluded.contracts_ci, project_url = excluded.project_url,
      work_item_state = CASE WHEN excluded.sync_failed = 1 AND excluded.contracts_ci = ticket_sogei_ci_states.contracts_ci
        AND excluded.project_url = ticket_sogei_ci_states.project_url THEN ticket_sogei_ci_states.work_item_state ELSE excluded.work_item_state END,
      synced_at = CASE WHEN excluded.sync_failed = 1 AND excluded.contracts_ci = ticket_sogei_ci_states.contracts_ci
        AND excluded.project_url = ticket_sogei_ci_states.project_url THEN ticket_sogei_ci_states.synced_at ELSE excluded.synced_at END,
      sync_failed = excluded.sync_failed
  `);
  return db.transaction(() => {
    const now = new Date().toISOString();
    let updated = 0;
    let failed = 0;
    const issues: NonNullable<DevOpsStateSyncResult["issues"]> = [];
    const removed: NonNullable<DevOpsStateSyncResult["removed"]> = [];
    for (const { id, number, contracts_ci, workItemId } of candidates) {
      const check = checks.get(workItemId);
      if (check?.missing) {
        const reason = check.reason ?? "HTTP 404.";
        if (detachDevOpsWorkItem(db, id, "sogei", projectUrl, String(workItemId), { contractsCi: contracts_ci }, reason)) {
          removed.push({ ticketNumber: number, workItemId: String(workItemId), reason });
        }
        continue;
      }
      const fields = items.get(workItemId);
      const value = fields?.["System.State"];
      const correctProject = matchesProject(fields, projectUrl);
      const state = correctProject && typeof value === "string" ? value.trim() || null : null;
      const result = save.run({
        id, ci: contracts_ci, project: projectUrl, state, syncedAt: state ? now : null, failed: state ? 0 : 1,
      });
      if (state) updated += result.changes;
      else if (result.changes) {
        failed += 1;
        const reason = failure ?? checks.get(workItemId)?.reason ?? (fields && !correctProject
          ? "Il BUG non appartiene al progetto SOGEI configurato oppure il progetto non è leggibile."
          : "Azure DevOps non ha restituito il campo Stato.");
        issues.push({ ticketNumber: number, workItemId: String(workItemId), reason });
      }
    }
    return { updated, failed, failure, ...(issues.length ? { issues } : {}), ...(removed.length ? { removed } : {}) };
  })();
}

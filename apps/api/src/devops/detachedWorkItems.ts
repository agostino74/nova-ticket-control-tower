import type Database from "better-sqlite3";
import { projectKey } from "./azureDevOps";

type LinkTarget = "primary" | "sogei";
type ExistingReference = { workItemUrl: string } | { contractsCi: string };

export function detachDevOpsWorkItem(
  db: Database.Database, ticketId: number, target: LinkTarget, projectUrl: string, workItemId: string,
  reference: ExistingReference, reason: string,
): boolean {
  return db.transaction(() => {
    if ("workItemUrl" in reference) {
      const deleted = db.prepare(`
        DELETE FROM ticket_devops_links
        WHERE ticket_id = ? AND target_key = ? AND status = 'created' AND work_item_id = ? AND work_item_url = ?
      `).run(ticketId, target, workItemId, reference.workItemUrl);
      if (!deleted.changes) return false;
    } else {
      const current = db.prepare(`
        SELECT 1 FROM tickets WHERE id = ? AND contracts_ci = ? AND NOT EXISTS (
          SELECT 1 FROM ticket_devops_links WHERE ticket_id = tickets.id AND target_key = 'sogei' AND status = 'created'
        )
      `).get(ticketId, reference.contractsCi);
      if (!current) return false;
    }

    if (target === "primary") {
      db.prepare("UPDATE tickets SET ado_id = NULL WHERE id = ? AND ado_id = ?").run(ticketId, workItemId);
      db.prepare("UPDATE ticket_devops_links SET relink_required = 1 WHERE ticket_id = ? AND target_key = 'sogei'")
        .run(ticketId);
    } else {
      db.prepare("DELETE FROM ticket_sogei_ci_states WHERE ticket_id = ? AND project_url = ?").run(ticketId, projectUrl);
    }
    const tombstone = db.prepare(`
      INSERT OR IGNORE INTO ticket_devops_detached (ticket_id, target_key, project_key, work_item_id) VALUES (?, ?, ?, ?)
    `).run(ticketId, target, projectKey(projectUrl), workItemId);
    if (!tombstone.changes) return false;
    const label = target === "primary" ? "TCS" : "SOGEI";
    db.prepare(`
      INSERT INTO ticket_events (ticket_id, event_type, description, actor, created_at)
      VALUES (?, 'devops_link_removed', ?, 'NOVA', ?)
    `).run(ticketId, `Collegamento ${label} ${workItemId} rimosso da NOVA. ${reason}`, new Date().toISOString());
    return true;
  })();
}

export function isDevOpsWorkItemDetached(
  db: Database.Database, ticketId: number, target: LinkTarget, projectUrl: string, workItemId: number,
): boolean {
  return Boolean(db.prepare(`
    SELECT 1 FROM ticket_devops_detached WHERE ticket_id = ? AND target_key = ? AND project_key = ? AND work_item_id = ?
  `).get(ticketId, target, projectKey(projectUrl), String(workItemId)));
}

import type Database from "better-sqlite3";
import { extractSogeiId, type OperationalConfiguration } from "@nova/shared";
import { AzureDevOpsError, browserWorkItemUrl, projectKey, readAzureDevOpsFields } from "./azureDevOps";
import { isDevOpsWorkItemDetached } from "./detachedWorkItems";

interface RecoveryTicket {
  id: number;
  ado_id: string | null;
  contracts_ci: string;
  sogei_id: string | null;
  sogei_url: string | null;
  tcs_project_url: string | null;
}

export function matchesProject(fields: Record<string, unknown> | undefined, projectUrl: string): boolean {
  const projectName = decodeURIComponent(new URL(projectUrl).pathname.replace(/\/+$/, "").split("/").at(-1) ?? "");
  const actual = fields?.["System.TeamProject"];
  return typeof actual === "string" && actual.trim().toLowerCase() === projectName.toLowerCase();
}

export async function readBatches(projectUrl: string, ids: number[], fields: string[], token: string, request: typeof fetch) {
  const uniqueIds = [...new Set(ids)];
  const items = new Map<number, Record<string, unknown>>();
  for (let offset = 0; offset < uniqueIds.length; offset += 200) {
    for (const [id, item] of await readAzureDevOpsFields(projectUrl, uniqueIds.slice(offset, offset + 200), fields, token, request)) {
      items.set(id, item);
    }
  }
  return items;
}

export async function recoverTcsLinks(db: Database.Database, config: OperationalConfiguration, env: NodeJS.ProcessEnv, request: typeof fetch) {
  const tickets = db.prepare(`
    SELECT tickets.id, tickets.ado_id, tickets.contracts_ci, sogei.work_item_id AS sogei_id, sogei.work_item_url AS sogei_url,
      tcs.project_url AS tcs_project_url
    FROM tickets
    LEFT JOIN ticket_devops_links sogei ON sogei.ticket_id = tickets.id AND sogei.target_key = 'sogei'
      AND sogei.status = 'created' AND sogei.linked_at IS NOT NULL
    LEFT JOIN ticket_devops_links tcs ON tcs.ticket_id = tickets.id AND tcs.target_key = 'primary'
    WHERE tickets.source = 'servicenow' AND tickets.l2_monitoring_status != 'closed'
      AND (tcs.ticket_id IS NULL OR (tcs.status IN ('unknown', 'failed') AND tcs.work_item_id IS NULL))
  `).all() as RecoveryTicket[];
  const sogeiProject = config.azureDevOpsSogei?.projectUrl;
  const tcsProject = config.azureDevOps.projectUrl;
  const sogeiToken = env.AZURE_DEVOPS_SOGEI_PAT?.trim();
  const tcsToken = env.AZURE_DEVOPS_PAT?.trim();
  const candidates = tickets.flatMap((ticket) => {
    const sogeiId = Number(ticket.sogei_id ?? extractSogeiId(ticket.contracts_ci));
    if (!Number.isSafeInteger(sogeiId) || sogeiId <= 0) return [];
    if (sogeiProject && isDevOpsWorkItemDetached(db, ticket.id, "sogei", sogeiProject, sogeiId)) return [];
    try {
      if (ticket.tcs_project_url && tcsProject && projectKey(ticket.tcs_project_url) !== projectKey(tcsProject)) return [];
      if (ticket.sogei_url && sogeiProject) {
        const storedProject = ticket.sogei_url.replace(/\/_workitems\/edit\/\d+\/?$/i, "");
        if (projectKey(storedProject) !== projectKey(sogeiProject)) return [];
      }
    } catch {
      return [];
    }
    return [{ ticket, sogeiId }];
  });
  if (!candidates.length) return 0;
  if (!sogeiProject || !tcsProject || !sogeiToken || !tcsToken) {
    throw new AzureDevOpsError("Per recuperare gli ID TCS dai tag servono entrambi i progetti DevOps e i relativi PAT.");
  }

  const sogeiItems = await readBatches(sogeiProject, candidates.map(({ sogeiId }) => sogeiId),
    ["System.Tags", "System.TeamProject"], sogeiToken, request);
  const links = candidates.flatMap(({ ticket, sogeiId }) => {
    const fields = sogeiItems.get(sogeiId);
    const tags = fields?.["System.Tags"];
    if (!matchesProject(fields, sogeiProject) || typeof tags !== "string") return [];
    const ids = new Set(tags.split(";").flatMap((tag) => {
      const match = /^TCS_(\d+)$/i.exec(tag.trim());
      const id = Number(match?.[1]);
      return Number.isSafeInteger(id) && id > 0 && !isDevOpsWorkItemDetached(db, ticket.id, "primary", tcsProject, id) ? [id] : [];
    }));
    const [tcsId] = ids;
    if (ids.size !== 1 || (ticket.ado_id?.trim() && Number(ticket.ado_id) !== tcsId)) return [];
    return [{ ticket, tcsId }];
  });
  const tcsItems = await readBatches(tcsProject, links.map(({ tcsId }) => tcsId),
    ["System.State", "System.TeamProject"], tcsToken, request);

  const insert = db.prepare(`
    INSERT INTO ticket_devops_links
      (ticket_id, target_key, status, work_item_id, work_item_url, project_url, created_at, updated_at,
        work_item_state, state_synced_at, state_sync_project_url)
    SELECT id, 'primary', 'created', @workItemId, @workItemUrl, @project, @now, @now, @state, @now, @project
    FROM tickets
    WHERE id = @ticketId AND source = 'servicenow' AND l2_monitoring_status != 'closed'
      AND ado_id IS @originalId AND contracts_ci = @contractsCi
      AND NOT EXISTS (SELECT 1 FROM ticket_devops_detached removed
        WHERE removed.ticket_id = tickets.id AND removed.target_key = 'primary'
          AND removed.project_key = @projectKey AND removed.work_item_id = @workItemId)
    ON CONFLICT(ticket_id, target_key) DO UPDATE SET
      status = 'created', work_item_id = excluded.work_item_id, work_item_url = excluded.work_item_url,
      project_url = excluded.project_url, updated_at = excluded.updated_at, error_message = NULL,
      work_item_state = excluded.work_item_state, state_synced_at = excluded.state_synced_at,
      state_sync_project_url = excluded.state_sync_project_url, state_sync_failed = 0
    WHERE ticket_devops_links.status IN ('unknown', 'failed') AND ticket_devops_links.work_item_id IS NULL
      AND ticket_devops_links.project_url IS @originalProject
  `);
  const updateId = db.prepare("UPDATE tickets SET ado_id = ? WHERE id = ?");
  return db.transaction(() => {
    let recovered = 0;
    const now = new Date().toISOString();
    for (const { ticket, tcsId } of links) {
      const fields = tcsItems.get(tcsId);
      const state = fields?.["System.State"];
      if (!matchesProject(fields, tcsProject) || typeof state !== "string" || !state.trim()) continue;
      const workItemId = String(tcsId);
      const result = insert.run({
        ticketId: ticket.id, workItemId, workItemUrl: browserWorkItemUrl(tcsProject, tcsId),
        originalId: ticket.ado_id, originalProject: ticket.tcs_project_url,
        contractsCi: ticket.contracts_ci, project: tcsProject, projectKey: projectKey(tcsProject), now, state: state.trim(),
      });
      if (result.changes) {
        updateId.run(workItemId, ticket.id);
        recovered += 1;
      }
    }
    return recovered;
  })();
}

import type Database from "better-sqlite3";
import type {
  MonitoredTicket,
  OperationalConfiguration,
  ClosedTicketHistoryEntry,
  Ticket,
  TicketEvent,
  Verification,
  VerificationOutcome,
} from "@nova/shared";
import { monitorTicket } from "./monitoring";
import { getOperationalConfiguration } from "../config/operational";
import { projectKey } from "../devops/azureDevOps";
import { DEFAULT_SERVICE_SLA, TICKET_SEARCH_FIELDS } from "@nova/shared";
import { calculateServiceSla, isServiceNowReopening, readServiceSlaHistory } from "./serviceSla";

export interface TicketFilters {
  serviceNowStatus?: string;
  l2MonitoringStatus?: string;
  search?: string;
  priority?: string;
}

const linkedSogei = `
  LEFT JOIN ticket_devops_links AS sogei
    ON sogei.ticket_id = tickets.id AND sogei.target_key = 'sogei' AND sogei.linked_at IS NOT NULL
  LEFT JOIN ticket_sogei_ci_states AS sogei_ci ON sogei.ticket_id IS NULL
    AND sogei_ci.ticket_id = tickets.id AND sogei_ci.contracts_ci = tickets.contracts_ci
    AND sogei_ci.project_url = @sogeiProjectUrl
`;
const linkedTcsState = `
  LEFT JOIN ticket_devops_links AS tcs ON tcs.ticket_id = tickets.id
    AND tcs.target_key = 'primary' AND tcs.status = 'created' AND tcs.state_sync_project_url = @tcsProjectUrl
`;
const tcsStateColumns = `
  COALESCE(sogei.relink_required, (
    SELECT 1 FROM ticket_devops_links
    WHERE ticket_id = tickets.id AND target_key = 'sogei' AND status = 'created'
      AND linked_at IS NULL AND (relink_required = 1 OR correlation_tag IS NOT NULL)
  )) AS devops_pair_requires_relink,
  (SELECT group_concat(work_item_id) FROM ticket_devops_detached
    WHERE ticket_id = tickets.id AND target_key = 'sogei' AND project_key = @sogeiProjectKey) AS sogei_detached_ids,
  tcs.work_item_state AS tcs_state, tcs.state_synced_at AS tcs_state_synced_at, tcs.state_sync_failed AS tcs_state_sync_failed,
  COALESCE(CASE WHEN sogei.state_sync_project_url = @sogeiProjectUrl THEN sogei.work_item_state END, sogei_ci.work_item_state) AS sogei_state,
  COALESCE(CASE WHEN sogei.state_sync_project_url = @sogeiProjectUrl THEN sogei.state_synced_at END, sogei_ci.synced_at) AS sogei_state_synced_at,
  COALESCE(CASE WHEN sogei.state_sync_project_url = @sogeiProjectUrl THEN sogei.state_sync_failed END, sogei_ci.sync_failed) AS sogei_state_sync_failed
`;

export function listClosedTicketHistory(db: Database.Database): ClosedTicketHistoryEntry[] {
  const rows = db.prepare(`
    SELECT tickets.id, tickets.source, tickets.sys_id, tickets.number, tickets.title, tickets.description, tickets.nova_module,
      tickets.category, tickets.subcategory, tickets.severity, tickets.l2_assignee, tickets.opened_at,
      tickets.servicenow_updated_at, tickets.contracts_ci, sogei.work_item_id AS sogei_work_item_id,
      closure.created_at AS closed_at, tickets.servicenow_status, tickets.l2_monitoring_status,
      tickets.l3_group, tickets.ado_id, verification.verified_at AS latest_verification_at,
      verification.outcome AS latest_verification_outcome, verification.notes AS latest_verification_notes
    FROM tickets
    LEFT JOIN ticket_devops_links AS sogei
      ON sogei.ticket_id = tickets.id AND sogei.target_key = 'sogei' AND sogei.linked_at IS NOT NULL
    LEFT JOIN ticket_events AS closure
      ON closure.id = (
        SELECT id FROM ticket_events
        WHERE ticket_id = tickets.id
          AND event_type IN ('transition', 'imported_closed')
          AND to_l2_monitoring_status = 'closed'
        ORDER BY created_at DESC, id DESC LIMIT 1
      )
    LEFT JOIN verifications AS verification
      ON verification.id = (
        SELECT id FROM verifications
        WHERE ticket_id = tickets.id ORDER BY verified_at DESC, id DESC LIMIT 1
      )
    WHERE tickets.l2_monitoring_status = 'closed' AND tickets.source != 'superseded'
    ORDER BY closure.created_at DESC, tickets.opened_at DESC, tickets.id DESC
  `).all() as Array<ClosedTicketHistoryEntry & Pick<Ticket, "source" | "sys_id">>;
  const changes = rows.some(({ source }) => source === "servicenow") ? readServiceSlaHistory(db) : undefined;
  return rows.map(({ source, sys_id, ...ticket }) => source === "servicenow"
    ? { ...ticket, reopenings: changes?.get(sys_id)?.filter(isServiceNowReopening).length ?? 0 }
    : ticket);
}

export function listTickets(
  db: Database.Database,
  filters: TicketFilters,
  now = Date.now(),
  config: OperationalConfiguration = getOperationalConfiguration(db),
): MonitoredTicket[] {
  const clauses: string[] = ["source != 'superseded'"];
  const params: Record<string, string> = {
    tcsProjectUrl: config.azureDevOps.projectUrl, sogeiProjectUrl: config.azureDevOpsSogei?.projectUrl ?? "",
    sogeiProjectKey: config.azureDevOpsSogei?.projectUrl ? projectKey(config.azureDevOpsSogei.projectUrl) : "",
  };
  if (filters.serviceNowStatus) {
    clauses.push("servicenow_status = @serviceNowStatus");
    params.serviceNowStatus = filters.serviceNowStatus;
  }
  if (filters.l2MonitoringStatus) {
    clauses.push("l2_monitoring_status = @l2MonitoringStatus");
    params.l2MonitoringStatus = filters.l2MonitoringStatus;
  }
  if (filters.priority) {
    clauses.push("priority = @priority");
    params.priority = filters.priority;
  }
  if (filters.search) {
    const columns = TICKET_SEARCH_FIELDS.map((field) =>
      field === "sogei_work_item_id" ? "sogei.work_item_id" : `tickets.${field}`);
    clauses.push(`(${columns.map((column) => `${column} LIKE @search`).join(" OR ")})`);
    params.search = `%${filters.search}%`;
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db.prepare(`
    SELECT tickets.*, sogei.work_item_id AS sogei_work_item_id, sogei.work_item_url AS sogei_work_item_url,
      ${tcsStateColumns},
      (SELECT outcome FROM verifications WHERE ticket_id = tickets.id ORDER BY verified_at DESC, id DESC LIMIT 1)
        AS latest_verification_outcome
    FROM tickets ${linkedSogei} ${linkedTcsState} ${where}
    ORDER BY status_since ASC, opened_at DESC
  `).all(params) as Array<Ticket & { latest_verification_outcome: VerificationOutcome | null }>;
  const history = rows.some(({ source }) => source === "servicenow") ? readServiceSlaHistory(db) : undefined;
  return rows.map(({ latest_verification_outcome, ...ticket }) => ({
    ...monitorTicket(ticket, now, latest_verification_outcome, config),
    service_sla: ticket.source === "servicenow"
      ? calculateServiceSla(ticket, history?.get(ticket.sys_id), config.serviceSla ?? DEFAULT_SERVICE_SLA, now) : undefined,
  }));
}

const importedEventTypes = "('imported', 'imported_closed', 'imported_reopened')";

function readActionEventValues(event: {
  description: string; structured_id: number | null; old_value: string | null; new_value: string | null;
}) {
  if (event.structured_id !== null) return { oldValue: event.old_value, newValue: event.new_value };
  const parsed = event.description.match(/^[^:]+: "([\s\S]*)" → "([\s\S]*)"$/);
  if (!parsed) return null;
  const [, oldValue, newValue] = parsed.map((value) => value === "non impostato" ? null : value);
  return { oldValue, newValue };
}

export function removeTicketEventsFromTimeline(db: Database.Database, ticketId: number, eventIds: number[]): boolean {
  return db.transaction(() => {
    const ticket = db.prepare(`
      SELECT next_action, next_action_owner, next_action_category FROM tickets WHERE id = ? AND source != 'superseded'
    `).get(ticketId) as Pick<Ticket, "next_action" | "next_action_owner" | "next_action_category"> | undefined;
    if (!ticket) return false;
    const eligible = db.prepare(`
    SELECT event.id FROM ticket_events AS event
    WHERE event.id = ? AND event.ticket_id = ?
      AND event.event_type NOT IN ${importedEventTypes}
    `);
    if (eventIds.some((id) => !eligible.get(id, ticketId))) return false;
    const pending = new Set(eventIds);
    const relatedCategory = db.prepare(`
      SELECT event_id FROM ticket_event_action_values WHERE related_action_id = ?
    `);
    for (const id of eventIds) {
      const related = relatedCategory.get(id) as { event_id: number } | undefined;
      if (related) pending.add(related.event_id);
    }
    const readHistory = db.prepare(`
      SELECT event.id, event.description, removal.event_id AS removed_id, values_record.event_id AS structured_id,
        values_record.old_value, values_record.new_value
      FROM ticket_events AS event
      LEFT JOIN ticket_event_timeline_removals AS removal ON removal.event_id = event.id
      LEFT JOIN ticket_event_action_values AS values_record ON values_record.event_id = event.id
      WHERE event.ticket_id = ? AND event.event_type = ?
      ORDER BY event.id DESC
    `);
    for (const field of ["next_action", "next_action_owner", "next_action_category"] as const) {
      const history = readHistory.all(ticketId, field) as Array<Parameters<typeof readActionEventValues>[0]
        & { id: number; removed_id: number | null }>;
      const currentValue = ticket[field] || null;
      const latest = history.find((event) => event.removed_id === null);
      // Older versions hid timeline entries without restoring the stored field.
      const lastRecorded = history[0];
      const matchesRemoval = [latest, lastRecorded].some((event) =>
        event && pending.has(event.id) && readActionEventValues(event)?.newValue === currentValue);
      if (!matchesRemoval) continue;
      const retained = history.find((event) => event.removed_id === null && !pending.has(event.id));
      const baseline = history.at(-1);
      const restored = retained ? readActionEventValues(retained)?.newValue
        : baseline && readActionEventValues(baseline)?.oldValue;
      if (restored !== undefined) {
        const value = field === "next_action_category" && restored === "release" ? null : restored;
        db.prepare(`UPDATE tickets SET ${field} = ? WHERE id = ?`).run(value, ticketId);
      }
    }

    const now = new Date().toISOString();
    const remove = db.prepare(`
      INSERT INTO ticket_event_timeline_removals (event_id, removed_at) VALUES (?, ?)
      ON CONFLICT(event_id) DO NOTHING
    `);
    for (const eventId of pending) remove.run(eventId, now);
    return true;
  }).immediate();
}

export function listTicketEvents(db: Database.Database, id: number): TicketEvent[] {
  return db.prepare(`
    SELECT id, ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status,
      description, actor, created_at,
      CASE WHEN event_type IN ${importedEventTypes}
        THEN 'servicenow' ELSE 'application' END AS source,
      NULL AS field_name
    FROM ticket_events WHERE ticket_id = @id AND NOT EXISTS (
      SELECT 1 FROM ticket_event_timeline_removals WHERE event_id = ticket_events.id
    )
    UNION ALL
    SELECT -change.id, ticket.id,
      CASE WHEN change.change_type = 'created' THEN 'servicenow_snapshot_created' ELSE 'servicenow_field_changed' END,
      NULL, NULL,
      CASE WHEN change.change_type = 'created' THEN 'Ticket rilevato nello snapshot ServiceNow.'
        ELSE COALESCE(NULLIF(change.old_value, ''), '—') || ' → ' || COALESCE(NULLIF(change.new_value, ''), '—') END,
      CASE WHEN batch.source = 'xlsx' THEN 'Import XLSX' ELSE 'API ServiceNow' END,
      batch.imported_at, 'servicenow', change.field_name
    FROM tickets AS ticket
    JOIN servicenow_import_changes AS change ON change.number = ticket.number COLLATE NOCASE
    JOIN servicenow_import_batches AS batch ON batch.id = change.import_id
    WHERE ticket.id = @id AND ticket.source = 'servicenow'
      AND (change.change_type = 'updated' OR NOT EXISTS (
        SELECT 1 FROM ticket_events AS imported
        WHERE imported.ticket_id = ticket.id AND imported.event_type = 'imported'
          AND imported.created_at = batch.imported_at
      ))
    ORDER BY created_at ASC, id ASC
  `).all({ id }) as TicketEvent[];
}

export function getTicket(db: Database.Database, id: number) {
  const config = getOperationalConfiguration(db);
  const ticket = db.prepare(`
    SELECT tickets.*, sogei.work_item_id AS sogei_work_item_id, sogei.work_item_url AS sogei_work_item_url,
      ${tcsStateColumns},
      (SELECT work_item_url FROM ticket_devops_links
        WHERE ticket_id = tickets.id AND target_key = 'primary' AND status = 'created') AS tcs_work_item_url
    FROM tickets ${linkedSogei} ${linkedTcsState} WHERE tickets.id = @id AND source != 'superseded'
  `).get({
    id, tcsProjectUrl: config.azureDevOps.projectUrl, sogeiProjectUrl: config.azureDevOpsSogei?.projectUrl ?? "",
    sogeiProjectKey: config.azureDevOpsSogei?.projectUrl ? projectKey(config.azureDevOpsSogei.projectUrl) : "",
  }) as Ticket | undefined;
  if (!ticket) return null;
  const events = listTicketEvents(db, id);
  const verifications = db.prepare(`
    SELECT id, ticket_id, verification_type, verified_at, environment, executor, outcome, notes, evidence,
      user_confirmed AS user_confirmed
    FROM verifications WHERE ticket_id = ? ORDER BY verified_at DESC, id DESC
  `).all(id).map((verification) => {
    const row = verification as Omit<Verification, "user_confirmed"> & { user_confirmed: number };
    return { ...row, user_confirmed: Boolean(row.user_confirmed) };
  }) as Verification[];
  const closure = db.prepare(`
    SELECT created_at FROM ticket_events WHERE ticket_id = ? AND to_l2_monitoring_status = 'closed'
    ORDER BY created_at DESC, id DESC LIMIT 1
  `).get(id) as { created_at: string } | undefined;
  const closedAt = closure?.created_at ?? null;
  const now = Date.now();
  return {
    ...monitorTicket(ticket, now, verifications[0]?.outcome ?? null, config),
    service_sla: ticket.source === "servicenow" ? calculateServiceSla(ticket,
      readServiceSlaHistory(db, ticket.sys_id).get(ticket.sys_id), config.serviceSla ?? DEFAULT_SERVICE_SLA, now) : undefined,
    events, verifications, closed_at: closedAt,
  };
}

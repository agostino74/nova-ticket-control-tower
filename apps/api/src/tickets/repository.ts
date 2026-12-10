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

export interface TicketFilters {
  serviceNowStatus?: string;
  l2MonitoringStatus?: string;
  search?: string;
  priority?: string;
}

export function listClosedTicketHistory(db: Database.Database): ClosedTicketHistoryEntry[] {
  return db.prepare(`
    SELECT tickets.id, tickets.number, tickets.title, tickets.description, tickets.nova_module,
      tickets.category, tickets.subcategory, tickets.severity, tickets.l2_assignee, tickets.opened_at,
      closure.created_at AS closed_at, tickets.servicenow_status, tickets.l2_monitoring_status,
      tickets.l3_group, tickets.ado_id, verification.verified_at AS latest_verification_at,
      verification.outcome AS latest_verification_outcome, verification.notes AS latest_verification_notes
    FROM tickets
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
  `).all() as ClosedTicketHistoryEntry[];
}

export function listTickets(
  db: Database.Database,
  filters: TicketFilters,
  now = Date.now(),
  config: OperationalConfiguration = getOperationalConfiguration(db),
): MonitoredTicket[] {
  const clauses: string[] = ["source != 'superseded'"];
  const params: Record<string, string> = {};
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
    clauses.push("(number LIKE @search OR title LIKE @search OR site LIKE @search OR nova_module LIKE @search OR l2_assignee LIKE @search OR assignment_group LIKE @search OR internal_group LIKE @search OR contracts_ci LIKE @search)");
    params.search = `%${filters.search}%`;
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db.prepare(`
    SELECT tickets.*,
      (SELECT outcome FROM verifications WHERE ticket_id = tickets.id ORDER BY verified_at DESC, id DESC LIMIT 1)
        AS latest_verification_outcome
    FROM tickets ${where}
    ORDER BY status_since ASC, opened_at DESC
  `).all(params) as Array<Ticket & { latest_verification_outcome: VerificationOutcome | null }>;
  return rows.map(({ latest_verification_outcome, ...ticket }) =>
    monitorTicket(ticket, now, latest_verification_outcome, config));
}

export function getTicket(db: Database.Database, id: number) {
  const config = getOperationalConfiguration(db);
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ? AND source != 'superseded'").get(id) as Ticket | undefined;
  if (!ticket) return null;
  const events = db.prepare("SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY created_at ASC, id ASC").all(id) as TicketEvent[];
  const verifications = db.prepare(`
    SELECT id, ticket_id, verification_type, verified_at, environment, executor, outcome, notes, evidence,
      user_confirmed AS user_confirmed
    FROM verifications WHERE ticket_id = ? ORDER BY verified_at DESC, id DESC
  `).all(id).map((verification) => {
    const row = verification as Omit<Verification, "user_confirmed"> & { user_confirmed: number };
    return { ...row, user_confirmed: Boolean(row.user_confirmed) };
  }) as Verification[];
  const closedAt = events
    .filter((event) => event.to_l2_monitoring_status === "closed")
    .pop()?.created_at ?? null;
  return { ...monitorTicket(ticket, Date.now(), verifications[0]?.outcome ?? null, config), events, verifications, closed_at: closedAt };
}

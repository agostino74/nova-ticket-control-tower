import type Database from "better-sqlite3";
import type { NextActionStatus, Ticket, TicketEvent, Verification } from "@nova/shared";

export interface TicketFilters {
  serviceNowStatus?: string;
  l2MonitoringStatus?: string;
  search?: string;
  priority?: string;
}

export function classifyNextAction(
  ticket: Pick<Ticket, "next_action" | "next_action_owner" | "next_check_at" | "l2_monitoring_status">,
  now = Date.now(),
): NextActionStatus {
  if (!ticket.next_action?.trim()) return "missing";
  const nextCheckAt = ticket.next_check_at ? Date.parse(ticket.next_check_at) : Number.NaN;
  if (ticket.l2_monitoring_status !== "closed" && Number.isFinite(nextCheckAt) && nextCheckAt < now) return "overdue";
  if (!ticket.next_action_owner?.trim() || !Number.isFinite(nextCheckAt)) return "incomplete";
  return "regular";
}

function withActionStatus(ticket: Ticket): Ticket {
  return { ...ticket, next_action_status: classifyNextAction(ticket) };
}

export function listTickets(db: Database.Database, filters: TicketFilters): Ticket[] {
  const clauses: string[] = [];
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
    clauses.push("(number LIKE @search OR title LIKE @search OR site LIKE @search OR nova_module LIKE @search OR l2_assignee LIKE @search)");
    params.search = `%${filters.search}%`;
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return (db.prepare(`SELECT * FROM tickets ${where} ORDER BY status_since ASC, opened_at DESC`).all(params) as Ticket[])
    .map(withActionStatus);
}

export function getTicket(db: Database.Database, id: number) {
  const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as Ticket | undefined;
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
  return { ...withActionStatus(ticket), events, verifications };
}

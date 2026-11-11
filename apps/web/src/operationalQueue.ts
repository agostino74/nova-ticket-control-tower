import type { MonitoredTicket, MonitoringFlag } from "@nova/shared";

export const DEMO_OPERATOR = "Agostino Di Meglio";

export type QueueSection = "urgent" | "verify" | "monitor" | "plan" | "regular";

export interface OperationalFilters {
  l2Assignee: string;
  l2Status: string;
  severity: string;
  monitoringFlag: MonitoringFlag | "";
  module: string;
  search: string;
  onlyMine: boolean;
}

export function emptyOperationalFilters(): OperationalFilters {
  return {
    l2Assignee: "",
    l2Status: "",
    severity: "",
    monitoringFlag: "",
    module: "",
    search: "",
    onlyMine: false,
  };
}

export function sortByOperationalAttention(tickets: MonitoredTicket[]): MonitoredTicket[] {
  return tickets.slice().sort((a, b) => b.operational_attention_score - a.operational_attention_score);
}

export function filterOperationalTickets(
  tickets: MonitoredTicket[],
  filters: OperationalFilters,
): MonitoredTicket[] {
  const search = filters.search.trim().toLocaleLowerCase("it");
  return tickets.filter((ticket) =>
    ticket.l2_monitoring_status !== "closed"
    && (!filters.onlyMine || ticket.l2_assignee === DEMO_OPERATOR)
    && (filters.onlyMine || !filters.l2Assignee || ticket.l2_assignee === filters.l2Assignee)
    && (!filters.l2Status || ticket.l2_monitoring_status === filters.l2Status)
    && (!filters.severity || ticket.severity === filters.severity)
    && (!filters.monitoringFlag || ticket.monitoring_flags[filters.monitoringFlag])
    && (!filters.module || ticket.nova_module === filters.module)
    && (!search || [
      ticket.number,
      ticket.title,
      ticket.nova_module,
      ticket.next_action ?? "",
      ticket.l2_assignee,
      ticket.servicenow_status,
      ticket.l2_monitoring_status,
      ticket.severity,
      ticket.attention_reasons.join(" "),
    ].some((value) => value.toLocaleLowerCase("it").includes(search))),
  );
}

export function getQueueSection(ticket: MonitoredTicket): QueueSection {
  const flags = ticket.monitoring_flags;
  if (flags.sla_breached || flags.sla_at_risk || flags.verification_failed || flags.action_overdue || flags.retest_overdue) return "urgent";
  if (flags.waiting_l2_verification || flags.retest_due_today || flags.next_check_reminder) return "verify";
  if (flags.waiting_l3 || flags.inactive_ticket) return "monitor";
  if (flags.action_missing || flags.planning_incomplete) return "plan";
  return "regular";
}

export function groupOperationalTickets(tickets: MonitoredTicket[]): Record<QueueSection, MonitoredTicket[]> {
  const groups: Record<QueueSection, MonitoredTicket[]> = {
    urgent: [],
    verify: [],
    monitor: [],
    plan: [],
    regular: [],
  };
  for (const ticket of tickets) groups[getQueueSection(ticket)].push(ticket);
  for (const section of Object.keys(groups) as QueueSection[]) {
    groups[section].sort((a, b) => b.operational_attention_score - a.operational_attention_score);
  }
  return groups;
}

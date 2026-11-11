import type { MonitoredTicket, OperationalSummary } from "@nova/shared";
import { api } from "./api";
import { DEMO_OPERATOR, type OperationalFilters } from "./operationalQueue";

export interface OperationalDashboardData {
  summary: OperationalSummary;
  attentionTickets: MonitoredTicket[];
  allTickets: MonitoredTicket[];
}

export async function loadOperationalDashboard(filters: OperationalFilters): Promise<OperationalDashboardData> {
  const params = new URLSearchParams();
  const assignee = filters.onlyMine ? DEMO_OPERATOR : filters.l2Assignee;
  if (assignee) params.set("l2_assignee", assignee);
  if (filters.l2Status) params.set("l2_monitoring_status", filters.l2Status);
  if (filters.severity) params.set("severity", filters.severity);
  if (filters.monitoringFlag) params.set("monitoring_flag", filters.monitoringFlag);
  const query = params.size ? `?${params.toString()}` : "";
  const [summary, attentionTickets, allTickets] = await Promise.all([
    api<OperationalSummary>("/dashboard/summary"),
    api<MonitoredTicket[]>(`/tickets/attention${query}`),
    api<MonitoredTicket[]>("/tickets"),
  ]);
  return { summary, attentionTickets, allTickets };
}

export function loadTicketDetail<T>(id: number): Promise<T> {
  return api<T>(`/tickets/${id}`);
}

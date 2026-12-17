import type { MonitoredTicket } from "@nova/shared";
import { api, ApiUnavailableError } from "./api";
import { filterOperationalTickets, type OperationalFilters } from "./operationalQueue";

export interface OperationalDashboardData {
  attentionTickets: MonitoredTicket[];
  allTickets: MonitoredTicket[];
}

async function loadDashboardTickets(path: string): Promise<MonitoredTicket[]> {
  let tickets: MonitoredTicket[];
  try {
    tickets = await api<MonitoredTicket[]>(path);
  } catch (error) {
    if (!(error instanceof ApiUnavailableError)) throw error;
    await new Promise<void>((resolve) => setTimeout(resolve, 350));
    tickets = await api<MonitoredTicket[]>(path);
  }
  if (!Array.isArray(tickets)) {
    throw new Error(`La risposta API non è valida. /api${path.split("?")[0]} non ha restituito un elenco di ticket.`);
  }
  return tickets;
}

export function loadAllOperationalTickets(): Promise<MonitoredTicket[]> {
  return loadDashboardTickets("/tickets");
}

export async function loadOperationalDashboard(filters: OperationalFilters): Promise<OperationalDashboardData> {
  const params = new URLSearchParams();
  const assignee = filters.onlyMine ? "" : filters.l2Assignee;
  if (assignee) params.set("l2_assignee", assignee);
  if (filters.l2Status) params.set("l2_monitoring_status", filters.l2Status);
  if (filters.severity) params.set("severity", filters.severity);
  if (filters.monitoringFlag) params.set("monitoring_flag", filters.monitoringFlag);
  const query = params.size ? `?${params.toString()}` : "";
  const [attentionTickets, allTickets] = await Promise.all([
    loadDashboardTickets(`/tickets/attention${query}`),
    loadAllOperationalTickets(),
  ]);
  return {
    attentionTickets: filters.onlyMine ? filterOperationalTickets(attentionTickets, filters) : attentionTickets,
    allTickets,
  };
}

export async function loadTicketDetail<T extends Pick<MonitoredTicket, "ado_id" | "tcs_state_sync_failed">>(id: number): Promise<T> {
  const path = `/tickets/${id}`;
  const ticket = await api<T>(path);
  if (!ticket.ado_id) return ticket;
  try {
    const result = await api<{ updated: number }>(`${path}/devops/tcs/state/refresh`, { method: "POST" });
    if (result.updated) return await api<T>(path);
  } catch {
    return { ...ticket, tcs_state_sync_failed: 1 };
  }
  return { ...ticket, tcs_state_sync_failed: 1 };
}

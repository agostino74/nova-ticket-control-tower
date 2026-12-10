import type { Ticket } from "@nova/shared";

export interface ConsultationFilters {
  assignmentGroups: string[];
  openedFrom: string;
  openedTo: string;
}

export interface ConsultationCount {
  label: string;
  count: number;
}

export interface ConsultationTrendPoint {
  date: string;
  label: string;
  count: number;
}

export interface ConsultationDashboardData {
  total: number;
  completed: number;
  dailyTrend: ConsultationTrendPoint[];
  priorities: ConsultationCount[];
  statuses: ConsultationCount[];
  hours: ConsultationCount[];
  assignmentGroups: ConsultationCount[];
}

function parseOpenedAt(value: string): Date | null {
  const date = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date;
}

function dateKey(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function priorityLabel(priority: string): string {
  const normalized = priority.trim().toLocaleLowerCase("it-IT");
  const labels: Record<string, string> = {
    "1 - critical": "1 - Critica",
    "1 - critica": "1 - Critica",
    "2 - high": "2 - Alta",
    "2 - alta": "2 - Alta",
    "3 - moderate": "3 - Moderata",
    "3 - moderata": "3 - Moderata",
    "4 - low": "4 - Bassa",
    "4 - bassa": "4 - Bassa",
  };
  return labels[normalized] ?? (priority.trim() || "Non specificata");
}

export function normalizeServiceNowStatus(status: string): string {
  const normalized = status
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("it-IT");
  return ["chiuso", "completato", "closed", "complete", "completed"].includes(normalized) ? "Chiuso" : status.trim();
}

export function filterConsultationTickets(
  tickets: Ticket[],
  filters: ConsultationFilters,
): Ticket[] {
  if (filters.openedFrom && filters.openedTo && filters.openedFrom > filters.openedTo) return [];
  const groups = new Set(filters.assignmentGroups);
  return tickets.filter((ticket) => {
    if (groups.size > 0 && !groups.has(ticket.assignment_group)) return false;
    const openedAt = parseOpenedAt(ticket.opened_at);
    if (!openedAt) return !filters.openedFrom && !filters.openedTo;
    const openedDay = dateKey(openedAt);
    return (!filters.openedFrom || openedDay >= filters.openedFrom)
      && (!filters.openedTo || openedDay <= filters.openedTo);
  });
}

function countBy(
  tickets: Ticket[],
  getLabel: (ticket: Ticket) => string,
): ConsultationCount[] {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    const label = getLabel(ticket);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "it"));
}

function createDailyTrend(tickets: Ticket[], filters: ConsultationFilters): ConsultationTrendPoint[] {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    const openedAt = parseOpenedAt(ticket.opened_at);
    if (openedAt) {
      const key = dateKey(openedAt);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  const firstDay = filters.openedFrom || [...counts.keys()].sort()[0];
  const lastDay = filters.openedTo || [...counts.keys()].sort().at(-1);
  if (!firstDay || !lastDay || firstDay > lastDay) return [];

  const [startYear, startMonth, startDate] = firstDay.split("-").map(Number);
  const [endYear, endMonth, endDate] = lastDay.split("-").map(Number);
  const cursor = new Date(startYear, startMonth - 1, startDate);
  const end = new Date(endYear, endMonth - 1, endDate);
  const result: ConsultationTrendPoint[] = [];
  while (cursor <= end) {
    const key = dateKey(cursor);
    result.push({
      date: key,
      label: new Intl.DateTimeFormat("it-IT", { day: "2-digit", month: "short" }).format(cursor).replace(".", ""),
      count: counts.get(key) ?? 0,
    });
    cursor.setDate(cursor.getDate() + 1);
  }
  return result;
}

export function buildConsultationDashboardData(
  tickets: Ticket[],
  filters: ConsultationFilters,
): ConsultationDashboardData {
  const filtered = filterConsultationTickets(tickets, filters);
  const priorities = countBy(filtered, (ticket) => priorityLabel(ticket.priority))
    .sort((a, b) => Number(a.label.match(/^\d+/)?.[0] ?? 99) - Number(b.label.match(/^\d+/)?.[0] ?? 99)
      || a.label.localeCompare(b.label, "it"));
  const hours = Array.from({ length: 24 }, (_, hour) => ({
    label: String(hour).padStart(2, "0"),
    count: 0,
  }));
  for (const ticket of filtered) {
    const openedAt = parseOpenedAt(ticket.opened_at);
    if (openedAt) hours[openedAt.getHours()].count += 1;
  }

  return {
    total: filtered.length,
    completed: filtered.filter((ticket) =>
      ticket.l2_monitoring_status === "closed" || normalizeServiceNowStatus(ticket.servicenow_status) === "Chiuso").length,
    dailyTrend: createDailyTrend(filtered, filters),
    priorities,
    statuses: countBy(filtered, (ticket) => normalizeServiceNowStatus(ticket.servicenow_status) || "Non specificato"),
    hours,
    assignmentGroups: countBy(filtered, (ticket) => ticket.assignment_group.trim() || "Non assegnato"),
  };
}

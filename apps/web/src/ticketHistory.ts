import type { ClosedTicketHistoryEntry } from "@nova/shared";

export interface TicketHistoryFilters {
  search: string;
  closedFrom: string;
  closedTo: string;
  module: string;
  severity: string;
  assignee: string;
  category: string;
  verificationOutcome: string;
}

export function emptyTicketHistoryFilters(): TicketHistoryFilters {
  return {
    search: "",
    closedFrom: "",
    closedTo: "",
    module: "",
    severity: "",
    assignee: "",
    category: "",
    verificationOutcome: "",
  };
}

function localDateBoundary(value: string, endOfDay: boolean): number | null {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return Number.NaN;
  if (endOfDay) date.setDate(date.getDate() + 1);
  return date.getTime();
}

export function filterClosedTicketHistory(
  tickets: ClosedTicketHistoryEntry[],
  filters: TicketHistoryFilters,
): ClosedTicketHistoryEntry[] {
  const searchTerms = filters.search.trim().toLocaleLowerCase("it").split(/\s+/).filter(Boolean);
  const from = localDateBoundary(filters.closedFrom, false);
  const before = localDateBoundary(filters.closedTo, true);

  return tickets.filter((ticket) => {
    const searchableText = [ticket.number, ticket.title, ticket.description, ticket.nova_module]
      .join(" ").toLocaleLowerCase("it");
    if (!searchTerms.every((term) => searchableText.includes(term))) return false;
    if (filters.module && ticket.nova_module !== filters.module) return false;
    if (filters.severity && ticket.severity !== filters.severity) return false;
    if (filters.assignee && ticket.l2_assignee !== filters.assignee) return false;
    if (filters.category && ticket.category !== filters.category && ticket.subcategory !== filters.category) return false;
    if (filters.verificationOutcome && ticket.latest_verification_outcome !== filters.verificationOutcome) return false;
    if (filters.closedFrom || filters.closedTo) {
      if (!ticket.closed_at) return false;
      const closedAt = Date.parse(ticket.closed_at);
      if (!Number.isFinite(closedAt) || Number.isNaN(from) || Number.isNaN(before)) return false;
      if (from !== null && closedAt < from) return false;
      if (before !== null && closedAt >= before) return false;
    }
    return true;
  });
}

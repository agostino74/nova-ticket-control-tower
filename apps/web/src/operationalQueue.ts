import {
  DEFAULT_TICKET_CONDITIONS,
  DEFAULT_DASHBOARD_CARDS,
  DEFAULT_QUEUE_CARDS,
  type DashboardCardConfiguration,
  type ServiceSlaConfiguration,
  extractSogeiId,
  getTicketConditionCriteria,
  nextActionsFromConditions,
  parseDashboardTimestamp,
  type MonitoredTicket,
  type MonitoringFlag,
  type NextActionCategory,
  type NextActionCriterion,
  type OperationalConfiguration,
  type OperationalGroupCardFilters,
  type OperationalGroupCardFilterModes,
  type OperationalGroupFilterMode,
  type Ticket,
  type TicketConditionRule,
  type TicketConditionCriterion,
} from "@nova/shared";
import { isAssignedToOperator, matchesDashboardCard, matchesDashboardRule } from "./dashboardCards";
export { isAssignedToOperator } from "./dashboardCards";
import { getServiceNowStatusCardKey, isCompletedTicket, SERVICENOW_STATUS_CARDS, type ServiceNowStatusCardKey } from "./serviceNowStatus";
export { getServiceNowStatusCardKey, isCompletedTicket, SERVICENOW_STATUS_CARDS, type ServiceNowStatusCardKey } from "./serviceNowStatus";

export type NextActionConfiguration = Pick<Partial<OperationalConfiguration>, "ticketConditions" | "dashboardCards" | "queueCards" | "nextActionRules">
  & { operatorName?: string | null };


export type QueueColumn = "number" | "opened_at" | "servicenow_updated_at" | "severity" | "condition" | "closed_at";
export type QueueColumnOrder = { column: QueueColumn; direction: "asc" | "desc" };
export const ASSIGNED_GROUP_FILTERS = ["L1", "L2", "L3"] as const;
export type AssignedGroupFilter = (typeof ASSIGNED_GROUP_FILTERS)[number];
const DEFAULT_GROUP_CARD_FILTERS: OperationalGroupCardFilters = {
  L1: { assignment_group: "Assistenza Nova L1 ADS", internal_group: "", distributor: "" },
  L2: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "", distributor: "" },
  L3: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "Nova L3 ADS", distributor: "" },
};
const DEFAULT_GROUP_CARD_FILTER_MODES: OperationalGroupCardFilterModes = {
  L1: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
  L2: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
  L3: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
};
export interface SeverityDistributionItem {
  severity: string;
  count: number;
}

export interface OperationalFilters extends NextActionConfiguration {
  assignedGroups: AssignedGroupFilter[];
  groupCardFilters?: OperationalGroupCardFilters;
  groupCardFilterModes?: OperationalGroupCardFilterModes;
  distributors: string[];
  l3AssignmentGroups: string[];
  l2Assignee: string;
  l2Status: string;
  serviceNowStatus: string;
  serviceNowStatusCategory: ServiceNowStatusCardKey | "";
  severity: string;
  condition: string;
  monitoringFlag: MonitoringFlag | "";
  module: string;
  search: string;
  onlyMine: boolean;
  personalCard?: DashboardCardConfiguration;
}

export function emptyOperationalFilters(): OperationalFilters {
  return {
    assignedGroups: [],
    distributors: [],
    l3AssignmentGroups: [],
    l2Assignee: "",
    l2Status: "",
    serviceNowStatus: "",
    serviceNowStatusCategory: "",
    severity: "",
    condition: "",
    monitoringFlag: "",
    module: "",
    search: "",
    onlyMine: false,
  };
}

export function toggleAssignedGroupSelection(
  current: AssignedGroupFilter[],
  group: AssignedGroupFilter,
): AssignedGroupFilter[] {
  return current.length === 1 && current[0] === group ? [] : [group];
}

export function toggleFilterValue(current: string[], value: string): string[] {
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

function normalizeGroupName(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleUpperCase("it-IT")
    .replace(/[^A-Z0-9]/g, "");
}

export function isMevTicket(ticket: Pick<MonitoredTicket, "assignment_group">): boolean {
  return normalizeGroupName(ticket.assignment_group) === "NOVAMEVADS";
}

function matchesAssignedGroup(
  ticket: MonitoredTicket,
  group: AssignedGroupFilter,
  groupCardFilters: OperationalGroupCardFilters,
  groupCardFilterModes: OperationalGroupCardFilterModes,
): boolean {
  const filters = groupCardFilters[group];
  const modes = groupCardFilterModes[group];
  return matchesGroupField(ticket.assignment_group, filters.assignment_group, modes.assignment_group)
    && matchesGroupField(ticket.internal_group, filters.internal_group, modes.internal_group)
    && matchesGroupField(ticket.distributor, filters.distributor, modes.distributor);
}

function matchesGroupField(
  actualValue: string | null | undefined,
  configuredValue: string,
  mode: OperationalGroupFilterMode,
): boolean {
  if (mode === "not_null") return Boolean(actualValue?.trim());
  if (mode === "equals") {
    const actualIsEmpty = !actualValue?.trim();
    const configuredIsEmpty = !configuredValue.trim();
    return actualIsEmpty || configuredIsEmpty
      ? actualIsEmpty === configuredIsEmpty
      : normalizeGroupName(actualValue) === normalizeGroupName(configuredValue);
  }

  const terms = configuredValue.split(/[,\n]+/).map((term) => normalizeGroupName(term.trim())).filter(Boolean);
  if (!terms.length) return false;
  const actual = normalizeGroupName(actualValue);
  return mode === "or"
    ? terms.some((term) => actual === term)
    : terms.every((term) => actual.includes(term));
}

export function getSogeiTicketReference(
  contractsCi: string,
  urlBase: string,
  detachedIds?: string | null,
): { id: string; url: string | null } | null {
  const id = extractSogeiId(contractsCi);
  if (!id) return null;
  if (detachedIds?.split(",").includes(id.replace(/^0+(?=\d)/, ""))) return null;
  const base = urlBase.trim().replace(/\/+$/, "");
  return { id, url: base ? `${base}/${encodeURIComponent(id)}` : null };
}

function findTicketCondition(ticket: Pick<
  MonitoredTicket,
  "servicenow_status" | "distributor" | "assignment_group" | "servicenow_assigned_to" | "internal_group"
  | "contracts_ci" | "tcs_state" | "tcs_state_sync_failed"
  | "l2_monitoring_status" | "status_since" | "servicenow_status_since"
>, rules: TicketConditionRule[], now: number) {
  const statusKey = getServiceNowStatusCardKey(ticket.servicenow_status);
  const distributor = normalizeGroupName(ticket.distributor);
  const assignmentGroup = normalizeGroupName(ticket.assignment_group);
  const internalGroup = normalizeGroupName(ticket.internal_group);
  const assigned = Boolean(ticket.servicenow_assigned_to.trim());
  const hasContractsCi = Boolean(ticket.contracts_ci?.trim());
  const fieldValues = {
    status: ticket.servicenow_status,
    distributor: ticket.distributor,
    assignmentGroup: ticket.assignment_group,
    internalGroup: ticket.internal_group,
    assignedTo: ticket.servicenow_assigned_to,
    contractsCi: ticket.contracts_ci,
    l2Status: ticket.l2_monitoring_status,
    tcsState: ticket.tcs_state,
    minHoursInStatus: ticket.servicenow_status_since,
    minHoursInL2Status: ticket.status_since,
  };
  const matches = (criterion: TicketConditionCriterion) => {
    if (criterion.value === null) return !fieldValues[criterion.field]?.trim();
    const { field, value } = criterion;
    switch (field) {
      case "status": {
        const key = getServiceNowStatusCardKey(value);
        return key ? key === statusKey : normalizeGroupName(value) === normalizeGroupName(ticket.servicenow_status);
      }
      case "distributor": return distributor === normalizeGroupName(value);
      case "assignmentGroup": return assignmentGroup === normalizeGroupName(value);
      case "internalGroup": return internalGroup === normalizeGroupName(value);
      case "assignedTo": return assigned === (value === "not_empty");
      case "contractsCi": return hasContractsCi === (value === "not_empty");
      case "l2Status": return value.includes(ticket.l2_monitoring_status);
      case "tcsState": return !ticket.tcs_state_sync_failed
        && ticket.tcs_state?.trim().toLowerCase() === value.trim().toLowerCase();
      case "minHoursInStatus":
      case "minHoursInL2Status": {
        const since = field === "minHoursInL2Status" ? ticket.status_since : ticket.servicenow_status_since;
        return (now - Date.parse(since ?? "")) / 3_600_000 >= value;
      }
    }
  };
  return rules.find((rule) => {
    const criteria = getTicketConditionCriteria(rule).filter(
      (criterion) => criterion.value !== null || criterion.operator === "empty",
    );
    if (!criteria.length) return true;
    return rule.match === "any" ? criteria.some(matches) : criteria.every(matches);
  });
}

export function getTicketCondition(ticket: Parameters<typeof findTicketCondition>[0], rules = DEFAULT_TICKET_CONDITIONS, now = Date.now()): string {
  const matchingRule = findTicketCondition(ticket, rules, now);
  if (matchingRule) return matchingRule.label;
  const status = SERVICENOW_STATUS_CARDS.find(({ key }) => key === getServiceNowStatusCardKey(ticket.servicenow_status));
  return status?.label ?? (ticket.servicenow_status.trim() || "Non definita");
}

function configuredNextActions(configuration: NextActionConfiguration) {
  return configuration.nextActionRules ?? nextActionsFromConditions(configuration.ticketConditions ?? DEFAULT_TICKET_CONDITIONS);
}

function getConfiguredNextActionLabels(configuration: NextActionConfiguration) {
  return [...new Set(configuredNextActions(configuration).map(({ text }) => text.trim()).filter(Boolean))];
}

export function getNextAction(ticket: MonitoredTicket, configuration: NextActionConfiguration = {}, now = Date.now()): {
  text: string; category: NextActionCategory | null; source: "user" | "automatic" | null; owner?: string;
} {
  const conditions = configuration.ticketConditions ?? DEFAULT_TICKET_CONDITIONS;
  const cards = [...(configuration.dashboardCards ?? DEFAULT_DASHBOARD_CARDS), ...(configuration.queueCards ?? DEFAULT_QUEUE_CARDS)];
  const matches = (criterion: NextActionCriterion) => {
    if ("operator" in criterion) return matchesDashboardRule(ticket, criterion, now, configuration.operatorName);
    if (criterion.field === "card") {
      const card = cards.find(({ id }) => id === criterion.value);
      return card !== undefined && matchesDashboardCard(ticket, card, now, configuration.operatorName);
    }
    const condition = conditions.find(({ id }) => id === criterion.value);
    return condition !== undefined && findTicketCondition(ticket, [condition], now) !== undefined;
  };
  const rules = configuredNextActions(configuration);
  const rule = rules.find(({ text, rules: criteria, match }) => text.trim() && criteria.length
    && (match === "all" ? criteria.every(matches) : criteria.some(matches)));
  if (rule) return { text: rule.text.trim(), category: rule.category ?? null, source: "automatic" };
  const manualAction = ticket.next_action?.trim();
  if (manualAction) return {
    text: manualAction, category: ticket.next_action_category ?? null, source: "user", owner: ticket.next_action_owner?.trim(),
  };
  return { text: "Nessuna prossima azione impostata", category: null, source: null };
}

function getDisplayedSeverity(ticket: MonitoredTicket): string {
  return ticket.severity.trim() || "Non specificata";
}

export function getSeverityDistribution(tickets: MonitoredTicket[]): SeverityDistributionItem[] {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    const severity = getDisplayedSeverity(ticket);
    counts.set(severity, (counts.get(severity) ?? 0) + 1);
  }
  const preferredOrder = ["Critical", "High", "Medium", "Low", "S1", "S2", "S3", "S4", "Non specificata"];
  return [...counts].map(([severity, count]) => ({ severity, count }))
    .sort((a, b) => {
      const aIndex = preferredOrder.indexOf(a.severity);
      const bIndex = preferredOrder.indexOf(b.severity);
      if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? preferredOrder.length : aIndex)
        - (bIndex === -1 ? preferredOrder.length : bIndex);
      return a.severity.localeCompare(b.severity, "it");
    });
}

function checkTime(ticket: MonitoredTicket): number {
  const timestamp = Date.parse(ticket.next_check_at ?? "");
  return Number.isFinite(timestamp) ? timestamp : Infinity;
}

export function sortQueueTickets(tickets: MonitoredTicket[], order: ServiceSlaConfiguration["queueOrder"] = "existing"): MonitoredTicket[] {
  const rank = (ticket: MonitoredTicket) => {
    const running = ticket.service_sla?.phases.find(({ status, remainingHours }) => status === "running" && remainingHours !== null);
    if (!running || order === "existing") return { group: 2, remaining: 0 };
    const group = order === "trra_first" ? Number(running.indicator !== "TRRA")
      : order === "troi_first" ? Number(running.indicator !== "TROI") : 0;
    return { group, remaining: running.remainingHours ?? 0 };
  };
  const ranks = new Map(tickets.map((ticket) => [ticket.id, rank(ticket)]));
  return tickets.slice().sort((left, right) =>
    (ranks.get(left.id)!.group - ranks.get(right.id)!.group)
    || (ranks.get(left.id)!.remaining - ranks.get(right.id)!.remaining)
    || right.operational_attention_score - left.operational_attention_score
    || checkTime(left) - checkTime(right)
    || left.number.localeCompare(right.number, "it"));
}

const queueCollator = new Intl.Collator("it", { numeric: true, sensitivity: "base" });
const severityRanks = ["low", "s4", "medium", "s3", "high", "s2", "critical", "s1"];

export function sortQueueByColumn(tickets: MonitoredTicket[], { column, direction }: QueueColumnOrder,
  conditions: TicketConditionRule[] | undefined, now: number): MonitoredTicket[] {
  return sortWorkboardByColumn(tickets, { column, direction }, (ticket) => getTicketCondition(ticket, conditions, now));
}

export function sortWorkboardByColumn<T extends Pick<Ticket, "number" | "severity" | "opened_at" | "servicenow_updated_at"> &
  { closed_at?: string | null }>(tickets: T[], { column, direction }: QueueColumnOrder, condition: (ticket: T) => string): T[] {
  const rows = tickets.map((ticket) => {
    let value: string | number | null;
    if (column === "number") value = ticket.number;
    else if (column === "condition") value = condition(ticket);
    else if (column === "severity") {
      const index = severityRanks.indexOf(ticket.severity.trim().toLowerCase());
      value = index < 0 ? null : Math.floor(index / 2);
    }
    else {
      const date = ticket[column]?.trim() ?? "";
      const timestamp = parseDashboardTimestamp(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date} 00:00` : date);
      value = Number.isFinite(timestamp) ? timestamp : null;
    }
    return { ticket, value };
  });
  return rows.sort((left, right) => {
    const tie = queueCollator.compare(left.ticket.number, right.ticket.number);
    if (left.value === null) return right.value === null ? tie : 1;
    if (right.value === null) return -1;
    const comparison = typeof left.value === "number" && typeof right.value === "number"
      ? left.value - right.value : queueCollator.compare(String(left.value), String(right.value));
    return (direction === "asc" ? comparison : -comparison) || tie;
  }).map(({ ticket }) => ticket);
}

export function filterOperationalTickets(
  tickets: MonitoredTicket[],
  filters: OperationalFilters,
  includeClosed = false,
  now = Date.now(),
): MonitoredTicket[] {
  const search = filters.search.trim().toLocaleLowerCase("it");
  return tickets.filter((ticket) =>
    (includeClosed || !isCompletedTicket(ticket))
    && (!filters.assignedGroups.length || filters.assignedGroups.some((group) =>
      matchesAssignedGroup(
        ticket,
        group,
        filters.groupCardFilters ?? DEFAULT_GROUP_CARD_FILTERS,
        filters.groupCardFilterModes ?? DEFAULT_GROUP_CARD_FILTER_MODES,
      )))
    && (!filters.onlyMine || (filters.personalCard
      ? matchesDashboardCard(ticket, filters.personalCard, now, filters.operatorName)
      : isAssignedToOperator(ticket.app_assigned_to, filters.operatorName)
        || isAssignedToOperator(ticket.servicenow_assigned_to, filters.operatorName)))
    && (filters.onlyMine || !filters.l2Assignee || ticket.l2_assignee === filters.l2Assignee)
    && (!filters.l2Status || ticket.l2_monitoring_status === filters.l2Status)
    && (!filters.serviceNowStatus || ticket.servicenow_status.trim() === filters.serviceNowStatus)
    && (!filters.serviceNowStatusCategory || getServiceNowStatusCardKey(ticket.servicenow_status) === filters.serviceNowStatusCategory)
    && (!filters.distributors.length || filters.distributors.includes(ticket.distributor.trim()))
    && (!filters.l3AssignmentGroups.length || filters.l3AssignmentGroups.includes(ticket.assignment_group.trim()))
    && (!filters.severity || getDisplayedSeverity(ticket) === filters.severity)
    && (!filters.condition || getTicketCondition(ticket, filters.ticketConditions, now) === filters.condition)
    && (!filters.monitoringFlag || ticket.monitoring_flags[filters.monitoringFlag])
    && (!filters.module || ticket.nova_module === filters.module)
  ).filter((ticket) => {
    if (!search) return true;
    const action = getNextAction(ticket, filters, now);
    return [
      ticket.number,
      ticket.title,
      ticket.nova_module,
      action.text,
      ticket.l2_assignee,
      ticket.servicenow_status,
      ticket.l2_monitoring_status,
      ticket.severity,
      ticket.attention_reasons.join(" "),
    ].some((value) => value.toLocaleLowerCase("it").includes(search));
  });
}

export function groupTicketsByCondition(tickets: MonitoredTicket[], rules = DEFAULT_TICKET_CONDITIONS, now = Date.now()) {
  const groups = new Map<string, MonitoredTicket[]>(rules.map(({ label }) => [label, []]));
  for (const ticket of tickets) {
    const condition = findTicketCondition(ticket, rules, now)?.label ?? "Senza condizione";
    const group = groups.get(condition);
    if (group) group.push(ticket);
    else groups.set(condition, [ticket]);
  }
  return groups;
}

export function groupTicketsByNextAction(tickets: MonitoredTicket[], configuration: NextActionConfiguration, now: number) {
  const groups = new Map<string, MonitoredTicket[]>(getConfiguredNextActionLabels(configuration).map((label) => [label, []]));
  for (const ticket of tickets) {
    const { text } = getNextAction(ticket, configuration, now);
    const group = groups.get(text);
    if (group) group.push(ticket);
    else groups.set(text, [ticket]);
  }
  return groups;
}

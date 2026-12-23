import {
  DEFAULT_TICKET_CONDITIONS,
  DEFAULT_DASHBOARD_CARDS,
  DEFAULT_QUEUE_CARDS,
  type DashboardCardConfiguration,
  extractSogeiId,
  getTicketConditionCriteria,
  isSharedConditionCriterion,
  MANAGEMENT_GROUP_FIELDS,
  type ManagementGroup,
  nextActionsFromConditions,
  parseDashboardTimestamp,
  TICKET_SEARCH_FIELDS,
  type MonitoredTicket,
  type MonitoringFlag,
  type NextActionCategory,
  type OperationalConfiguration,
  type OperationalPriorityRule,
  type WorkRule,
  type WorkQueueGroup,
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

export type NextActionConfiguration = Pick<Partial<OperationalConfiguration>, "ticketConditions" | "dashboardCards" | "queueCards" | "nextActionRules" | "operationalPriorities" | "workRules" | "workQueueGroups">
  & { operatorName?: string | null };


export type QueueMetadataColumn = "status" | "nextAction" | "management" | "tag" | "sogeiId";
export type QueueColumn = "number" | "opened_at" | "servicenow_updated_at" | "severity" | "condition" | "closed_at" | QueueMetadataColumn;
export type QueueColumnOrder = { column: QueueColumn; direction: "asc" | "desc" };
export const ASSIGNED_GROUP_FILTERS = ["L1", "L2", "L3"] as const;
export type AssignedGroupFilter = string;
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
  managementGroups?: ManagementGroup[];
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

export function getManagementGroups({
  managementGroups, groupCardFilters = DEFAULT_GROUP_CARD_FILTERS, groupCardFilterModes = DEFAULT_GROUP_CARD_FILTER_MODES,
}: Pick<OperationalFilters, "managementGroups" | "groupCardFilters" | "groupCardFilterModes">): ManagementGroup[] {
  return managementGroups ?? ASSIGNED_GROUP_FILTERS.map((id) => ({
    id, label: id, match: "all",
    criteria: MANAGEMENT_GROUP_FIELDS.map((field) => ({
      field, operator: groupCardFilterModes[id][field], value: groupCardFilters[id][field],
    })),
  }));
}

function matchesAssignedGroup(ticket: MonitoredTicket, group: ManagementGroup): boolean {
  const matches = ({ field, operator, value }: ManagementGroup["criteria"][number]) =>
    matchesGroupField(ticket[field], value, operator);
  return group.match === "any" ? group.criteria.some(matches) : group.criteria.every(matches);
}

export function getTicketManagementGroup(ticket: MonitoredTicket, groups: ManagementGroup[]): ManagementGroup | undefined {
  return groups.find((group) => matchesAssignedGroup(ticket, group));
}

function matchesGroupField(
  actualValue: string | null | undefined,
  configuredValue: string,
  mode: OperationalGroupFilterMode | "empty",
): boolean {
  if (mode === "empty") return !actualValue?.trim();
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

function matchesCardReference(ticket: Ticket, id: string, now: number, configuration: NextActionConfiguration): boolean {
  const card = [...(configuration.dashboardCards ?? DEFAULT_DASHBOARD_CARDS), ...(configuration.queueCards ?? DEFAULT_QUEUE_CARDS)]
    .find((item) => item.id === id);
  return card !== undefined && matchesDashboardCard(ticket, card, now, configuration.operatorName);
}

function findTicketCondition(ticket: Ticket, rules: TicketConditionRule[], now: number, configuration: NextActionConfiguration) {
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
    if (isSharedConditionCriterion(criterion)) {
      return criterion.field === "card" ? matchesCardReference(ticket, criterion.value, now, configuration)
        : matchesDashboardRule(ticket, criterion, now, configuration.operatorName);
    }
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

export function getTicketCondition(ticket: Ticket, rules = DEFAULT_TICKET_CONDITIONS, now = Date.now(), configuration: NextActionConfiguration = {}): string {
  const matchingRule = findTicketCondition(ticket, rules, now, configuration);
  if (matchingRule) return matchingRule.label;
  const status = SERVICENOW_STATUS_CARDS.find(({ key }) => key === getServiceNowStatusCardKey(ticket.servicenow_status));
  return status?.label ?? (ticket.servicenow_status.trim() || "Non definita");
}

function configuredNextActions(configuration: NextActionConfiguration) {
  return configuration.nextActionRules ?? nextActionsFromConditions(configuration.ticketConditions ?? DEFAULT_TICKET_CONDITIONS);
}

export function getWorkConfiguration(configuration: NextActionConfiguration): {
  groups: WorkQueueGroup[]; rules: WorkRule[];
} {
  const priorities = configuration.operationalPriorities ?? [];
  const starterGroups: WorkQueueGroup[] = [
    { id: "work-now", label: "Da fare ora", color: "red" },
    { id: "work-watch", label: "Da presidiare", color: "yellow" },
    { id: "work-clarify", label: "Da chiarire", color: "blue" },
  ];
  return {
    groups: configuration.workQueueGroups ?? starterGroups,
    rules: configuration.workRules ?? [
      ...configuredNextActions(configuration).map((action, index): WorkRule => ({
        id: `legacy-action-${index}`, label: action.text.slice(0, 64), color: "auto",
        match: action.match, criteria: action.rules, suggestedAction: action.text, actionCategory: action.category,
      })),
      ...priorities.map((rule, index): WorkRule => {
        const hasCriterion = (predicate: (criterion: WorkRule["criteria"][number]) => boolean) => rule.criteria.some(predicate);
        const paused = hasCriterion((criterion) => criterion.field === "slaPhase" && criterion.value === "paused");
        const unavailable = hasCriterion((criterion) => criterion.field === "sla" && criterion.value === "unavailable");
        const urgent = hasCriterion((criterion) => criterion.field === "sla"
          && (criterion.value === "risk" || criterion.value === "reached" || criterion.value === "exceeded"));
        return {
          ...rule, id: `legacy-priority-${index}`,
          groupId: unavailable ? "work-clarify" : paused || !urgent ? "work-watch" : "work-now",
        };
      }),
    ],
  };
}

function getConfiguredNextActionLabels(configuration: NextActionConfiguration) {
  return [...new Set(getWorkConfiguration(configuration).rules.flatMap(({ suggestedAction }) =>
    suggestedAction?.trim() ? [suggestedAction.trim()] : []))];
}

export function getNextAction(ticket: MonitoredTicket, configuration: NextActionConfiguration = {}, now = Date.now()): {
  text: string; category: NextActionCategory | null; source: "user" | "automatic" | null; owner?: string;
} {
  const manualAction = ticket.next_action?.trim();
  if (manualAction) return {
    text: manualAction, category: ticket.next_action_category ?? null, source: "user", owner: ticket.next_action_owner?.trim(),
  };
  const rule = getWorkConfiguration(configuration).rules.find((rule) => rule.suggestedAction?.trim()
    && matchesOperationalRule(ticket, rule, configuration, now, ""));
  if (rule?.suggestedAction) return { text: rule.suggestedAction.trim(), category: rule.actionCategory ?? null, source: "automatic" };
  return { text: "Nessuna prossima azione impostata", category: null, source: null };
}

export function matchesOperationalRule(ticket: MonitoredTicket, rule: OperationalPriorityRule,
  configuration: NextActionConfiguration, now: number, actionText?: string): boolean {
  const matches = (criterion: OperationalPriorityRule["criteria"][number]) => {
    if (criterion.field === "elapsedHours") {
      const timestamps = {
        lastActivity: ticket.last_activity_at,
        serviceNowStatus: ticket.servicenow_status_since,
        operationalStatus: ticket.status_since,
      };
      const since = parseDashboardTimestamp(timestamps[criterion.from] ?? "");
      return now - since >= criterion.value * 3_600_000;
    }
    if (criterion.field === "slaPhase") {
      const phase = ticket.service_sla?.phases.filter((item) => item.indicator === criterion.indicator).at(-1);
      return phase?.status === criterion.value;
    }
    if (criterion.field === "sla") {
      if (isCompletedTicket(ticket)) return false;
      const phase = ticket.service_sla?.phases.filter((item) => item.indicator === criterion.indicator).at(-1);
      if (phase?.status === "finished") return false;
      if (criterion.value === "targetExceeded") {
        return phase?.remainingHours != null && phase.remainingHours < 0;
      }
      if (!phase || phase.incompleteStart || phase.elapsedHours === null || !phase.maxHours) {
        return criterion.value === "unavailable";
      }
      const remaining = phase.maxHours - phase.elapsedHours;
      const state = remaining < 0 ? "exceeded" : remaining === 0 ? "reached" : remaining < 2 ? "risk" : "within";
      return criterion.value === state;
    }
    if (criterion.field === "nextAction") {
      if (actionText !== undefined) return actionText === criterion.value;
      const action = getNextAction(ticket, configuration, now);
      return (action.source ? action.text : "") === criterion.value;
    }
    if (criterion.field === "condition") {
      const condition = (configuration.ticketConditions ?? DEFAULT_TICKET_CONDITIONS).find(({ id }) => id === criterion.value);
      return condition !== undefined && Boolean(findTicketCondition(ticket, [condition], now, configuration));
    }
    if (criterion.field === "card") return matchesCardReference(ticket, criterion.value, now, configuration);
    return matchesDashboardRule(ticket, criterion, now, configuration.operatorName);
  };
  return rule.criteria.length > 0 && (rule.match === "all" ? rule.criteria.every(matches) : rule.criteria.some(matches));
}

export function groupTicketsByOperationalPriority(tickets: MonitoredTicket[],
  configuration: NextActionConfiguration, now: number, sortBySla = false) {
  const configuredGroups = configuration.workQueueGroups ?? [];
  const rules = configuration.workRules ?? [];
  const groups = new Map(configuredGroups.map((group) => [group.id, {
    ...group, tickets: [] as MonitoredTicket[], ruleByTicketId: new Map<number, string>(),
  }]));
  const unmatched: MonitoredTicket[] = [];
  for (const ticket of tickets) {
    const rule = rules.find((rule) => rule.groupId && groups.has(rule.groupId)
      && matchesOperationalRule(ticket, rule, configuration, now));
    const group = rule?.groupId ? groups.get(rule.groupId) : undefined;
    (group?.tickets ?? unmatched).push(ticket);
    if (rule) group?.ruleByTicketId.set(ticket.id, rule.id);
  }
  const sections = [...groups.values()].map((group) => ({
    ...group, matchingRules: rules.filter(({ groupId }) => groupId === group.id),
  }));
  if (sortBySla) {
    const remainingToLimit = (ticket: MonitoredTicket) => {
      const phase = ticket.service_sla?.phases.find(({ status }) => status === "running");
      return phase && !phase.incompleteStart && phase.elapsedHours !== null && phase.maxHours !== null
        ? phase.maxHours - phase.elapsedHours : Infinity;
    };
    for (const section of sections) {
      section.tickets.sort((left, right) => remainingToLimit(left) - remainingToLimit(right));
    }
    unmatched.sort((left, right) => remainingToLimit(left) - remainingToLimit(right));
  }
  return { sections, unmatched };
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

export function sortQueueTickets(tickets: MonitoredTicket[]): MonitoredTicket[] {
  return tickets.slice().sort((left, right) =>
    checkTime(left) - checkTime(right) || left.number.localeCompare(right.number, "it"));
}

const queueCollator = new Intl.Collator("it", { numeric: true, sensitivity: "base" });
const severityRanks = ["low", "s4", "medium", "s3", "high", "s2", "critical", "s1"];

export function sortQueueByColumn(tickets: MonitoredTicket[], { column, direction }: QueueColumnOrder,
  conditions: TicketConditionRule[] | undefined, now: number, configuration?: NextActionConfiguration,
  metadataValue?: (ticket: MonitoredTicket, column: QueueMetadataColumn) => string | undefined): MonitoredTicket[] {
  return sortWorkboardByColumn(tickets, { column, direction }, (ticket) => getTicketCondition(ticket, conditions, now, configuration), metadataValue);
}

export function sortWorkboardByColumn<T extends Pick<Ticket, "number" | "severity" | "opened_at" | "servicenow_updated_at"> &
  { closed_at?: string | null }>(tickets: T[], { column, direction }: QueueColumnOrder, condition: (ticket: T) => string,
  metadataValue?: (ticket: T, column: QueueMetadataColumn) => string | undefined): T[] {
  const rows = tickets.map((ticket) => {
    let value: string | number | null;
    if (column === "number") value = ticket.number;
    else if (column === "condition") value = condition(ticket);
    else if (column === "severity") {
      const index = severityRanks.indexOf(ticket.severity.trim().toLowerCase());
      value = index < 0 ? null : Math.floor(index / 2);
    }
    else if (column === "opened_at" || column === "servicenow_updated_at" || column === "closed_at") {
      const date = ticket[column]?.trim() ?? "";
      const timestamp = parseDashboardTimestamp(/^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date} 00:00` : date);
      value = Number.isFinite(timestamp) ? timestamp : null;
    } else value = metadataValue?.(ticket, column)?.trim() || null;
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
  const groups = filters.assignedGroups.length
    ? getManagementGroups(filters).filter(({ id }) => filters.assignedGroups.includes(id))
    : [];
  return tickets.filter((ticket) =>
    (includeClosed || !isCompletedTicket(ticket))
    && (!groups.length || groups.some((group) => matchesAssignedGroup(ticket, group)))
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
    && (!filters.condition || getTicketCondition(ticket, filters.ticketConditions, now, filters) === filters.condition)
    && (!filters.monitoringFlag || ticket.monitoring_flags[filters.monitoringFlag])
    && (!filters.module || ticket.nova_module === filters.module)
  ).filter((ticket) => {
    if (!search) return true;
    const action = getNextAction(ticket, filters, now);
    return [
      ...TICKET_SEARCH_FIELDS.map((field) => ticket[field]),
      action.text,
      ticket.l2_monitoring_status,
      ticket.attention_reasons.join(" "),
    ].some((value) => value?.toLocaleLowerCase("it").includes(search));
  });
}

export function groupTicketsByCondition(tickets: MonitoredTicket[], rules = DEFAULT_TICKET_CONDITIONS, now = Date.now(), configuration: NextActionConfiguration = {}) {
  const groups = new Map<string, MonitoredTicket[]>(rules.map(({ label }) => [label, []]));
  for (const ticket of tickets) {
    const condition = findTicketCondition(ticket, rules, now, configuration)?.label ?? "Senza condizione";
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

export function groupTicketsByManagement(tickets: MonitoredTicket[], groups: ManagementGroup[]): [string, MonitoredTicket[]][] {
  const grouped: [string, MonitoredTicket[]][] = groups.map(({ label }) => [label, []]);
  const unassigned: MonitoredTicket[] = [];
  for (const ticket of tickets) {
    const index = groups.findIndex((group) => matchesAssignedGroup(ticket, group));
    const destination = grouped[index]?.[1] ?? unassigned;
    destination.push(ticket);
  }
  return [...grouped, ["Senza gruppo di gestione", unassigned]];
}

export const TICKET_STATUSES = [
  "new",
  "preliminary_check",
  "l2_analysis",
  "waiting_user",
  "waiting_l1",
  "escalated_l3",
  "awaiting_release",
  "awaiting_l2_verification",
  "retest_planned",
  "verification_ko",
  "verification_ok",
  "closed",
] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type TicketSource = "demo" | "manual" | "servicenow" | "superseded";

export interface OperatorType {
  id: string;
  label: string;
}
export type VerificationOutcome = "OK" | "KO";
export type NextActionStatus = "regular" | "overdue" | "missing" | "incomplete";
export const MONITORING_FLAGS = [
  "action_overdue",
  "action_missing",
  "planning_incomplete",
  "waiting_l3",
  "waiting_l2_verification",
  "retest_due_today",
  "retest_overdue",
  "next_check_reminder",
  "verification_failed",
  "inactive_ticket",
] as const;
export type MonitoringFlag = (typeof MONITORING_FLAGS)[number];

export interface MonitoringFlags extends Record<MonitoringFlag, boolean> {}

export const STATUS_LABELS: Record<TicketStatus, string> = {
  new: "Da prendere in carico",
  preliminary_check: "In verifica preliminare",
  l2_analysis: "In analisi L2",
  waiting_user: "In attesa utente",
  waiting_l1: "In attesa L1",
  escalated_l3: "Escalato L3",
  awaiting_release: "In attesa rilascio",
  awaiting_l2_verification: "In attesa verifica L2",
  retest_planned: "Retest pianificato",
  verification_ko: "Verifica KO",
  verification_ok: "Verifica OK",
  closed: "Chiuso",
};

export const ALLOWED_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  new: ["preliminary_check"],
  preliminary_check: ["l2_analysis", "waiting_user", "waiting_l1", "escalated_l3"],
  l2_analysis: ["waiting_user", "waiting_l1", "escalated_l3", "awaiting_l2_verification"],
  waiting_user: ["preliminary_check", "l2_analysis"],
  waiting_l1: ["l2_analysis"],
  escalated_l3: ["awaiting_release", "awaiting_l2_verification"],
  awaiting_release: ["awaiting_l2_verification"],
  awaiting_l2_verification: ["retest_planned"],
  retest_planned: [],
  verification_ko: ["l2_analysis", "escalated_l3", "retest_planned"],
  verification_ok: ["closed"],
  closed: [],
};

export interface Ticket {
  id: number;
  source: TicketSource;
  sys_id: string;
  number: string;
  title: string;
  description: string;
  site: string;
  nova_module: string;
  function_name: string;
  reporter: string;
  assignment_group: string;
  internal_group: string;
  distributor: string;
  contracts_ci: string;
  opened_at: string;
  category: string;
  subcategory: string;
  environment: string;
  impact: string;
  urgency: string;
  priority: string;
  severity: string;
  l2_assignee: string;
  servicenow_assigned_to: string;
  app_assigned_to: string;
  l3_group: string | null;
  escalated_at: string | null;
  ado_id: string | null;
  tcs_state?: string | null;
  tcs_state_synced_at?: string | null;
  tcs_state_sync_failed?: 0 | 1 | null;
  tcs_work_item_url?: string | null;
  sogei_work_item_id?: string | null;
  sogei_work_item_url?: string | null;
  sogei_detached_ids?: string | null;
  devops_pair_requires_relink?: 0 | 1 | null;
  sogei_state?: string | null;
  sogei_state_synced_at?: string | null;
  sogei_state_sync_failed?: 0 | 1 | null;
  release: string | null;
  next_action: string | null;
  quick_note?: string | null;
  highlighted?: 0 | 1;
  next_action_owner: string | null;
  next_action_category?: NextActionCategory | null;
  next_check_at: string | null;
  next_action_status: NextActionStatus;
  servicenow_status: string;
  servicenow_status_since?: string | null;
  servicenow_updated_at?: string | null;
  servicenow_journal?: string | null;
  tag?: string | null;
  l2_monitoring_status: TicketStatus;
  status_since: string;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
}

export const TICKET_SEARCH_FIELDS = [
  "number", "sys_id", "title", "description", "site", "nova_module", "function_name", "reporter",
  "assignment_group", "internal_group", "distributor", "contracts_ci", "category", "subcategory",
  "environment", "impact", "urgency", "priority", "severity", "servicenow_assigned_to",
  "servicenow_status", "servicenow_journal", "tag", "l2_assignee", "app_assigned_to", "l3_group",
  "ado_id", "sogei_work_item_id",
] as const satisfies readonly (keyof Ticket)[];

export interface ServiceNowRequestSnapshot {
  sys_id: string;
  number: string;
  title: string;
  description: string;
  opened_at: string;
  servicenow_updated_at?: string;
  servicenow_journal?: string;
  tag?: string;
  priority: string;
  urgency: string;
  state: string;
  requester: string;
  assignment_group: string;
  internal_group: string;
  distributor: string;
  assigned_to: string;
  contracts_ci: string;
}

export interface ServiceNowSnapshotResponse {
  imported_at: string | null;
  record_count: number;
  records: ServiceNowRequestSnapshot[];
}

export interface ServiceNowSnapshotChange {
  seen_in_earlier_import?: boolean;
  id: number;
  sys_id: string;
  number: string;
  change_type: "created" | "updated";
  field_name: string | null;
  old_value: string | null;
  new_value: string | null;
}

export interface ServiceNowImportBatch {
  id: number;
  imported_at: string;
  source: "xlsx" | "service_now_api";
  record_count: number;
  created_count: number;
  changed_count: number;
  changes: ServiceNowSnapshotChange[];
}

export interface ServiceNowImportHistoryResponse {
  imports: ServiceNowImportBatch[];
  total: number;
}

export interface ClosedTicketHistoryEntry {
  id: number;
  reopenings?: number;
  number: string;
  title: string;
  description: string;
  nova_module: string;
  category: string;
  subcategory: string;
  severity: string;
  l2_assignee: string;
  opened_at: string;
  servicenow_updated_at?: string | null;
  contracts_ci?: string;
  sogei_work_item_id?: string | null;
  sogei_detached_ids?: string | null;
  closed_at: string | null;
  servicenow_status: string;
  l2_monitoring_status: TicketStatus;
  l3_group: string | null;
  ado_id: string | null;
  latest_verification_at: string | null;
  latest_verification_outcome: VerificationOutcome | null;
  latest_verification_notes: string | null;
}

export interface MonitoredTicket extends Ticket {
  service_sla?: ServiceTicketSla;
  monitoring_flags: MonitoringFlags;
  attention_reasons: string[];
}

export interface OperationalSummary {
  generated_at: string;
  configuration: {
    timezone: string;
    inactive_after_hours: number;
    waiting_l3_after_hours: number;
    waiting_l2_verification_after_hours: number;
    next_check_reminder_hours: number;
    retest_overdue_grace_hours: number;
  };
  open_l2: number;
  action_overdue: number;
  action_missing: number;
  planning_incomplete: number;
  waiting_l3: number;
  waiting_l2_verification: number;
  retest_due_today: number;
  retest_overdue: number;
  next_check_reminder: number;
  verification_failed: number;
  inactive_ticket: number;
}

export const DASHBOARD_CARD_FIELDS = [
  "number", "priority", "urgency", "reporter", "servicenow_status", "assignment_group",
  "internal_group", "distributor", "servicenow_assigned_to", "title", "description", "opened_at", "contracts_ci",
  "servicenow_status_since", "servicenow_updated_at", "sogei_state", "tcs_state", "app_assigned_to", "highlighted", "reopened", "tag",
] as const satisfies readonly (keyof Ticket | "reopened")[];
export const DASHBOARD_CARD_BASES = ["all", "open", "overdue", "retest", "planning"] as const;
export const DASHBOARD_CARD_DATE_FIELDS = ["opened_at", "servicenow_status_since", "servicenow_updated_at"] as const satisfies readonly (typeof DASHBOARD_CARD_FIELDS[number])[];
export const DASHBOARD_CARD_DATE_REFERENCE_TODAY = "today";
export const DASHBOARD_CARD_DATE_REFERENCE_NOW = "now";

export function splitServiceNowTags(value?: string | null): string[] {
  return [...new Set((value ?? "").split(/[,;|\r\n]+/).map((tag) => tag.trim()).filter(Boolean))];
}

export function serviceNowTagCode(value: string): string {
  const code = value.trim().normalize("NFC").toUpperCase().replace(/\s+/g, " ");
  return code === "NO GAR" ? "NO_GAR" : code;
}

const romeOffset = new Intl.DateTimeFormat("en", { timeZone: "Europe/Rome", timeZoneName: "longOffset" });
const dashboardCalendar = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", dateStyle: "short" });

export function dashboardCalendarDate(timestamp: number): string {
  return dashboardCalendar.format(timestamp);
}

export function parseDashboardTimestamp(value: string): number {
  const iso = value.trim().replace(/^(\d{2})\/(\d{2})\/(\d{4})(?= )/, "$3-$2-$1").replace(" ", "T");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(iso)) return NaN;
  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(iso)) return Date.parse(iso);

  const wallTime = Date.parse(`${iso}Z`);
  if (!Number.isFinite(wallTime) || new Date(wallTime).toISOString().slice(0, 16) !== iso.slice(0, 16)) return NaN;
  const offsetAt = (timestamp: number) => {
    const zone = romeOffset.formatToParts(timestamp).find(({ type }) => type === "timeZoneName")?.value;
    const offset = /GMT([+-])(\d{2}):(\d{2})/.exec(zone ?? "");
    return offset ? (offset[1] === "-" ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3])) * 60_000 : 0;
  };
  const timestamp = wallTime - offsetAt(wallTime);
  const adjusted = wallTime - offsetAt(timestamp);
  return adjusted + offsetAt(adjusted) === wallTime ? adjusted : NaN;
}
export const DASHBOARD_CARD_OPERATORS = ["equals", "not_equals", "contains", "empty", "not_empty", "greater_than", "less_than", "older_than_days", "any_value", "current_operator"] as const;
export const DASHBOARD_CARD_ASSIGNEE_FIELDS = ["app_assigned_to", "servicenow_assigned_to"] as const;
export const DASHBOARD_CARD_MATCH_MODES = ["all", "any"] as const;
export const DASHBOARD_CARD_COLORS = ["auto", "blue", "red", "yellow", "green"] as const;
export const DASHBOARD_CARD_BACKGROUNDS = [...DASHBOARD_CARD_COLORS, "white"] as const;
export const DASHBOARD_CARD_SIZES = ["small", "medium", "large"] as const;
export const MAX_DASHBOARD_CARDS = 24;
export const MAX_DASHBOARD_CARD_RULES = 12;

export interface DashboardCardRule {
  field: typeof DASHBOARD_CARD_FIELDS[number];
  operator: typeof DASHBOARD_CARD_OPERATORS[number];
  value: string;
  relative?: {
    amount: string;
    unit: "hours" | "days";
    direction: "before" | "after";
    reference: "now" | "servicenow_updated_at";
  };
}

export interface DashboardCardConfiguration {
  id: string;
  label: string;
  color: typeof DASHBOARD_CARD_COLORS[number];
  background?: typeof DASHBOARD_CARD_BACKGROUNDS[number];
  base: typeof DASHBOARD_CARD_BASES[number];
  includeMevAndCompleted?: boolean;
  includeMev?: boolean;
  includeCompleted?: boolean;
  size?: typeof DASHBOARD_CARD_SIZES[number];
  row?: number;
  position?: number;
  match: typeof DASHBOARD_CARD_MATCH_MODES[number];
  rules: DashboardCardRule[];
}

export const DEFAULT_DASHBOARD_CARDS: DashboardCardConfiguration[] = [
  { id: "overdue", label: "Controlli scaduti", color: "auto", base: "all", match: "all", rules: [] },
  { id: "retest", label: "Retest oggi", color: "auto", base: "all", match: "all", rules: [] },
  { id: "planning", label: "Da pianificare", color: "auto", base: "all", match: "all", rules: [] },
  { id: "open", label: "Ticket aperti", color: "auto", base: "all", match: "all", rules: [] },
];

export const QUEUE_CARD_IDS = ["queue-all", "queue-work", "queue-highlighted", "queue-mine"] as const;
export const DEFAULT_QUEUE_CARDS: DashboardCardConfiguration[] = [
  { id: "queue-all", label: "Tutti gli aperti", color: "auto", base: "all", match: "all", rules: [] },
  { id: "queue-work", label: "Da lavorare", color: "auto", base: "all", match: "all", rules: [
    { field: "servicenow_status", operator: "not_equals", value: "Attesa Utente" },
    { field: "servicenow_status", operator: "not_equals", value: "Attesa Distributore" },
  ] },
  { id: "queue-highlighted", label: "In evidenza", color: "auto", base: "all", includeMev: true, includeCompleted: true, match: "all", rules: [
    { field: "highlighted", operator: "equals", value: "1" },
  ] },
  { id: "queue-mine", label: "Le mie attività", color: "auto", base: "all", match: "any", rules: [
    { field: "app_assigned_to", operator: "current_operator", value: "" },
    { field: "servicenow_assigned_to", operator: "current_operator", value: "" },
  ] },
];

export const MAX_TICKET_CONDITIONS = 24;

export const NEXT_ACTION_CATEGORIES = ["test", "follow_up", "wait"] as const;
export const MAX_NEXT_ACTION_RULES = 24;
export type NextActionCategory = (typeof NEXT_ACTION_CATEGORIES)[number];
export const NEXT_ACTION_CATEGORY_LABELS: Record<NextActionCategory, string> = {
  test: "Eseguire test",
  follow_up: "Sollecitare",
  wait: "Attendere riscontro",
};

export type TicketConditionCriterionWithValue =
  | { field: "status" | "distributor" | "assignmentGroup" | "internalGroup" | "tcsState"; value: string }
  | { field: "assignedTo" | "contractsCi"; value: "empty" | "not_empty" }
  | { field: "l2Status"; value: TicketStatus[] }
  | { field: "minHoursInStatus" | "minHoursInL2Status"; value: number };

export type LegacyTicketConditionCriterion = TicketConditionCriterionWithValue
  | { field: TicketConditionCriterionWithValue["field"]; value: null; operator?: "empty" };

export type TicketConditionCriterion = LegacyTicketConditionCriterion | DashboardCardRule | { field: "card"; value: string };

export function isSharedConditionCriterion(criterion: TicketConditionCriterion): criterion is Exclude<TicketConditionCriterion, LegacyTicketConditionCriterion> {
  return criterion.field === "card" || (criterion.value !== null && "operator" in criterion);
}

export interface TicketConditionRule {
  criteria?: TicketConditionCriterion[];
  match?: DashboardCardConfiguration["match"];
  nextAction?: string;
  nextActionCategory?: NextActionCategory;
  id: string;
  label: string;
  status: string;
  distributor: string;
  assignmentGroup: string;
  internalGroup: string;
  assignedTo: "any" | "empty" | "not_empty";
  contractsCi?: "any" | "empty" | "not_empty";
  tcsState?: string;
  l2Statuses?: TicketStatus[];
  minHoursInStatus?: number;
}

export function getTicketConditionCriteria(rule: TicketConditionRule): TicketConditionCriterion[] {
  if (rule.criteria) return rule.criteria;
  const criteria: TicketConditionCriterion[] = [];
  for (const field of ["status", "distributor", "assignmentGroup", "internalGroup", "tcsState"] as const) {
    const value = rule[field];
    if (value) criteria.push({ field, value });
  }
  for (const field of ["assignedTo", "contractsCi"] as const) {
    const value = rule[field];
    if (value && value !== "any") criteria.push({ field, value });
  }
  if (rule.l2Statuses?.length) criteria.push({ field: "l2Status", value: rule.l2Statuses });
  if (rule.minHoursInStatus !== undefined) criteria.push({
    field: rule.l2Statuses?.length ? "minHoursInL2Status" : "minHoursInStatus",
    value: rule.minHoursInStatus,
  });
  return criteria;
}

export type NextActionCriterion = DashboardCardRule | { field: "condition"; value: string } | { field: "card"; value: string };

export interface NextActionRule {
  id: string;
  text: string;
  category?: NextActionCategory;
  match: DashboardCardConfiguration["match"];
  rules: NextActionCriterion[];
}

export function nextActionsFromConditions(conditions: TicketConditionRule[]): NextActionRule[] {
  return conditions.flatMap(({ id, nextAction, nextActionCategory }) => nextAction?.trim() ? [{
    id, text: nextAction.trim(), category: nextActionCategory, match: "all",
    rules: [{ field: "condition", value: id }],
  }] : []);
}

export const EMPTY_TICKET_CONDITION = {
  status: "",
  distributor: "",
  assignmentGroup: "",
  internalGroup: "",
  assignedTo: "any",
} as const;

export const TCS_TEST_CONDITION: TicketConditionRule = {
  ...EMPTY_TICKET_CONDITION, id: "tcs-ready-for-test", label: "DA TESTARE", contractsCi: "not_empty", tcsState: "Resolved",
};

export const MONITOR_TICKET_CONDITION: TicketConditionRule = {
  ...EMPTY_TICKET_CONDITION, id: "monitor", label: "DA MONITORARE",
  status: "Attesa Distributore", minHoursInStatus: 24,
};

export interface DevOpsStateSyncIssue {
  ticketNumber: string;
  workItemId: string;
  reason: string;
}

export interface DevOpsTagCheck {
  ticketId: number;
  ticketNumber: string;
  closed: boolean;
  systems: Array<{
    system: "TCS" | "SOGEI";
    workItemId: string;
    missing: string[];
    controlTag?: string;
    incorrectWarrantyTag?: string;
    error?: string;
  }>;
}

export interface DevOpsDataCheck {
  ticketId: number;
  ticketNumber: string;
  priority: string;
  assignmentGroup: string;
  systems: Array<{
    system: "TCS" | "SOGEI";
    workItemId: number;
    differences: Array<{ field: "severity" | "workItemType"; actual: string | null; expected: string }>;
    error?: string;
  }>;
}

export interface DevOpsStateSyncResult {
  updated: number;
  failed: number;
  failure: string | null;
  issues?: DevOpsStateSyncIssue[];
  removed?: DevOpsStateSyncIssue[];
}

export function extractSogeiId(contractsCi: string): string | undefined {
  return contractsCi.match(/\]\s*[:=-]?\s*(\d+)/)?.[1] ?? contractsCi.match(/\d+/)?.[0];
}

export const DEFAULT_TICKET_CONDITIONS: TicketConditionRule[] = [
  { ...EMPTY_TICKET_CONDITION, id: "closed", label: "CHIUSO", status: "Completato" },
  TCS_TEST_CONDITION,
  MONITOR_TICKET_CONDITION,
  { ...EMPTY_TICKET_CONDITION, id: "sogei", label: "IN RILASCIO SOGEI", distributor: "SOGEI" },
  { ...EMPTY_TICKET_CONDITION, id: "tcs", label: "IN RILASCIO TCS", distributor: "TELECONSYS Spa" },
  { ...EMPTY_TICKET_CONDITION, id: "l1", label: "IN LAVORAZIONE (L1)", assignmentGroup: "ASSISTENZA NOVA L1 ADS", assignedTo: "not_empty" },
  { ...EMPTY_TICKET_CONDITION, id: "intake", label: "DA PRENDERE IN CARICO (L2)", assignmentGroup: "ASSISTENZA NOVA L1 ADS", assignedTo: "empty" },
  { ...EMPTY_TICKET_CONDITION, id: "l3", label: "IN GESTIONE L3", internalGroup: "NOVA L3 ADS" },
  { ...EMPTY_TICKET_CONDITION, id: "l2", label: "IN LAVORAZIONE L2", assignmentGroup: "ASSISTENZA NOVA L2 ADS", status: "Attivo" },
];

export const SLA_MONITORING_STATES = ["targetExceeded", "within", "risk", "reached", "exceeded", "unavailable"] as const;
export const OPERATIONAL_ELAPSED_FIELDS = ["lastActivity", "serviceNowStatus", "operationalStatus"] as const;
export type OperationalPriorityCriterion = NextActionCriterion
  | { field: "slaPhase"; indicator: "TRRA" | "TROI"; value: ServiceSlaPhase["status"] }
  | { field: "elapsedHours"; from: typeof OPERATIONAL_ELAPSED_FIELDS[number]; value: number }
  | { field: "sla"; indicator: "TRRA" | "TROI"; value: typeof SLA_MONITORING_STATES[number] }
  | { field: "nextAction"; value: string };

export interface OperationalPriorityRule {
  id: string;
  label: string;
  color: typeof DASHBOARD_CARD_COLORS[number];
  match: DashboardCardConfiguration["match"];
  criteria: OperationalPriorityCriterion[];
}

export interface WorkQueueGroup {
  id: string;
  label: string;
  color: OperationalPriorityRule["color"];
}

export interface WorkRule extends OperationalPriorityRule {
  groupId?: string;
  suggestedAction?: string;
  actionCategory?: NextActionCategory;
}

export interface OperationalConfiguration {
  workQueueGroups?: WorkQueueGroup[];
  workRules?: WorkRule[];
  alertRules?: OperationalPriorityRule[];
  operationalPriorities?: OperationalPriorityRule[];
  serviceSla?: ServiceSlaConfiguration;
  ticketConditions?: TicketConditionRule[];
  nextActionRules?: NextActionRule[];
  sogeiTicketUrlBase: string;
  groupCardFilters: OperationalGroupCardFilters;
  groupCardFilterModes: OperationalGroupCardFilterModes;
  managementGroups?: ManagementGroup[];
  dashboardCards: DashboardCardConfiguration[];
  queueCards?: DashboardCardConfiguration[];
  azureDevOps: AzureDevOpsConfiguration;
  azureDevOpsSogei?: AzureDevOpsConfiguration;
  thresholds: {
    inactiveAfterHours: number;
    waitingL3AfterHours: number;
    waitingL2VerificationAfterHours: number;
    nextCheckReminderHours: number;
    retestOverdueGraceHours: number;
  };
  updatedAt: string | null;
}

export interface ServiceSlaConfiguration {
  profile: "unconfirmed" | "standard" | "premium";
  workStart: string;
  workEnd: string;
  saturdayStart: string;
  saturdayEnd: string;
  holidays: string[];
  troiCategoryByPriority: Partial<Record<string, 1 | 2 | 3 | 4>>;
  thresholdsByPriority: Record<string, ServiceSlaPriorityThresholds>;
}

export interface ServiceSlaPriorityThresholds {
  trraTargetHours: number;
  trraMaxHours: number;
  troiTargetHours: number;
  troiMaxHours: number;
}

export const DEFAULT_SERVICE_SLA_THRESHOLDS: Record<string, ServiceSlaPriorityThresholds> = {
  "1 - Critical": { trraTargetHours: 4, trraMaxHours: 8, troiTargetHours: 8, troiMaxHours: 20 },
  "2 - High": { trraTargetHours: 4, trraMaxHours: 8, troiTargetHours: 12, troiMaxHours: 24 },
  "3 - Moderate": { trraTargetHours: 4, trraMaxHours: 8, troiTargetHours: 24, troiMaxHours: 36 },
  "4 - Low": { trraTargetHours: 4, trraMaxHours: 8, troiTargetHours: 48, troiMaxHours: 60 },
};

export const PREMIUM_SERVICE_SLA_THRESHOLDS: Record<string, ServiceSlaPriorityThresholds> = {
  "1 - Critical": { trraTargetHours: 3, trraMaxHours: 6, troiTargetHours: 8, troiMaxHours: 0 },
  "2 - High": { trraTargetHours: 3, trraMaxHours: 6, troiTargetHours: 16, troiMaxHours: 0 },
  "3 - Moderate": { trraTargetHours: 3, trraMaxHours: 6, troiTargetHours: 12, troiMaxHours: 24 },
  "4 - Low": { trraTargetHours: 3, trraMaxHours: 6, troiTargetHours: 24, troiMaxHours: 36 },
};

export const DEFAULT_SERVICE_SLA: ServiceSlaConfiguration = {
  profile: "unconfirmed", workStart: "08:00", workEnd: "20:00",
  saturdayStart: "08:00", saturdayEnd: "14:00", holidays: [],
  troiCategoryByPriority: {}, thresholdsByPriority: DEFAULT_SERVICE_SLA_THRESHOLDS,
};

export interface ServiceSlaPhase {
  indicator: "TRRA" | "TROI";
  observedHours: number;
  elapsedHours: number | null;
  targetHours: number | null;
  maxHours: number | null;
  remainingHours: number | null;
  status: "running" | "paused" | "finished";
  incompleteStart: boolean;
  startSource?: "import" | "opening";
}

export interface ServiceTicketSla {
  phases: ServiceSlaPhase[];
  reopenings: number;
  reopened?: boolean;
  firstObservation: string | null;
  observedReappearances?: number;
}

export interface OperationalGroupCardFilter {
  assignment_group: string;
  internal_group: string;
  distributor: string;
}

export type OperationalGroupFilterMode = "equals" | "not_null" | "or" | "and";

export interface OperationalGroupFilterModes {
  assignment_group: OperationalGroupFilterMode;
  internal_group: OperationalGroupFilterMode;
  distributor: OperationalGroupFilterMode;
}

export type OperationalGroupCardFilters = Record<"L1" | "L2" | "L3", OperationalGroupCardFilter>;
export type OperationalGroupCardFilterModes = Record<"L1" | "L2" | "L3", OperationalGroupFilterModes>;

export const MANAGEMENT_GROUP_FIELDS = ["assignment_group", "internal_group", "distributor"] as const;
export const MAX_MANAGEMENT_GROUPS = 24;
export interface ManagementGroup {
  id: string;
  label: string;
  match: "all" | "any";
  criteria: {
    field: typeof MANAGEMENT_GROUP_FIELDS[number];
    operator: OperationalGroupFilterMode | "empty";
    value: string;
  }[];
}

export interface AzureDevOpsConfiguration {
  projectUrl: string;
  workItemType: string;
  areaPath?: string;
  iterationPath?: string;
  fieldMappings: {
    title: string;
    reproSteps: string;
    severity: string;
    tags: string;
  };
  tags: string;
  severityMapping: {
    "1": string;
    "2": string;
    "3": string;
    "4": string;
  };
}

export interface DevOpsPairResult {
  linked: boolean;
  tcs: { id: string; url: string } | null;
  sogei: { id: string; url: string } | null;
  error?: string;
}

export interface TicketDevOpsImage {
  id: string;
  name: string;
}

export interface OperationalConfigurationEvent {
  id: number;
  previousConfiguration: Omit<OperationalConfiguration, "updatedAt">;
  newConfiguration: Omit<OperationalConfiguration, "updatedAt">;
  actor: string;
  createdAt: string;
}

export interface Verification {
  id: number;
  ticket_id: number;
  verification_type: string;
  verified_at: string;
  environment: string;
  executor: string;
  outcome: VerificationOutcome;
  notes: string;
  evidence: string | null;
  user_confirmed: boolean;
}

export interface TicketEvent {
  id: number;
  ticket_id: number;
  event_type: string;
  from_l2_monitoring_status: TicketStatus | null;
  to_l2_monitoring_status: TicketStatus | null;
  description: string;
  actor: string;
  created_at: string;
  source?: "servicenow" | "application";
  field_name?: string | null;
}

export interface DashboardSummary {
  open_l2: number;
  new_tickets: number;
  at_l3: number;
  stale_over_24h: number;
  awaiting_l2_verification: number;
  retests_today: number;
  verification_ko: number;
  without_next_action: number;
  queues: Record<string, Ticket[]>;
}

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
export type VerificationOutcome = "OK" | "KO";
export type NextActionStatus = "regular" | "overdue" | "missing" | "incomplete";
export type SlaLevel = "Critical" | "High" | "Medium" | "Low";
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
  "sla_at_risk",
  "sla_breached",
] as const;
export type MonitoringFlag = (typeof MONITORING_FLAGS)[number];

export interface MonitoringFlags extends Record<MonitoringFlag, boolean> {}

export interface SlaMetrics {
  mode: "DEMO";
  configured: boolean;
  level: SlaLevel | null;
  target_hours: number | null;
  elapsed_hours: number | null;
  remaining_hours: number | null;
  consumed_percent: number | null;
  due_at: string | null;
  at_risk: boolean;
  breached: boolean;
}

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
  l3_group: string | null;
  escalated_at: string | null;
  ado_id: string | null;
  release: string | null;
  next_action: string | null;
  next_action_owner: string | null;
  next_check_at: string | null;
  next_action_status: NextActionStatus;
  sla_due_at: string;
  servicenow_status: string;
  l2_monitoring_status: TicketStatus;
  status_since: string;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
}

export interface ServiceNowRequestSnapshot {
  sys_id: string;
  number: string;
  title: string;
  description: string;
  opened_at: string;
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
  number: string;
  title: string;
  description: string;
  nova_module: string;
  category: string;
  subcategory: string;
  severity: string;
  l2_assignee: string;
  opened_at: string;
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
  monitoring_flags: MonitoringFlags;
  sla_metrics: SlaMetrics;
  operational_attention_score: number;
  attention_reasons: string[];
}

export interface OperationalSummary {
  generated_at: string;
  monitoring_mode: "DEMO";
  configuration: {
    timezone: string;
    inactive_after_hours: number;
    waiting_l3_after_hours: number;
    waiting_l2_verification_after_hours: number;
    next_check_reminder_hours: number;
    retest_overdue_grace_hours: number;
    sla_risk_threshold_percent: number;
    sla_target_hours: Record<SlaLevel, number>;
    attention_score_weights: Record<MonitoringFlag, number>;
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
  sla_demo_at_risk: number;
  sla_demo_breached: number;
}

export interface OperationalConfiguration {
  sogeiTicketUrlBase: string;
  groupCardFilters: OperationalGroupCardFilters;
  groupCardFilterModes: OperationalGroupCardFilterModes;
  azureDevOps: AzureDevOpsConfiguration;
  thresholds: {
    inactiveAfterHours: number;
    waitingL3AfterHours: number;
    waitingL2VerificationAfterHours: number;
    nextCheckReminderHours: number;
    retestOverdueGraceHours: number;
  };
  attentionScoreWeights: Record<MonitoringFlag, number>;
  updatedAt: string | null;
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

export interface AzureDevOpsConfiguration {
  projectUrl: string;
  workItemType: string;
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
}

export interface DashboardSummary {
  open_l2: number;
  new_tickets: number;
  at_l3: number;
  stale_over_24h: number;
  awaiting_l2_verification: number;
  retests_today: number;
  sla_at_risk: number;
  verification_ko: number;
  without_next_action: number;
  queues: Record<string, Ticket[]>;
}

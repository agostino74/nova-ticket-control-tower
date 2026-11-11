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
export type VerificationOutcome = "OK" | "KO";
export type NextActionStatus = "regular" | "overdue" | "missing" | "incomplete";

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
  sys_id: string;
  number: string;
  title: string;
  description: string;
  site: string;
  nova_module: string;
  function_name: string;
  reporter: string;
  opened_at: string;
  category: string;
  subcategory: string;
  environment: string;
  impact: string;
  urgency: string;
  priority: string;
  severity: string;
  l2_assignee: string;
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

import type {
  MonitoringFlag,
  MonitoringFlags,
  MonitoredTicket,
  NextActionStatus,
  OperationalConfiguration,
  SlaMetrics,
  Ticket,
  VerificationOutcome,
} from "@nova/shared";
import { MONITORING_CONFIG, evaluateSla } from "../config/sla";
import { getDefaultOperationalConfiguration } from "../config/operational";

type OperationalConfigValues = Omit<OperationalConfiguration, "updatedAt">;

const localDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: MONITORING_CONFIG.timezone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const attentionReasons: Array<{ flag: MonitoringFlag; reason: string }> = [
  { flag: "sla_breached", reason: "SLA DEMO superato" },
  { flag: "verification_failed", reason: "Verifica KO" },
  { flag: "waiting_l2_verification", reason: "Verifica L2 richiesta" },
  { flag: "action_overdue", reason: "Azione scaduta" },
  { flag: "sla_at_risk", reason: "SLA DEMO a rischio" },
  { flag: "inactive_ticket", reason: "Ticket inattivo" },
  { flag: "waiting_l3", reason: "Attesa risposta L3" },
  { flag: "retest_due_today", reason: "Retest previsto oggi" },
  { flag: "retest_overdue", reason: "Retest pianificato scaduto" },
  { flag: "next_check_reminder", reason: "Promemoria prossimo controllo" },
  { flag: "action_missing", reason: "Prossima azione mancante" },
  { flag: "planning_incomplete", reason: "Pianificazione incompleta" },
];

function dateKeyInTimezone(value: string): string | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = localDateFormatter.formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function todayInTimezone(now: number): string {
  return dateKeyInTimezone(new Date(now).toISOString()) ?? "";
}

export function classifyNextAction(
  ticket: Pick<Ticket, "next_action" | "next_action_owner" | "next_check_at" | "l2_monitoring_status">,
  now = Date.now(),
): NextActionStatus {
  if (!ticket.next_action?.trim()) return "missing";
  const nextCheckAt = ticket.next_check_at ? Date.parse(ticket.next_check_at) : Number.NaN;
  if (ticket.l2_monitoring_status !== "closed" && Number.isFinite(nextCheckAt) && nextCheckAt < now) return "overdue";
  if (!ticket.next_action_owner?.trim() || !Number.isFinite(nextCheckAt)) return "incomplete";
  return "regular";
}

export function monitorTicket(
  ticket: Ticket,
  now = Date.now(),
  lastVerificationOutcome: VerificationOutcome | null = null,
  config: OperationalConfigValues = getDefaultOperationalConfiguration(),
): MonitoredTicket {
  const nextActionStatus = classifyNextAction(ticket, now);
  const sla: SlaMetrics = ticket.source === "servicenow"
    ? {
      mode: MONITORING_CONFIG.mode,
      configured: false,
      level: null,
      target_hours: null,
      elapsed_hours: null,
      remaining_hours: null,
      consumed_percent: null,
      due_at: null,
      at_risk: false,
      breached: false,
    }
    : evaluateSla(ticket, now);
  const lastActivityAt = Date.parse(ticket.last_activity_at);
  const inactiveAfterMs = config.thresholds.inactiveAfterHours * 60 * 60 * 1000;
  const statusSince = Date.parse(ticket.status_since);
  const waitingHours = Number.isFinite(statusSince) ? Math.max(0, (now - statusSince) / 3_600_000) : 0;
  const nextCheckAt = ticket.next_check_at ? Date.parse(ticket.next_check_at) : Number.NaN;
  const retestOverdue = ticket.l2_monitoring_status === "retest_planned"
    && Number.isFinite(nextCheckAt)
    && now >= nextCheckAt + config.thresholds.retestOverdueGraceHours * 3_600_000;
  const reminderDue = ticket.l2_monitoring_status !== "closed"
    && Number.isFinite(nextCheckAt)
    && nextCheckAt > now
    && nextCheckAt - now <= config.thresholds.nextCheckReminderHours * 3_600_000;
  const dueToday = ticket.l2_monitoring_status === "retest_planned"
    && Boolean(ticket.next_check_at)
    && dateKeyInTimezone(ticket.next_check_at!) === todayInTimezone(now);
  const flags: MonitoringFlags = {
    action_overdue: nextActionStatus === "overdue",
    action_missing: nextActionStatus === "missing",
    planning_incomplete: nextActionStatus === "incomplete",
    waiting_l3: (ticket.l2_monitoring_status === "escalated_l3" || ticket.l2_monitoring_status === "awaiting_release")
      && waitingHours >= config.thresholds.waitingL3AfterHours,
    waiting_l2_verification: ticket.l2_monitoring_status === "awaiting_l2_verification"
      && waitingHours >= config.thresholds.waitingL2VerificationAfterHours,
    retest_due_today: dueToday,
    retest_overdue: retestOverdue,
    next_check_reminder: reminderDue,
    verification_failed: ticket.l2_monitoring_status === "verification_ko" || lastVerificationOutcome === "KO",
    inactive_ticket: ticket.l2_monitoring_status !== "closed"
      && Number.isFinite(lastActivityAt)
      && now - lastActivityAt >= inactiveAfterMs,
    sla_at_risk: sla.at_risk,
    sla_breached: sla.breached,
  };
  const operationalAttentionScore = attentionReasons.reduce((score, item) =>
    score + (flags[item.flag] ? config.attentionScoreWeights[item.flag] : 0), 0);

  return {
    ...ticket,
    next_action_status: nextActionStatus,
    monitoring_flags: flags,
    sla_metrics: sla,
    operational_attention_score: operationalAttentionScore,
    attention_reasons: attentionReasons.filter((item) => flags[item.flag]).map((item) => item.reason),
  };
}

export function buildOperationalSummary(
  tickets: MonitoredTicket[],
  now = Date.now(),
  config: OperationalConfigValues = getDefaultOperationalConfiguration(),
) {
  const openTickets = tickets.filter((ticket) => ticket.l2_monitoring_status !== "closed");
  const count = (flag: MonitoringFlag) => openTickets.filter((ticket) => ticket.monitoring_flags[flag]).length;
  return {
    generated_at: new Date(now).toISOString(),
    monitoring_mode: MONITORING_CONFIG.mode,
    configuration: {
      timezone: MONITORING_CONFIG.timezone,
      inactive_after_hours: config.thresholds.inactiveAfterHours,
      waiting_l3_after_hours: config.thresholds.waitingL3AfterHours,
      waiting_l2_verification_after_hours: config.thresholds.waitingL2VerificationAfterHours,
      next_check_reminder_hours: config.thresholds.nextCheckReminderHours,
      retest_overdue_grace_hours: config.thresholds.retestOverdueGraceHours,
      sla_risk_threshold_percent: MONITORING_CONFIG.slaRiskThresholdPercent,
      sla_target_hours: MONITORING_CONFIG.slaTargetHours,
      attention_score_weights: config.attentionScoreWeights,
    },
    open_l2: openTickets.length,
    action_overdue: count("action_overdue"),
    action_missing: count("action_missing"),
    planning_incomplete: count("planning_incomplete"),
    waiting_l3: count("waiting_l3"),
    waiting_l2_verification: count("waiting_l2_verification"),
    retest_due_today: count("retest_due_today"),
    retest_overdue: count("retest_overdue"),
    next_check_reminder: count("next_check_reminder"),
    verification_failed: count("verification_failed"),
    inactive_ticket: count("inactive_ticket"),
    sla_demo_at_risk: count("sla_at_risk"),
    sla_demo_breached: count("sla_breached"),
  };
}

export function getAttentionTickets(
  tickets: MonitoredTicket[],
  filters: {
    l2Assignee?: string;
    l2MonitoringStatus?: string;
    severity?: string;
    monitoringFlag?: MonitoringFlag;
  },
): MonitoredTicket[] {
  return tickets
    .filter((ticket) =>
      ticket.l2_monitoring_status !== "closed"
      && Object.values(ticket.monitoring_flags).some(Boolean))
    .filter((ticket) => !filters.l2Assignee || ticket.l2_assignee === filters.l2Assignee)
    .filter((ticket) => !filters.l2MonitoringStatus || ticket.l2_monitoring_status === filters.l2MonitoringStatus)
    .filter((ticket) => !filters.severity || ticket.severity === filters.severity)
    .filter((ticket) => !filters.monitoringFlag || ticket.monitoring_flags[filters.monitoringFlag])
    .sort((left, right) =>
      right.operational_attention_score - left.operational_attention_score
      || (left.sla_metrics.remaining_hours ?? Number.POSITIVE_INFINITY) - (right.sla_metrics.remaining_hours ?? Number.POSITIVE_INFINITY)
      || left.opened_at.localeCompare(right.opened_at)
      || left.id - right.id);
}

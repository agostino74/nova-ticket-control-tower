import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const slaLevels = ["Critical", "High", "Medium", "Low"] as const;
const priorityLevels = ["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"] as const;
const attentionWeightsSchema = z.object({
  sla_breached: z.number().nonnegative(),
  sla_at_risk: z.number().nonnegative(),
  waiting_l2_verification: z.number().nonnegative(),
  verification_failed: z.number().nonnegative(),
  action_overdue: z.number().nonnegative(),
  inactive_ticket: z.number().nonnegative(),
  waiting_l3: z.number().nonnegative(),
  retest_due_today: z.number().nonnegative(),
  action_missing: z.number().nonnegative(),
  planning_incomplete: z.number().nonnegative(),
}).strict();

const monitoringConfigSchema = z.object({
  mode: z.literal("DEMO"),
  timezone: z.string().min(1),
  inactiveAfterHours: z.number().positive(),
  slaRiskThresholdPercent: z.number().positive().max(100),
  slaTargetHours: z.object({
    Critical: z.number().positive(),
    High: z.number().positive(),
    Medium: z.number().positive(),
    Low: z.number().positive(),
  }).strict(),
  priorityToSlaLevel: z.object({
    "1 - Critical": z.enum(slaLevels),
    "2 - High": z.enum(slaLevels),
    "3 - Moderate": z.enum(slaLevels),
    "4 - Low": z.enum(slaLevels),
  }).strict(),
  attentionScoreWeights: attentionWeightsSchema,
}).strict();

export type SlaLevel = (typeof slaLevels)[number];
export type OperationalFlagName = keyof z.infer<typeof attentionWeightsSchema>;

const configPath = path.resolve(__dirname, "../../config/monitoring.demo.json");
export function loadMonitoringConfig(filename = configPath) {
  const configFile: unknown = JSON.parse(fs.readFileSync(filename, "utf8"));
  return monitoringConfigSchema.parse(configFile);
}

export const MONITORING_CONFIG = loadMonitoringConfig();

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

function getSlaTargetHours(priority: string): number | undefined {
  const level = MONITORING_CONFIG.priorityToSlaLevel[priority as (typeof priorityLevels)[number]];
  return level ? MONITORING_CONFIG.slaTargetHours[level] : undefined;
}

export function getSlaDueAt(openedAt: string, priority: string): string {
  const targetHours = getSlaTargetHours(priority);
  if (targetHours === undefined) throw new Error(`No DEMO SLA target configured for priority "${priority}".`);
  const openedAtMs = Date.parse(openedAt);
  if (!Number.isFinite(openedAtMs)) throw new Error(`Invalid ticket opening date "${openedAt}".`);
  return new Date(openedAtMs + targetHours * 60 * 60 * 1000).toISOString();
}

export function evaluateSla(
  ticket: { opened_at: string; updated_at: string; priority: string; l2_monitoring_status: string },
  now = Date.now(),
): SlaMetrics {
  const level = MONITORING_CONFIG.priorityToSlaLevel[ticket.priority as (typeof priorityLevels)[number]];
  const targetHours = level ? MONITORING_CONFIG.slaTargetHours[level] : undefined;
  const openedAtMs = Date.parse(ticket.opened_at);
  const endedAtMs = ticket.l2_monitoring_status === "closed" ? Date.parse(ticket.updated_at) : now;
  const elapsedHours = Number.isFinite(openedAtMs) && Number.isFinite(endedAtMs)
    ? Math.max(0, (endedAtMs - openedAtMs) / 3_600_000)
    : null;
  const configured = targetHours !== undefined && elapsedHours !== null;
  if (!configured || !level || elapsedHours === null || targetHours === undefined) {
    return {
      mode: MONITORING_CONFIG.mode,
      configured: false,
      level: level ?? null,
      target_hours: targetHours ?? null,
      elapsed_hours: elapsedHours,
      remaining_hours: null,
      consumed_percent: null,
      due_at: null,
      at_risk: false,
      breached: false,
    };
  }

  const consumedPercent = elapsedHours / targetHours * 100;
  const breached = elapsedHours >= targetHours;
  const remainingHours = targetHours - elapsedHours;
  return {
    mode: MONITORING_CONFIG.mode,
    configured: true,
    level,
    target_hours: targetHours,
    elapsed_hours: Math.round(elapsedHours * 100) / 100,
    remaining_hours: Math.round(remainingHours * 100) / 100,
    consumed_percent: Math.round(consumedPercent * 10) / 10,
    due_at: getSlaDueAt(ticket.opened_at, ticket.priority),
    at_risk: !breached && consumedPercent >= MONITORING_CONFIG.slaRiskThresholdPercent,
    breached,
  };
}

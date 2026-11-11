import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { z } from "zod";
import type {
  OperationalConfiguration,
  OperationalConfigurationEvent,
} from "@nova/shared";

const weight = z.number().finite().min(0).max(1000);
const weightsSchema = z.object({
  sla_breached: weight,
  sla_at_risk: weight,
  verification_failed: weight,
  action_overdue: weight,
  waiting_l2_verification: weight,
  inactive_ticket: weight,
  waiting_l3: weight,
  retest_due_today: weight,
  retest_overdue: weight,
  next_check_reminder: weight,
  action_missing: weight,
  planning_incomplete: weight,
}).strict();

const operationalConfigSchema = z.object({
  thresholds: z.object({
    inactiveAfterHours: z.number().finite().min(0).max(720),
    waitingL3AfterHours: z.number().finite().min(0).max(720),
    waitingL2VerificationAfterHours: z.number().finite().min(0).max(720),
    nextCheckReminderHours: z.number().finite().min(0).max(168),
    retestOverdueGraceHours: z.number().finite().min(0).max(720),
  }).strict(),
  attentionScoreWeights: weightsSchema,
}).strict();

export type OperationalConfigValues = z.infer<typeof operationalConfigSchema>;

const defaultConfigPath = path.resolve(__dirname, "../../config/operational.demo.json");
const configKey = "l2_operational";

export function loadDefaultOperationalConfiguration(filename = defaultConfigPath): OperationalConfigValues {
  const configFile: unknown = JSON.parse(fs.readFileSync(filename, "utf8"));
  return operationalConfigSchema.parse(configFile);
}

export function getDefaultOperationalConfiguration(): OperationalConfigValues {
  return loadDefaultOperationalConfiguration();
}

function readStoredConfig(db: Database.Database): { values: OperationalConfigValues; updatedAt: string | null } {
  const defaults = getDefaultOperationalConfiguration();
  db.prepare(`
    INSERT OR IGNORE INTO application_configuration (config_key, config_json, updated_at)
    VALUES (?, ?, NULL)
  `).run(configKey, JSON.stringify(defaults));
  const row = db.prepare(`
    SELECT config_json, updated_at FROM application_configuration WHERE config_key = ?
  `).get(configKey) as { config_json: string; updated_at: string | null };
  return { values: operationalConfigSchema.parse(JSON.parse(row.config_json)), updatedAt: row.updated_at };
}

export function getOperationalConfiguration(db: Database.Database): OperationalConfiguration {
  const { values, updatedAt } = readStoredConfig(db);
  return { ...values, updatedAt };
}

export function getOperationalConfigurationHistory(db: Database.Database): OperationalConfigurationEvent[] {
  const rows = db.prepare(`
    SELECT id, previous_value, new_value, actor, created_at
    FROM configuration_events WHERE config_key = ? ORDER BY id DESC LIMIT 10
  `).all(configKey) as Array<{
    id: number;
    previous_value: string;
    new_value: string;
    actor: string;
    created_at: string;
  }>;
  return rows.map((row) => ({
    id: row.id,
    previousConfiguration: operationalConfigSchema.parse(JSON.parse(row.previous_value)),
    newConfiguration: operationalConfigSchema.parse(JSON.parse(row.new_value)),
    actor: row.actor,
    createdAt: row.created_at,
  }));
}

export function saveOperationalConfiguration(
  db: Database.Database,
  input: unknown,
  actor = "Operatore L2",
): OperationalConfiguration {
  const newValues = operationalConfigSchema.parse(input);
  const savedAt = new Date().toISOString();
  db.transaction(() => {
    const previous = readStoredConfig(db).values;
    const previousJson = JSON.stringify(previous);
    const newJson = JSON.stringify(newValues);
    if (previousJson === newJson) return;
    db.prepare(`
      UPDATE application_configuration SET config_json = ?, updated_at = ? WHERE config_key = ?
    `).run(newJson, savedAt, configKey);
    db.prepare(`
      INSERT INTO configuration_events (config_key, previous_value, new_value, actor, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(configKey, previousJson, newJson, actor, savedAt);
  })();
  return getOperationalConfiguration(db);
}

export function resetOperationalConfiguration(db: Database.Database): OperationalConfiguration {
  return saveOperationalConfiguration(db, getDefaultOperationalConfiguration());
}

export { operationalConfigSchema };

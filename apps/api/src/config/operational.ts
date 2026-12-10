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

const groupCardFilterSchema = z.object({
  assignment_group: z.string().trim().max(255),
  internal_group: z.string().trim().max(255),
  distributor: z.string().trim().max(255),
}).strict();
const groupCardFilterModesSchema = z.object({
  assignment_group: z.enum(["equals", "not_null", "or", "and"]),
  internal_group: z.enum(["equals", "not_null", "or", "and"]),
  distributor: z.enum(["equals", "not_null", "or", "and"]),
}).strict();
const defaultGroupCardFilterModes = {
  L1: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
  L2: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
  L3: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
} as const;

function isAzureDevOpsProjectUrl(value: string): boolean {
  if (!value) return true;
  try {
    const url = new URL(value);
    const pathParts = url.pathname.split("/").filter(Boolean);
    const isDevOpsHost = url.hostname === "dev.azure.com" || url.hostname.endsWith(".visualstudio.com");
    const expectedPathParts = url.hostname === "dev.azure.com" ? 2 : 1;
    return url.protocol === "https:"
      && isDevOpsHost
      && pathParts.length === expectedPathParts
      && !url.username
      && !url.password
      && !url.search
      && !url.hash;
  } catch {
    return false;
  }
}

const fieldReference = z.string().trim().min(1).max(128).regex(
  /^[A-Za-z][A-Za-z0-9_.]*$/,
  "Inserire un riferimento campo Azure DevOps valido.",
);

const operationalConfigSchema = z.object({
  sogeiTicketUrlBase: z.string().trim().max(2048).default("").refine(
    (value) => value === "" || /^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?\/?$/i.test(value),
    "Inserire un URL base http o https valido senza query o frammento.",
  ),
  groupCardFilters: z.object({
    L1: groupCardFilterSchema,
    L2: groupCardFilterSchema,
    L3: groupCardFilterSchema,
  }).strict().default({
    L1: { assignment_group: "Assistenza Nova L1 ADS", internal_group: "", distributor: "" },
    L2: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "", distributor: "" },
    L3: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "Nova L3 ADS", distributor: "" },
  }),
  groupCardFilterModes: z.object({
    L1: groupCardFilterModesSchema,
    L2: groupCardFilterModesSchema,
    L3: groupCardFilterModesSchema,
  }).strict().default(defaultGroupCardFilterModes),
  azureDevOps: z.object({
    projectUrl: z.string().trim().max(2048).default("").refine(
      isAzureDevOpsProjectUrl,
      "Inserire l'URL HTTPS del progetto Azure DevOps (https://dev.azure.com/organizzazione/progetto).",
    ),
    workItemType: z.string().trim().min(1).max(64).default("Bug"),
    fieldMappings: z.object({
      title: fieldReference.default("System.Title"),
      reproSteps: fieldReference.default("Microsoft.VSTS.TCM.ReproSteps"),
      severity: fieldReference.default("Microsoft.VSTS.Common.Severity"),
      tags: fieldReference.default("System.Tags"),
    }).strict().default({
      title: "System.Title",
      reproSteps: "Microsoft.VSTS.TCM.ReproSteps",
      severity: "Microsoft.VSTS.Common.Severity",
      tags: "System.Tags",
    }),
    tags: z.string().trim().max(512).default("SERVICE_NOW, PRESIDIO_NOVA"),
    severityMapping: z.object({
      "1": z.string().trim().min(1).max(64).default("2 - High"),
      "2": z.string().trim().min(1).max(64).default("3 - Medium"),
      "3": z.string().trim().min(1).max(64).default("4 - Low"),
      "4": z.string().trim().min(1).max(64).default("4 - Low"),
    }).strict().default({
      "1": "2 - High",
      "2": "3 - Medium",
      "3": "4 - Low",
      "4": "4 - Low",
    }),
  }).strict().default({
    projectUrl: "",
    workItemType: "Bug",
    fieldMappings: {
      title: "System.Title",
      reproSteps: "Microsoft.VSTS.TCM.ReproSteps",
      severity: "Microsoft.VSTS.Common.Severity",
      tags: "System.Tags",
    },
    tags: "SERVICE_NOW, PRESIDIO_NOVA",
    severityMapping: {
      "1": "2 - High",
      "2": "3 - Medium",
      "3": "4 - Low",
      "4": "4 - Low",
    },
  }),
  thresholds: z.object({
    inactiveAfterHours: z.number().finite().min(0).max(720),
    waitingL3AfterHours: z.number().finite().min(0).max(720),
    waitingL2VerificationAfterHours: z.number().finite().min(0).max(720),
    nextCheckReminderHours: z.number().finite().min(0).max(168),
    retestOverdueGraceHours: z.number().finite().min(0).max(720),
  }).strict(),
  attentionScoreWeights: weightsSchema,
}).strict().superRefine((configuration, context) => {
  for (const group of ["L1", "L2", "L3"] as const) {
    for (const field of ["assignment_group", "internal_group", "distributor"] as const) {
      const mode = configuration.groupCardFilterModes[group][field];
      const value = configuration.groupCardFilters[group][field];
      if ((mode === "or" || mode === "and") && !value.split(/[,\n]+/).some((term) => term.trim())) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["groupCardFilters", group, field],
          message: "Inserire almeno un valore per gli operatori OR e AND.",
        });
      }
    }
  }
});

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

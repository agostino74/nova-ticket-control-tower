import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  DASHBOARD_CARD_BASES,
  MANAGEMENT_GROUP_FIELDS,
  MAX_MANAGEMENT_GROUPS,
  DASHBOARD_CARD_ASSIGNEE_FIELDS,
  DASHBOARD_CARD_COLORS,
  SLA_MONITORING_STATES,
  OPERATIONAL_ELAPSED_FIELDS,
  DASHBOARD_CARD_BACKGROUNDS,
  DASHBOARD_CARD_SIZES,
  DASHBOARD_CARD_DATE_FIELDS,
  DASHBOARD_CARD_DATE_REFERENCE_TODAY,
  DASHBOARD_CARD_DATE_REFERENCE_NOW,
  parseDashboardTimestamp,
  DASHBOARD_CARD_FIELDS,
  DASHBOARD_CARD_MATCH_MODES,
  DASHBOARD_CARD_OPERATORS,
  DEFAULT_DASHBOARD_CARDS,
  DEFAULT_QUEUE_CARDS,
  DEFAULT_SERVICE_SLA,
  DEFAULT_SERVICE_SLA_THRESHOLDS,
  PREMIUM_SERVICE_SLA_THRESHOLDS,
  QUEUE_CARD_IDS,
  DEFAULT_TICKET_CONDITIONS,
  MAX_TICKET_CONDITIONS,
  MAX_DASHBOARD_CARDS,
  MAX_DASHBOARD_CARD_RULES,
  NEXT_ACTION_CATEGORIES,
  TICKET_STATUSES,
  MAX_NEXT_ACTION_RULES,
  nextActionsFromConditions,
  type OperationalConfiguration,
  type OperationalConfigurationEvent,
} from "@nova/shared";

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

const azureDevOpsSchema = z.object({
  projectUrl: z.string().trim().max(2048).default("").refine(
    isAzureDevOpsProjectUrl,
    "Inserire l'URL HTTPS del progetto Azure DevOps (https://dev.azure.com/organizzazione/progetto).",
  ),
  workItemType: z.string().trim().min(1).max(64).default("Bug"),
  areaPath: z.string().trim().max(512).optional(),
  iterationPath: z.string().trim().max(512).optional(),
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
    "1": z.string().trim().min(1).max(64).default("1 - Critical"),
    "2": z.string().trim().min(1).max(64).default("2 - High"),
    "3": z.string().trim().min(1).max(64).default("3 - Medium"),
    "4": z.string().trim().min(1).max(64).default("4 - Low"),
  }).strict().default({
    "1": "1 - Critical",
    "2": "2 - High",
    "3": "3 - Medium",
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
    "1": "1 - Critical",
    "2": "2 - High",
    "3": "3 - Medium",
    "4": "4 - Low",
  },
});

const dashboardCardRuleSchema = z.object({
  field: z.enum(DASHBOARD_CARD_FIELDS),
  operator: z.enum(DASHBOARD_CARD_OPERATORS),
  value: z.string().trim().max(255),
  relative: z.object({
    amount: z.string().trim().max(10).regex(/^\d+$/),
    unit: z.enum(["hours", "days"]),
    direction: z.enum(["before", "after"]),
    reference: z.enum(["now", "servicenow_updated_at"]),
  }).strict().optional(),
}).strict().refine(
  ({ operator, value, relative }) => operator === "empty" || operator === "not_empty" || operator === "any_value"
    || operator === "current_operator" || value.length > 0 || Boolean(relative),
  { path: ["value"], message: "Inserire un valore per il criterio della card." },
).refine(
  ({ field, operator }) => operator !== "current_operator" || DASHBOARD_CARD_ASSIGNEE_FIELDS.some((assignee) => assignee === field),
  { path: ["operator"], message: "Operatore corrente si applica ai campi di assegnazione." },
).refine(
  ({ field, operator, value }) => (field !== "highlighted" && field !== "reopened") || operator === "any_value"
    || ((operator === "equals" || operator === "not_equals") && ["0", "1"].includes(value)),
  { path: ["value"], message: "Selezionare Sì o No per In evidenza o Riaperto." },
).refine(
  ({ field, operator, relative }) => !relative || (
    DASHBOARD_CARD_DATE_FIELDS.some((dateField) => dateField === field)
    && (operator === "equals" || operator === "greater_than" || operator === "less_than")
  ),
  { path: ["relative"], message: "Scegliere un operatore di confronto per la data relativa." },
).refine(
  ({ field, operator }) => (operator !== "greater_than" && operator !== "less_than")
    || DASHBOARD_CARD_DATE_FIELDS.some((dateField) => dateField === field),
  { path: ["operator"], message: "Maggiore e minore si applicano ai campi data." },
).refine(
  ({ field, operator, value }) => operator !== "older_than_days" || (
    field === "servicenow_status_since" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
  ),
  { path: ["value"], message: "Per i giorni nello stato inserire un numero intero non negativo." },
).refine(
  ({ field, operator, value, relative }) => {
    const isTimestampEquality = operator === "equals" && /^\d{4}-\d{2}-\d{2}T/.test(value)
      && DASHBOARD_CARD_DATE_FIELDS.some((dateField) => dateField === field);
    if (operator !== "greater_than" && operator !== "less_than" && !isTimestampEquality) return true;
    if (relative || value === DASHBOARD_CARD_DATE_REFERENCE_TODAY || value === DASHBOARD_CARD_DATE_REFERENCE_NOW) return true;
    if (Number.isFinite(parseDashboardTimestamp(value))) return true;
    const date = Date.parse(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date)
      && new Date(date).toISOString().slice(0, 10) === value;
  },
  { path: ["value"], message: "Scegliere una data valida o la data corrente." },
);

const dashboardCardSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,48}$/i),
  label: z.string().trim().min(1).max(64),
  color: z.enum(DASHBOARD_CARD_COLORS).default("auto"),
  background: z.enum(DASHBOARD_CARD_BACKGROUNDS).optional(),
  base: z.enum(DASHBOARD_CARD_BASES).default("all").transform((): typeof DASHBOARD_CARD_BASES[number] => "all"),
  includeMevAndCompleted: z.boolean().optional(),
  includeMev: z.boolean().optional(),
  includeCompleted: z.boolean().optional(),
  size: z.enum(DASHBOARD_CARD_SIZES).optional(),
  row: z.number().int().min(1).max(MAX_DASHBOARD_CARDS).optional(),
  position: z.number().int().min(0).max(MAX_DASHBOARD_CARDS + QUEUE_CARD_IDS.length - 1).optional(),
  match: z.enum(DASHBOARD_CARD_MATCH_MODES),
  rules: z.array(dashboardCardRuleSchema).max(MAX_DASHBOARD_CARD_RULES),
}).strict();
const dashboardCardsSchema = z.array(dashboardCardSchema).max(MAX_DASHBOARD_CARDS).refine(
  (cards) => new Set(cards.map(({ id }) => id)).size === cards.length,
  "Ogni card deve avere un identificativo distinto.",
).default(DEFAULT_DASHBOARD_CARDS);
const queueCardsSchema = z.array(dashboardCardSchema.extend({ id: z.string().refine(
  (id) => QUEUE_CARD_IDS.some((queueId) => queueId === id), "Card della coda non riconosciuta.",
) }))
  .max(QUEUE_CARD_IDS.length).refine(
    (cards) => new Set(cards.map(({ id }) => id)).size === cards.length,
    "Ogni card della coda deve avere un identificativo distinto.",
  ).default(DEFAULT_QUEUE_CARDS);

const storedNextActionCategory = z.union([z.enum(NEXT_ACTION_CATEGORIES), z.literal("release")])
  .transform((category) => category === "release" ? undefined : category).optional();

const actionFieldCriterionSchema = dashboardCardRuleSchema.refine(({ operator }) => operator !== "any_value", {
  path: ["operator"], message: "L’opzione Qualsiasi è disponibile solo nei criteri delle card.",
});
const cardCriterionSchema = z.object({ field: z.literal("card"), value: z.string().regex(/^[a-z0-9-]{1,48}$/i) }).strict();

const ticketConditionCriterionSchema = z.union([
  actionFieldCriterionSchema,
  cardCriterionSchema,
  z.object({
    field: z.enum(["status", "distributor", "assignmentGroup", "internalGroup", "tcsState",
      "assignedTo", "contractsCi", "l2Status", "minHoursInStatus", "minHoursInL2Status"]),
    value: z.null(),
    operator: z.literal("empty").optional(),
  }).strict(),
  z.object({ field: z.enum(["status", "distributor", "assignmentGroup", "internalGroup", "tcsState"]),
    value: z.string().trim().min(1).max(255) }).strict(),
  z.object({ field: z.enum(["assignedTo", "contractsCi"]), value: z.enum(["empty", "not_empty"]) }).strict(),
  z.object({ field: z.literal("l2Status"), value: z.array(z.enum(TICKET_STATUSES)).min(1).max(TICKET_STATUSES.length) }).strict(),
  z.object({ field: z.enum(["minHoursInStatus", "minHoursInL2Status"]), value: z.number().finite().min(0).max(720) }).strict(),
]);

const monitoringRuleSchema = z.object({
    id: z.string().regex(/^[a-z0-9-]{1,48}$/i),
    label: z.string().trim().min(1).max(64),
    color: z.enum(DASHBOARD_CARD_COLORS),
    match: z.enum(DASHBOARD_CARD_MATCH_MODES),
    criteria: z.array(z.union([
      actionFieldCriterionSchema,
      cardCriterionSchema,
      z.object({ field: z.literal("condition"), value: z.string().regex(/^[a-z0-9-]{1,48}$/i) }).strict(),
      z.object({ field: z.literal("sla"), indicator: z.enum(["TRRA", "TROI"]), value: z.enum(SLA_MONITORING_STATES) }).strict(),
      z.object({ field: z.literal("slaPhase"), indicator: z.enum(["TRRA", "TROI"]), value: z.enum(["running", "paused", "finished"]) }).strict(),
      z.object({ field: z.literal("nextAction"), value: z.string().trim().max(1000) }).strict(),
      z.object({ field: z.literal("elapsedHours"), from: z.enum(OPERATIONAL_ELAPSED_FIELDS), value: z.number().finite().min(0).max(720) }).strict(),
    ])).min(1).max(MAX_DASHBOARD_CARD_RULES),
  }).strict();
const monitoringRulesSchema = z.array(monitoringRuleSchema).max(MAX_DASHBOARD_CARDS).refine(
    (rules) => new Set(rules.map(({ id }) => id)).size === rules.length,
    "Ogni priorità deve avere un identificativo distinto.",
  ).optional();

const operationalConfigSchema = z.object({
  dashboardCards: dashboardCardsSchema,
  queueCards: queueCardsSchema,
  serviceSla: z.object({
    profile: z.enum(["unconfirmed", "standard", "premium"]),
    workStart: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/),
    workEnd: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/),
    saturdayStart: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/).optional(),
    saturdayEnd: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/).optional(),
    holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(366),
    troiCategoryByPriority: z.record(z.string(), z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])),
    thresholdsByPriority: z.record(z.string(), z.object({
      trraTargetHours: z.number().finite().min(0).max(720),
      trraMaxHours: z.number().finite().min(0).max(720),
      troiTargetHours: z.number().finite().min(0).max(720),
      troiMaxHours: z.number().finite().min(0).max(720),
    }).strict().refine(({ trraTargetHours, trraMaxHours }) => trraMaxHours === 0 || trraMaxHours >= trraTargetHours, {
      path: ["trraMaxHours"], message: "Il limite massimo TRRA deve essere zero o maggiore della prima soglia.",
    }).refine(({ troiTargetHours, troiMaxHours }) => troiMaxHours === 0 || troiMaxHours >= troiTargetHours, {
      path: ["troiMaxHours"], message: "Il limite massimo TROI deve essere zero o maggiore della prima soglia.",
    })).optional(),
  }).strict().refine(({ workStart, workEnd }) => (!workStart && !workEnd) || Boolean(workStart && workEnd && workStart < workEnd), {
    path: ["workEnd"], message: "Indicare un orario di fine successivo all’inizio.",
  }).refine(({ saturdayStart, saturdayEnd }) =>
    (!saturdayStart && !saturdayEnd) || Boolean(saturdayStart && saturdayEnd && saturdayStart < saturdayEnd), {
    path: ["saturdayEnd"], message: "Indicare un orario di fine sabato successivo all’inizio.",
  }).transform((config) => {
    const previousBlankSchedule = config.saturdayStart === undefined && config.saturdayEnd === undefined && !config.workStart && !config.workEnd;
    return {
      ...config,
      thresholdsByPriority: config.thresholdsByPriority
        ?? (config.profile === "premium" ? PREMIUM_SERVICE_SLA_THRESHOLDS : DEFAULT_SERVICE_SLA_THRESHOLDS),
      workStart: previousBlankSchedule ? DEFAULT_SERVICE_SLA.workStart : config.workStart,
      workEnd: previousBlankSchedule ? DEFAULT_SERVICE_SLA.workEnd : config.workEnd,
      saturdayStart: config.saturdayStart ?? DEFAULT_SERVICE_SLA.saturdayStart,
      saturdayEnd: config.saturdayEnd ?? DEFAULT_SERVICE_SLA.saturdayEnd,
    };
  }).default({ ...DEFAULT_SERVICE_SLA, troiCategoryByPriority: {}, thresholdsByPriority: DEFAULT_SERVICE_SLA_THRESHOLDS }),
  ticketConditions: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]{1,48}$/i),
    label: z.string().trim().min(1).max(64),
    criteria: z.array(ticketConditionCriterionSchema).min(1).max(MAX_DASHBOARD_CARD_RULES).optional(),
    match: z.enum(DASHBOARD_CARD_MATCH_MODES).optional(),
    status: z.string().trim().max(255),
    distributor: z.string().trim().max(255),
    assignmentGroup: z.string().trim().max(255),
    internalGroup: z.string().trim().max(255),
    assignedTo: z.enum(["any", "empty", "not_empty"]),
    contractsCi: z.enum(["any", "empty", "not_empty"]).optional(),
    tcsState: z.string().trim().max(255).optional(),
    l2Statuses: z.array(z.enum(TICKET_STATUSES)).max(TICKET_STATUSES.length).optional(),
    minHoursInStatus: z.number().finite().min(0).max(720).optional(),
    nextAction: z.string().trim().max(1000).transform((value) => value || undefined).optional(),
    nextActionCategory: storedNextActionCategory,
  }).strict().refine(
    (rule) => Boolean(rule.criteria || rule.status || rule.distributor || rule.assignmentGroup || rule.internalGroup || rule.assignedTo !== "any"
      || (rule.contractsCi && rule.contractsCi !== "any") || rule.tcsState
      || rule.l2Statuses?.length || rule.minHoursInStatus !== undefined),
    "Impostare almeno un criterio per la condizione.",
  ).transform((rule) => {
    if (rule.id !== "monitor" || !rule.l2Statuses?.length) return rule;
    return { ...rule, status: rule.status || "Attesa Distributore", l2Statuses: undefined };
  })).max(MAX_TICKET_CONDITIONS).refine(
    (rules) => new Set(rules.map(({ id }) => id)).size === rules.length,
    "Ogni condizione deve avere un identificativo distinto.",
  ).default(DEFAULT_TICKET_CONDITIONS),
  nextActionRules: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]{1,48}$/i),
    text: z.string().trim().min(1).max(1000),
    category: storedNextActionCategory,
    match: z.enum(DASHBOARD_CARD_MATCH_MODES),
    rules: z.array(z.union([
      actionFieldCriterionSchema,
      cardCriterionSchema,
      z.object({ field: z.literal("condition"), value: z.string().regex(/^[a-z0-9-]{1,48}$/i) }).strict(),
    ])).min(1).max(MAX_DASHBOARD_CARD_RULES),
  }).strict()).max(MAX_NEXT_ACTION_RULES).refine(
    (rules) => new Set(rules.map(({ id }) => id)).size === rules.length,
    "Ogni prossima azione deve avere un identificativo distinto.",
  ).optional(),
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
  managementGroups: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]{1,48}$/i),
    label: z.string().trim().min(1).max(64),
    match: z.enum(DASHBOARD_CARD_MATCH_MODES),
    criteria: z.array(z.object({
      field: z.enum(MANAGEMENT_GROUP_FIELDS),
      operator: z.enum(["equals", "empty", "not_null", "or", "and"]),
      value: z.string().trim().max(255),
    }).strict().refine(({ operator, value }) =>
      (operator !== "or" && operator !== "and") || value.split(/[,\n]+/).some((term) => term.trim()),
    { path: ["value"], message: "Inserire almeno un valore per gli operatori OR e AND." }))
      .min(1).max(MAX_DASHBOARD_CARD_RULES),
  }).strict()).max(MAX_MANAGEMENT_GROUPS).refine(
    (groups) => new Set(groups.map(({ id }) => id)).size === groups.length,
    "Ogni gruppo di gestione deve avere un identificativo distinto.",
  ).optional(),
  azureDevOps: azureDevOpsSchema,
  azureDevOpsSogei: azureDevOpsSchema.transform((config) => {
    const projectUrl = config.projectUrl.replace(/\/+$/, "").toLowerCase();
    if (projectUrl !== "https://dev.azure.com/extramef1collection/nova"
      && projectUrl !== "https://extramef1collection.visualstudio.com/nova") return config;
    return {
      ...config,
      areaPath: config.areaPath ?? "NOVA\\EXTRA\\ads2020",
      iterationPath: config.iterationPath ?? "NOVA\\sogei\\Presidio_Nova",
    };
  }),
  thresholds: z.object({
    inactiveAfterHours: z.number().finite().min(0).max(720),
    waitingL3AfterHours: z.number().finite().min(0).max(720),
    waitingL2VerificationAfterHours: z.number().finite().min(0).max(720),
    nextCheckReminderHours: z.number().finite().min(0).max(168),
    retestOverdueGraceHours: z.number().finite().min(0).max(720),
  }).strict(),
  operationalPriorities: monitoringRulesSchema,
  alertRules: monitoringRulesSchema,
  workQueueGroups: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]{1,48}$/i),
    label: z.string().trim().min(1).max(64),
    color: z.enum(DASHBOARD_CARD_COLORS),
  }).strict()).max(64).refine((groups) => new Set(groups.map(({ id }) => id)).size === groups.length,
    "Ogni gruppo deve avere un identificativo distinto.").optional(),
  workRules: z.array(monitoringRuleSchema.extend({
    groupId: z.string().regex(/^[a-z0-9-]{1,48}$/i).optional(),
    suggestedAction: z.string().trim().max(1000).optional(),
    actionCategory: z.enum(NEXT_ACTION_CATEGORIES).optional(),
  }).refine((rule) => Boolean(rule.groupId || rule.suggestedAction),
    "Scegli un gruppo o imposta una prossima azione suggerita."))
    .max(64).refine((rules) => new Set(rules.map(({ id }) => id)).size === rules.length,
      "Ogni regola deve avere un identificativo distinto.").optional(),
}).strict().superRefine((configuration, context) => {
  configuration.workRules?.forEach((rule, index) => {
    const group = configuration.workQueueGroups?.find(({ id }) => id === rule.groupId);
    if (rule.groupId && !group) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["workRules", index, "groupId"], message: "Il gruppo selezionato non esiste." });
    }
  });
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
}).transform((configuration) => ({
  ...configuration,
  nextActionRules: configuration.nextActionRules ?? nextActionsFromConditions(configuration.ticketConditions),
}));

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
  return { values: parseStoredConfiguration(row.config_json), updatedAt: row.updated_at };
}

export function getOperationalConfiguration(db: Database.Database): OperationalConfiguration {
  const { values, updatedAt } = readStoredConfig(db);
  return { ...values, updatedAt };
}

function parseStoredConfiguration(value: string): OperationalConfigValues {
  const parsed = JSON.parse(value) as { attentionScoreWeights?: unknown; serviceSla?: { queueOrder?: unknown };
    workQueueGroups?: { subgroups?: unknown }[]; workRules?: { subgroupId?: unknown }[];
  };
  delete parsed.attentionScoreWeights;
  if (parsed.serviceSla) delete parsed.serviceSla.queueOrder;
  if (Array.isArray(parsed.workQueueGroups)) for (const group of parsed.workQueueGroups) delete group?.subgroups;
  if (Array.isArray(parsed.workRules)) for (const rule of parsed.workRules) delete rule?.subgroupId;
  return operationalConfigSchema.parse(parsed);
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
    previousConfiguration: parseStoredConfiguration(row.previous_value),
    newConfiguration: parseStoredConfiguration(row.new_value),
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

import {
  DASHBOARD_CARD_DATE_FIELDS,
  DASHBOARD_CARD_DATE_REFERENCE_TODAY,
  DASHBOARD_CARD_DATE_REFERENCE_NOW,
  dashboardCalendarDate,
  parseDashboardTimestamp,
  serviceNowTagCode,
  splitServiceNowTags,
  type DashboardCardConfiguration,
  type DashboardCardRule,
  type MonitoredTicket,
  type Ticket,
} from "@nova/shared";
import { getServiceNowStatusCardKey } from "./serviceNowStatus";

export function compareCardPositions(first: DashboardCardConfiguration, second: DashboardCardConfiguration): number {
  return (first.position ?? Number.MAX_SAFE_INTEGER) - (second.position ?? Number.MAX_SAFE_INTEGER);
}

export function getCardBackground(card: DashboardCardConfiguration): DashboardCardConfiguration["background"] {
  if (card.background && card.background !== "auto") return card.background;
  const checksFlag = (field: "reopened" | "highlighted") => card.rules.some((rule) =>
    rule.field === field && rule.operator === "equals" && rule.value === "1");
  if (checksFlag("reopened")) return "red";
  if (card.id === "queue-highlighted" || checksFlag("highlighted")) return "yellow";
  return undefined;
}

function normalize(value: string): string {
  return value.trim().normalize("NFC").toLocaleLowerCase("it-IT").replace(/\s+/g, " ");
}

export function isAssignedToOperator(assignee: string | null | undefined, operatorName: string | null | undefined): boolean {
  return Boolean(operatorName?.trim() && assignee && normalize(assignee) === normalize(operatorName));
}

export function matchesDashboardRule(ticket: Ticket & Pick<MonitoredTicket, "service_sla">, rule: DashboardCardRule, now: number, operatorName?: string | null): boolean {
  const isDevOpsState = rule.field === "sogei_state" || rule.field === "tcs_state";
  const stateUnverified = (rule.field === "sogei_state" && ticket.sogei_state_sync_failed)
    || (rule.field === "tcs_state" && ticket.tcs_state_sync_failed);
  const raw = rule.field === "highlighted" ? String(ticket.highlighted === 1 ? 1 : 0)
    : rule.field === "reopened" ? (ticket.service_sla?.reopened ? "1" : "0")
    : stateUnverified ? "" : ticket[rule.field] ?? "";
  if (rule.operator === "current_operator") return isAssignedToOperator(raw, operatorName);
  const actual = normalize(raw);
  if (rule.operator === "empty") return !actual;
  if (rule.operator === "not_empty") return Boolean(actual);
  if (isDevOpsState && !actual) return false;

  const expected = normalize(rule.value);
  if (!expected && !rule.relative) return false;
  if (rule.field === "tag" && (rule.operator === "equals" || rule.operator === "not_equals")) {
    const code = serviceNowTagCode(rule.value);
    const hasTag = splitServiceNowTags(raw).some((tag) => serviceNowTagCode(tag) === code);
    return hasTag === (rule.operator === "equals");
  }
  if ((rule.operator === "equals" || rule.operator === "not_equals") && rule.field === "servicenow_status") {
    const category = getServiceNowStatusCardKey(rule.value);
    if (category) return (getServiceNowStatusCardKey(raw) === category) === (rule.operator === "equals");
  }
  if (rule.operator === "not_equals") return actual !== expected;
  const isDate = DASHBOARD_CARD_DATE_FIELDS.some((field) => field === rule.field);
  if (!isDate) return rule.operator === "contains" ? actual.includes(expected) : actual === expected;
  const timestamp = parseDashboardTimestamp(raw);
  const date = Number.isFinite(timestamp) ? dashboardCalendarDate(timestamp)
    : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : null;
  const today = dashboardCalendarDate(now);
  const relative = rule.relative;
  let referenceTimestamp = expected === DASHBOARD_CARD_DATE_REFERENCE_NOW ? now : parseDashboardTimestamp(rule.value);
  if (relative) {
    const anchor = relative.reference === "now" ? now : parseDashboardTimestamp(ticket.servicenow_updated_at ?? "");
    const unitInMs = relative.unit === "hours" ? 3_600_000 : 86_400_000;
    referenceTimestamp = anchor + Number(relative.amount) * unitInMs * (relative.direction === "before" ? -1 : 1);
  }
  if (relative || expected === DASHBOARD_CARD_DATE_REFERENCE_NOW || Number.isFinite(referenceTimestamp)) {
    if (!Number.isFinite(timestamp) || !Number.isFinite(referenceTimestamp)) return false;
    if (rule.operator === "greater_than") return timestamp > referenceTimestamp;
    if (rule.operator === "less_than") return timestamp < referenceTimestamp;
    if (rule.operator === "equals") return Math.floor(timestamp / 1000) === Math.floor(referenceTimestamp / 1000);
  }
  if (rule.operator === "older_than_days") {
    return date !== null && (Date.parse(today) - Date.parse(date)) / 86_400_000 > Number(expected);
  }
  const reference = expected === DASHBOARD_CARD_DATE_REFERENCE_TODAY ? today : expected;
  if (rule.operator === "greater_than") return date !== null && date > reference;
  if (rule.operator === "less_than") return date !== null && date < reference;
  if (isDate && rule.operator === "equals" && expected === DASHBOARD_CARD_DATE_REFERENCE_TODAY) {
    return date === today;
  }
  const comparable = date ?? actual;
  return rule.operator === "contains" ? comparable.includes(expected) : comparable === expected;
}

export function matchesDashboardCard(ticket: Ticket, card: DashboardCardConfiguration, now: number, operatorName?: string | null): boolean {
  const rules = card.rules.filter(({ operator }) => operator !== "any_value");
  if (!rules.length) return true;
  const matches = (rule: DashboardCardRule) => matchesDashboardRule(ticket, rule, now, operatorName);
  return card.match === "any" ? rules.some(matches) : rules.every(matches);
}

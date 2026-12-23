import type Database from "better-sqlite3";
import {
  dashboardCalendarDate, parseDashboardTimestamp,
  type ServiceSlaConfiguration, type ServiceSlaPhase, type ServiceTicketSla, type Ticket,
} from "@nova/shared";

type ImportChange = { sys_id: string; import_id: number; imported_at: string; field_name: string | null; old_value: string | null; new_value: string | null };
type Phase = { indicator: ServiceSlaPhase["indicator"]; intervals: [number, number][]; status: ServiceSlaPhase["status"]; incompleteStart: boolean; startSource: "import" | "opening" };
type Snapshot = { state: string; assignment_group: string; internal_group: string };
const hour = 3_600_000;
const day = 24 * hour;
const activeStates = new Set(["attivo", "active", "in progress"]);
const l1Group = "ASSISTENZA NOVA L1 ADS";
const assistanceGroups = new Set([l1Group, "ASSISTENZA NOVA L2 ADS"]);
const normalized = (value: string) => value.trim().replace(/\s+/g, " ");
const isActive = (state: string) => activeStates.has(normalized(state).toLowerCase());
const isClosed = (state: string) => /^(complet|chiuso(?:\s|$)|closed(?:\s|$))/.test(normalized(state).toLowerCase());

export function isServiceNowReopening(change: ImportChange): boolean {
  return change.field_name === "state" && isClosed(change.old_value ?? "") && isActive(change.new_value ?? "");
}

export function readServiceSlaHistory(db: Database.Database, sysId?: string): Map<string, ImportChange[]> {
  const rows = db.prepare(`
    SELECT c.sys_id, c.import_id, b.imported_at, c.field_name, c.old_value, c.new_value
    FROM servicenow_import_changes c JOIN servicenow_import_batches b ON b.id = c.import_id
    WHERE (c.change_type = 'created' OR c.field_name IN ('state', 'assignment_group', 'internal_group'))
    ${sysId === undefined ? "" : "AND c.sys_id = ?"} ORDER BY c.import_id, c.id
  `).all(...(sysId === undefined ? [] : [sysId])) as ImportChange[];
  const history = new Map<string, ImportChange[]>();
  for (const row of rows) {
    const changes = history.get(row.sys_id) ?? [];
    changes.push(row);
    history.set(row.sys_id, changes);
  }
  return history;
}

function measureHours(intervals: Phase["intervals"], config: ServiceSlaConfiguration, clock: "working" | "solar" | "excluding_saturdays"): number | null {
  if (clock === "solar") return intervals.reduce((total, [start, end]) => total + end - start, 0) / hour;
  if (clock === "working" && !(config.workStart && config.workEnd) && !(config.saturdayStart && config.saturdayEnd)) return null;
  const holidays = new Set(config.holidays);
  let total = 0;
  for (const [start, end] of intervals) {
    if (end <= start) continue;
    const last = Date.parse(dashboardCalendarDate(end));
    for (let cursor = Date.parse(dashboardCalendarDate(start)); cursor <= last; cursor += day) {
      const date = new Date(cursor);
      const weekday = date.getUTCDay();
      const dateKey = date.toISOString().slice(0, 10);
      if (holidays.has(dateKey)) continue;
      if (clock === "excluding_saturdays" && weekday === 6) continue;
      if (clock === "working" && weekday === 0) continue;
      const startTime = weekday === 6 ? config.saturdayStart : config.workStart;
      const endTime = weekday === 6 ? config.saturdayEnd : config.workEnd;
      if (clock === "working" && (!startTime || !endTime)) continue;
      const from = parseDashboardTimestamp(`${dateKey}T${clock === "working" ? startTime : "00:00"}`);
      const nextDay = new Date(cursor + day).toISOString().slice(0, 10);
      const to = clock === "working" ? parseDashboardTimestamp(`${dateKey}T${endTime}`)
        : parseDashboardTimestamp(`${nextDay}T00:00`);
      total += Math.max(0, Math.min(end, to) - Math.max(start, from));
    }
  }
  return total / hour;
}

function phaseResult(phase: Phase, priority: string, config: ServiceSlaConfiguration): ServiceSlaPhase {
  const { indicator, intervals, status, incompleteStart } = phase;
  const category = config.troiCategoryByPriority[priority];
  const priorityThresholds = config.thresholdsByPriority[priority];
  const premium = config.profile === "premium";
  const clock = indicator === "TROI" && premium && category === 1 ? "solar"
    : indicator === "TROI" && premium && category === 2 ? "excluding_saturdays" : "working";
  const configuredTarget = indicator === "TRRA" ? priorityThresholds?.trraTargetHours : priorityThresholds?.troiTargetHours;
  const configuredMax = indicator === "TRRA" ? priorityThresholds?.trraMaxHours : priorityThresholds?.troiMaxHours;
  const targetHours = config.profile !== "unconfirmed" && configuredTarget ? configuredTarget : null;
  const maxHours = config.profile !== "unconfirmed" && configuredMax ? configuredMax : null;
  const observedHours = measureHours(intervals, config, "solar") ?? 0;
  const elapsedHours = config.profile === "unconfirmed" || (indicator === "TROI" && !category)
    ? null : measureHours(intervals, config, clock);
  return {
    indicator, observedHours, elapsedHours, targetHours, maxHours, status, incompleteStart, startSource: phase.startSource,
    remainingHours: !incompleteStart && elapsedHours !== null && targetHours !== null ? targetHours - elapsedHours : null,
  };
}

export function calculateServiceSla(ticket: Ticket, changes: ImportChange[] | undefined, config: ServiceSlaConfiguration, now: number): ServiceTicketSla {
  const result: ServiceTicketSla = { phases: [], reopenings: 0, reopened: false, firstObservation: null };
  if (!changes?.length) return result;
  const snapshot: Snapshot = { state: ticket.servicenow_status, assignment_group: ticket.assignment_group, internal_group: ticket.internal_group };
  const observations = new Map<number, { date: string; snapshot: Snapshot; firstSeen: boolean; reopened: boolean }>();
  for (let index = changes.length - 1; index >= 0;) {
    const batch = changes[index].import_id;
    const after = { ...snapshot };
    let firstSeen = false;
    let reopened = false;
    const date = changes[index].imported_at;
    while (index >= 0 && changes[index].import_id === batch) {
      const change = changes[index--];
      const { field_name: field, old_value: oldValue } = change;
      if (field === null) firstSeen = true;
      if (isServiceNowReopening(change)) reopened = true;
      if (field === "state" || field === "assignment_group" || field === "internal_group") snapshot[field] = oldValue ?? "";
    }
    observations.set(batch, { date, snapshot: after, firstSeen, reopened });
  }
  const events = [...observations.values()].reverse();
  result.firstObservation = events[0].date;
  result.observedReappearances = events.slice(1).filter(({ firstSeen }) => firstSeen).length;
  const phases: Phase[] = [];
  let phase: Phase | undefined;
  let enteredL3 = false;
  for (const [index, event] of events.entries()) {
    if (event.reopened) {
      result.reopenings += 1;
      result.reopened = true;
    }
    if (event.reopened) {
      if (phase) phase.status = "finished";
      phase = undefined;
      enteredL3 = false;
    }
    const { state, assignment_group, internal_group } = event.snapshot;
    if (isClosed(state)) {
      result.reopened = false;
      if (phase) phase.status = "finished";
      phase = undefined;
      continue;
    }
    const internalGroup = normalized(internal_group).toUpperCase();
    const inL3 = internalGroup === "NOVA L3 ADS";
    const inSogei = internalGroup === "SOGEI ADS";
    if (inL3 && !enteredL3) {
      if (phase) phase.status = "finished";
      enteredL3 = true;
      phase = { indicator: "TROI", intervals: [], status: "paused", incompleteStart: index === 0, startSource: "import" };
      phases.push(phase);
    }
    const assignedGroup = normalized(assignment_group).toUpperCase();
    const inAssistance = assistanceGroups.has(assignedGroup);
    if (phase?.indicator === "TRRA" && !inAssistance) {
      phase.status = "finished";
      phase = undefined;
    }
    if (!phase && !enteredL3 && inAssistance) {
      const missingL1Observation = assignedGroup !== l1Group;
      const needsStartFallback = phases.length === 0 && result.reopenings === 0 && (index === 0 || missingL1Observation);
      const openedAt = needsStartFallback ? parseDashboardTimestamp(ticket.opened_at) : NaN;
      const canUseOpenedAt = Number.isFinite(openedAt) && needsStartFallback && isActive(state) && !inSogei;
      phase = { indicator: "TRRA", intervals: [], status: "paused",
        incompleteStart: needsStartFallback && !canUseOpenedAt, startSource: canUseOpenedAt ? "opening" : "import" };
      if (canUseOpenedAt) phase.intervals.push([openedAt, openedAt]);
      phases.push(phase);
    }
    if (!phase) continue;
    const countsTime = phase.indicator === "TRRA" ? !inSogei : inL3;
    phase.status = isActive(state) && countsTime ? "running" : "paused";
    if (phase.status === "running") {
      const previousInterval = phase.intervals.at(-1);
      const start = previousInterval && previousInterval[0] === previousInterval[1]
        ? previousInterval[0] : Date.parse(event.date);
      const end = events[index + 1] ? Date.parse(events[index + 1].date) : now;
      if (Number.isFinite(start) && end > start) {
        if (previousInterval && previousInterval[0] === previousInterval[1]) previousInterval[1] = end;
        else phase.intervals.push([start, end]);
      }
    }
  }
  result.phases = phases.map((item) => phaseResult(item, ticket.priority, config));
  return result;
}

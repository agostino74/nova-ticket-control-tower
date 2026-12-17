import type Database from "better-sqlite3";
import {
  dashboardCalendarDate, parseDashboardTimestamp,
  type ServiceSlaConfiguration, type ServiceSlaPhase, type ServiceTicketSla, type Ticket,
} from "@nova/shared";

type ImportChange = { sys_id: string; import_id: number; imported_at: string; field_name: string | null; old_value: string | null; new_value: string | null };
type Phase = { indicator: ServiceSlaPhase["indicator"]; intervals: [number, number][]; status: ServiceSlaPhase["status"]; incompleteStart: boolean };
type Snapshot = { state: string; assignment_group: string; internal_group: string };
const hour = 3_600_000;
const day = 24 * hour;
const activeStates = new Set(["attivo", "active", "in progress"]);
const l1Group = "ASSISTENZA NOVA L1 ADS";
const assistanceGroups = new Set([l1Group, "ASSISTENZA NOVA L2 ADS"]);
const normalized = (value: string) => value.trim().replace(/\s+/g, " ");
const isActive = (state: string) => activeStates.has(normalized(state).toLowerCase());
const isClosed = (state: string) => /^(complet|chiuso(?:\s|$)|closed(?:\s|$))/.test(normalized(state).toLowerCase());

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
  const businessDay = config.workStart && config.workEnd
    ? (Date.parse(`2000-01-01T${config.workEnd}Z`) - Date.parse(`2000-01-01T${config.workStart}Z`)) / hour : null;
  const premium = config.profile === "premium";
  const clock = indicator === "TROI" && premium && category === 1 ? "solar"
    : indicator === "TROI" && premium && category === 2 ? "excluding_saturdays" : "working";
  let targetHours: number | null = null;
  let maxHours: number | null = null;
  if (config.profile !== "unconfirmed" && indicator === "TRRA") {
    targetHours = premium ? 3 : 4;
    maxHours = premium ? 6 : 8;
  } else if (config.profile !== "unconfirmed" && category) {
    if (category === 1) targetHours = 8;
    if (category === 2) targetHours = premium ? 16 : 12;
    if (category >= 3 && businessDay !== null) targetHours = businessDay * (premium ? category - 2 : 2 * (category - 2));
    if (clock === "working" && targetHours !== null && businessDay !== null) maxHours = targetHours + businessDay;
  }
  const observedHours = measureHours(intervals, config, "solar") ?? 0;
  const elapsedHours = config.profile === "unconfirmed" || (indicator === "TROI" && !category)
    ? null : measureHours(intervals, config, clock);
  return {
    indicator, observedHours, elapsedHours, targetHours, maxHours, status, incompleteStart,
    remainingHours: !incompleteStart && elapsedHours !== null && targetHours !== null ? targetHours - elapsedHours : null,
  };
}

export function calculateServiceSla(ticket: Ticket, changes: ImportChange[] | undefined, config: ServiceSlaConfiguration, now: number): ServiceTicketSla {
  const result: ServiceTicketSla = { phases: [], reopenings: 0, firstObservation: null };
  if (!changes?.length) return result;
  const snapshot: Snapshot = { state: ticket.servicenow_status, assignment_group: ticket.assignment_group, internal_group: ticket.internal_group };
  const observations = new Map<number, { date: string; snapshot: Snapshot; firstSeen: boolean; reopened: boolean }>();
  for (let index = changes.length - 1; index >= 0;) {
    const batch = changes[index].import_id;
    const after = { ...snapshot };
    let firstSeen = false;
    const date = changes[index].imported_at;
    while (index >= 0 && changes[index].import_id === batch) {
      const { field_name: field, old_value: oldValue } = changes[index--];
      if (field === null) firstSeen = true;
      if (field === "state" || field === "assignment_group" || field === "internal_group") snapshot[field] = oldValue ?? "";
    }
    observations.set(batch, { date, snapshot: after, firstSeen, reopened: !firstSeen && isClosed(snapshot.state) && isActive(after.state) });
  }
  const events = [...observations.values()].reverse();
  result.firstObservation = events[0].date;
  const phases: Phase[] = [];
  let phase: Phase | undefined;
  let enteredL3 = false;
  for (const [index, event] of events.entries()) {
    if (event.reopened) result.reopenings += 1;
    if (event.reopened || event.firstSeen) {
      if (phase) phase.status = "finished";
      phase = undefined;
      enteredL3 = false;
    }
    const { state, assignment_group, internal_group } = event.snapshot;
    if (isClosed(state)) {
      if (phase) phase.status = "finished";
      phase = undefined;
      continue;
    }
    const inL3 = normalized(internal_group).toUpperCase() === "NOVA L3 ADS";
    if (inL3 && !enteredL3) {
      if (phase) phase.status = "finished";
      enteredL3 = true;
      phase = { indicator: "TROI", intervals: [], status: "paused", incompleteStart: index === 0 || event.firstSeen };
      phases.push(phase);
    }
    const assignedGroup = normalized(assignment_group).toUpperCase();
    const inAssistance = assistanceGroups.has(assignedGroup);
    if (phase?.indicator === "TRRA" && !inAssistance) {
      phase.status = "finished";
      phase = undefined;
    }
    if (!phase && !enteredL3 && inAssistance) {
      phase = { indicator: "TRRA", intervals: [], status: "paused",
        incompleteStart: index === 0 || event.firstSeen || assignedGroup !== l1Group };
      phases.push(phase);
    }
    if (!phase) continue;
    phase.status = isActive(state) && (phase.indicator === "TRRA" || inL3) ? "running" : "paused";
    if (phase.status === "running") {
      const start = Date.parse(event.date);
      const end = events[index + 1] ? Date.parse(events[index + 1].date) : now;
      if (Number.isFinite(start) && end > start) phase.intervals.push([start, end]);
    }
  }
  result.phases = phases.map((item) => phaseResult(item, ticket.priority, config));
  return result;
}

import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SERVICE_SLA, type Ticket } from "@nova/shared";
import { calculateServiceSla } from "./serviceSla";

const ticket = {
  servicenow_status: "Completato", assignment_group: "ASSISTENZA NOVA L2 ADS",
  internal_group: "NOVA L3 ADS", priority: "2 - High",
} as Ticket;

test("TRRA pauses while an active ticket is assigned internally to SOGEI ADS", () => {
  const active = { ...ticket, servicenow_status: "Attivo", internal_group: "SOGEI ADS",
    opened_at: "2026-12-14T08:00:00Z" };
  const config = { ...DEFAULT_SERVICE_SLA, profile: "standard" as const };
  const firstSeen = { sys_id: "example", import_id: 1, imported_at: "2026-12-14T08:00:00Z",
    field_name: null, old_value: null, new_value: null };
  const handoff = { sys_id: "example", import_id: 2, imported_at: "2026-12-14T10:00:00Z",
    field_name: "internal_group", old_value: "", new_value: "SOGEI ADS" };
  const now = Date.parse("2026-12-14T12:00:00Z");
  const phase = calculateServiceSla(active, [firstSeen, handoff], config, now).phases[0];
  assert.equal(phase.status, "paused");
  assert.equal(phase.elapsedHours, 2);
  const missingStart = calculateServiceSla(active, [firstSeen], config, now).phases[0];
  assert.equal(missingStart.status, "paused");
  assert.equal(missingStart.remainingHours, null);
});

test("observed imports share TRRA between L1 and L2, subtract pauses, and switch to TROI on internal assignment", () => {
  const change = (import_id: number, time: string, field_name: string | null, old_value: string | null, new_value: string | null) => ({
    sys_id: "example", import_id, imported_at: `2026-12-14T${time}:00Z`, field_name, old_value, new_value,
  });
  const changes = [
    change(1, "07:00", null, null, null),
    change(2, "08:00", "assignment_group", "L0", "ASSISTENZA NOVA L1 ADS"),
    change(3, "09:00", "state", "Attivo", "Attesa Utente"),
    change(4, "10:00", "state", "Attesa Utente", "Attivo"),
    change(4, "10:00", "assignment_group", "ASSISTENZA NOVA L1 ADS", "ASSISTENZA NOVA L2 ADS"),
    change(5, "12:00", "internal_group", "", "NOVA L3 ADS"),
    change(6, "13:00", "state", "Attivo", "Attesa Distributore"),
    change(7, "15:00", "state", "Attesa Distributore", "Completato"),
  ];
  const config = { ...DEFAULT_SERVICE_SLA, profile: "standard" as const, workStart: "09:00", workEnd: "18:00",
    troiCategoryByPriority: { "2 - High": 2 as const } };
  const sla = calculateServiceSla(ticket, changes, config, Date.parse("2026-12-14T16:00:00Z"));
  assert.deepEqual(sla.phases.map(({ indicator, elapsedHours, remainingHours, status }) => [indicator, elapsedHours, remainingHours, status]),
    [["TRRA", 3, 1, "finished"], ["TROI", 1, 11, "finished"]]);

  const reopened = calculateServiceSla({ ...ticket, servicenow_status: "Attivo" }, [
    ...changes, change(8, "16:00", "state", "Completato", "Attivo"),
  ], config, Date.parse("2026-12-14T17:00:00Z"));
  assert.equal(reopened.reopenings, 1);
  assert.equal(reopened.phases.at(-1)?.elapsedHours, 1);
  assert.equal(reopened.phases.at(-1)?.status, "running");
});

test("a ticket first observed in L3 cannot be marked within SLA", () => {
  const result = calculateServiceSla(ticket, [
    { sys_id: "example", import_id: 1, imported_at: "2026-12-14T08:00:00Z", field_name: null, old_value: null, new_value: null },
    { sys_id: "example", import_id: 2, imported_at: "2026-12-14T10:00:00Z", field_name: "state", old_value: "Attivo", new_value: "Completato" },
  ], DEFAULT_SERVICE_SLA, Date.parse("2026-12-15T10:00:00Z"));
  assert.equal(result.phases[0]?.observedHours, 2);
  assert.equal(result.phases[0]?.incompleteStart, true);
  assert.equal(result.phases[0]?.remainingHours, null);
});

test("working hours include the short Saturday shift and exclude Sundays and holidays", () => {
  const changes = [
    { sys_id: "example", import_id: 1, imported_at: "2026-12-18T17:00:00Z", field_name: null, old_value: null, new_value: null },
    { sys_id: "example", import_id: 2, imported_at: "2026-12-20T11:00:00Z", field_name: "state", old_value: "Attivo", new_value: "Completato" },
  ];
  const config = { ...DEFAULT_SERVICE_SLA, profile: "standard" as const, troiCategoryByPriority: { "2 - High": 2 as const } };
  const now = Date.parse("2026-12-20T11:00:00Z");
  assert.equal(calculateServiceSla(ticket, changes, config, now).phases[0]?.elapsedHours, 8);
  assert.equal(calculateServiceSla(ticket, changes, {
    ...config, holidays: ["2026-12-19"],
  }, now).phases[0]?.elapsedHours, 2);
});

test("a returning ticket keeps its TRRA phase and can use only the maximum threshold", () => {
  const active = { ...ticket, servicenow_status: "Attivo", internal_group: "",
    opened_at: "2026-12-14T08:00:00Z" };
  const config = {
    ...DEFAULT_SERVICE_SLA, profile: "standard" as const,
    thresholdsByPriority: {
      ...DEFAULT_SERVICE_SLA.thresholdsByPriority,
      "2 - High": { ...DEFAULT_SERVICE_SLA.thresholdsByPriority["2 - High"], trraTargetHours: 0 },
    },
  };
  const sla = calculateServiceSla(active, [
    { sys_id: "example", import_id: 1, imported_at: "2026-12-14T08:00:00Z", field_name: null, old_value: null, new_value: null },
    { sys_id: "example", import_id: 3, imported_at: "2026-12-14T11:00:00Z", field_name: null, old_value: null, new_value: null },
    { sys_id: "example", import_id: 3, imported_at: "2026-12-14T11:00:00Z", field_name: "assignment_group",
      old_value: "ASSISTENZA NOVA L1 ADS", new_value: "ASSISTENZA NOVA L2 ADS" },
  ], config, Date.parse("2026-12-14T12:00:00Z"));
  assert.equal(sla.observedReappearances, 1);
  assert.equal(sla.phases.length, 1);
  assert.deepEqual(sla.phases.map(({ elapsedHours, targetHours, maxHours, startSource }) =>
    [elapsedHours, targetHours, maxHours, startSource]), [[4, null, 8, "opening"]]);
});

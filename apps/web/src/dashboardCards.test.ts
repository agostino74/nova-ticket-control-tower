import assert from "node:assert/strict";
import { test } from "node:test";
import type { DashboardCardConfiguration, MonitoredTicket } from "@nova/shared";
import { matchesDashboardCard } from "./dashboardCards";

test("all values leaves the field unrestricted in cards with AND and OR criteria", () => {
  const state: DashboardCardConfiguration["rules"][number] = {
    field: "servicenow_status", operator: "any_value", value: "",
  };
  const card: DashboardCardConfiguration = {
    id: "state", label: "Stato", color: "auto", base: "all", match: "any",
    rules: [state, { field: "number", operator: "equals", value: "INC2" }],
  };
  const ticket = { servicenow_status: "", number: "INC3" } as MonitoredTicket;
  for (const match of ["all", "any"] as const) {
    assert.equal(matchesDashboardCard(ticket, { ...card, match }, 0), false);
    assert.equal(matchesDashboardCard({ ...ticket, number: "INC2" }, { ...card, match }, 0), true);
    assert.equal(matchesDashboardCard(ticket, { ...card, match, rules: [state] }, 0), true);
  }
});

test("compares Aggiornato against a rolling time window", () => {
  const card: DashboardCardConfiguration = {
    id: "updated", label: "Attività recente", base: "all", color: "auto", match: "all",
    rules: [{
      field: "servicenow_updated_at", operator: "greater_than", value: "",
      relative: { amount: "8", unit: "hours", direction: "before", reference: "now" },
    }],
  };
  const now = Date.parse("2026-07-01T18:00:00+02:00");
  const matches = (updated: string | null) =>
    matchesDashboardCard({ servicenow_updated_at: updated } as MonitoredTicket, card, now);
  assert.equal(matches("2026-07-01 10:00:01"), true);
  assert.equal(matches("2026-07-01 10:00:00"), false);
  assert.equal(matches(null), false);
});

test("compares opening time against eight hours before the ServiceNow update", () => {
  const card: DashboardCardConfiguration = {
    id: "opening-time",
    label: "Apertura",
    base: "all",
    color: "auto",
    match: "all",
    rules: [{
      field: "opened_at",
      operator: "greater_than",
      value: "",
      relative: { amount: "8", unit: "hours", direction: "before", reference: "servicenow_updated_at" },
    }],
  };
  const matches = (opened_at: string, servicenow_updated_at?: string) =>
    matchesDashboardCard({ opened_at, servicenow_updated_at } as MonitoredTicket, card, Date.UTC(2026, 6, 1));

  assert.equal(matches("2026-07-01 10:00:01", "2026-07-01T16:00:00Z"), true);
  assert.equal(matches("2026-07-01 10:00:00", "2026-07-01T16:00:00Z"), false);
  assert.equal(matches("2026-07-01 09:59:59", "2026-07-01T16:00:00Z"), false);
  assert.equal(matches("2026-07-01 10:00:01"), false);
});

import assert from "node:assert/strict";
import test from "node:test";
import type { MonitoredTicket } from "@nova/shared";
import { loadOperationalDashboard, loadTicketDetail } from "./operationalData";
import {
  DEMO_OPERATOR,
  emptyOperationalFilters,
  filterOperationalTickets,
  getQueueSection,
  groupOperationalTickets,
  sortByOperationalAttention,
} from "./operationalQueue";
import { demoOperationalSummary, makeMonitoredTicket } from "./operationalQueue.fixtures";

test("the operational summary and attention queue load from the milestone 3 endpoints", async () => {
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  const ticket = makeMonitoredTicket(1, { waiting_l2_verification: true }, 20);
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    const payload = url.endsWith("/dashboard/summary")
      ? demoOperationalSummary
      : url.endsWith("/tickets/attention")
        ? [ticket]
        : [ticket];
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await loadOperationalDashboard(emptyOperationalFilters());
    assert.equal(result.summary.open_l2, 1);
    assert.deepEqual(result.attentionTickets.map((item) => item.number), [ticket.number]);
    assert.deepEqual(result.allTickets.map((item) => item.number), [ticket.number]);
    assert.ok(requests.includes("/api/dashboard/summary"));
    assert.ok(requests.includes("/api/tickets/attention"));
    assert.ok(requests.includes("/api/tickets"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("server-supported filters and the local demo operator are sent to attention API", async () => {
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    await loadOperationalDashboard({
      ...emptyOperationalFilters(),
      l2Assignee: "Ignored when only mine is selected",
      onlyMine: true,
      l2Status: "awaiting_l2_verification",
      severity: "S2",
      monitoringFlag: "waiting_l2_verification",
    });
    const attentionUrl = requests.find((url) => url.includes("/tickets/attention"));
    assert.ok(attentionUrl);
    const params = new URL(attentionUrl, "http://localhost").searchParams;
    assert.equal(params.get("l2_assignee"), DEMO_OPERATOR);
    assert.equal(params.get("l2_monitoring_status"), "awaiting_l2_verification");
    assert.equal(params.get("severity"), "S2");
    assert.equal(params.get("monitoring_flag"), "waiting_l2_verification");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("attention API errors reject instead of presenting a successful empty queue", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => new Response(
    JSON.stringify({ error: "API non raggiungibile" }),
    { status: String(input).includes("/dashboard/summary") ? 200 : 503, headers: { "content-type": "application/json" } },
  );
  try {
    await assert.rejects(loadOperationalDashboard(emptyOperationalFilters()), /API non raggiungibile/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("grouping gives urgent conditions precedence and places each ticket in exactly one section", () => {
  const urgent = makeMonitoredTicket(1, { sla_at_risk: true, waiting_l2_verification: true }, 50);
  const verification = makeMonitoredTicket(2, { retest_due_today: true }, 20);
  const monitor = makeMonitoredTicket(3, { waiting_l3: true, action_missing: true }, 15);
  const plan = makeMonitoredTicket(4, { planning_incomplete: true }, 10);
  const regular = makeMonitoredTicket(5);
  assert.equal(getQueueSection(urgent), "urgent");
  assert.equal(getQueueSection(verification), "verify");
  assert.equal(getQueueSection(monitor), "monitor");
  assert.equal(getQueueSection(plan), "plan");
  assert.equal(getQueueSection(regular), "regular");
  const groups = groupOperationalTickets([urgent, verification, monitor, plan, regular]);
  assert.equal(groups.urgent.length, 1);
  assert.equal(groups.verify.length, 1);
  assert.equal(groups.monitor.length, 1);
  assert.equal(groups.plan.length, 1);
  assert.equal(groups.regular.length, 1);
  assert.equal(Object.values(groups).flat().length, 5);
});

test("all-queue and section lists sort by internal operational score descending", () => {
  const low = makeMonitoredTicket(1, { action_missing: true }, 10);
  const high = makeMonitoredTicket(2, { sla_breached: true }, 90);
  const middle = makeMonitoredTicket(3, { waiting_l3: true }, 40);
  assert.deepEqual(sortByOperationalAttention([low, high, middle]).map((item) => item.id), [2, 3, 1]);
  assert.deepEqual(groupOperationalTickets([low, high]).urgent.map((item) => item.id), [2]);
});

test("filters cover assignee, status, severity, monitoring flag, module, text and only mine", () => {
  const mine = makeMonitoredTicket(1, { verification_failed: true }, 40);
  const other = { ...makeMonitoredTicket(2, { verification_failed: true }, 40), l2_assignee: "Altra persona" };
  const closed = { ...makeMonitoredTicket(3), l2_monitoring_status: "closed" as const };
  const filters = {
    ...emptyOperationalFilters(),
    l2Assignee: DEMO_OPERATOR,
    l2Status: "awaiting_l2_verification",
    severity: "S2",
    monitoringFlag: "verification_failed" as const,
    module: "NOVA Pagamenti",
    search: "flusso",
  };
  assert.deepEqual(filterOperationalTickets([mine, other], filters).map((ticket) => ticket.id), [1]);
  assert.deepEqual(filterOperationalTickets([mine, other], { ...emptyOperationalFilters(), onlyMine: true }).map((ticket) => ticket.id), [1]);
  assert.deepEqual(filterOperationalTickets([mine, other, closed], emptyOperationalFilters()).map((ticket) => ticket.id), [1, 2]);
  assert.deepEqual(filterOperationalTickets([mine, other], { ...filters, search: "missing" }), []);
});

test("reset filters returns every field to its unfiltered state", () => {
  assert.deepEqual(emptyOperationalFilters(), {
    l2Assignee: "",
    l2Status: "",
    severity: "",
    monitoringFlag: "",
    module: "",
    search: "",
    onlyMine: false,
  });
});

test("opening ticket detail uses the existing ticket detail API", async () => {
  const originalFetch = globalThis.fetch;
  const detail = makeMonitoredTicket(34, { waiting_l2_verification: true }, 20);
  let requested = "";
  globalThis.fetch = async (input) => {
    requested = String(input);
    return new Response(JSON.stringify({ ...detail, events: [], verifications: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const result = await loadTicketDetail<MonitoredTicket & { events: unknown[] }>(34);
    assert.equal(requested, "/api/tickets/34");
    assert.equal(result.number, "INC10034");
    assert.equal(result.servicenow_status, "Resolved");
    assert.equal(result.l2_monitoring_status, "awaiting_l2_verification");
  } finally {
    globalThis.fetch = originalFetch;
  }
});


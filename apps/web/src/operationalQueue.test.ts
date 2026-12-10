import assert from "node:assert/strict";
import test from "node:test";
import type { MonitoredTicket } from "@nova/shared";
import { loadOperationalDashboard, loadTicketDetail } from "./operationalData";
import {
  DEMO_OPERATOR,
  emptyOperationalFilters,
  filterOperationalTickets,
  getFlowNextAction,
  getServiceNowStatusCardKey,
  getQueueSection,
  getSeverityDistribution,
  getSogeiTicketReference,
  getTicketCondition,
  groupOperationalTickets,
  sortByOperationalAttention,
  type OperationalFilters,
} from "./operationalQueue";
import { makeMonitoredTicket } from "./operationalQueue.fixtures";

test("the operational queue loads attention and complete ticket lists", async () => {
  const requests: string[] = [];
  const originalFetch = globalThis.fetch;
  const ticket = makeMonitoredTicket(1, { waiting_l2_verification: true }, 20);
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    const payload = [ticket];
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const result = await loadOperationalDashboard(emptyOperationalFilters());
    assert.deepEqual(result.attentionTickets.map((item) => item.number), [ticket.number]);
    assert.deepEqual(result.allTickets.map((item) => item.number), [ticket.number]);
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
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: "API non raggiungibile" }),
    { status: 503, headers: { "content-type": "application/json" } },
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
  const filters: OperationalFilters = {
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
  assert.deepEqual(filterOperationalTickets([mine, other, closed], emptyOperationalFilters(), true).map((ticket) => ticket.id), [1, 2, 3]);
  assert.deepEqual(filterOperationalTickets([mine, other], { ...filters, search: "missing" }), []);
});

test("value badges filter waiting distributors and L3 assignment groups independently", () => {
  const sogeiWaiting = {
    ...makeMonitoredTicket(1),
    servicenow_status: "Attesa Distributore",
    distributor: "SOGEI",
  };
  const capgeminiWaiting = {
    ...makeMonitoredTicket(2),
    servicenow_status: "Attesa Distributore",
    distributor: "CAPGEMINI",
  };
  const sogeiActive = {
    ...makeMonitoredTicket(3),
    servicenow_status: "Attivo",
    distributor: "SOGEI",
  };
  const l3Sogei = {
    ...makeMonitoredTicket(4),
    assignment_group: "SOGEI Supporto",
    internal_group: "NOVA L3 ADS",
  };
  const l3Nova = {
    ...makeMonitoredTicket(5),
    assignment_group: "ASSISTENZA NOVA L2 ADS",
    internal_group: "NOVA L3 ADS",
  };
  const l3Other = {
    ...makeMonitoredTicket(6),
    assignment_group: "SOGEI Supporto",
    internal_group: "Altro gruppo",
  };
  const tickets = [sogeiWaiting, capgeminiWaiting, sogeiActive, l3Sogei, l3Nova, l3Other];

  assert.deepEqual(filterOperationalTickets(tickets, {
    ...emptyOperationalFilters(),
    serviceNowStatusCategory: "waiting_distributor",
    distributors: ["SOGEI"],
  }).map(({ id }) => id), [1]);
  assert.deepEqual(filterOperationalTickets(tickets, {
    ...emptyOperationalFilters(),
    assignedGroups: ["L3"],
    l3AssignmentGroups: ["SOGEI Supporto"],
    groupCardFilters: {
      L1: { assignment_group: "", internal_group: "", distributor: "" },
      L2: { assignment_group: "", internal_group: "", distributor: "" },
      L3: { assignment_group: "", internal_group: "NOVA L3 ADS", distributor: "" },
    },
    groupCardFilterModes: {
      L1: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
      L2: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
      L3: { assignment_group: "not_null", internal_group: "equals", distributor: "equals" },
    },
  }).map(({ id }) => id), [4]);
});

test("assigned-group toggles classify L1/L2 from the queue, L3 from the internal group, and combine selections", () => {
  const l1 = { ...makeMonitoredTicket(1), assignment_group: "ASSISTENZA NOVA L1 ADS" };
  const l2 = { ...makeMonitoredTicket(2), assignment_group: "ASSISTENZA NOVA L2 ADS" };
  const l3 = { ...makeMonitoredTicket(3), assignment_group: "ASSISTENZA NOVA L2 ADS", internal_group: "NOVA L3 ADS" };
  const sogei = { ...makeMonitoredTicket(4), assignment_group: "SOGEI - Supporto" };
  const otherInternalGroup = { ...makeMonitoredTicket(5), internal_group: "NOVA L3 ADS - altro" };
  const l1CaseVariant = { ...makeMonitoredTicket(6), assignment_group: "assistenza nova l1 ads" };
  const tickets = [l1, l2, l3, sogei, otherInternalGroup, l1CaseVariant];

  assert.deepEqual(filterOperationalTickets(tickets, { ...emptyOperationalFilters(), assignedGroups: ["L1"] }).map(({ id }) => id), [1, 6]);
  assert.deepEqual(filterOperationalTickets(tickets, { ...emptyOperationalFilters(), assignedGroups: ["L2"] }).map(({ id }) => id), [2]);
  assert.deepEqual(filterOperationalTickets(tickets, { ...emptyOperationalFilters(), assignedGroups: ["L3"] }).map(({ id }) => id), [3]);
  assert.deepEqual(filterOperationalTickets(tickets, { ...emptyOperationalFilters(), assignedGroups: ["L1", "L3"] }).map(({ id }) => id), [1, 3, 6]);
});

test("assigned-group cards can match a configured field and value", () => {
  const ticket = {
    ...makeMonitoredTicket(1),
    assignment_group: "",
    internal_group: "",
    distributor: "CAPGEMINI",
  };
  const groupCardFilters = {
    L1: { assignment_group: "unused", internal_group: "", distributor: "" },
    L2: { assignment_group: "", internal_group: "", distributor: "Capgemini" },
    L3: { assignment_group: "", internal_group: "unused", distributor: "" },
  };
  const filters: OperationalFilters = {
    ...emptyOperationalFilters(),
    assignedGroups: ["L2"],
    groupCardFilters,
  };

  assert.deepEqual(filterOperationalTickets([ticket], filters).map(({ id }) => id), [1]);
  assert.deepEqual(filterOperationalTickets([{
    ...ticket,
    internal_group: "NOVA L3 ADS",
  }], filters), []);
  assert.deepEqual(filterOperationalTickets([ticket], {
    ...filters,
    groupCardFilters: {
      ...groupCardFilters,
      L2: { ...groupCardFilters.L2, internal_group: "wrong" },
    },
  }), []);
});

test("assigned-group field filters support non-null, OR and AND operators", () => {
  const ticket = {
    ...makeMonitoredTicket(1),
    assignment_group: "Assistenza Nova L2 ADS",
    internal_group: "NOVA L3 ADS",
    distributor: "SOGEI",
  };
  const filters: OperationalFilters = {
    ...emptyOperationalFilters(),
    assignedGroups: ["L2"],
    groupCardFilters: {
      L1: { assignment_group: "", internal_group: "", distributor: "" },
      L2: { assignment_group: "Assistenza, L2", internal_group: "", distributor: "SOGEI, CAPGEMINI" },
      L3: { assignment_group: "", internal_group: "", distributor: "" },
    },
    groupCardFilterModes: {
      L1: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
      L2: { assignment_group: "and", internal_group: "not_null", distributor: "or" },
      L3: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
    },
  };

  assert.deepEqual(filterOperationalTickets([ticket], filters).map(({ id }) => id), [1]);
  assert.deepEqual(filterOperationalTickets([{
    ...ticket,
    assignment_group: "Assistenza Nova ADS",
  }], filters), []);
  assert.deepEqual(filterOperationalTickets([{
    ...ticket,
    internal_group: "",
  }], filters), []);
  assert.deepEqual(filterOperationalTickets([{
    ...ticket,
    distributor: "TELECONSYS",
  }], filters), []);
});

test("ServiceNow status cards normalize the requested states and ignore unrelated states", () => {
  assert.equal(getServiceNowStatusCardKey("Attivo"), "active");
  assert.equal(getServiceNowStatusCardKey("Attesa Utente"), "waiting_user");
  assert.equal(getServiceNowStatusCardKey("Attesa Distributore"), "waiting_distributor");
  assert.equal(getServiceNowStatusCardKey("Completato"), "completed");
  assert.equal(getServiceNowStatusCardKey("Chiuso"), "completed");
  assert.equal(getServiceNowStatusCardKey("Closed - Complete"), "completed");
  assert.equal(getServiceNowStatusCardKey("Completato - Risolto"), "completed");
  assert.equal(getServiceNowStatusCardKey("Resolved"), null);
});

test("SOGEI reference extracts the numeric ID from mixed contract data regardless of its label", () => {
  assert.deepEqual(
    getSogeiTicketReference("CI SOGEI 0012345", "https://sogei.example/ticket/"),
    { id: "0012345", url: "https://sogei.example/ticket/0012345" },
  );
  assert.deepEqual(
    getSogeiTicketReference("[NO_GAR] 123456", "https://sogei.example/ticket"),
    { id: "123456", url: "https://sogei.example/ticket/123456" },
  );
  assert.deepEqual(
    getSogeiTicketReference("[GAR] 123456", "https://sogei.example/ticket"),
    { id: "123456", url: "https://sogei.example/ticket/123456" },
  );
  assert.deepEqual(
    getSogeiTicketReference("[ALTRO 2025] [GAR] 123456", "https://sogei.example/ticket"),
    { id: "123456", url: "https://sogei.example/ticket/123456" },
  );
  assert.deepEqual(getSogeiTicketReference("SOGEI TCS 4321", ""), { id: "4321", url: null });
  assert.equal(getSogeiTicketReference("Contratto senza ID", "https://sogei.example/ticket"), null);
});

test("ServiceNow status, category, and severity filters narrow the operational queue", () => {
  const activeHigh = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", severity: "High" };
  const activeMedium = { ...makeMonitoredTicket(2), servicenow_status: "Attivo", severity: "Medium" };
  const waitingHigh = { ...makeMonitoredTicket(3), servicenow_status: "Attesa Utente", severity: "High" };
  const tickets = [activeHigh, activeMedium, waitingHigh];

  assert.deepEqual(
    filterOperationalTickets(tickets, { ...emptyOperationalFilters(), serviceNowStatusCategory: "active" }).map(({ id }) => id),
    [1, 2],
  );
  assert.deepEqual(
    filterOperationalTickets(tickets, { ...emptyOperationalFilters(), serviceNowStatus: "Attivo" }).map(({ id }) => id),
    [1, 2],
  );
  assert.deepEqual(
    filterOperationalTickets(tickets, { ...emptyOperationalFilters(), severity: "High" }).map(({ id }) => id),
    [1, 3],
  );
  assert.deepEqual(
    filterOperationalTickets(tickets, { ...emptyOperationalFilters(), serviceNowStatus: "Attivo", severity: "High" }).map(({ id }) => id),
    [1],
  );
  const completed = { ...makeMonitoredTicket(4), servicenow_status: "Closed - Complete" };
  assert.deepEqual(filterOperationalTickets([completed], emptyOperationalFilters()).map(({ id }) => id), []);
  assert.deepEqual(
    filterOperationalTickets([completed], { ...emptyOperationalFilters(), serviceNowStatus: "Closed - Complete" }, true).map(({ id }) => id),
    [4],
  );
});

test("ticket condition uses the requested L1 group and assigned-to rules", () => {
  const unassigned = {
    ...makeMonitoredTicket(1),
    assignment_group: "ASSISTENZA NOVA L1 ADS",
    servicenow_assigned_to: "",
  };
  const assigned = { ...unassigned, id: 2, servicenow_assigned_to: "Operatore L1" };
  const l3 = { ...makeMonitoredTicket(3), internal_group: "NOVA L3 ADS" };
  const sogeiRelease = { ...makeMonitoredTicket(6), distributor: "SOGEI", internal_group: "" };
  const otherDistributor = { ...sogeiRelease, id: 7, distributor: "CAPGEMINI" };
  const otherInternalGroup = { ...sogeiRelease, id: 8, internal_group: "NOVA L3 ADS" };
  const completedSogei = { ...sogeiRelease, id: 9, servicenow_status: "Completato" };
  const activeL2 = {
    ...makeMonitoredTicket(11),
    servicenow_status: "Attivo",
    assignment_group: "ASSISTENZA NOVA L2 ADS",
  };
  const tcsRelease = { ...makeMonitoredTicket(10), distributor: "TELECONSYS Spa" };
  const completedL1 = { ...unassigned, id: 4, servicenow_status: "Completato" };
  const completedL3 = { ...l3, id: 5, servicenow_status: "Completato" };

  assert.equal(getTicketCondition(unassigned), "DA PRENDERE IN CARICO (L2)");
  assert.equal(getTicketCondition(assigned), "IN LAVORAZIONE (L1)");
  assert.equal(getTicketCondition(l3), "IN GESTIONE L3");
  assert.equal(getTicketCondition(sogeiRelease), "IN RILASCIO SOGEI");
  assert.equal(getTicketCondition(otherInternalGroup), "IN RILASCIO SOGEI");
  assert.equal(getTicketCondition(tcsRelease), "IN RILASCIO TCS");
  assert.equal(getTicketCondition(activeL2), "IN LAVORAZIONE L2");
  assert.notEqual(getTicketCondition(otherDistributor), "IN RILASCIO SOGEI");
  assert.equal(getTicketCondition(completedSogei), "CHIUSO");
  assert.equal(getTicketCondition(completedL1), "CHIUSO");
  assert.equal(getTicketCondition(completedL3), "CHIUSO");
});

test("next action follows the flow even when a manual action is already stored", () => {
  const development = {
    ...makeMonitoredTicket(1),
    assignment_group: "ASSISTENZA NOVA L1 ADS",
    servicenow_assigned_to: "",
    servicenow_status: "Attivo",
    l2_monitoring_status: "new" as const,
    next_action: "Azione manuale precedente",
  };
  const waitingUser = { ...development, servicenow_status: "Attesa Utente" };
  const sogeiRelease = {
    ...development,
    servicenow_status: "Attesa Distributore",
    internal_group: "SOGEI ADS",
    l2_monitoring_status: "new" as const,
  };
  const validation = {
    ...development,
    servicenow_status: "Resolved",
    l2_monitoring_status: "awaiting_l2_verification" as const,
  };

  assert.match(getFlowNextAction(development), /test del bug in sviluppo/);
  assert.doesNotMatch(getFlowNextAction(development), /Azione manuale precedente/);
  assert.match(getFlowNextAction(waitingUser), /informazioni dell’utente/);
  assert.match(getFlowNextAction(sogeiRelease), /rilascio in validazione\/produzione/);
  assert.match(getFlowNextAction(validation), /testare il bug in validazione/i);
});

test("severity distribution counts tickets by their displayed severity", () => {
  const tickets = [
    { ...makeMonitoredTicket(1), severity: "S2" },
    { ...makeMonitoredTicket(2), severity: "S2" },
    { ...makeMonitoredTicket(3), severity: "Critical" },
    { ...makeMonitoredTicket(4), severity: "" },
  ];
  assert.deepEqual(getSeverityDistribution(tickets), [
    { severity: "Critical", count: 1 },
    { severity: "S2", count: 2 },
    { severity: "Non specificata", count: 1 },
  ]);
});

test("reset filters returns every field to its unfiltered state", () => {
  assert.deepEqual(emptyOperationalFilters(), {
    assignedGroups: [],
    distributors: [],
    l3AssignmentGroups: [],
    l2Assignee: "",
    l2Status: "",
    serviceNowStatus: "",
    serviceNowStatusCategory: "",
    severity: "",
    condition: "",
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


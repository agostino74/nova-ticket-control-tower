import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_TICKET_CONDITION, MONITOR_TICKET_CONDITION, type DashboardCardConfiguration, type MonitoredTicket, type OperationalConfiguration, type TicketConditionRule } from "@nova/shared";
import { loadOperationalDashboard, loadTicketDetail } from "./operationalData";
import {
  emptyOperationalFilters,
  filterOperationalTickets,
  getNextAction,
  getServiceNowStatusCardKey,
  getSeverityDistribution,
  getSogeiTicketReference,
  getTicketCondition,
  groupTicketsByCondition,
  groupTicketsByManagement,
  sortQueueTickets,
  sortQueueByColumn,
  type OperationalFilters,
} from "./operationalQueue";
import { makeMonitoredTicket } from "./operationalQueue.fixtures";
import { matchesDashboardCard } from "./dashboardCards";

test("reopened tickets can match a card and a condition independently of manual highlighting", () => {
  const ticket = makeMonitoredTicket(1);
  const reopened = { ...ticket, service_sla: { phases: [], reopenings: 1, reopened: true, firstObservation: null } };
  const criterion = { field: "reopened", operator: "equals", value: "1" } as const;
  const condition: TicketConditionRule = {
    ...EMPTY_TICKET_CONDITION, id: "reopened", label: "Riaperto", criteria: [criterion],
  };
  const card: DashboardCardConfiguration = {
    id: "reopened", label: "Riaperti", color: "auto", base: "all", match: "all", rules: [criterion],
  };
  assert.equal(getTicketCondition(reopened, [condition]), "Riaperto");
  assert.notEqual(getTicketCondition(ticket, [condition]), "Riaperto");
  assert.equal(matchesDashboardCard(reopened, card, Date.now()), true);
  assert.equal(matchesDashboardCard({ ...ticket, highlighted: 1 }, card, Date.now()), false);
});

test("queue search matches linked IDs, imported SOGEI references and ServiceNow fields", () => {
  const ticket = {
    ...makeMonitoredTicket(1),
    sogei_work_item_id: "825691",
    ado_id: "736482",
    contracts_ci: "[SOGEI] 947503",
    servicenow_assigned_to: "Luca Verdi",
    description: "Errore durante la protocollazione",
  };
  const tickets = [ticket, makeMonitoredTicket(2)];
  for (const search of ["82569", "736482", "947503", "  LUCA VERDI ", "protocollazione"]) {
    assert.deepEqual(filterOperationalTickets(tickets, { ...emptyOperationalFilters(), search }), [ticket]);
  }
});

test("condition criteria on the same field can match alternatives or require all criteria", () => {
  const ticket = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", distributor: "SOGEI" };
  const rule: TicketConditionRule = {
    ...EMPTY_TICKET_CONDITION, id: "release", label: "In rilascio", match: "any",
    criteria: [{ field: "distributor", value: "SOGEI" }, { field: "distributor", value: "TELECONSYS Spa" }],
  };
  assert.equal(getTicketCondition(ticket, [rule]), rule.label);
  assert.equal(getTicketCondition({ ...ticket, distributor: "TELECONSYS Spa" }, [rule]), rule.label);
  assert.equal(getTicketCondition(ticket, [{ ...rule, match: "all" }]), "Attivo");
  assert.equal(getTicketCondition(ticket, [{
    ...rule, match: "all", criteria: [{ field: "status", value: "Attivo" }, { field: "distributor", value: "SOGEI" }],
  }]), rule.label);
  assert.equal(getTicketCondition(ticket, [{
    ...rule, criteria: [{ field: "status", value: null }, { field: "distributor", value: "TELECONSYS Spa" }],
  }]), "Attivo");
  assert.equal(getTicketCondition(ticket, [{
    ...rule, criteria: [{ field: "status", value: null }],
  }]), rule.label);
  const emptyDistributor: TicketConditionRule = {
    ...rule, criteria: [{ field: "distributor", value: null, operator: "empty" }],
  };
  assert.equal(getTicketCondition(ticket, [emptyDistributor]), "Attivo");
  assert.equal(getTicketCondition({ ...ticket, distributor: " " }, [emptyDistributor]), rule.label);
});

test("conditions can combine shared field comparisons and a configured card", () => {
  const ticket = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", distributor: "SOGEI", app_assigned_to: "Operatore" };
  const condition: TicketConditionRule = {
    ...EMPTY_TICKET_CONDITION, id: "shared", label: "Da verificare",
    criteria: [
      { field: "card", value: "sogei" },
      { field: "app_assigned_to", operator: "current_operator", value: "" },
    ],
  };
  const configuration: OperationalFilters = {
    ...emptyOperationalFilters(), operatorName: "Operatore", ticketConditions: [condition], condition: condition.label,
    dashboardCards: [{
      id: "sogei", label: "SOGEI", base: "all", color: "auto", match: "all",
      rules: [{ field: "distributor", operator: "equals", value: "SOGEI" }],
    }],
  };
  assert.deepEqual(filterOperationalTickets([ticket, { ...ticket, distributor: "Altro" }], configuration), [ticket]);
  assert.equal(getTicketCondition(ticket, [condition], Date.now(), { ...configuration, operatorName: "Altro" }), "Attivo");
});

test("exact TAG criteria distinguish GAR from NO GAR in conditions and next actions", () => {
  const ticket = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", tag: "NOVA; NO GAR", next_action: null };
  const criterion = { field: "tag", operator: "equals", value: "NO_GAR" } as const;
  assert.equal(getTicketCondition(ticket, [
    { ...EMPTY_TICKET_CONDITION, id: "gar", label: "In garanzia", criteria: [{ ...criterion, value: "GAR" }] },
    { ...EMPTY_TICKET_CONDITION, id: "no-gar", label: "Non in garanzia", criteria: [criterion] },
  ]), "Non in garanzia");
  assert.equal(getNextAction(ticket, { nextActionRules: [
    { id: "gar", text: "Gestire in garanzia", match: "all", rules: [{ ...criterion, value: "GAR" }] },
    { id: "no-gar", text: "Verificare il perimetro", match: "all", rules: [criterion] },
  ] }).text, "Verificare il perimetro");
});

test("management grouping uses the first match and retains unmatched tickets", () => {
  const sogei = { ...makeMonitoredTicket(1), distributor: "SOGEI", internal_group: "NOVA L3 ADS" };
  const unmatched = makeMonitoredTicket(2);
  assert.deepEqual(groupTicketsByManagement([sogei, unmatched], [
    { id: "sogei", label: "Sogei", match: "all", criteria: [{ field: "distributor", operator: "equals", value: "SOGEI" }] },
    { id: "L3", label: "L3", match: "all", criteria: [{ field: "internal_group", operator: "equals", value: "NOVA L3 ADS" }] },
  ]), [["Sogei", [sogei]], ["L3", []], ["Senza gruppo di gestione", [unmatched]]]);
});

test("the first matching configured action takes precedence over a user note", () => {
  const ticket = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", next_action: null };
  const rule = { ...EMPTY_TICKET_CONDITION, label: "In lavorazione", status: "Attivo" };
  const rules = [
    { ...rule, id: "closed", status: "Chiuso", nextAction: "Ignorare" },
    { ...rule, id: "badge-only", nextAction: "  " },
    { ...rule, id: "first", nextAction: " Prima azione ", nextActionCategory: "follow_up" as const },
    { ...rule, id: "second", nextAction: "Seconda azione" },
  ];
  assert.deepEqual(getNextAction(ticket, { ticketConditions: rules }), { text: "Prima azione", source: "automatic", category: "follow_up" });
  assert.deepEqual(getNextAction({ ...ticket, next_action: "  Azione utente  ", next_action_owner: "Owner" }, { ticketConditions: rules }),
    { text: "Prima azione", source: "automatic", category: "follow_up" });
  assert.deepEqual(getNextAction({ ...ticket, next_action: "  Azione utente  ", next_action_owner: "Owner" }, { nextActionRules: [] }),
    { text: "Azione utente", source: "user", owner: "Owner", category: null });
  assert.deepEqual(filterOperationalTickets([ticket], {
    ...emptyOperationalFilters(), ticketConditions: rules, search: "prima azione",
  }), [ticket]);
  const manual = { ...ticket, next_action: "Azione utente", next_action_category: "test" as const };
  assert.deepEqual(filterOperationalTickets([manual], {
    ...emptyOperationalFilters(), nextActionRules: [], search: "azione utente",
  }), [manual]);
  assert.equal(filterOperationalTickets([manual], {
    ...emptyOperationalFilters(), ticketConditions: rules, search: "azione utente",
  }).length, 0);
  assert.equal(filterOperationalTickets([manual], {
    ...emptyOperationalFilters(), ticketConditions: rules, search: "prima azione",
  }).length, 1);
});

test("next action rules combine card membership, conditions and ticket fields in priority order", () => {
  const ticket = { ...makeMonitoredTicket(1), next_action: null, servicenow_status: "Attivo", distributor: "SOGEI" };
  const config: Pick<OperationalConfiguration, "dashboardCards" | "ticketConditions" | "nextActionRules"> = {
    dashboardCards: [{
      id: "sogei", label: "SOGEI", base: "open", color: "auto", match: "all",
      rules: [{ field: "distributor", operator: "equals", value: "SOGEI" }],
    }],
    ticketConditions: [
      { ...EMPTY_TICKET_CONDITION, id: "general", label: "Generale", status: "Attivo" },
      { ...EMPTY_TICKET_CONDITION, id: "active", label: "Attivo", status: "Attivo" },
    ],
    nextActionRules: [
      { id: "test", text: "Avviare il collaudo", match: "all", rules: [
        { field: "card", value: "sogei" },
        { field: "condition", value: "active" },
        { field: "number", operator: "equals", value: ticket.number },
      ] },
      { id: "follow", text: "Sollecitare il distributore", match: "any", rules: [
        { field: "card", value: "deleted" }, { field: "condition", value: "active" },
      ] },
    ],
  };
  assert.equal(getNextAction(ticket, config).text, "Avviare il collaudo");
  assert.equal(getNextAction({ ...ticket, distributor: "Altro" }, config).text, "Sollecitare il distributore");
  assert.equal(getNextAction({ ...ticket, number: "ALTRO" }, config).text, "Sollecitare il distributore");
  assert.equal(getNextAction(ticket, { ...config, nextActionRules: [...config.nextActionRules!].reverse() }).text,
    "Sollecitare il distributore");
});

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

test("only mine skips the legacy assignee filter on the attention API", async () => {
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
    assert.equal(params.get("l2_assignee"), null);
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

test("condition groups use the ServiceNow state and its duration instead of inactivity", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const inactive = { ...makeMonitoredTicket(1, { inactive_ticket: true }), servicenow_status: "Attivo" };
  const old = { ...inactive, id: 2, servicenow_status: "Attesa Distributore", servicenow_status_since: "2026-12-15T12:00:00Z" };
  const recent = { ...old, id: 3, servicenow_status_since: "2026-12-16T10:00:00Z" };
  const tickets = [inactive, old, recent];
  const groups = groupTicketsByCondition(tickets, [MONITOR_TICKET_CONDITION], now);
  assert.deepEqual(groups.get("DA MONITORARE"), [old]);
  assert.deepEqual(groups.get("Senza condizione"), [inactive, recent]);
  assert.deepEqual(groupTicketsByCondition(tickets, [], now).get("Senza condizione"), tickets);
});

test("queue sorts by check date and ticket number", () => {
  const urgent = { ...makeMonitoredTicket(1, { waiting_l3: true }, 50), next_check_at: null, severity: "Low" };
  const later = { ...makeMonitoredTicket(2, { waiting_l3: true }, 10), next_check_at: "2026-12-17T10:00:00Z", severity: "High" };
  const first = { ...later, id: 3, number: "INC1003", next_check_at: "2026-12-16T10:00:00Z" };
  const tied = { ...first, id: 4, number: "INC1004" };
  const tickets = [tied, later, first, urgent];
  assert.deepEqual(sortQueueTickets(tickets).map(({ id }) => id), [3, 4, 2, 1]);
  assert.deepEqual(sortQueueByColumn(tickets, { column: "severity", direction: "asc" }, undefined, 0).map(({ id }) => id), [1, 2, 3, 4]);
  assert.deepEqual(sortQueueByColumn(tickets, { column: "severity", direction: "desc" }, undefined, 0).map(({ id }) => id), [2, 3, 4, 1]);
});

test("queue columns sort ticket numbers naturally and keep missing dates at the bottom", () => {
  const first = { ...makeMonitoredTicket(1), number: "INC2", servicenow_status: "Attivo", servicenow_updated_at: "15/12/2026 10:00" };
  const second = { ...makeMonitoredTicket(2), number: "INC10", servicenow_status: "Attesa Utente", servicenow_updated_at: "2026-12-16 08:00:00" };
  const missing = { ...makeMonitoredTicket(3), number: "INC11", servicenow_updated_at: null };
  const tickets = [missing, second, first];
  const now = Date.parse("2026-12-16T12:00:00Z");
  assert.deepEqual(sortQueueByColumn(tickets, { column: "number", direction: "asc" }, undefined, now), [first, second, missing]);
  assert.deepEqual(sortQueueByColumn(tickets, { column: "servicenow_updated_at", direction: "asc" }, undefined, now), [first, second, missing]);
  assert.deepEqual(sortQueueByColumn(tickets, { column: "servicenow_updated_at", direction: "desc" }, undefined, now), [second, first, missing]);
  assert.deepEqual(sortQueueByColumn(tickets, { column: "condition", direction: "asc" }, [], now), [second, first, missing]);
});

test("filters cover assignee, status, severity, monitoring flag, module, text and only mine", () => {
  const operatorName = "Agostino Di Meglio";
  const mine = { ...makeMonitoredTicket(1, { verification_failed: true }, 40), app_assigned_to: operatorName };
  const other = { ...makeMonitoredTicket(2, { verification_failed: true }, 40), l2_assignee: "Altra persona" };
  const closed = { ...makeMonitoredTicket(3), l2_monitoring_status: "closed" as const };
  const filters: OperationalFilters = {
    ...emptyOperationalFilters(),
    l2Assignee: operatorName,
    l2Status: "awaiting_l2_verification",
    severity: "S2",
    monitoringFlag: "verification_failed" as const,
    module: "NOVA Pagamenti",
    search: "flusso",
  };
  assert.deepEqual(filterOperationalTickets([mine, other], filters).map((ticket) => ticket.id), [1]);
  const fromServiceNow = { ...other, id: 4, servicenow_assigned_to: "  AGOSTINO  DI MEGLIO " };
  const legacyOnly = { ...mine, id: 5, app_assigned_to: "" };
  assert.deepEqual(filterOperationalTickets([mine, other, fromServiceNow, legacyOnly], {
    ...emptyOperationalFilters(), onlyMine: true, operatorName,
  }).map((ticket) => ticket.id), [1, 4]);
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

test("the ready-to-test condition requires Contratti CI and a verified Resolved TCS state", () => {
  const ready = {
    ...makeMonitoredTicket(1),
    servicenow_status: "Attivo",
    distributor: "Teleconsys Spa",
    contracts_ci: "CI SOGEI 123",
    tcs_state: "Resolved",
  };
  assert.equal(getTicketCondition(ready), "DA TESTARE");
  assert.equal(getTicketCondition({ ...ready, contracts_ci: " " }), "IN RILASCIO TCS");
  assert.equal(getTicketCondition({ ...ready, tcs_state: "Closed" }), "IN RILASCIO TCS");
  assert.equal(getTicketCondition({ ...ready, tcs_state_sync_failed: 1 }), "IN RILASCIO TCS");
  assert.equal(getTicketCondition({ ...ready, servicenow_status: "Completato" }), "CHIUSO");
});

test("tickets without a configured or manual action show the empty state", () => {
  for (const servicenow_status of ["Attivo", "Attesa Utente", "Attesa Distributore", "Chiuso"]) {
    assert.deepEqual(getNextAction({ ...makeMonitoredTicket(1), servicenow_status, next_action: "  " }), {
      text: "Nessuna prossima azione impostata", source: null, category: null,
    });
  }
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


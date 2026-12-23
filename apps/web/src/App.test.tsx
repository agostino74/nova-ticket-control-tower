import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ConfigurationPage,
  Dashboard,
  OperatorLoginPage,
  TicketDetailView,
  TicketHistoryPage,
  TicketList,
} from "./App";
import { WorkflowPage } from "./WorkflowPage";
import {
  emptyOperationalFilters,
  toggleAssignedGroupSelection,
  toggleFilterValue,
} from "./operationalQueue";
import { makeMonitoredTicket } from "./operationalQueue.fixtures";

const noop = () => {};

test("operator login page is presented before accessing the application", () => {
  const html = renderToStaticMarkup(createElement(OperatorLoginPage, {
    loading: false,
    configured: true,
    statusError: "",
    onLogin: async () => {},
  }));
  assert.match(html, /Accedi all’applicativo/);
  assert.match(html, /autoComplete="username"|autocomplete="username"/);
  assert.match(html, /type="password"/);
  assert.match(html, /Accedi/);
});

function dashboardProps(overrides: Partial<Parameters<typeof Dashboard>[0]> = {}): Parameters<typeof Dashboard>[0] {
  return {
    error: "",
    allTickets: [makeMonitoredTicket(1, { waiting_l2_verification: true }, 20)],
    loading: false,
    filters: emptyOperationalFilters(),
    view: "all",
    includeCompletedTickets: false,
    includeMevTickets: false,
    onSearch: noop,
    onToggleAssignedGroup: noop,
    onFilterServiceNowStatusCategory: noop,
    onToggleDistributor: noop,
    onToggleL3AssignmentGroup: noop,
    onFilterSeverity: noop,
    onOnlyMine: noop,
    onResetFilters: noop,
    onView: noop,
    onOpen: noop,
    onIncludeCompletedTickets: noop,
    onIncludeMevTickets: noop,
    ...overrides,
  };
}

function completedStatusCount(markup: string): number {
  const match = markup.match(/Completati <span aria-hidden="true">· (\d+)<\/span>/);
  assert.ok(match);
  return Number(match[1]);
}

test("dashboard renders backend KPI labels, DEMO warning and attention reasons", () => {
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps()));
  assert.match(html, /Quadro operativo/);
  assert.doesNotMatch(html, /<h2 id="severity-heading">Severità<\/h2>|Distribuzione dei ticket per severità/);
  assert.doesNotMatch(html, /Stati ServiceNow|A colpo d’occhio|Indicatori di presidio/);
  assert.doesNotMatch(html, /Flusso operativo L2|verifica finale L2/);
  for (const group of ["L1", "L2", "L3"]) assert.match(html, new RegExp(`>${group} · \\d+<`));
  assert.match(html, /ASSISTENZA NOVA L1 ADS/i);
  assert.match(html, /ASSISTENZA NOVA L2 ADS/i);
  assert.match(html, /NOVA L3 ADS/i);
  assert.match(html, />Tutti gli aperti</);
  assert.match(html, /IN ATTESA INFORMAZIONI DALL&#x27;UTENTE/);
  assert.match(html, /IN ATTESA CHE IL DISTRIBUTORE FACCIA UN&#x27;AZIONE/);
  assert.doesNotMatch(html, /service-status-card service-status-completed/);
  assert.match(html, /aria-label="Data apertura"/);
  assert.match(html, /aria-label="Data ultima modifica"/);
  assert.match(html, /servicenow-status ticket-condition-badge">Resolved/);
  assert.match(html, /servicenow-status ticket-condition-badge">/);
  assert.doesNotMatch(html, /ticket-card-condition/);
  assert.doesNotMatch(html, /Richiede attenzione perché:/);
  assert.doesNotMatch(html, /Priorità operativa interna/);
  assert.doesNotMatch(html, /Tempo nello stato/);
  assert.match(html, /Nascondi anteprima/);
  assert.doesNotMatch(html, />Ordina per</);
  assert.match(html, /aria-label="Severity"/);
  assert.match(html, /Raggruppa per/);
  assert.match(html, /aria-pressed="true"/);
});

test("grouped queue rows use the same compact layout as ungrouped rows", () => {
  const ticket = {
    ...makeMonitoredTicket(1),
    urgency: "4 - Low",
    priority: "1 - Critical",
  };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [ticket],
  })));

  assert.match(html, /class="workboard-row"/);
  assert.match(html, /class="workboard-row-condition"/);
  assert.doesNotMatch(html, /class="operational-ticket"|4 - Bassa|1 - Critical/);
});

test("Ticket NOVA list shows the extracted SOGEI ID column", () => {
  const html = renderToStaticMarkup(createElement(TicketList, {
    tickets: [{ ...makeMonitoredTicket(1), contracts_ci: "[GAR] 123456" }],
    loading: false,
    search: "",
    statusFilter: "",
    priorityFilter: "",
    onSearch: noop,
    onStatus: noop,
    onPriority: noop,
    onOpen: noop,
    onCreate: noop,
  }));

  assert.match(html, /<th>ID SOGEI<\/th>/);
  assert.match(html, /<th>Gruppo interno<\/th>/);
  assert.doesNotMatch(html, /<th>Gruppo interno \(L3\)<\/th>|<th>Modulo \/ sede<\/th>/);
  assert.match(html, /<td>123456<\/td>/);
});

test("dashboard counts ServiceNow statuses with the completed-ticket toggle", () => {
  const statuses = [
    { ...makeMonitoredTicket(1), servicenow_status: "Attivo" },
    { ...makeMonitoredTicket(2), servicenow_status: "Attesa Utente" },
    { ...makeMonitoredTicket(3), servicenow_status: "Attesa Distributore" },
    { ...makeMonitoredTicket(4), servicenow_status: "Chiuso", l2_monitoring_status: "closed" as const },
    { ...makeMonitoredTicket(5), servicenow_status: "Closed - Complete" },
  ];
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: statuses,
  })));

  assert.doesNotMatch(html, /service-status-card service-status-active/);
  assert.match(html, /aria-pressed="false">Attesa Utente · 1<\/button>/);
  assert.match(html, /aria-pressed="false">Attesa Distributore · 1<\/button>/);
  const includedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: statuses,
    includeCompletedTickets: true,
  })));
  assert.doesNotMatch(html, /service-status-card service-status-completed/);
  assert.doesNotMatch(includedHtml, /service-status-card service-status-completed/);
  assert.equal(completedStatusCount(html), 2);
  assert.equal(completedStatusCount(includedHtml), 2);
});

test("the full queue retains waiting tickets and shares the legacy badge and filter rules", () => {
  const waiting = {
    ...makeMonitoredTicket(1, { action_overdue: true }, 50),
    servicenow_status: "Awaiting Vendor",
    severity: " ",
  };
  const active = { ...makeMonitoredTicket(2), servicenow_status: "In Progress" };
  const dashboard = dashboardProps({ allTickets: [active, waiting], view: "all" });
  const render = (overrides: Partial<Parameters<typeof Dashboard>[0]> = {}) =>
    renderToStaticMarkup(createElement(Dashboard, { ...dashboard, ...overrides }));

  const html = render();
  assert.match(html, /2 risultati/);
  assert.match(html, /metric-open"[^>]*><strong>2<\/strong>/);
  assert.match(html, /metric-overdue"[^>]*><strong>2<\/strong>/);
  assert.match(html, /class="workboard-date workboard-opened-at">[^<]+/);
  assert.match(html, /class="workboard-date workboard-updated-at">—<\/span>/);
  assert.match(html, /<dt>Stato<\/dt><dd><span[^>]*>Attesa Distributore<\/span>/);
  assert.match(html, /Ritentare il flusso/);
  assert.ok(html.indexOf(waiting.number) < html.indexOf(active.number));

  const filtered = render({ filters: { ...emptyOperationalFilters(), severity: "Non specificata" } });
  assert.match(filtered, /Filtra per severità Non specificata: 1 ticket/);
  assert.match(filtered, /metric-open"[^>]*><strong>1<\/strong>/);
  assert.match(filtered, /1 risultato/);
  assert.doesNotMatch(filtered, /INC1002/);

  const grouped = render({ view: "all", filters: { ...emptyOperationalFilters(), search: active.number } });
  assert.match(grouped, /1 risultato/);
});

test("severity cards exclude completed tickets unless the include toggle is enabled", () => {
  const open = { ...makeMonitoredTicket(1), severity: "S2" };
  const closed = { ...makeMonitoredTicket(2), severity: "High", servicenow_status: "Chiuso", l2_monitoring_status: "closed" as const };
  const tickets = [open, closed];
  const excludedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: tickets,
  })));
  const includedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: tickets,
    includeCompletedTickets: true,
  })));

  assert.match(excludedHtml, /<input type="checkbox"\/>Completati/);
  assert.match(includedHtml, /<input type="checkbox" checked=""\/>Completati/);
  assert.doesNotMatch(excludedHtml, /aria-label="Filtra per severità High: 1 ticket"/);
  assert.match(includedHtml, /aria-label="Filtra per severità High: 1 ticket"/);
  assert.doesNotMatch(excludedHtml, /service-status-card service-status-completed/);
  assert.equal(completedStatusCount(includedHtml), 1);
  const noCompletedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [open],
    includeCompletedTickets: true,
  })));
  assert.doesNotMatch(noCompletedHtml, /service-status-card service-status-completed/);
});

test("a card can include completed and MEV tickets independently of the ordinary queue", () => {
  const allTickets = [
    { ...makeMonitoredTicket(1), number: "INC-OPEN" },
    { ...makeMonitoredTicket(2), number: "INC-CLOSED", servicenow_status: "Chiuso", l2_monitoring_status: "closed" as const },
    { ...makeMonitoredTicket(3), number: "INC-MEV", assignment_group: "NOVA MEV ADS" },
    { ...makeMonitoredTicket(4), number: "INC-MEV-2", assignment_group: "NOVA MEV ADS" },
    { ...makeMonitoredTicket(5), number: "INC-MEV-CLOSED", assignment_group: "NOVA MEV ADS", servicenow_status: "Chiuso", l2_monitoring_status: "closed" as const },
  ];
  const card = { id: "opened", base: "all", color: "auto", match: "all", rules: [] } as const;
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets,
    cards: [
      { ...card, rules: [], label: "Aperti oggi", includeMevAndCompleted: true },
      { ...card, rules: [], id: "mev", label: "Con MEV", includeMev: true },
      { ...card, rules: [], id: "closed", label: "Con completati", base: "open", includeMevAndCompleted: true, includeMev: false },
    ],
  })));
  assert.match(html, /<strong>5<\/strong><span>Aperti oggi<\/span>/);
  assert.match(html, /<strong>3<\/strong><span>Con MEV<\/span>/);
  assert.match(html, /<strong>2<\/strong><span>Con completati<\/span>/);
  assert.match(html, /1 risultato/);
  assert.doesNotMatch(html, /INC-CLOSED|INC-MEV/);
});

test("the completed-status card shows closed tickets in the queue when the toggle is enabled", () => {
  const completed = {
    ...makeMonitoredTicket(1),
    number: "INC-CLOSED-001",
    servicenow_status: "Closed - Complete",
  };
  const filters = { ...emptyOperationalFilters(), serviceNowStatusCategory: "completed" as const };
  const excludedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [completed],
    filters,
  })));
  const includedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [completed],
    filters,
    includeCompletedTickets: true,
  })));

  assert.doesNotMatch(excludedHtml, /INC-CLOSED-001/);
  assert.match(includedHtml, /INC-CLOSED-001/);
});

test("grouped queue rows show the SOGEI ID beside the ticket number", () => {
  const waiting = {
    ...makeMonitoredTicket(1),
    servicenow_status: "Attesa Distributore",
    contracts_ci: "CI SOGEI 0098765",
  };
  const active = {
    ...makeMonitoredTicket(2),
    servicenow_status: "Attivo",
    contracts_ci: "CI SOGEI 0098765",
  };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [waiting, active],
    sogeiTicketUrlBase: "https://sogei.example/ticket",
  })));

  assert.equal((html.match(/<\/strong> \(0098765\)/g) ?? []).length, 2);
});

test("flow is available as a dedicated reference page", () => {
  const html = renderToStaticMarkup(createElement(WorkflowPage));
  assert.match(html, /<h1>Flusso operativo<\/h1>/);
  assert.match(html, /Team L1 — Triage, classificazione e diagnosi/);
  assert.match(html, /Team L2 — Escalation a L3 e apertura dei ticket DevOps/);
  assert.match(html, /Team L2 — Test in sviluppo/);
  assert.match(html, /Team L3 e Service Manager — Pacchetto e rilascio in collaudo/);
  assert.match(html, /SOGEI — Rilascio in validazione/);
  assert.match(html, /Team L2 — Verifica in validazione/);
  assert.match(html, /10 · KO in validazione/);
  assert.match(html, /Team L2 — Produzione e chiusura/);
});

test("dashboard status and severity badges expose active filter state", () => {
  const active = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", severity: "High" };
  const waiting = { ...makeMonitoredTicket(2), servicenow_status: "Attesa Utente", severity: "Medium" };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [active, waiting],
    filters: { ...emptyOperationalFilters(), serviceNowStatusCategory: "waiting_user", severity: "High" },
  })));
  assert.match(html, /dashboard-value-badge"[^>]*aria-pressed="true">Attesa Utente · 0/);
  assert.match(html, /aria-pressed="true" aria-label="Filtra per severità High: 0 ticket"/);
  assert.match(html, /aria-pressed="false" aria-label="Filtra per severità Medium: 1 ticket"/);
  assert.match(html, /aria-label="Rimuovi Attesa Utente">Attesa Utente ×<\/button>/);
  assert.doesNotMatch(html, /severity-meter/);
});

test("queue scope and personal filter are available outside the detailed filters panel", () => {
  const ticket = { ...makeMonitoredTicket(1), servicenow_status: "In Progress", severity: "High" };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [ticket],
    view: "all",
  })));

  assert.doesNotMatch(html, /Filtri avanzati|Ricerca libera|Severity ServiceNow/);
  assert.match(html, /aria-label="Tutti gli aperti" aria-pressed="true"/);
  const completedIndex = html.indexOf("Includi nella coda");
  const onlyMineIndex = html.indexOf("Le mie attività");
  const waitingIndex = html.indexOf('aria-label="Stato ServiceNow"');
  assert.doesNotMatch(html, /Azzera filtri/);
  assert.ok(onlyMineIndex < completedIndex);
  assert.ok(completedIndex < waitingIndex);
  assert.doesNotMatch(html, /Apri elenco ticket|Aggiorna dati/);
});

test("assigned group filters are visible in the quick filters as exclusive buttons", () => {
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    filters: { ...emptyOperationalFilters(), assignedGroups: ["L1"] },
  })));

  assert.match(html, /workboard-quick-filters[\s\S]*aria-label="Gestione"><span>Gestione<\/span>/);
  assert.match(html, /dashboard-value-badge"[^>]*aria-pressed="true">L1 ·/);
  assert.match(html, /dashboard-value-badge"[^>]*aria-pressed="false">L2 ·/);
});

test("L3 and waiting-distributor cards reveal selectable value badges", () => {
  const l3Ticket = {
    ...makeMonitoredTicket(1),
    assignment_group: "ASSISTENZA NOVA L2 ADS",
    internal_group: "NOVA L3 ADS",
  };
  const waitingSogei = {
    ...makeMonitoredTicket(2),
    servicenow_status: "Attesa Distributore",
    distributor: "SOGEI",
  };
  const waitingCapgemini = {
    ...makeMonitoredTicket(3),
    servicenow_status: "Attesa Distributore",
    distributor: "CAPGEMINI",
  };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [l3Ticket, waitingSogei, waitingCapgemini],
    filters: {
      ...emptyOperationalFilters(),
      assignedGroups: ["L3"],
      l3AssignmentGroups: ["ASSISTENZA NOVA L2 ADS"],
      serviceNowStatusCategory: "waiting_distributor",
      distributors: ["SOGEI"],
    },
  })));

  assert.match(html, /aria-label="Filtra L3 per gruppo assegnatario"/);
  assert.match(html, /dashboard-value-badge selected"[^>]*aria-pressed="true">ASSISTENZA NOVA L2 ADS/);
  assert.match(html, /aria-label="Filtra attesa distributore"/);
  assert.match(html, /dashboard-value-badge selected"[^>]*aria-pressed="true">SOGEI/);
  assert.match(html, /dashboard-value-badge"[^>]*aria-pressed="false">CAPGEMINI/);
});

test("assigned group cards are exclusive while their value badges support multi-selection", () => {
  assert.deepEqual(toggleAssignedGroupSelection([], "L1"), ["L1"]);
  assert.deepEqual(toggleAssignedGroupSelection(["L1"], "L2"), ["L2"]);
  assert.deepEqual(toggleAssignedGroupSelection(["L2"], "L2"), []);
  assert.deepEqual(toggleFilterValue(["SOGEI"], "CAPGEMINI"), ["SOGEI", "CAPGEMINI"]);
  assert.deepEqual(toggleFilterValue(["SOGEI", "CAPGEMINI"], "SOGEI"), ["CAPGEMINI"]);
});

test("condition badges color assignment states and let completed ServiceNow status take precedence", () => {
  const unassigned = {
    ...makeMonitoredTicket(1),
    assignment_group: "ASSISTENZA NOVA L1 ADS",
    servicenow_assigned_to: "",
  };
  const inProgress = { ...unassigned, id: 2, servicenow_assigned_to: "Operatore L1" };
  const completed = { ...unassigned, id: 3, servicenow_status: "Completato" };
  const sogeiRelease = {
    ...unassigned,
    id: 4,
    distributor: "SOGEI",
    internal_group: "",
  };
  const completedSogei = { ...sogeiRelease, id: 5, servicenow_status: "Completato" };
  const tcsRelease = { ...unassigned, id: 6, distributor: "TELECONSYS Spa" };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [unassigned, inProgress, completed, sogeiRelease, completedSogei, tcsRelease],
    includeCompletedTickets: true,
  })));

  assert.match(html, /ticket-condition-badge ticket-condition-unassigned">DA PRENDERE IN CARICO \(L2\)/);
  assert.match(html, /ticket-condition-badge ticket-condition-in-progress">IN LAVORAZIONE \(L1\)/);
  assert.match(html, /ticket-condition-badge ticket-condition-closed">CHIUSO/);
  assert.match(html, /ticket-condition-badge ticket-condition-sogei-release">IN RILASCIO SOGEI/);
  assert.match(html, /ticket-condition-badge ticket-condition-tcs-release">IN RILASCIO TCS/);
});

test("dashboard exposes loading, API error and understandable empty states", () => {
  const loadingHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    loading: true,
    allTickets: [],
  })));
  assert.match(loadingHtml, /Caricamento delle attività/);

  const emptyHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [],
  })));
  assert.match(emptyHtml, /Nessun ticket corrisponde ai filtri selezionati/);

  const errorHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    error: "Impossibile aggiornare la dashboard. API non raggiungibile",
    allTickets: [],
  })));
  assert.match(errorHtml, /role="alert"/);
  assert.match(errorHtml, /API non raggiungibile/);
});

test("ticket detail clearly separates ServiceNow and L2 statuses without a simulated SLA", () => {
  const ticket = {
    ...makeMonitoredTicket(4612, { waiting_l2_verification: true }, 140),
    events: [],
    verifications: [],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    onBack: noop,
    onSaveNextAction: noop,
  }));
  assert.match(html, /STATO SERVICENOW/);
  assert.match(html, /STATO OPERATIVO NOVA/);
  assert.match(html, /Resolved/);
  assert.match(html, /In attesa verifica L2/);
  assert.match(html, /Monitoraggio/);
  assert.match(html, /Cosa succede adesso\?/);
  assert.doesNotMatch(html, /SLA DEMO/);
  assert.match(html, /Verifica L2 richiesta/);
  assert.doesNotMatch(html, /monitoring-score/);
  assert.doesNotMatch(html, /Azioni workflow L2|transition-button/);

  const modalHtml = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    modal: true,
    onBack: noop,
    onSaveNextAction: noop,
  }));
  assert.match(modalHtml, /id="ticket-detail-title"/);
  assert.doesNotMatch(modalHtml, /class="back-link"|Tutti i ticket/);
});

test("ticket detail omits the removed L2 intake badge but keeps the operational status", () => {
  const ticket = {
    ...makeMonitoredTicket(4613),
    l2_monitoring_status: "new" as const,
    events: [],
    verifications: [],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    onBack: noop,
    onSaveNextAction: noop,
  }));

  assert.doesNotMatch(html, /L2 · Da prendere in carico/);
  assert.match(html, /STATO OPERATIVO NOVA<\/span><strong class="status status-new">Da prendere in carico/);
});

test("configuration page exposes L2 rules, operational priority and ServiceNow SLA settings", () => {
  const configuration = {
    dashboardCards: [],
    sogeiTicketUrlBase: "https://sogei.example/ticket",
    groupCardFilters: {
      L1: { assignment_group: "Assistenza Nova L1 ADS", internal_group: "", distributor: "" },
      L2: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "", distributor: "" },
      L3: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "Nova L3 ADS", distributor: "" },
    },
    groupCardFilterModes: {
      L1: { assignment_group: "equals" as const, internal_group: "equals" as const, distributor: "equals" as const },
      L2: { assignment_group: "equals" as const, internal_group: "equals" as const, distributor: "equals" as const },
      L3: { assignment_group: "equals" as const, internal_group: "equals" as const, distributor: "equals" as const },
    },
    azureDevOps: {
      projectUrl: "https://dev.azure.com/nova/project",
      workItemType: "Bug",
      fieldMappings: {
        title: "System.Title",
        reproSteps: "Microsoft.VSTS.TCM.ReproSteps",
        severity: "Microsoft.VSTS.Common.Severity",
        tags: "System.Tags",
      },
      tags: "SERVICE_NOW, PRESIDIO_NOVA",
      severityMapping: { "1": "2 - High", "2": "3 - Medium", "3": "4 - Low", "4": "4 - Low" },
    },
    thresholds: {
      inactiveAfterHours: 24,
      waitingL3AfterHours: 24,
      waitingL2VerificationAfterHours: 8,
      nextCheckReminderHours: 2,
      retestOverdueGraceHours: 0,
    },
    updatedAt: "2026-11-11T12:00:00.000Z",
  };
  const html = renderToStaticMarkup(createElement(ConfigurationPage, {
    configuration,
    savedConfiguration: configuration,
    history: [],
    loading: false,
    saving: false,
    onChange: noop,
    onSubmit: noop,
    onReset: noop,
  }));
  assert.match(html, /Ticket senza attività da X ore/);
  assert.match(html, /Azure DevOps/);
  assert.match(html, /URL del progetto Azure DevOps/);
  assert.equal((html.match(/<span>Area Path<\/span>/g) ?? []).length, 2);
  assert.equal((html.match(/<span>Iteration Path<\/span>/g) ?? []).length, 2);
  assert.match(html, /AZURE_DEVOPS_PAT/);
  assert.match(html, /Repro Steps · campo DevOps/);
  assert.match(html, /URL base ticket SOGEI/);
  assert.match(html, /<h2 id="management-groups-title">Gestione<\/h2>/);
  assert.match(html, /Gruppo assegnatario/);
  assert.match(html, /Gruppo interno/);
  assert.match(html, /Distributore/);
  assert.match(html, /Valorizzato/);
  assert.match(html, /Almeno un criterio \(OR\)/);
  assert.match(html, /Tutti i criteri \(AND\)/);
  for (const group of ["L1", "L2", "L3"]) {
    assert.ok(html.includes(`<legend>${group}</legend>`));
  }
  assert.match(html, /numero estratto da/);
  assert.match(html, /Ticket in attesa L3 da X ore/);
  assert.match(html, /Anticipo promemoria prossimo controllo/);
  assert.match(html, /non rappresentano SLA contrattuali/);
  assert.doesNotMatch(html, /monitoring-score/);
  assert.match(html, /Non modifica la priorità o la severity ufficiale/);
  assert.match(html, /Azione scaduta/);
  assert.match(html, /Attesa L3/);
  assert.match(html, /SLA dagli import ServiceNow/);
  assert.match(html, /Ordinamento SLA/);
  assert.doesNotMatch(html, /SLA DEMO/);
});

test("ticket detail keeps operational inputs central and puts summaries in the right rail", () => {
  const ticket = {
    ...makeMonitoredTicket(4612, { waiting_l2_verification: true }, 140),
    events: [],
    verifications: [],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    onBack: noop,
    onSaveNextAction: noop,
  }));

  assert.match(html, /class="detail-layout"/);
  assert.match(html, /class="detail-main"/);
  assert.match(html, /class="detail-aside"/);
  assert.match(html, /Nota per il prossimo passo/);
  assert.doesNotMatch(html, /Verifica della soluzione/);
  assert.match(html, /Monitoraggio/);
  assert.match(html, /Cosa succede adesso\?/);
  assert.doesNotMatch(html, /monitoring-score/);
  const mainColumn = html.split('<aside class="detail-aside">')[0];
  const rightColumn = html.split('<aside class="detail-aside">')[1];
  assert.ok(mainColumn.indexOf("<summary>Timeline") > mainColumn.indexOf("Nota per il prossimo passo"));
  assert.doesNotMatch(rightColumn, /<summary>Timeline/);
  assert.match(html, /140/);
  assert.doesNotMatch(html, /SLA DEMO/);
  assert.match(html, /Verifica L2 richiesta/);
  assert.match(html, /Ritentare il flusso/);
  assert.match(html, /Agostino Di Meglio/);
  assert.match(html, /11\/11/);

  const centralColumn = html.split('<aside class="detail-aside">')[0];
  assert.doesNotMatch(centralColumn, /next-step-guide|verification-guide|workflow-scenarios/);
  assert.doesNotMatch(centralColumn, /Esempio informativo|Esempi di prossimo passo|checklist/i);

  for (const name of ["next_action", "next_action_owner"]) {
    assert.match(html, new RegExp(`name="${name}"`));
  }
  assert.match(html, />Salva</);
  assert.doesNotMatch(mainColumn, /name="next_check_at"|name="verified_at"|Registra KO|Registra OK/);
  assert.match(html, /La chiusura è disponibile solo dopo una verifica L2 documentata con esito OK/);
});

test("imported ServiceNow tickets expose a login-gated Azure DevOps creation action", () => {
  const event = { ticket_id: 8021, from_l2_monitoring_status: null, to_l2_monitoring_status: null };
  const ticket = {
    ...makeMonitoredTicket(8021),
    source: "servicenow" as const,
    ado_id: null,
    servicenow_journal: "2026-11-11 10:00 - Operatore (Note di lavoro)\nControllo ServiceNow",
    events: [
      { ...event, id: -1, event_type: "servicenow_field_changed", source: "servicenow" as const,
        field_name: "internal_group", description: "NOVA L3 ADS → SOGEI ADS", actor: "Import XLSX", created_at: "2026-11-10T12:00:00Z" },
      { ...event, id: 1, event_type: "next_action", source: "application" as const,
        description: "Verificare il rilascio", actor: "Operatore", created_at: "2026-11-12T12:00:00Z" },
    ],
    verifications: [],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    devOpsProjectUrl: "https://dev.azure.com/nova/project",
    devOpsAuthStatus: { loading: false, required: true, configured: true, authenticated: false },
    onCreateDevOpsItem: async () => {},
    onDevOpsLogin: async () => {},
    onDevOpsLogout: async () => {},
    onBack: noop,
    onSaveNextAction: noop,
  }));
  assert.match(html, /Crea work item DevOps|Accedi e crea/);
  assert.match(html, /autoComplete="username"|autocomplete="username"/);
  assert.match(html, /type="password"/);
  assert.equal((html.match(/<summary>Timeline/g) ?? []).length, 1);
  assert.match(html, /timeline-source-servicenow">ServiceNow</);
  assert.match(html, /timeline-source-application">Applicativo</);
  assert.match(html, /NOVA L3 ADS → SOGEI ADS[\s\S]*Controllo ServiceNow[\s\S]*Verificare il rilascio/);
});

test("ticket detail summarizes missing next-step values with clear fallbacks", () => {
  const ticket = {
    ...makeMonitoredTicket(4613),
    next_action: null,
    next_action_owner: "  ",
    next_check_at: null,
    attention_reasons: [],
    events: [],
    verifications: [],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    onBack: noop,
    onSaveNextAction: noop,
  }));
  assert.match(html, /Nessuna prossima azione impostata/);
  assert.match(html, /Non assegnato/);
  assert.match(html, /Non pianificato/);
  assert.match(html, /Nessuna attenzione attiva/);
});

test("closed history page renders search, quick ranges, readable closed summaries, and an empty state", () => {
  const ticket = {
    id: 99,
    number: "INC-DEMO-CLOSED-001",
    title: "Liquidazione: timeout dopo invio pratica",
    description: "Timeout dopo invio pratica.",
    nova_module: "Liquidazione",
    category: "Prestazioni",
    subcategory: "Calcolo",
    severity: "S2",
    l2_assignee: "G. Ferri",
    opened_at: "2026-11-01T09:00:00.000Z",
    closed_at: "2026-11-05T12:00:00.000Z",
    servicenow_status: "Closed",
    l2_monitoring_status: "closed" as const,
    l3_group: "NOVA L3 - Liquidazione",
    ado_id: "NOVA-2041",
    latest_verification_at: "2026-11-05T11:00:00.000Z",
    latest_verification_outcome: "OK" as const,
    latest_verification_notes: "Soluzione verificata.",
  };
  const html = renderToStaticMarkup(createElement(TicketHistoryPage, {
    tickets: [ticket],
    loading: false,
    error: "",
    onOpen: noop,
  }));
  assert.match(html, /Storico ticket chiusi/);
  assert.match(html, /Ricerca testuale/);
  assert.match(html, /Ultimi 7 giorni/);
  assert.match(html, /Ultimi 30 giorni/);
  assert.match(html, /Ultimi 90 giorni/);
  assert.match(html, /Intervallo personalizzato/);
  assert.doesNotMatch(html, /Azzera filtri/);
  assert.match(html, /1 risultato/);
  assert.match(html, /workboard-table workboard-table-with-closure/);
  assert.match(html, /workboard-row/);
  assert.match(html, /ticket-condition-closed">CHIUSO/);
  assert.match(html, /workboard-severity">S2/);
  assert.match(html, /Data chiusura/);
  assert.match(html, /workboard-closed-at">05/);
  assert.doesNotMatch(html, /<select|Esito ultima verifica|workboard-preview/);

  const empty = renderToStaticMarkup(createElement(TicketHistoryPage, {
    tickets: [],
    loading: false,
    error: "",
    onOpen: noop,
  }));
  assert.match(empty, /Non ci sono ticket chiusi nello storico/);
});

test("closed ticket detail is read-only and retains its timeline", () => {
  const ticket = {
    ...makeMonitoredTicket(2041),
    l2_monitoring_status: "closed" as const,
    closed_at: "2026-11-05T12:00:00.000Z",
    next_action: "Attendere conferma della correzione",
    events: [
      {
        id: 1,
        ticket_id: 2041,
        event_type: "transition",
        from_l2_monitoring_status: "verification_ok" as const,
        to_l2_monitoring_status: "closed" as const,
        description: "Chiusura dopo esito positivo",
        actor: "Operatore L2",
        created_at: "2026-11-05T12:00:00.000Z",
      },
    ],
    verifications: [
      {
        id: 3,
        ticket_id: 2041,
        verification_type: "Retest",
        verified_at: "2026-11-05T11:00:00.000Z",
        environment: "Collaudo",
        executor: "A. Rossi",
        outcome: "OK" as const,
        notes: "Soluzione verificata.",
        evidence: null,
        user_confirmed: false,
      },
      {
        id: 2,
        ticket_id: 2041,
        verification_type: "Retest",
        verified_at: "2026-11-04T11:00:00.000Z",
        environment: "Collaudo",
        executor: "A. Rossi",
        outcome: "KO" as const,
        notes: "Problema ancora presente.",
        evidence: null,
        user_confirmed: false,
      },
      {
        id: 1,
        ticket_id: 2041,
        verification_type: "Retest",
        verified_at: "2026-11-03T11:00:00.000Z",
        environment: "Collaudo",
        executor: "A. Rossi",
        outcome: "KO" as const,
        notes: "Retest dopo seconda correzione.",
        evidence: null,
        user_confirmed: false,
      },
    ],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    onBack: noop,
    onSaveNextAction: noop,
  }));
  assert.match(html, /TICKET CHIUSO/);
  assert.match(html, /05\/11\/26/);
  assert.match(html, /scompare|sola lettura/i);
  assert.match(html, /Monitoraggio finale/);
  assert.match(html, /Situazione operativa alla chiusura/);
  assert.match(html, /Chiusura dopo esito positivo/);
  const mainColumn = html.split('<aside class="detail-aside">')[0];
  const rightColumn = html.split('<aside class="detail-aside">')[1];
  assert.ok(mainColumn.indexOf("<summary>Timeline") > mainColumn.indexOf("Nota per il prossimo passo"));
  assert.doesNotMatch(rightColumn, /<summary>Timeline/);
  assert.doesNotMatch(html, /Salva pianificazione|Registra KO|Registra OK|name="next_action"|name="verified_at"/);
});

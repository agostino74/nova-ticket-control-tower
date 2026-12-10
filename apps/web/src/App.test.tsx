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
  WorkflowPage,
} from "./App";
import {
  emptyOperationalFilters,
  toggleAssignedGroupSelection,
  toggleFilterValue,
} from "./operationalQueue";
import { demoOperationalSummary, makeMonitoredTicket } from "./operationalQueue.fixtures";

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
    attentionTickets: [makeMonitoredTicket(1, { waiting_l2_verification: true }, 20)],
    allTickets: [makeMonitoredTicket(1, { waiting_l2_verification: true }, 20)],
    loading: false,
    lastUpdatedAt: "2026-11-11T12:00:00.000Z",
    filters: emptyOperationalFilters(),
    view: "grouped",
    includeCompletedTickets: false,
    onRefresh: noop,
    onToggleAssignedGroup: noop,
    onFilterServiceNowStatusCategory: noop,
    onToggleDistributor: noop,
    onToggleL3AssignmentGroup: noop,
    onFilterSeverity: noop,
    onOnlyMine: noop,
    onResetFilters: noop,
    onView: noop,
    onOpen: noop,
    onAllTickets: noop,
    onIncludeCompletedTickets: noop,
    ...overrides,
  };
}

function completedStatusCount(markup: string): number {
  const match = markup.match(/<button type="button" class="service-status-card service-status-completed"[^>]*>[\s\S]*?<strong>(\d+)<\/strong>/);
  assert.ok(match);
  return Number(match[1]);
}

test("dashboard renders backend KPI labels, DEMO warning and attention reasons", () => {
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps()));
  assert.match(html, /Quadro operativo/);
  assert.doesNotMatch(html, /<h2 id="severity-heading">Severità<\/h2>|Distribuzione dei ticket per severità/);
  assert.doesNotMatch(html, /Stati ServiceNow|A colpo d’occhio|Indicatori di presidio/);
  assert.doesNotMatch(html, /Flusso operativo L2|verifica finale L2/);
  for (const group of ["L1", "L2", "L3"]) assert.match(html, new RegExp(`<strong>${group}</strong>`));
  assert.match(html, /ASSISTENZA NOVA L1 ADS/);
  assert.match(html, /ASSISTENZA NOVA L2 ADS/);
  assert.match(html, /NOVA L3 ADS/);
  assert.match(html, /DA LAVORARE/);
  assert.match(html, /IN ATTESA INFORMAZIONI DALL&#x27;UTENTE/);
  assert.match(html, /IN ATTESA CHE IL DISTRIBUTORE FACCIA UN&#x27;AZIONE/);
  assert.match(html, /TICKET CHIUSO/);
  assert.match(html, /Prossima azione/);
  assert.match(html, /<span class="servicenow-status">Resolved<\/span>/);
  assert.match(html, /servicenow-status ticket-condition-badge">Resolved/);
  assert.match(html, /servicenow-status ticket-condition-badge">/);
  assert.doesNotMatch(html, /ticket-card-condition/);
  assert.doesNotMatch(html, /Richiede attenzione perché:/);
  assert.doesNotMatch(html, /Priorità operativa interna/);
  assert.doesNotMatch(html, /Tempo nello stato|Ultima attività/);
  assert.match(html, />Raggruppata</);
  assert.match(html, /aria-pressed="true"/);
});

test("operational ticket cards show only localized ServiceNow urgency instead of severity or priority", () => {
  const ticket = {
    ...makeMonitoredTicket(1),
    urgency: "4 - Low",
    priority: "1 - Critical",
  };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    attentionTickets: [ticket],
    allTickets: [ticket],
  })));

  assert.match(html, /<span class="priority priority-4">4 - Bassa<\/span>/);
  assert.doesNotMatch(html, /Severity S2|1 - Critical/);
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
    attentionTickets: [],
  })));

  for (const [key, count] of [
    ["active", 1],
    ["waiting_user", 1],
    ["waiting_distributor", 1],
    ["completed", 0],
  ] as const) {
    assert.match(html, new RegExp(`<button type="button" class="service-status-card service-status-${key}"[^>]*>[\\s\\S]*?<strong>${count}<\\/strong>`));
  }
  const includedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: statuses,
    attentionTickets: [],
    includeCompletedTickets: true,
  })));
  assert.equal(completedStatusCount(html), 0);
  assert.equal(completedStatusCount(includedHtml), 2);
});

test("severity cards exclude completed tickets unless the include toggle is enabled", () => {
  const open = { ...makeMonitoredTicket(1), severity: "S2" };
  const closed = { ...makeMonitoredTicket(2), severity: "High", servicenow_status: "Chiuso", l2_monitoring_status: "closed" as const };
  const tickets = [open, closed];
  const excludedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: tickets,
    attentionTickets: [open],
  })));
  const includedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: tickets,
    attentionTickets: [open],
    includeCompletedTickets: true,
  })));

  assert.match(excludedHtml, /role="switch" aria-label="Includi ticket completati nei conteggi del quadro operativo"/);
  assert.doesNotMatch(excludedHtml, /aria-label="Filtra per severità High: 1 ticket"/);
  assert.match(includedHtml, /aria-label="Filtra per severità High: 1 ticket"/);
  assert.equal(completedStatusCount(excludedHtml), 0);
  assert.equal(completedStatusCount(includedHtml), 1);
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
    attentionTickets: [],
    filters,
  })));
  const includedHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [completed],
    attentionTickets: [],
    filters,
    includeCompletedTickets: true,
  })));

  assert.doesNotMatch(excludedHtml, /INC-CLOSED-001/);
  assert.match(includedHtml, /INC-CLOSED-001/);
});

test("waiting-distributor cards highlight the SOGEI ID and open its configured URL in a new tab", () => {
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
    attentionTickets: [waiting, active],
    sogeiTicketUrlBase: "https://sogei.example/ticket",
  })));

  assert.match(html, /<span class="ticket-sogei-id"><b>ID SOGEI<\/b><a href="https:\/\/sogei\.example\/ticket\/0098765" target="_blank" rel="noopener noreferrer">0098765<\/a><\/span>/);
  assert.equal((html.match(/<b>ID SOGEI<\/b>/g) ?? []).length, 2);
});

test("flow is available as a dedicated reference page", () => {
  const html = renderToStaticMarkup(createElement(WorkflowPage));
  assert.match(html, /<h1>Flusso operativo<\/h1>/);
  assert.match(html, /1 · L2 — test in sviluppo/);
  assert.match(html, /4 · L2 — verifica finale/);
  assert.match(html, /CLOSED su DevOps TCS dopo il test in sviluppo/);
});

test("dashboard status and severity badges expose active filter state", () => {
  const active = { ...makeMonitoredTicket(1), servicenow_status: "Attivo", severity: "High" };
  const waiting = { ...makeMonitoredTicket(2), servicenow_status: "Attesa Utente", severity: "Medium" };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [active, waiting],
    attentionTickets: [active, waiting],
    filters: { ...emptyOperationalFilters(), serviceNowStatusCategory: "active", severity: "High" },
  })));
  assert.match(html, /service-status-card service-status-active selected"[^>]*aria-pressed="true"/);
  assert.match(html, /service-status-card service-status-waiting_user"[^>]*aria-pressed="false"/);
  assert.match(html, /service-status-card severity-status-card severity-status-0 selected"[^>]*aria-pressed="true"/);
  assert.match(html, /service-status-card severity-status-card severity-status-1"[^>]*aria-pressed="false"/);
  assert.match(html, /aria-label="Filtra per severità High: 1 ticket"/);
  assert.doesNotMatch(html, /severity-meter/);
});

test("advanced filter block is removed and controls move into the dashboard header", () => {
  const ticket = { ...makeMonitoredTicket(1), servicenow_status: "In Progress", severity: "High" };
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    allTickets: [ticket],
    attentionTickets: [ticket],
  })));

  assert.doesNotMatch(html, /Filtri avanzati|Ricerca libera|Severity ServiceNow/);
  assert.match(html, /aria-label="Solo le mie attività"/);
  const completedIndex = html.indexOf("Includi ticket completati");
  const onlyMineIndex = html.indexOf("Solo le mie attività");
  const resetIndex = html.indexOf("Azzera filtri");
  const refreshIndex = html.indexOf("Aggiorna dati");
  assert.ok(completedIndex < onlyMineIndex);
  assert.ok(onlyMineIndex < resetIndex);
  assert.ok(resetIndex < refreshIndex);
});

test("assigned group filters render as selectable cards before ServiceNow status cards", () => {
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    filters: { ...emptyOperationalFilters(), assignedGroups: ["L1"] },
  })));

  assert.ok(html.indexOf('aria-label="Filtri per gruppi assegnatari"') < html.indexOf('aria-label="Filtri per stato ServiceNow"'));
  assert.match(html, /service-status-card assigned-group-card selected" aria-pressed="true">[\s\S]*?<strong>L1<\/strong><span>ASSISTENZA NOVA L1 ADS/);
  assert.match(html, /service-status-card assigned-group-card" aria-pressed="false">[\s\S]*?<strong>L2<\/strong><span>ASSISTENZA NOVA L2 ADS/);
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
    attentionTickets: [l3Ticket, waitingSogei, waitingCapgemini],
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
    attentionTickets: [unassigned, inProgress, completed, sogeiRelease, completedSogei, tcsRelease],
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
    attentionTickets: [],
    allTickets: [],
  })));
  assert.match(loadingHtml, /Caricamento delle attività/);

  const emptyHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    attentionTickets: [],
    allTickets: [],
  })));
  assert.match(emptyHtml, /Nessun ticket corrisponde ai filtri selezionati/);

  const errorHtml = renderToStaticMarkup(createElement(Dashboard, dashboardProps({
    error: "Impossibile aggiornare la dashboard. API non raggiungibile",
    attentionTickets: [],
    allTickets: [],
  })));
  assert.match(errorHtml, /role="alert"/);
  assert.match(errorHtml, /API non raggiungibile/);
});

test("ticket detail clearly separates ServiceNow and L2 statuses and labels SLA as DEMO", () => {
  const ticket = {
    ...makeMonitoredTicket(4612, { waiting_l2_verification: true }, 140),
    events: [],
    verifications: [],
  };
  const html = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    onBack: noop,
    onSaveNextAction: noop,
    onVerification: noop,
  }));
  assert.match(html, /STATO SERVICENOW/);
  assert.match(html, /STATO OPERATIVO L2/);
  assert.match(html, /Resolved/);
  assert.match(html, /In attesa verifica L2/);
  assert.match(html, /Monitoraggio/);
  assert.match(html, /Cosa succede adesso\?/);
  assert.match(html, /SLA DEMO/);
  assert.match(html, /Verifica L2 richiesta/);
  assert.match(html, /Priorità operativa interna/);
  assert.doesNotMatch(html, /Azioni workflow L2|transition-button/);

  const modalHtml = renderToStaticMarkup(createElement(TicketDetailView, {
    ticket,
    modal: true,
    onBack: noop,
    onSaveNextAction: noop,
    onVerification: noop,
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
    onVerification: noop,
  }));

  assert.doesNotMatch(html, /L2 · Da prendere in carico/);
  assert.match(html, /STATO OPERATIVO L2<\/span><strong class="status status-new">Da prendere in carico/);
});

test("configuration page exposes L2 rules, explains scoring, and keeps DEMO SLAs read-only", () => {
  const configuration = {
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
    attentionScoreWeights: demoOperationalSummary.configuration.attention_score_weights,
    updatedAt: "2026-11-11T12:00:00.000Z",
  };
  const html = renderToStaticMarkup(createElement(ConfigurationPage, {
    configuration,
    savedConfiguration: configuration,
    history: [],
    slaDemo: {
      mode: "DEMO",
      timezone: "Europe/Rome",
      riskThresholdPercent: 80,
      targetHours: { Critical: 4, High: 8, Medium: 24, Low: 72 },
    },
    loading: false,
    saving: false,
    onChange: noop,
    onSubmit: noop,
    onReset: noop,
  }));
  assert.match(html, /Ticket senza attività da X ore/);
  assert.match(html, /Azure DevOps/);
  assert.match(html, /URL del progetto Azure DevOps/);
  assert.match(html, /AZURE_DEVOPS_PAT/);
  assert.match(html, /Repro Steps · campo DevOps/);
  assert.match(html, /URL base ticket SOGEI/);
  assert.match(html, /Filtri delle card L1, L2 e L3/);
  assert.match(html, /Gruppo assegnatario/);
  assert.match(html, /Gruppo interno/);
  assert.match(html, /Distributore/);
  assert.match(html, /Valorizzato/);
  assert.match(html, />OR</);
  assert.match(html, />AND</);
  for (const group of ["L1", "L2", "L3"]) {
    for (const field of ["Gruppo assegnatario", "Gruppo interno", "Distributore"]) {
      assert.ok(html.includes(`aria-label="Operatore ${field} per ${group}"`));
    }
  }
  assert.match(html, /numero estratto da/);
  assert.match(html, /Ticket in attesa L3 da X ore/);
  assert.match(html, /Anticipo promemoria prossimo controllo/);
  assert.match(html, /non rappresentano SLA contrattuali/);
  assert.match(html, /Priorità operativa interna/);
  assert.match(html, /Non modifica la priorità o la severity ufficiale/);
  assert.match(html, /SLA a rischio/);
  assert.match(html, /Azione scaduta/);
  assert.match(html, /Attesa L3/);
  assert.match(html, /\+30/);
  assert.match(html, /\+20/);
  assert.match(html, />80</);
  assert.match(html, /SLA nell&#x27;MVP|SLA nell'MVP/);
  assert.match(html, /SLA DEMO - NON CONTRATTUALE/);
  assert.match(html, /non sono modificabili da questa pagina/);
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
    onVerification: noop,
  }));

  assert.match(html, /class="detail-layout"/);
  assert.match(html, /class="detail-main"/);
  assert.match(html, /class="detail-aside"/);
  assert.match(html, /C · PROSSIMO PASSO OPERATIVO/);
  assert.match(html, /E · VERIFICA DELLA SOLUZIONE/);
  assert.match(html, /Monitoraggio/);
  assert.match(html, /Cosa succede adesso\?/);
  assert.match(html, /Priorità operativa interna/);
  assert.match(html, /SLA DEMO consumato/);
  const mainColumn = html.split('<aside class="detail-aside">')[0];
  const rightColumn = html.split('<aside class="detail-aside">')[1];
  assert.ok(mainColumn.indexOf("F · TRACCIABILITÀ APPEND-ONLY") > mainColumn.indexOf("Verifica della soluzione"));
  assert.doesNotMatch(rightColumn, /F · TRACCIABILITÀ APPEND-ONLY/);
  assert.match(html, /50%/);
  assert.match(html, /140/);
  assert.match(html, /SLA DEMO/);
  assert.match(html, /Verifica L2 richiesta/);
  assert.match(html, /Ritentare il flusso/);
  assert.match(html, /Agostino Di Meglio/);
  assert.match(html, /11\/11/);

  const centralColumn = html.split('<aside class="detail-aside">')[0];
  assert.doesNotMatch(centralColumn, /next-step-guide|verification-guide|workflow-scenarios/);
  assert.doesNotMatch(centralColumn, /Esempio informativo|Esempi di prossimo passo|checklist/i);

  for (const name of ["next_action", "next_action_owner", "next_check_at"]) {
    assert.match(html, new RegExp(`name="${name}"`));
  }
  for (const name of ["verification_type", "verified_at", "environment", "executor", "notes", "evidence", "user_confirmed"]) {
    assert.match(html, new RegExp(`name="${name}"`));
  }
  assert.match(html, />Registra KO</);
  assert.match(html, />Registra OK</);
  assert.match(html, /value="KO">Registra KO/);
  assert.match(html, /value="OK">Registra OK/);
  assert.match(html, /La chiusura è disponibile solo dopo una verifica L2 documentata con esito OK/);
});

test("imported ServiceNow tickets expose a login-gated Azure DevOps creation action", () => {
  const ticket = {
    ...makeMonitoredTicket(8021),
    source: "servicenow" as const,
    ado_id: null,
    events: [],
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
    onVerification: noop,
  }));
  assert.match(html, /Crea work item DevOps|Accedi e crea/);
  assert.match(html, /autoComplete="username"|autocomplete="username"/);
  assert.match(html, /type="password"/);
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
    onVerification: noop,
  }));
  assert.match(html, /Non definito/);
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
  assert.match(html, /Azzera filtri/);
  assert.match(html, /1 risultato/);
  assert.match(html, /operational-ticket ticket-regular history-ticket-card/);
  assert.match(html, /ticket-card-head/);
  assert.match(html, /ticket-card-main history-ticket-main/);
  assert.match(html, /TICKET CHIUSO/);
  assert.match(html, /Severity S2/);
  assert.match(html, /Data chiusura/);
  assert.match(html, /Esito ultima verifica/);
  assert.match(html, /NOVA-2041/);

  const empty = renderToStaticMarkup(createElement(TicketHistoryPage, {
    tickets: [],
    loading: false,
    error: "",
    onOpen: noop,
  }));
  assert.match(empty, /Non ci sono ticket chiusi nello storico/);
});

test("closed ticket detail is read-only and shows every verification in chronological order", () => {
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
    onVerification: noop,
  }));
  assert.match(html, /TICKET CHIUSO/);
  assert.match(html, /05\/11\/26/);
  assert.match(html, /scompare|sola lettura/i);
  assert.match(html, /Monitoraggio finale/);
  assert.match(html, /Situazione L2 alla chiusura/);
  assert.match(html, /Verifica #1/);
  assert.match(html, /Verifica #2/);
  assert.match(html, /Verifica #3/);
  assert.ok(html.indexOf("Verifica #1") < html.indexOf("Verifica #2"));
  assert.ok(html.indexOf("Verifica #2") < html.indexOf("Verifica #3"));
  assert.ok(html.indexOf("Problema ancora presente") < html.indexOf("Soluzione verificata."));
  assert.match(html, /Chiusura dopo esito positivo/);
  const mainColumn = html.split('<aside class="detail-aside">')[0];
  const rightColumn = html.split('<aside class="detail-aside">')[1];
  assert.ok(mainColumn.indexOf("F · TRACCIABILITÀ APPEND-ONLY") > mainColumn.indexOf("Verifiche registrate"));
  assert.doesNotMatch(rightColumn, /F · TRACCIABILITÀ APPEND-ONLY/);
  assert.doesNotMatch(html, /Salva pianificazione|Registra KO|Registra OK|name="next_action"|name="verified_at"/);
});

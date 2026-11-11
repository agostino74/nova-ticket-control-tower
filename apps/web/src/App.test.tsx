import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfigurationPage, Dashboard, TicketDetailView, TicketHistoryPage } from "./App";
import { emptyOperationalFilters } from "./operationalQueue";
import { demoOperationalSummary, makeMonitoredTicket } from "./operationalQueue.fixtures";

const noop = () => {};

function dashboardProps(overrides: Partial<Parameters<typeof Dashboard>[0]> = {}): Parameters<typeof Dashboard>[0] {
  return {
    summary: demoOperationalSummary,
    error: "",
    attentionTickets: [makeMonitoredTicket(1, { waiting_l2_verification: true }, 20)],
    allTickets: [makeMonitoredTicket(1, { waiting_l2_verification: true }, 20)],
    loading: false,
    lastUpdatedAt: "2026-11-11T12:00:00.000Z",
    filters: emptyOperationalFilters(),
    view: "grouped",
    onRefresh: noop,
    onFilterAssignee: noop,
    onFilterStatus: noop,
    onFilterSeverity: noop,
    onFilterFlag: noop,
    onFilterModule: noop,
    onSearch: noop,
    onOnlyMine: noop,
    onResetFilters: noop,
    onView: noop,
    onOpen: noop,
    onAllTickets: noop,
    ...overrides,
  };
}

test("dashboard renders backend KPI labels, DEMO warning and attention reasons", () => {
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps()));
  assert.match(html, /Le mie attività di oggi/);
  assert.match(html, /Priorità, verifiche e attività da presidiare nella coda L2/);
  assert.match(html, /Ticket aperti L2/);
  assert.match(html, /Azioni scadute/);
  assert.match(html, /SLA DEMO a rischio/);
  assert.match(html, /SLA DEMO superati/);
  assert.match(html, /Soglie SLA DEMO/);
  assert.match(html, /Richiede attenzione perché:/);
  assert.match(html, /Verifica L2 richiesta/);
  assert.match(html, /Priorità operativa interna/);
  assert.match(html, />Raggruppata</);
  assert.match(html, /aria-pressed="true"/);
});

test("dashboard groups every operational indicator and keeps backend values including zeroes", () => {
  const html = renderToStaticMarkup(createElement(Dashboard, dashboardProps()));
  const groupTitles = [...html.matchAll(/<h3 id="metric-group-[^"]+">([^<]+)<\/h3>/g)].map(([, title]) => title);
  assert.deepEqual(groupTitles, ["Perimetro", "Attenzione immediata", "Attività L2", "Monitoraggio"]);

  const groupMarkup = (key: string) => {
    const start = html.indexOf(`class="metric-category metric-category-${key}"`);
    assert.notEqual(start, -1, `missing ${key} indicator group`);
    const next = html.indexOf('class="metric-category metric-category-', start + 1);
    return html.slice(start, next === -1 ? undefined : next);
  };
  const perimeter = groupMarkup("perimeter");
  const immediate = groupMarkup("immediate");
  const l2 = groupMarkup("l2");
  const monitoring = groupMarkup("monitoring");

  assert.match(perimeter, /Ticket aperti L2[\s\S]*?<strong class="metric-value">1<\/strong>/);
  for (const label of ["SLA DEMO superati", "SLA DEMO a rischio", "Verifiche KO", "Azioni scadute", "Retest scaduti"]) {
    assert.ok(immediate.includes(label), `missing immediate-attention indicator: ${label}`);
  }
  for (const label of ["In attesa verifica L2", "Retest oggi", "Senza prossima azione", "Pianificazione incompleta", "Promemoria controllo"]) {
    assert.ok(l2.includes(label), `missing L2-activity indicator: ${label}`);
  }
  for (const label of ["In attesa L3", "Ticket inattivi"]) {
    assert.ok(monitoring.includes(label), `missing monitoring indicator: ${label}`);
  }
  assert.match(l2, /In attesa verifica L2[\s\S]*?<strong class="metric-value">1<\/strong>/);
  assert.match(immediate, /metric-card-zero/);
  assert.match(immediate, /Nessuna verifica KO/);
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
    onTransition: noop,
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
});

test("configuration page exposes L2 rules, explains scoring, and keeps DEMO SLAs read-only", () => {
  const configuration = {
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
    onTransition: noop,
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
    onTransition: noop,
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
  assert.match(html, /TICKET CHIUSO/);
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
    onTransition: noop,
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

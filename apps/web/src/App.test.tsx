import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConfigurationPage, Dashboard, TicketDetailView } from "./App";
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
  assert.match(html, /Ticket aperti L2/);
  assert.match(html, /Azioni scadute/);
  assert.match(html, /SLA DEMO a rischio/);
  assert.match(html, /SLA DEMO superati/);
  assert.match(html, /soglie SLA sono DEMO/);
  assert.match(html, /Richiede attenzione perché:/);
  assert.match(html, /Verifica L2 richiesta/);
  assert.match(html, /Priorità operativa interna/);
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
  assert.match(html, /ServiceNow status/);
  assert.match(html, /L2 monitoring status/);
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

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
  assert.match(html, /SLA DEMO e monitoraggio/i);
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

test("ticket detail explains how to use the next step and solution verification sections", () => {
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

  assert.match(html, /Prossimo passo operativo/);
  assert.match(html, /Indica cosa deve accadere adesso per far avanzare il ticket/);
  assert.match(html, /COSA deve succedere\?/);
  assert.match(html, /CHI deve occuparsene\?/);
  assert.match(html, /QUANDO L2 deve ricontrollare\?/);
  assert.match(html, /C · Prossimo passo operativo/);
  assert.match(html, /Cosa dobbiamo fare adesso\?/);
  assert.match(html, /E · Verifica della soluzione/);
  assert.match(html, /La soluzione ha funzionato davvero\?/);
  assert.match(html, /Esempio informativo \(non viene salvato\)/);
  for (const name of ["next_action", "next_action_owner", "next_check_at"]) {
    assert.match(html, new RegExp(`name="${name}"`));
  }

  assert.match(html, /Utilizza questa sezione quando è disponibile una soluzione/);
  assert.match(html, /Una soluzione dichiarata completata da L3 non equivale automaticamente a un ticket verificato/);
  assert.match(html, /Soluzione disponibile/);
  assert.match(html, /In attesa verifica L2/);
  assert.match(html, /Retest \/ controllo/);
  assert.match(html, /Esito OK oppure KO/);
  assert.match(html, /Registra Verifica KO/);
  assert.match(html, /Registra Verifica OK/);
  for (const name of ["verification_type", "verified_at", "environment", "executor", "notes", "evidence", "user_confirmed"]) {
    assert.match(html, new RegExp(`name="${name}"`));
  }
  assert.match(html, /value="KO">Registra KO/);
  assert.match(html, /value="OK">Registra OK/);
  assert.match(html, /La chiusura è disponibile solo dopo una verifica L2 documentata con esito OK/);
});

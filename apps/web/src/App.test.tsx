import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Dashboard, TicketDetailView } from "./App";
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

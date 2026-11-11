import assert from "node:assert/strict";
import test from "node:test";
import type { ClosedTicketHistoryEntry } from "@nova/shared";
import { emptyTicketHistoryFilters, filterClosedTicketHistory } from "./ticketHistory";

const tickets: ClosedTicketHistoryEntry[] = [
  {
    id: 1,
    number: "INC1001",
    title: "Liquidazione timeout",
    description: "Timeout dopo invio pratica con allegati multipli.",
    nova_module: "Liquidazione",
    category: "Prestazioni",
    subcategory: "Calcolo",
    severity: "S2",
    l2_assignee: "A. Rossi",
    opened_at: "2026-10-01T10:00:00.000Z",
    closed_at: "2026-10-10T12:00:00.000Z",
    servicenow_status: "Closed",
    l2_monitoring_status: "closed",
    l3_group: null,
    ado_id: null,
    latest_verification_at: "2026-10-10T11:00:00.000Z",
    latest_verification_outcome: "OK",
    latest_verification_notes: "Soluzione verificata.",
  },
  {
    id: 2,
    number: "INC1002",
    title: "Anagrafica non aggiornata",
    description: "Dato non aggiornato dopo la rettifica.",
    nova_module: "Anagrafica",
    category: "Funzionale",
    subcategory: "Dati",
    severity: "S1",
    l2_assignee: "B. Bianchi",
    opened_at: "2026-10-15T10:00:00.000Z",
    closed_at: null,
    servicenow_status: "Closed",
    l2_monitoring_status: "closed",
    l3_group: null,
    ado_id: null,
    latest_verification_at: null,
    latest_verification_outcome: null,
    latest_verification_notes: null,
  },
];

test("history search matches ServiceNow number, title, description, and module", () => {
  for (const search of ["INC1001", "timeout", "allegati multipli", "liquidazione", "Liquidazione timeout"]) {
    assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), search }), [tickets[0]]);
  }
});

test("history filters module, severity, assignee, classification, and verification outcome", () => {
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), module: "Liquidazione" }), [tickets[0]]);
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), severity: "S1" }), [tickets[1]]);
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), assignee: "A. Rossi" }), [tickets[0]]);
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), category: "Calcolo" }), [tickets[0]]);
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), verificationOutcome: "OK" }), [tickets[0]]);
});

test("closing date range uses real timestamps and excludes records without a reliable date", () => {
  const filters = { ...emptyTicketHistoryFilters(), closedFrom: "2026-10-10", closedTo: "2026-10-10" };
  assert.deepEqual(filterClosedTicketHistory(tickets, filters), [tickets[0]]);
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...filters, closedFrom: "2026-10-11" }), []);
});

test("empty filters restore all records and unmatched searches return none", () => {
  assert.equal(filterClosedTicketHistory(tickets, emptyTicketHistoryFilters()).length, 2);
  assert.deepEqual(filterClosedTicketHistory(tickets, { ...emptyTicketHistoryFilters(), search: "nessuna corrispondenza" }), []);
});

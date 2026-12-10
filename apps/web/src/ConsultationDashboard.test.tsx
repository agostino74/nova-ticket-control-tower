import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { ConsultationDashboard } from "./ConsultationDashboard";
import {
  buildConsultationDashboardData,
  filterConsultationTickets,
  normalizeServiceNowStatus,
} from "./consultationDashboardData";
import { makeMonitoredTicket } from "./operationalQueue.fixtures";

test("consultation dashboard filters by assignment group and opened date and summarizes closed tickets", () => {
  const completed = {
    ...makeMonitoredTicket(1),
    assignment_group: "ASSISTENZA NOVA L2 ADS",
    opened_at: "2026-12-02T09:00:00.000",
    servicenow_status: "Completato",
  };
  const open = {
    ...makeMonitoredTicket(2),
    assignment_group: "NOVA MEV ADS",
    opened_at: "2026-12-02T10:00:00.000",
    servicenow_status: "Attivo",
  };
  const filters = {
    assignmentGroups: ["ASSISTENZA NOVA L2 ADS"],
    openedFrom: "2026-12-02",
    openedTo: "2026-12-02",
  };
  const filtered = filterConsultationTickets([completed, open], filters);
  const data = buildConsultationDashboardData(filtered, filters);

  assert.equal(normalizeServiceNowStatus("Completato"), "Chiuso");
  assert.equal(normalizeServiceNowStatus("chiuso"), "Chiuso");
  assert.equal(data.total, 1);
  assert.equal(data.completed, 1);
  assert.deepEqual(data.statuses, [{ label: "Chiuso", count: 1 }]);
  assert.deepEqual(data.dailyTrend, [{ date: "2026-12-02", label: "02 dic", count: 1 }]);
  assert.equal(data.hours[9].count, 1);
});

test("consultation dashboard renders separate totals and all requested charts", () => {
  const ticket = {
    ...makeMonitoredTicket(1),
    assignment_group: "ASSISTENZA NOVA L2 ADS",
    servicenow_status: "Completato",
    opened_at: "2026-12-02T09:00:00.000",
  };
  const html = renderToStaticMarkup(createElement(ConsultationDashboard, {
    tickets: [ticket],
    loading: false,
    error: "",
    lastUpdatedAt: "2026-12-03T10:00:00.000Z",
    onRefresh: () => {},
  }));
  assert.match(html, /Dashboard di consultazione/);
  assert.match(html, /Totale Segnalazioni/);
  assert.match(html, /Segnalazioni completate/);
  assert.match(html, /Trend segnalazioni/);
  assert.match(html, /Segnalazioni per priorità/);
  assert.match(html, /Segnalazioni per stato/);
  assert.match(html, /Segnalazioni per fascia oraria/);
  assert.match(html, /Segnalazioni per gruppo di lavorazione/);
});

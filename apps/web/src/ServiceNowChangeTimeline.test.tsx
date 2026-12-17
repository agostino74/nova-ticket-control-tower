import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { ServiceNowChangeTimeline } from "./ServiceNowChangeTimeline";

test("shows import summaries and before/after values in the ticket timeline", () => {
  const html = renderToStaticMarkup(createElement(ServiceNowChangeTimeline, {
    history: {
      total: 1,
      imports: [{
        id: 2,
        imported_at: "2026-12-01T10:00:00.000Z",
        source: "xlsx",
        record_count: 1,
        created_count: 0,
        changed_count: 1,
        changes: [{
          id: 4,
          sys_id: "service-id",
          number: "INC1001",
          change_type: "updated",
          field_name: "state",
          old_value: "In Progress",
          new_value: "Resolved",
        }],
      }],
    },
    loading: false,
    error: "",
    onLoadMore: () => {},
  }));

  assert.match(html, /Timeline modifiche/);
  assert.match(html, /Importazione XLSX/);
  assert.match(html, /INC1001/);
  assert.match(html, /Stato ServiceNow/);
  assert.match(html, /In Progress/);
  assert.match(html, /Resolved/);
  assert.match(html, /Importazioni caricate sul totale/);
  assert.match(html, /Nuove presenze rispetto all’importazione precedente/);
  assert.match(html, /Ticket con variazioni, sommati per importazione/);
  assert.match(html, /Lo stesso ticket può essere contato in più importazioni/);
  assert.match(html, /1 ticket acquisiti/);
  assert.match(html, /0 assenti nell’importazione precedente/);
  assert.match(html, /1 con variazioni rispetto alla precedente/);
});

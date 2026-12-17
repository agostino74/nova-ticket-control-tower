import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { ServiceNowSnapshotPage } from "./ServiceNowSnapshotPage";

test("shows real ServiceNow fields in a separate read-only snapshot view", () => {
  const html = renderToStaticMarkup(createElement(ServiceNowSnapshotPage, {
    snapshot: {
      imported_at: "2026-01-15T10:30:00.000Z",
      record_count: 1,
      records: [{
        sys_id: "sys-id",
        number: "RITM0012345",
        title: "Accesso applicativo",
        description: "",
        opened_at: "2026-01-15 10:30:00",
        priority: "2 - High",
        urgency: "1 - High",
        state: "In Progress",
        requester: "",
        assignment_group: "NOVA L2",
        internal_group: "",
        distributor: "SOGEI",
        assigned_to: "Operatore",
        contracts_ci: "",
      }],
    },
    history: null,
    loading: false,
    historyLoading: false,
    error: "",
    notice: "Non ci sono aggiornamenti da fare. Il file presente in cartella è meno recente (o uguale) all'ultimo importato.",
    historyError: "",
    onImport: () => {},
    onImportLatestDownload: () => {},
    onImportFile: () => {},
    onLoadMoreHistory: () => {},
  }));
  assert.match(html, /Importazioni ServiceNow/);
  assert.match(html, /<details class="workboard-panel import-snapshot"><summary[^>]*>.*Dati acquisiti/);
  assert.match(html, /<th>Distributore<\/th>/);
  assert.match(html, /<th>Urgenza<\/th>/);
  assert.match(html, /<td>1 - High<\/td>/);
  assert.match(html, /<td>SOGEI<\/td>/);
  assert.match(html, /L’import XLSX aggiorna la coda operativa/);
  assert.match(html, /Nessun dato viene scritto su ServiceNow/);
  assert.match(html, /RITM0012345/);
  assert.match(html, /In Progress/);
  assert.match(html, /Aggiorna da file XLSX/);
  assert.match(html, /Non ci sono aggiornamenti da fare\. Il file presente in cartella è meno recente \(o uguale\) all(?:'|&#x27;)ultimo importato\./);
  assert.match(html, /Importa altro file XLSX/);
  assert.match(html, /Aggiorna da ServiceNow/);
  assert.match(html, /Seleziona file XLSX esportato da ServiceNow/);
  assert.match(html, /Timeline modifiche/);
});

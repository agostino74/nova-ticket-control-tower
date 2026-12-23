import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { once } from "node:events";
import { zipSync, strToU8 } from "fflate";
import { after, before, test } from "node:test";
import type { TicketEvent } from "@nova/shared";
import { createApp } from "../app";
import { migrateDatabase, openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";
import { listClosedTicketHistory, listTickets } from "./repository";
import {
  getServiceNowQueueSnapshot,
  replaceServiceNowOperationalData,
  replaceServiceNowQueueSnapshot,
} from "./servicenowSnapshot";

const db = openDatabase(":memory:");
seedDatabase(db);
const downloadDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-servicenow-downloads-"));
const server: Server = createApp(db, {
  ...testOperatorEnv,
  SERVICENOW_DOWNLOADS_DIR: downloadDirectory,
}).listen(0);
let baseUrl = "";
let operatorCookie = "";

before(async () => {
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
  operatorCookie = await loginTestOperator(baseUrl);
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  db.close();
  fs.rmSync(downloadDirectory, { recursive: true, force: true });
});

async function workbookBuffer(internalGroup = "NOVA L3 ADS", tag = "NO_GAR"): Promise<Buffer> {
  const rows = [[
    "Numero", "Priorità", "Urgenza", "Requester", "Stato", "Gruppo assegnatario", "Gruppo Interno",
    "Distributore", "Assegnato a", "Breve descrizione", "Descrizione", "Aperto", "Contratti CI", "TAG",
  ], [
    "RITM0426954", "2 - Alta", "1 - Alta", "Giammarco Reale", "Completato", "ASSISTENZA NOVA L2 ADS",
    internalGroup, "SOGEI", "", "NOVA - AOOAN", "Testo completo\nsu due righe", "2026-11-30 10:40:58", "180786", tag,
  ]];
  const columnName = (column: number) => {
    let remaining = column;
    let name = "";
    while (remaining > 0) {
      remaining -= 1;
      name = String.fromCharCode(65 + (remaining % 26)) + name;
      remaining = Math.floor(remaining / 26);
    }
    return name;
  };
  const sheetRows = rows.map((row, rowIndex) => {
    const cells = row.map((value, columnIndex) => {
      const text = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return `<c r="${columnName(columnIndex + 1)}${rowIndex + 1}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
    }).join("");
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join("");
  const files = {
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Page 1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  return Buffer.from(zipSync(Object.fromEntries(
    Object.entries(files).map(([path, content]) => [path, strToU8(content)]),
  )));
}

test("uploads an XLSX snapshot, retains previously imported tickets, and rejects invalid input", async () => {
  const lastXlsxImport = async () => {
    const response = await fetch(`${baseUrl}/api/servicenow/queue/snapshot/last-xlsx-import`, {
      headers: { cookie: operatorCookie },
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual(await lastXlsxImport(), { imported_at: null });
  const noFiles = await fetch(`${baseUrl}/api/servicenow/queue/snapshot/import-latest-download`, {
    method: "POST",
    headers: { cookie: operatorCookie },
  });
  assert.deepEqual(await noFiles.json(), { status: "no_files" });

  replaceServiceNowOperationalData(db, [{
    sys_id: "previous",
    number: "RITM0000001",
    title: "Snapshot precedente",
    description: "",
    opened_at: "2026-01-01",
    priority: "4 - Bassa",
    urgency: "",
    state: "Attivo",
    requester: "",
    assignment_group: "",
    internal_group: "",
    distributor: "",
    assigned_to: "",
    contracts_ci: "",
  }]);
  const previous = listTickets(db, {})[0];
  assert.equal(previous.number, "RITM0000001");
  db.prepare("UPDATE tickets SET source = 'superseded' WHERE id = ?").run(previous.id);
  assert.equal(listTickets(db, {}).length, 0);
  migrateDatabase(db);
  assert.deepEqual(listTickets(db, {}), [previous]);

  const imported = await fetch(`${baseUrl}/api/servicenow/queue/snapshot/import-xlsx`, {
    method: "POST",
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "x-servicenow-file-name": "sc_req_item.xlsx",
      "x-servicenow-file-last-modified": String(Date.now() - 10 * 60 * 1000),
      cookie: operatorCookie,
    },
    body: new Uint8Array(await workbookBuffer()),
  });
  assert.equal(imported.status, 200);
  const payload = await imported.json() as ReturnType<typeof getServiceNowQueueSnapshot>;
  assert.ok(payload.imported_at);
  assert.deepEqual(await lastXlsxImport(), { imported_at: payload.imported_at });
  assert.equal(payload.record_count, 1);
  assert.equal(payload.records[0].number, "RITM0426954");
  assert.equal(payload.records[0].state, "Completato");
  assert.equal(payload.records[0].urgency, "1 - Alta");
  assert.equal(payload.records[0].description, "Testo completo\nsu due righe");
  assert.equal(payload.records[0].requester, "Giammarco Reale");
  assert.equal(payload.records[0].distributor, "");
  assert.equal(payload.records[0].tag, "NO_GAR");
  const operationalTickets = listTickets(db, {}).filter((ticket) => ticket.id !== previous.id);
  const previousDetail = await fetch(`${baseUrl}/api/tickets/${previous.id}`, {
    headers: { cookie: operatorCookie },
  });
  assert.equal(previousDetail.status, 200);
  assert.deepEqual(listTickets(db, {}).find((ticket) => ticket.id === previous.id), previous);
  assert.equal(operationalTickets.length, 1);
  assert.equal(operationalTickets[0].source, "servicenow");
  assert.equal(operationalTickets[0].l2_monitoring_status, "closed");
  assert.equal(operationalTickets[0].servicenow_status, "Chiuso");
  assert.equal(operationalTickets[0].assignment_group, "ASSISTENZA NOVA L2 ADS");
  assert.equal(operationalTickets[0].internal_group, "NOVA L3 ADS");
  assert.equal(operationalTickets[0].distributor, "");
  assert.equal(operationalTickets[0].l3_group, "NOVA L3 ADS");
  assert.equal(operationalTickets[0].priority, "2 - High");
  assert.equal(operationalTickets[0].urgency, "1 - Alta");
  assert.equal(operationalTickets[0].tag, "NO_GAR");
  assert.equal("sla_metrics" in operationalTickets[0], false);

  const olderFile = path.join(downloadDirectory, "sc_req_item.xlsx");
  const newerFile = path.join(downloadDirectory, "sc_req_item (1).xlsx");
  const workbook = await workbookBuffer();
  fs.writeFileSync(olderFile, workbook);
  fs.writeFileSync(newerFile, await workbookBuffer("SOGEI ADS", "GAR"));
  fs.utimesSync(olderFile, new Date(), new Date(Date.now() - 5 * 60 * 1000));
  fs.utimesSync(newerFile, new Date(), new Date(Date.now() - 60 * 1000));

  const latestImport = await fetch(`${baseUrl}/api/servicenow/queue/snapshot/import-latest-download`, {
    method: "POST",
    headers: { cookie: operatorCookie },
  });
  const latestResult = await latestImport.json() as { status: string; fileName?: string; fileModifiedAt?: string };
  assert.equal(latestResult.status, "imported");
  assert.equal(latestResult.fileName, "sc_req_item (1).xlsx");
  assert.ok(latestResult.fileModifiedAt);

  const unchangedImport = await fetch(`${baseUrl}/api/servicenow/queue/snapshot/import-latest-download`, {
    method: "POST",
    headers: { cookie: operatorCookie },
  });
  const unchangedResult = await unchangedImport.json() as { status: string; fileName?: string };
  assert.deepEqual(unchangedResult, { status: "not_newer", fileName: "sc_req_item (1).xlsx", fileModifiedAt: latestResult.fileModifiedAt });

  const detailUrl = `${baseUrl}/api/tickets/${operationalTickets[0].id}`;
  const detailResponse = await fetch(detailUrl, { headers: { cookie: operatorCookie } });
  assert.equal(detailResponse.status, 200);
  const detail = await detailResponse.json() as { internal_group: string; tag: string; events: TicketEvent[] };
  assert.equal(detail.internal_group, "SOGEI ADS");
  assert.equal(detail.tag, "GAR");
  assert.equal(detail.events.find((event) => event.event_type === "imported")?.source, "servicenow");
  assert.deepEqual(detail.events.filter((event) => event.source === "servicenow" && event.field_name === "internal_group")
    .map((event) => event.description), ["NOVA L3 ADS → SOGEI ADS"]);
  const eventsResponse = await fetch(`${detailUrl}/events`, { headers: { cookie: operatorCookie } });
  assert.equal(eventsResponse.status, 200);
  assert.deepEqual(await eventsResponse.json(), detail.events);

  const invalid = await fetch(`${baseUrl}/api/servicenow/queue/snapshot/import-xlsx`, {
    method: "POST",
    headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", cookie: operatorCookie },
    body: new TextEncoder().encode("not an xlsx"),
  });
  assert.equal(invalid.status, 400);
  const updatedRecords = [{ ...payload.records[0], internal_group: "SOGEI ADS", tag: "GAR" }];
  assert.deepEqual(getServiceNowQueueSnapshot(db).records, updatedRecords);
  assert.equal(listTickets(db, {}).length, 2);
  assert.ok(listClosedTicketHistory(db)[0]?.closed_at);

  replaceServiceNowOperationalData(db, [{ ...updatedRecords[0], state: "Chiuso" }]);
  assert.equal(listTickets(db, {}).find((ticket) => ticket.id === operationalTickets[0].id)?.l2_monitoring_status, "closed");
  assert.equal(listClosedTicketHistory(db).length, 1);
  assert.equal(
    (db.prepare("SELECT count(*) AS count FROM ticket_events WHERE event_type = 'imported_closed'")
      .get() as { count: number }).count,
    1,
  );
  const ticketId = operationalTickets[0].id;
  for (const [state, reopened, reopenings] of [
    ["Attivo", true, 1], ["Attesa Utente", true, 1], ["Completato", false, 1],
    ["Attivo", true, 2], ["Completato", false, 2],
  ] as const) {
    replaceServiceNowOperationalData(db, [{ ...updatedRecords[0], state }]);
    const sla = listTickets(db, {}).find((ticket) => ticket.id === ticketId)?.service_sla;
    assert.equal(sla?.reopened, reopened);
    assert.equal(sla?.reopenings, reopenings);
    if (state === "Completato") assert.equal(listClosedTicketHistory(db).find(({ id }) => id === ticketId)?.reopenings, reopenings);
  }
  const lastXlsxSnapshot = getServiceNowQueueSnapshot(db);
  assert.deepEqual(await lastXlsxImport(), { imported_at: lastXlsxSnapshot.imported_at });
  replaceServiceNowQueueSnapshot(db, lastXlsxSnapshot.records);
  assert.deepEqual(await lastXlsxImport(), { imported_at: lastXlsxSnapshot.imported_at });
});

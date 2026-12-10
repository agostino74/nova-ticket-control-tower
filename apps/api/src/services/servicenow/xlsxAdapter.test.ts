import assert from "node:assert/strict";
import { zipSync, strToU8 } from "fflate";
import { test } from "node:test";
import { parseServiceNowQueueWorkbook, ServiceNowWorkbookImportError } from "./xlsxAdapter";

async function createWorkbookBuffer(headers: string[], rows: Array<Array<string | number | Date>>): Promise<Buffer> {
  const escapeXml = (value: string) => value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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
  const allRows = [headers, ...rows];
  const sheetRows = allRows.map((row, rowIndex) => {
    const cells = row.map((value, columnIndex) => {
      const ref = `${columnName(columnIndex + 1)}${rowIndex + 1}`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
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

test("maps the ServiceNow XLSX headers and preserves full descriptions", async () => {
  const buffer = await createWorkbookBuffer(
    [
      "index", "Numero", "Priorità", "Urgenza", "Requester", "Stato", "Gruppo assegnatario",
      "Gruppo Interno", "Distributore", "Assegnato a", "Breve descrizione", "Descrizione", "Aperto",
      "Contratti CI", "New export column",
    ],
    [[0, "RITM0426954", "2 - Alta", "1 - Alta", "Giammarco Reale", "Completato", "ASSISTENZA NOVA L2 ADS",
      "NOVA L3 ADS", "SOGEI", "", "[NO GAR] NOVA - AOOAN", "Riga 1\nRiga 2", "2026-11-30 10:40:58", "180786", "ignored"]],
  );

  assert.deepEqual(await parseServiceNowQueueWorkbook(buffer), [{
    sys_id: "xlsx:RITM0426954",
    number: "RITM0426954",
    title: "[NO GAR] NOVA - AOOAN",
    description: "Riga 1\nRiga 2",
    opened_at: "2026-11-30 10:40:58",
    priority: "2 - Alta",
    urgency: "1 - Alta",
    state: "Completato",
    requester: "Giammarco Reale",
    assignment_group: "ASSISTENZA NOVA L2 ADS",
    internal_group: "NOVA L3 ADS",
    distributor: "SOGEI",
    assigned_to: "",
    contracts_ci: "180786",
  }]);
});

test("rejects incomplete or duplicate ticket exports before import", async () => {
  const missingHeader = await createWorkbookBuffer(["Numero", "Stato"], [["RITM1", "Attivo"]]);
  await assert.rejects(
    parseServiceNowQueueWorkbook(missingHeader),
    (error: unknown) => error instanceof ServiceNowWorkbookImportError && /colonne obbligatorie/.test(error.message),
  );

  const duplicateNumbers = await createWorkbookBuffer(
    ["Numero", "Priorità", "Urgenza", "Stato", "Breve descrizione", "Aperto"],
    [
      ["RITM1", "2 - Alta", "2 - Media", "Attivo", "Ticket 1", "2026-11-30"],
      ["ritm1", "4 - Bassa", "3 - Bassa", "Attivo", "Ticket duplicato", "2026-11-30"],
    ],
  );
  await assert.rejects(
    parseServiceNowQueueWorkbook(duplicateNumbers),
    (error: unknown) => error instanceof ServiceNowWorkbookImportError && /più di una volta/.test(error.message),
  );
});

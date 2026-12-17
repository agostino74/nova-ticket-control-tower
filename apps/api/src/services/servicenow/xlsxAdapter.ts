import { readSheet, type SheetData } from "read-excel-file/node";
import type { ServiceNowTicketSnapshot } from "./adapter";

const MAX_RECORDS = 5000;
const MAX_CELL_LENGTH = 32_767;

const FIELD_BY_HEADER = new Map<string, keyof Omit<ServiceNowTicketSnapshot, "sys_id">>([
  ["numero", "number"],
  ["priorita", "priority"],
  ["urgenza", "urgency"],
  ["urgency", "urgency"],
  ["requester", "requester"],
  ["stato", "state"],
  ["gruppoassegnatario", "assignment_group"],
  ["gruppointerno", "internal_group"],
  ["distributore", "distributor"],
  ["assegnatoa", "assigned_to"],
  ["brevedescrizione", "title"],
  ["descrizione", "description"],
  ["aperto", "opened_at"],
  ["aggiornato", "servicenow_updated_at"],
  ["commentienotedilavoro", "servicenow_journal"],
  ["contrattici", "contracts_ci"],
  ["tag", "tag"],
]);

const REQUIRED_HEADERS = ["numero", "priorita", "urgenza", "stato", "brevedescrizione", "aperto"];
const SNAPSHOT_FIELDS = [...new Set(FIELD_BY_HEADER.values())];

export class ServiceNowWorkbookImportError extends Error {}

function normalizeHeader(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function getCellText(value: unknown, rowNumber: number): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    return value.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "");
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  throw new ServiceNowWorkbookImportError(`Valore non supportato alla riga ${rowNumber}.`);
}

function readField(
  row: unknown[],
  columns: Map<keyof Omit<ServiceNowTicketSnapshot, "sys_id">, number>,
  field: keyof Omit<ServiceNowTicketSnapshot, "sys_id">,
  rowNumber: number,
): string {
  const column = columns.get(field);
  if (!column) return "";
  const value = getCellText(row[column - 1], rowNumber);
  if (value.length > MAX_CELL_LENGTH) {
    throw new ServiceNowWorkbookImportError(`Il contenuto della riga ${rowNumber} supera il limite consentito.`);
  }
  return field === "description" ? value : value.trim();
}

export async function parseServiceNowQueueWorkbook(buffer: Buffer): Promise<ServiceNowTicketSnapshot[]> {
  let rows: SheetData;
  try {
    rows = await readSheet(buffer);
  } catch {
    throw new ServiceNowWorkbookImportError("Il file non è un XLSX valido o risulta danneggiato.");
  }

  if (rows.length < 2) {
    throw new ServiceNowWorkbookImportError("Il foglio Excel non contiene righe di ticket.");
  }

  const columns = new Map<keyof Omit<ServiceNowTicketSnapshot, "sys_id">, number>();
  const headerRow = rows[0];
  for (let index = 0; index < headerRow.length; index += 1) {
    const header = normalizeHeader(getCellText(headerRow[index], 1).trim());
    const field = FIELD_BY_HEADER.get(header);
    if (!field) continue;
    if (columns.has(field)) {
      throw new ServiceNowWorkbookImportError(`La colonna "${String(headerRow[index])}" è duplicata.`);
    }
    columns.set(field, index + 1);
  }

  const missingHeaders = REQUIRED_HEADERS.filter((header) => {
    const field = FIELD_BY_HEADER.get(header);
    return !field || !columns.has(field);
  });
  if (missingHeaders.length > 0) {
    throw new ServiceNowWorkbookImportError(
      `Mancano colonne obbligatorie nel file: ${missingHeaders.join(", ")}.`,
    );
  }

  const records: ServiceNowTicketSnapshot[] = [];
  const seenNumbers = new Set<string>();
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const rowNumber = rowIndex + 1;
    const row = rows[rowIndex];
    const values = Object.fromEntries(
      SNAPSHOT_FIELDS.map((field) => [field, readField(row, columns, field, rowNumber)]),
    ) as Omit<ServiceNowTicketSnapshot, "sys_id">;
    if (Object.values(values).every((value) => value === "")) continue;
    if (!values.servicenow_updated_at) delete values.servicenow_updated_at;
    if (!columns.has("servicenow_journal")) delete values.servicenow_journal;
    if (!columns.has("tag")) delete values.tag;
    if (!values.number) {
      throw new ServiceNowWorkbookImportError(`La riga ${rowNumber} contiene dati ma non ha il Numero del ticket.`);
    }
    if (!values.state) {
      throw new ServiceNowWorkbookImportError(`Manca lo Stato del ticket alla riga ${rowNumber}.`);
    }
    const normalizedNumber = values.number.toUpperCase();
    if (seenNumbers.has(normalizedNumber)) {
      throw new ServiceNowWorkbookImportError(`Il ticket ${values.number} è presente più di una volta.`);
    }
    seenNumbers.add(normalizedNumber);
    records.push({
      ...values,
      sys_id: `xlsx:${values.number}`,
      title: values.title || "(senza titolo)",
    });
    if (records.length > MAX_RECORDS) {
      throw new ServiceNowWorkbookImportError(`Il file supera il limite di ${MAX_RECORDS} ticket.`);
    }
  }

  if (records.length === 0) {
    throw new ServiceNowWorkbookImportError("Il file non contiene ticket da importare.");
  }
  return records;
}

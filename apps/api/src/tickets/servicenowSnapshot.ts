import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import type { Express, NextFunction, Request, Response } from "express";
import type Database from "better-sqlite3";
import type {
  ServiceNowImportBatch,
  ServiceNowImportHistoryResponse,
  ServiceNowRequestSnapshot,
  ServiceNowSnapshotChange,
  ServiceNowSnapshotResponse,
} from "@nova/shared";
import {
  getServiceNowConfiguration,
  ServiceNowApiError,
  ServiceNowTableApiAdapter,
} from "../services/servicenow/adapter";
import { parseServiceNowQueueWorkbook, ServiceNowWorkbookImportError } from "../services/servicenow/xlsxAdapter";

export function getServiceNowQueueSnapshot(db: Database.Database): ServiceNowSnapshotResponse {
  const state = db.prepare(`
    SELECT imported_at, record_count FROM servicenow_snapshot_state WHERE id = 1
  `).get() as { imported_at: string | null; record_count: number };
  const records = db.prepare(`
    SELECT sys_id, number, title, description, opened_at, servicenow_updated_at, servicenow_journal, priority, urgency, state, requester,
      assignment_group, internal_group, distributor, assigned_to, contracts_ci, tag
    FROM servicenow_queue_snapshot ORDER BY opened_at DESC, number
  `).all() as Array<Omit<ServiceNowRequestSnapshot, "servicenow_updated_at" | "servicenow_journal" | "tag"> & {
    servicenow_updated_at: string | null;
    servicenow_journal: string | null;
    tag: string | null;
  }>;
  return {
    imported_at: state.imported_at,
    record_count: state.record_count,
    records: records.map(({ servicenow_updated_at, servicenow_journal, tag, ...record }) => ({
      ...record,
      ...(servicenow_updated_at ? { servicenow_updated_at } : {}),
      ...(servicenow_journal ? { servicenow_journal } : {}),
      ...(tag === null ? {} : { tag }),
    })),
  };
}

export function getServiceNowImportHistory(
  db: Database.Database,
  limit = 20,
  offset = 0,
): ServiceNowImportHistoryResponse {
  const total = (db.prepare("SELECT count(*) AS total FROM servicenow_import_batches").get() as { total: number }).total;
  const imports = db.prepare(`
    SELECT id, imported_at, source, record_count, created_count, changed_count
    FROM servicenow_import_batches ORDER BY id DESC LIMIT ? OFFSET ?
  `).all(limit, offset) as Omit<ServiceNowImportBatch, "changes">[];
  const getChanges = db.prepare(`
    SELECT change.id, change.sys_id, change.number, change.change_type, change.field_name,
      change.old_value, change.new_value,
      CASE WHEN change.change_type = 'created' THEN EXISTS (
        SELECT 1 FROM servicenow_import_changes AS earlier
        WHERE earlier.number = change.number COLLATE NOCASE AND earlier.import_id < change.import_id
      ) END AS previously_seen
    FROM servicenow_import_changes AS change WHERE change.import_id = ? ORDER BY change.id
  `);
  return {
    total,
    imports: imports.map((batch) => ({
      ...batch,
      changes: (getChanges.all(batch.id) as (ServiceNowSnapshotChange & { previously_seen: number | null })[])
        .map(({ previously_seen, ...change }) => previously_seen === null ? change
          : { ...change, seen_in_earlier_import: previously_seen === 1 }),
    })),
  };
}

export function replaceServiceNowQueueSnapshot(
  db: Database.Database,
  records: ServiceNowRequestSnapshot[],
): ServiceNowSnapshotResponse {
  const importedAt = new Date().toISOString();
  db.transaction(() => persistSnapshot(db, records, importedAt, "service_now_api"))();
  return getServiceNowQueueSnapshot(db);
}

export interface ServiceNowXlsxFileVersion {
  fileName: string;
  modifiedAt: string;
}

export type ServiceNowDownloadUpdateResult =
  | { status: "no_files" }
  | { status: "not_newer"; fileName: string; fileModifiedAt: string }
  | {
    status: "imported";
    fileName: string;
    fileModifiedAt: string;
    snapshot: ServiceNowSnapshotResponse;
  };

function persistSnapshot(
  db: Database.Database,
  records: ServiceNowRequestSnapshot[],
  importedAt: string,
  source: "xlsx" | "service_now_api",
  fileVersion?: ServiceNowXlsxFileVersion,
): void {
  const previousRecords = db.prepare(`
    SELECT sys_id, number, title, description, opened_at, servicenow_updated_at, priority, urgency, state, requester,
      assignment_group, internal_group, distributor, assigned_to, contracts_ci, tag
    FROM servicenow_queue_snapshot
  `).all() as ServiceNowRequestSnapshot[];
  const previousById = new Map(previousRecords.map((record) => [record.sys_id, record]));
  const lastKnownSlaFields = db.prepare(`
    SELECT servicenow_status AS state, assignment_group, internal_group
    FROM tickets WHERE sys_id = ? AND source = 'servicenow'
  `);
  const detectedChanges: Array<Omit<ServiceNowSnapshotChange, "id">> = [];
  let createdCount = 0;
  let changedCount = 0;
  const fields: Array<keyof ServiceNowRequestSnapshot> = [
    "number",
    "title",
    "description",
    "opened_at",
    "servicenow_updated_at",
    "priority",
    "urgency",
    "state",
    "requester",
    "assignment_group",
    "internal_group",
    "distributor",
    "assigned_to",
    "contracts_ci",
    "tag",
  ];
  for (const record of records) {
    const previous = previousById.get(record.sys_id);
    if (!previous) {
      createdCount += 1;
      detectedChanges.push({
        sys_id: record.sys_id,
        number: record.number,
        change_type: "created",
        field_name: null,
        old_value: null,
        new_value: null,
      });
      const lastKnown = source === "xlsx" ? lastKnownSlaFields.get(record.sys_id) as
        Pick<ServiceNowRequestSnapshot, "state" | "assignment_group" | "internal_group"> | undefined : undefined;
      if (lastKnown) {
        for (const field of ["state", "assignment_group", "internal_group"] as const) {
          if (lastKnown[field] === record[field]) continue;
          detectedChanges.push({
            sys_id: record.sys_id, number: record.number, change_type: "updated",
            field_name: field, old_value: lastKnown[field], new_value: record[field],
          });
        }
      }
      continue;
    }
    let ticketChanged = false;
    for (const field of fields) {
      if (field === "tag" && record.tag === undefined) continue;
      const oldValue = previous[field] ?? null;
      const newValue = record[field] ?? null;
      if (oldValue === newValue) continue;
      ticketChanged = true;
      detectedChanges.push({
        sys_id: record.sys_id,
        number: record.number,
        change_type: "updated",
        field_name: field,
        old_value: oldValue,
        new_value: newValue,
      });
    }
    if (ticketChanged) changedCount += 1;
  }
  const batch = db.prepare(`
    INSERT INTO servicenow_import_batches (imported_at, source, record_count, created_count, changed_count)
    VALUES (?, ?, ?, ?, ?)
  `).run(importedAt, source, records.length, createdCount, changedCount);
  const importId = Number(batch.lastInsertRowid);
  const insertChange = db.prepare(`
    INSERT INTO servicenow_import_changes (
      import_id, sys_id, number, change_type, field_name, old_value, new_value
    ) VALUES (@import_id, @sys_id, @number, @change_type, @field_name, @old_value, @new_value)
  `);
  for (const change of detectedChanges) insertChange.run({ import_id: importId, ...change });

  db.prepare("DELETE FROM servicenow_queue_snapshot").run();
  const insert = db.prepare(`
    INSERT INTO servicenow_queue_snapshot (
      sys_id, number, title, description, opened_at, servicenow_updated_at, servicenow_journal, priority, state, requester,
      urgency, assignment_group, internal_group, distributor, assigned_to, contracts_ci, tag
    ) VALUES (
      @sys_id, @number, @title, @description, @opened_at, @servicenow_updated_at, @servicenow_journal, @priority, @state, @requester,
      @urgency, @assignment_group, @internal_group, @distributor, @assigned_to, @contracts_ci, @tag
    )
  `);
  for (const record of records) insert.run({
    ...record, servicenow_updated_at: record.servicenow_updated_at ?? null, servicenow_journal: record.servicenow_journal ?? null,
    tag: record.tag ?? previousById.get(record.sys_id)?.tag ?? null,
  });
  db.prepare(`
    UPDATE servicenow_snapshot_state
    SET imported_at = ?, record_count = ?, source_file_name = ?, source_file_modified_at = ?
    WHERE id = 1
  `).run(importedAt, records.length, fileVersion?.fileName ?? null, fileVersion?.modifiedAt ?? null);
}

function getOperationalPriority(value: string): string {
  const normalized = value.trim().toLocaleLowerCase("it-IT");
  const priorities: Record<string, string> = {
    "1 - critica": "1 - Critical",
    "1 - critical": "1 - Critical",
    "2 - alta": "2 - High",
    "2 - high": "2 - High",
    "3 - moderata": "3 - Moderate",
    "3 - moderate": "3 - Moderate",
    "4 - bassa": "4 - Low",
    "4 - low": "4 - Low",
  };
  return (priorities[normalized] ?? value.trim()) || "Non specificata";
}

function getSeverity(priority: string): string {
  const severities: Record<string, string> = {
    "1 - Critical": "Critical",
    "2 - High": "High",
    "3 - Moderate": "Medium",
    "4 - Low": "Low",
  };
  return severities[priority] ?? "Non specificata";
}

export function getOperationalServiceNowState(state: string): { servicenowStatus: string; monitoringStatus: "new" | "closed" } {
  const normalized = state
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("it-IT");
  if (
    ["chiuso", "completato", "closed", "complete", "completed"].includes(normalized)
    || normalized.startsWith("chiuso ")
    || normalized.startsWith("closed ")
    || normalized.startsWith("complet")
  ) {
    return { servicenowStatus: "Chiuso", monitoringStatus: "closed" };
  }
  return { servicenowStatus: state.trim(), monitoringStatus: "new" };
}

export function replaceServiceNowOperationalData(
  db: Database.Database,
  records: ServiceNowRequestSnapshot[],
  fileVersion?: ServiceNowXlsxFileVersion,
): ServiceNowSnapshotResponse {
  const importedAt = new Date().toISOString();
  const operationalRecords = records.map((record) => {
    const state = record.state.trim().toLocaleLowerCase("it-IT").replace(/\s+/g, " ");
    const waitsForDistributor = [
      "attesa distributore", "in attesa distributore", "attesa distribuzione", "in attesa distribuzione",
      "awaiting distributor", "awaiting vendor", "waiting for vendor",
    ].includes(state);
    return waitsForDistributor ? record : { ...record, distributor: "" };
  });
  db.transaction(() => {
    db.prepare("UPDATE tickets SET source = 'superseded' WHERE source = 'demo'").run();
    persistSnapshot(db, operationalRecords, importedAt, "xlsx", fileVersion);

    const existingTicket = db.prepare("SELECT id, l2_monitoring_status, source FROM tickets WHERE sys_id = ?");
    const upsertTicket = db.prepare(`
      INSERT INTO tickets (
        sys_id, number, title, description, site, nova_module, function_name, reporter,
        assignment_group, internal_group, distributor, contracts_ci, l3_group, opened_at, category, subcategory,
        environment, impact, urgency, priority, severity, l2_assignee,
        servicenow_status, servicenow_status_since, servicenow_updated_at, servicenow_journal, servicenow_assigned_to, l2_monitoring_status, status_since, last_activity_at,
        created_at, updated_at, source, tag
      ) VALUES (
        @sys_id, @number, @title, @description, '', '', '', @requester,
        @assignment_group, @internal_group, @distributor, @contracts_ci, @internal_group, @opened_at, '', '',
        '', '', @urgency, @priority, @severity, @assigned_to,
        @state, @imported_at, @servicenow_updated_at, @servicenow_journal, @assigned_to, @l2_monitoring_status, @imported_at, @imported_at, @imported_at, @imported_at, 'servicenow', @tag
      )
      ON CONFLICT(sys_id) DO UPDATE SET
        number = excluded.number,
        title = excluded.title,
        description = CASE WHEN excluded.description != '' THEN excluded.description ELSE tickets.description END,
        reporter = CASE WHEN excluded.reporter != '' THEN excluded.reporter ELSE tickets.reporter END,
        assignment_group = excluded.assignment_group,
        internal_group = excluded.internal_group,
        distributor = excluded.distributor,
        contracts_ci = excluded.contracts_ci,
        l3_group = excluded.l3_group,
        opened_at = excluded.opened_at,
        priority = excluded.priority,
        urgency = excluded.urgency,
        severity = excluded.severity,
        l2_assignee = CASE WHEN excluded.l2_assignee != '' THEN excluded.l2_assignee ELSE tickets.l2_assignee END,
        servicenow_status = excluded.servicenow_status,
        servicenow_updated_at = COALESCE(excluded.servicenow_updated_at, tickets.servicenow_updated_at),
        servicenow_journal = COALESCE(excluded.servicenow_journal, tickets.servicenow_journal),
        tag = COALESCE(excluded.tag, tickets.tag),
        servicenow_status_since = CASE
          WHEN @was_imported = 0 OR lower(trim(tickets.servicenow_status)) != lower(trim(excluded.servicenow_status))
            THEN excluded.servicenow_status_since
          ELSE COALESCE(tickets.servicenow_status_since, excluded.servicenow_status_since)
        END,
        servicenow_assigned_to = excluded.servicenow_assigned_to,
        l2_monitoring_status = CASE
          WHEN excluded.l2_monitoring_status = 'closed' THEN 'closed'
          WHEN tickets.l2_monitoring_status = 'closed' THEN 'new'
          ELSE tickets.l2_monitoring_status
        END,
        status_since = CASE
          WHEN excluded.l2_monitoring_status = 'closed' AND tickets.l2_monitoring_status != 'closed' THEN @imported_at
          WHEN tickets.l2_monitoring_status = 'closed' AND excluded.l2_monitoring_status != 'closed' THEN @imported_at
          ELSE tickets.status_since
        END,
        last_activity_at = CASE
          WHEN excluded.l2_monitoring_status = 'closed' AND tickets.l2_monitoring_status != 'closed' THEN @imported_at
          WHEN tickets.l2_monitoring_status = 'closed' AND excluded.l2_monitoring_status != 'closed' THEN @imported_at
          ELSE tickets.last_activity_at
        END,
        updated_at = excluded.updated_at,
        source = 'servicenow'
    `);
    const insertImportEvent = db.prepare(`
      INSERT INTO ticket_events (
        ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at
      ) VALUES (?, 'imported', NULL, 'new', 'Ticket importato dal file XLSX di ServiceNow', 'Import XLSX', ?)
    `);
    const insertClosedEvent = db.prepare(`
      INSERT INTO ticket_events (
        ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at
      ) VALUES (?, 'imported_closed', ?, 'closed', ?, 'Import XLSX', ?)
    `);
    const insertReopenedEvent = db.prepare(`
      INSERT INTO ticket_events (
        ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at
      ) VALUES (?, 'imported_reopened', 'closed', 'new', ?, 'Import XLSX', ?)
    `);

    for (const record of operationalRecords) {
      const priority = getOperationalPriority(record.priority);
      const state = getOperationalServiceNowState(record.state);
      const existing = existingTicket.get(record.sys_id) as
        { id: number; l2_monitoring_status: string; source: string } | undefined;
      const wasImported = existing?.source === "servicenow";
      const result = upsertTicket.run({
        ...record,
        state: state.servicenowStatus,
        l2_monitoring_status: state.monitoringStatus,
        priority,
        severity: getSeverity(priority),
        imported_at: importedAt,
        was_imported: Number(wasImported),
        servicenow_updated_at: record.servicenow_updated_at ?? null,
        servicenow_journal: record.servicenow_journal ?? null,
        tag: record.tag ?? null,
      });
      const ticketId = existing?.id ?? Number(result.lastInsertRowid);
      if (!wasImported) {
        insertImportEvent.run(ticketId, importedAt);
      }
      if (state.monitoringStatus === "closed" && existing?.l2_monitoring_status !== "closed") {
        insertClosedEvent.run(
          ticketId,
          existing?.l2_monitoring_status ?? null,
          `Ticket chiuso in ServiceNow (${record.state.trim()}).`,
          importedAt,
        );
      } else if (state.monitoringStatus !== "closed" && existing?.l2_monitoring_status === "closed") {
        insertReopenedEvent.run(ticketId, `Ticket riaperto in ServiceNow (${record.state.trim()}).`, importedAt);
      }
    }

  })();
  return getServiceNowQueueSnapshot(db);
}

function getDownloadVersion(filename: string): number | null {
  const match = /^sc_req_item(?: \((\d+)\))?\.xlsx$/i.exec(filename);
  if (!match) return null;
  return match[1] ? Number(match[1]) : 0;
}

export async function importNewestServiceNowDownload(
  db: Database.Database,
  downloadDirectory = path.join(os.homedir(), "Downloads"),
): Promise<ServiceNowDownloadUpdateResult> {
  let entries;
  try {
    entries = await fs.readdir(downloadDirectory, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return { status: "no_files" };
    }
    throw error;
  }

  const candidates = (await Promise.all(entries.map(async (entry) => {
    const version = getDownloadVersion(entry.name);
    if (!entry.isFile() || version === null) return null;
    const filePath = path.join(downloadDirectory, entry.name);
    const fileStat = await fs.stat(filePath);
    return [{
      filePath,
      fileName: entry.name,
      version,
      modifiedAt: fileStat.mtime,
      modifiedAtMs: fileStat.mtimeMs,
    }];
  }))).flatMap((candidate) => candidate ?? []);
  const newest = candidates.sort((left, right) =>
    right.modifiedAtMs - left.modifiedAtMs || right.version - left.version || left.fileName.localeCompare(right.fileName),
  )[0];
  if (!newest) return { status: "no_files" };

  const lastImport = db.prepare(`
    SELECT imported_at, source_file_modified_at FROM servicenow_snapshot_state WHERE id = 1
  `).get() as { imported_at: string | null; source_file_modified_at: string | null };
  const lastImportedAt = lastImport.source_file_modified_at ?? lastImport.imported_at;
  const fileModifiedAt = newest.modifiedAt.toISOString();
  if (lastImportedAt && Math.floor(newest.modifiedAtMs) <= Date.parse(lastImportedAt)) {
    return { status: "not_newer", fileName: newest.fileName, fileModifiedAt };
  }

  const records = await parseServiceNowQueueWorkbook(await fs.readFile(newest.filePath));
  const snapshot = replaceServiceNowOperationalData(db, records, {
    fileName: newest.fileName,
    modifiedAt: fileModifiedAt,
  });
  return { status: "imported", fileName: newest.fileName, fileModifiedAt, snapshot };
}

export function registerServiceNowSnapshotRoutes(
  app: Express,
  db: Database.Database,
  env: NodeJS.ProcessEnv = process.env,
): void {
  app.get("/api/servicenow/queue/snapshot", (_req, res) => res.json(getServiceNowQueueSnapshot(db)));
  app.get("/api/servicenow/queue/snapshot/last-xlsx-import", (_req, res) => {
    const importedAt = db.prepare(`
      SELECT imported_at FROM servicenow_import_batches WHERE source = 'xlsx' ORDER BY id DESC LIMIT 1
    `).pluck().get();
    return res.set("Cache-Control", "no-store").json({ imported_at: importedAt ?? null });
  });
  app.get("/api/servicenow/queue/snapshot/history", (req: Request, res: Response) => {
    const limit = Number(req.query.limit ?? 20);
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      return res.status(400).json({ error: "I parametri limit e offset non sono validi." });
    }
    return res.json(getServiceNowImportHistory(db, limit, offset));
  });
  app.post(
    "/api/servicenow/queue/snapshot/import-xlsx",
    express.raw({ type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", limit: "15mb" }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res.status(400).json({ error: "Caricare un file XLSX non vuoto." });
        }
        const records = await parseServiceNowQueueWorkbook(req.body);
        let fileName = "";
        if (typeof req.headers["x-servicenow-file-name"] === "string") {
          try {
            fileName = path.basename(decodeURIComponent(req.headers["x-servicenow-file-name"].replace(/\\/g, "/")));
          } catch {
            return res.status(400).json({ error: "Il nome del file XLSX non è valido." });
          }
        }
        const modifiedAtMs = Number(req.headers["x-servicenow-file-last-modified"]);
        const modifiedAt = new Date(modifiedAtMs);
        const fileVersion = fileName && Number.isFinite(modifiedAtMs) && modifiedAtMs > 0
          && !Number.isNaN(modifiedAt.getTime())
          ? { fileName, modifiedAt: modifiedAt.toISOString() }
          : undefined;
        return res.json(replaceServiceNowOperationalData(db, records, fileVersion));
      } catch (error) {
        if (error instanceof ServiceNowWorkbookImportError) {
          return res.status(400).json({ error: error.message });
        }
        return next(error);
      }
    },
  );
  app.post("/api/servicenow/queue/snapshot/import-latest-download", async (req: Request, res: Response, next: NextFunction) => {
    try {
      const downloadsDirectory = env.SERVICENOW_DOWNLOADS_DIR;
      return res.json(await importNewestServiceNowDownload(db, downloadsDirectory || undefined));
    } catch (error) {
      if (error instanceof ServiceNowWorkbookImportError) {
        return res.status(400).json({ error: error.message });
      }
      return next(error);
    }
  });
  app.post("/api/servicenow/queue/snapshot/import", async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const configuration = getServiceNowConfiguration();
      if (!configuration) {
        return res.status(503).json({
          error: "Accesso ServiceNow non configurato sul backend. Impostare le variabili locali richieste.",
        });
      }
      const records = await new ServiceNowTableApiAdapter(configuration).getQueueSnapshot();
      return res.json(replaceServiceNowQueueSnapshot(db, records));
    } catch (error) {
      if (error instanceof ServiceNowApiError) {
        return res.status(503).json({ error: error.message });
      }
      return next(error);
    }
  });
}

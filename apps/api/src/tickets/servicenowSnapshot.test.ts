import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { test } from "node:test";
import { migrateDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { listClosedTicketHistory } from "./repository";
import {
  getServiceNowImportHistory,
  getServiceNowQueueSnapshot,
  replaceServiceNowOperationalData,
  replaceServiceNowQueueSnapshot,
} from "./servicenowSnapshot";

const record = {
  sys_id: "servicenow-id",
  number: "RITM0012345",
  title: "Accesso applicativo",
  description: "",
  opened_at: "2026-01-15 10:30:00",
  priority: "2 - High",
  urgency: "2 - Medium",
  state: "In Progress",
  requester: "",
  assignment_group: "NOVA L2",
  internal_group: "",
  distributor: "",
  assigned_to: "Operatore",
  contracts_ci: "",
};

test("tracks time in the observed ServiceNow state across imports", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  const oldDate = "2026-01-15T10:30:00.000Z";
  const readStatusSince = () => db.prepare(
    "SELECT servicenow_status_since FROM tickets WHERE sys_id = ?",
  ).pluck().get(record.sys_id);

  const updatedAt = "2026-01-15 18:31:00";
  const journal = "15/01/2026 18:31:00 - Operatore (Note di lavoro)\nDettaglio attività";
  const first = replaceServiceNowOperationalData(db, [{ ...record, servicenow_updated_at: updatedAt, servicenow_journal: journal }]);
  assert.equal(first.records[0].servicenow_updated_at, updatedAt);
  assert.equal(first.records[0].servicenow_journal, journal);
  assert.equal(db.prepare("SELECT servicenow_updated_at FROM tickets WHERE sys_id = ?").pluck().get(record.sys_id), updatedAt);
  assert.equal(readStatusSince(), first.imported_at);
  db.prepare("UPDATE tickets SET servicenow_status_since = ? WHERE sys_id = ?").run(oldDate, record.sys_id);
  replaceServiceNowOperationalData(db, [{ ...record, assigned_to: "Nuovo assegnatario" }]);
  assert.equal(db.prepare("SELECT servicenow_journal FROM tickets WHERE sys_id = ?").pluck().get(record.sys_id), journal);
  assert.equal(readStatusSince(), oldDate);
  const changed = replaceServiceNowOperationalData(db, [{ ...record, state: "Awaiting Vendor" }]);
  assert.equal(readStatusSince(), changed.imported_at);
  db.close();
});

test("replaces the local snapshot only after a complete import", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);

  const first = replaceServiceNowQueueSnapshot(db, [record]);
  assert.equal(first.record_count, 1);
  assert.deepEqual(first.records, [record]);
  const firstHistory = getServiceNowImportHistory(db);
  assert.equal(firstHistory.total, 1);
  assert.equal(firstHistory.imports[0].created_count, 1);
  assert.equal(firstHistory.imports[0].changes[0].change_type, "created");

  assert.throws(() => replaceServiceNowQueueSnapshot(db, [record, record]));
  assert.deepEqual(getServiceNowQueueSnapshot(db).records, [record]);
  assert.equal(getServiceNowImportHistory(db).total, 1);

  const empty = replaceServiceNowQueueSnapshot(db, []);
  assert.equal(empty.record_count, 0);
  assert.deepEqual(empty.records, []);
  assert.ok(empty.imported_at);
  assert.equal(getServiceNowImportHistory(db).imports[0].created_count, 0);
  db.close();
});

test("records field changes between imports without treating missing tickets as deleted", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  const otherRecord = { ...record, sys_id: "other-id", number: "RITM0012346" };
  replaceServiceNowQueueSnapshot(db, [record, otherRecord]);
  replaceServiceNowQueueSnapshot(db, [{ ...record, state: "Resolved", priority: "1 - Critical", distributor: "SOGEI" }]);

  const history = getServiceNowImportHistory(db);
  assert.equal(history.total, 2);
  assert.equal(history.imports[0].changed_count, 1);
  assert.equal(history.imports[0].created_count, 0);
  assert.deepEqual(
    history.imports[0].changes.map(({ field_name, old_value, new_value }) => ({ field_name, old_value, new_value })),
    [
      { field_name: "priority", old_value: "2 - High", new_value: "1 - Critical" },
      { field_name: "state", old_value: "In Progress", new_value: "Resolved" },
      { field_name: "distributor", old_value: "", new_value: "SOGEI" },
    ],
  );
  assert.equal(history.imports[1].created_count, 2);
  assert.equal(history.imports[0].changes.some((change) => change.number === otherRecord.number), false);
  db.close();
});

test("keeps application ownership when the ServiceNow assigned-to value changes or is cleared", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  replaceServiceNowOperationalData(db, [{ ...record, assigned_to: "Operatore L1" }]);
  db.prepare("UPDATE tickets SET app_assigned_to = ? WHERE sys_id = ?").run("Operatore applicativo", record.sys_id);
  replaceServiceNowOperationalData(db, [{ ...record, assigned_to: "Altro operatore L1" }]);
  replaceServiceNowOperationalData(db, [{ ...record, assigned_to: "" }]);

  const ticket = db.prepare("SELECT servicenow_assigned_to, l2_assignee, app_assigned_to FROM tickets WHERE sys_id = ?")
    .get(record.sys_id) as { servicenow_assigned_to: string; l2_assignee: string; app_assigned_to: string };
  assert.equal(ticket.servicenow_assigned_to, "");
  assert.equal(ticket.l2_assignee, "Altro operatore L1");
  assert.equal(ticket.app_assigned_to, "Operatore applicativo");
  db.close();
});

test("clears a stale XLSX distributor outside vendor waiting and records both changes", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  const waiting = { ...record, state: "Attesa Distributore", distributor: "SOGEI" };
  const first = replaceServiceNowOperationalData(db, [waiting]);
  assert.equal(first.records[0].distributor, "SOGEI");

  const latest = replaceServiceNowOperationalData(db, [{ ...waiting, state: "Attesa Utente" }]);
  assert.equal(latest.records[0].distributor, "");
  const ticket = db.prepare("SELECT servicenow_status, distributor FROM tickets WHERE sys_id = ?").get(record.sys_id);
  assert.deepEqual(ticket, { servicenow_status: "Attesa Utente", distributor: "" });
  assert.deepEqual(getServiceNowImportHistory(db).imports[0].changes.map(
    ({ field_name, old_value, new_value }) => [field_name, old_value, new_value],
  ), [
    ["state", "Attesa Distributore", "Attesa Utente"],
    ["distributor", "SOGEI", ""],
  ]);
  db.close();
});

test("imports and persists ServiceNow urgency separately from priority", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  replaceServiceNowOperationalData(db, [{ ...record, priority: "1 - Critical", urgency: "3 - Low" }]);

  const ticket = db.prepare("SELECT priority, urgency FROM tickets WHERE sys_id = ?")
    .get(record.sys_id) as { priority: string; urgency: string };
  assert.deepEqual(ticket, { priority: "1 - Critical", urgency: "3 - Low" });
  db.close();
});

test("normalizes ServiceNow closed-complete states as completed tickets", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  replaceServiceNowOperationalData(db, [{ ...record, state: "Closed - Complete" }]);

  const ticket = db.prepare("SELECT servicenow_status, l2_monitoring_status FROM tickets WHERE sys_id = ?")
    .get(record.sys_id) as { servicenow_status: string; l2_monitoring_status: string };
  assert.deepEqual(ticket, { servicenow_status: "Chiuso", l2_monitoring_status: "closed" });
  db.close();
});

test("backfills imported completed ServiceNow tickets into closed history once", () => {
  const db = new Database(":memory:");
  migrateDatabase(db);
  seedDatabase(db);
  db.prepare("UPDATE tickets SET source = 'servicenow', servicenow_status = 'Completato' WHERE id = 1").run();

  migrateDatabase(db);
  const ticket = db.prepare("SELECT l2_monitoring_status, servicenow_status FROM tickets WHERE id = 1")
    .get() as { l2_monitoring_status: string; servicenow_status: string };
  assert.equal(ticket.l2_monitoring_status, "closed");
  assert.equal(ticket.servicenow_status, "Chiuso");
  assert.equal(listClosedTicketHistory(db).some((entry) => entry.id === 1), true);

  migrateDatabase(db);
  assert.equal(
    (db.prepare("SELECT count(*) AS count FROM ticket_events WHERE ticket_id = 1 AND event_type = 'imported_closed'")
      .get() as { count: number }).count,
    1,
  );
  db.close();
});

import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { test } from "node:test";
import { migrateDatabase } from "./database";

test("legacy status migrates to L2 status without inferring ServiceNow status", () => {
  const db = new Database(":memory:");
  const stamp = "2026-11-11T09:00:00.000Z";
  db.exec(`
    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY,
      number TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('new', 'awaiting_l2_verification', 'closed')),
      status_since TEXT NOT NULL,
      next_action TEXT,
      next_action_owner TEXT,
      next_check_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX idx_tickets_status ON tickets(status);
    INSERT INTO tickets (id, number, status, status_since, next_action, next_action_owner, next_check_at, created_at, updated_at)
    VALUES (1, 'INC1004742', 'awaiting_l2_verification', '${stamp}', 'Eseguire retest', 'Operatore L2', '${stamp}', '${stamp}', '${stamp}');

    CREATE TABLE ticket_events (
      id INTEGER PRIMARY KEY,
      ticket_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      from_status TEXT,
      to_status TEXT,
      description TEXT NOT NULL,
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO ticket_events (id, ticket_id, event_type, from_status, to_status, description, actor, created_at)
    VALUES (1, 1, 'transition', 'escalated_l3', 'awaiting_l2_verification', 'Soluzione L3 comunicata', 'Operatore L2', '${stamp}');

    CREATE TABLE servicenow_snapshot_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      imported_at TEXT,
      record_count INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO servicenow_snapshot_state (id, imported_at, record_count)
    VALUES (1, '${stamp}', 0);

    CREATE TABLE servicenow_queue_snapshot (
      sys_id TEXT PRIMARY KEY,
      number TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      opened_at TEXT NOT NULL,
      priority TEXT NOT NULL,
      state TEXT NOT NULL,
      requester TEXT NOT NULL DEFAULT '',
      assignment_group TEXT NOT NULL,
      internal_group TEXT NOT NULL DEFAULT '',
      distributor TEXT NOT NULL DEFAULT '',
      assigned_to TEXT NOT NULL,
      contracts_ci TEXT NOT NULL DEFAULT ''
    );
  `);

  migrateDatabase(db);

  const ticket = db.prepare("SELECT * FROM tickets WHERE id = 1").get() as Record<string, unknown>;
  assert.equal(ticket.l2_monitoring_status, "awaiting_l2_verification");
  assert.equal(ticket.servicenow_status, "Not imported");
  assert.equal(ticket.distributor, "");
  assert.equal(ticket.status_since, stamp);
  assert.equal(ticket.last_activity_at, stamp);
  assert.equal(ticket.next_action, "Eseguire retest");
  assert.equal(ticket.next_action_owner, "Operatore L2");
  assert.equal(ticket.next_check_at, stamp);
  assert.equal("status" in ticket, false);

  const event = db.prepare("SELECT * FROM ticket_events WHERE id = 1").get() as Record<string, unknown>;
  assert.equal(event.from_l2_monitoring_status, "escalated_l3");
  assert.equal(event.to_l2_monitoring_status, "awaiting_l2_verification");
  assert.equal("from_status" in event, false);
  assert.equal("to_status" in event, false);
  const snapshotColumns = new Set(
    (db.pragma("table_info(servicenow_snapshot_state)") as Array<{ name: string }>).map((column) => column.name),
  );
  assert.equal(snapshotColumns.has("source_file_name"), true);
  assert.equal(snapshotColumns.has("source_file_modified_at"), true);
  const queueColumns = new Set(
    (db.pragma("table_info(servicenow_queue_snapshot)") as Array<{ name: string }>).map((column) => column.name),
  );
  assert.equal(queueColumns.has("urgency"), true);
  db.close();
});

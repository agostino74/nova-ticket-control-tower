import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { test } from "node:test";
import { DEFAULT_TICKET_CONDITIONS, MONITOR_TICKET_CONDITION } from "@nova/shared";
import { migrateDatabase } from "./database";

test("creates the editable monitoring condition once for an existing configuration", () => {
  const db = new Database(":memory:");
  try {
    migrateDatabase(db);
    db.prepare("DELETE FROM schema_migrations WHERE version = 9").run();
    const previous = DEFAULT_TICKET_CONDITIONS.filter(({ id }) => id !== MONITOR_TICKET_CONDITION.id);
    const update = db.prepare(`
      INSERT INTO application_configuration (config_key, config_json) VALUES ('l2_operational', ?)
      ON CONFLICT(config_key) DO UPDATE SET config_json = excluded.config_json
    `);
    const read = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational'");
    const configuredRules = () => JSON.parse((read.get() as { config_json: string }).config_json).ticketConditions;
    update.run(JSON.stringify({ ticketConditions: previous, thresholds: { waitingL3AfterHours: 12 } }));
    migrateDatabase(db);
    assert.deepEqual(configuredRules(), DEFAULT_TICKET_CONDITIONS.map((rule) => rule.id === MONITOR_TICKET_CONDITION.id
      ? { ...rule, minHoursInStatus: 12 } : rule));
    update.run(JSON.stringify({ ticketConditions: previous }));
    migrateDatabase(db);
    assert.deepEqual(configuredRules(), previous);
  } finally {
    db.close();
  }
});

test("moves the old monitoring condition to the ServiceNow waiting-for-distributor state", () => {
  const db = new Database(":memory:");
  try {
    migrateDatabase(db);
    db.prepare("DELETE FROM schema_migrations WHERE version = 10").run();
    db.prepare("INSERT INTO application_configuration (config_key, config_json) VALUES ('l2_operational', ?)").run(
      JSON.stringify({ ticketConditions: [{
        ...MONITOR_TICKET_CONDITION, status: "", l2Statuses: ["escalated_l3", "awaiting_release"], minHoursInStatus: 12,
      }] }),
    );
    migrateDatabase(db);
    const saved = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational'")
      .get() as { config_json: string };
    assert.deepEqual(JSON.parse(saved.config_json).ticketConditions, [{ ...MONITOR_TICKET_CONDITION, minHoursInStatus: 12 }]);
  } finally {
    db.close();
  }
});

test("removes the legacy demo SLA column and saved attention weights", () => {
  const db = new Database(":memory:");
  try {
    migrateDatabase(db);
    db.exec("ALTER TABLE tickets ADD COLUMN sla_due_at TEXT NOT NULL DEFAULT ''");
    db.prepare(`
      INSERT INTO application_configuration (config_key, config_json)
      VALUES ('l2_operational', ?)
      ON CONFLICT(config_key) DO UPDATE SET config_json = excluded.config_json
    `).run(JSON.stringify({ attentionScoreWeights: { sla_at_risk: 10, sla_breached: 80, waiting_l3: 15 } }));
    db.prepare("DELETE FROM schema_migrations WHERE version IN (11, 12, 13)").run();

    migrateDatabase(db);

    const ticketColumns = new Set((db.pragma("table_info(tickets)") as Array<{ name: string }>).map(({ name }) => name));
    assert.equal(ticketColumns.has("sla_due_at"), false);
    const saved = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational'")
      .get() as { config_json: string };
    assert.equal("attentionScoreWeights" in JSON.parse(saved.config_json), false);
  } finally {
    db.close();
  }
});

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

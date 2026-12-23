import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { MAX_TICKET_CONDITIONS, MONITOR_TICKET_CONDITION, TCS_TEST_CONDITION, type TicketConditionRule } from "@nova/shared";

const STATUSES = [
  "new",
  "preliminary_check",
  "l2_analysis",
  "waiting_user",
  "waiting_l1",
  "escalated_l3",
  "awaiting_release",
  "awaiting_l2_verification",
  "retest_planned",
  "verification_ko",
  "verification_ok",
  "closed",
] as const;

const statusConstraint = STATUSES.map((status) => `'${status}'`).join(", ");

function columns(db: Database.Database, table: string): Set<string> {
  return new Set(
    (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((column) => column.name),
  );
}

function addColumn(db: Database.Database, table: string, name: string, definition: string): void {
  if (!columns(db, table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}

export function migrateDatabase(db: Database.Database): void {
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tickets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sys_id TEXT NOT NULL UNIQUE,
        number TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        site TEXT NOT NULL,
        nova_module TEXT NOT NULL,
        function_name TEXT NOT NULL,
        reporter TEXT NOT NULL,
        assignment_group TEXT NOT NULL DEFAULT '',
        internal_group TEXT NOT NULL DEFAULT '',
        distributor TEXT NOT NULL DEFAULT '',
        contracts_ci TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'demo',
        opened_at TEXT NOT NULL,
        category TEXT NOT NULL,
        subcategory TEXT NOT NULL,
        environment TEXT NOT NULL,
        impact TEXT NOT NULL,
        urgency TEXT NOT NULL,
        priority TEXT NOT NULL,
        severity TEXT NOT NULL,
        l2_assignee TEXT NOT NULL,
        l3_group TEXT,
        escalated_at TEXT,
        ado_id TEXT,
        release TEXT,
        next_action TEXT,
        highlighted INTEGER NOT NULL DEFAULT 0 CHECK (highlighted IN (0, 1)),
        next_action_owner TEXT,
        next_check_at TEXT,
        servicenow_status TEXT NOT NULL DEFAULT 'Not imported',
        l2_monitoring_status TEXT NOT NULL CHECK (l2_monitoring_status IN (${statusConstraint})),
        status_since TEXT NOT NULL,
        last_activity_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS verifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id),
        verification_type TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        environment TEXT NOT NULL,
        executor TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('OK', 'KO')),
        notes TEXT NOT NULL,
        evidence TEXT,
        user_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (user_confirmed IN (0, 1))
      );

      CREATE TABLE IF NOT EXISTS ticket_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id),
        event_type TEXT NOT NULL,
        from_l2_monitoring_status TEXT,
        to_l2_monitoring_status TEXT,
        description TEXT NOT NULL,
        actor TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ticket_event_timeline_removals (
        event_id INTEGER PRIMARY KEY REFERENCES ticket_events(id),
        removed_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ticket_event_action_values (
        event_id INTEGER PRIMARY KEY REFERENCES ticket_events(id),
        old_value TEXT,
        new_value TEXT
      );

      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS application_configuration (
        config_key TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS configuration_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        config_key TEXT NOT NULL,
        previous_value TEXT NOT NULL,
        new_value TEXT NOT NULL,
        actor TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ticket_devops_links (
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        target_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('creating', 'created', 'failed', 'unknown')),
        work_item_id TEXT,
        work_item_url TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (ticket_id, target_key)
      );

      CREATE TABLE IF NOT EXISTS ticket_sogei_ci_states (
        ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
        contracts_ci TEXT NOT NULL,
        project_url TEXT NOT NULL,
        work_item_state TEXT,
        synced_at TEXT,
        sync_failed INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS ticket_devops_detached (
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        target_key TEXT NOT NULL,
        project_key TEXT NOT NULL,
        work_item_id TEXT NOT NULL,
        PRIMARY KEY (ticket_id, target_key, project_key, work_item_id)
      );

      CREATE TABLE IF NOT EXISTS servicenow_queue_snapshot (
        sys_id TEXT PRIMARY KEY,
        number TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        opened_at TEXT NOT NULL,
        priority TEXT NOT NULL,
        urgency TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL,
        requester TEXT NOT NULL DEFAULT '',
        assignment_group TEXT NOT NULL,
        internal_group TEXT NOT NULL DEFAULT '',
        distributor TEXT NOT NULL DEFAULT '',
        assigned_to TEXT NOT NULL,
        contracts_ci TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS servicenow_snapshot_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        imported_at TEXT,
        record_count INTEGER NOT NULL DEFAULT 0,
        source_file_name TEXT,
        source_file_modified_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ticket_devops_images (
        ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        data BLOB NOT NULL,
        PRIMARY KEY (ticket_id, id)
      );

      CREATE TABLE IF NOT EXISTS servicenow_import_batches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        imported_at TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('xlsx', 'service_now_api')),
        record_count INTEGER NOT NULL,
        created_count INTEGER NOT NULL,
        changed_count INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS servicenow_import_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        import_id INTEGER NOT NULL REFERENCES servicenow_import_batches(id),
        sys_id TEXT NOT NULL,
        number TEXT NOT NULL,
        change_type TEXT NOT NULL CHECK (change_type IN ('created', 'updated')),
        field_name TEXT,
        old_value TEXT,
        new_value TEXT
      );
    `);

    addColumn(db, "ticket_devops_links", "project_url", "TEXT");
    addColumn(db, "ticket_devops_links", "correlation_tag", "TEXT");
    addColumn(db, "ticket_devops_links", "linked_at", "TEXT");
    addColumn(db, "ticket_devops_links", "relink_required", "INTEGER NOT NULL DEFAULT 0");
    if (!columns(db, "ticket_devops_links").has("state_synced_at")) {
      const saved = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational' AND json_valid(config_json)")
        .get() as { config_json: string } | undefined;
      const config = saved && JSON.parse(saved.config_json) as { ticketConditions?: TicketConditionRule[] } | undefined;
      const rules = config?.ticketConditions;
      if (config && Array.isArray(rules) && rules.length < MAX_TICKET_CONDITIONS
        && !rules.some((rule) => rule?.id === TCS_TEST_CONDITION.id)) {
        const closedIndex = rules.findIndex((rule) => rule?.id === "closed");
        rules.splice(closedIndex + 1, 0, TCS_TEST_CONDITION);
        db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
          .run(JSON.stringify(config));
      }
    }
    addColumn(db, "ticket_devops_links", "work_item_state", "TEXT");
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE version = 9").get()) {
      const saved = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational' AND json_valid(config_json)")
        .get() as { config_json: string } | undefined;
      const config = saved && JSON.parse(saved.config_json) as {
        ticketConditions?: TicketConditionRule[]; thresholds?: { waitingL3AfterHours?: number };
      } | undefined;
      const rules = config?.ticketConditions;
      if (config && Array.isArray(rules) && rules.length < MAX_TICKET_CONDITIONS
        && !rules.some((rule) => rule?.id === MONITOR_TICKET_CONDITION.id || rule?.label?.trim().toUpperCase() === MONITOR_TICKET_CONDITION.label)) {
        const priorityIndex = Math.max(rules.findIndex((rule) => rule?.id === "closed"),
          rules.findIndex((rule) => rule?.id === TCS_TEST_CONDITION.id));
        const previousThreshold = config.thresholds?.waitingL3AfterHours;
        const minHoursInStatus = typeof previousThreshold === "number" && previousThreshold >= 0 && previousThreshold <= 720
          ? previousThreshold : MONITOR_TICKET_CONDITION.minHoursInStatus;
        rules.splice(priorityIndex + 1, 0, { ...MONITOR_TICKET_CONDITION, minHoursInStatus });
        db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
          .run(JSON.stringify(config));
      }
      db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (9, datetime('now'))");
    }
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE version = 10").get()) {
      const saved = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational' AND json_valid(config_json)")
        .get() as { config_json: string } | undefined;
      const config = saved && JSON.parse(saved.config_json) as { ticketConditions?: TicketConditionRule[] } | undefined;
      const monitor = Array.isArray(config?.ticketConditions)
        ? config.ticketConditions.find((rule) => rule?.id === MONITOR_TICKET_CONDITION.id) : undefined;
      if (monitor?.l2Statuses?.length) {
        monitor.status ||= "Attesa Distributore";
        delete monitor.l2Statuses;
        db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
          .run(JSON.stringify(config));
      }
      db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (10, datetime('now'))");
    }
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE version = 11").get()) {
      if (columns(db, "tickets").has("sla_due_at")) db.exec("ALTER TABLE tickets DROP COLUMN sla_due_at");
      db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (11, datetime('now'))");
    }
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE version = 12").get()) {
      const saved = db.prepare("SELECT config_json FROM application_configuration WHERE config_key = 'l2_operational' AND json_valid(config_json)")
        .get() as { config_json: string } | undefined;
      if (saved) {
        const config = JSON.parse(saved.config_json) as { attentionScoreWeights?: Record<string, unknown> };
        if (config.attentionScoreWeights) {
          delete config.attentionScoreWeights.sla_at_risk;
          delete config.attentionScoreWeights.sla_breached;
          db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
            .run(JSON.stringify(config));
        }
      }
      db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (12, datetime('now'))");
    }
    if (!db.prepare("SELECT 1 FROM schema_migrations WHERE version = 13").get()) {
      db.exec(`
        UPDATE application_configuration
        SET config_json = json_remove(config_json, '$.attentionScoreWeights', '$.serviceSla.queueOrder')
        WHERE config_key = 'l2_operational' AND json_valid(config_json);
        INSERT INTO schema_migrations (version, applied_at) VALUES (13, datetime('now'));
      `);
    }
    addColumn(db, "ticket_devops_links", "state_synced_at", "TEXT");
    addColumn(db, "ticket_devops_links", "state_sync_failed", "INTEGER NOT NULL DEFAULT 0");
    addColumn(db, "ticket_devops_links", "state_sync_project_url", "TEXT");
    addColumn(db, "servicenow_queue_snapshot", "description", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "servicenow_queue_snapshot", "urgency", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "servicenow_queue_snapshot", "requester", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "servicenow_queue_snapshot", "internal_group", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "servicenow_queue_snapshot", "distributor", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "servicenow_queue_snapshot", "contracts_ci", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "servicenow_snapshot_state", "source_file_name", "TEXT");
    addColumn(db, "servicenow_queue_snapshot", "servicenow_updated_at", "TEXT");
    addColumn(db, "servicenow_queue_snapshot", "servicenow_journal", "TEXT");
    addColumn(db, "servicenow_queue_snapshot", "tag", "TEXT");
    addColumn(db, "servicenow_snapshot_state", "source_file_modified_at", "TEXT");

    const ticketColumns = columns(db, "tickets");
    const hadLegacyStatus = ticketColumns.has("status");
    const hadL2MonitoringStatus = ticketColumns.has("l2_monitoring_status");
    const hadLastActivityAt = ticketColumns.has("last_activity_at");
    const hadTicketSource = ticketColumns.has("source");
    const hadServiceNowAssignedTo = ticketColumns.has("servicenow_assigned_to");

    addColumn(db, "tickets", "assignment_group", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "tickets", "internal_group", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "tickets", "distributor", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "tickets", "contracts_ci", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "tickets", "source", "TEXT NOT NULL DEFAULT 'demo'");
    addColumn(db, "tickets", "servicenow_assigned_to", "TEXT NOT NULL DEFAULT ''");
    addColumn(db, "tickets", "app_assigned_to", "TEXT NOT NULL DEFAULT ''");
    if (!hadServiceNowAssignedTo && ticketColumns.has("sys_id")) {
      db.exec(`
        UPDATE tickets
        SET servicenow_assigned_to = COALESCE((
          SELECT assigned_to FROM servicenow_queue_snapshot
          WHERE servicenow_queue_snapshot.sys_id = tickets.sys_id
        ), '')
        WHERE source = 'servicenow'
      `);
    }
    if (!hadTicketSource && ticketColumns.has("sys_id")) {
      db.exec("UPDATE tickets SET source = 'manual' WHERE sys_id LIKE 'LOCAL-%'");
    }
    addColumn(db, "tickets", "servicenow_status", "TEXT NOT NULL DEFAULT 'Not imported'");
    addColumn(db, "tickets", "servicenow_status_since", "TEXT");
    addColumn(db, "tickets", "servicenow_updated_at", "TEXT");
    addColumn(db, "tickets", "servicenow_journal", "TEXT");
    addColumn(db, "tickets", "tag", "TEXT");
    addColumn(db, "tickets", "l2_monitoring_status", `TEXT CHECK (l2_monitoring_status IN (${statusConstraint}))`);
    addColumn(db, "tickets", "status_since", "TEXT");
    addColumn(db, "tickets", "last_activity_at", "TEXT");
    addColumn(db, "tickets", "next_action", "TEXT");
    addColumn(db, "tickets", "quick_note", "TEXT");
    addColumn(db, "tickets", "highlighted", "INTEGER NOT NULL DEFAULT 0 CHECK (highlighted IN (0, 1))");
    addColumn(db, "tickets", "next_action_owner", "TEXT");
    addColumn(db, "tickets", "next_action_category", "TEXT");
    db.exec("UPDATE tickets SET next_action_category = NULL WHERE next_action_category = 'release'");
    addColumn(db, "ticket_event_action_values", "related_action_id", "INTEGER REFERENCES ticket_events(id)");
    addColumn(db, "tickets", "next_check_at", "TEXT");

    if (!hadL2MonitoringStatus && hadLegacyStatus) {
      db.exec("UPDATE tickets SET l2_monitoring_status = status WHERE l2_monitoring_status IS NULL");
    }
    db.exec("UPDATE tickets SET l2_monitoring_status = 'new' WHERE l2_monitoring_status IS NULL");

    const currentColumns = columns(db, "tickets");
    const statusFallback = currentColumns.has("created_at") ? "created_at" : "NULL";
    db.prepare(`UPDATE tickets SET status_since = COALESCE(status_since, ${statusFallback}, ?) WHERE status_since IS NULL`)
      .run(new Date().toISOString());

    const activitySource = ["updated_at", "created_at", "status_since"]
      .filter((name) => currentColumns.has(name))
      .join(", ");
    const activityFallback = activitySource ? `COALESCE(${activitySource}, ?)` : "?";
    if (hadLastActivityAt) {
      db.prepare(`UPDATE tickets SET last_activity_at = ${activityFallback} WHERE last_activity_at IS NULL`)
        .run(new Date().toISOString());
    } else {
      db.prepare(`UPDATE tickets SET last_activity_at = ${activityFallback}`).run(new Date().toISOString());
    }
    db.exec("UPDATE tickets SET servicenow_status = 'Not imported' WHERE servicenow_status IS NULL OR trim(servicenow_status) = ''");

    const eventColumns = columns(db, "ticket_events");
    const hadEventL2From = eventColumns.has("from_l2_monitoring_status");
    const hadEventL2To = eventColumns.has("to_l2_monitoring_status");
    addColumn(db, "ticket_events", "from_l2_monitoring_status", "TEXT");
    addColumn(db, "ticket_events", "to_l2_monitoring_status", "TEXT");
    if (!hadEventL2From && eventColumns.has("from_status")) {
      db.exec("UPDATE ticket_events SET from_l2_monitoring_status = from_status");
    }
    if (!hadEventL2To && eventColumns.has("to_status")) {
      db.exec("UPDATE ticket_events SET to_l2_monitoring_status = to_status");
    }
    if (eventColumns.has("from_status")) db.exec("ALTER TABLE ticket_events DROP COLUMN from_status");
    if (eventColumns.has("to_status")) db.exec("ALTER TABLE ticket_events DROP COLUMN to_status");

    // Older XLSX imports hid both demo records and previously imported tickets.
    db.exec(`
      UPDATE tickets SET source = 'servicenow'
      WHERE source = 'superseded' AND EXISTS (
        SELECT 1 FROM ticket_events
        WHERE ticket_events.ticket_id = tickets.id
          AND event_type = 'imported' AND actor = 'Import XLSX'
      )
    `);

    if (hadLegacyStatus) {
      db.exec("DROP INDEX IF EXISTS idx_tickets_status");
      db.exec("ALTER TABLE tickets DROP COLUMN status");
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tickets_servicenow_status ON tickets(servicenow_status);
      CREATE INDEX IF NOT EXISTS idx_tickets_l2_monitoring_status ON tickets(l2_monitoring_status);
      CREATE INDEX IF NOT EXISTS idx_tickets_status_since ON tickets(status_since);
      CREATE INDEX IF NOT EXISTS idx_tickets_last_activity ON tickets(last_activity_at);
      CREATE INDEX IF NOT EXISTS idx_tickets_next_check ON tickets(next_check_at);
      CREATE INDEX IF NOT EXISTS idx_events_ticket ON ticket_events(ticket_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_action_values_related ON ticket_event_action_values(related_action_id);
      CREATE INDEX IF NOT EXISTS idx_verifications_ticket ON verifications(ticket_id, verified_at);
      CREATE INDEX IF NOT EXISTS idx_servicenow_imports_date ON servicenow_import_batches(imported_at, id);
      CREATE INDEX IF NOT EXISTS idx_servicenow_import_changes_import ON servicenow_import_changes(import_id, id);
      CREATE INDEX IF NOT EXISTS idx_servicenow_import_changes_sys_id ON servicenow_import_changes(sys_id, import_id);
      CREATE INDEX IF NOT EXISTS idx_servicenow_import_changes_number ON servicenow_import_changes(number COLLATE NOCASE);
      CREATE TRIGGER IF NOT EXISTS ticket_events_no_update
      BEFORE UPDATE ON ticket_events
      BEGIN
        SELECT RAISE(ABORT, 'ticket_events are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS ticket_events_no_delete
      BEFORE DELETE ON ticket_events
      BEGIN
        SELECT RAISE(ABORT, 'ticket_events are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS configuration_events_no_update
      BEFORE UPDATE ON configuration_events
      BEGIN
        SELECT RAISE(ABORT, 'configuration_events are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS configuration_events_no_delete
      BEFORE DELETE ON configuration_events
      BEGIN
        SELECT RAISE(ABORT, 'configuration_events are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS servicenow_import_batches_no_update
      BEFORE UPDATE ON servicenow_import_batches
      BEGIN
        SELECT RAISE(ABORT, 'servicenow_import_batches are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS servicenow_import_batches_no_delete
      BEFORE DELETE ON servicenow_import_batches
      BEGIN
        SELECT RAISE(ABORT, 'servicenow_import_batches are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS servicenow_import_changes_no_update
      BEFORE UPDATE ON servicenow_import_changes
      BEGIN
        SELECT RAISE(ABORT, 'servicenow_import_changes are append-only');
      END;
      CREATE TRIGGER IF NOT EXISTS servicenow_import_changes_no_delete
      BEFORE DELETE ON servicenow_import_changes
      BEGIN
        SELECT RAISE(ABORT, 'servicenow_import_changes are append-only');
      END;
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, datetime('now'));
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, datetime('now'));
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (4, datetime('now'));
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (5, datetime('now'));
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (6, datetime('now'));
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (7, datetime('now'));
      INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (8, datetime('now'));
      INSERT OR IGNORE INTO servicenow_snapshot_state (id, imported_at, record_count) VALUES (1, NULL, 0);
    `);

    const closedStatusValues = "'chiuso', 'completato', 'closed', 'complete', 'completed'";
    const backfillClosedAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO ticket_events (
        ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at
      )
      SELECT id, 'imported_closed', l2_monitoring_status, 'closed',
        'Stato ServiceNow importato: ' || servicenow_status, 'Import XLSX',
        COALESCE(NULLIF(updated_at, ''), ?)
      FROM tickets
      WHERE source != 'superseded'
        AND lower(trim(servicenow_status)) IN (${closedStatusValues})
        AND l2_monitoring_status != 'closed'
    `).run(backfillClosedAt);
    db.prepare(`
      UPDATE tickets
      SET servicenow_status = 'Chiuso',
        l2_monitoring_status = 'closed',
        status_since = COALESCE(NULLIF(updated_at, ''), status_since, ?),
        last_activity_at = COALESCE(NULLIF(updated_at, ''), last_activity_at, ?)
      WHERE source != 'superseded'
        AND lower(trim(servicenow_status)) IN (${closedStatusValues})
        AND l2_monitoring_status != 'closed'
    `).run(backfillClosedAt, backfillClosedAt);
  })();
}

export function openDatabase(filename = path.resolve(__dirname, "../../../../data/nova.db")): Database.Database {
  if (filename !== ":memory:") fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new Database(filename);
  db.pragma("foreign_keys = ON");
  db.pragma("journal_mode = WAL");
  migrateDatabase(db);
  return db;
}

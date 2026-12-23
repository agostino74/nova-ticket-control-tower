import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { openDatabase } from "../db/database";
import {
  getDefaultOperationalConfiguration,
  getOperationalConfiguration,
  getOperationalConfigurationHistory,
  resetOperationalConfiguration,
  saveOperationalConfiguration,
} from "./operational";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-operational-config-"));
after(() => fs.rmSync(tempDirectory, { recursive: true, force: true }));

test("operational configuration persists, validates, audits changes, and resets to defaults", () => {
  const filename = path.join(tempDirectory, "nova.db");
  let db = openDatabase(filename);
  const defaults = getDefaultOperationalConfiguration();
  const initial = getOperationalConfiguration(db);
  assert.deepEqual(initial.thresholds, defaults.thresholds);
  assert.equal(initial.sogeiTicketUrlBase, "");
  assert.deepEqual(initial.groupCardFilters, defaults.groupCardFilters);
  assert.deepEqual(initial.azureDevOps, defaults.azureDevOps);
  assert.equal(initial.updatedAt, null);
  const legacyConfig = { thresholds: defaults.thresholds };
  db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
    .run(JSON.stringify(legacyConfig));
  assert.equal(getOperationalConfiguration(db).sogeiTicketUrlBase, "");
  assert.deepEqual(getOperationalConfiguration(db).groupCardFilters, defaults.groupCardFilters);
  assert.deepEqual(getOperationalConfiguration(db).dashboardCards, defaults.dashboardCards);
  db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
    .run(JSON.stringify({
      ...legacyConfig,
      queueCards: defaults.queueCards?.map((card) => card.id === "queue-work" ? { ...card, base: "open" } : card),
    }));
  assert.deepEqual(getOperationalConfiguration(db).queueCards, defaults.queueCards);
  db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
    .run(JSON.stringify({
      ...legacyConfig,
      ticketConditions: defaults.ticketConditions.map((rule) => rule.id === "l1"
        ? { ...rule, nextAction: "Verificare il ticket con L1.", nextActionCategory: "follow_up" } : rule),
    }));
  assert.deepEqual(getOperationalConfiguration(db).nextActionRules, [{
    id: "l1", text: "Verificare il ticket con L1.", category: "follow_up", match: "all",
    rules: [{ field: "condition", value: "l1" }],
  }]);
  db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
    .run(JSON.stringify({
      ...legacyConfig,
      nextActionRules: [{
        id: "l1", text: "Controllare la consegna.", category: "release", match: "all",
        rules: [{ field: "condition", value: "l1" }],
      }],
    }));
  const [retiredCategoryAction] = getOperationalConfiguration(db).nextActionRules ?? [];
  assert.equal(retiredCategoryAction.text, "Controllare la consegna.");
  assert.equal(retiredCategoryAction.category, undefined);
  db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
    .run(JSON.stringify({
      ...legacyConfig,
      dashboardCards: defaults.dashboardCards.map(({ color: _color, ...card }) => card),
    }));
  assert.deepEqual(getOperationalConfiguration(db).dashboardCards, defaults.dashboardCards);

  const changed = {
    ...defaults,
    ticketConditions: defaults.ticketConditions?.map((rule) =>
      rule.id === "l1" ? { ...rule, nextAction: "Verificare il ticket con L1.", nextActionCategory: "follow_up" as const } : rule),
    dashboardCards: defaults.dashboardCards.map((card) => card.id === "retest" ? {
      ...card,
      color: "green" as const,
      base: "all" as const,
      rules: [
        { field: "servicenow_status" as const, operator: "equals" as const, value: "Attesa Distributore" },
        { field: "distributor" as const, operator: "equals" as const, value: "Teleconsys SPA" },
      ],
    } : card),
    sogeiTicketUrlBase: "https://sogei.example/ticket",
    azureDevOps: {
      ...defaults.azureDevOps,
      projectUrl: "https://dev.azure.com/nova/project",
    },
    groupCardFilters: {
      ...defaults.groupCardFilters,
      L2: { assignment_group: "", internal_group: "", distributor: "CAPGEMINI" },
    },
    thresholds: { ...defaults.thresholds, inactiveAfterHours: 36 },
  };
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    dashboardCards: [changed.dashboardCards[0], changed.dashboardCards[0]],
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    thresholds: { ...changed.thresholds, inactiveAfterHours: -1 },
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    thresholds: { ...changed.thresholds, inactiveAfterHours: Number.NaN },
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    sogeiTicketUrlBase: "javascript:alert(1)",
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    azureDevOps: {
      ...changed.azureDevOps,
      projectUrl: "https://evil.example/org/project",
    },
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    groupCardFilters: {
      ...changed.groupCardFilters,
      L2: { assignment_group: "x".repeat(256), internal_group: "", distributor: "" },
    },
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    groupCardFilterModes: {
      ...changed.groupCardFilterModes,
      L2: { ...changed.groupCardFilterModes.L2, distributor: "unknown" },
    },
  }), ZodError);
  assert.throws(() => saveOperationalConfiguration(db, {
    ...changed,
    groupCardFilterModes: {
      ...changed.groupCardFilterModes,
      L2: { ...changed.groupCardFilterModes.L2, distributor: "or" },
    },
    groupCardFilters: {
      ...changed.groupCardFilters,
      L2: { ...changed.groupCardFilters.L2, distributor: "" },
    },
  }), ZodError);

  saveOperationalConfiguration(db, changed);
  db.close();
  db = openDatabase(filename);
  const saved = getOperationalConfiguration(db);
  assert.equal(saved.thresholds.inactiveAfterHours, 36);
  assert.equal(saved.sogeiTicketUrlBase, "https://sogei.example/ticket");
  assert.deepEqual(saved.groupCardFilters, changed.groupCardFilters);
  assert.deepEqual(saved.dashboardCards, changed.dashboardCards);
  assert.deepEqual(saved.ticketConditions, changed.ticketConditions);
  assert.deepEqual(saved.azureDevOps, changed.azureDevOps);
  assert.ok(saved.updatedAt);

  const [event] = getOperationalConfigurationHistory(db);
  assert.deepEqual(event.previousConfiguration, defaults);
  assert.deepEqual(event.newConfiguration, changed);
  assert.equal(event.actor, "Operatore L2");

  const reset = resetOperationalConfiguration(db);
  assert.deepEqual(reset.thresholds, defaults.thresholds);
  assert.equal(reset.sogeiTicketUrlBase, "");
  assert.deepEqual(reset.groupCardFilters, defaults.groupCardFilters);
  assert.deepEqual(reset.dashboardCards, defaults.dashboardCards);
  assert.deepEqual(reset.azureDevOps, defaults.azureDevOps);
  assert.equal(getOperationalConfigurationHistory(db).length, 2);
  db.close();
});

test("operational configuration history tolerates removed demo SLA weights", () => {
  const db = openDatabase(path.join(tempDirectory, "history-legacy-sla.db"));
  try {
    const defaults = getDefaultOperationalConfiguration();
    const legacy = {
      ...defaults,
      attentionScoreWeights: { sla_at_risk: 40, sla_breached: 80 },
    };
    const old = JSON.stringify(legacy);
    db.prepare(`
      INSERT INTO configuration_events (config_key, previous_value, new_value, actor, created_at)
      VALUES ('l2_operational', ?, ?, 'test', '2026-12-23T12:00:00.000Z')
    `).run(old, old);

    const [event] = getOperationalConfigurationHistory(db);
    assert.equal("attentionScoreWeights" in event.previousConfiguration, false);
    assert.equal("attentionScoreWeights" in event.newConfiguration, false);
    assert.equal(JSON.parse(old).attentionScoreWeights.sla_breached, 80);
  } finally {
    db.close();
  }
});

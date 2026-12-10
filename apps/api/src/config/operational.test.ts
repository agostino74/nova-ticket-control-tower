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
  const legacyConfig = { thresholds: defaults.thresholds, attentionScoreWeights: defaults.attentionScoreWeights };
  db.prepare("UPDATE application_configuration SET config_json = ? WHERE config_key = 'l2_operational'")
    .run(JSON.stringify(legacyConfig));
  assert.equal(getOperationalConfiguration(db).sogeiTicketUrlBase, "");
  assert.deepEqual(getOperationalConfiguration(db).groupCardFilters, defaults.groupCardFilters);

  const changed = {
    ...defaults,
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
    attentionScoreWeights: { ...defaults.attentionScoreWeights, waiting_l3: 27 },
  };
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
    attentionScoreWeights: { ...changed.attentionScoreWeights, waiting_l3: 1001 },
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
  assert.deepEqual(saved.azureDevOps, changed.azureDevOps);
  assert.equal(saved.attentionScoreWeights.waiting_l3, 27);
  assert.ok(saved.updatedAt);

  const [event] = getOperationalConfigurationHistory(db);
  assert.deepEqual(event.previousConfiguration, defaults);
  assert.deepEqual(event.newConfiguration, changed);
  assert.equal(event.actor, "Operatore L2");

  const reset = resetOperationalConfiguration(db);
  assert.deepEqual(reset.thresholds, defaults.thresholds);
  assert.equal(reset.sogeiTicketUrlBase, "");
  assert.deepEqual(reset.groupCardFilters, defaults.groupCardFilters);
  assert.deepEqual(reset.azureDevOps, defaults.azureDevOps);
  assert.deepEqual(reset.attentionScoreWeights, defaults.attentionScoreWeights);
  assert.equal(getOperationalConfigurationHistory(db).length, 2);
  db.close();
});

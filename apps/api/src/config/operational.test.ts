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
  assert.equal(initial.updatedAt, null);

  const changed = {
    ...defaults,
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

  saveOperationalConfiguration(db, changed);
  db.close();
  db = openDatabase(filename);
  const saved = getOperationalConfiguration(db);
  assert.equal(saved.thresholds.inactiveAfterHours, 36);
  assert.equal(saved.attentionScoreWeights.waiting_l3, 27);
  assert.ok(saved.updatedAt);

  const [event] = getOperationalConfigurationHistory(db);
  assert.deepEqual(event.previousConfiguration, defaults);
  assert.deepEqual(event.newConfiguration, changed);
  assert.equal(event.actor, "Operatore L2");

  const reset = resetOperationalConfiguration(db);
  assert.deepEqual(reset.thresholds, defaults.thresholds);
  assert.deepEqual(reset.attentionScoreWeights, defaults.attentionScoreWeights);
  assert.equal(getOperationalConfigurationHistory(db).length, 2);
  db.close();
});

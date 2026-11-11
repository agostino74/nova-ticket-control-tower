import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { ZodError } from "zod";
import { loadMonitoringConfig } from "./sla";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-sla-config-"));
after(() => fs.rmSync(tempDirectory, { recursive: true, force: true }));

test("missing DEMO monitoring configuration fails explicitly at startup", () => {
  const missingFile = path.join(tempDirectory, "missing-monitoring.json");
  assert.throws(
    () => loadMonitoringConfig(missingFile),
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
});

test("invalid DEMO SLA configuration is rejected by schema validation", () => {
  const invalidFile = path.join(tempDirectory, "invalid-monitoring.json");
  fs.writeFileSync(invalidFile, JSON.stringify({
    mode: "DEMO",
    timezone: "Europe/Rome",
    inactiveAfterHours: 24,
    slaRiskThresholdPercent: 80,
    slaTargetHours: { Critical: 0, High: 8, Medium: 24, Low: 72 },
    priorityToSlaLevel: {
      "1 - Critical": "Critical",
      "2 - High": "High",
      "3 - Moderate": "Medium",
      "4 - Low": "Low",
    },
    attentionScoreWeights: {},
  }));
  assert.throws(() => loadMonitoringConfig(invalidFile), ZodError);
});

test("malformed monitoring configuration reports invalid JSON", () => {
  const malformedFile = path.join(tempDirectory, "malformed-monitoring.json");
  fs.writeFileSync(malformedFile, "{");
  assert.throws(() => loadMonitoringConfig(malformedFile), SyntaxError);
});

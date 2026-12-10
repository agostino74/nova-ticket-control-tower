import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import type { MonitoredTicket, OperationalSummary } from "@nova/shared";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";
import { MONITORING_CONFIG } from "../config/sla";
import { getDefaultOperationalConfiguration } from "../config/operational";

const DEFAULT_OPERATIONAL_CONFIG = getDefaultOperationalConfiguration();

const db = openDatabase(":memory:");
seedDatabase(db);
const server: Server = createApp(db, testOperatorEnv).listen(0);
let baseUrl = "";
let operatorCookie = "";

before(async () => {
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  operatorCookie = await loginTestOperator(baseUrl);
});

after(() => {
  server.close();
  db.close();
});

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function hoursFromNow(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function updateTicket(id: number, fields: Record<string, string | null>): void {
  const assignments = Object.keys(fields).map((field) => `${field} = @${field}`).join(", ");
  db.prepare(`UPDATE tickets SET ${assignments} WHERE id = @id`).run({ ...fields, id });
}

beforeEach(() => {
  db.prepare("DELETE FROM verifications").run();
  db.prepare(`
    UPDATE tickets SET
      l2_monitoring_status = 'l2_analysis',
      status_since = @status_since,
      last_activity_at = @now,
      updated_at = @now,
      opened_at = @opened_at,
      priority = '4 - Low',
      severity = 'S4',
      l2_assignee = 'Operatore L2',
      next_action = 'Verificare il ticket',
      next_action_owner = 'Operatore L2',
      next_check_at = @next_check_at
  `).run({
    status_since: hoursAgo(72),
    now: new Date().toISOString(),
    opened_at: hoursAgo(1),
    next_check_at: hoursFromNow(4),
  });
});

async function request<T>(path: string): Promise<{ response: Response; data: T }>;
async function request<T>(path: string, method: string, body?: unknown): Promise<{ response: Response; data: T }>;
async function request<T>(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json() as T };
}

async function getTicket(id: number): Promise<MonitoredTicket> {
  const { response, data } = await request<MonitoredTicket>(`/api/tickets/${id}`);
  assert.equal(response.status, 200);
  return data;
}

test("inactivity uses last_activity_at rather than status_since", async () => {
  updateTicket(1, {
    status_since: new Date().toISOString(),
    last_activity_at: hoursAgo(DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours + 1),
  });
  updateTicket(2, {
    status_since: hoursAgo(DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours * 3),
    last_activity_at: new Date().toISOString(),
  });

  assert.equal((await getTicket(1)).monitoring_flags.inactive_ticket, true);
  assert.equal((await getTicket(2)).monitoring_flags.inactive_ticket, false);
});

test("DEMO SLA exposes elapsed, remaining, percent, risk, and breach independently of ServiceNow status", async () => {
  const targetHours = MONITORING_CONFIG.slaTargetHours.Medium;
  updateTicket(3, {
    priority: "3 - Moderate",
    opened_at: hoursAgo(targetHours * 0.85),
    servicenow_status: "Resolved",
  });
  updateTicket(4, {
    priority: "3 - Moderate",
    opened_at: hoursAgo(targetHours + 6),
  });

  const atRisk = await getTicket(3);
  const breached = await getTicket(4);
  assert.equal(atRisk.monitoring_flags.sla_at_risk, true);
  assert.equal(atRisk.monitoring_flags.sla_breached, false);
  assert.equal(atRisk.sla_metrics.mode, "DEMO");
  assert.equal(atRisk.sla_metrics.target_hours, targetHours);
  assert.ok(atRisk.sla_metrics.elapsed_hours !== null && atRisk.sla_metrics.elapsed_hours > 0);
  assert.ok(atRisk.sla_metrics.remaining_hours !== null && atRisk.sla_metrics.remaining_hours > 0);
  assert.ok(atRisk.sla_metrics.consumed_percent !== null && atRisk.sla_metrics.consumed_percent >= 80);
  assert.equal(atRisk.servicenow_status, "Resolved");
  assert.equal(breached.monitoring_flags.sla_breached, true);
  assert.equal(breached.monitoring_flags.sla_at_risk, false);
  assert.ok(breached.sla_metrics.remaining_hours !== null && breached.sla_metrics.remaining_hours < 0);
});

test("status-based flags identify L3, L2 verification, retest today, and KO", async () => {
  updateTicket(5, { l2_monitoring_status: "escalated_l3" });
  updateTicket(6, { l2_monitoring_status: "awaiting_l2_verification" });
  updateTicket(7, { l2_monitoring_status: "retest_planned", next_check_at: hoursFromNow(1) });
  updateTicket(8, { l2_monitoring_status: "verification_ko" });

  assert.equal((await getTicket(5)).monitoring_flags.waiting_l3, true);
  assert.equal((await getTicket(6)).monitoring_flags.waiting_l2_verification, true);
  assert.equal((await getTicket(7)).monitoring_flags.retest_due_today, true);
  assert.equal((await getTicket(8)).monitoring_flags.verification_failed, true);

  updateTicket(12, { l2_monitoring_status: "l2_analysis" });
  db.prepare(`
    INSERT INTO verifications (
      ticket_id, verification_type, verified_at, environment, executor, outcome, notes, evidence, user_confirmed
    ) VALUES (12, 'Retest funzionale', ?, 'Collaudo', 'Operatore L2', 'KO', 'KO da riesaminare', NULL, 0)
  `).run(new Date().toISOString());
  assert.equal((await getTicket(12)).monitoring_flags.verification_failed, true);
});

test("multiple flags combine into a transparent score and reasons without changing official status", async () => {
  updateTicket(9, {
    l2_monitoring_status: "escalated_l3",
    last_activity_at: hoursAgo(DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours + 2),
    next_action: "Sollecitare il gruppo L3",
    next_action_owner: "Operatore L2",
    next_check_at: hoursAgo(1),
    servicenow_status: "Resolved",
  });

  const ticket = await getTicket(9);
  assert.equal(ticket.monitoring_flags.waiting_l3, true);
  assert.equal(ticket.monitoring_flags.action_overdue, true);
  assert.equal(ticket.monitoring_flags.inactive_ticket, true);
  assert.equal(ticket.operational_attention_score, 80);
  assert.deepEqual(ticket.attention_reasons, ["Azione scaduta", "Ticket inattivo", "Attesa risposta L3"]);
  const unchangedStatus = db.prepare("SELECT servicenow_status FROM tickets WHERE id = 9").get() as { servicenow_status: string };
  assert.equal(unchangedStatus.servicenow_status, "Resolved");
});

test("attention endpoint orders scored open tickets and applies all requested filters", async () => {
  updateTicket(9, {
    l2_monitoring_status: "escalated_l3",
    severity: "S2",
    l2_assignee: "L. Rinaldi",
    last_activity_at: hoursAgo(DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours + 2),
    next_check_at: hoursAgo(1),
  });
  updateTicket(3, {
    priority: "3 - Moderate",
    opened_at: hoursAgo(MONITORING_CONFIG.slaTargetHours.Medium * 0.85),
    severity: "S1",
    l2_assignee: "G. Ferri",
  });

  const { response, data } = await request<MonitoredTicket[]>("/api/tickets/attention");
  assert.equal(response.status, 200);
  assert.ok(data.length >= 2);
  assert.ok(data.every((ticket, index) =>
    index === 0 || data[index - 1].operational_attention_score >= ticket.operational_attention_score));
  assert.equal(data[0].id, 9);

  const filtered = await request<MonitoredTicket[]>(
    "/api/tickets/attention?l2_assignee=L.%20Rinaldi&l2_monitoring_status=escalated_l3&severity=S2&monitoring_flag=waiting_l3",
  );
  assert.equal(filtered.response.status, 200);
  assert.deepEqual(filtered.data.map((ticket) => ticket.id), [9]);
  const invalidFlag = await request("/api/tickets/attention?monitoring_flag=unknown_flag");
  assert.equal(invalidFlag.response.status, 400);
});

test("dashboard summary aggregates all active monitoring flags and declares DEMO thresholds", async () => {
  updateTicket(1, { last_activity_at: hoursAgo(DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours + 2) });
  updateTicket(3, {
    priority: "3 - Moderate",
    opened_at: hoursAgo(MONITORING_CONFIG.slaTargetHours.Medium * 0.85),
  });
  updateTicket(4, {
    priority: "3 - Moderate",
    opened_at: hoursAgo(MONITORING_CONFIG.slaTargetHours.Medium + 2),
  });
  updateTicket(5, { l2_monitoring_status: "escalated_l3" });
  updateTicket(6, { l2_monitoring_status: "awaiting_l2_verification" });
  updateTicket(7, { l2_monitoring_status: "retest_planned", next_check_at: hoursFromNow(1) });
  updateTicket(8, { l2_monitoring_status: "verification_ko" });
  updateTicket(9, {
    l2_monitoring_status: "escalated_l3",
    last_activity_at: hoursAgo(DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours + 1),
    next_check_at: hoursAgo(1),
  });
  updateTicket(10, { next_action: null });
  updateTicket(11, { next_action: "Attendere conferma", next_action_owner: null });

  const { response, data } = await request<OperationalSummary>("/api/dashboard/summary");
  assert.equal(response.status, 200);
  assert.equal(data.monitoring_mode, "DEMO");
  assert.equal(data.configuration.inactive_after_hours, DEFAULT_OPERATIONAL_CONFIG.thresholds.inactiveAfterHours);
  assert.equal(data.configuration.sla_risk_threshold_percent, MONITORING_CONFIG.slaRiskThresholdPercent);
  assert.equal(data.configuration.attention_score_weights.action_overdue, 40);
  assert.equal(data.action_overdue, 1);
  assert.equal(data.action_missing, 1);
  assert.equal(data.planning_incomplete, 1);
  assert.equal(data.waiting_l3, 2);
  assert.equal(data.waiting_l2_verification, 1);
  assert.equal(data.retest_due_today, 1);
  assert.equal(data.verification_failed, 1);
  assert.equal(data.inactive_ticket, 2);
  assert.equal(data.sla_demo_at_risk, 1);
  assert.equal(data.sla_demo_breached, 1);
});

test("operational configuration updates thresholds and score weights without changing DEMO SLAs", async () => {
  type ConfigurationResponse = {
    configuration: {
      thresholds: {
        inactiveAfterHours: number;
        waitingL3AfterHours: number;
        waitingL2VerificationAfterHours: number;
        nextCheckReminderHours: number;
        retestOverdueGraceHours: number;
      };
      attentionScoreWeights: Record<string, number>;
      updatedAt: string | null;
    };
    history: Array<{
      previousConfiguration: { thresholds: { inactiveAfterHours: number; waitingL3AfterHours: number } };
      newConfiguration: { thresholds: { inactiveAfterHours: number; waitingL3AfterHours: number } };
      actor: string;
    }>;
    slaDemo: { mode: "DEMO"; targetHours: Record<string, number> };
  };
  const { response: initialResponse, data: initial } =
    await request<ConfigurationResponse>("/api/configuration/operational");
  assert.equal(initialResponse.status, 200);
  assert.equal(initial.configuration.thresholds.inactiveAfterHours, 24);
  assert.equal(initial.slaDemo.mode, "DEMO");

  const draft = {
    thresholds: {
      ...initial.configuration.thresholds,
      waitingL3AfterHours: 2,
      nextCheckReminderHours: 3,
    },
    attentionScoreWeights: {
      ...initial.configuration.attentionScoreWeights,
      waiting_l3: 27,
    },
  };
  const { response: saveResponse, data: saved } = await request<ConfigurationResponse>(
    "/api/configuration/operational",
    "PUT",
    draft,
  );
  assert.equal(saveResponse.status, 200);
  assert.ok(saved.configuration.updatedAt);
  assert.equal(saved.history[0].previousConfiguration.thresholds.inactiveAfterHours, 24);
  assert.equal(saved.history[0].newConfiguration.thresholds.waitingL3AfterHours, 2);
  assert.equal(saved.history[0].actor, "Operatore L2");

  updateTicket(5, {
    l2_monitoring_status: "escalated_l3",
    status_since: hoursAgo(3),
  });
  const waitingL3 = await getTicket(5);
  assert.equal(waitingL3.monitoring_flags.waiting_l3, true);
  assert.equal(waitingL3.operational_attention_score, 27);

  const zeroWeightDraft = {
    ...draft,
    attentionScoreWeights: { ...draft.attentionScoreWeights, waiting_l3: 0 },
  };
  await request("/api/configuration/operational", "PUT", zeroWeightDraft);
  const { data: zeroWeightQueue } = await request<MonitoredTicket[]>(
    "/api/tickets/attention?monitoring_flag=waiting_l3",
  );
  assert.ok(zeroWeightQueue.some((ticket) => ticket.id === 5 && ticket.operational_attention_score === 0));

  updateTicket(7, { l2_monitoring_status: "retest_planned", next_check_at: hoursAgo(1) });
  assert.equal((await getTicket(7)).monitoring_flags.retest_overdue, true);

  const { response: invalidResponse } = await request(
    "/api/configuration/operational",
    "PUT",
    { ...draft, thresholds: { ...draft.thresholds, inactiveAfterHours: 721 } },
  );
  assert.equal(invalidResponse.status, 400);
  const { data: stillSaved } = await request<ConfigurationResponse>("/api/configuration/operational");
  assert.equal(stillSaved.configuration.thresholds.waitingL3AfterHours, 2);
  assert.equal(stillSaved.slaDemo.targetHours.Critical, MONITORING_CONFIG.slaTargetHours.Critical);

  const { response: resetResponse, data: reset } = await request<ConfigurationResponse>(
    "/api/configuration/operational/reset",
    "POST",
  );
  assert.equal(resetResponse.status, 200);
  assert.equal(reset.configuration.thresholds.waitingL3AfterHours, 24);
});

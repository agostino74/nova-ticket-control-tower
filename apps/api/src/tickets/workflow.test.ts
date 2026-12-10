import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";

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

async function request<T = Record<string, unknown>>(path: string, method: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json() as T };
}

test("ticket cannot close from a state without a documented L2 verification", async () => {
  db.prepare("UPDATE tickets SET l2_monitoring_status = 'verification_ok' WHERE id = 1").run();
  const { response } = await request("/api/tickets/1/transitions", "POST", { to_l2_monitoring_status: "closed" });
  assert.equal(response.status, 409);
  assert.match(String((await request("/api/tickets/1", "GET")).data.l2_monitoring_status), /verification_ok/);
});

test("mock ServiceNow resolution does not close L2 monitoring", async () => {
  const { data: tickets } = await request<Array<{ servicenow_status: string; l2_monitoring_status: string }>>(
    "/api/tickets?l2_monitoring_status=awaiting_l2_verification",
    "GET",
  );
  assert.ok(tickets.some((ticket) =>
    ticket.servicenow_status === "Resolved" && ticket.l2_monitoring_status === "awaiting_l2_verification"));
});

test("L3 resolution requires L2 verification; KO reopens and only documented OK permits closure", async () => {
  const created = await request("/api/tickets", "POST", {
    number: "INC-MVP-001",
    title: "Test chiusura controllata",
    description: "Ticket sintetico per il test del workflow.",
    site: "Milano",
    nova_module: "Workflow",
    function_name: "Presa in carico",
    reporter: "Tester L2",
    category: "Funzionale",
    subcategory: "Workflow",
    environment: "Collaudo",
    impact: "Medio",
    urgency: "Media",
    priority: "2 - High",
    severity: "S2",
    l2_assignee: "Tester L2",
  });
  assert.equal(created.response.status, 201);
  const ticketId = (created.data as { id: number }).id;
  assert.equal((created.data as { servicenow_status: string }).servicenow_status, "Not imported");
  assert.equal((created.data as { l2_monitoring_status: string }).l2_monitoring_status, "new");

  await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "preliminary_check" });
  await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "l2_analysis" });
  await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "escalated_l3" });
  await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "awaiting_l2_verification" });

  const beforeOfficialUpdate = await request(`/api/tickets/${ticketId}`, "GET");
  const beforeUpdateTicket = beforeOfficialUpdate.data as {
    last_activity_at: string;
    events: Array<{ event_type: string; to_l2_monitoring_status: string | null; created_at: string }>;
  };
  const transitionEvent = beforeUpdateTicket.events.find((event) =>
    event.event_type === "transition" && event.to_l2_monitoring_status === "awaiting_l2_verification");
  assert.ok(transitionEvent);
  assert.equal(transitionEvent.created_at, beforeUpdateTicket.last_activity_at);
  const oldLastActivity = "2020-01-01T00:00:00.000Z";
  db.prepare("UPDATE tickets SET last_activity_at = ? WHERE id = ?").run(oldLastActivity, ticketId);
  const resolvedByServiceNow = await request(`/api/tickets/${ticketId}`, "PATCH", { servicenow_status: "Resolved" });
  assert.equal((resolvedByServiceNow.data as { servicenow_status: string }).servicenow_status, "Resolved");
  const updatedTicket = resolvedByServiceNow.data as {
    l2_monitoring_status: string;
    status_since: string;
    last_activity_at: string;
  };
  assert.equal(updatedTicket.l2_monitoring_status, "awaiting_l2_verification");
  assert.equal(updatedTicket.status_since, (beforeOfficialUpdate.data as { status_since: string }).status_since);
  assert.notEqual(updatedTicket.last_activity_at, oldLastActivity);

  const closedTooEarly = await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "closed" });
  assert.equal(closedTooEarly.response.status, 409);

  const verification = {
    verification_type: "Retest funzionale",
    verified_at: new Date().toISOString(),
    environment: "Collaudo",
    executor: "Tester L2",
    outcome: "KO",
    notes: "Il difetto si riproduce ancora.",
    evidence: "Test case NOVA-TEST-01",
    user_confirmed: false,
  };
  const failed = await request(`/api/tickets/${ticketId}/verifications`, "POST", verification);
  assert.equal(failed.response.status, 201);
  const failedTicket = failed.data as {
    l2_monitoring_status: string;
    last_activity_at: string;
    events: Array<{ event_type: string; created_at: string }>;
  };
  assert.equal(failedTicket.l2_monitoring_status, "verification_ko");
  const verificationEvent = failedTicket.events.find((event) => event.event_type === "verification");
  assert.ok(verificationEvent);
  assert.equal(verificationEvent.created_at, failedTicket.last_activity_at);
  const koClose = await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "closed" });
  assert.equal(koClose.response.status, 409);

  await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "l2_analysis" });
  await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "awaiting_l2_verification" });
  const passed = await request(`/api/tickets/${ticketId}/verifications`, "POST", {
    ...verification,
    verified_at: new Date(Date.now() + 1000).toISOString(),
    outcome: "OK",
    notes: "Il test passa e l'evidenza è stata verificata.",
  });
  assert.equal((passed.data as { l2_monitoring_status: string }).l2_monitoring_status, "verification_ok");
  const closed = await request(`/api/tickets/${ticketId}/transitions`, "POST", { to_l2_monitoring_status: "closed" });
  assert.equal(closed.response.status, 200);
  assert.equal((closed.data as { l2_monitoring_status: string }).l2_monitoring_status, "closed");
  assert.ok((closed.data as { closed_at: string | null }).closed_at);
});

import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";
import { listTickets } from "./repository";
import type { ClosedTicketHistoryEntry } from "@nova/shared";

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

async function request<T>(path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json() as T };
}

test("history endpoint returns only closed tickets as lightweight summaries with actual event close dates", async () => {
  const { response, data } = await request<ClosedTicketHistoryEntry[]>("/api/tickets/history");
  assert.equal(response.status, 200);
  assert.ok(data.length >= 4);
  assert.ok(data.every((ticket) => ticket.l2_monitoring_status === "closed"));
  assert.ok(data.some((ticket) => ticket.number === "INC-DEMO-CLOSED-001" && ticket.closed_at));
  assert.ok(data.some((ticket) => ticket.number === "INC1004495" && ticket.closed_at === null));
  assert.ok(!data.some((ticket) => ticket.number === "INC1004821"));
  assert.ok(data.every((ticket) => !("events" in ticket) && !("verifications" in ticket)));
});

test("closed tickets stay out of active dashboard counts, attention, and overdue queues", async () => {
  const history = await request<ClosedTicketHistoryEntry[]>("/api/tickets/history");
  const dashboard = await request<{ open_l2: number; queues: Record<string, Array<{ l2_monitoring_status: string }>> }>(
    "/api/dashboard",
  );
  const summary = await request<{ open_l2: number; action_overdue: number; inactive_ticket: number }>(
    "/api/dashboard/summary",
  );
  const attention = await request<Array<{ l2_monitoring_status: string }>>("/api/tickets/attention");
  const expectedOpen = (db.prepare("SELECT COUNT(*) AS count FROM tickets WHERE l2_monitoring_status != 'closed'").get() as { count: number }).count;

  assert.equal(dashboard.data.open_l2, expectedOpen);
  assert.equal(summary.data.open_l2, expectedOpen);
  assert.ok(history.data.length > 0);
  assert.ok(attention.data.every((ticket) => ticket.l2_monitoring_status !== "closed"));
  assert.ok(Object.values(dashboard.data.queues).flat().every((ticket) => ticket.l2_monitoring_status !== "closed"));
  assert.ok(listTickets(db, {}).filter((ticket) => ticket.l2_monitoring_status !== "closed").length === expectedOpen);
});

test("closed ticket rejects edits through the API", async () => {
  const ticket = db.prepare("SELECT id, title FROM tickets WHERE number = 'INC-DEMO-CLOSED-001'")
    .get() as { id: number; title: string };
  const { response, data } = await request<{ error: string }>(`/api/tickets/${ticket.id}`, "PATCH", {
    title: "Modifica non consentita",
  });
  assert.equal(response.status, 409);
  assert.match(data.error, /chiuso e non può essere modificato/i);
  assert.equal((db.prepare("SELECT title FROM tickets WHERE id = ?").get(ticket.id) as { title: string }).title, ticket.title);
});

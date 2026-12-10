import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";
import type { NextActionStatus, Ticket, TicketEvent } from "@nova/shared";

type TicketDetail = Ticket & { events: TicketEvent[] };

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

async function request<T>(path: string, method: string, body?: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json() as T };
}

test("classifies overdue, missing, incomplete, and regular next actions", async () => {
  const past = "2020-01-01T00:00:00.000Z";
  const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  db.prepare("UPDATE tickets SET next_action = ?, next_action_owner = ?, next_check_at = ? WHERE id = ?")
    .run("Controllare il fix", "Operatore L2", past, 1);
  db.prepare("UPDATE tickets SET next_action = NULL, next_action_owner = ?, next_check_at = ? WHERE id = ?")
    .run("Operatore L2", future, 2);
  db.prepare("UPDATE tickets SET next_action = ?, next_action_owner = NULL, next_check_at = ? WHERE id = ?")
    .run("Verificare il rilascio", future, 3);
  db.prepare("UPDATE tickets SET next_action = ?, next_action_owner = ?, next_check_at = ? WHERE id = ?")
    .run("Eseguire il retest", "Operatore L2", future, 4);
  db.prepare("UPDATE tickets SET next_action = ?, next_action_owner = NULL, next_check_at = ? WHERE id = ?")
    .run("Attendere l'esito", past, 5);
  db.prepare("UPDATE tickets SET next_action = ?, next_action_owner = ?, next_check_at = NULL WHERE id = ?")
    .run("Confermare rilascio", "Operatore L2", 6);
  db.prepare("UPDATE tickets SET l2_monitoring_status = 'closed', next_action = ?, next_action_owner = ?, next_check_at = ? WHERE id = ?")
    .run("Archiviare evidenza", "Operatore L2", past, 7);

  const expected: Array<[number, NextActionStatus]> = [
    [1, "overdue"],
    [2, "missing"],
    [3, "incomplete"],
    [4, "regular"],
    [5, "overdue"],
    [6, "incomplete"],
    [7, "regular"],
  ];
  for (const [id, status] of expected) {
    const { response, data } = await request<TicketDetail>(`/api/tickets/${id}`, "GET");
    assert.equal(response.status, 200);
    assert.equal(data.next_action_status, status);
  }
});

test("action changes atomically update activity and append one event per changed field", async () => {
  const oldActivity = "2020-01-01T00:00:00.000Z";
  const oldStatusSince = "2019-12-01T00:00:00.000Z";
  const nextCheckAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  db.prepare(`
    UPDATE tickets SET next_action = ?, next_action_owner = ?, next_check_at = ?,
      last_activity_at = ?, status_since = ? WHERE id = 5
  `).run("Azione precedente", "Responsabile precedente", oldActivity, oldActivity, oldStatusSince);

  const { response, data } = await request<TicketDetail>("/api/tickets/5", "PATCH", {
    next_action: "Eseguire il retest",
    next_action_owner: "Operatore L2",
    next_check_at: nextCheckAt,
  });
  assert.equal(response.status, 200);
  assert.equal(data.next_action_status, "regular");
  assert.notEqual(data.last_activity_at, oldActivity);
  assert.equal(data.status_since, oldStatusSince);
  assert.deepEqual(
    data.events.filter((event) => ["next_action", "next_action_owner", "next_check_at"].includes(event.event_type))
      .map((event) => event.event_type),
    ["next_action", "next_action_owner", "next_check_at"],
  );
  assert.ok(data.events
    .filter((event) => ["next_action", "next_action_owner", "next_check_at"].includes(event.event_type))
    .every((event) => event.created_at === data.last_activity_at));
  assert.ok(data.events.every((event, index, events) =>
    index === 0 || Date.parse(events[index - 1].created_at) <= Date.parse(event.created_at)));
});

test("a failed event insert rolls back ticket fields and activity timestamp", async () => {
  const originalAction = "Azione da preservare";
  const originalActivity = "2020-01-01T00:00:00.000Z";
  db.prepare("UPDATE tickets SET next_action = ?, last_activity_at = ? WHERE id = ?")
    .run(originalAction, originalActivity, 6);
  const eventCount = (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = 6").get() as { count: number }).count;
  db.exec(`
    CREATE TRIGGER reject_test_action_event
    BEFORE INSERT ON ticket_events
    WHEN NEW.ticket_id = 6 AND NEW.event_type = 'next_action'
    BEGIN
      SELECT RAISE(ABORT, 'forced atomicity test failure');
    END;
  `);

  const loggedErrors: unknown[][] = [];
  const originalConsoleError = console.error;
  console.error = (...args: unknown[]) => { loggedErrors.push(args); };
  let response: Response;
  try {
    ({ response } = await request<Record<string, unknown>>(
      "/api/tickets/6",
      "PATCH",
      { next_action: "Modifica non persistibile" },
    ));
  } finally {
    console.error = originalConsoleError;
  }
  assert.equal(response.status, 500);
  assert.match(String(loggedErrors[0]?.[0]), /forced atomicity test failure/);
  const ticket = db.prepare("SELECT next_action, last_activity_at FROM tickets WHERE id = 6").get() as {
    next_action: string;
    last_activity_at: string;
  };
  assert.equal(ticket.next_action, originalAction);
  assert.equal(ticket.last_activity_at, originalActivity);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = 6").get() as { count: number }).count,
    eventCount,
  );
  db.exec("DROP TRIGGER reject_test_action_event");
});

test("ticket events cannot be updated or deleted", () => {
  const event = db.prepare("SELECT id FROM ticket_events WHERE ticket_id = 5 ORDER BY id LIMIT 1").get() as { id: number };
  assert.throws(
    () => db.prepare("UPDATE ticket_events SET description = 'rewritten' WHERE id = ?").run(event.id),
    /append-only/,
  );
  assert.throws(
    () => db.prepare("DELETE FROM ticket_events WHERE id = ?").run(event.id),
    /append-only/,
  );
});

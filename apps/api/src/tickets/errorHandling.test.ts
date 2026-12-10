import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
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

async function request(pathname: string, method = "GET", body?: unknown) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { response, data: await response.json() as Record<string, unknown> };
}

test("missing tickets return an explicit 404 without changing data", async () => {
  const { response, data } = await request("/api/tickets/999999");
  assert.equal(response.status, 404);
  assert.equal(data.error, "Ticket non trovato.");
});

test("empty or invalid ticket updates are rejected without partial writes", async () => {
  const before = db.prepare("SELECT priority, next_action FROM tickets WHERE id = 1").get() as {
    priority: string;
    next_action: string | null;
  };
  const empty = await request("/api/tickets/1", "PATCH", {});
  assert.equal(empty.response.status, 400);
  assert.equal(empty.data.error, "Nessun campo da aggiornare.");

  const invalid = await request("/api/tickets/1", "PATCH", {
    priority: "priorità non valida",
    next_action: "Non deve essere salvata",
  });
  assert.equal(invalid.response.status, 400);
  assert.equal(invalid.data.error, "Dati non validi.");
  assert.deepEqual(
    db.prepare("SELECT priority, next_action FROM tickets WHERE id = 1").get(),
    before,
  );
});

test("disallowed transitions and malformed input return clear client errors", async () => {
  const invalidTransition = await request(
    "/api/tickets/1/transitions",
    "POST",
    { to_l2_monitoring_status: "closed" },
  );
  assert.equal(invalidTransition.response.status, 409);
  assert.match(String(invalidTransition.data.error), /Transizione non consentita/);

  const emptyInput = await request("/api/tickets", "POST", {});
  assert.equal(emptyInput.response.status, 400);
  assert.equal(emptyInput.data.error, "Dati non validi.");

  const malformed = await fetch(`${baseUrl}/api/tickets`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json() as { error: string }).error, "JSON della richiesta non valido.");
});

test("ServiceNow Resolved cannot close while L2 verification is pending", async () => {
  const created = await request("/api/tickets", "POST", {
    number: "INC-M5-CLOSE-GUARD",
    title: "Test chiusura senza verifica",
    description: "Caso negativo business critical.",
    site: "Milano",
    nova_module: "Workflow",
    function_name: "Verifica",
    reporter: "Tester L2",
    category: "Funzionale",
    subcategory: "Workflow",
    environment: "Collaudo",
    impact: "Medio",
    urgency: "Media",
    priority: "2 - High",
    severity: "S2",
    l2_assignee: "Agostino Di Meglio",
  });
  assert.equal(created.response.status, 201);
  const id = Number(created.data.id);
  for (const status of ["preliminary_check", "l2_analysis", "escalated_l3", "awaiting_l2_verification"]) {
    const transition = await request(`/api/tickets/${id}/transitions`, "POST", { to_l2_monitoring_status: status });
    assert.equal(transition.response.status, 200);
  }
  const resolved = await request(`/api/tickets/${id}`, "PATCH", { servicenow_status: "Resolved" });
  assert.equal(resolved.response.status, 200);
  assert.equal(resolved.data.servicenow_status, "Resolved");
  assert.equal(resolved.data.l2_monitoring_status, "awaiting_l2_verification");

  const eventCount = (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = ?").get(id) as { count: number }).count;
  const close = await request(`/api/tickets/${id}/transitions`, "POST", { to_l2_monitoring_status: "closed" });
  assert.equal(close.response.status, 409);
  assert.match(String(close.data.error), /Transizione non consentita/);
  assert.equal(
    (db.prepare("SELECT COUNT(*) AS count FROM ticket_events WHERE ticket_id = ?").get(id) as { count: number }).count,
    eventCount,
  );
  const stillOpen = await request(`/api/tickets/${id}`);
  assert.equal(stillOpen.data.servicenow_status, "Resolved");
  assert.equal(stillOpen.data.l2_monitoring_status, "awaiting_l2_verification");
});

test("database open failure is surfaced before the API can start", () => {
  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-db-unavailable-"));
  try {
    assert.throws(
      () => openDatabase(tempDirectory),
      (error: { code?: string }) => error.code === "SQLITE_CANTOPEN_ISDIR",
    );
  } finally {
    fs.rmSync(tempDirectory, { recursive: true, force: true });
  }
});

test("a database failure returns a server error and does not masquerade as an empty result", async () => {
  const unavailableDb = openDatabase(":memory:");
  seedDatabase(unavailableDb);
  const unavailableServer = createApp(unavailableDb, testOperatorEnv).listen(0);
  await once(unavailableServer, "listening");
  unavailableDb.close();
  const address = unavailableServer.address() as AddressInfo;
  const originalConsoleError = console.error;
  console.error = () => {};
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/dashboard/summary`, {
      headers: { cookie: operatorCookie },
    });
    assert.equal(response.status, 500);
    assert.equal((await response.json() as { error: string }).error, "Errore interno del server.");
  } finally {
    console.error = originalConsoleError;
    await new Promise<void>((resolve, reject) => {
      unavailableServer.close((error) => error ? reject(error) : resolve());
    });
  }
});

import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, test } from "node:test";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";

const servers: Server[] = [];
const databases: ReturnType<typeof openDatabase>[] = [];

after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
  for (const db of databases) db.close();
});

async function startApp(env: NodeJS.ProcessEnv): Promise<{ baseUrl: string }> {
  const db = openDatabase(":memory:");
  databases.push(db);
  const server = createApp(db, env).listen(0);
  servers.push(server);
  await once(server, "listening");
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("the entire API requires an operator session while health and login remain public", async () => {
  const { baseUrl } = await startApp(testOperatorEnv);
  const statusResponse = await fetch(`${baseUrl}/api/auth/status`);
  assert.deepEqual(await statusResponse.json(), {
    required: true,
    configured: true,
    authenticated: false,
    operatorName: null,
    operatorUsername: null,
    operatorType: null,
  });
  assert.equal((await fetch(`${baseUrl}/api/health`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/tickets`)).status, 401);

  const cookie = await loginTestOperator(baseUrl);
  const authenticatedStatus = await fetch(`${baseUrl}/api/auth/status`, { headers: { cookie } });
  assert.deepEqual(await authenticatedStatus.json(), {
    required: true,
    configured: true,
    authenticated: true,
    operatorName: "Test Operatore",
    operatorUsername: testOperatorEnv.CONTROL_TOWER_USERNAME,
    operatorType: { id: "l2", label: "Operatore L2" },
  });
  const ticketsResponse = await fetch(`${baseUrl}/api/tickets`, { headers: { cookie } });
  assert.equal(ticketsResponse.status, 200);

  await fetch(`${baseUrl}/api/auth/logout`, { method: "POST", headers: { cookie } });
  assert.equal((await fetch(`${baseUrl}/api/tickets`, { headers: { cookie } })).status, 401);
});

test("protected API access fails closed when backend operator credentials are missing", async () => {
  const { baseUrl } = await startApp({});
  const status = await fetch(`${baseUrl}/api/auth/status`);
  assert.deepEqual(await status.json(), {
    required: true,
    configured: false,
    authenticated: false,
    operatorName: null,
    operatorUsername: null,
    operatorType: null,
  });
  const protectedResponse = await fetch(`${baseUrl}/api/configuration/operational`);
  assert.equal(protectedResponse.status, 503);
});

test("the local a.dimeglio profile separates the display name from the username", async () => {
  const { baseUrl } = await startApp({
    ...testOperatorEnv, CONTROL_TOWER_USERNAME: "a.dimeglio", CONTROL_TOWER_OPERATOR_NAME: undefined,
  });
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "a.dimeglio", password: testOperatorEnv.CONTROL_TOWER_PASSWORD }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    authenticated: true, operatorName: "Agostino Di Meglio", operatorUsername: "a.dimeglio",
    operatorType: { id: "l2", label: "Operatore L2" },
  });
});

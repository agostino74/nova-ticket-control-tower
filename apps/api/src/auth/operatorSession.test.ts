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
  });
  const protectedResponse = await fetch(`${baseUrl}/api/configuration/operational`);
  assert.equal(protectedResponse.status, 503);
});

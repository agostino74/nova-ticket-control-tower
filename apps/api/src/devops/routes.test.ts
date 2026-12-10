import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { after, test } from "node:test";
import { getDefaultOperationalConfiguration, saveOperationalConfiguration } from "../config/operational";
import { openDatabase } from "../db/database";
import { registerOperatorSessionRoutes } from "../auth/operatorSession";
import { registerAzureDevOpsRoutes } from "./routes";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-devops-routes-"));
after(() => fs.rmSync(tempDirectory, { recursive: true, force: true }));

test("Azure DevOps creation is reserved per ticket and duplicate requests reuse the existing link", async () => {
  const db = openDatabase(path.join(tempDirectory, "devops.db"));
  const defaults = getDefaultOperationalConfiguration();
  saveOperationalConfiguration(db, {
    ...defaults,
    azureDevOps: {
      ...defaults.azureDevOps,
      projectUrl: "https://dev.azure.com/nova/project",
    },
  });
  const inserted = db.prepare(`
    INSERT INTO tickets (
      sys_id, number, title, description, site, nova_module, function_name, reporter,
      source, opened_at, category, subcategory, environment, impact, urgency, priority, severity,
      l2_assignee, sla_due_at, l2_monitoring_status, status_since, last_activity_at, created_at, updated_at
    ) VALUES (
      'SN-SYS-1', 'RITM1234567', 'Errore su RITM', 'Descrizione', '', '', '', '',
      'servicenow', ?, '', '', '', '', '1', '2', 'S2',
      '', ?, 'new', ?, ?, ?, ?
    )
  `).run(...Array.from({ length: 6 }, () => new Date().toISOString()));
  const ticketId = Number(inserted.lastInsertRowid);

  let releaseRemoteRequest: ((response: Response) => void) | undefined;
  let remoteCalls = 0;
  const remoteRequest: typeof fetch = async () => {
    remoteCalls += 1;
    return new Promise<Response>((resolve) => { releaseRemoteRequest = resolve; });
  };
  const env = {
    AZURE_DEVOPS_PAT: "test-pat",
    CONTROL_TOWER_USERNAME: "operator",
    CONTROL_TOWER_PASSWORD: "test-password",
  };
  const app = express();
  app.use(express.json());
  registerOperatorSessionRoutes(app, env);
  registerAzureDevOpsRoutes(app, db, env, remoteRequest);
  const server = app.listen(0);

  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/api/tickets/${ticketId}/devops`;
    const unauthenticatedResponse = await fetch(url, { method: "POST" });
    assert.equal(unauthenticatedResponse.status, 401);

    const loginResponse = await fetch(`http://127.0.0.1:${address.port}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "operator", password: "test-password" }),
    });
    assert.equal(loginResponse.status, 200);
    const cookie = loginResponse.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);

    const firstRequest = fetch(url, { method: "POST", headers: { cookie } });
    while (remoteCalls === 0) await new Promise((resolve) => setTimeout(resolve, 1));

    const secondResponse = await fetch(url, { method: "POST", headers: { cookie } });
    assert.equal(secondResponse.status, 409);

    releaseRemoteRequest?.(Response.json({ id: 742 }));
    const firstResponse = await firstRequest;
    assert.equal(firstResponse.status, 201);
    assert.deepEqual(await firstResponse.json(), {
      workItemId: "742",
      url: "https://dev.azure.com/nova/project/_workitems/edit/742",
      alreadyCreated: false,
    });

    const duplicateResponse = await fetch(url, { method: "POST", headers: { cookie } });
    assert.equal(duplicateResponse.status, 200);
    assert.deepEqual(await duplicateResponse.json(), {
      workItemId: "742",
      url: "https://dev.azure.com/nova/project/_workitems/edit/742",
      alreadyCreated: true,
    });
    assert.equal(remoteCalls, 1);
    assert.equal((db.prepare("SELECT ado_id FROM tickets WHERE id = ?").get(ticketId) as { ado_id: string }).ado_id, "742");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});

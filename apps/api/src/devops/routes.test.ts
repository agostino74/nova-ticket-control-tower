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
import { recoverTcsLinks } from "./recoverTcsLinks";
import { refreshSogeiCiStates } from "./sogeiCiStates";
import { detachDevOpsWorkItem } from "./detachedWorkItems";
import { getTicket, listTickets } from "../tickets/repository";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "nova-devops-routes-"));
after(() => fs.rmSync(tempDirectory, { recursive: true, force: true }));

test("recovers a missing TCS ID from the SOGEI tag and verifies the TCS project", async () => {
  const db = openDatabase(":memory:");
  try {
    seedDatabase(db);
    const ticketId = db.prepare("SELECT id FROM tickets WHERE l2_monitoring_status = 'new' LIMIT 1").pluck().get();
    assert.ok(ticketId);
    db.prepare("UPDATE tickets SET source = 'servicenow', contracts_ci = ?, ado_id = NULL WHERE id = ?")
      .run("CI SOGEI [BUG]: 678901", ticketId);
    db.prepare(`INSERT INTO ticket_devops_links (ticket_id, target_key, status, created_at, updated_at)
      VALUES (?, 'primary', 'unknown', '2026-01-01', '2026-01-01')`).run(ticketId);
    const defaults = getDefaultOperationalConfiguration();
    const config = {
      ...defaults,
      updatedAt: null,
      azureDevOps: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/tcs/nova-tcs" },
      azureDevOpsSogei: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/sogei/nova-sogei" },
    };
    const env = { AZURE_DEVOPS_PAT: "tcs-test", AZURE_DEVOPS_SOGEI_PAT: "sogei-test" };
    let tcsProject = "other-project";
    let sogeiTags = "OTHER; TCS_12345; TCS_65432";
    let sogeiDeleted = false;
    const remote: typeof fetch = async (input, init) => {
      const target = new URL(String(input)).pathname.split("/")[1];
      const isSogei = target === "sogei";
      const id = isSogei ? 678901 : 12345;
      assert.equal(new Headers(init?.headers).get("authorization"),
        `Basic ${Buffer.from(`:${target}-test`).toString("base64")}`);
      if (isSogei && sogeiDeleted) {
        const pathname = new URL(String(input)).pathname;
        if (pathname.endsWith("/recyclebin/678901")) return Response.json({ id });
        return init?.method === "POST" ? Response.json({ value: [] }) : new Response(null, { status: 404 });
      }
      assert.deepEqual(JSON.parse(String(init?.body)).ids, [id]);
      return Response.json({ value: [{ id, fields: isSogei
        ? { "System.Tags": sogeiTags, "System.TeamProject": "nova-sogei", "System.State": "Active" }
        : { "System.State": "Resolved", "System.TeamProject": tcsProject } }] });
    };
    assert.equal(await recoverTcsLinks(db, config, env, remote), 0);
    sogeiTags = "OTHER; TCS_12345";
    assert.equal(await recoverTcsLinks(db, config, env, remote), 0);
    tcsProject = "nova-tcs";
    assert.equal(await recoverTcsLinks(db, config, env, remote), 1);
    assert.equal(await recoverTcsLinks(db, config, env, remote), 0);
    assert.deepEqual(await refreshSogeiCiStates(db, config.azureDevOpsSogei.projectUrl, env.AZURE_DEVOPS_SOGEI_PAT, remote),
      { updated: 1, failed: 0, failure: null });
    const ticket = listTickets(db, {}, Date.now(), config).find(({ id }) => id === ticketId);
    assert.equal(ticket?.ado_id, "12345");
    assert.equal(ticket.tcs_state, "Resolved");
    assert.equal(ticket.sogei_state, "Active");
    sogeiDeleted = true;
    const removed = await refreshSogeiCiStates(db, config.azureDevOpsSogei.projectUrl, env.AZURE_DEVOPS_SOGEI_PAT, remote);
    assert.equal(removed.failed, 0);
    assert.deepEqual(removed.removed, [{ ticketNumber: ticket.number, workItemId: "678901", reason: "Eliminazione confermata nel cestino Azure DevOps." }]);
    const afterRemoval = listTickets(db, {}, Date.now(), config).find(({ id }) => id === ticketId);
    assert.equal(afterRemoval?.sogei_detached_ids, "678901");
    assert.equal(afterRemoval?.contracts_ci, "CI SOGEI [BUG]: 678901");
    assert.equal(afterRemoval?.sogei_state, null);
    assert.deepEqual(await refreshSogeiCiStates(db, config.azureDevOpsSogei.projectUrl, env.AZURE_DEVOPS_SOGEI_PAT, remote),
      { updated: 0, failed: 0, failure: null });
  } finally {
    db.close();
  }
});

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
  let stateResponse = Response.json({ value: [{ id: 742, fields: { "System.State": "Resolved" } }] });
  let individualState: string | null = "Resolved";
  const remoteRequest: typeof fetch = async (input, init) => {
    if (String(input).includes("/workitemsbatch")) {
      assert.deepEqual(JSON.parse(String(init?.body)), { ids: [742], fields: ["System.State"], errorPolicy: "Omit" });
      return stateResponse;
    }
    if (new URL(String(input)).pathname.endsWith("/workitems/742") && !init?.method) {
      if (individualState) return Response.json({ id: 742, fields: { "System.State": individualState } });
      return Response.json({ typeKey: "WorkItemUnauthorizedAccessException" }, { status: 404 });
    }
    if (new URL(String(input)).pathname.endsWith("/recyclebin/742")) {
      return new Response(null, { status: 404 });
    }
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
    const syncUrl = new URL("/api/devops/tcs/states/refresh", url);
    assert.equal((await fetch(syncUrl, { method: "POST" })).status, 401);
    const synced = await fetch(syncUrl, { method: "POST", headers: { cookie } });
    assert.deepEqual(await synced.json(), { updated: 1, failed: 0, failure: null });
    const syncedTicket = getTicket(db, ticketId);
    assert.equal(syncedTicket?.tcs_state, "Resolved");
    assert.ok(syncedTicket.tcs_state_synced_at);
    assert.equal(listTickets(db, {}).find(({ id }) => id === ticketId)?.tcs_state, "Resolved");
    db.prepare("UPDATE ticket_devops_links SET work_item_state = 'Closed' WHERE ticket_id = ?").run(ticketId);
    const scopedUrl = `${url}/tcs/state/refresh`;
    const scoped = await fetch(scopedUrl, { method: "POST", headers: { cookie } });
    assert.deepEqual(await scoped.json(), { updated: 1, failed: 0, failure: null });
    assert.equal(getTicket(db, ticketId)?.tcs_state, "Resolved");
    individualState = null;
    const scopedUnavailable = await fetch(scopedUrl, { method: "POST", headers: { cookie } });
    assert.equal((await scopedUnavailable.json()).failed, 1);
    assert.equal(getTicket(db, ticketId)?.ado_id, "742");
    stateResponse = Response.json({ value: [] });
    const unavailable = await fetch(syncUrl, { method: "POST", headers: { cookie } });
    assert.deepEqual(await unavailable.json(), {
      updated: 0, failed: 0, failure: null,
      removed: [{ ticketNumber: "RITM1234567", workItemId: "742", reason: "HTTP 404: BUG non disponibile per l’account del PAT." }],
    });
    const detached = getTicket(db, ticketId);
    assert.equal(detached?.ado_id, null);
    assert.equal(detached?.tcs_state, null);
    assert.match(detached?.events.find((event) => event.event_type === "devops_link_removed")?.description ?? "", /TCS 742/);
    const retried = await fetch(syncUrl, { method: "POST", headers: { cookie } });
    assert.deepEqual(await retried.json(), { updated: 0, failed: 0, failure: null });
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});

test("paired BUGs recover a lost SOGEI response, preserve TCS tags and publish the association after linking", async () => {
  const db = openDatabase(":memory:");
  seedDatabase(db);
  const ticketId = Number(db.prepare("SELECT id FROM tickets WHERE number = 'INC1004798'").pluck().get());
  db.prepare("UPDATE tickets SET source = 'servicenow', urgency = '2' WHERE id = ?").run(ticketId);
  const defaults = getDefaultOperationalConfiguration();
  saveOperationalConfiguration(db, {
    ...defaults,
    azureDevOps: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/tcs/nova", tags: "TCS_BASE" },
    azureDevOpsSogei: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/sogei/nova", workItemType: "Sogei Bug" },
  });
  const env = { ...testOperatorEnv, AZURE_DEVOPS_PAT: "tcs-test", AZURE_DEVOPS_SOGEI_PAT: "" };
  let tcsTags = "";
  let sogeiTags = "";
  let failPatch = true;
  const calls: string[] = [];
  type Patch = { op: string; path: string; value: string | number };
  let replacementTcsId = 12345;
  const remote: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const target = url.pathname.split("/")[1];
    const method = init?.method ?? "GET";
    calls.push(`${target} ${method}`);
    assert.equal(new Headers(init?.headers).get("authorization"),
      `Basic ${Buffer.from(`:${target}-test`).toString("base64")}`);
    if (method === "POST" && url.pathname.endsWith("/workitemsbatch")) {
      const id = target === "sogei" ? 678901 : 12345;
      assert.deepEqual(JSON.parse(String(init?.body)).ids, [id]);
      return Response.json({ value: [{ id, fields: { "System.State": target === "sogei" ? "Active" : "Resolved" } }] });
    }
    if (method === "POST" && url.pathname.endsWith("/wiql")) {
      const marker = sogeiTags.split("; ").find((tag) => tag.startsWith("NOVA_"));
      assert.ok(marker && String(init?.body).includes(marker));
      return Response.json({ workItems: [{ id: 678901 }] });
    }
    if (method === "GET") {
      return target === "sogei"
        ? Response.json({ id: 678901, rev: 1, fields: { "System.Tags": sogeiTags } })
        : Response.json({ id: replacementTcsId, rev: 2, fields: { "System.Tags": `${tcsTags}; MANUALE` } });
    }
    const fields = JSON.parse(String(init?.body)) as Patch[];
    const tags = String(fields.find((field) => field.path === "/fields/System.Tags")?.value);
    if (method === "PATCH") {
      if (target === "sogei") {
        assert.ok(tags.includes("TCS_12345") && tags.includes("TCS_12346"));
        sogeiTags = tags;
        return Response.json({ id: 678901, fields: { "System.Tags": tags } });
      }
      assert.deepEqual(fields[0], { op: "test", path: "/rev", value: 2 });
      assert.ok(tags.includes("MANUALE"));
      assert.ok(tags.includes("TCS_BASE"));
      assert.ok(tags.includes("SOGEI_678901"));
      if (failPatch) {
        failPatch = false;
        return new Response(null, { status: 412 });
      }
      return Response.json({ id: replacementTcsId, fields: { "System.Tags": tags } });
    }
    if (target === "tcs") {
      tcsTags = tags;
      return Response.json({ id: replacementTcsId });
    }
    assert.ok(url.pathname.endsWith("/$Sogei%20Bug"));
    assert.ok(tags.includes("TCS_12345"));
    sogeiTags = tags;
    throw new Error("Connection interrupted after SOGEI created the item");
  };
  const app = express();
  app.use(express.json());
  registerOperatorSessionRoutes(app, env);
  registerAzureDevOpsRoutes(app, db, env, remote);
  const server = app.listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cookie = await loginTestOperator(baseUrl);
    const run = async () => {
      const response = await fetch(`${baseUrl}/api/tickets/${ticketId}/devops/pair`, { method: "POST", headers: { cookie } });
      assert.equal(response.status, 200);
      return response.json();
    };
    const missingCredential = await run();
    assert.match(missingCredential.error, /AZURE_DEVOPS_SOGEI_PAT/);
    assert.deepEqual(calls, []);
    env.AZURE_DEVOPS_SOGEI_PAT = "sogei-test";
    const partial = await run();
    assert.equal(partial.tcs.id, "12345");
    assert.equal(partial.sogei, null);
    assert.match(partial.error, /SOGEI/);
    const patchFailure = await run();
    assert.equal(patchFailure.sogei.id, "678901");
    assert.equal(patchFailure.linked, false);
    assert.match(patchFailure.error, /HTTP 412/);
    assert.equal(getTicket(db, ticketId)?.sogei_work_item_id, null);
    const linked = await run();
    assert.equal(linked.linked, true);
    assert.equal(getTicket(db, ticketId)?.sogei_work_item_id, "678901");
    assert.equal(listTickets(db, {}).find((ticket) => ticket.id === ticketId)?.sogei_work_item_id, "678901");
    assert.deepEqual(await run(), linked);
    assert.deepEqual(calls, ["tcs POST", "sogei POST", "sogei POST", "sogei GET", "tcs GET", "tcs PATCH", "tcs GET", "tcs PATCH"]);
    for (const target of ["tcs", "sogei"]) {
      const response = await fetch(`${baseUrl}/api/devops/${target}/states/refresh`, { method: "POST", headers: { cookie } });
      assert.deepEqual(await response.json(), { updated: 1, failed: 0, failure: null });
    }
    assert.equal(getTicket(db, ticketId)?.tcs_state, "Resolved");
    assert.equal(getTicket(db, ticketId)?.sogei_state, "Active");
    const originalTcs = getTicket(db, ticketId)?.tcs_work_item_url;
    assert.ok(originalTcs);
    const projectUrl = originalTcs.replace(/\/_workitems\/edit\/12345$/, "");
    assert.ok(detachDevOpsWorkItem(db, ticketId, "primary", projectUrl, "12345", { workItemUrl: originalTcs }, "HTTP 404."));
    assert.equal(getTicket(db, ticketId)?.sogei_work_item_id, "678901");
    replacementTcsId = 12346;
    calls.length = 0;
    const replacement = await run();
    assert.equal(replacement.linked, true);
    assert.equal(replacement.tcs.id, "12346");
    assert.equal(replacement.sogei.id, "678901");
    assert.deepEqual(calls, ["tcs POST", "sogei GET", "sogei PATCH", "tcs GET", "tcs PATCH"]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});

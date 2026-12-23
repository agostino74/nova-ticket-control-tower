import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { DevOpsDataCheck } from "@nova/shared";
import { registerOperatorSessionRoutes } from "../auth/operatorSession";
import { getDefaultOperationalConfiguration, saveOperationalConfiguration } from "../config/operational";
import { openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";
import { registerDevOpsDataRoutes } from "./dataRoutes";

test("DevOps data check only reads, and confirmed alignment updates both projects from ServiceNow", async () => {
  const db = openDatabase(":memory:");
  seedDatabase(db);
  const ticketId = Number(db.prepare("SELECT id FROM tickets WHERE number = 'INC1004798'").pluck().get());
  const setGroup = db.prepare("UPDATE tickets SET assignment_group = ? WHERE id = ?");
  db.prepare(`UPDATE tickets SET source = 'servicenow', priority = '3 - Moderate', urgency = '2 - Alta', impact = '2 - Alta',
    ado_id = '22', contracts_ci = '[SOGEI] 33' WHERE id = ?`)
    .run(ticketId);
  setGroup.run("NOVA MEV ADS", ticketId);
  const defaults = getDefaultOperationalConfiguration();
  saveOperationalConfiguration(db, {
    ...defaults,
    azureDevOps: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/tcs/nova" },
    azureDevOpsSogei: { ...defaults.azureDevOpsSogei, projectUrl: "https://dev.azure.com/sogei/nova" },
  });
  const severity = "Microsoft.VSTS.Common.Severity";
  const workItemType = "System.WorkItemType";
  const items = new Map([
    [22, { rev: 1, fields: { "System.TeamProject": "nova", [severity]: "4 - Low", [workItemType]: "Bug" } }],
    [33, { rev: 1, fields: { "System.TeamProject": "nova", [severity]: "3 - Medium", [workItemType]: "SOGEI Bug" } }],
  ]);
  const patched: number[] = [];
  const omitFromBatch = new Set<number>();
  const individualStatuses = new Map<number, number>();
  const recycled = new Set<number>();
  const remote: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === "POST") {
      assert.ok(url.pathname.endsWith("/workitemsbatch"));
      const { ids } = JSON.parse(String(init.body)) as { ids: number[] };
      return Response.json({ value: ids.filter((id) => !omitFromBatch.has(id)).map((id) => ({ id, ...items.get(id) })) });
    }
    const id = Number(url.pathname.split("/").at(-1));
    if (url.pathname.includes("/recyclebin/")) {
      return recycled.has(id) ? Response.json({ id }) : new Response(null, { status: 404 });
    }
    const status = individualStatuses.get(id);
    if (status) return new Response(null, { status });
    const item = items.get(id)!;
    if (init?.method === "PATCH") {
      const [testRevision, ...changes] = JSON.parse(String(init.body)) as Array<{ path: string; value: string | number }>;
      assert.deepEqual(testRevision, { op: "test", path: "/rev", value: item.rev });
      for (const { path, value } of changes) {
        assert.ok(path === `/fields/${severity}` || path === `/fields/${workItemType}`);
        item.fields[path.slice("/fields/".length) as keyof typeof item.fields] = String(value);
      }
      item.rev++;
      patched.push(id);
    }
    return Response.json({ id, ...item });
  };
  const app = express();
  app.use(express.json());
  const env = { ...testOperatorEnv, AZURE_DEVOPS_PAT: "tcs-test", AZURE_DEVOPS_SOGEI_PAT: "sogei-test" };
  registerOperatorSessionRoutes(app, env);
  registerDevOpsDataRoutes(app, db, env, remote);
  const server = app.listen(0);
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cookie = await loginTestOperator(base);
    const post = async (path: string, value?: unknown) => {
      const response = await fetch(`${base}${path}`, {
        method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(value),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const [before] = await post("/api/devops/data/check") as DevOpsDataCheck[];
    assert.equal(before.priority, "3 - Moderate");
    assert.deepEqual(patched, []);
    assert.deepEqual(before.systems.map(({ differences }) => differences), [[
      { field: "workItemType", actual: "Bug", expected: "User Story" },
      { field: "severity", actual: "4 - Low", expected: "3 - Medium" },
    ], [{ field: "workItemType", actual: "SOGEI Bug", expected: "User Story" }]]);

    setGroup.run("ASSISTENZA NOVA L2 ADS", ticketId);
    const [nonMev] = await post("/api/devops/data/check") as DevOpsDataCheck[];
    assert.deepEqual(nonMev.systems.map(({ differences }) => differences.map(({ field }) => field)), [["severity"], []]);
    setGroup.run("NOVA MEV ADS", ticketId);

    const path = `/api/tickets/${ticketId}/devops/data/align`;
    items.get(22)!.fields[severity] = "2 - High";
    const partial = await post(path, before.systems) as DevOpsDataCheck;
    assert.match(partial.systems[0].error ?? "", /cambiati dopo il controllo/);
    assert.deepEqual(patched, [33]);
    const confirmed = await post(path, [partial.systems[0]]) as DevOpsDataCheck;
    assert.deepEqual(confirmed.systems[0].differences, []);
    assert.deepEqual(patched, [33, 22]);
    assert.equal(items.get(22)?.fields[severity], "3 - Medium");
    assert.equal(items.get(22)?.fields[workItemType], "User Story");
    assert.equal(items.get(33)?.fields[workItemType], "User Story");

    db.prepare("UPDATE tickets SET urgency = '3 - Media', impact = '3 - Media', priority = '2 - High', ado_id = NULL WHERE id = ?").run(ticketId);
    setGroup.run("ASSISTENZA NOVA L2 ADS", ticketId);
    items.get(33)!.fields[severity] = "2 - High";
    const [alreadyAligned] = await post("/api/devops/data/check") as DevOpsDataCheck[];
    assert.deepEqual(alreadyAligned.systems, [{ system: "SOGEI", workItemId: 33, differences: [] }]);
    assert.deepEqual(patched, [33, 22]);

    db.prepare("UPDATE tickets SET ado_id = '22' WHERE id = ?").run(ticketId);
    omitFromBatch.add(22);
    const [recovered] = await post("/api/devops/data/check") as DevOpsDataCheck[];
    assert.deepEqual(recovered.systems[0].differences, [{ field: "severity", actual: "3 - Medium", expected: "2 - High" }]);
    individualStatuses.set(22, 404);
    const [unverified] = await post("/api/devops/data/check") as DevOpsDataCheck[];
    assert.match(unverified.systems[0].error ?? "", /HTTP 404/);
    assert.deepEqual(unverified.systems[0].differences, []);
    recycled.add(22);
    const [sogeiOnly] = await post("/api/devops/data/check") as DevOpsDataCheck[];
    assert.deepEqual(sogeiOnly.systems, [{ system: "SOGEI", workItemId: 33, differences: [] }]);
    db.prepare("UPDATE tickets SET contracts_ci = '' WHERE id = ?").run(ticketId);
    assert.deepEqual(await post("/api/devops/data/check"), []);
    assert.equal(db.prepare("SELECT ado_id FROM tickets WHERE id = ?").pluck().get(ticketId), "22");
    assert.deepEqual(patched, [33, 22]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

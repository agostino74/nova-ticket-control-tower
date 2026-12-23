import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { DevOpsPairResult, TicketDevOpsImage } from "@nova/shared";
import { registerOperatorSessionRoutes } from "../auth/operatorSession";
import { getDefaultOperationalConfiguration, saveOperationalConfiguration } from "../config/operational";
import { openDatabase } from "../db/database";
import { seedDatabase } from "../db/seed";
import { loginTestOperator, testOperatorEnv } from "../testOperatorSession";
import { registerAzureDevOpsPairRoute } from "./pairRoutes";

test("manual ticket images are attached to both BUGs and a retry skips the image already linked", async () => {
  const db = openDatabase(":memory:");
  seedDatabase(db);
  const id = Number(db.prepare("SELECT id FROM tickets WHERE number = 'INC1004798'").pluck().get());
  db.prepare("UPDATE tickets SET source = 'servicenow', urgency = '3', contracts_ci = '', ado_id = NULL WHERE id = ?").run(id);
  const defaults = getDefaultOperationalConfiguration();
  saveOperationalConfiguration(db, {
    ...defaults,
    azureDevOps: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/tcs/nova" },
    azureDevOpsSogei: { ...defaults.azureDevOpsSogei, projectUrl: "https://dev.azure.com/sogei/nova" },
  });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  const item = (id: number) => ({
    id, rev: 1, fields: {} as Record<string, unknown>, relations: [] as unknown[], creations: 0, uploads: 0,
  });
  const tcs = item(11);
  const sogei = item(22);
  let denySogeiUpload = true;
  const remote: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const isTcs = url.pathname.startsWith("/tcs/");
    const current = isTcs ? tcs : sogei;
    if (init?.method === "POST" && url.pathname.endsWith("/attachments")) {
      assert.equal(url.searchParams.get("fileName"), "schermata.png");
      assert.deepEqual(Buffer.from(init.body as Uint8Array), png);
      if (!isTcs && denySogeiUpload) {
        denySogeiUpload = false;
        return new Response(null, { status: 503 });
      }
      current.uploads++;
      return Response.json({ id: "11111111-2222-3333-4444-555555555555" });
    }
    if (init?.method === "POST" || init?.method === "PATCH") {
      if (init.method === "POST") current.creations++;
      const patch = JSON.parse(String(init.body)) as Array<{ path: string; value: unknown }>;
      for (const { path, value } of patch) {
        if (path === "/rev") assert.equal(value, current.rev);
        else if (path === "/relations/-") current.relations.push(value);
        else current.fields[path.slice("/fields/".length)] = value;
      }
      current.rev++;
    }
    return Response.json(current);
  };
  const app = express();
  app.use(express.json());
  const env = { ...testOperatorEnv, AZURE_DEVOPS_PAT: "tcs-test", AZURE_DEVOPS_SOGEI_PAT: "sogei-test" };
  registerOperatorSessionRoutes(app, env);
  registerAzureDevOpsPairRoute(app, db, env, remote);
  const server = app.listen(0);
  try {
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cookie = await loginTestOperator(base);
    const images = `${base}/api/tickets/${id}/devops/images`;
    const upload = (data: Uint8Array<ArrayBuffer>) => fetch(images, {
      method: "POST",
      headers: { cookie, "content-type": "application/octet-stream", "x-image-name": "schermata.png" },
      body: data,
    });
    assert.equal((await upload(new Uint8Array([0, 1, 2]))).status, 415);
    const [image] = await (await upload(new Uint8Array(png))).json() as TicketDevOpsImage[];
    assert.equal(image.name, "schermata.png");
    assert.deepEqual(await (await upload(new Uint8Array(png))).json(), [image]);
    const run = async () => (await fetch(`${base}/api/tickets/${id}/devops/pair`, {
      method: "POST", headers: { cookie },
    })).json() as Promise<DevOpsPairResult>;
    const partial = await run();
    assert.equal(partial.linked, false);
    assert.match(partial.error ?? "", /Immagini SOGEI.*HTTP 503/);
    assert.equal(tcs.relations.length, 1);
    assert.equal(sogei.relations.length, 0);
    assert.equal((await run()).linked, true);
    assert.deepEqual([tcs, sogei].map(({ creations, uploads, relations }) => [creations, uploads, relations.length]),
      [[1, 1, 1], [1, 1, 1]]);
    assert.deepEqual(await (await fetch(images, { headers: { cookie } })).json(), [image]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
});

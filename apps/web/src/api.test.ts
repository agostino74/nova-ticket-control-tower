import assert from "node:assert/strict";
import test from "node:test";
import { api } from "./api";

test("unavailable API reports a clear localized network error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  try {
    await assert.rejects(api("/dashboard/summary"), /API non disponibile\. Avviare il backend e riprovare/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("malformed API response is not converted into successful empty data", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("{", { status: 200 });
  try {
    await assert.rejects(api("/dashboard/summary"), /La risposta API non è valida/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

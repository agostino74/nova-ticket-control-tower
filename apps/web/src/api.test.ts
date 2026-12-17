import assert from "node:assert/strict";
import test from "node:test";
import { api } from "./api";
import { loadOperationalDashboard } from "./operationalData";
import { emptyOperationalFilters } from "./operationalQueue";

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

test("the dashboard retries a temporarily disconnected API without reloading successful data", async () => {
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const path = String(input);
    requests.push(path);
    if (path === "/api/tickets/attention" && requests.length === 1) {
      return new Response(null, { status: 500 });
    }
    return Response.json([]);
  };
  try {
    assert.deepEqual(await loadOperationalDashboard(emptyOperationalFilters()), { attentionTickets: [], allTickets: [] });
    assert.deepEqual(requests, ["/api/tickets/attention", "/api/tickets", "/api/tickets/attention"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the dashboard identifies an HTML response from an API route", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => String(input) === "/api/tickets"
    ? new Response("<html></html>", { headers: { "content-type": "text/html" } })
    : Response.json([]);
  try {
    await assert.rejects(loadOperationalDashboard(emptyOperationalFilters()), /\/api\/tickets ha restituito una pagina HTML \(HTTP 200\)/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { createServer as createViteServer, type ViteDevServer } from "vite";
import { createApp } from "../../api/src/app";
import { openDatabase } from "../../api/src/db/database";
import { seedDatabase } from "../../api/src/db/seed";
import { loginTestOperator, testOperatorEnv } from "../../api/src/testOperatorSession";
import { getDefaultOperationalConfiguration, saveOperationalConfiguration } from "../../api/src/config/operational";

let db: ReturnType<typeof openDatabase> | undefined;
let apiServer: Server | undefined;
let viteServer: ViteDevServer | undefined;
let browser: Browser | undefined;
let apiBaseUrl = "";
let webBaseUrl = "";
let browserProfile = "";
let operatorCookie = "";

function findSystemBrowser(): string | undefined {
  const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
  const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    path.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ];
  return candidates.find((candidate): candidate is string => Boolean(candidate && fs.existsSync(candidate)));
}

before(async () => {
  db = openDatabase(":memory:");
  seedDatabase(db);
  apiServer = createApp(db, testOperatorEnv).listen(0);
  await once(apiServer, "listening");
  const apiAddress = apiServer.address() as AddressInfo;
  apiBaseUrl = `http://127.0.0.1:${apiAddress.port}`;
  operatorCookie = await loginTestOperator(apiBaseUrl);

  viteServer = await createViteServer({
    configFile: path.resolve(__dirname, "../vite.config.ts"),
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: false,
      proxy: { "/api": apiBaseUrl },
    },
    logLevel: "error",
  });
  await viteServer.listen();
  const webAddress = viteServer.httpServer?.address() as AddressInfo;
  webBaseUrl = `http://127.0.0.1:${webAddress.port}`;

  const executablePath = findSystemBrowser();
  browserProfile = fs.mkdtempSync(path.join(os.tmpdir(), "nova-m5-e2e-"));
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
}, { timeout: 120_000 });

after(async () => {
  await browser?.close();
  await viteServer?.close();
  if (apiServer?.listening) {
    await new Promise<void>((resolve, reject) => {
      apiServer!.close((error) => error ? reject(error) : resolve());
    });
  }
  db?.close();
  if (browserProfile && fs.existsSync(browserProfile)) {
    fs.rmSync(browserProfile, { recursive: true, force: true });
  }
});

async function signIn(page: Page): Promise<void> {
  await page.goto(webBaseUrl, { waitUntil: "networkidle" });
  await page.getByLabel("Utente").fill(testOperatorEnv.CONTROL_TOWER_USERNAME ?? "");
  await page.getByLabel("Password").fill(testOperatorEnv.CONTROL_TOWER_PASSWORD ?? "");
  await page.getByRole("button", { name: "Accedi", exact: true }).click();
  await page.getByRole("heading", { name: "Quadro operativo" }).waitFor();
}

test("my activities separates assignment sources into collapsible sections", async () => {
  assert.ok(browser);
  const page = await browser.newPage();
  try {
    await page.route(/\/api\/tickets$/, async (route) => {
      const response = await route.fetch();
      const tickets = await response.json() as Array<Record<string, unknown>>;
      await route.fulfill({ json: tickets.slice(0, 3).map((ticket, index) => ({
        ...ticket,
        number: `TEST-CLAIM-${index}`,
        servicenow_status: "Attivo",
        l2_monitoring_status: "new",
        assignment_group: "",
        app_assigned_to: index === 0 ? testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME : "",
        servicenow_assigned_to: index === 1 ? testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME : "",
        l2_assignee: testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME,
      })) });
    });
    await signIn(page);
    await page.getByRole("button", { name: "Le mie attività", exact: true }).click();
    const app = page.getByRole("region", { name: "Assegnati dall’applicativo" });
    const serviceNow = page.getByRole("region", { name: "Assegnati da ServiceNow" });
    await app.getByText("TEST-CLAIM-0", { exact: true }).waitFor();
    const serviceNowTicket = serviceNow.getByText("TEST-CLAIM-1", { exact: true });
    await serviceNowTicket.waitFor();
    assert.equal(await page.getByText("TEST-CLAIM-2", { exact: true }).count(), 0);
    await serviceNow.locator("summary").click();
    assert.equal(await serviceNowTicket.isVisible(), false);
  } finally {
    await page.close();
  }
});

test("dashboard opens ticket details in a modal without section B actions", async () => {
  assert.ok(browser);
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, timezoneId: "Europe/Rome" });
  try {
    await signIn(page);
    await page.getByRole("heading", { name: "Quadro operativo" }).waitFor();
    await page.getByText("NOVA Control Tower", { exact: true }).waitFor();
    await page.getByText(testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME ?? "", { exact: true }).waitFor();
    await page.getByText(/Dati aggiornati alle/).waitFor();
    assert.equal(await page.locator(".workboard-metric:not(.workboard-scope-card)").count(), 4);
    assert.equal(await page.locator(".workboard-scope-card").count(), 4);
    await page.getByRole("searchbox", { name: "Cerca ticket o prossima azione" }).fill("INC1004821");
    const row = page.locator(".workboard-row").filter({ hasText: "INC1004821" });
    await row.click();
    const preview = page.locator("#workboard-ticket-preview");
    await preview.getByRole("button", { name: "Prendi in carico", exact: true }).click();
    await preview.getByText(testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME!, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Le mie attività" }).click();
    assert.equal(await row.getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "Aggiorna prossima azione" }).click();
    const ticketModal = page.getByRole("dialog");
    await ticketModal.waitFor();
    assert.equal(await page.locator('textarea[name="next_action"]').evaluate((field) => document.activeElement === field), true);
    await ticketModal.getByRole("heading", { name: "Errore nel calcolo del contributo" }).waitFor();
    const sectionB = ticketModal.locator(".content-card").filter({ hasText: "B · GESTIONE OPERATIVA" });
    assert.equal(await sectionB.locator("button").count(), 0);

    const actionField = page.locator('textarea[name="next_action"]');
    const previousAction = await actionField.inputValue();
    await actionField.fill("Eseguire retest end-to-end NOVA");
    await page.locator('input[name="next_action_owner"]').fill("Agostino Di Meglio");
    await ticketModal.getByRole("combobox", { name: "Categoria", exact: true }).selectOption("test");
    await page.getByRole("button", { name: "Salva", exact: true }).click();
    const timeline = ticketModal.locator('.timeline-card');
    assert.equal(await timeline.getAttribute('open'), null);
    await timeline.locator('summary').click();
    await timeline.getByText('Prossima azione modificata', { exact: true }).waitFor();
    await page.locator(".next-step-card").getByText("Eseguire retest end-to-end NOVA", { exact: true }).waitFor();
    await page.locator(".next-step-card").getByText("Definita dall’utente", { exact: true }).waitFor();
    await page.locator(".next-step-card").getByText("Eseguire test", { exact: true }).waitFor();
    await page.locator(".next-step-card").getByText("Agostino Di Meglio", { exact: true }).waitFor();

    const tickets = await (await page.request.get(`${apiBaseUrl}/api/tickets`)).json() as Array<{ id: number; number: string }>;
    const ticketId = tickets.find((ticket) => ticket.number === "INC1004821")?.id;
    assert.ok(ticketId);
    const detail = await (await page.request.get(`${apiBaseUrl}/api/tickets/${ticketId}`)).json() as {
      app_assigned_to: string;
      next_action: string;
      next_action_owner: string;
      events: Array<{ event_type: string }>;
    };
    assert.equal(detail.app_assigned_to, testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME);
    assert.equal(detail.next_action, "Eseguire retest end-to-end NOVA");
    assert.equal(detail.next_action_owner, "Agostino Di Meglio");
    assert.ok(detail.events.some((event) => event.event_type === "next_action"));
    await timeline.getByRole("button", { name: "Rimuovi dalla timeline: Prossima azione modificata", exact: true }).click();
    await timeline.getByText("Prossima azione modificata", { exact: true }).waitFor({ state: "detached" });
    const saveRemovals = timeline.getByRole("button", { name: "Salva rimozioni" });
    await saveRemovals.click();
    const confirmation = page.getByRole("dialog", { name: "Conferma rimozioni dalla timeline" });
    await confirmation.getByRole("button", { name: "Annulla", exact: true }).click();
    const beforeConfirm = await (await page.request.get(`${apiBaseUrl}/api/tickets/${ticketId}`)).json() as typeof detail;
    assert.equal(beforeConfirm.next_action, "Eseguire retest end-to-end NOVA");
    await saveRemovals.click();
    await confirmation.getByRole("button", { name: "Conferma rimozioni", exact: true }).click();
    await confirmation.waitFor({ state: "hidden" });
    const refreshedDetail = await (await page.request.get(`${apiBaseUrl}/api/tickets/${ticketId}`)).json() as typeof detail;
    assert.equal(refreshedDetail.next_action ?? "", previousAction);
    assert.equal(await actionField.inputValue(), previousAction);
    assert.ok(!refreshedDetail.events.some((event) => event.event_type === "next_action"));
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    const previewAction = page.locator(".workboard-preview-section").filter({ has: page.getByRole("heading", { name: "Prossima azione" }) });
    if (previousAction) await previewAction.getByText(previousAction, { exact: true }).waitFor();
    else await previewAction.getByText("Nessuna prossima azione impostata", { exact: true }).waitFor();
  } finally {
    await page.close();
  }
}, { timeout: 90_000 });

test("ticket highlights are shared by the preview, detail and quick queue", async () => {
  assert.ok(browser);
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  try {
    await signIn(page);
    const search = page.getByRole("searchbox", { name: "Cerca ticket o prossima azione" });
    await search.fill("INC1004821");
    const preview = page.locator(".workboard-preview");
    await preview.getByRole("checkbox", { name: "In evidenza" }).click();
    const highlightedRow = page.locator('.workboard-row[data-highlighted="true"]').filter({ hasText: "INC1004821" });
    await highlightedRow.waitFor();
    await page.reload();
    await page.getByRole("region", { name: "Card del quadro operativo" }).getByRole("button", { name: "In evidenza" }).click();
    await highlightedRow.waitFor();
    await preview.getByRole("button", { name: "Apri dettaglio INC1004821" }).click();
    const modal = page.getByRole("dialog");
    const flag = modal.getByRole("checkbox", { name: "In evidenza" });
    assert.equal(await flag.isChecked(), true);
    await flag.click();
    await highlightedRow.waitFor({ state: "detached" });
    await modal.getByRole("button", { name: "Chiudi dettaglio ticket" }).click();
    await page.getByRole("button", { name: "Tutti gli aperti" }).click();
    await search.fill("INC1004821");
    assert.equal(await preview.getByRole("checkbox", { name: "In evidenza" }).isChecked(), false);
  } finally {
    await page.close();
  }
}, { timeout: 60_000 });

test("queue scopes are exclusive and waiting filters combine with personal work", async () => {
  assert.ok(browser);
  const page = await browser.newPage();
  try {
    await page.route("**/api/configuration/operational", async (route) => {
      const response = await route.fetch();
      const payload = await response.json();
      payload.configuration.dashboardCards.push({
        id: "waiting-user-test", label: "Attesa Utente", base: "all", color: "auto", match: "all",
        rules: [{ field: "servicenow_status", operator: "equals", value: "Attesa Utente" }],
      });
      payload.configuration.nextActionRules = [
        { id: "test", text: "Testare il ticket attivo", category: "test", match: "all",
          rules: [{ field: "servicenow_status", operator: "equals", value: "Attivo" }] },
        { id: "wait", text: "Attendere le informazioni dell’utente", category: "wait", match: "all",
          rules: [{ field: "servicenow_status", operator: "equals", value: "Attesa Utente" }] },
      ];
      await route.fulfill({ json: payload });
    });
    await page.route(/\/api\/tickets$/, async (route) => {
      const response = await route.fetch();
      const tickets = await response.json();
      const states = ["In Progress", "Awaiting User", "Awaiting Vendor", "Attivo", "Completato"];
      await route.fulfill({ json: tickets.slice(0, states.length).map((ticket: object, index: number) => ({
        ...ticket,
        number: `TEST-SCOPE-${index}`,
        servicenow_status: states[index],
        next_action: index === 2 ? "Testare il ticket attivo" : null,
        next_action_category: index === 2 ? "test" : null,
        next_check_at: ["2026-12-17T10:00:00Z", null, "2026-12-16T10:00:00Z"][index],
        operational_attention_score: [90, 50, 20][index],
        severity: ["Low", "Medium", "High", "Low", "Low"][index],
        assignment_group: index >= 3 ? "NOVA MEV ADS" : "",
        internal_group: index === 0 ? "NOVA MEV ADS" : "",
        distributor: index === 0 ? "" : "TELECONSYS Spa",
        l2_monitoring_status: "l2_analysis",
        servicenow_status_since: "2020-01-01T10:00:00Z",
        l2_assignee: index === 2 ? "Altro operatore" : "Agostino Di Meglio",
        app_assigned_to: index === 2 ? "" : testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME,
        servicenow_assigned_to: "",
      })) });
    });
    await signIn(page);
    const row = (index: number) => page.locator(".workboard-row").filter({ hasText: `TEST-SCOPE-${index}` });
    await row(2).waitFor();
    assert.ok(await row(0).isVisible());
    const grouping = page.getByRole("combobox", { name: "Raggruppa per", exact: true });
    const severitySort = page.getByRole("button", { name: "Severity", exact: true });
    const ascendingSeveritySort = page.getByRole("button", { name: "Severity, ordine crescente", exact: true });
    const descendingSeveritySort = page.getByRole("button", { name: "Severity, ordine decrescente", exact: true });
    assert.equal(await page.getByRole("combobox", { name: "Ordina per", exact: true }).count(), 0);
    assert.equal(await grouping.inputValue(), "all");
    await grouping.selectOption("action");
    const testGroup = page.getByRole("region", { name: "Testare il ticket attivo", exact: true });
    const groupTicketNumbers = () => testGroup.locator(".workboard-ticket-number > strong").allTextContents();
    const groupSummary = testGroup.locator("summary");
    assert.equal(await testGroup.locator(".workboard-row").first().isVisible(), false);
    await groupSummary.click();
    assert.ok(await testGroup.locator(".workboard-row").first().isVisible());
    assert.deepEqual(await groupTicketNumbers(), ["TEST-SCOPE-0", "TEST-SCOPE-2"]);
    assert.equal(await page.getByRole("region", { name: "Attendere le informazioni dell’utente", exact: true }).locator(".workboard-row").count(), 1);
    await severitySort.click();
    assert.ok(await testGroup.locator(".workboard-row").first().isVisible());
    assert.deepEqual(await groupTicketNumbers(), ["TEST-SCOPE-0", "TEST-SCOPE-2"]);
    await ascendingSeveritySort.click();
    assert.deepEqual(await groupTicketNumbers(), ["TEST-SCOPE-2", "TEST-SCOPE-0"]);
    await page.getByRole("button", { name: "Ticket", exact: true }).click();
    assert.deepEqual(await groupTicketNumbers(), ["TEST-SCOPE-0", "TEST-SCOPE-2"]);
    await page.getByRole("button", { name: "Ticket, ordine crescente", exact: true }).click();
    assert.deepEqual(await groupTicketNumbers(), ["TEST-SCOPE-2", "TEST-SCOPE-0"]);
    await page.getByRole("button", { name: "Ticket, ordine decrescente", exact: true }).waitFor();
    await severitySort.click();
    assert.ok(await testGroup.locator(".workboard-row").first().isVisible());
    assert.equal(await groupSummary.locator(".operational-section-count").textContent(), "2");
    await groupSummary.press("Enter");
    assert.equal(await testGroup.locator(".workboard-row").first().isVisible(), false);
    await groupSummary.press("Enter");
    assert.ok(await testGroup.locator(".workboard-row").first().isVisible());
    await grouping.selectOption("condition");
    assert.equal(await page.locator(".workboard-row").count(), 3);
    assert.equal(await page.getByRole("region", { name: "Attesa Utente", exact: true }).count(), 0);
    assert.ok(await page.getByRole("region", { name: "Senza condizione", exact: true }).isVisible());
    const monitorGroup = page.getByRole("region", { name: "DA MONITORARE", exact: true });
    assert.equal(await monitorGroup.locator(".workboard-ticket-number > strong").textContent(), "TEST-SCOPE-2");
    assert.equal(await ascendingSeveritySort.getAttribute("aria-pressed"), "true");
    const preview = page.locator(".workboard-preview");
    await preview.waitFor();
    await monitorGroup.locator("summary").click();
    await row(2).click();
    await preview.getByRole("button", { name: "Apri dettaglio TEST-SCOPE-2" }).waitFor();
    await page.getByRole("button", { name: "Nascondi anteprima", exact: true }).click();
    assert.equal(await preview.count(), 0);
    const columnHeaders = page.locator(".workboard-columns");
    for (const label of ["Stato", "Prossima azione", "Gestione", "TAG", "ID SOGEI"]) {
      await columnHeaders.getByText(label, { exact: true }).waitFor();
    }
    assert.deepEqual(await columnHeaders.locator(":scope > *").allTextContents().then((labels) => labels.slice(4, 7)),
      ["Stato↕", "Condizione↕", "Prossima azione↕"]);
    assert.equal(await row(2).locator(".workboard-row-status").textContent(), "Attesa Distributore");
    await row(2).locator(".workboard-reopenings").getByText("2 riaperture", { exact: false }).waitFor();
    assert.equal(await row(2).locator(".workboard-row-next-action").textContent(), "Testare il ticket attivo");
    assert.equal(await row(2).locator(".workboard-row-management").textContent(), "Distributore");
    assert.equal(await row(2).locator(".workboard-row-tags").textContent(), "Non in garanzia");
    assert.equal(await row(2).locator(".workboard-row-sogei").textContent(), "180786");
    await grouping.selectOption("all");
    const ticketNumbers = () => page.locator(".workboard-row .workboard-ticket-number > strong").allTextContents();
    for (const label of ["Stato", "Prossima azione", "Gestione", "TAG", "ID SOGEI", "Data ultima modifica"]) {
      await columnHeaders.getByRole("button", { name: label, exact: true }).click();
      const ascending = columnHeaders.getByRole("button", { name: `${label}, ordine crescente`, exact: true });
      if (label === "Stato") assert.deepEqual(await ticketNumbers(), ["TEST-SCOPE-2", "TEST-SCOPE-1", "TEST-SCOPE-0"]);
      if (label === "Data ultima modifica") assert.deepEqual(await ticketNumbers(), ["TEST-SCOPE-2", "TEST-SCOPE-0", "TEST-SCOPE-1"]);
      await ascending.click();
      await columnHeaders.getByRole("button", { name: `${label}, ordine decrescente`, exact: true }).waitFor();
      if (label === "Stato") assert.deepEqual(await ticketNumbers(), ["TEST-SCOPE-0", "TEST-SCOPE-1", "TEST-SCOPE-2"]);
      if (label === "Data ultima modifica") assert.deepEqual(await ticketNumbers(), ["TEST-SCOPE-0", "TEST-SCOPE-2", "TEST-SCOPE-1"]);
    }
    await row(2).click();
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Mostra anteprima", exact: true }).click();
    assert.equal(await columnHeaders.getByText("Stato", { exact: true }).count(), 0);
    assert.equal(await columnHeaders.getByText("Prossima azione", { exact: true }).count(), 0);
    assert.equal(await columnHeaders.getByText("ID SOGEI", { exact: true }).count(), 0);
    await preview.getByRole("button", { name: "Apri dettaglio TEST-SCOPE-2" }).waitFor();
    await grouping.selectOption("all");
    assert.equal(await page.locator(".workboard-row").count(), 3);
    await page.getByRole("button", { name: "Azzera filtri", exact: true }).click();
    const waitingUserCard = page.getByRole("region", { name: "Card del quadro operativo" })
      .getByRole("button", { name: /Attesa Utente/ });
    await waitingUserCard.click();
    assert.ok(await row(1).isVisible());
    assert.equal(await row(2).count(), 0);
    await waitingUserCard.click();
    const filters = page.getByRole("button", { name: /^Filtri(?: \(\d+\))?$/ });
    await filters.click();
    assert.equal(await page.locator("#workboard-filters").getByRole("combobox", { name: "Prossima azione", exact: true }).count(), 0);
    const search = page.getByRole("searchbox", { name: "Cerca ticket o prossima azione" });
    await search.fill("informazioni dell’utente");
    assert.ok(await row(1).isVisible());
    assert.equal(await row(2).count(), 0);
    await page.getByRole("button", { name: "Attesa Utente · 1", exact: true }).waitFor();
    await page.getByRole("button", { name: "Attesa Distributore · 0", exact: true }).waitFor();
    await page.getByRole("button", { name: "Filtri (1)", exact: true }).waitFor();
    await search.fill("");
    await filters.click();
    await page.getByRole("button", { name: "Da lavorare", exact: true }).click();
    assert.equal(await page.locator(".workboard-row").count(), 1);
    assert.ok(await row(0).isVisible());
    assert.equal(await page.getByRole("button", { name: "In attesa", exact: true }).count(), 0);
    const waitingBadge = page.getByRole("button", { name: /^Attesa Distributore ·/ });
    assert.equal(await waitingBadge.isVisible(), false);
    await filters.click();
    const waitingUserBadge = page.getByRole("button", { name: /^Attesa Utente ·/ });
    await waitingUserBadge.click();
    assert.ok(await row(1).isVisible());
    assert.equal(await row(2).count(), 0);
    await waitingBadge.click();
    assert.ok(await row(2).isVisible());
    assert.equal(await row(1).count(), 0);
    assert.ok(await page.getByRole("button", { name: "Rimuovi Attesa Distributore" }).isVisible());
    await filters.click();
    assert.equal(await waitingBadge.isVisible(), false);
    assert.ok(await row(2).isVisible());
    await page.getByRole("button", { name: /Rimuovi Attesa Distributore/ }).click();
    const mine = page.getByRole("button", { name: "Le mie attività", exact: true });
    await mine.click();
    assert.equal(await mine.getAttribute("aria-pressed"), "true");
    await row(2).waitFor({ state: "hidden" });
    await row(1).waitFor();
    assert.equal(await page.locator(".workboard-row").count(), 2);
    await filters.click();
    const completedBadge = page.getByRole("checkbox", { name: "Completati", exact: true });
    await completedBadge.click();
    assert.ok(await completedBadge.isChecked());
    assert.equal(await page.locator(".service-status-completed").count(), 0);
    await severitySort.click();
    await ascendingSeveritySort.click();
    await descendingSeveritySort.waitFor();
    await grouping.selectOption("action");
    const reset = page.getByRole("button", { name: "Azzera filtri", exact: true });
    await reset.click();
    assert.equal(await completedBadge.isChecked(), false);
    assert.equal(await mine.getAttribute("aria-pressed"), "false");
    assert.equal(await severitySort.getAttribute("aria-pressed"), "false");
    assert.equal(await grouping.inputValue(), "all");
    assert.equal(await reset.count(), 0);
    await grouping.selectOption("condition");
    await reset.click();
    assert.equal(await grouping.inputValue(), "all");
    const mev = page.getByRole("checkbox", { name: "MEV", exact: true });
    assert.equal(await mev.isChecked(), false);
    await mev.check();
    assert.ok(await row(3).isVisible());
    assert.equal(await row(4).count(), 0);
    await completedBadge.check();
    assert.ok(await row(4).isVisible());
    await mev.uncheck();
    assert.equal(await row(3).count(), 0);
    assert.equal(await row(4).count(), 0);
    await mev.check();
    await reset.click();
    assert.equal(await mev.isChecked(), false);
    assert.equal(await completedBadge.isChecked(), false);
  } finally {
    await page.close();
  }
}, { timeout: 60_000 });

test("settings persist dashboard cards, condition badges, and queue filter rules", async () => {
  assert.ok(browser && db);
  const database = db;
  const configuration = getDefaultOperationalConfiguration();
  saveOperationalConfiguration(database, {
    ...configuration,
    dashboardCards: configuration.dashboardCards.map((card) =>
      card.id === "retest" ? { ...card, base: "all" } : card),
  });
  const page = await browser.newPage();
  try {
    await page.route(/\/api\/tickets$/, async (route) => {
      const response = await route.fetch();
      const tickets = await response.json();
      await route.fulfill({ json: tickets.slice(0, 3).map((ticket: object, index: number) => ({
        ...ticket,
        number: `TEST-CARD-${index}`,
        next_action: null,
        servicenow_updated_at: "2026-12-15 12:34:00",
        servicenow_status: index === 2 ? "In Progress" : "Awaiting Vendor",
        distributor: index === 1 ? "SOGEI" : "TELECONSYS Spa",
        internal_group: "",
        sogei_state: "Active",
        tcs_state: "Resolved",
        sogei_state_sync_failed: 0,
        tcs_state_sync_failed: 0,
        l2_monitoring_status: "l2_analysis",
      })) });
    });
    await signIn(page);
    await page.getByRole("button", { name: "Impostazioni" }).click();
    const settings = page.getByRole("region", { name: "Card", exact: true });
    const settingsNavigation = page.getByRole("navigation", { name: "Sezioni delle impostazioni" });
    await page.locator(".topbar-session").getByText("Operatore L2", { exact: false }).waitFor();
    await settingsNavigation.getByRole("button", { name: "Dati utente", exact: true }).click();
    const userData = page.getByRole("region", { name: "Dati utente", exact: true });
    await userData.getByText("Operatore L2", { exact: true }).waitFor();
    await userData.getByText(testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME!, { exact: true }).waitFor();
    await userData.getByText(testOperatorEnv.CONTROL_TOWER_USERNAME!, { exact: true }).waitFor();
    await settingsNavigation.getByRole("button", { name: "Card", exact: true }).click();
    const retest = settings.getByRole("group", { name: "Retest oggi", exact: true });
    await retest.getByLabel("Colore").selectOption("green");
    await retest.getByLabel("Sfondo").selectOption("blue");
    await retest.getByLabel("Dimensione").selectOption("medium");
    const work = settings.getByRole("group", { name: "Da lavorare", exact: true });
    await work.getByLabel("Sfondo").selectOption("green");
    assert.ok(await work.getByRole("checkbox", { name: "Includi MEV", exact: true }).isVisible());
    assert.ok(await work.getByRole("checkbox", { name: "Includi completati", exact: true }).isVisible());
    const allOpen = settings.getByRole("group", { name: "Tutti gli aperti", exact: true });
    await allOpen.getByLabel("Riga").selectOption("1");
    await allOpen.getByRole("button", { name: "Sposta su", exact: true }).click();
    await work.getByLabel("Dimensione").selectOption("large");
    await work.getByLabel("Riga").selectOption("3");
    await work.getByRole("button", { name: "Rimuovi criterio" }).last().click();
    await work.getByRole("combobox", { name: "Operatore", exact: true }).selectOption("equals");
    await work.getByLabel("Valore", { exact: true }).fill("Attesa Distributore");
    await work.getByLabel("Nome della card").fill("In attesa lavorazione");
    await retest.getByRole("button", { name: "Aggiungi criterio" }).click();
    await retest.getByLabel("Valore", { exact: true }).fill("Attesa Distributore");
    await retest.getByRole("button", { name: "Aggiungi criterio" }).click();
    await retest.getByLabel("Colonna").nth(1).selectOption("distributor");
    await retest.getByLabel("Valore", { exact: true }).nth(1).fill("Teleconsys SPA");
    for (const [index, column, state] of [[2, "Stato DevOps SOGEI", "Active"], [3, "Stato DevOps TCS", "Resolved"]] as const) {
      await retest.getByRole("button", { name: "Aggiungi criterio" }).click();
      await retest.getByLabel("Colonna").nth(index).selectOption({ label: column });
      await retest.getByLabel("Valore", { exact: true }).nth(index).fill(state);
    }
    await settings.getByRole("button", { name: "Aggiungi card", exact: true }).click();
    const newCard = settings.getByRole("group", { name: "Nuova card" });
    assert.equal(await newCard.getByLabel("Riga").inputValue(), "4");
    assert.ok(await newCard.getByLabel("Nome della card").evaluate((input) => input === document.activeElement));
    await newCard.getByLabel("Nome della card").fill("Tutti i distributori");
    const distributors = settings.getByRole("group", { name: "Tutti i distributori", exact: true });
    assert.ok(await distributors.getByRole("button", { name: "Sposta giù" }).isDisabled());
    assert.ok(await distributors.getByRole("button", { name: "Sposta su" }).isDisabled());
    const firstCardName = settings.getByLabel("Nome della card").first();
    const originalName = await firstCardName.inputValue();
    await firstCardName.fill("");
    const navigation = page.getByRole("navigation", { name: "Sezioni delle impostazioni" });
    await navigation.getByRole("button", { name: "Condizioni", exact: true }).click();
    assert.equal(await settings.isVisible(), false);
    const conditions = page.getByRole("region", { name: "Condizioni", exact: true });
    const monitor = conditions.getByRole("group", { name: "DA MONITORARE", exact: true });
    const serviceNowStatus = monitor.getByLabel("Stato ServiceNow", { exact: true });
    assert.equal(await serviceNowStatus.inputValue(), "Attesa Distributore");
    assert.deepEqual(await monitor.getByRole("combobox", { name: "Confronto", exact: true }).first()
      .locator("option").allTextContents(), ["Qualsiasi", "Vuoto", "Valore specifico"]);
    await monitor.getByRole("button", { name: "Aggiungi criterio", exact: true }).click();
    const newConditionColumn = monitor.getByRole("combobox", { name: "Colonna", exact: true }).last();
    const conditionColumns = await newConditionColumn.evaluate((select: HTMLSelectElement) =>
      Array.from(select.options, (option) => option.text));
    assert.ok(conditionColumns.includes("TAG"), JSON.stringify(conditionColumns));
    await monitor.getByRole("button", { name: "Rimuovi criterio", exact: true }).last().click();
    await conditions.getByRole("group", { name: "IN RILASCIO TCS", exact: true })
      .getByLabel("Testo del badge").fill("IN CONSEGNA TCS");
    const navigationLabels = await navigation.getByRole("button").allTextContents();
    assert.match(navigationLabels[1], /^Gestione/);
    assert.match(navigationLabels[2], /^Condizioni/);
    await navigation.getByRole("button", { name: "Gestione", exact: true }).click();
    const management = page.getByRole("region", { name: "Gestione", exact: true });
    await management.getByRole("button", { name: "Aggiungi gruppo", exact: true }).click();
    const newGroup = management.getByRole("group", { name: "Nuovo gruppo", exact: true });
    const managementColumns = newGroup.getByRole("combobox", { name: "Colonna", exact: true });
    assert.deepEqual(await managementColumns.locator("option").allTextContents(), ["Gruppo assegnatario", "Gruppo interno", "Distributore"]);
    await managementColumns.selectOption("distributor");
    await newGroup.getByLabel("Valore", { exact: true }).fill("SOGEI");
    await newGroup.getByRole("button", { name: "Aggiungi criterio", exact: true }).click();
    await managementColumns.last().selectOption("internal_group");
    await newGroup.getByRole("combobox", { name: "Operatore", exact: true }).last().selectOption("empty");
    assert.equal(await newGroup.getByLabel("Valore", { exact: true }).count(), 1);
    await newGroup.getByLabel("Nome del gruppo", { exact: true }).fill("Sogei");
    await navigation.getByRole("button", { name: "Prossime azioni", exact: true }).click();
    const actions = page.getByRole("region", { name: "Prossime azioni", exact: true });
    await actions.getByRole("button", { name: "Aggiungi prossima azione" }).click();
    assert.deepEqual(conditionColumns,
      (await actions.getByRole("combobox", { name: "Colonna", exact: true }).first()
        .evaluate((select: HTMLSelectElement) => Array.from(select.options, (option) => option.text)))
        .filter((label) => label !== "Condizione"));
    await actions.getByRole("combobox", { name: "Condizioni", exact: true }).selectOption({ label: "IN CONSEGNA TCS" });
    await actions.getByLabel("Prossima azione automatica").fill("Confermare la consegna con TCS.");
    const category = actions.getByRole("combobox", { name: "Categoria", exact: true });
    assert.equal(await category.locator('option[value="release"]').count(), 0);
    await category.selectOption("follow_up");
    await actions.getByRole("button", { name: "Aggiungi criterio" }).click();
    await actions.getByRole("combobox", { name: "Colonna", exact: true }).last().selectOption("card");
    await actions.getByRole("combobox", { name: "Card", exact: true }).selectOption({ label: "Retest oggi" });
    const save = page.getByRole("button", { name: "Salva configurazione" });
    await save.click();
    await settings.waitFor();
    await firstCardName.fill(originalName);
    await save.click();
    await page.getByText("Configurazione operativa salvata.").waitFor();
    await page.reload();
    const metric = page.getByRole("button", { name: /^1 Retest oggi$/ });
    await metric.waitFor();
    assert.equal(await metric.evaluate((card) => getComputedStyle(card).backgroundColor), "rgb(232, 240, 252)");
    assert.equal(await page.getByRole("button", { name: "In evidenza", exact: true })
      .getAttribute("data-background"), "yellow");
    await page.getByRole("button", { name: "Nascondi anteprima", exact: true }).click();
    const ticketRows = page.locator(".workboard-row");
    assert.equal(await ticketRows.filter({ hasText: "TEST-CARD-0" })
      .evaluate((row) => getComputedStyle(row).backgroundColor), "rgb(232, 240, 252)");
    assert.equal(await ticketRows.filter({ hasText: "TEST-CARD-1" })
      .evaluate((row) => getComputedStyle(row).backgroundColor), "rgb(231, 245, 235)");
    assert.equal(await ticketRows.filter({ hasText: "TEST-CARD-2" }).getAttribute("data-background"), null);
    await page.getByRole("button", { name: "Mostra anteprima", exact: true }).click();
    await page.getByRole("button", { name: "Filtri", exact: true }).click();
    const sogeiGroup = page.getByRole("group", { name: "Gestione", exact: true }).getByRole("button", { name: "Sogei · 1", exact: true });
    await sogeiGroup.click();
    assert.deepEqual(await page.locator(".workboard-row .workboard-identity strong").allTextContents(), ["TEST-CARD-1"]);
    await sogeiGroup.click();
    await page.getByRole("button", { name: "Filtri", exact: true }).click();
    const grouping = page.getByRole("combobox", { name: "Raggruppa per", exact: true });
    await grouping.selectOption("management");
    const sogeiSection = page.getByRole("region", { name: "Sogei", exact: true });
    await sogeiSection.locator("summary").click();
    assert.deepEqual(await sogeiSection.locator(".workboard-row .workboard-identity strong").allTextContents(), ["TEST-CARD-1"]);
    await grouping.selectOption("all");
    const firstRowLabels = await page.locator(".workboard-summary-metrics").first().locator("button > span").allTextContents();
    assert.ok(firstRowLabels.includes("Tutti gli aperti") && firstRowLabels.includes("Ticket aperti"));
    assert.ok(firstRowLabels.indexOf("Tutti gli aperti") < firstRowLabels.indexOf("Ticket aperti"));
    assert.equal(await metric.getAttribute("data-color"), "green");
    assert.equal(await metric.getAttribute("data-size"), "medium");
    assert.equal(await metric.locator("strong").evaluate((count) => getComputedStyle(count).color), "rgb(24, 118, 74)");
    assert.ok(await page.getByRole("button", { name: /^3 Tutti i distributori$/ }).isVisible());
    assert.deepEqual((await page.locator(".workboard-metric:not(.workboard-scope-card) > span").allTextContents()).slice(-2),
      ["Ticket aperti", "Tutti i distributori"]);
    await metric.click();
    assert.deepEqual(await page.locator(".workboard-row .workboard-identity strong").allTextContents(), ["TEST-CARD-0"]);
    assert.equal(await page.locator(".workboard-row .ticket-condition-badge").textContent(), "IN CONSEGNA TCS");
    await page.locator(".workboard-columns").getByText("Data apertura", { exact: true }).waitFor();
    await page.locator(".workboard-columns").getByText("Data ultima modifica", { exact: true }).waitFor();
    assert.match(await page.locator(".workboard-row .workboard-updated-at").textContent() ?? "", /15\/12\/26/);
    await page.locator(".workboard-preview").getByText("Confermare la consegna con TCS.", { exact: true }).waitFor();
    await page.locator(".workboard-preview").getByText("Sollecitare", { exact: true }).waitFor();
    const serviceNow = page.locator(".workboard-preview").getByRole("region", { name: "ServiceNow", exact: true });
    assert.deepEqual(await serviceNow.locator("dt").allTextContents(),
      ["Stato", "Gruppo Assegnatario", "Gruppo Interno", "Distributore", "Assegnato a", "Contratti CI", "TAG"]);
    assert.equal(await serviceNow.locator("dd").nth(2).textContent(), "--");
    assert.equal(await serviceNow.locator("dt").filter({ hasText: /^Distributore$/ })
      .locator("xpath=following-sibling::dd").textContent(), "TELECONSYS Spa");
    await metric.click();
    const workCard = page.getByRole("button", { name: "In attesa lavorazione", exact: true });
    assert.equal(await workCard.getAttribute("data-size"), "large");
    const lastRow = page.getByRole("region", { name: "Card del quadro operativo" }).locator(".workboard-summary-metrics").last();
    assert.equal(await lastRow.getByRole("button", { name: /^3 Tutti i distributori$/ }).count(), 1);
    await workCard.click();
    assert.deepEqual((await page.locator(".workboard-row .workboard-identity strong").allTextContents()).sort(), ["TEST-CARD-0", "TEST-CARD-1"]);
  } finally {
    await page.close();
    saveOperationalConfiguration(database, getDefaultOperationalConfiguration());
  }
}, { timeout: 60_000 });

test("configuration reset requires confirmation", async () => {
  assert.ok(browser && db);
  const database = db;
  const defaults = getDefaultOperationalConfiguration();
  const page = await browser.newPage();
  try {
    saveOperationalConfiguration(database, { ...defaults, serviceSla: { ...defaults.serviceSla, profile: "standard" } });
    await signIn(page);
    await page.getByRole("button", { name: "Impostazioni", exact: true }).click();
    const reset = page.getByRole("button", { name: "Ripristina valori predefiniti", exact: true });
    const dialog = page.getByRole("dialog", { name: "Ripristinare i valori predefiniti?" });
    await reset.click();
    await dialog.getByRole("button", { name: "Annulla", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Monitoraggio", exact: true }).click();
    assert.equal(await page.getByLabel("Livello di prestazione").inputValue(), "standard");
    await reset.click();
    await dialog.getByRole("button", { name: "Conferma ripristino", exact: true }).click();
    await page.getByText("Valori predefiniti ripristinati.", { exact: true }).waitFor();
    assert.equal(await page.getByLabel("Livello di prestazione").inputValue(), "unconfirmed");
  } finally {
    await page.close();
    saveOperationalConfiguration(database, defaults);
  }
});

test("dashboard and ticket detail fit supported desktop and tablet viewports", async () => {
  assert.ok(browser);
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  try {
    await signIn(page);
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.getByRole("heading", { name: "Quadro operativo" }).waitFor();
      assert.ok(await page.getByRole("searchbox").isVisible());
      await page.getByRole("button", { name: "Filtri", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "Azzera filtri" }).count(), 0);
      await page.getByRole("button", { name: "Filtri", exact: true }).click();
      assert.ok(await page.getByRole("button", { name: "Severity", exact: true }).isVisible());
      const grouping = await page.getByRole("combobox", { name: "Raggruppa per", exact: true }).boundingBox();
      const previewToggle = await page.getByRole("button", { name: "Nascondi anteprima", exact: true }).boundingBox();
      assert.ok(grouping && previewToggle);
      assert.ok(Math.abs(grouping.height - previewToggle.height) < 1);
      const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(documentWidth <= viewport.width, `unexpected dashboard overflow at ${viewport.width}px`);
      assert.equal(
        await page.locator(".topbar").evaluate((header) => header.getBoundingClientRect().width),
        viewport.width,
      );
      const queue = await page.locator(".workboard-queue").boundingBox();
      const preview = await page.locator(".workboard-preview").boundingBox();
      assert.ok(queue && preview);
      if (viewport.width > 850) {
        assert.ok(preview.x >= queue.x + queue.width);
        assert.ok(Math.abs(queue.height - preview.height) < 1);
      } else {
        assert.ok(preview.y + preview.height <= queue.y);
      }
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    const scrollLayout = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>(".main-area")!;
      const queue = document.querySelector<HTMLElement>(".workboard-table")!;
      const header = document.querySelector<HTMLElement>(".topbar")!;
      const sidebar = document.querySelector<HTMLElement>(".sidebar")!;
      const headerTop = header.getBoundingClientRect().top;
      const sidebarTop = sidebar.getBoundingClientRect().top;
      queue.scrollTop = 120;
      return {
        canScrollQueue: queue.scrollHeight > queue.clientHeight,
        mainOverflowY: getComputedStyle(main).overflowY,
        bodyOverflowY: getComputedStyle(document.body).overflowY,
        queueScrollTop: queue.scrollTop,
        headerTop,
        headerTopAfter: header.getBoundingClientRect().top,
        sidebarTop,
        sidebarTopAfter: sidebar.getBoundingClientRect().top,
        headerHeight: header.getBoundingClientRect().height,
        windowScrollY: window.scrollY,
      };
    });
    assert.ok(scrollLayout.canScrollQueue);
    assert.equal(scrollLayout.mainOverflowY, "auto");
    assert.equal(scrollLayout.bodyOverflowY, "hidden");
    assert.equal(scrollLayout.queueScrollTop, 120);
    assert.equal(scrollLayout.headerTop, scrollLayout.headerTopAfter);
    assert.equal(scrollLayout.headerTop, 0);
    assert.equal(scrollLayout.sidebarTop, scrollLayout.sidebarTopAfter);
    assert.equal(scrollLayout.sidebarTop, scrollLayout.headerHeight);
    assert.equal(scrollLayout.windowScrollY, 0);
    await page.locator(".main-area").evaluate((main) => { main.scrollTop = 0; });
    await page.getByRole("button", { name: "Consultazione" }).click();
    await page.getByRole("heading", { name: "Dashboard di consultazione" }).waitFor();
    assert.equal(await page.locator(".consultation-chart").count(), 5);
    const consultationGroups = page.getByRole("group", { name: "Gruppi assegnatari" });
    const groupBadge = consultationGroups.getByRole("button", { name: / · \d+$/ }).first();
    await groupBadge.click();
    assert.equal(await groupBadge.getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "Azzera filtri", exact: true }).click();
    assert.equal(await groupBadge.getAttribute("aria-pressed"), "false");
    await page.setViewportSize({ width: 768, height: 1024 });
    assert.ok(await page.locator(".main-area").evaluate((main) => main.scrollWidth <= main.clientWidth));
    await page.getByRole("button", { name: "Ticket NOVA" }).click();
    await page.getByRole("heading", { name: "Ticket NOVA" }).waitFor();
    const ticketTableHeaders = await page.locator("thead th").allTextContents();
    assert.ok(ticketTableHeaders.includes("Condizione"));
    assert.ok(!ticketTableHeaders.includes("Monitoraggio L2"));
    assert.equal(await page.locator(".breadcrumbs").count(), 0);
    const createTicket = page.getByRole("button", { name: "Inserisci ticket", exact: true });
    await createTicket.click();
    await page.getByRole("heading", { name: "Nuovo ticket locale" }).waitFor();
    await createTicket.click();
    await page.getByRole("heading", { name: "Nuovo ticket locale" }).waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 768, height: 1024 });
    const ticketTable = page.getByRole("region", { name: "Tabella ticket NOVA" });
    assert.ok(await ticketTable.evaluate((table) => table.scrollWidth > table.clientWidth));
    assert.ok(await page.locator(".main-area").evaluate((main) => main.scrollWidth <= main.clientWidth));
    await page.getByRole("button", { name: "Importazioni ServiceNow", exact: true }).click();
    await page.getByRole("heading", { name: "Importazioni ServiceNow" }).waitFor();
    await page.getByRole("heading", { name: "Timeline modifiche" }).waitFor();
    await page.getByRole("button", { name: "Aggiorna da file XLSX" }).waitFor();
    const snapshotTable = page.getByRole("region", { name: "Snapshot ServiceNow" });
    assert.equal(await snapshotTable.isVisible(), false);
    await page.getByText("Dati acquisiti", { exact: true }).click();
    await snapshotTable.waitFor();
    assert.ok(await page.locator(".main-area").evaluate((main) => main.scrollWidth <= main.clientWidth));
    await page.getByRole("button", { name: "Quadro operativo" }).click();
    await page.locator(".workboard-row").filter({ hasText: "INC1004836" }).click();
    await page.getByRole("button", { name: "Apri dettaglio INC1004836" }).click();
    await page.getByRole("heading", { name: "Monitoraggio" }).waitFor();
    await page.getByRole("heading", { name: "Cosa succede adesso?" }).waitFor();

    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      const layout = await page.evaluate(() => {
        const main = document.querySelector(".detail-main")!.getBoundingClientRect();
        const aside = document.querySelector(".detail-aside")!;
        return {
          documentWidth: document.documentElement.scrollWidth,
          mainBottom: main.bottom,
          asideTop: aside.getBoundingClientRect().top,
          asidePosition: getComputedStyle(aside).position,
        };
      });
      assert.ok(layout.documentWidth <= viewport.width, `unexpected detail overflow at ${viewport.width}px`);
      if (viewport.width > 1100) {
        assert.equal(layout.asidePosition, "sticky");
      } else {
        assert.equal(layout.asidePosition, "static");
        assert.ok(layout.asideTop >= layout.mainBottom, "tablet right rail should follow the main column");
      }
    }
    await page.setViewportSize({ width: 1366, height: 600 });
    assert.equal(await page.locator(".detail-aside").evaluate((element) => getComputedStyle(element).position), "static");
    await page.getByRole("button", { name: "Chiudi dettaglio ticket" }).click();

    await page.getByRole("button", { name: "Flusso operativo", exact: true }).click();
    await page.getByRole("heading", { name: "Team L2 — Verifica in validazione" }).waitFor();
    assert.equal(await page.locator(".workflow-phase").count(), 9);
    await page.getByRole("heading", { name: "10 · KO in validazione" }).waitFor();
    await page.setViewportSize({ width: 768, height: 1024 });
    assert.ok(await page.locator(".main-area").evaluate((main) => main.scrollWidth <= main.clientWidth));

    await page.getByRole("button", { name: "Impostazioni" }).click();
    await page.getByRole("heading", { name: "Configurazione Control Tower" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Impostazioni" }).getAttribute("aria-current"), "page");
    const settingsNav = page.getByRole("navigation", { name: "Sezioni delle impostazioni" });
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      if (viewport.width === 768) {
        for (const section of ["Condizioni", "Gestione", "Monitoraggio", "Integrazioni", "Cronologia"]) {
          const item = settingsNav.getByRole("button", { name: section, exact: true });
          await item.click();
          assert.equal(await item.getAttribute("aria-current"), "true");
          assert.ok(await page.locator(".main-area").evaluate((main) => main.scrollWidth <= main.clientWidth));
        }
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    }
  } finally {
    await page.close();
  }
}, { timeout: 60_000 });

test("closed history supports diagnosis, read-only detail, full timeline, and supported viewports", async () => {
  assert.ok(browser);
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  try {
    await page.route("**/api/tickets/history", async (route) => {
      const response = await route.fetch();
      const tickets = await response.json() as Array<{ number: string }>;
      await route.fulfill({ json: tickets.map((ticket) =>
        ticket.number === "INC-DEMO-CLOSED-003" ? { ...ticket, reopenings: 2 } : ticket) });
    });
    await signIn(page);
    await page.getByRole("button", { name: "Storico", exact: true }).click();
    await page.getByRole("heading", { name: "Storico ticket chiusi" }).waitFor();
    await page.getByRole("button", { name: "Data chiusura", exact: true }).click();
    await page.getByRole("button", { name: "Data chiusura, ordine crescente" }).click();
    await page.getByRole("button", { name: "Data chiusura, ordine decrescente" }).waitFor();
    await page.getByRole("searchbox", { name: "Ricerca testuale" }).fill("Liquidazione timeout");
    assert.equal(await page.locator(".workboard-table-with-closure .workboard-row").count(), 1);
    await page.getByRole("button", { name: "Ultimi 7 giorni" }).click();
    assert.equal(await page.locator(".workboard-table-with-closure .workboard-row").count(), 1);
    await page.getByRole("button", { name: "Tutti", exact: true }).click();
    await page.getByRole("searchbox", { name: "Ricerca testuale" }).fill("nessuna corrispondenza");
    assert.equal(await page.locator(".workboard-table-with-closure .workboard-row").count(), 0);
    await page.getByText("Nessun ticket corrisponde ai filtri selezionati.").waitFor();
    await page.getByRole("button", { name: "Azzera filtri" }).click();
    assert.ok(await page.locator(".workboard-table-with-closure .workboard-row").count() > 0);
    await page.getByRole("searchbox", { name: "Ricerca testuale" }).fill("");
    await page.getByRole("button", { name: "Intervallo personalizzato" }).click();
    await page.getByLabel("Chiuso dal").fill("2000-01-01");
    const closedRow = page.getByRole("button", { name: "Apri dettaglio INC-DEMO-CLOSED-003" });
    await closedRow.getByText("2 riaperture", { exact: false }).waitFor();
    await closedRow.click();
    await page.locator(".closed-ticket-banner").getByText("TICKET CHIUSO", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "Monitoraggio finale" }).waitFor();

    assert.equal(await page.locator('.verification-entry').count(), 0);
    await page.locator('.timeline-card > summary').click();
    assert.equal(await page.locator('.timeline-dot.verify').count(), 4);
    assert.equal(await page.locator(".timeline-item").count(), 15);
    assert.equal(await page.locator(".detail-main .timeline-item").count(), 15);
    assert.equal(await page.getByRole("button", { name: "Registra KO" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Registra OK" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Salva", exact: true }).count(), 0);
    assert.equal(await page.locator(".detail-main input, .detail-main textarea").count(), 0);

    await page.getByRole("button", { name: "Torna allo storico ticket chiusi" }).click();
    await page.getByRole("button", { name: "Azzera filtri" }).click();
    assert.equal(await page.getByLabel("Chiuso dal").isVisible(), false);
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      assert.ok(await page.locator(".workboard-table-with-closure .workboard-row").count() > 0);
      const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(documentWidth <= viewport.width, `unexpected history overflow at ${viewport.width}px`);
    }
  } finally {
    await page.close();
  }
}, { timeout: 60_000 });

test("L3 resolution remains separate from L2 verification and cannot close without OK", async () => {
  assert.ok(browser);
  const tickets = await (await fetch(`${apiBaseUrl}/api/tickets`, {
    headers: { cookie: operatorCookie },
  })).json() as Array<{ id: number; number: string }>;
  const l3Ticket = tickets.find((ticket) => ticket.number === "INC1004798");
  assert.ok(l3Ticket);

  const serviceNowResolved = await fetch(`${apiBaseUrl}/api/tickets/${l3Ticket.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: JSON.stringify({ servicenow_status: "Resolved" }),
  });
  assert.equal(serviceNowResolved.status, 200);
  const l2Verification = await fetch(`${apiBaseUrl}/api/tickets/${l3Ticket.id}/transitions`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: operatorCookie },
    body: JSON.stringify({ to_l2_monitoring_status: "awaiting_l2_verification" }),
  });
  assert.equal(l2Verification.status, 200);

  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, timezoneId: "Europe/Rome" });
  try {
    await signIn(page);
    await page.locator(".workboard-row").filter({ hasText: "INC1004798" }).click();
    await page.getByRole("button", { name: "Apri dettaglio INC1004798" }).click();
    await page.locator(".state-comparison").getByText("Resolved", { exact: true }).waitFor();
    await page.locator(".state-comparison").getByText("In attesa verifica L2", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /Chiuso/ }).count(), 0);

    const closeAttempt = await page.request.post(`${apiBaseUrl}/api/tickets/${l3Ticket.id}/transitions`, {
      data: { to_l2_monitoring_status: "closed" },
    });
    assert.equal(closeAttempt.status(), 409);
    assert.match((await closeAttempt.json()).error, /Transizione non consentita/);
    const unchanged = await (await page.request.get(`${apiBaseUrl}/api/tickets/${l3Ticket.id}`)).json() as {
      servicenow_status: string;
      l2_monitoring_status: string;
      verifications: Array<{ outcome: string }>;
    };
    assert.equal(unchanged.servicenow_status, "Resolved");
    assert.equal(unchanged.l2_monitoring_status, "awaiting_l2_verification");
    assert.equal(unchanged.verifications.length, 0);
  } finally {
    await page.close();
  }
}, { timeout: 60_000 });

test("the DevOps result stays open and closing a linked result updates the ticket preview", async () => {
  assert.ok(browser && db);
  const database = db;
  const defaults = getDefaultOperationalConfiguration();
  const ticketId = Number(database.prepare("SELECT id FROM tickets WHERE number = 'INC1004821'").pluck().get());
  database.prepare("UPDATE tickets SET source = 'servicenow' WHERE id = ?").run(ticketId);
  saveOperationalConfiguration(database, {
    ...defaults,
    azureDevOps: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/tcs/nova" },
    azureDevOpsSogei: { ...defaults.azureDevOps, projectUrl: "https://dev.azure.com/sogei/nova" },
  });
  const tcs = { id: "12345", url: "https://dev.azure.com/tcs/nova/_workitems/edit/12345" };
  const sogei = { id: "678901", url: "https://dev.azure.com/sogei/nova/_workitems/edit/678901" };
  let requests = 0;
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  try {
    await page.route("**/api/tickets/*/devops/pair", async (route) => {
      requests++;
      if (requests === 1) {
        await route.fulfill({ json: { linked: false, tcs, sogei: null, error: "SOGEI: errore temporaneo" } });
        return;
      }
      const now = new Date().toISOString();
      database.prepare("UPDATE tickets SET ado_id = ? WHERE id = ?").run(tcs.id, ticketId);
      const insertLink = database.prepare(`
        INSERT INTO ticket_devops_links (ticket_id, target_key, status, work_item_id, work_item_url, created_at, updated_at,
          linked_at, work_item_state, state_synced_at, state_sync_project_url)
        VALUES (?, ?, 'created', ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insertLink.run(ticketId, "primary", tcs.id, tcs.url, now, now, now, "Resolved", now, "https://dev.azure.com/tcs/nova");
      insertLink.run(ticketId, "sogei", sogei.id, sogei.url, now, now, now, "Active", now, "https://dev.azure.com/sogei/nova");
      await route.fulfill({ json: { linked: true, tcs, sogei } });
    });
    await signIn(page);
    await page.locator(".workboard-row").filter({ hasText: "INC1004821" }).click();
    await page.getByRole("button", { name: "Apri dettaglio INC1004821" }).click();
    const compactDetail = page.getByRole("dialog").filter({ has: page.getByRole("heading", { name: "Riepilogo", exact: true }) });
    await compactDetail.waitFor();
    assert.equal(await compactDetail.getByRole("heading", { name: "Monitoraggio", exact: true }).count(), 0);
    const savePlanning = compactDetail.getByRole("button", { name: "Salva", exact: true });
    assert.equal(await savePlanning.isVisible(), false);
    await compactDetail.getByText("Gestione operativa", { exact: true }).click();
    await savePlanning.waitFor();
    const headerCoversScrollport = await compactDetail.locator(".ticket-modal-content").evaluate((content) => {
      const previousScroll = content.scrollTop;
      content.scrollTop = content.scrollHeight;
      const header = content.querySelector(".compact-ticket-header")!;
      const bounds = header.getBoundingClientRect();
      const scrollport = content.getBoundingClientRect();
      const coversScrollport = content.scrollTop > 0
        && Math.abs(bounds.top - scrollport.top) < 1
        && Math.abs(bounds.left - scrollport.left) < 1
        && Math.abs(bounds.width - content.clientWidth) < 1;
      content.scrollTop = previousScroll;
      return coversScrollport;
    });
    assert.ok(headerCoversScrollport);
    await compactDetail.getByText("Gestione operativa", { exact: true }).click();
    const images = compactDetail.getByLabel("Aggiungi immagini da ServiceNow");
    await images.setInputFiles({
      name: "schermata.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64"),
    });
    await compactDetail.getByText("schermata.png", { exact: false }).first().waitFor();
    await page.getByRole("button", { name: "Crea BUG su TCS e SOGEI" }).click();
    const failed = page.getByRole("dialog", { name: "Operazione Azure DevOps incompleta" });
    await failed.getByText("SOGEI: errore temporaneo").waitFor();
    await failed.getByRole("link", { name: "BUG 12345" }).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await failed.isVisible());
    await failed.getByRole("button", { name: "Chiudi", exact: true }).click();
    await page.getByRole("button", { name: "Completa collegamento TCS e SOGEI" }).click();
    const success = page.getByRole("dialog", { name: "BUG TCS e SOGEI collegati" });
    await success.getByRole("link", { name: "BUG 12345" }).waitFor();
    await success.getByRole("link", { name: "BUG 678901" }).waitFor();
    const preview = page.locator(".workboard-preview");
    assert.equal(await preview.getByRole("link", { name: `SOGEI · ${sogei.id}` }).count(), 0);
    await success.getByRole("button", { name: "Chiudi", exact: true }).click();
    await page.keyboard.press("Escape");
    const reference = preview.getByRole("link", { name: `SOGEI · ${sogei.id}` });
    await reference.waitFor();
    assert.equal(await reference.getAttribute("href"), sogei.url);
    await preview.getByText("- Stato: Active", { exact: true }).waitFor();
    const bugs = await preview.locator(".workboard-bug").allTextContents();
    assert.match(bugs[0], /^SOGEI: 678901.*Stato: Active/);
    assert.match(bugs[1], /^TCS: 12345.*Stato: Resolved/);
    await page.route("**/api/devops/*/states/refresh", async (route) => {
      const failed = route.request().url().includes("/tcs/") ? 3 : 0;
      await route.fulfill({ json: { updated: 0, failed, failure: null, removed: failed ? [] : [{
        ticketNumber: "RITM0428872", workItemId: "24191", reason: "Eliminazione confermata nel cestino Azure DevOps.",
      }], issues: failed ? [{
        ticketNumber: "RITM0428457", workItemId: "24181", reason: "HTTP 404: il BUG non è disponibile.",
      }] : [] } });
    });
    await page.getByRole("button", { name: "Aggiorna stati DevOps" }).click();
    const syncDialog = page.getByRole("dialog", { name: "Aggiornamento stati DevOps" });
    await syncDialog.getByText(/TCS: 3 stati non verificati/).waitFor();
    await syncDialog.getByText("RITM0428457 · TCS 24181").waitFor();
    await syncDialog.getByText("HTTP 404: il BUG non è disponibile.").waitFor();
    await syncDialog.getByRole("region", { name: "Collegamenti rimossi" }).getByText("RITM0428872 · SOGEI 24191").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await syncDialog.isVisible());
    await syncDialog.getByRole("button", { name: "Chiudi", exact: true }).click();
    assert.equal(await page.getByText(/TCS: 3 stati non verificati/).count(), 0);
    assert.ok(await page.locator(".workboard-row").filter({ hasText: "INC1004821" }).isVisible());
    assert.equal(requests, 2);
  } finally {
    await page.close();
  }
});

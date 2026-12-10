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

function localDateTimeInRome(timestamp: number): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(timestamp)).replace(" ", "T");
}

async function signIn(page: Page): Promise<void> {
  await page.goto(webBaseUrl, { waitUntil: "networkidle" });
  await page.getByLabel("Utente").fill(testOperatorEnv.CONTROL_TOWER_USERNAME ?? "");
  await page.getByLabel("Password").fill(testOperatorEnv.CONTROL_TOWER_PASSWORD ?? "");
  await page.getByRole("button", { name: "Accedi", exact: true }).click();
  await page.getByRole("heading", { name: "Quadro operativo" }).waitFor();
}

test("dashboard opens ticket details in a modal without section B actions", async () => {
  assert.ok(browser);
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, timezoneId: "Europe/Rome" });
  try {
    await signIn(page);
    await page.getByRole("heading", { name: "Quadro operativo" }).waitFor();
    await page.getByText("NOVA Ticket Control Tower", { exact: true }).waitFor();
    await page.getByText("Gestione Applicativa", { exact: true }).waitFor();
    await page.getByText(testOperatorEnv.CONTROL_TOWER_OPERATOR_NAME ?? "", { exact: true }).waitFor();
    const headerLogo = page.getByRole("img", { name: "Avvocatura dello Stato" });
    assert.equal(await headerLogo.count(), 1);
    assert.ok(await headerLogo.evaluate((image) => (image as HTMLImageElement).naturalWidth > 0));
    assert.equal(await page.locator(".topbar .brand-mark").count(), 1);
    assert.equal(await page.locator(".topbar-logo").count(), 1);
    assert.equal(await page.locator(".sidebar .brand-mark").count(), 0);
    assert.equal(await page.locator(".sidebar > *").count(), 1);
    assert.equal(await page.locator(".side-nav .nav-item").count(), 4);
    assert.equal(await page.locator(".topbar-page-link").count(), 2);
    assert.equal(await page.locator(".topbar .demo-label").count(), 0);
    assert.equal(await page.locator(".breadcrumbs").count(), 0);
    assert.equal(await page.getByText("Indicatori di presidio", { exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Tutta la coda" }).getAttribute("aria-pressed"), "true");
    const ticketGridColumns = await page.locator(".operational-ticket .ticket-card-main").first().evaluate((element) =>
      getComputedStyle(element).gridTemplateColumns.split(/\s+/).length,
    );
    assert.equal(ticketGridColumns, 2);
    await page.getByLabel("Solo le mie attività").check();
    await page.getByRole("button", { name: "Tutta la coda" }).click();

    const ticketCard = page.locator(".operational-ticket").filter({ hasText: "INC1004821" });
    await ticketCard.getByRole("button", { name: "Apri dettaglio INC1004821" }).click();
    const ticketModal = page.getByRole("dialog");
    await ticketModal.waitFor();
    await ticketModal.getByRole("heading", { name: "Errore nel calcolo del contributo" }).waitFor();
    const sectionB = ticketModal.locator(".content-card").filter({ hasText: "B · GESTIONE OPERATIVA L2" });
    assert.equal(await sectionB.locator("button").count(), 0);

    await page.locator('textarea[name="next_action"]').fill("Eseguire retest end-to-end NOVA");
    await page.locator('input[name="next_action_owner"]').fill("Agostino Di Meglio");
    await page.locator('input[name="next_check_at"]').fill(localDateTimeInRome(Date.now() + 60 * 60 * 1000));
    await page.getByRole("button", { name: "Salva pianificazione" }).click();
    await page.getByText("Prossima azione modificata", { exact: true }).waitFor();
    await page.locator(".next-step-card").getByText("Eseguire retest end-to-end NOVA", { exact: true }).waitFor();
    await page.locator(".next-step-card").getByText("Agostino Di Meglio", { exact: true }).waitFor();

    const tickets = await (await page.request.get(`${apiBaseUrl}/api/tickets`)).json() as Array<{ id: number; number: string }>;
    const ticketId = tickets.find((ticket) => ticket.number === "INC1004821")?.id;
    assert.ok(ticketId);
    const detail = await (await page.request.get(`${apiBaseUrl}/api/tickets/${ticketId}`)).json() as {
      next_action: string;
      next_action_owner: string;
      events: Array<{ event_type: string }>;
    };
    assert.equal(detail.next_action, "Eseguire retest end-to-end NOVA");
    assert.equal(detail.next_action_owner, "Agostino Di Meglio");
    assert.ok(detail.events.some((event) => event.event_type === "next_action"));
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
}, { timeout: 90_000 });

test("dashboard and ticket detail fit supported desktop and tablet viewports", async () => {
  assert.ok(browser);
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  try {
    await signIn(page);
    const headerLogo = page.getByRole("img", { name: "Avvocatura dello Stato" });
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      await page.getByRole("heading", { name: "Quadro operativo" }).waitFor();
      assert.equal(await page.locator(".operational-filters").count(), 0);
      assert.equal(await page.getByLabel("Ricerca libera").count(), 0);
      assert.equal(await page.locator(".dashboard-actions").getByLabel("Solo le mie attività").count(), 1);
      assert.equal(await page.getByRole("button", { name: "Azzera filtri" }).count(), 1);
      const actions = await page.locator(".dashboard-actions button").allTextContents();
      assert.ok(actions.findIndex((text) => text.includes("Azzera filtri"))
        < actions.findIndex((text) => text.includes("Aggiorna dati")));
      const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(documentWidth <= viewport.width, `unexpected dashboard overflow at ${viewport.width}px`);
      assert.equal(
        await page.locator(".topbar").evaluate((header) => header.getBoundingClientRect().width),
        viewport.width,
      );
      const logoCenter = await headerLogo.evaluate((image) => {
        const bounds = image.getBoundingClientRect();
        return bounds.left + bounds.width / 2;
      });
      assert.ok(Math.abs(logoCenter - viewport.width / 2) <= 1, `header logo is not centered at ${viewport.width}px`);
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    const scrollLayout = await page.evaluate(() => {
      const main = document.querySelector<HTMLElement>(".main-area")!;
      const header = document.querySelector<HTMLElement>(".topbar")!;
      const sidebar = document.querySelector<HTMLElement>(".sidebar")!;
      const headerTop = header.getBoundingClientRect().top;
      const sidebarTop = sidebar.getBoundingClientRect().top;
      main.scrollTop = 120;
      return {
        canScrollMain: main.scrollHeight > main.clientHeight,
        mainOverflowY: getComputedStyle(main).overflowY,
        bodyOverflowY: getComputedStyle(document.body).overflowY,
        mainScrollTop: main.scrollTop,
        headerTop,
        headerTopAfter: header.getBoundingClientRect().top,
        sidebarTop,
        sidebarTopAfter: sidebar.getBoundingClientRect().top,
        headerHeight: header.getBoundingClientRect().height,
        windowScrollY: window.scrollY,
      };
    });
    assert.ok(scrollLayout.canScrollMain);
    assert.equal(scrollLayout.mainOverflowY, "auto");
    assert.equal(scrollLayout.bodyOverflowY, "hidden");
    assert.equal(scrollLayout.mainScrollTop, 120);
    assert.equal(scrollLayout.headerTop, scrollLayout.headerTopAfter);
    assert.equal(scrollLayout.headerTop, 0);
    assert.equal(scrollLayout.sidebarTop, scrollLayout.sidebarTopAfter);
    assert.equal(scrollLayout.sidebarTop, scrollLayout.headerHeight);
    assert.equal(scrollLayout.windowScrollY, 0);
    await page.locator(".main-area").evaluate((main) => { main.scrollTop = 0; });
    await page.getByRole("button", { name: "Consultazione" }).click();
    await page.getByRole("heading", { name: "Dashboard di consultazione" }).waitFor();
    assert.equal(await page.locator(".consultation-chart").count(), 5);
    await page.getByRole("button", { name: "Control Tower" }).click();
    await page.getByRole("button", { name: /Apri elenco ticket/ }).click();
    await page.getByRole("heading", { name: "Ticket NOVA" }).waitFor();
    const ticketTableHeaders = await page.locator("thead th").allTextContents();
    assert.ok(ticketTableHeaders.includes("Condizione"));
    assert.ok(!ticketTableHeaders.includes("Monitoraggio L2"));
    assert.equal(await page.locator(".breadcrumbs").count(), 0);
    await page.getByRole("button", { name: "Control Tower" }).click();
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.getByRole("button", { name: "Tutta la coda" }).click();
    const ticketCard = page.locator(".operational-ticket").filter({ hasText: "INC1004836" });
    await ticketCard.getByRole("button", { name: "Apri dettaglio INC1004836" }).click();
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

    await page.getByRole("button", { name: "Configurazione" }).click();
    await page.getByRole("heading", { name: "Configurazione Control Tower" }).waitFor();
    assert.equal(await page.locator(".topbar-page-link[aria-label='Configurazione']").getAttribute("aria-current"), "page");
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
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
    await signIn(page);
    await page.getByRole("button", { name: "Storico ticket" }).click();
    await page.getByRole("heading", { name: "Storico ticket chiusi" }).waitFor();
    await page.getByRole("searchbox", { name: "Ricerca testuale" }).fill("Liquidazione timeout");
    assert.equal(await page.locator(".history-ticket-card").count(), 1);
    await page.getByRole("button", { name: "Ultimi 7 giorni" }).click();
    assert.equal(await page.locator(".history-ticket-card").count(), 1);
    await page.getByRole("button", { name: "Tutti", exact: true }).click();
    await page.getByRole("searchbox", { name: "Ricerca testuale" }).fill("nessuna corrispondenza");
    assert.equal(await page.locator(".history-ticket-card").count(), 0);
    await page.getByText("Nessun ticket corrisponde ai filtri selezionati.").waitFor();
    await page.getByRole("button", { name: "Azzera filtri" }).click();
    assert.ok(await page.locator(".history-ticket-card").count() > 0);
    await page.getByRole("searchbox", { name: "Ricerca testuale" }).fill("");
    await page.getByLabel("Modulo NOVA").selectOption("Liquidazione");
    const multiCheck = page.locator(".history-ticket-card").filter({ hasText: "INC-DEMO-CLOSED-003" });
    await multiCheck.getByRole("button", { name: "Apri dettaglio INC-DEMO-CLOSED-003" }).click();
    await page.locator(".closed-ticket-banner").getByText("TICKET CHIUSO", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "Monitoraggio finale" }).waitFor();

    const verificationEntries = page.locator(".verification-entry");
    assert.equal(await verificationEntries.count(), 4);
    assert.deepEqual(await verificationEntries.locator(".outcome").allTextContents(), ["KO", "KO", "KO", "OK"]);
    assert.equal(await page.locator(".timeline-item").count(), 15);
    assert.equal(await page.locator(".detail-main .timeline-item").count(), 15);
    assert.equal(await page.getByRole("button", { name: "Registra KO" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Registra OK" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Salva pianificazione" }).count(), 0);
    assert.equal(await page.locator(".detail-main input, .detail-main textarea").count(), 0);

    await page.getByRole("button", { name: "Torna allo storico ticket chiusi" }).click();
    await page.getByLabel("Modulo NOVA").selectOption("");
    for (const viewport of [
      { width: 1920, height: 1080 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
    ]) {
      await page.setViewportSize(viewport);
      assert.ok(await page.locator(".history-ticket-card").count() > 0);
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
    await page.getByLabel("Solo le mie attività").check();
    const ticketCard = page.locator(".operational-ticket").filter({ hasText: "INC1004798" });
    await ticketCard.getByRole("button", { name: "Apri dettaglio INC1004798" }).click();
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

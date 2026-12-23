import { randomUUID } from "node:crypto";
import type { Express } from "express";
import type Database from "better-sqlite3";
import { extractSogeiId, type AzureDevOpsConfiguration, type DevOpsPairResult, type Ticket } from "@nova/shared";
import { requireApplicationSession } from "../auth/operatorSession";
import { getOperationalConfiguration } from "../config/operational";
import { getTicket } from "../tickets/repository";
import {
  alignAzureDevOpsWorkItem, attachAzureDevOpsImages, AzureDevOpsError, browserWorkItemUrl, createAzureDevOpsWorkItem, getAzureDevOpsSeverity, projectKey,
  readAzureDevOpsFields, recoverAzureDevOpsWorkItem,
} from "./azureDevOps";
import { isDevOpsWorkItemDetached } from "./detachedWorkItems";
import { readTicketDevOpsImages, registerDevOpsImageRoutes } from "./imageRoutes";
import { matchesProject } from "./recoverTcsLinks";

type TargetKey = "primary" | "sogei";
type WorkItem = NonNullable<DevOpsPairResult["tcs"]>;
interface LinkRow {
  status: "creating" | "created" | "failed" | "unknown";
  work_item_id: string | null;
  work_item_url: string | null;
  project_url: string | null;
  correlation_tag: string | null;
  linked_at: string | null;
  relink_required: number;
  updated_at: string;
}

function readLink(db: Database.Database, ticketId: number, target: TargetKey) {
  return db.prepare("SELECT * FROM ticket_devops_links WHERE ticket_id = ? AND target_key = ?")
    .get(ticketId, target) as LinkRow | undefined;
}

function itemFromLink(link: LinkRow | undefined): WorkItem | null {
  return link?.status === "created" && link.work_item_id && link.work_item_url
    ? { id: link.work_item_id, url: link.work_item_url }
    : null;
}

async function ensureWorkItem(
  db: Database.Database,
  ticket: Ticket,
  target: TargetKey,
  config: AzureDevOpsConfiguration,
  token: string,
  fetchRemote: typeof fetch,
  extraTags: string[] = [],
): Promise<WorkItem> {
  const reserve = db.transaction(() => {
    const current = readLink(db, ticket.id, target);
    if (current?.project_url && projectKey(current.project_url) !== projectKey(config.projectUrl)) {
      throw new AzureDevOpsError("Il progetto configurato è diverso da quello del tentativo precedente. Verifica le Impostazioni.");
    }
    const item = itemFromLink(current);
    if (item) {
      if (item.url !== browserWorkItemUrl(config.projectUrl, item.id)
        && projectKey(item.url.replace(/\/_workitems\/edit\/\d+$/, "")) !== projectKey(config.projectUrl)) {
        throw new AzureDevOpsError("Il work item registrato appartiene a un altro progetto.");
      }
      return { item };
    }
    if (target === "primary" && ticket.ado_id && !current) {
      throw new AzureDevOpsError(`L'ID TCS ${ticket.ado_id} è stato inserito manualmente. Verifica il collegamento prima di creare la coppia.`);
    }
    if (current?.status === "creating" && Date.now() - Date.parse(current.updated_at) < 120_000) {
      throw new AzureDevOpsError("Creazione in corso. Riprova tra poco.");
    }
    if (current?.status === "unknown" || current?.status === "creating") {
      if (!current.correlation_tag) throw new AzureDevOpsError("Un tentativo precedente ha esito incerto. Verifica manualmente Azure DevOps.");
      return { tag: current.correlation_tag, recover: true };
    }

    const tag = current?.correlation_tag ?? `NOVA_${randomUUID()}`;
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO ticket_devops_links
        (ticket_id, target_key, status, project_url, correlation_tag, created_at, updated_at)
      VALUES (?, ?, 'creating', ?, ?, ?, ?)
      ON CONFLICT(ticket_id, target_key) DO UPDATE SET status = 'creating', error_message = NULL,
        project_url = excluded.project_url, correlation_tag = excluded.correlation_tag, updated_at = excluded.updated_at
    `).run(ticket.id, target, config.projectUrl, tag, now, now);
    return { tag, recover: false };
  });
  const reservation = reserve.immediate();
  if ("item" in reservation && reservation.item) return reservation.item;
  const { tag, recover } = reservation;
  if (!tag) throw new AzureDevOpsError("Prenotazione del work item incompleta.");

  try {
    const result = recover
      ? await recoverAzureDevOpsWorkItem(config, token, fetchRemote, tag)
      : await createAzureDevOpsWorkItem(ticket, config, token, fetchRemote, [...extraTags, tag], tag);
    if (!result) throw new AzureDevOpsError("Esito della creazione incerto. Verifica Azure DevOps prima di un nuovo invio.", true);
    const item = { id: String(result.id), url: result.url };
    db.transaction(() => {
      db.prepare(`
        UPDATE ticket_devops_links SET status = 'created', work_item_id = ?, work_item_url = ?,
          error_message = NULL, updated_at = ?
        WHERE ticket_id = ? AND target_key = ? AND status IN ('creating', 'unknown')
      `).run(item.id, item.url, new Date().toISOString(), ticket.id, target);
      if (target === "primary") db.prepare("UPDATE tickets SET ado_id = ? WHERE id = ?").run(item.id, ticket.id);
    })();
    return item;
  } catch (error) {
    const status = recover || !(error instanceof AzureDevOpsError) || error.outcomeUnknown ? "unknown" : "failed";
    const message = error instanceof AzureDevOpsError
      ? error.message
      : "Impossibile confermare la creazione. Verifica Azure DevOps e riprova il collegamento.";
    db.prepare(`
      UPDATE ticket_devops_links SET status = ?, error_message = ?, updated_at = ?
      WHERE ticket_id = ? AND target_key = ? AND status IN ('creating', 'unknown')
    `).run(status, message, new Date().toISOString(), ticket.id, target);
    throw new AzureDevOpsError(message, status === "unknown");
  }
}

export function registerAzureDevOpsPairRoute(
  app: Express, db: Database.Database, env: NodeJS.ProcessEnv, request: typeof fetch,
): void {
  const pending = new Set<number>();
  registerDevOpsImageRoutes(app, db, env, pending);
  app.post("/api/tickets/:id/devops/pair", requireApplicationSession(env), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: "ID ticket non valido." });
    const state = (): DevOpsPairResult => {
      const sogei = readLink(db, id, "sogei");
      const tcsItem = itemFromLink(readLink(db, id, "primary"));
      return { linked: Boolean(tcsItem && sogei?.linked_at && !sogei.relink_required), tcs: tcsItem, sogei: itemFromLink(sogei) };
    };

    let stage = "";
    let locked = false;
    try {
      const ticket = getTicket(db, id);
      if (!ticket) return res.status(404).json({ error: "Ticket non trovato." });
      if (ticket.source !== "servicenow" || ticket.l2_monitoring_status === "closed") {
        return res.status(400).json({ error: "L'operazione è disponibile sui ticket operativi ServiceNow." });
      }
      const current = state();
      if (current.linked) return res.json(current);
      if (pending.has(id)) return res.json({ ...current, error: "Operazione già in corso per questo ticket." });
      const { azureDevOps: tcs, azureDevOpsSogei: sogei } = getOperationalConfiguration(db);
      if (!tcs.projectUrl || !sogei?.projectUrl) throw new AzureDevOpsError("Configura entrambi i progetti Azure DevOps nelle Impostazioni.");
      if (projectKey(tcs.projectUrl) === projectKey(sogei.projectUrl)) {
        throw new AzureDevOpsError("Indica due progetti distinti per TCS e SOGEI.");
      }
      const tcsToken = env.AZURE_DEVOPS_PAT?.trim();
      const sogeiToken = env.AZURE_DEVOPS_SOGEI_PAT?.trim();
      if (!tcsToken || !sogeiToken) {
        const missing = [!tcsToken && "AZURE_DEVOPS_PAT", !sogeiToken && "AZURE_DEVOPS_SOGEI_PAT"].filter(Boolean);
        throw new AzureDevOpsError(`Configura nel backend: ${missing.join(", ")}.`);
      }
      pending.add(id);
      locked = true;
      const tcsSeverity = getAzureDevOpsSeverity(ticket, tcs);
      const sogeiSeverity = getAzureDevOpsSeverity(ticket, sogei);
      const sogeiCiId = Number(extractSogeiId(ticket.contracts_ci));
      const currentSogei = readLink(db, id, "sogei");
      if ((!currentSogei || (currentSogei.status === "failed" && !currentSogei.work_item_id))
        && Number.isSafeInteger(sogeiCiId) && sogeiCiId > 0
        && !isDevOpsWorkItemDetached(db, id, "sogei", sogei.projectUrl, sogeiCiId)) {
        stage = "SOGEI";
        const fields = await readAzureDevOpsFields(sogei.projectUrl, [sogeiCiId], ["System.TeamProject"], sogeiToken, request);
        if (!matchesProject(fields.get(sogeiCiId), sogei.projectUrl)) {
          throw new AzureDevOpsError("Il BUG SOGEI in Contratti CI non è verificabile nel progetto configurato. Verifica il riferimento prima di completare il collegamento.");
        }
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO ticket_devops_links (ticket_id, target_key, status, work_item_id, work_item_url,
            project_url, created_at, updated_at, relink_required)
          VALUES (?, 'sogei', 'created', ?, ?, ?, ?, ?, 1)
          ON CONFLICT(ticket_id, target_key) DO UPDATE SET status = 'created', work_item_id = excluded.work_item_id,
            work_item_url = excluded.work_item_url, project_url = excluded.project_url, updated_at = excluded.updated_at,
            relink_required = 1, error_message = NULL, correlation_tag = NULL
          WHERE ticket_devops_links.status = 'failed' AND ticket_devops_links.work_item_id IS NULL
        `).run(id, String(sogeiCiId), browserWorkItemUrl(sogei.projectUrl, sogeiCiId), sogei.projectUrl, now, now);
      }
      stage = "TCS";
      const tcsItem = await ensureWorkItem(db, ticket, "primary", tcs, tcsToken, request);
      stage = "SOGEI";
      const sogeiItem = await ensureWorkItem(db, ticket, "sogei", sogei, sogeiToken, request, [`TCS_${tcsItem.id}`]);
      stage = "Collegamento TCS";
      const tcsMarker = readLink(db, id, "primary")?.correlation_tag;
      await alignAzureDevOpsWorkItem(tcs, tcsItem.id, [`SOGEI_${sogeiItem.id}`], tcsToken, request, {
        correlationTag: tcsMarker, severity: tcsSeverity,
      });
      stage = "Collegamento SOGEI";
      const sogeiMarker = readLink(db, id, "sogei")?.correlation_tag;
      await alignAzureDevOpsWorkItem(sogei, sogeiItem.id, [`TCS_${tcsItem.id}`], sogeiToken, request, {
        correlationTag: sogeiMarker, severity: sogeiSeverity,
      });
      const images = readTicketDevOpsImages(db, id);
      stage = "Immagini TCS";
      await attachAzureDevOpsImages(tcs, tcsItem.id, images, tcsToken, request);
      stage = "Immagini SOGEI";
      await attachAzureDevOpsImages(sogei, sogeiItem.id, images, sogeiToken, request);
      db.transaction(() => {
        db.prepare("UPDATE ticket_devops_links SET linked_at = ?, relink_required = 0 WHERE ticket_id = ? AND target_key = 'sogei'")
          .run(new Date().toISOString(), id);
        db.prepare("UPDATE ticket_devops_links SET correlation_tag = NULL WHERE ticket_id = ?")
          .run(id);
      })();
      return res.json(state());
    } catch (error) {
      try {
        const message = error instanceof AzureDevOpsError ? error.message : "Operazione interrotta. Riprova il collegamento.";
        return res.json({ ...state(), error: stage ? `${stage}: ${message}` : message });
      } catch {
        return next(error);
      }
    } finally {
      if (locked) pending.delete(id);
    }
  });
}

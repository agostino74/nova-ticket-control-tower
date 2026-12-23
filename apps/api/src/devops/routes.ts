import type { Express, NextFunction, Request, Response } from "express";
import type Database from "better-sqlite3";
import { getOperationalConfiguration } from "../config/operational";
import { getTicket } from "../tickets/repository";
import { requireOperatorSession } from "../auth/operatorSession";
import { AzureDevOpsError, createAzureDevOpsWorkItem } from "./azureDevOps";
import { registerAzureDevOpsPairRoute } from "./pairRoutes";
import { registerDevOpsStateRoute } from "./stateRoutes";
import { registerDevOpsTagRoutes } from "./tagRoutes";
import { registerDevOpsDataRoutes } from "./dataRoutes";

const targetKey = "primary";

interface StoredDevOpsLink {
  ticket_id: number;
  target_key: string;
  status: "creating" | "created" | "failed" | "unknown";
  work_item_id: string | null;
  work_item_url: string | null;
  error_message: string | null;
}

type Reservation = StoredDevOpsLink | { status: "legacy" } | null;

export function registerAzureDevOpsRoutes(
  app: Express,
  db: Database.Database,
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch,
): void {
  registerAzureDevOpsPairRoute(app, db, env, request);
  registerDevOpsTagRoutes(app, db, env, request);
  registerDevOpsDataRoutes(app, db, env, request);
  registerDevOpsStateRoute(app, db, env, request, "tcs");
  registerDevOpsStateRoute(app, db, env, request, "sogei");
  app.post("/api/tickets/:id/devops", requireOperatorSession(env), async (req: Request, res: Response, next: NextFunction) => {
    const ticketId = Number(req.params.id);
    if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
      return res.status(400).json({ error: "ID ticket non valido." });
    }

    const ticket = getTicket(db, ticketId);
    if (!ticket) return res.status(404).json({ error: "Ticket non trovato." });
    if (ticket.source !== "servicenow") {
      return res.status(400).json({ error: "È possibile creare work item solo da ticket importati da ServiceNow." });
    }

    const configuration = getOperationalConfiguration(db).azureDevOps;
    if (!configuration.projectUrl) {
      return res.status(503).json({ error: "Configurare il progetto Azure DevOps nelle Impostazioni." });
    }
    const personalAccessToken = env.AZURE_DEVOPS_PAT?.trim();
    if (!personalAccessToken) {
      return res.status(503).json({ error: "Il PAT Azure DevOps non è configurato nel backend." });
    }

    const now = new Date().toISOString();
    const reservation: Reservation = db.transaction(() => {
      const current = db.prepare(`
        SELECT ticket_id, target_key, status, work_item_id, work_item_url, error_message
        FROM ticket_devops_links WHERE ticket_id = ? AND target_key = ?
      `).get(ticketId, targetKey) as StoredDevOpsLink | undefined;

      if (current?.status === "failed") {
        db.prepare(`
          UPDATE ticket_devops_links
          SET status = 'creating', error_message = NULL, updated_at = ?
          WHERE ticket_id = ? AND target_key = ?
        `).run(now, ticketId, targetKey);
        return null;
      }
      if (current) return current;

      if (ticket.ado_id) return { status: "legacy" as const };

      db.prepare(`
        INSERT INTO ticket_devops_links
          (ticket_id, target_key, status, created_at, updated_at)
        VALUES (?, ?, 'creating', ?, ?)
      `).run(ticketId, targetKey, now, now);
      return null;
    })();

    if (reservation?.status === "created" && reservation.work_item_id && reservation.work_item_url) {
      return res.json({
        workItemId: reservation.work_item_id,
        url: reservation.work_item_url,
        alreadyCreated: true,
      });
    }
    if (reservation) {
      if (reservation.status === "legacy") {
        return res.status(409).json({
          error: `Il ticket ha già un ID Azure DevOps manuale (${ticket.ado_id}); verifica il collegamento prima di creare un altro work item.`,
        });
      }
      return res.status(409).json({
        error: reservation.status === "unknown"
          ? "L'esito della richiesta precedente è incerto. Verifica Azure DevOps prima di riprovare."
          : "La creazione del work item è già in corso.",
      });
    }

    try {
      const workItem = await createAzureDevOpsWorkItem(ticket, configuration, personalAccessToken, request);
      const completedAt = new Date().toISOString();
      db.transaction(() => {
        db.prepare(`
          UPDATE ticket_devops_links
          SET status = 'created', work_item_id = ?, work_item_url = ?, updated_at = ?
          WHERE ticket_id = ? AND target_key = ? AND status = 'creating'
        `).run(String(workItem.id), workItem.url, completedAt, ticketId, targetKey);
        db.prepare("UPDATE tickets SET ado_id = ? WHERE id = ?").run(String(workItem.id), ticketId);
      })();
      return res.status(201).json({
        workItemId: String(workItem.id),
        url: workItem.url,
        alreadyCreated: false,
      });
    } catch (error) {
      if (!(error instanceof AzureDevOpsError)) return next(error);
      const failedAt = new Date().toISOString();
      const status = error.outcomeUnknown ? "unknown" : "failed";
      db.prepare(`
        UPDATE ticket_devops_links
        SET status = ?, error_message = ?, updated_at = ?
        WHERE ticket_id = ? AND target_key = ? AND status = 'creating'
      `).run(status, error.message, failedAt, ticketId, targetKey);
      return res.status(error.outcomeUnknown ? 503 : 502).json({
        error: error.message,
        outcomeUnknown: error.outcomeUnknown,
      });
    }
  });
}

import express, { type NextFunction, type Request, type Response } from "express";
import { TICKET_STATUSES } from "@nova/shared";
import type Database from "better-sqlite3";
import { z } from "zod";
import { ALLOWED_TRANSITIONS } from "@nova/shared";
import { getTicket, listTickets } from "./tickets/repository";
import { registerTicketRoutes } from "./tickets/routes";

export function createApp(db: Database.Database) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/tickets", (req, res) => {
    const l2MonitoringStatus = typeof req.query.l2_monitoring_status === "string" ? req.query.l2_monitoring_status : undefined;
    if (l2MonitoringStatus && !TICKET_STATUSES.includes(l2MonitoringStatus as (typeof TICKET_STATUSES)[number])) {
      return res.status(400).json({ error: "Stato L2 non valido." });
    }
    const result = listTickets(db, {
      serviceNowStatus: typeof req.query.servicenow_status === "string" ? req.query.servicenow_status : undefined,
      l2MonitoringStatus,
      search: typeof req.query.search === "string" ? req.query.search.trim() : undefined,
      priority: typeof req.query.priority === "string" ? req.query.priority : undefined,
    });
    return res.json(result);
  });

  app.get("/api/dashboard", (_req, res) => {
    const tickets = listTickets(db, {});
    const open = tickets.filter((ticket) => ticket.l2_monitoring_status !== "closed");
    const now = Date.now();
    const localDate = new Date();
    const today = `${localDate.getFullYear()}-${String(localDate.getMonth() + 1).padStart(2, "0")}-${String(localDate.getDate()).padStart(2, "0")}`;
    const queues = {
      new: open.filter((ticket) => ticket.l2_monitoring_status === "new"),
      at_l3: open.filter((ticket) => ticket.l2_monitoring_status === "escalated_l3" || ticket.l2_monitoring_status === "awaiting_release"),
      stale: open.filter((ticket) => now - Date.parse(ticket.status_since) >= 24 * 60 * 60 * 1000),
      awaiting_verification: open.filter((ticket) => ticket.l2_monitoring_status === "awaiting_l2_verification"),
      retests_today: open.filter((ticket) => ticket.l2_monitoring_status === "retest_planned" && ticket.next_check_at?.slice(0, 10) === today),
      sla_risk: open.filter((ticket) => Date.parse(ticket.sla_due_at) <= now + 24 * 60 * 60 * 1000),
      verification_ko: open.filter((ticket) => ticket.l2_monitoring_status === "verification_ko"),
      without_next_action: open.filter((ticket) => !ticket.next_action?.trim()),
    };
    return res.json({
      open_l2: open.length,
      new_tickets: queues.new.length,
      at_l3: queues.at_l3.length,
      stale_over_24h: queues.stale.length,
      awaiting_l2_verification: queues.awaiting_verification.length,
      retests_today: queues.retests_today.length,
      sla_at_risk: queues.sla_risk.length,
      verification_ko: queues.verification_ko.length,
      without_next_action: queues.without_next_action.length,
      queues,
    });
  });

  registerTicketRoutes(app, db);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: "Dati non validi.", details: err.flatten() });
    }
    if (err instanceof SyntaxError && "status" in err && err.status === 400) {
      return res.status(400).json({ error: "JSON della richiesta non valido." });
    }
    console.error(err);
    return res.status(500).json({ error: "Errore interno del server." });
  });

  return app;
}

export { getTicket, ALLOWED_TRANSITIONS };

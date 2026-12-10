import express, { type NextFunction, type Request, type Response } from "express";
import { MONITORING_FLAGS, TICKET_STATUSES, type MonitoringFlag } from "@nova/shared";
import type Database from "better-sqlite3";
import { z } from "zod";
import { ALLOWED_TRANSITIONS } from "@nova/shared";
import { getTicket, listClosedTicketHistory, listTickets } from "./tickets/repository";
import { buildOperationalSummary, getAttentionTickets } from "./tickets/monitoring";
import { registerTicketRoutes } from "./tickets/routes";
import { registerServiceNowSnapshotRoutes } from "./tickets/servicenowSnapshot";
import { registerAzureDevOpsRoutes } from "./devops/routes";
import { registerOperatorSessionRoutes, requireApplicationSession } from "./auth/operatorSession";
import {
  getOperationalConfiguration,
  getOperationalConfigurationHistory,
  resetOperationalConfiguration,
  saveOperationalConfiguration,
} from "./config/operational";
import { MONITORING_CONFIG } from "./config/sla";

export function createApp(db: Database.Database, env: NodeJS.ProcessEnv = process.env) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  registerOperatorSessionRoutes(app, env);
  app.use("/api", requireApplicationSession(env));
  app.get("/api/configuration/operational", (_req, res) => res.json({
    configuration: getOperationalConfiguration(db),
    history: getOperationalConfigurationHistory(db),
    slaDemo: {
      mode: MONITORING_CONFIG.mode,
      timezone: MONITORING_CONFIG.timezone,
      riskThresholdPercent: MONITORING_CONFIG.slaRiskThresholdPercent,
      targetHours: MONITORING_CONFIG.slaTargetHours,
    },
  }));
  app.put("/api/configuration/operational", (req, res) => {
    const configuration = saveOperationalConfiguration(db, req.body);
    return res.json({
      configuration,
      history: getOperationalConfigurationHistory(db),
      slaDemo: {
        mode: MONITORING_CONFIG.mode,
        timezone: MONITORING_CONFIG.timezone,
        riskThresholdPercent: MONITORING_CONFIG.slaRiskThresholdPercent,
        targetHours: MONITORING_CONFIG.slaTargetHours,
      },
    });
  });
  app.post("/api/configuration/operational/reset", (_req, res) => {
    const configuration = resetOperationalConfiguration(db);
    return res.json({
      configuration,
      history: getOperationalConfigurationHistory(db),
      slaDemo: {
        mode: MONITORING_CONFIG.mode,
        timezone: MONITORING_CONFIG.timezone,
        riskThresholdPercent: MONITORING_CONFIG.slaRiskThresholdPercent,
        targetHours: MONITORING_CONFIG.slaTargetHours,
      },
    });
  });
  app.get("/api/tickets/attention", (req, res) => {
    const l2MonitoringStatus = typeof req.query.l2_monitoring_status === "string" ? req.query.l2_monitoring_status : undefined;
    if (l2MonitoringStatus && !TICKET_STATUSES.includes(l2MonitoringStatus as (typeof TICKET_STATUSES)[number])) {
      return res.status(400).json({ error: "Stato L2 non valido." });
    }
    const monitoringFlag = typeof req.query.monitoring_flag === "string" ? req.query.monitoring_flag : undefined;
    if (monitoringFlag && !MONITORING_FLAGS.includes(monitoringFlag as MonitoringFlag)) {
      return res.status(400).json({ error: "Monitoring flag non valido." });
    }
    const now = Date.now();
    return res.json(getAttentionTickets(listTickets(db, {}, now), {
      l2Assignee: typeof req.query.l2_assignee === "string" ? req.query.l2_assignee : undefined,
      l2MonitoringStatus,
      severity: typeof req.query.severity === "string" ? req.query.severity : undefined,
      monitoringFlag: monitoringFlag as MonitoringFlag | undefined,
    }));
  });
  app.get("/api/tickets/history", (_req, res) => res.json(listClosedTicketHistory(db)));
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

  app.get("/api/dashboard/summary", (_req, res) => {
    const now = Date.now();
    const config = getOperationalConfiguration(db);
    return res.json(buildOperationalSummary(listTickets(db, {}, now, config), now, config));
  });

  app.get("/api/dashboard", (_req, res) => {
    const tickets = listTickets(db, {});
    const open = tickets.filter((ticket) => ticket.l2_monitoring_status !== "closed");
    const queues = {
      new: open.filter((ticket) => ticket.l2_monitoring_status === "new"),
      at_l3: open.filter((ticket) => ticket.l2_monitoring_status === "escalated_l3" || ticket.l2_monitoring_status === "awaiting_release"),
      stale: open.filter((ticket) => ticket.monitoring_flags.inactive_ticket),
      awaiting_verification: open.filter((ticket) => ticket.l2_monitoring_status === "awaiting_l2_verification"),
      retests_today: open.filter((ticket) => ticket.monitoring_flags.retest_due_today),
      sla_risk: open.filter((ticket) => ticket.monitoring_flags.sla_at_risk || ticket.monitoring_flags.sla_breached),
      verification_ko: open.filter((ticket) => ticket.l2_monitoring_status === "verification_ko"),
      without_next_action: open.filter((ticket) => ticket.monitoring_flags.action_missing),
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

  registerAzureDevOpsRoutes(app, db, env);
  registerTicketRoutes(app, db);
  registerServiceNowSnapshotRoutes(app, db, env);

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: "Dati non validi.", details: err.flatten() });
    }
    if (err instanceof SyntaxError && "status" in err && err.status === 400) {
      return res.status(400).json({ error: "JSON della richiesta non valido." });
    }
    if (err && typeof err === "object" && "status" in err && err.status === 413) {
      return res.status(413).json({ error: "Il file supera il limite massimo di 15 MB." });
    }
    console.error(err);
    return res.status(500).json({ error: "Errore interno del server." });
  });

  return app;
}

export { getTicket, ALLOWED_TRANSITIONS };

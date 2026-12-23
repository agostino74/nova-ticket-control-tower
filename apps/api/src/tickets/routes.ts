import type { Express, Request, Response } from "express";
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { ALLOWED_TRANSITIONS, NEXT_ACTION_CATEGORIES, NEXT_ACTION_CATEGORY_LABELS, TICKET_STATUSES, type NextActionCategory, type Ticket, type TicketStatus } from "@nova/shared";
import { z } from "zod";
import { getTicket, listTicketEvents, removeTicketEventsFromTimeline } from "./repository";
import { getOperationalServiceNowState } from "./servicenowSnapshot";

const ticketInput = z.object({
  number: z.string().trim().min(1),
  title: z.string().trim().min(1),
  description: z.string().trim().min(1),
  site: z.string().trim().min(1),
  nova_module: z.string().trim().min(1),
  function_name: z.string().trim().min(1),
  reporter: z.string().trim().min(1),
  servicenow_status: z.string().trim().min(1).optional(),
  opened_at: z.string().datetime().optional(),
  category: z.string().trim().min(1),
  subcategory: z.string().trim().min(1),
  environment: z.string().trim().min(1),
  impact: z.string().trim().min(1),
  urgency: z.string().trim().min(1),
  priority: z.enum(["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"]),
  severity: z.string().trim().min(1),
  l2_assignee: z.string().trim().min(1),
});

const editableTicket = z.object({
  servicenow_status: z.string().trim().min(1).optional(),
  site: z.string().trim().min(1).optional(),
  nova_module: z.string().trim().min(1).optional(),
  function_name: z.string().trim().min(1).optional(),
  environment: z.string().trim().min(1).optional(),
  impact: z.string().trim().min(1).optional(),
  urgency: z.string().trim().min(1).optional(),
  priority: z.enum(["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"]).optional(),
  severity: z.string().trim().min(1).optional(),
  l2_assignee: z.string().trim().min(1).optional(),
  l3_group: z.string().trim().nullable().optional(),
  escalated_at: z.string().datetime().nullable().optional(),
  ado_id: z.string().trim().nullable().optional(),
  release: z.string().trim().nullable().optional(),
  next_action: z.string().trim().nullable().optional(),
  quick_note: z.string().trim().nullable().optional().transform((value) => value === "" ? null : value),
  next_action_owner: z.string().trim().nullable().optional(),
  next_action_category: z.enum(NEXT_ACTION_CATEGORIES).nullable().optional(),
  next_check_at: z.string().datetime().nullable().optional(),
});

const verificationInput = z.object({
  verification_type: z.string().trim().min(1),
  verified_at: z.string().datetime(),
  environment: z.string().trim().min(1),
  executor: z.string().trim().min(1),
  outcome: z.enum(["OK", "KO"]),
  notes: z.string().trim().min(1),
  evidence: z.string().trim().nullable().optional(),
  user_confirmed: z.boolean().default(false),
});

const transitionInput = z.object({
  to_l2_monitoring_status: z.enum(TICKET_STATUSES),
  description: z.string().trim().min(1).optional(),
  actor: z.string().trim().min(1).default("Operatore L2"),
});

function parseId(req: Request, res: Response): number | null {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    res.status(400).json({ error: "ID ticket non valido." });
    return null;
  }
  return id;
}

export function registerTicketRoutes(app: Express, db: Database.Database): void {
  app.post("/api/tickets", (req, res) => {
    const input = ticketInput.parse(req.body);
    const openedAt = input.opened_at ?? new Date().toISOString();
    const now = new Date().toISOString();
    const id = db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO tickets (
          sys_id, number, title, description, site, nova_module, function_name, reporter,
          opened_at, category, subcategory, environment, impact, urgency, priority, severity,
          l2_assignee, servicenow_status, servicenow_status_since, l2_monitoring_status,
          status_since, last_activity_at, created_at, updated_at, source
        ) VALUES (
          @sys_id, @number, @title, @description, @site, @nova_module, @function_name, @reporter,
          @opened_at, @category, @subcategory, @environment, @impact, @urgency, @priority, @severity,
          @l2_assignee, @servicenow_status, @now, 'new', @now, @now, @now, @now, 'manual'
        )
      `).run({
        ...input,
        sys_id: `LOCAL-${randomUUID()}`,
        servicenow_status: input.servicenow_status ?? "Not imported",
        opened_at: openedAt,
        now,
      });
      db.prepare(`
        INSERT INTO ticket_events (ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at)
        VALUES (?, 'created', NULL, 'new', 'Ticket inserito manualmente nella Control Tower', 'Operatore L2', ?)
      `).run(result.lastInsertRowid, now);
      return Number(result.lastInsertRowid);
    })();
    return res.status(201).json(getTicket(db, id));
  });

  app.get("/api/tickets/:id", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const ticket = getTicket(db, id);
    if (!ticket) return res.status(404).json({ error: "Ticket non trovato." });
    return res.json(ticket);
  });

  app.patch("/api/tickets/:id/highlight", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const input = z.object({ highlighted: z.boolean() }).parse(req.body);
    const highlighted = input.highlighted ? 1 : 0;
    const result = db.prepare("UPDATE tickets SET highlighted = ? WHERE id = ? AND source != 'superseded'")
      .run(highlighted, id);
    if (!result.changes) return res.status(404).json({ error: "Ticket non trovato." });
    return res.json({ highlighted });
  });

  app.post("/api/tickets/:id/claim", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const operator = res.locals.operatorName as string;
    const result = db.transaction(() => {
      const ticket = db.prepare(`
        SELECT app_assigned_to, l2_monitoring_status, servicenow_status
        FROM tickets WHERE id = ? AND source != 'superseded'
      `).get(id) as Pick<Ticket, "app_assigned_to" | "l2_monitoring_status" | "servicenow_status"> | undefined;
      if (!ticket) return { status: 404, error: "Ticket non trovato." } as const;
      if (ticket.app_assigned_to === operator) return { status: 200 } as const;
      if (ticket.l2_monitoring_status === "closed" || getOperationalServiceNowState(ticket.servicenow_status).monitoringStatus === "closed") {
        return { status: 409, error: "Il ticket è chiuso." } as const;
      }
      if (ticket.app_assigned_to) return { status: 409, error: "Il ticket è già stato preso in carico." } as const;
      const now = new Date().toISOString();
      db.prepare("UPDATE tickets SET app_assigned_to = ?, updated_at = ?, last_activity_at = ? WHERE id = ?")
        .run(operator, now, now, id);
      db.prepare(`
        INSERT INTO ticket_events (ticket_id, event_type, description, actor, created_at)
        VALUES (?, 'claimed', 'Ticket preso in carico dall’applicativo', ?, ?)
      `).run(id, operator, now);
      return { status: 200 } as const;
    }).immediate();
    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    return res.json(getTicket(db, id));
  });

  app.patch("/api/tickets/:id", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const currentTicket = db.prepare("SELECT * FROM tickets WHERE id = ? AND source != 'superseded'").get(id) as
      Record<string, unknown> | undefined;
    if (!currentTicket) {
      return res.status(404).json({ error: "Ticket non trovato." });
    }
    if (currentTicket.l2_monitoring_status === "closed") {
      return res.status(409).json({ error: "Il ticket è chiuso e non può essere modificato." });
    }
    const input = editableTicket.parse(req.body);
    if (input.next_action === null || input.next_action === "") input.next_action_category = null;
    const entries = Object.entries(input).filter(([, value]) => value !== undefined);
    if (!entries.length) return res.status(400).json({ error: "Nessun campo da aggiornare." });
    const changedEntries = entries.filter(([key, value]) => currentTicket[key] !== value);
    if (!changedEntries.length) return res.json(getTicket(db, id));
    const now = new Date().toISOString();
    const values: Record<string, string | null> = Object.fromEntries(changedEntries) as Record<string, string | null>;
    if (values.servicenow_status && values.servicenow_status.toLowerCase() !== String(currentTicket.servicenow_status).trim().toLowerCase()) {
      values.servicenow_status_since = now;
    }
    const assignments = Object.keys(values).map((key) => `${key} = @${key}`).join(", ");
    db.transaction(() => {
      db.prepare(`UPDATE tickets SET ${assignments}, updated_at = @updated_at, last_activity_at = @last_activity_at WHERE id = @id`)
        .run({ ...values, updated_at: now, last_activity_at: now, id });
      const eventInsert = db.prepare(`
        INSERT INTO ticket_events (ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at)
        VALUES (?, ?, NULL, NULL, ?, 'Operatore L2', ?)
      `);
      const actionLabels: Record<string, string> = {
        quick_note: "Nota veloce",
        next_action: "Prossima azione",
        next_action_owner: "Responsabile prossima azione",
        next_action_category: "Categoria prossima azione",
        next_check_at: "Data prossimo controllo",
      };
      const insertActionValues = db.prepare(`
        INSERT INTO ticket_event_action_values (event_id, old_value, new_value, related_action_id) VALUES (?, ?, ?, ?)
      `);
      let actionEventId: number | bigint | null = null;
      for (const [field, value] of changedEntries) {
        const label = actionLabels[field];
        if (!label) continue;
        const oldValue = currentTicket[field];
        const displayValue = (item: unknown) => {
          if (item === null || item === "") return "non impostato";
          return field === "next_action_category" ? NEXT_ACTION_CATEGORY_LABELS[item as NextActionCategory] : String(item);
        };
        const inserted = eventInsert.run(id, field, `${label}: "${displayValue(oldValue)}" → "${displayValue(value)}"`, now);
        if (field === "next_action") actionEventId = inserted.lastInsertRowid;
        if (field === "next_action" || field === "next_action_owner" || field === "next_action_category") {
          insertActionValues.run(inserted.lastInsertRowid, oldValue || null, value || null,
            field === "next_action_category" ? actionEventId : null);
        }
      }
      const otherChanges = changedEntries
        .filter(([field]) => !(field in actionLabels))
        .map(([field]) => field);
      if (otherChanges.length) {
        eventInsert.run(id, "updated", `Aggiornati: ${otherChanges.join(", ")}`, now);
      }
    })();
    return res.json(getTicket(db, id));
  });

  app.post("/api/tickets/:id/transitions", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const ticket = db.prepare("SELECT l2_monitoring_status FROM tickets WHERE id = ? AND source != 'superseded'").get(id) as { l2_monitoring_status: TicketStatus } | undefined;
    if (!ticket) return res.status(404).json({ error: "Ticket non trovato." });
    const input = transitionInput.parse(req.body);
    if (!ALLOWED_TRANSITIONS[ticket.l2_monitoring_status].includes(input.to_l2_monitoring_status)) {
      return res.status(409).json({
        error: `Transizione non consentita: ${ticket.l2_monitoring_status} → ${input.to_l2_monitoring_status}.`,
        allowed: ALLOWED_TRANSITIONS[ticket.l2_monitoring_status],
      });
    }
    if (input.to_l2_monitoring_status === "closed") {
      const verification = db.prepare(`
        SELECT outcome FROM verifications WHERE ticket_id = ? ORDER BY verified_at DESC, id DESC LIMIT 1
      `).get(id) as { outcome: string } | undefined;
      if (ticket.l2_monitoring_status !== "verification_ok" || verification?.outcome !== "OK") {
        return res.status(409).json({ error: "Chiusura bloccata: è necessaria una verifica L2 documentata con esito OK." });
      }
    }
    const now = new Date().toISOString();
    db.transaction(() => {
      if (input.to_l2_monitoring_status === "escalated_l3") {
        db.prepare("UPDATE tickets SET l2_monitoring_status = ?, status_since = ?, last_activity_at = ?, updated_at = ?, escalated_at = COALESCE(escalated_at, ?) WHERE id = ?")
          .run(input.to_l2_monitoring_status, now, now, now, now, id);
      } else {
        db.prepare("UPDATE tickets SET l2_monitoring_status = ?, status_since = ?, last_activity_at = ?, updated_at = ? WHERE id = ?")
          .run(input.to_l2_monitoring_status, now, now, now, id);
      }
      db.prepare(`
        INSERT INTO ticket_events (ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at)
        VALUES (?, 'transition', ?, ?, ?, ?, ?)
      `).run(id, ticket.l2_monitoring_status, input.to_l2_monitoring_status, input.description ?? `Stato L2 aggiornato a ${input.to_l2_monitoring_status}`, input.actor, now);
    })();
    return res.json(getTicket(db, id));
  });

  app.post("/api/tickets/:id/verifications", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const ticket = db.prepare("SELECT l2_monitoring_status FROM tickets WHERE id = ? AND source != 'superseded'").get(id) as { l2_monitoring_status: TicketStatus } | undefined;
    if (!ticket) return res.status(404).json({ error: "Ticket non trovato." });
    if (ticket.l2_monitoring_status !== "awaiting_l2_verification" && ticket.l2_monitoring_status !== "retest_planned") {
      return res.status(409).json({ error: "La verifica è consentita solo per ticket in attesa verifica L2 o con retest pianificato." });
    }
    const input = verificationInput.parse(req.body);
    const targetStatus = input.outcome === "OK" ? "verification_ok" : "verification_ko";
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`
        INSERT INTO verifications (
          ticket_id, verification_type, verified_at, environment, executor, outcome, notes, evidence, user_confirmed
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        input.verification_type,
        input.verified_at,
        input.environment,
        input.executor,
        input.outcome,
        input.notes,
        input.evidence ?? null,
        input.user_confirmed ? 1 : 0,
      );
      db.prepare("UPDATE tickets SET l2_monitoring_status = ?, status_since = ?, last_activity_at = ?, updated_at = ? WHERE id = ?")
        .run(targetStatus, now, now, now, id);
      db.prepare(`
        INSERT INTO ticket_events (ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at)
        VALUES (?, 'verification', ?, ?, ?, ?, ?)
      `).run(id, ticket.l2_monitoring_status, targetStatus, `Verifica ${input.outcome}: ${input.notes}`, input.executor, now);
    })();
    return res.status(201).json(getTicket(db, id));
  });

  app.get("/api/tickets/:id/events", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    if (!db.prepare("SELECT id FROM tickets WHERE id = ? AND source != 'superseded'").get(id)) {
      return res.status(404).json({ error: "Ticket non trovato." });
    }
    return res.json(listTicketEvents(db, id));
  });

  app.post("/api/tickets/:id/events/remove", (req, res) => {
    const id = parseId(req, res);
    if (id === null) return;
    const eventIds = z.object({ eventIds: z.array(z.number().int().positive()).min(1) }).strict().parse(req.body).eventIds;
    if (!removeTicketEventsFromTimeline(db, id, eventIds)) {
      return res.status(404).json({ error: "Aggiornamento dell’applicativo non trovato." });
    }
    return res.json(getTicket(db, id));
  });
}

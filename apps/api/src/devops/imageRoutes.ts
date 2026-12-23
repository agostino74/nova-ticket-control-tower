import { createHash } from "node:crypto";
import express, { type Express, type RequestHandler, type Response } from "express";
import type Database from "better-sqlite3";
import type { TicketDevOpsImage } from "@nova/shared";
import { requireApplicationSession } from "../auth/operatorSession";

type StoredImage = TicketDevOpsImage & { data: Buffer };

export function readTicketDevOpsImages(db: Database.Database, ticketId: number): StoredImage[] {
  return db.prepare("SELECT id, name, data FROM ticket_devops_images WHERE ticket_id = ? ORDER BY rowid")
    .all(ticketId) as StoredImage[];
}

function imageExtension(data: Buffer): string | undefined {
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return "jpg";
  if (["GIF87a", "GIF89a"].includes(data.toString("ascii", 0, 6))) return "gif";
  if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP") return "webp";
  return undefined;
}

function uploadName(header: string | undefined, extension: string) {
  const decoded = typeof header === "string" ? decodeURIComponent(header) : "";
  const leaf = decoded.split(/[\\/]/).at(-1)?.replace(/\.[^.]*$/, "") ?? "";
  const base = leaf.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
  return `${base || "immagine"}.${extension}`;
}

export function registerDevOpsImageRoutes(app: Express, db: Database.Database, env: NodeJS.ProcessEnv, pending: Set<number>) {
  const path = "/api/tickets/:id/devops/images";
  const session = requireApplicationSession(env);
  const parseImage = express.raw({ type: "application/octet-stream", limit: "5mb" });
  const readImage: RequestHandler = (req, res, next) => parseImage(req, res, (error?: { status?: number }) => {
    if (error?.status === 413) res.status(413).json({ error: "Ogni immagine può pesare fino a 5 MB." });
    else next(error);
  });
  const findTicket = db.prepare("SELECT l2_monitoring_status FROM tickets WHERE id = ? AND source = 'servicenow'");
  const listImages = db.prepare("SELECT id, name FROM ticket_devops_images WHERE ticket_id = ? ORDER BY rowid");
  function canEdit(ticketId: number, res: Response): boolean {
    const ticket = findTicket.get(ticketId) as { l2_monitoring_status: string } | undefined;
    if (!ticket) res.status(404).json({ error: "Ticket ServiceNow non trovato." });
    else if (pending.has(ticketId)) res.status(409).json({ error: "Attendi il completamento del collegamento DevOps." });
    else if (ticket.l2_monitoring_status === "closed" || db.prepare(`
      SELECT 1 FROM ticket_devops_links WHERE ticket_id = ? AND target_key = 'sogei'
      AND linked_at IS NOT NULL AND relink_required = 0
    `).get(ticketId)) res.status(409).json({ error: "Le immagini si modificano prima del completamento della coppia DevOps." });
    else return true;
    return false;
  }
  app.get(path, session, (req, res) => {
    const id = Number(req.params.id);
    if (!findTicket.get(id)) return res.status(404).json({ error: "Ticket ServiceNow non trovato." });
    return res.json(listImages.all(id));
  });
  app.post(path, session, readImage, (req, res) => {
    const id = Number(req.params.id);
    if (!canEdit(id, res)) return;
    const data: unknown = req.body;
    const extension = Buffer.isBuffer(data) ? imageExtension(data) : undefined;
    if (!extension || !Buffer.isBuffer(data)) return res.status(415).json({ error: "Seleziona un’immagine PNG, JPEG, GIF o WebP." });
    let name: string;
    try {
      name = uploadName(req.get("x-image-name"), extension);
    } catch {
      return res.status(400).json({ error: "Nome dell’immagine non valido." });
    }
    const imageId = createHash("sha256").update(data).digest("hex");
    const images = db.transaction(() => {
      const current = listImages.all(id) as TicketDevOpsImage[];
      if (current.some(({ id }) => id === imageId)) return current;
      if (current.length >= 8) return null;
      db.prepare("INSERT INTO ticket_devops_images (ticket_id, id, name, data) VALUES (?, ?, ?, ?)").run(id, imageId, name, data);
      return listImages.all(id);
    }).immediate();
    return images ? res.json(images) : res.status(400).json({ error: "Puoi aggiungere fino a 8 immagini per ticket." });
  });
  app.delete(`${path}/:imageId`, session, (req, res) => {
    const id = Number(req.params.id);
    if (!canEdit(id, res)) return;
    const created = db.prepare("SELECT COUNT(*) FROM ticket_devops_links WHERE ticket_id = ? AND status = 'created'").pluck().get(id);
    if (created === 2) return res.status(409).json({ error: "Le immagini potrebbero essere già in DevOps. Completa il collegamento prima di gestirle sui work item." });
    db.prepare("DELETE FROM ticket_devops_images WHERE ticket_id = ? AND id = ?").run(id, req.params.imageId);
    return res.json(listImages.all(id));
  });
}

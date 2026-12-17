import type { MonitoredTicket } from "@nova/shared";

export const SERVICENOW_STATUS_CARDS = [
  { key: "active", label: "Attivo", description: "DA LAVORARE" },
  { key: "waiting_user", label: "Attesa Utente", description: "IN ATTESA INFORMAZIONI DALL'UTENTE" },
  { key: "waiting_distributor", label: "Attesa Distributore", description: "IN ATTESA CHE IL DISTRIBUTORE FACCIA UN'AZIONE" },
  { key: "completed", label: "Completato", description: "TICKET CHIUSO" },
] as const;
export type ServiceNowStatusCardKey = (typeof SERVICENOW_STATUS_CARDS)[number]["key"];

export function getServiceNowStatusCardKey(status: string): ServiceNowStatusCardKey | null {
  const normalized = status
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("it-IT")
    .replace(/\s+/g, " ");
  if (["attivo", "active", "in progress"].includes(normalized)) return "active";
  if (["attesa utente", "in attesa utente", "awaiting user", "waiting for user"].includes(normalized)) {
    return "waiting_user";
  }
  if ([
    "attesa distributore",
    "in attesa distributore",
    "awaiting distributor",
    "awaiting vendor",
    "waiting for vendor",
  ].includes(normalized)) {
    return "waiting_distributor";
  }
  if (
    ["completato", "completata", "chiuso", "closed", "complete", "completed"].includes(normalized)
    || normalized.startsWith("chiuso ")
    || normalized.startsWith("closed ")
    || normalized.startsWith("complet")
  ) {
    return "completed";
  }
  return null;
}

export function isCompletedTicket(ticket: MonitoredTicket): boolean {
  return ticket.l2_monitoring_status === "closed"
    || getServiceNowStatusCardKey(ticket.servicenow_status) === "completed";
}

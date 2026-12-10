import type {
  MonitoredTicket,
  MonitoringFlag,
  OperationalGroupCardFilters,
  OperationalGroupCardFilterModes,
  OperationalGroupFilterMode,
} from "@nova/shared";

export const DEMO_OPERATOR = "Agostino Di Meglio";

export type QueueSection = "urgent" | "verify" | "monitor" | "plan" | "regular";
export const ASSIGNED_GROUP_FILTERS = ["L1", "L2", "L3"] as const;
export type AssignedGroupFilter = (typeof ASSIGNED_GROUP_FILTERS)[number];
const DEFAULT_GROUP_CARD_FILTERS: OperationalGroupCardFilters = {
  L1: { assignment_group: "Assistenza Nova L1 ADS", internal_group: "", distributor: "" },
  L2: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "", distributor: "" },
  L3: { assignment_group: "Assistenza Nova L2 ADS", internal_group: "Nova L3 ADS", distributor: "" },
};
const DEFAULT_GROUP_CARD_FILTER_MODES: OperationalGroupCardFilterModes = {
  L1: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
  L2: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
  L3: { assignment_group: "equals", internal_group: "equals", distributor: "equals" },
};
export const SERVICENOW_STATUS_CARDS = [
  { key: "active", label: "Attivo", description: "DA LAVORARE" },
  { key: "waiting_user", label: "Attesa Utente", description: "IN ATTESA INFORMAZIONI DALL'UTENTE" },
  { key: "waiting_distributor", label: "Attesa Distributore", description: "IN ATTESA CHE IL DISTRIBUTORE FACCIA UN'AZIONE" },
  { key: "completed", label: "Completato", description: "TICKET CHIUSO" },
] as const;
export type ServiceNowStatusCardKey = (typeof SERVICENOW_STATUS_CARDS)[number]["key"];

export interface SeverityDistributionItem {
  severity: string;
  count: number;
}

export interface OperationalFilters {
  assignedGroups: AssignedGroupFilter[];
  groupCardFilters?: OperationalGroupCardFilters;
  groupCardFilterModes?: OperationalGroupCardFilterModes;
  distributors: string[];
  l3AssignmentGroups: string[];
  l2Assignee: string;
  l2Status: string;
  serviceNowStatus: string;
  serviceNowStatusCategory: ServiceNowStatusCardKey | "";
  severity: string;
  condition: string;
  monitoringFlag: MonitoringFlag | "";
  module: string;
  search: string;
  onlyMine: boolean;
}

export function emptyOperationalFilters(): OperationalFilters {
  return {
    assignedGroups: [],
    distributors: [],
    l3AssignmentGroups: [],
    l2Assignee: "",
    l2Status: "",
    serviceNowStatus: "",
    serviceNowStatusCategory: "",
    severity: "",
    condition: "",
    monitoringFlag: "",
    module: "",
    search: "",
    onlyMine: false,
  };
}

export function toggleAssignedGroupSelection(
  current: AssignedGroupFilter[],
  group: AssignedGroupFilter,
): AssignedGroupFilter[] {
  return current.length === 1 && current[0] === group ? [] : [group];
}

export function toggleFilterValue(current: string[], value: string): string[] {
  return current.includes(value) ? current.filter((item) => item !== value) : [...current, value];
}

function normalizeGroupName(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleUpperCase("it-IT")
    .replace(/[^A-Z0-9]/g, "");
}

function matchesAssignedGroup(
  ticket: MonitoredTicket,
  group: AssignedGroupFilter,
  groupCardFilters: OperationalGroupCardFilters,
  groupCardFilterModes: OperationalGroupCardFilterModes,
): boolean {
  const filters = groupCardFilters[group];
  const modes = groupCardFilterModes[group];
  return matchesGroupField(ticket.assignment_group, filters.assignment_group, modes.assignment_group)
    && matchesGroupField(ticket.internal_group, filters.internal_group, modes.internal_group)
    && matchesGroupField(ticket.distributor, filters.distributor, modes.distributor);
}

function matchesGroupField(
  actualValue: string | null | undefined,
  configuredValue: string,
  mode: OperationalGroupFilterMode,
): boolean {
  if (mode === "not_null") return Boolean(actualValue?.trim());
  if (mode === "equals") {
    const actualIsEmpty = !actualValue?.trim();
    const configuredIsEmpty = !configuredValue.trim();
    return actualIsEmpty || configuredIsEmpty
      ? actualIsEmpty === configuredIsEmpty
      : normalizeGroupName(actualValue) === normalizeGroupName(configuredValue);
  }

  const terms = configuredValue.split(/[,\n]+/).map((term) => normalizeGroupName(term.trim())).filter(Boolean);
  if (!terms.length) return false;
  const actual = normalizeGroupName(actualValue);
  return mode === "or"
    ? terms.some((term) => actual === term)
    : terms.every((term) => actual.includes(term));
}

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

export function getSogeiTicketReference(
  contractsCi: string,
  urlBase: string,
): { id: string; url: string | null } | null {
  const id = contractsCi.match(/\]\s*[:=-]?\s*(\d+)/)?.[1]
    ?? contractsCi.match(/\d+/)?.[0];
  if (!id) return null;
  const base = urlBase.trim().replace(/\/+$/, "");
  return { id, url: base ? `${base}/${encodeURIComponent(id)}` : null };
}

export function getTicketCondition(ticket: Pick<
  MonitoredTicket,
  "servicenow_status" | "distributor" | "assignment_group" | "servicenow_assigned_to" | "internal_group"
>): string {
  if (getServiceNowStatusCardKey(ticket.servicenow_status) === "completed") return "CHIUSO";
  if (normalizeGroupName(ticket.distributor) === "SOGEI") return "IN RILASCIO SOGEI";
  if (normalizeGroupName(ticket.distributor) === "TELECONSYSSPA") {
    return "IN RILASCIO TCS";
  }
  const assignmentGroup = normalizeGroupName(ticket.assignment_group);
  if (assignmentGroup === "ASSISTENZANOVAL1ADS") {
    return ticket.servicenow_assigned_to.trim()
      ? "IN LAVORAZIONE (L1)"
      : "DA PRENDERE IN CARICO (L2)";
  }
  if (normalizeGroupName(ticket.internal_group) === "NOVAL3ADS") return "IN GESTIONE L3";
  if (assignmentGroup === "ASSISTENZANOVAL2ADS" && getServiceNowStatusCardKey(ticket.servicenow_status) === "active") {
    return "IN LAVORAZIONE L2";
  }
  const status = SERVICENOW_STATUS_CARDS.find(
    ({ key }) => key === getServiceNowStatusCardKey(ticket.servicenow_status),
  );
  return status?.label ?? (ticket.servicenow_status.trim() || "Non definita");
}

export function getFlowNextAction(ticket: MonitoredTicket): string {
  const status = getServiceNowStatusCardKey(ticket.servicenow_status);
  const internalGroup = normalizeGroupName(ticket.internal_group);
  const assignmentGroup = normalizeGroupName(ticket.assignment_group);

  if (status === "completed") return "Nessuna: ticket completato dopo la verifica finale L2 con esito OK.";
  if (status === "waiting_user") return "Attendere le informazioni dell’utente; riprendere la lavorazione al riscontro.";
  if (ticket.l2_monitoring_status === "verification_ko") {
    return "Ripetere il test in validazione; il flusso fornito non specifica il rientro dopo un esito KO.";
  }
  if (ticket.l2_monitoring_status === "awaiting_l2_verification") {
    return "Testare il bug in validazione; solo con esito OK completare DevOps SOGEI e ServiceNow.";
  }
  if (status === "waiting_distributor") {
    if (internalGroup === "SOGEIADS") {
      return "Completare il rilascio in validazione/produzione; poi impostare CAPGEMINI e NOVA L3 ADS.";
    }
    if (internalGroup === "NOVAL3ADS") {
      return "Confermare se è collaudo L3 o verifica finale CAPGEMINI; il distributore non è disponibile nei dati importati.";
    }
    return "Verificare distributore e ID ticket SOGEI; completare l’instradamento previsto dopo l’esito OK.";
  }
  if (status === "active") {
    if (assignmentGroup === "ASSISTENZANOVAL1ADS" && !ticket.servicenow_assigned_to.trim()) {
      return "Prendere in carico il ticket e avviare il test del bug in sviluppo.";
    }
    return "Eseguire il test del bug in sviluppo e registrare l’esito OK o KO su DevOps TCS.";
  }
  return "Verificare lo stato ServiceNow e definire la prossima attività secondo il flusso.";
}

export function getSeverityDistribution(tickets: MonitoredTicket[]): SeverityDistributionItem[] {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    const severity = ticket.severity.trim() || "Non specificata";
    counts.set(severity, (counts.get(severity) ?? 0) + 1);
  }
  const preferredOrder = ["Critical", "High", "Medium", "Low", "S1", "S2", "S3", "S4", "Non specificata"];
  return [...counts].map(([severity, count]) => ({ severity, count }))
    .sort((a, b) => {
      const aIndex = preferredOrder.indexOf(a.severity);
      const bIndex = preferredOrder.indexOf(b.severity);
      if (aIndex !== -1 || bIndex !== -1) return (aIndex === -1 ? preferredOrder.length : aIndex)
        - (bIndex === -1 ? preferredOrder.length : bIndex);
      return a.severity.localeCompare(b.severity, "it");
    });
}

export function sortByOperationalAttention(tickets: MonitoredTicket[]): MonitoredTicket[] {
  return tickets.slice().sort((a, b) => b.operational_attention_score - a.operational_attention_score);
}

export function filterOperationalTickets(
  tickets: MonitoredTicket[],
  filters: OperationalFilters,
  includeClosed = false,
): MonitoredTicket[] {
  const search = filters.search.trim().toLocaleLowerCase("it");
  return tickets.filter((ticket) =>
    (includeClosed || !isCompletedTicket(ticket))
    && (!filters.assignedGroups.length || filters.assignedGroups.some((group) =>
      matchesAssignedGroup(
        ticket,
        group,
        filters.groupCardFilters ?? DEFAULT_GROUP_CARD_FILTERS,
        filters.groupCardFilterModes ?? DEFAULT_GROUP_CARD_FILTER_MODES,
      )))
    && (!filters.onlyMine || ticket.l2_assignee === DEMO_OPERATOR)
    && (filters.onlyMine || !filters.l2Assignee || ticket.l2_assignee === filters.l2Assignee)
    && (!filters.l2Status || ticket.l2_monitoring_status === filters.l2Status)
    && (!filters.serviceNowStatus || ticket.servicenow_status.trim() === filters.serviceNowStatus)
    && (!filters.serviceNowStatusCategory || getServiceNowStatusCardKey(ticket.servicenow_status) === filters.serviceNowStatusCategory)
    && (!filters.distributors.length || filters.distributors.includes(ticket.distributor.trim()))
    && (!filters.l3AssignmentGroups.length || filters.l3AssignmentGroups.includes(ticket.assignment_group.trim()))
    && (!filters.severity || ticket.severity === filters.severity)
    && (!filters.condition || getTicketCondition(ticket) === filters.condition)
    && (!filters.monitoringFlag || ticket.monitoring_flags[filters.monitoringFlag])
    && (!filters.module || ticket.nova_module === filters.module)
    && (!search || [
      ticket.number,
      ticket.title,
      ticket.nova_module,
      ticket.next_action ?? "",
      ticket.l2_assignee,
      ticket.servicenow_status,
      ticket.l2_monitoring_status,
      ticket.severity,
      ticket.attention_reasons.join(" "),
    ].some((value) => value.toLocaleLowerCase("it").includes(search))),
  );
}

export function getQueueSection(ticket: MonitoredTicket): QueueSection {
  const flags = ticket.monitoring_flags;
  if (flags.sla_breached || flags.sla_at_risk || flags.verification_failed || flags.action_overdue || flags.retest_overdue) return "urgent";
  if (flags.waiting_l2_verification || flags.retest_due_today || flags.next_check_reminder) return "verify";
  if (flags.waiting_l3 || flags.inactive_ticket) return "monitor";
  if (flags.action_missing || flags.planning_incomplete) return "plan";
  return "regular";
}

export function groupOperationalTickets(tickets: MonitoredTicket[]): Record<QueueSection, MonitoredTicket[]> {
  const groups: Record<QueueSection, MonitoredTicket[]> = {
    urgent: [],
    verify: [],
    monitor: [],
    plan: [],
    regular: [],
  };
  for (const ticket of tickets) groups[getQueueSection(ticket)].push(ticket);
  for (const section of Object.keys(groups) as QueueSection[]) {
    groups[section].sort((a, b) => b.operational_attention_score - a.operational_attention_score);
  }
  return groups;
}

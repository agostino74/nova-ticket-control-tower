import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  type ClosedTicketHistoryEntry,
  MONITORING_FLAGS,
  STATUS_LABELS,
  TICKET_STATUSES,
  type MonitoredTicket,
  type MonitoringFlag,
  type OperationalConfiguration,
  type OperationalConfigurationEvent,
  type ServiceNowImportHistoryResponse,
  type ServiceNowSnapshotResponse,
  type Ticket,
  type TicketEvent,
  type TicketStatus,
  type Verification,
  type SlaLevel,
} from "@nova/shared";
import { api } from "./api";
import {
  ASSIGNED_GROUP_FILTERS,
  emptyOperationalFilters,
  filterOperationalTickets,
  getFlowNextAction,
  getServiceNowStatusCardKey,
  getQueueSection,
  getSeverityDistribution,
  getSogeiTicketReference,
  getTicketCondition,
  groupOperationalTickets,
  isCompletedTicket,
  sortByOperationalAttention,
  SERVICENOW_STATUS_CARDS,
  toggleAssignedGroupSelection,
  toggleFilterValue,
  type AssignedGroupFilter,
  type OperationalFilters,
  type QueueSection,
  type ServiceNowStatusCardKey,
} from "./operationalQueue";
import { loadOperationalDashboard, loadTicketDetail } from "./operationalData";
import { emptyTicketHistoryFilters, filterClosedTicketHistory, type TicketHistoryFilters } from "./ticketHistory";
import { ServiceNowSnapshotPage } from "./ServiceNowSnapshotPage";
import { ConsultationDashboard } from "./ConsultationDashboard";

type TicketDetail = MonitoredTicket & { events: TicketEvent[]; verifications: Verification[]; closed_at?: string | null };
type Page = "dashboard" | "consultation" | "workflow" | "tickets" | "history" | "ticket" | "configuration" | "servicenow";
type DashboardView = "grouped" | "all";

interface ConfigurationResponse {
  configuration: OperationalConfiguration;
  history: OperationalConfigurationEvent[];
  slaDemo: {
    mode: "DEMO";
    timezone: string;
    riskThresholdPercent: number;
    targetHours: Record<SlaLevel, number>;
  };
}

const priorityOptions = ["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"];
const weightLabels: Record<MonitoringFlag, string> = {
  sla_breached: "SLA superato (DEMO)",
  sla_at_risk: "SLA a rischio (DEMO)",
  verification_failed: "Verifica KO",
  action_overdue: "Azione scaduta",
  waiting_l2_verification: "Attesa verifica L2",
  inactive_ticket: "Ticket inattivo",
  waiting_l3: "Attesa L3",
  retest_due_today: "Retest previsto",
  retest_overdue: "Retest scaduto",
  next_check_reminder: "Promemoria prossimo controllo",
  action_missing: "Prossima azione mancante",
  planning_incomplete: "Pianificazione mancante/incompleta",
};
function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

function formatElapsed(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  const totalMinutes = Math.floor(Math.max(0, Date.now() - timestamp) / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days) return `${days}g ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes} min`;
}

function dateTimeLocal(value: string | Date): string {
  const date = new Date(value);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function eventLabel(event: TicketEvent): string {
  if (event.event_type === "imported_closed") return "Ticket chiuso in ServiceNow";
  if (event.event_type === "imported_reopened") return "Ticket riaperto in ServiceNow";
  if (event.to_l2_monitoring_status) return STATUS_LABELS[event.to_l2_monitoring_status];
  if (event.event_type === "created") return "Ticket creato";
  if (event.event_type === "next_action") return "Prossima azione modificata";
  if (event.event_type === "next_action_owner") return "Responsabile modificato";
  if (event.event_type === "next_check_at") return "Prossimo controllo modificato";
  if (event.event_type === "verification") return "Verifica registrata";
  return "Dati aggiornati";
}

function statusClass(status: TicketStatus): string {
  return `status status-${status}`;
}

function priorityClass(priority: string): string {
  return `priority priority-${priority.charAt(0)}`;
}

function formatUrgency(urgency: string): string {
  const value = urgency.trim();
  if (!value) return "—";
  const match = value.match(/^(\d+)\s*-\s*(.+)$/);
  const number = match?.[1];
  const sourceLabel = (match?.[2] ?? value).trim();
  const labels: Record<string, string> = {
    critical: "Critica",
    critica: "Critica",
    high: "Alta",
    alta: "Alta",
    medium: "Media",
    media: "Media",
    moderate: "Moderata",
    moderata: "Moderata",
    low: "Bassa",
    bassa: "Bassa",
  };
  const label = labels[sourceLabel.toLocaleLowerCase("it-IT")] ?? sourceLabel;
  return number ? `${number} - ${label}` : label;
}

function getTicketConditionStyle(condition: string): string {
  if (condition === "CHIUSO") return " ticket-condition-closed";
  if (condition === "IN RILASCIO SOGEI") return " ticket-condition-sogei-release";
  if (condition === "IN RILASCIO TCS") return " ticket-condition-tcs-release";
  if (condition.startsWith("IN LAVORAZIONE")) return " ticket-condition-in-progress";
  if (condition.startsWith("DA PRENDERE IN CARICO")) return " ticket-condition-unassigned";
  return "";
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Si è verificato un errore inatteso.";
}

function formatFileTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("hour")}:${part("minute")} del ${part("day")}.${part("month")}.${part("year")}`;
}

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
  const [attentionTickets, setAttentionTickets] = useState<MonitoredTicket[]>([]);
  const [allOperationalTickets, setAllOperationalTickets] = useState<MonitoredTicket[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [historyTickets, setHistoryTickets] = useState<ClosedTicketHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [devOpsCreating, setDevOpsCreating] = useState(false);
  const [devOpsAuthStatus, setDevOpsAuthStatus] = useState({
    loading: true,
    required: false,
    configured: false,
    authenticated: false,
    operatorName: null as string | null,
  });
  const [authStatusError, setAuthStatusError] = useState("");
  const [logoutError, setLogoutError] = useState("");
  const [detailReturnPage, setDetailReturnPage] = useState<"dashboard" | "tickets" | "history">("dashboard");
  const [dashboardView, setDashboardView] = useState<DashboardView>("all");
  const [assignedGroups, setAssignedGroups] = useState<AssignedGroupFilter[]>([]);
  const [l2AssigneeFilter, setL2AssigneeFilter] = useState("");
  const [operationalStatusFilter, setOperationalStatusFilter] = useState("");
  const [serviceNowStatusFilter, setServiceNowStatusFilter] = useState<OperationalFilters["serviceNowStatus"]>("");
  const [serviceNowStatusCategoryFilter, setServiceNowStatusCategoryFilter] = useState<OperationalFilters["serviceNowStatusCategory"]>("");
  const [distributorFilters, setDistributorFilters] = useState<string[]>([]);
  const [l3AssignmentGroupFilters, setL3AssignmentGroupFilters] = useState<string[]>([]);
  const [severityFilter, setSeverityFilter] = useState("");
  const [conditionFilter, setConditionFilter] = useState("");
  const [includeCompletedTickets, setIncludeCompletedTickets] = useState(false);
  const [monitoringFlagFilter, setMonitoringFlagFilter] = useState<MonitoringFlag | "">("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [operationalSearch, setOperationalSearch] = useState("");
  const [onlyMine, setOnlyMine] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [configuration, setConfiguration] = useState<OperationalConfiguration | null>(null);
  const [configurationDraft, setConfigurationDraft] = useState<OperationalConfiguration | null>(null);
  const [configurationHistory, setConfigurationHistory] = useState<OperationalConfigurationEvent[]>([]);
  const [slaDemo, setSlaDemo] = useState<ConfigurationResponse["slaDemo"] | null>(null);
  const [configurationLoading, setConfigurationLoading] = useState(false);
  const [configurationSaving, setConfigurationSaving] = useState(false);
  const [serviceNowSnapshot, setServiceNowSnapshot] = useState<ServiceNowSnapshotResponse | null>(null);
  const [serviceNowLoading, setServiceNowLoading] = useState(false);
  const [serviceNowError, setServiceNowError] = useState("");
  const [serviceNowNotice, setServiceNowNotice] = useState("");
  const [serviceNowImportHistory, setServiceNowImportHistory] = useState<ServiceNowImportHistoryResponse | null>(null);
  const [serviceNowHistoryLoading, setServiceNowHistoryLoading] = useState(false);
  const [serviceNowHistoryError, setServiceNowHistoryError] = useState("");

  const loadOperationalData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await loadOperationalDashboard({
        assignedGroups: [],
        distributors: [],
        l3AssignmentGroups: [],
        l2Assignee: l2AssigneeFilter,
        l2Status: operationalStatusFilter,
        serviceNowStatus: "",
        serviceNowStatusCategory: "",
        severity: severityFilter,
        condition: "",
        monitoringFlag: monitoringFlagFilter,
        module: "",
        search: "",
        onlyMine,
      });
      setAttentionTickets(data.attentionTickets);
      setAllOperationalTickets(data.allTickets);
      setLastUpdatedAt(new Date().toISOString());
    } catch (loadError) {
      setError(`Impossibile aggiornare la dashboard. ${getErrorMessage(loadError)}`);
    } finally {
      setLoading(false);
    }
  }, [l2AssigneeFilter, monitoringFlagFilter, onlyMine, operationalStatusFilter, severityFilter]);

  useEffect(() => {
    if (!devOpsAuthStatus.authenticated) return;
    void loadOperationalData();
  }, [devOpsAuthStatus.authenticated, loadOperationalData]);

  useEffect(() => {
    let active = true;
    void api<Omit<typeof devOpsAuthStatus, "loading">>("/auth/status")
      .then((status) => {
        if (active) setDevOpsAuthStatus({ loading: false, ...status });
      })
      .catch(() => {
        if (active) {
          setAuthStatusError("Impossibile contattare il backend. Verifica che l'API sia avviata.");
          setDevOpsAuthStatus({
            loading: false,
            required: true,
            configured: false,
            authenticated: false,
            operatorName: null,
          });
        }
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const handleSessionExpired = () => {
      setDevOpsAuthStatus((current) => ({ ...current, loading: false, authenticated: false, operatorName: null }));
    };
    window.addEventListener("nova:operator-session-expired", handleSessionExpired);
    return () => window.removeEventListener("nova:operator-session-expired", handleSessionExpired);
  }, []);

  const closeTicketModal = useCallback(() => {
    setTicketModalOpen(false);
    setSelected(null);
    setError("");
    setNotice("");
  }, []);

  useEffect(() => {
    if (!ticketModalOpen) return;
    const activeElement = document.activeElement;
    const mainArea = document.querySelector<HTMLElement>(".main-area");
    const dialog = document.querySelector<HTMLElement>(".ticket-detail-modal");
    const previousOverflowY = mainArea?.style.overflowY ?? "";
    if (mainArea) mainArea.style.overflowY = "hidden";
    dialog?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeTicketModal();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )];
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        dialog.focus();
      } else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (mainArea) mainArea.style.overflowY = previousOverflowY;
      if (activeElement instanceof HTMLElement) activeElement.focus();
    };
  }, [closeTicketModal, ticketModalOpen]);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const list = await api<Ticket[]>(`/tickets?search=${encodeURIComponent(search)}${statusFilter ? `&l2_monitoring_status=${statusFilter}` : ""}${priorityFilter ? `&priority=${encodeURIComponent(priorityFilter)}` : ""}`);
      setTickets(list);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, priorityFilter]);

  const loadServiceNowSnapshot = useCallback(async () => {
    setServiceNowLoading(true);
    setServiceNowError("");
    try {
      setServiceNowSnapshot(await api<ServiceNowSnapshotResponse>("/servicenow/queue/snapshot"));
    } catch (loadError) {
      setServiceNowError(getErrorMessage(loadError));
    } finally {
      setServiceNowLoading(false);
    }
  }, []);

  const loadServiceNowImportHistory = useCallback(async (offset = 0) => {
    setServiceNowHistoryLoading(true);
    setServiceNowHistoryError("");
    try {
      const history = await api<ServiceNowImportHistoryResponse>(
        `/servicenow/queue/snapshot/history?limit=20&offset=${offset}`,
      );
      setServiceNowImportHistory((previous) => ({
        total: history.total,
        imports: offset === 0 ? history.imports : [...(previous?.imports ?? []), ...history.imports],
      }));
    } catch (loadError) {
      setServiceNowHistoryError(getErrorMessage(loadError));
    } finally {
      setServiceNowHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!devOpsAuthStatus.authenticated) return;
    if (page === "servicenow") {
      void loadServiceNowSnapshot();
      void loadServiceNowImportHistory();
    }
  }, [devOpsAuthStatus.authenticated, loadServiceNowImportHistory, loadServiceNowSnapshot, page]);

  useEffect(() => {
    if (!devOpsAuthStatus.authenticated) return;
    if (page === "tickets") void loadTickets();
  }, [devOpsAuthStatus.authenticated, loadTickets, page]);

  useEffect(() => {
    if (!devOpsAuthStatus.authenticated) return;
    if (page !== "history") return;
    let active = true;
    setHistoryLoading(true);
    setHistoryError("");
    void api<ClosedTicketHistoryEntry[]>("/tickets/history")
      .then((data) => {
        if (active) setHistoryTickets(data);
      })
      .catch((loadError: unknown) => {
        if (active) setHistoryError(`Impossibile caricare lo storico. ${getErrorMessage(loadError)}`);
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => { active = false; };
  }, [devOpsAuthStatus.authenticated, page]);

  useEffect(() => {
    if (!devOpsAuthStatus.authenticated) return;
    if (page !== "configuration" && page !== "dashboard") return;
    let active = true;
    if (page === "configuration") {
      setConfigurationLoading(true);
      setError("");
    }
    void api<ConfigurationResponse>("/configuration/operational")
      .then((data) => {
        if (!active) return;
        setConfiguration(data.configuration);
        if (page === "configuration") {
          setConfigurationDraft(data.configuration);
          setConfigurationHistory(data.history);
          setSlaDemo(data.slaDemo);
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(`Impossibile caricare ${page === "configuration" ? "la configurazione" : "l'URL SOGEI"}. ${getErrorMessage(loadError)}`);
        }
      })
      .finally(() => {
        if (active && page === "configuration") setConfigurationLoading(false);
      });
    return () => { active = false; };
  }, [devOpsAuthStatus.authenticated, page]);

  const saveConfiguration = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!configurationDraft) return;
    setConfigurationSaving(true);
    setError("");
    setNotice("");
    try {
      const { updatedAt: _updatedAt, ...values } = configurationDraft;
      const result = await api<ConfigurationResponse>("/configuration/operational", {
        method: "PUT",
        body: JSON.stringify(values),
      });
      setConfiguration(result.configuration);
      setConfigurationDraft(result.configuration);
      setConfigurationHistory(result.history);
      setSlaDemo(result.slaDemo);
      setNotice("Configurazione operativa salvata.");
      await loadOperationalData();
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    } finally {
      setConfigurationSaving(false);
    }
  };

  const resetConfiguration = async () => {
    setConfigurationSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await api<ConfigurationResponse>("/configuration/operational/reset", { method: "POST" });
      setConfiguration(result.configuration);
      setConfigurationDraft(result.configuration);
      setConfigurationHistory(result.history);
      setSlaDemo(result.slaDemo);
      setNotice("Valori predefiniti ripristinati.");
      await loadOperationalData();
    } catch (resetError) {
      setError(getErrorMessage(resetError));
    } finally {
      setConfigurationSaving(false);
    }
  };

  const loadData = async () => {
    await Promise.all([loadOperationalData(), loadTickets()]);
  };

  const importServiceNowSnapshot = async () => {
    setServiceNowLoading(true);
    setServiceNowError("");
    try {
      setServiceNowSnapshot(await api<ServiceNowSnapshotResponse>("/servicenow/queue/snapshot/import", { method: "POST" }));
      await loadServiceNowImportHistory();
    } catch (importError) {
      setServiceNowError(getErrorMessage(importError));
    } finally {
      setServiceNowLoading(false);
    }
  };

  const importServiceNowXlsx = async (file: File) => {
    setServiceNowLoading(true);
    setServiceNowError("");
    setServiceNowNotice("");
    try {
      const snapshot = await api<ServiceNowSnapshotResponse>("/servicenow/queue/snapshot/import-xlsx", {
        method: "POST",
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "x-servicenow-file-name": encodeURIComponent(file.name),
          "x-servicenow-file-last-modified": String(file.lastModified),
        },
        body: file,
      });
      setServiceNowSnapshot(snapshot);
      await Promise.all([loadOperationalData(), loadTickets(), loadServiceNowImportHistory()]);
    } catch (importError) {
      setServiceNowError(getErrorMessage(importError));
    } finally {
      setServiceNowLoading(false);
    }
  };

  const importLatestServiceNowDownload = async () => {
    setServiceNowLoading(true);
    setServiceNowError("");
    setServiceNowNotice("");
    try {
      const result = await api<
        | { status: "no_files" }
        | { status: "not_newer"; fileName: string; fileModifiedAt: string }
        | { status: "imported"; fileName: string; fileModifiedAt: string; snapshot: ServiceNowSnapshotResponse }
      >("/servicenow/queue/snapshot/import-latest-download", { method: "POST" });
      if (result.status === "no_files") {
        setServiceNowNotice("Non ci sono aggiornamenti da fare. Nella cartella non ci sono file per effettuare l'aggiornamento.");
        return;
      }
      if (result.status === "not_newer") {
        setServiceNowNotice("Non ci sono aggiornamenti da fare. Il file presente in cartella è meno recente (o uguale) all'ultimo importato.");
        return;
      }

      setServiceNowSnapshot(result.snapshot);
      setServiceNowNotice(`I dati sono stati aggiornati con il file modificato alle ore ${formatFileTimestamp(result.fileModifiedAt)}.`);
      await Promise.all([loadOperationalData(), loadTickets(), loadServiceNowImportHistory()]);
    } catch (importError) {
      setServiceNowError(getErrorMessage(importError));
    } finally {
      setServiceNowLoading(false);
    }
  };

  const openTicket = async (id: number) => {
    setError("");
    try {
      setDetailReturnPage(page === "history" ? "history" : page === "tickets" ? "tickets" : "dashboard");
      setSelected(await loadTicketDetail<TicketDetail>(id));
      setPage("ticket");
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  };

  const openTicketModal = async (id: number) => {
    setError("");
    setNotice("");
    try {
      setSelected(await loadTicketDetail<TicketDetail>(id));
      setTicketModalOpen(true);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  };

  const createDevOpsWorkItem = async () => {
    if (!selected) return;
    setDevOpsCreating(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ workItemId: string; url: string; alreadyCreated: boolean }>(
        `/tickets/${selected.id}/devops`,
        { method: "POST" },
      );
      setSelected(await loadTicketDetail<TicketDetail>(selected.id));
      setNotice(result.alreadyCreated
        ? `Il work item Azure DevOps ${result.workItemId} esiste già.`
        : `Creato work item Azure DevOps ${result.workItemId}.`);
    } catch (createError) {
      setError(getErrorMessage(createError));
    } finally {
      setDevOpsCreating(false);
    }
  };

  const loginDevOpsOperator = async (username: string, password: string) => {
    const result = await api<{ authenticated: boolean; operatorName: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    setAuthStatusError("");
    setDevOpsAuthStatus((current) => ({
      ...current,
      loading: false,
      required: true,
      configured: true,
      authenticated: true,
      operatorName: result.operatorName,
    }));
  };

  const logoutDevOpsOperator = async () => {
    await api<{ authenticated: boolean }>("/auth/logout", { method: "POST" });
    window.location.reload();
  };

  const createTicket = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form.entries());
    if (typeof payload.opened_at === "string" && payload.opened_at) {
      payload.opened_at = new Date(payload.opened_at).toISOString();
    }
    setError("");
    setNotice("");
    try {
      const created = await api<TicketDetail>("/tickets", { method: "POST", body: JSON.stringify(payload) });
      setSelected(created);
      setPage("ticket");
      setNotice(`Ticket ${created.number} aggiunto alla Control Tower.`);
      await loadData();
    } catch (createError) {
      setError(getErrorMessage(createError));
    }
  };

  const saveNextAction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    const form = new FormData(event.currentTarget);
    const nextCheck = String(form.get("next_check_at") ?? "");
    const payload = {
      next_action: String(form.get("next_action") ?? "").trim() || null,
      next_action_owner: String(form.get("next_action_owner") ?? "").trim() || null,
      next_check_at: nextCheck ? new Date(nextCheck).toISOString() : null,
      l3_group: String(form.get("l3_group") ?? "").trim() || null,
      ado_id: String(form.get("ado_id") ?? "").trim() || null,
      release: String(form.get("release") ?? "").trim() || null,
    };
    try {
      const updated = await api<TicketDetail>(`/tickets/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setSelected(updated);
      setNotice("Prossima azione aggiornata.");
      await loadData();
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    }
  };

  const saveVerification = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    const form = new FormData(event.currentTarget);
    const verifiedAt = String(form.get("verified_at") ?? "");
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const payload = {
      verification_type: String(form.get("verification_type") ?? ""),
      verified_at: new Date(verifiedAt).toISOString(),
      environment: String(form.get("environment") ?? ""),
      executor: String(form.get("executor") ?? ""),
      outcome: submitter instanceof HTMLButtonElement ? submitter.value : "",
      notes: String(form.get("notes") ?? ""),
      evidence: String(form.get("evidence") ?? "").trim() || null,
      user_confirmed: form.get("user_confirmed") === "on",
    };
    try {
      const updated = await api<TicketDetail>(`/tickets/${selected.id}/verifications`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setSelected(updated);
      setNotice(`Verifica registrata: ${payload.outcome}.`);
      await loadData();
    } catch (verifyError) {
      setError(getErrorMessage(verifyError));
    }
  };

  if (devOpsAuthStatus.loading || !devOpsAuthStatus.authenticated) {
    return (
      <OperatorLoginPage
        loading={devOpsAuthStatus.loading}
        configured={devOpsAuthStatus.configured}
        statusError={authStatusError}
        onLogin={loginDevOpsOperator}
      />
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <div className="brand-mark" aria-hidden="true">N</div>
          <div className="topbar-brand-copy">
            <strong>NOVA Ticket Control Tower</strong>
            <span>Gestione Applicativa</span>
          </div>
        </div>
        <img className="topbar-logo" src="/avvocatura-distrettuale-stato.png" alt="Avvocatura dello Stato" />
        <div className="topbar-right">
          <div className="operator-demo"><span>Accesso</span><strong>{devOpsAuthStatus.operatorName || "Operatore autenticato"}</strong></div>
          <nav className="topbar-page-links" aria-label="Pagine applicazione">
            <button
              className={`button button-secondary topbar-page-link${page === "workflow" ? " active" : ""}`}
              type="button"
              aria-label="Flusso operativo"
              aria-current={page === "workflow" ? "page" : undefined}
              onClick={() => setPage("workflow")}
            >
              <span className="nav-icon" aria-hidden="true">⇢</span>
              <span className="topbar-page-label">Flusso operativo</span>
            </button>
            <button
              className={`button button-secondary topbar-page-link${page === "configuration" ? " active" : ""}`}
              type="button"
              aria-label="Configurazione"
              aria-current={page === "configuration" ? "page" : undefined}
              onClick={() => setPage("configuration")}
            >
              <span className="nav-icon" aria-hidden="true">⚙</span>
              <span className="topbar-page-label">Configurazione</span>
            </button>
          </nav>
          <button
            className="button button-secondary"
            type="button"
            onClick={() => {
              setLogoutError("");
              void logoutDevOpsOperator().catch((logoutError: unknown) => setLogoutError(getErrorMessage(logoutError)));
            }}
          >
            Esci
          </button>
          {logoutError && <span className="devops-login-error" role="alert">{logoutError}</span>}
        </div>
      </header>

      <aside className="sidebar">
        <nav className="side-nav" aria-label="Navigazione principale">
          <button className={page === "dashboard" || (page === "ticket" && detailReturnPage === "dashboard") ? "nav-item active" : "nav-item"} onClick={() => setPage("dashboard")} aria-current={page === "dashboard" || (page === "ticket" && detailReturnPage === "dashboard") ? "page" : undefined}>
            <span className="nav-icon">⌂</span> Control Tower
          </button>
          <button className={page === "consultation" ? "nav-item active" : "nav-item"} onClick={() => setPage("consultation")} aria-current={page === "consultation" ? "page" : undefined}>
            <span className="nav-icon">▥</span> Consultazione
          </button>
          <button className={page === "history" || (page === "ticket" && detailReturnPage === "history") ? "nav-item active" : "nav-item"} onClick={() => setPage("history")} aria-current={page === "history" || (page === "ticket" && detailReturnPage === "history") ? "page" : undefined}>
            <span className="nav-icon">▤</span> Storico ticket
          </button>
          <button className={page === "servicenow" ? "nav-item active" : "nav-item"} onClick={() => setPage("servicenow")} aria-current={page === "servicenow" ? "page" : undefined}>
            <span className="nav-icon">↻</span> Coda ServiceNow
          </button>
        </nav>
      </aside>

      <main className="main-area">
        <div className="page-content">
          {(error || notice) && (page !== "dashboard" || notice) && !ticketModalOpen && (
            <div className={error ? "message error-message" : "message success-message"} role="status">
              <span>{error || notice}</span>
              <button onClick={() => { setError(""); setNotice(""); }} aria-label="Chiudi messaggio">×</button>
            </div>
          )}

          {page === "dashboard" && (
            <Dashboard
              error={error}
              attentionTickets={attentionTickets}
              allTickets={allOperationalTickets}
              sogeiTicketUrlBase={configuration?.sogeiTicketUrlBase ?? ""}
              loading={loading}
              lastUpdatedAt={lastUpdatedAt}
              includeCompletedTickets={includeCompletedTickets}
              onIncludeCompletedTickets={setIncludeCompletedTickets}
              filters={{
                assignedGroups,
                groupCardFilters: configuration?.groupCardFilters,
                groupCardFilterModes: configuration?.groupCardFilterModes,
                distributors: distributorFilters,
                l3AssignmentGroups: l3AssignmentGroupFilters,
                l2Assignee: l2AssigneeFilter,
                l2Status: operationalStatusFilter,
                serviceNowStatus: serviceNowStatusFilter,
                serviceNowStatusCategory: serviceNowStatusCategoryFilter,
                severity: severityFilter,
                condition: conditionFilter,
                monitoringFlag: monitoringFlagFilter,
                module: moduleFilter,
                search: operationalSearch,
                onlyMine,
              }}
              view={dashboardView}
              onRefresh={() => void loadOperationalData()}
              onFilterServiceNowStatusCategory={(value) => {
                if (value === "completed" && serviceNowStatusCategoryFilter !== value) setIncludeCompletedTickets(true);
                const nextCategory = serviceNowStatusCategoryFilter === value ? "" : value;
                setServiceNowStatusCategoryFilter(nextCategory);
                if (nextCategory !== "waiting_distributor") setDistributorFilters([]);
                setServiceNowStatusFilter("");
              }}
              onFilterSeverity={setSeverityFilter}
              onOnlyMine={(value) => {
                setOnlyMine(value);
                if (value) setL2AssigneeFilter("");
              }}
              onResetFilters={() => {
                const emptyFilters = emptyOperationalFilters();
                setAssignedGroups(emptyFilters.assignedGroups);
                setDistributorFilters(emptyFilters.distributors);
                setL3AssignmentGroupFilters(emptyFilters.l3AssignmentGroups);
                setL2AssigneeFilter(emptyFilters.l2Assignee);
                setOperationalStatusFilter(emptyFilters.l2Status);
                setServiceNowStatusFilter(emptyFilters.serviceNowStatus);
                setServiceNowStatusCategoryFilter(emptyFilters.serviceNowStatusCategory);
                setSeverityFilter(emptyFilters.severity);
                setConditionFilter(emptyFilters.condition);
                setMonitoringFlagFilter(emptyFilters.monitoringFlag);
                setModuleFilter(emptyFilters.module);
                setOperationalSearch(emptyFilters.search);
                setOnlyMine(emptyFilters.onlyMine);
              }}
              onToggleAssignedGroup={(group) => {
                const nextSelection = toggleAssignedGroupSelection(assignedGroups, group);
                setAssignedGroups(nextSelection);
                if (!nextSelection.includes("L3")) setL3AssignmentGroupFilters([]);
              }}
              onToggleDistributor={(value) => setDistributorFilters((current) => toggleFilterValue(current, value))}
              onToggleL3AssignmentGroup={(value) => setL3AssignmentGroupFilters((current) => toggleFilterValue(current, value))}
              onView={setDashboardView}
              onOpen={openTicketModal}
              onAllTickets={() => { setStatusFilter(""); setPriorityFilter(""); setSearch(""); setPage("tickets"); }}
            />
          )}
          {page === "consultation" && (
            <ConsultationDashboard
              tickets={allOperationalTickets}
              loading={loading}
              error={error}
              lastUpdatedAt={lastUpdatedAt}
              onRefresh={() => void loadOperationalData()}
            />
          )}
          {page === "workflow" && <WorkflowPage />}
          {page === "tickets" && (
            <TicketList
              tickets={tickets}
              loading={loading}
              search={search}
              statusFilter={statusFilter}
              priorityFilter={priorityFilter}
              onSearch={setSearch}
              onStatus={setStatusFilter}
              onPriority={setPriorityFilter}
              onOpen={openTicket}
              onCreate={createTicket}
            />
          )}
          {(page === "history" || (page === "ticket" && detailReturnPage === "history")) && (
            <div hidden={page !== "history"}>
              <TicketHistoryPage
                tickets={historyTickets}
                loading={historyLoading}
                error={historyError}
                onOpen={openTicket}
              />
            </div>
          )}
          {page === "ticket" && selected && (
            <TicketDetailView
              ticket={selected}
              devOpsProjectUrl={configuration?.azureDevOps.projectUrl ?? ""}
              devOpsCreating={devOpsCreating}
              devOpsAuthStatus={devOpsAuthStatus}
              onCreateDevOpsItem={createDevOpsWorkItem}
              onDevOpsLogin={loginDevOpsOperator}
              onDevOpsLogout={logoutDevOpsOperator}
              onBack={() => setPage(detailReturnPage)}
              onSaveNextAction={saveNextAction}
              onVerification={saveVerification}
            />
          )}
          {page === "ticket" && !selected && <div className="empty-state">Seleziona un ticket per visualizzarne il dettaglio.</div>}
          {page === "configuration" && (
            <ConfigurationPage
              configuration={configurationDraft}
              savedConfiguration={configuration}
              history={configurationHistory}
              slaDemo={slaDemo}
              loading={configurationLoading}
              saving={configurationSaving}
              onChange={(update) => setConfigurationDraft((current) => current ? update(current) : current)}
              onSubmit={saveConfiguration}
              onReset={() => void resetConfiguration()}
            />
          )}
          {page === "servicenow" && (
            <ServiceNowSnapshotPage
              snapshot={serviceNowSnapshot}
              history={serviceNowImportHistory}
              loading={serviceNowLoading}
              historyLoading={serviceNowHistoryLoading}
              error={serviceNowError}
              notice={serviceNowNotice}
              historyError={serviceNowHistoryError}
              onImport={() => void importServiceNowSnapshot()}
              onImportLatestDownload={() => void importLatestServiceNowDownload()}
              onImportFile={(file) => void importServiceNowXlsx(file)}
              onLoadMoreHistory={() => void loadServiceNowImportHistory(serviceNowImportHistory?.imports.length ?? 0)}
            />
          )}
          {ticketModalOpen && selected && createPortal(
            <div
              className="ticket-modal-backdrop"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) closeTicketModal();
              }}
            >
              <section className="ticket-detail-modal" role="dialog" aria-modal="true" aria-labelledby="ticket-detail-title" tabIndex={-1}>
                <button className="ticket-modal-close" type="button" onClick={closeTicketModal} aria-label="Chiudi dettaglio ticket">×</button>
                <div className="ticket-modal-content">
                  {(error || notice) && (
                    <div className={error ? "message error-message" : "message success-message"} role="status">
                      <span>{error || notice}</span>
                      <button onClick={() => { setError(""); setNotice(""); }} aria-label="Chiudi messaggio">×</button>
                    </div>
                  )}
                  <TicketDetailView
                    ticket={selected}
                    modal
                    devOpsProjectUrl={configuration?.azureDevOps.projectUrl ?? ""}
                    devOpsCreating={devOpsCreating}
                    devOpsAuthStatus={devOpsAuthStatus}
                    onCreateDevOpsItem={createDevOpsWorkItem}
                    onDevOpsLogin={loginDevOpsOperator}
                    onDevOpsLogout={logoutDevOpsOperator}
                    onBack={closeTicketModal}
                    onSaveNextAction={saveNextAction}
                    onVerification={saveVerification}
                  />
                </div>
              </section>
            </div>,
            document.body,
          )}
        </div>
      </main>
    </div>
  );
}

export function OperatorLoginPage({
  loading, configured, statusError, onLogin,
}: {
  loading: boolean;
  configured: boolean;
  statusError: string;
  onLogin: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      await onLogin(username, password);
    } catch (loginError) {
      setError(getErrorMessage(loginError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="operator-login-screen">
      <section className="operator-login-card" aria-labelledby="operator-login-title">
        <div className="operator-login-brand">
          <div className="brand-mark" aria-hidden="true">N</div>
          <div>
            <strong>NOVA Ticket Control Tower</strong>
            <span>Gestione Applicativa L2</span>
          </div>
        </div>
        <h1 id="operator-login-title">{loading ? "Verifica accesso…" : "Accedi all’applicativo"}</h1>
        <p>Inserisci le credenziali dell’operatore configurate sul backend.</p>
        {statusError && <div className="message error-message" role="alert">{statusError}</div>}
        {!loading && !statusError && !configured && (
          <div className="message error-message" role="alert">
            Accesso non configurato. Imposta CONTROL_TOWER_USERNAME e CONTROL_TOWER_PASSWORD sul backend e riavvia l’API.
          </div>
        )}
        {!loading && configured && !statusError && (
          <form className="operator-login-form" onSubmit={(event) => void submitLogin(event)}>
            <label>
              Utente
              <input autoComplete="username" required value={username} onChange={(event) => setUsername(event.target.value)} />
            </label>
            <label>
              Password
              <input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            {error && <div className="message error-message" role="alert">{error}</div>}
            <button className="button button-primary" type="submit" disabled={submitting}>
              {submitting ? "Accesso in corso…" : "Accedi"}
            </button>
          </form>
        )}
      </section>
    </main>
  );
}

export function ConfigurationPage({
  configuration, savedConfiguration, history, slaDemo, loading, saving, onChange, onSubmit, onReset,
}: {
  configuration: OperationalConfiguration | null;
  savedConfiguration: OperationalConfiguration | null;
  history: OperationalConfigurationEvent[];
  slaDemo: ConfigurationResponse["slaDemo"] | null;
  loading: boolean;
  saving: boolean;
  onChange: (update: (current: OperationalConfiguration) => OperationalConfiguration) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
}) {
  const thresholdFields: Array<{
    key: keyof OperationalConfiguration["thresholds"];
    label: string;
    description: string;
    max: number;
  }> = [
    { key: "inactiveAfterHours", label: "Ticket senza attività da X ore", description: "Avviso basato sull'ultima attività registrata.", max: 720 },
    { key: "waitingL3AfterHours", label: "Ticket in attesa L3 da X ore", description: "Conta il tempo nello stato operativo di attesa L3.", max: 720 },
    { key: "waitingL2VerificationAfterHours", label: "Ticket in attesa verifica L2 da X ore", description: "Conta il tempo nello stato di verifica L2.", max: 720 },
    { key: "nextCheckReminderHours", label: "Anticipo promemoria prossimo controllo", description: "Avvisa quando il prossimo controllo è entro questa finestra.", max: 168 },
    { key: "retestOverdueGraceHours", label: "Retest pianificato scaduto", description: "Ore di tolleranza dopo l'orario pianificato prima dell'avviso.", max: 720 },
  ];
  const groupCardFilterFields = [
    { key: "assignment_group", label: "Gruppo assegnatario" },
    { key: "internal_group", label: "Gruppo interno" },
    { key: "distributor", label: "Distributore" },
  ] as const;
  const groupCardFilterModeOptions = [
    { value: "equals", label: "Valore esatto" },
    { value: "not_null", label: "Valorizzato (<> NULL)" },
    { value: "or", label: "OR" },
    { value: "and", label: "AND" },
  ] as const;

  return (
    <div className="configuration-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">REGOLE INTERNE · CONTROL TOWER</div>
          <h1>Configurazione Control Tower</h1>
          <p>Parametri modificabili per il monitoraggio operativo L2.</p>
        </div>
        <span className="demo-label">CONFIGURAZIONE PERSISTENTE</span>
      </div>

      {loading && <div className="queue-state">Caricamento configurazione…</div>}
      {!loading && !configuration && <div className="queue-state">Configurazione non disponibile.</div>}
      {!loading && configuration && (
        <>
          <form className="settings-form" onSubmit={onSubmit}>
            <section className="content-card settings-card">
              <div className="card-title"><div><span className="card-kicker">COLLEGAMENTO ESTERNO</span><h2>Ticket SOGEI</h2></div></div>
              <p className="settings-note">Inserisci l’URL base: il numero estratto da “Contratti CI” verrà aggiunto come ultimo segmento del percorso.</p>
              <label className="settings-field">
                <span>URL base ticket SOGEI</span>
                <input
                  className="settings-url-input"
                  type="url"
                  value={configuration.sogeiTicketUrlBase}
                  placeholder="https://sogei.example/ticket"
                  onChange={(event) => onChange((current) => ({ ...current, sogeiTicketUrlBase: event.target.value }))}
                />
                <small>Usa un URL http o https senza query o frammento; il numero viene aggiunto con “/”.</small>
              </label>
            </section>

            <section className="content-card settings-card">
              <div className="card-title"><div><span className="card-kicker">COLLEGAMENTO SVILUPPO</span><h2>Azure DevOps</h2></div></div>
              <p className="settings-note">Il PAT è configurato solo sul backend tramite il secret <code>AZURE_DEVOPS_PAT</code>; non inserirlo qui. Per ora è configurato un target, con collegamenti separati per ticket per supportare più DevOps in futuro.</p>
              <div className="settings-grid">
                <label className="settings-field">
                  <span>URL del progetto Azure DevOps</span>
                  <input
                    className="settings-url-input"
                    type="url"
                    value={configuration.azureDevOps.projectUrl}
                    placeholder="https://dev.azure.com/organizzazione/progetto"
                    onChange={(event) => onChange((current) => ({
                      ...current,
                      azureDevOps: { ...current.azureDevOps, projectUrl: event.target.value },
                    }))}
                  />
                </label>
                <label className="settings-field">
                  <span>Tipo work item</span>
                  <input
                    required
                    maxLength={64}
                    value={configuration.azureDevOps.workItemType}
                    onChange={(event) => onChange((current) => ({
                      ...current,
                      azureDevOps: { ...current.azureDevOps, workItemType: event.target.value },
                    }))}
                  />
                </label>
              </div>
              <h3 className="settings-subheading">Mappatura ServiceNow → Azure DevOps</h3>
              <div className="settings-grid">
                <label className="settings-field">
                  <span>Breve descrizione → Titolo · campo DevOps</span>
                  <input value={configuration.azureDevOps.fieldMappings.title} onChange={(event) => onChange((current) => ({
                    ...current,
                    azureDevOps: {
                      ...current.azureDevOps,
                      fieldMappings: { ...current.azureDevOps.fieldMappings, title: event.target.value },
                    },
                  }))} />
                </label>
                <label className="settings-field">
                  <span>Descrizione → Repro Steps · campo DevOps</span>
                  <input value={configuration.azureDevOps.fieldMappings.reproSteps} onChange={(event) => onChange((current) => ({
                    ...current,
                    azureDevOps: {
                      ...current.azureDevOps,
                      fieldMappings: { ...current.azureDevOps.fieldMappings, reproSteps: event.target.value },
                    },
                  }))} />
                </label>
                <label className="settings-field">
                  <span>Urgenza → Severity · campo DevOps</span>
                  <input value={configuration.azureDevOps.fieldMappings.severity} onChange={(event) => onChange((current) => ({
                    ...current,
                    azureDevOps: {
                      ...current.azureDevOps,
                      fieldMappings: { ...current.azureDevOps.fieldMappings, severity: event.target.value },
                    },
                  }))} />
                </label>
                <label className="settings-field">
                  <span>Tag · campo DevOps</span>
                  <input value={configuration.azureDevOps.fieldMappings.tags} onChange={(event) => onChange((current) => ({
                    ...current,
                    azureDevOps: {
                      ...current.azureDevOps,
                      fieldMappings: { ...current.azureDevOps.fieldMappings, tags: event.target.value },
                    },
                  }))} />
                </label>
                <label className="settings-field">
                  <span>Tag fissi (separati da virgola)</span>
                  <input value={configuration.azureDevOps.tags} onChange={(event) => onChange((current) => ({
                    ...current,
                    azureDevOps: { ...current.azureDevOps, tags: event.target.value },
                  }))} />
                  <small>Il numero RITM del ticket viene aggiunto automaticamente.</small>
                </label>
              </div>
              <h3 className="settings-subheading">Mappatura Urgenza → Severity</h3>
              <div className="settings-grid">
                {(["1", "2", "3", "4"] as const).map((urgency) => (
                  <label className="settings-field" key={urgency}>
                    <span>Urgenza ServiceNow {urgency}</span>
                    <input
                      required
                      maxLength={64}
                      value={configuration.azureDevOps.severityMapping[urgency]}
                      onChange={(event) => onChange((current) => ({
                        ...current,
                        azureDevOps: {
                          ...current.azureDevOps,
                          severityMapping: {
                            ...current.azureDevOps.severityMapping,
                            [urgency]: event.target.value,
                          },
                        },
                      }))}
                    />
                  </label>
                ))}
              </div>
            </section>

            <section className="content-card settings-card">
              <div className="card-title"><div><span className="card-kicker">QUADRO OPERATIVO</span><h2>Filtri delle card L1, L2 e L3</h2></div></div>
              <p className="settings-note">Per ciascun campo scegli un valore esatto, “valorizzato (&lt;&gt; NULL)”, OR oppure AND. Per OR/AND separa i valori con virgole; AND richiede che il campo contenga tutti i termini.</p>
              <div className="settings-group-filter-list">
                {ASSIGNED_GROUP_FILTERS.map((group) => (
                  <div className="settings-group-filter" key={group}>
                    <h3>{group}</h3>
                    <div className="settings-group-filter-fields">
                      {groupCardFilterFields.map(({ key, label }) => (
                        <div className="settings-group-filter-field" key={key}>
                          <strong>{label}</strong>
                          <select
                            aria-label={`Operatore ${label} per ${group}`}
                            value={configuration.groupCardFilterModes[group][key]}
                            onChange={(event) => {
                              const mode = groupCardFilterModeOptions.find(({ value }) => value === event.target.value)?.value;
                              if (!mode) return;
                              onChange((current) => ({
                                ...current,
                                groupCardFilterModes: {
                                  ...current.groupCardFilterModes,
                                  [group]: { ...current.groupCardFilterModes[group], [key]: mode },
                                },
                              }));
                            }}
                          >
                            {groupCardFilterModeOptions.map(({ value, label: modeLabel }) => (
                              <option key={value} value={value}>{modeLabel}</option>
                            ))}
                          </select>
                          <input
                            aria-label={`Valore/i ${label} per ${group}`}
                            maxLength={255}
                            disabled={configuration.groupCardFilterModes[group][key] === "not_null"}
                            required={
                              configuration.groupCardFilterModes[group][key] === "or"
                              || configuration.groupCardFilterModes[group][key] === "and"
                            }
                            placeholder="Valore singolo o separato da virgole"
                            value={configuration.groupCardFilters[group][key]}
                            onChange={(event) => onChange((current) => ({
                              ...current,
                              groupCardFilters: {
                                ...current.groupCardFilters,
                                [group]: {
                                  ...current.groupCardFilters[group],
                                  [key]: event.target.value,
                                },
                              },
                            }))}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="content-card settings-card">
              <div className="card-title"><div><span className="card-kicker">CONTROLLO OPERATIVO · L2</span><h2>Soglie operative L2</h2></div></div>
              <p className="settings-note">Queste soglie sono regole operative interne della Control Tower e non rappresentano SLA contrattuali.</p>
              <div className="settings-grid">
                {thresholdFields.map(({ key, label, description, max }) => (
                  <label className="settings-field" key={key}>
                    <span>{label}</span>
                    <div className="settings-input-wrap">
                      <input
                        type="number"
                        required
                        min="0"
                        max={max}
                        step="0.5"
                        value={Number.isFinite(configuration.thresholds[key]) ? configuration.thresholds[key] : ""}
                        onChange={(event) => {
                          const value = event.target.value === "" ? Number.NaN : Number(event.target.value);
                          onChange((current) => ({
                            ...current,
                            thresholds: { ...current.thresholds, [key]: value },
                          }));
                        }}
                      />
                      <span>ore</span>
                    </div>
                    <small>{description} Limite: 0–{max} ore.</small>
                  </label>
                ))}
              </div>
            </section>

            <section className="content-card settings-card">
              <div className="card-title"><div><span className="card-kicker">ORDINAMENTO CODA · L2</span><h2>Priorità operativa interna</h2></div></div>
              <p className="settings-note">La priorità operativa interna viene utilizzata esclusivamente per ordinare la coda L2. Non modifica la priorità o la severity ufficiale del ticket ServiceNow.</p>
              <div className="settings-grid weight-grid">
                {MONITORING_FLAGS.map((flag) => (
                  <label className="settings-field" key={flag}>
                    <span>{weightLabels[flag]}</span>
                    <div className="settings-input-wrap">
                      <input
                        type="number"
                        required
                        min="0"
                        max="1000"
                        step="1"
                        value={Number.isFinite(configuration.attentionScoreWeights[flag]) ? configuration.attentionScoreWeights[flag] : ""}
                        onChange={(event) => {
                          const value = event.target.value === "" ? Number.NaN : Number(event.target.value);
                          onChange((current) => ({
                            ...current,
                            attentionScoreWeights: { ...current.attentionScoreWeights, [flag]: value },
                          }));
                        }}
                      />
                      <span>punti</span>
                    </div>
                    <small>Limite: 0–1000 punti.</small>
                  </label>
                ))}
              </div>
              <div className="score-example" aria-label="Esempio informativo di calcolo">
                <strong>Esempio informativo — Ticket esempio</strong>
                <div><span>SLA a rischio</span><b>+30</b></div>
                <div><span>Azione scaduta</span><b>+30</b></div>
                <div><span>Attesa L3</span><b>+20</b></div>
                <div className="score-total"><span>Priorità operativa interna</span><b>80</b></div>
                <small>Solo a scopo informativo: lo score effettivo è la somma deterministica dei pesi configurati per i flag attivi.</small>
              </div>
            </section>

            <div className="settings-actions">
              <span>Ultimo aggiornamento: {formatDate(savedConfiguration?.updatedAt)}</span>
              <button className="button button-secondary" type="button" onClick={onReset} disabled={saving}>Ripristina valori predefiniti</button>
              <button className="button button-primary" type="submit" disabled={saving}>{saving ? "Salvataggio…" : "Salva configurazione"}</button>
            </div>
          </form>

          <section className="content-card settings-card">
            <div className="card-title"><div><span className="card-kicker">SOLO LETTURA</span><h2>SLA nell'MVP</h2></div><span className="demo-label">SLA DEMO - NON CONTRATTUALE</span></div>
            <p className="settings-note">Gli SLA presenti nell'MVP sono esclusivamente dimostrativi e non sono modificabili da questa pagina. Gli SLA ufficiali dovranno essere valutati e, se possibile, acquisiti da ServiceNow.</p>
            {slaDemo && (
              <div className="sla-demo-readonly">
                {(Object.entries(slaDemo.targetHours) as Array<[SlaLevel, number]>).map(([level, hours]) => (
                  <div key={level}><span>{level}</span><b>{hours} ore</b></div>
                ))}
                <div><span>Soglia rischio DEMO</span><b>{slaDemo.riskThresholdPercent}%</b></div>
                <div><span>Fuso orario demo</span><b>{slaDemo.timezone}</b></div>
              </div>
            )}
          </section>

          <section className="content-card settings-card">
            <div className="card-title"><div><span className="card-kicker">AUDIT · CONFIGURAZIONE</span><h2>Modifiche recenti</h2></div><span className="small-id">{history.length} eventi</span></div>
            {history.length === 0 ? <p className="settings-note">Nessuna modifica registrata.</p> : (
              <div className="configuration-history">
                {history.map((event) => (
                  <details key={event.id}>
                    <summary>{formatDate(event.createdAt)} · {event.actor}</summary>
                    <div className="history-values">
                      <div><b>Valori precedenti</b><pre>{JSON.stringify(event.previousConfiguration, null, 2)}</pre></div>
                      <div><b>Nuovi valori</b><pre>{JSON.stringify(event.newConfiguration, null, 2)}</pre></div>
                    </div>
                  </details>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export function WorkflowPage() {
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">CONTROL TOWER · PROCEDURA</div>
          <h1>Flusso operativo</h1>
          <p>Passaggi L2, L3 e SOGEI fino alla verifica finale e chiusura ServiceNow.</p>
        </div>
      </div>
      <section className="workflow-page" aria-label="Flusso operativo L2, L3 e SOGEI">
        <div className="workflow-steps">
          <article>
            <h3>1 · L2 — test in sviluppo</h3>
            <p><b>Esito OK:</b> TCS tag OK e CLOSED; DevOps SOGEI RESOLVED e avvisa il segnalante.</p>
            <p><b>ServiceNow:</b> Attesa Distributore, Teleconsys Spa, ID ticket SOGEI.</p>
            <p><b>Esito KO:</b> TCS tag KO e stato NEW.</p>
          </article>
          <article>
            <h3>2 · L3 — package e collaudo</h3>
            <p>Il developer rilascia su collaudo IAC e integrato; TCS tag <code>in_test_ads</code> e data rilascio.</p>
            <p>ServiceNow: distributore Teleconsys Spa → SOGEI; gruppo interno NOVA L3 ADS → SOGEI ADS.</p>
            <p>SOGEI riceve la notifica per il rilascio.</p>
          </article>
          <article>
            <h3>3 · SOGEI — validazione e produzione</h3>
            <p>ServiceNow: distributore SOGEI → CAPGEMINI; gruppo interno SOGEI ADS → NOVA L3 ADS.</p>
            <p>Il valore CAPGEMINI è indicato nel flusso come da definire.</p>
          </article>
          <article>
            <h3>4 · L2 — verifica finale</h3>
            <p>Individua CAPGEMINI e testa in validazione.</p>
            <p><b>Solo con esito OK:</b> DevOps SOGEI CLOSED e ServiceNow COMPLETATO.</p>
            <p><b>Esito KO:</b> gestione non specificata nel flusso ricevuto.</p>
          </article>
        </div>
        <p className="workflow-warning">
          CLOSED su DevOps TCS dopo il test in sviluppo non significa COMPLETATO su ServiceNow: la chiusura arriva dopo l’esito OK della verifica finale L2.
        </p>
      </section>
    </>
  );
}

export function Dashboard({
  error, attentionTickets, allTickets, loading, lastUpdatedAt, filters, view, includeCompletedTickets,
  sogeiTicketUrlBase = "",
  onRefresh, onToggleAssignedGroup, onFilterServiceNowStatusCategory, onFilterSeverity,
  onToggleDistributor, onToggleL3AssignmentGroup, onOnlyMine, onResetFilters, onView, onOpen, onAllTickets, onIncludeCompletedTickets,
}: {
  error: string;
  attentionTickets: MonitoredTicket[];
  allTickets: MonitoredTicket[];
  loading: boolean;
  lastUpdatedAt: string | null;
  filters: OperationalFilters;
  view: DashboardView;
  includeCompletedTickets: boolean;
  sogeiTicketUrlBase?: string;
  onRefresh: () => void;
  onToggleAssignedGroup: (group: AssignedGroupFilter) => void;
  onFilterServiceNowStatusCategory: (value: ServiceNowStatusCardKey) => void;
  onToggleDistributor: (value: string) => void;
  onToggleL3AssignmentGroup: (value: string) => void;
  onFilterSeverity: (value: string) => void;
  onOnlyMine: (value: boolean) => void;
  onResetFilters: () => void;
  onView: (value: DashboardView) => void;
  onOpen: (id: number) => void;
  onAllTickets: () => void;
  onIncludeCompletedTickets: (value: boolean) => void;
}) {
  const countedTickets = useMemo(
    () => includeCompletedTickets
      ? allTickets
      : allTickets.filter((ticket) => !isCompletedTicket(ticket)),
    [allTickets, includeCompletedTickets],
  );
  const serviceNowStatusCounts = useMemo(() => {
    const counts = Object.fromEntries(SERVICENOW_STATUS_CARDS.map(({ key }) => [key, 0])) as Record<
      (typeof SERVICENOW_STATUS_CARDS)[number]["key"],
      number
    >;
    for (const ticket of countedTickets) {
      const key = getServiceNowStatusCardKey(ticket.servicenow_status);
      if (key) counts[key] += 1;
    }
    return counts;
  }, [countedTickets]);
  const severityDistribution = useMemo(() => getSeverityDistribution(countedTickets), [countedTickets]);
  const options = useMemo(() => {
    const tickets = allTickets;
    return [...new Set(tickets
      .filter((ticket) => getServiceNowStatusCardKey(ticket.servicenow_status) === "waiting_distributor")
      .map((ticket) => ticket.distributor.trim())
      .filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));
  }, [allTickets]);
  const l3AssignmentGroups = useMemo(() => {
    const l3Tickets = filterOperationalTickets(allTickets, {
      ...emptyOperationalFilters(),
      assignedGroups: ["L3"],
      groupCardFilters: filters.groupCardFilters,
      groupCardFilterModes: filters.groupCardFilterModes,
    }, true);
    return [...new Set(l3Tickets.map((ticket) => ticket.assignment_group.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "it"));
  }, [allTickets, filters.groupCardFilters, filters.groupCardFilterModes]);
  const visibleTickets = useMemo(
    () => filterOperationalTickets(
      view === "all" || includeCompletedTickets ? allTickets : attentionTickets,
      filters,
      includeCompletedTickets,
    ),
    [allTickets, attentionTickets, filters, includeCompletedTickets, view],
  );
  const assignedGroupCounts = useMemo(
    () => Object.fromEntries(ASSIGNED_GROUP_FILTERS.map((group) => [
      group,
      filterOperationalTickets(allTickets, {
        ...emptyOperationalFilters(),
        assignedGroups: [group],
        groupCardFilters: filters.groupCardFilters,
        groupCardFilterModes: filters.groupCardFilterModes,
      }).length,
    ])) as Record<AssignedGroupFilter, number>,
    [allTickets, filters.groupCardFilters],
  );
  const groups = useMemo(() => groupOperationalTickets(visibleTickets), [visibleTickets]);
  const sections: Array<{ key: QueueSection; title: string; description: string }> = [
    { key: "urgent", title: "URGENTI", description: "SLA DEMO, verifiche KO, azioni e retest scaduti" },
    { key: "verify", title: "DA VERIFICARE", description: "Verifiche L2, retest e prossimi controlli" },
    { key: "monitor", title: "DA MONITORARE", description: "Attese L3 e ticket inattivi" },
    { key: "plan", title: "DA PIANIFICARE", description: "Prossima azione mancante o pianificazione incompleta" },
    { key: "regular", title: "REGOLARI", description: "Nessun flag di attenzione attivo" },
  ];

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">CONTROL TOWER · VISTA COMPLESSIVA</div>
          <h1>Quadro operativo</h1>
          <p>Ticket aperti, gruppi assegnatari e priorità di presidio in un’unica vista.</p>
        </div>
        <div className="dashboard-actions">
          <label className="dashboard-completed-toggle">
            <input
              type="checkbox"
              role="switch"
              aria-label="Includi ticket completati nei conteggi del quadro operativo"
              checked={includeCompletedTickets}
              onChange={(event) => onIncludeCompletedTickets(event.target.checked)}
            />
            <span>Includi ticket completati</span>
          </label>
            <label className="dashboard-completed-toggle">
              <input
                type="checkbox"
                aria-label="Solo le mie attività"
                checked={filters.onlyMine}
                onChange={(event) => onOnlyMine(event.target.checked)}
              />
              <span>Solo le mie attività</span>
            </label>
          <button className="button button-secondary" onClick={onAllTickets}>Apri elenco ticket <span>→</span></button>
            <button className="button button-secondary" onClick={onResetFilters}>Azzera filtri</button>
          <button className="button button-primary" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            {loading ? "Aggiornamento…" : "Aggiorna dati"}
          </button>
        </div>
      </div>

      <section className="assigned-groups" aria-label="Filtri per gruppi assegnatari">
        <div className="service-status-grid assigned-group-grid" role="group" aria-label="Seleziona gruppi assegnatari">
          {ASSIGNED_GROUP_FILTERS.map((group) => {
            const selected = filters.assignedGroups.includes(group);
            const description = group === "L3"
              ? "NOVA L3 ADS · Gruppo Interno"
              : `ASSISTENZA NOVA ${group} ADS · Gruppo Assegnatario`;
            return (
              <button
                type="button"
                key={group}
                className={`service-status-card assigned-group-card${selected ? " selected" : ""}`}
                aria-pressed={selected}
                onClick={() => onToggleAssignedGroup(group)}
              >
                <span className="service-status-copy"><strong>{group}</strong><span>{description}</span></span>
                <strong>{assignedGroupCounts[group]}</strong>
              </button>
            );
          })}
        </div>
        {filters.assignedGroups.includes("L3") && (
          <div className="dashboard-value-filters" role="group" aria-label="Filtra L3 per gruppo assegnatario">
            <span>Gruppi assegnatari</span>
            <div className="dashboard-value-badges">
              {l3AssignmentGroups.length ? l3AssignmentGroups.map((group) => (
                <button
                  type="button"
                  className={`dashboard-value-badge${filters.l3AssignmentGroups.includes(group) ? " selected" : ""}`}
                  key={group}
                  aria-pressed={filters.l3AssignmentGroups.includes(group)}
                  onClick={() => onToggleL3AssignmentGroup(group)}
                >
                  {group}
                </button>
              )) : <span className="dashboard-value-empty">Nessun gruppo assegnatario disponibile</span>}
            </div>
          </div>
        )}
      </section>

      <section className="service-status-overview" aria-label="Filtri per stato ServiceNow">
        <div className="service-status-grid">
          {SERVICENOW_STATUS_CARDS.map(({ key, label, description }) => (
            <button
              type="button"
              className={`service-status-card service-status-${key}${filters.serviceNowStatusCategory === key ? " selected" : ""}`}
              key={key}
              aria-pressed={filters.serviceNowStatusCategory === key}
              onClick={() => onFilterServiceNowStatusCategory(key)}
            >
              <span className="service-status-copy"><strong>{label}</strong><span>{description}</span></span>
              <strong>{loading ? "—" : serviceNowStatusCounts[key]}</strong>
            </button>
          ))}
        </div>
        {filters.serviceNowStatusCategory === "waiting_distributor" && (
          <div className="dashboard-value-filters" role="group" aria-label="Filtra attesa distributore">
            <span>Distributori</span>
            <div className="dashboard-value-badges">
              {options.length ? options.map((distributor) => (
                <button
                  type="button"
                  className={`dashboard-value-badge${filters.distributors.includes(distributor) ? " selected" : ""}`}
                  key={distributor}
                  aria-pressed={filters.distributors.includes(distributor)}
                  onClick={() => onToggleDistributor(distributor)}
                >
                  {distributor}
                </button>
              )) : <span className="dashboard-value-empty">Nessun distributore disponibile</span>}
            </div>
          </div>
        )}
      </section>

      <section className="severity-overview" aria-label="Filtri per severità">
        {severityDistribution.length ? (
          <div className="service-status-grid severity-status-grid" role="group" aria-label="Filtra per severità">
            {severityDistribution.map(({ severity, count }, index) => (
              <button
                type="button"
                className={`service-status-card severity-status-card severity-status-${index % 4}${filters.severity === severity ? " selected" : ""}`}
                key={severity}
                aria-pressed={filters.severity === severity}
                aria-label={`Filtra per severità ${severity}: ${count} ticket`}
                onClick={() => onFilterSeverity(filters.severity === severity ? "" : severity)}
              >
                <span className="service-status-copy"><strong>{severity}</strong></span>
                <strong>{count}</strong>
              </button>
            ))}
          </div>
        ) : (
          <p className="severity-empty">Nessun dato di severità disponibile.</p>
        )}
      </section>

      <div className="section-heading queue-heading">
        <div><h2>Coda attività</h2><span className="section-subtitle">{lastUpdatedAt ? `Ultimo aggiornamento riuscito: ${formatDate(lastUpdatedAt)}` : "Dati non ancora aggiornati"}</span></div>
        <div className="view-switch" role="group" aria-label="Vista della coda">
          <button className={view === "grouped" ? "selected" : ""} aria-pressed={view === "grouped"} onClick={() => onView("grouped")}>Raggruppata</button>
          <button className={view === "all" ? "selected" : ""} aria-pressed={view === "all"} onClick={() => onView("all")}>Tutta la coda</button>
        </div>
      </div>
      <p className="results-count operational-results" aria-live="polite">{visibleTickets.length} {visibleTickets.length === 1 ? "risultato" : "risultati"}</p>
      {loading && <div className="queue-state" role="status">Caricamento delle attività…</div>}
      {!loading && error && <div className="queue-state queue-state-error" role="alert">{error}</div>}
      {!loading && !error && visibleTickets.length === 0 && (
        <div className="queue-state" role="status">Nessun ticket corrisponde ai filtri selezionati.</div>
      )}
      {!loading && !error && visibleTickets.length > 0 && (view === "all" ? (
        <section className="all-queue-list" aria-label="Tutta la coda">
          {sortByOperationalAttention(visibleTickets).map((ticket) => (
            <OperationalTicketCard key={ticket.id} ticket={ticket} section={getQueueSection(ticket)} onOpen={onOpen} sogeiTicketUrlBase={sogeiTicketUrlBase} />
          ))}
        </section>
      ) : (
        <div className="operational-sections">
          {sections.filter(({ key }) => groups[key].length > 0).map(({ key, title, description }) => (
            <section className="operational-section" key={key} aria-labelledby={`section-${key}`}>
              <div className="operational-section-heading"><div><h3 id={`section-${key}`}>{title}</h3><p>{description}</p></div><span>{groups[key].length}</span></div>
              <div className="operational-card-list">{groups[key].map((ticket) => (
                <OperationalTicketCard key={ticket.id} ticket={ticket} section={key} onOpen={onOpen} sogeiTicketUrlBase={sogeiTicketUrlBase} />
              ))}</div>
            </section>
          ))}
        </div>
      ))}
    </>
  );
}

function OperationalTicketCard({
  ticket, section, onOpen, sogeiTicketUrlBase,
}: {
  ticket: MonitoredTicket;
  section: QueueSection;
  onOpen: (id: number) => void;
  sogeiTicketUrlBase: string;
}) {
  const serviceNowState = SERVICENOW_STATUS_CARDS.find(
    ({ key }) => key === getServiceNowStatusCardKey(ticket.servicenow_status),
  );
  const condition = getTicketCondition(ticket);
  const conditionStyle = getTicketConditionStyle(condition);
  const attentionReason = ticket.attention_reasons[0];
  const sogeiReference = getSogeiTicketReference(ticket.contracts_ci, sogeiTicketUrlBase);
  return (
    <article className={`operational-ticket ticket-${section}`}>
      <div className="ticket-card-head">
        <div className="ticket-card-states">
          <span className="servicenow-status">{serviceNowState?.label ?? (ticket.servicenow_status || "Non importato")}</span>
          <span className={`servicenow-status ticket-condition-badge${conditionStyle}`}>{condition}</span>
          <span className={priorityClass(ticket.urgency)}>{formatUrgency(ticket.urgency)}</span>
        </div>
        <button className="ticket-open-link" onClick={() => onOpen(ticket.id)} aria-label={`Apri dettaglio ${ticket.number}`}>Dettaglio <span aria-hidden="true">→</span></button>
      </div>
      <div className="ticket-card-main">
        <section className="ticket-card-identity" aria-label="Identità ticket">
          <strong>{ticket.number}</strong>
          <h4>{ticket.title}</h4>
          {ticket.nova_module && <span className="ticket-module">{ticket.nova_module}</span>}
          <div className="ticket-card-routing">
            <span><b>Gruppo</b>{ticket.assignment_group || "Non assegnato"}</span>
            {ticket.internal_group && <span><b>Gruppo interno L3</b>{ticket.internal_group}</span>}
            {ticket.distributor && <span><b>Distributore</b>{ticket.distributor}</span>}
            <span><b>Assegnato a (ServiceNow)</b>{ticket.servicenow_assigned_to || "—"}</span>
            {sogeiReference && (
              <span className="ticket-sogei-id">
                <b>ID SOGEI</b>
                {sogeiReference.url
                  ? <a href={sogeiReference.url} target="_blank" rel="noopener noreferrer">{sogeiReference.id}</a>
                  : sogeiReference.id}
              </span>
            )}
          </div>
        </section>
        <section className="ticket-card-next-step" aria-label="Prossimo passo operativo">
          <div className="ticket-card-next-heading">
            <strong>Prossima azione</strong>
            {attentionReason && (
              <span className="ticket-card-alert" title={ticket.attention_reasons.join("; ")}>
                {attentionReason}{ticket.attention_reasons.length > 1 ? ` +${ticket.attention_reasons.length - 1}` : ""}
              </span>
            )}
          </div>
          <p>{getFlowNextAction(ticket)}</p>
          <div className="ticket-card-next-meta">
            <span><b>Responsabile</b>{ticket.next_action_owner || "—"}</span>
            <span><b>Prossimo controllo</b>{formatDate(ticket.next_check_at)}</span>
          </div>
        </section>
      </div>
    </article>
  );
}

export function TicketHistoryPage({
  tickets, loading, error, onOpen,
}: {
  tickets: ClosedTicketHistoryEntry[];
  loading: boolean;
  error: string;
  onOpen: (id: number) => void;
}) {
  const [filters, setFilters] = useState<TicketHistoryFilters>(emptyTicketHistoryFilters);
  const [timeRange, setTimeRange] = useState("all");
  const visibleTickets = useMemo(() => filterClosedTicketHistory(tickets, filters), [filters, tickets]);
  const modules = [...new Set(tickets.map((ticket) => ticket.nova_module).filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));
  const severities = [...new Set(tickets.map((ticket) => ticket.severity).filter(Boolean))].sort();
  const assignees = [...new Set(tickets.map((ticket) => ticket.l2_assignee).filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));
  const categories = [...new Set(tickets.flatMap((ticket) => [ticket.category, ticket.subcategory]).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "it"));
  const updateFilter = <K extends keyof TicketHistoryFilters>(key: K, value: TicketHistoryFilters[K]) => {
    setFilters((current) => ({ ...current, [key]: value }));
  };
  const dateValue = (date: Date) => [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
  const selectRange = (days: number | null) => {
    setTimeRange(days === null ? "all" : String(days));
    if (days === null) {
      setFilters((current) => ({ ...current, closedFrom: "", closedTo: "" }));
      return;
    }
    const today = new Date();
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    from.setDate(from.getDate() - days + 1);
    setFilters((current) => ({
      ...current,
      closedFrom: dateValue(from),
      closedTo: dateValue(today),
    }));
  };
  const resetFilters = () => {
    setFilters(emptyTicketHistoryFilters());
    setTimeRange("all");
  };

  return (
    <div className="history-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">CONSULTAZIONE · SUPPORTO OPERATIVO L2</div>
          <h1>Storico ticket chiusi</h1>
          <p>Ricerca interventi già gestiti, con verifiche e tracciabilità consultabili nel dettaglio.</p>
        </div>
        <span className="demo-label">SOLA LETTURA</span>
      </div>

      <section className="history-filters" aria-label="Ricerca e filtri storico ticket">
        <label className="history-search">Ricerca testuale
          <input
            type="search"
            value={filters.search}
            onChange={(event) => updateFilter("search", event.target.value)}
            placeholder="Numero, titolo, descrizione o modulo…"
          />
        </label>
        <div className="history-date-filters">
          <span>Data di chiusura</span>
          <div className="history-quick-filters" role="group" aria-label="Intervallo rapido di chiusura">
            {[["7", "Ultimi 7 giorni"], ["30", "Ultimi 30 giorni"], ["90", "Ultimi 90 giorni"]].map(([value, label]) => (
              <button key={value} type="button" className={timeRange === value ? "selected" : ""}
                aria-pressed={timeRange === value} onClick={() => selectRange(Number(value))}>{label}</button>
            ))}
            <button type="button" className={timeRange === "all" ? "selected" : ""} aria-pressed={timeRange === "all"}
              onClick={() => selectRange(null)}>Tutti</button>
            <button type="button" className={timeRange === "custom" ? "selected" : ""} aria-pressed={timeRange === "custom"}
              onClick={() => {
                setTimeRange("custom");
                setFilters((current) => ({ ...current, closedFrom: "", closedTo: "" }));
              }}>Intervallo personalizzato</button>
          </div>
          <div className="history-date-inputs">
            <label>Chiuso dal<input type="date" value={filters.closedFrom} onChange={(event) => {
              updateFilter("closedFrom", event.target.value);
              setTimeRange("custom");
            }} /></label>
            <label>Chiuso al<input type="date" value={filters.closedTo} onChange={(event) => {
              updateFilter("closedTo", event.target.value);
              setTimeRange("custom");
            }} /></label>
          </div>
        </div>
        <label>Modulo NOVA
          <select value={filters.module} onChange={(event) => updateFilter("module", event.target.value)}>
            <option value="">Tutti i moduli</option>{modules.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Severity
          <select value={filters.severity} onChange={(event) => updateFilter("severity", event.target.value)}>
            <option value="">Tutte</option>{severities.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Assegnatario L2
          <select value={filters.assignee} onChange={(event) => updateFilter("assignee", event.target.value)}>
            <option value="">Tutti</option>{assignees.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Classificazione / categoria
          <select value={filters.category} onChange={(event) => updateFilter("category", event.target.value)}>
            <option value="">Tutte</option>{categories.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Esito ultima verifica
          <select value={filters.verificationOutcome} onChange={(event) => updateFilter("verificationOutcome", event.target.value)}>
            <option value="">Tutti gli esiti</option><option value="OK">OK</option><option value="KO">KO</option>
          </select>
        </label>
        <button className="button button-secondary history-reset" type="button" onClick={resetFilters}>Azzera filtri</button>
      </section>

      <p className="results-count history-results" aria-live="polite">
        {loading ? "Caricamento…" : `${visibleTickets.length} ${visibleTickets.length === 1 ? "risultato" : "risultati"}`}
      </p>
      {loading && <div className="queue-state" role="status">Caricamento dello storico…</div>}
      {!loading && error && <div className="queue-state queue-state-error" role="alert">{error}</div>}
      {!loading && !error && visibleTickets.length === 0 && (
        <div className="queue-state" role="status">
          {tickets.length === 0 ? "Non ci sono ticket chiusi nello storico." : "Nessun ticket corrisponde ai filtri selezionati."}
        </div>
      )}
      {!loading && !error && visibleTickets.length > 0 && (
        <section className="history-results-list" aria-label="Ticket chiusi">
          {visibleTickets.map((ticket) => (
            <article className="operational-ticket ticket-regular history-ticket-card" key={ticket.id}>
              <div className="ticket-card-head">
                <div className="ticket-card-states">
                  <span className="servicenow-status">{ticket.servicenow_status || "Stato non disponibile"}</span>
                  <span className="servicenow-status ticket-condition-badge ticket-condition-closed">TICKET CHIUSO</span>
                  <span className="severity-badge">Severity {ticket.severity || "—"}</span>
                </div>
                <button
                  type="button"
                  className="ticket-open-link"
                  aria-label={`Apri dettaglio ${ticket.number}`}
                  onClick={() => onOpen(ticket.id)}
                >
                  Dettaglio <span aria-hidden="true">→</span>
                </button>
              </div>
              <div className="ticket-card-main history-ticket-main">
                <section className="ticket-card-identity" aria-label="Identità ticket">
                  <strong>{ticket.number}</strong>
                  <h4>{ticket.title}</h4>
                  {ticket.nova_module && <span className="ticket-module">{ticket.nova_module}</span>}
                  <p className="history-ticket-description">{ticket.description}</p>
                </section>
                <section className="ticket-card-next-step history-ticket-summary" aria-label="Riepilogo storico ticket">
                  <div className="ticket-card-next-heading"><strong>Dati e verifiche</strong></div>
                  <div className="history-ticket-facts">
                    <div><span>Categoria</span><b>{[ticket.category, ticket.subcategory].filter(Boolean).join(" / ") || "—"}</b></div>
                    <div><span>Assegnatario L2</span><b>{ticket.l2_assignee || "—"}</b></div>
                    <div><span>Data apertura</span><b>{formatDate(ticket.opened_at)}</b></div>
                    <div><span>Data chiusura</span><b>{formatDate(ticket.closed_at)}</b></div>
                    <div><span>Ultima verifica L2</span><b>
                      {ticket.latest_verification_outcome
                        ? `${ticket.latest_verification_outcome} · ${formatDate(ticket.latest_verification_at)}`
                        : "Nessuna verifica disponibile"}
                    </b></div>
                    {ticket.latest_verification_notes && <div className="history-verification-notes"><span>Esito ultima verifica</span><b>{ticket.latest_verification_notes}</b></div>}
                    {(ticket.l3_group || ticket.ado_id) && <div><span>Riferimento L3</span><b>{[ticket.l3_group, ticket.ado_id].filter(Boolean).join(" · ")}</b></div>}
                  </div>
                </section>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}

export function TicketList({
  tickets, loading, search, statusFilter, priorityFilter, onSearch, onStatus, onPriority, onOpen, onCreate,
}: {
  tickets: Ticket[];
  loading: boolean;
  search: string;
  statusFilter: string;
  priorityFilter: string;
  onSearch: (value: string) => void;
  onStatus: (value: string) => void;
  onPriority: (value: string) => void;
  onOpen: (id: number) => void;
  onCreate: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <>
      <div className="page-heading">
        <div><div className="eyebrow">GESTIONE OPERATIVA</div><h1>Ticket NOVA</h1><p>Ricerca e monitora le segnalazioni ServiceNow assegnate al team L2.</p></div>
        <span className="demo-label">CONTROL TOWER · NON SOSTITUISCE SERVICENOW</span>
      </div>
      <details className="create-panel">
        <summary><span className="plus">+</span> Inserisci ticket</summary>
        <form className="form-grid create-form" onSubmit={onCreate}>
          <Field label="Numero ServiceNow" name="number" required />
          <Field label="Titolo" name="title" required />
          <Field label="Sede" name="site" required />
          <Field label="Modulo NOVA" name="nova_module" required />
          <Field label="Funzione" name="function_name" required />
          <Field label="Segnalante" name="reporter" required />
          <label className="field">Data apertura<input type="datetime-local" name="opened_at" defaultValue={dateTimeLocal(new Date())} required /></label>
          <Field label="Categoria" name="category" required />
          <Field label="Sottocategoria" name="subcategory" required />
          <Field label="Ambiente" name="environment" required defaultValue="Produzione" />
          <Field label="Impatto" name="impact" required defaultValue="Medio" />
          <Field label="Urgenza" name="urgency" required defaultValue="Media" />
          <SelectField label="Priorità" name="priority" options={priorityOptions} defaultValue="3 - Moderate" />
          <Field label="Severity" name="severity" required defaultValue="S3" />
          <Field label="Assegnatario L2" name="l2_assignee" required />
          <label className="field field-wide">Descrizione<textarea name="description" rows={3} required /></label>
          <div className="form-actions"><button className="button button-primary" type="submit">Crea ticket locale</button><span>Verrà aggiunto senza collegamenti esterni.</span></div>
        </form>
      </details>

      <div className="ticket-toolbar">
        <div className="search-box"><span>⌕</span><input aria-label="Cerca ticket" placeholder="Cerca numero, titolo, gruppo o assegnatario…" value={search} onChange={(event) => onSearch(event.target.value)} /></div>
        <select aria-label="Filtra per stato di monitoraggio L2" value={statusFilter} onChange={(event) => onStatus(event.target.value)}>
          <option value="">Tutti gli stati</option>
          {TICKET_STATUSES.map((status) => <option value={status} key={status}>{STATUS_LABELS[status]}</option>)}
        </select>
        <select aria-label="Filtra per priorità" value={priorityFilter} onChange={(event) => onPriority(event.target.value)}>
          <option value="">Tutte le priorità</option>
          {priorityOptions.map((priority) => <option value={priority} key={priority}>{priority}</option>)}
        </select>
        <span className="results-count">{tickets.length} ticket</span>
      </div>
      <div className="table-card">
        <div className="table-scroll">
          <table>
            <thead><tr><th>Ticket</th><th>Stato ServiceNow</th><th>Condizione</th><th>ID SOGEI</th><th>Priorità</th><th>Gruppo assegnatario</th><th>Gruppo interno</th><th>Assegnatario</th><th>Prossima verifica</th><th></th></tr></thead>
            <tbody>
              {tickets.map((ticket) => {
                const condition = getTicketCondition(ticket);
                const sogeiReference = getSogeiTicketReference(ticket.contracts_ci, "");
                return (
                  <tr key={ticket.id} onClick={() => onOpen(ticket.id)} tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter") onOpen(ticket.id); }}>
                    <td><b className="ticket-number">{ticket.number}</b><span className="ticket-title">{ticket.title}</span></td>
                    <td><span className="servicenow-status">{ticket.servicenow_status}</span></td>
                    <td><span className={`servicenow-status ticket-condition-badge${getTicketConditionStyle(condition)}`}>{condition}</span></td>
                    <td>{sogeiReference?.id ?? "—"}</td>
                    <td><span className={priorityClass(ticket.priority)}>{ticket.priority}</span></td>
                    <td>{ticket.assignment_group || "—"}</td>
                    <td>{ticket.internal_group || "—"}</td>
                    <td>{ticket.l2_assignee}</td>
                    <td>{formatDate(ticket.next_check_at)}</td>
                    <td className="row-arrow">→</td>
                  </tr>
                );
              })}
              {!loading && tickets.length === 0 && <tr><td colSpan={10} className="table-empty">Nessun ticket corrisponde ai filtri.</td></tr>}
              {loading && <tr><td colSpan={10} className="table-empty">Caricamento ticket…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function Field({
  label, name, required = false, defaultValue = "",
}: {
  label: string;
  name: string;
  required?: boolean;
  defaultValue?: string;
}) {
  return <label className="field">{label}<input name={name} defaultValue={defaultValue} required={required} /></label>;
}

function SelectField({
  label, name, options, defaultValue,
}: {
  label: string;
  name: string;
  options: string[];
  defaultValue: string;
}) {
  return <label className="field">{label}<select name={name} defaultValue={defaultValue}>{options.map((option) => <option key={option}>{option}</option>)}</select></label>;
}

export function TicketDetailView({
  ticket, onBack, onSaveNextAction, onVerification, modal = false,
  onCreateDevOpsItem, devOpsCreating = false, devOpsProjectUrl = "",
  devOpsAuthStatus, onDevOpsLogin, onDevOpsLogout,
}: {
  ticket: TicketDetail;
  onBack: () => void;
  onSaveNextAction: (event: FormEvent<HTMLFormElement>) => void;
  onVerification: (event: FormEvent<HTMLFormElement>) => void;
  modal?: boolean;
  onCreateDevOpsItem?: () => Promise<void>;
  devOpsCreating?: boolean;
  devOpsProjectUrl?: string;
  devOpsAuthStatus?: {
    loading: boolean;
    required: boolean;
    configured: boolean;
    authenticated: boolean;
  };
  onDevOpsLogin?: (username: string, password: string) => Promise<void>;
  onDevOpsLogout?: () => Promise<void>;
}) {
  const canVerify = ticket.l2_monitoring_status === "awaiting_l2_verification" || ticket.l2_monitoring_status === "retest_planned";
  const readOnly = ticket.l2_monitoring_status === "closed";
  const [devOpsUsername, setDevOpsUsername] = useState("");
  const [devOpsPassword, setDevOpsPassword] = useState("");
  const [devOpsLoginError, setDevOpsLoginError] = useState("");
  const authStatus = devOpsAuthStatus ?? {
    loading: false,
    required: false,
    configured: true,
    authenticated: true,
  };
  const orderedVerifications = [...ticket.verifications].sort((a, b) =>
    Date.parse(a.verified_at) - Date.parse(b.verified_at) || a.id - b.id);
  const devOpsWorkItemUrl = ticket.ado_id && devOpsProjectUrl
    ? new URL(`_workitems/edit/${encodeURIComponent(ticket.ado_id)}`, `${devOpsProjectUrl.replace(/\/+$/, "")}/`).toString()
    : "";
  const loginAndCreateDevOpsItem = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!onDevOpsLogin || !onCreateDevOpsItem) return;
    setDevOpsLoginError("");
    try {
      await onDevOpsLogin(devOpsUsername, devOpsPassword);
      setDevOpsPassword("");
      await onCreateDevOpsItem();
    } catch (loginError) {
      setDevOpsLoginError(getErrorMessage(loginError));
    }
  };
  const logoutDevOpsOperator = async () => {
    if (!onDevOpsLogout) return;
    setDevOpsLoginError("");
    try {
      await onDevOpsLogout();
    } catch (logoutError) {
      setDevOpsLoginError(getErrorMessage(logoutError));
    }
  };

  return (
    <>
      {!modal && <button className="back-link" onClick={onBack}>{readOnly ? "← Torna allo storico ticket chiusi" : "← Torna ai ticket"}</button>}
      <div className="detail-heading">
        <div>
          <div className="eyebrow">{ticket.number} <span className="detail-divider">·</span> APERTO IL {formatDate(ticket.opened_at)}</div>
          <h1 id="ticket-detail-title">{ticket.title}</h1>
          <div className="detail-badges"><span className="servicenow-status">ServiceNow · {ticket.servicenow_status}</span><span className={priorityClass(ticket.priority)}>{ticket.priority}</span><span className="severity-badge">Severity {ticket.severity}</span></div>
        </div>
        <div className="detail-heading-actions">
          {ticket.source === "servicenow" && (
            ticket.ado_id
              ? devOpsWorkItemUrl
                ? <a className="button button-secondary" href={devOpsWorkItemUrl} target="_blank" rel="noreferrer">Apri Azure DevOps · {ticket.ado_id}</a>
                : <span className="small-id">Azure DevOps · {ticket.ado_id}</span>
              : !devOpsProjectUrl
                ? <span className="small-id">Configura il progetto Azure DevOps nelle Impostazioni.</span>
                : authStatus.loading
                  ? <button className="button button-primary" type="button" disabled>Verifica accesso DevOps…</button>
                  : authStatus.required && !authStatus.configured
                    ? <span className="small-id">Configurare le credenziali operatore nel backend.</span>
                    : authStatus.required && !authStatus.authenticated
                      ? (
                        <form className="devops-login-form" onSubmit={(event) => void loginAndCreateDevOpsItem(event)}>
                          <label>Utente<input autoComplete="username" required value={devOpsUsername} onChange={(event) => setDevOpsUsername(event.target.value)} /></label>
                          <label>Password<input type="password" autoComplete="current-password" required value={devOpsPassword} onChange={(event) => setDevOpsPassword(event.target.value)} /></label>
                          <button className="button button-primary" type="submit" disabled={devOpsCreating || !onDevOpsLogin}>
                            {devOpsCreating ? "Creazione work item…" : "Accedi e crea"}
                          </button>
                          {devOpsLoginError && <span className="devops-login-error" role="alert">{devOpsLoginError}</span>}
                        </form>
                      )
                      : (
                        <>
                          {onCreateDevOpsItem && (
                            <button className="button button-primary" type="button" onClick={() => void onCreateDevOpsItem()} disabled={devOpsCreating}>
                              {devOpsCreating ? "Creazione work item…" : "Crea work item DevOps"}
                            </button>
                          )}
                          {authStatus.required && authStatus.authenticated && onDevOpsLogout && (
                            <button className="button button-secondary" type="button" onClick={() => void logoutDevOpsOperator()}>Esci</button>
                          )}
                          {devOpsLoginError && <span className="devops-login-error" role="alert">{devOpsLoginError}</span>}
                        </>
                      )
          )}
          {!modal && <button className="button button-secondary" onClick={onBack}>{readOnly ? "Storico ticket chiusi" : "Tutti i ticket"}</button>}
        </div>
      </div>

      {readOnly && (
        <div className="closed-ticket-banner" role="status">
          <strong>TICKET CHIUSO</strong>
          <span>Data di chiusura: {formatDate(ticket.closed_at)}</span>
          <span>Dettaglio in sola lettura · timeline e verifiche complete</span>
        </div>
      )}
      {ticket.l2_monitoring_status === "awaiting_l2_verification" && <div className="verification-banner"><strong>Soluzione dichiarata: serve la verifica L2.</strong><span>Il ticket non può essere chiuso senza un esito OK documentato.</span></div>}

      <div className="detail-layout">
        <div className="detail-main">
          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">A · DATI SERVICENOW</span><h2>Informazioni ticket</h2></div><span className="small-id">SNOW · {ticket.number}</span></div>
            <p className="description">{ticket.description}</p>
            <div className="info-grid">
              <Info label="Gruppo assegnatario (coda L1/L2)" value={ticket.assignment_group} />
              <Info label="Gruppo interno (sottogruppo L3)" value={ticket.internal_group} />
              <Info label="Distributore" value={ticket.distributor} />
              <Info label="Contratti CI" value={ticket.contracts_ci} />
              <Info label="Sede" value={ticket.site} /><Info label="Modulo NOVA" value={ticket.nova_module} />
              <Info label="Funzione" value={ticket.function_name} /><Info label="Segnalante" value={ticket.reporter} />
              <Info label="Categoria" value={[ticket.category, ticket.subcategory].filter(Boolean).join(" / ")} /><Info label="Ambiente" value={ticket.environment} />
              <Info label="Impatto / urgenza" value={[ticket.impact, ticket.urgency].filter(Boolean).join(" / ")} />
              <Info label="Aperto il" value={formatDate(ticket.opened_at)} />
            </div>
          </section>

          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">B · GESTIONE OPERATIVA L2</span><h2>Stato operativo</h2></div></div>
            <div className="state-comparison">
              <div><span>STATO SERVICENOW</span><strong className="servicenow-status">{ticket.servicenow_status}</strong></div>
              <span className="state-flow-arrow" aria-hidden="true">→</span>
              <div><span>STATO OPERATIVO L2</span><strong className={statusClass(ticket.l2_monitoring_status)}>{STATUS_LABELS[ticket.l2_monitoring_status]}</strong></div>
            </div>
            <p className="state-separation-note">Lo stato ServiceNow e lo stato operativo L2 sono informazioni distinte e non equivalenti.</p>
            <div className="info-grid">
              <Info label="Assegnatario L2" value={ticket.l2_assignee} />
              <Info label="Severity" value={ticket.severity} />
            </div>
            {!readOnly && <p className="workflow-note">La chiusura è disponibile solo dopo una verifica L2 documentata con esito OK.</p>}
          </section>

          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">C · PROSSIMO PASSO OPERATIVO</span><h2>Prossimo passo operativo</h2></div></div>
            {readOnly ? (
              <div className="info-grid">
                <Info label="Prossimo passo operativo disponibile" value={ticket.next_action?.trim() || "Non disponibile"} />
                <Info label="Responsabile" value={ticket.next_action_owner?.trim() || "Non disponibile"} />
                <Info label="Ultima verifica pianificata" value={formatDate(ticket.next_check_at)} />
                <Info label="Gruppo / riferimento L3" value={[ticket.l3_group, ticket.ado_id, ticket.release].filter(Boolean).join(" · ") || "Non disponibile"} />
              </div>
            ) : (
              <>
                <p className="field-intro">Cosa deve succedere adesso per far avanzare il ticket?</p>
                <form className="form-grid compact-form" onSubmit={onSaveNextAction}>
                  <Field label="Gruppo L3" name="l3_group" defaultValue={ticket.l3_group ?? ""} />
                  <Field label="ID Azure DevOps" name="ado_id" defaultValue={ticket.ado_id ?? ""} />
                  <Field label="Release / hotfix" name="release" defaultValue={ticket.release ?? ""} />
                  <label className="field field-wide">Azione<textarea name="next_action" rows={2} defaultValue={ticket.next_action ?? ""} placeholder="Descrivi il prossimo passo operativo" /></label>
                  <Field label="Responsabile" name="next_action_owner" defaultValue={ticket.next_action_owner ?? ""} />
                  <label className="field">Prossima verifica<input type="datetime-local" name="next_check_at" defaultValue={ticket.next_check_at ? dateTimeLocal(ticket.next_check_at) : ""} /></label>
                  <div className="form-actions"><button className="button button-secondary" type="submit">Salva pianificazione</button></div>
                </form>
              </>
            )}
          </section>

          <section className="content-card verification-card">
            <div className="card-title"><div><span className="card-kicker">E · VERIFICA DELLA SOLUZIONE</span><h2>Verifica della soluzione</h2></div><span className="queue-total">{ticket.verifications.length}</span></div>
            {canVerify ? (
              <>
                <p className="field-intro">Registra qui l'esito della verifica della soluzione.</p>
                <form className="form-grid compact-form" onSubmit={onVerification}>
                  <Field label="Tipo verifica" name="verification_type" required defaultValue="Retest funzionale" />
                  <label className="field">Data e ora<input type="datetime-local" name="verified_at" defaultValue={dateTimeLocal(new Date())} required /></label>
                  <Field label="Ambiente" name="environment" required defaultValue={ticket.environment} />
                  <Field label="Esecutore" name="executor" required defaultValue={ticket.l2_assignee} />
                  <label className="field field-wide">Note di verifica<textarea name="notes" rows={3} required placeholder="Descrivi i controlli eseguiti e il risultato osservato" /></label>
                  <label className="field field-wide">Evidenze (URL o riferimento)<input name="evidence" placeholder="Es. test case, log o riferimento documentale" /></label>
                  <label className="checkbox-field field-wide"><input type="checkbox" name="user_confirmed" /> Conferma utente ricevuta</label>
                  <div className="form-actions verification-actions">
                    <button className="button button-danger" type="submit" name="outcome" value="KO">Registra KO</button>
                    <button className="button button-success" type="submit" name="outcome" value="OK">Registra OK</button>
                  </div>
                </form>
              </>
            ) : <p className="muted-copy">{readOnly ? "Storico in sola lettura: tutte le verifiche restano consultabili." : "La registrazione è disponibile quando il ticket richiede una verifica L2."}</p>}
            <h3 className="verification-history-title">Verifiche registrate</h3>
            {orderedVerifications.length === 0 ? <p className="muted-copy">Nessuna verifica registrata.</p> : (
              <div className="verification-list">
                {orderedVerifications.map((verification, index) => (
                  <div className="verification-entry" key={verification.id}>
                    <div className="verification-entry-top"><b>Verifica #{index + 1} · {verification.verification_type}</b><span className={verification.outcome === "OK" ? "outcome ok" : "outcome ko"}>{verification.outcome}</span></div>
                    <small>{formatDate(verification.verified_at)} · {verification.environment}</small>
                    <p>{verification.notes}</p>
                    {verification.evidence && <a href={verification.evidence.startsWith("http") ? verification.evidence : undefined} target="_blank" rel="noreferrer">{verification.evidence}</a>}
                    {verification.user_confirmed && <small className="user-confirmed">✓ Conferma utente</small>}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="content-card timeline-card">
            <div className="card-title"><div><span className="card-kicker">F · TRACCIABILITÀ APPEND-ONLY</span><h2>Timeline</h2></div><span className="small-id">{ticket.events.length} eventi</span></div>
            <div className="timeline" aria-label="Tracciabilità cronologica">
              {ticket.events.map((event) => (
                <div className="timeline-item" key={event.id}>
                  <span className={event.event_type === "verification" ? "timeline-dot verify" : "timeline-dot"} />
                  <div className="timeline-content">
                    <div className="timeline-top"><strong>{eventLabel(event)}</strong><time>{formatDate(event.created_at)}</time></div>
                    <p>{event.description}</p><small>{event.actor}</small>
                  </div>
                </div>
              ))}
            </div>
          </section>

        </div>

        <aside className="detail-aside">
          <section className="content-card monitoring-card" aria-labelledby="ticket-monitoring-title">
            <div className="card-title"><div><span className="card-kicker">D · {readOnly ? "MONITORAGGIO FINALE" : "CONTROL TOWER"}</span><h2 id="ticket-monitoring-title">{readOnly ? "Monitoraggio finale" : "Monitoraggio"}</h2></div><span className="demo-label">SLA DEMO</span></div>
            <div className="monitoring-attentions">
              <h3>Attenzioni</h3>
              {ticket.attention_reasons.length
                ? <ul>{ticket.attention_reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                : <p>Nessuna attenzione attiva.</p>}
            </div>
            <div className="monitoring-details">
              <Info
                label="SLA DEMO consumato"
                value={ticket.sla_metrics.consumed_percent === null ? "Non configurato" : `${ticket.sla_metrics.consumed_percent}%`}
              />
              <Info
                label="Stato SLA DEMO"
                value={!ticket.sla_metrics.configured
                  ? "Non configurato"
                  : ticket.sla_metrics.breached
                    ? "Superato"
                    : ticket.sla_metrics.at_risk ? "A rischio" : "Nei tempi"}
              />
              <Info label="Stato L2 da" value={`${formatElapsed(ticket.status_since)} fa`} />
              <Info label={readOnly ? "Ultima situazione operativa" : "Ultima attività"}
                value={readOnly ? formatDate(ticket.last_activity_at) : `${formatElapsed(ticket.last_activity_at)} fa`} />
              <Info label="Prossimo controllo" value={formatDate(ticket.next_check_at)} />
            </div>
            <div className="monitoring-score">
              <span>Priorità operativa interna</span>
              <strong>{ticket.operational_attention_score}</strong>
            </div>
          </section>

          <section className="content-card next-step-card" aria-labelledby="next-step-summary-title">
            <div className="card-title"><div><span className="card-kicker">{readOnly ? "ULTIMA SITUAZIONE OPERATIVA DISPONIBILE" : "PROMEMORIA L2"}</span><h2 id="next-step-summary-title">{readOnly ? "Situazione L2 alla chiusura" : "Cosa succede adesso?"}</h2></div></div>
            <dl className="next-step-summary">
              <div><dt>Cosa</dt><dd>{ticket.next_action?.trim() || "Non definito"}</dd></div>
              <div><dt>Chi</dt><dd>{ticket.next_action_owner?.trim() || "Non assegnato"}</dd></div>
              <div><dt>Quando ricontrollare</dt><dd>{ticket.next_check_at ? formatDate(ticket.next_check_at) : "Non pianificato"}</dd></div>
            </dl>
          </section>
        </aside>
      </div>
    </>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="info-item"><span>{label}</span><b>{value || "—"}</b></div>;
}

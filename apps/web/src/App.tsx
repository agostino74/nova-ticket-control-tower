import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  type ClosedTicketHistoryEntry,
  type DevOpsPairResult,
  type DevOpsStateSyncIssue,
  type DevOpsStateSyncResult,
  DEFAULT_DASHBOARD_CARDS,
  DEFAULT_QUEUE_CARDS,
  DEFAULT_SERVICE_SLA,
  DEFAULT_TICKET_CONDITIONS,
  getTicketConditionCriteria,
  isSharedConditionCriterion,
  serviceNowTagCode,
  splitServiceNowTags,
  DASHBOARD_CARD_DATE_REFERENCE_NOW,
  DASHBOARD_CARD_DATE_REFERENCE_TODAY,
  type DashboardCardConfiguration,
  type DevOpsTagCheck,
  type DevOpsDataCheck,
  type TicketDevOpsImage,
  parseDashboardTimestamp,
  NEXT_ACTION_CATEGORIES,
  NEXT_ACTION_CATEGORY_LABELS,
  STATUS_LABELS,
  type MonitoredTicket,
  type MonitoringFlag,
  type NextActionCategory,
  type OperationalConfiguration,
  type OperatorType,
  type OperationalConfigurationEvent,
  type ServiceNowImportHistoryResponse,
  type ServiceNowSnapshotResponse,
  type Ticket,
  type TicketConditionRule,
  type TicketEvent,
  type TicketStatus,
  type Verification,
} from "@nova/shared";
import { api } from "./api";
import {
  getManagementGroups,
  getTicketManagementGroup,
  emptyOperationalFilters,
  filterOperationalTickets,
  matchesOperationalRule,
  getWorkConfiguration,
  getNextAction,
  getServiceNowStatusCardKey,
  getSeverityDistribution,
  getSogeiTicketReference,
  getTicketCondition,
  groupTicketsByOperationalPriority,
  isCompletedTicket,
  isAssignedToOperator,
  isMevTicket,
  sortQueueTickets,
  sortQueueByColumn,
  sortWorkboardByColumn,
  SERVICENOW_STATUS_CARDS,
  toggleAssignedGroupSelection,
  toggleFilterValue,
  type AssignedGroupFilter,
  type OperationalFilters,
  type NextActionConfiguration,
  type QueueColumn,
  type QueueColumnOrder,
  type ServiceNowStatusCardKey,
} from "./operationalQueue";
import { loadAllOperationalTickets, loadTicketDetail } from "./operationalData";
import { emptyTicketHistoryFilters, filterClosedTicketHistory, type TicketHistoryFilters } from "./ticketHistory";
import { ServiceNowSnapshotPage } from "./ServiceNowSnapshotPage";
import { ConsultationDashboard } from "./ConsultationDashboard";
import { DashboardCardSettings } from "./DashboardCardSettings";
import { ServiceSlaSettings } from "./ServiceSlaSettings";
import { OperationalPrioritySettings, WorkQueueGroupSettings } from "./OperationalPrioritySettings";
import { TicketConditionSettings } from "./TicketConditionSettings";
import { ManagementGroupSettings } from "./ManagementGroupSettings";
import { WorkflowPage } from "./WorkflowPage";
import { SlaWorkflowPage } from "./SlaWorkflowPage";
import { parseServiceNowJournal } from "./ServiceNowJournal";
import { serviceNowFieldLabels } from "./ServiceNowChangeTimeline";
import { compareCardPositions, getCardBackground, matchesDashboardCard } from "./dashboardCards";

type TicketDetail = MonitoredTicket & { events: TicketEvent[]; verifications: Verification[]; closed_at?: string | null };
type Page = "dashboard" | "consultation" | "workflow" | "sla-workflow" | "tickets" | "history" | "ticket" | "configuration" | "servicenow";
type DashboardView = "all" | `work-group:${string}`;
declare const __NOVA_RELEASE__: { version: string | null; exact: boolean };
const release = typeof __NOVA_RELEASE__ === "undefined" ? undefined : __NOVA_RELEASE__;
const queueColumns: Array<{ key: QueueColumn; label: string }> = [
  { key: "number", label: "Ticket" },
  { key: "opened_at", label: "Data apertura" },
  { key: "servicenow_updated_at", label: "Data ultima modifica" },
  { key: "severity", label: "Severity" },
  { key: "condition", label: "Condizione" },
];
const expandedQueueColumns: typeof queueColumns = [
  ...queueColumns.slice(0, -1),
  { key: "status", label: "Stato" },
  ...queueColumns.slice(-1),
  { key: "nextAction", label: "Prossima azione" },
  { key: "management", label: "Gestione" },
  { key: "tag", label: "TAG" },
  { key: "sogeiId", label: "ID SOGEI" },
];
const configurationSavedNotice = "Configurazione operativa salvata.";

interface ConfigurationResponse {
  configuration: OperationalConfiguration;
  history: OperationalConfigurationEvent[];
}

const priorityOptions = ["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"];
function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));
}

function formatQueueDate(value: string | null | undefined): string {
  if (!value?.trim()) return "—";
  const timestamp = parseDashboardTimestamp(value);
  if (Number.isFinite(timestamp)) return formatDate(new Date(timestamp).toISOString());
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : "—";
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
  if (event.event_type === "imported" || event.event_type === "servicenow_snapshot_created") return "Ticket importato";
  if (event.field_name) return serviceNowFieldLabels[event.field_name] ?? event.field_name;
  if (event.event_type === "devops_link_removed") return "Collegamento DevOps rimosso";
  if (event.event_type === "imported_closed") return "Ticket chiuso in ServiceNow";
  if (event.event_type === "imported_reopened") return "Ticket riaperto in ServiceNow";
  if (event.to_l2_monitoring_status) return STATUS_LABELS[event.to_l2_monitoring_status];
  if (event.event_type === "created") return "Ticket creato";
  if (event.event_type === "next_action") return "Prossima azione modificata";
  if (event.event_type === "quick_note") return "Nota veloce modificata";
  if (event.event_type === "next_action_owner") return "Responsabile modificato";
  if (event.event_type === "next_action_category") return "Categoria prossima azione modificata";
  if (event.event_type === "next_check_at") return "Prossimo controllo modificato";
  if (event.event_type === "verification") return "Verifica registrata";
  return "Dati aggiornati";
}

function TicketTimeline({ events, journal, onRemoveEvents }: {
  events: TicketEvent[];
  journal?: string | null;
  onRemoveEvents?: (ids: number[]) => Promise<void>;
}) {
  const [pendingIds, setPendingIds] = useState<number[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const confirmation = useRef<HTMLDialogElement>(null);
  const saveRemovals = async () => {
    if (!onRemoveEvents || saving) return;
    setSaving(true);
    setError("");
    try {
      await onRemoveEvents(pendingIds);
      setPendingIds([]);
      confirmation.current?.close();
    } catch (removeError) {
      setError(getErrorMessage(removeError));
    } finally {
      setSaving(false);
    }
  };
  const entries = events.filter((event) => !pendingIds.includes(event.id)).map((event) => ({
    key: `event-${event.id}`,
    eventId: event.id,
    source: event.source ?? "application",
    label: eventLabel(event),
    timestamp: event.created_at,
    description: event.description,
    actor: event.actor,
    verification: event.event_type === "verification",
  }));
  parseServiceNowJournal(journal ?? "").forEach((entry, index) => {
    const timestamp = entry.timestamp?.replace(/^(\d{2})\/(\d{2})\/(\d{4})/, "$3-$2-$1").replace(" ", "T") ?? "";
    entries.push({
      key: `journal-${index}`, eventId: 0, source: "servicenow", label: entry.type ?? "Note e commenti",
      timestamp, description: entry.text, actor: entry.author ?? "", verification: false,
    });
  });
  entries.sort((left, right) =>
    (Date.parse(left.timestamp) || Infinity) - (Date.parse(right.timestamp) || Infinity));
  return (
    <details className="content-card timeline-card">
      <summary>Timeline <span className="small-id">{entries.length} eventi</span></summary>
      {entries.length === 0 && <p>Nessun aggiornamento registrato.</p>}
      <div className="timeline" aria-label="Tracciabilità cronologica">
        {entries.map(({ key, eventId, source, label, timestamp, description, actor, verification }) => (
          <div className="timeline-item" key={key}>
            <span className={verification ? "timeline-dot verify" : "timeline-dot"} aria-hidden="true" />
            <div className="timeline-content">
              <div className="timeline-top">
                <strong>{label}</strong>
                {timestamp && <time dateTime={timestamp}>
                  {Number.isFinite(Date.parse(timestamp)) ? formatDate(timestamp) : timestamp}
                </time>}
              </div>
              <span className={`timeline-source timeline-source-${source}`}>
                {source === "servicenow" ? "ServiceNow" : "Applicativo"}
              </span>
              {description && <p>{description}</p>}
              {actor && <small>{actor}</small>}
              {onRemoveEvents && source === "application" && eventId > 0 && (
                <button className="timeline-remove-event" type="button"
                  aria-label={`Rimuovi dalla timeline: ${label}`} onClick={() => setPendingIds((ids) => [...ids, eventId])}>
                  Rimuovi dalla timeline
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {pendingIds.length > 0 && (
        <div className="form-actions">
          <button type="button" className="button button-secondary" onClick={() => setPendingIds([])}>Annulla rimozioni</button>
          <button type="button" className="button button-primary" onClick={() => {
            setError("");
            confirmation.current?.showModal();
          }}>Salva rimozioni</button>
        </div>
      )}
      <dialog ref={confirmation} className="devops-result-dialog timeline-removal-dialog"
        aria-labelledby="timeline-removal-title" onCancel={(event) => { if (saving) event.preventDefault(); }}>
        <h2 id="timeline-removal-title">Conferma rimozioni dalla timeline</h2>
        <p>Le voci selezionate verranno rimosse dalla vista. Se modificavano la prossima azione corrente, verrà ripristinato il valore precedente disponibile.</p>
        {error && <p role="alert">{error}</p>}
        <div className="form-actions">
          <button type="button" className="button button-secondary" disabled={saving} onClick={() => confirmation.current?.close()}>Annulla</button>
          <button type="button" className="button button-primary" disabled={saving} onClick={() => void saveRemovals()}>
            {saving ? "Salvataggio…" : "Conferma rimozioni"}
          </button>
        </div>
      </dialog>
    </details>
  );
}

function statusClass(status: TicketStatus): string {
  return `status status-${status}`;
}

function priorityClass(priority: string): string {
  return `priority priority-${priority.charAt(0)}`;
}

function getTicketConditionStyle(condition: string): string {
  if (condition === "DA TESTARE") return " ticket-condition-ready-test";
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
  const [allOperationalTickets, setAllOperationalTickets] = useState<MonitoredTicket[]>([]);
  const [alertReasons, setAlertReasons] = useState<ReadonlyMap<number, readonly string[]>>();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [historyTickets, setHistoryTickets] = useState<ClosedTicketHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [focusNextAction, setFocusNextAction] = useState(false);
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [devOpsCreating, setDevOpsCreating] = useState(false);
  const [devOpsResult, setDevOpsResult] = useState<{ ticketId: number; result: DevOpsPairResult } | null>(null);
  const [devOpsAuthStatus, setDevOpsAuthStatus] = useState({
    loading: true,
    required: false,
    configured: false,
    authenticated: false,
    operatorName: null as string | null,
    operatorUsername: null as string | null,
    operatorType: null as OperatorType | null,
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
  const [includeMevTickets, setIncludeMevTickets] = useState(false);
  const [monitoringFlagFilter, setMonitoringFlagFilter] = useState<MonitoringFlag | "">("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [operationalSearch, setOperationalSearch] = useState("");
  const [onlyMine, setOnlyMine] = useState(false);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [devOpsStatesRefreshing, setDevOpsStatesRefreshing] = useState(false);
  const [devOpsTagReport, setDevOpsTagReport] = useState<{
    loading?: boolean;
    checks?: DevOpsTagCheck[];
    error?: string;
    aligningId?: number;
    alignmentError?: { ticketId: number; message: string };
  } | null>(null);
  const [devOpsDataReportOpen, setDevOpsDataReportOpen] = useState(false);
  const [devOpsMevReportOpen, setDevOpsMevReportOpen] = useState(false);
  const [devOpsSyncFeedback, setDevOpsSyncFeedback] = useState<{
    text: string;
    warning: boolean;
    issues?: Array<DevOpsStateSyncIssue & { system: string }>;
    removed?: Array<DevOpsStateSyncIssue & { system: string }>;
  } | null>(null);
  useEffect(() => {
    if (notice !== configurationSavedNotice) return;
    const timer = window.setTimeout(() => {
      setNotice((current) => current === configurationSavedNotice ? "" : current);
    }, 5_000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [loading, setLoading] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [lastXlsxImportAt, setLastXlsxImportAt] = useState<string | null>();
  const [configuration, setConfiguration] = useState<OperationalConfiguration | null>(null);
  const [configurationDraft, setConfigurationDraft] = useState<OperationalConfiguration | null>(null);
  const [configurationHistory, setConfigurationHistory] = useState<OperationalConfigurationEvent[]>([]);
  const [configurationLoading, setConfigurationLoading] = useState(false);
  const [configurationSaving, setConfigurationSaving] = useState(false);
  const [serviceNowSnapshot, setServiceNowSnapshot] = useState<ServiceNowSnapshotResponse | null>(null);
  const [serviceNowLoading, setServiceNowLoading] = useState(false);
  const [serviceNowError, setServiceNowError] = useState("");
  const [serviceNowNotice, setServiceNowNotice] = useState("");
  const [serviceNowImportHistory, setServiceNowImportHistory] = useState<ServiceNowImportHistoryResponse | null>(null);
  const [serviceNowHistoryLoading, setServiceNowHistoryLoading] = useState(false);
  const [serviceNowHistoryError, setServiceNowHistoryError] = useState("");

  const loadOperationalData = useCallback(async (background = false) => {
    void api<{ imported_at: string | null }>("/servicenow/queue/snapshot/last-xlsx-import").then(({ imported_at }) => {
      setLastXlsxImportAt((previous) => previous && (!imported_at || previous > imported_at) ? previous : imported_at);
    }).catch(() => {
      // Keep the last confirmed import date if the status request fails.
    });
    if (!background) {
      setLoading(true);
      setError("");
    }
    try {
      setAllOperationalTickets(await loadAllOperationalTickets());
      setLastUpdatedAt(new Date().toISOString());
    } catch (loadError) {
      if (background) throw loadError;
      setError(`Impossibile aggiornare la dashboard. ${getErrorMessage(loadError)}`);
    } finally {
      if (!background) setLoading(false);
    }
  }, []);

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
            operatorUsername: null,
            operatorType: null,
          });
        }
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const handleSessionExpired = () => {
      setDevOpsAuthStatus((current) => ({
        ...current, loading: false, authenticated: false, operatorName: null, operatorUsername: null, operatorType: null,
      }));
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
    const nextAction = focusNextAction ? dialog?.querySelector<HTMLElement>('textarea[name="next_action"]') : null;
    (nextAction ?? dialog)?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector(".devops-result-dialog[open]")) return;
      if (event.key === "Escape") {
        closeTicketModal();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), details > summary:first-of-type, [tabindex]:not([tabindex="-1"])',
      )].filter((element) => {
        const collapsed = element.closest("details:not([open])");
        return element.getClientRects().length > 0
          && (!collapsed || (element.tagName === "SUMMARY" && element.parentElement === collapsed));
      });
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
  }, [closeTicketModal, focusNextAction, ticketModalOpen]);

  const loadTickets = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const list = await api<Ticket[]>(`/tickets?search=${encodeURIComponent(search)}${priorityFilter ? `&priority=${encodeURIComponent(priorityFilter)}` : ""}`);
      setTickets(list);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [search, priorityFilter]);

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
      setNotice(configurationSavedNotice);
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

  const checkDevOpsTags = async () => {
    setDevOpsTagReport({ loading: true });
    try {
      setDevOpsTagReport({ checks: await api<DevOpsTagCheck[]>("/devops/tags/check", { method: "POST" }) });
    } catch (checkError) {
      setDevOpsTagReport({ error: getErrorMessage(checkError) });
    }
  };

  const alignReportedTags = async (ticketId: number) => {
    setDevOpsTagReport((current) => current && { ...current, aligningId: ticketId, alignmentError: undefined });
    try {
      const updated = await alignTicketDevOpsTags(ticketId);
      setDevOpsTagReport((current) => current && {
        ...current,
        aligningId: undefined,
        checks: current.checks?.map((check) => check.ticketId === ticketId ? updated : check),
      });
    } catch (failure) {
      setDevOpsTagReport((current) => current && {
        ...current, aligningId: undefined, alignmentError: { ticketId, message: getErrorMessage(failure) },
      });
    }
  };

  const refreshDevOpsStates = async () => {
    setDevOpsStatesRefreshing(true);
    setDevOpsSyncFeedback(null);
    try {
      const results = await Promise.all(["TCS", "SOGEI"].map(async (system) => {
        try {
          const result = await api<DevOpsStateSyncResult>(
            `/devops/${system.toLowerCase()}/states/refresh`, { method: "POST" },
          );
          return { system, ...result };
        } catch (syncError) {
          return { system, updated: 0, failed: 0, failure: getErrorMessage(syncError), issues: [], removed: [] };
        }
      }));
      const problems = results.filter(({ failed, failure }) => failed || failure)
        .map(({ system, failed, failure }) => `${system}: ${failure ?? `${failed} stati non verificati.`}`);
      const updated = results.reduce((sum, result) => sum + result.updated, 0);
      try {
        await loadOperationalData(true);
      } catch {
        problems.push("La coda mostra ancora i dati precedenti. Riprova l’aggiornamento.");
      }
      const summary = updated ? `Stati DevOps aggiornati: ${updated}.` : "Nessuno stato DevOps aggiornato.";
      const issues = results.flatMap(({ system, issues }) => (issues ?? []).map((issue) => ({ system, ...issue })));
      const removed = results.flatMap(({ system, removed }) => (removed ?? []).map((item) => ({ system, ...item })));
      setDevOpsSyncFeedback({ text: [summary, ...problems].join(" "), warning: problems.length > 0, issues, removed });
    } catch (syncError) {
      setDevOpsSyncFeedback({ text: getErrorMessage(syncError), warning: true });
    } finally {
      setDevOpsStatesRefreshing(false);
    }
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
        await Promise.all([
          loadServiceNowSnapshot(), loadOperationalData(), loadTickets(), loadServiceNowImportHistory(),
        ]);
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

  const openTicketModal = async (id: number, editNextAction = false) => {
    setError("");
    setNotice("");
    try {
      setSelected(await loadTicketDetail<TicketDetail>(id));
      setFocusNextAction(editNextAction);
      setTicketModalOpen(true);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    }
  };

  const createDevOpsWorkItem = async () => {
    if (!selected || devOpsCreating) return;
    const ticketId = selected.id;
    setDevOpsCreating(true);
    setError("");
    setNotice("");
    try {
      const result = await api<DevOpsPairResult>(
        `/tickets/${ticketId}/devops/pair`,
        { method: "POST" },
      );
      setDevOpsResult({ ticketId, result });
    } catch (createError) {
      setDevOpsResult({
        ticketId,
        result: { linked: false, tcs: null, sogei: null, error: getErrorMessage(createError) },
      });
    } finally {
      setDevOpsCreating(false);
    }
  };

  const closeDevOpsResult = async () => {
    if (!devOpsResult) return;
    const { ticketId, result: { tcs, sogei, linked } } = devOpsResult;
    setDevOpsResult(null);
    const updateTicket = <T extends Ticket>(ticket: T): T => ticket.id === ticketId ? {
      ...ticket,
      ...(tcs ? { ado_id: tcs.id, tcs_work_item_url: tcs.url } : {}),
      ...(linked && sogei ? { sogei_work_item_id: sogei.id, sogei_work_item_url: sogei.url, devops_pair_requires_relink: 0 as const }
        : sogei ? { devops_pair_requires_relink: 1 as const } : {}),
    } : ticket;
    setSelected((ticket) => ticket && updateTicket(ticket));
    if (linked) {
      setAllOperationalTickets((tickets) => tickets.map(updateTicket));
      setTickets((tickets) => tickets.map(updateTicket));
      await loadData();
    }
  };

  const loginDevOpsOperator = async (username: string, password: string) => {
    const result = await api<{ authenticated: boolean; operatorName: string; operatorUsername: string; operatorType: OperatorType }>("/auth/login", {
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
      operatorUsername: result.operatorUsername,
      operatorType: result.operatorType,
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

  const setTicketHighlight = async (id: number, highlighted: boolean) => {
    const saved = await api<{ highlighted: 0 | 1 }>(`/tickets/${id}/highlight`, {
      method: "PATCH",
      body: JSON.stringify({ highlighted }),
    });
    const updateTicket = <T extends Ticket>(ticket: T): T =>
      ticket.id === id ? { ...ticket, highlighted: saved.highlighted } : ticket;
    setSelected((ticket) => ticket && updateTicket(ticket));
    setAllOperationalTickets((current) => current.map(updateTicket));
    setTickets((current) => current.map(updateTicket));
  };

  const saveQuickNote = async (id: number, note: string) => {
    const saved = await api<TicketDetail>(`/tickets/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ quick_note: note }),
    });
    const updateTicket = <T extends Ticket>(ticket: T): T => ticket.id === id ? {
      ...ticket,
      quick_note: saved.quick_note,
      updated_at: saved.updated_at,
      last_activity_at: saved.last_activity_at,
    } : ticket;
    setSelected((ticket) => ticket?.id === id ? { ...updateTicket(ticket), events: saved.events } : ticket);
    setAllOperationalTickets((current) => current.map(updateTicket));
    setTickets((current) => current.map(updateTicket));
  };

  const claimTicket = async (id: number) => {
    const saved = await api<TicketDetail>(`/tickets/${id}/claim`, { method: "POST" });
    const updateTicket = <T extends Ticket>(ticket: T): T => ticket.id === id ? {
      ...ticket,
      app_assigned_to: saved.app_assigned_to,
      updated_at: saved.updated_at,
      last_activity_at: saved.last_activity_at,
    } : ticket;
    setSelected((ticket) => ticket?.id === id ? { ...updateTicket(ticket), events: saved.events } : ticket);
    setAllOperationalTickets((current) => current.map(updateTicket));
    setTickets((current) => current.map(updateTicket));
  };

  const saveNextAction = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selected) return;
    const form = new FormData(event.currentTarget);
    const payload = {
      next_action: String(form.get("next_action") ?? "").trim() || null,
      next_action_owner: String(form.get("next_action_owner") ?? "").trim() || null,
      next_action_category: String(form.get("next_action_category") ?? "") || null,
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

  const removeTimelineEvents = async (ticketId: number, eventIds: number[]) => {
    const updated = await api<TicketDetail>(`/tickets/${ticketId}/events/remove`, {
      method: "POST", body: JSON.stringify({ eventIds }),
    });
    setSelected((ticket) => ticket?.id === ticketId ? updated : ticket);
    await loadData();
  };

  const devOpsResultDialog = devOpsResult && <DevOpsResultDialog result={devOpsResult.result} onClose={() => void closeDevOpsResult()}
    retrying={devOpsCreating} onRetry={selected?.id === devOpsResult.ticketId ? () => void createDevOpsWorkItem() : undefined} />;
  if (devOpsAuthStatus.loading || !devOpsAuthStatus.authenticated) {
    return (
      <>
        <OperatorLoginPage
          loading={devOpsAuthStatus.loading}
          configured={devOpsAuthStatus.configured}
          statusError={authStatusError}
          onLogin={loginDevOpsOperator}
        />
        {devOpsResultDialog}
      </>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand topbar-brand-copy">
          <strong>NOVA Control Tower</strong>
          <span>
            {release?.version ? `Versione ${release.version}` : "Versione non disponibile"}
            {release?.version && !release.exact && " · Sviluppo"}
          </span>
        </div>
        <div className="topbar-right">
          <div className="topbar-session">
            <div className="topbar-profile">
              <span className="topbar-operator">
                <strong>{devOpsAuthStatus.operatorName || "Operatore autenticato"}</strong>
                {devOpsAuthStatus.operatorType && <span> · {devOpsAuthStatus.operatorType.label}</span>}
              </span>
              <span className="topbar-updated">{lastXlsxImportAt ? `Dati aggiornati alle ${formatFileTimestamp(lastXlsxImportAt)}`
                : lastXlsxImportAt === null ? "Nessuna importazione XLSX" : "Data ultimo aggiornamento XLSX non disponibile"}</span>
            </div>
            <div className="topbar-actions">
              <button className="button button-secondary topbar-settings-button" type="button"
                aria-current={page === "configuration" ? "page" : undefined}
                onClick={() => setPage("configuration")}>
                <ConsoleIcon name="settings" />Impostazioni
              </button>
              <button className="button button-secondary" type="button" onClick={() => {
                setLogoutError("");
                void logoutDevOpsOperator().catch((logoutError: unknown) => setLogoutError(getErrorMessage(logoutError)));
              }}>
                Esci
              </button>
            </div>
          </div>
          {logoutError && <span className="devops-login-error" role="alert">{logoutError}</span>}
        </div>
      </header>

      <aside className="sidebar">
        <nav className="side-nav" aria-label="Navigazione principale">
          {([
            ["dashboard", "Quadro operativo", "dashboard"],
            ["tickets", "Ticket NOVA", "ticket"],
            ["servicenow", "Importazioni ServiceNow", "layers"],
            ["history", "Storico", "history"],
            ["consultation", "Consultazione", "chart"],
            ["workflow", "Flusso operativo", "flow"],
            ["sla-workflow", "Flusso SLA", "timer"],
          ] as const).map(([destination, label, icon]) => {
            const active = (page === "ticket" ? detailReturnPage : page) === destination;
            return (
              <button key={destination} type="button" className={active ? "nav-item active" : "nav-item"}
                aria-current={active ? "page" : undefined} onClick={() => setPage(destination)}>
                <ConsoleIcon name={icon} />{label}
              </button>
            );
          })}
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
              alertReasons={alertReasons}
              onRefreshDevOpsStates={() => void refreshDevOpsStates()}
              devOpsStatesRefreshing={devOpsStatesRefreshing}
              onCheckDevOpsTags={() => void checkDevOpsTags()}
              onCheckDevOpsData={() => setDevOpsDataReportOpen(true)}
              onCheckDevOpsMev={() => setDevOpsMevReportOpen(true)}
              cards={configuration?.dashboardCards}
              error={error}
              allTickets={allOperationalTickets}
              sogeiTicketUrlBase={configuration?.sogeiTicketUrlBase ?? ""}
              loading={loading}
              includeCompletedTickets={includeCompletedTickets}
              includeMevTickets={includeMevTickets}
              onIncludeMevTickets={setIncludeMevTickets}
              onIncludeCompletedTickets={(include) => {
                setIncludeCompletedTickets(include);
                if (!include && serviceNowStatusCategoryFilter === "completed") setServiceNowStatusCategoryFilter("");
              }}
              filters={{
                assignedGroups: assignedGroups.filter((id) => !configuration?.managementGroups
                  || configuration.managementGroups.some((group) => group.id === id)),
                managementGroups: configuration?.managementGroups,
                groupCardFilters: configuration?.groupCardFilters,
                groupCardFilterModes: configuration?.groupCardFilterModes,
                distributors: distributorFilters,
                l3AssignmentGroups: configuration?.managementGroups?.every(({ id }) => id !== "L3") ? [] : l3AssignmentGroupFilters,
                l2Assignee: l2AssigneeFilter,
                l2Status: operationalStatusFilter,
                serviceNowStatus: serviceNowStatusFilter,
                serviceNowStatusCategory: serviceNowStatusCategoryFilter,
                severity: severityFilter,
                condition: conditionFilter,
                ticketConditions: configuration?.ticketConditions,
                nextActionRules: configuration?.nextActionRules,
                operationalPriorities: configuration?.operationalPriorities,
                workRules: configuration?.workRules,
                workQueueGroups: configuration?.workQueueGroups,
                dashboardCards: configuration?.dashboardCards,
                queueCards: configuration?.queueCards,
                monitoringFlag: monitoringFlagFilter,
                module: moduleFilter,
                search: operationalSearch,
                onlyMine,
                operatorName: devOpsAuthStatus.operatorName,
              }}
              view={dashboardView}
              onSearch={setOperationalSearch}
              devOpsProjectUrl={configuration?.azureDevOps.projectUrl ?? ""}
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
                setIncludeCompletedTickets(false);
                setIncludeMevTickets(false);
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
              onSetHighlight={setTicketHighlight}
              onSaveQuickNote={saveQuickNote}
              onClaimTicket={claimTicket}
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
          {page === "sla-workflow" && <SlaWorkflowPage />}
          {page === "tickets" && (
            <TicketList
              tickets={tickets}
              conditionRules={configuration?.ticketConditions}
              conditionConfiguration={{ ...configuration, operatorName: devOpsAuthStatus.operatorName }}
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
              nextActionConfiguration={{ ...configuration, operatorName: devOpsAuthStatus.operatorName }}
              conditionRules={configuration?.ticketConditions}
              sogeiTicketUrlBase={configuration?.sogeiTicketUrlBase ?? ""}
              devOpsProjectUrl={configuration?.azureDevOps.projectUrl ?? ""}
              devOpsSogeiConfigured={Boolean(configuration?.azureDevOpsSogei?.projectUrl)}
              devOpsCreating={devOpsCreating}
              devOpsAuthStatus={devOpsAuthStatus}
              onCreateDevOpsItem={createDevOpsWorkItem}
              onDevOpsLogin={loginDevOpsOperator}
              onDevOpsLogout={logoutDevOpsOperator}
              onBack={() => setPage(detailReturnPage)}
              onSaveNextAction={saveNextAction}
              onSetHighlight={setTicketHighlight}
              onSaveQuickNote={saveQuickNote}
              onRemoveTimelineEvents={removeTimelineEvents}
            />
          )}
          {page === "ticket" && !selected && <div className="empty-state">Seleziona un ticket per visualizzarne il dettaglio.</div>}
          {page === "configuration" && (
            <ConfigurationPage
              configuration={configurationDraft}
              savedConfiguration={configuration}
              history={configurationHistory}
              loading={configurationLoading}
              saving={configurationSaving}
              operator={devOpsAuthStatus}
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
              <section className={`ticket-detail-modal${selected.source === "servicenow" && selected.l2_monitoring_status !== "closed" ? " ticket-detail-modal-compact" : ""}`}
                role="dialog" aria-modal="true" aria-labelledby="ticket-detail-title" tabIndex={-1}>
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
                    nextActionConfiguration={{ ...configuration, operatorName: devOpsAuthStatus.operatorName }}
                    modal
                    focusNextAction={focusNextAction}
                    conditionRules={configuration?.ticketConditions}
                    sogeiTicketUrlBase={configuration?.sogeiTicketUrlBase ?? ""}
                    devOpsProjectUrl={configuration?.azureDevOps.projectUrl ?? ""}
                    devOpsSogeiConfigured={Boolean(configuration?.azureDevOpsSogei?.projectUrl)}
                    devOpsCreating={devOpsCreating}
                    devOpsAuthStatus={devOpsAuthStatus}
                    onCreateDevOpsItem={createDevOpsWorkItem}
                    onDevOpsLogin={loginDevOpsOperator}
                    onBack={closeTicketModal}
                    onSaveNextAction={saveNextAction}
                    onSetHighlight={setTicketHighlight}
                    onSaveQuickNote={saveQuickNote}
                    onRemoveTimelineEvents={removeTimelineEvents}
                  />
                </div>
              </section>
            </div>,
            document.body,
          )}
        </div>
      </main>
      {devOpsAuthStatus.operatorUsername && configuration?.alertRules?.length ? (
        <OperationalAlertMonitor key={devOpsAuthStatus.operatorUsername} configuration={configuration}
          username={devOpsAuthStatus.operatorUsername} operatorName={devOpsAuthStatus.operatorName}
          lastUpdatedAt={lastUpdatedAt} onOpen={openTicketModal} detailOpen={ticketModalOpen}
          onMatches={setAlertReasons} />
      ) : null}
      {devOpsResultDialog}
      {devOpsDataReportOpen && <DevOpsDataReportDialog onClose={() => setDevOpsDataReportOpen(false)} />}
      {devOpsMevReportOpen && <DevOpsDataReportDialog mevOnly onClose={() => setDevOpsMevReportOpen(false)} />}
      {devOpsTagReport && (
        <PersistentDevOpsDialog titleId="devops-tags-title" title="Controllo TAG DevOps"
          className="devops-report-dialog" onClose={() => setDevOpsTagReport(null)}
          closingDisabled={devOpsTagReport.loading || devOpsTagReport.aligningId !== undefined}>
          {devOpsTagReport.loading && <p role="status">Controllo dei tag TCS e SOGEI in corso…</p>}
          {devOpsTagReport.error && <p role="alert">{devOpsTagReport.error}</p>}
          {devOpsTagReport.checks && <DevOpsTagReport checks={devOpsTagReport.checks}
            aligningId={devOpsTagReport.aligningId} alignmentError={devOpsTagReport.alignmentError}
            onAlign={(id) => void alignReportedTags(id)} onOpen={(id) => {
              setDevOpsTagReport(null);
              void openTicket(id);
            }} />}
        </PersistentDevOpsDialog>
      )}
      {(devOpsStatesRefreshing || devOpsSyncFeedback) && (
        <PersistentDevOpsDialog titleId="devops-sync-title" title="Aggiornamento stati DevOps"
          onClose={() => setDevOpsSyncFeedback(null)} closingDisabled={devOpsStatesRefreshing}>
          <p role={devOpsSyncFeedback?.warning ? "alert" : "status"}>
            {devOpsStatesRefreshing ? "Lettura degli stati TCS e SOGEI in corso…" : devOpsSyncFeedback?.text}
          </p>
          {!!devOpsSyncFeedback?.issues?.length && (
            <ul className="devops-sync-issues" aria-label="Ticket con stato non verificato">
              {devOpsSyncFeedback.issues.map(({ system, ticketNumber, workItemId, reason }) => (
                <li key={JSON.stringify([system, ticketNumber, workItemId])}>
                  <strong>{ticketNumber} · {system} {workItemId}</strong>
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          )}
          {!!devOpsSyncFeedback?.removed?.length && (
            <section aria-label="Collegamenti rimossi">
              <h3>Collegamenti rimossi</h3>
              <ul className="devops-sync-issues">
                {devOpsSyncFeedback.removed.map(({ system, ticketNumber, workItemId, reason }) => (
                  <li key={JSON.stringify([system, ticketNumber, workItemId])}>
                    <strong>{ticketNumber} · {system} {workItemId}</strong>
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </PersistentDevOpsDialog>
      )}
    </div>
  );
}

function DevOpsDataReportDialog({ onClose, mevOnly = false }: { onClose: () => void; mevOnly?: boolean }) {
  const [checks, setChecks] = useState<DevOpsDataCheck[]>();
  const [error, setError] = useState("");
  const [aligning, setAligning] = useState<number>();
  useEffect(() => {
    const request = new AbortController();
    void api<DevOpsDataCheck[]>(mevOnly ? "/devops/mev/check" : "/devops/data/check", { method: "POST", signal: request.signal })
      .then(setChecks).catch((failure) => {
        if (!request.signal.aborted) setError(getErrorMessage(failure));
      });
    return () => request.abort();
  }, [mevOnly]);

  const align = async (check: DevOpsDataCheck) => {
    setAligning(check.ticketId);
    setError("");
    try {
      const updated = await api<DevOpsDataCheck>(`/tickets/${check.ticketId}/devops/data/align`, {
        method: "POST",
        body: JSON.stringify(check.systems.filter(({ differences }) => differences.length)),
      });
      setChecks((current) => current?.map((row) => row.ticketId !== check.ticketId ? row : {
        ...updated,
        systems: row.systems.map((system) => updated.systems.find((result) => result.system === system.system) ?? system),
      }));
    } catch (failure) {
      setError(getErrorMessage(failure));
    } finally {
      setAligning(undefined);
    }
  };

  const issues = checks?.filter(({ systems }) => systems.some(({ differences, error }) => differences.length || error)) ?? [];
  const issueGroups = [
    { label: "BUG", mev: false },
    { label: "MEV", mev: true },
  ].filter(({ mev }) => !mevOnly || mev).map(({ label, mev }) => ({
    label,
    tickets: issues.filter(({ assignmentGroup }) => isMevTicket({ assignment_group: assignmentGroup }) === mev),
  }));
  return (
    <PersistentDevOpsDialog titleId="devops-data-report-title" title={mevOnly ? "Controllo MEV DevOps" : "Controllo DATI DevOps"}
      className="devops-report-dialog" onClose={onClose} closingDisabled={!mevOnly && aligning !== undefined}>
      {!checks && !error && <p role="status">{mevOnly ? "Controllo del tipo di work item MEV in corso…" : "Controllo di Severity e tipo di work item in corso…"}</p>}
      {error && <p role="alert">{error}</p>}
      {checks && <p>{checks.length ? `${checks.length} ticket controllati · ${issues.length} da verificare`
        : "Nessun ticket ServiceNow con un work item DevOps associato."}</p>}
      {issues.length > 0 &&
        <p>{mevOnly ? "I work item dei ticket MEV devono essere di tipo User Story." : "Ogni differenza mostra il valore in DevOps seguito dal valore atteso in base a ServiceNow."}</p>
      }
      {Boolean(checks?.length) && <div className="devops-data-groups">
        {issueGroups.map(({ label, tickets }) => (
          <section key={label} aria-labelledby={`devops-data-group-${label}`}>
            <h3 id={`devops-data-group-${label}`}>{label}</h3>
            {tickets.length ? (
              <ul className="devops-sync-issues" aria-label={`Differenze ${label}`}>
                {tickets.map((check) => (
                  <li key={check.ticketId}>
                    <strong>{check.ticketNumber}{check.assignmentGroup && ` · ${check.assignmentGroup}`}</strong>
                    {!mevOnly && <span>Priorità ServiceNow · {check.priority || "Non valorizzata"}</span>}
                    <ul className="devops-tag-issues">
                      {check.systems.filter(({ differences, error }) => differences.length || error).map((system) => (
                        <li key={system.system}>
                          <strong>{system.system} {system.workItemId}</strong>
                          {system.error && <div>{system.error}</div>}
                          {system.differences.map(({ field, actual, expected }) => (
                            <div key={field}>{field === "severity" ? "Severity" : "Tipo work item"} · DevOps: {actual ?? "Non valorizzato"} → <strong>ServiceNow: {expected}</strong></div>
                          ))}
                        </li>
                      ))}
                    </ul>
                    {!mevOnly && check.systems.some(({ differences }) => differences.length) && (
                      <button className="button button-secondary" type="button" disabled={aligning !== undefined}
                        onClick={() => void align(check)}>
                        {aligning === check.ticketId ? "Allineamento in corso…" : `Allinea ${check.ticketNumber} a ServiceNow`}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : <p>Nessuna discordanza.</p>}
          </section>
        ))}
      </div>}
    </PersistentDevOpsDialog>
  );
}

function hasDevOpsTagMismatch({ missing, controlTag, incorrectWarrantyTag }: DevOpsTagCheck["systems"][number]): boolean {
  return Boolean(missing.length || controlTag || incorrectWarrantyTag);
}

function alignTicketDevOpsTags(ticketId: number): Promise<DevOpsTagCheck> {
  return api<DevOpsTagCheck>(`/tickets/${ticketId}/devops/tags/align`, { method: "POST" });
}

function DevOpsTagIssues({ systems }: { systems: DevOpsTagCheck["systems"] }) {
  return <ul className="devops-tag-issues">
    {systems.filter((system) => system.error || hasDevOpsTagMismatch(system))
      .map(({ system, workItemId, error, missing, controlTag, incorrectWarrantyTag }) => (
        <li key={system}><strong>{system} {workItemId}</strong> · {error ?? [
          missing.length ? `Tag mancanti: ${missing.join(", ")}` : "",
          controlTag ? `Tag di controllo da rimuovere: ${controlTag}` : "",
          incorrectWarrantyTag ? `Tag di garanzia da rimuovere: ${incorrectWarrantyTag}` : "",
        ].filter(Boolean).join(" · ")}</li>
      ))}
  </ul>;
}

function DevOpsTagReport({ checks, aligningId, alignmentError, onAlign, onOpen }: {
  checks: DevOpsTagCheck[];
  aligningId?: number;
  alignmentError?: { ticketId: number; message: string };
  onAlign: (id: number) => void;
  onOpen: (id: number) => void;
}) {
  const unverified = checks.filter(({ systems }) => systems.some(({ error }) => error));
  const mismatches = checks.filter(({ systems }) =>
    systems.every(({ error }) => !error) && systems.some(hasDevOpsTagMismatch));
  const issues = checks.filter(({ systems }) => systems.some((system) => system.error || hasDevOpsTagMismatch(system)));
  return <>
    <p aria-live="polite">{checks.length ? `${checks.length} ticket controllati · ${checks.length - issues.length} allineati · ${mismatches.length} con difformità · ${unverified.length} non verificati`
      : "Nessun ticket con entrambi gli ID DevOps."}</p>
    {issues.length > 0 && <ul className="devops-sync-issues" aria-label="Esiti da verificare">
      {issues.map(({ ticketId, ticketNumber, closed, systems }) => (
        <li key={ticketId}>
          <strong>{ticketNumber}{closed ? " · Chiuso" : ""}</strong>
          <DevOpsTagIssues systems={systems} />
          {alignmentError?.ticketId === ticketId && <p role="alert">{alignmentError.message}</p>}
          {systems.some(({ error }) => error) && <span>Apri il ticket per ripetere la verifica.</span>}
          {closed && <span>Verifica i tag del ticket chiuso direttamente in DevOps.</span>}
          <div className="devops-tag-report-actions">
            {!closed && systems.every(({ error }) => !error) && systems.some(hasDevOpsTagMismatch) && (
              <button className="button button-primary" type="button" disabled={aligningId !== undefined}
                aria-label={`Allinea TAG DevOps per ${ticketNumber}`} onClick={() => onAlign(ticketId)}>
                {aligningId === ticketId ? "Allineamento in corso…" : "Allinea TAG DevOps"}
              </button>
            )}
            <button className="button button-secondary" type="button" disabled={aligningId !== undefined}
              onClick={() => onOpen(ticketId)}>Apri {ticketNumber}</button>
          </div>
        </li>
      ))}
    </ul>}
  </>;
}

function PersistentDevOpsDialog({ titleId, title, className, children, onClose, closingDisabled = false }: {
  titleId: string;
  title: string;
  className?: string;
  children: React.ReactNode;
  onClose: () => void;
  closingDisabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className={className ? `devops-result-dialog ${className}` : "devops-result-dialog"}
      aria-labelledby={titleId}
      onCancel={(event) => event.preventDefault()}
    >
      <h2 id={titleId}>{title}</h2>
      {children}
      <button className="button button-primary" type="button" disabled={closingDisabled} onClick={onClose}>Chiudi</button>
    </dialog>,
    document.body,
  );
}

type OperationalAlert = { key: string; ruleId: string; label: string; ticket: MonitoredTicket; phases: WorkboardSlaPhase[] };

function OperationalAlertMonitor({ configuration, username, operatorName, lastUpdatedAt, onOpen, detailOpen, onMatches }: {
  configuration: OperationalConfiguration;
  username: string;
  operatorName: string | null;
  lastUpdatedAt: string | null;
  onOpen: (id: number) => void;
  detailOpen: boolean;
  onMatches: (matches: ReadonlyMap<number, readonly string[]> | undefined) => void;
}) {
  const storageKey = `nova:alert-reminders:${username}`;
  const [muted, setMuted] = useState<Set<string>>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
      return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : []);
    } catch {
      return new Set();
    }
  });
  const mutedRef = useRef(muted);
  const previous = useRef<Set<string> | null>(null);
  const lastReminderAt = useRef(0);
  const [pending, setPending] = useState<OperationalAlert[]>([]);
  useEffect(() => () => onMatches(undefined), [onMatches]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const evaluate = async () => {
      try {
        const tickets = await loadAllOperationalTickets();
        if (cancelled) return;
        const now = Date.now();
        const reminder = previous.current === null || now - lastReminderAt.current >= 3_600_000;
        const matches = (configuration.alertRules ?? []).flatMap((rule) => tickets
          .filter((ticket) => !isCompletedTicket(ticket) && matchesOperationalRule(ticket, rule, { ...configuration, operatorName }, now))
          .map((ticket) => {
            const indicators = new Set(rule.criteria.flatMap((criterion) => criterion.field === "sla" ? [criterion.indicator] : []));
            return {
              key: JSON.stringify([rule.id, ticket.number]), ruleId: rule.id, label: rule.label, ticket,
              phases: (ticket.service_sla?.phases ?? []).filter((phase) =>
                phase.status !== "finished" && indicators.has(phase.indicator)),
            };
          }));
        const active = new Set(matches.map(({ key }) => key));
        const reasons = new Map<number, Set<string>>();
        for (const { ticket, label } of matches) {
          const labels = reasons.get(ticket.id) ?? new Set<string>();
          labels.add(label);
          reasons.set(ticket.id, labels);
        }
        onMatches(new Map([...reasons].map(([id, labels]) => [id, [...labels]])));
        const old = previous.current;
        const alerts = matches.filter(({ key }) =>
          (old !== null && !old.has(key)) || (reminder && !mutedRef.current.has(key)));
        previous.current = active;
        if (reminder) lastReminderAt.current = now;
        setPending((current) => {
          const pendingByKey = new Map(current.filter(({ key }) => active.has(key)).map((item) => [item.key, item]));
          for (const alert of alerts) pendingByKey.set(alert.key, alert);
          return [...pendingByKey.values()];
        });
      } catch {
        // Preserve the last confirmed conditions until the next successful refresh.
      } finally {
        if (!cancelled) timer = setTimeout(() => { void evaluate(); }, 60_000);
      }
    };
    void evaluate();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [configuration, lastUpdatedAt, operatorName, onMatches]);

  const first = pending[0];
  if (!first || detailOpen) return null;
  const ticketsForRule = pending.filter(({ ruleId }) => ruleId === first.ruleId);
  const dismissRule = () => setPending((current) => current.filter(({ ruleId }) => ruleId !== first.ruleId));
  return <PersistentDevOpsDialog key={first.ruleId} titleId="operational-alert-title" title={`Attenzione · ${first.label}`}
    className="operational-alert-dialog" onClose={dismissRule}>
    <p className="operational-alert-summary">
      {ticketsForRule.length} {ticketsForRule.length === 1 ? "ticket corrisponde alla regola" : "ticket corrispondono alla regola"}
    </p>
    <ul className="operational-alert-list" aria-label="Ticket intercettati dalla regola">
      {ticketsForRule.map(({ key, ticket, phases }) => <li key={key}>
        <div className="operational-alert-ticket">
          <div className="operational-alert-ticket-meta">
            <strong>{ticket.number}</strong>
            {ticket.servicenow_status && <span className="servicenow-status">{getServiceNowBadgeLabel(ticket)}</span>}
          </div>
          <p>{ticket.title}</p>
          {!!phases.length && <div className="operational-alert-phases">
            {phases.map((phase, index) => <div key={index} className="operational-alert-phase">
              <strong>{phase.indicator}</strong>
              <span>{phase.status === "paused" ? "Sospeso" : "In corso"}</span>
              <ServiceSlaThresholdResult phase={phase} />
            </div>)}
          </div>}
        </div>
        <div className="operational-alert-actions">
          <label><input type="checkbox" checked={muted.has(key)} onChange={(event) => {
            const updated = new Set(mutedRef.current);
            if (event.target.checked) updated.add(key);
            else updated.delete(key);
            mutedRef.current = updated;
            setMuted(updated);
            try { localStorage.setItem(storageKey, JSON.stringify([...updated])); } catch {
              // The preference remains active for the current session.
            }
          }} /> Non mostrare più i promemoria</label>
          <button type="button" className="button button-secondary" aria-label={`Apri dettaglio ${ticket.number}`}
            onClick={() => {
              dismissRule();
              onOpen(ticket.id);
            }}>Apri dettaglio</button>
        </div>
      </li>)}
    </ul>
  </PersistentDevOpsDialog>;
}

function DevOpsResultDialog({ result, onClose, onRetry, retrying }: {
  result: DevOpsPairResult; onClose: () => void; onRetry?: () => void; retrying: boolean;
}) {
  return (
    <PersistentDevOpsDialog titleId="devops-result-title"
      title={result.linked ? "BUG TCS e SOGEI collegati" : "Operazione Azure DevOps incompleta"}
      onClose={onClose} closingDisabled={retrying}>
      {result.error && <p role="alert">{result.error}</p>}
      <dl>
        <dt>TCS</dt>
        <dd>{result.tcs ? <a href={result.tcs.url} target="_blank" rel="noreferrer">BUG {result.tcs.id}</a> : "ID non disponibile"}</dd>
        <dt>SOGEI</dt>
        <dd>{result.sogei ? <a href={result.sogei.url} target="_blank" rel="noreferrer">BUG {result.sogei.id}</a> : "ID non disponibile"}</dd>
      </dl>
      {!result.linked && onRetry && (
        <button type="button" className="button button-secondary" disabled={retrying} onClick={onRetry}>
          {retrying ? "Collegamento in corso…" : "Riprova collegamento"}
        </button>
      )}
    </PersistentDevOpsDialog>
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
            <span>Gestione applicativa</span>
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

const settingsSections = [
  { id: "cards", icon: "dashboard", label: "Card", keys: ["dashboardCards", "queueCards"] },
  { id: "groups", icon: "filter", label: "Gestione", keys: ["managementGroups"] },
  { id: "conditions", icon: "ticket", label: "Condizioni", keys: ["ticketConditions"] },
  { id: "monitoring", icon: "layers", label: "Monitoraggio SLA", keys: ["serviceSla"] },
  { id: "work-rules", icon: "flow", label: "Regole di lavoro", keys: ["workQueueGroups", "workRules"] },
  { id: "alert-rules", icon: "ticket", label: "Regole di avviso", keys: ["alertRules"] },
  { id: "integrations", icon: "plug", label: "Integrazioni", keys: ["sogeiTicketUrlBase", "azureDevOps", "azureDevOpsSogei"] },
  { id: "user", icon: "user", label: "Dati utente", keys: [] },
  { id: "history", icon: "history", label: "Cronologia", keys: [] },
] as const satisfies readonly { id: string; icon: keyof typeof consoleIconPaths; label: string; keys: readonly (keyof OperationalConfiguration)[] }[];

export function ConfigurationPage({
  configuration, savedConfiguration, history, loading, saving, operator, onChange, onSubmit, onReset,
}: {
  configuration: OperationalConfiguration | null;
  savedConfiguration: OperationalConfiguration | null;
  history: OperationalConfigurationEvent[];
  loading: boolean;
  saving: boolean;
  operator?: { operatorName: string | null; operatorUsername: string | null; operatorType: OperatorType | null };
  onChange: (update: (current: OperationalConfiguration) => OperationalConfiguration) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onReset: () => void;
}) {
  const [activeSection, setActiveSection] = useState<(typeof settingsSections)[number]["id"]>("cards");
  const resetConfirmation = useRef<HTMLDialogElement>(null);
  const sectionsWithChanges = settingsSections.filter(({ keys }) => configuration && savedConfiguration
    && keys.some((key) => JSON.stringify(configuration[key]) !== JSON.stringify(savedConfiguration[key])));
  const hasChanges = sectionsWithChanges.length > 0;
  return (
    <div className="workboard configuration-page">
      <h1>Configurazione Control Tower</h1>

      {loading && <div className="queue-state">Caricamento configurazione…</div>}
      {!loading && !configuration && <div className="queue-state">Configurazione non disponibile.</div>}
      {!loading && configuration && (
        <>
          <form className="settings-form" onSubmit={onSubmit} onInvalidCapture={(event) => {
            const field = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
            const panel = field.closest<HTMLElement>("[data-settings-section]");
            if (!panel?.hidden) return;
            event.preventDefault();
            if (event.currentTarget.querySelector("input:invalid, select:invalid, textarea:invalid") !== field) return;
            const section = settingsSections.find(({ id }) => id === panel.dataset.settingsSection);
            if (!section) return;
            setActiveSection(section.id);
            requestAnimationFrame(() => { field.focus(); field.reportValidity(); });
          }}>
            <div className="workboard-panel settings-actions">
              <div className="settings-save-status">
                <strong role="status" data-pending={hasChanges}>{hasChanges ? "Modifiche da salvare" : "Nessuna modifica in sospeso"}</strong>
                <span>Ultimo aggiornamento: {formatDate(savedConfiguration?.updatedAt)}</span>
              </div>
              <button className="workboard-filters-toggle" type="button" aria-haspopup="dialog"
                onClick={() => resetConfirmation.current?.showModal()} disabled={saving}>Ripristina valori predefiniti</button>
              <button className="workboard-primary" type="submit" disabled={saving || Boolean(savedConfiguration && !hasChanges)}>
                {saving ? "Salvataggio…" : "Salva configurazione"}
              </button>
            </div>
            <div className="settings-layout">
              <nav className="workboard-panel settings-navigation" aria-label="Sezioni delle impostazioni">
                {settingsSections.map(({ id, icon, label }) => (
                  <button type="button" key={id} aria-current={activeSection === id ? "true" : undefined}
                    aria-controls={`settings-section-${id}`} onClick={() => setActiveSection(id)}>
                    <span className={`settings-nav-label settings-nav-label--${id}`}><ConsoleIcon name={icon} />{label}</span>
                    {sectionsWithChanges.some((section) => section.id === id) && <small>Modificato</small>}
                  </button>
                ))}
              </nav>
              <div className="settings-panels">
                <div id="settings-section-user" data-settings-section="user" hidden={activeSection !== "user"}>
                  <section className="workboard-panel settings-card" aria-labelledby="settings-user-title">
                    <div className="card-title"><h2 id="settings-user-title">Dati utente</h2></div>
                    <dl className="workboard-states">
                      <div><dt>Nominativo</dt><dd>{operator?.operatorName || "—"}</dd></div>
                      <div><dt>Nome utente</dt><dd>{operator?.operatorUsername || "—"}</dd></div>
                      <div><dt>Tipo operatore</dt><dd>{operator?.operatorType?.label ?? "—"}</dd></div>
                    </dl>
                  </section>
                </div>
                <div id="settings-section-cards" data-settings-section="cards" hidden={activeSection !== "cards"}>
                  <DashboardCardSettings
                    cards={configuration.dashboardCards ?? DEFAULT_DASHBOARD_CARDS}
                    queueCards={configuration.queueCards ?? DEFAULT_QUEUE_CARDS}
                    onChange={(list, update) => onChange((current) => ({
                      ...current,
                      [list]: update(current[list] ?? (list === "queueCards" ? DEFAULT_QUEUE_CARDS : DEFAULT_DASHBOARD_CARDS)),
                    }))}
                    onReorder={(update) => onChange((current) => ({
                      ...current,
                      dashboardCards: (current.dashboardCards ?? DEFAULT_DASHBOARD_CARDS).map((card) => update(card, "dashboardCards")),
                      queueCards: (current.queueCards ?? DEFAULT_QUEUE_CARDS).map((card) => update(card, "queueCards")),
                    }))}
                  />
                </div>
                <div id="settings-section-conditions" data-settings-section="conditions" hidden={activeSection !== "conditions"}>
                  <TicketConditionSettings
                    rules={configuration.ticketConditions ?? DEFAULT_TICKET_CONDITIONS}
                    cards={[...(configuration.dashboardCards ?? DEFAULT_DASHBOARD_CARDS), ...(configuration.queueCards ?? DEFAULT_QUEUE_CARDS)]}
                    onChange={(update) => onChange((current) => ({
                      ...current, ticketConditions: update(current.ticketConditions ?? DEFAULT_TICKET_CONDITIONS),
                    }))}
                  />
                </div>
                <div id="settings-section-groups" data-settings-section="groups" hidden={activeSection !== "groups"}>
                  <ManagementGroupSettings groups={getManagementGroups(configuration)}
                    onChange={(update) => onChange((current) => ({
                      ...current, managementGroups: update(getManagementGroups(current)),
                    }))} />
                </div>
                <div id="settings-section-integrations" data-settings-section="integrations" hidden={activeSection !== "integrations"}>
                  <section className="workboard-panel settings-card">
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

                  <section className="workboard-panel settings-card">
                    <div className="card-title"><div><span className="card-kicker">COLLEGAMENTO SVILUPPO</span><h2>Azure DevOps</h2></div></div>
                    <p className="settings-note">
                      Configura separatamente i campi dei due progetti. I token si impostano sul backend con
                      <code> AZURE_DEVOPS_PAT</code> (TCS) e <code>AZURE_DEVOPS_SOGEI_PAT</code> (SOGEI).
                      Il numero ServiceNow e i tag di collegamento vengono aggiunti automaticamente in <code>System.Tags</code>.
                    </p>
                    {(["azureDevOps", "azureDevOpsSogei"] as const).map((key) => {
                      const target = key === "azureDevOps" ? "TCS" : "SOGEI";
                      const settings = configuration[key] ?? {
                        ...configuration.azureDevOps, projectUrl: "", areaPath: undefined, iterationPath: undefined,
                      };
                      const changeTarget = (patch: Partial<typeof settings>) => onChange((current) => ({
                        ...current,
                        [key]: {
                          ...(current[key] ?? {
                            ...current.azureDevOps, projectUrl: "", areaPath: undefined, iterationPath: undefined,
                          }),
                          ...patch,
                        },
                      }));
                      return (
                        <fieldset key={key} className="devops-target-settings">
                          <legend>Azure DevOps {target}</legend>
                          <div className="settings-grid">
                            <label className="settings-field">
                              <span>URL del progetto Azure DevOps {target}</span>
                              <input className="settings-url-input" type="url" maxLength={2048}
                                value={settings.projectUrl} placeholder="https://dev.azure.com/organizzazione/progetto"
                                onChange={(event) => changeTarget({ projectUrl: event.target.value })} />
                            </label>
                            <label className="settings-field">
                              <span>Tipo work item</span>
                              <input required maxLength={64} value={settings.workItemType}
                                onChange={(event) => changeTarget({ workItemType: event.target.value })} />
                            </label>
                            <label className="settings-field">
                              <span>Area Path</span>
                              <input maxLength={512} value={settings.areaPath ?? ""} placeholder="Predefinito del progetto"
                                onChange={(event) => changeTarget({ areaPath: event.target.value })} />
                            </label>
                            <label className="settings-field">
                              <span>Iteration Path</span>
                              <input maxLength={512} value={settings.iterationPath ?? ""} placeholder="Predefinito del progetto"
                                onChange={(event) => changeTarget({ iterationPath: event.target.value })} />
                            </label>
                            {([
                              ["title", "Breve descrizione → Titolo"],
                              ["reproSteps", "Descrizione → Repro Steps"],
                              ["severity", "Severity"],
                              ["tags", "Tag"],
                            ] as const).map(([field, label]) => (
                              <label className="settings-field" key={field}>
                                <span>{label} · campo DevOps</span>
                                <input required maxLength={128} value={settings.fieldMappings[field]} onChange={(event) =>
                                  changeTarget({ fieldMappings: { ...settings.fieldMappings, [field]: event.target.value } })} />
                              </label>
                            ))}
                            <label className="settings-field">
                              <span>Tag fissi (separati da virgola)</span>
                              <input maxLength={512} value={settings.tags}
                                onChange={(event) => changeTarget({ tags: event.target.value })} />
                            </label>
                          </div>
                          <h3 className="settings-subheading">Mappatura Priorità → Severity</h3>
                          <div className="settings-grid">
                            {(["1", "2", "3", "4"] as const).map((priority) => (
                              <label className="settings-field" key={priority}>
                                <span>Priorità ServiceNow {priority}</span>
                                <input required maxLength={64} value={settings.severityMapping[priority]} onChange={(event) =>
                                  changeTarget({ severityMapping: { ...settings.severityMapping, [priority]: event.target.value } })} />
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      );
                    })}
                  </section>

                </div>
                <div id="settings-section-monitoring" data-settings-section="monitoring" hidden={activeSection !== "monitoring"}>
                  <ServiceSlaSettings config={configuration.serviceSla ?? DEFAULT_SERVICE_SLA}
                    onChange={(update) => onChange((current) => ({
                      ...current, serviceSla: update(current.serviceSla ?? DEFAULT_SERVICE_SLA),
                    }))} />
                </div>
                <div id="settings-section-work-rules" data-settings-section="work-rules" hidden={activeSection !== "work-rules"}>
                  <WorkQueueGroupSettings groups={getWorkConfiguration(configuration).groups} rules={getWorkConfiguration(configuration).rules}
                    onChange={(workQueueGroups) => onChange((current) => ({
                      ...current, workQueueGroups, workRules: getWorkConfiguration(current).rules,
                    }))} />
                  <OperationalPrioritySettings configuration={configuration}
                    onChange={(workRules) => onChange((current) => ({
                      ...current, workRules, workQueueGroups: getWorkConfiguration(current).groups,
                    }))} />
                </div>
                <div id="settings-section-alert-rules" data-settings-section="alert-rules" hidden={activeSection !== "alert-rules"}>
                  <OperationalPrioritySettings alerts configuration={configuration}
                    onChange={(alertRules) => onChange((current) => ({ ...current, alertRules }))} />
                </div>

                <div id="settings-section-history" data-settings-section="history" hidden={activeSection !== "history"}>
                  <section className="workboard-panel settings-card">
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
                </div>
              </div>
            </div>
          </form>
          <dialog ref={resetConfirmation} className="devops-result-dialog"
            aria-labelledby="configuration-reset-title" aria-describedby="configuration-reset-description">
            <h2 id="configuration-reset-title">Ripristinare i valori predefiniti?</h2>
            <p id="configuration-reset-description">
              Tutte le impostazioni salvate verranno sostituite con i valori predefiniti. Le modifiche in corso andranno perse.
            </p>
            <div className="form-actions">
              <button type="button" className="button button-secondary" onClick={() => resetConfirmation.current?.close()}>Annulla</button>
              <button type="button" className="button button-danger" disabled={saving} onClick={() => {
                resetConfirmation.current?.close();
                onReset();
              }}>Conferma ripristino</button>
            </div>
          </dialog>
        </>
      )}
    </div>
  );
}

function useRuleTime(cards: DashboardCardConfiguration[], actionRules: NextActionConfiguration["nextActionRules"],
  conditions = DEFAULT_TICKET_CONDITIONS, workRules: NextActionConfiguration["workRules"] = []) {
  const [now, setNow] = useState(Date.now);
  const criteria = [
    ...[...cards, ...(actionRules ?? [])].flatMap(({ rules }) => rules),
    ...conditions.flatMap(getTicketConditionCriteria).filter(isSharedConditionCriterion),
    ...workRules.flatMap(({ criteria }) => criteria),
  ]
    .filter((rule) => "operator" in rule);
  const liveDateComparison = criteria.some(
    ({ relative, value }) => relative?.reference === "now" || value === DASHBOARD_CARD_DATE_REFERENCE_NOW,
  );
  const calendarComparison = criteria.some(
    ({ operator, value }) => operator === "older_than_days" || value === DASHBOARD_CARD_DATE_REFERENCE_TODAY,
  ) || workRules.some(({ criteria }) => criteria.some(({ field }) => field === "elapsedHours"))
    || conditions.some((condition) => getTicketConditionCriteria(condition).some(
    ({ field, value }) => value !== null && (field === "minHoursInStatus" || field === "minHoursInL2Status"),
  ));
  useEffect(() => {
    if (!liveDateComparison && !calendarComparison) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), liveDateComparison ? 1_000 : 30_000);
    return () => window.clearInterval(timer);
  }, [liveDateComparison, calendarComparison]);
  return now;
}

type QueueScope = "all" | "work" | "highlighted";
type SetTicketHighlight = (id: number, highlighted: boolean) => Promise<void>;
type SaveQuickNote = (id: number, note: string) => Promise<void>;

function cardIncludes(card: DashboardCardConfiguration | undefined, field: "includeMev" | "includeCompleted"): boolean {
  return card?.[field] ?? card?.includeMevAndCompleted ?? false;
}

function renderCardRows<T extends DashboardCardConfiguration>(cards: T[], render: (card: T) => React.ReactNode) {
  const rows = new Map<number, T[]>();
  for (const card of cards) {
    const row = card.row ?? 1;
    const rowCards = rows.get(row) ?? [];
    rowCards.push(card);
    rows.set(row, rowCards);
  }
  return [...rows].sort(([first], [second]) => first - second).map(([row, rowCards]) => (
    <div className="workboard-summary-metrics" key={row}>{rowCards.sort(compareCardPositions).map(render)}</div>
  ));
}

export function Dashboard({
  onRefreshDevOpsStates, devOpsStatesRefreshing = false, onCheckDevOpsTags, onCheckDevOpsData, onCheckDevOpsMev,
  error, allTickets, loading, filters, view, includeCompletedTickets, includeMevTickets, cards = DEFAULT_DASHBOARD_CARDS,
  sogeiTicketUrlBase = "", devOpsProjectUrl = "", onSearch,
  onToggleAssignedGroup, onFilterServiceNowStatusCategory, onFilterSeverity,
  onToggleDistributor, onToggleL3AssignmentGroup, onOnlyMine, onResetFilters, onView, onOpen, onIncludeCompletedTickets,
  onIncludeMevTickets, onSetHighlight, onSaveQuickNote, onClaimTicket, alertReasons,
}: {
  onRefreshDevOpsStates?: () => void;
  onCheckDevOpsTags?: () => void;
  onCheckDevOpsData?: () => void;
  onCheckDevOpsMev?: () => void;
  devOpsStatesRefreshing?: boolean;
  error: string;
  allTickets: MonitoredTicket[];
  loading: boolean;
  filters: OperationalFilters;
  view: DashboardView;
  includeCompletedTickets: boolean;
  includeMevTickets: boolean;
  cards?: DashboardCardConfiguration[];
  sogeiTicketUrlBase?: string;
  devOpsProjectUrl?: string;
  onSearch: (value: string) => void;
  onToggleAssignedGroup: (group: AssignedGroupFilter) => void;
  onFilterServiceNowStatusCategory: (value: ServiceNowStatusCardKey) => void;
  onToggleDistributor: (value: string) => void;
  onToggleL3AssignmentGroup: (value: string) => void;
  onFilterSeverity: (value: string) => void;
  onOnlyMine: (value: boolean) => void;
  onResetFilters: () => void;
  onView: (value: DashboardView) => void;
  onOpen: (id: number, editNextAction?: boolean) => void;
  onIncludeCompletedTickets: (value: boolean) => void;
  onIncludeMevTickets: (value: boolean) => void;
  onSetHighlight?: SetTicketHighlight;
  onSaveQuickNote?: SaveQuickNote;
  onClaimTicket?: (id: number) => Promise<void>;
  alertReasons?: ReadonlyMap<number, readonly string[]>;
}) {
  const [summaryFilter, setSummaryFilter] = useState<string | null>(null);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [showAttendedTickets, setShowAttendedTickets] = useState(false);
  const [queueTab, setQueueTab] = useState<QueueScope>("all");
  const [columnOrder, setColumnOrder] = useState<QueueColumnOrder | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [previewVisible, setPreviewVisible] = useState(true);
  const selectedStatus = SERVICENOW_STATUS_CARDS.find(({ key }) => key === filters.serviceNowStatusCategory);
  const queueCards = filters.queueCards ?? DEFAULT_QUEUE_CARDS;
  const selectedQueueCard = queueCards.find(({ id }) => id === `queue-${queueTab}`);
  const personalCard = queueCards.find(({ id }) => id === "queue-mine");
  const onlyMine = filters.onlyMine && personalCard !== undefined;
  const queueIncludes = (field: "includeMev" | "includeCompleted") =>
    cardIncludes(selectedQueueCard, field) || (onlyMine && cardIncludes(personalCard, field));
  const queueIncludesMev = queueIncludes("includeMev");
  const queueIncludesCompleted = queueIncludes("includeCompleted");
  const eligibleTickets = useMemo(() => includeMevTickets ? allTickets : allTickets.filter((ticket) => !isMevTicket(ticket)),
    [allTickets, includeMevTickets]);
  const activeCard = cards.find(({ id }) => id === summaryFilter);
  const cardIncludesMev = cardIncludes(activeCard, "includeMev");
  const cardIncludesCompleted = cardIncludes(activeCard, "includeCompleted");
  const scopeTickets = queueIncludesMev ? allTickets : eligibleTickets;
  const includeClosedInScope = includeCompletedTickets || queueIncludesCompleted;
  const countedCandidates = cardIncludesMev ? allTickets : scopeTickets;
  const countCompleted = includeClosedInScope || cardIncludesCompleted;
  const countedTickets = useMemo(
    () => countCompleted ? countedCandidates : countedCandidates.filter((ticket) => !isCompletedTicket(ticket)),
    [countedCandidates, countCompleted],
  );
  const options = useMemo(() => {
    const tickets = countedTickets;
    return [...new Set(tickets
      .filter((ticket) => getServiceNowStatusCardKey(ticket.servicenow_status) === "waiting_distributor")
      .map((ticket) => ticket.distributor.trim())
      .filter(Boolean))].sort((a, b) => a.localeCompare(b, "it"));
  }, [countedTickets]);
  const l3AssignmentGroups = useMemo(() => {
    const l3Tickets = filterOperationalTickets(countedTickets, {
      ...emptyOperationalFilters(),
      assignedGroups: ["L3"],
      groupCardFilters: filters.groupCardFilters,
      groupCardFilterModes: filters.groupCardFilterModes,
      managementGroups: filters.managementGroups,
    }, true);
    return [...new Set(l3Tickets.map((ticket) => ticket.assignment_group.trim()).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "it"));
  }, [countedTickets, filters.groupCardFilters, filters.groupCardFilterModes, filters.managementGroups]);
  const now = useRuleTime([...cards, ...queueCards], filters.nextActionRules, filters.ticketConditions, filters.workRules);
  const queueFilters = useMemo(() => ({ ...filters, dashboardCards: cards, onlyMine, personalCard }), [filters, cards, onlyMine, personalCard]);
  const matchesScope = useCallback((ticket: MonitoredTicket, card: DashboardCardConfiguration | null | undefined = selectedQueueCard) =>
    !card || matchesDashboardCard(ticket, card, now, filters.operatorName), [selectedQueueCard, now, filters.operatorName]);
  const queueTickets = useMemo(() => filterOperationalTickets(
    scopeTickets,
    queueFilters,
    includeClosedInScope,
    now,
  ).filter((ticket) => matchesScope(ticket)),
  [scopeTickets, queueFilters, includeClosedInScope, matchesScope, now]);
  const summaryCards = useMemo(() => {
    return cards.map((card) => {
      const candidates = cardIncludes(card, "includeMev") ? allTickets : scopeTickets;
      const includeClosed = includeClosedInScope || cardIncludes(card, "includeCompleted");
      const tickets = candidates === scopeTickets && includeClosed === includeClosedInScope
        ? queueTickets
        : filterOperationalTickets(candidates, queueFilters, includeClosed, now).filter((ticket) => matchesScope(ticket));
      return { ...card, tickets: tickets.filter((ticket) => matchesDashboardCard(ticket, card, now, queueFilters.operatorName)) };
    });
  }, [allTickets, cards, queueFilters, matchesScope, queueTickets, now, scopeTickets, includeClosedInScope]);
  const visibleTickets = summaryCards.find(({ id }) => id === summaryFilter)?.tickets ?? queueTickets;
  const facetTickets = (overrides: Partial<OperationalFilters>, scope = queueTab, includeClosed = includeCompletedTickets,
    candidates?: MonitoredTicket[]) => {
    const scopeCard = queueCards.find(({ id }) => id === `queue-${scope}`);
    const includes = (field: "includeMev" | "includeCompleted") => cardIncludes(scopeCard, field)
      || cardIncludes(activeCard, field)
      || ((overrides.onlyMine ?? onlyMine) && cardIncludes(personalCard, field));
    return filterOperationalTickets(candidates ?? (includes("includeMev") ? allTickets : eligibleTickets),
      { ...queueFilters, ...overrides }, includeClosed || includes("includeCompleted"), now)
      .filter((ticket) => matchesScope(ticket, scopeCard ?? null)
        && (!activeCard || matchesDashboardCard(ticket, activeCard, now, filters.operatorName)));
  };
  const managementGroups = getManagementGroups(filters);
  const selectedManagementGroups = managementGroups.filter(({ id }) => filters.assignedGroups.includes(id));
  const queueManagementGroups = selectedManagementGroups.length ? selectedManagementGroups : managementGroups;
  const assignedGroupCounts = Object.fromEntries(managementGroups.map(({ id }) => [
    id, facetTickets({ assignedGroups: [id], l3AssignmentGroups: id === "L3" ? filters.l3AssignmentGroups : [] }).length,
  ]));
  const severityCounts = new Map(getSeverityDistribution(facetTickets({ severity: "" })).map(({ severity, count }) => [severity, count]));
  const severityDistribution = getSeverityDistribution(countedTickets).map(({ severity }) => ({
    severity, count: severityCounts.get(severity) ?? 0,
  }));
  const statusCount = (status: ServiceNowStatusCardKey) => facetTickets({
    serviceNowStatus: "",
    serviceNowStatusCategory: status,
    distributors: status === "waiting_distributor" ? filters.distributors : [],
  }, "all").length;
  const completedTicketCount = facetTickets({}, "all", true).filter(isCompletedTicket).length;
  const mevTicketCount = facetTickets({}, queueTab, includeCompletedTickets, allTickets.filter(isMevTicket)).length;
  const l3Counts = countBy(facetTickets({ l3AssignmentGroups: [] }), (ticket) => ticket.assignment_group.trim());
  const distributorCounts = countBy(facetTickets({ distributors: [] }), (ticket) => ticket.distributor.trim());
  const activeFilters: Array<{ label: string; removeLabel?: string; clear: () => void }> = [
    ...managementGroups.filter(({ id }) => filters.assignedGroups.includes(id))
      .map(({ id, label }) => ({ label: `Gruppo ${label}`, clear: () => onToggleAssignedGroup(id) })),
    ...filters.l3AssignmentGroups.map((group) => ({ label: `Gruppo assegnatario ${group}`, clear: () => onToggleL3AssignmentGroup(group) })),
    ...filters.distributors.map((distributor) => ({ label: `Distributore ${distributor}`, clear: () => onToggleDistributor(distributor) })),
  ];
  if (filters.severity) activeFilters.push({ label: `Severità ${filters.severity}`, removeLabel: `Rimuovi severità ${filters.severity}`, clear: () => onFilterSeverity("") });
  if (selectedStatus) activeFilters.push({ label: selectedStatus.label, clear: () => onFilterServiceNowStatusCategory(selectedStatus.key) });
  if (onlyMine) activeFilters.push({ label: personalCard.label, clear: () => onOnlyMine(false) });
  if (queueTab !== "all" && selectedQueueCard) activeFilters.push({ label: selectedQueueCard.label, clear: () => setQueueTab("all") });
  const mevIncludedByCard = queueIncludesMev || cardIncludesMev;
  const completedIncludedByCard = queueIncludesCompleted || cardIncludesCompleted;
  if (!completedIncludedByCard && includeCompletedTickets) activeFilters.push({ label: "Includi ticket completati", clear: () => onIncludeCompletedTickets(false) });
  if (!mevIncludedByCard && includeMevTickets) activeFilters.push({ label: "Includi MEV", clear: () => onIncludeMevTickets(false) });
  if (activeCard) activeFilters.push({ label: activeCard.label, clear: () => setSummaryFilter(null) });
  if (filters.search.trim()) activeFilters.push({ label: `Ricerca «${filters.search.trim()}»`, clear: () => onSearch("") });
  if (showAttendedTickets) activeFilters.push({ label: "Ticket attenzionati", clear: () => setShowAttendedTickets(false) });
  const canReset = activeFilters.length > 0 || columnOrder !== null || view !== "all";
  const managementLabel = (ticket: MonitoredTicket) => getTicketManagementGroup(ticket, queueManagementGroups)?.label;
  const nextActionText = (ticket: MonitoredTicket) => getNextAction(ticket, queueFilters, now).text;
  const queueColumnValues = {
    status: getServiceNowBadgeLabel,
    nextAction: nextActionText,
    management: managementLabel,
    tag: (ticket: MonitoredTicket) => splitServiceNowTags(ticket.tag).map(getServiceNowTagLabel).join("; "),
    sogeiId: getWorkboardSogeiId,
  };
  const orderedTickets = columnOrder ? sortQueueByColumn(visibleTickets, columnOrder, filters.ticketConditions, now, queueFilters,
    (ticket, column) => queueColumnValues[column](ticket))
    : sortQueueTickets(visibleTickets);
  const availableQueueGroups = filters.workQueueGroups ?? [];
  const selectedQueueGroup = availableQueueGroups.find(({ id }) => view === `work-group:${id}`);
  const selectedSection = selectedQueueGroup
    ? groupTicketsByOperationalPriority(orderedTickets, queueFilters, now, !columnOrder)
      .sections.find(({ id }) => id === selectedQueueGroup.id)
    : undefined;
  const ticketsInView = selectedSection?.tickets ?? orderedTickets;
  const attendedTickets = ticketsInView.filter(({ id }) => alertReasons?.has(id));
  const sortedTickets = showAttendedTickets ? attendedTickets : ticketsInView;
  const preview = sortedTickets.find((ticket) => ticket.id === selectedId) ?? sortedTickets[0];
  const splitMyActivities = onlyMine && sortedTickets.some((ticket) =>
    isAssignedToOperator(ticket.servicenow_assigned_to, filters.operatorName))
    && sortedTickets.every((ticket) => isAssignedToOperator(ticket.app_assigned_to, filters.operatorName)
      || isAssignedToOperator(ticket.servicenow_assigned_to, filters.operatorName));

  const cardsWithTicketBackground = [
    ...cards.map((card) => ({ ...card, row: card.row ?? 1 })),
    ...queueCards.map((card) => ({ ...card, row: card.row ?? 2 })),
  ].filter(({ background }) => background && background !== "auto")
    .sort((first, second) => first.row - second.row || compareCardPositions(first, second));

  const renderQueueRows = (tickets: MonitoredTicket[]) => (
    <WorkboardTicketRows tickets={tickets} label="Ticket in coda" selectedId={previewVisible ? preview?.id : undefined}
      alertReasons={showAttendedTickets ? alertReasons : undefined}
      condition={(ticket) => <TicketConditionBadge ticket={ticket} rules={filters.ticketConditions} now={now} configuration={queueFilters} />}
      ticketBackground={(ticket) => cardsWithTicketBackground.find((card) => matchesScope(ticket, card))?.background}
      ticketMetadata={previewVisible ? undefined : (ticket) => ({
        status: getServiceNowBadgeLabel(ticket),
        nextAction: nextActionText(ticket),
        management: managementLabel(ticket),
      })}
      onSelect={(id) => {
        setSelectedId(id);
        if (!previewVisible) onOpen(id);
      }} />
  );

  const renderQueue = (tickets: MonitoredTicket[]) => {
    if (!selectedSection) return renderQueueRows(tickets);
    const byRule = new Map<string, MonitoredTicket[]>();
    for (const ticket of tickets) {
      const ruleId = selectedSection.ruleByTicketId.get(ticket.id);
      if (!ruleId) continue;
      const members = byRule.get(ruleId) ?? [];
      members.push(ticket);
      byRule.set(ruleId, members);
    }
    return <div className="operational-sections">
      {selectedSection.matchingRules.map(({ id, label }) => {
        const members = byRule.get(id);
        if (!members?.length) return null;
        return <details key={id} open className="operational-section">
          <summary className="operational-section-heading">
            <ConsoleIcon name="chevron" />
            <strong className="operational-section-label">{label}</strong>
            <span className="operational-section-count">{members.length}</span>
          </summary>
          {renderQueueRows(members)}
        </details>;
      })}
    </div>;
  };

  const assignmentSections = [
    { field: "app_assigned_to", label: "Assegnati dall’applicativo" },
    { field: "servicenow_assigned_to", label: "Assegnati da ServiceNow" },
  ] as const;

  return (
    <div className="workboard">
      <h1>Quadro operativo</h1>
      {(onRefreshDevOpsStates || onCheckDevOpsTags || onCheckDevOpsData || onCheckDevOpsMev) && (
        <div className="workboard-devops-controls">
          {onRefreshDevOpsStates && (
            <button type="button" className="workboard-filters-toggle"
              disabled={devOpsStatesRefreshing} onClick={onRefreshDevOpsStates}>
              {devOpsStatesRefreshing ? "Aggiornamento stati DevOps…" : "Aggiorna stati DevOps"}
            </button>
          )}
          {onCheckDevOpsTags && (
            <button type="button" className="workboard-filters-toggle" onClick={onCheckDevOpsTags}>
              Controlla TAG sui DevOps
            </button>
          )}
          {onCheckDevOpsData && (
            <button type="button" className="workboard-filters-toggle" onClick={onCheckDevOpsData}>
              Controlla DATI sui DevOps
            </button>
          )}
          {onCheckDevOpsMev && (
            <button type="button" className="workboard-filters-toggle" onClick={onCheckDevOpsMev}>
              Controlla MEV su DevOps
            </button>
          )}
        </div>
      )}
      {(summaryCards.length > 0 || queueCards.length > 0) && <section className="workboard-card-layout" aria-label="Card del quadro operativo">
        {renderCardRows([
          ...summaryCards.map((card) => ({ ...card, kind: "summary" as const })),
          ...queueCards.map((card) => ({ ...card, row: card.row ?? 2, kind: "queue" as const })),
        ], (card) => {
          if (card.kind === "summary") return (
            <button type="button" key={`summary-${card.id}`} data-color={card.color} data-size={card.size ?? "small"} className={`workboard-metric metric-${card.id}`}
              data-background={getCardBackground(card)}
              aria-pressed={summaryFilter === card.id}
              onClick={() => setSummaryFilter((current) => current === card.id ? null : card.id)}>
              <strong>{loading ? "—" : card.tickets.length}</strong>
              <span>{card.label}</span>
              <ConsoleIcon name="chevron" />
            </button>
          );
          const scope = card.id.slice("queue-".length) as QueueScope | "mine";
          const personal = scope === "mine";
          const label = scope === "all" && card.label === "Tutti gli aperti" && includeCompletedTickets ? "Tutti i ticket" : card.label;
          const count = personal ? facetTickets({ onlyMine: true }).length
            : facetTickets(scope !== queueTab && filters.serviceNowStatusCategory
              ? { serviceNowStatusCategory: "", serviceNowStatus: "", distributors: [] } : {}, scope).length;
          return (
            <button type="button" key={`queue-${card.id}`} className="workboard-metric workboard-scope-card" data-color={card.color} data-size={card.size ?? "small"}
              data-background={getCardBackground(card)}
              aria-label={label} aria-pressed={personal ? onlyMine : queueTab === scope}
              onClick={() => {
                if (scope === "mine") {
                  onOnlyMine(!onlyMine);
                  return;
                }
                if (queueTab === scope) return;
                setQueueTab(scope);
                if (filters.serviceNowStatusCategory) onFilterServiceNowStatusCategory(filters.serviceNowStatusCategory);
              }}>
              <strong>{loading ? "—" : count}</strong>
              <span>{label}</span>
              <ConsoleIcon name="chevron" />
            </button>
          );
        })}
      </section>}
      <div className="workboard-toolbar workboard-queue-toolbar">
        {(cardIncludesMev || cardIncludesCompleted) && <div className="workboard-inclusions">
          La card include {[cardIncludesMev && "MEV", cardIncludesCompleted && "completati"].filter(Boolean).join(" e ")}.
        </div>}
        {(!mevIncludedByCard || !completedIncludedByCard) && <div className="workboard-inclusions" role="group" aria-label="Includi nella coda">
          <strong>Includi nella coda</strong>
          {!mevIncludedByCard && <label>
            <input type="checkbox" checked={includeMevTickets} onChange={(event) => onIncludeMevTickets(event.target.checked)} />
            MEV <span aria-hidden="true">· {loading ? "—" : mevTicketCount}</span>
          </label>}
          {!completedIncludedByCard && <label>
            <input type="checkbox" checked={includeCompletedTickets} onChange={(event) => {
              if (event.target.checked) setQueueTab("all");
              onIncludeCompletedTickets(event.target.checked);
            }} />
            Completati <span aria-hidden="true">· {loading ? "—" : completedTicketCount}</span>
          </label>}
        </div>}
        <label className="workboard-search">
          <ConsoleIcon name="search" />
          <input type="search" aria-label="Cerca ticket o prossima azione" placeholder="Cerca ticket, ID o prossima azione"
            value={filters.search} onChange={(event) => onSearch(event.target.value)} />
        </label>
        <div className="workboard-filter-controls">
          <button type="button" className="workboard-filters-toggle" aria-expanded={filtersExpanded}
            aria-controls="workboard-filters" onClick={() => setFiltersExpanded((expanded) => !expanded)}>
            <ConsoleIcon name="filter" />Filtri{activeFilters.length > 0 && ` (${activeFilters.length})`}
          </button>
          <button type="button" className="workboard-filters-toggle" aria-pressed={showAttendedTickets}
            onClick={() => setShowAttendedTickets((active) => !active)}>
            Ticket Attenzionati ({attendedTickets.length})
          </button>
          {canReset && <button type="button" className="workboard-filters-toggle"
            onClick={() => {
              setSummaryFilter(null);
              setQueueTab("all");
              setColumnOrder(null);
              setShowAttendedTickets(false);
              onView("all");
              onResetFilters();
            }}>
            Azzera filtri
          </button>}
        </div>
      </div>

      <div id="workboard-filters" hidden={!filtersExpanded}>
        <div className="workboard-quick-filters">
          <div className="workboard-filter-section">
            <div className="workboard-filter-row" role="group" aria-label="Gestione">
              <span>Gestione</span>
              <button type="button" className="dashboard-value-badge" aria-pressed={!filters.assignedGroups.length}
                onClick={() => { if (filters.assignedGroups[0]) onToggleAssignedGroup(filters.assignedGroups[0]); }}>Tutti</button>
              {managementGroups.map(({ id, label, criteria }) => (
                <button type="button" className="dashboard-value-badge" key={id}
                  title={criteria.filter(({ operator }) => operator !== "not_null" && operator !== "empty")
                    .map(({ value }) => value).filter(Boolean).join(" · ") || undefined}
                  aria-pressed={filters.assignedGroups.includes(id)} onClick={() => onToggleAssignedGroup(id)}>
                  {label} · {assignedGroupCounts[id]}
                </button>
              ))}
            </div>
            {filters.assignedGroups.includes("L3") && (
              <WorkboardValueFilter label="Gruppi assegnatari" ariaLabel="Filtra L3 per gruppo assegnatario"
                options={l3AssignmentGroups} counts={l3Counts} loading={loading} selected={filters.l3AssignmentGroups}
                emptyLabel="Nessun gruppo assegnatario disponibile" onToggle={onToggleL3AssignmentGroup} />
            )}
          </div>
          <div className="workboard-filter-section">
            <div className="workboard-filter-row" role="group" aria-label="Filtra per severità">
              <span>Severità</span>
              <button type="button" className="dashboard-value-badge" aria-pressed={!filters.severity}
                onClick={() => onFilterSeverity("")}>Tutte</button>
              {severityDistribution.map(({ severity, count }) => (
                <button type="button" className="dashboard-value-badge" key={severity}
                  aria-pressed={filters.severity === severity}
                  aria-label={`Filtra per severità ${severity}: ${count} ticket`}
                  onClick={() => onFilterSeverity(filters.severity === severity ? "" : severity)}>
                  {severity} · {count}
                </button>
              ))}
            </div>
          </div>
          <div className="workboard-filter-section">
            <div className="workboard-filter-row workboard-waiting" role="group" aria-label="Stato ServiceNow">
              <span>Stato ServiceNow</span>
              {SERVICENOW_STATUS_CARDS.filter(({ key }) => key !== "completed")
                .map(({ key, label, description }) => (
                  <button type="button" className="dashboard-value-badge" key={key} title={description}
                    aria-pressed={filters.serviceNowStatusCategory === key}
                    onClick={() => { setQueueTab("all"); onFilterServiceNowStatusCategory(key); }}>
                    {label} · {loading ? "—" : statusCount(key)}
                  </button>
                ))}
            </div>
            {filters.serviceNowStatusCategory === "waiting_distributor" && (
              <WorkboardValueFilter label="Distributori" ariaLabel="Filtra attesa distributore"
                options={options} counts={distributorCounts} loading={loading} selected={filters.distributors}
                emptyLabel="Nessun distributore disponibile" onToggle={onToggleDistributor} />
            )}
          </div>
        </div>
      </div>

      <div className="workboard-active-filters">
        {activeFilters.length > 0 && (
          <div className="workboard-filter-row workboard-applied" role="group" aria-label="Filtri attivi">
            {activeFilters.map(({ label, removeLabel, clear }, index) => (
              <button type="button" className="dashboard-value-badge" key={`${index}-${label}`}
                aria-label={removeLabel ?? `Rimuovi ${label}`} onClick={clear}>
                {label} ×
              </button>
            ))}
          </div>
        )}
      </div>

      <div className={previewVisible && preview && !error ? "workboard-layout" : "workboard-layout workboard-layout-single"}>
        <section className="workboard-panel workboard-queue" aria-labelledby="workboard-queue-title">
          <div className="workboard-panel-heading">
            <div className="workboard-queue-heading">
              <h2 id="workboard-queue-title">Coda di lavoro</h2>
              <span className="workboard-result-count" role="status">
                {!loading && !error && `${sortedTickets.length} ${sortedTickets.length === 1 ? "risultato" : "risultati"}`}
              </span>
            </div>
            <div className="workboard-queue-controls">
              <label>
                <span>Raggruppa per</span>
                <select value={selectedQueueGroup ? view : "all"} disabled={!availableQueueGroups.length}
                  onChange={(event) => onView(event.target.value as DashboardView)}>
                  <option value="all" disabled>{availableQueueGroups.length ? "Seleziona un gruppo" : "Nessun gruppo configurato"}</option>
                  {availableQueueGroups.map(({ id, label }) => <option key={id} value={`work-group:${id}`}>{label}</option>)}
                </select>
              </label>
              {preview && !error && (
                <button type="button" className="workboard-filters-toggle" aria-expanded={previewVisible}
                  aria-controls={previewVisible ? "workboard-ticket-preview" : undefined}
                  onClick={() => {
                    if (!previewVisible && columnOrder && !queueColumns.some(({ key }) => key === columnOrder.column)) setColumnOrder(null);
                    setPreviewVisible(!previewVisible);
                  }}>
                  {previewVisible ? "Nascondi anteprima" : "Mostra anteprima"}
                </button>
              )}
            </div>
          </div>
          {loading && <div className="queue-state" role="status">Caricamento delle attività…</div>}
          {!loading && error && <div className="queue-state queue-state-error" role="alert">{error}</div>}
          {!loading && !error && !sortedTickets.length && (
            <div className="queue-state" role="status">{showAttendedTickets
              ? "Nessun ticket attenzionato nella vista corrente."
              : "Nessun ticket corrisponde ai filtri selezionati."}</div>
          )}
          {!loading && !error && sortedTickets.length > 0 && (
            <div className={previewVisible ? "workboard-table" : "workboard-table workboard-table-expanded"}>
              <WorkboardColumns columns={previewVisible ? queueColumns : expandedQueueColumns}
                columnOrder={columnOrder} setColumnOrder={setColumnOrder} />
              {splitMyActivities ? <div className="operational-sections">
                {assignmentSections.map(({ field, label }) => {
                  const tickets = sortedTickets.filter((ticket) => isAssignedToOperator(ticket[field], filters.operatorName));
                  return (
                    <section className="operational-section" key={field} aria-labelledby={`assignment-${field}`}>
                      <details open>
                        <summary className="operational-section-heading">
                          <ConsoleIcon name="chevron" />
                          <span className="operational-section-label"><strong id={`assignment-${field}`}>{label}</strong></span>
                          <span className="operational-section-count">{tickets.length}</span>
                        </summary>
                        {renderQueue(tickets)}
                      </details>
                    </section>
                  );
                })}
              </div> : renderQueue(sortedTickets)}
            </div>
          )}
        </section>
        {preview && !error && previewVisible && (
          <WorkboardPreview key={preview.id} ticket={preview} devOpsProjectUrl={devOpsProjectUrl}
            sogeiTicketUrlBase={sogeiTicketUrlBase} actionConfiguration={queueFilters} now={now} onOpen={onOpen}
            onSetHighlight={onSetHighlight} onSaveQuickNote={onSaveQuickNote} onClaimTicket={onClaimTicket} />
        )}
      </div>
    </div>
  );
}

function countBy(tickets: MonitoredTicket[], valueOf: (ticket: MonitoredTicket) => string) {
  const counts = new Map<string, number>();
  for (const ticket of tickets) {
    const value = valueOf(ticket);
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function WorkboardValueFilter({ label, ariaLabel, options, counts, loading, selected, emptyLabel, onToggle }: {
  label: string;
  ariaLabel: string;
  options: string[];
  counts: Map<string, number>;
  loading: boolean;
  selected: string[];
  emptyLabel: string;
  onToggle: (value: string) => void;
}) {
  return (
    <div className="service-status-overview workboard-filter-panel">
      <div className="dashboard-value-filters" role="group" aria-label={ariaLabel}>
        <span>{label}</span>
        <div className="dashboard-value-badges">
          {options.length ? options.map((option) => (
            <button type="button" className={`dashboard-value-badge${selected.includes(option) ? " selected" : ""}`}
              key={option} aria-pressed={selected.includes(option)} onClick={() => onToggle(option)}>
              {option} · {loading ? "—" : counts.get(option) ?? 0}
            </button>
          )) : <span className="dashboard-value-empty">{emptyLabel}</span>}
        </div>
      </div>
    </div>
  );
}

function NextActionLabels({ source, category }: { source: ReturnType<typeof getNextAction>["source"]; category: NextActionCategory | null }) {
  if (!source) return null;
  return <span className="next-action-labels">
    <span className={`next-action-source next-action-source-${source}`}>
      {source === "user" ? "Definita dall’utente" : "Automatica"}
    </span>
    {category && <span className="next-action-category">{NEXT_ACTION_CATEGORY_LABELS[category]}</span>}
  </span>;
}

function TicketHighlightFlag({ ticket, onSetHighlight }: {
  ticket: Pick<Ticket, "id" | "highlighted">;
  onSetHighlight: SetTicketHighlight;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const toggle = async (highlighted: boolean) => {
    setSaving(true);
    setError("");
    try {
      await onSetHighlight(ticket.id, highlighted);
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="ticket-highlight-control">
      <label className="ticket-highlight-flag">
        <input type="checkbox" checked={ticket.highlighted === 1} disabled={saving}
          onChange={(event) => void toggle(event.target.checked)} />
        In evidenza
      </label>
      {error && <span className="ticket-highlight-error" role="alert">{error}</span>}
    </div>
  );
}

function QuickNote({ ticket, onSave }: {
  ticket: Pick<Ticket, "id" | "quick_note" | "l2_monitoring_status">;
  onSave?: SaveQuickNote;
}) {
  const savedNote = ticket.quick_note ?? "";
  const [note, setNote] = useState(savedNote);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  if (!onSave || ticket.l2_monitoring_status === "closed") {
    return <><strong>Nota veloce</strong><p className="quick-note-text">{savedNote || "Nessuna nota"}</p></>;
  }
  const locked = Boolean(savedNote) && !editing;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (locked || saving || note.trim() === savedNote) return;
    setSaving(true);
    setError("");
    try {
      await onSave(ticket.id, note.trim());
    } catch (saveError) {
      setError(getErrorMessage(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="quick-note-form" onSubmit={(event) => void submit(event)}>
      <label className="field">Nota veloce
        <textarea name="quick_note" rows={2} value={note} readOnly={locked} disabled={saving}
          onChange={(event) => setNote(event.target.value)} />
      </label>
      {locked ? (
        <button className="button button-secondary" type="button" onClick={() => setEditing(true)}>Modifica nota</button>
      ) : (
        <button className="button button-secondary" type="submit" disabled={saving || note.trim() === savedNote}>
          {saving ? "Salvataggio…" : "Salva nota"}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function WorkboardPreview({ ticket, devOpsProjectUrl, sogeiTicketUrlBase, actionConfiguration, now, onOpen, onSetHighlight, onSaveQuickNote, onClaimTicket }: {
  ticket: MonitoredTicket;
  devOpsProjectUrl: string;
  sogeiTicketUrlBase: string;
  actionConfiguration: NextActionConfiguration;
  now: number;
  onSetHighlight?: SetTicketHighlight;
  onSaveQuickNote?: SaveQuickNote;
  onClaimTicket?: (id: number) => Promise<void>;
  onOpen: (id: number, editNextAction?: boolean) => void;
}) {
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState("");
  const claim = async () => {
    if (!onClaimTicket) return;
    setClaiming(true);
    setClaimError("");
    try {
      await onClaimTicket(ticket.id);
    } catch (error) {
      setClaimError(getErrorMessage(error));
    } finally {
      setClaiming(false);
    }
  };
  const nextAction = getNextAction(ticket, actionConfiguration, now);
  const latestSla = getWorkboardSlaPhase(ticket.service_sla);
  const [showSlaDetails, setShowSlaDetails] = useState(false);
  const serviceNowFields = [
    ["Stato", ticket.servicenow_status.trim() && getServiceNowBadgeLabel(ticket)],
    ["Gruppo Assegnatario", ticket.assignment_group],
    ["Gruppo Interno", ticket.internal_group],
    ["Distributore", ticket.distributor],
    ["Assegnato a", ticket.servicenow_assigned_to],
    ["Contratti CI", ticket.contracts_ci],
  ];
  const tcsUrl = ticket.tcs_work_item_url ?? (ticket.ado_id && devOpsProjectUrl
    ? `${devOpsProjectUrl.replace(/\/+$/, "")}/_workitems/edit/${encodeURIComponent(ticket.ado_id)}` : null);
  const sogei = ticket.sogei_work_item_id
    ? { id: ticket.sogei_work_item_id, url: ticket.sogei_work_item_url }
    : getSogeiTicketReference(ticket.contracts_ci, sogeiTicketUrlBase, ticket.sogei_detached_ids);
  const bugs = [
    { system: "SOGEI", id: sogei?.id, url: sogei?.url, state: ticket.sogei_state, checkedAt: ticket.sogei_state_synced_at, failed: ticket.sogei_state_sync_failed },
    { system: "TCS", id: ticket.ado_id, url: tcsUrl, state: ticket.tcs_state, checkedAt: ticket.tcs_state_synced_at, failed: ticket.tcs_state_sync_failed },
  ].filter(({ id }) => id);
  return (
    <aside className="workboard-panel workboard-preview" id="workboard-ticket-preview" aria-labelledby="workboard-preview-title">
      <div className="ticket-highlight-heading">
        <h2 id="workboard-preview-title">
          <button type="button" onClick={() => onOpen(ticket.id)} aria-label={`Apri dettaglio ${ticket.number}`}>{ticket.number}</button>
        </h2>
        {onSetHighlight && <TicketHighlightFlag key={ticket.id} ticket={ticket} onSetHighlight={onSetHighlight} />}
      </div>
      <p className="workboard-preview-title">{ticket.title}</p>
      <section className="workboard-preview-section">
        <QuickNote key={ticket.quick_note ?? ""} ticket={ticket} onSave={onSaveQuickNote} />
      </section>
      <section className="workboard-preview-section" aria-labelledby="workboard-servicenow-title">
        <h3 id="workboard-servicenow-title">ServiceNow</h3>
        <dl className="workboard-states">
          {serviceNowFields.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd><span>{value?.trim() || "--"}</span></dd></div>
          ))}
          <div><dt>TAG</dt><dd><ServiceNowTags value={ticket.tag} /></dd></div>
        </dl>
      </section>
      <section className="workboard-preview-section">
        <h3>Prossima azione</h3>
        <NextActionLabels source={nextAction.source} category={nextAction.category} />
        <p>{nextAction.text}</p>
        <dl className="workboard-owner"><dt>Responsabile</dt><dd>{nextAction.owner || ticket.l2_assignee || "—"}</dd></dl>
      </section>
      {ticket.service_sla && <section className="workboard-preview-section workboard-preview-sla">
        <h3><button type="button" className="sla-preview-open" aria-haspopup="dialog"
          onClick={() => setShowSlaDetails(true)}>SLA</button></h3>
        {latestSla ? <p><strong>{latestSla.indicator}</strong><span className="service-sla-preview-status">
          {latestSla.status === "running" ? "In corso" : latestSla.status === "paused" ? "Sospeso" : "Terminato"}
        </span><span aria-hidden="true"> · </span>
          <ServiceSlaThresholdResult phase={latestSla} /></p>
          : <p>SLA non calcolabile con lo storico disponibile.</p>}
      </section>}
      <section className="workboard-preview-section">
        <h3>BUG collegati</h3>
        <div className="workboard-bugs">
          {bugs.length ? bugs.map(({ system, id, url, state, checkedAt, failed }) => (
            <div className="workboard-bug" key={system}>
              <span>{system}: {url ? <a href={url} target="_blank" rel="noreferrer" aria-label={`${system} · ${id}`}>{id}</a> : <b>{id}</b>}</span>
              <span title={checkedAt ? `Ultima verifica: ${formatDate(checkedAt)}` : undefined}>
                - Stato: {formatDevOpsState(state, failed)}
              </span>
            </div>
          )) : <span>Nessun BUG collegato</span>}
        </div>
      </section>
      <div className="workboard-preview-section">
        <dl className="workboard-owner">
          <dt>Assegnato a</dt><dd aria-live="polite">{ticket.app_assigned_to || "—"}</dd>
        </dl>
      </div>
      <div className="workboard-preview-actions">
        {onClaimTicket && !ticket.app_assigned_to && !isCompletedTicket(ticket) && (
          <button type="button" className="workboard-primary" disabled={claiming} onClick={() => void claim()}>
            {claiming ? "Presa in carico…" : "Prendi in carico"}
          </button>
        )}
        <button type="button"
          className={isCompletedTicket(ticket) ? "workboard-primary" : "workboard-primary workboard-preview-outline"}
          onClick={() => onOpen(ticket.id, !isCompletedTicket(ticket))}>
          {isCompletedTicket(ticket) ? "Apri dettaglio" : "Aggiorna prossima azione"}
        </button>
      </div>
      {showSlaDetails && <PersistentDevOpsDialog titleId="preview-sla-title" title={`Riepilogo SLA · ${ticket.number}`}
        className="devops-report-dialog sla-summary-dialog" onClose={() => setShowSlaDetails(false)}>
        <ServiceSlaDetails ticket={ticket} />
      </PersistentDevOpsDialog>}
      {claimError && <p className="ticket-highlight-error" role="alert">{claimError}</p>}
      {ticket.last_activity_at && <p className="workboard-preview-section workboard-activity">Ultima attività · {formatDate(ticket.last_activity_at)}</p>}
    </aside>
  );
}

const consoleIconPaths = {
  chart: "M3 3v18h18 M7 17v-4h3v4z M12 17V9h3v8z M17 17V5h3v12z",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  ticket: "M21 3h-8L3 13a2 2 0 0 0 0 3l5 5a2 2 0 0 0 3 0L21 11V3z M17.5 6.5h.01",
  user: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2",
  layers: "m2 8 10-6 10 6-10 6z M2 12l10 6 10-6 M2 16l10 6 10-6",
  history: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z M12 7v5l3 2",
  settings: "M10 3h4l.6 2.5 2 .9L19 5l2 3.5-1.8 1.8v3.4l1.8 1.8L19 19l-2.4-1.4-2 .9L14 21h-4l-.6-2.5-2-.9L5 19l-2-3.5 1.8-1.8v-3.4L3 8.5 5 5l2.4 1.4 2-.9z M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0",
  flow: "M3 6h12m-4-4 4 4-4 4m10 8H9m4-4-4 4 4 4",
  timer: "M9 2h6m-3 0v3m5.7 2.3L20 5m0 8a8 8 0 1 1-16 0 8 8 0 0 1 16 0zm-8-4v4l2 2",
  plug: "M9 3v5m6-5v5M6 8h12m-1 0v5a5 5 0 0 1-10 0V8m5 10v3",
  chevron: "m9 6 6 6-6 6",
  search: "M16 16l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0",
  plus: "M12 5v14M5 12h14",
  filter: "M3 4h18l-7 8v6l-4 2v-8z",
};

function ConsoleIcon({ name }: { name: keyof typeof consoleIconPaths }) {
  return <svg className="console-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={consoleIconPaths[name]} />
  </svg>;
}

function getServiceNowBadgeLabel(ticket: MonitoredTicket): string {
  const key = getServiceNowStatusCardKey(ticket.servicenow_status);
  return SERVICENOW_STATUS_CARDS.find((status) => status.key === key)?.label
    ?? (ticket.servicenow_status || "Non importato");
}

function formatDevOpsState(state?: string | null, failed?: 0 | 1 | null): string {
  return `${state || "Non sincronizzato"}${failed ? " · Da verificare" : ""}`;
}

function TicketConditionBadge({ ticket, rules, now, configuration }: {
  ticket: Ticket; rules?: TicketConditionRule[]; now?: number; configuration?: NextActionConfiguration;
}) {
  const condition = getTicketCondition(ticket, rules, now, configuration);
  return <span className={`servicenow-status ticket-condition-badge${getTicketConditionStyle(condition)}`}>{condition}</span>;
}

function WorkboardColumns({ columns, columnOrder, setColumnOrder }: {
  columns: typeof queueColumns;
  columnOrder: QueueColumnOrder | null;
  setColumnOrder: (update: (current: QueueColumnOrder | null) => QueueColumnOrder) => void;
}) {
  return (
    <div className="workboard-columns" role="group" aria-label="Ordina per colonna">
      {columns.map(({ key, label }) => {
        const direction = columnOrder?.column === key ? columnOrder.direction : null;
        return (
          <button type="button" className="workboard-column-sort" key={key}
            aria-pressed={direction !== null}
            aria-label={direction ? `${label}, ordine ${direction === "asc" ? "crescente" : "decrescente"}` : label}
            onClick={() => setColumnOrder((current) => ({
              column: key,
              direction: current?.column === key && current.direction === "asc" ? "desc" : "asc",
            }))}>
            <span>{label}</span>
            <span aria-hidden="true">{direction === "asc" ? "↑" : direction === "desc" ? "↓" : "↕"}</span>
          </button>
        );
      })}
    </div>
  );
}

type WorkboardRowTicket = Pick<Ticket, "id" | "number" | "title" | "opened_at" | "servicenow_updated_at" |
  "severity" | "sogei_work_item_id" | "sogei_detached_ids" | "highlighted"> & Partial<Pick<Ticket, "contracts_ci" | "tag">> & {
  closed_at?: string | null;
  reopenings?: number;
  service_sla?: MonitoredTicket["service_sla"];
};

function getWorkboardSogeiId(ticket: Pick<WorkboardRowTicket, "contracts_ci" | "sogei_work_item_id" | "sogei_detached_ids">) {
  return ticket.sogei_work_item_id ?? getSogeiTicketReference(ticket.contracts_ci ?? "", "", ticket.sogei_detached_ids)?.id;
}

function WorkboardTicketRows<T extends WorkboardRowTicket>({
  tickets, label, selectedId, condition, onSelect, showClosure = false, ticketMetadata, ticketBackground, alertReasons,
}: {
  tickets: T[];
  label: string;
  selectedId?: number;
  condition: (ticket: T) => React.ReactNode;
  onSelect: (id: number) => void;
  showClosure?: boolean;
  ticketMetadata?: (ticket: T) => { status: string; nextAction: string; management?: string };
  ticketBackground?: (ticket: T) => DashboardCardConfiguration["background"];
  alertReasons?: ReadonlyMap<number, readonly string[]>;
}) {
  return (
    <ul aria-label={label}>
      {tickets.map((ticket) => {
        const sogeiId = getWorkboardSogeiId(ticket);
        const metadata = ticketMetadata?.(ticket);
        const reasons = alertReasons?.get(ticket.id);
        const slaPhase = showClosure ? undefined : getWorkboardSlaPhase(ticket.service_sla);
        const slaTone = slaPhase && getServiceSlaThresholdTone(slaPhase);
        const slaLabel = slaPhase && slaTone ? `${slaPhase.indicator} · ${{
          positive: "Entro la prima soglia",
          "first-threshold": "Prima soglia superata",
          overdue: "Limite massimo superato",
        }[slaTone]}` : undefined;
        const reopenings = ticket.service_sla?.reopenings ?? ticket.reopenings ?? 0;
        const reopeningsLabel = reopenings > 0
          ? `${reopenings} ${reopenings === 1 ? "riapertura" : "riaperture"}`
          : undefined;
        return (
          <li key={ticket.id}>
            <button type="button" className="workboard-row" data-highlighted={ticket.highlighted === 1 || undefined}
              data-reopened={ticket.service_sla?.reopened || undefined}
              data-background={ticketBackground?.(ticket)}
              aria-label={showClosure ? `Apri dettaglio ${ticket.number}` : undefined}
              aria-description={showClosure ? reopeningsLabel : undefined}
              aria-pressed={selectedId == null ? undefined : selectedId === ticket.id}
              onClick={() => onSelect(ticket.id)}>
              <span className="workboard-identity">
                <span className={showClosure ? "workboard-ticket-number" : "workboard-ticket-number workboard-ticket-number--queue"}
                  title={[ticket.number, !metadata && sogeiId ? `(${sogeiId})` : undefined, showClosure ? reopeningsLabel : undefined].filter(Boolean).join(" · ")}>
                  {slaLabel && <span className={`workboard-sla-dot workboard-sla-dot--${slaTone}`}
                    role="img" aria-label={slaLabel} title={slaLabel} />}
                  <strong>{ticket.number}</strong>
                  {!metadata && sogeiId && <> ({sogeiId})</>}
                  {showClosure && reopeningsLabel && <small className="workboard-reopenings">
                    {" · "}{reopeningsLabel}
                  </small>}
                </span>
                <span className="workboard-ticket-title">{ticket.title}</span>
                {!showClosure && reopeningsLabel && <small className="workboard-reopenings workboard-reopenings--queue">
                  {reopeningsLabel}
                </small>}
                {!!reasons?.length && <small className="workboard-alert-reasons">Avvisi: {reasons.join(" · ")}</small>}
              </span>
              <span className="workboard-date workboard-opened-at">{formatQueueDate(ticket.opened_at)}</span>
              <span className="workboard-date workboard-updated-at">{formatQueueDate(ticket.servicenow_updated_at)}</span>
              {showClosure && <span className="workboard-date workboard-closed-at">{formatQueueDate(ticket.closed_at)}</span>}
              <span className="workboard-severity">{ticket.severity.trim() || "—"}</span>
              {metadata && <span className="workboard-row-status">{metadata.status}</span>}
              <span className="workboard-row-condition">{condition(ticket)}</span>
              {metadata && <>
                <span className="workboard-row-next-action">{metadata.nextAction}</span>
                <span className="workboard-row-management">{metadata.management ?? "—"}</span>
                <span className="workboard-row-tags"><ServiceNowTags value={ticket.tag} /></span>
                <span className="workboard-row-sogei">{sogeiId ?? "—"}</span>
              </>}
              <ConsoleIcon name="chevron" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const historyColumns: typeof queueColumns = [
  ...queueColumns.slice(0, 3),
  { key: "closed_at", label: "Data chiusura" },
  ...queueColumns.slice(3),
];
const closedTicketCondition = () => "CHIUSO";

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
  const [columnOrder, setColumnOrder] = useState<QueueColumnOrder | null>(null);
  const visibleTickets = useMemo(() => filterClosedTicketHistory(tickets, filters), [filters, tickets]);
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
    setColumnOrder(null);
  };

  return (
    <div className="workboard history-page">
      <h1>Storico ticket chiusi</h1>
      <div className="workboard-toolbar history-toolbar">
        <div className="workboard-tabs" role="group" aria-label="Data di chiusura">
          <button type="button" aria-pressed={timeRange === "all"} onClick={() => selectRange(null)}>Tutti</button>
          {[7, 30, 90].map((days) => (
            <button type="button" key={days} aria-pressed={timeRange === String(days)} onClick={() => selectRange(days)}>
              Ultimi {days} giorni
            </button>
          ))}
          <button type="button" aria-pressed={timeRange === "custom"} aria-controls="history-custom-range"
            onClick={() => {
              if (timeRange === "custom") return;
              setTimeRange("custom");
              setFilters((current) => ({ ...current, closedFrom: "", closedTo: "" }));
            }}>
            Intervallo personalizzato
          </button>
        </div>
        <label className="workboard-search">
          <ConsoleIcon name="search" />
          <input type="search" aria-label="Ricerca testuale" value={filters.search}
            onChange={(event) => updateFilter("search", event.target.value)}
            placeholder="Cerca nei ticket chiusi per testo o ID" />
        </label>
        {(filters.search || timeRange !== "all" || columnOrder) && (
          <button className="workboard-filters-toggle" type="button" onClick={resetFilters}>Azzera filtri</button>
        )}
      </div>
      <div id="history-custom-range" className="workboard-filter-panel" hidden={timeRange !== "custom"}>
        <div className="history-date-inputs" role="group" aria-label="Intervallo di chiusura personalizzato">
          <label>Chiuso dal<input type="date" value={filters.closedFrom}
            onChange={(event) => updateFilter("closedFrom", event.target.value)} /></label>
          <label>Chiuso al<input type="date" value={filters.closedTo}
            onChange={(event) => updateFilter("closedTo", event.target.value)} /></label>
        </div>
      </div>

      <section className="workboard-panel workboard-queue history-queue" aria-labelledby="history-result-title">
        <div className="workboard-panel-heading">
          <div className="workboard-queue-heading">
            <h2 id="history-result-title">Ticket chiusi</h2>
            <span className="workboard-result-count" role="status">
              {!loading && !error && `${visibleTickets.length} ${visibleTickets.length === 1 ? "risultato" : "risultati"}`}
            </span>
          </div>
        </div>
        {loading && <div className="queue-state" role="status">Caricamento dello storico…</div>}
        {!loading && error && <div className="queue-state queue-state-error" role="alert">{error}</div>}
        {!loading && !error && visibleTickets.length === 0 && (
          <div className="queue-state" role="status">
            {tickets.length === 0 ? "Non ci sono ticket chiusi nello storico." : "Nessun ticket corrisponde ai filtri selezionati."}
          </div>
        )}
        {!loading && !error && visibleTickets.length > 0 && (
          <div className="workboard-table workboard-table-with-closure">
            <WorkboardColumns columns={historyColumns} columnOrder={columnOrder} setColumnOrder={setColumnOrder} />
            <WorkboardTicketRows
              tickets={columnOrder ? sortWorkboardByColumn(visibleTickets, columnOrder, closedTicketCondition) : visibleTickets}
              label="Ticket chiusi" condition={() => (
                <span className="servicenow-status ticket-condition-badge ticket-condition-closed">{closedTicketCondition()}</span>
              )} onSelect={onOpen} showClosure
            />
          </div>
        )}
      </section>
    </div>
  );
}

export function TicketList({
  tickets, loading, search, statusFilter, priorityFilter, onSearch, onStatus, onPriority, onOpen, onCreate, conditionRules, conditionConfiguration,
}: {
  tickets: Ticket[];
  conditionRules?: TicketConditionRule[];
  conditionConfiguration?: NextActionConfiguration;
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
  const [createExpanded, setCreateExpanded] = useState(false);
  const visibleTickets = statusFilter
    ? tickets.filter((ticket) => getServiceNowStatusCardKey(ticket.servicenow_status) === statusFilter)
    : tickets;
  return (
    <div className="workboard nova-ticket-list">
      <div className="nova-ticket-heading">
        <h1>Ticket NOVA</h1>
        <button className="button nova-ticket-create" type="button" aria-expanded={createExpanded}
          aria-controls="nova-ticket-create-panel" onClick={() => setCreateExpanded((expanded) => !expanded)}>
          <ConsoleIcon name="plus" />Inserisci ticket
        </button>
      </div>
      <section id="nova-ticket-create-panel" className="workboard-panel" hidden={!createExpanded}
        aria-labelledby="nova-ticket-create-title">
        <div className="workboard-panel-heading"><h2 id="nova-ticket-create-title">Nuovo ticket locale</h2></div>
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
          <Field label="Assegnatario operativo" name="l2_assignee" required />
          <label className="field field-wide">Descrizione<textarea name="description" rows={3} required /></label>
          <div className="form-actions"><button className="button button-primary" type="submit">Crea ticket locale</button><span>Verrà aggiunto senza collegamenti esterni.</span></div>
        </form>
      </section>

      <div className="nova-ticket-filters" role="group" aria-label="Filtri ticket">
        <label className="workboard-search">
          <ConsoleIcon name="search" />
          <input type="search" aria-label="Cerca ticket" placeholder="Cerca nei campi ServiceNow, ID SOGEI o TCS"
            value={search} onChange={(event) => onSearch(event.target.value)} />
        </label>
        <label className="nova-ticket-select">
          <span>Stato</span>
          <select aria-label="Filtra per stato ServiceNow" value={statusFilter} onChange={(event) => onStatus(event.target.value)}>
            <option value="">Tutti gli stati</option>
            {SERVICENOW_STATUS_CARDS.map(({ key, label }) => <option value={key} key={key}>{label}</option>)}
          </select>
        </label>
        <label className="nova-ticket-select">
          <span>Priorità</span>
          <select aria-label="Filtra per priorità" value={priorityFilter} onChange={(event) => onPriority(event.target.value)}>
            <option value="">Tutte le priorità</option>
            {priorityOptions.map((priority) => <option value={priority} key={priority}>{priority}</option>)}
          </select>
        </label>
      </div>
      <section className="workboard-panel nova-ticket-panel" aria-labelledby="nova-ticket-table-title">
        <div className="workboard-panel-heading">
          <div className="workboard-queue-heading">
            <h2 id="nova-ticket-table-title">Elenco ticket</h2>
            <span className="workboard-result-count" role="status">
              {!loading && `${visibleTickets.length} ${visibleTickets.length === 1 ? "risultato" : "risultati"}`}
            </span>
          </div>
        </div>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Tabella ticket NOVA">
          <table>
            <thead><tr><th>Ticket</th><th>Stato ServiceNow</th><th>Condizione</th><th>ID SOGEI</th><th>Priorità</th><th>Gruppo assegnatario</th><th>Gruppo interno</th><th>Assegnatario</th><th>Prossima verifica</th><th></th></tr></thead>
            <tbody>
              {visibleTickets.map((ticket) => {
                const sogeiReference = getSogeiTicketReference(ticket.contracts_ci, "", ticket.sogei_detached_ids);
                return (
                  <tr key={ticket.id} onClick={() => onOpen(ticket.id)}>
                    <td>
                      <button type="button" className="ticket-number nova-ticket-open" onClick={(event) => {
                        event.stopPropagation();
                        onOpen(ticket.id);
                      }}>{ticket.number}</button>
                      <span className="ticket-title">{ticket.title}</span>
                    </td>
                    <td><span className="servicenow-status nova-ticket-state">{ticket.servicenow_status}</span></td>
                    <td><TicketConditionBadge ticket={ticket} rules={conditionRules} configuration={conditionConfiguration} /></td>
                    <td>{ticket.sogei_work_item_id ?? sogeiReference?.id ?? "—"}</td>
                    <td><span className={priorityClass(ticket.priority)}>{ticket.priority}</span></td>
                    <td>{ticket.assignment_group || "—"}</td>
                    <td>{ticket.internal_group || "—"}</td>
                    <td>{ticket.l2_assignee}</td>
                    <td>{formatDate(ticket.next_check_at)}</td>
                    <td className="row-arrow"><ConsoleIcon name="chevron" /></td>
                  </tr>
                );
              })}
              {!loading && visibleTickets.length === 0 && <tr><td colSpan={10} className="table-empty">Nessun ticket corrisponde ai filtri.</td></tr>}
              {loading && <tr><td colSpan={10} className="table-empty">Caricamento ticket…</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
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

function TicketDetailHeader({ ticket, modal, onBack, conditionRules, conditionConfiguration, now, actions, onSetHighlight }: {
  ticket: TicketDetail;
  modal?: boolean;
  onBack: () => void;
  conditionRules?: TicketConditionRule[];
  conditionConfiguration?: NextActionConfiguration;
  now: number;
  actions?: React.ReactNode;
  onSetHighlight?: SetTicketHighlight;
}) {
  const closed = ticket.l2_monitoring_status === "closed";
  return (
    <header className="compact-ticket-header">
      {!modal && (
        <button type="button" className="workboard-filters-toggle ticket-detail-back" onClick={onBack}>
          {closed ? "← Torna allo storico ticket chiusi" : "← Torna ai ticket"}
        </button>
      )}
      <div className="ticket-highlight-heading">
        <div className="compact-ticket-number">{ticket.number}</div>
        {onSetHighlight && <TicketHighlightFlag key={ticket.id} ticket={ticket} onSetHighlight={onSetHighlight} />}
      </div>
      <h1 id="ticket-detail-title">{ticket.title}</h1>
      <div className="detail-badges">
        <TicketConditionBadge ticket={ticket} rules={conditionRules} now={now} configuration={conditionConfiguration} />
        <span className="servicenow-status">ServiceNow · {getServiceNowBadgeLabel(ticket)}</span>
        <span className={priorityClass(ticket.priority)}>Priorità · {ticket.priority || "—"}</span>
        <span className="severity-badge">Severity {ticket.severity || "—"}</span>
      </div>
      <div className="ticket-detail-dates">
        <span>Aperto il <strong>{formatDate(ticket.opened_at)}</strong></span>
        <span>Ultimo aggiornamento ServiceNow <strong>{ticket.servicenow_updated_at || "—"}</strong></span>
      </div>
      {actions}
    </header>
  );
}

function formatServiceSlaDuration(hours: number): string {
  const minutes = Math.round(Math.abs(hours) * 60);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

type WorkboardSlaPhase = NonNullable<MonitoredTicket["service_sla"]>["phases"][number];

function getWorkboardSlaPhase(sla: MonitoredTicket["service_sla"]) {
  return sla?.phases.find(({ status }) => status !== "finished") ?? sla?.phases.at(-1);
}

function getServiceSlaThresholdTone({ elapsedHours, maxHours, remainingHours, incompleteStart }: WorkboardSlaPhase) {
  if (incompleteStart) return undefined;
  if (elapsedHours !== null && maxHours !== null && maxHours > 0 && elapsedHours > maxHours) return "overdue";
  if (remainingHours === null) return undefined;
  return remainingHours < 0 ? "first-threshold" : "positive";
}

function ServiceSlaThresholdResult({ phase }: { phase: WorkboardSlaPhase }) {
  const { elapsedHours, maxHours, remainingHours, status } = phase;
  const tone = getServiceSlaThresholdTone(phase);
  if (tone === "overdue" && elapsedHours !== null && maxHours !== null) {
    return <span className="sla-remaining-badge sla-remaining-badge--overdue">
      Limite massimo superato di {formatServiceSlaDuration(elapsedHours - maxHours)}
    </span>;
  }
  if (tone === "first-threshold" && remainingHours !== null) {
    return <span className="sla-remaining-badge sla-remaining-badge--first-threshold">
      Prima soglia superata di {formatServiceSlaDuration(remainingHours)}
    </span>;
  }
  if (!phase.incompleteStart && phase.targetHours === null && maxHours !== null && elapsedHours !== null) {
    const remainingToLimit = maxHours - elapsedHours;
    return <span className={`sla-remaining-badge sla-remaining-badge--${remainingToLimit === 0 ? "at-limit" : "positive"}`}>
      {remainingToLimit === 0 ? "Limite massimo raggiunto"
        : status === "finished" ? "Entro il limite massimo"
          : `Al limite massimo: ${formatServiceSlaDuration(remainingToLimit)}`}
    </span>;
  }
  if (status === "finished" && remainingHours !== null && remainingHours > 0) return "Entro la prima soglia";
  return <ServiceSlaRemaining hours={remainingHours} />;
}

function ServiceSlaRemaining({ hours }: { hours: number | null }) {
  if (hours === null) return "Tempo residuo non calcolabile";
  const tone = hours < 0 ? "overdue" : hours > 0 ? "positive" : "at-limit";
  return (
    <span className={`sla-remaining-badge sla-remaining-badge--${tone}`}>
      {hours === 0
        ? "Soglia raggiunta"
        : `${hours < 0 ? "Soglia superata di" : "Tempo residuo"} ${formatServiceSlaDuration(hours)}`}
    </span>
  );
}

function ServiceSlaDetails({ ticket }: { ticket: MonitoredTicket }) {
  const sla = ticket.service_sla;
  return (
    <section className="service-sla-summary" aria-label="SLA">
      <header className="service-sla-summary-header">
        <div><h3>Riepilogo calcolo</h3><p>Stima basata sugli orari degli import ServiceNow.</p></div>
        <dl className="service-sla-meta">
          {sla?.firstObservation && <div><dt>Prima osservazione</dt><dd>{formatDate(sla.firstObservation)}</dd></div>}
          {sla && <div><dt>Riaperture</dt><dd>{sla.reopenings}</dd></div>}
        </dl>
      </header>
      {!!sla?.observedReappearances && <p className="settings-note">
        Il ticket è ricomparso dopo un’assenza dall’import. Il conteggio prosegue con i passaggi osservati. Lo storico può
        non contenere i cambi avvenuti tra gli import.
      </p>}
      {sla?.phases.length ? (
        <div className="service-sla-phases">{sla.phases.map((phase, index) => (
          <article className="service-sla-phase" data-status={phase.status} key={`${phase.indicator}-${index}`}>
            <header>
              <div><span className="service-sla-indicator">{phase.indicator}</span>
                <span className="service-sla-status">{phase.status === "finished" ? "Terminato" : phase.status === "paused" ? "Sospeso" : "In corso"}</span></div>
              <ServiceSlaThresholdResult phase={phase} />
            </header>
            <dl className="service-sla-metrics">
              <div><dt>Tempo conteggiato</dt><dd>{phase.elapsedHours === null ? "Non calcolabile" : formatServiceSlaDuration(phase.elapsedHours)}</dd></div>
              <div><dt>Tempo attivo osservato</dt><dd>{formatServiceSlaDuration(phase.observedHours)}</dd></div>
              <div><dt>Prima soglia</dt><dd>{phase.targetHours === null ? "Non configurata" : `${phase.targetHours} h`}</dd></div>
              <div><dt>Limite massimo</dt><dd>{phase.maxHours === null ? "Non configurato" : `${phase.maxHours} h`}</dd></div>
              <div><dt>Fonte inizio fase</dt><dd>{phase.incompleteStart ? "Non osservato"
                : phase.startSource === "opening" ? "Apertura ServiceNow, usata come stima"
                  : "Prima osservazione nell’import"}</dd></div>
            </dl>
          </article>
        ))}</div>
      ) : <p className="service-sla-empty">SLA non calcolabile con lo storico disponibile.</p>}
    </section>
  );
}

function TicketDevOpsImages({ ticketId, editable, onBusy }: {
  ticketId: number; editable: boolean; onBusy: (busy: boolean) => void;
}) {
  const [images, setImages] = useState<TicketDevOpsImage[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const path = `/tickets/${ticketId}/devops/images`;
  useEffect(() => {
    const request = new AbortController();
    void api<TicketDevOpsImage[]>(path, { signal: request.signal }).then((result) => {
      if (!request.signal.aborted) setImages(result);
    }).catch((failure) => {
      if (!request.signal.aborted) setError(getErrorMessage(failure));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [path]);

  const changeImages = async (update: () => Promise<void>) => {
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      await update();
    } catch (failure) {
      setError(getErrorMessage(failure));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };
  if (!editable && !images.length && !error) return null;
  return (
    <div className="compact-ticket-bugs">
      <h3>Immagini per i BUG</h3>
      {images.length > 0 && (
        <ul className="devops-tag-issues">
          {images.map(({ id, name }) => (
            <li key={id}>{name} {editable && <button className="button button-secondary" type="button" disabled={busy}
              aria-label={`Rimuovi ${name}`}
              onClick={() => void changeImages(async () => {
                setImages(await api<TicketDevOpsImage[]>(`${path}/${id}`, { method: "DELETE" }));
              })}>Rimuovi</button>}</li>
          ))}
        </ul>
      )}
      {editable && <label className="field">
        Aggiungi immagini da ServiceNow
        <input type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" disabled={busy || loading} onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (!files.length) return;
          void changeImages(async () => {
            if (files.some((file) => file.size > 5 * 1024 * 1024)) throw new Error("Ogni immagine può pesare fino a 5 MB.");
            for (const file of files) {
              setImages(await api<TicketDevOpsImage[]>(path, {
                method: "POST",
                headers: { "content-type": "application/octet-stream", "x-image-name": encodeURIComponent(file.name) },
                body: file,
              }));
            }
          });
        }} />
      </label>}
      {busy && <p role="status">Aggiornamento delle immagini…</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

function TicketDevOpsTags({ ticketId }: { ticketId: number }) {
  const [revision, retry] = useState(0);
  const [result, setResult] = useState<DevOpsTagCheck | null>(null);
  const [error, setError] = useState("");
  const [aligning, setAligning] = useState(false);
  const path = `/tickets/${ticketId}/devops/tags`;
  useEffect(() => {
    const request = new AbortController();
    void api<DevOpsTagCheck>(path, { signal: request.signal }).then((check) => {
      if (!request.signal.aborted) setResult(check);
    }).catch((failure) => {
      if (!request.signal.aborted) setError(getErrorMessage(failure));
    });
    return () => request.abort();
  }, [path, revision]);

  const refresh = () => {
    setResult(null);
    setError("");
    retry((current) => current + 1);
  };
  const align = async () => {
    setAligning(true);
    try {
      setResult(await alignTicketDevOpsTags(ticketId));
    } catch (failure) {
      setError(getErrorMessage(failure));
    } finally {
      setAligning(false);
    }
  };

  const unverified = result?.systems.some((system) => system.error);
  const mismatched = result?.systems.some(hasDevOpsTagMismatch);
  return <div className="ticket-devops-tags">
    {error && <p role="alert">{error}</p>}
    {result && (unverified || mismatched) && <DevOpsTagIssues systems={result.systems} />}
    {!result && !error && <p role="status">Verifica dei tag DevOps in corso…</p>}
    {result && !unverified && !mismatched && !error && <p role="status">Tag DevOps allineati</p>}
    {(unverified || error) && (
      <button className="button button-secondary" type="button" onClick={refresh}>Ripeti verifica tag</button>
    )}
    {result && !result.closed && !unverified && mismatched && !error && (
      <button className="button button-primary" type="button" disabled={aligning} onClick={() => void align()}>
        {aligning ? "Allineamento in corso…" : "Allinea TAG DevOps"}
      </button>
    )}
  </div>;
}

export function TicketDetailView({
  ticket, onBack, onSaveNextAction, onSetHighlight, onSaveQuickNote, onRemoveTimelineEvents, modal = false, focusNextAction = false, conditionRules, nextActionConfiguration, sogeiTicketUrlBase = "",
  onCreateDevOpsItem, devOpsCreating = false, devOpsProjectUrl = "", devOpsSogeiConfigured = true,
  devOpsAuthStatus, onDevOpsLogin, onDevOpsLogout,
}: {
  ticket: TicketDetail;
  onBack: () => void;
  onSaveNextAction: (event: FormEvent<HTMLFormElement>) => void;
  onSaveQuickNote?: SaveQuickNote;
  onSetHighlight?: SetTicketHighlight;
  onRemoveTimelineEvents?: (ticketId: number, eventIds: number[]) => Promise<void>;
  modal?: boolean;
  focusNextAction?: boolean;
  conditionRules?: TicketConditionRule[];
  nextActionConfiguration?: NextActionConfiguration;
  sogeiTicketUrlBase?: string;
  onCreateDevOpsItem?: () => Promise<void>;
  devOpsCreating?: boolean;
  devOpsProjectUrl?: string;
  devOpsSogeiConfigured?: boolean;
  devOpsAuthStatus?: {
    loading: boolean;
    required: boolean;
    configured: boolean;
    authenticated: boolean;
  };
  onDevOpsLogin?: (username: string, password: string) => Promise<void>;
  onDevOpsLogout?: () => Promise<void>;
}) {
  const readOnly = ticket.l2_monitoring_status === "closed";
  const now = useRuleTime([
    ...(nextActionConfiguration?.dashboardCards ?? DEFAULT_DASHBOARD_CARDS),
    ...(nextActionConfiguration?.queueCards ?? DEFAULT_QUEUE_CARDS),
  ], nextActionConfiguration?.nextActionRules, conditionRules, nextActionConfiguration?.workRules);
  const nextAction = getNextAction(ticket, nextActionConfiguration ?? { ticketConditions: conditionRules }, now);
  const [devOpsUsername, setDevOpsUsername] = useState("");
  const [devOpsPassword, setDevOpsPassword] = useState("");
  const [devOpsLoginError, setDevOpsLoginError] = useState("");
  const [devOpsImagesBusy, setDevOpsImagesBusy] = useState(false);
  const authStatus = devOpsAuthStatus ?? {
    loading: false,
    required: false,
    configured: true,
    authenticated: true,
  };
  const devOpsWorkItemUrl = ticket.tcs_work_item_url ?? (ticket.ado_id && devOpsProjectUrl
    ? new URL(`_workitems/edit/${encodeURIComponent(ticket.ado_id)}`, `${devOpsProjectUrl.replace(/\/+$/, "")}/`).toString()
    : "");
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

  const sogei = ticket.sogei_work_item_id
    ? { id: ticket.sogei_work_item_id, url: ticket.sogei_work_item_url }
    : getSogeiTicketReference(ticket.contracts_ci, sogeiTicketUrlBase, ticket.sogei_detached_ids);
  const hasDevOpsPair = Boolean(ticket.source === "servicenow" && ticket.ado_id && sogei?.id);
  const canCompleteDevOpsPair = !hasDevOpsPair || ticket.devops_pair_requires_relink === 1;
  const tagCheck = hasDevOpsPair && <TicketDevOpsTags key={`${ticket.id}:${ticket.ado_id}:${sogei?.id}`} ticketId={ticket.id} />;

  const devOpsCreation = (<>
    {ticket.source === "servicenow" && !readOnly && canCompleteDevOpsPair && (
        !devOpsProjectUrl || !devOpsSogeiConfigured
          ? <span className="small-id">Configura i progetti Azure DevOps TCS e SOGEI nelle Impostazioni.</span>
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
                      <button className="button button-primary" type="button" onClick={() => void onCreateDevOpsItem()} disabled={devOpsCreating || devOpsImagesBusy}>
                    {devOpsCreating ? "Collegamento BUG in corso…" : ticket.ado_id || sogei?.id ? "Completa collegamento TCS e SOGEI" : "Crea BUG su TCS e SOGEI"}
                      </button>
                    )}
                    {authStatus.required && authStatus.authenticated && onDevOpsLogout && (
                      <button className="button button-secondary" type="button" onClick={() => void logoutDevOpsOperator()}>Esci</button>
                    )}
                    {devOpsLoginError && <span className="devops-login-error" role="alert">{devOpsLoginError}</span>}
                  </>
                )
    )}
  </>);

  const nextStepNote = (
    <section className="content-card">
      <div className="card-title"><h2>Nota per il prossimo passo</h2></div>
      {readOnly ? (
        <div className="info-grid">
          <Info label="Azione" value={ticket.next_action?.trim() || "Non disponibile"} />
          <Info label="Owner" value={ticket.next_action_owner?.trim() || "Non disponibile"} />
        </div>
      ) : (
        <form className="form-grid compact-form"
          key={JSON.stringify([ticket.id, ticket.next_action, ticket.next_action_owner, ticket.next_action_category])} onSubmit={onSaveNextAction}>
          <label className="field field-wide">Azione<textarea name="next_action" rows={2} defaultValue={ticket.next_action ?? ""} /></label>
          <Field label="Owner" name="next_action_owner" defaultValue={ticket.next_action_owner ?? ""} />
          <label className="field">Categoria
            <select name="next_action_category" defaultValue={ticket.next_action?.trim() ? ticket.next_action_category ?? "" : ""}>
              <option value="">Senza categoria</option>
              {NEXT_ACTION_CATEGORIES.map((category) => <option key={category} value={category}>{NEXT_ACTION_CATEGORY_LABELS[category]}</option>)}
            </select>
          </label>
          <div className="form-actions"><button className="button button-secondary" type="submit">Salva</button></div>
        </form>
      )}
    </section>

  );
  const timeline = <TicketTimeline key={ticket.id} events={ticket.events} journal={ticket.servicenow_journal}
    onRemoveEvents={onRemoveTimelineEvents && ((eventIds) => onRemoveTimelineEvents(ticket.id, eventIds))} />;
  const quickNote = (
    <section className="content-card">
      <QuickNote key={JSON.stringify([ticket.id, ticket.quick_note])} ticket={ticket} onSave={onSaveQuickNote} />
    </section>
  );

  if (ticket.source === "servicenow" && !readOnly) {
    const bugs = [
      { system: "SOGEI", id: sogei?.id, url: sogei?.url, state: ticket.sogei_state, failed: ticket.sogei_state_sync_failed },
      { system: "TCS", id: ticket.ado_id, url: devOpsWorkItemUrl, state: ticket.tcs_state, failed: ticket.tcs_state_sync_failed },
    ].filter(({ id }) => id);
    return (
      <div className="compact-ticket-detail">
        <TicketDetailHeader ticket={ticket} modal={modal} onBack={onBack} conditionRules={conditionRules} conditionConfiguration={nextActionConfiguration} now={now} onSetHighlight={onSetHighlight} />
        {quickNote}
        <section className="content-card compact-ticket-summary" aria-labelledby="compact-ticket-summary-title">
          <h2 id="compact-ticket-summary-title">Riepilogo</h2>
          {ticket.description && <p className="description">{ticket.description}</p>}
          <div className="info-grid">
            <Info label="Gruppo assegnatario" value={ticket.assignment_group} />
            <Info label="Assegnato a" value={ticket.servicenow_assigned_to} />
            <Info label="Assegnato a (applicativo)" value={ticket.app_assigned_to} />
            {ticket.internal_group && <Info label="Gruppo interno" value={ticket.internal_group} />}
            {ticket.distributor && <Info label="Distributore" value={ticket.distributor} />}
            {ticket.nova_module && <Info label="Modulo NOVA" value={ticket.nova_module} />}
            <Info label="TAG" value={<ServiceNowTags value={ticket.tag} />} />
          </div>
          <div className="compact-ticket-next">
            <strong>Prossima azione</strong> <NextActionLabels source={nextAction.source} category={nextAction.category} />
            <p>{[nextAction.text, nextAction.owner].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="compact-ticket-bugs">
            <h3>BUG collegati</h3>
            <div className="workboard-bugs">
              {bugs.length ? bugs.map(({ system, id, url, state, failed }) => (
                <div className="workboard-bug" key={system}>
                  <span>{system}: {url ? <a href={url} target="_blank" rel="noreferrer" aria-label={`${system} · ${id}`}>{id}</a> : <b>{id}</b>}</span>
                  <span>- Stato: {formatDevOpsState(state, failed)}</span>
                </div>
              )) : <span>Nessun BUG collegato</span>}
            </div>
            {tagCheck}
            {devOpsProjectUrl && devOpsSogeiConfigured && (
              <TicketDevOpsImages key={ticket.id} ticketId={ticket.id}
                editable={canCompleteDevOpsPair && !devOpsCreating} onBusy={setDevOpsImagesBusy} />
            )}
            {canCompleteDevOpsPair && devOpsProjectUrl && devOpsSogeiConfigured && <div className="compact-devops-actions">{devOpsCreation}</div>}
          </div>
        </section>
        <ServiceSlaDetails ticket={ticket} />
        <details className="content-card compact-ticket-management" key={ticket.id} open={focusNextAction || undefined}>
          <summary>Gestione operativa</summary>
          <div className="compact-ticket-management-body">{nextStepNote}</div>
        </details>
        {timeline}
      </div>
    );
  }

  return (
    <div className="compact-ticket-detail">
      <TicketDetailHeader ticket={ticket} modal={modal} onBack={onBack} conditionRules={conditionRules} conditionConfiguration={nextActionConfiguration} now={now} onSetHighlight={onSetHighlight}
        actions={(ticket.sogei_work_item_url || (ticket.source === "servicenow" && ticket.ado_id) || devOpsCreation) && (
          <div className="detail-heading-actions">
            {ticket.sogei_work_item_url && (
              <a className="button button-secondary" href={ticket.sogei_work_item_url} target="_blank" rel="noreferrer"
                title={ticket.sogei_state_synced_at ? `Ultima verifica: ${formatDate(ticket.sogei_state_synced_at)}` : undefined}>
                SOGEI: {ticket.sogei_work_item_id} - Stato: {formatDevOpsState(ticket.sogei_state, ticket.sogei_state_sync_failed)}
              </a>
            )}
            {ticket.source === "servicenow" && ticket.ado_id && (
              devOpsWorkItemUrl
                ? <a className="button button-secondary" href={devOpsWorkItemUrl} target="_blank" rel="noreferrer"
                  title={ticket.tcs_state_synced_at ? `Ultima verifica: ${formatDate(ticket.tcs_state_synced_at)}` : undefined}>
                  TCS: {ticket.ado_id} - Stato: {formatDevOpsState(ticket.tcs_state, ticket.tcs_state_sync_failed)}
                </a>
                : <span className="small-id">TCS: {ticket.ado_id} - Stato: {formatDevOpsState(ticket.tcs_state, ticket.tcs_state_sync_failed)}</span>
            )}
            {devOpsCreation}
          </div>
        )} />

      {readOnly && (
        <div className="closed-ticket-banner" role="status">
          <strong>TICKET CHIUSO</strong>
          <span>Data di chiusura: {formatDate(ticket.closed_at)}</span>
          <span>Dettaglio in sola lettura · timeline e verifiche complete</span>
        </div>
      )}
      {tagCheck && <section className="content-card" aria-label="Tag DevOps">{tagCheck}</section>}
      {ticket.l2_monitoring_status === "awaiting_l2_verification" && <div className="verification-banner"><strong>Soluzione dichiarata: serve la verifica L2.</strong><span>Il ticket non può essere chiuso senza un esito OK documentato.</span></div>}
      {quickNote}

      <div className="detail-layout">
        <div className="detail-main">
          <section className="content-card">
            <div className="card-title"><h2>Informazioni ticket</h2></div>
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
            </div>
          </section>

          <section className="content-card">
            <div className="card-title"><h2>Stato operativo</h2></div>
            <div className="state-comparison">
              <div><span>STATO SERVICENOW</span><strong className="servicenow-status">{ticket.servicenow_status}</strong></div>
              <span className="state-flow-arrow" aria-hidden="true">→</span>
              <div><span>STATO OPERATIVO NOVA</span><strong className={statusClass(ticket.l2_monitoring_status)}>{STATUS_LABELS[ticket.l2_monitoring_status]}</strong></div>
            </div>
            <p className="state-separation-note">Lo stato operativo NOVA descrive la gestione interna del ticket.</p>
            <div className="info-grid">
              <Info label="Assegnatario operativo" value={ticket.l2_assignee} />
              <Info label="Assegnato a (applicativo)" value={ticket.app_assigned_to} />
              <Info label="Assegnato a" value={ticket.servicenow_assigned_to} />
              <Info label="TAG" value={<ServiceNowTags value={ticket.tag} />} />
              <Info label="Severity" value={ticket.severity} />
            </div>
            {!readOnly && <p className="workflow-note">La chiusura è disponibile solo dopo una verifica L2 documentata con esito OK.</p>}
          </section>

          {ticket.source === "servicenow" && <ServiceSlaDetails ticket={ticket} />}
          {nextStepNote}
          {timeline}

        </div>

        <aside className="detail-aside">
          <section className="content-card monitoring-card" aria-labelledby="ticket-monitoring-title">
            <div className="card-title"><h2 id="ticket-monitoring-title">{readOnly ? "Monitoraggio finale" : "Monitoraggio"}</h2></div>
            <div className="monitoring-attentions">
              <h3>Attenzioni</h3>
              {ticket.attention_reasons.length
                ? <ul>{ticket.attention_reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
                : <p>Nessuna attenzione attiva.</p>}
            </div>
            <div className="monitoring-details">
              <Info label="Stato operativo da" value={`${formatElapsed(ticket.status_since)} fa`} />
              <Info label={readOnly ? "Ultima situazione operativa" : "Ultima attività"}
                value={readOnly ? formatDate(ticket.last_activity_at) : `${formatElapsed(ticket.last_activity_at)} fa`} />
              <Info label="Prossimo controllo" value={formatDate(ticket.next_check_at)} />
            </div>
          </section>

          <section className="content-card next-step-card" aria-labelledby="next-step-summary-title">
            <div className="card-title"><h2 id="next-step-summary-title">{readOnly ? "Situazione operativa alla chiusura" : "Cosa succede adesso?"}</h2></div>
            <dl className="next-step-summary">
              <div><dt>Cosa</dt><dd>{nextAction.text}</dd><NextActionLabels source={nextAction.source} category={nextAction.category} /></div>
              <div><dt>Chi</dt><dd>{nextAction.owner || "Non assegnato"}</dd></div>
              <div><dt>Quando ricontrollare</dt><dd>{ticket.next_check_at ? formatDate(ticket.next_check_at) : "Non pianificato"}</dd></div>
            </dl>
          </section>
        </aside>
      </div>
    </div>
  );
}

function getServiceNowTagLabel(tag: string) {
  const code = serviceNowTagCode(tag);
  return code === "NO_GAR" ? "Non in garanzia" : code === "GAR" ? "In garanzia" : tag;
}

function ServiceNowTags({ value }: { value?: string | null }) {
  const tags = splitServiceNowTags(value);
  if (!tags.length) return "—";
  return tags.map((tag) => {
    const code = serviceNowTagCode(tag);
    return <small key={tag} className="servicenow-tag" data-code={code} title={tag}>{getServiceNowTagLabel(tag)}</small>;
  });
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return <div className="info-item"><span>{label}</span><b>{value || "—"}</b></div>;
}

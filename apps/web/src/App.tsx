import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ALLOWED_TRANSITIONS,
  type ClosedTicketHistoryEntry,
  MONITORING_FLAGS,
  STATUS_LABELS,
  TICKET_STATUSES,
  type MonitoredTicket,
  type MonitoringFlag,
  type OperationalConfiguration,
  type OperationalConfigurationEvent,
  type OperationalSummary,
  type Ticket,
  type TicketEvent,
  type TicketStatus,
  type Verification,
  type SlaLevel,
} from "@nova/shared";
import { api } from "./api";
import {
  DEMO_OPERATOR,
  emptyOperationalFilters,
  filterOperationalTickets,
  getQueueSection,
  groupOperationalTickets,
  sortByOperationalAttention,
  type OperationalFilters,
  type QueueSection,
} from "./operationalQueue";
import { loadOperationalDashboard, loadTicketDetail } from "./operationalData";
import { emptyTicketHistoryFilters, filterClosedTicketHistory, type TicketHistoryFilters } from "./ticketHistory";

type TicketDetail = MonitoredTicket & { events: TicketEvent[]; verifications: Verification[]; closed_at?: string | null };
type Page = "dashboard" | "tickets" | "history" | "ticket" | "configuration";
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
const monitoringFlagLabels: Record<MonitoringFlag, string> = {
  action_overdue: "Azione scaduta",
  action_missing: "Prossima azione mancante",
  planning_incomplete: "Pianificazione incompleta",
  waiting_l3: "In attesa L3",
  waiting_l2_verification: "In attesa verifica L2",
  retest_due_today: "Retest oggi",
  verification_failed: "Verifica KO",
  inactive_ticket: "Ticket inattivo",
  sla_at_risk: "SLA DEMO a rischio",
  sla_breached: "SLA DEMO superato",
  retest_overdue: "Retest pianificato scaduto",
  next_check_reminder: "Promemoria prossimo controllo",
};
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

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Si è verificato un errore inatteso.";
}

export default function App() {
  const [page, setPage] = useState<Page>("dashboard");
  const [summary, setSummary] = useState<OperationalSummary | null>(null);
  const [attentionTickets, setAttentionTickets] = useState<MonitoredTicket[]>([]);
  const [allOperationalTickets, setAllOperationalTickets] = useState<MonitoredTicket[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [historyTickets, setHistoryTickets] = useState<ClosedTicketHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [detailReturnPage, setDetailReturnPage] = useState<"dashboard" | "tickets" | "history">("dashboard");
  const [dashboardView, setDashboardView] = useState<DashboardView>("grouped");
  const [l2AssigneeFilter, setL2AssigneeFilter] = useState("");
  const [operationalStatusFilter, setOperationalStatusFilter] = useState("");
  const [severityFilter, setSeverityFilter] = useState("");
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

  const loadOperationalData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const data = await loadOperationalDashboard({
        l2Assignee: l2AssigneeFilter,
        l2Status: operationalStatusFilter,
        severity: severityFilter,
        monitoringFlag: monitoringFlagFilter,
        module: "",
        search: "",
        onlyMine,
      });
      setSummary(data.summary);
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
    void loadOperationalData();
  }, [loadOperationalData]);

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

  useEffect(() => {
    if (page === "tickets") void loadTickets();
  }, [loadTickets, page]);

  useEffect(() => {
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
  }, [page]);

  useEffect(() => {
    if (page !== "configuration") return;
    let active = true;
    setConfigurationLoading(true);
    setError("");
    void api<ConfigurationResponse>("/configuration/operational")
      .then((data) => {
        if (!active) return;
        setConfiguration(data.configuration);
        setConfigurationDraft(data.configuration);
        setConfigurationHistory(data.history);
        setSlaDemo(data.slaDemo);
      })
      .catch((loadError: unknown) => {
        if (active) setError(`Impossibile caricare la configurazione. ${getErrorMessage(loadError)}`);
      })
      .finally(() => {
        if (active) setConfigurationLoading(false);
      });
    return () => { active = false; };
  }, [page]);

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

  const runTransition = async (toStatus: TicketStatus) => {
    if (!selected) return;
    setError("");
    setNotice("");
    try {
      const updated = await api<TicketDetail>(`/tickets/${selected.id}/transitions`, {
        method: "POST",
        body: JSON.stringify({ to_l2_monitoring_status: toStatus }),
      });
      setSelected(updated);
      setNotice(`Stato aggiornato: ${STATUS_LABELS[toStatus]}.`);
      await loadData();
    } catch (actionError) {
      setError(getErrorMessage(actionError));
    }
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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <div className="brand-mark" aria-hidden="true">N</div>
          <div className="topbar-brand-copy">
            <strong>NOVA Ticket Control Tower</strong>
            <span>Gestione Applicativa L2</span>
          </div>
        </div>
        <img className="topbar-logo" src="/avvocatura-distrettuale-stato.png" alt="Avvocatura dello Stato" />
        <div className="topbar-right">
          <div className="operator-demo"><span>Operatore demo</span><strong>Agostino Di Meglio</strong></div>
          <div className="avatar" aria-hidden="true">AD</div>
        </div>
      </header>

      <aside className="sidebar">
        <nav className="side-nav" aria-label="Navigazione principale">
          <button className={page === "dashboard" || (page === "ticket" && detailReturnPage === "dashboard") ? "nav-item active" : "nav-item"} onClick={() => setPage("dashboard")} aria-current={page === "dashboard" || (page === "ticket" && detailReturnPage === "dashboard") ? "page" : undefined}>
            <span className="nav-icon">⌂</span> Control Tower
          </button>
          <button className={page === "history" || (page === "ticket" && detailReturnPage === "history") ? "nav-item active" : "nav-item"} onClick={() => setPage("history")} aria-current={page === "history" || (page === "ticket" && detailReturnPage === "history") ? "page" : undefined}>
            <span className="nav-icon">▤</span> Storico ticket
          </button>
          <button className={page === "configuration" ? "nav-item active" : "nav-item"} onClick={() => setPage("configuration")} aria-current={page === "configuration" ? "page" : undefined}>
            <span className="nav-icon">⚙</span> Configurazione
          </button>
        </nav>
      </aside>

      <main className="main-area">
        <div className="page-content">
          {(error || notice) && (page !== "dashboard" || notice) && (
            <div className={error ? "message error-message" : "message success-message"} role="status">
              <span>{error || notice}</span>
              <button onClick={() => { setError(""); setNotice(""); }} aria-label="Chiudi messaggio">×</button>
            </div>
          )}

          {page === "dashboard" && (
            <Dashboard
              summary={summary}
              error={error}
              attentionTickets={attentionTickets}
              allTickets={allOperationalTickets}
              loading={loading}
              lastUpdatedAt={lastUpdatedAt}
              filters={{
                l2Assignee: l2AssigneeFilter,
                l2Status: operationalStatusFilter,
                severity: severityFilter,
                monitoringFlag: monitoringFlagFilter,
                module: moduleFilter,
                search: operationalSearch,
                onlyMine,
              }}
              view={dashboardView}
              onRefresh={() => void loadOperationalData()}
              onFilterAssignee={setL2AssigneeFilter}
              onFilterStatus={setOperationalStatusFilter}
              onFilterSeverity={setSeverityFilter}
              onFilterFlag={setMonitoringFlagFilter}
              onFilterModule={setModuleFilter}
              onSearch={setOperationalSearch}
              onOnlyMine={(value) => {
                setOnlyMine(value);
                if (value) setL2AssigneeFilter("");
              }}
              onResetFilters={() => {
                const emptyFilters = emptyOperationalFilters();
                setL2AssigneeFilter(emptyFilters.l2Assignee);
                setOperationalStatusFilter(emptyFilters.l2Status);
                setSeverityFilter(emptyFilters.severity);
                setMonitoringFlagFilter(emptyFilters.monitoringFlag);
                setModuleFilter(emptyFilters.module);
                setOperationalSearch(emptyFilters.search);
                setOnlyMine(emptyFilters.onlyMine);
              }}
              onView={setDashboardView}
              onOpen={openTicket}
              onAllTickets={() => { setStatusFilter(""); setPriorityFilter(""); setSearch(""); setPage("tickets"); }}
            />
          )}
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
              onBack={() => setPage(detailReturnPage)}
              onTransition={runTransition}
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
        </div>
      </main>
    </div>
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

export function Dashboard({
  summary, error, attentionTickets, allTickets, loading, lastUpdatedAt, filters, view,
  onRefresh, onFilterAssignee, onFilterStatus, onFilterSeverity, onFilterFlag,
  onFilterModule, onSearch, onOnlyMine, onResetFilters, onView, onOpen, onAllTickets,
}: {
  summary: OperationalSummary | null;
  error: string;
  attentionTickets: MonitoredTicket[];
  allTickets: MonitoredTicket[];
  loading: boolean;
  lastUpdatedAt: string | null;
  filters: OperationalFilters;
  view: DashboardView;
  onRefresh: () => void;
  onFilterAssignee: (value: string) => void;
  onFilterStatus: (value: string) => void;
  onFilterSeverity: (value: string) => void;
  onFilterFlag: (value: MonitoringFlag | "") => void;
  onFilterModule: (value: string) => void;
  onSearch: (value: string) => void;
  onOnlyMine: (value: boolean) => void;
  onResetFilters: () => void;
  onView: (value: DashboardView) => void;
  onOpen: (id: number) => void;
  onAllTickets: () => void;
}) {
  const metricGroups = useMemo(() => [
    {
      key: "perimeter",
      title: "Perimetro",
      metrics: [
        { label: "Ticket aperti L2", value: summary?.open_l2, style: "gray", hint: "Totale non chiusi", zeroHint: "Nessun ticket aperto" },
      ],
    },
    {
      key: "immediate",
      title: "Attenzione immediata",
      metrics: [
        { label: "SLA DEMO superati", value: summary?.sla_demo_breached, style: "red", hint: "Richiedono attenzione", zeroHint: "Nessuno SLA DEMO superato" },
        { label: "SLA DEMO a rischio", value: summary?.sla_demo_at_risk, style: "orange", hint: "Richiedono attenzione", zeroHint: "Nessuno SLA DEMO a rischio" },
        { label: "Verifiche KO", value: summary?.verification_failed, style: "red", hint: "Da rilavorare", zeroHint: "Nessuna verifica KO" },
        { label: "Azioni scadute", value: summary?.action_overdue, style: "orange", hint: "Prossimo controllo superato", zeroHint: "Nessuna azione scaduta" },
        { label: "Retest scaduti", value: summary?.retest_overdue, style: "orange", hint: "Richiedono attenzione", zeroHint: "Nessun retest scaduto" },
      ],
    },
    {
      key: "l2",
      title: "Attività L2",
      metrics: [
        { label: "In attesa verifica L2", value: summary?.waiting_l2_verification, style: "blue", hint: "Soluzione da validare", zeroHint: "Nessuna verifica L2 in attesa" },
        { label: "Retest oggi", value: summary?.retest_due_today, style: "blue", hint: "Pianificati per oggi", zeroHint: "Nessun retest previsto oggi" },
        { label: "Senza prossima azione", value: summary?.action_missing, style: "blue", hint: "Richiedono pianificazione", zeroHint: "Tutti i ticket hanno un'azione" },
        { label: "Pianificazione incompleta", value: summary?.planning_incomplete, style: "blue", hint: "Completare i dati operativi", zeroHint: "Pianificazione completa" },
        { label: "Promemoria controllo", value: summary?.next_check_reminder, style: "blue", hint: `Anticipo: ${summary?.configuration.next_check_reminder_hours ?? "—"}h`, zeroHint: "Nessun promemoria dovuto" },
      ],
    },
    {
      key: "monitoring",
      title: "Monitoraggio",
      metrics: [
        { label: "In attesa L3", value: summary?.waiting_l3, style: "violet", hint: "Risposta o rilascio", zeroHint: "Nessun ticket in attesa L3" },
        { label: "Ticket inattivi", value: summary?.inactive_ticket, style: "violet", hint: `Soglia: ${summary?.configuration.inactive_after_hours ?? "—"}h`, zeroHint: "Nessun ticket inattivo" },
      ],
    },
  ], [summary]);
  const options = useMemo(() => {
    const tickets = allTickets;
    return {
      assignees: [...new Set(tickets.map((ticket) => ticket.l2_assignee).filter(Boolean))].sort((a, b) => a.localeCompare(b, "it")),
      severities: [...new Set(tickets.map((ticket) => ticket.severity).filter(Boolean))].sort(),
      modules: [...new Set(tickets.map((ticket) => ticket.nova_module).filter(Boolean))].sort((a, b) => a.localeCompare(b, "it")),
    };
  }, [allTickets]);
  const visibleTickets = useMemo(
    () => filterOperationalTickets(view === "all" ? allTickets : attentionTickets, filters),
    [allTickets, attentionTickets, filters, view],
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
          <div className="eyebrow">PANORAMICA OPERATIVA · OPERATORE DEMO: {DEMO_OPERATOR}</div>
          <h1>Le mie attività di oggi</h1>
          <p>Priorità, verifiche e attività da presidiare nella coda L2</p>
        </div>
        <div className="dashboard-actions">
          <button className="button button-secondary" onClick={onAllTickets}>Apri elenco ticket <span>→</span></button>
          <button className="button button-primary" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            {loading ? "Aggiornamento…" : "Aggiorna dati"}
          </button>
        </div>
      </div>

      <div className="section-heading">
        <div><h2>Indicatori operativi</h2><span className="section-subtitle">Conteggi calcolati dal backend · Soglie SLA DEMO</span></div>
        <span className="demo-label">SLA DEMO</span>
      </div>
      <div className="metric-groups">
        {metricGroups.map((group) => (
          <section className={`metric-category metric-category-${group.key}`} key={group.key} aria-labelledby={`metric-group-${group.key}`}>
            <h3 id={`metric-group-${group.key}`}>{group.title}</h3>
            <div className="metric-grid">
              {group.metrics.map((metric) => (
                <div className={`metric-card${!loading && metric.value === 0 ? " metric-card-zero" : ""}`} key={metric.label}>
                  <div className="metric-top">
                    <span>{metric.label}</span>
                    <i className={`metric-icon ${metric.style}`} aria-hidden="true">{metric.style === "red" || metric.style === "orange" ? "!" : "·"}</i>
                  </div>
                  <strong className={metric.value !== undefined && metric.value > 0 && (metric.style === "red" || metric.style === "orange") ? `metric-value alert alert-${metric.style}` : "metric-value"}>
                    {loading || metric.value === undefined ? "—" : metric.value}
                  </strong>
                  <small>{!loading && metric.value === 0 ? metric.zeroHint ?? metric.hint : metric.hint}</small>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="section-heading queue-heading">
        <div><h2>Coda operativa</h2><span className="section-subtitle">{lastUpdatedAt ? `Ultimo aggiornamento riuscito: ${formatDate(lastUpdatedAt)}` : "Dati non ancora aggiornati"}</span></div>
        <div className="view-switch" role="group" aria-label="Vista della coda">
          <button className={view === "grouped" ? "selected" : ""} aria-pressed={view === "grouped"} onClick={() => onView("grouped")}>Raggruppata</button>
          <button className={view === "all" ? "selected" : ""} aria-pressed={view === "all"} onClick={() => onView("all")}>Tutta la coda</button>
        </div>
      </div>
      <div className="operational-filters">
        <label>Assegnatario L2
          <select value={filters.l2Assignee} onChange={(event) => onFilterAssignee(event.target.value)} disabled={filters.onlyMine}>
            <option value="">Tutti</option>{options.assignees.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Stato operativo L2
          <select value={filters.l2Status} onChange={(event) => onFilterStatus(event.target.value)}>
            <option value="">Tutti gli stati</option>{TICKET_STATUSES.map((status) => <option value={status} key={status}>{STATUS_LABELS[status]}</option>)}
          </select>
        </label>
        <label>Severity
          <select value={filters.severity} onChange={(event) => onFilterSeverity(event.target.value)}>
            <option value="">Tutte</option>{options.severities.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label>Monitoring flag
          <select value={filters.monitoringFlag} onChange={(event) => onFilterFlag(event.target.value as MonitoringFlag | "")}>
            <option value="">Tutti i flag</option>{MONITORING_FLAGS.map((flag) => <option value={flag} key={flag}>{monitoringFlagLabels[flag]}</option>)}
          </select>
        </label>
        <label>Modulo NOVA
          <select value={filters.module} onChange={(event) => onFilterModule(event.target.value)}>
            <option value="">Tutti i moduli</option>{options.modules.map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
        <label className="operational-search">Ricerca testuale
          <input value={filters.search} onChange={(event) => onSearch(event.target.value)} placeholder="Numero, titolo, modulo, azione…" />
        </label>
        <label className="only-mine-filter"><input type="checkbox" checked={filters.onlyMine} onChange={(event) => onOnlyMine(event.target.checked)} /> Solo le mie attività</label>
        <button className="button button-secondary reset-filters" onClick={onResetFilters}>Azzera filtri</button>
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
            <OperationalTicketCard key={ticket.id} ticket={ticket} section={getQueueSection(ticket)} onOpen={onOpen} />
          ))}
        </section>
      ) : (
        <div className="operational-sections">
          {sections.filter(({ key }) => groups[key].length > 0).map(({ key, title, description }) => (
            <section className="operational-section" key={key} aria-labelledby={`section-${key}`}>
              <div className="operational-section-heading"><div><h3 id={`section-${key}`}>{title}</h3><p>{description}</p></div><span>{groups[key].length}</span></div>
              <div className="operational-card-list">{groups[key].map((ticket) => (
                <OperationalTicketCard key={ticket.id} ticket={ticket} section={key} onOpen={onOpen} />
              ))}</div>
            </section>
          ))}
        </div>
      ))}
    </>
  );
}

function OperationalTicketCard({
  ticket, section, onOpen,
}: {
  ticket: MonitoredTicket;
  section: QueueSection;
  onOpen: (id: number) => void;
}) {
  const indicator: Record<QueueSection, { label: string; icon: string }> = {
    urgent: { label: "Urgente", icon: "!" },
    verify: { label: "Da verificare", icon: "✓" },
    monitor: { label: "Da monitorare", icon: "◷" },
    plan: { label: "Da pianificare", icon: "◇" },
    regular: { label: "Regolare", icon: "✓" },
  };
  const state = indicator[section];
  const indicatorTone = section === "urgent"
    ? ticket.monitoring_flags.sla_breached || ticket.monitoring_flags.verification_failed
      ? "urgent-critical"
      : "urgent-warning"
    : section;
  return (
    <article className={`operational-ticket ticket-${section} ${section === "urgent" ? `ticket-${indicatorTone}` : ""}`}>
      <div className="ticket-card-head">
        <span className={`attention-indicator indicator-${indicatorTone}`} role="status" aria-label={`Classificazione: ${state.label}`}>
          <span aria-hidden="true">{state.icon}</span> {state.label}
        </span>
        <button className="ticket-open-link" onClick={() => onOpen(ticket.id)} aria-label={`Apri dettaglio ${ticket.number}`}>Apri dettaglio <span aria-hidden="true">→</span></button>
      </div>
      <div className="ticket-card-main">
        <section className="ticket-card-identity" aria-label="Identità ticket">
          <strong>{ticket.number}</strong>
          <h4>{ticket.title}</h4>
          <span className="ticket-module">{ticket.nova_module}</span>
          <div className="ticket-card-states">
            <span className="servicenow-status">ServiceNow: {ticket.servicenow_status}</span>
            <span className={statusClass(ticket.l2_monitoring_status)}>L2: {STATUS_LABELS[ticket.l2_monitoring_status]}</span>
            <span className={priorityClass(ticket.priority)}>{ticket.severity} · {ticket.priority}</span>
          </div>
          <div className="ticket-card-context">
            <span><b>Assegnatario L2</b>{ticket.l2_assignee}</span>
            <span><b>Tempo nello stato</b>{formatElapsed(ticket.status_since)}</span>
            <span><b>Ultima attività</b>{formatElapsed(ticket.last_activity_at)}</span>
            <span><b>SLA DEMO</b>{ticket.sla_metrics.consumed_percent === null ? "Non configurato" : `${Math.round(ticket.sla_metrics.consumed_percent)}% consumato`}</span>
          </div>
        </section>
        <section className="attention-reasons" aria-label="Motivi di attenzione">
          <strong>Richiede attenzione perché:</strong>
          {ticket.attention_reasons.length ? <ul>{ticket.attention_reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : <p>Nessun motivo di attenzione attivo.</p>}
        </section>
        <section className="ticket-card-next-step" aria-label="Prossimo passo operativo">
          <strong>Prossimo passo</strong>
          <p>{ticket.next_action?.trim() || "Non pianificata"}</p>
          <dl>
            <div><dt>Responsabile</dt><dd>{ticket.next_action_owner || "Non assegnato"}</dd></div>
            <div><dt>Prossimo controllo</dt><dd>{formatDate(ticket.next_check_at)}</dd></div>
          </dl>
        </section>
        <div className="ticket-card-score">
          <span>Priorità operativa interna</span>
          <strong>{ticket.operational_attention_score}</strong>
        </div>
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
            <article className="history-ticket-card" key={ticket.id}>
              <div className="history-ticket-heading">
                <div>
                  <button type="button" className="history-ticket-link" onClick={() => onOpen(ticket.id)}>
                    {ticket.number} · {ticket.title}
                  </button>
                  <p>{ticket.description}</p>
                </div>
                <span className="history-closed-label">TICKET CHIUSO</span>
              </div>
              <div className="history-ticket-facts">
                <div><span>Modulo NOVA</span><b>{ticket.nova_module || "—"}</b></div>
                <div><span>Categoria</span><b>{[ticket.category, ticket.subcategory].filter(Boolean).join(" / ") || "—"}</b></div>
                <div><span>Severity</span><b>{ticket.severity || "—"}</b></div>
                <div><span>Assegnatario L2</span><b>{ticket.l2_assignee || "—"}</b></div>
                <div><span>Data apertura</span><b>{formatDate(ticket.opened_at)}</b></div>
                <div><span>Data chiusura</span><b>{formatDate(ticket.closed_at)}</b></div>
                <div><span>Stato ServiceNow</span><b>{ticket.servicenow_status || "—"}</b></div>
                <div><span>Ultima verifica L2</span><b>
                  {ticket.latest_verification_outcome
                    ? `${ticket.latest_verification_outcome} · ${formatDate(ticket.latest_verification_at)}`
                    : "Nessuna verifica disponibile"}
                </b></div>
                {ticket.latest_verification_notes && <div className="history-verification-notes"><span>Esito ultima verifica</span><b>{ticket.latest_verification_notes}</b></div>}
                {(ticket.l3_group || ticket.ado_id) && <div><span>Riferimento L3</span><b>{[ticket.l3_group, ticket.ado_id].filter(Boolean).join(" · ")}</b></div>}
              </div>
              <button type="button" className="history-open-button" onClick={() => onOpen(ticket.id)}>Apri dettaglio in sola lettura</button>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}

function TicketList({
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
        <div className="search-box"><span>⌕</span><input aria-label="Cerca ticket" placeholder="Cerca numero, titolo, sede o modulo…" value={search} onChange={(event) => onSearch(event.target.value)} /></div>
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
            <thead><tr><th>Ticket</th><th>Stato ServiceNow</th><th>Monitoraggio L2</th><th>Priorità</th><th>Modulo / sede</th><th>Assegnatario</th><th>Prossima verifica</th><th></th></tr></thead>
            <tbody>
              {tickets.map((ticket) => (
                <tr key={ticket.id} onClick={() => onOpen(ticket.id)} tabIndex={0} onKeyDown={(event) => { if (event.key === "Enter") onOpen(ticket.id); }}>
                  <td><b className="ticket-number">{ticket.number}</b><span className="ticket-title">{ticket.title}</span></td>
                  <td><span className="servicenow-status">{ticket.servicenow_status}</span></td>
                  <td><span className={statusClass(ticket.l2_monitoring_status)}>{STATUS_LABELS[ticket.l2_monitoring_status]}</span></td>
                  <td><span className={priorityClass(ticket.priority)}>{ticket.priority}</span></td>
                  <td><span className="cell-primary">{ticket.nova_module}</span><span className="cell-secondary">{ticket.site}</span></td>
                  <td>{ticket.l2_assignee}</td>
                  <td>{formatDate(ticket.next_check_at)}</td>
                  <td className="row-arrow">→</td>
                </tr>
              ))}
              {!loading && tickets.length === 0 && <tr><td colSpan={8} className="table-empty">Nessun ticket corrisponde ai filtri.</td></tr>}
              {loading && <tr><td colSpan={8} className="table-empty">Caricamento ticket…</td></tr>}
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
  ticket, onBack, onTransition, onSaveNextAction, onVerification,
}: {
  ticket: TicketDetail;
  onBack: () => void;
  onTransition: (status: TicketStatus) => void;
  onSaveNextAction: (event: FormEvent<HTMLFormElement>) => void;
  onVerification: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const transitions = ALLOWED_TRANSITIONS[ticket.l2_monitoring_status];
  const canVerify = ticket.l2_monitoring_status === "awaiting_l2_verification" || ticket.l2_monitoring_status === "retest_planned";
  const readOnly = ticket.l2_monitoring_status === "closed";
  const orderedVerifications = [...ticket.verifications].sort((a, b) =>
    Date.parse(a.verified_at) - Date.parse(b.verified_at) || a.id - b.id);

  return (
    <>
      <button className="back-link" onClick={onBack}>{readOnly ? "← Torna allo storico ticket chiusi" : "← Torna ai ticket"}</button>
      <div className="detail-heading">
        <div>
          <div className="eyebrow">{ticket.number} <span className="detail-divider">·</span> APERTO IL {formatDate(ticket.opened_at)}</div>
          <h1>{ticket.title}</h1>
          <div className="detail-badges"><span className="servicenow-status">ServiceNow · {ticket.servicenow_status}</span><span className={statusClass(ticket.l2_monitoring_status)}>L2 · {STATUS_LABELS[ticket.l2_monitoring_status]}</span><span className={priorityClass(ticket.priority)}>{ticket.priority}</span><span className="severity-badge">Severity {ticket.severity}</span></div>
        </div>
        <button className="button button-secondary" onClick={onBack}>{readOnly ? "Storico ticket chiusi" : "Tutti i ticket"}</button>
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
              <Info label="Sede" value={ticket.site} /><Info label="Modulo NOVA" value={ticket.nova_module} />
              <Info label="Funzione" value={ticket.function_name} /><Info label="Segnalante" value={ticket.reporter} />
              <Info label="Categoria" value={`${ticket.category} / ${ticket.subcategory}`} /><Info label="Ambiente" value={ticket.environment} />
              <Info label="Impatto / urgenza" value={`${ticket.impact} / ${ticket.urgency}`} />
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
            {!readOnly && transitions.length > 0 && (
              <div className="transition-list transition-list-inline" aria-label="Azioni workflow L2">
                {transitions.map((status) => (
                  <button key={status} className={status === "closed" ? "transition-button close-transition" : "transition-button"} onClick={() => onTransition(status)}>
                    <span>{STATUS_LABELS[status]}</span><b>→</b>
                  </button>
                ))}
              </div>
            )}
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
  return <div className="info-item"><span>{label}</span><b>{value}</b></div>;
}

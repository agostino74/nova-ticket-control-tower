import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ALLOWED_TRANSITIONS,
  MONITORING_FLAGS,
  STATUS_LABELS,
  TICKET_STATUSES,
  type MonitoredTicket,
  type MonitoringFlag,
  type OperationalConfiguration,
  type OperationalConfigurationEvent,
  type OperationalSummary,
  type NextActionStatus,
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

type TicketDetail = MonitoredTicket & { events: TicketEvent[]; verifications: Verification[] };
type Page = "dashboard" | "tickets" | "ticket" | "configuration";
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

const actionStatusLabels: Record<NextActionStatus, string> = {
  regular: "Azione regolare",
  overdue: "Azione scaduta",
  missing: "Azione mancante",
  incomplete: "Pianificazione incompleta",
};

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
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [detailReturnPage, setDetailReturnPage] = useState<"dashboard" | "tickets">("dashboard");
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
      setDetailReturnPage(page === "tickets" ? "tickets" : "dashboard");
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

  const pageTitle = page === "dashboard" ? "Control Tower"
    : page === "tickets" ? "Ticket NOVA"
      : page === "configuration" ? "Configurazione Control Tower"
        : selected?.number ?? "Ticket";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">N</div>
          <div><strong>NOVA</strong><span>OPERATIONS</span></div>
        </div>
        <div className="side-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Navigazione principale">
          <button className={page === "dashboard" ? "nav-item active" : "nav-item"} onClick={() => setPage("dashboard")}>
            <span className="nav-icon">⌂</span> Control Tower
          </button>
          <button className={page === "tickets" || page === "ticket" ? "nav-item active" : "nav-item"} onClick={() => setPage("tickets")}>
            <span className="nav-icon">▤</span> Ticket
            <span className="nav-count">{summary?.open_l2 ?? "—"}</span>
          </button>
          <button className={page === "configuration" ? "nav-item active" : "nav-item"} onClick={() => setPage("configuration")}>
            <span className="nav-icon">⚙</span> Configurazione
          </button>
        </nav>
        <div className="sidebar-bottom">
          <span className="connection-dot" /> Locale · Dati demo
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="breadcrumbs">NOVA <span>/</span> Gestione Applicativa L2 <span>/</span> <b>{pageTitle}</b></div>
          <div className="topbar-right">
            <span className="environment-pill"><span /> AMBIENTE LOCALE</span>
            <div className="avatar">L2</div>
          </div>
        </header>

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
            <div className="card-title"><div><span className="card-kicker">SOLO LETTURA</span><h2>SLA nell'MVP</h2></div><span className="demo-label">SLA DEMO</span></div>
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
  const metrics = useMemo(() => [
    { label: "Ticket aperti L2", value: summary?.open_l2, style: "blue", hint: "Totale non chiusi" },
    { label: "Azioni scadute", value: summary?.action_overdue, style: "orange", hint: "Prossimo controllo superato" },
    { label: "Senza prossima azione", value: summary?.action_missing, style: "gray", hint: "Richiedono pianificazione" },
    { label: "In attesa L3", value: summary?.waiting_l3, style: "violet", hint: "Risposta o rilascio" },
    { label: "In attesa verifica L2", value: summary?.waiting_l2_verification, style: "blue", hint: "Soluzione da validare" },
    { label: "Retest oggi", value: summary?.retest_due_today, style: "blue", hint: "Pianificati per oggi" },
    { label: "Retest scaduti", value: summary?.retest_overdue, style: "red", hint: "Promemoria operativo L2" },
    { label: "Promemoria controllo", value: summary?.next_check_reminder, style: "teal", hint: `Anticipo: ${summary?.configuration.next_check_reminder_hours ?? "—"}h` },
    { label: "Verifiche KO", value: summary?.verification_failed, style: "red", hint: "Da rilavorare" },
    { label: "Ticket inattivi", value: summary?.inactive_ticket, style: "violet", hint: `Soglia: ${summary?.configuration.inactive_after_hours ?? "—"}h` },
    { label: "SLA DEMO a rischio", value: summary?.sla_demo_at_risk, style: "orange", hint: "Soglie dimostrative" },
    { label: "SLA DEMO superati", value: summary?.sla_demo_breached, style: "red", hint: "Soglie dimostrative" },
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
          <p>Attività L2 ordinate per necessità di intervento. Le soglie SLA sono DEMO e non costituiscono una policy ufficiale.</p>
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
      <div className="metric-grid">
        {metrics.map((metric) => (
          <div className="metric-card" key={metric.label}>
            <div className="metric-top"><span>{metric.label}</span><i className={`metric-icon ${metric.style}`} aria-hidden="true">{metric.style === "red" || metric.style === "orange" ? "!" : "·"}</i></div>
            <strong className={metric.value !== undefined && metric.value > 0 && (metric.style === "red" || metric.style === "orange") ? `metric-value alert alert-${metric.style}` : "metric-value"}>
              {loading || metric.value === undefined ? "—" : metric.value}
            </strong>
            <small>{metric.hint}</small>
          </div>
        ))}
      </div>

      <div className="section-heading queue-heading">
        <div><h2>Coda operativa</h2><span className="section-subtitle">{lastUpdatedAt ? `Ultimo aggiornamento riuscito: ${formatDate(lastUpdatedAt)}` : "Dati non ancora aggiornati"}</span></div>
        <div className="view-switch" role="group" aria-label="Vista della coda">
          <button className={view === "grouped" ? "selected" : ""} onClick={() => onView("grouped")}>Per priorità</button>
          <button className={view === "all" ? "selected" : ""} onClick={() => onView("all")}>Tutta la coda</button>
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
        <div className="ticket-card-identity"><strong>{ticket.number}</strong><h4>{ticket.title}</h4><span>{ticket.nova_module}</span></div>
        <div className="ticket-card-states">
          <span className="servicenow-status">ServiceNow: {ticket.servicenow_status}</span>
          <span className={statusClass(ticket.l2_monitoring_status)}>L2: {STATUS_LABELS[ticket.l2_monitoring_status]}</span>
          <span className={priorityClass(ticket.priority)}>{ticket.severity} · {ticket.priority}</span>
        </div>
      </div>
      <div className="attention-reasons">
        <strong>Richiede attenzione perché:</strong>
        {ticket.attention_reasons.length ? <ul>{ticket.attention_reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : <p>Nessun motivo di attenzione attivo.</p>}
      </div>
      <div className="ticket-operational-details">
        <span><b>Assegnatario L2</b>{ticket.l2_assignee}</span>
        <span><b>Prossima azione</b>{ticket.next_action?.trim() || "Non pianificata"}</span>
        <span><b>Responsabile azione</b>{ticket.next_action_owner || "Non assegnato"}</span>
        <span><b>Prossimo controllo</b>{formatDate(ticket.next_check_at)}</span>
        <span><b>Tempo nello stato</b>{formatElapsed(ticket.status_since)}</span>
        <span><b>Tempo dall'ultima attività</b>{formatElapsed(ticket.last_activity_at)}</span>
        <span><b>SLA DEMO consumato</b>{ticket.sla_metrics.consumed_percent === null ? "Non configurato" : `${Math.round(ticket.sla_metrics.consumed_percent)}%`}</span>
        <span><b>Priorità operativa interna</b>{ticket.operational_attention_score}</span>
      </div>
    </article>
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

  return (
    <>
      <button className="back-link" onClick={onBack}>← Torna ai ticket</button>
      <div className="detail-heading">
        <div>
          <div className="eyebrow">{ticket.number} <span className="detail-divider">·</span> APERTO IL {formatDate(ticket.opened_at)}</div>
          <h1>{ticket.title}</h1>
          <div className="detail-badges"><span className="servicenow-status">ServiceNow · {ticket.servicenow_status}</span><span className={statusClass(ticket.l2_monitoring_status)}>L2 · {STATUS_LABELS[ticket.l2_monitoring_status]}</span><span className={priorityClass(ticket.priority)}>{ticket.priority}</span><span className="severity-badge">Severity {ticket.severity}</span></div>
        </div>
        <button className="button button-secondary" onClick={onBack}>Tutti i ticket</button>
      </div>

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
              <div><span>ServiceNow status</span><strong className="servicenow-status">{ticket.servicenow_status}</strong></div>
              <div><span>L2 monitoring status</span><strong className={statusClass(ticket.l2_monitoring_status)}>{STATUS_LABELS[ticket.l2_monitoring_status]}</strong></div>
            </div>
            <p className="state-separation-note">Lo stato ServiceNow e lo stato operativo L2 sono informazioni distinte e non equivalenti.</p>
            <div className="info-grid">
              <Info label="Assegnatario L2" value={ticket.l2_assignee} />
              <Info label="Severity" value={ticket.severity} />
              <Info label="Tempo nello stato corrente" value={`${formatElapsed(ticket.status_since)} · dal ${formatDate(ticket.status_since)}`} />
              <Info label="Tempo dall'ultima attività" value={`${formatElapsed(ticket.last_activity_at)} · ${formatDate(ticket.last_activity_at)}`} />
            </div>
          </section>

          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">C · PIANIFICAZIONE L2</span><h2>Prossimo passo operativo</h2></div></div>
            <div className="ux-guide next-step-guide">
              <p>Indica cosa deve accadere adesso per far avanzare il ticket, chi ne è responsabile e quando L2 dovrà ricontrollarlo.</p>
              <div className="operational-questions" aria-label="Domande per definire il prossimo passo">
                <strong>COSA deve succedere?</strong>
                <strong>CHI deve occuparsene?</strong>
                <strong>QUANDO L2 deve ricontrollare?</strong>
              </div>
              <div className="step-verification-contrast" aria-label="Differenza tra prossimo passo e verifica">
                <div><strong>C · Prossimo passo operativo</strong><span>“Cosa dobbiamo fare adesso?”</span></div>
                <div><strong>E · Verifica della soluzione</strong><span>“La soluzione ha funzionato davvero?”</span></div>
              </div>
              <div className="next-step-examples">
                <strong>Esempi di prossimo passo:</strong>
                <ul>
                  <li>Attendere analisi tecnica L3</li>
                  <li>Richiedere evidenze all'utente</li>
                  <li>Verificare dati applicativi</li>
                  <li>Sollecitare risposta L3</li>
                  <li>Eseguire retest della correzione</li>
                </ul>
              </div>
              <p className="guidance-note">Il Prossimo passo operativo deve essere aggiornato ogni volta che cambia ciò che deve succedere per far avanzare il ticket.</p>
              <details className="informative-example">
                <summary>Esempio informativo (non viene salvato)</summary>
                <dl>
                  <div><dt>Prossimo passo</dt><dd>Attendere esito analisi tecnica L3</dd></div>
                  <div><dt>Responsabile</dt><dd>Team L3</dd></div>
                  <div><dt>Ricontrollare entro</dt><dd>12/11/2026 14:00</dd></div>
                </dl>
              </details>
            </div>
            <div className={`next-action-summary action-${ticket.next_action_status}`} role="status">
              <div className="next-action-summary-top">
                <span>STATO DELL'AZIONE</span>
                <strong className={`action-status-badge action-badge-${ticket.next_action_status}`}>{actionStatusLabels[ticket.next_action_status]}</strong>
              </div>
              <p>{ticket.next_action?.trim() || "Nessuna attività pianificata."}</p>
              <div className="info-grid next-action-info">
                <Info label="Responsabile" value={ticket.next_action_owner ?? "Non assegnato"} />
                <Info label="Scadenza / prossimo controllo" value={formatDate(ticket.next_check_at)} />
              </div>
            </div>
            <form className="form-grid compact-form" onSubmit={onSaveNextAction}>
              <Field label="Gruppo L3" name="l3_group" defaultValue={ticket.l3_group ?? ""} />
              <Field label="ID Azure DevOps" name="ado_id" defaultValue={ticket.ado_id ?? ""} />
              <Field label="Release / hotfix" name="release" defaultValue={ticket.release ?? ""} />
              <label className="field field-wide">Azione<textarea name="next_action" rows={2} defaultValue={ticket.next_action ?? ""} placeholder="Descrivi il prossimo passo operativo" /></label>
              <Field label="Responsabile" name="next_action_owner" defaultValue={ticket.next_action_owner ?? ""} />
              <label className="field">Prossima verifica<input type="datetime-local" name="next_check_at" defaultValue={ticket.next_check_at ? dateTimeLocal(ticket.next_check_at) : ""} /></label>
              <div className="form-actions"><button className="button button-secondary" type="submit">Salva pianificazione</button></div>
            </form>
          </section>

          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">D · SLA DEMO E MONITORAGGIO</span><h2>Indicatori forniti dal backend</h2></div><span className="demo-label">DEMO</span></div>
            <div className="info-grid">
              <Info label="Modalità SLA" value="DEMO · non ufficiale" />
              <Info label="Severity / livello SLA" value={ticket.sla_metrics.level ?? "Non configurato"} />
              <Info label="SLA consumato" value={ticket.sla_metrics.consumed_percent === null ? "Non configurato" : `${Math.round(ticket.sla_metrics.consumed_percent)}%`} />
              <Info label="Scadenza SLA DEMO" value={formatDate(ticket.sla_metrics.due_at)} />
              <Info label="Tempo SLA residuo" value={ticket.sla_metrics.remaining_hours === null ? "—" : `${Math.max(0, ticket.sla_metrics.remaining_hours).toFixed(1)} ore`} />
              <Info label="Priorità operativa interna" value={String(ticket.operational_attention_score)} />
            </div>
            <div className="attention-reasons detail-reasons">
              <strong>Richiede attenzione perché:</strong>
              {ticket.attention_reasons.length ? <ul>{ticket.attention_reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : <p>Nessun motivo di attenzione attivo.</p>}
            </div>
            <div className="monitoring-flag-list">
              {MONITORING_FLAGS.filter((flag) => ticket.monitoring_flags[flag]).map((flag) => (
                <span key={flag} className={`monitoring-flag flag-${flag}`}>{monitoringFlagLabels[flag]}</span>
              ))}
            </div>
          </section>

          {canVerify && (
            <section className="content-card verification-card">
              <div className="card-title"><div><span className="card-kicker">E · VERIFICA DELLA SOLUZIONE</span><h2>Registra verifica</h2></div></div>
              <p className="muted-copy">Usa questa sezione per registrare l'esito del retest o del controllo della soluzione disponibile.</p>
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
            </section>
          )}

          <section className="content-card">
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
          <section className="content-card action-card">
            <span className="card-kicker">WORKFLOW</span><h2>Prossimo passaggio</h2>
            {transitions.length ? (
              <div className="transition-list">
                {transitions.map((status) => (
                  <button key={status} className={status === "closed" ? "transition-button close-transition" : "transition-button"} onClick={() => onTransition(status)}>
                    <span>{STATUS_LABELS[status]}</span><b>→</b>
                  </button>
                ))}
              </div>
            ) : <p className="muted-copy">{ticket.l2_monitoring_status === "closed" ? "Ticket chiuso." : "Registra l'esito della verifica per proseguire."}</p>}
            <p className="workflow-note">La chiusura è disponibile solo dopo una verifica L2 documentata con esito OK.</p>
          </section>

          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">E · VERIFICA DELLA SOLUZIONE</span><h2>Verifica della soluzione</h2></div><span className="queue-total">{ticket.verifications.length}</span></div>
            <div className="ux-guide verification-guide">
              <p>Utilizza questa sezione quando è disponibile una soluzione, fix, configurazione o intervento che L2 deve verificare.</p>
              <p className="verification-caveat">Una soluzione dichiarata completata da L3 non equivale automaticamente a un ticket verificato.</p>
              <ol className="verification-sequence" aria-label="Sequenza di verifica della soluzione">
                <li>Soluzione disponibile <span aria-hidden="true">→</span></li>
                <li>In attesa verifica L2 <span aria-hidden="true">→</span></li>
                <li>Retest / controllo <span aria-hidden="true">→</span></li>
                <li>Esito OK oppure KO</li>
              </ol>
              <p>Usa questa sezione per registrare:</p>
              <ul className="verification-checklist">
                <li>tipo di verifica</li>
                <li>ambiente</li>
                <li>data della verifica</li>
                <li>esito OK/KO</li>
                <li>note</li>
                <li>evidenze</li>
                <li>eventuale conferma dell'utente</li>
              </ul>
              <details className="workflow-scenarios">
                <summary>Come coordinare il prossimo passo con la verifica</summary>
                <ol>
                  <li><strong>L3 sta analizzando:</strong> C — Attendere analisi tecnica L3. E — Non ancora necessario.</li>
                  <li><strong>L3 applica la correzione:</strong> C — Eseguire retest della correzione. E — Registrare la verifica.</li>
                  <li><strong>Retest KO:</strong> E — Registra Verifica KO. C — Trasmettere esito KO a L3 / attendere nuova correzione.</li>
                  <li><strong>Nuova correzione disponibile:</strong> C — Eseguire nuovo retest. E — Registrare una nuova verifica.</li>
                  <li><strong>Retest OK:</strong> E — Registra Verifica OK. La chiusura resta consentita solo dopo la verifica OK documentata.</li>
                </ol>
              </details>
            </div>
            <h3 className="verification-history-title">Verifiche registrate</h3>
            {ticket.verifications.length === 0 ? <p className="muted-copy">Nessuna verifica ancora registrata.</p> : (
              <div className="verification-list">
                {ticket.verifications.map((verification) => (
                  <div className="verification-entry" key={verification.id}>
                    <div className="verification-entry-top"><b>{verification.verification_type}</b><span className={verification.outcome === "OK" ? "outcome ok" : "outcome ko"}>{verification.outcome}</span></div>
                    <small>{formatDate(verification.verified_at)} · {verification.environment}</small>
                    <p>{verification.notes}</p>
                    {verification.evidence && <a href={verification.evidence.startsWith("http") ? verification.evidence : undefined} target="_blank" rel="noreferrer">{verification.evidence}</a>}
                    {verification.user_confirmed && <small className="user-confirmed">✓ Conferma utente</small>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </aside>
      </div>
    </>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="info-item"><span>{label}</span><b>{value}</b></div>;
}

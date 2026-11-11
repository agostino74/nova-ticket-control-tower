import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ALLOWED_TRANSITIONS,
  STATUS_LABELS,
  TICKET_STATUSES,
  type DashboardSummary,
  type NextActionStatus,
  type Ticket,
  type TicketEvent,
  type TicketStatus,
  type Verification,
} from "@nova/shared";
import { api } from "./api";

type TicketDetail = Ticket & { events: TicketEvent[]; verifications: Verification[] };
type Page = "dashboard" | "tickets" | "ticket";

const priorityOptions = ["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"];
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
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selected, setSelected] = useState<TicketDetail | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [dashboard, list] = await Promise.all([
        api<DashboardSummary>("/dashboard"),
        api<Ticket[]>(`/tickets?search=${encodeURIComponent(search)}${statusFilter ? `&l2_monitoring_status=${statusFilter}` : ""}${priorityFilter ? `&priority=${encodeURIComponent(priorityFilter)}` : ""}`),
      ]);
      setSummary(dashboard);
      setTickets(list);
    } catch (loadError) {
      setError(getErrorMessage(loadError));
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, priorityFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openTicket = async (id: number) => {
    setError("");
    try {
      setSelected(await api<TicketDetail>(`/tickets/${id}`));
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

  const pageTitle = page === "dashboard" ? "Control Tower" : page === "tickets" ? "Ticket NOVA" : selected?.number ?? "Ticket";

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
          {(error || notice) && (
            <div className={error ? "message error-message" : "message success-message"} role="status">
              <span>{error || notice}</span>
              <button onClick={() => { setError(""); setNotice(""); }} aria-label="Chiudi messaggio">×</button>
            </div>
          )}

          {page === "dashboard" && (
            <Dashboard
              summary={summary}
              loading={loading}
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
              onBack={() => setPage("tickets")}
              onTransition={runTransition}
              onSaveNextAction={saveNextAction}
              onVerification={saveVerification}
            />
          )}
          {page === "ticket" && !selected && <div className="empty-state">Seleziona un ticket per visualizzarne il dettaglio.</div>}
        </div>
      </main>
    </div>
  );
}

function Dashboard({
  summary, loading, onOpen, onAllTickets,
}: {
  summary: DashboardSummary | null;
  loading: boolean;
  onOpen: (id: number) => void;
  onAllTickets: () => void;
}) {
  const metrics = useMemo(() => summary ? [
    { label: "Ticket L2 aperti", value: summary.open_l2, style: "blue", hint: "Totale non chiusi" },
    { label: "Da prendere in carico", value: summary.new_tickets, style: "violet", hint: "Nuove segnalazioni" },
    { label: "Presso L3", value: summary.at_l3, style: "orange", hint: "Escalation e rilascio" },
    { label: "Fermi oltre 24h", value: summary.stale_over_24h, style: "red", hint: "Nessun cambio stato" },
    { label: "In attesa verifica L2", value: summary.awaiting_l2_verification, style: "teal", hint: "Soluzione da validare" },
    { label: "Retest previsti oggi", value: summary.retests_today, style: "blue", hint: "Pianificati per oggi" },
    { label: "SLA a rischio", value: summary.sla_at_risk, style: "red", hint: "Scadenza entro 24h" },
    { label: "Verifiche KO", value: summary.verification_ko, style: "orange", hint: "Da rilavorare" },
    { label: "Senza prossima azione", value: summary.without_next_action, style: "gray", hint: "Richiedono pianificazione" },
  ] : [], [summary]);

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">PANORAMICA OPERATIVA <span className="live-dot" /> LIVE LOCALE</div>
          <h1>Buongiorno, team L2</h1>
          <p>Monitora i ticket NOVA dalla presa in carico alla verifica della soluzione.</p>
        </div>
        <button className="button button-primary" onClick={onAllTickets}>Apri ticket <span>→</span></button>
      </div>

      <div className="section-heading">
        <div><h2>Indicatori operativi</h2><span className="section-subtitle">Aggiornati in tempo reale</span></div>
        <span className="demo-label">DATI SINTETICI</span>
      </div>
      <div className="metric-grid">
        {metrics.map((metric) => (
          <div className="metric-card" key={metric.label}>
            <div className="metric-top"><span>{metric.label}</span><i className={`metric-icon ${metric.style}`}>{metric.style === "red" ? "!" : "·"}</i></div>
            <strong className={metric.value > 0 && (metric.style === "red" || metric.style === "orange") ? "metric-value alert" : "metric-value"}>{loading ? "—" : metric.value}</strong>
            <small>{metric.hint}</small>
          </div>
        ))}
      </div>

      <div className="section-heading queue-heading">
        <div><h2>Code da presidiare</h2><span className="section-subtitle">Priorità alle attività che richiedono un’azione L2</span></div>
        <button className="text-button" onClick={onAllTickets}>Tutti i ticket <span>→</span></button>
      </div>
      <div className="queue-grid">
        <QueueCard title="Attesa verifica L2" icon="✓" color="teal" tickets={summary?.queues.awaiting_verification ?? []} empty="Nessuna verifica in attesa" onOpen={onOpen} />
        <QueueCard title="Verifica KO" icon="!" color="orange" tickets={summary?.queues.verification_ko ?? []} empty="Nessun KO da rilavorare" onOpen={onOpen} />
        <QueueCard title="Senza prossima azione" icon="↗" color="red" tickets={summary?.queues.without_next_action ?? []} empty="Tutti i ticket hanno un'azione" onOpen={onOpen} />
      </div>
    </>
  );
}

function QueueCard({
  title, icon, color, tickets, empty, onOpen,
}: {
  title: string;
  icon: string;
  color: string;
  tickets: Ticket[];
  empty: string;
  onOpen: (id: number) => void;
}) {
  return (
    <section className="queue-card">
      <div className="queue-card-heading">
        <span className={`queue-icon ${color}`}>{icon}</span><h3>{title}</h3><span className="queue-total">{tickets.length}</span>
      </div>
      {tickets.length === 0 ? <div className="queue-empty">{empty}</div> : (
        <div className="queue-items">
          {tickets.slice(0, 4).map((ticket) => (
            <button className="queue-ticket" key={ticket.id} onClick={() => onOpen(ticket.id)}>
              <span><b>{ticket.number}</b><small>{ticket.title}</small></span><span className="queue-arrow">→</span>
            </button>
          ))}
        </div>
      )}
    </section>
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

function TicketDetailView({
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
            <div className="card-title"><div><span className="card-kicker">DETTAGLIO</span><h2>Informazioni ticket</h2></div><span className="small-id">SNOW · {ticket.number}</span></div>
            <p className="description">{ticket.description}</p>
            <div className="info-grid">
              <Info label="Sede" value={ticket.site} /><Info label="Modulo NOVA" value={ticket.nova_module} />
              <Info label="Funzione" value={ticket.function_name} /><Info label="Segnalante" value={ticket.reporter} />
              <Info label="Categoria" value={`${ticket.category} / ${ticket.subcategory}`} /><Info label="Ambiente" value={ticket.environment} />
              <Info label="Impatto / urgenza" value={`${ticket.impact} / ${ticket.urgency}`} /><Info label="Assegnatario L2" value={ticket.l2_assignee} />
              <Info label="Gruppo L3" value={ticket.l3_group ?? "—"} /><Info label="Data escalation" value={formatDate(ticket.escalated_at)} />
              <Info label="Azure DevOps" value={ticket.ado_id ?? "—"} /><Info label="Release / hotfix" value={ticket.release ?? "—"} />
              <Info label="Tempo nello stato L2" value={`${formatElapsed(ticket.status_since)} · dal ${formatDate(ticket.status_since)}`} />
              <Info label="Tempo dall'ultima attività" value={`${formatElapsed(ticket.last_activity_at)} · ${formatDate(ticket.last_activity_at)}`} />
              <Info label="SLA target demo" value={formatDate(ticket.sla_due_at)} />
            </div>
          </section>

          <section className="content-card">
            <div className="card-title"><div><span className="card-kicker">PIANIFICAZIONE L2</span><h2>Prossima azione</h2></div></div>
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

          {canVerify && (
            <section className="content-card verification-card">
              <div className="card-title"><div><span className="card-kicker">CONTROLLO OBBLIGATORIO L2</span><h2>Registra verifica</h2></div></div>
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
            <div className="card-title"><div><span className="card-kicker">TIMELINE APPEND-ONLY</span><h2>Tracciabilità</h2></div><span className="small-id">{ticket.events.length} eventi</span></div>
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
            <div className="card-title"><div><span className="card-kicker">ESITI L2</span><h2>Verifiche registrate</h2></div><span className="queue-total">{ticket.verifications.length}</span></div>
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

import { useMemo, useState } from "react";
import type { Ticket } from "@nova/shared";
import {
  buildConsultationDashboardData,
  filterConsultationTickets,
  type ConsultationCount,
} from "./consultationDashboardData";

const priorityColors = ["#c52f28", "#f0ac16", "#16804a", "#2872a3", "#7764ad"];

function getPriorityGradient(items: ConsultationCount[]): string {
  const total = items.reduce((sum, item) => sum + item.count, 0);
  if (!total) return "conic-gradient(#e7ecf3 0deg 360deg)";
  let start = 0;
  const stops = items.map((item, index) => {
    const end = start + (item.count / total) * 360;
    const segment = `${priorityColors[index % priorityColors.length]} ${start}deg ${end}deg`;
    start = end;
    return segment;
  });
  return `conic-gradient(${stops.join(", ")})`;
}

function ChartEmpty({ label }: { label: string }) {
  return <p className="consultation-empty">{label}</p>;
}

function HorizontalBarChart({ items }: { items: ConsultationCount[] }) {
  const max = Math.max(1, ...items.map((item) => item.count));
  if (items.length === 0) return <ChartEmpty label="Nessun dato per i filtri selezionati." />;
  return (
    <div className="consultation-horizontal-bars">
      {items.map((item) => (
        <div className="consultation-horizontal-row" key={item.label}>
          <span title={item.label}>{item.label}</span>
          <div className="consultation-horizontal-track">
            <i style={{ width: `${(item.count / max) * 100}%` }} />
          </div>
          <strong>{item.count}</strong>
        </div>
      ))}
    </div>
  );
}

export function ConsultationDashboard({
  tickets,
  loading,
  error,
  lastUpdatedAt,
  onRefresh,
}: {
  tickets: Ticket[];
  loading: boolean;
  error: string;
  lastUpdatedAt: string | null;
  onRefresh: () => void;
}) {
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]);
  const [openedFrom, setOpenedFrom] = useState("");
  const [openedTo, setOpenedTo] = useState("");
  const assignmentGroups = useMemo(
    () => [...new Set(tickets.map((ticket) => ticket.assignment_group.trim()))]
      .sort((a, b) => a.localeCompare(b, "it")),
    [tickets],
  );
  const filters = useMemo(
    () => ({ assignmentGroups: selectedGroups, openedFrom, openedTo }),
    [openedFrom, openedTo, selectedGroups],
  );
  const filteredTickets = useMemo(() => filterConsultationTickets(tickets, filters), [filters, tickets]);
  const data = useMemo(() => buildConsultationDashboardData(filteredTickets, {
    assignmentGroups: [],
    openedFrom,
    openedTo,
  }), [filteredTickets, openedFrom, openedTo]);
  const priorityGradient = getPriorityGradient(data.priorities);
  const maxTrend = Math.max(1, ...data.dailyTrend.map((point) => point.count));
  const maxStatus = Math.max(1, ...data.statuses.map((item) => item.count));
  const maxHour = Math.max(1, ...data.hours.map((item) => item.count));
  const resetFilters = () => {
    setSelectedGroups([]);
    setOpenedFrom("");
    setOpenedTo("");
  };

  return (
    <section className="consultation-dashboard" aria-labelledby="consultation-title">
      <header className="page-heading">
        <div>
          <div className="eyebrow">CONSULTAZIONE · DATI SERVICENOW</div>
          <h1 id="consultation-title">Dashboard di consultazione</h1>
          <p>Andamento, stati e distribuzione delle segnalazioni importate.</p>
        </div>
        <button className="button button-primary" onClick={onRefresh} disabled={loading} aria-busy={loading}>
          {loading ? "Aggiornamento…" : "Aggiorna dati"}
        </button>
      </header>

      <section className="consultation-filters" aria-label="Filtri della dashboard di consultazione">
        <div className="consultation-filter-heading">
          <div><strong>Gruppo assegnatario</strong><span>Seleziona uno o più gruppi; nessuna selezione include tutti.</span></div>
          <button type="button" className="button button-secondary" onClick={resetFilters}>Azzera filtri</button>
        </div>
        <div className="consultation-group-filters" role="group" aria-label="Gruppi assegnatari">
          {assignmentGroups.map((group) => {
            const selected = selectedGroups.includes(group);
            const count = tickets.filter((ticket) => ticket.assignment_group.trim() === group).length;
            return (
              <button
                type="button"
                key={group || "unassigned"}
                className={`consultation-group-filter${selected ? " selected" : ""}`}
                aria-pressed={selected}
                onClick={() => setSelectedGroups((current) =>
                  selected ? current.filter((value) => value !== group) : [...current, group])}
              >
                {group || "Non assegnato"}<span>{count}</span>
              </button>
            );
          })}
        </div>
        <div className="consultation-date-filters">
          <span className="consultation-date-title">Aperto</span>
          <label>Dal<input type="date" value={openedFrom} onChange={(event) => setOpenedFrom(event.target.value)} /></label>
          <label>Al<input type="date" value={openedTo} onChange={(event) => setOpenedTo(event.target.value)} /></label>
          {openedFrom && openedTo && openedFrom > openedTo && (
            <span className="consultation-date-error" role="alert">La data iniziale deve precedere quella finale.</span>
          )}
        </div>
      </section>

      {error && <div className="queue-state queue-state-error" role="alert">{error}</div>}
      {loading && <p className="consultation-loading" role="status">Aggiornamento della dashboard…</p>}
      <div className="consultation-updated">
        {lastUpdatedAt ? `Dati aggiornati: ${new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(new Date(lastUpdatedAt))}` : "Dati non ancora aggiornati"}
        <span>{data.total} segnalazioni nei filtri selezionati</span>
      </div>

      <div className="consultation-kpis">
        <article className="consultation-kpi">
          <span>Totale Segnalazioni</span>
          <strong>{data.total}</strong>
        </article>
        <article className="consultation-kpi consultation-kpi-completed">
          <span>Segnalazioni completate</span>
          <strong>{data.completed}</strong>
        </article>
      </div>

      <section className="consultation-chart-grid" aria-label="Grafici delle segnalazioni">
        <article className="consultation-chart consultation-chart-wide">
          <header><h2>Trend segnalazioni</h2><span>Per data di apertura</span></header>
          {data.dailyTrend.length === 0 ? <ChartEmpty label="Nessuna data disponibile per il trend." /> : (
            <div className="consultation-trend-scroll">
              <div className="consultation-trend-bars" style={{ gridTemplateColumns: `repeat(${data.dailyTrend.length}, minmax(32px, 1fr))` }}>
                {data.dailyTrend.map((point) => (
                  <div className="consultation-trend-column" key={point.date} title={`${point.label}: ${point.count}`}>
                    <span>{point.count || ""}</span>
                    <div className="consultation-trend-track">
                      <i style={{ height: `${point.count ? Math.max(4, (point.count / maxTrend) * 100) : 0}%` }} />
                    </div>
                    <small>{point.label}</small>
                  </div>
                ))}
              </div>
            </div>
          )}
        </article>

        <article className="consultation-chart">
          <header><h2>Segnalazioni per priorità</h2><span>Distribuzione del totale</span></header>
          {data.total === 0 ? <ChartEmpty label="Nessun dato per i filtri selezionati." /> : (
            <div className="consultation-priority-layout">
              <div className="consultation-priority-donut" role="img" aria-label={`Priorità su ${data.total} segnalazioni`} style={{ background: priorityGradient }}>
                <div><strong>{data.total}</strong><span>totali</span></div>
              </div>
              <ul className="consultation-priority-legend">
                {data.priorities.map((item, index) => (
                  <li key={item.label}>
                    <i style={{ backgroundColor: priorityColors[index % priorityColors.length] }} />
                    <span>{item.label}</span><strong>{item.count}</strong>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </article>

        <article className="consultation-chart">
          <header><h2>Segnalazioni per stato</h2><span>Stati ServiceNow</span></header>
          {data.statuses.length === 0 ? <ChartEmpty label="Nessun dato per i filtri selezionati." /> : (
            <div className="consultation-status-bars">
              {data.statuses.map((item) => (
                <div className="consultation-status-column" key={item.label} title={`${item.label}: ${item.count}`}>
                  <strong>{item.count}</strong>
                  <div className="consultation-status-track"><i style={{ height: `${(item.count / maxStatus) * 100}%` }} /></div>
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
          )}
        </article>

        <article className="consultation-chart consultation-chart-wide">
          <header><h2>Segnalazioni per fascia oraria</h2><span>Ora di apertura</span></header>
          <div className="consultation-hour-scroll">
            <div className="consultation-hour-bars">
              {data.hours.map((item) => (
                <div className="consultation-hour-column" key={item.label} title={`${item.label}:00 · ${item.count}`}>
                  <strong>{item.count || ""}</strong>
                  <div className="consultation-hour-track"><i style={{ height: `${item.count ? Math.max(4, (item.count / maxHour) * 100) : 0}%` }} /></div>
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
          </div>
        </article>

        <article className="consultation-chart consultation-chart-wide">
          <header><h2>Segnalazioni per gruppo di lavorazione</h2><span>Gruppo assegnatario</span></header>
          <HorizontalBarChart items={data.assignmentGroups} />
        </article>
      </section>
    </section>
  );
}

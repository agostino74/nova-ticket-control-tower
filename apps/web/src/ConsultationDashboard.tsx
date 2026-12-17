import { useMemo, useState } from "react";
import type { Ticket } from "@nova/shared";
import {
  buildConsultationDashboardData,
  filterConsultationTickets,
  type ConsultationCount,
} from "./consultationDashboardData";

const priorityColors = ["#b42334", "#bc6909", "#18764a", "#5145c4", "#7764ad"];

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
  const assignmentGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ticket of tickets) {
      const group = ticket.assignment_group.trim();
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    return [...counts].sort(([a], [b]) => a.localeCompare(b, "it"));
  }, [tickets]);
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
    <section className="workboard consultation-dashboard" aria-labelledby="consultation-title">
      <header className="consultation-heading">
        <h1 id="consultation-title">Dashboard di consultazione</h1>
        <div className="consultation-header-actions">
          <span>
            {lastUpdatedAt ? `Dati aggiornati: ${new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(new Date(lastUpdatedAt))}`
              : "Dati non ancora aggiornati"}
          </span>
          <button type="button" className="workboard-filters-toggle" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            {loading ? "Aggiornamento…" : "Aggiorna dati"}
          </button>
        </div>
      </header>

      <div className="workboard-metrics consultation-kpis" aria-label="Riepilogo segnalazioni">
        <article className="workboard-metric consultation-kpi" data-color="blue">
          <strong>{data.total}</strong>
          <span>Totale Segnalazioni</span>
        </article>
        <article className="workboard-metric consultation-kpi" data-color="green">
          <strong>{data.completed}</strong>
          <span>Segnalazioni completate</span>
        </article>
      </div>

      <section className="workboard-panel consultation-filters" aria-labelledby="consultation-filters-title">
        <div className="workboard-panel-heading">
          <h2 id="consultation-filters-title">Filtri</h2>
          <button type="button" className="workboard-filters-toggle" onClick={resetFilters}>Azzera filtri</button>
        </div>
        <div className="workboard-filter-row consultation-group-filters" role="group" aria-label="Gruppi assegnatari">
          <span>Gruppo assegnatario</span>
          <button type="button" className="dashboard-value-badge" aria-pressed={!selectedGroups.length}
            onClick={() => setSelectedGroups([])}>Tutti</button>
          {assignmentGroups.map(([group, count]) => {
            const selected = selectedGroups.includes(group);
            return (
              <button
                type="button"
                key={group || "unassigned"}
                className="dashboard-value-badge"
                aria-pressed={selected}
                onClick={() => setSelectedGroups((current) =>
                  selected ? current.filter((value) => value !== group) : [...current, group])}
              >
                {group || "Non assegnato"} · {count}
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

      <section className="consultation-chart-grid" aria-label="Grafici delle segnalazioni">
        <article className="workboard-panel consultation-chart consultation-chart-wide">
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

        <article className="workboard-panel consultation-chart">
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

        <article className="workboard-panel consultation-chart">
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

        <article className="workboard-panel consultation-chart consultation-chart-wide">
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

        <article className="workboard-panel consultation-chart consultation-chart-wide">
          <header><h2>Segnalazioni per gruppo di lavorazione</h2><span>Gruppo assegnatario</span></header>
          <HorizontalBarChart items={data.assignmentGroups} />
        </article>
      </section>
    </section>
  );
}

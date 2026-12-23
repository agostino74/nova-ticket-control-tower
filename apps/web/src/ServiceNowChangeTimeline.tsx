import { useMemo, useState } from "react";
import type { ServiceNowImportBatch, ServiceNowImportHistoryResponse, ServiceNowSnapshotChange } from "@nova/shared";

interface ServiceNowChangeTimelineProps {
  history: ServiceNowImportHistoryResponse | null;
  loading: boolean;
  error: string;
  onLoadMore: () => void;
}

interface TicketChangeGroup {
  sysId: string;
  number: string;
  changeType: ServiceNowSnapshotChange["change_type"];
  changes: ServiceNowSnapshotChange[];
}

export const serviceNowFieldLabels: Record<string, string> = {
  number: "Numero",
  title: "Descrizione breve",
  description: "Descrizione",
  opened_at: "Data apertura",
  servicenow_updated_at: "Ultimo aggiornamento ServiceNow",
  priority: "Priorità",
  state: "Stato ServiceNow",
  requester: "Requester",
  assignment_group: "Gruppo assegnatario",
  internal_group: "Gruppo interno",
  distributor: "Distributore",
  assigned_to: "Assegnatario",
  contracts_ci: "Contratti CI",
  tag: "TAG",
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function dateBoundary(value: string, endOfDay: boolean): number | null {
  if (!value) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return Number.NaN;
  if (endOfDay) date.setDate(date.getDate() + 1);
  return date.getTime();
}

function groupChanges(changes: ServiceNowSnapshotChange[]): TicketChangeGroup[] {
  const groups = new Map<string, TicketChangeGroup>();
  for (const change of changes) {
    const key = `${change.sys_id}:${change.change_type}`;
    const group = groups.get(key) ?? {
      sysId: change.sys_id,
      number: change.number,
      changeType: change.change_type,
      changes: [],
    };
    group.changes.push(change);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function filterBatch(
  batch: ServiceNowImportBatch,
  search: string,
  type: string,
  from: number | null,
  before: number | null,
): ServiceNowSnapshotChange[] | null {
  const importedAt = Date.parse(batch.imported_at);
  if (Number.isNaN(importedAt) || Number.isNaN(from) || Number.isNaN(before)) return null;
  if (from !== null && importedAt < from) return null;
  if (before !== null && importedAt >= before) return null;
  const terms = search.trim().toLocaleLowerCase("it").split(/\s+/).filter(Boolean);
  const hasSearch = terms.length > 0;
  const changes = batch.changes.filter((change) => {
    if (type === "returning" && !(change.change_type === "created" && change.seen_in_earlier_import === true)) return false;
    if (type === "new" && !(change.change_type === "created" && change.seen_in_earlier_import === false)) return false;
    if (type === "updated" && change.change_type !== "updated") return false;
    const searchable = [
      change.number,
      change.sys_id,
      change.field_name ? serviceNowFieldLabels[change.field_name] ?? change.field_name : "",
      change.old_value ?? "",
      change.new_value ?? "",
    ].join(" ").toLocaleLowerCase("it");
    return terms.every((term) => searchable.includes(term));
  });
  if ((hasSearch || type) && changes.length === 0) return null;
  return changes;
}

function displayValue(value: string | null): string {
  return value?.trim() ? value : "—";
}

export function ServiceNowChangeTimeline({
  history,
  loading,
  error,
  onLoadMore,
}: ServiceNowChangeTimelineProps) {
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const from = dateBoundary(fromDate, false);
  const before = dateBoundary(toDate, true);
  const batches = useMemo(() => (history?.imports ?? [])
    .map((batch) => ({ batch, changes: filterBatch(batch, search, type, from, before) }))
    .filter((entry): entry is { batch: ServiceNowImportBatch; changes: ServiceNowSnapshotChange[] } =>
      entry.changes !== null), [history, search, type, from, before]);
  const loadedImports = history?.imports ?? [];
  const returningCount = (batch: ServiceNowImportBatch) => batch.changes.filter(
    (change) => change.change_type === "created" && change.seen_in_earlier_import === true,
  ).length;
  const newCount = (batch: ServiceNowImportBatch) => batch.changes.filter(
    (change) => change.change_type === "created" && change.seen_in_earlier_import === false,
  ).length;
  const newTickets = loadedImports.reduce((total, batch) => total + newCount(batch), 0);
  const returningTickets = loadedImports.reduce((total, batch) => total + returningCount(batch), 0);
  const changedTickets = loadedImports.reduce((total, batch) => total + batch.changed_count, 0);

  return (
    <section className="workboard-panel import-history-section">
      <div className="section-heading">
        <div>
          <h2>Timeline modifiche</h2>
          <span className="section-subtitle">
            I totali sommano i risultati delle importazioni caricate. Lo stesso ticket può essere contato in più importazioni.
          </span>
        </div>
      </div>

      <div className="import-history-summary">
        <article><span>Importazioni caricate sul totale</span><strong>{loadedImports.length} / {history?.total ?? "—"}</strong></article>
        <article><span>Ticket al primo import</span><strong>{newTickets}</strong></article>
        <article><span>Ticket già noti, ricomparsi</span><strong>{returningTickets}</strong></article>
        <article><span>Ticket con variazioni, sommati per importazione</span><strong>{changedTickets}</strong></article>
      </div>

      <div className="import-history-filters">
        <label>
          Cerca ticket o valore
          <input value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder="Numero, campo, valore…" />
        </label>
        <label>
          Tipo variazione
          <select value={type} onChange={(event) => setType(event.currentTarget.value)}>
            <option value="">Tutte</option>
            <option value="new">Al primo import</option>
            <option value="returning">Già noti, ricomparsi</option>
            <option value="updated">Ticket con variazioni</option>
          </select>
        </label>
        <label>
          Dal
          <input type="date" value={fromDate} onChange={(event) => setFromDate(event.currentTarget.value)} />
        </label>
        <label>
          Al
          <input type="date" value={toDate} onChange={(event) => setToDate(event.currentTarget.value)} />
        </label>
      </div>

      {error && <div className="message error-message" role="alert">{error}</div>}
      {loading && !history && <div className="queue-state">Caricamento della timeline…</div>}
      {!loading && history?.total === 0 && (
        <div className="queue-state">La cronologia inizierà con la prossima importazione riuscita.</div>
      )}
      {history && history.total > 0 && batches.length === 0 && (
        <div className="queue-state">Nessuna variazione corrisponde ai filtri selezionati.</div>
      )}

      <div className="import-history-list">
        {batches.map(({ batch, changes }) => (
          <article className="import-history-batch" key={batch.id}>
            <header className="import-history-batch-heading">
              <div>
                <strong>{batch.source === "xlsx" ? "Importazione XLSX" : "Aggiornamento da ServiceNow"}</strong>
                <time dateTime={batch.imported_at}>{formatDate(batch.imported_at)}</time>
              </div>
              <div className="import-history-badges">
                <span>{batch.record_count} ticket acquisiti</span>
                <span className="change-badge change-badge-created">{newCount(batch)} al primo import</span>
                <span className="change-badge change-badge-updated">{returningCount(batch)} già noti, assenti dall’import precedente</span>
                <span className="change-badge change-badge-updated">{batch.changed_count} con variazioni rispetto alla precedente</span>
              </div>
            </header>
            {changes.length === 0 ? (
              <p className="import-history-empty">Nessuna modifica rilevata rispetto all’importazione precedente.</p>
            ) : (
              <div className="import-history-tickets">
                {groupChanges(changes).map((group) => (
                  <details className="import-history-ticket" key={`${batch.id}-${group.sysId}-${group.changeType}`}>
                    <summary>
                      <strong>{group.number}</strong>
                      <span className={`change-badge change-badge-${group.changeType}`}>
                        {group.changeType === "created"
                          ? group.changes[0].seen_in_earlier_import ? "Già noto, ricomparso" : "Primo import"
                          : `${group.changes.length} campi modificati`}
                      </span>
                    </summary>
                    {group.changeType === "created" ? (
                      <p className="import-history-created">{group.changes[0].seen_in_earlier_import
                        ? "Ticket già acquisito in passato e assente dall’importazione precedente."
                        : "Prima presenza del ticket nella cronologia delle importazioni."}</p>
                    ) : (
                      <ul>
                        {group.changes.map((change) => (
                          <li key={change.id}>
                            <strong>{serviceNowFieldLabels[change.field_name ?? ""] ?? change.field_name}</strong>
                            <span className="change-value">{displayValue(change.old_value)}</span>
                            <span className="change-arrow" aria-hidden="true">→</span>
                            <span className="change-value change-value-current">{displayValue(change.new_value)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                ))}
              </div>
            )}
          </article>
        ))}
      </div>

      {history && history.imports.length < history.total && (
        <div className="import-history-more">
          <button className="button button-secondary" onClick={onLoadMore} disabled={loading}>
            {loading ? "Caricamento…" : "Carica importazioni precedenti"}
          </button>
        </div>
      )}
    </section>
  );
}

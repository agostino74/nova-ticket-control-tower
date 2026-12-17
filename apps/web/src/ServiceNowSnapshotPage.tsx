import type { ServiceNowImportHistoryResponse, ServiceNowSnapshotResponse } from "@nova/shared";
import { ServiceNowChangeTimeline } from "./ServiceNowChangeTimeline";
import { ServiceNowJournal } from "./ServiceNowJournal";

interface ServiceNowSnapshotPageProps {
  snapshot: ServiceNowSnapshotResponse | null;
  history: ServiceNowImportHistoryResponse | null;
  loading: boolean;
  historyLoading: boolean;
  error: string;
  notice: string;
  historyError: string;
  onImport: () => void;
  onImportLatestDownload: () => void;
  onImportFile: (file: File) => void;
  onLoadMoreHistory: () => void;
}

function formatDate(value: string | null): string {
  if (!value) return "Nessuno snapshot importato";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("it-IT", { dateStyle: "short", timeStyle: "short" }).format(date);
}

export function ServiceNowSnapshotPage({
  snapshot,
  history,
  loading,
  historyLoading,
  error,
  notice,
  historyError,
  onImport,
  onImportLatestDownload,
  onImportFile,
  onLoadMoreHistory,
}: ServiceNowSnapshotPageProps) {
  return (
    <section className="workboard servicenow-import-page" aria-labelledby="servicenow-import-title">
      <h1 id="servicenow-import-title">Importazioni ServiceNow</h1>
      <section className="workboard-panel import-controls" aria-labelledby="import-controls-title">
        <div className="workboard-panel-heading">
          <h2 id="import-controls-title">Aggiornamento dati</h2>
          <div className="import-status">
            <span>Ultima importazione riuscita</span>
            <strong>{formatDate(snapshot?.imported_at ?? null)}</strong>
          </div>
        </div>
        <div className="snapshot-actions">
          <button className="workboard-primary" type="button" onClick={onImportLatestDownload} disabled={loading}>
            {loading ? "Verifica file in Download…" : "Aggiorna da file XLSX"}
          </button>
          <label className="workboard-filters-toggle snapshot-upload">
            Importa altro file XLSX…
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              aria-label="Seleziona file XLSX esportato da ServiceNow"
              disabled={loading}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) onImportFile(file);
                event.currentTarget.value = "";
              }}
            />
          </label>
          <button className="workboard-filters-toggle" type="button" onClick={onImport} disabled={loading}>
            {loading ? "Importazione…" : "Aggiorna da ServiceNow"}
          </button>
        </div>
        <p className="import-source-note">
          L’import XLSX aggiorna la coda operativa e sostituisce i ticket demo visibili. L’aggiornamento tramite API
          aggiorna i dati acquisiti in questa pagina. Nessun dato viene scritto su ServiceNow.
        </p>
        {error && <div className="import-feedback message error-message" role="alert">{error}</div>}
        {notice && <div className="import-feedback message success-message" role="status">{notice}</div>}
      </section>
      <ServiceNowChangeTimeline
        history={history}
        loading={historyLoading}
        error={historyError}
        onLoadMore={onLoadMoreHistory}
      />

      <details className="workboard-panel import-snapshot">
        <summary className="workboard-panel-heading">
          <span className="import-snapshot-title">Dati acquisiti</span>
          <span className="workboard-result-count">{snapshot ? `${snapshot.record_count} richieste` : "—"}</span>
        </summary>
        {loading && !snapshot ? (
          <div className="queue-state">Caricamento dello snapshot…</div>
        ) : (
          <div className="table-scroll" tabIndex={0} role="region" aria-label="Snapshot ServiceNow">
            <table className="servicenow-snapshot-table">
              <thead>
                <tr>
                  <th>Numero</th>
                  <th>Descrizione breve</th>
                  <th>Priorità</th>
                  <th>Urgenza</th>
                  <th>Stato ServiceNow</th>
                  <th>Requester</th>
                  <th>Gruppo assegnatario</th>
                  <th>Gruppo interno</th>
                  <th>Distributore</th>
                  <th>Assegnatario</th>
                  <th>Aperto</th>
                  <th>Aggiornato</th>
                  <th>Descrizione</th>
                  <th>Contratti CI</th>
                  <th>Commenti e note di lavoro</th>
                </tr>
              </thead>
              <tbody>
                {snapshot?.records.map((record) => (
                  <tr key={record.sys_id}>
                    <td>{record.number}</td>
                    <td>{record.title}</td>
                    <td>{record.priority || "—"}</td>
                    <td>{record.urgency || "—"}</td>
                    <td>{record.state || "—"}</td>
                    <td>{record.requester || "—"}</td>
                    <td>{record.assignment_group || "—"}</td>
                    <td>{record.internal_group || "—"}</td>
                    <td>{record.distributor || "—"}</td>
                    <td>{record.assigned_to || "—"}</td>
                    <td>{record.opened_at || "—"}</td>
                    <td>{record.servicenow_updated_at || "—"}</td>
                    <td>
                      {record.description
                        ? <details><summary>Visualizza</summary><div className="snapshot-description">{record.description}</div></details>
                        : "—"}
                    </td>
                    <td>{record.contracts_ci || "—"}</td>
                    <td>{record.servicenow_journal ? <ServiceNowJournal value={record.servicenow_journal} label="Apri timeline" /> : "—"}</td>
                  </tr>
                ))}
                {snapshot?.records.length === 0 && (
                  <tr><td className="table-empty" colSpan={15}>Nessun record nello snapshot. Importare un file XLSX o aggiornare da ServiceNow.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </details>
    </section>
  );
}

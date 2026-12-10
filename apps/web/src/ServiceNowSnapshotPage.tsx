import type { ServiceNowImportHistoryResponse, ServiceNowSnapshotResponse } from "@nova/shared";
import { ServiceNowChangeTimeline } from "./ServiceNowChangeTimeline";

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
    <section>
      <header className="page-heading">
        <div>
          <div className="eyebrow">DATI SERVICENOW · SOLA LETTURA</div>
          <h1>Coda ServiceNow</h1>
          <p>L’import XLSX aggiorna la coda operativa della Control Tower e conserva separato lo stato ServiceNow dal workflow L2.</p>
        </div>
        <div className="snapshot-actions">
          <button className="button button-primary" onClick={onImportLatestDownload} disabled={loading}>
            {loading ? "Verifica file in Download…" : "Aggiorna da file XLSX"}
          </button>
          <label className="button button-secondary snapshot-upload">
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
          <button className="button button-secondary" onClick={onImport} disabled={loading}>
            {loading ? "Importazione…" : "Aggiorna da ServiceNow"}
          </button>
        </div>
      </header>

      <p className="snapshot-notice">
        L’import XLSX sostituisce i ticket demo visibili con quelli del file. Il gruppo assegnatario identifica la coda L1/L2,
        il gruppo interno il sottogruppo L3; i nuovi ticket partono da “Da prendere in carico”. Nessun dato viene scritto su ServiceNow.
      </p>
      {error && <div className="message error-message" role="alert">{error}</div>}
      {notice && <div className="message success-message" role="status">{notice}</div>}

      <div className="section-heading">
        <div>
          <h2>Richieste acquisite: {snapshot?.record_count ?? "—"}</h2>
          <span className="section-subtitle">Ultimo snapshot riuscito: {formatDate(snapshot?.imported_at ?? null)}</span>
        </div>
      </div>

      {loading && !snapshot ? (
        <div className="queue-state">Caricamento dello snapshot…</div>
      ) : (
        <div className="table-card table-scroll">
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
                <th>Descrizione</th>
                <th>Contratti CI</th>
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
                  <td>
                    {record.description
                      ? <details><summary>Visualizza</summary><div className="snapshot-description">{record.description}</div></details>
                      : "—"}
                  </td>
                  <td>{record.contracts_ci || "—"}</td>
                </tr>
              ))}
              {snapshot?.records.length === 0 && (
                <tr><td className="table-empty" colSpan={13}>Nessun record nello snapshot. Importare un file XLSX o aggiornare da ServiceNow.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <ServiceNowChangeTimeline
        history={history}
        loading={historyLoading}
        error={historyError}
        onLoadMore={onLoadMoreHistory}
      />
    </section>
  );
}

import type Database from "better-sqlite3";
import { getSlaDueAt } from "../config/sla";

function ago(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function future(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

const samples = [
  ["INC1004821", "Errore nel calcolo del contributo", "Il totale del contributo non coincide con il dettaglio pratica dopo la variazione anagrafica.", "Milano", "Contributi", "Ricalcolo pratica", "M. Bianchi", "10", "Funzionale", "Sede", "2 - High", "2 - High", "S2", "L. Rinaldi", null, null, null, null, "Verificare log applicativi e riprodurre su ambiente di test", "L. Rinaldi", 3, "l2_analysis", 6, "In Progress"],
  ["INC1004822", "Accesso operatore non disponibile", "L'operatore riceve un errore di autorizzazione all'apertura della console.", "Roma", "Anagrafica", "Gestione utenze", "A. Conti", "3", "Accesso", "Produzione", "1 - Critical", "1 - Critical", "S1", "G. Ferri", null, null, null, null, "Contattare il segnalante per verificare il profilo assegnato", "G. Ferri", 1, "new", 1, "New"],
  ["INC1004798", "Esportazione report incompleta", "Il report mensile manca delle pratiche aggiornate nell'ultima giornata.", "Torino", "Reporting", "Export mensile", "P. Neri", "5", "Report", "Produzione", "3 - Moderate", "3 - Moderate", "S3", "L. Rinaldi", null, null, null, null, null, null, -30, "escalated_l3", 31, "In Progress"],
  ["INC1004760", "Timeout durante la protocollazione", "La protocollazione va in timeout per pratiche con allegati multipli.", "Bologna", "Protocollo", "Invio pratica", "S. Greco", "2", "Prestazioni", "Produzione", "2 - High", "2 - High", "S2", "M. Sala", "NOVA L3 - Protocollo", ago(20), "NOVA-1842", "HF-2026.11.2", "Attendere conferma della finestra di rilascio L3", "M. Sala", 2, "awaiting_release", 28, "In Progress"],
  ["INC1004742", "Stato pratica non aggiornato", "La dashboard mostra lo stato precedente dopo la presa in carico.", "Napoli", "Workflow", "Avanzamento pratica", "E. Romano", "4", "Funzionale", "Collaudo", "3 - Moderate", "3 - Moderate", "S3", "G. Ferri", "NOVA L3 - Workflow", ago(3), "NOVA-1790", "R2026.11", "Eseguire retest del flusso di presa in carico", "G. Ferri", 0.5, "awaiting_l2_verification", 4, "Resolved"],
  ["INC1004720", "Duplicazione notifiche email", "Invio di due notifiche per la stessa transizione di stato.", "Milano", "Notifiche", "Email automatiche", "F. Moretti", "3", "Notifiche", "Produzione", "3 - Moderate", "4 - Low", "S3", "M. Sala", null, null, null, null, "Richiedere un esempio con timestamp al segnalante", "M. Sala", 24, "waiting_user", 40, "On Hold"],
  ["INC1004690", "Errore validazione codice fiscale", "Il controllo segnala come non valido un codice fiscale corretto.", "Firenze", "Anagrafica", "Validazione dati", "C. Galli", "4", "Dati", "Collaudo", "2 - High", "2 - High", "S2", "L. Rinaldi", null, null, null, null, "Riprodurre con i dati anonimizzati ricevuti da L1", "L. Rinaldi", 5, "waiting_l1", 12, "On Hold"],
  ["INC1004655", "Report con intestazione errata", "Il report PDF usa la ragione sociale precedente alla fusione.", "Genova", "Reporting", "Stampa report", "D. Costa", "8", "Report", "Collaudo", "4 - Low", "4 - Low", "S4", "G. Ferri", null, null, null, null, "Validare il report campione con l'utente", "G. Ferri", 7, "preliminary_check", 5, "New"],
  ["INC1004612", "Rilascio fix ricerca pratica", "La ricerca per protocollo è stata corretta; verificare i casi limite concordati.", "Roma", "Ricerca", "Ricerca pratica", "V. Riva", "8", "Funzionale", "Collaudo", "2 - High", "3 - Moderate", "S2", "M. Sala", "NOVA L3 - Ricerca", ago(6), "NOVA-1704", "R2026.11", "Eseguire i tre casi di test e registrare evidenze", "M. Sala", 0, "retest_planned", 7, "Resolved"],
  ["INC1004588", "Esito bonifico non acquisito", "L'esito positivo del flusso bancario non viene riportato sulla pratica.", "Bari", "Pagamenti", "Riconciliazione", "R. De Luca", "10", "Integrazione", "Produzione", "1 - Critical", "2 - High", "S1", "L. Rinaldi", "NOVA L3 - Pagamenti", ago(2), "NOVA-1638", "HF-2026.11.1", "Verificare la correzione L3 con una pratica campione", "L. Rinaldi", 4, "verification_ko", 8, "Resolved"],
  ["INC1004520", "Campo sede non obbligatorio", "La sede è stata resa obbligatoria e verificata dal team L2.", "Torino", "Anagrafica", "Dati pratica", "P. Neri", "90", "Funzionale", "Collaudo", "4 - Low", "4 - Low", "S4", "G. Ferri", null, null, null, null, "Completare chiusura con esito verifica registrato", "G. Ferri", 72, "verification_ok", 80, "Resolved"],
  ["INC1004495", "Miglioria ordinamento pratiche", "L'ordinamento per data di aggiornamento rispetta ora il criterio richiesto.", "Milano", "Workflow", "Lista pratiche", "M. Bianchi", "5", "Miglioria", "Produzione", "4 - Low", "4 - Low", "S4", "M. Sala", null, null, null, null, null, null, 200, "closed", 240, "Closed"],
  ["INC1004880", "Allegato non visibile in dettaglio", "L'allegato caricato dalla sede non compare nel dettaglio della pratica.", "Palermo", "Documentale", "Gestione allegati", "A. Conti", "3", "Documentale", "Produzione", "2 - High", "2 - High", "S2", "L. Rinaldi", null, null, null, null, "Analizzare il comportamento con un allegato di test", "L. Rinaldi", 2, "l2_analysis", 2, "In Progress"],
  ["INC1004864", "Dashboard con conteggio errato", "Il conteggio delle pratiche in lavorazione non include lo stato sospeso.", "Bologna", "Reporting", "Dashboard operativa", "S. Greco", "4", "Report", "Collaudo", "3 - Moderate", "3 - Moderate", "S3", "G. Ferri", "NOVA L3 - Reporting", ago(1), "NOVA-1921", "R2026.12", "Confermare con L3 la data di disponibilità del fix", "G. Ferri", 6, "escalated_l3", 2, "In Progress"],
  ["INC1004836", "Workflow bloccato su validazione", "Il workflow non procede dopo la correzione dei dati obbligatori.", "Napoli", "Workflow", "Validazione pratica", "E. Romano", "3", "Funzionale", "Produzione", "2 - High", "2 - High", "S2", "M. Sala", null, null, null, null, "Concordare la ripetizione del test con l'utente", "M. Sala", 3, "awaiting_l2_verification", 3, "Resolved"],
] as const;

export function seedDatabase(db: Database.Database): void {
  const updateDemoServiceNowStatus = db.prepare(`
    UPDATE tickets SET servicenow_status = ?
    WHERE sys_id LIKE 'NOVA-DEMO-%' AND number = ? AND servicenow_status = 'Not imported'
  `);
  for (const sample of samples) updateDemoServiceNowStatus.run(sample[23], sample[0]);

  const count = (db.prepare("SELECT COUNT(*) AS count FROM tickets").get() as { count: number }).count;
  if (count > 0) return;

  const insertTicket = db.prepare(`
    INSERT INTO tickets (
      sys_id, number, title, description, site, nova_module, function_name, reporter,
      opened_at, category, subcategory, environment, impact, urgency, priority, severity,
      l2_assignee, l3_group, escalated_at, ado_id, release, next_action, next_action_owner,
      next_check_at, sla_due_at, servicenow_status, l2_monitoring_status, status_since,
      last_activity_at, created_at, updated_at
    ) VALUES (
      @sys_id, @number, @title, @description, @site, @nova_module, @function_name, @reporter,
      @opened_at, @category, @subcategory, @environment, @impact, @urgency, @priority, @severity,
      @l2_assignee, @l3_group, @escalated_at, @ado_id, @release, @next_action, @next_action_owner,
      @next_check_at, @sla_due_at, @servicenow_status, @l2_monitoring_status, @status_since,
      @last_activity_at, @created_at, @updated_at
    )
  `);
  const insertEvent = db.prepare(`
    INSERT INTO ticket_events (ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at)
    VALUES (?, 'created', NULL, ?, ?, 'Sistema demo', ?)
  `);
  const createSamples = db.transaction(() => {
    for (const [index, sample] of samples.entries()) {
      const [
        number, title, description, site, nova_module, function_name, reporter, openedHours,
        category, environment, priority, urgency, severity, l2_assignee, l3_group, escalated_at,
        ado_id, release, next_action, next_action_owner, nextCheckHours, l2MonitoringStatus, statusHours,
        servicenowStatus,
      ] = sample;
      const opened_at = ago(Number(openedHours));
      const status_since = ago(Number(statusHours));
      const created_at = new Date().toISOString();
      const result = insertTicket.run({
        sys_id: `NOVA-DEMO-${index + 1}`,
        number,
        title,
        description,
        site,
        nova_module,
        function_name,
        reporter,
        opened_at,
        category,
        subcategory: function_name,
        environment,
        impact: severity === "S1" ? "Alto" : severity === "S2" ? "Medio" : "Basso",
        urgency,
        priority,
        severity,
        l2_assignee,
        l3_group,
        escalated_at,
        ado_id,
        release,
        next_action,
        next_action_owner,
        next_check_at: nextCheckHours === null ? null : future(Number(nextCheckHours)),
        sla_due_at: getSlaDueAt(opened_at, priority),
        servicenow_status: servicenowStatus,
        l2_monitoring_status: l2MonitoringStatus,
        status_since,
        last_activity_at: status_since,
        created_at,
        updated_at: status_since,
      });
      insertEvent.run(result.lastInsertRowid, l2MonitoringStatus, `Ticket demo con stato L2 ${l2MonitoringStatus} e stato ServiceNow ${servicenowStatus}`, status_since);
    }
  });
  createSamples();
}

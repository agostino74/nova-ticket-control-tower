import type Database from "better-sqlite3";
import { getSlaDueAt } from "../config/sla";

function ago(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function future(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

const samples = [
  ["INC1004821", "Errore nel calcolo del contributo", "Il totale del contributo non coincide con il dettaglio pratica dopo la variazione anagrafica.", "Milano", "Contributi", "Ricalcolo pratica", "M. Bianchi", "10", "Funzionale", "Sede", "2 - High", "2 - High", "S2", "Agostino Di Meglio", null, null, null, null, "Verificare log applicativi e riprodurre su ambiente di test", "Agostino Di Meglio", 3, "l2_analysis", 6, "In Progress"],
  ["INC1004822", "Accesso operatore non disponibile", "L'operatore riceve un errore di autorizzazione all'apertura della console.", "Roma", "Anagrafica", "Gestione utenze", "A. Conti", "3", "Accesso", "Produzione", "1 - Critical", "1 - Critical", "S1", "G. Ferri", null, null, null, null, "Contattare il segnalante per verificare il profilo assegnato", "G. Ferri", 1, "new", 1, "New"],
  ["INC1004798", "Esportazione report incompleta", "Il report mensile manca delle pratiche aggiornate nell'ultima giornata.", "Torino", "Reporting", "Export mensile", "P. Neri", "5", "Report", "Produzione", "3 - Moderate", "3 - Moderate", "S3", "Agostino Di Meglio", "NOVA L3 - Reporting", ago(31), null, null, "Sollecitare L3 per l'esito della correzione", "Agostino Di Meglio", -30, "escalated_l3", 31, "In Progress"],
  ["INC1004760", "Timeout durante la protocollazione", "La protocollazione va in timeout per pratiche con allegati multipli.", "Bologna", "Protocollo", "Invio pratica", "S. Greco", "2", "Prestazioni", "Produzione", "2 - High", "2 - High", "S2", "M. Sala", "NOVA L3 - Protocollo", ago(20), "NOVA-1842", "HF-2026.11.2", "Attendere conferma della finestra di rilascio L3", null, 2, "awaiting_release", 28, "In Progress"],
  ["INC1004742", "Stato pratica non aggiornato", "La dashboard mostra lo stato precedente dopo la presa in carico.", "Napoli", "Workflow", "Avanzamento pratica", "E. Romano", "4", "Funzionale", "Collaudo", "3 - Moderate", "3 - Moderate", "S3", "G. Ferri", "NOVA L3 - Workflow", ago(3), "NOVA-1790", "R2026.11", "Eseguire retest del flusso di presa in carico", "G. Ferri", 0.5, "awaiting_l2_verification", 4, "Resolved"],
  ["INC1004720", "Duplicazione notifiche email", "Invio di due notifiche per la stessa transizione di stato.", "Milano", "Notifiche", "Email automatiche", "F. Moretti", "3", "Notifiche", "Produzione", "3 - Moderate", "4 - Low", "S3", "M. Sala", null, null, null, null, "Richiedere un esempio con timestamp al segnalante", "M. Sala", 24, "waiting_user", 40, "On Hold"],
  ["INC1004690", "Errore validazione codice fiscale", "Il controllo segnala come non valido un codice fiscale corretto.", "Firenze", "Anagrafica", "Validazione dati", "C. Galli", "4", "Dati", "Collaudo", "2 - High", "2 - High", "S2", "L. Rinaldi", null, null, null, null, "Riprodurre con i dati anonimizzati ricevuti da L1", "L. Rinaldi", 5, "waiting_l1", 12, "On Hold"],
  ["INC1004655", "Report con intestazione errata", "Il report PDF usa la ragione sociale precedente alla fusione.", "Genova", "Reporting", "Stampa report", "D. Costa", "8", "Report", "Collaudo", "4 - Low", "4 - Low", "S4", "G. Ferri", null, null, null, null, "Validare il report campione con l'utente", "G. Ferri", 7, "preliminary_check", 5, "New"],
  ["INC1004612", "Rilascio fix ricerca pratica", "La ricerca per protocollo è stata corretta; verificare i casi limite concordati.", "Roma", "Ricerca", "Ricerca pratica", "V. Riva", "8", "Funzionale", "Collaudo", "2 - High", "3 - Moderate", "S2", "M. Sala", "NOVA L3 - Ricerca", ago(6), "NOVA-1704", "R2026.11", "Eseguire i tre casi di test e registrare evidenze", "M. Sala", 1, "retest_planned", 7, "Resolved"],
  ["INC1004588", "Esito bonifico non acquisito", "L'esito positivo del flusso bancario non viene riportato sulla pratica.", "Bari", "Pagamenti", "Riconciliazione", "R. De Luca", "10", "Integrazione", "Produzione", "1 - Critical", "2 - High", "S1", "L. Rinaldi", "NOVA L3 - Pagamenti", ago(2), "NOVA-1638", "HF-2026.11.1", "Verificare la correzione L3 con una pratica campione", "L. Rinaldi", 4, "verification_ko", 8, "Resolved"],
  ["INC1004520", "Campo sede non obbligatorio", "La sede è stata resa obbligatoria e verificata dal team L2.", "Torino", "Anagrafica", "Dati pratica", "P. Neri", "90", "Funzionale", "Collaudo", "4 - Low", "4 - Low", "S4", "G. Ferri", null, null, null, null, "Completare chiusura con esito verifica registrato", "G. Ferri", 72, "verification_ok", 80, "Resolved"],
  ["INC1004495", "Miglioria ordinamento pratiche", "L'ordinamento per data di aggiornamento rispetta ora il criterio richiesto.", "Milano", "Workflow", "Lista pratiche", "M. Bianchi", "5", "Miglioria", "Produzione", "4 - Low", "4 - Low", "S4", "M. Sala", null, null, null, null, null, null, 200, "closed", 240, "Closed"],
  ["INC1004880", "Allegato non visibile in dettaglio", "L'allegato caricato dalla sede non compare nel dettaglio della pratica.", "Palermo", "Documentale", "Gestione allegati", "A. Conti", "3", "Documentale", "Produzione", "2 - High", "2 - High", "S2", "L. Rinaldi", null, null, null, null, null, null, null, "l2_analysis", 2, "In Progress"],
  ["INC1004864", "Dashboard con conteggio errato", "Il conteggio delle pratiche in lavorazione non include lo stato sospeso.", "Bologna", "Reporting", "Dashboard operativa", "S. Greco", "20", "Report", "Collaudo", "3 - Moderate", "3 - Moderate", "S3", "Agostino Di Meglio", "NOVA L3 - Reporting", ago(1), "NOVA-1921", "R2026.12", "Confermare con L3 la data di disponibilità del fix", "Agostino Di Meglio", 6, "escalated_l3", 2, "In Progress"],
  ["INC1004836", "Workflow bloccato su validazione", "Il workflow non procede dopo la correzione dei dati obbligatori.", "Napoli", "Workflow", "Validazione pratica", "E. Romano", "3", "Funzionale", "Produzione", "2 - High", "2 - High", "S2", "Agostino Di Meglio", null, null, null, null, "Concordare la ripetizione del test con l'utente", "Agostino Di Meglio", 3, "awaiting_l2_verification", 3, "Resolved"],
] as const;

const demoFixtureVersion = 1;
const closedHistoryFixtureVersion = 2;

function seedClosedHistoryDemos(db: Database.Database): void {
  const version = db.prepare("SELECT version FROM demo_seed_versions WHERE version = ?")
    .get(closedHistoryFixtureVersion);
  if (version) return;

  const fixtures = [
    {
      number: "INC-DEMO-CLOSED-001",
      title: "Liquidazione: timeout dopo invio pratica",
      description: "Il calcolo della liquidazione supera il timeout con pratiche contenenti più allegati.",
      module: "Liquidazione",
      category: "Prestazioni",
      subcategory: "Calcolo liquidazione",
      severity: "S2",
      assignee: "G. Ferri",
      daysAgo: 4,
      l3Group: "NOVA L3 - Liquidazione",
      adoId: "NOVA-2041",
      verifications: [{ outcome: "OK", notes: "Elaborazione completata entro il tempo atteso." }],
    },
    {
      number: "INC-DEMO-CLOSED-002",
      title: "Pagamento: esito non acquisito",
      description: "L'esito positivo del flusso di pagamento non viene riportato sulla pratica.",
      module: "Pagamenti",
      category: "Integrazione",
      subcategory: "Riconciliazione",
      severity: "S1",
      assignee: "M. Sala",
      daysAgo: 18,
      l3Group: "NOVA L3 - Pagamenti",
      adoId: null,
      verifications: [
        { outcome: "KO", notes: "L'esito non viene ancora acquisito." },
        { outcome: "OK", notes: "Esito acquisito correttamente dopo la correzione." },
      ],
    },
    {
      number: "INC-DEMO-CLOSED-003",
      title: "Liquidazione: importo non aggiornato dopo rettifica",
      description: "Dopo una rettifica, il riepilogo della liquidazione mostra l'importo precedente.",
      module: "Liquidazione",
      category: "Funzionale",
      subcategory: "Rettifica pratica",
      severity: "S2",
      assignee: "L. Rinaldi",
      daysAgo: 64,
      l3Group: null,
      adoId: null,
      verifications: [
        { outcome: "KO", notes: "Il riepilogo continua a mostrare l'importo precedente." },
        { outcome: "KO", notes: "Il problema permane dopo il primo intervento." },
        { outcome: "KO", notes: "La seconda correzione non risolve il caso con rettifica." },
        { outcome: "OK", notes: "Importo aggiornato e verificato sul caso campione." },
      ],
    },
  ] as const;

  const insertTicket = db.prepare(`
    INSERT INTO tickets (
      sys_id, number, title, description, site, nova_module, function_name, reporter,
      opened_at, category, subcategory, environment, impact, urgency, priority, severity,
      l2_assignee, l3_group, ado_id, sla_due_at, servicenow_status, l2_monitoring_status,
      status_since, last_activity_at, created_at, updated_at
    ) VALUES (
      @sys_id, @number, @title, @description, 'DEMO', @nova_module, @function_name, 'Segnalante DEMO',
      @opened_at, @category, @subcategory, 'Collaudo', 'Medio', 'Media', '2 - High', @severity,
      @l2_assignee, @l3_group, @ado_id, @sla_due_at, 'Closed', 'closed',
      @closed_at, @closed_at, @opened_at, @closed_at
    )
  `);
  const insertEvent = db.prepare(`
    INSERT INTO ticket_events (
      ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at
    ) VALUES (?, ?, ?, ?, ?, 'Operatore DEMO', ?)
  `);
  const insertVerification = db.prepare(`
    INSERT INTO verifications (
      ticket_id, verification_type, verified_at, environment, executor, outcome, notes, evidence, user_confirmed
    ) VALUES (?, 'Retest funzionale DEMO', ?, 'Collaudo', ?, ?, ?, NULL, 0)
  `);

  const create = db.transaction(() => {
    for (const [index, fixture] of fixtures.entries()) {
      const closedAt = new Date(Date.now() - fixture.daysAgo * 24 * 60 * 60 * 1000);
      const openedAt = new Date(closedAt.getTime() - 36 * 60 * 60 * 1000);
      const result = insertTicket.run({
        sys_id: `NOVA-DEMO-CLOSED-${index + 1}`,
        number: fixture.number,
        title: fixture.title,
        description: fixture.description,
        nova_module: fixture.module,
        function_name: fixture.subcategory,
        opened_at: openedAt.toISOString(),
        category: fixture.category,
        subcategory: fixture.subcategory,
        severity: fixture.severity,
        l2_assignee: fixture.assignee,
        l3_group: fixture.l3Group,
        ado_id: fixture.adoId,
        sla_due_at: getSlaDueAt(openedAt.toISOString(), "2 - High"),
        closed_at: closedAt.toISOString(),
      });
      const ticketId = Number(result.lastInsertRowid);
      let step = 0;
      const event = (type: string, from: string | null, to: string | null, description: string) => {
        const at = new Date(openedAt.getTime() + (++step * 60 * 60 * 1000)).toISOString();
        insertEvent.run(ticketId, type, from, to, description, at);
        return at;
      };
      event("created", null, "new", "Ticket DEMO acquisito nella Control Tower");
      event("transition", "new", "preliminary_check", "Presa in carico L2");
      event("transition", "preliminary_check", "l2_analysis", "Avvio analisi L2");
      event("transition", "l2_analysis", "awaiting_l2_verification", "Correzione disponibile per verifica L2");
      fixture.verifications.forEach((verification, verificationIndex) => {
        const verifiedAt = event(
          "verification",
          "awaiting_l2_verification",
          verification.outcome === "OK" ? "verification_ok" : "verification_ko",
          `Verifica ${verification.outcome}: ${verification.notes}`,
        );
        insertVerification.run(ticketId, verifiedAt, fixture.assignee, verification.outcome, verification.notes);
        if (verificationIndex < fixture.verifications.length - 1) {
          event("transition", "verification_ko", "l2_analysis", "Pianificata una nuova correzione L2");
          event("transition", "l2_analysis", "awaiting_l2_verification", "Correzione disponibile per nuovo retest");
        }
      });
      insertEvent.run(
        ticketId,
        "transition",
        "verification_ok",
        "closed",
        "Chiusura DEMO dopo verifica L2 positiva",
        closedAt.toISOString(),
      );
    }
    db.prepare("INSERT INTO demo_seed_versions (version, applied_at) VALUES (?, ?)")
      .run(closedHistoryFixtureVersion, new Date().toISOString());
  });
  create();
}

function refreshExistingDemoFixtures(db: Database.Database): void {
  const updates: Array<{ number: string; fields: Record<string, string | null> }> = [
    { number: "INC1004821", fields: { l2_assignee: "Agostino Di Meglio", next_action_owner: "Agostino Di Meglio" } },
    {
      number: "INC1004798",
      fields: {
        l2_assignee: "Agostino Di Meglio",
        l3_group: "NOVA L3 - Reporting",
        escalated_at: ago(31),
        next_action: "Sollecitare L3 per l'esito della correzione",
        next_action_owner: "Agostino Di Meglio",
        next_check_at: ago(30),
      },
    },
    {
      number: "INC1004864",
      fields: {
        l2_assignee: "Agostino Di Meglio",
        opened_at: ago(20),
        sla_due_at: getSlaDueAt(ago(20), "3 - Moderate"),
      },
    },
    { number: "INC1004836", fields: { l2_assignee: "Agostino Di Meglio" } },
    { number: "INC1004760", fields: { next_action_owner: null, next_check_at: future(2) } },
    { number: "INC1004880", fields: { next_action: null, next_action_owner: null, next_check_at: null } },
    { number: "INC1004612", fields: { next_check_at: future(1) } },
  ];
  const findTicket = db.prepare(`
    SELECT id, * FROM tickets WHERE number = ? AND sys_id LIKE 'NOVA-DEMO-%'
  `);
  const eventInsert = db.prepare(`
    INSERT INTO ticket_events (
      ticket_id, event_type, from_l2_monitoring_status, to_l2_monitoring_status, description, actor, created_at
    ) VALUES (?, ?, NULL, NULL, ?, 'Sistema demo', ?)
  `);
  const actionLabels: Record<string, string> = {
    next_action: "Prossima azione",
    next_action_owner: "Responsabile prossima azione",
    next_check_at: "Data prossimo controllo",
  };

  for (const update of updates) {
    const ticket = findTicket.get(update.number) as (Record<string, unknown> & {
      id: number;
      l2_monitoring_status: string;
    }) | undefined;
    if (!ticket) continue;
    const changed = Object.entries(update.fields).filter(([field, value]) => ticket[field] !== value);
    if (!changed.length) continue;
    const values = Object.fromEntries(changed) as Record<string, string | null>;
    const assignments = Object.keys(values).map((field) => `${field} = @${field}`);
    assignments.push("last_activity_at = @updated_at", "updated_at = @updated_at");
    const timestamp = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`UPDATE tickets SET ${assignments.join(", ")} WHERE id = @id`)
        .run({ ...values, updated_at: timestamp, id: ticket.id });
      for (const [field, value] of changed) {
        const label = actionLabels[field];
        if (!label) continue;
        const display = (item: unknown) => item === null || item === "" ? "non impostato" : String(item);
        eventInsert.run(ticket.id, field, `${label}: "${display(ticket[field])}" → "${display(value)}"`, timestamp);
      }
      const otherChanges = changed.filter(([field]) => !(field in actionLabels)).map(([field]) => field);
      if (otherChanges.length) {
        eventInsert.run(ticket.id, "updated", `Dati mock DEMO aggiornati: ${otherChanges.join(", ")}`, timestamp);
      }
    })();
  }
}

export function seedDatabase(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_seed_versions (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);
  const version = db.prepare("SELECT version FROM demo_seed_versions WHERE version = ?")
    .get(demoFixtureVersion);
  const updateDemoServiceNowStatus = db.prepare(`
    UPDATE tickets SET servicenow_status = ?
    WHERE sys_id LIKE 'NOVA-DEMO-%' AND number = ? AND servicenow_status = 'Not imported'
  `);
  for (const sample of samples) updateDemoServiceNowStatus.run(sample[23], sample[0]);

  const count = (db.prepare("SELECT COUNT(*) AS count FROM tickets").get() as { count: number }).count;
  if (count > 0) {
    if (!version) {
      refreshExistingDemoFixtures(db);
      db.prepare("INSERT INTO demo_seed_versions (version, applied_at) VALUES (?, ?)")
        .run(demoFixtureVersion, new Date().toISOString());
    }
    seedClosedHistoryDemos(db);
    return;
  }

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
  db.prepare("INSERT INTO demo_seed_versions (version, applied_at) VALUES (?, ?)")
    .run(demoFixtureVersion, new Date().toISOString());
  seedClosedHistoryDemos(db);
}

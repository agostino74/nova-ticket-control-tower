# Architettura

## Componenti

```text
React / TypeScript (Vite)
        │ REST / JSON, /api
        ▼
Node.js / Express
        │ repository e workflow applicativo
        ▼
SQLite (better-sqlite3)
```

- **Frontend — `apps/web`:** interfaccia React e TypeScript, dashboard L2, filtri, dettaglio ticket e client REST. Vite serve il frontend in sviluppo e inoltra `/api` al backend.
- **Backend — `apps/api`:** Express espone API REST, valida input, applica transizioni e regole del workflow, calcola metriche di monitoraggio e presenta messaggi d'errore HTTP.
- **Database — SQLite:** `better-sqlite3` persiste ticket, timeline, verifiche, configurazione operativa e migrazioni locali. Il database predefinito è `data/nova.db`, sovrascrivibile con `NOVA_DB_PATH`. Le operazioni che aggiornano ticket e aggiungono gli eventi correlati sono transazionali; gli eventi timeline e di configurazione sono protetti come append-only.
- **Shared — `packages/shared`:** tipi TypeScript, stati e transizioni condivisi fra frontend e backend.

## Dati e separazione di responsabilità

Lo stato ServiceNow (`servicenow_status`) e lo stato operativo L2 (`l2_monitoring_status`) sono campi distinti. Nell'MVP i dati ServiceNow sono sintetici/locali e gli stati possono essere rappresentati dai fixture demo; non esiste sincronizzazione con un'istanza ServiceNow.

Gli SLA in `apps/api/config/monitoring.demo.json` sono esclusivamente DEMO e read-only nell'interfaccia. Le soglie e i pesi di attenzione sono invece regole operative interne L2, inizializzate da `apps/api/config/operational.demo.json` e poi persistite in SQLite (`application_configuration`); ogni modifica salva i valori precedenti e nuovi in `configuration_events`. La priorità interna è la somma deterministica dei pesi dei flag attivi e non modifica priorità o severity ServiceNow. I limiti validati e mostrati all'operatore sono 0–720 ore per le soglie di attesa/inattività/retest, 0–168 ore per l'anticipo promemoria e 0–1000 punti per ciascun peso.

La chiusura L2 è vincolata al workflow e richiede una verifica documentata con esito OK. Le scritture correlate a timeline, attività, verifiche e transizioni avvengono nell'API, non nel browser.

## Confine futuro ServiceNow

`apps/api/src/services/servicenow/adapter.ts` definisce i tipi e l'interfaccia `ServiceNowAdapter`, senza dipendenze SDK, trasporto HTTP, credenziali o endpoint specifici. Al momento espone soltanto il contratto di recupero per numero ticket; non è collegato a `createApp` e non viene usato per effettuare richieste remote.

TODO, da definire con i referenti e la documentazione della futura istanza prima di qualsiasi implementazione:

- recuperare i ticket assegnati al gruppo L2;
- recuperare il dettaglio di un singolo ticket;
- sincronizzare lo stato ServiceNow e i campi autorizzati;
- recuperare aggiornamenti e work notes secondo le policy concordate;
- valutare l'eventuale aggiornamento verso ServiceNow, con autorizzazioni e tracciabilità definite.

Non sono assunti né documentati endpoint, credenziali, tabelle o API della specifica istanza. **ServiceNow reale non è collegato nell'MVP.**

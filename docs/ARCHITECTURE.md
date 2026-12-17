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

Lo stato ServiceNow (`servicenow_status`) riporta lo stato del sistema di origine. Lo stato operativo L2 (`l2_monitoring_status`) segue il workflow locale. Il database può contenere dati demo e dati acquisiti da ServiceNow con import espliciti.

Gli SLA in `apps/api/config/monitoring.demo.json` sono esclusivamente DEMO e read-only nell'interfaccia. Le soglie e i pesi di attenzione sono invece regole operative interne L2, inizializzate da `apps/api/config/operational.demo.json` e poi persistite in SQLite (`application_configuration`); ogni modifica salva i valori precedenti e nuovi in `configuration_events`. La priorità interna è la somma deterministica dei pesi dei flag attivi e non modifica priorità o severity ServiceNow. I limiti validati e mostrati all'operatore sono 0–720 ore per le soglie di attesa/inattività/retest, 0–168 ore per l'anticipo promemoria e 0–1000 punti per ciascun peso.

La chiusura manuale L2 richiede una verifica documentata con esito OK. L'API salva attività, verifiche e transizioni insieme agli eventi correlati. L'import XLSX registra anche eventuali chiusure e riaperture dichiarate da ServiceNow con eventi dedicati. Vedi [Workflow operativo L2](L2_WORKFLOW.md).

## Acquisizione ServiceNow

- **Table API.** `POST /api/servicenow/queue/snapshot/import` legge via HTTPS una coda filtrata per gruppo assegnatario. L'adapter richiede i soli campi selezionati e carica tutte le pagine prima di persistere lo snapshot. La scrittura locale comprende snapshot, lotto e variazioni osservate. Instance URL, gruppo e bearer token sono configurati sul backend.
- **XLSX.** `POST /api/servicenow/queue/snapshot/import-xlsx` riceve un file dal browser. `POST /api/servicenow/queue/snapshot/import-latest-download` legge il file compatibile più recente nella cartella Downloads del processo API, configurabile tramite `SERVICENOW_DOWNLOADS_DIR`. Dopo la validazione, una singola transazione aggiorna snapshot, storico import e ticket operativi NOVA. I ticket aperti assenti dall'ultimo XLSX escono dalla coda e quelli chiusi restano consultabili nello storico.
- **Consultazione.** `GET /api/servicenow/queue/snapshot` restituisce lo snapshot corrente. `GET /api/servicenow/queue/snapshot/history` espone i lotti paginati e le variazioni registrate. Le due modalità d'import scrivono nello stesso snapshot. La coda operativa NOVA viene aggiornata dall'XLSX.

Gli aggiornamenti sono avviati dall'operatore. ServiceNow è la fonte ufficiale e la connessione applicativa opera in sola lettura. I parametri di avvio e i formati di import sono nel [README](../README.md#snapshot-servicenow-in-sola-lettura).

## Sessioni operatore e Azure DevOps

Express protegge le route applicative con una sessione operatore. Gli endpoint di autenticazione e `GET /api/health` sono pubblici. L'account locale è configurato sul backend. La sessione dura 8 ore, usa un cookie `HttpOnly` con `SameSite=Strict` ed è mantenuta in memoria fino al riavvio del processo.

`POST /api/tickets/:id/devops/pair` crea e collega i work item TCS e SOGEI per un ticket operativo ServiceNow. I due target hanno configurazioni e PAT distinti. Il backend salva in SQLite il progetto, la prenotazione, il tag di correlazione e poi ID e URL per ciascun work item. Usa l'ID TCS durante la creazione su SOGEI e aggiorna quindi i tag TCS verificando la revisione del work item per preservare modifiche concorrenti. Registra la coppia come collegata dopo la conferma del tag TCS.

La risposta riporta lo stato e i link confermati anche se un passaggio fallisce. Un nuovo tentativo riusa i work item già registrati e cerca tramite il tag di correlazione quelli con esito incerto. La route precedente `POST /api/tickets/:id/devops` continua a gestire la creazione singola sul target primario TCS. La configurazione è descritta nel [README](../README.md#creazione-work-item-azure-devops).

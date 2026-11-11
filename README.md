# NOVA Ticket Control Tower

Control Tower locale per aiutare il team di Gestione Applicativa L2 a gestire la coda, le prossime azioni, i controlli e i retest. ServiceNow resta il sistema ufficiale: l'MVP mantiene una vista operativa locale e uno storico append-only, ma non è collegato a ServiceNow reale né aggiorna sistemi esterni.

## Architettura e repository

Il frontend React/TypeScript comunica tramite REST con un backend Node.js/Express; il backend persiste i dati in SQLite. `packages/shared` contiene i tipi e le definizioni condivise.

```text
apps/
  api/       API Express, workflow L2, monitoraggio, SQLite e dati demo
  web/       Dashboard React e client REST
packages/
  shared/    Tipi e costanti condivise
data/        Database SQLite locale (creato all'avvio)
docs/        Documentazione funzionale e architetturale
```

Il modello distingue `servicenow_status` da `l2_monitoring_status`; le transizioni operative L2 e la timeline sono gestite dal backend. I calcoli di monitoraggio sono eseguiti esclusivamente dal backend. Il confine `ServiceNowAdapter` è un'interfaccia, non un'integrazione attiva.

## Prerequisiti e installazione

- Node.js 20 LTS o successivo
- npm incluso con Node.js
- Windows, macOS o Linux; i comandi sotto sono compatibili con PowerShell

Dalla root del repository:

```powershell
npm install
```

Se Node è installato ma `node`/`npm` non sono nel `PATH` su Windows, aggiungere temporaneamente al `PATH` della sessione PowerShell la cartella che contiene `node.exe` e `npm.cmd`, quindi ripetere i comandi. Per un'installazione WinGet si può individuare la cartella senza fissare una versione:

```powershell
$nodeDir = (Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages\OpenJS.NodeJS.LTS_*" -Filter node.exe -Recurse | Select-Object -First 1).DirectoryName
$env:Path = "$nodeDir;$env:Path"
node --version
npm --version
```

Se Node è stato installato altrove, usare invece il percorso della relativa cartella d'installazione. La modifica al `PATH` vale solo per la sessione corrente.

## Avvio

```powershell
npm run dev
```

- Dashboard: <http://127.0.0.1:5173>
- API: <http://127.0.0.1:3001>
- Health check: <http://127.0.0.1:3001/api/health>

Vite inoltra le richieste `/api` al backend. SQLite crea automaticamente `data/nova.db` e lo inizializza con dati sintetici al primo avvio. Variabili opzionali: `NOVA_DB_PATH` (percorso DB) e `API_PORT` (porta API).

## Test e build

```powershell
npm test
npm run build
```

`npm test` esegue i test backend e frontend, inclusi i percorsi end-to-end Playwright della dashboard. La build completa i pacchetti shared, API e frontend. I test end-to-end avviano servizi locali e richiedono un browser Chromium/Edge/Chrome installato e rilevabile da Playwright.

## Configurazione e dati DEMO

La configurazione del monitoraggio è in `apps/api/config/monitoring.demo.json`. La modalità è esplicitamente DEMO: gli SLA sono soglie illustrative per priorità (Critical 4h, High 8h, Medium 24h, Low 72h), con rischio dal consumo dell'80% e inattività oltre 24h. Questi valori non sono SLA contrattuali né policy ufficiali. Il backend fornisce flag, score, ragioni e metriche alla UI.

Il seed in `apps/api/src/db/seed.ts` contiene esempi sintetici per SLA superato/a rischio, azione scaduta, pianificazione mancante/incompleta, attesa L3, verifica L2, retest odierno, verifica KO e ticket regolare. Alcuni ticket sono assegnati all'operatore demo Agostino Di Meglio, altri a operatori differenti per provare il filtro personale. Non inserire dati reali o sensibili nel DB demo.

## Workflow L2

Il flusso operativo è: nuovo ticket → presa in carico e analisi L2 → eventuale escalation L3 → soluzione L3 → attesa verifica L2 → retest/verifica → esito OK o KO → chiusura o nuova analisi/escalation. **ServiceNow Resolved non significa verifica L2 completata**: il ticket rimane in attesa di verifica. La chiusura è consentita soltanto dopo una verifica L2 registrata con esito OK. Vedere [docs/L2_WORKFLOW.md](docs/L2_WORKFLOW.md).

## Troubleshooting

- **`node` o `npm` non riconosciuto su Windows:** verificare l'installazione e aggiungere al `PATH` della sessione la cartella che contiene `node.exe` e `npm.cmd` (vedi snippet sopra).
- **Porta API occupata:** impostare `API_PORT` a una porta libera e aggiornare il proxy Vite in `apps/web/vite.config.ts` per la sessione locale.
- **Database demo già esistente:** il seed non ricrea il DB; se occorre ripartire da zero, arrestare i processi e rinominare/eliminare soltanto il file locale `data/nova.db` (e gli eventuali `-wal`/`-shm` dopo la chiusura). Non farlo se si vogliono conservare dati operativi.
- **Test browser non trova un browser:** installare Chromium/Edge/Chrome nel sistema e verificare che Playwright lo rilevi.
- **Errore di configurazione SLA/monitoraggio:** controllare validità e completezza di `apps/api/config/monitoring.demo.json`; il backend rifiuta configurazioni non valide.

## Limitazioni MVP

- Nessuna connessione a ServiceNow reale e nessuna sincronizzazione; ServiceNowAdapter è solo un confine architetturale futuro.
- Nessuna autenticazione o autorizzazione: l'operatore demo è una configurazione locale, non un'identità verificata.
- Dati e timeline sono locali su SQLite; evidenze sono riferimenti testuali, non file allegati.
- Nessuna integrazione Azure DevOps, notifiche, email, Teams, Power BI o deployment cloud.
- Le soglie SLA sono DEMO e richiedono validazione organizzativa prima di un uso operativo reale.

Per i dettagli tecnici vedere [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

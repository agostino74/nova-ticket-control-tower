# NOVA Ticket Control Tower

Control Tower locale per aiutare il team di Gestione Applicativa L2 a gestire la coda, le prossime azioni, i controlli e i retest. ServiceNow resta il sistema ufficiale: l'app mantiene una vista operativa locale e uno storico append-only; l'import XLSX aggiorna la coda operativa mantenendo distinti stato ServiceNow e workflow L2.

## Architettura e repository

Per l'uso quotidiano e il percorso di presentazione, consulta il [manuale utente](docs/MANUALE_UTENTE.md).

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

Il modello distingue `servicenow_status` da `l2_monitoring_status`; le transizioni operative L2 e la timeline sono gestite dal backend. I calcoli di monitoraggio e delle fasi TRRA/TROI sono eseguiti esclusivamente dal backend. Gli SLA vengono ricostruiti dallo storico degli import ServiceNow usando le soglie operative configurate per priorità.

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

L'header mostra la versione del tag Git più vicino al commit usato per avviare o compilare il frontend. La dicitura **Sviluppo** identifica una build con commit successivi al tag o modifiche locali ai file tracciati. Per una release, crea un tag nel formato `v1.3` sul commit da pubblicare ed esegui la build da quel tag. Quando la pipeline compila da un archivio senza metadati Git, passa il tag della release con `NOVA_RELEASE_TAG`.

## Configurazione e dati demo

Le soglie di TRRA e TROI per ogni priorità, il calendario e le festività sono configurabili in **Impostazioni → Monitoraggio** e persistono in SQLite. Sono regole operative interne della Control Tower; non sono una lettura dei record SLA contrattuali di ServiceNow.

Il seed in `apps/api/src/db/seed.ts` contiene esempi sintetici per azioni scadute, pianificazione mancante/incompleta, attesa L3, verifica L2, retest odierno, verifica KO e ticket regolare. Alcuni ticket sono assegnati all'operatore demo Agostino Di Meglio, altri a operatori differenti per provare il filtro personale. Non inserire dati reali o sensibili nel DB demo.

## Snapshot ServiceNow in sola lettura

La pagina **Importazioni ServiceNow** importa l'esportazione XLSX `sc_req_item` e aggiorna sia lo snapshot sia la Control Tower operativa. Viene letto il primo foglio. Sono richieste le colonne `Numero`, `Priorità`, `Urgenza`, `Stato`, `Breve descrizione` e `Aperto`; le altre colonne usate (`Requester`, `Gruppo assegnatario`, `Gruppo Interno`, `Assegnato a`, `Descrizione`, `Contratti CI`) sono facoltative e le colonne aggiuntive vengono ignorate. Il campo **Priorità** importato determina la Severity attesa su Azure DevOps. Il gruppo assegnatario identifica la coda L1/L2, mentre il gruppo interno è il sottogruppo L3. I nuovi ticket entrano in stato L2 "Da prendere in carico"; lo stato ServiceNow resta separato. L'importazione valida il file prima di sostituire i ticket demo visibili; in caso di errore o duplicati, i dati precedenti restano disponibili. Il limite è 15 MB e 5.000 ticket.

L'import XLSX aggiunge o aggiorna i ticket presenti nel file, conservando la timeline locale. I ticket importati in precedenza e assenti dal nuovo file restano consultabili con gli ultimi dati disponibili. I dati demo sono nascosti e conservati nel DB per preservare le relazioni storiche. Il backend ricostruisce TRRA e TROI dai cambi di stato e gruppo osservati negli import, applicando le soglie e il calendario configurati.

In **Importazioni ServiceNow**, **Aggiorna da file XLSX** cerca nella cartella `Downloads` dell'utente che esegue l'API i file `sc_req_item.xlsx` e `sc_req_item (N).xlsx`, seleziona il più recente in base alla data di modifica e lo importa solo se è più recente dell'ultimo file importato. Nome e data dell'ultimo XLSX importato vengono salvati nel database, così il confronto resta valido dopo il riavvio. Se la cartella è diversa da quella predefinita (ad esempio per un reindirizzamento OneDrive), impostare `SERVICENOW_DOWNLOADS_DIR` sul backend e riavviare l'API. Il pulsante **Importa altro file XLSX…** mantiene l'importazione manuale.

È disponibile anche l'import manuale tramite Table API `sc_req_item`, con filtro `assignment_group=0f781789c3bc971020843b577a013135^u_tgroupISEMPTY`. Questa modalità richiede la configurazione backend seguente:

Configurare il backend con:

- `SERVICENOW_INSTANCE_URL`: origine HTTPS dell'istanza, ad esempio `https://istanza.service-now.com`
- `SERVICENOW_BEARER_TOKEN`: token OAuth iniettato al processo backend tramite il secret store locale, mai nel repository o nel frontend
- `SERVICENOW_ASSIGNMENT_GROUP_ID`: sys_id del gruppo, opzionale; il default corrisponde al filtro sopra

Il token deve avere permessi di sola lettura limitati ai record/campi necessari. Il backend non invia richieste di modifica a ServiceNow. Dopo aver configurato le variabili e riavviato l'API, selezionare **Aggiorna da ServiceNow**. Il token è usato solo lato server; se scade o viene revocato, l'import segnala l'errore e conserva l'ultimo snapshot riuscito. L'app non esegue il rinnovo OAuth automatico.

Lo snapshot mostra i valori ServiceNow senza dedurre stati NOVA. Le fasi SLA sono calcolate separatamente dal backend usando lo storico degli import.

## Creazione work item Azure DevOps

Dal dettaglio di un ticket operativo importato da ServiceNow, **Crea BUG su TCS e SOGEI** crea e collega i due work item. In **Impostazioni** configura per ciascun ambiente l'URL del progetto, il tipo di work item, i riferimenti dei campi DevOps, i tag e la mappatura Priorità → Severity. I valori iniziali sono:

- Breve descrizione → `System.Title`
- Descrizione → `Microsoft.VSTS.TCM.ReproSteps`
- Priorità 1/2/3/4 → Severity `1 - Critical` / `2 - High` / `3 - Medium` / `4 - Low`
- Tag `SERVICE_NOW`, `PRESIDIO_NOVA` e il numero RITM del ticket

### Configurazione locale su Windows

Per una prova sul proprio PC, aprire PowerShell nella cartella del progetto, scegliere le credenziali dell'app e avviare tutto dallo stesso terminale:

```powershell
$env:CONTROL_TOWER_USERNAME = Read-Host "Scegli un nome utente per l'app"
$env:CONTROL_TOWER_OPERATOR_NAME = Read-Host "Nome e cognome dell'operatore"
$securePassword = Read-Host "Scegli una password per l'app" -AsSecureString
$env:CONTROL_TOWER_PASSWORD = [System.Net.NetworkCredential]::new("", $securePassword).Password
npm run dev
```

Le variabili valgono solo per quel terminale e i processi avviati da esso. Se l'app è già in esecuzione, fermarla con `Ctrl+C` e riavviarla dopo aver impostato le variabili. Per renderle persistenti sul PC, aprire **Modifica le variabili d'ambiente per l'account**, aggiungerle in **Variabili utente** e riaprire il terminale prima di riavviare l'API. Non inserire password o PAT nel codice, in chat o nel repository.

### Configurazione backend

Configurare queste variabili nell'ambiente del processo API e riavviarlo:

- `CONTROL_TOWER_USERNAME` e `CONTROL_TOWER_PASSWORD`: credenziali dell'account operatore locale per accedere all'intera applicazione; la sessione dura 8 ore
- `CONTROL_TOWER_OPERATOR_NAME`: nominativo mostrato nell'header e in **Impostazioni → Dati utente**. Se omesso, l'account locale `a.dimeglio` mostra **Agostino Di Meglio** e gli altri account mostrano il nome utente.
- `AZURE_DEVOPS_PAT`: PAT del progetto TCS, con i permessi per leggere, creare e aggiornare i work item.
- `AZURE_DEVOPS_SOGEI_PAT`: PAT del progetto SOGEI, con i permessi per leggere e creare i work item.

La pagina **Impostazioni → Integrazioni** salva i parametri del work item (URL del progetto, tipo, mappatura dei campi, tag e severity). L’autenticazione usa il PAT fornito al backend per ciascun progetto. Conserva i PAT nelle variabili d’ambiente del backend.

Per un avvio locale da PowerShell, impostare il PAT nel terminale da cui verrà avviata l'app (il valore non viene mostrato durante l'inserimento):

```powershell
$securePat = Read-Host "Inserisci il PAT Azure DevOps" -AsSecureString
$env:AZURE_DEVOPS_PAT = [System.Net.NetworkCredential]::new("", $securePat).Password
if ([string]::IsNullOrWhiteSpace($env:AZURE_DEVOPS_PAT)) { "PAT mancante" } else { "PAT configurato" }
npm run dev
```

Imposta il PAT SOGEI nello stesso modo, usando `AZURE_DEVOPS_SOGEI_PAT`. Se l'app è già in esecuzione, fermala con `Ctrl+C` e riavviala da un terminale che abbia ricevuto entrambe le variabili.

> **Importante.** Dopo aver impostato i PAT come variabili d’ambiente del backend, completa la configurazione nel backoffice dell’applicativo. Apri **Impostazioni → Integrazioni**, compila i campi **URL del progetto Azure DevOps SOGEI** e **URL del progetto Azure DevOps TCS** con i valori qui sotto e salva la configurazione.
>
> - **SOGEI:** `https://dev.azure.com/ExtraMEF1Collection/NOVA/`
> - **TCS:** `https://teleconsystfs.visualstudio.com/Ads_Nova/`

**Modello richiesto per la distribuzione multi-operatore:** ogni operatore dovrà accedere con la propria identità aziendale e associare il proprio PAT Azure DevOps. Questa funzionalità, incluso l'SSO, verrà implementata prima della messa online tramite VPN, dopo aver definito l'indirizzo pubblico dell'applicativo.

Il backend salva il BUG TCS, crea il BUG SOGEI con il tag `TCS_<ID>` e aggiunge al BUG TCS il tag `SOGEI_<ID>`. Il popup di esito mostra i link disponibili e gli eventuali errori fino alla chiusura esplicita. A collegamento completato, la card mostra l'ID SOGEI e il relativo link. Un nuovo tentativo riprende dai riferimenti già salvati. In caso di esito incerto, il sistema cerca il work item tramite il tag di correlazione e, se non può confermarlo, richiede una verifica su Azure DevOps.

## Workflow L2

Il flusso operativo è: nuovo ticket → presa in carico e analisi L2 → eventuale escalation L3 → soluzione L3 → attesa verifica L2 → retest/verifica → esito OK o KO → chiusura o nuova analisi/escalation. **ServiceNow Resolved non significa verifica L2 completata**: il ticket rimane in attesa di verifica. La chiusura è consentita soltanto dopo una verifica L2 registrata con esito OK. Vedere [docs/L2_WORKFLOW.md](docs/L2_WORKFLOW.md).

## Troubleshooting

- **`node` o `npm` non riconosciuto su Windows:** verificare l'installazione e aggiungere al `PATH` della sessione la cartella che contiene `node.exe` e `npm.cmd` (vedi snippet sopra).
- **Porta API occupata:** impostare `API_PORT` a una porta libera e aggiornare il proxy Vite in `apps/web/vite.config.ts` per la sessione locale.
- **Database demo già esistente:** il seed non ricrea il DB; se occorre ripartire da zero, arrestare i processi e rinominare/eliminare soltanto il file locale `data/nova.db` (e gli eventuali `-wal`/`-shm` dopo la chiusura). Non farlo se si vogliono conservare dati operativi.
- **Test browser non trova un browser:** installare Chromium/Edge/Chrome nel sistema e verificare che Playwright lo rilevi.
- **Errore di configurazione SLA/monitoraggio:** controllare le soglie, il calendario e le festività in **Impostazioni → Monitoraggio**; il backend rifiuta valori fuori dai limiti configurati.

## Limitazioni MVP

- Nessuna sincronizzazione automatica con ServiceNow; l'aggiornamento avviene importando un XLSX o richiedendo manualmente la Table API.
- Autenticazione locale a operatore singolo; non sono previsti account multipli o ruoli.
- Il login condiviso e il PAT backend non associano ogni operatore alla propria identità Azure DevOps. La distribuzione multi-operatore dovrà integrare SSO aziendale, autorizzazioni, audit per utente e custodia sicura dei PAT personali.
- Dati e timeline sono locali su SQLite; evidenze sono riferimenti testuali, non file allegati.
- Nessuna sincronizzazione di modifiche o stati NOVA verso ServiceNow; l'import è manuale e in sola lettura.
- Nessuna sincronizzazione bidirezionale con Azure DevOps; i work item vengono creati su richiesta e i successivi aggiornamenti non vengono sincronizzati.
- Nessuna integrazione notifiche, email, Teams, Power BI o deployment cloud.
- Le soglie SLA sono configurazioni operative locali; vanno validate rispetto alle regole contrattuali prima di usarle come riferimento ufficiale.

Per i dettagli tecnici vedere [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

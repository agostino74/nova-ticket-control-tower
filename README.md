# NOVA Ticket Control Tower

Control Tower locale per il team di Gestione Applicativa L2. ServiceNow resta il sistema ufficiale: l'MVP conserva una vista e uno storico operativi locali e non invia aggiornamenti a ServiceNow o Azure DevOps.

## Avvio locale

Prerequisiti: Node.js 20 LTS o successivo e npm.

```powershell
npm install
npm run dev
```

Aprire `http://127.0.0.1:5173`. L'API è esposta su `http://127.0.0.1:3001`; il frontend inoltra `/api` al backend. Il database SQLite viene creato automaticamente in `data/nova.db` al primo avvio e inizializzato con ticket sintetici NOVA. È possibile impostare `NOVA_DB_PATH` e `API_PORT` per cambiare percorso e porta API.

Per build e test:

```powershell
npm run build
npm test
```

## Regole operative

Una soluzione dichiarata da L3 porta il ticket in **In attesa verifica L2**, non in chiusura. L'esito del retest deve essere registrato con tipo, data, ambiente, esecutore, note ed esito OK/KO. Il backend consente la chiusura solo dopo una verifica L2 OK persistita; un KO riporta il ticket nel flusso di analisi/escalation.

Le soglie SLA iniziali sono dimostrative (4/8/24/72 ore per priorità) e non costituiscono una policy ufficiale. Le evidenze sono memorizzate come riferimenti testuali, non come file. L'interfaccia `ServiceNowAdapter` definisce un possibile punto d'integrazione futura, ma non effettua chiamate remote. L'app non implementa autenticazione ed è destinata all'uso locale con dati sintetici.

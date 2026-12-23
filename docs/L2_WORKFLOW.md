# Workflow operativo L2

## Percorso principale

1. **Nuovo ticket** — il ticket entra nella coda Control Tower con i dati disponibili.
2. **Presa in carico L2** — un operatore L2 viene assegnato e definisce una prossima azione, il relativo responsabile e il prossimo controllo.
3. **Analisi L2** — L2 raccoglie informazioni e prova a riprodurre il problema; aggiornamenti e cambi di stato sono tracciati nella timeline.
4. **Escalation L3, se necessaria** — L2 registra il gruppo di competenza e l'azione di follow-up. Il ticket può attendere L3 o un rilascio.
5. **Soluzione dichiarata da L3** — l'aggiornamento dello stato ServiceNow a `Resolved` non chiude il flusso L2. Il ticket operativo passa o resta **In attesa verifica L2**.
6. **Retest/verifica L2** — l'operatore esegue il test nell'ambiente indicato e registra tipo, data, ambiente, esecutore, note, esito ed eventuale riferimento a evidenza.
7. **Esito OK/KO**:
   - **OK** — la verifica è persistita e lo stato L2 diventa `verification_ok`; da qui è consentita la chiusura.
   - **KO** — lo stato L2 diventa `verification_ko`; il ticket torna all'analisi e può essere nuovamente escalato.
8. **Chiusura o nuova escalation** — chiudere solo dopo un esito OK documentato. Un KO o un problema ancora presente richiede ulteriore analisi e, se necessario, una nuova escalation.

## I due stati non sono equivalenti

**ServiceNow Resolved != verifica L2 completata.** `servicenow_status` rappresenta lo stato dichiarato dal sistema di record; `l2_monitoring_status` rappresenta il workflow locale di controllo. La risoluzione ServiceNow non sostituisce un retest né crea una verifica OK. Un tentativo di chiusura senza verifica L2 OK documentata viene rifiutato dal backend.

Il requisito di verifica OK si applica alla chiusura manuale L2. Durante l'import XLSX, un ticket che ServiceNow dichiara già chiuso o completato entra nello storico con un evento `imported_closed`. Se un XLSX successivo lo riporta come aperto, torna in stato operativo `new` con un evento `imported_reopened`. Questi eventi documentano lo stato importato.

## Tracciabilità

La timeline registra attività, transizioni e verifiche in ordine cronologico. Gli eventi sono append-only. Le modifiche di prossima azione, responsabile e prossimo controllo sono registrate come attività; la data di ultima attività viene aggiornata quando avvengono modifiche operative. Gli esiti delle verifiche rimangono consultabili anche dopo una successiva transizione.

Il backend calcola TRRA e TROI per i ticket importati usando i cambi di stato e gruppo osservati. Le soglie sono configurate per priorità e indicatore, mentre profilo e calendario determinano il conteggio del tempo. [Lettura degli SLA nel manuale utente](MANUALE_UTENTE.md#4-leggere-gli-sla)

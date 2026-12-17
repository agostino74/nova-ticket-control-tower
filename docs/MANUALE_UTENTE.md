# Manuale utente di NOVA Ticket Control Tower

NOVA aiuta il team di Gestione Applicativa a decidere quali ticket lavorare, registrare la prossima azione e consultare nello stesso posto gli aggiornamenti di ServiceNow, i BUG Azure DevOps e il tempo SLA. ServiceNow resta il sistema ufficiale per i dati del ticket.

## 1. Aggiornare i ticket da ServiceNow

1. Esporta la coda da ServiceNow in formato XLSX.
2. Apri **Importazioni ServiceNow**. Usa **Aggiorna da file XLSX** per caricare il file `sc_req_item.xlsx` più recente nella cartella Download. Usa **Importa altro file XLSX…** per scegliere un file manualmente.
3. Controlla l'esito dell'importazione e la data dell'ultimo aggiornamento. La cronologia mostra i nuovi ticket e i campi cambiati tra due importazioni.

La colonna facoltativa `TAG` alimenta il campo **TAG**. Con **GAR** il ticket mostra **In garanzia** in rosso. Con **NO GAR** o **NO_GAR** mostra **Non in garanzia** in giallo. I badge sono visibili nel dettaglio e in fondo alla sezione **ServiceNow** dell'anteprima.

## 2. Lavorare nel Quadro operativo

- Usa le **card Coda** per scegliere una vista di lavoro, come **Da lavorare** o **In evidenza**, oppure per attivare **Le mie attività**.
- Usa le **card Riepilogo** per vedere il conteggio dei ticket che soddisfano i criteri. Un clic mostra quei ticket nella coda e un secondo clic rimuove il filtro.
- Cerca per ticket o prossima azione. Usa **Filtri** per restringere i risultati e le opzioni **MEV** e **Completati** per ampliare la ricerca.
- Seleziona un ticket per leggere l'anteprima con dati ServiceNow, prossima azione, SLA e BUG collegati. Apri il dettaglio per lavorare sul ticket e consultarne la timeline.
- Usa **Prendi in carico** per assegnare il ticket a te nell'applicativo. **Assegnato a** mostra il valore ServiceNow. **Assegnato a (applicativo)** mostra l'assegnazione operativa locale.

## 3. Gestire la prossima azione e i BUG

Nel dettaglio registra la prossima azione e, quando applicabile, il responsabile e la data del prossimo controllo. Usa **In evidenza** per ritrovare rapidamente un ticket in seguito. La timeline aiuta a ricostruire gli aggiornamenti importati e le attività operative.

Per un ticket importato puoi usare **Crea BUG su TCS e SOGEI** quando gli ambienti Azure DevOps sono configurati. La finestra di esito mostra gli ID disponibili e gli eventuali errori. Se un'operazione è riuscita solo in parte, usa **Completa collegamento TCS e SOGEI** per riprendere il collegamento. I link ai BUG compaiono nel ticket.

## 4. Leggere gli SLA

In **Impostazioni → Monitoraggio**, seleziona il livello **Standard** o **Premium** applicabile al servizio, associa le priorità ServiceNow alle categorie TROI e controlla calendario e festività. Le fasce predefinite, nel fuso **Europe/Rome**, sono **08:00–20:00** da lunedì a venerdì e **08:00–14:00** il sabato.

| Indicatore | Regola operativa |
|---|---|
| **TRRA** | Parte dall'assegnazione osservata a L1 e prosegue in L2. Il passaggio a **NOVA L3 ADS** termina il TRRA. |
| **TROI** | Parte all'ingresso osservato in **NOVA L3 ADS** e accumula tempo mentre il ticket è **Attivo** e in carico a quel gruppo interno. |
| **Sospeso** | Il conteggio è in pausa e rimane visibile il tempo accumulato, se disponibile. Per esempio, un ticket TROI in **Attesa Distributore** riprende il conteggio quando torna attivo in **NOVA L3 ADS**. |
| **Tempo residuo non calcolabile** | Manca un dato necessario. Controlla profilo SLA, categoria TROI, calendario e disponibilità del passaggio iniziale nello storico importato. |

Il residuo si riferisce alla **prima soglia**. Il badge è **verde** quando resta tempo, **rosso** quando la soglia è superata e **grigio** quando è raggiunta esattamente. Se il ticket entra nel primo XLSX già assegnato a L3, l'app può mostrare il tempo osservato dalla prima importazione. Per calcolare il residuo serve anche l'ora effettiva di ingresso in L3. In **Priorità operativa interna** puoi usare il tempo residuo per ordinare la coda.

## 5. Personalizzare le card

1. Apri **Impostazioni → Card** e scegli **Aggiungi card**. La nuova card compare in fondo e il cursore si posiziona sul nome.
2. Imposta i criteri e scegli come combinarli. **Tutti i criteri (AND)** richiede che siano soddisfatti tutti. **Almeno un criterio (OR)** richiede che ne sia soddisfatto almeno uno.
3. Scegli separatamente **Includi MEV** e **Includi completati**. Le opzioni sono disponibili per tutte le card. Una card senza criteri conta i ticket ammessi dalle opzioni di inclusione e dai filtri della coda.
4. Imposta **Colore**, **Dimensione** e **Riga**, poi seleziona **Salva configurazione**. Su desktop una riga contiene fino a **5 card piccole**, **4 medie** o **3 grandi** della stessa taglia. La taglia cambia anche altezza e caratteri.

Per esempio, una card **Aperti oggi** usa **Aperto (data) → Uguale a → Data corrente**. Attiva le due opzioni di inclusione se vuoi contare tutte le aperture della giornata, compresi i MEV e i ticket già chiusi.

**Ripristina valori predefiniti** apre una finestra di conferma. **Annulla** torna alle impostazioni. **Conferma ripristino** sostituisce le impostazioni salvate con i valori predefiniti e scarta le modifiche in corso.

## Percorso per la presentazione

| Passaggio | Cosa mostrare |
|---|---|
| 1. Aggiornare la coda | Import XLSX e cronologia delle variazioni rilevate. |
| 2. Selezionare i ticket da lavorare | Quadro operativo, card **Aperti oggi**, filtri e anteprima ServiceNow. |
| 3. Gestire un ticket | Prossima azione, presa in carico, badge di garanzia e link ai BUG TCS e SOGEI. |
| 4. Leggere la priorità per SLA | Un TROI con residuo, uno sospeso e un caso con inizio fase assente dallo storico. |
| 5. Adattare il Quadro operativo | Creazione di una card, inclusioni indipendenti e anteprima delle tre taglie. |

Approfondimento sul ciclo di lavorazione e verifica. [Workflow operativo L2](L2_WORKFLOW.md)

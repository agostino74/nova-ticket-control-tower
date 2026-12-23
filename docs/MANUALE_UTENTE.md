# Manuale utente di NOVA Ticket Control Tower

NOVA aiuta il team di Gestione Applicativa a decidere quali ticket lavorare, registrare la prossima azione e consultare nello stesso posto gli aggiornamenti di ServiceNow, i BUG Azure DevOps e il tempo SLA. ServiceNow resta il sistema ufficiale per i dati del ticket.

## 1. Aggiornare i ticket da ServiceNow

1. Esporta la coda da ServiceNow in formato XLSX.
2. Apri **Importazioni ServiceNow**. Usa **Aggiorna da file XLSX** per caricare il file `sc_req_item.xlsx` più recente nella cartella Download. Usa **Importa altro file XLSX…** per scegliere un file manualmente.
3. Controlla l'esito dell'importazione e la data dell'ultimo aggiornamento. La cronologia mostra i nuovi ticket e i campi cambiati tra due importazioni.

Nell'header, **Dati aggiornati alle** indica la data e l'ora dell'ultima importazione XLSX riuscita. Ricaricare la coda lascia invariato il riferimento all'importazione.

La colonna facoltativa `TAG` alimenta il campo **TAG**. Con **GAR** il ticket mostra **In garanzia** in rosso. Con **NO GAR** o **NO_GAR** mostra **Non in garanzia** in giallo. I badge sono visibili nel dettaglio e in fondo alla sezione **ServiceNow** dell'anteprima.

## 2. Lavorare nel Quadro operativo

- Usa **Da lavorare**, **In evidenza** e **Le mie attività** per scegliere la vista di lavoro.
- Le card come **Aperti oggi** mostrano il conteggio dei ticket che soddisfano i criteri. Un clic mostra quei ticket nella coda e un secondo clic rimuove il filtro.
- Usa la ricerca libera per trovare corrispondenze anche parziali su numero ticket, **ID SOGEI**, **ID TCS** e sui campi ServiceNow disponibili nella vista, come descrizione, categoria, stato, gruppo assegnatario e assegnatario. L'ID SOGEI è ricercabile anche quando compare in **Contratti CI**. Nella coda puoi cercare anche il testo della prossima azione. La ricerca per ID è disponibile anche nell'elenco ticket e nello storico dei chiusi.
- Usa **Filtri** per restringere i risultati e le opzioni **MEV** e **Completati** per ampliare la ricerca.
- Seleziona un ticket per leggere l'anteprima con dati ServiceNow, prossima azione, SLA e BUG collegati. Nella sezione **ServiceNow**, **Contratti CI** compare subito prima di **TAG**. Apri il dettaglio per lavorare sul ticket e consultarne la timeline. Nel dettaglio operativo ServiceNow della modale, il titolo resta fisso mentre scorri.
- Seleziona **Nascondi anteprima** per mostrare **Stato** ServiceNow prima di **Condizione** e **Prossima azione** subito dopo. La coda usa tutta la larghezza e, su desktop, ha spazio per una riga in più prima di dover scorrere. In questa vista, un clic sulla riga apre direttamente il dettaglio.
- I ticket che passano da **Completato** ad **Attivo** hanno uno sfondo rosso. L'evidenziazione si basa sullo storico delle importazioni e rimane fino alla chiusura successiva. I ticket segnati manualmente **In evidenza** hanno uno sfondo giallo.
- Usa **Prendi in carico** per assegnare il ticket a te nell'applicativo. **Assegnato a** mostra il valore ServiceNow. **Assegnato a (applicativo)** mostra l'assegnazione operativa locale.

## 3. Gestire la prossima azione e i BUG

Nel dettaglio registra la prossima azione e, quando applicabile, il responsabile e la data del prossimo controllo. Usa **In evidenza** per ritrovare rapidamente un ticket in seguito. La timeline aiuta a ricostruire gli aggiornamenti importati e le attività operative.

Per un ticket importato puoi usare **Crea BUG su TCS e SOGEI** quando gli ambienti Azure DevOps sono configurati. La finestra di esito mostra gli ID disponibili e gli eventuali errori. Se un'operazione è riuscita solo in parte, usa **Completa collegamento TCS e SOGEI** per riprendere il collegamento. I link ai BUG compaiono nel ticket.

Il collegamento si completa quando l'app ha verificato il tag `SOGEI_<ID>` su TCS, il tag `TCS_<ID>` su SOGEI e la rimozione dei tag temporanei `NOVA_<UUID>` da entrambi. Gli altri tag vengono conservati. L'app verifica anche la **Severity** salvata su ciascun BUG usando la mappatura **Priorità → Severity** configurata per il progetto. Con i valori predefiniti, le priorità da 1 a 4 corrispondono a **1 - Critical**, **2 - High**, **3 - Medium** e **4 - Low**. Dopo la valutazione di L1, NOVA usa la Priorità risultante in ServiceNow anche quando Urgenza e Impatto hanno valori diversi.

Per includere le immagini, scaricale dal ticket ServiceNow e, nel dettaglio NOVA, usa **Aggiungi immagini da ServiceNow** prima di creare i BUG. Puoi caricare fino a otto file PNG, JPEG, GIF o WebP da 5 MB ciascuno. NOVA conserva i file nel database locale e li allega a entrambi i BUG. Se un invio fallisce, **Riprova collegamento** riprende la creazione e salta gli allegati già presenti.

### Controllare i tag e i dati DevOps

**Controlla TAG sui DevOps** mostra i tag mancanti e gli eventuali tag di controllo ancora presenti e registrati dall'app. Per un ticket operativo con entrambi i work item verificati, seleziona **Allinea TAG DevOps** nel riepilogo o nel dettaglio del ticket.

Il controllo confronta anche la garanzia con il **TAG** importato da ServiceNow. **NO GAR** richiede `NON_IN_GARANZIA` e **GAR** richiede `IN_GARANZIA` su TCS e SOGEI. L'allineamento aggiunge il tag atteso e rimuove quello di garanzia incompatibile. Per i ticket con **Gruppo Assegnatario = NOVA MEV ADS**, entrambi i tag di garanzia sono vietati; l'allineamento li rimuove.

Per verificare le modifiche apportate in ServiceNow dopo la creazione dei work item:

1. Importa l'ultimo XLSX ServiceNow e apri il **Quadro operativo**.
2. Seleziona **Controlla DATI sui DevOps**, accanto a **Controlla TAG sui DevOps**. Il controllo è in sola lettura e confronta i work item collegati in TCS e SOGEI con i dati importati da ServiceNow.
3. Nella modale **Controllo DATI DevOps**, confronta i valori attuali con quelli attesi. Per la **Severity**, la modale mostra la **Priorità ServiceNow** da cui deriva il valore atteso per ciascun progetto. Se il **Gruppo Assegnatario** è **NOVA MEV ADS**, il **Tipo di work item** atteso è **User Story**. Per gli altri gruppi, il controllo lascia il tipo com'è.
4. Seleziona **Allinea <numero ticket> a ServiceNow** per applicare le differenze mostrate per quel ticket. L'app rilegge i dati prima di scrivere su TCS e SOGEI, verifica l'esito e mostra eventuali differenze o errori ancora da risolvere.

Per un controllo dedicato alle MEV, seleziona **Controlla MEV su DevOps**. Il controllo è in sola lettura, considera i ticket il cui **Gruppo Assegnatario** è **NOVA MEV ADS** e segnala in una modale i work item collegati che non sono di tipo **User Story**. I ticket già allineati non compaiono nel riepilogo.

## 4. Leggere gli SLA

In **Impostazioni → Monitoraggio SLA**, seleziona il livello **Standard** o **Premium** applicabile al servizio e configura, per ciascuna priorità ServiceNow, la **Prima soglia** e il **Limite massimo** di TRRA e TROI. I valori sono in ore; **0** disattiva la relativa soglia. Se le soglie corrispondono ancora ai valori predefiniti, cambiando profilo vengono caricati i valori suggeriti per quel profilo. Le fasce predefinite, nel fuso **Europe/Rome**, sono **08:00–20:00** da lunedì a venerdì e **08:00–14:00** il sabato. Domenica e festività sono escluse dal conteggio delle ore lavorative. La categoria associata alla priorità seleziona il calendario TROI previsto dal profilo Premium.

| Indicatore | Regola operativa |
|---|---|
| **TRRA** | Parte dall'assegnazione osservata a L1 e prosegue in L2. Se il passaggio a L1 non è presente nello storico importato, l'app assume **apertura del ticket (`opened_at`)** come inizio del periodo in carico a L1. Il passaggio a **NOVA L3 ADS** termina il TRRA. |
| **TROI** | Parte all'ingresso osservato in **NOVA L3 ADS** e accumula tempo mentre il ticket è **Attivo** e in carico a quel gruppo interno. |
| **Sospeso** | Il conteggio è in pausa e rimane visibile il tempo accumulato, se disponibile. Il TRRA si sospende quando il gruppo interno è **SOGEI ADS**, anche se il ticket è **Attivo**. Il TROI riprende quando il ticket torna attivo in **NOVA L3 ADS**. |
| **Tempo residuo non calcolabile** | Manca un dato necessario. Controlla profilo SLA, categoria TROI, calendario e disponibilità della data di apertura o del passaggio iniziale nello storico importato. |

La regola di fallback TRRA usa `opened_at` quando l'import non rileva l'assegnazione iniziale a L1 (per esempio, il ticket compare già in L2). È una regola operativa configurabile in futuro: se cambierà la disponibilità o l'interpretazione dello storico ServiceNow, si potrà modificare il punto di partenza.

Nel riepilogo SLA, **Fonte inizio fase** distingue l’orario osservato all’import dalla data di apertura usata come stima. Un ticket assente da un file che ricompare in seguito conserva la sua fase SLA. Il conteggio usa i passaggi osservati e potrebbe non includere eventi avvenuti durante l’assenza. Prima soglia e limite massimo possono essere attivati separatamente.

Il residuo si riferisce alla **prima soglia** configurata per priorità e indicatore. Il badge è **giallo** quando è superata la prima soglia e **rosso** quando è superato il limite massimo. Se il ticket entra nel primo XLSX già assegnato a L3, l'app può mostrare il tempo osservato dalla prima importazione; per calcolare il residuo serve l'ora effettiva di ingresso in L3.

In **Impostazioni → Regole di lavoro → Gruppi della Coda** puoi rinominare, aggiungere e riordinare i gruppi. I gruppi iniziali sono **Da fare ora**, **Da presidiare** e **Da chiarire**. Più regole possono assegnare ticket allo stesso gruppo.

Quando selezioni un gruppo nella Coda di lavoro, i ticket sono suddivisi per regola operativa. Per esempio, una regola chiamata **Da testare su SVILUPPO** che assegna ticket a **Da fare ora** compare con quel nome sotto il gruppo, se ci sono ticket corrispondenti.

Nel blocco **Regole operative**, usa **Aggiungi criterio → Campo del ticket** per scegliere gli stessi campi e confronti disponibili in **Condizioni**. Combina i criteri con **Tutti (AND)** o **Almeno uno (OR)** e scegli un gruppo, una prossima azione suggerita o entrambi. La prima regola corrispondente si applica separatamente per ciascun risultato. Se hai registrato una prossima azione sul ticket, questa ha precedenza sul suggerimento automatico.

Per raggruppare le attese del distributore, crea in **Condizioni** una condizione con stato ServiceNow **Attesa Distributore**. In **Regole operative** combinala con **SLA → TROI → Sospeso** e **SLA → TROI → Prima soglia superata**, quindi seleziona **Da presidiare** come destinazione.

Lo SLA è **a rischio** quando restano più di zero e meno di **2 ore** al limite massimo configurato per la priorità ServiceNow e l'indicatore. Il limite raggiunto, il limite superato e lo SLA non calcolabile sono criteri distinti. La valutazione usa l'ultima fase dell'indicatore scelto, se in corso o sospesa. I ticket completati sono esclusi dai criteri SLA.

Nella **Coda di lavoro**, la tendina **Raggruppa per** elenca solo i gruppi salvati in **Gruppi della Coda**. Scegli un gruppo per visualizzare i ticket assegnati dalle regole operative. Senza un ordinamento di colonna esplicito, vengono prima i ticket con SLA in corso e meno tempo al limite massimo. Per tornare all’elenco completo, azzera i filtri.

Nell'anteprima, il titolo **SLA** apre il riepilogo delle fasi calcolate. Per ogni fase trovi stato, residuo o risultato rispetto alla soglia, tempo conteggiato e osservato, prima soglia e limite massimo. La prima osservazione e il numero di riaperture sono riepilogati sopra le fasi.

### Avvisi operativi

In **Impostazioni → Regole di avviso**, configura una regola combinando criteri SLA, campi del ticket, card, condizioni, riaperture, tempo trascorso o prossime azioni. **Campo del ticket** offre gli stessi campi e confronti di **Condizioni**. Per esempio, scegli **TROI → Prima soglia superata** per ricevere un avviso al superamento della prima soglia TROI.

La modale **Attenzione** raggruppa i ticket per regola. Gli avvisi di più regole vengono mostrati in sequenza, una modale alla volta. Gli avvisi compaiono all’accesso, al rilevamento di una nuova corrispondenza e ogni ora finché la condizione resta attiva. L’app controlla le regole circa ogni minuto durante la sessione e dopo un aggiornamento della coda. Dal riepilogo puoi aprire il dettaglio del ticket.

**Non mostrare più i promemoria** si applica al singolo ticket e alla singola regola. La preferenza è salvata nel browser per il tuo utente e silenzia i richiami orari e all’accesso. Se la condizione cessa e poi si verifica di nuovo, scatterà un nuovo avviso iniziale.

In **Coda di lavoro → Ticket Attenzionati**, il numero indica quanti ticket della vista corrente soddisfano almeno una regola di avviso. Il pulsante filtra la coda e mostra sotto ogni ticket i nomi delle regole corrispondenti. Premilo di nuovo per tornare alla vista precedente. Chiudere una modale o silenziare i promemoria lascia il ticket nell’elenco finché la condizione resta attiva.

## 5. Personalizzare le card

1. Apri **Impostazioni → Card** e scegli **Aggiungi card**. La nuova card compare in fondo e il cursore si posiziona sul nome.
2. Imposta i criteri e scegli come combinarli. **Tutti i criteri (AND)** richiede che siano soddisfatti tutti. **Almeno un criterio (OR)** richiede che ne sia soddisfatto almeno uno.
3. Scegli separatamente **Includi MEV** e **Includi completati**. Le opzioni sono disponibili per tutte le card. Una card senza criteri conta i ticket ammessi dalle opzioni di inclusione e dai filtri della coda.
4. Imposta **Colore**, **Sfondo**, **Dimensione** e **Riga**. **Colore** cambia l'accento della card. **Sfondo** colora sia la card sia le righe dei ticket che soddisfano i suoi criteri, anche quando la card è deselezionata. Usa **Sposta su** e **Sposta giù** per cambiare l'ordine tra le card della stessa riga, poi seleziona **Salva configurazione**. Su desktop una riga contiene fino a **5 card piccole**, **4 medie** o **3 grandi** della stessa taglia. La taglia cambia anche altezza e caratteri.

Per esempio, una card **Aperti oggi** usa **Aperto (data) → Uguale a → Data corrente**. Attiva le due opzioni di inclusione se vuoi contare tutte le aperture della giornata, compresi i MEV e i ticket già chiusi.

Per creare una card **Riaperti** o una condizione dedicata, apri rispettivamente **Impostazioni → Card** o **Impostazioni → Condizioni** e imposta **Riaperto → Uguale a → Sì**.

Con **Sfondo → Automatico**, le card **In evidenza** e **Riaperti** mantengono rispettivamente lo sfondo giallo e rosso. Se più card con uno sfondo esplicito corrispondono allo stesso ticket, nella coda prevale la prima card nell'ordine del Quadro operativo. Sulle righe, il rosso della riapertura ha la precedenza, seguito dal giallo di **In evidenza**.

**Ripristina valori predefiniti** apre una finestra di conferma. **Annulla** torna alle impostazioni. **Conferma ripristino** sostituisce le impostazioni salvate con i valori predefiniti e scarta le modifiche in corso.

## 6. Configurare i gruppi di gestione

In **Impostazioni → Gestione**, puoi modificare i gruppi **L1**, **L2** e **L3** o aggiungere gruppi come **Migrazione** e **Sogei**. Assegna un nome e combina criteri su **Gruppo assegnatario**, **Gruppo interno** e **Distributore**. Dopo il salvataggio, i gruppi sono disponibili nei filtri del Quadro operativo, con il conteggio dei ticket corrispondenti.


## Percorso per la presentazione

| Passaggio | Cosa mostrare |
|---|---|
| 1. Aggiornare la coda | Import XLSX e cronologia delle variazioni rilevate. |
| 2. Selezionare i ticket da lavorare | Quadro operativo, card **Aperti oggi**, filtri e anteprima ServiceNow. |
| 3. Gestire un ticket | Prossima azione, presa in carico, badge di garanzia, link TCS e SOGEI e controllo DATI DevOps. |
| 4. Leggere la priorità per SLA | Un TROI con residuo, uno sospeso e un caso con inizio fase assente dallo storico. |
| 5. Adattare il Quadro operativo | Card per i riaperti, sfondo, inclusioni indipendenti e anteprima delle tre taglie. |

Approfondimento sul ciclo di lavorazione e verifica. [Workflow operativo L2](L2_WORKFLOW.md)

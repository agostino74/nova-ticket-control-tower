import type { ReactNode } from "react";

function WorkflowPhase({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <section className="workflow-phase" aria-labelledby={`workflow-phase-${number}`}>
      <header><span aria-hidden="true">{String(number).padStart(2, "0")}</span><h2 id={`workflow-phase-${number}`}>{title}</h2></header>
      <div className="workflow-phase-body">{children}</div>
    </section>
  );
}

function TestOutcomes({ positive, negative, negativeTitle = "KO · Esito negativo" }: {
  positive: ReactNode;
  negative: ReactNode;
  negativeTitle?: string;
}) {
  return (
    <>
      <div className="workflow-arrow" aria-hidden="true" />
      <div className="workflow-decision">Esito del test?</div>
      <div className="workflow-branches">
        <section className="workflow-outcome workflow-ok">
          <h3>OK · Esito positivo</h3>
          <div className="workflow-outcome-body">{positive}</div>
        </section>
        <section className="workflow-outcome workflow-ko">
          <h3>{negativeTitle}</h3>
          <div className="workflow-outcome-body">{negative}</div>
        </section>
      </div>
    </>
  );
}

export function WorkflowPage() {
  return (
    <div className="workboard workflow-page">
      <header className="workflow-intro">
        <h1>Flusso operativo</h1>
        <p>Presidio NOVA · Dalla presa in carico alla chiusura su ServiceNow e DevOps</p>
      </header>
      <div className="workflow-phases">
        <WorkflowPhase number={1} title="Team L1 — Triage, classificazione e diagnosi">
          <div className="workflow-system-grid">
            <section>
              <h3>ServiceNow</h3>
              <p>Classificare la segnalazione, impostare la priorità e verificare campi, dati e informazioni.</p>
            </section>
            <ul>
              <li>Se servono informazioni, impostare <b>Attesa utente</b>.</li>
              <li>Se L1 risolve, documentare l’esito e impostare <b>Completato</b>.</li>
              <li>Per l’escalation, impostare il gruppo assegnatario <b>ASSISTENZA NOVA L2</b>.</li>
            </ul>
          </div>
        </WorkflowPhase>

        <WorkflowPhase number={2} title="Team L2 — Analisi e problem determination">
          <div className="workflow-system-grid">
            <section>
              <h3>ServiceNow</h3>
              <p>L2 è responsabile della segnalazione e del coordinamento. Durante l’analisi il ticket resta <b>Attivo</b>.</p>
            </section>
            <ul>
              <li>Se servono informazioni, impostare <b>Attesa utente</b>.</li>
              <li>Se L2 risolve, documentare l’esito e impostare <b>Completato</b>.</li>
              <li>Se serve una correzione applicativa, ingaggiare L3 (passo 3).</li>
            </ul>
          </div>
        </WorkflowPhase>

        <WorkflowPhase number={3} title="Team L2 — Escalation a L3 e apertura dei ticket DevOps">
          <p className="workflow-node">Su ServiceNow impostare il gruppo interno <b>ASSISTENZA NOVA L3</b>.</p>
          <div className="workflow-system-grid">
            <section>
              <h3>3.1 · DevOps SOGEI</h3>
              <p>Creare il ticket in stato <b>Active</b>, area <code>{"NOVA\\EXTRA\\ads2020"}</code>, con tag <code>TCS_Numero</code>.</p>
            </section>
            <section>
              <h3>3.2 · DevOps TCS</h3>
              <p>Creare il ticket in stato <b>New</b>, area <code>Ads_Nova</code>, con tag <code>SOGEI_Numero</code>.</p>
            </section>
          </div>
          <p className="workflow-node">Per i ticket DevOps usare l’iterazione <code>{"NOVA\\sogei\\Presidio_Nova"}</code> e i tag con il numero RITM, <code>IN_GARANZIA</code> o <code>NON_IN_GARANZIA</code>, <code>PRESIDIO_NOVA</code> e <code>SERVICE_NOW</code>.</p>
        </WorkflowPhase>

        <WorkflowPhase number={4} title="Team L3 — Analisi e correzione">
          <div className="workflow-system-grid">
            <section>
              <h3>DevOps TCS</h3>
              <p>Il referente L3 assegna l’owner e imposta <b>Active</b>. L3 analizza il difetto, corregge in sviluppo e imposta <b>Resolved</b> in attesa del test.</p>
            </section>
            <section>
              <h3>Passaggio a L2</h3>
              <p>L3 restituisce la correzione a L2 con le evidenze.</p>
            </section>
          </div>
        </WorkflowPhase>

        <WorkflowPhase number={5} title="Team L2 — Test in sviluppo">
          <p className="workflow-node">Eseguire il test quando il ticket DevOps TCS è <b>Resolved</b>.</p>
          <TestOutcomes positive={(
            <>
              <h4>DevOps TCS</h4><p>Impostare <b>Closed</b>.</p>
              <h4>ServiceNow</h4><p>Impostare <b>Attesa distribuzione</b> con distributore <b>Teleconsys</b>.</p>
              <p className="workflow-handoff">L3 prepara il pacchetto per il collaudo (passo 6).</p>
            </>
          )} negative={(
            <>
              <h4>DevOps TCS</h4><p>Impostare <b>Active</b> e rinviare il ticket a L3 per una nuova analisi e correzione (passo 4).</p>
            </>
          )} />
        </WorkflowPhase>

        <WorkflowPhase number={6} title="Team L3 e Service Manager — Pacchetto e rilascio in collaudo">
          <p className="workflow-node">L3 prepara il pacchetto, aggiunge il tag <code>Da rilasciare</code> su DevOps TCS ed esegue il push da sviluppo a collaudo IAC.</p>
          <div className="workflow-system-grid">
            <section>
              <h3>ServiceNow · L3</h3>
              <p>Per i ticket con tag <code>Da rilasciare</code>, impostare <b>Attesa distribuzione</b>, gruppo interno <b>SOGEI ADS</b> e distributore <b>SOGEI</b>.</p>
            </section>
            <section>
              <h3>Mail · Service Manager</h3>
              <p>Inviare la lista concordata dei ticket entro le 18:00 di lunedì e mercoledì.</p>
            </section>
          </div>
        </WorkflowPhase>

        <WorkflowPhase number={7} title="SOGEI — Rilascio in validazione">
          <p className="workflow-node">SOGEI esegue il push da collaudo IAC a validazione IAC.</p>
          <div className="workflow-system-grid">
            <section>
              <h3>DevOps SOGEI</h3>
              <p>Il ticket passa automaticamente a <b>Resolved</b>, pronto per il test.</p>
            </section>
            <section>
              <h3>ServiceNow · SOGEI</h3>
              <p>Impostare <b>Attesa distribuzione</b>, gruppo interno <b>NOVA L3 ADS</b> e distributore <b>Capgemini</b>.</p>
            </section>
          </div>
        </WorkflowPhase>

        <WorkflowPhase number={8} title="Team L2 — Verifica in validazione">
          <p className="workflow-node">L2 esegue la verifica tecnica in validazione IAC.</p>
          <p className="workflow-warning">In via transitoria, in attesa di autorizzazione, anche SOGEI può eseguire i test in validazione.</p>
          <TestOutcomes negativeTitle="10 · KO in validazione" positive={(
            <>
              <h4>DevOps SOGEI</h4><p>Impostare <b>Tested</b>.</p>
              <h4>ServiceNow</h4>
              <p>Impostare <b>Attivo</b>, assegnare a <b>ga_sogei@sogei.it</b> e inserire il commento «Test eseguito con esito positivo in ambiente di validazione».</p>
              <p className="workflow-handoff">SOGEI procede al rilascio in produzione (passo 9).</p>
            </>
          )} negative={(
            <>
              <h4>DevOps TCS e DevOps SOGEI · L2</h4>
              <p>Riaprire entrambi i ticket in stato <b>Active</b> e rinviare il difetto a L3.</p>
              <h4>Pacchetto · SOGEI</h4>
              <p>Escludere dal pacchetto l’ID con esito KO. Gli altri ticket proseguono verso la produzione.</p>
            </>
          )} />
        </WorkflowPhase>

        <WorkflowPhase number={9} title="SOGEI e Team L2 — Produzione e chiusura">
          <p className="workflow-node">SOGEI esegue il push da validazione a produzione e comunica via mail l’esito positivo a GA, con DL 1, DL 2 e DL 3 in copia.</p>
          <div className="workflow-system-grid">
            <section>
              <h3>DevOps SOGEI</h3><p>Il ticket passa automaticamente a <b>Closed</b>.</p>
            </section>
            <section>
              <h3>ServiceNow · L2</h3><p>Chiudere il ticket in <b>Completato</b> con gruppo interno <b>NOVA L3 ADS</b>.</p>
            </section>
            <section>
              <h3>DevOps TCS · L2</h3><p>Rimuovere il tag <code>Da rilasciare</code>.</p>
            </section>
            <section>
              <h3>Mail · Service Manager</h3><p>Inviare la comunicazione «Rilascio eseguito» ad Avvocatura.</p>
            </section>
          </div>
        </WorkflowPhase>
      </div>
      <p className="workflow-note">Durante tutto il flusso L1, con il supporto di L2, aggiorna l’utente e raccoglie le informazioni mancanti.</p>
    </div>
  );
}

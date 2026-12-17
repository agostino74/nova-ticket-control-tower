import type { ReactNode } from "react";

function WorkflowPhase({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <section className="workflow-phase" aria-labelledby={`workflow-phase-${number}`}>
      <header><span aria-hidden="true">{String(number).padStart(2, "0")}</span><h2 id={`workflow-phase-${number}`}>{title}</h2></header>
      <div className="workflow-phase-body">{children}</div>
    </section>
  );
}

function FlowArrow() {
  return <div className="workflow-arrow" aria-hidden="true" />;
}

function TestOutcomes({ positive, negative, unspecified = false }: {
  positive: ReactNode;
  negative: ReactNode;
  unspecified?: boolean;
}) {
  return (
    <>
      <FlowArrow />
      <div className="workflow-decision">Esito del test?</div>
      <div className="workflow-branches">
        <section className="workflow-outcome workflow-ok">
          <h3>OK · Esito positivo</h3>
          <div className="workflow-outcome-body">{positive}</div>
        </section>
        <section className={`workflow-outcome ${unspecified ? "workflow-unspecified" : "workflow-ko"}`}>
          <h3>KO · Esito negativo</h3>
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
        <p>Gestione ticket L2 / L3 / SOGEI · Test in sviluppo, rilascio e verifica finale</p>
      </header>
      <div className="workflow-phases">
        <WorkflowPhase number={1} title="Team L2 — Test in sviluppo (CALM)">
          <p className="workflow-node">Eseguire il test in sviluppo quando <b>Contratti CI</b> è valorizzato e il BUG DevOps TCS è in stato <b>Resolved</b>.</p>
          <TestOutcomes positive={(
            <>
              <h4>DevOps TCS</h4>
              <ul><li>Taggare lo sviluppatore e inserire <b>OK</b>.</li><li>Stato → <b>CLOSED</b></li></ul>
              <h4>DevOps SOGEI</h4>
              <ul><li>Taggare l’utente che ha aperto il bug.</li><li>Impostare lo stato <b>RESOLVED</b> in un secondo momento.</li></ul>
              <h4>ServiceNow</h4>
              <ul><li>Stato → <b>Attesa Distributore</b></li><li>Distributore → <b>Teleconsys Spa</b></li><li>Ticket distributore → <b>ID SOGEI</b></li></ul>
              <p className="workflow-handoff">Con esito OK, il bug passa al Team L3.</p>
            </>
          )} negative={(
            <>
              <h4>DevOps TCS</h4>
              <ul><li>Taggare lo sviluppatore e inserire <b>KO</b>.</li><li>Stato → <b>NEW</b></li></ul>
            </>
          )} />
        </WorkflowPhase>

        <WorkflowPhase number={2} title="Team L3 — Package e rilascio in collaudo">
          <p className="workflow-node">Preparare il package e rilasciarlo su collaudo IAC e collaudo integrato.</p>
          <FlowArrow />
          <div className="workflow-system-grid">
            <section><h3>DevOps TCS</h3><p>Aggiungere i tag <code>in_test_ads</code> e <code>Rilascio_GG_MM_AAAA</code>.</p></section>
            <section><h3>ServiceNow</h3><ul><li>Distributore: Teleconsys Spa → <b>SOGEI</b></li><li>Gruppo interno: NOVA L3 ADS → <b>SOGEI ADS</b></li></ul></section>
          </div>
          <FlowArrow />
          <p className="workflow-node">Notificare a SOGEI il rilascio da effettuare e inviare la mail interna.</p>
        </WorkflowPhase>

        <WorkflowPhase number={3} title="SOGEI — Rilascio in validazione e produzione">
          <p className="workflow-node">Alla ricezione della notifica, rilasciare in validazione e produzione.</p>
          <FlowArrow />
          <div className="workflow-system-grid">
            <section><h3>ServiceNow</h3><ul><li>Distributore: SOGEI → <b>CAPGEMINI</b></li><li>Gruppo interno: SOGEI ADS → <b>NOVA L3 ADS</b></li></ul></section>
            <p className="workflow-warning"><b>CAPGEMINI</b> è un valore da implementare.</p>
          </div>
        </WorkflowPhase>

        <WorkflowPhase number={4} title="Team L2 — Verifica in validazione">
          <p className="workflow-node">Individuare il ticket con Distributore = <b>CAPGEMINI</b>.</p>
          <FlowArrow />
          <p className="workflow-node">Testare il bug in ambiente di validazione.</p>
          <TestOutcomes unspecified positive={(
            <>
              <h4>DevOps SOGEI</h4><ul><li>Stato → <b>CLOSED</b></li></ul>
              <h4>ServiceNow</h4><ul><li>Stato → <b>COMPLETATO</b></li></ul>
            </>
          )} negative={<p>Gestione non specificata nel flusso fornito.</p>} />
        </WorkflowPhase>
      </div>
      <p className="workflow-warning"><strong>CLOSED su DevOps TCS dopo il test in sviluppo.</strong>{" "}
        Il ticket ServiceNow passa a <b>COMPLETATO</b> dopo l’esito positivo della verifica finale L2.</p>
    </div>
  );
}

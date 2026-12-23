import {
  NEXT_ACTION_CATEGORIES, NEXT_ACTION_CATEGORY_LABELS,
  DASHBOARD_CARD_COLORS, DEFAULT_DASHBOARD_CARDS, DEFAULT_QUEUE_CARDS, DEFAULT_TICKET_CONDITIONS,
  MAX_DASHBOARD_CARDS, MAX_DASHBOARD_CARD_RULES, OPERATIONAL_ELAPSED_FIELDS, SLA_MONITORING_STATES,
  type OperationalConfiguration, type WorkQueueGroup, type WorkRule,
} from "@nova/shared";
import { CriterionEditor } from "./DashboardCardSettings";
import { getWorkConfiguration } from "./operationalQueue";

const states = {
  targetExceeded: "Prima soglia superata",
  within: "Entro il limite (almeno 2 ore residue)",
  risk: "A rischio (meno di 2 ore residue)",
  reached: "Limite massimo raggiunto",
  exceeded: "Limite massimo superato",
  unavailable: "SLA non calcolabile",
};
const colors = { auto: "Automatico", blue: "Blu", red: "Rosso", yellow: "Giallo", green: "Verde" };
const elapsedLabels = {
  lastActivity: "Ultima attività registrata",
  serviceNowStatus: "Ingresso nello stato ServiceNow",
  operationalStatus: "Ingresso nello stato operativo",
};
const phaseLabels = { running: "In corso", paused: "Sospeso", finished: "Terminato" };

export function OperationalPrioritySettings({ configuration, onChange, alerts = false }: {
  configuration: OperationalConfiguration;
  alerts?: boolean;
  onChange: (rules: WorkRule[]) => void;
}) {
  const work = getWorkConfiguration(configuration);
  const rules: WorkRule[] = alerts ? configuration.alertRules ?? [] : work.rules;
  const conditions = configuration.ticketConditions ?? DEFAULT_TICKET_CONDITIONS;
  const references = {
    condition: conditions,
    card: [...(configuration.dashboardCards ?? DEFAULT_DASHBOARD_CARDS), ...(configuration.queueCards ?? DEFAULT_QUEUE_CARDS)],
  };
  const actions = [...new Set(work.rules.flatMap(({ suggestedAction }) => suggestedAction?.trim() ? [suggestedAction.trim()] : []))];
  return <section className="workboard-panel settings-card">
    <div className="card-title"><h2>{alerts ? "Regole di avviso" : "Regole operative"}</h2></div>
    <p className="settings-note">{alerts
      ? "La modale Attenzione raggruppa i ticket per regola e mostra una regola alla volta. Gli avvisi compaiono all’accesso, alla rilevazione di una nuova corrispondenza e ogni ora finché la condizione resta attiva. «Non mostrare più i promemoria» silenzia i richiami orari e all’accesso per quel ticket e quella regola."
      : "Assegna un gruppo, suggerisci una prossima azione o imposta entrambi. Per ogni risultato si applica la prima regola corrispondente. L’azione registrata dall’operatore ha precedenza sul suggerimento."}</p>
    {rules.map((rule, index) => {
      const update = (patch: Partial<WorkRule>) =>
        onChange(rules.map((item) => item.id === rule.id ? { ...item, ...patch } : item));
      const move = (offset: number) => {
        const reordered = [...rules];
        [reordered[index], reordered[index + offset]] = [reordered[index + offset], reordered[index]];
        onChange(reordered);
      };
      return <fieldset key={rule.id} className="dashboard-card-setting">
        <legend>{rule.label || (alerts ? "Nuovo avviso" : "Nuova priorità")}</legend>
        <div className="dashboard-card-setting-row">
          <label className="settings-field">Nome<input required maxLength={64} value={rule.label}
            onChange={(event) => update({ label: event.target.value })} /></label>
          {alerts && <label className="settings-field">Colore<select value={rule.color}
            onChange={(event) => update({ color: event.target.value as WorkRule["color"] })}>
            {DASHBOARD_CARD_COLORS.map((color) => <option key={color} value={color}>{colors[color]}</option>)}
          </select></label>}
          <label className="settings-field">Combinazione<select value={rule.match}
            onChange={(event) => update({ match: event.target.value as WorkRule["match"] })}>
            <option value="all">Tutti i criteri (AND)</option><option value="any">Almeno un criterio (OR)</option>
          </select></label>
        </div>
        {!alerts && <div className="dashboard-card-setting-row">
          <label className="settings-field">Gruppo di destinazione
            <select value={rule.groupId ?? ""} required={!rule.suggestedAction?.trim()}
              onChange={(event) => update({ groupId: event.target.value || undefined })}>
              <option value="">Nessun gruppo</option>
              {work.groups.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="settings-field">Prossima azione suggerita
            <input maxLength={1000} value={rule.suggestedAction ?? ""} required={!rule.groupId}
              onChange={(event) => update({ suggestedAction: event.target.value || undefined })} />
          </label>
          <label className="settings-field">Categoria dell’azione
            <select value={rule.actionCategory ?? ""} disabled={!rule.suggestedAction?.trim()}
              onChange={(event) => update({ actionCategory: (event.target.value || undefined) as WorkRule["actionCategory"] })}>
              <option value="">Nessuna categoria</option>
              {NEXT_ACTION_CATEGORIES.map((category) => <option key={category} value={category}>{NEXT_ACTION_CATEGORY_LABELS[category]}</option>)}
            </select>
          </label>
        </div>}
        {rule.criteria.map((criterion, position) => {
          const change = (value: typeof criterion) => update({
            criteria: rule.criteria.map((item, i) => i === position ? value : item),
          });
          const remove = () => update({
            criteria: rule.criteria.filter((_, i) => i !== position),
          });
          if (criterion.field === "condition" || criterion.field === "card" || criterion.field === "nextAction") {
            const options = criterion.field === "nextAction" ? actions.map((text) => ({ id: text, label: text }))
              : references[criterion.field];
            const label = criterion.field === "condition" ? "Condizione" : criterion.field === "card" ? "Card" : "Prossima azione";
            return <div key={position} className="dashboard-card-setting-row">
              <label className="settings-field">{label}
                <select required={criterion.field !== "nextAction"} value={criterion.value}
                  onChange={(event) => change({ ...criterion, value: event.target.value })}>
                  <option value="">{criterion.field === "nextAction" ? "Nessuna prossima azione" : "Seleziona"}</option>
                  {criterion.value && !options.some(({ id }) => id === criterion.value) &&
                    <option value={criterion.value}>{criterion.value} (non più configurato)</option>}
                  {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <button type="button" className="button button-secondary" onClick={remove}>Rimuovi criterio</button>
            </div>;
          }
          if (criterion.field === "reopened" && (criterion.operator === "equals" || criterion.operator === "not_equals")) {
            return <div key={position} className="dashboard-card-setting-row">
              <label className="settings-field">Ticket riaperto
                <select value={criterion.operator === "equals" ? criterion.value : criterion.value === "1" ? "0" : "1"}
                  onChange={(event) => change({ field: "reopened", operator: "equals", value: event.target.value })}>
                  <option value="1">Sì</option><option value="0">No</option>
                </select>
              </label>
              <button type="button" className="button button-secondary" onClick={remove}>Rimuovi criterio</button>
            </div>;
          }
          if (criterion.field !== "sla" && criterion.field !== "slaPhase" && criterion.field !== "elapsedHours") {
            return <CriterionEditor key={position} criterion={criterion} references={references} allowReferences={false} hideReopened
              onChange={change} onRemove={remove} />;
          }
          return <div key={position} className="dashboard-card-setting-row">
            {criterion.field === "sla" || criterion.field === "slaPhase" ? <>
              <label className="settings-field">Indicatore SLA<select value={criterion.indicator}
                onChange={(event) => change({ ...criterion, indicator: event.target.value as "TRRA" | "TROI" })}>
                <option>TRRA</option><option>TROI</option>
              </select></label>
              <label className="settings-field">Criterio SLA<select value={criterion.field === "slaPhase" ? `phase-${criterion.value}` : criterion.value}
                onChange={(event) => {
                  const value = event.target.value;
                  change(value.startsWith("phase-")
                    ? { field: "slaPhase", indicator: criterion.indicator, value: value.slice(6) as keyof typeof phaseLabels }
                    : { field: "sla", indicator: criterion.indicator, value: value as keyof typeof states });
                }}>
                <optgroup label="Soglia">
                  {SLA_MONITORING_STATES.map((state) => <option key={state} value={state}>{states[state]}</option>)}
                </optgroup>
                <optgroup label="Stato della fase">
                  {Object.entries(phaseLabels).map(([state, label]) => <option key={state} value={`phase-${state}`}>{label}</option>)}
                </optgroup>
              </select></label>
            </> : <>
              <label className="settings-field">Tempo trascorso da
                <select value={criterion.from} onChange={(event) => change({
                  ...criterion, from: event.target.value as keyof typeof elapsedLabels,
                })}>
                  {OPERATIONAL_ELAPSED_FIELDS.map((field) => <option key={field} value={field}>{elapsedLabels[field]}</option>)}
                </select>
              </label>
              <label className="settings-field">Almeno (ore)
                <input type="number" min={0} max={720} step="any" required
                  value={Number.isFinite(criterion.value) ? criterion.value : ""}
                  onChange={(event) => change({ ...criterion, value: event.target.valueAsNumber })} />
              </label>
            </>}
            <button type="button" className="button button-secondary" onClick={remove}>Rimuovi criterio</button>
          </div>;
        })}
        <div className="dashboard-card-setting-row">
          <label className="settings-field">Aggiungi criterio<select value="" required={rule.criteria.length === 0}
            disabled={rule.criteria.length >= MAX_DASHBOARD_CARD_RULES}
            onChange={(event) => {
              const value = event.target.value;
              if (!value) return;
              const defaults: Record<string, WorkRule["criteria"][number]> = {
                sla: { field: "sla", indicator: "TRRA", value: "risk" },
                nextAction: { field: "nextAction", value: "" },
                elapsed: { field: "elapsedHours", from: "lastActivity", value: 8 },
                reopened: { field: "reopened", operator: "equals", value: "1" },
                condition: { field: "condition", value: "" },
                card: { field: "card", value: "" },
                field: { field: "servicenow_status", operator: "equals", value: "" },
              };
              const criterion = defaults[value];
              update({ criteria: [...rule.criteria, criterion] });
            }}>
            <option value="">Scegli criterio</option><option value="sla">SLA</option>
            <option value="nextAction">Prossima azione</option>
            <option value="condition">Condizione</option>
            <option value="reopened">Ticket riaperto</option>
            <option value="elapsed">Tempo trascorso (ore)</option>
            <option value="card">Card</option>
            <option value="field">Campo del ticket</option>
          </select></label>
          <button type="button" className="button button-secondary" disabled={index === 0} onClick={() => move(-1)}>Sposta su</button>
          <button type="button" className="button button-secondary" disabled={index === rules.length - 1} onClick={() => move(1)}>Sposta giù</button>
          <button type="button" className="button button-secondary" onClick={() => onChange(rules.filter(({ id }) => id !== rule.id))}>Rimuovi regola</button>
        </div>
      </fieldset>;
    })}
    <button type="button" className="button button-secondary" disabled={rules.length >= (alerts ? MAX_DASHBOARD_CARDS : 64)}
      onClick={() => onChange([...rules, {
        id: crypto.randomUUID(), label: alerts ? "Nuovo avviso" : "Nuova priorità", color: "red", match: "all",
        criteria: [],
      }])}>{alerts ? "Aggiungi regola di avviso" : "Aggiungi regola operativa"}</button>
  </section>;
}

export function WorkQueueGroupSettings({ groups, rules, onChange }: {
  groups: WorkQueueGroup[];
  rules: WorkRule[];
  onChange: (groups: WorkQueueGroup[]) => void;
}) {
  return <section className="workboard-panel settings-card">
    <div className="card-title"><h2>Gruppi della Coda</h2></div>
    <p className="settings-note">Imposta i nomi, i colori e l’ordine dei gruppi mostrati nella Coda di lavoro.</p>
    {groups.map((group, index) => {
      const update = (patch: Partial<WorkQueueGroup>) =>
        onChange(groups.map((item) => item.id === group.id ? { ...item, ...patch } : item));
      const move = (offset: number) => {
        const reordered = groups.slice();
        [reordered[index], reordered[index + offset]] = [reordered[index + offset], reordered[index]];
        onChange(reordered);
      };
      const inUse = rules.some(({ groupId }) => groupId === group.id);
      return <div key={group.id} className="dashboard-card-setting-row">
        <label className="settings-field">Nome gruppo<input required maxLength={64} value={group.label}
          onChange={(event) => update({ label: event.target.value })} /></label>
        <label className="settings-field">Colore<select value={group.color}
          onChange={(event) => update({ color: event.target.value as WorkQueueGroup["color"] })}>
          {DASHBOARD_CARD_COLORS.map((color) => <option key={color} value={color}>{colors[color]}</option>)}
        </select></label>
        <button type="button" className="button button-secondary" disabled={index === 0} onClick={() => move(-1)}>Sposta su</button>
        <button type="button" className="button button-secondary" disabled={index === groups.length - 1} onClick={() => move(1)}>Sposta giù</button>
        <button type="button" className="button button-secondary" disabled={inUse}
          title={inUse ? "Il gruppo è assegnato a una regola" : undefined}
          onClick={() => onChange(groups.filter(({ id }) => id !== group.id))}>Rimuovi gruppo</button>
      </div>;
    })}
    <button type="button" className="button button-secondary" disabled={groups.length >= 64}
      onClick={() => onChange([...groups, { id: crypto.randomUUID(), label: "Nuovo gruppo", color: "auto" }])}>Aggiungi gruppo</button>
  </section>;
}

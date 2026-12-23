import { useId } from "react";
import {
  EMPTY_TICKET_CONDITION, getTicketConditionCriteria, isSharedConditionCriterion, MAX_DASHBOARD_CARD_RULES,
  MAX_TICKET_CONDITIONS, STATUS_LABELS, TICKET_STATUSES,
  type TicketConditionCriterion, type TicketConditionCriterionWithValue, type TicketStatus,
  type TicketConditionRule,
  type LegacyTicketConditionCriterion, type DashboardCardConfiguration, type DashboardCardRule,
} from "@nova/shared";
import { CriterionColumnOptions, CriterionEditor } from "./DashboardCardSettings";

const criterionLabels = {
  status: "Stato ServiceNow",
  distributor: "Distributore",
  assignmentGroup: "Gruppo assegnatario",
  internalGroup: "Gruppo interno",
  tcsState: "Stato DevOps TCS",
  assignedTo: "Assegnato a",
  contractsCi: "Contratti CI",
  l2Status: "Stato monitoraggio L2",
  minHoursInStatus: "Ore minime nello stato ServiceNow",
  minHoursInL2Status: "Ore minime nello stato L2",
} satisfies Record<LegacyTicketConditionCriterion["field"], string>;

function newCriterion(field: LegacyTicketConditionCriterion["field"]): TicketConditionCriterionWithValue {
  switch (field) {
    case "assignedTo":
    case "contractsCi": return { field, value: "not_empty" };
    case "l2Status": return { field, value: [] };
    case "minHoursInStatus":
    case "minHoursInL2Status": return { field, value: 0 };
    default: return { field, value: "" };
  }
}

function CriterionValue({ criterion, onChange }: {
  criterion: TicketConditionCriterionWithValue;
  onChange: (criterion: TicketConditionCriterion) => void;
}) {
  const statusOptionsId = useId();
  const { field, value } = criterion;
  switch (field) {
    case "assignedTo":
    case "contractsCi": return null;
    case "status":
      return <>
        <input required maxLength={255} list={statusOptionsId} value={value}
          onChange={(event) => onChange({ field, value: event.target.value })} />
        <datalist id={statusOptionsId}>
          {["Attivo", "Attesa Utente", "Attesa Distributore", "Completato"].map((status) =>
            <option key={status} value={status} />)}
        </datalist>
      </>;
    case "l2Status":
      return <select multiple required value={value} onChange={(event) =>
        onChange({ field, value: Array.from(event.target.selectedOptions, (option) => option.value as TicketStatus) })}>
        {TICKET_STATUSES.map((status) => <option key={status} value={status}>{STATUS_LABELS[status]}</option>)}
      </select>;
    case "minHoursInStatus":
    case "minHoursInL2Status":
      return <input type="number" required min={0} max={720} step="any"
        value={Number.isNaN(value) ? "" : value}
        onChange={(event) => onChange({ field, value: event.target.valueAsNumber })} />;
    default:
      return <input required maxLength={255} value={value}
        onChange={(event) => onChange({ field, value: event.target.value })} />;
  }
}

const defaultCriterion: DashboardCardRule = { field: "servicenow_status", operator: "equals", value: "" };

export function TicketConditionSettings({ rules, cards, onChange }: {
  rules: TicketConditionRule[];
  cards: DashboardCardConfiguration[];
  onChange: (update: (current: TicketConditionRule[]) => TicketConditionRule[]) => void;
}) {
  const references = { card: cards.map(({ id, label }) => ({ id, label: label.trim() || "Nuova card" })) };
  const moveRule = (id: string, offset: -1 | 1) => onChange((current) => {
    const index = current.findIndex((rule) => rule.id === id);
    const destination = index + offset;
    if (index < 0 || destination < 0 || destination >= current.length) return current;
    const ordered = [...current];
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    return ordered;
  });

  return (
    <section className="workboard-panel settings-card" aria-labelledby="ticket-conditions-title">
      <div className="card-title"><h2 id="ticket-conditions-title">Condizioni</h2></div>
      <p className="settings-note">
        Si applica la prima condizione i cui criteri corrispondono secondo la combinazione scelta.
        I criteri «Qualsiasi» non pongono vincoli. Se tutti i criteri sono «Qualsiasi», la condizione vale per tutti i ticket.
        Se nessuna condizione corrisponde, il badge mostra lo stato ServiceNow.
      </p>
      <div className="dashboard-card-settings">
        {rules.map((rule, index) => {
          const criteria = getTicketConditionCriteria(rule);
          const updateRule = (update: (item: TicketConditionRule) => TicketConditionRule) => onChange((current) =>
            current.map((item) => item.id === rule.id ? update(item) : item));
          return (
            <fieldset className="dashboard-card-setting" key={rule.id}>
              <legend>{rule.label.trim() || "Nuova condizione"}</legend>
              <div className="dashboard-card-setting-row">
                <label className="settings-field">
                  <span>Testo del badge</span>
                  <input required maxLength={64} value={rule.label}
                    onChange={(event) => {
                      const label = event.target.value;
                      updateRule((item) => ({ ...item, label }));
                    }} />
                </label>
                <label className="settings-field">
                  <span>Combinazione</span>
                  <select value={rule.match ?? "all"} disabled={criteria.length < 2}
                    onChange={(event) => {
                      const match = event.target.value === "any" ? "any" : "all";
                      updateRule((item) => ({ ...item, match }));
                    }}>
                    <option value="all">Tutti i criteri (AND)</option>
                    <option value="any">Almeno un criterio (OR)</option>
                  </select>
                </label>
              </div>
              {criteria.map((criterion, position) => {
                const updateCriterion = (updated: TicketConditionCriterion) => updateRule((item) => ({
                  ...item, criteria: getTicketConditionCriteria(item).map((entry, index) => index === position ? updated : entry),
                }));
                const removeCriterion = () => updateRule((item) => ({
                  ...item, criteria: getTicketConditionCriteria(item).filter((_, index) => index !== position),
                }));
                if (isSharedConditionCriterion(criterion)) return (
                  <CriterionEditor key={position} criterion={criterion} references={references} allowReferences={false}
                    onChange={(updated) => { if (updated.field !== "condition") updateCriterion(updated); }}
                    onRemove={criteria.length > 1 ? removeCriterion : undefined} />
                );
                const { field } = criterion;
                const checksPresence = field === "assignedTo" || field === "contractsCi";
                return (
                  <div className="dashboard-card-setting-row" key={position}>
                    <label className="settings-field">
                      <span>Colonna</span>
                      <select value="legacy" onChange={(event) => {
                        const selected = event.target.value as DashboardCardRule["field"] | "card";
                        updateCriterion(selected === "card" ? { field: "card", value: "" }
                          : { field: selected, operator: "equals", value: selected === "highlighted" || selected === "reopened" ? "1" : "" });
                      }}>
                        <option value="legacy">{criterionLabels[field]} (criterio esistente)</option>
                        <CriterionColumnOptions references={references} allowReferences={false} />
                      </select>
                    </label>
                    <label className="settings-field">
                      <span>{checksPresence ? criterionLabels[field] : "Confronto"}</span>
                      <select value={criterion.value === null ? criterion.operator ?? "any" : checksPresence ? criterion.value : "specific"}
                        onChange={(event) => {
                          const option = event.target.value;
                          if (option === "any") updateCriterion({ field, value: null });
                          else if (checksPresence) updateCriterion({ field, value: option === "empty" ? "empty" : "not_empty" });
                          else if (option === "empty") updateCriterion({ field, value: null, operator: "empty" });
                          else updateCriterion(newCriterion(field));
                        }}>
                        <option value="any">Qualsiasi</option>
                        <option value="empty">Vuoto</option>
                        {checksPresence ? <option value="not_empty">Valorizzato</option>
                          : <option value="specific">Valore specifico</option>}
                      </select>
                    </label>
                    {!checksPresence && criterion.value !== null && <label className="settings-field">
                      <span>{criterionLabels[field]}</span>
                      <CriterionValue criterion={criterion} onChange={updateCriterion} />
                    </label>}
                    <button className="button button-secondary" type="button" disabled={criteria.length === 1}
                      onClick={removeCriterion}>Rimuovi criterio</button>
                  </div>
                );
              })}
              <div className="dashboard-card-setting-row">
                <button className="button button-secondary" type="button" disabled={criteria.length >= MAX_DASHBOARD_CARD_RULES}
                  onClick={() => updateRule((item) => ({
                    ...item, criteria: [...getTicketConditionCriteria(item), defaultCriterion],
                  }))}>Aggiungi criterio</button>
                <button className="button button-secondary" type="button" disabled={index === 0}
                  onClick={() => moveRule(rule.id, -1)}>Sposta su</button>
                <button className="button button-secondary" type="button" disabled={index === rules.length - 1}
                  onClick={() => moveRule(rule.id, 1)}>Sposta giù</button>
                <button className="button button-secondary" type="button"
                  onClick={() => onChange((current) => current.filter(({ id }) => id !== rule.id))}>Rimuovi condizione</button>
              </div>
            </fieldset>
          );
        })}
        <button className="button button-secondary" type="button" disabled={rules.length >= MAX_TICKET_CONDITIONS}
          onClick={() => {
            const id = `condition-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
            onChange((current) => [...current, {
              ...EMPTY_TICKET_CONDITION, id, label: "", criteria: [defaultCriterion],
            }]);
          }}>Aggiungi condizione</button>
      </div>
    </section>
  );
}

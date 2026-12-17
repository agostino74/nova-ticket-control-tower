import {
  MAX_DASHBOARD_CARD_RULES,
  MAX_NEXT_ACTION_RULES,
  NEXT_ACTION_CATEGORIES,
  NEXT_ACTION_CATEGORY_LABELS,
  type DashboardCardConfiguration,
  type NextActionCategory,
  type NextActionRule,
  type TicketConditionRule,
} from "@nova/shared";
import { CriterionEditor } from "./DashboardCardSettings";

export function NextActionSettings({ actions, conditions, cards, onChange }: {
  actions: NextActionRule[];
  conditions: TicketConditionRule[];
  cards: DashboardCardConfiguration[];
  onChange: (update: (actions: NextActionRule[]) => NextActionRule[]) => void;
}) {
  const updateAction = (id: string, update: (action: NextActionRule) => NextActionRule) =>
    onChange((current) => current.map((action) => action.id === id ? update(action) : action));
  const moveAction = (id: string, offset: -1 | 1) => onChange((current) => {
    const index = current.findIndex((action) => action.id === id);
    const destination = index + offset;
    if (index < 0 || destination < 0 || destination >= current.length) return current;
    const ordered = [...current];
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    return ordered;
  });
  const references = {
    condition: conditions.map(({ id, label }) => ({ id, label: label.trim() || "Nuova condizione" })),
    card: cards.map(({ id, label }) => ({ id, label: label.trim() || "Nuova card" })),
  };

  return (
    <section className="workboard-panel settings-card" aria-labelledby="next-actions-title">
      <div className="card-title"><h2 id="next-actions-title">Prossime azioni</h2></div>
      <p className="settings-note">Si applica la prima azione automatica che soddisfa i criteri. Se nessuna regola corrisponde, si usa la nota inserita dall’utente.</p>
      <div className="dashboard-card-settings">
        {actions.map((action, index) => (
          <fieldset className="dashboard-card-setting" key={action.id}>
            <legend>Azione {index + 1}</legend>
            <label className="settings-field">
              <span>Prossima azione automatica</span>
              <textarea required rows={2} maxLength={1000} value={action.text}
                onChange={(event) => updateAction(action.id, (current) => ({ ...current, text: event.target.value }))} />
            </label>
            <div className="dashboard-card-setting-row">
              <label className="settings-field">
                <span>Categoria</span>
                <select value={action.category ?? ""} onChange={(event) => updateAction(action.id, (current) => ({
                  ...current, category: (event.target.value || undefined) as NextActionCategory | undefined,
                }))}>
                  <option value="">Senza categoria</option>
                  {NEXT_ACTION_CATEGORIES.map((category) => <option key={category} value={category}>{NEXT_ACTION_CATEGORY_LABELS[category]}</option>)}
                </select>
              </label>
              <label className="settings-field">
                <span>Combinazione</span>
                <select value={action.match} disabled={action.rules.length < 2}
                  onChange={(event) => updateAction(action.id, (current) => ({
                    ...current, match: event.target.value === "any" ? "any" : "all",
                  }))}>
                  <option value="all">Tutti i criteri (AND)</option>
                  <option value="any">Almeno un criterio (OR)</option>
                </select>
              </label>
            </div>
            {action.rules.map((criterion, position) => (
              <CriterionEditor key={position} criterion={criterion} references={references}
                onChange={(updated) => updateAction(action.id, (current) => ({
                  ...current, rules: current.rules.map((rule, ruleIndex) => ruleIndex === position ? updated : rule),
                }))}
                onRemove={action.rules.length > 1 ? () => updateAction(action.id, (current) => ({
                  ...current, rules: current.rules.filter((_, ruleIndex) => ruleIndex !== position),
                })) : undefined} />
            ))}
            <div className="dashboard-card-setting-row">
              <button type="button" className="button button-secondary" disabled={action.rules.length >= MAX_DASHBOARD_CARD_RULES}
                onClick={() => updateAction(action.id, (current) => ({
                  ...current, rules: [...current.rules, { field: "servicenow_status", operator: "equals", value: "" }],
                }))}>Aggiungi criterio</button>
              <button type="button" className="button button-secondary" disabled={index === 0}
                onClick={() => moveAction(action.id, -1)}>Sposta su</button>
              <button type="button" className="button button-secondary" disabled={index === actions.length - 1}
                onClick={() => moveAction(action.id, 1)}>Sposta giù</button>
              <button type="button" className="button button-secondary"
                onClick={() => onChange((current) => current.filter(({ id }) => id !== action.id))}>Rimuovi azione</button>
            </div>
          </fieldset>
        ))}
        <button type="button" className="button button-secondary" disabled={actions.length >= MAX_NEXT_ACTION_RULES}
          onClick={() => {
            const id = `action-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
            onChange((current) => [...current, {
              id, text: "", match: "all", rules: [{ field: "condition", value: "" }],
            }]);
          }}>Aggiungi prossima azione</button>
      </div>
    </section>
  );
}

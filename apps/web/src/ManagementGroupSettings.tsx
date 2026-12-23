import { MANAGEMENT_GROUP_FIELDS, MAX_DASHBOARD_CARD_RULES, MAX_MANAGEMENT_GROUPS, type ManagementGroup } from "@nova/shared";

const fieldLabels = {
  assignment_group: "Gruppo assegnatario",
  internal_group: "Gruppo interno",
  distributor: "Distributore",
} as const;
const operators = [
  { value: "equals", label: "Uguale a" },
  { value: "empty", label: "Vuoto" },
  { value: "not_null", label: "Valorizzato" },
  { value: "or", label: "Uno dei valori (OR)" },
  { value: "and", label: "Contiene tutti i valori (AND)" },
] as const;
const newCriterion: ManagementGroup["criteria"][number] = { field: "assignment_group", operator: "equals", value: "" };

export function ManagementGroupSettings({ groups, onChange }: {
  groups: ManagementGroup[];
  onChange: (update: (groups: ManagementGroup[]) => ManagementGroup[]) => void;
}) {
  const moveGroup = (id: string, offset: -1 | 1) => onChange((current) => {
    const index = current.findIndex((group) => group.id === id);
    const destination = index + offset;
    if (index < 0 || !current[destination]) return current;
    const ordered = [...current];
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    return ordered;
  });

  return (
    <section className="workboard-panel settings-card" aria-labelledby="management-groups-title">
      <div className="card-title"><h2 id="management-groups-title">Gestione</h2></div>
      <p className="settings-note">I gruppi configurati compaiono nei filtri del Quadro operativo. Per confrontare più valori nello stesso criterio, separali con virgole.</p>
      <div className="dashboard-card-settings">
        {groups.map((group, index) => {
          const updateGroup = (update: (item: ManagementGroup) => ManagementGroup) =>
            onChange((current) => current.map((item) => item.id === group.id ? update(item) : item));
          return (
            <fieldset className="dashboard-card-setting" key={group.id}>
              <legend>{group.label.trim() || "Nuovo gruppo"}</legend>
              <div className="dashboard-card-setting-row">
                <label className="settings-field">
                  <span>Nome del gruppo</span>
                  <input required maxLength={64} value={group.label}
                    onChange={(event) => {
                      const label = event.target.value;
                      updateGroup((item) => ({ ...item, label }));
                    }} />
                </label>
                <label className="settings-field">
                  <span>Combinazione</span>
                  <select value={group.match} disabled={group.criteria.length < 2}
                    onChange={(event) => {
                      const match = event.target.value === "any" ? "any" : "all";
                      updateGroup((item) => ({ ...item, match }));
                    }}>
                    <option value="all">Tutti i criteri (AND)</option>
                    <option value="any">Almeno un criterio (OR)</option>
                  </select>
                </label>
              </div>
              {group.criteria.map((criterion, position) => {
                const updateCriterion = (patch: Partial<typeof criterion>) => updateGroup((item) => ({
                  ...item, criteria: item.criteria.map((entry, i) => i === position ? { ...entry, ...patch } : entry),
                }));
                return (
                  <div className="dashboard-card-setting-row" key={position}>
                    <label className="settings-field">
                      <span>Colonna</span>
                      <select value={criterion.field} onChange={(event) =>
                        updateCriterion({ field: event.target.value as typeof criterion.field })}>
                        {MANAGEMENT_GROUP_FIELDS.map((field) => <option key={field} value={field}>{fieldLabels[field]}</option>)}
                      </select>
                    </label>
                    <label className="settings-field">
                      <span>Operatore</span>
                      <select value={criterion.operator} onChange={(event) =>
                        updateCriterion({ operator: event.target.value as typeof criterion.operator })}>
                        {operators.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    {criterion.operator !== "not_null" && criterion.operator !== "empty" && <label className="settings-field">
                      <span>Valore</span>
                      <input maxLength={255} required={criterion.operator !== "equals"} value={criterion.value}
                        onChange={(event) => updateCriterion({ value: event.target.value })} />
                    </label>}
                    <button className="button button-secondary" type="button" disabled={group.criteria.length === 1}
                      onClick={() => updateGroup((item) => ({
                        ...item, criteria: item.criteria.filter((_, i) => i !== position),
                      }))}>Rimuovi criterio</button>
                  </div>
                );
              })}
              <div className="dashboard-card-setting-row">
                <button className="button button-secondary" type="button" disabled={group.criteria.length >= MAX_DASHBOARD_CARD_RULES}
                  onClick={() => updateGroup((item) => ({ ...item, criteria: [...item.criteria, newCriterion] }))}>Aggiungi criterio</button>
                <button className="button button-secondary" type="button" disabled={index === 0}
                  onClick={() => moveGroup(group.id, -1)}>Sposta su</button>
                <button className="button button-secondary" type="button" disabled={index === groups.length - 1}
                  onClick={() => moveGroup(group.id, 1)}>Sposta giù</button>
                <button className="button button-secondary" type="button"
                  onClick={() => onChange((current) => current.filter(({ id }) => id !== group.id))}>Rimuovi gruppo</button>
              </div>
            </fieldset>
          );
        })}
        <button className="button button-secondary" type="button" disabled={groups.length >= MAX_MANAGEMENT_GROUPS}
          onClick={() => {
            const id = `group-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
            onChange((current) => [...current, { id, label: "", match: "all", criteria: [newCriterion] }]);
          }}>Aggiungi gruppo</button>
      </div>
    </section>
  );
}

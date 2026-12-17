import type { ServiceSlaConfiguration } from "@nova/shared";

const priorities = ["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"];

export function ServiceSlaSettings({ config, onChange }: {
  config: ServiceSlaConfiguration;
  onChange: (update: (current: ServiceSlaConfiguration) => ServiceSlaConfiguration) => void;
}) {
  const update = (patch: Partial<ServiceSlaConfiguration>) => onChange((current) => ({ ...current, ...patch }));
  return (
    <section className="workboard-panel settings-card">
      <div className="card-title"><h2>SLA dagli import ServiceNow</h2></div>
      <p className="settings-note">Il calcolo usa l’orario del primo import che mostra ciascun passaggio. Le fasce lavorative sono nel fuso Europe/Rome. Domenica e festività sono escluse dal conteggio delle ore lavorative.</p>
      <div className="settings-grid">
        <label className="settings-field">
          <span>Livello di prestazione</span>
          <select value={config.profile} onChange={(event) => update({ profile: event.target.value as ServiceSlaConfiguration["profile"] })}>
            <option value="unconfirmed">Da confermare</option>
            <option value="standard">Standard</option><option value="premium">Premium</option>
          </select>
        </label>
        <label className="settings-field">
          <span>Inizio fascia lunedì–venerdì</span>
          <input type="time" value={config.workStart} required={Boolean(config.workEnd)}
            onChange={(event) => update({ workStart: event.target.value })} />
        </label>
        <label className="settings-field">
          <span>Fine fascia lunedì–venerdì</span>
          <input type="time" value={config.workEnd} required={Boolean(config.workStart)}
            onChange={(event) => update({ workEnd: event.target.value })} />
        </label>
        <label className="settings-field">
          <span>Inizio fascia sabato</span>
          <input type="time" value={config.saturdayStart} required={Boolean(config.saturdayEnd)}
            onChange={(event) => update({ saturdayStart: event.target.value })} />
        </label>
        <label className="settings-field">
          <span>Fine fascia sabato</span>
          <input type="time" value={config.saturdayEnd} required={Boolean(config.saturdayStart)}
            onChange={(event) => update({ saturdayEnd: event.target.value })} />
        </label>
        <label className="settings-field">
          <span>Festività</span>
          <input defaultValue={config.holidays.join(", ")} key={config.holidays.join(",")} placeholder="AAAA-MM-GG, AAAA-MM-GG"
            onBlur={(event) => update({ holidays: event.target.value.split(",").map((date) => date.trim()).filter(Boolean) })} />
        </label>
      </div>
      <h3 className="settings-subheading">Categorie TROI</h3>
      <p className="settings-note">Imposta la corrispondenza solo se la priorità ServiceNow identifica la categoria TROI. Una categoria assente lascia il limite TROI indeterminato.</p>
      <div className="settings-grid">
        {priorities.map((priority) => (
          <label className="settings-field" key={priority}>
            <span>{priority}</span>
            <select value={config.troiCategoryByPriority[priority] ?? ""} onChange={(event) => {
              const value = Number(event.target.value) as 0 | 1 | 2 | 3 | 4;
              onChange((current) => {
                const troiCategoryByPriority = { ...current.troiCategoryByPriority };
                if (value) troiCategoryByPriority[priority] = value;
                else delete troiCategoryByPriority[priority];
                return { ...current, troiCategoryByPriority };
              });
            }}>
              <option value="">Da definire</option>
              {[1, 2, 3, 4].map((category) => <option key={category} value={category}>Categoria {category}</option>)}
            </select>
          </label>
        ))}
      </div>
    </section>
  );
}

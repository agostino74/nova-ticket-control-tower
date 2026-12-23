import {
  DEFAULT_SERVICE_SLA_THRESHOLDS, PREMIUM_SERVICE_SLA_THRESHOLDS,
  type ServiceSlaConfiguration, type ServiceSlaPriorityThresholds,
} from "@nova/shared";

const priorities = ["1 - Critical", "2 - High", "3 - Moderate", "4 - Low"];

export function ServiceSlaSettings({ config, onChange }: {
  config: ServiceSlaConfiguration;
  onChange: (update: (current: ServiceSlaConfiguration) => ServiceSlaConfiguration) => void;
}) {
  const update = (patch: Partial<ServiceSlaConfiguration>) => onChange((current) => ({ ...current, ...patch }));
  const updateThreshold = (priority: string, field: keyof ServiceSlaPriorityThresholds, value: number) => onChange((current) => ({
    ...current,
    thresholdsByPriority: {
      ...current.thresholdsByPriority,
      [priority]: { ...current.thresholdsByPriority[priority], [field]: value },
    },
  }));
  const updateProfile = (profile: ServiceSlaConfiguration["profile"]) => onChange((current) => {
    const currentPreset = current.profile === "premium" ? PREMIUM_SERVICE_SLA_THRESHOLDS : DEFAULT_SERVICE_SLA_THRESHOLDS;
    const nextPreset = profile === "premium" ? PREMIUM_SERVICE_SLA_THRESHOLDS : DEFAULT_SERVICE_SLA_THRESHOLDS;
    const isUsingProfilePreset = JSON.stringify(current.thresholdsByPriority) === JSON.stringify(currentPreset);
    return { ...current, profile, thresholdsByPriority: isUsingProfilePreset ? nextPreset : current.thresholdsByPriority };
  });
  return (
    <section className="workboard-panel settings-card">
      <div className="card-title"><h2>SLA dagli import ServiceNow</h2></div>
      <p className="settings-note">Il calcolo stima gli orari dei passaggi usando il primo import che li mostra. Se manca l’avvio iniziale TRRA in L1, può usare la data di apertura del ticket. Le fasce lavorative sono nel fuso Europe/Rome. Domenica e festività sono escluse dal conteggio delle ore lavorative.</p>
      <div className="settings-grid">
        <label className="settings-field">
          <span>Livello di prestazione</span>
          <select value={config.profile} onChange={(event) => updateProfile(event.target.value as ServiceSlaConfiguration["profile"])}>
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
      <h3 className="settings-subheading">Soglie per priorità ServiceNow</h3>
      <p className="settings-note">Imposta prima soglia e limite massimo di TRRA e TROI per ogni priorità. Valori in ore; 0 disattiva la relativa soglia. Se un limite massimo è attivo deve essere almeno pari alla prima soglia. Il cambio Standard/Premium carica i valori predefiniti del profilo quando le soglie non sono state personalizzate.</p>
      <div className="service-sla-priority-grid">
        {priorities.map((priority) => {
          const thresholds = config.thresholdsByPriority[priority];
          return <section className="service-sla-priority-card" key={priority} aria-label={`Soglie ${priority}`}>
            <h4>{priority}</h4>
            <div className="service-sla-priority-fields">
              {([
                ["TRRA", "trraTargetHours", "Prima soglia"],
                ["TRRA", "trraMaxHours", "Limite massimo"],
                ["TROI", "troiTargetHours", "Prima soglia"],
                ["TROI", "troiMaxHours", "Limite massimo"],
              ] as const).map(([indicator, field, label]) => (
                <label className="settings-field" key={field}>
                  <span>{indicator} · {label}</span>
                  <div className="settings-input-wrap">
                    <input type="number" min="0" max="720" step="0.5" required
                      value={thresholds?.[field] ?? 0}
                      onChange={(event) => updateThreshold(priority, field, event.target.value === "" ? 0 : Number(event.target.value))} />
                    <span>ore</span>
                  </div>
                </label>
              ))}
            </div>
          </section>;
        })}
      </div>
      <h3 className="settings-subheading">Categoria di conteggio TROI</h3>
      <p className="settings-note">La soglia TROI è impostata sopra per priorità. La categoria continua a selezionare la modalità di conteggio prevista dal profilo Premium; con Standard si applica il calendario lavorativo.</p>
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

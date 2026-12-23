import { useState } from "react";
import {
  DASHBOARD_CARD_FIELDS,
  DASHBOARD_CARD_BACKGROUNDS,
  DASHBOARD_CARD_ASSIGNEE_FIELDS,
  DASHBOARD_CARD_DATE_FIELDS,
  DASHBOARD_CARD_DATE_REFERENCE_TODAY,
  DASHBOARD_CARD_DATE_REFERENCE_NOW,
  DASHBOARD_CARD_COLORS,
  DASHBOARD_CARD_SIZES,
  DEFAULT_QUEUE_CARDS,
  MAX_DASHBOARD_CARD_RULES,
  MAX_DASHBOARD_CARDS,
  type DashboardCardConfiguration,
  type DashboardCardRule,
  type NextActionCriterion,
} from "@nova/shared";
import { compareCardPositions } from "./dashboardCards";

const defaultRelative: NonNullable<DashboardCardRule["relative"]> = {
  amount: "", unit: "hours", direction: "before", reference: "now",
};

const fieldLabels: Record<DashboardCardRule["field"], string> = {
  number: "Numero",
  priority: "Priorità",
  urgency: "Urgenza",
  reporter: "Requester",
  servicenow_status: "Stato",
  sogei_state: "Stato DevOps SOGEI",
  tcs_state: "Stato DevOps TCS",
  assignment_group: "Gruppo assegnatario",
  internal_group: "Gruppo interno",
  distributor: "Distributore",
  servicenow_assigned_to: "Assegnato a",
  app_assigned_to: "Assegnato a (applicativo)",
  highlighted: "In evidenza",
  reopened: "Riaperto",
  title: "Breve descrizione",
  description: "Descrizione",
  opened_at: "Aperto (data)",
  servicenow_status_since: "Stato ServiceNow dal",
  servicenow_updated_at: "Aggiornato (ServiceNow)",
  contracts_ci: "Contratti CI",
  tag: "TAG",
};

const colorLabels: Record<DashboardCardConfiguration["color"], string> = {
  auto: "Automatico",
  blue: "Blu",
  red: "Rosso",
  yellow: "Giallo",
  green: "Verde",
};

const sizeLabels = { small: "Piccola", medium: "Media", large: "Grande" };

type CardList = "dashboardCards" | "queueCards";

function cardRow(card: DashboardCardConfiguration, list: CardList): number {
  return card.row ?? (list === "queueCards" ? 2 : 1);
}

export function DashboardCardSettings({ cards, queueCards, onChange, onReorder }: {
  cards: DashboardCardConfiguration[];
  queueCards: DashboardCardConfiguration[];
  onChange: (list: CardList, update: (cards: DashboardCardConfiguration[]) => DashboardCardConfiguration[]) => void;
  onReorder: (update: (card: DashboardCardConfiguration, list: CardList) => DashboardCardConfiguration) => void;
}) {
  const [newCardId, setNewCardId] = useState<string>();
  const addCard = () => {
    const id = `card-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
    onChange("dashboardCards", (current) => {
      const lastRow = Math.max(0,
        ...current.map((card) => cardRow(card, "dashboardCards")),
        ...queueCards.map((card) => cardRow(card, "queueCards")));
      const row = Math.min(lastRow + 1, MAX_DASHBOARD_CARDS);
      return [...current, { id, label: "", color: "auto", base: "all", match: "all", rules: [], row }];
    });
    setNewCardId(id);
  };
  const entries = [
    ...cards.map((card) => ({ card, list: "dashboardCards" as const, row: cardRow(card, "dashboardCards") })),
    ...queueCards.map((card) => ({ card, list: "queueCards" as const, row: cardRow(card, "queueCards") })),
  ].sort((first, second) => first.row - second.row || compareCardPositions(first.card, second.card));
  const moveCard = (entry: typeof entries[number], offset: -1 | 1) => {
    const rowEntries = entries.filter(({ row }) => row === entry.row);
    const index = rowEntries.indexOf(entry);
    const destination = index + offset;
    if (!rowEntries[destination]) return;
    [rowEntries[index], rowEntries[destination]] = [rowEntries[destination], rowEntries[index]];
    onReorder((card, list) => {
      const position = rowEntries.findIndex((item) => item.list === list && item.card.id === card.id);
      return position < 0 ? card : { ...card, position };
    });
  };
  const missingQueueCards = DEFAULT_QUEUE_CARDS.filter(({ id }) => !queueCards.some((card) => card.id === id));
  return (
    <section className="workboard-panel settings-card" aria-labelledby="dashboard-card-settings-title">
      <div className="card-title"><h2 id="dashboard-card-settings-title">Card</h2></div>
      <div className="dashboard-card-settings">
        {entries.map((entry, index) => {
          const { card, list, row } = entry;
          const previous = entries[index - 1];
          const next = entries[index + 1];
          const updateCard = (update: (card: DashboardCardConfiguration) => DashboardCardConfiguration) =>
            onChange(list, (current) => current.map((item) => item.id === card.id ? update(item) : item));
          return (
          <fieldset className="dashboard-card-setting" key={`${list}-${card.id}`}>
            <legend>{card.label.trim() || "Nuova card"}</legend>
            <div className="dashboard-card-setting-row">
              <label className="settings-field">
                <span>Nome della card</span>
                <input required maxLength={64} value={card.label} autoFocus={card.id === newCardId}
                  onChange={(event) => updateCard((current) => ({ ...current, label: event.target.value }))} />
              </label>
              <label className="settings-field">
                <span>Colore</span>
                <select value={card.color ?? "auto"} onChange={(event) => updateCard((current) => ({
                  ...current, color: event.target.value as DashboardCardConfiguration["color"],
                }))}>
                  {DASHBOARD_CARD_COLORS.map((color) => <option key={color} value={color}>{colorLabels[color]}</option>)}
                </select>
              </label>
              <label className="settings-field">
                <span>Sfondo</span>
                <select value={card.background ?? "auto"} onChange={(event) => updateCard((current) => ({
                  ...current, background: event.target.value as DashboardCardConfiguration["background"],
                }))}>
                  {DASHBOARD_CARD_BACKGROUNDS.map((color) => (
                    <option key={color} value={color}>{color === "white" ? "Bianco" : colorLabels[color]}</option>
                  ))}
                </select>
              </label>
              <label className="settings-field">
                <span>Dimensione</span>
                <select value={card.size ?? "small"} onChange={(event) => {
                  const size = event.target.value as DashboardCardConfiguration["size"];
                  updateCard((current) => ({ ...current, size }));
                }}>
                  {DASHBOARD_CARD_SIZES.map((size) => <option key={size} value={size}>{sizeLabels[size]}</option>)}
                </select>
              </label>
              <label className="settings-field">
                <span>Riga</span>
                <select value={row} onChange={(event) => {
                  const row = Number(event.target.value);
                  updateCard((current) => ({ ...current, row, position: undefined }));
                }}>
                  {Array.from({ length: MAX_DASHBOARD_CARDS }, (_, index) =>
                    <option key={index + 1} value={index + 1}>{index + 1}</option>)}
                </select>
              </label>
              <label className="settings-field">
                <span>Combinazione</span>
                <select value={card.match} disabled={card.rules.length < 2}
                  onChange={(event) => updateCard((current) => ({
                    ...current, match: event.target.value as DashboardCardConfiguration["match"],
                  }))}>
                  <option value="all">Tutti i criteri (AND)</option>
                  <option value="any">Almeno un criterio (OR)</option>
                </select>
              </label>
            </div>
            <div className="workboard-inclusions">
              {([
                ["includeMev", "Includi MEV"],
                ["includeCompleted", "Includi completati"],
              ] as const).map(([field, label]) => (
                <label key={field}>
                  <input type="checkbox" checked={card[field] ?? card.includeMevAndCompleted ?? false}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      updateCard((current) => ({ ...current, [field]: checked }));
                    }} />
                  {label}
                </label>
              ))}
            </div>
            {card.rules.map((rule, index) => (
              <CriterionEditor key={index} criterion={rule} onChange={(updated) => {
                if (!("operator" in updated)) return;
                updateCard((current) => ({
                  ...current, rules: current.rules.map((item, position) => position === index ? updated : item),
                }));
              }} onRemove={() => updateCard((current) => ({
                ...current, rules: current.rules.filter((_, position) => position !== index),
              }))} />
            ))}
            <div className="dashboard-card-setting-row">
              <button className="button button-secondary" type="button" disabled={card.rules.length >= MAX_DASHBOARD_CARD_RULES}
                onClick={() => updateCard((current) => ({
                  ...current, rules: [...current.rules, { field: "servicenow_status", operator: "equals", value: "" }],
                }))}>Aggiungi criterio</button>
              <button className="button button-secondary" type="button" disabled={previous?.row !== row}
                onClick={() => moveCard(entry, -1)}>Sposta su</button>
              <button className="button button-secondary" type="button" disabled={next?.row !== row}
                onClick={() => moveCard(entry, 1)}>Sposta giù</button>
              <button className="button button-secondary" type="button"
                onClick={() => onChange(list, (current) => current.filter(({ id }) => id !== card.id))}>Rimuovi card</button>
            </div>
          </fieldset>
          );
        })}
        <button className="button button-secondary" type="button" disabled={cards.length >= MAX_DASHBOARD_CARDS}
          onClick={addCard}>Aggiungi card</button>
        {missingQueueCards.map((card) => (
          <button className="button button-secondary" type="button" key={card.id}
            onClick={() => onChange("queueCards", (current) => [...current, card])}>Ripristina {card.label}</button>
        ))}
      </div>
    </section>
  );
}

type CriterionReferences = Partial<Record<"condition" | "card", { id: string; label: string }[]>>;

export function CriterionColumnOptions({ references, selectedField, allowReferences = true, hideReopened = false }: {
  references?: CriterionReferences; selectedField?: NextActionCriterion["field"];
  allowReferences?: boolean;
  hideReopened?: boolean;
}) {
  return <>
    {allowReferences && references?.condition && <option value="condition">Condizione</option>}
    {allowReferences && references?.card && <option value="card">Card</option>}
    {!allowReferences && (selectedField === "condition" || selectedField === "card") &&
      <option value={selectedField} disabled>{selectedField === "condition" ? "Condizione esistente" : "Card esistente"}</option>}
    {DASHBOARD_CARD_FIELDS.filter((field) => field !== "tag" || references || field === selectedField)
      .filter((field) => !hideReopened || field !== "reopened" || field === selectedField)
      .map((field) => <option key={field} value={field}>{fieldLabels[field]}</option>)}
  </>;
}

export function CriterionEditor({ criterion, references, allowReferences = true, hideReopened = false, onChange, onRemove }: {
  criterion: NextActionCriterion;
  references?: CriterionReferences;
  allowReferences?: boolean;
  hideReopened?: boolean;
  onChange: (criterion: NextActionCriterion) => void;
  onRemove?: () => void;
}) {
  const changeField = (field: NextActionCriterion["field"]) => {
    if (field === "condition" || field === "card") {
      onChange({ field, value: "" });
      return;
    }
    const isDate = DASHBOARD_CARD_DATE_FIELDS.some((dateField) => dateField === field);
    const previous = "operator" in criterion ? criterion.operator : "equals";
    const ordered = previous === "greater_than" || previous === "less_than";
    const isBoolean = field === "highlighted" || field === "reopened";
    const reset = (ordered && !isDate) || (previous === "older_than_days" && field !== "servicenow_status_since")
      || (previous === "not_equals" && isDate)
      || (previous === "current_operator" && !DASHBOARD_CARD_ASSIGNEE_FIELDS.some((assignee) => assignee === field))
      || (isBoolean && !["equals", "not_equals", "any_value"].includes(previous));
    onChange({ field, value: isBoolean ? "1" : "", operator: reset ? "equals" : previous });
  };
  return (
    <div className="dashboard-card-setting-row">
      <label className="settings-field">
        <span>Colonna</span>
        <select value={criterion.field} onChange={(event) => changeField(event.target.value as NextActionCriterion["field"])}>
          <CriterionColumnOptions references={references} selectedField={criterion.field}
            allowReferences={allowReferences} hideReopened={hideReopened} />
        </select>
      </label>
      {"operator" in criterion
        ? <DashboardCriterionFields rule={criterion} onChange={onChange} allowAnyValue={!references} />
        : <label className="settings-field">
            <span>{criterion.field === "condition" ? "Condizioni" : "Card"}</span>
            <select required value={criterion.value} onChange={(event) => onChange({ ...criterion, value: event.target.value })}>
              <option value="">Seleziona</option>
              {criterion.value && !references?.[criterion.field]?.some(({ id }) => id === criterion.value) &&
                <option value={criterion.value}>Riferimento rimosso</option>}
              {references?.[criterion.field]?.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>}
      <button className="button button-secondary" type="button" disabled={!onRemove} onClick={onRemove}>Rimuovi criterio</button>
    </div>
  );
}

function DashboardCriterionFields({ rule, onChange, allowAnyValue }: {
  rule: DashboardCardRule;
  onChange: (rule: DashboardCardRule) => void;
  allowAnyValue: boolean;
}) {
  const isDate = DASHBOARD_CARD_DATE_FIELDS.some((field) => field === rule.field);
  const comparesDays = rule.operator === "older_than_days";
  const needsValue = !["empty", "not_empty", "any_value", "current_operator"].includes(rule.operator);
  const isBoolean = rule.field === "highlighted" || rule.field === "reopened";
  const comparesDate = isDate && (rule.operator === "equals" || rule.operator === "greater_than" || rule.operator === "less_than");
  const relative = rule.relative;
  const reference = relative ? "relative"
    : rule.value === DASHBOARD_CARD_DATE_REFERENCE_TODAY ? "today"
    : rule.value === DASHBOARD_CARD_DATE_REFERENCE_NOW ? "now"
    : /^\d{4}-\d{2}-\d{2}$/.test(rule.value) ? "day" : "fixed";
  const updateRule = (update: Partial<DashboardCardRule>) => onChange({ ...rule, ...update });
  return (
    <>
      <label className="settings-field">
        <span>Operatore</span>
        <select value={rule.operator} onChange={(event) => {
          const operator = event.target.value as DashboardCardRule["operator"];
          const changesValueType = isDate && (rule.operator === "contains") !== (operator === "contains");
          const changesDays = comparesDays !== (operator === "older_than_days");
          const keepsRelative = operator === "equals" || operator === "greater_than" || operator === "less_than";
          updateRule({
            operator,
            value: operator === "any_value" || operator === "current_operator" || changesValueType || changesDays ? ""
              : isBoolean ? rule.value || "1" : rule.value,
            relative: keepsRelative ? rule.relative : undefined,
          });
        }}>
          {allowAnyValue && <option value="any_value">Qualsiasi</option>}
          <option value="equals">Uguale a</option>
          {!isDate && <option value="not_equals">Diverso da</option>}
          {DASHBOARD_CARD_ASSIGNEE_FIELDS.some((field) => field === rule.field)
            && <option value="current_operator">Assegnato all’operatore corrente</option>}
          {isDate && <option value="greater_than">Maggiore di</option>}
          {isDate && <option value="less_than">Minore di</option>}
          {rule.field === "servicenow_status_since" && <option value="older_than_days">Da più di (giorni)</option>}
          {!isBoolean && <>
            <option value="contains">Contiene</option>
            <option value="empty">Vuoto</option>
            <option value="not_empty">Valorizzato</option>
          </>}
        </select>
      </label>
      {comparesDate && (
        <label className="settings-field">
          <span>Riferimento</span>
          <select value={reference} onChange={(event) => {
            const selection = event.target.value;
            const value = selection === "today" ? DASHBOARD_CARD_DATE_REFERENCE_TODAY
              : selection === "now" ? DASHBOARD_CARD_DATE_REFERENCE_NOW : "";
            updateRule({ value, relative: selection === "relative" ? defaultRelative : undefined });
          }}>
            <option value="fixed">Data e ora specifiche</option>
            {reference === "day" && <option value="day">Data specifica</option>}
            <option value="today">Data corrente</option>
            <option value="now">Data e ora correnti</option>
            <option value="relative">Data e ora relative</option>
          </select>
        </label>
      )}
      {comparesDate && (reference === "fixed" || reference === "day") && (
        <label className="settings-field">
          <span>{reference === "day" ? "Data" : "Data e ora"}</span>
          <input type={reference === "day" ? "date" : "datetime-local"} step={reference === "day" ? undefined : 1}
            required value={rule.value}
            onChange={(event) => updateRule({ value: event.target.value })} />
        </label>
      )}
      {comparesDate && relative && <>
          <label className="settings-field">
            <span>Intervallo</span>
            <input type="number" min={0} max={9_999_999_999} step={1} required value={relative.amount}
              onChange={(event) => updateRule({ relative: { ...relative, amount: event.target.value } })} />
          </label>
          <label className="settings-field">
            <span>Unità</span>
            <select value={relative.unit} onChange={(event) =>
              updateRule({ relative: { ...relative, unit: event.target.value === "days" ? "days" : "hours" } })}>
              <option value="hours">Ore</option>
              <option value="days">Giorni</option>
            </select>
          </label>
          <label className="settings-field">
            <span>Direzione</span>
            <select value={relative.direction} onChange={(event) =>
              updateRule({ relative: { ...relative, direction: event.target.value === "after" ? "after" : "before" } })}>
              <option value="before">Prima</option>
              <option value="after">Dopo</option>
            </select>
          </label>
          <label className="settings-field">
            <span>Rispetto a</span>
            <select value={relative.reference} onChange={(event) => updateRule({
              relative: { ...relative, reference: event.target.value === "servicenow_updated_at" ? "servicenow_updated_at" : "now" },
            })}>
              <option value="now">Data e ora correnti</option>
              <option value="servicenow_updated_at">Aggiornato</option>
            </select>
          </label>
      </>}
      {comparesDays && (
        <label className="settings-field">
          <span>Giorni</span>
          <input type="number" min={0} step={1} required value={rule.value}
            onChange={(event) => updateRule({ value: event.target.value })} />
        </label>
      )}
      {needsValue && !comparesDate && !comparesDays && (
        <label className="settings-field">
          <span>Valore</span>
          {isBoolean ? <select value={rule.value} onChange={(event) => updateRule({ value: event.target.value })}>
            <option value="1">Sì</option>
            <option value="0">No</option>
          </select> : <input required maxLength={255} value={rule.value}
            placeholder={rule.field === "opened_at" ? "AAAA-MM-GG" : undefined}
            onChange={(event) => updateRule({ value: event.target.value })} />}
        </label>
      )}
    </>
  );
}

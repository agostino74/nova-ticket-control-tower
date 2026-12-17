export interface ServiceNowTicketSnapshot {
  sys_id: string;
  number: string;
  title: string;
  description: string;
  opened_at: string;
  servicenow_updated_at?: string;
  servicenow_journal?: string;
  tag?: string;
  priority: string;
  urgency: string;
  state: string;
  requester: string;
  assignment_group: string;
  internal_group: string;
  distributor: string;
  assigned_to: string;
  contracts_ci: string;
}

export interface ServiceNowConfiguration {
  instanceUrl: string;
  bearerToken: string;
  assignmentGroupId: string;
}

export class ServiceNowApiError extends Error {}

const PAGE_SIZE = 100;
const MAX_RECORDS = 5000;
const TABLE_FIELDS = [
  "sys_id",
  "number",
  "short_description",
  "sys_created_on",
  "priority",
  "urgency",
  "state",
  "assignment_group",
  "assigned_to",
].join(",");

function getDisplayValue(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (value && typeof value === "object") {
    const reference = value as { display_value?: unknown; value?: unknown };
    if (typeof reference.display_value === "string") return reference.display_value;
    if (typeof reference.value === "string") return reference.value;
  }
  return "";
}

function parseRecord(value: unknown): ServiceNowTicketSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ServiceNowApiError("ServiceNow ha restituito un record non valido.");
  }
  const record = value as Record<string, unknown>;
  const sysId = getDisplayValue(record.sys_id);
  const number = getDisplayValue(record.number);
  if (!sysId || !number) {
    throw new ServiceNowApiError("ServiceNow ha restituito un record senza identificativo o numero.");
  }
  return {
    sys_id: sysId,
    number,
    title: getDisplayValue(record.short_description) || "(senza titolo)",
    description: "",
    opened_at: getDisplayValue(record.sys_created_on),
    priority: getDisplayValue(record.priority),
    urgency: getDisplayValue(record.urgency),
    state: getDisplayValue(record.state),
    requester: "",
    assignment_group: getDisplayValue(record.assignment_group),
    internal_group: "",
    distributor: "",
    assigned_to: getDisplayValue(record.assigned_to),
    contracts_ci: "",
  };
}

export function getServiceNowConfiguration(
  env: NodeJS.ProcessEnv = process.env,
): ServiceNowConfiguration | null {
  const instanceUrl = env.SERVICENOW_INSTANCE_URL?.trim();
  const bearerToken = env.SERVICENOW_BEARER_TOKEN?.trim();
  const assignmentGroupId = (env.SERVICENOW_ASSIGNMENT_GROUP_ID ?? "0f781789c3bc971020843b577a013135").trim();
  if (!instanceUrl || !bearerToken || !assignmentGroupId) return null;
  if (!/^[\da-f]{32}$/i.test(assignmentGroupId)) {
    throw new ServiceNowApiError("SERVICENOW_ASSIGNMENT_GROUP_ID deve essere un sys_id ServiceNow valido.");
  }

  let url: URL;
  try {
    url = new URL(instanceUrl);
  } catch {
    throw new ServiceNowApiError("SERVICENOW_INSTANCE_URL non è un URL valido.");
  }
  if (
    url.protocol !== "https:"
    || url.username
    || url.password
    || url.search
    || url.hash
    || url.pathname !== "/"
  ) {
    throw new ServiceNowApiError("SERVICENOW_INSTANCE_URL deve contenere solo l'origine HTTPS dell'istanza.");
  }
  return { instanceUrl: url.origin, bearerToken, assignmentGroupId };
}

export class ServiceNowTableApiAdapter {
  constructor(
    private readonly configuration: ServiceNowConfiguration,
    private readonly request: typeof fetch = fetch,
  ) {}

  async getQueueSnapshot(): Promise<ServiceNowTicketSnapshot[]> {
    const records: ServiceNowTicketSnapshot[] = [];
    const seenIds = new Set<string>();
    let offset = 0;

    while (true) {
      const url = new URL("/api/now/table/sc_req_item", this.configuration.instanceUrl);
      url.search = new URLSearchParams({
        sysparm_query: `assignment_group=${this.configuration.assignmentGroupId}^u_tgroupISEMPTY`,
        sysparm_display_value: "true",
        sysparm_exclude_reference_link: "true",
        sysparm_fields: TABLE_FIELDS,
        sysparm_limit: String(PAGE_SIZE),
        sysparm_orderby: "sys_id",
        sysparm_offset: String(offset),
      }).toString();

      let response: Response;
      try {
        response = await this.request(url, {
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${this.configuration.bearerToken}`,
          },
          signal: AbortSignal.timeout(30_000),
        });
      } catch {
        throw new ServiceNowApiError("Impossibile raggiungere la Table API di ServiceNow.");
      }

      if (response.status === 401) {
        throw new ServiceNowApiError("ServiceNow ha rifiutato il token OAuth; verificarne validità e ambito.");
      }
      if (response.status === 403) {
        throw new ServiceNowApiError("L'account OAuth non dispone dei permessi di lettura sulla coda ServiceNow.");
      }
      if (!response.ok) {
        throw new ServiceNowApiError(`La Table API di ServiceNow ha risposto con HTTP ${response.status}.`);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new ServiceNowApiError("ServiceNow ha restituito una risposta JSON non valida.");
      }
      if (!payload || typeof payload !== "object" || !Array.isArray((payload as { result?: unknown }).result)) {
        throw new ServiceNowApiError("La risposta della Table API non contiene l'elenco dei record atteso.");
      }
      const page = (payload as { result: unknown[] }).result;
      const parsed = page.map(parseRecord);
      if (records.length + parsed.length > MAX_RECORDS) {
        throw new ServiceNowApiError(`La coda supera il limite di sicurezza di ${MAX_RECORDS} record.`);
      }
      for (const record of parsed) {
        if (seenIds.has(record.sys_id)) {
          throw new ServiceNowApiError("La paginazione ServiceNow ha restituito record duplicati.");
        }
        seenIds.add(record.sys_id);
        records.push(record);
      }

      if (page.length < PAGE_SIZE) return records;
      offset += page.length;
    }
  }
}

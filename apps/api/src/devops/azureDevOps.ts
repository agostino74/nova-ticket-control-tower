import type { AzureDevOpsConfiguration, Ticket } from "@nova/shared";

type AzureDevOpsTicket = Pick<Ticket, "title" | "description" | "urgency" | "number">;

export class AzureDevOpsError extends Error {
  constructor(message: string, readonly outcomeUnknown = false) {
    super(message);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toReproSteps(description: string): string {
  return `<div>${description.split(/\r?\n/).map(escapeHtml).join("<br/>")}</div>`;
}

function getSeverity(ticket: AzureDevOpsTicket, configuration: AzureDevOpsConfiguration): string {
  const urgency = ticket.urgency.trim().match(/^([1-4])(?:\b|$)/)?.[1];
  if (urgency === "1" || urgency === "2" || urgency === "3" || urgency === "4") {
    return configuration.severityMapping[urgency];
  }
  throw new AzureDevOpsError("Il campo Urgenza di ServiceNow deve essere 1, 2, 3 o 4 per valorizzare Severity.");
}

function getTags(ticket: AzureDevOpsTicket, configuredTags: string): string {
  const tags = [
    ...configuredTags.split(/[,\n]+/).map((tag) => tag.trim()).filter(Boolean),
    ticket.number,
  ];
  return [...new Set(tags)].join("; ");
}

export function browserWorkItemUrl(projectUrl: string, id: number | string): string {
  const baseUrl = projectUrl.endsWith("/") ? projectUrl : `${projectUrl}/`;
  return new URL(`_workitems/edit/${id}`, baseUrl).toString();
}

function getWorkItemId(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function findCreatedWorkItem(
  personalAccessToken: string,
  request: typeof fetch,
  projectUrl: string,
  correlationTag: string,
): Promise<number | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(correlationTag)) return null;
  const url = new URL("_apis/wit/wiql?api-version=7.1", projectUrl);
  let response: Response;
  try {
    response = await request(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(`:${personalAccessToken}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.Tags] CONTAINS '${correlationTag}'`,
      }),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    return null;
  }
  if (!result || typeof result !== "object" || !Array.isArray((result as { workItems?: unknown }).workItems)) {
    return null;
  }
  const workItems = (result as { workItems: unknown[] }).workItems;
  if (workItems.length !== 1) return null;
  const firstItem = workItems[0];
  if (!firstItem || typeof firstItem !== "object" || Array.isArray(firstItem)) return null;
  const id = (firstItem as { id?: unknown }).id;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

export async function createAzureDevOpsWorkItem(
  ticket: AzureDevOpsTicket,
  configuration: AzureDevOpsConfiguration,
  personalAccessToken: string,
  request: typeof fetch = fetch,
  extraTags: string[] = [],
  correlationTag?: string,
): Promise<{ id: number; url: string }> {
  const severity = getSeverity(ticket, configuration);
  const projectUrl = configuration.projectUrl.endsWith("/")
    ? configuration.projectUrl
    : `${configuration.projectUrl}/`;
  const workItemType = encodeURIComponent(configuration.workItemType);
  const url = new URL(`_apis/wit/workitems/$${workItemType}?api-version=7.1`, projectUrl);
  const usesSystemTags = configuration.fieldMappings.tags === "System.Tags";
  const configuredTags = usesSystemTags ? [configuration.tags, ...extraTags].join(",") : configuration.tags;
  const fields: Array<{ op: "add"; path: string; value: string }> = [
    { op: "add", path: `/fields/${configuration.fieldMappings.title}`, value: ticket.title },
    { op: "add", path: `/fields/${configuration.fieldMappings.reproSteps}`, value: toReproSteps(ticket.description) },
    { op: "add", path: `/fields/${configuration.fieldMappings.severity}`, value: severity },
    { op: "add", path: `/fields/${configuration.fieldMappings.tags}`, value: getTags(ticket, configuredTags) },
  ];
  if (!usesSystemTags && extraTags.length) {
    fields.push({ op: "add", path: "/fields/System.Tags", value: getTags(ticket, extraTags.join(",")) });
  }

  let response: Response;
  try {
    response = await request(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(`:${personalAccessToken}`).toString("base64")}`,
        "Content-Type": "application/json-patch+json",
      },
      body: JSON.stringify(fields),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
  } catch {
    throw new AzureDevOpsError("Connessione ad Azure DevOps interrotta; verificare il work item prima di riprovare.", true);
  }

  if (!response.ok) {
    const outcomeUnknown = response.status >= 500;
    throw new AzureDevOpsError(
      outcomeUnknown
        ? `Azure DevOps ha risposto con HTTP ${response.status}; verificare il work item prima di riprovare.`
        : `Azure DevOps ha rifiutato la creazione del work item (HTTP ${response.status}).`,
      outcomeUnknown,
    );
  }

  let responseBody: string;
  try {
    responseBody = await response.text();
  } catch {
    responseBody = "";
  }
  let result: unknown = null;
  try {
    result = JSON.parse(responseBody);
  } catch {
    // Recover the created work item via its unique ticket-number tag below.
  }

  const id = getWorkItemId(result) ?? (correlationTag
    ? (await recoverAzureDevOpsWorkItem(configuration, personalAccessToken, request, correlationTag))?.id
    : await findCreatedWorkItem(personalAccessToken, request, projectUrl, ticket.number));
  if (id == null) {
    const contentType = response.headers.get("content-type")?.slice(0, 100) || "non specificato";
    throw new AzureDevOpsError(
      `Azure DevOps ha accettato la richiesta ma non è stato possibile recuperare l'ID del work item (HTTP ${response.status}, Content-Type ${contentType}); verificare il work item prima di riprovare.`,
      true,
    );
  }
  return { id, url: browserWorkItemUrl(configuration.projectUrl, id) };
}

function workItemApiUrl(projectUrl: string, id: string | number): URL {
  return new URL(`_apis/wit/workitems/${id}?api-version=7.1`, `${projectUrl.replace(/\/+$/, "")}/`);
}

function workItemHeaders(token: string) {
  return { Accept: "application/json", Authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}` };
}

export function projectKey(projectUrl: string): string {
  const url = new URL(projectUrl);
  const path = url.pathname.replace(/\/+$/, "");
  const project = url.hostname === "dev.azure.com" ? path.slice(1) : url.hostname.split(".")[0] + path;
  return decodeURI(project).toLowerCase();
}

export async function readAzureDevOpsFields(projectUrl: string, ids: number[], fields: string[], token: string, request: typeof fetch) {
  const url = new URL("_apis/wit/workitemsbatch?api-version=7.1", `${projectUrl.replace(/\/+$/, "")}/`);
  const response = await request(url, {
    method: "POST",
    headers: { ...workItemHeaders(token), "Content-Type": "application/json" },
    body: JSON.stringify({ ids, fields, errorPolicy: "Omit" }),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) throw new AzureDevOpsError(`Lettura stati rifiutata (HTTP ${response.status}).`);
  type StateItem = { id: number; fields?: Record<string, unknown> };
  const payload = await response.json() as StateItem[] | { value?: StateItem[] };
  const items = Array.isArray(payload) ? payload : payload?.value;
  if (!Array.isArray(items)) throw new AzureDevOpsError("Risposta Azure DevOps non valida.");
  const workItems = new Map<number, Record<string, unknown>>();
  for (const item of items) {
    if (Number.isSafeInteger(item?.id) && item.fields) workItems.set(item.id, item.fields);
  }
  return workItems;
}

export async function readAzureDevOpsStates(projectUrl: string, ids: number[], token: string, request: typeof fetch) {
  const states = new Map<number, string>();
  for (const [id, fields] of await readAzureDevOpsFields(projectUrl, ids, ["System.State"], token, request)) {
    const state = fields["System.State"];
    if (typeof state === "string" && state.trim()) states.set(id, state.trim());
  }
  return states;
}

export async function inspectOmittedWorkItems(projectUrl: string, ids: number[], token: string, request: typeof fetch) {
  const results = new Map<number, { fields?: Record<string, unknown>; reason?: string; missing?: boolean }>();
  const unique = [...new Set(ids)];
  for (let offset = 0; offset < unique.length; offset += 8) {
    await Promise.all(unique.slice(offset, offset + 8).map(async (id) => {
      try {
        const url = workItemApiUrl(projectUrl, id);
        url.searchParams.set("fields", "System.State,System.TeamProject");
        const response = await request(url, {
          headers: workItemHeaders(token), redirect: "error", signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 404) {
          const inRecycleBin = await isInRecycleBin(projectUrl, id, token, request);
          results.set(id, { missing: true, reason: inRecycleBin
            ? "Eliminazione confermata nel cestino Azure DevOps."
            : "HTTP 404: BUG non disponibile per l’account del PAT." });
        } else if (response.status === 403 || response.status === 401) {
          results.set(id, { reason: `HTTP ${response.status}: accesso al BUG rifiutato per le credenziali configurate.` });
        } else if (!response.ok) {
          results.set(id, { reason: `Lettura del BUG rifiutata (HTTP ${response.status}).` });
        } else {
          const item = await response.json() as { id?: number; fields?: Record<string, unknown> };
          results.set(id, item?.id === id && item.fields
            ? { fields: item.fields } : { reason: "Azure DevOps ha restituito una risposta non valida per il BUG." });
        }
      } catch {
        results.set(id, { reason: "Verifica individuale del BUG non completata per un errore di connessione o di risposta." });
      }
    }));
  }
  return results;
}

async function isInRecycleBin(projectUrl: string, id: number, token: string, request: typeof fetch): Promise<boolean> {
  try {
    const url = new URL(`_apis/wit/recyclebin/${id}?api-version=7.1`, `${projectUrl.replace(/\/+$/, "")}/`);
    const response = await request(url, {
      headers: workItemHeaders(token), redirect: "error", signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) return false;
    const item = await response.json() as { id?: number };
    return item?.id === id;
  } catch {
    return false;
  }
}
function parseTags(value: unknown): string[] {
  if (value == null) return [];
  if (typeof value !== "string") throw new AzureDevOpsError("Formato dei tag Azure DevOps non valido.");
  return value.split(";").map((tag) => tag.trim()).filter(Boolean);
}

async function readWorkItem(config: AzureDevOpsConfiguration, id: string | number, token: string, request: typeof fetch) {
  const response = await request(workItemApiUrl(config.projectUrl, id), {
    headers: workItemHeaders(token),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) throw new AzureDevOpsError(`Lettura del work item ${id} rifiutata (HTTP ${response.status}).`);
  const item = await response.json() as { id?: number; rev?: number; fields?: Record<string, unknown> };
  if (getWorkItemId(item) !== Number(id) || !Number.isSafeInteger(item.rev) || !item.fields) {
    throw new AzureDevOpsError(`Risposta non valida durante la lettura del work item ${id}.`);
  }
  return { rev: item.rev, tags: parseTags(item.fields["System.Tags"]) };
}

export async function recoverAzureDevOpsWorkItem(
  config: AzureDevOpsConfiguration, token: string, request: typeof fetch, correlationTag: string,
) {
  const id = await findCreatedWorkItem(token, request, `${config.projectUrl.replace(/\/+$/, "")}/`, correlationTag);
  if (id === null) return null;
  const item = await readWorkItem(config, id, token, request);
  return item.tags.includes(correlationTag) ? { id, url: browserWorkItemUrl(config.projectUrl, id) } : null;
}

export async function addAzureDevOpsTag(
  config: AzureDevOpsConfiguration, id: string, tag: string, token: string, request: typeof fetch,
): Promise<void> {
  const item = await readWorkItem(config, id, token, request);
  if (item.tags.includes(tag)) return;
  const response = await request(workItemApiUrl(config.projectUrl, id), {
    method: "PATCH",
    headers: { ...workItemHeaders(token), "Content-Type": "application/json-patch+json" },
    body: JSON.stringify([
      { op: "test", path: "/rev", value: item.rev },
      { op: "add", path: "/fields/System.Tags", value: [...item.tags, tag].join("; ") },
    ]),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) throw new AzureDevOpsError(`Aggiornamento tag del work item ${id} rifiutato (HTTP ${response.status}).`);
  const updated = await response.json().catch(() => null) as { fields?: Record<string, unknown> } | null;
  if (!parseTags(updated?.fields?.["System.Tags"]).includes(tag)) {
    const confirmed = await readWorkItem(config, id, token, request);
    if (!confirmed.tags.includes(tag)) throw new AzureDevOpsError(`Il tag ${tag} non risulta salvato sul work item ${id}.`);
  }
}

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

function browserWorkItemUrl(projectUrl: string, id: number): string {
  const baseUrl = projectUrl.endsWith("/") ? projectUrl : `${projectUrl}/`;
  return new URL(`_workitems/edit/${id}`, baseUrl).toString();
}

function getWorkItemId(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function findCreatedWorkItem(
  ticket: AzureDevOpsTicket,
  configuration: AzureDevOpsConfiguration,
  personalAccessToken: string,
  request: typeof fetch,
  projectUrl: string,
): Promise<number | null> {
  if (!/^[A-Za-z0-9_-]+$/.test(ticket.number)) return null;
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
        query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND [System.Tags] CONTAINS '${ticket.number}'`,
      }),
      signal: AbortSignal.timeout(30_000),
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
): Promise<{ id: number; url: string }> {
  const severity = getSeverity(ticket, configuration);
  const projectUrl = configuration.projectUrl.endsWith("/")
    ? configuration.projectUrl
    : `${configuration.projectUrl}/`;
  const workItemType = encodeURIComponent(configuration.workItemType);
  const url = new URL(`_apis/wit/workitems/$${workItemType}?api-version=7.1`, projectUrl);
  const fields: Array<{ op: "add"; path: string; value: string }> = [
    { op: "add", path: `/fields/${configuration.fieldMappings.title}`, value: ticket.title },
    { op: "add", path: `/fields/${configuration.fieldMappings.reproSteps}`, value: toReproSteps(ticket.description) },
    { op: "add", path: `/fields/${configuration.fieldMappings.severity}`, value: severity },
    { op: "add", path: `/fields/${configuration.fieldMappings.tags}`, value: getTags(ticket, configuration.tags) },
  ];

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

  const id = getWorkItemId(result) ?? await findCreatedWorkItem(
    ticket,
    configuration,
    personalAccessToken,
    request,
    projectUrl,
  );
  if (id === null) {
    const contentType = response.headers.get("content-type")?.slice(0, 100) || "non specificato";
    throw new AzureDevOpsError(
      `Azure DevOps ha accettato la richiesta ma non è stato possibile recuperare l'ID del work item (HTTP ${response.status}, Content-Type ${contentType}); verificare il work item prima di riprovare.`,
      true,
    );
  }
  return { id, url: browserWorkItemUrl(configuration.projectUrl, id) };
}

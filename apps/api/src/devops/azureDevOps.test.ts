import assert from "node:assert/strict";
import { test } from "node:test";
import type { AzureDevOpsConfiguration } from "@nova/shared";
import { getDefaultOperationalConfiguration } from "../config/operational";
import { AzureDevOpsError, createAzureDevOpsWorkItem, getAzureDevOpsSeverity } from "./azureDevOps";

const configuration: AzureDevOpsConfiguration = {
  projectUrl: "https://dev.azure.com/nova/project",
  workItemType: "Bug",
  fieldMappings: {
    title: "System.Title",
    reproSteps: "Microsoft.VSTS.TCM.ReproSteps",
    severity: "Microsoft.VSTS.Common.Severity",
    tags: "System.Tags",
  },
  tags: "SERVICE_NOW, PRESIDIO_NOVA",
  severityMapping: { "1": "2 - High", "2": "3 - Medium", "3": "4 - Low", "4": "4 - Low" },
};

test("Azure DevOps work item uses configured fields, escaped description, severity mapping and source tags", async () => {
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  const request: typeof fetch = async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return Response.json({ id: 742 });
  };

  const result = await createAzureDevOpsWorkItem({
    number: "RITM1234567",
    title: "Erro di test",
    description: "<script>alert(1)</script>\n& dettagli",
    priority: "1 - Critical",
  }, configuration, "test-pat", request);

  assert.equal(result.id, 742);
  assert.equal(result.url, "https://dev.azure.com/nova/project/_workitems/edit/742");
  assert.equal(requestUrl, "https://dev.azure.com/nova/project/_apis/wit/workitems/$Bug?api-version=7.1");
  assert.equal(requestInit?.method, "POST");
  assert.equal(requestInit?.headers && new Headers(requestInit.headers).get("authorization"),
    `Basic ${Buffer.from(":test-pat").toString("base64")}`);
  assert.equal(requestInit?.headers && new Headers(requestInit.headers).get("content-type"), "application/json-patch+json");

  const fields = JSON.parse(String(requestInit?.body)) as Array<{ path: string; value: string }>;
  assert.deepEqual(fields, [
    { op: "add", path: "/fields/System.Title", value: "Erro di test" },
    { op: "add", path: "/fields/Microsoft.VSTS.TCM.ReproSteps", value: "<div>&lt;script&gt;alert(1)&lt;/script&gt;<br/>&amp; dettagli</div>" },
    { op: "add", path: "/fields/Microsoft.VSTS.Common.Severity", value: "2 - High" },
    { op: "add", path: "/fields/System.Tags", value: "SERVICE_NOW; PRESIDIO_NOVA; RITM1234567; NON_IN_GARANZIA" },
  ]);
});

test("Azure DevOps work item rejects unsupported ServiceNow priority before sending", async () => {
  let called = false;
  const request: typeof fetch = async () => {
    called = true;
    return Response.json({ id: 1 });
  };

  await assert.rejects(
    createAzureDevOpsWorkItem({
      number: "RITM1234567",
      title: "Errore di test",
      description: "",
      priority: "Non specificata",
    }, configuration, "test-pat", request),
    AzureDevOpsError,
  );
  assert.equal(called, false);
});

test("Azure DevOps work item maps ServiceNow priority 4 to the configured low severity", async () => {
  let requestInit: RequestInit | undefined;
  const request: typeof fetch = async (_input, init) => {
    requestInit = init;
    return Response.json({ id: 743 });
  };

  await createAzureDevOpsWorkItem({
    number: "RITM0427686",
    title: "Test priorità bassa",
    description: "",
    priority: "4 - Bassa",
  }, configuration, "test-pat", request);

  const fields = JSON.parse(String(requestInit?.body)) as Array<{ path: string; value: string }>;
  assert.equal(fields.find(({ path }) => path === "/fields/Microsoft.VSTS.Common.Severity")?.value, "4 - Low");
});

test("TCS and SOGEI map ServiceNow priority levels to the matching severity levels by default", () => {
  const { azureDevOps, azureDevOpsSogei } = getDefaultOperationalConfiguration();
  for (const [priority, expected] of [
    ["1 - Critica", "1 - Critical"], ["2 - Alta", "2 - High"],
    ["3 - Moderate", "3 - Medium"], ["4 - Bassa", "4 - Low"],
  ]) {
    assert.equal(getAzureDevOpsSeverity({ priority }, azureDevOps), expected);
    assert.equal(getAzureDevOpsSeverity({ priority }, azureDevOpsSogei), expected);
  }
});

test("Azure DevOps transport failure marks the result as uncertain", async () => {
  const request: typeof fetch = async () => {
    throw new Error("transport failure");
  };
  await assert.rejects(
    createAzureDevOpsWorkItem({
      number: "RITM1234567",
      title: "Errore di test",
      description: "",
      priority: "2 - High",
    }, configuration, "test-pat", request),
    (error: unknown) => error instanceof AzureDevOpsError && error.outcomeUnknown,
  );
});

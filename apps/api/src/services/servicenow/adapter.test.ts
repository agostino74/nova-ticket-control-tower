import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getServiceNowConfiguration,
  ServiceNowApiError,
  ServiceNowTableApiAdapter,
} from "./adapter";

const configuration = {
  instanceUrl: "https://example.service-now.com",
  bearerToken: "test-token",
  assignmentGroupId: "0f781789c3bc971020843b577a013135",
};

test("reads only selected queue fields from the read-only Table API", async () => {
  let calledUrl: URL | undefined;
  let authorization = "";
  const adapter = new ServiceNowTableApiAdapter(configuration, async (input, init) => {
    calledUrl = new URL(String(input));
    authorization = new Headers(init?.headers).get("authorization") ?? "";
    return Response.json({
      result: [{
        sys_id: "request-id",
        number: "RITM0012345",
        short_description: "Accesso applicativo",
        sys_created_on: "2026-01-15 10:30:00",
        priority: "2 - High",
        urgency: "1 - High",
        state: "In Progress",
        assignment_group: "NOVA L2",
        assigned_to: "Operatore",
      }],
    });
  });

  const records = await adapter.getQueueSnapshot();

  assert.deepEqual(records, [{
    sys_id: "request-id",
    number: "RITM0012345",
    title: "Accesso applicativo",
    description: "",
    opened_at: "2026-01-15 10:30:00",
    priority: "2 - High",
    urgency: "1 - High",
    state: "In Progress",
    requester: "",
    assignment_group: "NOVA L2",
    internal_group: "",
    distributor: "",
    assigned_to: "Operatore",
    contracts_ci: "",
  }]);
  assert.equal(authorization, "Bearer test-token");
  assert.equal(calledUrl?.pathname, "/api/now/table/sc_req_item");
  assert.equal(
    calledUrl?.searchParams.get("sysparm_query"),
    "assignment_group=0f781789c3bc971020843b577a013135^u_tgroupISEMPTY",
  );
  assert.equal(calledUrl?.searchParams.get("sysparm_display_value"), "true");
  assert.equal(calledUrl?.searchParams.get("sysparm_fields"), "sys_id,number,short_description,sys_created_on,priority,urgency,state,assignment_group,assigned_to");
});

test("paginates the queue and rejects duplicate records", async () => {
  const requests: URL[] = [];
  const adapter = new ServiceNowTableApiAdapter(configuration, async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    const offset = Number(url.searchParams.get("sysparm_offset"));
    if (offset === 0) {
      return Response.json({
        result: Array.from({ length: 100 }, (_, index) => ({
          sys_id: `id-${index}`,
          number: `RITM${index}`,
        })),
      });
    }
    return Response.json({ result: [{ sys_id: "last", number: "RITM-LAST" }] });
  });

  const records = await adapter.getQueueSnapshot();
  assert.equal(records.length, 101);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].searchParams.get("sysparm_offset"), "100");

  const duplicateAdapter = new ServiceNowTableApiAdapter(configuration, async (input) => {
    const offset = new URL(String(input)).searchParams.get("sysparm_offset");
    return Response.json({
      result: offset === "0"
        ? Array.from({ length: 100 }, (_, index) => ({ sys_id: `id-${index}`, number: `RITM${index}` }))
        : [{ sys_id: "id-0", number: "RITM0" }],
    });
  });
  await assert.rejects(duplicateAdapter.getQueueSnapshot(), /record duplicati/);
});

test("rejects unauthorized API requests without surfacing response bodies", async () => {
  const adapter = new ServiceNowTableApiAdapter(configuration, async () => new Response(
    "sensitive upstream response",
    { status: 403 },
  ));
  await assert.rejects(adapter.getQueueSnapshot(), (error: unknown) =>
    error instanceof ServiceNowApiError
    && error.message.includes("permessi di lettura")
    && !error.message.includes("sensitive"),
  );
});

test("requires HTTPS, a token, and a valid instance origin", () => {
  assert.equal(getServiceNowConfiguration({}), null);
  assert.throws(
    () => getServiceNowConfiguration({
      SERVICENOW_INSTANCE_URL: "http://example.service-now.com",
      SERVICENOW_BEARER_TOKEN: "token",
    }),
    /HTTPS/,
  );
  assert.throws(
    () => getServiceNowConfiguration({
      SERVICENOW_INSTANCE_URL: "https://example.service-now.com/path",
      SERVICENOW_BEARER_TOKEN: "token",
    }),
    /solo l'origine/,
  );
});

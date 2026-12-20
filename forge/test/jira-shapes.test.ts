import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { CALCULATION_SEMANTICS_VERSION } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { ContainmentService } from "../src/containment.ts";
import { createReleaseValidator } from "../src/index.ts";
import { Jira, JiraError, SAMPLE_LABEL, type JiraResponse, type JiraTransport } from "../src/jira.ts";
import { parseSettings, type LabRecord, type SiteSettings } from "../src/records.ts";
import { LabService, sampleRecords, settingsVersion } from "../src/service.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { WorkflowSetup, type WorkflowSetupInput } from "../src/workflow.ts";

interface Fixture {
  kind: string;
  label: string;
  source: string;
}

interface WorkflowFixture extends Fixture {
  kind: "workflow";
  description: string;
  input: WorkflowSetupInput;
  inventory: unknown;
  usages: Record<string, unknown>;
  capabilities: unknown;
  validation: unknown;
}

interface PayloadFixture extends Fixture {
  kind: "payload";
  description: string;
  payload: unknown;
}

const FIXTURES = new URL("../../../test/fixtures/jira-shapes/", import.meta.url);
const APP = {
  appId: "fictional-app",
  environmentId: "fictional-environment",
  moduleKey: "asfound-release-gate",
};
const EXTENSION = "ari:cloud:ecosystem::extension/fictional-app/fictional-environment/static/asfound-release-gate";
const REFUSAL =
  "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.";

function load<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, FIXTURES), "utf8")) as T;
}
function workflowFixture(name: string): WorkflowFixture {
  return load<WorkflowFixture>(name);
}
function payloadFixture(name: string): unknown {
  return load<PayloadFixture>(name).payload;
}

interface FailureRule {
  method?: string;
  basePath?: string;
  occurrence?: number;
  status: number;
}

interface RecordedCall {
  path: string;
  method: string;
  body: unknown;
}

function response(status: number, value?: unknown): JiraResponse {
  return {
    status,
    ok: status < 400,
    async text() {
      return value === undefined ? "" : JSON.stringify(value);
    },
  };
}

function matchesRule(rule: FailureRule | undefined, method: string, base: string, count: number): boolean {
  return (
    rule !== undefined &&
    (rule.method === undefined || rule.method === method) &&
    (rule.basePath === undefined || rule.basePath === base) &&
    (rule.occurrence === undefined || rule.occurrence === count)
  );
}

function workflowHarness(data: WorkflowFixture, failure?: FailureRule) {
  const inventory = structuredClone(data.inventory) as {
    workflows?: Record<string, unknown>[];
    statuses?: unknown;
  };
  const usages = structuredClone(data.usages ?? {}) as Record<string, unknown>;
  const capabilities = structuredClone(data.capabilities ?? {});
  const validation = structuredClone(data.validation ?? { errors: [] });
  const calls: RecordedCall[] = [];
  const counts = new Map<string, number>();
  const request: JiraTransport = async (path, options) => {
    const body: unknown = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method, body });
    const base = path.split("?")[0];
    const key = `${options.method} ${base}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (matchesRule(failure, options.method, base, count))
      return response(failure!.status, { errorMessages: ["private Jira error"] });
    if (options.method === "POST" && base === "/rest/api/3/workflows")
      return response(200, inventory);
    if (options.method === "GET" && /^\/rest\/api\/3\/workflow\/[^/]+\/projectUsages$/.test(base)) {
      const token = new URL(path, "https://fictional.invalid").searchParams.get("nextPageToken") ?? "";
      if (!(token in usages)) throw new Error(`Unexpected usage page token: ${token}`);
      return response(200, usages[token]);
    }
    if (options.method === "GET" && base === "/rest/api/3/workflows/capabilities")
      return response(200, capabilities);
    if (options.method === "POST" && base === "/rest/api/3/workflows/update/validation")
      return response(200, validation);
    if (options.method === "POST" && base === "/rest/api/3/workflows/update") {
      const update = body as { workflows: Record<string, unknown>[] };
      if (Array.isArray(inventory.workflows) && inventory.workflows[0])
        inventory.workflows[0] = {
          ...inventory.workflows[0],
          ...structuredClone(update.workflows[0]),
          taskId: null,
        };
      return response(200, { workflows: inventory.workflows, taskId: null });
    }
    throw new Error(`Unexpected workflow request: ${options.method} ${path}`);
  };
  return { setup: new WorkflowSetup(request), calls };
}

const basePath = (path: string) => path.split("?")[0];
const isInventoryRead = (call: RecordedCall) =>
  call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows";
const writeRequests = (calls: RecordedCall[]) =>
  calls.filter((call) => call.method !== "GET" && !isInventoryRead(call));
const updateRequests = (calls: RecordedCall[]) =>
  calls.filter(
    (call) => call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows/update",
  );
const validationRequests = (calls: RecordedCall[]) =>
  calls.filter(
    (call) =>
      call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows/update/validation",
  );
const usageRequests = (calls: RecordedCall[]) =>
  calls.filter((call) => basePath(call.path).endsWith("/projectUsages"));

type GateParameters = { key?: string; disabled?: string; config?: string; tag?: string };
interface PayloadTransition {
  id?: string;
  validators?: { ruleKey?: string; parameters?: GateParameters }[];
}
interface UpdatePayload {
  statuses: Record<string, unknown>[];
  workflows: {
    id?: unknown;
    description?: unknown;
    version?: unknown;
    statuses?: Record<string, unknown>[];
    transitions: PayloadTransition[];
  }[];
}

function bodyPayload(call: RecordedCall): UpdatePayload {
  return call.body as UpdatePayload;
}
function addedGate(transition: PayloadTransition): GateParameters | undefined {
  return transition.validators?.find(({ parameters }) => parameters?.key === EXTENSION)?.parameters;
}

test("every jira-shapes fixture carries a recorded or synthesized label and a source", () => {
  const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".json"));
  assert.ok(files.length >= 40, `expected at least 40 fixtures, found ${files.length}`);
  for (const file of files) {
    const data = load<Record<string, unknown>>(file);
    assert.ok(data.kind === "workflow" || data.kind === "payload", file);
    assert.ok(data.label === "recorded" || data.label === "synthesized", file);
    assert.equal(typeof data.source, "string", file);
    assert.ok((data.source as string).length > 20, file);
  }
});

test("team-managed workflow passes preflight, install and inspect", async () => {
  const data = workflowFixture("team-managed-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  assert.match(preflight.message, /Software workflow for project KAN.*ready for setup/);
  assert.equal(writeRequests(app.calls).length, 0);
  let leased = 0;
  const installed = await app.setup.install(data.input, async (update) => {
    leased += 1;
    return update();
  });
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  assert.equal(installed.workflowId, "workflow-team-managed-1");
  assert.equal(leased, 1);
  const updates = updateRequests(app.calls);
  assert.equal(updates.length, 1);
  const payload = bodyPayload(updates[0]);
  assert.deepEqual(payload.statuses.map((status) => status.description), [null, null]);
  assert.equal(validationRequests(app.calls).length, 1);
  assert.deepEqual(
    (validationRequests(app.calls)[0].body as { payload: unknown }).payload,
    payload,
  );
  const gate = addedGate(payload.workflows[0].transitions[1]);
  assert.equal(gate?.disabled, "false");
  assert.equal(gate?.config, "{}");
  assert.equal(gate?.tag, "asfound-release-gate");
  assert.equal(payload.workflows[0].transitions[0].validators?.length ?? 0, 0);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  assert.deepEqual(inspected.coverage?.transitions, [{ id: "31", statusId: "12" }]);
});

test("company-managed workflow preserves every field and guards the Done transition", async () => {
  const data = workflowFixture("company-managed-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  const installed = await app.setup.install(data.input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  const payload = bodyPayload(updateRequests(app.calls)[0]);
  assert.deepEqual(payload.statuses.map((status) => status.description), [null, null, null]);
  const workflow = payload.workflows[0];
  assert.equal(workflow.id, "ari:cloud:jira:12345678-1234-1234-1234-123456789012:workflow/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(workflow.description, "Keep this description");
  assert.deepEqual(workflow.version, { id: "version-company-4", versionNumber: 4 });
  assert.equal(workflow.transitions[2].id, "13");
  assert.equal(addedGate(workflow.transitions[2])?.disabled, "false");
  for (const index of [0, 1, 3])
    assert.equal(workflow.transitions[index].validators?.length ?? 0, 0);
  assert.deepEqual(
    payload.statuses.map(({ id, statusReference }) => ({ id, statusReference })),
    [
      { id: "1", statusReference: "1" },
      { id: "2", statusReference: "2" },
      { id: "3", statusReference: "3" },
    ],
  );
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  assert.deepEqual(inspected.coverage?.transitions, [{ id: "13", statusId: "3" }]);
  const expected = createHash("sha256")
    .update(JSON.stringify([
      "10000", "10001", "done", EXTENSION,
      "ari:cloud:jira:12345678-1234-1234-1234-123456789012:workflow/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      "version-company-4", 4, [{ id: "13", statusId: "3" }],
    ]))
    .digest("hex");
  assert.equal(inspected.coverage?.id, expected);
});

for (const file of ["team-managed-empty-description.json", "company-managed-empty-description.json"])
  test(`${file} installs and sends empty-string status descriptions unchanged`, async () => {
    const data = workflowFixture(file);
    const app = workflowHarness(data);
    const preflight = await app.setup.preflight(data.input);
    assert.equal(preflight.compatible, true);
    const installed = await app.setup.install(data.input);
    assert.equal(installed.installed, true);
    const payload = bodyPayload(updateRequests(app.calls)[0]);
    assert.ok(payload.statuses.length > 0);
    assert.ok(payload.statuses.every((status) => status.description === ""));
    assert.equal(validationRequests(app.calls).length, 1);
  });

test("a workflow shared through a scheme across two usage pages is refused with copy guidance and zero writes", async () => {
  const data = workflowFixture("shared-scheme-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.match(preflight.message, /shared with another space/i);
  assert.match(preflight.message, /associate a copy used only by this space/i);
  assert.equal(usageRequests(app.calls).length, 2);
  assert.match(usageRequests(app.calls)[1].path, /nextPageToken=page-2/);
  assert.equal(writeRequests(app.calls).length, 0);
  let leased = 0;
  const installed = await app.setup.install(data.input, async (update) => {
    leased += 1;
    return update();
  });
  assert.equal(installed.installed, false);
  assert.equal(installed.message, preflight.message);
  assert.equal(leased, 0);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, false);
  assert.match(inspected.message, /shared or its exclusive use could not be established/i);
  assert.match(inspected.message, /configure the shared workflow manually/i);
  assert.equal(writeRequests(app.calls).length, 0);
});

test("an already gated workflow shared through a scheme needs only the inventory read", async () => {
  const data = workflowFixture("shared-scheme-gated-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  const installed = await app.setup.install(data.input, () => assert.fail("No write lease expected"));
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  assert.deepEqual(inspected.coverage?.transitions, [{ id: "12", statusId: "2" }]);
  assert.ok(app.calls.every(isInventoryRead));
  assert.equal(usageRequests(app.calls).length, 0);
});

test("the read-only system workflow returns copy-and-associate guidance from preflight, install and inspect", async () => {
  const data = workflowFixture("read-only-system-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  for (const pattern of [
    /read-only/i,
    /copy it to an editable workflow/i,
    /associate the copy with the configured work-item type/i,
    /every release transition/i,
    /shared with another space or its exclusive use could not be established/i,
  ])
    assert.match(preflight.message, pattern);
  assert.equal(writeRequests(app.calls).length, 0);
  let leased = 0;
  const installed = await app.setup.install(data.input, async (update) => {
    leased += 1;
    return update();
  });
  assert.equal(installed.installed, false);
  assert.equal(installed.message, preflight.message);
  assert.equal(leased, 0);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, false);
  assert.match(inspected.message, /read-only/i);
  assert.match(inspected.message, /copy it to an editable workflow/i);
  assert.match(inspected.message, /associate the copy/i);
  assert.equal(writeRequests(app.calls).length, 0);
});

test("several Done-category statuses guard only the statuses Configure names", async () => {
  const data = workflowFixture("several-done-statuses.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  const installed = await app.setup.install(data.input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 3);
  const payload = bodyPayload(updateRequests(app.calls)[0]);
  for (const index of [1, 2, 4])
    assert.equal(addedGate(payload.workflows[0].transitions[index])?.disabled, "false");
  for (const index of [0, 3])
    assert.equal(payload.workflows[0].transitions[index].validators?.length ?? 0, 0);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  assert.deepEqual(inspected.coverage?.transitions, [
    { id: "12", statusId: "2" },
    { id: "13", statusId: "3" },
    { id: "15", statusId: "3" },
  ]);
});

test("an unlisted Done-category status is not a release status", async () => {
  const data = workflowFixture("several-done-statuses.json");
  const app = workflowHarness(data);
  const input = { ...data.input, releaseStatus: "Done", additionalReleaseStatuses: undefined };
  const installed = await app.setup.install(input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  const payload = bodyPayload(updateRequests(app.calls)[0]);
  assert.equal(addedGate(payload.workflows[0].transitions[1])?.disabled, "false");
  for (const index of [2, 3, 4])
    assert.equal(payload.workflows[0].transitions[index].validators?.length ?? 0, 0);
  assert.deepEqual((await app.setup.inspect(input)).coverage?.transitions, [
    { id: "12", statusId: "2" },
  ]);
});

test("additional release statuses add their own Done-category status without catching the rest", async () => {
  const data = workflowFixture("several-done-statuses.json");
  const app = workflowHarness(data);
  const input = { ...data.input, releaseStatus: "Done", additionalReleaseStatuses: ["Cancelled"] };
  const installed = await app.setup.install(input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 2);
  const payload = bodyPayload(updateRequests(app.calls)[0]);
  for (const index of [1, 3])
    assert.equal(addedGate(payload.workflows[0].transitions[index])?.disabled, "false");
  for (const index of [2, 4])
    assert.equal(payload.workflows[0].transitions[index].validators?.length ?? 0, 0);
  assert.deepEqual((await app.setup.inspect(input)).coverage?.transitions, [
    { id: "12", statusId: "2" },
    { id: "14", statusId: "4" },
  ]);
});

test("a localized Done status passes when Configure names it", async () => {
  const data = workflowFixture("localized-done-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  assert.match(preflight.message, /incoming transition: "Erledigt"/);
  const installed = await app.setup.install(data.input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  const expected = createHash("sha256")
    .update(JSON.stringify([
      "10000", "10001", "erledigt", EXTENSION,
      "workflow-localized", "version-local-0", 0, [{ id: "12", statusId: "2" }],
    ]))
    .digest("hex");
  assert.equal(inspected.coverage?.id, expected);
});

test("a localized Done status matches case-insensitively with surrounding spaces", async () => {
  const data = workflowFixture("localized-done-workflow.json");
  const input = { ...data.input, releaseStatus: "  ERLEDIGT  " };
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(input);
  assert.equal(preflight.compatible, true);
  assert.match(preflight.message, /incoming transition: "ERLEDIGT"/);
  const installed = await app.setup.install(input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  const inspected = await app.setup.inspect(input);
  assert.equal(inspected.installed, true);
  const expected = createHash("sha256")
    .update(JSON.stringify([
      "10000", "10001", "erledigt", EXTENSION,
      "workflow-localized", "version-local-0", 0, [{ id: "12", statusId: "2" }],
    ]))
    .digest("hex");
  assert.equal(inspected.coverage?.id, expected);
});

test("the default Done against a localized workflow is refused with the named-status guidance", async () => {
  const data = workflowFixture("localized-done-workflow.json");
  const input = { ...data.input, releaseStatus: "Done" };
  const app = workflowHarness(data);
  const expected =
    'Workflow "Workflow lokalisiert" has no status named "Done". Statuses in this workflow (Done-category first): "Erledigt", "Offen". In Configure, choose release statuses that exist in this workflow. Nothing was changed.';
  const preflight = await app.setup.preflight(input);
  assert.equal(preflight.compatible, false);
  assert.equal(preflight.message, expected);
  assert.equal(writeRequests(app.calls).length, 0);
  let leased = 0;
  const installed = await app.setup.install(input, async (update) => {
    leased += 1;
    return update();
  });
  assert.equal(installed.installed, false);
  assert.equal(installed.message, expected);
  assert.equal(leased, 0);
  const inspected = await app.setup.inspect(input);
  assert.equal(inspected.installed, false);
  assert.equal(
    inspected.message,
    "No transition reaches the configured release status. Choose the actual release status and check again.",
  );
  assert.equal(writeRequests(app.calls).length, 0);
});

test("a global transition with empty links counts as an incoming release transition", async () => {
  const data = workflowFixture("global-transitions.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  const installed = await app.setup.install(data.input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 1);
  const payload = bodyPayload(updateRequests(app.calls)[0]);
  assert.equal(addedGate(payload.workflows[0].transitions[1])?.disabled, "false");
  assert.equal(payload.workflows[0].transitions[0].validators?.length ?? 0, 0);
  assert.deepEqual((await app.setup.inspect(data.input)).coverage?.transitions, [
    { id: "12", statusId: "2" },
  ]);
});

test("a release status with no incoming transition is refused with a field-specific no-transition message", async () => {
  const data = workflowFixture("no-incoming-transition.json");
  const app = workflowHarness(data);
  const expected =
    'Workflow "No incoming workflow": no transition reaches "Done". Add a transition into each listed status in the Jira workflow editor.';
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.equal(preflight.message, expected);
  let leased = 0;
  const installed = await app.setup.install(data.input, async (update) => {
    leased += 1;
    return update();
  });
  assert.equal(installed.installed, false);
  assert.equal(installed.message, expected);
  assert.equal(leased, 0);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, false);
  assert.equal(
    inspected.message,
    'No transition reaches the configured release status "Done". Every configured release status needs a guarded transition; choose existing statuses and check again.',
  );
  assert.equal(writeRequests(app.calls).length, 0);
});

test("a workflow status without statusReference or id fails closed through preflight and install", async () => {
  const data = workflowFixture("absent-status-reference.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.ok(
    preflight.message.includes("workflow.statuses[0].statusReference was missing"),
    preflight.message,
  );
  await assert.rejects(
    app.setup.install(data.input, (update) => update()),
    /workflow\.statuses\[0\]\.statusReference was missing/,
  );
  assert.equal(writeRequests(app.calls).length, 0);
  assert.equal(validationRequests(app.calls).length, 0);
});

test("inspect names the unresolved destination field path", async () => {
  const data = workflowFixture("unresolved-destinations.json");
  const app = workflowHarness(data);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, false);
  assert.equal(
    inspected.message,
    "Jira returned missing or conflicting destination status details (workflow.transitions[].toStatusReference against statuses[].statusReference). Open the workflow editor to verify every release transition, then retry.",
  );
  assert.equal(writeRequests(app.calls).length, 0);
});

test("preflight names the unresolved destination field path", async () => {
  const data = workflowFixture("unresolved-destinations.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.ok(preflight.message.includes("incomplete destination details"), preflight.message);
  assert.ok(
    preflight.message.includes(
      "(workflow.transitions[].toStatusReference against statuses[].statusReference)",
    ),
    preflight.message,
  );
  const installed = await app.setup.install(data.input, () => assert.fail("No write lease expected"));
  assert.equal(installed.installed, false);
  assert.equal(installed.message, preflight.message);
  assert.equal(writeRequests(app.calls).length, 0);
});

test("inspect names the transition inventory version fields when the version id is missing", async () => {
  const data = workflowFixture("inspect-version-id-missing.json");
  const app = workflowHarness(data);
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  assert.ok(
    inspected.message.includes(
      "(workflow.version.id, workflow.version.versionNumber, workflow.transitions[].id)",
    ),
    inspected.message,
  );
  assert.equal(writeRequests(app.calls).length, 0);
});

test("a changed projectUsages workflowId names the field in preflight and install", async () => {
  const data = workflowFixture("team-managed-workflow.json");
  (data.usages[""] as { workflowId: string }).workflowId = "workflow-other";
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.ok(
    preflight.message.includes("the workflow identity changed (projectUsages.workflowId)"),
    preflight.message,
  );
  assert.equal(
    preflight.message.split(
      "Retry the workflow check or open the workflow editor to review the release gate",
    ).length - 1,
    1,
    preflight.message,
  );
  await assert.rejects(
    app.setup.install(data.input, (update) => update()),
    /the workflow identity changed \(projectUsages\.workflowId\)/,
  );
  assert.equal(writeRequests(app.calls).length, 0);
});

test("preflight names the incomplete status details field path", async () => {
  const data = workflowFixture("incomplete-status-details.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.ok(preflight.message.includes("incomplete status details"), preflight.message);
  assert.ok(
    preflight.message.includes(
      "(statuses.name for workflow.statuses[2].statusReference)",
    ),
    preflight.message,
  );
  const installed = await app.setup.install(data.input, () => assert.fail("No write lease expected"));
  assert.equal(installed.installed, false);
  assert.equal(installed.message, preflight.message);
  assert.equal(writeRequests(app.calls).length, 0);
});

test("preflight repeats the retry action once when it wraps a workflow response error", async () => {
  const data = workflowFixture("invalid-inventory-array.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  const action = "Retry the workflow check or open the workflow editor to review the release gate";
  assert.equal(preflight.message.split(action).length - 1, 1, preflight.message);
  assert.match(preflight.message, /inventory was an array\.$/);
});

test("numeric workflow, version, status, transition and project ids pass as strings", async () => {
  const data = workflowFixture("numeric-ids-workflow.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, true);
  const installed = await app.setup.install(data.input);
  assert.equal(installed.installed, true);
  assert.equal(installed.workflowId, "7001");
  assert.equal(installed.transitionCount, 1);
  const payload = bodyPayload(updateRequests(app.calls)[0]);
  assert.deepEqual(
    payload.statuses.map(({ id, statusReference }) => ({ id, statusReference })),
    [
      { id: "11", statusReference: "11" },
      { id: "12", statusReference: "12" },
    ],
  );
  assert.deepEqual(payload.workflows[0].version, { id: 5501, versionNumber: 0 });
  const inspected = await app.setup.inspect(data.input);
  assert.equal(inspected.installed, true);
  assert.equal(inspected.workflowId, "7001");
  assert.deepEqual(inspected.coverage?.transitions, [{ id: "31", statusId: "12" }]);
  const expected = createHash("sha256")
    .update(JSON.stringify([
      "10000", "10001", "done", EXTENSION, "7001", "5501", 0,
      [{ id: "31", statusId: "12" }],
    ]))
    .digest("hex");
  assert.equal(inspected.coverage?.id, expected);
});

for (const file of ["usage-token-absent.json", "usage-token-empty.json"])
  test(`${file} ends projectUsages pagination and installs`, async () => {
    const data = workflowFixture(file);
    const app = workflowHarness(data);
    const preflight = await app.setup.preflight(data.input);
    assert.equal(preflight.compatible, true);
    const installed = await app.setup.install(data.input);
    assert.equal(installed.installed, true);
    assert.equal(installed.transitionCount, 1);
    assert.equal(usageRequests(app.calls).length, 3);
  });

test("a missing nextPageToken on the second usage page ends pagination after accumulating both pages", async () => {
  const data = workflowFixture("usage-token-absent-second-page.json");
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(data.input);
  assert.equal(preflight.compatible, false);
  assert.match(preflight.message, /shared with another space/i);
  const usages = usageRequests(app.calls);
  assert.equal(usages.length, 2);
  assert.match(usages[1].path, /nextPageToken=page-2/);
  assert.equal(writeRequests(app.calls).length, 0);
});

interface ConfigurePayloads {
  project: unknown;
  issueTypePages: Record<string, unknown>;
  linkTypes: unknown;
  projects?: Record<string, unknown>;
}

function jiraPayloadTransport(payloads: ConfigurePayloads): JiraTransport {
  return async (path, options) => {
    const base = path.split("?")[0];
    const project = /^\/rest\/api\/3\/project\/(\d+)$/.exec(base);
    if (options.method === "GET" && project)
      return response(200, payloads.projects?.[project[1]] ?? payloads.project);
    if (options.method === "GET" && /^\/rest\/api\/3\/issue\/createmeta\/\d+\/issuetypes$/.test(base)) {
      const startAt =
        new URL(path, "https://fictional.invalid").searchParams.get("startAt") ?? "0";
      return response(200, payloads.issueTypePages[startAt] ?? { total: 0, issueTypes: [] });
    }
    if (options.method === "GET" && base === "/rest/api/3/issueLinkType")
      return response(200, payloads.linkTypes);
    if (options.method === "GET" && base === "/rest/api/3/mypermissions") {
      const permission =
        new URL(path, "https://fictional.invalid").searchParams.get("permissions") ?? "";
      return response(200, { permissions: { [permission]: { havePermission: true } } });
    }
    throw new Error(`Unexpected payload request: ${options.method} ${path}`);
  };
}

function configureHarness(payloads: ConfigurePayloads) {
  let saved: SiteSettings | undefined;
  const db = {
    async acquireLease() { return true; },
    async releaseLease() {},
    async isResetting() { return false; },
    async getSettings() { return saved; },
    async listRecords() { return []; },
    async isSampleCreating() { return false; },
    async saveSettings(_site: string, value: SiteSettings) { saved = value; },
  };
  return {
    service: new LabService(db as never, new Jira(jiraPayloadTransport(payloads))),
    saved: () => saved,
    seed(value: SiteSettings) {
      saved = value;
    },
  };
}

function scenarioPayloads(): ConfigurePayloads {
  const project = payloadFixture("payload-project-non-task.json") as {
    project: unknown;
    issueTypePages: Record<string, unknown>;
  };
  return {
    project: project.project,
    issueTypePages: project.issueTypePages,
    linkTypes: payloadFixture("payload-link-types-without-relates.json"),
  };
}

test("Configure accepts numeric Jira ids, a renamed link type and a non-Task work type", async () => {
  const app = configureHarness(scenarioPayloads());
  await app.service.configure(
    "site-a",
    {
      projectId: 10000,
      issueTypeId: 102,
      linkTypeId: 10001,
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
      releaseStatus: "Done",
    },
    "jira",
    null,
  );
  assert.deepEqual(app.saved(), {
    projectId: "10000",
    issueTypeId: "102",
    linkTypeId: "10001",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
    releaseStatus: "Done",
  });
});

test("Configure ignores client release status ids and keeps stored ids only for unchanged space, work type and release statuses", async () => {
  const app = configureHarness({
    ...scenarioPayloads(),
    projects: {
      "20000": {
        id: "20000",
        key: "OPS",
        name: "Operations",
        projectTypeKey: "software",
      },
    },
  });
  const draft = {
    projectId: "10000",
    issueTypeId: "102",
    linkTypeId: "10001",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
    releaseStatus: "Done",
  };
  await app.service.configure("site-a", { ...draft, releaseStatusIds: ["forged"] }, "jira", null);
  assert.equal(app.saved()?.releaseStatusIds, undefined);
  const previous = { ...app.saved()!, releaseStatusIds: ["42"] };
  app.seed(previous);
  await app.service.configure(
    "site-a",
    { ...draft, approverGroup: "qa-approvers", releaseStatusIds: ["forged"] },
    "jira",
    settingsVersion(previous),
  );
  assert.deepEqual(app.saved()?.releaseStatusIds, ["42"]);
  assert.equal(app.saved()?.approverGroup, "qa-approvers");
  const kept = app.saved()!;
  await app.service.configure(
    "site-a",
    { ...draft, releaseStatus: "Released", releaseStatusIds: ["forged"] },
    "jira",
    settingsVersion(kept),
  );
  assert.equal(app.saved()?.releaseStatusIds, undefined);
  app.seed({ ...app.saved()!, releaseStatusIds: ["42"] });
  await app.service.configure(
    "site-a",
    { ...draft, issueTypeId: "101", releaseStatus: "Released", releaseStatusIds: ["forged"] },
    "jira",
    settingsVersion(app.saved()!),
  );
  assert.equal(app.saved()?.releaseStatusIds, undefined);
  app.seed({
    projectId: "10000",
    issueTypeId: "102",
    linkTypeId: "10001",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
    releaseStatus: "Done",
    releaseStatusIds: ["42"],
  });
  await app.service.configure(
    "site-a",
    { ...draft, projectId: "20000" },
    "jira",
    settingsVersion(app.saved()!),
  );
  assert.equal(app.saved()?.projectId, "20000");
  assert.equal(app.saved()?.releaseStatusIds, undefined, "a changed space clears stored ids");
});

test("Configure refuses a subtask work type", async () => {
  const app = configureHarness(scenarioPayloads());
  await assert.rejects(
    app.service.configure(
      "site-a",
      {
        projectId: "10000",
        issueTypeId: "103",
        linkTypeId: "10001",
        policy: "step",
        writeBack: "system",
        recordsMode: "jira",
      },
      "jira",
      null,
    ),
    /existing non-subtask work-item type/,
  );
  assert.equal(app.saved(), undefined);
});

test("a project whose configured work type is not Task passes preflight, install and the self-test space check", async () => {
  const configured = {
    projectId: "10000",
    issueTypeId: "102",
    linkTypeId: "10001",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
  } as SiteSettings;
  const data = workflowFixture("company-managed-workflow.json");
  const input = { ...data.input, ...APP, projectId: configured.projectId, issueTypeId: configured.issueTypeId };
  const app = workflowHarness(data);
  const preflight = await app.setup.preflight(input);
  assert.equal(preflight.compatible, true);
  assert.equal((await app.setup.install(input)).installed, true);

  let choice: string | undefined;
  const db = {
    async probeStorage() {},
    async acquireLease() { return true; },
    async releaseLease() {},
    async getSettings() { return configured; },
    async isResetting() { return false; },
    async listRecords() { return []; },
    async getSampleChoice() { return choice; },
    async listMeasurements() { return []; },
    async listChecks() { return []; },
    async isSampleCreating() { return false; },
  };
  const selfTest = new SetupSelfTest(db as never, new Jira(jiraPayloadTransport(scenarioPayloads())));
  const result = await selfTest.run("site-a");
  const check = (name: string) => result.checks.find((entry) => entry.name === name)!;
  assert.equal(check("App permissions").ok, true);
  assert.equal(check("Software space").ok, true);
  assert.match(check("Software space").message, /existing work-item type is available/);
  assert.equal(check("Issue links").ok, false);
  assert.match(check("Issue links").message, /Finish Create sample lab/);
  assert.equal(result.optional[0].name, "Workflow protection");
  assert.equal(result.optional[0].checked, false);
});

test("the self-test names link-type repair when the configured link type is not present", async () => {
  const configured: SiteSettings = {
    projectId: "10000",
    issueTypeId: "102",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
  };
  const db = {
    async probeStorage() {},
    async acquireLease() { return true; },
    async releaseLease() {},
    async getSettings() { return configured; },
    async isResetting() { return false; },
    async listRecords() { return []; },
    async getSampleChoice() { return undefined; },
    async listMeasurements() { return []; },
    async listChecks() { return []; },
    async isSampleCreating() { return false; },
  };
  const selfTest = new SetupSelfTest(db as never, new Jira(jiraPayloadTransport(scenarioPayloads())));
  const result = await selfTest.run("site-a");
  const links = result.checks.find((entry) => entry.name === "Issue links")!;
  assert.equal(links.ok, false);
  assert.match(links.message, /Choose an existing work-item link type and save settings/);
});

const invalidWorkflowCases: {
  file: string;
  message: string;
  prefix?: string;
  preflightCompatible?: boolean;
}[] = [
  { file: "invalid-inventory-array.json", message: "inventory was an array" },
  { file: "invalid-workflows-string.json", message: "inventory.workflows was a string" },
  { file: "invalid-workflow-id.json", message: "workflow.id was missing" },
  { file: "invalid-version-number.json", message: "workflow.version.versionNumber was not a non-negative whole number" },
  { file: "invalid-transitions-string.json", message: "workflow.transitions was a string" },
  { file: "invalid-transition-entry.json", message: "workflow.transitions[0] was null" },
  { file: "invalid-statuses-missing.json", message: "workflow.statuses was missing" },
  { file: "invalid-status-reference.json", message: "workflow.statuses[0].statusReference was missing" },
  { file: "invalid-status-name.json", message: "statuses[1].name was missing" },
  { file: "invalid-status-id.json", message: "statuses[1].id was missing" },
  { file: "invalid-status-category.json", message: "statuses[1].statusCategory was missing", preflightCompatible: true },
  { file: "invalid-usage-projects-missing.json", message: "projectUsages.projects was missing" },
  { file: "invalid-usage-values-missing.json", message: "projectUsages.projects.values was missing" },
  { file: "invalid-usage-project-id.json", message: "projectUsages.projects.values[0].id was null" },
  { file: "invalid-usage-token-number.json", message: "projectUsages.nextPageToken was a number" },
  { file: "invalid-usage-empty-page-token.json", message: "projectUsages.projects.nextPageToken", prefix: "Jira returned an incomplete or repeated workflow usage page" },
  { file: "invalid-capabilities-rules.json", message: "capabilities.forgeRules was a string" },
  { file: "invalid-capabilities-entry.json", message: "capabilities.forgeRules[0] was a number" },
  { file: "invalid-validation-errors.json", message: "validation.errors was a string", preflightCompatible: true },
  { file: "invalid-validation-errors-missing.json", message: "validation.errors was missing", preflightCompatible: true },
  { file: "invalid-status-description.json", message: "statuses[1].description was a number", preflightCompatible: true },
  { file: "invalid-validation-array.json", message: "validation was an array", preflightCompatible: true },
  { file: "invalid-validators-string.json", message: "workflow.transitions[1].validators was a string" },
  { file: "invalid-validator-parameters.json", message: "workflow.transitions[1].validators[0].parameters was a string" },
];

for (const entry of invalidWorkflowCases)
  test(`invalid workflow shape ${entry.file} fails with the field path`, async () => {
    const data = workflowFixture(entry.file);
    const app = workflowHarness(data);
    const prefix = entry.prefix ?? "Jira returned an invalid workflow response:";
    const preflight = await app.setup.preflight(data.input);
    if (entry.preflightCompatible) {
      assert.equal(preflight.compatible, true);
    } else {
      assert.equal(preflight.compatible, false);
      assert.match(preflight.message, /Jira returned no valid response/);
      assert.ok(preflight.message.includes(entry.message), preflight.message);
      assert.ok(preflight.message.includes(prefix), preflight.message);
    }
    const caught = await app.setup
      .install(data.input, (update) => update())
      .then(() => undefined, (error: unknown) => error);
    assert.ok(caught instanceof Error, "install must reject the malformed shape");
    assert.ok(caught.message.startsWith(prefix), caught.message);
    assert.ok(caught.message.includes(entry.message), caught.message);
    assert.equal(updateRequests(app.calls).length, 0);
    if (!entry.preflightCompatible) assert.equal(writeRequests(app.calls).length, 0);
  });

interface RefusalOptions {
  issue?: unknown;
  transitions?: unknown;
  fail?: FailureRule;
  postStatus?: number;
  postText?: string;
  lotIssueId?: string;
}

function refusalHarness(options: RefusalOptions = {}) {
  const issue = structuredClone(options.issue ?? payloadFixture("payload-issue-numeric.json"));
  const transitions = structuredClone(
    options.transitions ?? payloadFixture("payload-issue-transitions-numeric.json"),
  );
  const lotIssueId = options.lotIssueId ?? "50001";
  let refusal = "";
  const calls: RecordedCall[] = [];
  const counts = new Map<string, number>();
  const request: JiraTransport = async (path, requestOptions) => {
    calls.push({
      path,
      method: requestOptions.method,
      body: requestOptions.body ? JSON.parse(requestOptions.body) : undefined,
    });
    const base = basePath(path);
    const key = `${requestOptions.method} ${base}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    if (matchesRule(options.fail, requestOptions.method, base, count))
      return response(options.fail!.status, { errorMessages: ["private Jira error"] });
    if (requestOptions.method === "GET" && base === `/rest/api/3/issue/${lotIssueId}`)
      return response(200, issue);
    if (requestOptions.method === "GET" && base === `/rest/api/3/issue/${lotIssueId}/transitions`)
      return response(200, transitions);
    if (requestOptions.method === "POST" && base === `/rest/api/3/issue/${lotIssueId}/transitions`) {
      const status = options.postStatus ?? 400;
      return {
        status,
        ok: status < 400,
        async text() {
          if (options.postText !== undefined) return options.postText;
          return status === 400 ? JSON.stringify({ errorMessages: [refusal] }) : "";
        },
      };
    }
    throw new Error(`Unexpected refusal request: ${requestOptions.method} ${path}`);
  };
  return {
    setup: new WorkflowSetup(request),
    calls,
    setRefusal: (value: string) => {
      refusal = value;
    },
  };
}

const refusalInput: WorkflowSetupInput = {
  projectId: "10000",
  issueTypeId: "10001",
  releaseStatus: "Done",
  ...APP,
};
const refusalCoverage = { id: "coverage-a", transitions: [{ id: "31", statusId: "12" }] };

test("observeReleaseRefusal accepts numeric issue, transition and status ids", async () => {
  const app = refusalHarness();
  let attempted: { id: string; name: string; statusId: string } | undefined;
  const observation = await app.setup.observeReleaseRefusal(
    refusalInput,
    "50001",
    refusalCoverage,
    async (transition) => {
      attempted = transition;
      app.setRefusal("refusal-reference-1");
      return "refusal-reference-1";
    },
  );
  assert.deepEqual(attempted, { id: "31", name: "Done", statusId: "12" });
  assert.equal(typeof observation, "object");
  assert.equal((observation as { transitionId: string }).transitionId, "31");
  assert.equal((observation as { transition: string }).transition, "Done");
  assert.equal((observation as { status: string }).status, "Held");
  const post = app.calls.find(
    ({ method, path }) => method === "POST" && basePath(path) === "/rest/api/3/issue/50001/transitions",
  );
  assert.deepEqual(post?.body, { transition: { id: "31" } });
});

test("observeReleaseRefusal names a missing issue fields object", async () => {
  const app = refusalHarness({ issue: payloadFixture("payload-issue-fields-missing.json") });
  await assert.rejects(
    app.setup.observeReleaseRefusal(refusalInput, "50001", refusalCoverage, async () => "never"),
    /issue\.fields was missing/,
  );
});

test("observeReleaseRefusal names a malformed issue transition destination", async () => {
  const app = refusalHarness({
    transitions: payloadFixture("payload-issue-transitions-bad-to.json"),
  });
  await assert.rejects(
    app.setup.observeReleaseRefusal(refusalInput, "50001", refusalCoverage, async () => "never"),
    /transitions\.transitions\[0\]\.to was null/,
  );
});

test("observeReleaseRefusal reports a lot already in the release status", async () => {
  const issue = structuredClone(payloadFixture("payload-issue-numeric.json")) as {
    fields: { status: { id: number; name: string } };
  };
  issue.fields.status = { id: 12, name: "Done" };
  const app = refusalHarness({ issue });
  const result = await app.setup.observeReleaseRefusal(
    refusalInput, "50001", refusalCoverage, async () => "never",
  );
  assert.match(String(result), /already in the release status/);
  assert.equal(app.calls.length, 1);
});

test("observeReleaseRefusal reports a lot already in a stored release status id", async () => {
  const issue = structuredClone(payloadFixture("payload-issue-numeric.json")) as {
    fields: { status: { id: number; name: string } };
  };
  issue.fields.status = { id: 12, name: "Fertig" };
  const app = refusalHarness({ issue });
  const result = await app.setup.observeReleaseRefusal(
    { ...refusalInput, releaseStatus: "Erledigt", releaseStatusIds: ["12"] },
    "50001", refusalCoverage, async () => "never",
  );
  assert.match(String(result), /already in the release status/);
  assert.equal(app.calls.length, 1);
});

test("observeReleaseRefusal reports HTTP 429 on the transition post as an unconfirmed refusal", async () => {
  const app = refusalHarness({ postStatus: 429 });
  const result = await app.setup.observeReleaseRefusal(
    refusalInput, "50001", refusalCoverage,
    async () => {
      app.setRefusal("refusal-1");
      return "refusal-1";
    },
  );
  assert.match(String(result), /Jira returned HTTP 429/);
});

test("observeReleaseRefusal does not claim acknowledgement on HTTP 503 from the transition post", async () => {
  const app = refusalHarness({ postStatus: 503 });
  await assert.rejects(
    app.setup.observeReleaseRefusal(refusalInput, "50001", refusalCoverage, async () => "refusal-1"),
    /did not acknowledge whether the release transition ran/,
  );
});

test("observeReleaseRefusal refuses an unreadable 400 refusal body", async () => {
  const app = refusalHarness({ postText: "not json" });
  const result = await app.setup.observeReleaseRefusal(
    refusalInput, "50001", refusalCoverage, async () => "refusal-1",
  );
  assert.equal(
    result,
    "The status is unchanged, but Jira did not return a readable validator refusal.",
  );
});

test("observeReleaseRefusal reports a refusal that does not match the expected reference", async () => {
  const app = refusalHarness();
  const result = await app.setup.observeReleaseRefusal(
    refusalInput, "50001", refusalCoverage, async () => "expected-reference",
  );
  assert.equal(
    result,
    "The status is unchanged, but Jira did not confirm a Containment validator refusal.",
  );
});

function failingRefusalStep(failure: FailureRule, testName: string) {
  test(testName, async () => {
    const app = refusalHarness({ fail: failure });
    await assert.rejects(
      app.setup.observeReleaseRefusal(refusalInput, "50001", refusalCoverage, async () => "refusal-1"),
      (error: unknown) =>
        error instanceof JiraError &&
        error.status === failure.status &&
        new RegExp(`Jira is busy.*HTTP ${failure.status}`).test(error.message),
    );
  });
}

failingRefusalStep(
  { method: "GET", basePath: "/rest/api/3/issue/50001", occurrence: 1, status: 429 },
  "observeReleaseRefusal fails with the busy message when the first issue read is rate limited",
);
failingRefusalStep(
  { method: "GET", basePath: "/rest/api/3/issue/50001/transitions", occurrence: 1, status: 503 },
  "observeReleaseRefusal fails with the busy message when the transition list is unavailable",
);
failingRefusalStep(
  { method: "GET", basePath: "/rest/api/3/issue/50001", occurrence: 2, status: 503 },
  "observeReleaseRefusal fails with the busy message when the status reread is unavailable",
);

const busySteps: { name: string; failure: FailureRule; phase: "prepare" | "update" }[] = [
  {
    name: "inventory read",
    failure: { method: "POST", basePath: "/rest/api/3/workflows", occurrence: 1, status: 0 },
    phase: "prepare",
  },
  {
    name: "projectUsages read",
    failure: {
      method: "GET",
      basePath: "/rest/api/3/workflow/workflow-team-managed-1/projectUsages",
      occurrence: 1,
      status: 0,
    },
    phase: "prepare",
  },
  {
    name: "capabilities read",
    failure: { method: "GET", basePath: "/rest/api/3/workflows/capabilities", occurrence: 1, status: 0 },
    phase: "prepare",
  },
  {
    name: "update validation",
    failure: {
      method: "POST",
      basePath: "/rest/api/3/workflows/update/validation",
      occurrence: 1,
      status: 0,
    },
    phase: "update",
  },
  {
    name: "workflow update",
    failure: { method: "POST", basePath: "/rest/api/3/workflows/update", occurrence: 1, status: 0 },
    phase: "update",
  },
  {
    name: "verify read",
    failure: { method: "POST", basePath: "/rest/api/3/workflows", occurrence: 3, status: 0 },
    phase: "update",
  },
];

for (const status of [429, 503] as const)
  for (const step of busySteps)
    test(`HTTP ${status} at workflow step ${step.name} fails with the busy message`, async () => {
      const data = workflowFixture("team-managed-workflow.json");
      const rule = { ...step.failure, status };
      const preflightApp = workflowHarness(data, rule);
      const preflight = await preflightApp.setup.preflight(data.input);
      if (step.phase === "prepare") {
        assert.equal(preflight.compatible, false);
        assert.match(preflight.message, new RegExp(`Jira is busy.*HTTP ${status}`));
        assert.match(preflight.message, /Try again in a minute/);
        assert.equal(writeRequests(preflightApp.calls).length, 0);
        const app = workflowHarness(data, rule);
        const installed = await app.setup.install(data.input, () =>
          assert.fail("No write lease expected"),
        );
        assert.equal(installed.installed, false);
        assert.equal(installed.message, preflight.message);
        assert.equal(writeRequests(app.calls).length, 0);
      } else {
        assert.equal(preflight.compatible, true);
        const app = workflowHarness(data, rule);
        await assert.rejects(
          app.setup.install(data.input),
          (error: unknown) =>
            error instanceof JiraError &&
            error.status === status &&
            new RegExp(`Jira is busy.*HTTP ${status}`).test(error.message),
        );
        assert.equal(
          updateRequests(app.calls).length,
          step.name === "update validation" ? 0 : 1,
        );
      }
    });

function jiraWith(handler: (path: string, method: string) => unknown): Jira {
  return new Jira(async (path, options) => {
    const value = handler(path, options.method);
    if (value === undefined) throw new Error(`Unexpected Jira request: ${options.method} ${path}`);
    return response(200, value);
  });
}

test("linkTypes normalises numeric ids and does not require a Relates link type", async () => {
  const jira = jiraWith(() => payloadFixture("payload-link-types-without-relates.json"));
  assert.deepEqual(await jira.linkTypes(), [
    { id: "10000", name: "Blocks" },
    { id: "10001", name: "Relacionado" },
  ]);
});

test("linkTypes names a missing issueLinkTypes field", async () => {
  const jira = jiraWith(() => payloadFixture("payload-link-types-missing.json"));
  await assert.rejects(jira.linkTypes(), /issueLinkTypes was missing/);
});

test("project accepts numeric ids, a non-Task work type and filters subtasks", async () => {
  const payload = payloadFixture("payload-project-non-task.json") as {
    project: unknown;
    issueTypePages: Record<string, unknown>;
  };
  const jira = jiraWith((path) => {
    const base = basePath(path);
    if (base === "/rest/api/3/project/10000") return payload.project;
    if (base === "/rest/api/3/issue/createmeta/10000/issuetypes")
      return payload.issueTypePages["0"];
    return undefined;
  });
  const project = await jira.project("10000");
  assert.equal(project.id, "10000");
  assert.equal(project.key, "OPS");
  assert.equal(project.projectTypeKey, "software");
  assert.deepEqual(project.issueTypes, [
    { id: "101", name: "Bug", subtask: false },
    { id: "102", name: "Story", subtask: false },
  ]);
  assert.equal(project.issueTypes?.some((entry) => entry.name === "Task"), false);
});

test("project names a missing project id", async () => {
  const payload = payloadFixture("payload-project-id-missing.json") as {
    project: unknown;
    issueTypePages: Record<string, unknown>;
  };
  const jira = jiraWith((path) => {
    const base = basePath(path);
    if (base === "/rest/api/3/project/10000") return payload.project;
    if (base === "/rest/api/3/issue/createmeta/10000/issuetypes") return { total: 0, issueTypes: [] };
    return undefined;
  });
  await assert.rejects(jira.project("10000"), /project\.id was missing/);
});

test("projects accepts numeric ids and a null isLast, stopping by total", async () => {
  const payload = payloadFixture("payload-project-search-numeric.json") as {
    pages: Record<string, unknown>;
  };
  const paths: string[] = [];
  const jira = jiraWith((path) => {
    paths.push(path);
    if (basePath(path) === "/rest/api/3/project/search") return payload.pages["0"];
    return undefined;
  });
  assert.deepEqual(await jira.projects(), [
    { id: "20000", key: "OPS", name: "Operations", projectTypeKey: "software" },
  ]);
  assert.equal(paths.length, 1);
});

test("issue normalises numeric ids and keeps null labels and properties absent", async () => {
  const jira = jiraWith(() => payloadFixture("payload-issue-numeric.json"));
  const issue = await jira.issue("50001");
  assert.equal(issue.id, "50001");
  assert.equal(issue.key, "OPS-7");
  assert.equal(issue.fields.project.id, "10000");
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(issue.fields.labels, undefined);
  assert.deepEqual(issue.fields.issuelinks, [
    { type: { id: "10004" }, outwardIssue: { id: "50000" } },
  ]);
  assert.equal(issue.properties ?? undefined, undefined);
});

test("issue leaves absent status, labels and issuelinks absent for fail-closed reads", async () => {
  const jira = jiraWith(() => ({ id: "50002", key: "OPS-8", fields: { project: { id: "10000" } } }));
  const issue = await jira.issue("50002");
  assert.equal(issue.fields.status, undefined);
  assert.equal(issue.fields.labels, undefined);
  assert.equal(issue.fields.issuelinks, undefined);
  assert.equal("status" in issue.fields, false);
  assert.equal("labels" in issue.fields, false);
  assert.equal("issuelinks" in issue.fields, false);
});

test("issue keeps null status, labels and issuelinks absent", async () => {
  const jira = jiraWith(() => ({
    id: "50002",
    key: "OPS-8",
    fields: { project: { id: "10000" }, status: null, labels: null, issuelinks: null },
  }));
  const issue = await jira.issue("50002");
  assert.equal(issue.fields.status, undefined);
  assert.equal(issue.fields.labels, undefined);
  assert.equal(issue.fields.issuelinks, undefined);
  assert.equal("status" in issue.fields, false);
  assert.equal("labels" in issue.fields, false);
  assert.equal("issuelinks" in issue.fields, false);
});

test("issue names a missing fields object", async () => {
  const jira = jiraWith(() => payloadFixture("payload-issue-fields-missing.json"));
  await assert.rejects(jira.issue("50001"), /issue\.fields was missing/);
});

test("issue names a non-array labels field", async () => {
  const jira = jiraWith(() => payloadFixture("payload-issue-labels-string.json"));
  await assert.rejects(jira.issue("50001"), /issue\.fields\.labels was a string/);
});

test("transitions normalises numeric transition and destination ids", async () => {
  const jira = jiraWith(() => payloadFixture("payload-issue-transitions-numeric.json"));
  assert.deepEqual(await jira.transitions("50001"), [
    { id: "21", name: "Hold", to: { id: "11", name: "Held" } },
    { id: "31", name: "Done", to: { id: "12", name: "Done" } },
  ]);
});

test("transitions names a null destination", async () => {
  const jira = jiraWith(() => payloadFixture("payload-issue-transitions-bad-to.json"));
  await assert.rejects(jira.transitions("50001"), /transitions\.transitions\[0\]\.to was null/);
});

test("status accepts a numeric id and names a missing name", async () => {
  const numeric = jiraWith(() => payloadFixture("payload-status-numeric.json"));
  assert.equal((await numeric.status("12")).name, "Done");
  const missing = jiraWith(() => payloadFixture("payload-status-no-name.json"));
  await assert.rejects(missing.status("12"), /status\.name was missing/);
});

test("findSample normalises a numeric search result id", async () => {
  const jira = jiraWith((path, method) => {
    if (path === "/rest/api/3/search/jql" && method === "POST")
      return payloadFixture("payload-search-numeric.json");
    return undefined;
  });
  const found = await jira.findSample("10000", "asfound-label");
  assert.equal(found?.id, "50001");
});

test("a search response without issues fails closed for samples and review claims", async () => {
  const samples = jiraWith(() => ({}));
  await assert.rejects(
    samples.findSample("10000", "asfound-label"),
    /search\.issues was missing/,
  );
  const reviews = jiraWith(() => ({}));
  await assert.rejects(
    reviews.findCaseReview("10000", "asfound-case-review-12345678-1234-1234-1234-123456789012"),
    /search\.issues was missing/,
  );
});

test("requirePermission accepts a numeric project echo and names a missing permissions map", async () => {
  const numeric = jiraWith(() => payloadFixture("payload-permissions-numeric-project.json"));
  await numeric.requirePermission("10000", "BROWSE_PROJECTS");
  const missing = jiraWith(() => ({}));
  await assert.rejects(
    missing.requirePermission("10000", "BROWSE_PROJECTS"),
    /mypermissions\.permissions was missing/,
  );
});

function captureLogs() {
  const logs: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  return {
    logs,
    restore() {
      console.error = original;
    },
  };
}

function validatorFixture(containmentResult: boolean) {
  const calls: unknown[] = [];
  const validate = createReleaseValidator({
    appContext: () => ({}),
    jira: {
      async status(id) {
        calls.push(["status", id]);
        return { name: "Done" };
      },
    },
    containment: {
      async validateRelease(site, issueId, target, _onStale, targetId) {
        calls.push([site, issueId, target, targetId]);
        return containmentResult;
      },
    },
  });
  return { validate, calls };
}

for (const file of ["payload-validator-numeric.json", "payload-validator-string-ids.json"])
  test(`release validator accepts ${file}`, async () => {
    const app = validatorFixture(true);
    const payload = payloadFixture(file);
    assert.deepEqual(await app.validate(payload), { result: true });
    assert.deepEqual(app.calls, [
      ["status", "12"],
      ["site-a", "50001", "Done", "12"],
    ]);
  });

const invalidValidatorPayloads: {
  name: string;
  event: unknown;
  logged: string;
  secret?: string;
}[] = [
  {
    name: "missing transition",
    event: { context: { cloudId: "site-a" }, issue: { id: "10001" } },
    logged: "Error: Invalid workflow invocation: transition was missing.",
    secret: "10001",
  },
  {
    name: "missing transition.to",
    event: { context: { cloudId: "site-a" }, issue: { id: "10001" }, transition: {} },
    logged: "Error: Invalid workflow invocation: transition.to was missing.",
    secret: "10001",
  },
  {
    name: "null transition.to",
    event: { context: { cloudId: "site-a" }, issue: { id: "10001" }, transition: { to: null } },
    logged: "Error: Invalid workflow invocation: transition.to was null.",
    secret: "10001",
  },
  {
    name: "null issue.id",
    event: { context: { cloudId: "site-a" }, issue: { id: null }, transition: { to: { id: "12" } } },
    logged: "Error: Invalid workflow invocation: issue.id was null.",
    secret: "12",
  },
  {
    name: "empty destination id",
    event: { context: { cloudId: "site-a" }, issue: { id: "10001" }, transition: { to: { id: "" } } },
    logged: "Error: Invalid workflow invocation: transition.to.id was not a numeric string of up to 32 digits.",
    secret: "10001",
  },
  {
    name: "non-numeric issue id",
    event: { context: { cloudId: "site-a" }, issue: { id: "secret-issue-42" }, transition: { to: { id: "12" } } },
    logged: "Error: Invalid workflow invocation: issue.id was not a numeric string of up to 32 digits.",
    secret: "secret-issue-42",
  },
  {
    name: "negative numeric id",
    event: { context: { cloudId: "site-a" }, issue: { id: "10001" }, transition: { to: { id: -1 } } },
    logged: "Error: Invalid workflow invocation: transition.to.id was not a positive whole number.",
    secret: "10001",
  },
  {
    name: "object issue.id",
    event: { context: { cloudId: "site-a" }, issue: { id: { value: "secret-object" } }, transition: { to: { id: "12" } } },
    logged: "Error: Invalid workflow invocation: issue.id was an object.",
    secret: "secret-object",
  },
  {
    name: "array issue",
    event: { context: { cloudId: "site-a" }, issue: ["secret-array"], transition: { to: { id: "12" } } },
    logged: "Error: Invalid workflow invocation: issue was an array.",
    secret: "secret-array",
  },
];

for (const entry of invalidValidatorPayloads)
  test(`release validator names the invalid field: ${entry.name}`, async () => {
    const app = validatorFixture(true);
    const capture = captureLogs();
    try {
      const result = await app.validate(entry.event);
      assert.deepEqual(result, { result: false, errorMessage: REFUSAL });
      assert.equal(capture.logs.length, 1);
      const line = String(capture.logs[0][0]);
      assert.ok(
        line.startsWith(`release validator failed at ids: ${entry.logged}`),
        line,
      );
      if (entry.secret) assert.equal(line.includes(entry.secret), false, line);
      assert.equal(app.calls.length, 0);
    } finally {
      capture.restore();
    }
  });

test("parseSettings accepts numeric Jira ids and normalises them to strings", () => {
  assert.deepEqual(
    parseSettings({
      projectId: 10000,
      issueTypeId: 10001,
      linkTypeId: 10002,
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    }),
    {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    },
  );
});

test("parseSettings treats null optional fields as absent", () => {
  const settings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
  };
  assert.deepEqual(
    parseSettings({
      ...settings,
      releaseStatus: null,
      additionalReleaseStatuses: null,
      approverGroup: null,
      refusalStatuses: null,
    }),
    settings,
  );
});

test("parseSettings still rejects invalid numeric ids and empty release statuses", () => {
  const settings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
  };
  for (const value of [0, -1, 1.5, Number.NaN])
    assert.throws(() => parseSettings({ ...settings, projectId: value }), /Invalid projectId/);
  assert.throws(
    () => parseSettings({ ...settings, releaseStatus: "" }),
    /Invalid releaseStatus/,
  );
  assert.throws(
    () => parseSettings({ ...settings, additionalReleaseStatuses: null, refusalStatuses: [""] }),
    /Invalid refusalStatuses/,
  );
});

const consumerSettings: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "none",
  recordsMode: "forge-storage",
};

test("an absent issue status makes the release revert guard refuse instead of skipping the release check", async () => {
  let completed = 0;
  const jira = jiraWith(() => ({
    id: "50002",
    key: "OPS-8",
    fields: { project: { id: "10000" }, labels: [], issuelinks: [] },
  }));
  const db = {
    async acquireLease() { return true; },
    async releaseLease() {},
    async getSettings() { return { ...consumerSettings, writeBack: "system", releaseStatus: "Done" }; },
    async completeReleaseGuard() { completed += 1; },
  };
  const containment = new ContainmentService(
    db as never,
    jira,
    { panelUnderLease: async () => { throw new Error("Unexpected panel read."); } } as never,
  );
  await assert.rejects(
    containment.revertRelease("site-a", "50002", { id: "9001", from: "41" }, () => "/lab"),
    {
      name: "TypeError",
      message: "Cannot read properties of undefined (reading 'name')",
    },
  );
  assert.equal(completed, 0);
});

test("an absent lot status fails the containment view closed instead of leaving the lot not released", async () => {
  const lotRecord = sampleRecords(SAMPLES["mass-v2"]).find((record) => record.kind === "lot")!;
  assert.equal(lotRecord.kind, "lot");
  const lotId = lotRecord.data.id;
  const revision = "a".repeat(64);
  const hash = "b".repeat(64);
  const settings: SiteSettings = { ...consumerSettings, writeBack: "system", releaseStatus: "Done" };
  const state = {
    version: 1,
    lotId,
    lotIssueId: "50002",
    hold: {
      calibrationIssueId: "calibration-issue-1",
      hash,
      revision,
      by: "fictional-holder",
      ready: false,
      calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
    },
  };
  const panel = {
    revision,
    settings,
    lab: { instruments: [], calibrations: [], measurements: [], checks: [] },
    records: [],
    failures: [],
    report: { hash, held: [], customers: [], lots: [], results: [] },
    reports: null,
    lots: [{ id: lotId, issueId: "50002", issueKey: "OPS-8" }],
  };
  const db = {
    async acquireLease() { return true; },
    async releaseLease() {},
    async getContainment(_site: string, id: string) { return id === "50002" ? state : undefined; },
  };
  const lotPayload = (status: object | undefined) => ({
    id: "50002",
    key: "OPS-8",
    fields: {
      project: { id: "10000" },
      ...(status === undefined ? {} : { status }),
      labels: [SAMPLE_LABEL],
      issuelinks: [],
    },
    properties: { asfound: lotRecord },
  });
  const containmentFor = (status: object | undefined) => new ContainmentService(
    db as never,
    jiraWith(() => lotPayload(status)),
    { panelUnderLease: async () => panel } as never,
  );
  const released = await containmentFor({ name: "Done" }).snapshot(
    "site-a",
    "calibration-issue-1",
    "actor",
  );
  assert.equal(released.holds[0].released, true);
  await assert.rejects(
    containmentFor(undefined).snapshot("site-a", "calibration-issue-1", "actor"),
  );
});

test("an absent calibration status is not read as a clean failed-calibration check", async () => {
  const calibration: LabRecord = {
    version: 1,
    kind: "calibration",
    sample: true,
    data: {
      id: "CAL-1",
      instrumentId: "TM-1",
      at: "2026-01-01T00:00:00.000Z",
      link: "relative",
      result: "pass",
      asFound: 0.1,
      asFoundU: 0.02,
    },
  };
  const db = {
    async acquireLease() { return true; },
    async releaseLease() {},
    async getSettings() { return consumerSettings; },
    async isResetting() { return false; },
    async isSampleCreating() { return false; },
    async listRecords() {
      return [{ record: calibration, issueId: "50003", issueKey: "LAB-3", ready: true }];
    },
  };
  const jira = jiraWith(() => ({
    id: "50003",
    key: "LAB-3",
    fields: { project: { id: "10000" }, labels: [], issuelinks: [] },
  }));
  const lab = new LabService(db as never, jira);
  await assert.rejects(lab.run("site-a", "50003"), {
    name: "TypeError",
    message: "Cannot read properties of undefined (reading 'name')",
  });
});

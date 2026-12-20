import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JiraError, type JiraTransport } from "../src/jira.ts";
import { WorkflowSetup } from "../src/workflow.ts";

const input = {
  projectId: "100",
  issueTypeId: "101",
  releaseStatus: "Released",
  appId: "fictional-app",
  environmentId: "fictional-environment",
  moduleKey: "asfound-release-gate",
};
const extension = `ari:cloud:ecosystem::extension/${input.appId}/${input.environmentId}/static/${input.moduleKey}`;

function fixture() {
  const statuses = [
    {
      id: "1",
      statusReference: "1",
      name: "Open",
      statusCategory: "TODO",
      scope: { type: "GLOBAL" },
    },
    {
      id: "2",
      statusReference: "2",
      name: "Released",
      statusCategory: "DONE",
      scope: { type: "GLOBAL" },
    },
  ];
  const transitions = ["1", "2", "2"].map((toStatusReference, index) => ({
    id: String(index + 10),
    name: `Transition ${index}`,
    toStatusReference,
    type: index === 0 ? "INITIAL" : "DIRECTED",
    actions: [
      { ruleKey: "system:example-function", parameters: { preserve: "yes" } },
    ],
    conditions: {
      operation: "ALL",
      conditions: [{ ruleKey: "system:example-condition" }],
    },
    validators: [{ ruleKey: "system:example-validator" }],
    triggers: [],
    links: [{ fromStatusReference: "1", fromPort: 0, toPort: 1 }],
    properties: { preserve: "yes" },
    transitionScreen: {
      ruleKey: "system:transition-screen",
      parameters: { screenId: "20" },
    },
  }));
  let workflow: Record<string, unknown> = {
    id: "workflow-a",
    name: "Fictional workflow",
    description: "Keep this description",
    scope: { type: "GLOBAL" },
    isEditable: true,
    taskId: null,
    statuses: statuses.map((status, index) => ({
      statusReference: status.statusReference,
      properties: { preserve: "yes" },
      layout: { x: index, y: 1 },
      deprecated: false,
    })),
    transitions,
    version: { id: "version-a", versionNumber: 7 },
    startPointLayout: { x: -1, y: 0 },
    loopedTransitionContainerLayout: { x: 7, y: 8 },
  };
  let capabilities: unknown = {
    forgeRules: [
      {
        id: extension,
        name: "Containment",
        ruleType: "Validator",
        ruleKey: "forge:expression-validator",
      },
    ],
  };
  let errors: unknown[] = [];
  let updateStatus = 200;
  let race = false;
  let pending = false;
  let acknowledgeWithoutApplying = false;
  let multipleWorkflows = false;
  let usagePages = new Map<string, unknown>([
    [
      "",
      {
        workflowId: "workflow-a",
        projects: { values: [{ id: input.projectId }] },
      },
    ],
  ]);
  let shareAfterValidation = false;
  let omitStatusAfterUpdate = false;
  let afterUpdate = () => {};
  let reads = 0;
  const readFailures = new Map<string, number>();
  const calls: { path: string; method: string; body: unknown }[] = [];
  const request: JiraTransport = async (path, options) => {
    const body: unknown = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method, body });
    const failure = readFailures.get(path.split("?")[0]);
    if (failure) return { status: failure, ok: false, text: async () => "private Jira error" };
    let value: unknown;
    let status = 200;
    if (path === "/rest/api/3/workflows") {
      reads += 1;
      if (race && reads === 2)
        workflow = {
          ...workflow,
          version: { id: "version-b", versionNumber: 8 },
        };
      value = {
        statuses,
        workflows: multipleWorkflows
          ? [workflow, { ...workflow, id: "workflow-b" }]
          : [workflow],
      };
    } else if (
      path.startsWith("/rest/api/3/workflow/workflow-a/projectUsages?")
    ) {
      const token =
        new URL(path, "https://fictional.invalid").searchParams.get(
          "nextPageToken",
        ) ?? "";
      value =
        shareAfterValidation &&
        calls.some((call) => call.path.endsWith("/validation"))
          ? {
              workflowId: "workflow-a",
              projects: { values: [{ id: input.projectId }, { id: "999" }] },
            }
          : usagePages.get(token);
    } else if (path.startsWith("/rest/api/3/workflows/capabilities?"))
      value = capabilities;
    else if (path === "/rest/api/3/workflows/update/validation")
      value = { errors };
    else if (path === "/rest/api/3/workflows/update") {
      status = updateStatus;
      if (status === 200 && !acknowledgeWithoutApplying) {
        const update = body as { workflows: Record<string, unknown>[] };
        workflow = {
          ...workflow,
          ...structuredClone(update.workflows[0]),
          taskId: pending ? "pending-task" : null,
        };
        if (omitStatusAfterUpdate) statuses.shift();
        afterUpdate();
      }
      value = {
        workflows: [workflow],
        taskId: pending ? "pending-task" : null,
      };
    } else throw new Error(`Unexpected request: ${path}`);
    return {
      status,
      ok: status < 400,
      async text() {
        return JSON.stringify(value);
      },
    };
  };
  return {
    setup: new WorkflowSetup(request),
    calls,
    workflow: () => structuredClone(workflow),
    statuses,
    failRead: (path: string, status: number) => readFailures.set(path, status),
    capabilities: (value: unknown) => {
      capabilities = value;
    },
    errors: (value: unknown[]) => {
      errors = value;
    },
    conflict: () => {
      updateStatus = 409;
    },
    race: () => {
      race = true;
    },
    pending: () => {
      pending = true;
    },
    unapplied: () => {
      acknowledgeWithoutApplying = true;
    },
    broad: () => {
      multipleWorkflows = true;
    },
    usages: (pages: Record<string, unknown>) => {
      usagePages = new Map(Object.entries(pages));
    },
    shareAfterValidation: () => {
      shareAfterValidation = true;
    },
    omitStatusAfterUpdate: () => {
      omitStatusAfterUpdate = true;
    },
    afterUpdate: (hook: () => void) => {
      afterUpdate = hook;
    },
    edit: (changes: Record<string, unknown>) => {
      workflow = { ...workflow, ...changes };
    },
  };
}

test("workflow setup preserves every existing rule, screen, layout, status and version and protects all release transitions", async () => {
  const app = fixture();
  const before = app.workflow();
  const result = await app.setup.install(input);
  assert.equal(result.installed, true);
  assert.equal(result.transitionCount, 2);
  const update = app.calls.find(
    (call) => call.path === "/rest/api/3/workflows/update",
  )!.body as {
    statuses: Record<string, unknown>[];
    workflows: Record<string, unknown>[];
  };
  assert.deepEqual(
    update.statuses,
    app.statuses.map(({ id, statusReference, name, statusCategory }) => ({
      id,
      statusReference,
      name,
      statusCategory,
    })),
  );
  assert.deepEqual(update.workflows[0].version, before.version);
  assert.deepEqual(
    update.workflows[0].startPointLayout,
    before.startPointLayout,
  );
  assert.deepEqual(
    update.workflows[0].loopedTransitionContainerLayout,
    before.loopedTransitionContainerLayout,
  );
  assert(!("name" in update.workflows[0]));
  const changed = update.workflows[0].transitions as Record<string, unknown>[];
  const original = before.transitions as Record<string, unknown>[];
  for (let index = 0; index < changed.length; index += 1) {
    const { validators, ...rest } = changed[index];
    const { validators: prior, ...expected } = original[index];
    assert.deepEqual(rest, expected);
    const rules = validators as {
      ruleKey: string;
      parameters?: Record<string, string>;
    }[];
    assert.deepEqual(rules.slice(0, 1), prior);
    assert.equal(rules.length, index === 0 ? 1 : 2);
    if (index > 0) {
      assert.equal(rules[1].parameters?.key, extension);
      assert.equal(rules[1].parameters?.disabled, "false");
      assert.equal(rules[1].parameters?.config, "{}");
    }
  }
  const validated = app.calls.find((call) => call.path.endsWith("/validation"))!
    .body as { payload: unknown };
  assert.deepEqual(validated.payload, update);
  assert.equal(
    app.calls.filter((call) => call.path === "/rest/api/3/workflows").length,
    3,
  );
});

test("workflow setup is idempotent and verifies the exact installed app and environment", async () => {
  const app = fixture();
  await app.setup.install(input);
  app.calls.length = 0;
  assert.equal((await app.setup.install(input)).installed, true);
  assert.equal(
    app.calls.some((call) => call.path.endsWith("/update")),
    false,
  );
  const other = fixture();
  other.capabilities({
    forgeRules: [
      {
        id: extension.replace("fictional-environment", "other-environment"),
        name: "Containment",
        ruleType: "Validator",
        ruleKey: "forge:expression-validator",
      },
    ],
  });
  const absent = await other.setup.install(input);
  assert.equal(absent.installed, false);
  assert.match(absent.message, /workflow editor/i);
  assert.equal(
    other.calls.some((call) => call.path.includes("/update")),
    false,
  );
});

test("release-gate inspection reads every target transition without installing anything", async () => {
  const app = fixture();
  const before = app.workflow();
  assert.equal((await app.setup.inspect(input)).installed, false);
  assert.deepEqual(app.workflow(), before);
  assert.deepEqual(
    app.calls.map((call) => [call.path.split("?")[0], call.method]),
    [
      ["/rest/api/3/workflows", "POST"],
      ["/rest/api/3/workflow/workflow-a/projectUsages", "GET"],
    ],
  );
  await app.setup.install(input);
  app.calls.length = 0;
  app.edit({ isEditable: false });
  assert.equal((await app.setup.inspect(input)).installed, true);
  assert.deepEqual(app.calls.map((call) => call.path), ["/rest/api/3/workflows"]);
});

test("workflow setup and inspection use the same normalized status name as release enforcement", async () => {
  const app = fixture();
  app.statuses[1].name = "  RELEASED ";
  assert.equal((await app.setup.install(input)).transitionCount, 2);
  assert.equal((await app.setup.inspect(input)).installed, true);
});

for (const state of [
  "disabled",
  "other environment",
  "missing transition",
  "pending",
  "broad",
] as const)
  test(`release-gate inspection refuses ${state} evidence`, async () => {
    const app = fixture();
    await app.setup.install(input);
    const transitions = app.workflow().transitions as Record<string, unknown>[];
    if (state === "disabled" || state === "other environment") {
      const validators = transitions[1].validators as {
        ruleKey: string;
        parameters?: Record<string, string>;
      }[];
      const gate = validators.find((rule) => rule.parameters?.key === extension)!;
      if (state === "disabled") gate.parameters!.disabled = "true";
      else
        gate.parameters!.key = extension.replace(
          "fictional-environment",
          "other-environment",
        );
      app.edit({ transitions });
    }
    if (state === "missing transition") app.edit({ transitions: [] });
    if (state === "pending") app.edit({ taskId: "pending-task" });
    if (state === "broad") app.broad();
    app.calls.length = 0;
    assert.equal((await app.setup.inspect(input)).installed, false);
    assert.equal(app.calls[0].path, "/rest/api/3/workflows");
    assert.equal(app.calls.slice(1).every((call) => call.method === "GET"), true);
  });

test("release-gate inspection validates its input and rejects malformed workflow data", async () => {
  const app = fixture();
  await assert.rejects(
    app.setup.inspect({ ...input, projectId: "wrong" }),
    /configuration/,
  );
  assert.equal(app.calls.length, 0);
  app.edit({ transitions: "invalid" });
  await assert.rejects(app.setup.inspect(input), /workflow response/);
});

for (const state of ["missing metadata", "missing workflow status", "conflicting metadata"] as const)
  test(`incomplete release destinations with ${state} cannot verify coverage`, async () => {
    const app = fixture();
    assert.equal((await app.setup.install(input)).installed, true);
    if (state === "missing metadata") app.statuses.shift();
    if (state === "missing workflow status")
      app.edit({ statuses: (app.workflow().statuses as unknown[]).slice(1) });
    if (state === "conflicting metadata")
      app.statuses.push({ ...app.statuses[1], id: "9", name: "Open" });
    app.calls.length = 0;
    const inspected = await app.setup.inspect(input);
    assert.equal(inspected.installed, false);
    assert.match(inspected.message, /destination.*status/i);
    assert.equal((await app.setup.install(input)).installed, false);
    assert.equal(app.calls.some((call) => call.path.includes("/update")), false);
  });

test("an accepted update stays unverified when its reread omits a destination status", async () => {
  const app = fixture();
  app.omitStatusAfterUpdate();
  const result = await app.setup.install(input);
  assert.equal(result.installed, false);
  assert.match(result.message, /not verified/i);
  assert.equal(app.calls.filter((call) => call.path.endsWith("/update")).length, 1);
});

for (const disabled of [true, false, 0, "unknown", null])
  test(`release-gate inspection refuses an unsupported disabled value ${String(disabled)}`, async () => {
    const app = fixture();
    await app.setup.install(input);
    const transitions = app.workflow().transitions as Record<string, unknown>[];
    const validators = transitions[1].validators as {
      parameters?: Record<string, unknown>;
    }[];
    const gate = validators.find((rule) => rule.parameters?.key === extension)!;
    gate.parameters!.disabled = disabled;
    app.edit({ transitions });
    app.calls.length = 0;
    assert.equal((await app.setup.inspect(input)).installed, false);
    assert.equal(app.calls[0].path, "/rest/api/3/workflows");
    assert.equal(app.calls.slice(1).every((call) => call.method === "GET"), true);
  });

test("workflow setup supports project-scoped workflows and does not create missing statuses", async () => {
  const app = fixture();
  app.edit({ scope: { type: "PROJECT", project: { id: input.projectId } } });
  assert.equal((await app.setup.install(input)).installed, true);
  const missing = fixture();
  const result = await missing.setup.install({
    ...input,
    releaseStatus: "Approved",
  });
  assert.equal(result.installed, false);
  assert.match(result.message, /Approved/);
  assert.equal(
    missing.calls.some((call) => call.path.includes("/update")),
    false,
  );
});

test("workflow setup re-enables its disabled gate without duplicating or changing another app's rule", async () => {
  const app = fixture();
  const transitions = app.workflow().transitions as Record<string, unknown>[];
  transitions[1].validators = [
    {
      ruleKey: "forge:expression-validator",
      parameters: { key: "another-app", disabled: "false" },
    },
    {
      ruleKey: "forge:expression-validator",
      parameters: {
        key: extension,
        id: "keep-rule-id",
        disabled: "true",
        config: "{}",
      },
    },
  ];
  app.edit({ transitions });
  assert.equal((await app.setup.install(input)).installed, true);
  const after = app.workflow().transitions as Record<string, unknown>[];
  const rules = after[1].validators as {
    ruleKey: string;
    parameters: Record<string, string>;
  }[];
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0], (transitions[1].validators as unknown[])[0]);
  assert.equal(rules[1].parameters.id, "keep-rule-id");
  assert.equal(rules[1].parameters.disabled, "false");
});

test("workflow setup stops before mutation for validation errors or concurrent changes", async () => {
  for (const level of ["ERROR", "WARNING"]) {
    const app = fixture();
    app.errors([{ level, message: "Existing workflow requires attention" }]);
    await assert.rejects(app.setup.install(input), /validation/);
    assert.equal(
      app.calls.some((call) => call.path.endsWith("/update")),
      false,
    );
  }
  const raced = fixture();
  raced.race();
  await assert.rejects(raced.setup.install(input), /changed/);
  assert.equal(
    raced.calls.some((call) => call.path.endsWith("/update")),
    false,
  );
});

test("workflow setup does not retry rejected or ambiguous updates or claim an unverified installation", async () => {
  const rejected = fixture();
  rejected.conflict();
  await assert.rejects(
    rejected.setup.install(input),
    (error) => error instanceof JiraError && error.status === 409,
  );
  assert.equal(
    rejected.calls.filter((call) => call.path.endsWith("/update")).length,
    1,
  );
  for (const mode of ["pending", "unapplied"] as const) {
    const app = fixture();
    app[mode]();
    const result = await app.setup.install(input);
    assert.equal(result.installed, false);
    assert.match(result.message, /pending|not verified/i);
    assert.equal(
      app.calls.filter((call) => call.path.endsWith("/update")).length,
      1,
    );
  }
});

test("workflow setup refuses read-only, malformed and unexpectedly broad workflow responses", async () => {
  const app = fixture();
  app.edit({ isEditable: false });
  assert.equal((await app.setup.install(input)).installed, false);
  assert.equal(
    app.calls.some((call) => call.path.includes("/update")),
    false,
  );
  const malformed = fixture();
  malformed.edit({ version: {} });
  await assert.rejects(malformed.setup.install(input), /workflow response/i);
  const broad = fixture();
  broad.broad();
  assert.equal((await broad.setup.install(input)).installed, false);
  assert.equal(
    broad.calls.some((call) => call.path.includes("/update")),
    false,
  );
  const unsafe = fixture();
  await assert.rejects(
    unsafe.setup.install({ ...input, projectId: "100 OR 1=1" }),
    /configuration/,
  );
  assert.equal(unsafe.calls.length, 0);
});

test("workflow setup never mutates a workflow shared with another space", async () => {
  const app = fixture();
  app.usages({
    "": {
      workflowId: "workflow-a",
      projects: { values: [{ id: input.projectId }, { id: "999" }] },
    },
  });
  const result = await app.setup.install(input);
  assert.equal(result.installed, false);
  assert.match(result.message, /shared.*another space/i);
  assert.match(result.message, /copy/i);
  assert.equal(
    app.calls.some((call) => call.path.includes("/update")),
    false,
  );
});

test("workflow setup checks every project-usage page before deciding exclusivity", async () => {
  const app = fixture();
  app.usages({
    "": {
      workflowId: "workflow-a",
      projects: {
        values: [{ id: input.projectId }],
        nextPageToken: "next/+page",
      },
    },
    "next/+page": {
      workflowId: "workflow-a",
      projects: { values: [{ id: "999" }] },
    },
  });
  assert.equal((await app.setup.install(input)).installed, false);
  const calls = app.calls.filter((call) =>
    call.path.includes("/projectUsages?"),
  );
  assert.equal(calls.length, 2);
  assert.match(calls[1].path, /nextPageToken=next%2F%2Bpage/);
  assert.equal(
    app.calls.some((call) => call.path.includes("/update")),
    false,
  );
});

test("project-usage pages with a null nextPageToken pass preflight and install for a team-managed workflow", async () => {
  const app = fixture();
  const transitions = (app.workflow().transitions as Record<string, unknown>[]).map(
    (transition) => ({ ...transition, type: "GLOBAL", links: [] }),
  );
  app.edit({
    scope: { type: "PROJECT" },
    transitions,
    version: { id: "version-a", versionNumber: 0 },
  });
  for (const status of app.statuses)
    Object.assign(status, {
      scope: { type: "PROJECT", project: { id: input.projectId } },
    });
  app.usages({
    "": {
      workflowId: "workflow-a",
      projects: { nextPageToken: null, values: [{ id: input.projectId }] },
    },
  });
  const preflight = await app.setup.preflight(input);
  assert.equal(preflight.compatible, true);
  assert.match(preflight.message, /Fictional workflow.*ready for setup/);
  assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
  const installed = await app.setup.install(input);
  assert.equal(installed.installed, true);
  assert.equal(installed.transitionCount, 2);
  assert.equal(
    app.calls.filter(({ path }) => path === "/rest/api/3/workflows/update").length,
    1,
  );
  const update = app.calls.find(({ path }) => path === "/rest/api/3/workflows/update")!
    .body as { workflows: { transitions: { validators?: { parameters?: { key?: string } }[] }[] }[] };
  for (const transition of update.workflows[0].transitions.slice(1))
    assert(transition.validators?.some(({ parameters }) => parameters?.key === extension));
});

test("workflow preflight carries the underlying response validation message", async () => {
  const app = fixture();
  app.usages({
    "": { workflowId: "wrong", projects: { values: [{ id: input.projectId }] } },
  });
  const result = await app.setup.preflight(input);
  assert.equal(result.compatible, false);
  assert.match(
    result.message,
    /^Jira returned no valid response for workflow "Fictional workflow" \(release destinations: "Released"\)\. Retry the workflow check or open the workflow editor to review the release gate\. /,
  );
  assert.match(result.message, /invalid workflow usage response: the workflow identity changed/i);
  assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
});

test("workflow setup fails closed on malformed, incomplete or cyclic project-usage pages", async () => {
  for (const page of [
    { workflowId: "wrong", projects: { values: [{ id: input.projectId }] } },
    { workflowId: "workflow-a", projects: {} },
    {
      workflowId: "workflow-a",
      projects: { values: [{ id: input.projectId }], nextPageToken: 1 },
    },
    {
      workflowId: "workflow-a",
      projects: { values: [], nextPageToken: "next" },
    },
    {
      workflowId: "workflow-a",
      projects: { values: [{ id: input.projectId }], nextPageToken: "repeat" },
    },
  ]) {
    const app = fixture();
    app.usages({ "": page, repeat: page });
    await assert.rejects(
      app.setup.install(input),
      /workflow response|workflow usage/i,
    );
    assert.equal(
      app.calls.some((call) => call.path.includes("/update")),
      false,
    );
  }
  const absent = fixture();
  absent.usages({ "": { workflowId: "workflow-a", projects: { values: [] } } });
  assert.equal((await absent.setup.install(input)).installed, false);
  assert.equal(
    absent.calls.some((call) => call.path.includes("/update")),
    false,
  );
});

test("workflow setup rechecks exclusivity immediately before the single update", async () => {
  const app = fixture();
  app.shareAfterValidation();
  const result = await app.setup.install(input);
  assert.equal(result.installed, false);
  assert.match(result.message, /shared|exclusiv/i);
  assert.equal(
    app.calls.some((call) => call.path.endsWith("/update")),
    false,
  );
});

test("inspection directs shared workflows with incomplete coverage to manual setup", async () => {
  const app = fixture();
  app.usages({
    "": {
      workflowId: "workflow-a",
      projects: { values: [{ id: input.projectId }, { id: "999" }] },
    },
  });
  const result = await app.setup.inspect(input);
  assert.equal(result.installed, false);
  assert.equal(result.transitionCount, 2);
  assert.match(result.message, /shared.*manually/i);
  assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
});

for (const mode of ["shared", "usage unavailable"] as const)
  for (const action of ["inspect", "install"] as const)
    test(`${action} gives editable-copy guidance for a read-only workflow (${mode})`, async () => {
      const app = fixture();
      app.edit({ isEditable: false });
      app.usages(mode === "shared" ? {
        "": { workflowId: "workflow-a", projects: { values: [{ id: input.projectId }, { id: "999" }] } },
      } : {});
      const result = await app.setup[action](input);
      assert.equal(result.installed, false);
      assert.match(result.message, /read-only/i);
      assert.match(result.message, /shared|exclusive use could not be established/i);
      assert.match(result.message, /copy.*editable.*associate.*work-item type/i);
      assert.match(result.message, /every release transition/i);
      assert.equal(app.calls.filter(({ path }) => path.includes("/projectUsages?")).length, 1);
      assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
    });

function addShippedStatus(app: ReturnType<typeof fixture>, name = "Shipped") {
  app.statuses.push({
    id: "3",
    statusReference: "3",
    name,
    statusCategory: "DONE",
    scope: { type: "GLOBAL" },
  });
  const current = app.workflow();
  const transitions = current.transitions as Record<string, unknown>[];
  app.edit({
    statuses: [
      ...(current.statuses as unknown[]),
      { statusReference: "3", properties: {}, layout: { x: 3, y: 1 }, deprecated: false },
    ],
    transitions: [
      ...transitions,
      { ...structuredClone(transitions[2]), id: "13", name: "Ship", toStatusReference: "3" },
    ],
  });
}

test("IE-07 closure protection requires configuring and verifying the actual Done transitions", async () => {
  const app = fixture();
  addShippedStatus(app, "Done");
  const attachedIds = () => (app.workflow().transitions as {
    id: string; validators: { parameters?: { key?: string } }[];
  }[]).filter(({ validators }) => validators.some(({ parameters }) => parameters?.key === extension))
    .map(({ id }) => id);
  const review = { ...input, additionalReleaseStatuses: ["Done"] };
  assert.equal((await app.setup.install(input)).installed, true);
  assert.deepEqual(attachedIds(), ["11", "12"]);
  assert.equal((await app.setup.inspect(review)).installed, false);
  assert.equal((await app.setup.install(review)).installed, true);
  assert.deepEqual(attachedIds(), ["11", "12", "13"]);
  const inspected = await app.setup.inspect(review);
  assert.equal(inspected.installed, true);
  assert.deepEqual(inspected.coverage?.transitions.map(({ id }) => id), attachedIds());

  const guide = readFileSync("../docs/case-format.md", "utf8");
  assert.match(guide, /add every review closure destination/i);
  assert.match(guide, /verify the validator is attached to every transition into those destinations/i);
});

test("install and inspect enforce release validator across all configured releaseStatuses and refuse partial coverage", async () => {
  const multi = { ...input, additionalReleaseStatuses: ["Shipped"] };
  const app = fixture();
  addShippedStatus(app);
  assert.equal((await app.setup.install(input)).transitionCount, 2);
  assert.equal((await app.setup.inspect(input)).installed, true);
  const primaryOnly = await app.setup.inspect(multi);
  assert.equal(primaryOnly.installed, false);
  assert.equal(primaryOnly.transitionCount, 3);
  assert.equal(primaryOnly.coverage, undefined);
  const installed = await app.setup.install(multi);
  assert.deepEqual([installed.installed, installed.transitionCount], [true, 3]);
  const ship = (app.workflow().transitions as { id: string; validators: { parameters?: { key?: string } }[] }[])
    .find(({ id }) => id === "13")!;
  assert(ship.validators.some(({ parameters }) => parameters?.key === extension));
  const inspected = await app.setup.inspect(multi);
  assert.equal(inspected.installed, true);
  assert.deepEqual(inspected.coverage?.transitions, [
    { id: "11", statusId: "2" }, { id: "12", statusId: "2" }, { id: "13", statusId: "3" },
  ]);
  assert.notEqual(inspected.coverage?.id, (await app.setup.inspect(input)).coverage?.id);

  for (const action of ["inspect", "install"] as const) {
    const partial = fixture();
    addShippedStatus(partial);
    const result = await partial.setup[action]({ ...input, additionalReleaseStatuses: ["Shipped", "Archived"] });
    assert.equal(result.installed, false);
    assert.match(result.message, /"Archived"/);
    if (action === "install") {
      assert.ok(result.message.includes('has no status named "Archived".'), result.message);
      assert.doesNotMatch(result.message, /has no status(?:es)? named [^.]*"Shipped"/);
      assert.ok(result.message.includes('Statuses in this workflow (Done-category first): "Released", "Shipped", "Open".'), result.message);
    } else {
      assert.doesNotMatch(result.message, /"Shipped"/);
    }
    assert.equal(partial.calls.some(({ path }) => path.includes("/update")), false);
  }
});

test("a single release status keeps its exact coverage hash and messages", async () => {
  const app = fixture();
  await app.setup.install(input);
  const single = await app.setup.inspect(input);
  const transitions = [{ id: "11", statusId: "2" }, { id: "12", statusId: "2" }];
  const { createHash } = await import("node:crypto");
  assert.equal(single.coverage?.id, createHash("sha256").update(JSON.stringify([
    input.projectId, input.issueTypeId, "released", extension, "workflow-a", "version-a", 7, transitions,
  ])).digest("hex"));
  for (const additionalReleaseStatuses of [[], ["  released "]])
    assert.deepEqual(await app.setup.inspect({ ...input, additionalReleaseStatuses }), single);
  const missing = await fixture().setup.install({ ...input, releaseStatus: "Shipped" });
  assert.equal(missing.message, 'Workflow "Fictional workflow" has no status named "Shipped". Statuses in this workflow (Done-category first): "Released", "Open". In Configure, choose release statuses that exist in this workflow. Nothing was changed.');
  assert.equal((await fixture().setup.inspect({ ...input, releaseStatus: "Shipped" })).message,
    "No transition reaches the configured release status. Choose the actual release status and check again.");
});

test("refusal observation treats every configured release status as already released", async () => {
  const requests: string[] = [];
  const setup = new WorkflowSetup(async (path, options) => {
    requests.push(`${options.method} ${path}`);
    return {
      status: 200, ok: true,
      async text() {
        return JSON.stringify({
          id: "500",
          fields: { project: { id: "100" }, issuetype: { id: "101" }, status: { id: "3", name: "shipped" } },
        });
      },
    };
  });
  const message = await setup.observeReleaseRefusal(
    { ...input, additionalReleaseStatuses: ["Shipped"] }, "500",
    { id: "coverage", transitions: [{ id: "13", statusId: "3" }] },
    async () => assert.fail("No transition may be attempted."),
  );
  assert.match(String(message), /already in the release status/);
  assert.deepEqual(requests, ["GET /rest/api/3/issue/500?fields=project,issuetype,status"]);
});

test("inspect refuses an unreached additional status even when every reachable release transition carries the validator", async () => {
  const app = fixture();
  assert.equal((await app.setup.install(input)).installed, true);
  assert.equal((await app.setup.inspect(input)).installed, true);
  const result = await app.setup.inspect({ ...input, additionalReleaseStatuses: ["Shipped"] });
  assert.equal(result.installed, false);
  assert.equal(result.transitionCount, 2);
  assert.equal(result.coverage, undefined);
  assert.equal(result.message, 'No transition reaches the configured release status "Shipped". Every configured release status needs a guarded transition; choose existing statuses and check again.');
});

test("install is not verified when the read-back no longer reaches an additional status, even with the same gated transition count", async () => {
  const app = fixture();
  addShippedStatus(app);
  app.afterUpdate(() => {
    const transitions = app.workflow().transitions as { id: string; toStatusReference: string }[];
    app.edit({ transitions: transitions.map((transition) =>
      transition.id === "13" ? { ...transition, toStatusReference: "2" } : transition) });
  });
  const result = await app.setup.install({ ...input, additionalReleaseStatuses: ["Shipped"] });
  assert.equal(result.installed, false);
  assert.match(result.message, /accepted, but the release gate was not verified/);
  assert.equal(app.calls.filter(({ path }) => path === "/rest/api/3/workflows/update").length, 1);
});

test("inspect and install reject an additional release status that is blank, too long or contains a control character", async () => {
  for (const status of ["Ship\u0007ped", "   ", "x".repeat(256)])
    for (const action of ["inspect", "install"] as const) {
      const app = fixture();
      await assert.rejects(
        app.setup[action]({ ...input, additionalReleaseStatuses: [status] }),
        /Invalid release-gate workflow configuration/,
      );
      assert.equal(app.calls.length, 0);
    }
});

test("with several statuses configured and none reachable, inspect and install name every configured status", async () => {
  const configured = { ...input, releaseStatus: "Shipped", additionalReleaseStatuses: ["Archived"] };
  const inspected = await fixture().setup.inspect(configured);
  assert.equal(inspected.installed, false);
  assert.match(inspected.message, /release statuses "Shipped", "Archived"\./);
  const app = fixture();
  const installed = await app.setup.install(configured);
  assert.equal(installed.installed, false);
  assert.equal(installed.message, 'Workflow "Fictional workflow" has no statuses named "Shipped", "Archived". Statuses in this workflow (Done-category first): "Released", "Open". In Configure, choose release statuses that exist in this workflow. Nothing was changed.');
  assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
});

for (const [problem, arrange, settings, guidance] of [
  ["shared", (app: ReturnType<typeof fixture>) => app.usages({
    "": { workflowId: "workflow-a", projects: { values: [{ id: "100" }], nextPageToken: "next" } },
    next: { workflowId: "workflow-a", projects: { values: [{ id: "999" }] } },
  }), input, /shared.*copy/i],
  ["read-only", (app: ReturnType<typeof fixture>) => app.edit({ isEditable: false }),
    input, /read-only.*copy.*editable/i],
  ["unresolved", (app: ReturnType<typeof fixture>) => {
    // A status from the top-level list is not a member of this workflow.
    app.statuses.push({ ...app.statuses[1], id: "3", statusReference: "3", name: "Archived" });
  }, { ...input, additionalReleaseStatuses: Array.of("Archived") }, /no status named "Archived".*Configure/i],
  ["unreachable", (app: ReturnType<typeof fixture>) => {
    const transitions = app.workflow().transitions as { toStatusReference: string }[];
    app.edit({ transitions: transitions.filter(({ toStatusReference }) => toStatusReference !== "2") });
  }, input, /no transition reaches "Released".*add a transition/i],
  ["reachable only from itself", (app: ReturnType<typeof fixture>) => {
    const transitions = app.workflow().transitions as {
      toStatusReference: string;
      links: { fromStatusReference: string }[];
    }[];
    for (const transition of transitions.filter(({ toStatusReference }) => toStatusReference === "2"))
      transition.links[0].fromStatusReference = "2";
    app.edit({ transitions });
  }, input, /no transition reaches "Released".*add a transition/i],
] as const) {
  test(`workflow preflight and installation refuse ${problem} with zero Jira writes`, async () => {
    const app = fixture();
    arrange(app);
    const result = await app.setup.preflight(settings);
    assert.equal(result.compatible, false);
    assert.match(result.message, /Fictional workflow/);
    assert.match(result.message, guidance);
    let leaseWrites = 0;
    const installation = await app.setup.install(settings, async (update) => {
      leaseWrites++;
      return update();
    });
    assert.equal(installation.installed, false);
    assert.equal(installation.message, result.message);
    const writes = app.calls.filter(({ path, method }) => method !== "GET" &&
      !(method === "POST" && path === "/rest/api/3/workflows"));
    assert.equal(writes.length, 0);
    assert.equal(leaseWrites, 0);
  });
}

test("workflow preflight leaves a compatible workflow untouched and installation still updates once", async () => {
  const app = fixture();
  const before = app.workflow();
  const result = await app.setup.preflight(input);
  assert.equal(result.compatible, true);
  assert.match(result.message, /Fictional workflow.*"Released"/);
  assert.deepEqual(app.workflow(), before);
  assert.equal(app.calls.filter(({ path }) => path.includes("/update")).length, 0);
  assert.equal((await app.setup.install(input)).installed, true);
  assert.equal(app.calls.filter(({ path }) => path === "/rest/api/3/workflows/update").length, 1);
});

for (const mode of ["shared", "read-only"] as const)
  test(`an already gated ${mode} workflow needs only the inventory read`, async () => {
    const app = fixture();
    assert.equal((await app.setup.install(input)).installed, true);
    app.calls.length = 0;
    app.capabilities({});
    if (mode === "read-only") app.edit({ isEditable: false });
    else app.usages({
      "": { workflowId: "workflow-a", projects: { values: [{ id: "100" }, { id: "999" }] } },
    });
    const preflight = await app.setup.preflight(input);
    const installed = await app.setup.install(input, () => assert.fail("No write lease expected"));
    assert.equal(preflight.compatible, true);
    assert.equal(installed.installed, true);
    assert.equal(installed.transitionCount, 2);
    assert.equal(preflight.message, installed.message);
    assert.deepEqual(app.calls.map(({ path, method }) => `${method} ${path}`), [
      "POST /rest/api/3/workflows", "POST /rest/api/3/workflows",
    ]);
  });

for (const [condition, arrange, compatible, guidance] of [
  ["validator unavailable", (app: ReturnType<typeof fixture>) => app.capabilities({}),
    true, /select each release transition, add this app's release gate validator, and save the workflow/],
  ["editability not reported", (app: ReturnType<typeof fixture>) => app.edit({ isEditable: undefined }),
    true, /did not report whether it is editable/],
  ["update pending", (app: ReturnType<typeof fixture>) => app.edit({ taskId: "pending-task" }),
    false, /update pending/],
  ["workflow ambiguous", (app: ReturnType<typeof fixture>) => app.broad(),
    false, /did not identify one workflow/],
  ["destination details incomplete", (app: ReturnType<typeof fixture>) => app.statuses.shift(),
    false, /incomplete destination details/],
  ["usage unknown", (app: ReturnType<typeof fixture>) => app.usages({
    "": { workflowId: "workflow-a", projects: { values: [] } },
  }), true, /could not confirm exclusive use/],
] as const)
  test(`${condition} ${compatible ? "allows" : "refuses"} sample setup and refuses gate installation without writes`, async () => {
    const app = fixture();
    arrange(app);
    const preflight = await app.setup.preflight(input);
    const installed = await app.setup.install(input, () => assert.fail("No write lease expected"));
    assert.equal(preflight.compatible, compatible);
    assert.match(preflight.message, guidance);
    assert.equal(installed.installed, false);
    assert.equal(installed.message, preflight.message);
    assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
  });

for (const [path, status, workflow] of [
  ["/rest/api/3/workflows", 403, /configured workflow/],
  ["/rest/api/3/workflow/workflow-a/projectUsages", 401, /workflow "Fictional workflow"/i],
  ["/rest/api/3/workflows/capabilities", 403, /workflow "Fictional workflow"/i],
  ["/rest/api/3/workflow/workflow-a/projectUsages", 429, /workflow "Fictional workflow"/i],
  ["/rest/api/3/workflows/capabilities", 503, /workflow "Fictional workflow"/i],
] as const)
  test(`HTTP ${status} on ${path} refuses sample setup and gives gate guidance without writes`, async () => {
    const app = fixture();
    app.failRead(path, status);
    const preflight = await app.setup.preflight(input);
    const installed = await app.setup.install(input, () => assert.fail("No write lease expected"));
    assert.equal(preflight.compatible, false);
    assert.equal(installed.installed, false);
    assert.equal(installed.message, preflight.message);
    assert.match(preflight.message, workflow);
    assert.match(preflight.message, new RegExp(`HTTP ${status}`));
    assert.match(preflight.message, /"Released"/);
    assert.doesNotMatch(preflight.message, /private Jira error/);
    if (status === 401 || status === 403) {
      assert.match(preflight.message, /update the app's installation consent.*workflow and project read permissions/i);
    } else {
      assert.match(preflight.message, /Jira is busy.*try again in a minute/i);
      assert.doesNotMatch(preflight.message, /permissions|consent/i);
    }
    assert.equal(app.calls.filter((call) => call.path.split("?")[0] === path).length, 2);
    assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
  });

test("workflow preflight refuses malformed responses from inventory, usage and capabilities", async () => {
  for (const arrange of [
    (app: ReturnType<typeof fixture>) => app.edit({ transitions: "invalid" }),
    (app: ReturnType<typeof fixture>) => app.usages({ "": { workflowId: "workflow-a", projects: {} } }),
    (app: ReturnType<typeof fixture>) => app.capabilities({ forgeRules: "invalid" }),
  ]) {
    const app = fixture();
    arrange(app);
    const result = await app.setup.preflight(input);
    assert.equal(result.compatible, false);
    assert.match(result.message, /no valid response.*retry/i);
    assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
  }
});

test("install-only limitations do not mask a shared workflow or a later workflow read failure", async () => {
  const unreported = fixture();
  unreported.edit({ isEditable: undefined });
  unreported.usages({ "": { workflowId: "workflow-a", projects: { values: [{ id: "999" }] } } });
  const shared = await unreported.setup.preflight(input);
  assert.equal(shared.compatible, false);
  assert.match(shared.message, /shared.*copy/i);

  const empty = fixture();
  empty.usages({ "": { workflowId: "workflow-a", projects: { values: [] } } });
  empty.failRead("/rest/api/3/workflows/capabilities", 429);
  const busy = await empty.setup.preflight(input);
  assert.equal(busy.compatible, false);
  assert.match(busy.message, /Jira is busy.*try again in a minute/i);

  const readOnly = fixture();
  readOnly.edit({ isEditable: false });
  readOnly.failRead("/rest/api/3/workflow/workflow-a/projectUsages", 403);
  const denied = await readOnly.setup.preflight(input);
  assert.equal(denied.compatible, false);
  assert.match(denied.message, /update the app's installation consent/i);
});

test("inspection does not report coverage for an already gated status reached only from itself", async () => {
  const app = fixture();
  assert.equal((await app.setup.install(input)).installed, true);
  const transitions = app.workflow().transitions as {
    toStatusReference: string;
    links: { fromStatusReference: string }[];
  }[];
  for (const transition of transitions.filter(({ toStatusReference }) => toStatusReference === "2"))
    transition.links[0].fromStatusReference = "2";
  app.edit({ transitions });
  app.calls.length = 0;
  const inspected = await app.setup.inspect(input);
  const installed = await app.setup.install(input, () => assert.fail("No write lease expected"));
  assert.equal(inspected.installed, false);
  assert.equal(inspected.coverage, undefined);
  assert.equal(installed.installed, false);
  assert.equal(app.calls.some(({ path }) => path.includes("/update")), false);
});

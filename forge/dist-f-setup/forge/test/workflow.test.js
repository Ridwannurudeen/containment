import assert from "node:assert/strict";
import { test } from "node:test";
import { JiraError } from "../src/jira.js";
import { WorkflowSetup } from "../src/workflow.js";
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
    let workflow = {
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
    let capabilities = {
        forgeRules: [
            {
                id: extension,
                name: "As-Found",
                ruleType: "Validator",
                ruleKey: "forge:expression-validator",
            },
        ],
    };
    let errors = [];
    let updateStatus = 200;
    let race = false;
    let pending = false;
    let acknowledgeWithoutApplying = false;
    let multipleWorkflows = false;
    let usagePages = new Map([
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
    let reads = 0;
    const calls = [];
    const request = async (path, options) => {
        const body = options.body ? JSON.parse(options.body) : undefined;
        calls.push({ path, method: options.method, body });
        let value;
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
        }
        else if (path.startsWith("/rest/api/3/workflow/workflow-a/projectUsages?")) {
            const token = new URL(path, "https://fictional.invalid").searchParams.get("nextPageToken") ?? "";
            value =
                shareAfterValidation &&
                    calls.some((call) => call.path.endsWith("/validation"))
                    ? {
                        workflowId: "workflow-a",
                        projects: { values: [{ id: input.projectId }, { id: "999" }] },
                    }
                    : usagePages.get(token);
        }
        else if (path.startsWith("/rest/api/3/workflows/capabilities?"))
            value = capabilities;
        else if (path === "/rest/api/3/workflows/update/validation")
            value = { errors };
        else if (path === "/rest/api/3/workflows/update") {
            status = updateStatus;
            if (status === 200 && !acknowledgeWithoutApplying) {
                const update = body;
                workflow = {
                    ...workflow,
                    ...structuredClone(update.workflows[0]),
                    taskId: pending ? "pending-task" : null,
                };
                if (omitStatusAfterUpdate)
                    statuses.shift();
            }
            value = {
                workflows: [workflow],
                taskId: pending ? "pending-task" : null,
            };
        }
        else
            throw new Error(`Unexpected request: ${path}`);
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
        capabilities: (value) => {
            capabilities = value;
        },
        errors: (value) => {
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
        usages: (pages) => {
            usagePages = new Map(Object.entries(pages));
        },
        shareAfterValidation: () => {
            shareAfterValidation = true;
        },
        omitStatusAfterUpdate: () => {
            omitStatusAfterUpdate = true;
        },
        edit: (changes) => {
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
    const update = app.calls.find((call) => call.path === "/rest/api/3/workflows/update").body;
    assert.deepEqual(update.statuses, app.statuses.map(({ id, statusReference, name, statusCategory }) => ({
        id,
        statusReference,
        name,
        statusCategory,
    })));
    assert.deepEqual(update.workflows[0].version, before.version);
    assert.deepEqual(update.workflows[0].startPointLayout, before.startPointLayout);
    assert.deepEqual(update.workflows[0].loopedTransitionContainerLayout, before.loopedTransitionContainerLayout);
    assert(!("name" in update.workflows[0]));
    const changed = update.workflows[0].transitions;
    const original = before.transitions;
    for (let index = 0; index < changed.length; index += 1) {
        const { validators, ...rest } = changed[index];
        const { validators: prior, ...expected } = original[index];
        assert.deepEqual(rest, expected);
        const rules = validators;
        assert.deepEqual(rules.slice(0, 1), prior);
        assert.equal(rules.length, index === 0 ? 1 : 2);
        if (index > 0) {
            assert.equal(rules[1].parameters?.key, extension);
            assert.equal(rules[1].parameters?.disabled, "false");
            assert.equal(rules[1].parameters?.config, "{}");
        }
    }
    const validated = app.calls.find((call) => call.path.endsWith("/validation"))
        .body;
    assert.deepEqual(validated.payload, update);
    assert.equal(app.calls.filter((call) => call.path === "/rest/api/3/workflows").length, 3);
});
test("workflow setup is idempotent and verifies the exact installed app and environment", async () => {
    const app = fixture();
    await app.setup.install(input);
    app.calls.length = 0;
    assert.equal((await app.setup.install(input)).installed, true);
    assert.equal(app.calls.some((call) => call.path.endsWith("/update")), false);
    const other = fixture();
    other.capabilities({
        forgeRules: [
            {
                id: extension.replace("fictional-environment", "other-environment"),
                name: "As-Found",
                ruleType: "Validator",
                ruleKey: "forge:expression-validator",
            },
        ],
    });
    const absent = await other.setup.install(input);
    assert.equal(absent.installed, false);
    assert.match(absent.message, /workflow editor/i);
    assert.equal(other.calls.some((call) => call.path.includes("/update")), false);
});
test("release-gate inspection reads every target transition without installing anything", async () => {
    const app = fixture();
    const before = app.workflow();
    assert.equal((await app.setup.inspect(input)).installed, false);
    assert.deepEqual(app.workflow(), before);
    assert.deepEqual(app.calls.map((call) => [call.path.split("?")[0], call.method]), [
        ["/rest/api/3/workflows", "POST"],
        ["/rest/api/3/workflow/workflow-a/projectUsages", "GET"],
    ]);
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
])
    test(`release-gate inspection refuses ${state} evidence`, async () => {
        const app = fixture();
        await app.setup.install(input);
        const transitions = app.workflow().transitions;
        if (state === "disabled" || state === "other environment") {
            const validators = transitions[1].validators;
            const gate = validators.find((rule) => rule.parameters?.key === extension);
            if (state === "disabled")
                gate.parameters.disabled = "true";
            else
                gate.parameters.key = extension.replace("fictional-environment", "other-environment");
            app.edit({ transitions });
        }
        if (state === "missing transition")
            app.edit({ transitions: [] });
        if (state === "pending")
            app.edit({ taskId: "pending-task" });
        if (state === "broad")
            app.broad();
        app.calls.length = 0;
        assert.equal((await app.setup.inspect(input)).installed, false);
        assert.equal(app.calls[0].path, "/rest/api/3/workflows");
        assert.equal(app.calls.slice(1).every((call) => call.method === "GET"), true);
    });
test("release-gate inspection validates its input and rejects malformed workflow data", async () => {
    const app = fixture();
    await assert.rejects(app.setup.inspect({ ...input, projectId: "wrong" }), /configuration/);
    assert.equal(app.calls.length, 0);
    app.edit({ transitions: "invalid" });
    await assert.rejects(app.setup.inspect(input), /workflow response/);
});
for (const state of ["missing metadata", "missing workflow status", "conflicting metadata"])
    test(`incomplete release destinations with ${state} cannot verify coverage`, async () => {
        const app = fixture();
        assert.equal((await app.setup.install(input)).installed, true);
        if (state === "missing metadata")
            app.statuses.shift();
        if (state === "missing workflow status")
            app.edit({ statuses: app.workflow().statuses.slice(1) });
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
        const transitions = app.workflow().transitions;
        const validators = transitions[1].validators;
        const gate = validators.find((rule) => rule.parameters?.key === extension);
        gate.parameters.disabled = disabled;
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
    assert.equal(missing.calls.some((call) => call.path.includes("/update")), false);
});
test("workflow setup re-enables its disabled gate without duplicating or changing another app's rule", async () => {
    const app = fixture();
    const transitions = app.workflow().transitions;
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
    const after = app.workflow().transitions;
    const rules = after[1].validators;
    assert.equal(rules.length, 2);
    assert.deepEqual(rules[0], transitions[1].validators[0]);
    assert.equal(rules[1].parameters.id, "keep-rule-id");
    assert.equal(rules[1].parameters.disabled, "false");
});
test("workflow setup stops before mutation for validation errors or concurrent changes", async () => {
    for (const level of ["ERROR", "WARNING"]) {
        const app = fixture();
        app.errors([{ level, message: "Existing workflow requires attention" }]);
        await assert.rejects(app.setup.install(input), /validation/);
        assert.equal(app.calls.some((call) => call.path.endsWith("/update")), false);
    }
    const raced = fixture();
    raced.race();
    await assert.rejects(raced.setup.install(input), /changed/);
    assert.equal(raced.calls.some((call) => call.path.endsWith("/update")), false);
});
test("workflow setup does not retry rejected or ambiguous updates or claim an unverified installation", async () => {
    const rejected = fixture();
    rejected.conflict();
    await assert.rejects(rejected.setup.install(input), (error) => error instanceof JiraError && error.status === 409);
    assert.equal(rejected.calls.filter((call) => call.path.endsWith("/update")).length, 1);
    for (const mode of ["pending", "unapplied"]) {
        const app = fixture();
        app[mode]();
        const result = await app.setup.install(input);
        assert.equal(result.installed, false);
        assert.match(result.message, /pending|not verified/i);
        assert.equal(app.calls.filter((call) => call.path.endsWith("/update")).length, 1);
    }
});
test("workflow setup refuses read-only, malformed and unexpectedly broad workflow responses", async () => {
    const app = fixture();
    app.edit({ isEditable: false });
    assert.equal((await app.setup.install(input)).installed, false);
    assert.equal(app.calls.some((call) => call.path.includes("/update")), false);
    const malformed = fixture();
    malformed.edit({ version: {} });
    await assert.rejects(malformed.setup.install(input), /workflow response/i);
    const broad = fixture();
    broad.broad();
    assert.equal((await broad.setup.install(input)).installed, false);
    assert.equal(broad.calls.some((call) => call.path.includes("/update")), false);
    const unsafe = fixture();
    await assert.rejects(unsafe.setup.install({ ...input, projectId: "100 OR 1=1" }), /configuration/);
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
    assert.equal(app.calls.some((call) => call.path.includes("/update")), false);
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
    const calls = app.calls.filter((call) => call.path.includes("/projectUsages?"));
    assert.equal(calls.length, 2);
    assert.match(calls[1].path, /nextPageToken=next%2F%2Bpage/);
    assert.equal(app.calls.some((call) => call.path.includes("/update")), false);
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
        await assert.rejects(app.setup.install(input), /workflow response|workflow usage/i);
        assert.equal(app.calls.some((call) => call.path.includes("/update")), false);
    }
    const absent = fixture();
    absent.usages({ "": { workflowId: "workflow-a", projects: { values: [] } } });
    assert.equal((await absent.setup.install(input)).installed, false);
    assert.equal(absent.calls.some((call) => call.path.includes("/update")), false);
});
test("workflow setup rechecks exclusivity immediately before the single update", async () => {
    const app = fixture();
    app.shareAfterValidation();
    const result = await app.setup.install(input);
    assert.equal(result.installed, false);
    assert.match(result.message, /shared|exclusiv/i);
    assert.equal(app.calls.some((call) => call.path.endsWith("/update")), false);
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
for (const mode of ["shared", "usage unavailable"])
    for (const action of ["inspect", "install"])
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

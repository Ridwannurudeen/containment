import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { lookBack } from "../../shared/engine.ts";
import {
  SAMPLE_FAILURE,
  SAMPLES,
  SELECTABLE_SAMPLES,
  sampleLab,
  type SampleId,
} from "../../shared/sample-lab.ts";
import { createAdminResolver, trustedSite } from "../src/index.ts";
import { StoragePendingError, type MappedRecord } from "../src/database.ts";
import { JiraError, type Jira, type JiraIssue } from "../src/jira.ts";
import { LEGACY_RELEASE_STATUS, parseSettings, type SiteSettings } from "../src/records.ts";
import { sampleRecords } from "../src/service.ts";

const settings: SiteSettings = {
  projectId: "100",
  issueTypeId: "101",
  linkTypeId: "102",
  policy: "bounded",
  writeBack: "system",
  recordsMode: "jira",
};

const resetGeneration = async (app: ReturnType<typeof fixture>) => {
  const { value } = (await app.invoke("bootstrap")) as {
    value: { sample: { generation: string } };
  };
  assert.match(value.sample.generation, /^[a-f0-9]{64}$/);
  return value.sample.generation;
};

function fixture(selectable: readonly SampleId[] = SELECTABLE_SAMPLES) {
  let allowed = true;
  let configured = true;
  let browse = true;
  const hidden = new Set<string>();
  const retired = new Set<string>();
  let agentPending = false;
  let agentStatusUnavailable = false;
  let storageSteps = 0;
  let sampleChoice: SampleId | undefined;
  let sampleCreating = false;
  let sampleResetting = false;
  const operation = "164cac38-8e9d-4c57-a855-4dccabef6764";
  const resetOperation = "8e96dab7-307b-49e4-a897-d8e28c619f62";
  let persistedOperation: string | undefined;
  let checks = 0;
  const calls: { name: string; site: string; input?: unknown }[] = [];
  const evidenceCalls: string[] = [];
  // An existing site created with the previous default, mass-v2.
  const mass = SAMPLES["mass-v2"];
  const failure = sampleRecords(mass).find(
    (entry) => entry.data.id === mass.failureId,
  )!;
  let records: MappedRecord[] = [
    { record: failure, issueId: "200", issueKey: "DEMO-1", ready: true },
  ];
  let measurements = sampleLab().measurements;
  let storedChecks = sampleLab().checks ?? [];
  const report = lookBack(sampleLab(), SAMPLE_FAILURE, "bounded");
  const project = {
    id: "100",
    key: "DEMO",
    name: "Fictional demo space",
    projectTypeKey: "software",
    issueTypes: [
      { id: "101", name: "Task", subtask: false },
      { id: "103", name: "Subtask", subtask: true },
    ],
  };
  const user = {
    async requireAdmin() {
      checks += 1;
      if (!allowed)
        throw new Error("Jira administrator permission is required.");
    },
    async requirePermission(
      projectId: string,
      permission: Parameters<Jira["requirePermission"]>[1],
    ) {
      if (permission === "BROWSE_PROJECTS" && (!browse || projectId !== "100"))
        throw new JiraError(403, `Private project ${projectId}`);
    },
    async issue(id: string): Promise<JiraIssue> {
      const entry = records.find((record) => record.issueId === id);
      if (retired.has(id)) throw new JiraError(404, `Private issue ${id}`);
      if (!entry || hidden.has(id))
        throw new JiraError(entry ? 403 : 404, `Private issue ${id}`);
      return {
        id,
        key: entry.issueKey!,
        fields: {
          project: { id: "100" },
          labels: [],
          status: { name: "Open" },
          issuelinks: [],
        },
        properties: { asfound: entry.record },
      };
    },
    async projects() {
      return browse ? [project] : [];
    },
    async project(id: string) {
      evidenceCalls.push("project");
      if (!browse || id !== project.id)
        throw new JiraError(404, `Private project ${id}`);
      return project;
    },
    async linkTypes() {
      return [{ id: "102", name: "Relates" }];
    },
  };
  const resolver = createAdminResolver({
    db: {
      async ensureSchema() {
        if (storageSteps > 0)
          throw new StoragePendingError("Preparing storage.");
      },
      async getSampleChoice() {
        return sampleChoice;
      },
      async getSampleOperation(_site, includeInactive = false) {
        return includeInactive || sampleCreating ? persistedOperation : undefined;
      },
      async isResetting() {
        return sampleResetting;
      },
      async getSettings(site) {
        calls.push({ name: "settings", site });
        return configured ? settings : undefined;
      },
      async listRecords(site) {
        calls.push({ name: "records", site });
        return records;
      },
      async listMeasurements(site) {
        calls.push({ name: "measurements", site });
        return measurements;
      },
      async listChecks(site) {
        calls.push({ name: "checks", site });
        return storedChecks;
      },
    },
    jira: user,
    user,
    async resetItemRetired(id) { return retired.has(id); },
    service: {
      async agentSync() {
        evidenceCalls.push("agent-sync");
        if (agentStatusUnavailable) throw new Error("SQL status read timed out");
        return agentPending ? "pending" : "ready";
      },
      async configure(site, input) {
        calls.push({ name: "configure", site, input: parseSettings(input) });
      },
      async createSample(site, sample, request) {
        calls.push({
          name: "create",
          site,
          input: { sample, request },
        });
        return { done: true, message: "Ready" };
      },
      async resetSample(site, request, verify) {
        calls.push({ name: "records", site });
        await verify?.(settings, records);
        if (request && "operation" in request &&
            (!sampleResetting || request.operation !== persistedOperation))
          throw new Error("This sample reset is no longer active. Reload to check the current sample.");
        calls.push({ name: "reset", site, input: request });
        return { done: true, message: "Reset" };
      },
      async run(site, issueId) {
        calls.push({ name: "run", site, input: issueId });
        return report;
      },
    },
    appContext: () => ({}),
    recordsMode: "forge-storage",
    selectable,
    async prepareStorage() {
      calls.push({ name: "prepare-storage", site: "site-a" });
      if (storageSteps > 0 && --storageSteps > 0)
        throw new StoragePendingError("Preparing storage.");
    },
    async installGate(site) {
      calls.push({ name: "install-gate", site });
      return { message: "Release gate installed." };
    },
    async verifyGate(site, access, target) {
      calls.push({ name: "verify-gate", site, input: {
        settings: access.settings,
        issues: [...access.issues.keys()],
        target,
      } });
      return { verified: true, message: "Workflow protection verified." };
    },
    async selfTest(site) {
      calls.push({ name: "self-test", site });
      return {
        ok: true,
        sampleReady: true,
        checks: [{ name: "SQL storage", ok: true, message: "Ready" }],
        reference: { name: "Reference arithmetic", ok: true, message: "Ready" },
        optional: [],
        agentSync: agentPending ? "pending" : "ready",
      };
    },
  });
  return {
    calls,
    evidenceCalls,
    operation,
    resetOperation,
    unconfigured() {
      configured = false;
    },
    denyBrowse() {
      browse = false;
    },
    hideIssue(issueId: string) {
      hidden.add(issueId);
    },
    retireIssue(issueId: string) {
      hidden.add(issueId);
      retired.add(issueId);
    },
    setAgentPending(value: boolean) {
      agentPending = value;
    },
    loseAgentStatus() {
      agentStatusUnavailable = true;
    },
    invoke: (functionKey: string, payload: unknown = {}, cloudId = "site-a") =>
      resolver({ call: { functionKey, payload }, context: { cloudId } }),
    revoke: () => {
      allowed = false;
    },
    checks: () => checks,
    cold: () => {
      storageSteps = 2;
    },
    creating: (sample: SampleId, prefix = 0, legacy = false) => {
      sampleChoice = legacy ? undefined : sample;
      sampleCreating = !legacy;
      persistedOperation = legacy ? undefined : operation;
      records = sampleRecords(SAMPLES[sample]).slice(0, prefix).map((record) => ({
        record,
        issueId: "200",
        issueKey: "DEMO-1",
        ready: true,
      }));
      measurements = SAMPLES[sample].lab().measurements;
      storedChecks = SAMPLES[sample].lab().checks ?? [];
    },
    resetting: () => {
      sampleResetting = true;
      persistedOperation = resetOperation;
    },
    finishCreation: () => {
      sampleCreating = false;
    },
    empty: () => {
      records = [];
    },
    complete: () => {
      records = sampleRecords(mass).map((record) => ({ record, ready: true }));
    },
    withoutMeasurements: () => {
      measurements = [];
    },
    mapped: () => {
      records = sampleRecords(mass).map((record, index) => ({
        record,
        issueId: String(300 + index),
        issueKey: `DEMO-${300 + index}`,
        ready: true,
      }));
    },
    thermal: () => {
      records = sampleRecords(SAMPLES.thermal).map((record, index) => ({
        record,
        issueId: String(300 + index),
        issueKey: `DEMO-${300 + index}`,
        ready: true,
      }));
      measurements = SAMPLES.thermal.lab().measurements;
      storedChecks = SAMPLES.thermal.lab().checks ?? [];
    },
  };
}

describe("admin invocation boundary", () => {
  test("offline registration is reported without failing successful administrator operations", async () => {
    const app = fixture();
    app.setAgentPending(true);
    for (const [name, payload] of [
      ["bootstrap", {}],
      ["saveSettings", settings],
      ["createSample", { sample: "mass-v2", projectId: "100" }],
      ["runLookBack", {}],
      ["resetSample", { confirmation: "RESET", generation: await resetGeneration(app) }],
    ] as const) {
      const response = (await app.invoke(name, payload)) as {
        ok: boolean;
        agentSync?: string;
      };
      assert.equal(response.ok, true);
      assert.equal(response.agentSync, "pending");
    }
    app.setAgentPending(false);
    assert.equal(
      ((await app.invoke("bootstrap")) as { agentSync?: string }).agentSync,
      "ready",
    );
  });
  test("checks invoking-user administrator permission afresh before every action or SQL read", async () => {
    const app = fixture();
    for (const name of [
      "bootstrap",
      "prepareStorage",
      "projectDetails",
      "saveSettings",
      "createSample",
      "resetSample",
      "runLookBack",
      "installReleaseGate",
      "verifyReleaseGate",
      "selfTest",
    ]) {
      app.revoke();
      const response = await app.invoke(name, {
        ...settings,
        projectId: "100",
        role: "admin",
        confirmation: "RESET",
      });
      assert.deepEqual(response, {
        ok: false,
        error: "Jira administrator permission is required.",
      });
      assert.equal(app.calls.length, 0);
    }
    assert.equal(app.checks(), 10);
  });
  test("an unavailable agent status does not hide a successful native write", async () => {
    const app = fixture();
    app.loseAgentStatus();
    assert.deepEqual(await app.invoke("saveSettings", settings), {
      ok: true,
      value: { message: "Settings saved." },
      agentSync: "unverified",
    });
    assert.equal(app.calls.at(-1)?.name, "configure");
  });
  test("self-test refreshes synchronization from its own observation of the trusted installation", async () => {
    const app = fixture();
    app.setAgentPending(true);
    assert.equal(((await app.invoke("bootstrap")) as { agentSync: string }).agentSync, "pending");
    app.setAgentPending(false);
    app.calls.length = 0;
    assert.deepEqual(
      await app.invoke("selfTest", { site: "attacker-site", issueId: "999" }),
      {
        ok: true,
        agentSync: "ready",
        value: {
          ok: true,
          sampleReady: true,
          checks: [{ name: "SQL storage", ok: true, message: "Ready" }],
          reference: { name: "Reference arithmetic", ok: true, message: "Ready" },
          optional: [],
        },
      },
    );
    assert.deepEqual(app.calls, [
      { name: "settings", site: "site-a" },
      { name: "records", site: "site-a" },
      { name: "self-test", site: "site-a" },
    ]);
    app.revoke();
    assert.deepEqual(await app.invoke("selfTest"), {
      ok: false,
      error: "Jira administrator permission is required.",
    });
    assert.equal(app.calls.length, 3);
  });
  test("does not cache permission from a successful page load", async () => {
    const app = fixture();
    assert.equal(((await app.invoke("bootstrap")) as { ok: boolean }).ok, true);
    const previous = app.calls.length;
    app.revoke();
    assert.deepEqual(await app.invoke("createSample"), {
      ok: false,
      error: "Jira administrator permission is required.",
    });
    assert.equal(app.calls.length, previous);
    assert.equal(app.checks(), 2);
  });
  test("unconfigured bootstrap does not read or return stale lab state", async () => {
    const app = fixture();
    app.unconfigured();
    app.empty();
    const empty = await app.invoke("bootstrap");
    app.calls.length = 0;
    app.evidenceCalls.length = 0;
    app.creating("mass-v3", sampleRecords(SAMPLES["mass-v3"]).length);
    app.resetting();
    app.setAgentPending(true);
    const response = await app.invoke("bootstrap", {
      cloudId: "attacker-site",
      site: "attacker-site",
    });
    assert.deepEqual(response, empty);
    const { ok, value, agentSync } = response as {
      ok: boolean;
      agentSync?: string;
      value: {
        settings: unknown;
        failure: unknown;
        projects: unknown;
        sample: Record<string, unknown>;
      };
    };
    assert.equal(ok, true);
    assert.equal(value.settings, null);
    assert.equal(value.failure, null);
    assert.equal(value.sample.count, 0);
    assert.equal(value.sample.ready, false);
    for (const key of ["generation", "operation", "resetOperation", "creating", "resetting"])
      assert.equal(value.sample[key], undefined, key);
    assert.equal(agentSync, undefined);
    assert.deepEqual(app.calls, [{ name: "settings", site: "site-a" }]);
    assert.deepEqual(app.evidenceCalls, []);
    app.denyBrowse();
    const denied = await app.invoke("bootstrap") as { value: { projects: unknown } };
    assert.deepEqual(denied.value.projects, []);
  });
  test("administrator without Browse cannot read or act on configured lab evidence", async () => {
    const app = fixture();
    const generation = await resetGeneration(app);
    app.denyBrowse();
    app.calls.length = 0;
    app.evidenceCalls.length = 0;
    for (const [name, payload] of [
      ["bootstrap", {}],
      ["projectDetails", { projectId: "100" }],
      ["projectDetails", { projectId: "999" }],
      ["saveSettings", settings],
      ["installReleaseGate", {}],
      ["verifyReleaseGate", {}],
      ["runLookBack", {}],
      ["createSample", { sample: "mass-v2", projectId: "100" }],
      ["createSample", { operation: app.operation }],
      ["resetSample", { confirmation: "RESET", generation }],
      ["resetSample", { operation: app.operation }],
      ["selfTest", {}],
    ] as const)
      assert.deepEqual(await app.invoke(name, payload), {
        ok: false,
        error: "The requested evidence is unavailable.",
      }, name);
    assert(app.calls.every((call) => call.name === "settings"));
    assert.deepEqual(app.evidenceCalls, []);
  });
  test("first configuration cannot attach a hidden orphaned Jira mapping", async () => {
    const app = fixture();
    app.unconfigured();
    app.hideIssue("200");
    assert.deepEqual(await app.invoke("saveSettings", settings), {
      ok: false,
      error: "The requested evidence is unavailable.",
    });
    assert(!app.calls.some((call) => call.name === "configure"));
  });
  test("release verification dispatches once with trusted context and refuses a hidden mapping", async () => {
    const app = fixture();
    const payload = {
      generation: await resetGeneration(app), projectId: "100", issueTypeId: "101",
      releaseStatus: LEGACY_RELEASE_STATUS,
    };
    assert.deepEqual(await app.invoke("verifyReleaseGate", {}), {
      ok: false, error: "Reload Setup to confirm the current sample before checking release protection.",
    });
    assert.deepEqual(await app.invoke("verifyReleaseGate", payload), {
      ok: true, value: { verified: true, message: "Workflow protection verified." },
    });
    app.hideIssue("200");
    assert.deepEqual(await app.invoke("verifyReleaseGate", payload), {
      ok: false, error: "The requested evidence is unavailable.",
    });
    assert.deepEqual(app.calls.filter(({ name }) => name === "verify-gate"), [
      { name: "verify-gate", site: "site-a", input: { settings, issues: ["200"], target: payload } },
    ]);
  });
  test("an administrator can confirm the full legacy generation despite a deleted mapping", async () => {
    const app = fixture();
    const generation = await resetGeneration(app);
    app.retireIssue("200");
    const response = await app.invoke("bootstrap") as {
      ok: boolean;
      value: { sample: { count: number; ready: boolean; generation: string }; failure: unknown };
    };
    assert.equal(response.ok, true);
    assert.equal(response.value.sample.generation, generation);
    assert.equal(response.value.sample.count, 0);
    assert.equal(response.value.sample.ready, false);
    assert.equal(response.value.failure, null);
    assert.deepEqual(await app.invoke("runLookBack"), {
      ok: false,
      error: "The requested evidence is unavailable.",
    });
    assert.deepEqual(await app.invoke("resetSample", { confirmation: "RESET", generation }), {
      ok: true, value: { done: true, message: "Reset" }, agentSync: "ready",
    });
  });
  test("an interrupted reset of a completed sample can retire an absent item without exposing its mapping", async () => {
    const app = fixture();
    app.creating("mass-v2", 1);
    app.finishCreation();
    app.resetting();
    app.hideIssue("200");
    const refused = { ok: false, error: "The requested evidence is unavailable." };
    assert.deepEqual(await app.invoke("bootstrap"), refused);
    assert.deepEqual(await app.invoke("resetSample", { operation: app.resetOperation }), refused);
    app.retireIssue("200");
    const response = await app.invoke("bootstrap") as {
      ok: boolean;
      value: { sample: { count: number; resetOperation?: string }; failure: unknown };
    };
    assert.equal(response.ok, true);
    assert.equal(response.value.sample.resetOperation, app.resetOperation);
    assert.equal("creating" in response.value.sample, false);
    assert.equal(response.value.sample.count, 0);
    assert.equal(response.value.failure, null);
    assert.deepEqual(await app.invoke("resetSample", { operation: app.operation }), {
      ok: false, error: "This sample reset is no longer active. Reload to check the current sample.",
    });
    assert.equal((await app.invoke("resetSample", { operation: app.resetOperation }) as { ok: boolean }).ok, true);
  });
  test("a hidden mapped work item denies configured lab operations even with Browse", async () => {
    const app = fixture();
    const generation = await resetGeneration(app);
    app.hideIssue("200");
    app.calls.length = 0;
    app.evidenceCalls.length = 0;
    for (const [name, payload] of [
      ["bootstrap", {}],
      ["saveSettings", settings],
      ["installReleaseGate", {}],
      ["runLookBack", {}],
      ["createSample", { sample: "mass-v2", projectId: "100" }],
      ["createSample", { operation: app.operation }],
      ["resetSample", { confirmation: "RESET", generation }],
      ["resetSample", { operation: app.operation }],
      ["selfTest", {}],
    ] as const)
      assert.deepEqual(await app.invoke(name, payload), {
        ok: false,
        error: "The requested evidence is unavailable.",
      }, name);
    assert(app.calls.every((call) => ["settings", "records"].includes(call.name)));
    assert.deepEqual(app.evidenceCalls, []);
  });
  test("does not claim a partially seeded sample is ready", async () => {
    const app = fixture();
    const response = (await app.invoke("bootstrap")) as {
      ok: true;
      value: { sample: { ready: boolean } };
    };
    assert.equal(response.value.sample.ready, false);
    app.complete();
    const complete = (await app.invoke("bootstrap")) as {
      ok: true;
      value: { sample: { ready: boolean } };
    };
    assert.equal(complete.value.sample.ready, true);
    app.withoutMeasurements();
    const interrupted = (await app.invoke("bootstrap")) as {
      ok: true;
      value: { sample: { ready: boolean } };
    };
    assert.equal(interrupted.value.sample.ready, false);
  });
  test("cold bootstrap reports pending storage and leaves work to a separate administrator invocation", async () => {
    const app = fixture();
    app.cold();
    const pending = { ok: false, pending: "storage", error: "Preparing storage." };
    assert.deepEqual(await app.invoke("bootstrap"), pending);
    assert.equal(app.calls.length, 0);
    assert.deepEqual(await app.invoke("prepareStorage"), pending);
    assert.deepEqual(await app.invoke("prepareStorage"), { ok: true, value: {} });
    assert.equal(((await app.invoke("bootstrap")) as { ok: boolean }).ok, true);
    assert.deepEqual(app.calls.slice(0, 2).map((call) => call.name), [
      "prepare-storage",
      "prepare-storage",
    ]);
  });

  test("bootstrap resumes the persisted v3 sample before records, through the shared prefix, and after rows are written", async () => {
    const app = fixture(["mass-v2", "mass-v3"]);
    for (const prefix of [0, 4, sampleRecords(SAMPLES["mass-v3"]).length]) {
      app.creating("mass-v3", prefix);
      const { value } = (await app.invoke("bootstrap")) as {
        value: { sample: unknown };
      };
      assert.deepEqual(value.sample, {
        count: prefix,
        id: "mass-v3",
        ready: false,
        creating: true,
        operation: app.operation,
        generation: app.operation,
      });
    }
  });

  test("bootstrap infers mass-v2 at every shared legacy prefix", async () => {
    const app = fixture();
    for (let prefix = 1; prefix <= 6; prefix++) {
      app.creating("mass-v2", prefix, true);
      const { value } = (await app.invoke("bootstrap")) as {
        value: { sample: { generation: string } };
      };
      const { generation, ...sample } = value.sample;
      assert.match(generation, /^[a-f0-9]{64}$/);
      assert.deepEqual(sample, { count: prefix, id: "mass-v2", ready: false });
    }
  });

  test("bootstrap exposes an interrupted reset even after all sample records are deleted", async () => {
    const app = fixture();
    app.creating("mass-v3");
    app.resetting();
    const response = (await app.invoke("bootstrap")) as {
      value: { sample: unknown };
    };
    assert.deepEqual(response.value.sample, {
      count: 0,
      id: "mass-v3",
      ready: false,
      creating: true,
      resetting: true,
      resetOperation: app.resetOperation,
    });
  });
  test("Create passes only a listed sample choice to the service: mass-v3 and mass-v2, not thermal", async () => {
    const app = fixture();
    for (const sample of ["mass-v3", "mass-v2"])
      assert.equal(
        ((await app.invoke("createSample", { sample, projectId: "100" })) as { ok: boolean })
          .ok,
        true,
      );
    assert.equal(
      ((await app.invoke("createSample", {})) as { ok: boolean }).ok,
      false,
    );
    assert.deepEqual(
      app.calls.filter((call) => call.name === "create"),
      [
        ...(["mass-v3", "mass-v2"] as const).map((id) => ({
          name: "create",
          site: "site-a",
          input: { sample: SAMPLES[id], request: { projectId: "100", repair: false } },
        })),
      ],
    );
    for (const payload of [
      ...["thermal", "constructor", "__proto__", 1, null].map((sample) => ({ sample })),
      { sample: "thermal", projectId: "100", repair: true },
    ]) {
      assert.deepEqual(await app.invoke("createSample", payload), {
        ok: false,
        error: "Choose a listed sample.",
      });
    }
    assert.equal(app.calls.filter((call) => call.name === "create").length, 2);
    assert.equal(
      ((await app.invoke("createSample", { operation: app.operation })) as { ok: boolean }).ok,
      true,
    );
    assert.deepEqual(app.calls.at(-2), {
      name: "create", site: "site-a",
      input: { sample: undefined, request: { operation: app.operation } },
    });
    assert.equal(
      ((await app.invoke("createSample", { sample: "mass-v3", projectId: "100", repair: true })) as { ok: boolean }).ok,
      true,
    );
    assert.deepEqual(app.calls.at(-2), {
      name: "create", site: "site-a",
      input: { sample: SAMPLES["mass-v3"], request: { projectId: "100", repair: true } },
    });
  });
  test("an existing complete mass-v2 site still bootstraps and runs as mass-v2", async () => {
    const app = fixture();
    app.mapped();
    const response = (await app.invoke("bootstrap")) as {
      ok: true;
      value: { sample: { count: number; ready: boolean; id: string; generation: string } };
    };
    const { generation, ...sample } = response.value.sample;
    assert.match(generation, /^[a-f0-9]{64}$/);
    assert.deepEqual(sample, {
      count: sampleRecords(SAMPLES["mass-v2"]).length,
      ready: true,
      id: "mass-v2",
    });
    const failure = sampleRecords(SAMPLES["mass-v2"]).findIndex(
      (record) => record.data.id === SAMPLES["mass-v2"].failureId,
    );
    assert.equal(
      ((await app.invoke("runLookBack")) as { ok: boolean }).ok,
      true,
    );
    assert.deepEqual(app.calls.at(-1), {
      name: "run",
      site: "site-a",
      input: String(300 + failure),
    });
  });
  test("bootstrap offers mass-v3 first as the default and follows a thermal site", async () => {
    const app = fixture();
    const empty = (await app.invoke("bootstrap")) as {
      ok: true;
      value: {
        samples: { id: string; name: string }[];
        defaultSample: string;
      };
    };
    assert.deepEqual(empty.value.samples, [
      { id: "mass-v3", name: SAMPLES["mass-v3"].name },
      { id: "mass-v2", name: SAMPLES["mass-v2"].name },
    ]);
    assert.equal(empty.value.defaultSample, "mass-v3");
    app.thermal();
    const response = (await app.invoke("bootstrap")) as {
      ok: true;
      value: {
        sample: { count: number; ready: boolean; id: string; generation: string };
        failure: { id: string; key: string };
      };
    };
    const failure = sampleRecords(SAMPLES.thermal).findIndex(
      (record) => record.data.id === SAMPLES.thermal.failureId,
    );
    const { generation, ...sample } = response.value.sample;
    assert.match(generation, /^[a-f0-9]{64}$/);
    assert.deepEqual(sample, {
      count: sampleRecords(SAMPLES.thermal).length,
      ready: true,
      id: "thermal",
    });
    assert.deepEqual(response.value.failure, {
      id: String(300 + failure),
      key: `DEMO-${300 + failure}`,
    });
    assert.equal(
      ((await app.invoke("runLookBack")) as { ok: boolean }).ok,
      true,
    );
    assert.deepEqual(app.calls.at(-1), {
      name: "run",
      site: "site-a",
      input: String(300 + failure),
    });
  });
  test("the privacy inventory documents the default, optional and retained samples", async () => {
    const policy = await readFile(
      new URL("../../../../docs/privacy-policy-draft.md", import.meta.url),
      "utf8",
    );
    const inventory = policy
      .split(/\r?\n/)
      .find((line) => line.startsWith("| Sample labs and events"));
    assert.ok(inventory);
    assert.match(inventory, /`mass-v3` is the recommended default/);
    assert.match(inventory, /`mass-v2` remains selectable/);
    assert.match(inventory, /Existing thermal sites retain their sample/);
    assert.match(inventory, /three fictional dated Jira work items/);
    for (const event of SAMPLES["mass-v3"].events)
      assert.ok(inventory.includes(event.kind), event.kind);
  });
  test("R12 removal (no optional samples) hides thermal at Create; a thermal site still reads", async () => {
    const app = fixture(["mass-v2"]);
    assert.deepEqual(await app.invoke("createSample", { sample: "thermal" }), {
      ok: false,
      error: "Choose a listed sample.",
    });
    app.thermal();
    const response = (await app.invoke("bootstrap")) as {
      ok: true;
      value: {
        samples: { id: string }[];
        sample: { ready: boolean; id: string };
      };
    };
    assert.deepEqual(
      response.value.samples.map((entry) => entry.id),
      ["mass-v2"],
    );
    assert.equal(response.value.sample.id, "thermal");
    assert.equal(response.value.sample.ready, true);
    assert.equal(
      ((await app.invoke("runLookBack")) as { ok: boolean }).ok,
      true,
    );
    assert.equal(
      (
        (await app.invoke("resetSample", { confirmation: "RESET", generation: await resetGeneration(app) })) as {
          ok: boolean;
        }
      ).ok,
      true,
    );
  });
  test("server chooses deployment record mode and rejects injected settings fields", async () => {
    const app = fixture();
    assert.deepEqual(await app.invoke("saveSettings", settings), {
      ok: true,
      value: { message: "Settings saved." },
      agentSync: "ready",
    });
    assert.deepEqual(app.calls.at(-1), {
      name: "configure",
      site: "site-a",
      input: { ...settings, recordsMode: "forge-storage" },
    });
    assert.deepEqual(
      await app.invoke("saveSettings", { ...settings, site: "site-b" }),
      { ok: false, error: "Unknown field site" },
    );
  });
  test("reset requires typed confirmation for a generation or a valid continuation", async () => {
    const app = fixture();
    for (const input of [
      {},
      { confirmation: true },
      { confirmation: "reset" },
      { confirmation: " RESET " },
    ]) {
      assert.deepEqual(await app.invoke("resetSample", input), {
        ok: false,
        error: "Type RESET to confirm sample deletion.",
      });
    }
    assert.equal(app.calls.length, 0);
    assert.deepEqual(await app.invoke("resetSample", { confirmation: "RESET" }), {
      ok: false,
      error: "Reload to confirm the current sample lab before resetting it.",
    });
    const generation = await resetGeneration(app);
    app.calls.length = 0;
    assert.deepEqual(
      await app.invoke("resetSample", { confirmation: "RESET", generation }),
      { ok: true, value: { done: true, message: "Reset" }, agentSync: "ready" },
    );
    app.resetting();
    assert.deepEqual(await app.invoke("resetSample", { operation: app.resetOperation }),
      { ok: true, value: { done: true, message: "Reset" }, agentSync: "ready" });
    assert.deepEqual(app.calls, [
      { name: "settings", site: "site-a" },
      { name: "records", site: "site-a" },
      { name: "reset", site: "site-a", input: { generation } },
      { name: "settings", site: "site-a" },
      { name: "records", site: "site-a" },
      { name: "reset", site: "site-a", input: { operation: app.resetOperation } },
    ]);
  });
  test("run ignores a browser supplied issue id and uses the trusted sample mapping", async () => {
    const app = fixture();
    const response = (await app.invoke("runLookBack", {
      issueId: "999",
      site: "site-b",
    })) as { ok: boolean };
    assert.equal(response.ok, true);
    assert.deepEqual(app.calls.at(-1), {
      name: "run",
      site: "site-a",
      input: "200",
    });
    app.empty();
    assert.deepEqual(await app.invoke("runLookBack"), {
      ok: false,
      error: "Create the sample lab before running its look-back.",
    });
  });
  test("space type options omit subtasks", async () => {
    const app = fixture();
    assert.deepEqual(await app.invoke("projectDetails", { projectId: "100" }), {
      ok: true,
      value: { issueTypes: [{ id: "101", name: "Task", subtask: false }] },
    });
    assert.deepEqual(
      await app.invoke("projectDetails", { projectId: "../private" }),
      { ok: false, error: "Choose a software space." },
    );
  });
  test("keeps independent installation sites in every database call", async () => {
    const app = fixture();
    await app.invoke("bootstrap", {}, "site-a");
    await app.invoke("bootstrap", {}, "site-b");
    assert.deepEqual(
      app.calls.map((call) => call.site),
      [
        "site-a",
        "site-a",
        "site-a",
        "site-a",
        "site-b",
        "site-b",
        "site-b",
        "site-b",
      ],
    );
  });
});

describe("trusted runtime site", () => {
  test("uses the installation context without accepting a payload site", () => {
    const runtime = {
      installation: {
        ari: {} as NonNullable<
          Parameters<typeof trustedSite>[1]["installation"]
        >["ari"],
        contexts: [
          { cloudId: "site-a", toString: () => "ari:cloud:jira::site/site-a" },
        ],
      },
    };
    assert.equal(trustedSite({}, runtime), "site-a");
    assert.equal(trustedSite({ cloudId: "site-a" }, runtime), "site-a");
    assert.equal(
      trustedSite({ installContext: "ari:cloud:jira::site/site-a" }, {}),
      "site-a",
    );
    assert.throws(
      () =>
        trustedSite(
          { cloudId: "site-a", installContext: "ari:cloud:jira::site/site-b" },
          runtime,
        ),
      /context could not be verified/,
    );
    assert.throws(
      () => trustedSite({ cloudId: "site-b" }, runtime),
      /context could not be verified/,
    );
    assert.throws(() => trustedSite({}, {}), /context could not be verified/);
    assert.throws(
      () => trustedSite({ cloudId: "../../site" }, {}),
      /context could not be verified/,
    );
  });
});

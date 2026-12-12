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
import type { MappedRecord } from "../src/database.ts";
import { parseSettings, type SiteSettings } from "../src/records.ts";
import { sampleRecords } from "../src/service.ts";

const settings: SiteSettings = {
  projectId: "100",
  issueTypeId: "101",
  linkTypeId: "102",
  policy: "bounded",
  writeBack: "system",
  recordsMode: "jira",
};

function fixture(selectable: readonly SampleId[] = SELECTABLE_SAMPLES) {
  let allowed = true;
  let agentPending = false;
  let checks = 0;
  const calls: { name: string; site: string; input?: unknown }[] = [];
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
  const resolver = createAdminResolver({
    db: {
      async getSettings(site) {
        calls.push({ name: "settings", site });
        return undefined;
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
    jira: {
      async projects() {
        return [
          {
            id: "100",
            key: "DEMO",
            name: "Fictional demo space",
            projectTypeKey: "software",
          },
        ];
      },
      async project() {
        return {
          id: "100",
          key: "DEMO",
          name: "Fictional demo space",
          projectTypeKey: "software",
          issueTypes: [
            { id: "101", name: "Task", subtask: false },
            { id: "103", name: "Subtask", subtask: true },
          ],
        };
      },
      async linkTypes() {
        return [{ id: "102", name: "Relates" }];
      },
    },
    user: {
      async requireAdmin() {
        checks += 1;
        if (!allowed)
          throw new Error("Jira administrator permission is required.");
      },
    },
    service: {
      async agentSync() {
        return agentPending ? "pending" : "ready";
      },
      async configure(site, input) {
        calls.push({ name: "configure", site, input: parseSettings(input) });
      },
      async createSample(site, sample) {
        calls.push({
          name: "create",
          site,
          ...(sample ? { input: sample } : {}),
        });
        return { done: true, message: "Ready" };
      },
      async resetSample(site) {
        calls.push({ name: "reset", site });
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
    async installGate(site) {
      calls.push({ name: "install-gate", site });
      return { message: "Release gate installed." };
    },
    async selfTest(site) {
      calls.push({ name: "self-test", site });
      return {
        ok: true,
        checks: [{ name: "SQL storage", ok: true, message: "Ready" }],
      };
    },
  });
  return {
    calls,
    setAgentPending(value: boolean) {
      agentPending = value;
    },
    invoke: (functionKey: string, payload: unknown = {}, cloudId = "site-a") =>
      resolver({ call: { functionKey, payload }, context: { cloudId } }),
    revoke: () => {
      allowed = false;
    },
    checks: () => checks,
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
      ["createSample", {}],
      ["runLookBack", {}],
      ["resetSample", { confirmation: "RESET" }],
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
      undefined,
    );
  });
  test("checks invoking-user administrator permission afresh before every action or SQL read", async () => {
    const app = fixture();
    for (const name of [
      "bootstrap",
      "projectDetails",
      "saveSettings",
      "createSample",
      "resetSample",
      "runLookBack",
      "installReleaseGate",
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
    assert.equal(app.checks(), 8);
  });
  test("self-test ignores payload site and issue and uses the fresh trusted installation", async () => {
    const app = fixture();
    assert.deepEqual(
      await app.invoke("selfTest", { site: "attacker-site", issueId: "999" }),
      {
        ok: true,
        value: {
          ok: true,
          checks: [{ name: "SQL storage", ok: true, message: "Ready" }],
        },
      },
    );
    assert.deepEqual(app.calls, [{ name: "self-test", site: "site-a" }]);
    app.revoke();
    assert.deepEqual(await app.invoke("selfTest"), {
      ok: false,
      error: "Jira administrator permission is required.",
    });
    assert.equal(app.calls.length, 1);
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
  test("bootstrap handles an unconfigured site and returns only mapped sample identity", async () => {
    const app = fixture();
    const response = (await app.invoke("bootstrap", {
      cloudId: "attacker-site",
      site: "attacker-site",
    })) as { ok: true; value: { settings: unknown; failure: unknown } };
    assert.equal(response.value.settings, null);
    assert.deepEqual(response.value.failure, { id: "200", key: "DEMO-1" });
    assert(app.calls.every((call) => call.site === "site-a"));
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
  test("Create passes only a listed sample choice to the service: mass-v3 and mass-v2, not thermal", async () => {
    const app = fixture();
    for (const sample of ["mass-v3", "mass-v2"])
      assert.equal(
        ((await app.invoke("createSample", { sample })) as { ok: boolean })
          .ok,
        true,
      );
    assert.equal(
      ((await app.invoke("createSample", {})) as { ok: boolean }).ok,
      true,
    );
    assert.deepEqual(
      app.calls.filter((call) => call.name === "create"),
      [
        { name: "create", site: "site-a", input: SAMPLES["mass-v3"] },
        { name: "create", site: "site-a", input: SAMPLES["mass-v2"] },
        { name: "create", site: "site-a" },
      ],
    );
    for (const sample of ["thermal", "constructor", "__proto__", 1, null]) {
      assert.deepEqual(await app.invoke("createSample", { sample }), {
        ok: false,
        error: "Choose a listed sample.",
      });
    }
    assert.equal(app.calls.filter((call) => call.name === "create").length, 3);
  });
  test("an existing complete mass-v2 site still bootstraps and runs as mass-v2", async () => {
    const app = fixture();
    app.mapped();
    const response = (await app.invoke("bootstrap")) as {
      ok: true;
      value: { sample: { count: number; ready: boolean; id: string } };
    };
    assert.deepEqual(response.value.sample, {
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
        sample: { count: number; ready: boolean; id: string };
        failure: { id: string; key: string };
      };
    };
    const failure = sampleRecords(SAMPLES.thermal).findIndex(
      (record) => record.data.id === SAMPLES.thermal.failureId,
    );
    assert.deepEqual(response.value.sample, {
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
        (await app.invoke("resetSample", { confirmation: "RESET" })) as {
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
    });
    assert.deepEqual(app.calls[0], {
      name: "configure",
      site: "site-a",
      input: { ...settings, recordsMode: "forge-storage" },
    });
    assert.deepEqual(
      await app.invoke("saveSettings", { ...settings, site: "site-b" }),
      { ok: false, error: "Unknown field site" },
    );
  });
  test("reset requires explicit typed confirmation on each batch", async () => {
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
    assert.deepEqual(
      await app.invoke("resetSample", { confirmation: "RESET" }),
      { ok: true, value: { done: true, message: "Reset" } },
    );
    assert.deepEqual(app.calls, [{ name: "reset", site: "site-a" }]);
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

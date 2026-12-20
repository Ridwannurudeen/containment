import assert from "node:assert/strict";
import { APP_ERROR_CODE, appError } from "../src/app-error.ts";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { ContainmentService, type WorkflowProtection } from "../src/containment.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
  type SqlValue,
} from "../src/database.ts";
import { createAdminResolver, workflowInput } from "../src/index.ts";
import {
  Jira,
  JiraError,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import type { SiteSettings } from "../src/records.ts";
import { EvidenceUnavailable } from "../src/read-auth.ts";
import { LabService, sampleRecords } from "../src/service.ts";
import { SAMPLES, SELECTABLE_SAMPLES, type Sample } from "../../shared/sample-lab.ts";
import { referenceAgreement, type ReferenceAgreement } from "../src/reference-check.ts";
import { SetupSelfTest } from "../src/setup.ts";
import { WorkflowSetup } from "../src/workflow.ts";

const configured: SiteSettings = {
  projectId: "100",
  issueTypeId: "101",
  linkTypeId: "102",
  policy: "bounded",
  writeBack: "system",
  recordsMode: "jira",
};

function fixture(
  mode: SiteSettings["recordsMode"] = "jira",
  sample: Sample = SAMPLES["mass-v2"],
  probeAgent?: ConstructorParameters<typeof SetupSelfTest>[5],
  inspectWorkflow?: NonNullable<ConstructorParameters<typeof SetupSelfTest>[2]>,
) {
  const records: MappedRecord[] = sampleRecords(sample).map(
    (record, index) => ({
      record,
      ready: true,
      ...(mode === "jira" ||
      record.kind === "lot" ||
      (record.kind === "calibration" && record.data.result === "fail")
        ? { issueId: String(200 + index), issueKey: `DEMO-${index + 1}` }
        : {}),
    }),
  );
  const issues = new Map<string, JiraIssue>();
  for (const entry of records) {
    if (!entry.issueId) continue;
    const record = entry.record;
    const targets =
      record.kind === "calibration"
        ? [
            record.data.instrumentId,
            ...(record.data.standardId ? [record.data.standardId] : []),
          ]
        : record.kind === "lot"
          ? record.data.instrumentIds
          : [];
    issues.set(entry.issueId, {
      id: entry.issueId,
      key: entry.issueKey!,
      fields: {
        project: { id: "100" },
        labels: [SAMPLE_LABEL],
        status: { name: "Open" },
        issuelinks:
          mode === "jira"
            ? targets.map((target) => ({
                type: { id: "102" },
                outwardIssue: {
                  id: records.find(
                    (item) =>
                      item.record.kind === "instrument" &&
                      item.record.data.id === target,
                  )!.issueId!,
                },
              }))
            : [],
      },
      properties: { asfound: record },
    });
  }
  let settings: SiteSettings | undefined = { ...configured, recordsMode: mode };
  const calls: { action: string; site?: string; target?: string }[] = [];
  const failure = records.find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  const project = {
    id: "100",
    key: "DEMO",
    name: "Invented sample",
    projectTypeKey: "software",
    issueTypes: [{ id: "101", name: "Task", subtask: false }],
  };
  const failures = new Map<string, Error>();
  let resetting = false;
  let busy = false;
  let renew = true;
  let acquisitions = 0;
  let linkTypes = [{ id: "102", name: "Relates" }];
  let gateInstalled = false;
  let receipt: WorkflowProtection | undefined;
  let creating = false;
  const measurements = sample.lab().measurements;
  const checks = sample.lab().checks ?? [];
  const sampleState = {
    async getSampleChoice() {
      return (Object.keys(SAMPLES) as (keyof typeof SAMPLES)[])
        .find((id) => SAMPLES[id] === sample);
    },
    async listMeasurements() {
      return measurements;
    },
    async listChecks() {
      return checks;
    },
  };
  let optionalWait: Promise<void> | undefined;
  let agreement: () => ReferenceAgreement = referenceAgreement;
  function fail(action: string) {
    const error = failures.get(action);
    if (error) throw error;
  }
  const app = new SetupSelfTest(
    {
      ...sampleState,
      async probeStorage(site) {
        calls.push({ action: "sql", site });
        fail("sql");
      },
      async acquireLease(site, name) {
        assert.equal(name, "sample");
        calls.push({ action: "lock", site });
        fail("lock");
        acquisitions++;
        return acquisitions === 1 ? !busy : renew;
      },
      async releaseLease(site, name) {
        assert.equal(name, "sample");
        calls.push({ action: "unlock", site });
        fail("unlock");
      },
      async getSettings(site) {
        calls.push({ action: "settings", site });
        fail("settings");
        return settings;
      },
      async isResetting() {
        fail("resetting");
        return resetting;
      },
      async listRecords(site) {
        calls.push({ action: "records", site });
        fail("records");
        return records;
      },
      async isSampleCreating(site) {
        assert.equal(site, "site-a");
        return creating;
      },
    },
    {
      async requirePermission(projectId, permission) {
        assert.equal(projectId, "100");
        calls.push({ action: permission });
        fail(permission);
      },
      async project(id) {
        assert.equal(id, "100");
        fail("project");
        return project;
      },
      async linkTypes() {
        fail("linkTypes");
        return linkTypes;
      },
      async issue(id) {
        calls.push({ action: "issue", target: id });
        fail("issue");
        const issue = issues.get(id);
        if (!issue) throw new JiraError(404, "Missing");
        return issue;
      },
      async probeProperty(id, nonce) {
        assert.match(nonce, /^[a-f0-9-]{36}$/);
        calls.push({ action: "property", target: id });
        fail("property");
      },
    },
    async (saved) => {
      if (inspectWorkflow) return inspectWorkflow(saved);
      assert.deepEqual(saved, settings);
      await optionalWait;
      fail("validator");
      return {
        installed: gateInstalled,
        transitionCount: gateInstalled ? 2 : 0,
        coverage: gateInstalled
          ? { id: "current-workflow", transitions: [{ id: "31", statusId: "9" }, { id: "32", statusId: "9" }] }
          : undefined,
        message: gateInstalled
          ? "Validator configured on all 2 release transitions."
          : "Add the release gate in the workflow editor.",
      };
    },
    () => agreement(),
    async () => receipt,
    probeAgent,
  );
  return {
    agree(next: () => ReferenceAgreement) {
      agreement = next;
    },
    records,
    issues,
    calls,
    failure,
    project,
    failures,
    installGate() {
      gateInstalled = true;
    },
    recordRefusal(coverageId: string, transitionId = "31") {
      receipt = {
        coverageId,
        releaseStatus: "Done",
        transitionId,
        transition: "Release",
        status: "Held",
        checkedAt: "2026-12-15T00:00:00.000Z",
      };
    },
    creating() {
      creating = true;
    },
    measurements,
    checks,
    pauseOptional(wait: Promise<void>) {
      optionalWait = wait;
    },
    run: (verify?: (settings: SiteSettings, records: MappedRecord[]) => Promise<void>) =>
      app.run("site-a", verify),
    noSettings() {
      settings = undefined;
    },
    setSettings(next: SiteSettings) {
      settings = next;
    },
    resetting() {
      resetting = true;
    },
    busy() {
      busy = true;
    },
    expire() {
      renew = false;
    },
    noLinkType() {
      linkTypes = [];
    },
  };
}

const find = (
  result: Awaited<ReturnType<SetupSelfTest["run"]>>,
  name: string,
) => {
  assert.equal(result.checks.length, 5);
  assert.equal(
    result.ok,
    result.reference.ok && result.checks.every((check) => check.ok),
  );
  const check = result.checks.find((entry) => entry.name === name);
  assert.ok(check);
  return check;
};

describe("admin setup diagnostics", () => {
  for (const missing of ["creation completion", "measurements", "checks"] as const)
    test(`all mappings can be ready while the sample still lacks ${missing}`, async () => {
      const app = fixture("jira", SAMPLES["mass-v3"]);
      assert(app.records.every((entry) => entry.ready));
      if (missing === "creation completion") app.creating();
      if (missing === "measurements") assert.ok(app.measurements.pop());
      if (missing === "checks") assert.ok(app.checks.pop());
      const result = await app.run();
      assert.equal(result.ok, true);
      assert.partialDeepStrictEqual(result, { sampleReady: false });
    });
  test("the complete mass-v3 sample is ready when core checks pass", async () => {
    const result = await fixture("jira", SAMPLES["mass-v3"]).run();
    assert.equal(result.ok, true);
    assert.partialDeepStrictEqual(result, { sampleReady: true });
  });
  test("authoritative mappings must be visible before app probes or receipt recovery", async () => {
    const app = fixture();
    app.installGate();
    app.recordRefusal("current-workflow");
    const refusal = new EvidenceUnavailable();
    await assert.rejects(app.run(async (settings, records) => {
      assert.equal(settings.projectId, configured.projectId);
      assert.deepEqual(records, app.records);
      assert.equal(app.calls.at(-2)?.action, "settings");
      throw refusal;
    }), (error) => error === refusal);
    assert.deepEqual(app.calls.map(({ action }) => action), ["sql", "lock", "settings", "records", "unlock"]);
  });
  test("a hanging workflow probe leaves core checks and lock cleanup usable, with an immutable timeout result", async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
    const app = fixture();
    app.installGate();
    let resume!: () => void;
    app.pauseOptional(
      new Promise<void>((resolve) => {
        resume = resolve;
      }),
    );
    const running = app.run();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.notEqual(app.calls.at(-1)?.action, "unlock");
    assert(app.calls.some((call) => call.action === "property"));
    t.mock.timers.tick(2500);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(app.calls.at(-1)?.action, "unlock");
    const result = await running;
    assert.equal(result.ok, true);
    assert.equal(result.optional[0].ok, false);
    assert.equal(result.optional[0].checked, false);
    assert.match(result.optional[0].message, /could not be checked.*Self-test/i);
    const before = structuredClone(result);
    const beforeCalls = app.calls.length;
    resume();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(result, before);
    assert.equal(app.calls.length, beforeCalls);
  });
  test("optional integrations are reported separately from the five passing core checks", async () => {
    const app = fixture();
    const result = await app.run();
    assert.equal(result.ok, true);
    assert.equal(result.checks.length, 5);
    assert.deepEqual(
      result.optional.map((check) => check.name),
      ["Workflow protection", "Teamwork Graph", "MCP", "Rovo agent", "Summary comments", "Workflow transitions"],
    );
    assert(result.optional.slice(0, 4).every((check) => !check.ok));
    assert(result.optional.slice(4).every((check) => check.ok && check.checked));
    assert.equal(result.optional[1].checked, false);
    assert.equal(result.optional[2].checked, false);
    assert.match(result.optional[0].message, /workflow editor/);
    assert.match(result.optional[1].message, /not checked here.*linked Jira/i);
    assert.match(result.optional[2].message, /not checked here.*Panel and Lab/i);
  });
  test("Self-test reports local Rovo/MCP handler probe result without claiming external Rovo chat or Connected Apps enablement", async () => {
    const probed: string[] = [];
    let failure: Error | undefined;
    const app = fixture("jira", SAMPLES["mass-v3"], async (site, issueId) => {
      assert.equal(site, "site-a");
      probed.push(issueId);
      if (failure) throw failure;
      return { issueKey: "DEMO-7", results: 65, hash: "a".repeat(64) };
    });
    const row = (result: Awaited<ReturnType<SetupSelfTest["run"]>>) =>
      result.optional.find(({ name }) => name === "Rovo/MCP handlers");
    const external = (result: Awaited<ReturnType<SetupSelfTest["run"]>>) =>
      result.optional.filter(({ name }) => name === "MCP" || name === "Rovo agent");
    const passed = await app.run();
    assert.deepEqual(probed, [app.failure.issueId]);
    assert.deepEqual(
      passed.optional.map(({ name }) => name),
      ["Workflow protection", "Teamwork Graph", "MCP", "Rovo agent", "Rovo/MCP handlers", "Summary comments", "Workflow transitions"],
    );
    assert.partialDeepStrictEqual(row(passed), { ok: true, checked: true });
    assert.match(row(passed)!.message, /run_lookback.*DEMO-7.*65 results/);
    assert.match(row(passed)!.message, /Rovo chat and MCP Connected apps are tenant-gated and are not checked here/);
    for (const result of [passed]) {
      assert.equal(external(result).length, 2);
      assert(external(result).every(({ ok, checked }) => !ok && checked === false));
    }
    failure = new EvidenceUnavailable();
    const failed = await app.run();
    assert.partialDeepStrictEqual(row(failed), { ok: false, checked: true });
    assert.match(row(failed)!.message, /did not answer: The requested evidence is unavailable\./);
    assert.match(row(failed)!.message, /tenant-gated and are not checked here/);
    assert(external(failed).every(({ ok, checked }) => !ok && checked === false));
    assert.equal(failed.ok, true);
  });
  test("Self-test probe failures never show raw engine or SQL text and keep deliberate diagnostics", async () => {
    const sentence = (kind: string) =>
      `Containment stopped on an unexpected reply from Jira or storage (${kind}). Retry; if it repeats, open Configure and run Self-test.`;
    let failure: Error = new TypeError("RAW_PROBE_TYPE_MARKER at probeAgent");
    const app = fixture("jira", SAMPLES["mass-v3"], async () => {
      throw failure;
    });
    const row = async () =>
      (await app.run()).optional.find(({ name }) => name === "Rovo/MCP handlers")!;
    const typed = await row();
    assert.equal(typed.ok, false);
    assert.equal(typed.checked, true);
    assert.ok(typed.message.includes(`did not answer: ${sentence("TypeError")} Panel and Lab remain available.`));
    assert.doesNotMatch(typed.message, /RAW_PROBE_TYPE_MARKER|at probeAgent|Cannot read/);

    failure = new ForgeSQLAPIError(
      { status: 400, statusText: "Bad Request" },
      { code: "SQL_EXECUTION_ERROR", message: "RAW_PROBE_SQL_MARKER" },
    );
    const sql = await row();
    assert.equal(sql.ok, false);
    assert.ok(sql.message.includes(`did not answer: ${sentence("ForgeSQLAPIError")} Panel and Lab remain available.`));
    assert.doesNotMatch(sql.message, /RAW_PROBE_SQL_MARKER|SQL_EXECUTION_ERROR/);

    failure = appError(APP_ERROR_CODE, "The handler returned no look-back evidence.");
    const deliberate = await row();
    assert.match(deliberate.message, /did not answer: The handler returned no look-back evidence\. Panel and Lab remain available\./);

    failure = new Error("RAW_PROBE_FETCH_MARKER password=hunter2");
    const transport = await row();
    assert.equal(transport.ok, false);
    assert.ok(
      transport.message.includes(
        "did not answer: Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test. Panel and Lab remain available.",
      ),
    );
    assert.doesNotMatch(transport.message, /RAW_PROBE_FETCH_MARKER|hunter2/);
  });
  test("inspecting the installed validator alone cannot establish workflow protection", async () => {
    const app = fixture();
    app.installGate();
    const result = await app.run();
    assert.equal(result.ok, true);
    assert.equal(result.optional[0].ok, false);
    assert.match(result.optional[0].message, /workflow protection.*unverified/i);
    assert.equal(result.optional[1].ok, false);
    assert.equal(result.optional[2].ok, false);
  });
  test("Self-test asks to run guided setup again when release status ids are not stored", async () => {
    const app = fixture();
    app.installGate();
    const result = await app.run();
    assert.equal(result.ok, true);
    const row = result.optional.find(({ name }) => name === "Workflow protection");
    assert.ok(row);
    assert.equal(row.checked, true);
    assert.equal(row.ok, false);
    assert.equal(
      row.message,
      "Workflow protection is unverified. Run guided setup (install) again to record the release status ids.",
    );
  });
  for (const [coverage, transition, verified] of [
    ["current-workflow", "31", true],
    ["previous-workflow", "31", false],
    ["current-workflow", "99", false],
  ] as const)
    test(`Self-test matches recorded refusal ${coverage}/${transition} to current coverage`, async () => {
      const app = fixture();
      app.installGate();
      app.recordRefusal(coverage, transition);
      const result = await app.run();
      assert.equal(result.ok, true);
      assert.equal(result.optional[0].ok, verified);
      assert.match(
        result.optional[0].message,
        verified ? /verified in Jira.*refused "Release" \(Jira transition ID 31\).*stayed "Held".*coverage inspected separately on all 2/i : /workflow protection is unverified/i,
      );
    });
  for (const covered of [true, false]) {
    test(`Self-test ${covered ? "verifies all configured release statuses" : "stays unverified when an additional release status is unreached"}`, async () => {
      const settings = { ...configured, releaseStatus: "Done", additionalReleaseStatuses: ["Shipped"] };
      const runtime = { appAri: { appId: "app-a" }, environmentAri: { environmentId: "env-a" } } as Parameters<typeof workflowInput>[1];
      const validators = [{
        ruleKey: "forge:expression-validator",
        parameters: { key: "ari:cloud:ecosystem::extension/app-a/env-a/static/asfound-release-gate" },
      }];
      const statuses = [
        { id: "9", statusReference: "done", name: "Done" },
        { id: "10", statusReference: "shipped", name: "Shipped" },
      ];
      const transitions = [
        { id: "31", toStatusReference: "done", validators },
      ];
      if (covered) transitions.push({ id: "32", toStatusReference: "shipped", validators });
      const workflows = new WorkflowSetup(async (path, { method }) => {
        assert.equal(path, "/rest/api/3/workflows");
        assert.equal(method, "POST");
        return {
          status: 200, ok: true,
          text: async () => JSON.stringify({
            statuses,
            workflows: [{
              id: "workflow-a",
              version: { id: "version-a", versionNumber: 1 },
              statuses: statuses.map(({ statusReference }) => ({ statusReference })),
              transitions,
            }],
          }),
        };
      });
      const inspect = (saved: SiteSettings) => workflows.inspect(workflowInput(saved, runtime));
      const app = fixture("jira", SAMPLES["mass-v2"], undefined, inspect);
      app.setSettings(settings);
      // The incomplete workflow previously had a valid refusal for Done alone.
      const original = await inspect(covered ? settings : { ...settings, additionalReleaseStatuses: [] });
      assert.ok(original.coverage);
      app.recordRefusal(original.coverage.id);

      const result = await app.run();
      assert.equal(result.ok, true);
      const row = result.optional.find(({ name }) => name === "Workflow protection");
      assert.ok(row);
      assert.equal(row.checked, true);
      assert.equal(row.ok, covered);
      assert.match(row.message, covered
        ? /Workflow protection verified in Jira.*coverage inspected separately on all 2/
        : /Workflow protection is unverified.*No transition reaches the configured release status "Shipped"/);
    });
  }
  test("a validator diagnostic failure preserves core readiness and sanitizes its response", async () => {
    const app = fixture();
    app.failures.set("validator", new Error("sensitive integration response"));
    const result = await app.run();
    assert.equal(result.ok, true);
    assert.equal(result.optional[0].ok, false);
    assert.doesNotMatch(JSON.stringify(result), /sensitive integration response/);
  });
  test("checks app capabilities, real graph links, safe property target and isolated SQL", async () => {
    const app = fixture();
    const result = await app.run();
    assert.equal(result.ok, true);
    assert.match(
      find(result, "App permissions").message,
      /do not inspect OAuth grants/,
    );
    assert.deepEqual(
      app.calls.filter((call) => call.action === "property"),
      [{ action: "property", target: app.failure.issueId }],
    );
    assert(
      app.calls
        .filter((call) => call.site)
        .every((call) => call.site === "site-a"),
    );
    assert.equal(app.calls.at(-1)?.action, "unlock");
  });
  for (const mode of ["jira", "forge-storage"] as const)
    test(`R12 a thermal site passes and probes thermal's failed calibration (${mode})`, async () => {
      const app = fixture(mode, SAMPLES.thermal);
      const result = await app.run();
      assert.equal(result.ok, true);
      assert.equal(app.failure.record.data.id, "CAL-PRT-OCT-FAILED");
      assert.deepEqual(
        app.calls.filter((call) => call.action === "property"),
        [{ action: "property", target: app.failure.issueId }],
      );
    });
  test("Self-test recomputes the reference workbook and reports the matching rows", async () => {
    const app = fixture();
    const result = await app.run();
    const { matched, total } = referenceAgreement();
    assert.equal(result.reference.name, "Reference arithmetic");
    assert.equal(result.reference.ok, true);
    assert.match(result.reference.message, new RegExp(`^${total} of ${total} reference rows match`));
    assert.equal(matched, total);
    assert.equal(result.ok, true);
    app.agree(() => ({ matched: 70, total: 71, mismatches: ["GP-BAL01-14"] }));
    const failed = await app.run();
    assert.equal(failed.reference.ok, false);
    assert.match(failed.reference.message, /^70 of 71 reference rows match/);
    assert.match(failed.reference.message, /GP-BAL01-14/);
    assert.equal(failed.ok, false);
    app.agree(() => {
      throw new Error("private engine text");
    });
    const crashed = await app.run();
    assert.equal(crashed.reference.ok, false);
    assert.doesNotMatch(JSON.stringify(crashed), /private engine text/);
  });
  test("unconfigured installations get all five checks and settings remediation", async () => {
    const app = fixture();
    app.noSettings();
    const result = await app.run();
    assert.equal(find(result, "SQL storage").ok, true);
    for (const check of result.checks.filter(
      (entry) => entry.name !== "SQL storage",
    )) {
      assert.equal(check.ok, false);
      assert.match(check.message, /Save the software space settings/);
    }
    assert(!app.calls.some((call) => call.action === "property"));
  });
  for (const [action, message] of [
    ["sql", /SQL write, read or cleanup failed/],
    ["settings", /could not read the lab settings/],
    ["lock", /could not acquire the setup lock/],
    ["unlock", /lock could not be removed/],
  ] as const) {
    test(`SQL ${action} failure has its own diagnostic`, async () => {
      const app = fixture();
      app.failures.set(action, new Error("private SQL text"));
      const result = await app.run();
      assert.equal(find(result, "SQL storage").ok, false);
      assert.match(find(result, "SQL storage").message, message);
      assert.doesNotMatch(JSON.stringify(result), /private SQL text/);
    });
  }
  test("busy sample lease stops all Jira checks and never releases another owner's lock", async () => {
    const app = fixture();
    app.busy();
    const result = await app.run();
    assert.match(
      find(result, "Property write").message,
      /Another lab operation/,
    );
    assert.deepEqual(
      app.calls.map((call) => call.action),
      ["sql", "lock"],
    );
  });
  test("resetting sample stops diagnostic mutation", async () => {
    const app = fixture();
    app.resetting();
    assert.match(
      find(await app.run(), "Property write").message,
      /Finish Reset sample lab/,
    );
    assert(!app.calls.some((call) => call.action === "property"));
    assert.equal(app.calls.at(-1)?.action, "unlock");
  });
  for (const [permission, label] of [
    ["BROWSE_PROJECTS", "Browse spaces"],
    ["CREATE_ISSUES", "Create work items"],
    ["EDIT_ISSUES", "Edit work items"],
    ["LINK_ISSUES", "Link work items"],
  ]) {
    test(`missing ${permission} names the permission to fix`, async () => {
      const app = fixture();
      app.failures.set(permission, new Error("Permission required"));
      const check = find(await app.run(), "App permissions");
      assert.equal(check.ok, false);
      assert(check.message.includes(`Grant the app role ${label}`));
    });
  }
  for (const [permission, label, name] of [
    ["ADD_COMMENTS", "Add comments", "Summary comments"],
    ["TRANSITION_ISSUES", "Transition work items", "Workflow transitions"],
  ]) {
    test(`missing optional ${permission} keeps the investigation ready`, async () => {
      const app = fixture();
      app.failures.set(permission, new Error(`${label} permission is required.`));
      const result = await app.run();
      assert.equal(result.ok, true);
      assert.equal(result.sampleReady, true);
      const check = result.optional.find((entry) => entry.name === name);
      assert.ok(check);
      assert.equal(check.ok, false);
      assert.equal(check.checked, true);
      assert(check.message.includes(`Grant the app role ${label}`));
    });
  }
  test("an unavailable optional permission probe does not diagnose missing access", async () => {
    const app = fixture();
    app.failures.set("TRANSITION_ISSUES", new JiraError(429, "private upstream details"));
    const result = await app.run();
    assert.equal(result.ok, true);
    const workflow = result.optional.find((entry) => entry.name === "Workflow transitions");
    assert.partialDeepStrictEqual(workflow, { ok: false, checked: false });
    assert.doesNotMatch(workflow!.message, /Grant|private upstream details/);
  });
  for (const action of ["BROWSE_PROJECTS", "project", "linkTypes", "property"])
    for (const status of [401, 403]) {
      test(`${action} ${status} asks for installation upgrade and re-consent`, async () => {
        const app = fixture();
        app.failures.set(action, new JiraError(status, "do not display"));
        const result = await app.run();
        const name =
          action === "BROWSE_PROJECTS"
            ? "App permissions"
            : action === "project"
              ? "Software space"
              : action === "linkTypes"
                ? "Issue links"
                : "Property write";
        const check = find(result, name);
        assert.equal(check.ok, false);
        assert.match(check.message, new RegExp(`Jira returned ${status}`));
        assert.match(check.message, /upgrade.*re-consent/);
        assert.doesNotMatch(JSON.stringify(result), /do not display/);
      });
    }
  for (const change of ["service", "identity", "type", "subtask"]) {
    test(`invalid configured space ${change} gives a repair action`, async () => {
      const app = fixture();
      if (change === "service") app.project.projectTypeKey = "service_desk";
      if (change === "identity") app.project.id = "999";
      if (change === "type") app.project.issueTypes = [];
      if (change === "subtask") app.project.issueTypes[0].subtask = true;
      const check = find(await app.run(), "Software space");
      assert.equal(check.ok, false);
      assert.match(check.message, /Choose/);
      assert(!app.calls.some((call) => call.action === "property"));
    });
  }
  test("deleted configured link type names link-type repair", async () => {
    const app = fixture();
    app.noLinkType();
    assert.match(
      find(await app.run(), "Issue links").message,
      /existing work-item link type/,
    );
  });
  for (const change of ["missing", "pending", "unexpected"]) {
    test(`${change} sample mapping blocks graph and property writes`, async () => {
      const app = fixture();
      if (change === "missing") app.records.shift();
      if (change === "pending") app.records[0].ready = false;
      if (change === "unexpected") app.records[0].record.data.id = "unexpected";
      const result = await app.run();
      assert.equal(find(result, "Issue links").ok, false);
      assert.match(
        find(result, "Property write").message,
        /Finish Create sample lab/,
      );
      assert(!app.calls.some((call) => call.action === "property"));
    });
  }
  for (const change of [
    "project",
    "label",
    "record",
    "identity",
    "id",
    "mapping",
  ]) {
    test(`changed sample failure ${change} cannot be a diagnostic write target`, async () => {
      const app = fixture();
      const issue = app.issues.get(app.failure.issueId!)!;
      if (change === "project") issue.fields.project.id = "999";
      if (change === "label") issue.fields.labels = [];
      if (change === "record") issue.properties!.asfound = { version: 99 };
      if (change === "identity")
        issue.properties!.asfound = app.records[0].record;
      if (change === "id") issue.id = "999";
      if (change === "mapping") delete app.failure.issueId;
      const result = await app.run();
      assert.equal(find(result, "Property write").ok, false);
      assert(!app.calls.some((call) => call.action === "property"));
    });
  }
  for (const change of ["missing", "direction", "type"]) {
    test(`actual Jira graph with ${change} link fails`, async () => {
      const app = fixture();
      const issue = [...app.issues.values()].find(
        (item) => item.fields.issuelinks.length,
      )!;
      if (change === "missing") issue.fields.issuelinks = [];
      if (change === "direction")
        issue.fields.issuelinks[0] = {
          type: { id: "102" },
          inwardIssue: issue.fields.issuelinks[0].outwardIssue,
        };
      if (change === "type") issue.fields.issuelinks[0].type.id = "999";
      const check = find(await app.run(), "Issue links");
      assert.equal(check.ok, false);
      assert.match(check.message, /Repair the configured outward link/);
    });
  }
  test("fallback checks stored graph references without requiring unmirrored instruments", async () => {
    const app = fixture("forge-storage");
    const result = await app.run();
    assert.equal(result.ok, true);
    assert.match(
      find(result, "Issue links").message,
      /stored in SQL rather than mirrored/,
    );
    assert.equal(
      app.calls.filter((call) => call.action === "property").length,
      1,
    );
  });
  test("fallback rejects a broken stored instrument reference", async () => {
    const app = fixture("forge-storage");
    const lot = app.records.find((entry) => entry.record.kind === "lot")!;
    assert.equal(lot.record.kind, "lot");
    lot.record.data.instrumentIds = ["missing-instrument"];
    assert.equal(find(await app.run(), "Issue links").ok, false);
  });
  test("fallback requires each mirrored lot item", async () => {
    const app = fixture("forge-storage");
    delete app.records.find((entry) => entry.record.kind === "lot")!.issueId;
    const result = await app.run();
    assert.equal(find(result, "Issue links").ok, false);
    assert.match(find(result, "Issue links").message, /no Jira work item/);
  });
  test("property target is fetched again after renewing the sample lease", async () => {
    const app = fixture();
    await app.run();
    assert.equal(
      app.calls.filter(
        (call) =>
          call.action === "issue" && call.target === app.failure.issueId,
      ).length,
      2,
    );
    assert.deepEqual(
      app.calls.slice(-4).map((call) => call.action),
      ["lock", "issue", "property", "unlock"],
    );
  });
  test("expired sample lease prevents a property write", async () => {
    const app = fixture();
    app.expire();
    assert.match(
      find(await app.run(), "Property write").message,
      /lock expired/,
    );
    assert(!app.calls.some((call) => call.action === "property"));
  });
  for (const action of [
    "project",
    "linkTypes",
    "records",
    "issue",
    "property",
  ]) {
    test(`${action} transport failure gives actionable output without raw data`, async () => {
      const app = fixture();
      app.failures.set(action, new Error("sensitive response text"));
      const result = await app.run();
      assert.equal(result.ok, false);
      assert.doesNotMatch(JSON.stringify(result), /sensitive response text/);
      assert.equal(app.calls.at(-1)?.action, "unlock");
      assert(
        result.checks.some(
          (check) =>
            !check.ok && /Restore|repair|Restore|Grant/.test(check.message),
        ),
      );
    });
  }
});

describe("Jira diagnostic property round trip", () => {
  function transportFixture() {
    let value: unknown;
    let index = 0;
    const calls: { path: string; method: string; body?: unknown }[] = [];
    const failure = new Map<number, "http" | "mismatch">();
    const request: JiraTransport = async (path, options) => {
      const current = index++;
      const body: unknown = options.body ? JSON.parse(options.body) : undefined;
      calls.push({ path, method: options.method, ...(body ? { body } : {}) });
      if (options.method === "PUT") value = body;
      if (failure.get(current) === "http") throw new JiraError(403, "Denied");
      return {
        status: 200,
        ok: true,
        text: async () =>
          options.method === "GET"
            ? JSON.stringify({
                properties: {
                  "asfound-self-test":
                    failure.get(current) === "mismatch"
                      ? { invalid: true }
                      : value,
                },
              })
            : "",
      };
    };
    return {
      calls,
      failure,
      probe: () => new Jira(request).probeProperty("200", "random-challenge"),
      value: () => value,
    };
  }
  test("uses one diagnostic key, checks challenge and clears to data-free receipt", async () => {
    const app = transportFixture();
    await app.probe();
    assert.deepEqual(
      app.calls.map((call) => call.method),
      ["PUT", "GET", "PUT", "GET"],
    );
    assert(app.calls.every((call) => call.path.includes("asfound-self-test")));
    assert(
      app.calls
        .filter((call) => call.method === "GET")
        .every((call) => call.path.includes("?fields=project&properties=")),
    );
    assert.deepEqual(app.value(), { version: 1, probe: null });
  });
  for (const [phase, fail] of [
    [0, "http"],
    [1, "http"],
    [1, "mismatch"],
    [2, "http"],
    [3, "http"],
    [3, "mismatch"],
  ] as const) {
    test(`phase ${phase} ${fail} never returns success and attempts cleanup after write/read failure`, async () => {
      const app = transportFixture();
      app.failure.set(phase, fail);
      await assert.rejects(app.probe());
      assert(
        app.calls.some(
          (call) =>
            call.method === "PUT" &&
            JSON.stringify(call.body) ===
              JSON.stringify({ version: 1, probe: null }),
        ),
      );
      assert(
        app.calls.every((call) => call.path.includes("asfound-self-test")),
      );
    });
  }
});

describe("Forge SQL diagnostic round trip", () => {
  function sqlFixture() {
    const sqlite = new DatabaseSync(":memory:");
    sqlite.function("UNIX_TIMESTAMP", () => 1_800_000_000);
    const failure: { statement?: string; after?: boolean; leaveRow?: boolean; delay?: () => Promise<void> } =
      {};
    const calls: { statement: string; parameters: SqlValue[] }[] = [];
    const applied = new Set<string>();
    const adapter: SqlAdapter = {
      async migrate(migrations) {
        for (const migration of migrations) {
          const column =
            /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(
              migration.statement,
            );
          if (
            !column ||
            !sqlite
              .prepare(`PRAGMA table_info(${column[1]})`)
              .all()
              .some((row) => row.name === column[2])
          )
            sqlite.exec(
              migration.statement
                .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
                .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"),
            );
          applied.add(migration.name);
        }
        return 0;
      },
      async execute(statement, parameters) {
        await failure.delay?.();
        calls.push({ statement, parameters });
        if (statement === "SELECT name FROM __migrations")
          return { rows: [...applied].map((name) => ({ name })) };
        if (!/^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i.test(statement))
          throw new Error(
            "DML endpoint accepts only SELECT, INSERT, UPDATE and DELETE",
          );
        if (
          statement.includes("FROM asfound_schema") &&
          !sqlite
            .prepare(
              "SELECT name FROM sqlite_master WHERE name = 'asfound_schema'",
            )
            .get()
        )
          return { rows: [] };
        const shouldFail =
          failure.statement && statement.includes(failure.statement);
        if (shouldFail && !failure.after) {
          delete failure.statement;
          throw new Error("SQL denied");
        }
        if (failure.leaveRow && statement.startsWith("DELETE"))
          return { rows: [] };
        const translated = statement.replace(
          "INSERT IGNORE INTO",
          "INSERT OR IGNORE INTO",
        ).replace(/ON DUPLICATE KEY UPDATE (\w+) = VALUES\(\1\)/g, "ON CONFLICT DO UPDATE SET $1 = excluded.$1");
        const rows = sqlite.prepare(translated).all(...parameters);
        if (shouldFail) {
          delete failure.statement;
          throw new Error("SQL acknowledgement lost");
        }
        return { rows };
      },
    };
    return { sqlite, calls, failure, db: new Database(adapter) };
  }
  for (const workflowPath of [
    "/rest/api/3/workflows",
    "/rest/api/3/workflow/workflow-a/projectUsages",
    "/rest/api/3/workflows/capabilities",
  ])
    for (const status of [401, 403])
      test(`preflight HTTP ${status} on ${workflowPath} prevents sample creation without SQL or Jira writes`, async (t) => {
        const { sqlite, db, calls } = sqlFixture();
        t.after(() => sqlite.close());
        const site = "site-a";
        await db.ensureSchema();
        await db.saveSettings(site, configured);
        const sqlStart = calls.length;
        const jiraWrites: string[] = [];
        const deniedReads: string[] = [];
        const transport: JiraTransport = async (path, { method }) => {
          const { pathname, searchParams } = new URL(path, "http://localhost");
          if (method !== "GET" && !(method === "POST" && pathname === "/rest/api/3/workflows"))
            jiraWrites.push(`${method} ${path}`);
          if (pathname === workflowPath) {
            deniedReads.push(method);
            return { status, ok: false, text: async () => "Private Jira error" };
          }
          let value: unknown;
          if (pathname.endsWith("/mypermissions")) {
            const permission = searchParams.get("permissions")!;
            value = { permissions: { [permission]: { havePermission: true } } };
          } else if (pathname === "/rest/api/3/workflows") {
            value = {
              statuses: [{ id: "9", name: "Released", statusReference: "released" }],
              workflows: [{
                id: "workflow-a", name: "Workshop", isEditable: true,
                version: { id: "version-a", versionNumber: 1 },
                statuses: [{ statusReference: "released" }],
                transitions: [{ id: "31", type: "GLOBAL", toStatusReference: "released" }],
              }],
            };
          } else if (pathname.endsWith("/projectUsages")) {
            value = { workflowId: "workflow-a", projects: { values: [{ id: configured.projectId }] } };
          } else {
            assert.fail(`Unexpected Jira request: ${method} ${path}`);
          }
          return { status: 200, ok: true, text: async () => JSON.stringify(value) };
        };
        const jira = new Jira(transport);
        const workflow = new WorkflowSetup(transport);
        const runtime = { appAri: { appId: "app-a" }, environmentAri: { environmentId: "env-a" } } as Parameters<typeof workflowInput>[1];
        const resolver = createAdminResolver({
          db, jira, user: jira, service: new LabService(db, jira),
          appContext: () => ({}), recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
          prepareStorage: async () => assert.fail("Unexpected storage preparation"),
          preflightWorkflow: (settings) => workflow.preflight(workflowInput(settings, runtime)),
          installGate: async () => assert.fail("Unexpected gate installation"),
          selfTest: async () => assert.fail("Unexpected setup test"),
        });
        const result = await resolver({
          call: { functionKey: "createSample", payload: { sample: "mass-v3", projectId: configured.projectId } },
          context: { cloudId: site },
        });
        assert.deepEqual(deniedReads, [workflowPath === "/rest/api/3/workflows" ? "POST" : "GET"]);
        assert.deepEqual(calls.slice(sqlStart).filter(({ statement }) => !statement.startsWith("SELECT")), []);
        assert.deepEqual(jiraWrites, []);
        assert.deepEqual(await db.listRecords(site), []);
        assert.equal(await db.getSampleOperation(site, true), undefined);
        const subject = workflowPath === "/rest/api/3/workflows" ? "the configured workflow" : 'workflow "Workshop"';
        assert.deepEqual(result, {
          ok: false,
          error: `Jira denied access to ${subject} (release destinations: "Released") (HTTP ${status}). Update the app's installation consent to grant workflow and project read permissions, then retry.`,
        });
      });

  test("admin creation pauses with populated evidence before placing the fictional hold", async (t) => {
    const { sqlite, db, calls } = sqlFixture();
    t.after(() => sqlite.close());
    const site = "site-a";
    const app = fixture("jira", SAMPLES["mass-v3"]);
    await db.ensureSchema();
    await db.saveSettings(site, { ...configured, policy: "step" });
    const insert = sqlite.prepare(`INSERT INTO asfound_records
      (site_id, record_kind, record_id, record_json, issue_id, issue_key, ready)
      VALUES (?, ?, ?, ?, ?, ?, TRUE)`);
    for (const { record, issueId, issueKey } of app.records)
      insert.run(site, record.kind, record.data.id, JSON.stringify(record), issueId!, issueKey!);

    let optionalWriteAttempted = false;
    let jiraWrites = 0;
    const jira = new Jira(async (path, { method }) => {
      const { pathname, searchParams } = new URL(path, "http://localhost");
      if (method !== "GET") jiraWrites++;
      if (method === "PUT" && pathname.endsWith("/properties/asfound-containment")) {
        optionalWriteAttempted = true;
        return { status: 403, ok: false, text: async () => "Forbidden" };
      }
      assert.equal(method, "GET", `Unexpected mutation ${path}`);
      let value: unknown;
      if (pathname.endsWith("/mypermissions")) {
        const permission = searchParams.get("permissions")!;
        assert.match(permission, /^(ADMINISTER|BROWSE_PROJECTS)$/);
        value = { permissions: { [permission]: { havePermission: true } } };
      } else {
        value = app.issues.get(pathname.split("/").at(-1)!);
        assert.ok(value, `Unexpected request ${path}`);
      }
      return { status: 200, ok: true, text: async () => JSON.stringify(value) };
    });
    t.mock.method(jira, "seedEvents", async () => undefined);
    t.mock.method(jira, "projects", async () => [app.project]);
    t.mock.method(jira, "linkTypes", async () => [{ id: "102", name: "Relates" }]);
    const service = new LabService(db, jira);
    let compatible = false;
    const message = 'Workflow "Workshop" is read-only for this installation. Associate an editable copy with this space.';
    const resolver = createAdminResolver({
      db, jira, user: jira, service,
      appContext: () => ({}), recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
      prepareStorage: async () => assert.fail("Unexpected storage preparation"),
      preflightWorkflow: async (settings: SiteSettings) => {
        assert.equal(settings.projectId, "100");
        return { compatible, message };
      },
      installGate: async () => assert.fail("Unexpected gate installation"),
      selfTest: async () => assert.fail("Unexpected setup test"),
    });
    function invoke(functionKey: string, payload: object = {}) {
      return resolver({ call: { functionKey, payload }, context: { cloudId: site } });
    }
    const start = {
      sample: "mass-v3", projectId: configured.projectId, pauseAfterEvidence: true,
    };
    const before = calls.length;
    assert.deepEqual(await invoke("createSample", start), { ok: false, error: message });
    assert.equal(calls.slice(before).filter(({ statement }) => !statement.startsWith("SELECT")).length, 0);
    assert.equal(jiraWrites, 0);
    compatible = true;
    const progress = await invoke("createSample", start);
    assert.partialDeepStrictEqual(progress, { ok: true, value: { done: true } });
    assert.equal(await db.isSampleCreating(site), false);
    const generation = await db.getSampleOperation(site, true);
    assert.ok(generation);
    const fixtureLot = app.records.find(({ record }) => record.data.id === "GP-26Q4")!;
    assert.equal(await db.getContainment(site, fixtureLot.issueId!), undefined);
    assert.equal(optionalWriteAttempted, false);
    assert.partialDeepStrictEqual(await invoke("bootstrap"), {
      ok: true, value: { sample: { ready: true, optionalSetup: true, generation } },
    });
    const snapshot = await service.snapshot(site);
    assert.equal(snapshot.lab.measurements.length, 71);
    assert.partialDeepStrictEqual(await service.panel(site, app.failure.issueId!), {
      report: { counts: { "still conforms": 49, "now fails": 8, indeterminate: 8 } },
    });
    const view = await new ContainmentService(db, jira, service).snapshot(
      site, app.failure.issueId!, "judge", snapshot.revision,
    );
    assert.partialDeepStrictEqual(view.holds.find(({ lotId }) => lotId === "GP-26Q4"), {
      held: false, gate: "no-hold", maySign: false,
    });
    const optional = { operation: generation, optionalSetup: true };
    compatible = false;
    const beforeResume = calls.length;
    assert.deepEqual(await invoke("createSample", optional), { ok: false, error: message });
    assert.equal(calls.slice(beforeResume).filter(({ statement }) => !statement.startsWith("SELECT")).length, 0);
    assert.equal(jiraWrites, 0);
    compatible = true;
    assert.partialDeepStrictEqual(await invoke("createSample", optional), {
      ok: true, value: { done: false, operation: generation },
    });
    assert.equal(optionalWriteAttempted, false);
    assert.partialDeepStrictEqual(await invoke("createSample", optional), { ok: false });
    assert.equal(optionalWriteAttempted, true);
    assert.equal(await db.isSampleCreating(site), false);
    assert.partialDeepStrictEqual(await invoke("bootstrap"), {
      ok: true, value: { sample: { ready: true, optionalSetup: true, generation } },
    });
  });

  test("the mass-v3 self-test resolver fits one invocation with slow Jira and SQL", async (t) => {
    const { sqlite, db, failure } = sqlFixture();
    t.after(() => sqlite.close());
    const site = "site-a";
    const app = fixture("jira", SAMPLES["mass-v3"]);
    await db.ensureSchema();
    sqlite.prepare("INSERT INTO asfound_settings (site_id, settings_json) VALUES (?, ?)")
      .run(site, JSON.stringify({ ...configured, releaseStatusIds: ["9"] }));
    const insert = sqlite.prepare(`INSERT INTO asfound_records
      (site_id, record_kind, record_id, record_json, issue_id, issue_key, ready)
      VALUES (?, ?, ?, ?, ?, ?, TRUE)`);
    for (const { record, issueId, issueKey } of app.records)
      insert.run(site, record.kind, record.data.id, JSON.stringify(record), issueId!, issueKey!);

    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    failure.delay = () => delay(250);
    const calls: string[] = [];
    const userCalls: string[] = [];
    let active = 0;
    let peak = 0;
    let property: unknown;
    let browse = true;
    let hiddenIssue: string | undefined;
    const jira = new Jira(async (path, { method, body }) => {
      calls.push(`${method} ${path}`);
      peak = Math.max(peak, ++active);
      await delay(1000);
      active--;
      const { pathname, searchParams } = new URL(path, "http://localhost");
      let value: unknown;
      if (pathname.endsWith("/mypermissions")) {
        value = { permissions: { [searchParams.get("permissions")!]: { havePermission: true } } };
      } else if (pathname === "/rest/api/3/project/100") {
        value = app.project;
      } else if (pathname.endsWith("/issuetypes")) {
        value = { issueTypes: app.project.issueTypes, total: 1 };
      } else if (pathname.endsWith("/issueLinkType")) {
        value = { issueLinkTypes: [{ id: "102", name: "Relates" }] };
      } else if (pathname.endsWith("/properties/asfound-self-test")) {
        assert.equal(pathname, `/rest/api/3/issue/${app.failure.issueId}/properties/asfound-self-test`);
        property = JSON.parse(body!);
      } else if (searchParams.get("properties") === "asfound-self-test") {
        value = { properties: { "asfound-self-test": property } };
      } else {
        value = app.issues.get(pathname.split("/").at(-1)!);
        assert.ok(value, `Unexpected request ${path}`);
      }
      return { status: 200, ok: true, text: async () => value === undefined ? "" : JSON.stringify(value) };
    });
    const user = new Jira(async (path, { method }) => {
      userCalls.push(`${method} ${path}`);
      assert.equal(method, "GET");
      await delay(1000);
      const { pathname, searchParams } = new URL(path, "http://localhost");
      if (pathname.endsWith("/mypermissions")) {
        const permission = searchParams.get("permissions")!;
        assert.ok(permission === "ADMINISTER" || permission === "BROWSE_PROJECTS");
        if (permission === "BROWSE_PROJECTS")
          assert.equal(searchParams.get("projectId"), "100");
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              permissions: { [permission]: { havePermission: permission === "ADMINISTER" || browse } },
            }),
        };
      }
      assert.match(pathname, /^\/rest\/api\/3\/issue\/\d+$/);
      const issueId = pathname.split("/").at(-1)!;
      if (issueId === hiddenIssue)
        return {
          status: 403,
          ok: false,
          text: async () => JSON.stringify({ errorMessages: [`Private issue ${issueId}`] }),
        };
      const issue = app.issues.get(issueId);
      assert.ok(issue);
      return { status: 200, ok: true, text: async () => JSON.stringify(issue) };
    });
    const lot = app.records.find(({ record }) => record.kind === "lot")!;
    const receipt = {
      coverageId: "current-workflow",
      releaseStatus: "Released",
      transitionId: "31",
      transition: "Release",
      status: "Held",
      checkedAt: "2026-12-15T00:00:00.000Z",
    };
    sqlite.prepare("INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)").run(
      site, lot.issueId!, JSON.stringify({ version: 1, lotId: lot.record.data.id, lotIssueId: lot.issueId, workflowProtection: { scope: "fixture", receipt } }),
    );
    let workflow: "covered" | "shared" | "hanging" = "covered";
    const setup = new SetupSelfTest(db, jira, async () => {
      await delay(1000);
      if (workflow === "hanging") return new Promise(() => {});
      if (workflow === "shared") {
        await delay(1000);
        return { installed: false, transitionCount: 2, message: "This workflow is shared. Copy and associate an editable workflow." };
      }
      return {
        installed: true, transitionCount: 2,
        coverage: { id: receipt.coverageId, transitions: [{ id: "31", statusId: "9" }, { id: "32", statusId: "9" }] },
        message: "Validator configured on all 2 release transitions.",
      };
    }, referenceAgreement, async (site, settings, records) => {
      assert.equal(settings.projectId, configured.projectId);
      assert.ok(records.some((entry) => entry.issueId === lot.issueId));
      return (await db.getContainment(site, lot.issueId!))?.workflowProtection?.receipt;
    });
    const resolver = createAdminResolver({
      db, jira, user, service: new LabService(db, jira),
      appContext: () => ({}), recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
      prepareStorage: async () => assert.fail("Unexpected storage preparation"),
      preflightWorkflow: async () => assert.fail("Self-test uses the protection inspection"),
      installGate: async () => assert.fail("Unexpected gate installation"),
      selfTest: (site, verifyMappings) => setup.run(site, verifyMappings),
    });
    async function runSelfTest() {
      const started = Date.now();
      let elapsed: number | undefined;
      const running = resolver({ call: { functionKey: "selfTest", payload: {} }, context: { cloudId: site } })
        .then((result) => { elapsed = Date.now() - started; return result; });
      for (let tick = 0; tick < 180 && elapsed === undefined; tick++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        t.mock.timers.tick(250);
      }
      assert.ok(elapsed !== undefined && elapsed < 25_000, `Resolver took ${elapsed} simulated ms`);
      return { response: await running, elapsed };
    }
    const { response, elapsed } = await runSelfTest() as {
      response: { ok: boolean; value: Awaited<ReturnType<SetupSelfTest["run"]>> };
      elapsed: number;
    };
    assert.equal(response.ok, true);
    assert.equal(response.value.ok, true);
    assert.equal(response.value.optional[0].ok, true);
    assert.match(response.value.optional[0].message, /verified in Jira.*stayed "Held"/i);
    assert.equal(peak, 4);
    assert.deepEqual(
      new Set(userCalls.filter((call) => call.startsWith("GET /rest/api/3/issue/"))
        .map((call) => call.split("?")[0].split("/").at(-1))),
      new Set(app.issues.keys()),
    );
    const ownership = `GET /rest/api/3/issue/${app.failure.issueId}?fields=project,status,labels`;
    assert.equal(calls.filter((call) => call.startsWith(ownership)).length, 2);
    const firstWrite = calls.findIndex((call) => call.startsWith("PUT "));
    assert.ok(calls[firstWrite - 1]?.startsWith(ownership));
    assert.deepEqual(property, { version: 1, probe: null });
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM asfound_leases").get()?.count, 0);
    t.diagnostic(`Self-test took ${elapsed} simulated ms across ${calls.length} app and ${userCalls.length} user Jira requests`);
    const checkedGate = async () => (await runSelfTest()).response as typeof response;
    sqlite.prepare("DELETE FROM asfound_containment WHERE site_id = ?").run(site);
    const absent = (await checkedGate()).value.optional[0];
    assert.equal(absent.ok, false);
    assert.notEqual(absent.checked, false);
    assert.match(absent.message, /unverified.*Validator configured/i);
    workflow = "shared";
    const shared = (await checkedGate()).value.optional[0];
    assert.equal(shared.ok, false);
    assert.notEqual(shared.checked, false);
    assert.match(shared.message, /shared.*copy and associate/i);
    workflow = "hanging";
    const hanging = (await checkedGate()).value;
    assert.equal(hanging.ok, true);
    assert.equal(hanging.optional[0].checked, false);
    assert.match(hanging.optional[0].message, /could not be checked.*Self-test/i);
    const previousAppCalls = calls.length;
    const refusal = { ok: false, error: "The requested evidence is unavailable." };
    browse = false;
    assert.deepEqual((await runSelfTest()).response, refusal);
    browse = true;
    hiddenIssue = app.records[0].issueId;
    assert.ok(hiddenIssue && hiddenIssue !== app.failure.issueId);
    assert.deepEqual((await runSelfTest()).response, refusal);
    assert.equal(calls.length, previousAppCalls);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM asfound_leases").get()?.count, 0);
  });

  test("writes and reads an isolated expiring row then verifies deletion without touching other data", async () => {
    const app = sqlFixture();
    try {
      await app.db.acquireLease("other-site", "sample", "other-owner");
      await app.db.probeStorage("site-a");
      const rows = app.sqlite.prepare("SELECT * FROM asfound_leases").all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].site_id, "other-site");
      const diagnostic = app.calls.filter((call) =>
        call.parameters.some(
          (value) =>
            typeof value === "string" && value.startsWith("self-test:"),
        ),
      );
      assert.equal(diagnostic.length, 5);
      assert(diagnostic.every((call) => call.parameters.includes("site-a")));
    } finally {
      app.sqlite.close();
    }
  });
  for (const statement of [
    "INSERT IGNORE INTO asfound_leases",
    "UPDATE asfound_leases",
    "SELECT owner FROM asfound_leases",
  ])
    for (const after of [false, true]) {
      test(`${statement.split(" ")[0]} ${after ? "acknowledgement" : "request"} failure cleans diagnostic row`, async () => {
        const app = sqlFixture();
        try {
          await app.db.ensureSchema();
          app.failure.statement = statement;
          app.failure.after = after;
          await assert.rejects(app.db.probeStorage("site-a"));
          assert.deepEqual(
            app.sqlite.prepare("SELECT * FROM asfound_leases").all(),
            [],
          );
        } finally {
          app.sqlite.close();
        }
      });
    }
  test("unacknowledged cleanup fails the probe", async () => {
    const app = sqlFixture();
    try {
      await app.db.ensureSchema();
      app.failure.statement = "DELETE FROM asfound_leases";
      await assert.rejects(app.db.probeStorage("site-a"));
    } finally {
      app.sqlite.close();
    }
  });
  test("cleanup verification catches a retained diagnostic row", async () => {
    const app = sqlFixture();
    try {
      app.failure.leaveRow = true;
      await assert.rejects(
        app.db.probeStorage("site-a"),
        /cleanup could not be verified/,
      );
    } finally {
      app.sqlite.close();
    }
  });
});

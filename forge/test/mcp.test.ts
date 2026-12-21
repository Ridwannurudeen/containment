import assert from "node:assert/strict";
import api, { __getRuntime } from "@forge/api";
import { sql as forgeSql } from "@forge/sql";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  canonical,
  type LookBackReport,
  type Model,
} from "../../shared/engine.ts";
import { MASS_V3_JULY_ONSET, SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions, type AgentTool } from "../src/actions.ts";
import {
  evidenceLinkOf,
  FIXTURE_HOLDER,
  mirror,
  type ContainmentRecord,
} from "../src/containment.ts";
import { reportForCalibration } from "../src/core.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
} from "../src/database.ts";
import { Jira, PRIVATE_LOT_CUSTOMER, SAMPLE_LABEL, type JiraIssue } from "../src/jira.ts";
import { createAgentHandler, readOnlyJira } from "../src/mcp.ts";
import { onsetKey } from "../src/onset-key.ts";
import type { InstallationContext } from "../src/read-auth.ts";
import type { AcceptedCheck, SiteSettings } from "../src/records.ts";
import { LabService, sampleRecords } from "../src/service.ts";
import {
  agentCheckFitForUse,
  agentRunLookback,
  agentListSuspectResults,
  agentExplainVerdict,
} from "../src/index.ts";

const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;

const SITE = "fictional-site";
const CONTEXT = {
  installContext: `ari:cloud:jira::site/${SITE}`,
  principal: { accountId: "fictional-reader" },
};
const TOOLS: AgentTool[] = [
  "check_fit_for_use",
  "run_lookback",
  "list_suspect_results",
  "explain_verdict",
];
const ALL_TOOLS: string[] = [...TOOLS, "list_open_investigations"];
const MIGRATION_NAMES = [
  "asfound_001_settings", "asfound_002_records", "asfound_003_measurements",
  "asfound_004_checks", "asfound_005_runs", "asfound_006_results",
  "asfound_007_leases", "asfound_008_schema", "asfound_009_containment",
  "asfound_010_notebook_sync", "asfound_011_evidence_posts",
  "asfound_012_evidence_sources", "asfound_014_evidence_inputs",
  "asfound_015_run_posting_state", "asfound_016_evidence_confirmers",
  "asfound_017_release_guards", "asfound_018_sample_events",
  "asfound_019_sample_choice", "asfound_020_sample_creating",
  "asfound_021_sample_operation", "asfound_022_imported_cases",
  "asfound_023_privacy_accounts", "asfound_024_property_cleanup",
  "asfound_025_privacy_reset_targets", "asfound_026_privacy_progress",
  "asfound_027_lot_customer_conflicts", "asfound_028_case_review_bindings",
];

function fixture(
  policy: Model = "step",
  mode: SiteSettings["recordsMode"] = "jira",
  sample: keyof typeof SAMPLES = "mass-v2",
) {
  const definition = SAMPLES[sample];
  const settings: SiteSettings = {
    projectId: "100",
    issueTypeId: "101",
    linkTypeId: "102",
    policy,
    writeBack: "system",
    recordsMode: mode,
    releaseStatus: "Done",
  };
  const records: MappedRecord[] = sampleRecords(definition).map(
    (record, index) => ({
      record,
      ready: true,
      issueId: String(200 + index),
      issueKey: `LAB-${index + 1}`,
    }),
  );
  const failure = records.find(
    (entry) => entry.record.data.id === definition.failureId,
  )!;
  const items = new Map<string, JiraIssue>(
    records.map((entry) => [
      entry.issueId!,
      {
        id: entry.issueId!,
        key: entry.issueKey!,
        fields: {
          project: { id: settings.projectId },
          status: { name: "Open" },
          labels: [SAMPLE_LABEL],
          issuelinks: records
            .filter((row) => row.record.kind === "instrument")
            .map((row) => ({
              type: { id: settings.linkTypeId },
              outwardIssue: { id: row.issueId! },
            })),
        },
        properties: { asfound: structuredClone(entry.record) },
      },
    ]),
  );
  const lab = definition.lab();
  const measurements = lab.measurements;
  const checks: AcceptedCheck[] = lab.checks ?? [];
  const holds = new Map<string, ContainmentRecord>();
  const pendingErasure = new Set<string>();
  const sql: string[] = [];
  const requests: string[] = [];
  let coldSchema = false;
  let browse = true;
  let hidden: string | undefined;
  let resetting = false;
  let omittedMigration: string | undefined;
  let onSnapshot: (() => void) | undefined;
  const adapter: SqlAdapter = {
    async migrate() {
      assert.fail("Agent tool attempted SQL migration");
    },
    async execute(statement, parameters) {
      sql.push(statement);
      assert.match(statement, /^SELECT\b/);
      if (statement.includes("FROM asfound_schema"))
        return { rows: coldSchema ? [] : [{ version: parameters[0] }] };
      if (statement === "SELECT name FROM __migrations") {
        assert.deepEqual(parameters, []);
        return {
          rows: MIGRATION_NAMES
            .filter((name) => name !== omittedMigration)
            .map((name) => ({ name })),
        };
      }
      if (statement.includes("FROM asfound_case_review_bindings")) {
        assert.match(statement, /binding_key = \?/);
        return { rows: [{ binding_key: parameters[0] }] };
      }
      assert.equal(parameters[0], SITE);
      if (statement.includes("FROM asfound_imported_cases")) return { rows: [] };
      if (statement.includes("FROM asfound_lot_customer_conflicts")) return { rows: [] };
      if (statement.includes("FROM asfound_privacy_accounts")) {
        assert.match(statement, /WHERE site_id = \? AND action IS NOT NULL/);
        return { rows: [...pendingErasure].map((account_id) => ({ account_id })) };
      }
      if (statement.includes("settings_json"))
        return { rows: [{ settings_json: JSON.stringify(settings) }] };
      if (statement.includes("SELECT resetting"))
        return { rows: [{ resetting }] };
      if (statement.includes("FROM asfound_records"))
        return {
          rows: records.map((entry) => ({
            record_json: JSON.stringify(entry.record),
            issue_id: entry.issueId ?? null,
            issue_key: entry.issueKey ?? null,
            ready: entry.ready,
          })),
        };
      if (statement.includes("FROM asfound_measurements"))
        return {
          rows: measurements.map((row) => ({ row_json: JSON.stringify(row) })),
        };
      if (statement.includes("FROM asfound_checks"))
        return {
          rows: checks.map((row) => ({ row_json: JSON.stringify(row) })),
        };
      if (statement.includes("FROM asfound_containment")) {
        return {
          rows: parameters.slice(1).flatMap((parameter) => {
            const state = holds.get(String(parameter));
            return state
              ? [{ lot_issue_id: String(parameter), state_json: JSON.stringify(state) }]
              : [];
          }),
        };
      }
      assert.fail(`Unexpected SQL ${statement}`);
    },
  };
  const db = new Database(adapter).readOnly();
  const request = readOnlyJira(async (path, options) => {
    requests.push(path);
    assert.equal(options.method, "GET");
    const response = (status: number, value: unknown) => ({
      status,
      ok: status === 200,
      async text() {
        return JSON.stringify(value);
      },
    });
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      assert.equal(
        new URLSearchParams(path.split("?")[1]).get("permissions"),
        "BROWSE_PROJECTS",
      );
      return response(200, {
        permissions: { BROWSE_PROJECTS: { havePermission: browse } },
      });
    }
    const id = /^\/rest\/api\/3\/issue\/(\d+)\?/.exec(path)?.[1];
    assert(id, `Unexpected Jira request ${path}`);
    return response(
      id === hidden || !items.has(id) ? 404 : 200,
      items.get(id),
    );
  });
  const user = new Jira(request);
  const service = new LabService(db, user, definition);
  const actions = createAgentActions({
    db,
    user,
    service: {
      async readSnapshot(site, issues, readIssue) {
        onSnapshot?.();
        return service.readSnapshot(site, issues, readIssue);
      },
    },
    now: () => "2026-12-11T12:00:00.000Z",
  });
  let installation: InstallationContext = {};
  const invoke = (
    tool: AgentTool,
    input: unknown,
    context: unknown = CONTEXT,
  ) => createAgentHandler(tool, actions, () => installation)(input, context);
  return {
    settings,
    records,
    items,
    measurements,
    checks,
    failure,
    holds,
    pendingErasure,
    sql,
    requests,
    service,
    invoke,
    adapter,
    request,
    cold() {
      coldSchema = true;
    },
    denyBrowse() {
      browse = false;
    },
    hide(id: string) {
      hidden = id;
    },
    reset() {
      resetting = true;
    },
    omitMigration(name: string | undefined) {
      omittedMigration = name;
    },
    onSnapshot(callback: () => void) {
      onSnapshot = callback;
    },
    install(value: InstallationContext) {
      installation = value;
    },
  };
}

function success<T>(reply: {
  ok: boolean;
  value?: unknown;
  error?: string;
}): T {
  assert.equal(reply.ok, true, reply.error);
  return reply.value as T;
}

test("R11 all four action/MCP tools share a real SELECT-only, GET-only computation path", async () => {
  for (const policy of ["step", "linear", "bounded"] as const) {
    const app = fixture(policy);
    const before = canonical({
      records: app.records,
      items: [...app.items],
      measurements: app.measurements,
      checks: app.checks,
    });
    const input = { issueId: app.failure.issueId };
    const run = success<{
      saved: boolean;
      report: LookBackReport;
      revision: string;
    }>(await app.invoke("run_lookback", input));
    const snapshot = await app.service.readSnapshot(SITE);
    const calibration = snapshot.lab.calibrations.find(
      (row) => row.id === SAMPLE_FAILURE_ID,
    )!;
    assert.deepEqual(
      run.report,
      reportForCalibration(snapshot.lab, calibration, policy),
    );
    assert.equal(run.saved, false);
    assert.equal(run.revision, snapshot.revision);
    const suspects = success<{
      results: LookBackReport["results"];
      total: number;
    }>(await app.invoke("list_suspect_results", input));
    const expected = run.report.results.filter((row) =>
      ["now fails", "indeterminate", "not accepted at release"].includes(
        row.overall,
      ),
    );
    assert.deepEqual(suspects.results, expected);
    assert.equal(suspects.total, expected.length);
    const row = run.report.results[0];
    const explanation = success<{
      results: LookBackReport["results"];
      assumptions: string[];
    }>(
      await app.invoke("explain_verdict", {
        ...input,
        hash: run.report.hash,
        measurementId: row.measurementId,
      }),
    );
    assert.deepEqual(explanation.results, [row]);
    assert.deepEqual(explanation.assumptions, run.report.assumptions);
    const fitness = success<{ refused: boolean; reasons: string[] }>(
      await app.invoke("check_fit_for_use", { instrumentId: "BAL-01" }),
    );
    assert.equal(fitness.refused, true);
    assert(
      fitness.reasons.some(
        (reason) =>
          reason.includes("traceability") || reason.includes("failed"),
      ),
    );
    assert(app.sql.every((query) => /^SELECT\b/.test(query)));
    assert(
      !app.requests.some((path) => /comment|myself|transition/.test(path)),
    );
    assert.equal(
      canonical({
        records: app.records,
        items: [...app.items],
        measurements: app.measurements,
        checks: app.checks,
      }),
      before,
    );
  }
});

test("R11 rejects missing principals and non-Jira function contexts despite forged model context", async () => {
  for (const context of [
    undefined,
    {},
    { ...CONTEXT, principal: undefined },
    { ...CONTEXT, principal: { accountId: " " } },
    { accountId: "forged", installContext: CONTEXT.installContext },
    { ...CONTEXT, installContext: "ari:cloud:confluence::site/fictional-site" },
    { ...CONTEXT, installContext: undefined },
  ]) {
    const app = fixture();
    const result = await app.invoke(
      "run_lookback",
      {
        issueId: app.failure.issueId,
        context: {
          ...CONTEXT,
          cloudId: SITE,
          accountId: "forged",
          extension: { project: { id: app.settings.projectId } },
        },
      },
      context === undefined ? null : context,
    );
    assert.equal(result.ok, false);
    assert.equal(app.sql.length, 0);
    assert.equal(app.requests.length, 0);
  }
});

test("R11 view payload context provides no identity, target, project or site authority", async () => {
  const app = fixture();
  success(
    await app.invoke("run_lookback", {
      issueId: app.failure.issueId,
      context: {
        cloudId: "other-site",
        jira: { issueId: "99999", projectId: "99999" },
        accountId: "forged",
      },
    }),
  );
  for (const field of [
    "cloudId",
    "site",
    "projectId",
    "accountId",
    "principal",
    "extension",
    "error",
    "pinnedOnset",
    "check",
    "writeBack",
  ]) {
    const before = app.sql.length;
    const result = await app.invoke("run_lookback", {
      issueId: app.failure.issueId,
      [field]: "forged",
    });
    assert.equal(result.ok, false);
    assert.equal(app.sql.length, before);
  }
});

test("R11 rejects a cross-installation function context before reading SQL", async () => {
  const app = fixture();
  app.install({
    installation: {
      ari: {} as NonNullable<InstallationContext["installation"]>["ari"],
      contexts: [
        {
          cloudId: "another-site",
          toString: () => "ari:cloud:jira::site/another-site",
        },
      ],
    },
  });
  assert.equal(
    (await app.invoke("run_lookback", { issueId: app.failure.issueId })).ok,
    false,
  );
  assert.equal(app.sql.length, 0);
});

test("R11 a single installation never stands in for a missing or non-Jira function installation", async () => {
  for (const context of [
    { ...CONTEXT, installContext: undefined },
    { ...CONTEXT, installContext: "ari:cloud:confluence::site/fictional-site" },
  ]) {
    const app = fixture();
    app.install({
      installation: {
        ari: {} as NonNullable<InstallationContext["installation"]>["ari"],
        contexts: [
          {
            cloudId: SITE,
            toString: () => `ari:cloud:jira::site/${SITE}`,
          },
        ],
      },
    });
    success(await app.invoke("run_lookback", { issueId: app.failure.issueId }));
    const before = app.sql.length;
    assert.equal(
      (
        await app.invoke(
          "run_lookback",
          { issueId: app.failure.issueId },
          context,
        )
      ).ok,
      false,
    );
    assert.equal(app.sql.length, before);
  }
});

test("R11 denies Browse, hidden and moved items afresh on every operation", async () => {
  for (const tool of TOOLS) {
    for (const denial of ["browse", "hidden", "moved"] as const) {
      const app = fixture();
      const report = success<{ report: LookBackReport }>(
        await app.invoke("run_lookback", { issueId: app.failure.issueId }),
      ).report;
      const input =
        tool === "check_fit_for_use"
          ? { instrumentId: "BAL-01" }
          : {
              issueId: app.failure.issueId,
              ...(tool === "explain_verdict"
                ? {
                    hash: report.hash,
                    measurementId: report.results[0].measurementId,
                  }
                : {}),
            };
      success(await app.invoke(tool, input));
      if (denial === "browse") app.denyBrowse();
      if (denial === "hidden") app.hide(app.records[0].issueId!);
      if (denial === "moved")
        app.items.get(app.records[0].issueId!)!.fields.project.id = "99999";
      assert.equal(
        (await app.invoke(tool, input)).ok,
        false,
        `${tool} ${denial}`,
      );
    }
  }
});

test("each MCP and action invocation uses caller access and conceals inaccessible targets", async () => {
  const app = fixture();
  const assigned = { ...CONTEXT, principal: { accountId: "assigning-reader" } };
  const denied = { ...CONTEXT, principal: { accountId: "reader-without-browse" } };
  const { report } = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", { issueId: app.failure.issueId }),
  );
  const refusal = { ok: false, error: "The requested evidence is unavailable." };
  for (const tool of TOOLS) {
    const input = tool === "check_fit_for_use"
      ? { instrumentId: "BAL-01", at: "2026-08-15T00:00:00.000Z" }
      : { issueId: app.failure.issueId, ...(tool === "explain_verdict"
        ? { hash: report.hash, measurementId: report.results[0].measurementId }
        : {}) };
    assert.deepEqual(await app.invoke(tool, input, assigned), await app.invoke(tool, input));
    const blocked = fixture();
    blocked.denyBrowse();
    assert.deepEqual(await blocked.invoke(tool, input, denied), refusal);
    assert.equal(blocked.requests.length, 1);
    assert(!blocked.sql.some((query) => query.includes("FROM asfound_records")));
    blocked.requests.length = 0;
    if (tool !== "check_fit_for_use") {
      assert.deepEqual(await blocked.invoke(tool, { ...input, issueId: "9000000" }, denied), refusal);
      const restricted = fixture();
      restricted.hide(restricted.failure.issueId!);
      assert.deepEqual(await restricted.invoke(tool, input, assigned), refusal);
      assert.deepEqual(await app.invoke(tool, { ...input, issueId: "9000000" }, assigned), refusal);
    }
  }
});

function registerTestRuntime(context: TestContext, app: ReturnType<typeof fixture>) {
  const runtime = {
    aaid: "ordinary-reader",
    appContext: {
      appId: "fictional-app",
      environmentId: "fictional-environment",
      installationId: "fictional-installation",
      invocationId: "registered-tools",
    },
    lambdaContext: {},
  };
  const previous = Object.getOwnPropertyDescriptor(
    globalThis,
    "__forge_runtime__",
  );
  Object.defineProperty(globalThis, "__forge_runtime__", {
    configurable: true,
    value: runtime,
  });
  context.after(() => {
    if (previous)
      Object.defineProperty(globalThis, "__forge_runtime__", previous);
    else Reflect.deleteProperty(globalThis, "__forge_runtime__");
  });
  const principalBrowse = new Map([
    ["ordinary-reader", true],
    ["assigning-reader", true],
    ["unprivileged-reader", false],
  ]);
  const asUser = api.asUser.bind(api);
  context.mock.method(api, "asUser", () => ({
    ...asUser(),
    async requestJira(
      ...[route, options]: Parameters<
        ReturnType<typeof api.asUser>["requestJira"]
      >
    ) {
      assert.equal(options?.method, "GET");
      const principal = __getRuntime().aaid!;
      assert(principalBrowse.has(principal));
      if (
        route.value.startsWith("/rest/api/3/mypermissions?") &&
        !principalBrowse.get(principal)
      ) {
        app.requests.push(route.value);
        return new Response(
          JSON.stringify({
            permissions: { BROWSE_PROJECTS: { havePermission: false } },
          }),
        );
      }
      const reply = await app.request(route.value, {
        method: "GET",
        headers: options?.headers ?? {},
      });
      return new Response(await reply.text(), { status: reply.status });
    },
  }));
  context.mock.method(api, "asApp", () =>
    assert.fail("Registered tools attempted system-identity Jira access"),
  );
  const prepare = forgeSql.prepare.bind(forgeSql);
  context.mock.method(
    forgeSql,
    "prepare",
    (query: string, endpoint?: Parameters<typeof forgeSql.prepare>[1]) => {
      const statement = prepare(query, endpoint);
      context.mock.method(statement, "execute", async () => {
        const { rows } = await app.adapter.execute(query, statement.params);
        assert(Array.isArray(rows));
        return { rows };
      });
      return statement;
    },
  );
  return { runtime, principalBrowse };
}

test("registered MCP and action exports enforce runtime principal access and return their own tool result", async (context) => {
  const app = fixture();
  const { runtime, principalBrowse } = registerTestRuntime(context, app);
  const input = { issueId: app.failure.issueKey };
  const { report, continuationHash } = success<{
    report: LookBackReport;
    continuationHash: string;
  }>(
    await agentRunLookback(input, {
      ...CONTEXT,
      principal: { accountId: runtime.aaid },
    }),
  );
  const row = report.results[0];
  const expectedSuspects = report.results.filter((entry) =>
    ["now fails", "indeterminate", "not accepted at release"].includes(
      entry.overall,
    ),
  );
  for (const [handler, payload, expected] of [
    [
      agentCheckFitForUse,
      { instrumentId: "BAL-01", at: "2026-12-11T00:00:00.000Z" },
      { instrumentId: "BAL-01", refused: true },
    ],
    [agentRunLookback, input, { report, saved: false }],
    [
      agentListSuspectResults,
      { ...input, hash: continuationHash },
      {
        hash: report.hash,
        results: expectedSuspects,
        total: expectedSuspects.length,
      },
    ],
    [
      agentExplainVerdict,
      { ...input, hash: continuationHash, measurementId: row.measurementId },
      {
        hash: report.hash,
        results: [row],
        assumptions: report.assumptions,
      },
    ],
  ] as const) {
    let ordinary: unknown;
    for (const principal of principalBrowse.keys()) {
      runtime.aaid = principal;
      app.requests.length = 0;
      app.sql.length = 0;
      const reply = await handler(payload, {
        ...CONTEXT,
        principal: { accountId: principal },
      });
      if (principal === "unprivileged-reader") {
        assert.deepEqual(reply, {
          ok: false,
          error: "The requested evidence is unavailable.",
        });
        assert.equal(app.requests.length, 1);
        assert(!app.sql.some((query) => query.includes("FROM asfound_records")));
      } else {
        const value = success<Record<string, unknown>>(reply);
        for (const [key, expectedValue] of Object.entries(expected))
          assert.deepEqual(value[key], expectedValue, `${handler.name} ${key}`);
        if (principal === "ordinary-reader") ordinary = reply;
        else assert.deepEqual(reply, ordinary);
        assert.equal(app.requests.length, app.records.length + 1);
      }
    }
  }
});

test("R11 rechecks newly mapped snapshot issues and changed configured projects", async () => {
  for (const change of ["hidden", "moved", "project"] as const) {
    const app = fixture();
    app.onSnapshot(() => {
      if (change === "project") app.settings.projectId = "99999";
      else {
        const source = structuredClone(app.records[0]);
        source.issueId = "99999";
        app.records.push(source);
        const issue = structuredClone(app.items.get(app.records[0].issueId!)!);
        issue.id = "99999";
        if (change === "moved") issue.fields.project.id = "99999";
        app.items.set(issue.id, issue);
        if (change === "hidden") app.hide(issue.id);
      }
    });
    assert.equal(
      (await app.invoke("run_lookback", { issueId: app.failure.issueId })).ok,
      false,
    );
  }
});

test("R11 each tool reads every mapped Jira issue exactly once per call", async () => {
  for (const mode of ["jira", "forge-storage"] as const) {
    const app = fixture("step", mode);
    const report = success<{ report: LookBackReport }>(
      await app.invoke("run_lookback", { issueId: app.failure.issueId }),
    ).report;
    const ids = app.records.map((entry) => entry.issueId!).sort();
    for (const tool of TOOLS) {
      app.requests.length = 0;
      success(
        await app.invoke(
          tool,
          tool === "check_fit_for_use"
            ? { instrumentId: "BAL-01" }
            : {
                issueId: app.failure.issueId,
                ...(tool === "explain_verdict"
                  ? {
                      hash: report.hash,
                      measurementId: report.results[0].measurementId,
                    }
                  : {}),
              },
        ),
      );
      const issues = app.requests.flatMap(
        (path) => /^\/rest\/api\/3\/issue\/(\d+)\?/.exec(path)?.[1] ?? [],
      );
      assert.deepEqual(issues.sort(), ids, `${mode} ${tool}`);
      assert.equal(app.requests.length, ids.length + 1, `${mode} ${tool}`);
    }
  }
});

test("R11 cold-schema, reset and pending records refuse without migrations or lease writes", async () => {
  for (const condition of ["cold", "reset", "pending"] as const) {
    const app = fixture();
    if (condition === "cold") app.cold();
    if (condition === "reset") app.reset();
    if (condition === "pending") app.records[0].ready = false;
    assert.equal(
      (await app.invoke("run_lookback", { issueId: app.failure.issueId })).ok,
      false,
    );
    assert(app.sql.every((query) => /^SELECT\b/.test(query)));
  }
});

test("R11 rejects invalid, unmapped and nonfailed targets and strict input boundaries", async () => {
  const app = fixture();
  for (const input of [
    null,
    [],
    {},
    { issueId: "../200" },
    { issueId: "2".repeat(129) },
    { issueId: "99999" },
    { issueId: app.records[0].issueId },
  ])
    assert.equal((await app.invoke("run_lookback", input)).ok, false);
  for (const input of [
    { instrumentId: "missing" },
    { instrumentId: " " },
    { instrumentId: "a".repeat(201) },
    { instrumentId: "BAL-01", at: "2026-02-30T00:00:00Z" },
  ])
    assert.equal((await app.invoke("check_fit_for_use", input)).ok, false);
  const input = { issueId: app.failure.issueId };
  for (const extra of [
    { hash: "A".repeat(64) },
    { hash: "a".repeat(64) },
    { offset: "1" },
    { offset: "-1" },
    { offset: 0 },
    { offset: "01" },
    { offset: "10000000" },
  ])
    assert.equal(
      (await app.invoke("list_suspect_results", { ...input, ...extra })).ok,
      false,
    );
  const report = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", input),
  ).report;
  for (const extra of [
    {},
    { measurementId: "missing" },
    { lotId: "missing" },
    {
      measurementId: report.results[0].measurementId,
      lotId: report.results[0].lot,
    },
  ])
    assert.equal(
      (
        await app.invoke("explain_verdict", {
          ...input,
          hash: report.hash,
          ...extra,
        })
      ).ok,
      false,
    );
  const healthy = app.records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.result === "pass",
  )!;
  assert.equal(
    (await app.invoke("run_lookback", { issueId: healthy.issueId })).ok,
    false,
  );
});

test("R11 explanations and later pages refuse stale evidence", async () => {
  const app = fixture();
  const input = { issueId: app.failure.issueId };
  const report = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", input),
  ).report;
  const instrument = app.items.get(
    app.records.find((entry) => entry.record.kind === "instrument")!.issueId!,
  )!.properties!.asfound;
  assert(instrument && typeof instrument === "object");
  app.measurements[0].value += 1;
  for (const [tool, extra] of [
    ["list_suspect_results", { offset: "0" }],
    ["explain_verdict", { measurementId: report.results[0].measurementId }],
  ] as const)
    assert.match(
      (await app.invoke(tool, { ...input, hash: report.hash, ...extra }))
        .error!,
      /evidence changed/,
    );
});

test("R11 suspect pagination keeps every row and binds later pages to the evidence hash", async () => {
  const app = fixture();
  const input = { issueId: app.failure.issueId };
  const baseline = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", input),
  ).report;
  const flagged = baseline.results.find((row) => row.overall === "now fails")!;
  const original = app.measurements.find(
    (row) => row.id === flagged.measurementId,
  )!;
  for (let index = 0; index < 205; index++)
    app.measurements.push({ ...original, id: `EXTRA-${index}` });
  const current = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", input),
  ).report;
  const expected = current.results.filter((row) =>
    ["now fails", "indeterminate", "not accepted at release"].includes(
      row.overall,
    ),
  );
  const received: LookBackReport["results"] = [];
  let offset: string | null = "0";
  while (offset !== null) {
    const page: {
      hash: string;
      results: LookBackReport["results"];
      total: number;
      nextOffset: string | null;
    } = success(
      await app.invoke("list_suspect_results", {
        ...input,
        hash: current.hash,
        offset,
      }),
    );
    assert.equal(page.hash, current.hash);
    assert.equal(page.total, expected.length);
    assert(page.results.length <= 100);
    received.push(...page.results);
    offset = page.nextOffset;
  }
  assert.deepEqual(received, expected);
  assert.equal(
    new Set(received.map((row) => row.measurementId)).size,
    expected.length,
  );
  assert.equal(
    (
      await app.invoke("list_suspect_results", {
        ...input,
        hash: current.hash,
        offset: String(expected.length + 1),
      })
    ).ok,
    false,
  );
});

test("R11 tools also read the Forge-storage fallback without publishing mirrors", async () => {
  const app = fixture("linear", "forge-storage");
  const run = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", { issueId: app.failure.issueId }),
  );
  assert.equal(run.report.policy, "linear");
  const fit = success<{
    refused: boolean;
    missingExpiry: string[];
    limitation: string;
  }>(
    await app.invoke("check_fit_for_use", {
      instrumentId: "REF-B",
      at: "2026-08-01T00:00:00.000Z",
    }),
  );
  assert.equal(fit.refused, false);
  assert(fit.missingExpiry.includes("REF-B"));
  assert.match(fit.limitation, /does not establish/);
  assert(app.sql.every((query) => /^SELECT\b/.test(query)));
});

for (const failures of [true, false])
  test(`MCP fit check waits for guard-band repair with ${failures ? "later" : "no"} failures`, async () => {
    const app = fixture();
    const lot = app.records.find(({ record }) =>
      record.kind === "lot" && record.data.specifications.some(({ decisionRule }) => decisionRule.kind === "guarded"),
    )!;
    const record = structuredClone(lot.record);
    assert(record.kind === "lot");
    const spec = record.data.specifications.find(({ decisionRule }) => decisionRule.kind === "guarded")!;
    spec.decisionRule = { kind: "guarded", guardBand: spec.upper - spec.lower };
    app.items.get(lot.issueId!)!.properties!.asfound = record;
    if (!failures)
      for (const entry of app.records) {
        if (entry.record.kind !== "calibration") continue;
        entry.record.data.result = "pass";
        app.items.get(entry.issueId!)!.properties!.asfound = structuredClone(entry.record);
      }
    const result = await app.invoke("check_fit_for_use", {
      instrumentId: "BAL-01",
      at: "2026-10-15T00:00:00.000Z",
    });
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /guard band exceeds/);
    assert.equal(result.value, undefined);
  });

test("R11 fitness and its snapshot share one Jira read; a root that becomes Failed after it is refused on the next call", async () => {
  for (const kind of ["calibration", "instrument"] as const) {
    const app = fixture();
    const target = app.records.find(
      (entry) =>
        entry.record.kind === kind &&
        (entry.record.kind === "calibration"
          ? entry.record.data.instrumentId === "REF-B"
          : entry.record.data.id === "REF-B"),
    )!;
    app.onSnapshot(() => {
      app.items.get(target.issueId!)!.fields.status.name = "Failed";
    });
    const first = success<{ refused: boolean; reasons: string[] }>(
      await app.invoke("check_fit_for_use", { instrumentId: "REF-B" }),
    );
    assert(!first.reasons.some((reason) => /Jira status Failed/.test(reason)));
    const fit = success<{ refused: boolean; reasons: string[] }>(
      await app.invoke("check_fit_for_use", { instrumentId: "REF-B" }),
    );
    assert.equal(fit.refused, true);
    assert(fit.reasons.some((reason) => /Jira status Failed/.test(reason)));
  }
});

test("R11 accepted-check stability is read from stored evidence and cannot be injected", async () => {
  const app = fixture();
  app.checks[0].referenceId = "REF-B";
  app.checks[0].assessment = {
    calibrationId: SAMPLE_FAILURE_ID,
    checkStability: "since-calibration",
  };
  const actual = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", { issueId: app.failure.issueId }),
  ).report;
  const snapshot = await app.service.readSnapshot(SITE);
  assert.deepEqual(
    actual,
    reportForCalibration(
      snapshot.lab,
      snapshot.lab.calibrations.find((row) => row.id === SAMPLE_FAILURE_ID)!,
      "step",
    ),
  );
  assert(actual.assumptions.some((line) => /stability|stable/i.test(line)));
  assert.equal(
    (
      await app.invoke("run_lookback", {
        issueId: app.failure.issueId,
        checkStability: "since-calibration",
      })
    ).ok,
    false,
  );
});

test("R11 fit check handles current Jira-only failures, expiry and missing history without inventing validity", async () => {
  for (const condition of [
    "status",
    "expiry",
    "missing",
    "ambiguous",
  ] as const) {
    const app = fixture();
    const calibration = app.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === "CAL-BAL01-JUN",
    )!;
    assert.equal(calibration.record.kind, "calibration");
    if (condition === "status")
      app.items.get(calibration.issueId!)!.fields.status.name = "Failed";
    if (condition === "expiry" && calibration.record.kind === "calibration") {
      calibration.record.data.validUntil = "2026-07-01T00:00:00.000Z";
      app.items.get(calibration.issueId!)!.properties!.asfound =
        structuredClone(calibration.record);
    }
    if (condition === "missing") {
      const mapping = app.records.find(
        (entry) => entry.record.kind === "instrument",
      )!;
      assert.equal(
        (
          await app.invoke("check_fit_for_use", {
            instrumentId: mapping.record.data.id,
            at: "2000-01-01T00:00:00.000Z",
          })
        ).ok,
        true,
      );
      continue;
    }
    if (condition === "ambiguous") {
      const copy = structuredClone(calibration);
      copy.record.data.id = "SIMULTANEOUS";
      copy.issueId = "99999";
      app.records.push(copy);
      const item = structuredClone(app.items.get(calibration.issueId!)!);
      item.id = copy.issueId;
      item.properties!.asfound = copy.record;
      app.items.set(copy.issueId, item);
    }
    const value = success<{
      refused: boolean;
      reasons: string[];
      missingExpiry: string[];
    }>(
      await app.invoke("check_fit_for_use", {
        instrumentId: "BAL-01",
        at: "2026-08-15T00:00:00.000Z",
      }),
    );
    assert(value.refused);
    assert(
      value.reasons.some((reason) =>
        condition === "expiry"
          ? /lapsed/.test(reason)
          : condition === "ambiguous"
            ? /simultaneous/.test(reason)
            : /Jira status Failed/.test(reason),
      ),
    );
    if (condition !== "expiry") assert(value.missingExpiry.includes("BAL-01"));
  }
});

test("R11 lot explanation sees Jira-only hold markers and SQL approval never authorizes release", async () => {
  for (const condition of [
    "none",
    "label",
    "property",
    "sql-only",
    "unsigned",
    "stale",
    "unsigned-stale",
    "same-person",
    "mirror",
    "erasing",
    "unversioned",
    "version-1",
    "current",
  ] as const) {
    const app = fixture();
    const input = { issueId: app.failure.issueId };
    const run = success<{ report: LookBackReport; revision: string }>(
      await app.invoke("run_lookback", input),
    );
    const lot = app.records.find(
      (entry) =>
        entry.record.kind === "lot" &&
        entry.record.data.id === run.report.results[0].lot,
    )!;
    const item = app.items.get(lot.issueId!)!;
    const jiraHoldMarkerPresent = condition !== "none" && condition !== "sql-only";
    const sqlHoldRecorded = condition !== "none" && condition !== "label" && condition !== "property";
    if (jiraHoldMarkerPresent && condition !== "property")
      item.fields.labels.push("asfound-held");
    if (condition === "property" || condition === "mirror")
      item.properties!["asfound-containment"] = { held: true };
    if (sqlHoldRecorded) {
      const state: ContainmentRecord = {
        version: 1,
        lotId: lot.record.data.id,
        lotIssueId: lot.issueId!,
        hold: {
          calibrationIssueId: app.failure.issueId!,
          hash: run.report.hash,
          revision: run.revision,
          ...(condition === "unversioned" ? {} : {
            calculationSemanticsVersion: condition === "version-1"
              ? 1 : run.report.calculationSemanticsVersion,
          }),
          generation: "generation",
          by: "private-holder",
          ready: true,
          ...(condition === "unsigned" || condition === "unsigned-stale"
            ? {}
            : {
                signer:
                  condition === "same-person"
                    ? "private-holder"
                    : "private-approver",
              }),
        },
      };
      if (condition === "stale" || condition === "unsigned-stale")
        state.hold!.revision = "b".repeat(64);
      app.holds.set(lot.issueId!, state);
      if (condition === "erasing") app.pendingErasure.add("private-approver");
      if (jiraHoldMarkerPresent && condition !== "mirror")
        item.properties!["asfound-containment"] = mirror(
          state, evidenceLinkOf(app.failure.issueKey!),
        );
    }
    const explanation = success<{
      release: {
        held: boolean;
        sqlHoldRecorded: boolean;
        jiraHoldMarkerPresent: boolean;
        approvalState: string;
        requirement: string;
      };
      results: LookBackReport["results"];
    }>(
      await app.invoke("explain_verdict", {
        ...input,
        hash: run.report.hash,
        lotId: lot.record.data.id,
      }),
    );
    assert.equal(explanation.release.held, sqlHoldRecorded || jiraHoldMarkerPresent, condition);
    assert.equal(explanation.release.sqlHoldRecorded, sqlHoldRecorded, condition);
    assert.equal(explanation.release.jiraHoldMarkerPresent, jiraHoldMarkerPresent, condition);
    if (condition !== "none")
      assert.match(explanation.release.requirement, /second-person approval/);
    assert(!JSON.stringify(explanation).includes("private-"));
    assert(!("approved" in explanation.release));
    const [approvalState, requirement] = ({
      none: ["none", /no hold recorded/i],
      label: ["repair", /no authoritative SQL/],
      property: ["repair", /no authoritative SQL/],
      "sql-only": ["repair", /marker differs/],
      unsigned: ["awaiting", /approval is missing/],
      stale: ["expired", /stale evidence/],
      "unsigned-stale": ["stale-hold", /stale evidence/],
      "same-person": ["repair", /approval is missing/],
      mirror: ["repair", /marker differs/],
      erasing: ["repair", /approval is missing/],
      unversioned: ["expired", /calculation semantics changed from version 1 to version 2/i],
      "version-1": ["expired", /calculation semantics changed from version 1 to version 2/i],
      current: ["current", /workflow gate must still check/],
    } as const)[condition];
    assert.equal(explanation.release.approvalState, approvalState, condition);
    assert.match(explanation.release.requirement, requirement, condition);
  }
});

test("w2-r refuses lot approval when Jira shipment changes on the second read", async (context) => {
  const app = fixture("step", "jira", "mass-v3");
  const { runtime } = registerTestRuntime(context, app);
  const caller = { ...CONTEXT, principal: { accountId: runtime.aaid } };
  const input = { issueId: app.failure.issueKey };
  const lotId = "GP-26Q4";
  const lot = app.records.find((row) => row.record.data.id === lotId)!;
  const item = app.items.get(lot.issueId!)!;
  const record = structuredClone(lot.record);
  assert.equal(record.kind, "lot");
  record.data.customer = PRIVATE_LOT_CUSTOMER;
  item.properties!.asfound = record;
  const run = async () => success<{
    report: LookBackReport; revision: string; continuationHash: string;
  }>(await agentRunLookback(input, caller));
  const baseline = await run();
  const state: ContainmentRecord = {
    version: 1,
    lotId,
    lotIssueId: item.id,
    hold: {
      calibrationIssueId: app.failure.issueId!,
      hash: baseline.report.hash,
      revision: baseline.revision,
      calculationSemanticsVersion: baseline.report.calculationSemanticsVersion,
      generation: "original",
      by: "private-holder",
      signer: "private-signer",
      ready: true,
    },
  };
  app.holds.set(item.id, state);
  item.fields.labels.push("asfound-held");
  item.properties!["asfound-containment"] = mirror(
    state, evidenceLinkOf(app.failure.issueKey!),
  );
  const explain = (hash: string) => agentExplainVerdict({ ...input, hash, lotId }, caller);
  assert.equal(success<{ release: { approvalState: string } }>(
    await explain(baseline.continuationHash),
  ).release.approvalState, "current");

  assert.equal(record.data.shipped, false);
  let lotReads = 0;
  const request = app.request;
  context.mock.method(app, "request", (path: string, options: Parameters<typeof request>[1]) => {
    if (path.startsWith(`/rest/api/3/issue/${item.id}?`) && ++lotReads === 2) {
      record.data.shipped = true;
      item.properties!.asfound = record;
    }
    return request(path, options);
  });
  const raced = await explain(baseline.continuationHash);
  assert.equal(lotReads, 2);
  assert.deepEqual(raced, {
    ok: false,
    error: "The evidence changed. Run run_lookback again before continuing.",
  });
  const refreshed = await run();
  assert.notEqual(refreshed.revision, baseline.revision);
  assert.equal(success<{ release: { approvalState: string } }>(
    await explain(refreshed.continuationHash),
  ).release.approvalState, "expired");
});

test("w2-r a Jira key follows amended evidence and renewed approval independently", async (context) => {
  const app = fixture("step", "jira", "mass-v3");
  const { runtime } = registerTestRuntime(context, app);
  const caller = { ...CONTEXT, principal: { accountId: runtime.aaid } };
  const calibration = app.items.get(app.failure.issueId!)!;
  const issueKey = "LIVE-27";
  calibration.key = issueKey;
  const input = { issueId: issueKey.toLowerCase() };
  const lotId = "GP-26Q4";
  const lot = app.records.find((row) => row.record.data.id === lotId)!;
  const item = app.items.get(lot.issueId!)!;
  item.fields.labels.push("asfound-held");
  const run = async () => success<{
    issueKey: string;
    revision: string;
    continuationHash: string;
    report: LookBackReport;
    comparisonBasis?: string;
    changedReadings: {
      measurementId: string; lot: string; before: number; after: number; unit: string;
    }[];
  }>(await agentRunLookback(input, caller));
  const explain = async (evidence: Awaited<ReturnType<typeof run>>) => success<{
    issueKey: string;
    revision: string;
    comparisonBasis?: string;
    changedReadings: Awaited<ReturnType<typeof run>>["changedReadings"];
    release: { approvalState: string; issueKey: string; fictionalHolder: boolean };
  }>(await agentExplainVerdict({
    ...input, hash: evidence.continuationHash, lotId,
  }, caller));
  const approve = (evidence: Awaited<ReturnType<typeof run>>, generation: string) => {
    const state: ContainmentRecord = {
      version: 1,
      lotId,
      lotIssueId: item.id,
      hold: {
        calibrationIssueId: app.failure.issueId!,
        hash: evidence.report.hash,
        revision: evidence.revision,
        calculationSemanticsVersion: evidence.report.calculationSemanticsVersion,
        generation,
        by: FIXTURE_HOLDER,
        signer: "private-signer",
        ready: true,
      },
    };
    app.holds.set(item.id, state);
    // Existing Jira markers use the persisted evidence link.
    item.properties!["asfound-containment"] = mirror(
      state, evidenceLinkOf(app.failure.issueKey!),
    );
    return state;
  };
  const baseline = await run();
  assert.equal(baseline.issueKey, issueKey);
  assert.deepEqual(baseline.changedReadings, []);
  assert.equal(baseline.comparisonBasis, undefined);
  approve(baseline, "original");
  const original = await explain(baseline);
  assert.equal(original.issueKey, issueKey);
  assert.equal(original.release.issueKey, item.key);
  assert.equal(original.release.approvalState, "current");
  assert.equal(original.release.fictionalHolder, true);
  assert(!JSON.stringify(original).includes("private-"));

  app.measurements.find((row) => row.id === "GP-BAL01-03")!.value = 100015;
  app.measurements.find((row) => row.id === "GP-BAL01-20")!.value = 100034;
  const corrected = await run();
  assert.notEqual(corrected.revision, baseline.revision);
  assert.notEqual(corrected.report.hash, baseline.report.hash);
  assert.deepEqual(corrected.report.counts, baseline.report.counts);
  assert.deepEqual(baseline.report.customers.map((row) => row.customer), [
    "Fictional Customer B", "Fictional Customer C",
  ]);
  assert.deepEqual(corrected.report.customers.map((row) => row.customer), [
    "Fictional Customer C",
  ]);
  assert.deepEqual(corrected.changedReadings, [
    { measurementId: "GP-BAL01-03", lot: "GP-26Q2", before: 100034, after: 100015, unit: "mg" },
    { measurementId: "GP-BAL01-20", lot: lotId, before: 100015, after: 100034, unit: "mg" },
  ]);
  assert.equal(corrected.comparisonBasis, "original fictional mass-v3 sample");
  assert.match((await agentExplainVerdict({
    ...input, hash: baseline.report.hash, lotId,
  }, caller)).error!, /evidence changed/);
  const expired = await explain(corrected);
  assert.equal(expired.release.approvalState, "expired");
  assert.equal(expired.comparisonBasis, corrected.comparisonBasis);
  assert.deepEqual(expired.changedReadings, corrected.changedReadings);

  const renewed = approve(corrected, "renewed");
  const sameEvidence = await run();
  assert.deepEqual(sameEvidence, corrected);
  assert.equal((await explain(sameEvidence)).release.approvalState, "current");
  item.fields.labels = item.fields.labels.filter((label) => label !== SAMPLE_LABEL);
  assert.equal((await explain(sameEvidence)).release.approvalState, "repair");
  item.fields.labels.push(SAMPLE_LABEL);
  const otherCalibration = app.records.find(
    (row) => row.record.kind === "calibration" && row !== app.failure,
  )!;
  app.holds.set(item.id, {
    ...renewed,
    hold: { ...renewed.hold!, calibrationIssueId: otherCalibration.issueId! },
  });
  assert.equal((await explain(sameEvidence)).release.approvalState, "different-source");
  app.holds.set(item.id, renewed);
  item.properties!["asfound-containment"] = { ...mirror(
    renewed, evidenceLinkOf(app.failure.issueKey!),
  ), signedBy: "different-from-sql" };
  assert.equal((await explain(sameEvidence)).release.approvalState, "repair");
  item.properties!["asfound-containment"] = mirror(
    renewed, evidenceLinkOf(app.failure.issueKey!),
  );
  app.settings.releaseStatus = "Closed";
  const changedSettings = await run();
  assert.notEqual(changedSettings.revision, sameEvidence.revision);
  assert.equal(changedSettings.report.hash, sameEvidence.report.hash);
  assert.notEqual(changedSettings.continuationHash, sameEvidence.continuationHash);
  for (const hash of [sameEvidence.continuationHash, sameEvidence.report.hash]) {
    for (const [tool, extra] of [
      [agentListSuspectResults, {}],
      [agentExplainVerdict, { lotId }],
    ] as const)
      assert.match((await tool({
        ...input, hash, ...extra,
      }, caller)).error!, /evidence changed/);
  }
  assert.equal((await explain(changedSettings)).release.approvalState, "expired");

  app.measurements.find((row) => row.id === "GP-BAL01-20")!.value += 1;
  const outsideFixture = await run();
  assert.deepEqual(outsideFixture.changedReadings, []);
  approve(outsideFixture, "outside-fixture");
  assert.equal((await explain(outsideFixture)).release.approvalState, "repair");
  app.hide(item.id);
  for (const [tool, extra] of [
    [agentRunLookback, {}],
    [agentListSuspectResults, { hash: corrected.continuationHash }],
    [agentExplainVerdict, { hash: corrected.continuationHash, lotId }],
  ] as const)
    assert.deepEqual(await tool({ ...input, ...extra }, caller), {
      ok: false,
      error: "The requested evidence is unavailable.",
    });
});

test("RI both registered actions show the amended BAL-03 readings after the saved July onset", async (context) => {
  const app = fixture("step", "jira", "mass-v3");
  const { runtime } = registerTestRuntime(context, app);
  const caller = { ...CONTEXT, principal: { accountId: runtime.aaid } };
  const input = { issueId: app.failure.issueKey };
  const source: JiraIssue = {
    id: "40001",
    key: "LAB-100",
    fields: {
      project: { id: app.settings.projectId },
      status: { name: "Done" },
      labels: [],
      issuelinks: [],
    },
    properties: { "asfound-event": { at: MASS_V3_JULY_ONSET } },
  };
  app.items.set(source.id, source);
  const key = onsetKey(SAMPLES["mass-v3"].failureId);
  app.holds.set(key, {
    version: 1,
    lotId: "onset",
    lotIssueId: key,
    onset: {
      applied: {
        date: MASS_V3_JULY_ONSET,
        issueId: source.id,
        issueKey: source.key,
        proposedBy: "private-proposer",
        approvedBy: "private-signer",
      },
      approval: { generation: "july", baseRevision: "a".repeat(64), phase: "complete" },
    },
  });
  type Comparison = { changedReadings: unknown[]; comparisonBasis?: string };
  const run = async () => success<Comparison & {
    report: LookBackReport;
    continuationHash: string;
  }>(await agentRunLookback(input, caller));

  const baseline = await run();
  assert.equal(baseline.report.pinnedOnset, MASS_V3_JULY_ONSET);
  assert.deepEqual(baseline.changedReadings, []);
  const first = app.measurements.find((row) => row.id === "GP-BAL03-03")!;
  const second = app.measurements.find((row) => row.id === "GP-BAL03-06")!;
  [first.value, second.value] = [second.value, first.value];
  const amended = await run();
  assert.deepEqual(amended.report.counts, baseline.report.counts);
  assert.deepEqual(amended.report.counts, {
    "still conforms": 54,
    "not made worse": 0,
    "not accepted at release": 0,
    indeterminate: 7,
    "now fails": 4,
  });
  const comparisonBasis = "original fictional mass-v3 sample";
  const changedReadings = [
    { measurementId: first.id, lot: "GP-26Q3", before: 100055, after: 99964, unit: "mg" },
    { measurementId: second.id, lot: "GP-26Q4", before: 99964, after: 100055, unit: "mg" },
  ];
  const explanation = success<Comparison>(await agentExplainVerdict({
    ...input, hash: amended.continuationHash, lotId: "GP-26Q4",
  }, caller));
  assert.deepEqual([
    { changedReadings: amended.changedReadings, comparisonBasis: amended.comparisonBasis },
    { changedReadings: explanation.changedReadings, comparisonBasis: explanation.comparisonBasis },
  ], [
    { changedReadings, comparisonBasis },
    { changedReadings, comparisonBasis },
  ]);
});

test("w2-r only a live, unique failed Calibration Jira key resolves", async () => {
  const app = fixture();
  const failure = app.items.get(app.failure.issueId!)!;
  failure.key = "CURRENT-17";
  const other = app.items.get(app.records[0].issueId!)!;
  for (const key of [app.failure.issueKey, other.key, "MISSING-1"])
    assert.equal((await app.invoke("run_lookback", { issueId: key })).ok, false);
  assert.equal((await app.invoke("run_lookback", { issueId: failure.key })).ok, true);
  other.key = failure.key;
  assert.equal((await app.invoke("run_lookback", { issueId: failure.key })).ok, false);
});

test("R11 GET-only Jira transport blocks every mutation before delegation", async () => {
  let calls = 0;
  const transport = readOnlyJira(async () => {
    calls++;
    return {
      ok: true,
      status: 200,
      async text() {
        return "{}";
      },
    };
  });
  for (const method of ["PUT", "POST", "DELETE", "PATCH"])
    assert.throws(
      () => transport("/rest/api/3/issue/200", { method, headers: {} }),
      /read-only/,
    );
  assert.equal(calls, 0);
  await transport("/rest/api/3/issue/200", { method: "GET", headers: {} });
  assert.equal(calls, 1);
});

test("the native agent and MCP server share five GET tools and keep the app identity", () => {
  const require = createRequire(import.meta.url);
  const manifest = require("yaml").parse(
    readFileSync(
      fileURLToPath(new URL("../../../manifest.yml", import.meta.url)),
      "utf8",
    ),
  );
  assert.equal(manifest.modules["rovo:mcp"].length, 1);
  assert.deepEqual(manifest.modules["rovo:mcp"][0].tools, ALL_TOOLS);
  assert.deepEqual(
    manifest.modules.action.map((action: { key: string }) => action.key),
    ALL_TOOLS,
  );
  for (const action of manifest.modules.action) {
    assert.equal(action.actionVerb, "GET");
    assert(
      manifest.modules.function.some(
        (fn: { key: string }) => fn.key === action.function,
      ),
    );
  }
  const exports: Record<string, unknown> = {
    agentCheckFitForUse,
    agentRunLookback,
    agentListSuspectResults,
    agentExplainVerdict,
  };
  for (const [tool, name] of [
    ["check_fit_for_use", "agentCheckFitForUse"],
    ["run_lookback", "agentRunLookback"],
    ["list_suspect_results", "agentListSuspectResults"],
    ["explain_verdict", "agentExplainVerdict"],
  ]) {
    const action = manifest.modules.action.find(
      (entry: { key: string }) => entry.key === tool,
    );
    assert.equal(
      manifest.modules.function.find(
        (fn: { key: string }) => fn.key === action.function,
      ).handler,
      `generated/forge/src/index.${name}`,
    );
    assert.equal(typeof exports[name], "function");
  }
  const listAction = manifest.modules.action.find(
    (entry: { key: string }) => entry.key === "list_open_investigations",
  );
  assert(listAction, "list_open_investigations action is missing");
  assert.equal(listAction.actionVerb, "GET");
  const listFunction = manifest.modules.function.find(
    (fn: { key: string }) => fn.key === listAction.function,
  );
  assert.equal(
    listFunction.handler,
    "generated/forge/src/index.agentListOpenInvestigations",
  );
  assert.equal(
    manifest.app.id,
    "ari:cloud:ecosystem::app/9b3a3d1a-3898-4fa6-b7b0-84d8d622eb52",
  );
  assert.deepEqual(manifest.modules["rovo:agent"][0].actions, ALL_TOOLS);
  assert.equal(manifest.modules["rovo:agentConnector"], undefined);
  assert.equal(manifest.modules.endpoint, undefined);
});

test("MCP lists five tools, with action and MCP output parity for list_open_investigations", async (context) => {
  const require = createRequire(import.meta.url);
  const manifest = require("yaml").parse(
    readFileSync(
      fileURLToPath(new URL("../../../manifest.yml", import.meta.url)),
      "utf8",
    ),
  );
  assert.deepEqual(manifest.modules["rovo:mcp"][0].tools, ALL_TOOLS);
  assert.equal(manifest.modules["rovo:mcp"][0].tools.length, 5);
  const moduleExports = (await import("../src/index.ts")) as Record<string, unknown>;
  assert.equal(typeof moduleExports.agentListOpenInvestigations, "function");
  const app = fixture();
  const { runtime } = registerTestRuntime(context, app);
  const direct = await app.invoke("list_open_investigations" as AgentTool, {});
  const registered = await (
    moduleExports.agentListOpenInvestigations as (
      payload: unknown,
      context: unknown,
    ) => Promise<{ ok: boolean; value?: unknown; error?: string }>
  )(
    { orgId: "11111111-2222-3333-4444-555555555555", context: { cloudId: SITE } },
    { ...CONTEXT, principal: { accountId: runtime.aaid } },
  );
  assert.equal(direct.ok, true, direct.error);
  assert.equal(registered.ok, true, registered.error);
  assert.deepEqual(registered, direct);
  const value = direct.value as unknown as {
    saved: boolean;
    evidenceNote: string;
    total: number;
    truncated: boolean;
    investigations: {
      kind: string;
      issueKey: string;
      revision: string;
      counts: Record<string, number>;
      flaggedLots: string[];
      lots: { lotId: string; approvalState: string }[];
      approvalState: string;
    }[];
    nextStep: string;
  };
  const run = success<{ report: LookBackReport }>(
    await app.invoke("run_lookback", { issueId: app.failure.issueId }),
  );
  assert.equal(value.saved, false);
  assert.equal(value.evidenceNote, "computed evidence; disposition by a qualified person");
  assert.equal(value.investigations.length, 1);
  assert.equal(value.investigations[0].kind, "calibration");
  assert.equal(value.investigations[0].issueKey, app.failure.issueKey);
  assert.equal(value.investigations[0].revision.length, 64);
  assert.deepEqual(value.investigations[0].counts, run.report.counts);
  assert.ok(run.report.held.length > 0, "the sample flags at least one unshipped lot");
  assert.deepEqual(value.investigations[0].flaggedLots, run.report.held);
  assert.deepEqual(
    value.investigations[0].lots,
    run.report.held.map((lotId) => ({ lotId, approvalState: "none" })),
  );
  assert.equal(value.investigations[0].approvalState, "none");
  assert.equal(JSON.stringify(value).includes("heldLots"), false);
  assert.match(value.nextStep, /run_lookback/);
});

test("list_open_investigations returns the native item when the cases schema is still pending", async () => {
  const app = fixture();
  app.omitMigration("asfound_028_case_review_bindings");
  const reply = await app.invoke("list_open_investigations" as AgentTool, {});
  assert.equal(reply.ok, true, reply.error);
  const value = reply.value as unknown as {
    total: number;
    truncated: boolean;
    investigations: { kind: string; issueKey: string }[];
  };
  assert.equal(value.total, 1);
  assert.equal(value.truncated, false);
  assert.equal(value.investigations.length, 1);
  assert.equal(value.investigations[0].kind, "calibration");
  assert.equal(value.investigations[0].issueKey, app.failure.issueKey);
});

test("list_open_investigations treats a null or missing payload as an empty input object", async () => {
  const app = fixture();
  for (const payload of [undefined, null]) {
    const reply = await app.invoke("list_open_investigations" as AgentTool, payload);
    assert.equal(reply.ok, true, reply.error);
    const value = reply.value as unknown as {
      investigations: { issueKey: string }[];
    };
    assert.equal(value.investigations.length, 1);
    assert.equal(value.investigations[0].issueKey, app.failure.issueKey);
  }
  for (const tool of ["run_lookback", "list_suspect_results", "explain_verdict", "check_fit_for_use"] as AgentTool[]) {
    const reply = await app.invoke(tool, null);
    assert.equal(reply.ok, false, `${tool} still refuses a null payload`);
    assert.equal(reply.error, "Invalid tool inputs.");
  }
});

test("list_open_investigations accepts the live payload orgId and context beside no declared inputs and rejects every other field", async () => {
  const app = fixture();
  const accepted = await app.invoke("list_open_investigations" as AgentTool, {
    orgId: "11111111-2222-3333-4444-555555555555",
    context: { cloudId: "fictional-site", moduleKey: "list_open_investigations" },
  });
  assert.equal(accepted.ok, true, accepted.error);
  const before = app.sql.length;
  const rejected = await app.invoke("list_open_investigations" as AgentTool, {
    issueId: app.failure.issueId,
  });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error ?? "", /^Invalid tool inputs: unexpected field "issueId"\.$/);
  assert.equal(app.sql.length, before);
});

import assert from "node:assert/strict";
import api, { __getRuntime } from "@forge/api";
import { sql as forgeSql } from "@forge/sql";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  canonical,
  type LookBackReport,
  type Model,
} from "../../shared/engine.ts";
import { sampleLab, SAMPLES } from "../../shared/sample-lab.ts";
import { createAgentActions, type AgentTool } from "../src/actions.ts";
import type { ContainmentRecord } from "../src/containment.ts";
import { reportForCalibration } from "../src/core.ts";
import {
  Database,
  type MappedRecord,
  type SqlAdapter,
} from "../src/database.ts";
import { Jira, type JiraIssue } from "../src/jira.ts";
import { createAgentHandler, readOnlyJira } from "../src/mcp.ts";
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

function fixture(
  policy: Model = "step",
  mode: SiteSettings["recordsMode"] = "jira",
) {
  const settings: SiteSettings = {
    projectId: "100",
    issueTypeId: "101",
    linkTypeId: "102",
    policy,
    writeBack: "system",
    recordsMode: mode,
    releaseStatus: "Done",
  };
  const records: MappedRecord[] = sampleRecords(SAMPLES["mass-v2"]).map(
    (record, index) => ({
      record,
      ready: true,
      issueId: String(200 + index),
      issueKey: `LAB-${index + 1}`,
    }),
  );
  const failure = records.find(
    (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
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
          labels: [],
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
  const measurements = sampleLab().measurements;
  const checks: AcceptedCheck[] = sampleLab().checks ?? [];
  const holds = new Map<string, ContainmentRecord>();
  const pendingErasure = new Set<string>();
  const sql: string[] = [];
  const requests: string[] = [];
  let coldSchema = false;
  let browse = true;
  let hidden: string | undefined;
  let resetting = false;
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
        return { rows: [{ name: "asfound_023_privacy_accounts" }] };
      }
      assert.equal(parameters[0], SITE);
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
        const state = holds.get(String(parameters[1]));
        return { rows: state ? [{ state_json: JSON.stringify(state) }] : [] };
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
  const service = new LabService(db, user, SAMPLES["mass-v2"]);
  const actions = createAgentActions({
    db,
    user,
    service: {
      async readSnapshot(site, issues) {
        onSnapshot?.();
        return service.readSnapshot(site, issues);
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

test("registered MCP and action exports enforce runtime principal access and return their own tool result", async (context) => {
  const app = fixture();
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
  const input = { issueId: app.failure.issueId };
  const { report } = success<{ report: LookBackReport }>(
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
      input,
      {
        hash: report.hash,
        results: expectedSuspects,
        total: expectedSuspects.length,
      },
    ],
    [
      agentExplainVerdict,
      { ...input, hash: report.hash, measurementId: row.measurementId },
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
    "label",
    "property",
    "unsigned",
    "stale",
    "same-person",
    "mirror",
    "erasing",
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
    item.fields.labels.push("asfound-held");
    item.properties!["asfound-containment"] = { held: true };
    if (condition === "property") item.fields.labels = [];
    if (condition !== "label" && condition !== "property") {
      const state: ContainmentRecord = {
        version: 1,
        lotId: lot.record.data.id,
        lotIssueId: lot.issueId!,
        hold: {
          calibrationIssueId: app.failure.issueId!,
          hash: run.report.hash,
          revision: run.revision,
          calculationSemanticsVersion: run.report.calculationSemanticsVersion,
          generation: "generation",
          by: "private-holder",
          ready: true,
          ...(condition === "unsigned"
            ? {}
            : {
                signer:
                  condition === "same-person"
                    ? "private-holder"
                    : "private-approver",
              }),
        },
      };
      if (condition === "stale") state.hold!.revision = "b".repeat(64);
      app.holds.set(lot.issueId!, state);
      if (condition === "erasing") app.pendingErasure.add("private-approver");
      if (condition === "current" || condition === "erasing")
        item.properties!["asfound-containment"] = {
          version: 1,
          held: true,
          lotId: state.lotId,
          calibrationIssueId: app.failure.issueId,
          hash: run.report.hash,
          revision: run.revision,
          generation: "generation",
          evidenceLink: `/browse/${app.failure.issueKey}`,
        };
    }
    const explanation = success<{
      release: { held: boolean; requirement: string };
      results: LookBackReport["results"];
    }>(
      await app.invoke("explain_verdict", {
        ...input,
        hash: run.report.hash,
        lotId: lot.record.data.id,
      }),
    );
    assert(explanation.release.held);
    assert.match(explanation.release.requirement, /second-person approval/);
    assert(!JSON.stringify(explanation).includes("private-"));
    assert(!("approved" in explanation.release));
    const expected = {
      label: /no authoritative SQL/,
      property: /no authoritative SQL/,
      unsigned: /approval is missing/,
      stale: /stale evidence/,
      "same-person": /approval is missing/,
      mirror: /marker differs/,
      erasing: /approval is missing/,
      current: /workflow gate must still check/,
    }[condition];
    assert.match(explanation.release.requirement, expected);
  }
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

test("the native agent and MCP server share four GET tools and keep the app identity", () => {
  const require = createRequire(import.meta.url);
  const manifest = require("yaml").parse(
    readFileSync(
      fileURLToPath(new URL("../../../manifest.yml", import.meta.url)),
      "utf8",
    ),
  );
  assert.equal(manifest.modules["rovo:mcp"].length, 1);
  assert.deepEqual(manifest.modules["rovo:mcp"][0].tools, TOOLS);
  assert.deepEqual(
    manifest.modules.action.map((action: { key: string }) => action.key),
    TOOLS,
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
  assert.equal(
    manifest.app.id,
    "ari:cloud:ecosystem::app/9b3a3d1a-3898-4fa6-b7b0-84d8d622eb52",
  );
  assert.deepEqual(manifest.modules["rovo:agent"][0].actions, TOOLS);
  assert.equal(manifest.modules["rovo:agentConnector"], undefined);
  assert.equal(manifest.modules.endpoint, undefined);
});

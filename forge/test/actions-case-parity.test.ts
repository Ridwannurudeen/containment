import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createAgentActions } from "../src/actions.ts";
import { previewCase, type CaseDocument, type CaseReview } from "../src/case-import.ts";
import { Database, type SqlAdapter } from "../src/database.ts";
import { commentBody, Jira, type JiraIssue } from "../src/jira.ts";
import { readOnlyJira } from "../src/mcp.ts";
import type { SiteSettings } from "../src/records.ts";
import { LabService } from "../src/service.ts";

const SITE = "fictional-site";

async function makeCaseParityFixture() {
  const settings: SiteSettings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10003",
    policy: "step",
    writeBack: "none",
    recordsMode: "jira",
    releaseStatus: "Released",
  };

  const doc: CaseDocument = {
    version: 1,
    caseId: "pressure-torque-01",
    title: "De-identified Pressure & Torque Case",
    instruments: [
      { id: "PT-101", kind: "instrument", unit: "kPa", resolution: 0.5 },
      { id: "TW-202", kind: "instrument", unit: "N·m", resolution: 0.2 },
    ],
    calibrations: [
      {
        id: "CAL-PT-FAIL",
        instrumentId: "PT-101",
        at: "2026-09-01T00:00:00.000Z",
        link: "offset",
        result: "fail",
        asFound: 15,
        asFoundU: 1,
        k: 2,
        adjusted: false,
        validUntil: "2027-09-01T00:00:00.000Z",
        unit: "kPa",
      },
      {
        id: "CAL-TW-PASS",
        instrumentId: "TW-202",
        at: "2026-09-01T00:00:00.000Z",
        link: "offset",
        result: "pass",
        asFound: 0.1,
        asFoundU: 0.5,
        k: 2,
        adjusted: false,
        validUntil: "2027-09-01T00:00:00.000Z",
        unit: "N·m",
      },
    ],
    lots: [
      {
        id: "LOT-PT-1",
        customer: "Customer P",
        shipped: false,
        specifications: [
          {
            instrumentId: "PT-101",
            lower: 90,
            upper: 110,
            U: 4,
            k: 2,
            decisionRule: { kind: "guarded", guardBand: 2 },
            unit: "kPa",
          },
        ],
      },
    ],
    measurements: [
      {
        id: "M-PT-1",
        instrumentId: "PT-101",
        at: "2026-09-10T00:00:00.000Z",
        value: 100,
        lot: "LOT-PT-1",
        unit: "kPa",
      },
    ],
    evidence: [],
  };

  const preview = previewCase(doc, settings.policy);
  const revision = "11111111-1111-4111-8111-111111111111";
  const reportHash = createHash("sha256").update("placeholder").digest("hex");
  const reviewLabel = "asfound-case-review-abc123";
  const review: CaseReview = {
    revision,
    calibrationId: "CAL-PT-FAIL",
    reportHash,
    label: reviewLabel,
    issueId: "501",
  };
  const storedJson = JSON.stringify({ document: doc, reviews: [review] });

  const reviewIssue: JiraIssue = {
    id: "501",
    key: "LAB-501",
    fields: {
      summary: `Imported case review: ${doc.caseId}`,
      status: { name: "To Do" },
      labels: ["asfound-case-review", reviewLabel],
      project: { id: settings.projectId },
      issuelinks: [],
      description: commentBody([
        `Imported case: ${doc.caseId}`,
        `Case revision: ${revision}`,
        `Failed calibration: CAL-PT-FAIL`,
        `Saved policy: ${settings.policy}`,
        `Assessment evidence: ${reportHash}`,
      ].join("\n")),
    },
  };

  let browse = true;
  let reviewProjectId = settings.projectId;
  const sqlStatements: string[] = [];

  const appliedMigrations = new Set<string>();
  const adapter: SqlAdapter = {
    async migrate(migrations) {
      for (const m of migrations) appliedMigrations.add(m.name);
      return 0;
    },
    async execute(statement, parameters = []) {
      sqlStatements.push(statement);
      if (statement.includes("FROM asfound_schema"))
        return { rows: appliedMigrations.size ? [{ version: parameters[0] }] : [] };
      if (statement.includes("asfound_schema") || statement.startsWith("UPDATE "))
        return { rows: [] };
      if (statement === "SELECT name FROM __migrations")
        return { rows: [...appliedMigrations].map((name) => ({ name })) };
      if (statement.includes("settings_json"))
        return { rows: [{ settings_json: JSON.stringify(settings) }] };
      if (statement.includes("SELECT resetting"))
        return { rows: [{ resetting: false }] };
      if (statement.includes("FROM asfound_records")) return { rows: [] };
      if (statement.includes("FROM asfound_measurements")) return { rows: [] };
      if (statement.includes("FROM asfound_checks")) return { rows: [] };
      if (statement.includes("FROM asfound_imported_cases")) {
        const key = createHash("sha256").update(doc.caseId).digest("hex");
        if (parameters[2] === key)
          return {
            rows: [
              {
                case_json: storedJson,
                policy: settings.policy,
                source_digest: preview.digest,
                revision,
              },
            ],
          };
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL: ${statement}`);
    },
  };

  await new Database(adapter).ensureSchema("cases");
  sqlStatements.length = 0;
  const db = new Database(adapter).readOnly();
  const user = new Jira(
    readOnlyJira(async (path, options) => {
      assert.equal(options.method, "GET");
      const response = (status: number, value: unknown) => ({
        status,
        ok: status === 200,
        async text() {
          return JSON.stringify(value);
        },
      });
      if (path.startsWith("/rest/api/3/mypermissions?"))
        return response(200, {
          permissions: { BROWSE_PROJECTS: { havePermission: browse } },
        });
      const id = /^\/rest\/api\/3\/issue\/([^?]+)/.exec(path)?.[1];
      if (id === "501" || id?.toUpperCase() === "LAB-501") {
        return response(200, {
          ...reviewIssue,
          fields: {
            ...reviewIssue.fields,
            project: { id: reviewProjectId },
          },
        });
      }
      return response(404, {});
    }),
  );

  const service = new LabService(db, user);
  const actions = createAgentActions({
    db,
    user,
    service,
    now: () => "2026-09-15T00:00:00.000Z",
  });
  return {
    actions,
    sqlStatements,
    setBrowse(next: boolean) {
      browse = next;
    },
    setReviewProjectId(next: string) {
      reviewProjectId = next;
    },
  };
}

test("run_lookback, list_suspect_results, explain_verdict, and check_fit_for_use read imported pressure/torque cases by review key or case URI with BROWSE_PROJECTS enforced and releaseAuthority false", async () => {
  const { actions, sqlStatements, setBrowse, setReviewProjectId } = await makeCaseParityFixture();

  // 1. Read by case URI: check_fit_for_use
  const fitFailed = (await actions(
    "check_fit_for_use",
    { instrumentId: "case:pressure-torque-01:PT-101", at: "2026-09-15T00:00:00.000Z" },
    SITE,
  )) as { source: string; releaseAuthority: boolean; refused: boolean; reasons: string[] };
  assert.equal(fitFailed.source, "imported-case");
  assert.equal(fitFailed.releaseAuthority, false);
  assert.equal(fitFailed.refused, true);

  const fitPass = (await actions(
    "check_fit_for_use",
    { instrumentId: "case:pressure-torque-01:TW-202", at: "2026-09-15T00:00:00.000Z" },
    SITE,
  )) as { source: string; releaseAuthority: boolean; refused: boolean };
  assert.equal(fitPass.source, "imported-case");
  assert.equal(fitPass.releaseAuthority, false);
  assert.equal(fitPass.refused, false);

  // 2. Read by case URI: run_lookback, list_suspect_results, explain_verdict
  const uriRun = (await actions(
    "run_lookback",
    { issueId: "case:pressure-torque-01:CAL-PT-FAIL" },
    SITE,
  )) as {
    source: string;
    releaseAuthority: boolean;
    continuationHash: string;
    report: { hash: string; results: { measurementId: string }[] };
  };
  assert.equal(uriRun.source, "imported-case");
  assert.equal(uriRun.releaseAuthority, false);
  assert.equal(uriRun.report.results.length, 1);

  const uriSuspects = (await actions(
    "list_suspect_results",
    { issueId: "case:pressure-torque-01:CAL-PT-FAIL", hash: uriRun.continuationHash, offset: "0" },
    SITE,
  )) as unknown as { source: string; releaseAuthority: boolean; total: number };
  assert.equal(uriSuspects.source, "imported-case");
  assert.equal(uriSuspects.releaseAuthority, false);
  assert.equal(uriSuspects.total, 1);

  const uriExplain = (await actions(
    "explain_verdict",
    {
      issueId: "case:pressure-torque-01:CAL-PT-FAIL",
      hash: uriRun.continuationHash,
      lotId: "LOT-PT-1",
    },
    SITE,
  )) as { source: string; releaseAuthority: boolean; release?: unknown };
  assert.equal(uriExplain.source, "imported-case");
  assert.equal(uriExplain.releaseAuthority, false);
  assert.equal(uriExplain.release, undefined);

  // 3. Read by asfound-case-review Jira key (LAB-501)
  const keyRun = (await actions(
    "run_lookback",
    { issueId: "LAB-501" },
    SITE,
  )) as unknown as {
    source: string;
    releaseAuthority: boolean;
    continuationHash: string;
    issueKey: string;
  };
  assert.equal(keyRun.source, "imported-case");
  assert.equal(keyRun.releaseAuthority, false);
  assert.equal(keyRun.issueKey, "LAB-501");

  const keyExplain = (await actions(
    "explain_verdict",
    { issueId: "LAB-501", hash: keyRun.continuationHash, measurementId: "M-PT-1" },
    SITE,
  )) as { source: string; releaseAuthority: boolean };
  assert.equal(keyExplain.source, "imported-case");
  assert.equal(keyExplain.releaseAuthority, false);

  // All SQL queries must be read-only SELECTs
  assert(sqlStatements.every((q) => /^\s*SELECT\b/i.test(q)));

  // 4. Enforce readEvidenceIssue project boundary on review key
  setReviewProjectId("99999");
  await assert.rejects(() => actions("run_lookback", { issueId: "LAB-501" }, SITE));
  setReviewProjectId("10000");

  // 5. Enforce BROWSE_PROJECTS on both review key and case URI
  setBrowse(false);
  await assert.rejects(() => actions("run_lookback", { issueId: "LAB-501" }, SITE));
  await assert.rejects(() =>
    actions("run_lookback", { issueId: "case:pressure-torque-01:CAL-PT-FAIL" }, SITE),
  );
  await assert.rejects(() =>
    actions("check_fit_for_use", { instrumentId: "case:pressure-torque-01:PT-101" }, SITE),
  );
});

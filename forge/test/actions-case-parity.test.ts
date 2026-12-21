import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createAgentActions, type AgentTool } from "../src/actions.ts";
import {
  evaluateImportedCase,
  previewCase,
  type CaseDocument,
  type CaseReview,
} from "../src/case-import.ts";
import { Database, type MappedRecord, type SqlAdapter } from "../src/database.ts";
import { commentBody, Jira, JiraError, type JiraIssue } from "../src/jira.ts";
import { readOnlyJira } from "../src/mcp.ts";
import { EvidenceUnavailable } from "../src/read-auth.ts";
import type { SiteSettings } from "../src/records.ts";
import { LabService } from "../src/service.ts";

const SITE = "fictional-site";

async function makeCaseParityFixture(reviewOverride?: Partial<CaseReview>) {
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
  const reportHash = evaluateImportedCase(doc, settings.policy, "CAL-PT-FAIL").report!.hash;
  const reviewLabel = "asfound-case-review-abc123";
  const staleLabel = "asfound-case-review-stale1";
  const review: CaseReview = {
    revision,
    calibrationId: "CAL-PT-FAIL",
    reportHash,
    label: reviewLabel,
    issueId: "501",
  };
  const staleReview: CaseReview = {
    revision: "00000000-0000-4000-8000-000000000000",
    calibrationId: "CAL-PT-FAIL",
    reportHash: "0".repeat(64),
    label: staleLabel,
    issueId: "502",
  };
  const storedJson = JSON.stringify({
    document: doc,
    reviews: reviewOverride ? [{ ...review, ...reviewOverride }] : [review, staleReview],
  });

  const emptyDoc: CaseDocument = {
    ...doc,
    caseId: "empty-case-01",
    title: "De-identified Empty Pressure Case",
    measurements: [],
  };
  const emptyPreview = previewCase(emptyDoc, settings.policy);
  const emptyReportHash = evaluateImportedCase(emptyDoc, settings.policy, "CAL-PT-FAIL").report!.hash;
  const emptyReviewLabel = "asfound-case-review-empty1";
  const emptyReview: CaseReview = {
    revision,
    calibrationId: "CAL-PT-FAIL",
    reportHash: emptyReportHash,
    label: emptyReviewLabel,
    issueId: "503",
  };
  const emptyStoredJson = JSON.stringify({ document: emptyDoc, reviews: [emptyReview] });

  const colonDoc: CaseDocument = {
    ...doc,
    caseId: "org:pressure-01",
  };
  const colonPreview = previewCase(colonDoc, settings.policy);
  const colonJson = JSON.stringify({ document: colonDoc, reviews: [] });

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

  const staleIssue: JiraIssue = {
    id: "502",
    key: "LAB-502",
    fields: {
      summary: `Imported case review: ${doc.caseId}`,
      status: { name: "To Do" },
      labels: ["asfound-case-review", staleLabel],
      project: { id: settings.projectId },
      issuelinks: [],
      description: commentBody([
        `Imported case: ${doc.caseId}`,
        `Case revision: ${staleReview.revision}`,
        `Failed calibration: CAL-PT-FAIL`,
        `Saved policy: ${settings.policy}`,
        `Assessment evidence: ${staleReview.reportHash}`,
      ].join("\n")),
    },
  };

  const emptyReviewIssue: JiraIssue = {
    id: "503",
    key: "LAB-503",
    fields: {
      summary: `Imported case review: ${emptyDoc.caseId}`,
      status: { name: "To Do" },
      labels: ["asfound-case-review", emptyReviewLabel],
      project: { id: settings.projectId },
      issuelinks: [],
      description: commentBody([
        `Imported case: ${emptyDoc.caseId}`,
        `Case revision: ${revision}`,
        "Failed calibration: CAL-PT-FAIL",
        `Saved policy: ${settings.policy}`,
        `Assessment evidence: ${emptyReportHash}`,
      ].join("\n")),
    },
  };

  let browse = true;
  let reviewProjectId = settings.projectId;
  let hide501 = false;
  let rateLimit501 = false;
  let hiddenLabRecord: MappedRecord | undefined;
  let yieldIssueReads = false;
  let activeIssueReads = 0;
  let maxActiveIssueReads = 0;
  const sqlStatements: string[] = [];

  const appliedMigrations = new Set<string>();
  let caseReviewIndexReady = false;
  const adapter: SqlAdapter = {
    async migrate(migrations) {
      for (const m of migrations) appliedMigrations.add(m.name);
      return 0;
    },
    async execute(statement, parameters = []) {
      sqlStatements.push(statement);
      if (statement.startsWith("INSERT IGNORE INTO asfound_case_review_bindings")) {
        assert.deepEqual(parameters, ["", "migration:ready:v2", "", "", "", null, 0]);
        caseReviewIndexReady = true;
        return { rows: [] };
      }
      if (statement.includes("FROM asfound_case_review_bindings"))
        return { rows: caseReviewIndexReady ? [{
          binding_key: "migration:ready:v2", project_id: "", case_id: "", claim_label: "", issue_id: null,
        }] : [] };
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
      if (statement.includes("FROM asfound_records"))
        return {
          rows: hiddenLabRecord
            ? [
                {
                  record_json: JSON.stringify(hiddenLabRecord.record),
                  issue_id: hiddenLabRecord.issueId ?? null,
                  issue_key: hiddenLabRecord.issueKey ?? null,
                  ready: hiddenLabRecord.ready,
                },
              ]
            : [],
        };
      if (statement.includes("FROM asfound_measurements")) return { rows: [] };
      if (statement.includes("FROM asfound_checks")) return { rows: [] };
      if (statement.includes("FROM asfound_imported_cases")) {
        if (statement.includes("SELECT case_id, case_key, title")) {
          assert.deepEqual(parameters.slice(0, 2), [SITE, settings.projectId]);
          return {
            rows: [
              { case_id: "empty-case-01", case_key: createHash("sha256").update("empty-case-01").digest("hex"), title: emptyDoc.title },
              { case_id: "org:pressure-01", case_key: createHash("sha256").update("org:pressure-01").digest("hex"), title: doc.title },
              { case_id: doc.caseId, case_key: createHash("sha256").update(doc.caseId).digest("hex"), title: doc.title },
            ],
          };
        }
        const key = createHash("sha256").update(doc.caseId).digest("hex");
        const colonKey = createHash("sha256").update(colonDoc.caseId).digest("hex");
        const emptyKey = createHash("sha256").update(emptyDoc.caseId).digest("hex");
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
        if (parameters[2] === colonKey)
          return {
            rows: [
              {
                case_json: colonJson,
                policy: settings.policy,
                source_digest: colonPreview.digest,
                revision,
              },
            ],
          };
        if (parameters[2] === emptyKey)
          return {
            rows: [
              {
                case_json: emptyStoredJson,
                policy: settings.policy,
                source_digest: emptyPreview.digest,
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
      if (yieldIssueReads && id) {
        activeIssueReads += 1;
        maxActiveIssueReads = Math.max(maxActiveIssueReads, activeIssueReads);
        const ticks = id === "501" || id.toUpperCase() === "LAB-501" ? 2 : 1;
        for (let tick = 0; tick < ticks; tick++)
          await new Promise((resolve) => setImmediate(resolve));
        activeIssueReads -= 1;
      }
      if (id === "501" || id?.toUpperCase() === "LAB-501") {
        if (rateLimit501) return response(429, { errorMessages: ["Rate limited"] });
        if (hide501) return response(404, {});
        return response(200, {
          ...reviewIssue,
          fields: {
            ...reviewIssue.fields,
            project: { id: reviewProjectId },
          },
        });
      }
      if (id === "502" || id?.toUpperCase() === "LAB-502") {
        return response(200, staleIssue);
      }
      if (id === "503" || id?.toUpperCase() === "LAB-503") {
        return response(200, emptyReviewIssue);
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
    setHide501(next: boolean) {
      hide501 = next;
    },
    setRateLimit501(next: boolean) {
      rateLimit501 = next;
    },
    setHiddenLabRecord(next: MappedRecord | undefined) {
      hiddenLabRecord = next;
    },
    setYieldIssueReads(next: boolean) {
      yieldIssueReads = next;
    },
    maxActiveIssueReads() {
      return maxActiveIssueReads;
    },
  };
}

test("run_lookback, list_suspect_results, explain_verdict, and check_fit_for_use read imported pressure/torque cases by review key or case URI with BROWSE_PROJECTS enforced and releaseAuthority false", async () => {
  const {
    actions,
    sqlStatements,
    setBrowse,
    setReviewProjectId,
    setHide501,
    setRateLimit501,
    setHiddenLabRecord,
  } = await makeCaseParityFixture();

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

  // 3. Read by asfound-case-review Jira key (LAB-501) and stale review key (LAB-502)
  const keyRun = (await actions(
    "run_lookback",
    { issueId: "LAB-501" },
    SITE,
  )) as unknown as {
    source: string;
    releaseAuthority: boolean;
    continuationHash: string;
    issueKey: string;
    reviewState: string;
  };
  assert.equal(keyRun.source, "imported-case");
  assert.equal(keyRun.releaseAuthority, false);
  assert.equal(keyRun.issueKey, "LAB-501");
  assert.equal(keyRun.reviewState, "current");

  const staleRun = (await actions(
    "run_lookback",
    { issueId: "LAB-502" },
    SITE,
  )) as unknown as {
    source: string;
    releaseAuthority: boolean;
    issueKey: string;
    reviewState: string;
  };
  assert.equal(staleRun.source, "imported-case");
  assert.equal(staleRun.releaseAuthority, false);
  assert.equal(staleRun.issueKey, "LAB-502");
  assert.equal(staleRun.reviewState, "stale");

  // Colon-bearing caseId works via case URI
  const colonFit = (await actions(
    "check_fit_for_use",
    { instrumentId: "case:org:pressure-01:PT-101", at: "2026-09-15T00:00:00.000Z" },
    SITE,
  )) as { source: string; caseId: string; refused: boolean };
  assert.equal(colonFit.source, "imported-case");
  assert.equal(colonFit.caseId, "org:pressure-01");
  assert.equal(colonFit.refused, true);
  const colonRun = (await actions(
    "run_lookback",
    { issueId: "case:org:pressure-01:CAL-PT-FAIL" },
    SITE,
  )) as { source: string; caseId: string };
  assert.equal(colonRun.source, "imported-case");
  assert.equal(colonRun.caseId, "org:pressure-01");

  const keyExplain = (await actions(
    "explain_verdict",
    { issueId: "LAB-501", hash: keyRun.continuationHash, measurementId: "M-PT-1" },
    SITE,
  )) as unknown as { source: string; releaseAuthority: boolean; reviewState: string };
  assert.equal(keyExplain.source, "imported-case");
  assert.equal(keyExplain.releaseAuthority, false);
  assert.equal(keyExplain.reviewState, "current");

  // All SQL queries must be read-only SELECTs
  assert(sqlStatements.every((q) => /^\s*SELECT\b/i.test(q)));

  // 4. Enforce readEvidenceIssue project boundary on review key
  const unavailable = (err: unknown) =>
    err instanceof EvidenceUnavailable &&
    err.message === "The requested evidence is unavailable.";
  setReviewProjectId("99999");
  await assert.rejects(() => actions("run_lookback", { issueId: "LAB-501" }, SITE), unavailable);
  setReviewProjectId("10000");

  // 5. Unreadable review issue (404) and nonexistent key (LAB-999) produce identical EvidenceUnavailable error
  setHide501(true);
  let hiddenError: unknown;
  await assert.rejects(async () => {
    try {
      await actions("run_lookback", { issueId: "LAB-501" }, SITE);
    } catch (err) {
      hiddenError = err;
      throw err;
    }
  }, unavailable);
  let missingError: unknown;
  await assert.rejects(async () => {
    try {
      await actions("run_lookback", { issueId: "LAB-999" }, SITE);
    } catch (err) {
      missingError = err;
      throw err;
    }
  }, unavailable);
  assert.equal((hiddenError as Error).message, (missingError as Error).message);
  setHide501(false);

  // 6. Readable review key succeeds even when a mapped Jira-lab record is unreadable, while 429 still propagates
  setHiddenLabRecord({
    record: { version: 1, kind: "instrument", sample: true, data: { id: "HIDDEN-1", kind: "instrument", unit: "mg" } },
    issueId: "888",
    issueKey: "LAB-888",
    ready: true,
  });
  const withHiddenLab = (await actions("run_lookback", { issueId: "LAB-501" }, SITE)) as unknown as {
    source: string;
    issueKey: string;
  };
  assert.equal(withHiddenLab.source, "imported-case");
  assert.equal(withHiddenLab.issueKey, "LAB-501");

  setRateLimit501(true);
  await assert.rejects(
    () => actions("run_lookback", { issueId: "LAB-501" }, SITE),
    (err: unknown) => err instanceof JiraError && err.status === 429,
  );
  setRateLimit501(false);
  setHiddenLabRecord(undefined);

  // 7. Enforce BROWSE_PROJECTS on both review key and case URI
  setBrowse(false);
  await assert.rejects(() => actions("run_lookback", { issueId: "LAB-501" }, SITE), unavailable);
  await assert.rejects(
    () => actions("run_lookback", { issueId: "case:pressure-torque-01:CAL-PT-FAIL" }, SITE),
    unavailable,
  );
  await assert.rejects(
    () => actions("check_fit_for_use", { instrumentId: "case:pressure-torque-01:PT-101" }, SITE),
    unavailable,
  );
});

test("imported-case next steps name the case: target for run_lookback, never a Jira key, and carry no release determination", async () => {
  const { actions } = await makeCaseParityFixture();
  for (const [caseId, reviewAvailable] of [
    ["pressure-torque-01", true],
    ["org:pressure-01", false],
  ] as const) {
    const fit = (await actions(
      "check_fit_for_use",
      { instrumentId: `case:${caseId}:PT-101`, at: "2026-09-15T00:00:00.000Z" },
      SITE,
    )) as { refused: boolean; nextStep: string };
    assert.equal(fit.refused, true);
    assert.equal(
      fit.nextStep,
      `Run run_lookback with issueId case:${caseId}:CAL-PT-FAIL for the failed Calibration to review affected results.`,
    );
    assert.doesNotMatch(fit.nextStep, /Jira key/);
    const target = /issueId (case:\S+) for/.exec(fit.nextStep)![1];
    const run = (await actions("run_lookback", { issueId: target }, SITE)) as {
      caseId: string;
      calibrationId: string;
      continuationHash: string;
      nextStep: string;
    };
    assert.equal(run.caseId, caseId);
    assert.equal(run.calibrationId, "CAL-PT-FAIL");
    assert.match(run.nextStep, /^Pass continuationHash to list_suspect_results or explain_verdict/);
    assert.match(run.nextStep, /read-only and carries no release authority/);
    const measurement = (await actions(
      "explain_verdict",
      { issueId: target, hash: run.continuationHash, measurementId: "M-PT-1" },
      SITE,
    )) as { release?: unknown; nextStep: string };
    assert.equal(measurement.release, undefined);
    assert.match(measurement.nextStep, /no release determination and cannot confirm release status/);
    assert.match(measurement.nextStep, /explain_verdict with lotId LOT-PT-1/);
    if (reviewAvailable) assert.match(measurement.nextStep, /case review in Jira/);
    else {
      assert.doesNotMatch(measurement.nextStep, /case review in Jira/);
      assert.match(measurement.nextStep, /saved case in Lab/);
    }
    const lot = (await actions(
      "explain_verdict",
      { issueId: target, hash: run.continuationHash, lotId: "LOT-PT-1" },
      SITE,
    )) as { release?: unknown; nextStep: string };
    assert.equal(lot.release, undefined);
    assert.match(lot.nextStep, /no release determination or release authority/);
    assert.doesNotMatch(lot.nextStep, /Look-back panel|Containment panel|failed Calibration/);
    assert.match(lot.nextStep, /saved case in Lab/);
    if (reviewAvailable) assert.match(lot.nextStep, /case review in Jira/);
    else assert.doesNotMatch(lot.nextStep, /case review in Jira/);
  }
  const pass = (await actions(
    "check_fit_for_use",
    { instrumentId: "case:pressure-torque-01:TW-202", at: "2026-09-15T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; nextStep: string };
  assert.equal(pass.refused, false);
  assert.doesNotMatch(pass.nextStep, /run_lookback|failed Calibration/);
  assert.doesNotMatch(pass.nextStep, /Look-back panel|Containment panel|case review|Jira/);
  assert.match(pass.nextStep, /saved case in Lab/);
});

test("imported fitness refusal without failed evidence routes to the saved case", async () => {
  const { actions } = await makeCaseParityFixture();
  const fit = (await actions(
    "check_fit_for_use",
    { instrumentId: "case:pressure-torque-01:TW-202", at: "2020-01-01T00:00:00.000Z" },
    SITE,
  )) as { refused: boolean; reasons: string[]; nextStep: string; releaseAuthority: boolean };
  assert.equal(fit.refused, true);
  assert.equal(fit.releaseAuthority, false);
  assert(fit.reasons.some((reason) => reason.includes("no calibration recorded")));
  assert.match(fit.nextStep, /recorded refusal conditions.*saved case in Lab/);
  assert.doesNotMatch(fit.nextStep, /Look-back|Containment panel|run_lookback|Jira/);
});

test("imported-case suspect next steps direct to returned evidence, saved case in Lab or an available case review on populated and empty final pages", async () => {
  const { actions } = await makeCaseParityFixture();
  const reviewRoute = (available: boolean) =>
    available
      ? "inspect the returned evidence or open the case review in Jira"
      : "inspect the returned evidence or open the saved case in Lab";
  const populatedNext = (
    measurementId: string,
    lot: string,
    reviewAvailable: boolean,
  ) =>
    `Pass continuationHash to explain_verdict with a measurementId or lotId (for example measurementId ${measurementId} in lot ${lot}) to read one result's verdict or a lot's recorded results; ${reviewRoute(reviewAvailable)}; this imported case carries no release authority.`;
  const noRowsNext = (reviewAvailable: boolean) =>
    `No evidence rows are returned for this imported case; inspect the saved case in Lab${reviewAvailable ? " or open the case review in Jira" : ""}; this imported case carries no release authority.`;
  const list = async (issueId: string) => {
    const run = (await actions("run_lookback", { issueId }, SITE)) as {
      source: string;
      releaseAuthority: boolean;
      continuationHash: string;
      nextStep: string;
    };
    assert.equal(run.source, "imported-case");
    assert.equal(run.releaseAuthority, false);
    return (await actions(
      "list_suspect_results",
      { issueId, hash: run.continuationHash },
      SITE,
    )) as unknown as {
      source: string;
      releaseAuthority: boolean;
      total: number;
      results: { measurementId: string; lot: string }[];
      nextOffset: string | null;
      nextStep: string;
    };
  };
  for (const [issueId, reviewAvailable] of [
    ["case:pressure-torque-01:CAL-PT-FAIL", true],
    ["case:org:pressure-01:CAL-PT-FAIL", false],
    ["LAB-501", true],
  ] as const) {
    const page = await list(issueId);
    assert.equal(page.source, "imported-case", issueId);
    assert.equal(page.releaseAuthority, false, issueId);
    assert.equal(page.total, 1, issueId);
    assert.equal(page.nextOffset, null, issueId);
    assert.equal(page.results.length, 1, issueId);
    assert.equal(
      page.nextStep,
      populatedNext(page.results[0].measurementId, page.results[0].lot, reviewAvailable),
      issueId,
    );
    if (reviewAvailable) assert.match(page.nextStep, /open the case review in Jira/, issueId);
    else {
      assert.doesNotMatch(page.nextStep, /case review in Jira/, issueId);
      assert.match(page.nextStep, /saved case in Lab/, issueId);
    }
    assert.doesNotMatch(
      page.nextStep,
      /Look-back panel|Containment panel|failed Calibration|recorded approval state/,
      issueId,
    );
    // Follow the populated suggestion to confirm it succeeds.
    const freshRun = (await actions("run_lookback", { issueId }, SITE)) as {
      continuationHash: string;
    };
    const explained = (await actions(
      "explain_verdict",
      {
        issueId,
        hash: freshRun.continuationHash,
        measurementId: page.results[0].measurementId,
      },
      SITE,
    )) as { results: { measurementId: string }[]; release?: unknown };
    assert.equal(explained.results.length, 1, issueId);
    assert.equal(explained.release, undefined, issueId);
  }
  for (const [issueId, reviewAvailable] of [
    ["case:empty-case-01:CAL-PT-FAIL", true],
    ["LAB-503", true],
  ] as const) {
    const page = await list(issueId);
    assert.equal(page.source, "imported-case", issueId);
    assert.equal(page.releaseAuthority, false, issueId);
    assert.equal(page.total, 0, issueId);
    assert.equal(page.nextOffset, null, issueId);
    assert.deepEqual(page.results, [], issueId);
    assert.equal(page.nextStep, noRowsNext(reviewAvailable), issueId);
    assert.doesNotMatch(page.nextStep, /explain_verdict|lotId|measurementId|recorded results/, issueId);
    assert.doesNotMatch(
      page.nextStep,
      /Look-back panel|Containment panel|failed Calibration|recorded approval state/,
      issueId,
    );
    const run = (await actions("run_lookback", { issueId }, SITE)) as { nextStep: string };
    assert.equal(
      run.nextStep,
      `No evidence rows are returned for this imported case; inspect the saved case in Lab${reviewAvailable ? " or open the case review in Jira" : ""}; this imported case is read-only and carries no release authority.`,
      issueId,
    );
    assert.doesNotMatch(run.nextStep, /measurementId|lotId|explain_verdict/, issueId);
  }
});

test("imported run_lookback keeps populated lookups and omits them when evidence rows are zero", async () => {
  const { actions } = await makeCaseParityFixture();
  const run = (await actions(
    "run_lookback",
    { issueId: "case:org:pressure-01:CAL-PT-FAIL" },
    SITE,
  )) as { nextStep: string };
  assert.match(run.nextStep, /list_suspect_results or explain_verdict/);
  const emptyRun = (await actions(
    "run_lookback",
    { issueId: "LAB-503" },
    SITE,
  )) as { nextStep: string };
  assert.match(emptyRun.nextStep, /No evidence rows are returned for this imported case/);
  assert.match(emptyRun.nextStep, /open the case review in Jira/);
  assert.doesNotMatch(emptyRun.nextStep, /measurementId|lotId|explain_verdict/);
});

const unavailableReviewCases = [
  ["hidden review", {}, true],
  ["unrelated calibration", { calibrationId: "CAL-TW-PASS" }, false],
  ["unrelated Jira review", { issueId: "503" }, false],
  ["missing Jira issue", { issueId: "999" }, false],
] as const;

for (const [scenario, reviewOverride, hideReview] of unavailableReviewCases) {
  for (const tool of ["list_suspect_results", "explain_verdict"] as const) {
    test(`RL-18 ${tool} routes a direct imported case URI to Lab when the Jira review is unavailable: ${scenario}`, async () => {
      const { actions, setHide501, sqlStatements } = await makeCaseParityFixture(reviewOverride);
      const issueId = "case:pressure-torque-01:CAL-PT-FAIL";
      const run = (await actions("run_lookback", { issueId }, SITE)) as {
        continuationHash: string;
      };

      setHide501(hideReview);
      const result = (await actions(
        tool,
        {
          issueId,
          hash: run.continuationHash,
          ...(tool === "explain_verdict" ? { lotId: "LOT-PT-1" } : {}),
        },
        SITE,
      )) as { releaseAuthority: boolean; release?: unknown; nextStep: string };
      assert.equal(result.releaseAuthority, false);
      assert.equal(result.release, undefined);
      assert.match(result.nextStep, /saved case in Lab/);
      assert.doesNotMatch(result.nextStep, /case review in Jira|LAB-50[13]|LAB-999/);
      assert(sqlStatements.every((statement) => /^\s*SELECT\b/i.test(statement)));
    });
  }
}

for (const file of ["agent/prompt.md", "skills/asfound-lookback-review/SKILL.md"]) {
  test(`RL-19 ${file} accepts a visible imported review key and scopes hypothetical previews to native evidence`, async () => {
    const { actions } = await makeCaseParityFixture();
    const issueId = "LAB-501";
    const run = (await actions("run_lookback", { issueId }, SITE)) as unknown as {
      source: string;
      issueKey: string;
      continuationHash: string;
    };
    assert.equal(run.source, "imported-case");
    assert.equal(run.issueKey, issueId);
    const result = (await actions(
      "explain_verdict",
      { issueId, hash: run.continuationHash, lotId: "LOT-PT-1" },
      SITE,
    )) as { release?: unknown; nextStep: string };
    assert.equal(result.release, undefined);
    assert.doesNotMatch(result.nextStep, /hypothetical|What-if|Hold|Approve release/);

    const instructions = readFileSync(file, "utf8").replace(/\s+/g, " ");
    assert.match(instructions, /imported case.{0,160}review key|review key.{0,160}imported case/i);
    assert.match(instructions, /native.{0,160}(?:hypothetical|preview)|(?:hypothetical|preview).{0,160}native/i);
    assert.match(instructions, /hypothetical previews? (?:are|is) unavailable for imported cases/i);
  });
}

test("list_open_investigations lists visible imported case reviews with counts and omits hidden reviews without writes", async () => {
  const { actions, sqlStatements, setHide501 } = await makeCaseParityFixture();
  const list = async () =>
    (await actions("list_open_investigations" as AgentTool, {}, SITE)) as unknown as {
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
        releaseAuthority?: boolean;
        reviewState?: string;
      }[];
      nextStep: string;
    };
  const first = await list();
  assert.equal(first.saved, false);
  assert.equal(first.evidenceNote, "computed evidence; disposition by a qualified person");
  assert.equal(first.total, 3);
  assert.equal(first.truncated, false);
  assert.deepEqual(first.investigations.map((item) => item.issueKey), ["LAB-503", "LAB-501", "LAB-502"]);
  for (const item of first.investigations) {
    assert.equal(item.kind, "imported-case-review");
    assert.equal(item.approvalState, "none");
    assert.equal(item.releaseAuthority, false);
    assert.deepEqual(
      item.lots,
      item.flaggedLots.map((lotId) => ({ lotId, approvalState: "none" })),
    );
    assert.equal(Object.hasOwn(item, "heldLots"), false);
  }
  const current = first.investigations.find((item) => item.issueKey === "LAB-501")!;
  assert.equal(current.revision, "11111111-1111-4111-8111-111111111111");
  assert.equal(current.reviewState, "current");
  assert.equal(current.counts["now fails"] !== undefined, true);
  assert.ok(Array.isArray(current.flaggedLots));
  assert.equal(JSON.stringify(first).includes("heldLots"), false);
  const stale = first.investigations.find((item) => item.issueKey === "LAB-502")!;
  assert.equal(stale.reviewState, "stale");
  assert(sqlStatements.every((statement) => /^\s*SELECT\b/i.test(statement)));

  setHide501(true);
  const hidden = await list();
  assert.deepEqual(hidden.investigations.map((item) => item.issueKey), ["LAB-503", "LAB-502"]);
  assert.equal(JSON.stringify(hidden).includes("LAB-501"), false);
  assert.equal(JSON.stringify(hidden).includes("501"), false);
});

test("list_open_investigations omits a hidden mapped native record and still lists visible imported reviews", async () => {
  const { actions, setHiddenLabRecord } = await makeCaseParityFixture();
  setHiddenLabRecord({
    record: {
      version: 1,
      kind: "lot",
      sample: true,
      data: {
        id: "LOT-HIDDEN",
        customer: "Customer H",
        shipped: false,
        instrumentIds: ["PT-101"],
        specifications: [
          {
            instrumentId: "PT-101",
            lower: 90,
            upper: 110,
            U: 4,
            k: 2,
            decisionRule: { kind: "guarded", guardBand: 2 },
          },
        ],
      },
    },
    issueId: "888",
    issueKey: "LAB-888",
    ready: true,
  });
  const value = (await actions("list_open_investigations" as AgentTool, {}, SITE)) as unknown as {
    total: number;
    truncated: boolean;
    investigations: { kind: string; issueKey: string }[];
  };
  assert.equal(value.total, 3);
  assert.equal(value.truncated, false);
  assert.deepEqual(
    value.investigations.map((item) => item.issueKey),
    ["LAB-503", "LAB-501", "LAB-502"],
  );
  assert(value.investigations.every((item) => item.kind === "imported-case-review"));
  const json = JSON.stringify(value);
  assert.equal(json.includes("LAB-888"), false);
  assert.equal(json.includes("888"), false);
  assert.equal(json.includes("LOT-HIDDEN"), false);
});

test("list_open_investigations reads imported review issues six at a time and keeps the saved review order", async () => {
  const fixture = await makeCaseParityFixture();
  fixture.setYieldIssueReads(true);
  const value = (await fixture.actions(
    "list_open_investigations" as AgentTool,
    {},
    SITE,
  )) as unknown as { investigations: { issueKey: string }[] };
  assert.deepEqual(
    value.investigations.map((item) => item.issueKey),
    ["LAB-503", "LAB-501", "LAB-502"],
  );
  assert.equal(fixture.maxActiveIssueReads(), 2);
});

test("list_open_investigations refuses a caller without Browse permission and reads no case rows", async () => {
  const { actions, sqlStatements, setBrowse } = await makeCaseParityFixture();
  setBrowse(false);
  await assert.rejects(
    () => actions("list_open_investigations" as AgentTool, {}, SITE),
    (error: unknown) =>
      error instanceof EvidenceUnavailable &&
      error.message === "The requested evidence is unavailable.",
  );
  assert(!sqlStatements.some((statement) => /FROM asfound_imported_cases/.test(statement)));
  assert(!sqlStatements.some((statement) => /FROM asfound_records/.test(statement)));
});

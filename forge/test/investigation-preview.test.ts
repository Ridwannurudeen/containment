import assert from "node:assert/strict";
import { APP_ERROR_CODE, appError } from "../src/app-error.ts";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { flagged } from "../../shared/engine.ts";
import { SAMPLES, SELECTABLE_SAMPLES } from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import { createAdminResolver, type InvestigationPreview } from "../src/index.ts";
import { orderForCalculation, sampleRecords } from "../src/service.ts";

type Admin = Parameters<typeof createAdminResolver>[0];

const doc = readFileSync(
  new URL("../../../../docs/numbers.md", import.meta.url),
  "utf8",
);
const sample = SAMPLES["mass-v3"];
const failure = sampleRecords(sample).find(
  (record) => record.kind === "calibration" && record.data.id === sample.failureId,
);
assert.ok(failure?.kind === "calibration");
const settingsDraft = {
  projectId: "100",
  issueTypeId: "101",
  linkTypeId: "102",
  policy: "step",
  writeBack: "system",
  releaseStatus: "Done",
};

/** A table in docs/numbers.md as label -> remaining cells, mirroring numbers.test.ts. */
function numbersTable(heading: string): Map<string, string[]> {
  const start = doc.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `docs/numbers.md has no "## ${heading}"`);
  const end = doc.indexOf("\n## ", start + 1);
  const rows = doc
    .slice(start, end === -1 ? undefined : end)
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim().replaceAll("*", "")),
    )
    .slice(2);
  return new Map(rows.map(([label, ...cells]) => [label, cells]));
}

function previewResolver(options: { allowAdmin?: boolean } = {}) {
  const sqlCalls: string[] = [];
  const jiraCalls: string[] = [];
  const reads: string[] = [];
  let preflightCalls = 0;
  let allowAdmin = options.allowAdmin ?? true;
  const refuse = (kind: string, property: string | symbol): never => {
    if (kind === "sql") sqlCalls.push(String(property));
    else jiraCalls.push(String(property));
    throw new Error(`The preview must not call ${kind}: ${String(property)}`);
  };
  const proxy = (kind: "sql" | "jira") =>
    new Proxy(
      {},
      {
        get(_target, property) {
          if (typeof property === "symbol") return undefined;
          return () => refuse(kind, property);
        },
      },
    );
  const dependencies: Admin = {
    db: proxy("sql") as unknown as Admin["db"],
    jira: proxy("jira") as unknown as Admin["jira"],
    user: {
      async requireAdmin() {
        reads.push("requireAdmin");
        if (!allowAdmin)
          throw appError(APP_ERROR_CODE, "Jira administrator permission is required.");
      },
      async requirePermission() {
        reads.push("requirePermission");
      },
      async issue() {
        return refuse("jira", "issue");
      },
    } as unknown as Admin["user"],
    service: proxy("sql") as unknown as Admin["service"],
    appContext: () => ({}),
    recordsMode: "jira",
    selectable: SELECTABLE_SAMPLES,
    async prepareStorage() {
      return refuse("sql", "prepareStorage");
    },
    async preflightWorkflow() {
      preflightCalls += 1;
      return {
        compatible: false,
        message:
          'Workflow "Fictional workflow" is shared with another space. Associate an editable copy with this space.',
      };
    },
    async installGate() {
      return refuse("sql", "installGate");
    },
    async selfTest() {
      return refuse("jira", "selfTest");
    },
  };
  const resolver = createAdminResolver(dependencies);
  return {
    invoke: (functionKey: string, payload: unknown = {}, cloudId = "site-a") =>
      resolver({
        call: { functionKey, payload },
        context: { cloudId },
      }) as Promise<{ ok: boolean; value?: unknown; error?: string }>,
    sqlCalls,
    jiraCalls,
    reads,
    preflightCalls: () => preflightCalls,
    denyAdmin: () => {
      allowAdmin = false;
    },
  };
}

describe("Configure instant preview", () => {
  test("previewInvestigation returns the hero mass-v3 look-back with zero SQL or Jira writes, even when preflight refuses setup", async () => {
    const app = previewResolver();
    const preflight = await app.invoke("preflightWorkflow", settingsDraft);
    assert.equal(preflight.ok, true);
    assert.equal((preflight.value as { compatible: boolean }).compatible, false);
    assert.equal(app.preflightCalls(), 1);
    const readsBefore = [...app.reads];

    const response = await app.invoke("previewInvestigation", {});
    assert.deepEqual(Object.keys(response).sort(), ["ok", "value"]);
    assert.equal(response.ok, true);
    const preview = response.value as InvestigationPreview;

    // The preview never consults the workflow, SQL or Jira; only the admin gate read ran.
    assert.equal(app.preflightCalls(), 1);
    assert.deepEqual(app.sqlCalls, []);
    assert.deepEqual(app.jiraCalls, []);
    assert.deepEqual(app.reads, [...readsBefore, "requireAdmin"]);

    // The report is the engine's baseline report from the sample lab ordered the way LabService orders records for calculation.
    // The resolver serializes its reply, so compare the JSON form of both reports.
    const ordered = sample.lab();
    orderForCalculation(ordered);
    const expected = reportForCalibration(ordered, failure.data, "step");
    assert.deepEqual(
      JSON.parse(JSON.stringify(preview.report)),
      JSON.parse(JSON.stringify(expected)),
    );
    assert.equal(preview.report.hash, expected.hash);
    assert.equal(preview.sample, "mass-v3");
    assert.equal(preview.unit, "mg");
    assert.equal(preview.measurements, 71);
    assert.equal(ordered.measurements.length, 71);

    // Hero numbers.
    assert.equal(preview.report.policy, "step");
    assert.equal(preview.report.results.length, 65);
    assert.deepEqual(preview.report.counts, {
      "still conforms": 49,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 8,
      "now fails": 8,
    });
    const review = preview.report.results.filter(flagged);
    assert.equal(review.length, 16);
    assert.deepEqual(preview.report.customers, [
      { customer: "Fictional Customer B", lots: ["GP-26Q2"] },
      { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
    ]);
    assert.deepEqual(preview.report.held, ["GP-26Q4"]);
    assert.deepEqual(preview.report.lots, [
      { lot: "GP-26Q1", verdict: "still conforms", measurements: 3 },
      { lot: "GP-26Q2", verdict: "now fails", measurements: 9 },
      { lot: "GP-26Q3", verdict: "now fails", measurements: 29 },
      { lot: "GP-26Q4", verdict: "now fails", measurements: 24 },
    ]);
    assert.deepEqual(
      ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"].map(
        (lot) => review.filter((row) => row.lot === lot).length,
      ),
      [0, 1, 8, 7],
    );

    // The same baseline column and hashes documented in docs/numbers.md (see numbers.test.ts).
    const results = numbersTable("Results");
    assert.deepEqual(results.get("Measurements"), [
      "71", "71", "71", "71", "71",
    ]);
    assert.equal(results.get("Measurements")![0], String(preview.measurements));
    assert.equal(results.get("In scope")![0], String(preview.report.results.length));
    assert.equal(
      results.get("Still conform")![0],
      String(preview.report.counts["still conforms"]),
    );
    assert.equal(results.get("Now fail")![0], String(preview.report.counts["now fails"]));
    assert.equal(
      results.get("Indeterminate")![0],
      String(preview.report.counts.indeterminate),
    );
    assert.equal(results.get("Other verdicts")![0], "0");
    assert.equal(results.get("Require review")![0], String(review.length));
    assert.deepEqual(
      ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"].map(
        (lot) => results.get(`${lot} requiring review`)![0],
      ),
      ["0", "1", "8", "7"],
    );
    assert.equal(results.get("Shipped customers requiring review")![0], "B, C");
    assert.equal(results.get("Unshipped lots requiring review")![0], "GP-26Q4");
    for (const [index, lot] of preview.report.lots.entries()) {
      const row = preview.report.results.find((entry) => entry.lot === lot.lot);
      assert.ok(row);
      const expectedLots = numbersTable("Lots").get(lot.lot);
      assert.deepEqual(expectedLots, [
        row.customer!.replace("Fictional Customer ", ""),
        row.shipped ? "shipped" : "unshipped",
      ]);
      assert.equal(
        results.get(`${lot.lot} requiring review`)![0],
        String(review.filter((entry) => entry.lot === lot.lot).length),
        `row ${index}`,
      );
    }
    // The hash matches the saved Lab's baseline, whose records are ordered for calculation.
    const hashes = numbersTable("Evidence hashes after the calculation upgrade");
    assert.equal(
      hashes.get("Baseline")![0].replaceAll("`", ""),
      preview.report.hash,
    );
    assert.ok(preview.report.hash.startsWith("054dcd29"));

    // The same in-memory sample after the GP-BAL01-03 / GP-BAL01-20 exchange, before and after side by side.
    assert.deepEqual(preview.correction.exchange, ["GP-BAL01-03", "GP-BAL01-20"]);
    const after = preview.correction.report;
    assert.equal(after.hash, "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72");
    assert.equal(
      hashes.get("Corrected export")![0].replaceAll("`", ""),
      after.hash,
    );
    assert.notEqual(after.hash, preview.report.hash);
    assert.deepEqual(after.counts, preview.report.counts);
    assert.deepEqual(after.counts, {
      "still conforms": 49,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 8,
      "now fails": 8,
    });
    assert.equal(after.results.length, 65);
    assert.deepEqual(after.customers, [
      { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
    ]);
    assert.deepEqual(after.held, ["GP-26Q4"]);
    assert.deepEqual(after.lots, [
      { lot: "GP-26Q1", verdict: "still conforms", measurements: 3 },
      { lot: "GP-26Q2", verdict: "still conforms", measurements: 9 },
      { lot: "GP-26Q3", verdict: "now fails", measurements: 29 },
      { lot: "GP-26Q4", verdict: "now fails", measurements: 24 },
    ]);
    const afterReview = after.results.filter(flagged);
    assert.equal(afterReview.length, 16);
    assert.deepEqual(
      ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"].map(
        (lot) => afterReview.filter((row) => row.lot === lot).length,
      ),
      [0, 0, 8, 8],
    );
    assert.deepEqual(
      ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"].map(
        (lot) =>
          after.results.filter(
            (row) => row.lot === lot && row.overall === "now fails",
          ).length,
      ),
      [0, 0, 5, 3],
    );
    // The documented Corrected export column in docs/numbers.md.
    const corrected = 2;
    assert.equal(results.get("Measurements")![corrected], "71");
    assert.equal(results.get("In scope")![corrected], String(after.results.length));
    assert.equal(results.get("Still conform")![corrected], String(after.counts["still conforms"]));
    assert.equal(results.get("Now fail")![corrected], String(after.counts["now fails"]));
    assert.equal(results.get("Indeterminate")![corrected], String(after.counts.indeterminate));
    assert.equal(results.get("Other verdicts")![corrected], "0");
    assert.equal(results.get("Require review")![corrected], String(afterReview.length));
    assert.deepEqual(
      ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"].map(
        (lot) => results.get(`${lot} requiring review`)![corrected],
      ),
      ["0", "0", "8", "8"],
    );
    assert.equal(results.get("Shipped customers requiring review")![corrected], "C");
    assert.equal(results.get("Unshipped lots requiring review")![corrected], "GP-26Q4");
  });

  test("the correction preview is in-memory only, repeatable and available when preflight refuses setup", async () => {
    const app = previewResolver();
    const preflight = await app.invoke("preflightWorkflow", settingsDraft);
    assert.equal(preflight.ok, true);
    assert.equal((preflight.value as { compatible: boolean }).compatible, false);
    assert.equal(app.preflightCalls(), 1);
    const readsBefore = [...app.reads];

    const first = await app.invoke("previewInvestigation", {});
    const second = await app.invoke("previewInvestigation", {});
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    const a = first.value as InvestigationPreview;
    const b = second.value as InvestigationPreview;
    assert.deepEqual(a, b, "computing the exchange leaves the sample unchanged");
    assert.equal(a.correction.report.hash, "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72");
    assert.notEqual(a.correction.report.hash, a.report.hash);
    assert.equal(app.preflightCalls(), 1, "the preview never checks the workflow");
    assert.deepEqual(app.sqlCalls, []);
    assert.deepEqual(app.jiraCalls, []);
    assert.deepEqual(app.reads, [...readsBefore, "requireAdmin", "requireAdmin"]);
  });

  test("previewInvestigation still enforces the admin gate and trusted site without touching SQL or Jira", async () => {
    const denied = previewResolver({ allowAdmin: false });
    const refused = await denied.invoke("previewInvestigation", {});
    assert.deepEqual(refused, {
      ok: false,
      error: "Jira administrator permission is required.",
    });
    assert.deepEqual(denied.sqlCalls, []);
    assert.deepEqual(denied.jiraCalls, []);
    assert.deepEqual(denied.reads, ["requireAdmin"]);

    const app = previewResolver();
    const wrongSite = await app.invoke("previewInvestigation", {}, "not a site!");
    assert.equal(wrongSite.ok, false);
    assert.match(wrongSite.error ?? "", /installation context could not be verified/i);
    assert.deepEqual(app.sqlCalls, []);
    assert.deepEqual(app.jiraCalls, []);
    assert.deepEqual(app.reads, ["requireAdmin"]);
  });
});

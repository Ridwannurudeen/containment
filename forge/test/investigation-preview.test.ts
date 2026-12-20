import assert from "node:assert/strict";
import { APP_ERROR_CODE, appError } from "../src/app-error.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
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
    invoke: (functionKey: string, payload?: unknown, cloudId = "site-a") =>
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

describe("Configure selected reading exchange", () => {
  const exchange: [string, string] = ["GP-BAL01-03", "GP-BAL01-18"];

  test("an omitted exchange still selects the canonical correction", async () => {
    const app = previewResolver();
    const response = await app.invoke("previewInvestigation");
    assert.equal(response.ok, true, response.error);
    const { correction } = response.value as InvestigationPreview;
    assert.deepEqual(correction.exchange, ["GP-BAL01-03", "GP-BAL01-20"]);
    assert.equal(correction.report.hash, "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72");
  });

  test("all 151 selected exchanges match the independent reference", async () => {
    const generate = fileURLToPath(
      new URL("../../../../docs/validation/reference/generate.mjs", import.meta.url),
    );
    const reference: {
      left: string;
      right: string;
      report: {
        counts: { conform: number; fail: number; indeterminate: number; "out of scope": number };
        flagged: string[];
        byLot: Record<string, number>;
        shippedCustomers: string[];
        rows: { id: string; value: number; lot: string; inScope: boolean; shipped: boolean; customer: string; verdict: "conform" | "fail" | "indeterminate" }[];
      };
    }[] = JSON.parse(execFileSync(process.execPath, [generate, "--census"], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    }));
    assert.equal(reference.length, 151);
    assert.equal(new Set(reference.flatMap(({ left, right }) => [left, right])).size, 23);
    const verdicts = {
      conform: "still conforms",
      fail: "now fails",
      indeterminate: "indeterminate",
    };
    const app = previewResolver();
    for (const { left, right, report: expected } of reference) {
      const pair = [left, right];
      const name = pair.join(" / ");
      const response = await app.invoke("previewInvestigation", { exchange: pair });
      assert.equal(response.ok, true, response.error);
      const { correction, measurements } = response.value as InvestigationPreview;
      assert.deepEqual(correction.exchange, pair, name);
      const { report } = correction;
      assert.equal(report.policy, "step", name);
      assert.deepEqual(report.counts, {
        "still conforms": expected.counts.conform,
        "not made worse": 0,
        "not accepted at release": 0,
        indeterminate: expected.counts.indeterminate,
        "now fails": expected.counts.fail,
      }, name);
      assert.equal(measurements - report.results.length, expected.counts["out of scope"], name);
      const reviewed = report.results.filter(flagged);
      assert.deepEqual(reviewed.map((row) => row.measurementId).sort(), expected.flagged, name);
      assert.deepEqual(
        Object.fromEntries(report.lots.map(({ lot }) => [
          lot, reviewed.filter((row) => row.lot === lot).length,
        ])),
        expected.byLot,
        name,
      );
      const flaggedRows = expected.rows.filter(({ id }) => expected.flagged.includes(id));
      assert.deepEqual(report.customers, expected.shippedCustomers.map((customer) => ({
        customer,
        lots: [...new Set(flaggedRows.filter((row) => row.shipped && row.customer === customer).map(({ lot }) => lot))].sort(),
      })), name);
      assert.deepEqual(report.held, [...new Set(flaggedRows.filter((row) => !row.shipped).map(({ lot }) => lot))].sort(), name);
      assert.deepEqual(
        new Map(report.results.map(({ measurementId, value, overall, lot }) => [
          measurementId, { value, overall, lot },
        ])),
        new Map(expected.rows.filter(({ inScope }) => inScope).map(({ id, value, verdict, lot }) => [
          id, { value, overall: verdicts[verdict], lot },
        ])),
        name,
      );
    }
  });

  test("reversed selections echo each requested order with equivalent consequences", async () => {
    const app = previewResolver();
    const reversed = [exchange[1], exchange[0]];
    const selected = await app.invoke("previewInvestigation", { exchange });
    const reverse = await app.invoke("previewInvestigation", { exchange: reversed });
    assert.equal(selected.ok, true, selected.error);
    assert.equal(reverse.ok, true, reverse.error);
    const { correction: forward } = selected.value as InvestigationPreview;
    const { correction: backward } = reverse.value as InvestigationPreview;
    assert.deepEqual(forward.exchange, exchange);
    assert.deepEqual(backward.exchange, reversed);
    assert.deepEqual(backward.report, forward.report);
  });

  test("refuses malformed requests and disallowed reading pairs", async () => {
    const app = previewResolver();
    const badRequests = [
      { label: "unknown", payload: { exchange: ["missing", "GP-BAL01-18"] } },
      { label: "same reading", payload: { exchange: ["GP-BAL01-03", "GP-BAL01-03"] } },
      { label: "same lot", payload: { exchange: ["GP-BAL01-01", "GP-BAL01-03"] } },
      { label: "other instrument", payload: { exchange: ["GP-BAL02-01", "GP-BAL01-18"] } },
      { label: "out of scope", payload: { exchange: ["GP-BAL01-PRE-01", "GP-BAL01-18"] } },
      { label: "empty tuple", payload: { exchange: [] } },
      { label: "short tuple", payload: { exchange: ["GP-BAL01-03"] } },
      { label: "long tuple", payload: { exchange: [...exchange, "GP-BAL01-20"] } },
      { label: "non-string ID", payload: { exchange: ["GP-BAL01-03", 18] } },
      { label: "tuple as object", payload: { exchange: { 0: exchange[0], 1: exchange[1] } } },
      { label: "null exchange", payload: { exchange: null } },
      { label: "array payload", payload: exchange },
      { label: "string payload", payload: exchange.join(",") },
      { label: "settings in request", payload: { exchange, policy: "bounded" } },
    ];
    for (const { label, payload } of badRequests) {
      const response = await app.invoke("previewInvestigation", payload);
      assert.equal(response.ok, false, label);
      assert.equal(response.value, undefined, label);
      assert.match(response.error ?? "", /^(Choose two in-scope BAL-01 readings|Invalid request\.)/, label);
    }
    assert.deepEqual(app.sqlCalls, []);
    assert.deepEqual(app.jiraCalls, []);
  });

  for (const payload of [null, false, 0, ""]) {
    test(`FP-03 refuses the explicit body ${JSON.stringify(payload)} at the resolver boundary`, async () => {
      const app = previewResolver();
      const response = await app.invoke("previewInvestigation", payload);
      assert.equal(response.ok, false);
      assert.equal(response.value === undefined, true);
      assert.equal(response.error, "Invalid request.");
      const denied = previewResolver({ allowAdmin: false });
      assert.deepEqual(await denied.invoke("previewInvestigation", payload), {
        ok: false,
        error: "Jira administrator permission is required.",
      });
      const wrongSite = await app.invoke("previewInvestigation", payload, "not a site!");
      assert.equal(wrongSite.ok, false);
      assert.match(wrongSite.error ?? "", /installation context could not be verified/i);
      const omitted = await app.invoke("previewInvestigation");
      const empty = await app.invoke("previewInvestigation", {});
      assert.equal(omitted.ok, true, omitted.error);
      assert.deepEqual(empty, omitted);
      assert.deepEqual(app.reads, Array(4).fill("requireAdmin"));
      assert.deepEqual([...app.sqlCalls, ...app.jiraCalls, ...denied.sqlCalls, ...denied.jiraCalls], []);
    });
  }

  test("selected exchanges require a trusted site and Jira administrator", async () => {
    const denied = previewResolver({ allowAdmin: false });
    assert.deepEqual(await denied.invoke("previewInvestigation", { exchange }), {
      ok: false,
      error: "Jira administrator permission is required.",
    });

    const app = previewResolver();
    const wrongSite = await app.invoke("previewInvestigation", { exchange }, "not a site!");
    assert.equal(wrongSite.ok, false);
    assert.match(wrongSite.error ?? "", /installation context could not be verified/i);
    assert.deepEqual([...denied.reads, ...app.reads], ["requireAdmin", "requireAdmin"]);
    assert.deepEqual([...denied.sqlCalls, ...app.sqlCalls], []);
    assert.deepEqual([...denied.jiraCalls, ...app.jiraCalls], []);
  });

  test("selected exchanges leave the fictional sample unchanged without storage or Jira access", async () => {
    const app = previewResolver();
    const before = await app.invoke("previewInvestigation");
    const selected = await app.invoke("previewInvestigation", { exchange });
    const after = await app.invoke("previewInvestigation");
    assert.equal(before.ok, true, before.error);
    assert.equal(selected.ok, true, selected.error);
    assert.deepEqual(after, before);
    const baseline = before.value as InvestigationPreview;
    const trial = selected.value as InvestigationPreview;
    assert.deepEqual(trial.report, baseline.report);
    assert.notEqual(trial.correction.report.hash, baseline.correction.report.hash);
    assert.deepEqual(trial.correction.report.customers, baseline.report.customers);
    assert.equal(app.preflightCalls(), 0);
    assert.deepEqual(app.sqlCalls, []);
    assert.deepEqual(app.jiraCalls, []);
    assert.deepEqual(app.reads, ["requireAdmin", "requireAdmin", "requireAdmin"]);
  });
});

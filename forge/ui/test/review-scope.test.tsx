import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  flagged,
  lookBack,
  type LookBackReport,
  type MeasurementResult,
  type Overall,
} from "../../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  SAMPLES,
  type SampleId,
} from "../../../shared/sample-lab.ts";
import { evaluateImportedCase, parseCase } from "../../src/case-import.ts";
import pressureFixture from "../../test/fixtures/cases/pressure.json" with { type: "json" };
import { ImpactRecord } from "../src/Impact.tsx";
import {
  canonical,
  impactRecord,
  NO_CUSTOMER,
  recordHash,
} from "../src/impact-record.ts";
import { reviewScope } from "../src/review-scope.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://fictional.invalid",
});
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
});
const { cleanup, fireEvent, render, waitFor } =
  await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

type V3Lab = ReturnType<typeof V3.lab>;

function heroReport() {
  const lab = V3.lab();
  return { lab, report: lookBack(lab, V3.failure, "step") };
}

function correctedLab() {
  const lab = V3.lab();
  for (const [id, value] of MASS_V3_CORRECTIONS)
    lab.measurements.find((row) => row.id === id)!.value = value;
  return { lab, report: lookBack(lab, V3.failure, "step") };
}

const row = (
  lot: string,
  shipped: boolean,
  customer: string | undefined,
  overall: Overall,
  madeWorse = false,
): MeasurementResult => ({ lot, shipped, customer, overall, madeWorse }) as MeasurementResult;

/** Reads the comparison's labelled values from any rendered or parsed DOM. */
function comparison(root: ParentNode) {
  const headings = [...root.querySelectorAll("h2, h3")].filter(
    (heading) =>
      heading.textContent === "Blanket review vs evidence-directed review",
  );
  assert.equal(headings.length, 1, "one review comparison");
  const section = headings[0].closest(".review-scope");
  assert.ok(section, "comparison section");
  const line = (prefix: string) => {
    const items = [...section!.querySelectorAll("ul > li")].filter((entry) =>
      entry.textContent!.startsWith(prefix),
    );
    assert.equal(items.length, 1, `one line starting ${prefix}`);
    return items[0].textContent!;
  };
  const count = (text: string, pattern: RegExp) => {
    const match = pattern.exec(text);
    assert.ok(match, `missing ${pattern} in ${text}`);
    return match![1];
  };
  const blanket = line("Blanket review: ");
  const evidenceDirected = line("Evidence-directed review: ");
  return {
    section: section!,
    blanket,
    evidenceDirected,
    measurementsInScope: count(
      blanket,
      /Blanket review: (\d+) measurements? in scope/,
    ),
    lotsInScope: count(blanket, /, (\d+) distinct lots?/),
    customersInScope: count(
      blanket,
      /, (\d+) identifiable shipped customers?\./,
    ),
    resultsNeedingReview: count(
      evidenceDirected,
      /Evidence-directed review: (\d+) results? needing review/,
    ),
    lotsNeedingReview: count(
      evidenceDirected,
      /, (\d+) lots? needing review/,
    ),
    customersNeedingReview: count(
      evidenceDirected,
      /, (\d+) shipped customers? needing review/,
    ),
  };
}

const BANNED =
  /\b(signed|compliant|certified|validated|tamper-evident|immutable|recall|safe)\b/i;

test("review scope: the hero sample puts 65 measurements in a blanket review against 16 results needing review", () => {
  const { report } = heroReport();
  assert.deepEqual(reviewScope(report), {
    blanket: { measurements: 65, lots: 4, shippedCustomers: 3, unidentifiedShipped: 0 },
    evidenceDirected: { measurements: 16, lots: 3, shippedCustomers: 2, unidentifiedShipped: 0 },
  });
  assert.equal(report.results.filter(flagged).length, 16);
  assert.deepEqual(
    report.customers.map((group) => group.customer),
    ["Fictional Customer B", "Fictional Customer C"],
  );
  assert.deepEqual(report.held, ["GP-26Q4"]);
  const july = lookBack(V3.lab(), V3.failure, "step", undefined, {
    pinnedOnset: MASS_V3_JULY_ONSET,
  });
  assert.equal(reviewScope(july).blanket.measurements, 65);
  assert.deepEqual(reviewScope(july).evidenceDirected, {
    measurements: 11,
    lots: 2,
    shippedCustomers: 1,
    unidentifiedShipped: 0,
  });
});

test("review scope: the BAL-01 swap keeps measurement totals but changes lots and shipped customers needing review", () => {
  const original = heroReport();
  const corrected = correctedLab();
  const before = reviewScope(original.report);
  const after = reviewScope(corrected.report);
  assert.deepEqual(after.blanket, before.blanket);
  assert.deepEqual(after.blanket, {
    measurements: 65,
    lots: 4,
    shippedCustomers: 3,
    unidentifiedShipped: 0,
  });
  assert.equal(after.evidenceDirected.measurements, before.evidenceDirected.measurements);
  assert.deepEqual(before.evidenceDirected, {
    measurements: 16,
    lots: 3,
    shippedCustomers: 2,
    unidentifiedShipped: 0,
  });
  assert.deepEqual(after.evidenceDirected, {
    measurements: 16,
    lots: 2,
    shippedCustomers: 1,
    unidentifiedShipped: 0,
  });
  assert.deepEqual(
    corrected.report.customers.map((group) => group.customer),
    ["Fictional Customer C"],
  );
  assert.deepEqual(corrected.report.held, ["GP-26Q4"]);
  assert.deepEqual(corrected.report.counts, original.report.counts);
});

test("review scope: evidence-directed counts follow the engine's flagged rule and customer review list", () => {
  for (const id of Object.keys(SAMPLES) as SampleId[]) {
    const sample = SAMPLES[id];
    for (const policy of ["step", "bounded"] as const) {
      const report = lookBack(sample.lab(), sample.failure, policy);
      const scope = reviewScope(report);
      const flaggedRows = report.results.filter(flagged);
      const customers = new Set(
        flaggedRows
          .filter((entry) => entry.shipped && entry.customer && entry.customer !== NO_CUSTOMER)
          .map((entry) => entry.customer!),
      );
      assert.equal(scope.blanket.measurements, report.results.length, `${id} ${policy} in scope`);
      assert.equal(scope.blanket.lots, new Set(report.results.map((entry) => entry.lot)).size);
      assert.equal(scope.evidenceDirected.measurements, flaggedRows.length, `${id} ${policy} flagged`);
      assert.equal(scope.evidenceDirected.lots, new Set(flaggedRows.map((entry) => entry.lot)).size);
      assert.equal(scope.evidenceDirected.shippedCustomers, customers.size);
      assert.deepEqual(
        [...customers].sort(),
        report.customers
          .filter((group) => group.customer !== NO_CUSTOMER)
          .map((group) => group.customer)
          .sort(),
      );
    }
  }
});

test("review scope: mixed shipments count customers only from shipped results", () => {
  const rows = [
    row("L1", true, "Fictional Customer A", "now fails"),
    row("L1", true, "Fictional Customer A", "still conforms"),
    row("L1", false, "Fictional Customer B", "indeterminate"),
    row("L2", true, "Fictional Customer A", "indeterminate"),
    row("L2", true, "Fictional Customer C", "still conforms"),
    row("L3", false, "Fictional Customer D", "now fails"),
    row("L4", true, "Fictional Customer E", "still conforms"),
    row("L4", true, "Fictional Customer E", "not accepted at release", false),
    row("L5", true, "Fictional Customer F", "not accepted at release", true),
    row("L5", true, "Fictional Customer F", "not made worse"),
  ];
  assert.deepEqual(reviewScope({ results: rows }), {
    blanket: { measurements: 10, lots: 5, shippedCustomers: 4, unidentifiedShipped: 0 },
    evidenceDirected: { measurements: 5, lots: 4, shippedCustomers: 2, unidentifiedShipped: 0 },
  });
});

test("review scope: unidentified shipped customers stay out of customer counts", () => {
  const rows = [
    row("L1", true, undefined, "now fails"),
    row("L1", true, NO_CUSTOMER, "indeterminate"),
    row("L2", true, "Fictional Customer A", "still conforms"),
    row("L3", true, undefined, "still conforms"),
    row("L4", false, undefined, "now fails"),
    row("L5", true, "Fictional Customer A", "now fails"),
  ];
  const report = {
    results: rows,
    customers: [
      { customer: NO_CUSTOMER, lots: ["L1"] },
      { customer: "Fictional Customer A", lots: ["L5"] },
    ],
  };
  assert.deepEqual(reviewScope(report), {
    blanket: { measurements: 6, lots: 5, shippedCustomers: 1, unidentifiedShipped: 3 },
    evidenceDirected: { measurements: 4, lots: 3, shippedCustomers: 1, unidentifiedShipped: 2 },
  });
});

test("review scope: zero flags leaves the evidence-directed review empty", () => {
  const rows = [
    row("L1", true, "Fictional Customer A", "still conforms"),
    row("L1", true, undefined, "not made worse"),
    row("L2", false, "Fictional Customer B", "not accepted at release", false),
  ];
  assert.deepEqual(reviewScope({ results: rows }), {
    blanket: { measurements: 3, lots: 2, shippedCustomers: 1, unidentifiedShipped: 1 },
    evidenceDirected: { measurements: 0, lots: 0, shippedCustomers: 0, unidentifiedShipped: 0 },
  });
  assert.deepEqual(reviewScope({ results: [] }), {
    blanket: { measurements: 0, lots: 0, shippedCustomers: 0, unidentifiedShipped: 0 },
    evidenceDirected: { measurements: 0, lots: 0, shippedCustomers: 0, unidentifiedShipped: 0 },
  });
});

test("review scope: an imported case report shows its own comparison counts", () => {
  const evaluated = evaluateImportedCase(
    parseCase(JSON.stringify(pressureFixture)),
    "step",
  );
  const report = evaluated.report!;
  assert.deepEqual(reviewScope(report), {
    blanket: { measurements: 3, lots: 2, shippedCustomers: 1, unidentifiedShipped: 0 },
    evidenceDirected: { measurements: 2, lots: 2, shippedCustomers: 1, unidentifiedShipped: 0 },
  });
  const view = render(
    <ImpactRecord report={report} lab={evaluated.lab} holds={[]} evidence={[]} />,
  );
  const region = view.getByRole("region", { name: "Impact assessment record" });
  const panel = comparison(region);
  assert.equal(panel.measurementsInScope, "3");
  assert.equal(panel.resultsNeedingReview, "2");
  assert.equal(panel.lotsInScope, "2");
  assert.equal(panel.lotsNeedingReview, "2");
  assert.equal(panel.customersInScope, "1");
  assert.equal(panel.customersNeedingReview, "1");
});

test("review scope: the impact panel shows the comparison before the record opens and inside the opened record", async () => {
  const { lab, report } = heroReport();
  const view = render(
    <ImpactRecord report={report} lab={lab} holds={[]} evidence={[]} />,
  );
  const region = view.getByRole("region", { name: "Impact assessment record" });
  const details = region.querySelector("details")!;
  assert.equal(details.open, false);
  const summary = comparison(region);
  assert.equal(region.querySelectorAll(".review-scope").length, 1);
  assert.equal(
    summary.blanket,
    "Blanket review: 65 measurements in scope, 4 distinct lots, 3 identifiable shipped customers.",
  );
  assert.equal(
    summary.evidenceDirected,
    "Evidence-directed review: 16 results needing review, 3 lots needing review, 2 shipped customers needing review.",
  );
  assert.equal(summary.measurementsInScope, "65");
  assert.equal(summary.resultsNeedingReview, "16");
  assert.equal(summary.lotsInScope, "4");
  assert.equal(summary.lotsNeedingReview, "3");
  assert.equal(summary.customersInScope, "3");
  assert.equal(summary.customersNeedingReview, "2");
  assert.doesNotMatch(summary.section.textContent!, /Fictional Customer/);
  assert.match(
    summary.section.textContent!,
    /Results outside the evidence-directed review are not flagged by this assessment, per the current evidence\./,
  );
  assert.match(
    summary.section.textContent!,
    /does not establish that product outside the evidence-directed review is unaffected\./,
  );
  assert.doesNotMatch(summary.section.textContent!, BANNED);
  assert.doesNotMatch(summary.section.textContent!, /[\u2013\u2014]/);
  fireEvent.click(region.querySelector("summary")!);
  await waitFor(() =>
    assert.ok(region.querySelector(".impact-document .review-scope") !== null),
  );
  const article = region.querySelector(".impact-document")!;
  assert.equal(region.querySelectorAll(".review-scope").length, 1);
  assert.equal(
    [...region.children].some((child) => child.classList.contains("review-scope")),
    false,
  );
  const shown = comparison(article);
  assert.equal(shown.measurementsInScope, "65");
  assert.equal(shown.resultsNeedingReview, "16");
  assert.equal(shown.lotsInScope, "4");
  assert.equal(shown.lotsNeedingReview, "3");
  assert.equal(shown.customersInScope, "3");
  assert.equal(shown.customersNeedingReview, "2");
  assert.equal(article.querySelectorAll("table").length, 2);
  assert.ok(region.querySelector("details")!.open);
});

test("review scope: the panel comparison does not need stored evidence", async () => {
  const { lab, report } = heroReport();
  const view = render(
    <ImpactRecord
      report={report}
      lab={lab}
      holds={[]}
      evidence={[
        {
          hash: "a".repeat(64),
          computed: "Comp",
          computedShortened: { characters: 4 },
          inputs: [],
          confirmers: [],
        },
      ]}
      loadEvidence={async () => {
        throw new Error("Unavailable");
      }}
    />,
  );
  const region = view.getByRole("region", { name: "Impact assessment record" });
  fireEvent.click(region.querySelector("summary")!);
  await waitFor(() => assert.ok(region.querySelector("[role=alert]") !== null));
  assert.ok(region.querySelector(".impact-document .review-scope") === null);
  const summary = comparison(region);
  assert.equal(summary.measurementsInScope, "65");
  assert.equal(summary.resultsNeedingReview, "16");
});

test("review scope: the print view carries the comparison", async (t) => {
  const { lab, report } = heroReport();
  const printed: string[] = [];
  t.mock.method(dom.window, "print", () => {
    printed.push(document.querySelector(".impact-document")!.innerHTML);
  });
  const view = render(
    <ImpactRecord report={report} lab={lab} holds={[]} evidence={[]} />,
  );
  fireEvent.click(view.getByRole("button", { name: "Print" }));
  await waitFor(() => assert.equal(printed.length, 1));
  const doc = new JSDOM(printed[0]).window.document;
  const shown = comparison(doc.body);
  assert.equal(shown.measurementsInScope, "65");
  assert.equal(shown.resultsNeedingReview, "16");
  assert.equal(shown.lotsInScope, "4");
  assert.equal(shown.lotsNeedingReview, "3");
  assert.equal(shown.customersInScope, "3");
  assert.equal(shown.customersNeedingReview, "2");
  assert.doesNotMatch(shown.section.textContent!, BANNED);
  assert.doesNotMatch(shown.section.textContent!, /[–—]/);
  assert.ok(printed[0].includes("Record evidence hash (SHA-256)"));
});

test("review scope: downloaded records carry the comparison and keep the canonical JSON and hash unchanged", async (t) => {
  const files: Blob[] = [];
  t.mock.method(URL, "createObjectURL", (blob: Blob) => {
    files.push(blob);
    return "blob:fictional";
  });
  t.mock.method(URL, "revokeObjectURL", () => {});
  const original = heroReport();
  const corrected = correctedLab();

  async function download(
    report: LookBackReport,
    lab: V3Lab,
    expected: { lots: string; customers: string },
  ) {
    const view = render(
      <ImpactRecord report={report} lab={lab} holds={[]} evidence={[]} />,
    );
    fireEvent.click(view.getByRole("button", { name: "Download" }));
    const index = files.length;
    await waitFor(() => assert.equal(files.length, index + 1));
    const html = await files[index].text();
    const doc = new JSDOM(html).window.document;
    const shown = comparison(doc);
    assert.equal(shown.measurementsInScope, "65");
    assert.equal(shown.resultsNeedingReview, "16");
    assert.equal(shown.lotsInScope, "4");
    assert.equal(shown.customersInScope, "3");
    assert.equal(shown.lotsNeedingReview, expected.lots);
    assert.equal(shown.customersNeedingReview, expected.customers);
    assert.doesNotMatch(shown.section.textContent!, BANNED);
    assert.doesNotMatch(shown.section.textContent!, /[–—]/);
    assert.doesNotMatch(shown.section.textContent!, /Fictional Customer/);
    const canonicalText = doc.querySelector("pre.canonical")!.textContent!;
    const record = JSON.parse(canonicalText) as {
      format: string;
      report: LookBackReport;
      unit: string;
    };
    assert.equal(canonical(record), canonicalText);
    assert.equal(record.report.hash, report.hash);
    assert.deepEqual(Object.keys(record).sort(), [
      "evidence",
      "format",
      "holds",
      "report",
      "unit",
    ]);
    const shownHash = [...doc.querySelectorAll("dt")].find(
      (term) => term.textContent === "Record evidence hash (SHA-256)",
    )!.nextElementSibling!.textContent!;
    assert.equal(shownHash, sha256(canonicalText));
    assert.equal(
      shownHash,
      await recordHash(impactRecord(report, record.unit, [], [])),
    );
    view.unmount();
  }

  await download(original.report, original.lab, { lots: "3", customers: "2" });
  await download(corrected.report, corrected.lab, { lots: "2", customers: "1" });
});

test("review scope: unidentified customers show a note and stay out of the record's customer counts", async () => {
  const { lab, report } = heroReport();
  const mutated = structuredClone(report);
  for (const entry of mutated.results)
    if (entry.shipped && entry.lot === "GP-26Q2") delete entry.customer;
  mutated.customers = [
    { customer: NO_CUSTOMER, lots: ["GP-26Q2"] },
    { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
  ];
  const scope = reviewScope(mutated);
  assert.equal(scope.blanket.shippedCustomers, 2);
  assert.equal(scope.evidenceDirected.shippedCustomers, 1);
  assert.equal(scope.evidenceDirected.unidentifiedShipped, 1);
  assert.ok(scope.blanket.unidentifiedShipped > 1);
  const view = render(
    <ImpactRecord report={mutated} lab={lab} holds={[]} evidence={[]} />,
  );
  const region = view.getByRole("region", { name: "Impact assessment record" });
  const summary = comparison(region);
  assert.equal(summary.customersInScope, String(scope.blanket.shippedCustomers));
  assert.equal(
    summary.customersNeedingReview,
    String(scope.evidenceDirected.shippedCustomers),
  );
  assert.match(
    summary.section.textContent!,
    new RegExp(
      `Shipped results with no recorded customer are not counted as identifiable customers: ${scope.blanket.unidentifiedShipped} in scope, ${scope.evidenceDirected.unidentifiedShipped} needing review\\.`,
    ),
  );
  fireEvent.click(region.querySelector("summary")!);
  await waitFor(() =>
    assert.ok(region.querySelector(".impact-document .review-scope") !== null),
  );
  const shown = comparison(region.querySelector(".impact-document")!);
  assert.equal(shown.customersInScope, "2");
  assert.equal(shown.customersNeedingReview, "1");
  assert.match(
    shown.section.textContent!,
    /Shipped results with no recorded customer are not counted as identifiable customers/,
  );
});

test("review scope: a zero-flag report renders an empty evidence-directed review with the honesty note", async () => {
  const lab = { ...V3.lab(), measurements: [] };
  const report = lookBack(lab, V3.failure, "step");
  assert.deepEqual(reviewScope(report).evidenceDirected, {
    measurements: 0,
    lots: 0,
    shippedCustomers: 0,
    unidentifiedShipped: 0,
  });
  const view = render(
    <ImpactRecord report={report} lab={lab} holds={[]} evidence={[]} />,
  );
  const region = view.getByRole("region", { name: "Impact assessment record" });
  const summary = comparison(region);
  for (const value of [
    summary.measurementsInScope,
    summary.resultsNeedingReview,
    summary.lotsInScope,
    summary.lotsNeedingReview,
    summary.customersInScope,
    summary.customersNeedingReview,
  ])
    assert.equal(value, "0");
  assert.match(
    summary.section.textContent!,
    /No result is flagged for review under the saved policy, so the evidence-directed review is empty\./,
  );
  assert.match(
    summary.section.textContent!,
    /Every in-scope result is outside that review, per the current evidence\./,
  );
  assert.match(
    summary.section.textContent!,
    /does not establish that product outside the evidence-directed review is unaffected\./,
  );
  assert.doesNotMatch(summary.section.textContent!, BANNED);
  fireEvent.click(region.querySelector("summary")!);
  await waitFor(() =>
    assert.ok(region.querySelector(".impact-document .review-scope") !== null),
  );
  assert.match(
    comparison(region.querySelector(".impact-document")!).section.textContent!,
    /No result is flagged for review under the saved policy/,
  );
});

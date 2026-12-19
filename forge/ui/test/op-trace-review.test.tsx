import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { lookBack, type Lab, type LookBackReport, type Model } from "../../../shared/engine.ts";
import { sampleLabV3, SAMPLE_V3_FAILURE } from "../../../shared/sample-lab.ts";
import { readingCalibrationChains } from "../../../shared/reading-trace.ts";
import { WhatIf, type InvestigationProps } from "../src/WhatIf.tsx";

const JULY = "2026-07-14T09:00:00.000Z";

function comparison(lab: Lab, policy: Model, pin: string) {
  const saved = lookBack(lab, SAMPLE_V3_FAILURE, policy);
  const report = lookBack(lab, SAMPLE_V3_FAILURE, policy, undefined, { pinnedOnset: pin });
  const config: InvestigationProps = {
    client: {
      async request<T>(): Promise<T> { throw new Error("Unexpected request"); },
      async watch() { return async () => {}; },
      async notify() {},
      async openIssue() {},
      async openLab() {},
    },
    revision: "1".repeat(64),
    snapshotEpoch: 0,
    busy: false,
    canAccept: false,
    async onAccept() {},
  };
  const markup = renderToStaticMarkup(<WhatIf lab={lab} report={saved} config={config}
    openIssue={() => {}}
    state={{ context: { onsetCandidates: [], checkProposals: [] }, contextError: "", graph: undefined,
      graphHierarchyUnavailable: false, graphTwoHopsPartial: false, refreshing: false,
      preview: { input: { pinnedOnset: pin }, saved: false, report, ranking: [] },
      comparison: undefined, error: "", loading: false, async run() {}, clear() {}, retry() {} }} />);
  return { report, document: new JSDOM(markup).window.document };
}

function reading(document: Document, id: string) {
  const fieldset = document.querySelector(`fieldset[aria-label="${id}"]`);
  assert(fieldset, `comparison contains ${id}`);
  return fieldset;
}

test("onset trace shows a later pre-adjustment comparison that changes an earlier October reading", () => {
  const lab = sampleLabV3();
  const original = lab.calibrations.find((entry) => entry.id === "CAL-BAL01-0608")!;
  const later = { ...original, id: "CAL-BAL01-1025", at: "2026-10-25T09:00:00.000Z" };
  lab.calibrations.push(later);
  lab.measurements.find((entry) => entry.id === "GP-BAL01-20")!.value = 100034;
  const july = comparison(lab, "step", JULY);
  const october = comparison(lab, "step", "2026-10-26T09:00:00.000Z");
  const row = (report: LookBackReport) => report.results.find((entry) => entry.measurementId === "GP-BAL01-20")!;
  assert.equal(row(july.report).overall, "now fails");
  assert.equal(row(october.report).overall, "still conforms");
  assert.deepEqual(readingCalibrationChains(july.report, row(july.report)).map(({ links }) => links.map(({ from }) => from)), [[original.at]]);
  for (const { document } of [july, october]) {
    const fieldset = reading(document, "GP-BAL01-20");
    assert.match(fieldset.textContent!, /Contributing observations/);
    assert([...fieldset.querySelectorAll("p")].some((paragraph) =>
      /^CAL-BAL01-1025 · 25 Oct 2026 · pre-adjustment · after this reading/.test(paragraph.textContent!),
    ));
  }
});

test("onset trace identifies coincident links with their own adjustment flags and legacy defaults", () => {
  const lab = sampleLabV3();
  const original = lab.calibrations.find((entry) => entry.id === "CAL-BAL01-0608")!;
  original.adjusted = true;
  lab.calibrations.push({ ...original, id: "CAL-BAL01-VERIFY", adjusted: false });
  lab.calibrations.push({ ...original, id: "CAL-BAL01-LEGACY", adjusted: undefined });
  const { document } = comparison(lab, "step", JULY);
  const paragraphs = [...reading(document, "GP-BAL01-20").querySelectorAll("p")].map((paragraph) => paragraph.textContent!);
  for (const line of [
    "CAL-BAL01-0608 · 8 Jun 2026 · adjusted",
    "CAL-BAL01-VERIFY · 8 Jun 2026 · no adjustment",
    "CAL-BAL01-LEGACY · 8 Jun 2026 · adjustment assumed (legacy default)",
  ]) assert(paragraphs.includes(line), line);
});

test("Linear onset arithmetic labels its model verdict and explains the bounded overall decision", () => {
  const { document, report } = comparison(sampleLabV3(), "linear", JULY);
  const row = report.results.find((entry) => entry.measurementId === "GP-BAL03-08")!;
  assert.equal(row.models.linear.verdict, "conforms");
  assert.equal(row.overall, "indeterminate");
  const text = reading(document, row.measurementId).textContent!;
  assert.match(text, /Gradual model verdict: conforms/);
  assert.match(text, /Overall decision: indeterminate/);
  assert.match(text, /Unknown timing \(bounded\).*indeterminate.*decision limits/s);
});

test("presentation trace additions preserve the sample calculation hash", () => {
  const report = lookBack(sampleLabV3(), SAMPLE_V3_FAILURE, "step");
  assert.equal(report.hash, "7e9c338cf3222f90b5529d27ddb79dc4a1189642883b87e29c9cd080c5b6b97c");
});

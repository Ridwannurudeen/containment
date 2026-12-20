import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Measurement, Overall } from "../../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import {
  affectedLots,
  changedMeasurements,
  correctionSide,
  customerReviewChanges,
  type CorrectionSide,
  type CorrectionView,
  type StaleApprovalView,
} from "../../src/reversal.ts";
import { sampleRecords } from "../../src/service.ts";
import { decisionDelta, type CurrentEvidence } from "../src/DecisionDelta.tsx";
import { CorrectionChanges } from "../src/Reversal.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://fictional.invalid",
});
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
});
const { cleanup, render } = await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const BEFORE_REVISION = "1".repeat(64);
const AFTER_REVISION = "2".repeat(64);

const byTime = (a: Measurement, b: Measurement) =>
  a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The mass-v3 look-back before and after the canonical 03 and 20 exchange, computed by the engine. */
function heroSides() {
  const lab = V3.lab();
  const calibration =
    lab.calibrations.find((entry) => entry.id === V3.failureId) ??
    sampleRecords(V3)
      .flatMap((record) => (record.kind === "calibration" ? [record.data] : []))
      .find((entry) => entry.id === V3.failureId)!;
  const sorted = {
    ...lab,
    calibrations: [...lab.calibrations, calibration],
    measurements: [...lab.measurements].sort(byTime),
  };
  const corrections = new Map(MASS_V3_CORRECTIONS);
  const correctedLab = {
    ...sorted,
    measurements: sorted.measurements.map((row) =>
      corrections.has(row.id) ? { ...row, value: corrections.get(row.id)! } : row,
    ),
  };
  return {
    before: correctionSide(
      reportForCalibration(sorted, calibration, "step"),
      BEFORE_REVISION,
    ),
    after: correctionSide(
      reportForCalibration(correctedLab, calibration, "step"),
      AFTER_REVISION,
    ),
    changes: changedMeasurements(sorted.measurements, correctedLab.measurements).map(
      ({ id, lot, before, after }) => ({
        id,
        lot,
        unit: "mg",
        ...(before === undefined ? {} : { before }),
        after,
      }),
    ),
  };
}

function staleApproval(
  lotId: string,
  before: CorrectionSide,
  extra: Partial<StaleApprovalView> = {},
): StaleApprovalView {
  return {
    lotId,
    calibrationId: V3.failureId,
    generation: `fixture-hold-${lotId}`,
    approvedAt: "2026-12-14T10:30:00.000Z",
    approvedHash: before.hash,
    approvedRevision: before.revision,
    holder: "account",
    approver: "account",
    ...extra,
  };
}

function correctionOf(
  before: CorrectionSide,
  after: CorrectionSide,
  rest: Partial<CorrectionView> = {},
): CorrectionView {
  return {
    id: `correction-${after.hash}`,
    recordedAt: "2026-12-15T09:00:00.000Z",
    calibrationId: V3.failureId,
    calibrationIssueId: "20000",
    policy: "step",
    changes: [],
    before,
    after,
    staleApprovals: [],
    notices: { drafted: [], withdrawn: [] },
    ...rest,
  };
}

const NO_COUNTS: Record<Overall, number> = {
  "still conforms": 0,
  "not made worse": 0,
  "not accepted at release": 0,
  indeterminate: 0,
  "now fails": 0,
};

/** A synthetic side: only the fields the summary reads, with fictional names. */
function side(
  hash: string,
  fields: {
    needingReview: number;
    customers?: string[];
    lots?: CorrectionSide["lots"];
    counts?: Partial<Record<Overall, number>>;
  },
): CorrectionSide {
  return {
    hash: hash.repeat(64),
    revision: hash.toUpperCase().repeat(64),
    counts: {
      ...NO_COUNTS,
      "now fails": fields.needingReview,
      ...fields.counts,
    },
    needingReview: fields.needingReview,
    customers: (fields.customers ?? []).map((customer) => ({
      customer,
      lots: ["FX-1"],
    })),
    held: [],
    lots: fields.lots ?? [],
  };
}

const summaryOf = (region: HTMLElement, index = 0) => {
  const found = region.querySelectorAll(".decision-delta");
  assert.ok(found.length > index, "the decision summary is shown");
  return found[index] as HTMLElement;
};

test("the canonical hero correction reads as one decision summary built from its record", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before, { holder: "fictional", fictionalHolder: true })],
  });
  // Pin the record facts independently, so the expected text is not the summary restated.
  assert.equal(before.needingReview, 16);
  assert.equal(after.needingReview, 16);
  const review = customerReviewChanges(before, after);
  assert.deepEqual(review, {
    left: ["Fictional Customer B"],
    entered: [],
    stayed: ["Fictional Customer C"],
  });
  const lots = affectedLots(before, after);
  assert.deepEqual(
    lots.map(({ lot }) => lot),
    ["GP-26Q2", "GP-26Q4"],
  );

  const expected = `${after.needingReview} readings still need review. But ${review.left[0]} leaves review, ${review.stayed[0]} remains in review and ${correction.staleApprovals[0].lotId}'s approval no longer covers the corrected evidence.`;
  const summary = decisionDelta(correction);
  assert.equal(summary.headline, expected);
  assert.equal(
    summary.headline,
    "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.",
  );
  assert.equal(summary.changed, true);
  assert.equal(summary.renew, undefined);
  assert.deepEqual(summary.readings, [
    "GP-BAL01-03 on GP-26Q2: 100,034 mg to 100,015 mg",
    "GP-BAL01-20 on GP-26Q4: 100,015 mg to 100,034 mg",
  ]);
  assert.deepEqual(summary.lots, [
    "GP-26Q2: 1 to 0 needing review, now fails to still conforms",
    "GP-26Q4: 7 to 8 needing review",
  ]);
  assert.deepEqual(summary.approvals, [
    "GP-26Q4: the approval covered the earlier evidence (on the fictional sample technician's hold)",
  ]);

  // Rendered above the detailed record, which stays complete underneath.
  const view = render(<CorrectionChanges corrections={[correction]} />);
  const region = view.getByRole("region", { name: "What the correction changed" });
  const card = region.querySelector("article.correction-card") as HTMLElement;
  const delta = summaryOf(region);
  assert.equal(delta.querySelector(".decision-delta-headline")?.textContent, expected);
  const headings = [...card.querySelectorAll("h4")].map((h) => h.textContent);
  assert.deepEqual(headings, [
    "Decision summary",
    "Totals",
    "Saved readings",
    "Affected lots",
    "Customers in review",
    "Approvals made stale",
    "Notices",
    "Evidence hashes",
  ]);
  const totals = [...card.querySelectorAll("h4")].find((h) => h.textContent === "Totals")!;
  assert.ok(
    delta.compareDocumentPosition(totals) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the summary comes before the totals table",
  );
  const columns = [...delta.querySelectorAll("dt")].map((dt) => dt.textContent);
  assert.deepEqual(columns, [
    "Readings changed",
    "Lots affected",
    "Approvals no longer covering the evidence",
  ]);
  const text = delta.textContent ?? "";
  assert.doesNotMatch(text, /[–—]/);
  assert.doesNotMatch(
    text,
    /\b(signed|compliant|certified|validated|tamper-evident|immutable|recall|safe|first|refused|refuses)\b/i,
  );
  assert.equal(card.querySelectorAll("table.correction-table").length, 3);
});

test("the release clause appears only when this correction is the evidence on screen and the lot is still stale", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before)],
  });
  const onScreen: CurrentEvidence = {
    hash: after.hash,
    revision: after.revision,
    staleHolds: [{ lotId: "GP-26Q4", generation: "fixture-hold-GP-26Q4" }],
  };
  const cases: { name: string; current?: CurrentEvidence; renew?: string }[] = [
    {
      name: "still stale on the evidence shown",
      current: onScreen,
      renew:
        "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release.",
    },
    { name: "no current evidence given" },
    {
      name: "stale at correction, since renewed",
      current: { ...onScreen, staleHolds: [] },
    },
    {
      name: "renewed at another evidence point, stale again under a new hold generation",
      current: {
        ...onScreen,
        staleHolds: [{ lotId: "GP-26Q4", generation: "renewed-hold-2" }],
      },
    },
    {
      name: "a later correction is on screen",
      current: { ...onScreen, hash: "9".repeat(64) },
    },
    {
      name: "same hash at a later Lab revision",
      current: { ...onScreen, revision: "8".repeat(64) },
    },
    {
      name: "a different lot is stale now",
      current: {
        ...onScreen,
        staleHolds: [{ lotId: "GP-26Q3", generation: "fixture-hold-GP-26Q3" }],
      },
    },
  ];
  for (const entry of cases) {
    const summary = decisionDelta(correction, entry.current);
    assert.equal(summary.renew, entry.renew, entry.name);
    // The record's own clause stays, whatever the current state.
    assert.match(
      summary.headline,
      /GP-26Q4's approval no longer covers the corrected evidence\.$/,
      entry.name,
    );
    for (const line of [summary.headline, summary.renew ?? ""])
      assert.doesNotMatch(line, /refus/i, `${entry.name}: no Jira refusal is implied`);
  }
  const view = render(<CorrectionChanges corrections={[correction]} current={onScreen} />);
  const delta = summaryOf(view.getByRole("region", { name: "What the correction changed" }));
  assert.equal(
    delta.querySelector(".decision-delta-renew")?.textContent,
    cases[0].renew,
  );
});

test("decision summaries are truthful across arbitrary corrections", () => {
  const { before: heroBefore, after: heroAfter, changes: heroChanges } = heroSides();
  const unchangedLots: CorrectionSide["lots"] = [
    { lot: "FX-1", flagged: 2, verdict: "now fails" },
  ];
  const cases: {
    name: string;
    correction: CorrectionView;
    headline: string;
    changed: boolean;
    readings?: string[];
    lots?: string[];
    approvals?: string[];
  }[] = [
    {
      name: "unchanged decision",
      correction: correctionOf(
        side("a", { needingReview: 2, customers: ["Fictional Customer A"], lots: unchangedLots }),
        side("b", { needingReview: 2, customers: ["Fictional Customer A"], lots: unchangedLots }),
        { changes: [{ id: "FX-R1", lot: "FX-1", unit: "kPa", before: 10, after: 10.5 }] },
      ),
      headline:
        "2 readings still need review. No customer's review status, lot review count or verdict, verdict total or approval on a lot you can view changed.",
      changed: false,
      readings: ["FX-R1 on FX-1: 10 kPa to 10.5 kPa"],
      lots: [],
      approvals: [],
    },
    {
      name: "nothing needs review on either side",
      correction: correctionOf(
        side("a", { needingReview: 0 }),
        side("b", { needingReview: 0 }),
      ),
      headline:
        "No reading needs review before or after. No customer's review status, lot review count or verdict, verdict total or approval on a lot you can view changed.",
      changed: false,
      readings: [],
    },
    {
      name: "singular reading, approval made stale with nothing else moving",
      correction: correctionOf(
        side("a", { needingReview: 1, customers: ["Fictional Customer A"], lots: unchangedLots }),
        side("b", { needingReview: 1, customers: ["Fictional Customer A"], lots: unchangedLots }),
        { staleApprovals: [staleApproval("FX-1", side("a", { needingReview: 1 }))] },
      ),
      headline:
        "1 reading still needs review. But FX-1's approval no longer covers the corrected evidence.",
      changed: true,
      approvals: ["FX-1: the approval covered the earlier evidence"],
    },
    {
      name: "the hero exchange reversed: Customer B enters, no approval made stale",
      correction: correctionOf(heroAfter, heroBefore, {
        changes: heroChanges.map((change) => ({
          ...change,
          before: change.after,
          after: change.before!,
        })),
      }),
      headline:
        "16 readings still need review. But Fictional Customer B enters review and Fictional Customer C remains in review.",
      changed: true,
      approvals: [],
    },
    {
      name: "several customers leave and several enter while review grows",
      correction: correctionOf(
        side("a", {
          needingReview: 3,
          customers: ["Fictional Customer A", "Fictional Customer B"],
          lots: [{ lot: "FX-1", flagged: 3, verdict: "now fails" }],
        }),
        side("b", {
          needingReview: 5,
          customers: ["Fictional Customer C", "Fictional Customer D", "Fictional Customer E"],
          lots: [
            { lot: "FX-1", flagged: 0, verdict: "still conforms" },
            { lot: "FX-2", flagged: 5, verdict: "indeterminate" },
          ],
        }),
      ),
      headline:
        "Readings needing review go from 3 to 5; Fictional Customer A and Fictional Customer B leave review and Fictional Customer C, Fictional Customer D and Fictional Customer E enter review.",
      changed: true,
      lots: [
        "FX-1: 3 to 0 needing review, now fails to still conforms",
        "FX-2: 0 to 5 needing review, not listed to indeterminate",
      ],
    },
    {
      name: "review shrinks, a customer leaves, two approvals on two lots made stale",
      correction: correctionOf(
        side("a", { needingReview: 4, customers: ["Fictional Customer A", "Fictional Customer B"] }),
        side("b", { needingReview: 2, customers: ["Fictional Customer B"] }),
        {
          staleApprovals: [
            staleApproval("FX-2", side("a", { needingReview: 4 })),
            staleApproval("FX-3", side("a", { needingReview: 4 }), { approvedAt: undefined }),
          ],
        },
      ),
      headline:
        "Readings needing review go from 4 to 2; Fictional Customer A leaves review, Fictional Customer B remains in review and the approvals on FX-2 and FX-3 no longer cover the corrected evidence.",
      changed: true,
      approvals: [
        "FX-2: the approval covered the earlier evidence",
        "FX-3: the approval covered the earlier evidence",
      ],
    },
    {
      name: "only a lot moves, customers unchanged",
      correction: correctionOf(
        side("a", {
          needingReview: 2,
          lots: [
            { lot: "FX-1", flagged: 2, verdict: "now fails" },
            { lot: "FX-2", flagged: 0, verdict: "still conforms" },
          ],
        }),
        side("b", {
          needingReview: 2,
          lots: [
            { lot: "FX-1", flagged: 1, verdict: "now fails" },
            { lot: "FX-2", flagged: 1, verdict: "indeterminate" },
          ],
        }),
      ),
      headline:
        "2 readings still need review. But lots FX-1 and FX-2 change review count or verdict.",
      changed: true,
    },
    {
      name: "only a verdict total moves",
      correction: correctionOf(
        side("a", { needingReview: 1, counts: { "still conforms": 4 } }),
        side("b", { needingReview: 1, counts: { "still conforms": 3, "not made worse": 1 } }),
      ),
      headline: "1 reading still needs review. But the verdict totals change.",
      changed: true,
    },
    {
      name: "shipped lots with no customer recorded read as shipments, not a person",
      correction: correctionOf(
        side("a", { needingReview: 2, customers: ["customer not recorded", "Fictional Customer A"] }),
        side("b", { needingReview: 2, customers: ["Fictional Customer A"] }),
      ),
      headline:
        "2 readings still need review. But shipments with no customer recorded leave review and Fictional Customer A remains in review.",
      changed: true,
    },
    {
      name: "shipments with no customer recorded entering review",
      correction: correctionOf(
        side("a", { needingReview: 1 }),
        side("b", { needingReview: 2, customers: ["customer not recorded"] }),
      ),
      headline:
        "Readings needing review go from 1 to 2; shipments with no customer recorded enter review.",
      changed: true,
    },
    {
      name: "the headline names three customers and counts the rest",
      correction: correctionOf(
        side("a", { needingReview: 1, customers: ["Fictional Customer A"] }),
        side("b", {
          needingReview: 1,
          customers: [
            "Fictional Customer A",
            "Fictional Customer B",
            "Fictional Customer C",
            "Fictional Customer D",
            "Fictional Customer E",
            "Fictional Customer F",
          ],
        }),
      ),
      headline:
        "1 reading still needs review. But Fictional Customer B, Fictional Customer C, Fictional Customer D and 2 more enter review and Fictional Customer A remains in review.",
      changed: true,
    },
    {
      name: "a reading with no earlier value and a unitless reading",
      correction: correctionOf(
        side("a", { needingReview: 0 }),
        side("b", { needingReview: 0 }),
        {
          changes: [
            { id: "FX-R2", lot: "FX-1", unit: "mg", after: 5 },
            { id: "FX-R3", lot: "FX-1", unit: "", before: 1234.5, after: 1234.25 },
          ],
        },
      ),
      headline:
        "No reading needs review before or after. No customer's review status, lot review count or verdict, verdict total or approval on a lot you can view changed.",
      changed: false,
      readings: [
        "FX-R2 on FX-1: not recorded before, now 5 mg",
        "FX-R3 on FX-1: 1,234.5 to 1,234.25",
      ],
    },
    {
      name: "many readings are listed briefly and point to the record",
      correction: correctionOf(
        side("a", { needingReview: 0 }),
        side("b", { needingReview: 0 }),
        {
          changes: Array.from({ length: 7 }, (_, index) => ({
            id: `FX-R${index + 1}`,
            lot: "FX-1",
            unit: "g",
            before: index,
            after: index + 1,
          })),
        },
      ),
      headline:
        "No reading needs review before or after. No customer's review status, lot review count or verdict, verdict total or approval on a lot you can view changed.",
      changed: false,
      readings: [
        "FX-R1 on FX-1: 0 g to 1 g",
        "FX-R2 on FX-1: 1 g to 2 g",
        "FX-R3 on FX-1: 2 g to 3 g",
        "FX-R4 on FX-1: 3 g to 4 g",
        "FX-R5 on FX-1: 4 g to 5 g",
        "2 more in Saved readings below.",
      ],
    },
  ];
  for (const entry of cases) {
    const summary = decisionDelta(entry.correction);
    assert.equal(summary.headline, entry.headline, entry.name);
    assert.equal(summary.changed, entry.changed, entry.name);
    if (entry.readings) assert.deepEqual(summary.readings, entry.readings, entry.name);
    if (entry.lots) assert.deepEqual(summary.lots, entry.lots, entry.name);
    if (entry.approvals) assert.deepEqual(summary.approvals, entry.approvals, entry.name);
    assert.equal(summary.renew, undefined, entry.name);
    assert.doesNotMatch(summary.headline, /[–—]|refus/i, entry.name);

    const view = render(<CorrectionChanges corrections={[entry.correction]} />);
    const delta = summaryOf(view.getByRole("region", { name: "What the correction changed" }));
    assert.equal(
      delta.querySelector(".decision-delta-headline")?.textContent,
      entry.headline,
      entry.name,
    );
    assert.equal(delta.dataset.changed, String(entry.changed), entry.name);
    const text = delta.textContent ?? "";
    if (summary.approvals.length === 0)
      assert.ok(text.includes("No approval on a lot you can view was made stale."), entry.name);
    if (summary.readings.length === 0)
      assert.ok(text.includes("No saved reading value changed."), entry.name);
    if (summary.lots.length === 0)
      assert.ok(text.includes("No lot's review count or verdict changed."), entry.name);
    cleanup();
  }
});

test("with a truncated history each kept correction summarises only its own record", () => {
  const { before, after, changes } = heroSides();
  const hero = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before)],
  });
  const swapBack = correctionOf(after, before, {
    recordedAt: "2026-12-16T09:00:00.000Z",
    changes: changes.map((change) => ({ ...change, before: change.after, after: change.before! })),
  });
  const view = render(
    <CorrectionChanges corrections={[hero, swapBack]} truncated={3} />,
  );
  const region = view.getByRole("region", { name: "What the correction changed" });
  assert.ok(
    view.getByText(/3 earlier corrections are not kept; this record stores the newest 50\./),
  );
  const headlines = [...region.querySelectorAll(".decision-delta-headline")].map(
    (entry) => entry.textContent,
  );
  assert.deepEqual(headlines, [
    "16 readings still need review. But Fictional Customer B enters review and Fictional Customer C remains in review.",
    "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.",
  ]);
  // No summary claims a cumulative or original state the stored history cannot show.
  for (const line of headlines)
    assert.doesNotMatch(line ?? "", /\b(original|since|in total|overall|all corrections)\b/i);
});

test("the decision summary carries no account ids and only the customer names the record already shows", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before, { holder: "fictional", fictionalHolder: true })],
  });
  const view = render(<CorrectionChanges corrections={[correction]} />);
  const region = view.getByRole("region", { name: "What the correction changed" });
  const delta = summaryOf(region);
  const text = delta.textContent ?? "";
  assert.doesNotMatch(text, /account|asfound-fixture-technician|asfound-erased-holder/i);
  const card = region.querySelector("article.correction-card") as HTMLElement;
  const shownInRecord = [...card.querySelectorAll(".correction-plain li strong")].map(
    (entry) => entry.textContent ?? "",
  );
  const named = [...text.matchAll(/Fictional Customer [A-Z]/g)].map(([name]) => name);
  assert.ok(named.length > 0);
  for (const name of named)
    assert.ok(shownInRecord.includes(name), `${name} also appears in the record's customer list`);
});

test("on a repeated evidence state only the latest card carries the renew line", () => {
  const { before, after, changes } = heroSides();
  const approval = staleApproval("GP-26Q4", before);
  // A to B, B back to A, then A to B again: cards 1 and 3 share the same after hash and revision.
  const forward = correctionOf(before, after, { changes, staleApprovals: [approval] });
  const back = correctionOf(after, before, {
    recordedAt: "2026-12-16T09:00:00.000Z",
    changes: changes.map((change) => ({ ...change, before: change.after, after: change.before! })),
  });
  const again = correctionOf(before, after, {
    recordedAt: "2026-12-17T09:00:00.000Z",
    changes,
    staleApprovals: [approval],
  });
  const current: CurrentEvidence = {
    hash: after.hash,
    revision: after.revision,
    staleHolds: [{ lotId: "GP-26Q4", generation: approval.generation }],
  };
  // The older card alone would qualify on hash, revision and generation.
  assert.ok(decisionDelta(forward, current).renew);
  const view = render(
    <CorrectionChanges corrections={[forward, back, again]} current={current} />,
  );
  const region = view.getByRole("region", { name: "What the correction changed" });
  const renewByCard = [...region.querySelectorAll("article.correction-card")].map(
    (card) => card.querySelector(".decision-delta-renew")?.textContent ?? "",
  );
  assert.deepEqual(renewByCard, [
    "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release.",
    "",
    "",
  ]);
});

test("a correction that leaves only an unapproved hold stale does not claim no decision changed", () => {
  const lots: CorrectionSide["lots"] = [{ lot: "FX-1", flagged: 2, verdict: "now fails" }];
  const before = side("a", { needingReview: 2, customers: ["Fictional Customer A"], lots });
  const after = side("b", { needingReview: 2, customers: ["Fictional Customer A"], lots });
  // The record holds no stale approval: the hold on FX-1 had no second-person approval.
  const correction = correctionOf(before, after);
  const summary = decisionDelta(correction, {
    hash: after.hash,
    revision: after.revision,
    staleHolds: [{ lotId: "FX-1", generation: "unapproved-hold-1" }],
  });
  assert.equal(
    summary.headline,
    "2 readings still need review. No customer's review status, lot review count or verdict, verdict total or approval on a lot you can view changed.",
  );
  assert.doesNotMatch(summary.headline, /no decision changed/i);
  assert.equal(summary.renew, undefined);
});

// ---- Post-release correction escalation (calibration summary and attribution) ----

type CurrentWithRelease = Omit<CurrentEvidence, "staleHolds"> & {
  staleHolds: readonly { lotId: string; generation?: string; released?: boolean }[];
  releaseStatus?: string;
};
type SummaryWithEscalation = ReturnType<typeof decisionDelta> & { escalation?: string };

const ESCALATION_STEPS =
  "Escalate to Quality. Check whether the lot shipped, review affected customer drafts in the source calibrations and reassess the hold against the current evidence. Withdraw obsolete drafts where available.";

test("a released lot whose approval this correction made stale shows the escalation state instead of renewal guidance", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before)],
  });
  const onScreen: CurrentWithRelease = {
    hash: after.hash,
    revision: after.revision,
    releaseStatus: "Done",
    staleHolds: [{ lotId: "GP-26Q4", generation: "fixture-hold-GP-26Q4", released: true }],
  };
  const summary = decisionDelta(correction, onScreen) as SummaryWithEscalation;
  const expected = `GP-26Q4 is already in Done. Its hold or approval covers older evidence. ${ESCALATION_STEPS}`;
  assert.equal(summary.escalation, expected);
  assert.equal(summary.renew, undefined);
  // The record's own clause stays, whatever the current state.
  assert.match(
    summary.headline,
    /GP-26Q4's approval no longer covers the corrected evidence\.$/,
  );
  assert.doesNotMatch(
    `${summary.headline} ${summary.escalation}`,
    /[\u2013\u2014]|\brefus|\brecall|\balready shipped\b/i,
  );

  const view = render(
    <CorrectionChanges corrections={[correction]} current={onScreen} />,
  );
  const delta = summaryOf(view.getByRole("region", { name: "What the correction changed" }));
  const escalation = delta.querySelector(".decision-delta-escalation") as HTMLElement | null;
  assert.ok(escalation, "the escalation review state is shown");
  assert.equal(escalation.textContent, expected);
  assert.equal(escalation.dataset.state, "released-stale");
  assert.equal(delta.querySelector(".decision-delta-renew"), null);
  assert.equal(
    (delta.textContent ?? "").includes("renew the hold and approval before release"),
    false,
  );
});

test("an unreleased stale lot keeps the renewal guidance and gets no escalation state", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before)],
  });
  for (const released of [undefined, false] as const) {
    const onScreen: CurrentWithRelease = {
      hash: after.hash,
      revision: after.revision,
      releaseStatus: "Done",
      staleHolds: [
        {
          lotId: "GP-26Q4",
          generation: "fixture-hold-GP-26Q4",
          ...(released === undefined ? {} : { released }),
        },
      ],
    };
    const summary = decisionDelta(correction, onScreen) as SummaryWithEscalation;
    assert.equal(summary.escalation, undefined);
    assert.equal(
      summary.renew,
      "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release.",
    );
    const view = render(
      <CorrectionChanges corrections={[correction]} current={onScreen} />,
    );
    const delta = summaryOf(view.getByRole("region", { name: "What the correction changed" }));
    assert.ok(delta.querySelector(".decision-delta-renew"));
    assert.equal(delta.querySelector(".decision-delta-escalation"), null);
    cleanup();
  }
});

test("a released lot with current valid approval receives no escalation", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before)],
  });
  // Renewed approval on the corrected evidence is no longer a stale hold.
  const renewed: CurrentWithRelease = {
    hash: after.hash,
    revision: after.revision,
    releaseStatus: "Done",
    staleHolds: [],
  };
  const summary = decisionDelta(correction, renewed) as SummaryWithEscalation;
  assert.equal(summary.escalation, undefined);
  assert.equal(summary.renew, undefined);
  // A correction that made no approval stale never escalates, even on a released lot.
  const quiet = correctionOf(before, after, { changes });
  const quietSummary = decisionDelta(quiet, {
    hash: after.hash,
    revision: after.revision,
    releaseStatus: "Done",
    staleHolds: [{ lotId: "GP-26Q4", generation: "any", released: true }],
  } as CurrentWithRelease) as SummaryWithEscalation;
  assert.equal(quietSummary.escalation, undefined);
  assert.equal(quietSummary.renew, undefined);
});

test("a stale approval that is not visible in the current view gets no guidance", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q4", before)],
  });
  const cases: CurrentWithRelease[] = [
    { hash: after.hash, revision: after.revision, releaseStatus: "Done", staleHolds: [] },
    {
      hash: after.hash,
      revision: after.revision,
      releaseStatus: "Done",
      staleHolds: [{ lotId: "GP-26Q3", generation: "fixture-hold-GP-26Q4", released: true }],
    },
  ];
  for (const current of cases) {
    const summary = decisionDelta(correction, current) as SummaryWithEscalation;
    assert.equal(summary.escalation, undefined);
    assert.equal(summary.renew, undefined);
    // The record's own facts are unchanged by what the viewer cannot see now.
    assert.match(summary.headline, /GP-26Q4's approval no longer covers the corrected evidence\.$/);
  }
});

test("released and unreleased stale approvals stay independently represented", () => {
  const { before, after, changes } = heroSides();
  const correction = correctionOf(before, after, {
    changes,
    staleApprovals: [staleApproval("GP-26Q2", before), staleApproval("GP-26Q4", before)],
  });
  const mixed: CurrentWithRelease = {
    hash: after.hash,
    revision: after.revision,
    releaseStatus: "Done",
    staleHolds: [
      { lotId: "GP-26Q2", generation: "fixture-hold-GP-26Q2" },
      { lotId: "GP-26Q4", generation: "fixture-hold-GP-26Q4", released: true },
    ],
  };
  const summary = decisionDelta(correction, mixed) as SummaryWithEscalation;
  assert.equal(
    summary.escalation,
    `GP-26Q4 is already in Done. Its hold or approval covers older evidence. ${ESCALATION_STEPS}`,
  );
  assert.equal(
    summary.renew,
    "On the evidence shown now, GP-26Q2's hold or approval is still for older evidence: renew the hold and approval before release.",
  );
  const both = decisionDelta(correction, {
    ...mixed,
    staleHolds: [
      { lotId: "GP-26Q2", generation: "fixture-hold-GP-26Q2", released: true },
      { lotId: "GP-26Q4", generation: "fixture-hold-GP-26Q4", released: true },
    ],
  } as CurrentWithRelease) as SummaryWithEscalation;
  assert.equal(
    both.escalation,
    `GP-26Q2 and GP-26Q4 are already in Done. Their holds or approvals cover older evidence. Escalate to Quality. Check whether the lots shipped, review affected customer drafts in the source calibrations and reassess the holds against the current evidence. Withdraw obsolete drafts where available.`,
  );
  assert.equal(both.renew, undefined);
  const view = render(<CorrectionChanges corrections={[correction]} current={mixed} />);
  const delta = summaryOf(view.getByRole("region", { name: "What the correction changed" }));
  assert.ok(delta.querySelector(".decision-delta-escalation"));
  assert.ok(delta.querySelector(".decision-delta-renew"));
});

test("escalation follows the same evidence, lot and approval-generation checks as renewal", () => {
  const { before, after, changes } = heroSides();
  const approval = staleApproval("GP-26Q4", before);
  const correction = correctionOf(before, after, { changes, staleApprovals: [approval] });
  const base: CurrentWithRelease = {
    hash: after.hash,
    revision: after.revision,
    releaseStatus: "Done",
    staleHolds: [{ lotId: "GP-26Q4", generation: approval.generation, released: true }],
  };
  const shown = decisionDelta(correction, base) as SummaryWithEscalation;
  assert.match(shown.escalation ?? "", /^GP-26Q4 is already in Done\. Its hold or approval covers older evidence\./);
  // Without a release status name the state stays truthful and unnamed.
  const unnamed = decisionDelta(correction, {
    hash: after.hash,
    revision: after.revision,
    staleHolds: [{ lotId: "GP-26Q4", generation: approval.generation, released: true }],
  } as CurrentWithRelease) as SummaryWithEscalation;
  assert.match(
    unnamed.escalation ?? "",
    /^GP-26Q4 is already in a release status\. Its hold or approval covers older evidence\./,
  );
  const cases: { name: string; current: CurrentWithRelease }[] = [
    {
      name: "exact restoration of the approved evidence",
      current: {
        hash: before.hash,
        revision: before.revision,
        releaseStatus: "Done",
        staleHolds: [{ lotId: "GP-26Q4", generation: approval.generation, released: true }],
      },
    },
    { name: "same hash at another Lab revision", current: { ...base, revision: "8".repeat(64) } },
    { name: "a later correction's evidence", current: { ...base, hash: "9".repeat(64) } },
    { name: "hold replaced on the corrected evidence", current: { ...base, staleHolds: [] } },
    { name: "renewed approval on the corrected evidence", current: { ...base, staleHolds: [] } },
    {
      name: "stale again under an unrelated new hold generation",
      current: {
        ...base,
        staleHolds: [{ lotId: "GP-26Q4", generation: "renewed-hold-2", released: true }],
      },
    },
    {
      name: "a different lot is stale now",
      current: {
        ...base,
        staleHolds: [{ lotId: "GP-26Q3", generation: approval.generation, released: true }],
      },
    },
  ];
  for (const entry of cases) {
    const summary = decisionDelta(correction, entry.current) as SummaryWithEscalation;
    assert.equal(summary.escalation, undefined, entry.name);
    assert.equal(summary.renew, undefined, entry.name);
  }
  // After an exact restoration the latest correction made no approval stale.
  const restored = correctionOf(after, before, {
    recordedAt: "2026-12-16T09:00:00.000Z",
    changes: changes.map((change) => ({ ...change, before: change.after, after: change.before! })),
  });
  const restoredSummary = decisionDelta(restored, {
    hash: before.hash,
    revision: before.revision,
    releaseStatus: "Done",
    staleHolds: [],
  } as CurrentWithRelease) as SummaryWithEscalation;
  assert.equal(restoredSummary.escalation, undefined);
  assert.equal(restoredSummary.renew, undefined);
});

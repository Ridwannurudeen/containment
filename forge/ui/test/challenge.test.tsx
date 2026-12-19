import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  flagged,
  type LookBackReport,
  type Measurement,
  type Model,
} from "../../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import {
  compareAmendment,
  type AmendmentComparison,
  type ComparisonRow,
  type FailureComparison,
} from "../../src/amend.ts";
import { reportForCalibration } from "../../src/core.ts";
import type { MappedRecord } from "../../src/database.ts";
import { parseWhatIf } from "../../src/records.ts";
import {
  sampleRecords,
  labView,
  type LabSnapshot,
} from "../../src/service.ts";
import { App } from "../src/App.tsx";
import {
  CHALLENGE_ONSET,
  CHALLENGE_SWAP,
  Challenge,
  challengeApplies,
  customerAnswer,
  onsetAnswer,
  totalsAnswer,
} from "../src/Challenge.tsx";
import type { Client } from "../src/client.ts";
import { MODELS, Panel, type PanelData } from "../src/Panel.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://fictional.invalid",
});
class TestResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback(
      [{ contentRect: { width: 600 } } as ResizeObserverEntry],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
}
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  FormData: { value: dom.window.FormData, configurable: true },
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { act, cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const FAILURE_ID = V3.failureId;
const WRITE_RESOLVER =
  /^(save|hold|draft|recover|withdraw|sign|propose|approve|accept|clear|create|reset|install|verify|prune|delete)/i;

/** The mass-v3 failed calibration panel with read-only what-if and exchange resolvers. */
function fixture(
  mutate?: (measurements: Measurement[]) => void,
  options: { otherFailureFirst?: boolean } = {},
) {
  const base = V3.lab();
  const measurements = structuredClone(base.measurements);
  mutate?.(measurements);
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    ready: true,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const snapshot: LabSnapshot = {
    revision: "a".repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    },
    records,
    lab: {
      instruments: records.flatMap(({ record }) =>
        record.kind === "instrument" ? [record.data] : [],
      ),
      calibrations: records.flatMap(({ record }) =>
        record.kind === "calibration" ? [record.data] : [],
      ),
      measurements,
      checks: base.checks,
    },
    failures: [
      {
        id: FAILURE_ID,
        issueId: records.find((entry) => entry.record.data.id === FAILURE_ID)!
          .issueId!,
      },
    ],
  };
  if (options.otherFailureFirst) {
    const original = snapshot.lab.calibrations.find(
      ({ id }) => id === FAILURE_ID,
    )!;
    snapshot.lab.calibrations.push({
      ...structuredClone(original),
      id: OTHER_FAILURE,
      instrumentId: "BAL-03",
      at: "2026-05-01T09:00:00.000Z",
      asFound: 500,
    });
    snapshot.failures.unshift({ id: OTHER_FAILURE, issueId: "29999" });
  }
  const calibration = snapshot.lab.calibrations.find(
    ({ id }) => id === FAILURE_ID,
  )!;
  const reports = Object.fromEntries(
    MODELS.map((model) => [
      model,
      reportForCalibration(snapshot.lab, calibration, model),
    ]),
  ) as Record<Model, LookBackReport>;
  function panel(): PanelData {
    return structuredClone({
      ...snapshot,
      calibrationId: FAILURE_ID,
      report: reports[snapshot.settings.policy],
      reports,
      lots: records.flatMap(({ record, issueId, issueKey }) =>
        record.kind === "lot"
          ? [{ id: record.data.id, issueId, issueKey }]
          : [],
      ),
      containment: { holds: [] },
      evidence: [],
    });
  }
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const writes: string[] = [];
  const client: Client = {
    async request<T>(
      name: string,
      payload?: Record<string, unknown>,
    ): Promise<T> {
      calls.push({ name, payload: structuredClone(payload) });
      if (name === "panelSnapshot" || name === "labSnapshot") return panel() as T;
      if (name === "onsetCandidates")
        return { onsetCandidates: [], checkProposals: [] } as T;
      if (name === "whatIf") {
        assert.equal(payload?.revision, snapshot.revision);
        const options = { ...payload };
        delete options.revision;
        delete options.issueId;
        const report = reportForCalibration(
          snapshot.lab,
          calibration,
          snapshot.settings.policy,
          parseWhatIf(options),
        );
        return { saved: false, ranking: [], report } as T;
      }
      if (name === "previewAmendment") {
        assert.equal(payload?.revision, snapshot.revision);
        return compareAmendment(
          snapshot,
          payload?.exchange,
          new Map(),
          undefined,
          "exchange",
        ) as T;
      }
      writes.push(name);
      throw new Error(`Unexpected resolver call: ${name}`);
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  return { snapshot, calibration, reports, panel, client, calls, writes };
}

const OTHER_FAILURE = "CAL-REF100G-OTHER-FAILED";
type AppFixture = ReturnType<typeof fixture>;
type ChallengeName = "onset" | "totals" | "customer";

function cardElement(region: HTMLElement, name: ChallengeName) {
  const element = region.querySelector<HTMLElement>(
    `[data-challenge="${name}"]`,
  );
  assert.ok(element, `missing challenge card ${name}`);
  return element;
}

async function openChallenge(app: AppFixture) {
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  const landmark = view.container.querySelector<HTMLElement>(
    "section.challenge",
  );
  assert.ok(landmark, "expected the Test yourself section");
  assert.ok(
    landmark.classList.contains("challenge"),
    "the section carries the challenge class",
  );
  const disclosure = landmark.querySelector<HTMLDetailsElement>("details");
  assert.ok(disclosure, "expected the Test yourself disclosure");
  assert.equal(
    disclosure.getAttribute("class"),
    null,
    "the details element carries no class",
  );
  assert.equal(disclosure.open, false, "the disclosure is collapsed by default");
  assert.equal(
    disclosure.getAttribute("role"),
    null,
    "the details element carries no unsupported region role",
  );
  fireEvent.click(disclosure.querySelector("summary")!);
  assert.equal(disclosure.open, true, "the summary opens the disclosure");
  const region = await view.findByRole("region", { name: "Test yourself" });
  assert.equal(region.tagName, "SECTION", "a labelled section is the region landmark");
  assert.ok(region === landmark, "the labelled section is the region landmark");
  assert.ok(region.contains(disclosure), "the disclosure sits inside the region");
  return { view, region, disclosure };
}

async function revealedAnswer(card: HTMLElement) {
  let text = "";
  await waitFor(() => {
    text = card.querySelector(".challenge-answer")?.textContent ?? "";
    assert.ok(text.length > 0, "expected a revealed engine answer");
  });
  return text;
}

const names = (value: string) =>
  value === "None" ? [] : value.split(", ").filter(Boolean);
const list = (values: string[]) =>
  values.length < 2
    ? (values[0] ?? "")
    : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`;

function computedFailure(
  comparison: AmendmentComparison,
  failureId: string = FAILURE_ID,
) {
  const failure = comparison.failures.find(
    (entry): entry is Extract<FailureComparison, { rows: ComparisonRow[] }> =>
      entry.failureId === failureId && "rows" in entry,
  );
  assert.ok(failure, `expected a computed comparison for ${failureId}`);
  return failure;
}

function rowFor(failure: { rows: ComparisonRow[] }, label: string) {
  const row = failure.rows.find((entry) => entry.label === label);
  assert.ok(row, `missing engine comparison row ${label}`);
  return row;
}

function expectedOnsetLots(report: LookBackReport) {
  return report.lots
    .map(({ lot }) => lot)
    .filter((lot) =>
      report.results.some((row) => row.lot === lot && flagged(row)),
    );
}

function expectedOnsetAnswer(report: LookBackReport) {
  const lots = expectedOnsetLots(report);
  return lots.length === 0
    ? "No lot needs review under the 14 July onset."
    : `${list(lots)} ${lots.length === 1 ? "needs" : "need"} review under the 14 July onset.`;
}

function syntheticComparison(rows: ComparisonRow[]): AmendmentComparison {
  return {
    revision: "a".repeat(64),
    policy: "step",
    changed: [],
    exchanged: [],
    identical: 69,
    failures: [
      {
        failureId: FAILURE_ID,
        rows,
        consequence: true,
        renewal: false,
        unchanged: 69,
        alsoChanged: [],
        savedHash: "saved",
        proposedHash: "proposed",
        customers: { saved: [], proposed: [] },
      },
    ],
    unmatchedApprovals: [],
  };
}

function expectedTotalsAnswer(failure: { rows: ComparisonRow[] }) {
  const read = (label: string) => {
    const row = rowFor(failure, label);
    return { saved: Number(row.saved), proposed: Number(row.proposed) };
  };
  const conform = read("Still conforms");
  const fail = read("Now fails");
  const indeterminate = read("Indeterminate");
  const review = read("Measurements needing review");
  const changed = [conform, fail, indeterminate, review].some(
    (value) => value.saved !== value.proposed,
  );
  return {
    changed,
    text: changed
      ? `The totals change: conform ${conform.saved} to ${conform.proposed}, fail ${fail.saved} to ${fail.proposed}, indeterminate ${indeterminate.saved} to ${indeterminate.proposed}, review ${review.saved} to ${review.proposed}.`
      : `The totals stay the same: ${conform.proposed} conform, ${fail.proposed} fail, ${indeterminate.proposed} indeterminate, ${review.proposed} need review.`,
  };
}

function expectedCustomerAnswer(row: ComparisonRow) {
  const before = names(row.saved);
  const after = names(row.proposed);
  const leaving = before.filter((name) => !after.includes(name));
  const entering = after.filter((name) => !before.includes(name));
  const staying = after.filter((name) => before.includes(name));
  return {
    leaving,
    entering,
    staying,
    text: [
      leaving.length > 0
        ? `${list(leaving)} ${leaving.length === 1 ? "leaves" : "leave"} review.`
        : "No customer leaves review.",
      ...(entering.length > 0
        ? [
            `${list(entering)} ${entering.length === 1 ? "enters" : "enter"} review.`,
          ]
        : []),
      ...(staying.length > 0
        ? [
            `${list(staying)} ${staying.length === 1 ? "stays" : "stay"} in review.`,
          ]
        : []),
    ].join(" "),
  };
}

function engineOnset(app: AppFixture) {
  return reportForCalibration(
    app.snapshot.lab,
    app.calibration,
    app.snapshot.settings.policy,
    { pinnedOnset: MASS_V3_JULY_ONSET },
  );
}

function engineExchange(app: AppFixture) {
  return compareAmendment(
    app.snapshot,
    [CHALLENGE_SWAP[0], CHALLENGE_SWAP[1]],
    new Map(),
    undefined,
    "exchange",
  );
}

async function playAll(
  region: HTMLElement,
  customerChoice = "Fictional Customer B",
) {
  const onset = cardElement(region, "onset");
  const totals = cardElement(region, "totals");
  const customer = cardElement(region, "customer");
  const onsetView = within(onset);
  const totalsView = within(totals);
  const customerView = within(customer);

  fireEvent.click(onsetView.getByRole("checkbox", { name: "GP-26Q3" }));
  fireEvent.click(onsetView.getByRole("checkbox", { name: "GP-26Q4" }));
  fireEvent.click(
    onsetView.getByRole("button", { name: /^Reveal answer/ }),
  );
  const onsetText = await revealedAnswer(onset);

  fireEvent.click(
    totalsView.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(totalsView.getByRole("button", { name: /^Reveal answer/ }));
  const totalsText = await revealedAnswer(totals);

  fireEvent.click(customerView.getByRole("radio", { name: customerChoice }));
  fireEvent.click(customerView.getByRole("button", { name: /^Reveal answer/ }));
  const customerText = await revealedAnswer(customer);

  return { onset, totals, customer, onsetText, totalsText, customerText };
}

test("the failed Calibration panel shows three predictions and calls no engine until reveal", async () => {
  const app = fixture();
  const { region } = await openChallenge(app);
  assert.equal(
    within(region).getAllByRole("article").length,
    3,
    "three challenge cards render",
  );
  assert.equal(
    within(region).getByRole("heading", { name: "Test yourself" }).tagName,
    "H2",
  );
  for (const title of [
    "1. Move the onset to 14 July",
    "2. Swap two readings",
    "3. Who leaves the review list?",
  ])
    assert.equal(
      within(region).getByRole("heading", { name: title }).tagName,
      "H3",
    );
  assert.equal(app.calls.filter(({ name }) => name === "whatIf").length, 0);
  assert.equal(
    app.calls.filter(({ name }) => name === "previewAmendment").length,
    0,
  );
  assert.deepEqual(app.writes, []);
  for (const name of ["onset", "totals", "customer"] as const) {
    const card = within(cardElement(region, name));
    assert.ok(
      (card.getByRole("button", { name: /^Reveal answer/ }) as HTMLButtonElement)
        .disabled,
    );
    assert.ok(card.queryByText("Engine answer") === null);
  }
  const text = region.textContent!;
  assert.doesNotMatch(text, /[\u2014\u2013]/, "no em or en dashes in copy");
  assert.doesNotMatch(text, /\b(compliance|certification|first)\b/i);
  assert.equal(challengeApplies(app.reports.step, FAILURE_ID), true);
  assert.equal(challengeApplies(app.reports.step, "OTHER-CALIBRATION"), false);
});

test("without an investigation the failed Calibration panel adds no challenge section", () => {
  const app = fixture();
  const view = render(<Panel data={app.panel()} openIssue={() => {}} />);
  assert.ok(
    view.queryByRole("region", { name: "Test yourself" }) === null,
  );
  assert.ok(view.container.querySelector(".challenge") === null);
  assert.equal(app.calls.length, 0);
});

test("each revealed answer equals the engine result and no write resolver is invoked", async () => {
  const app = fixture();
  const before = app.panel();
  const beforeHash = before.report!.hash;
  const { region } = await openChallenge(app);
  const played = await playAll(region);

  const onsetReport = engineOnset(app);
  const expectedOnset = expectedOnsetAnswer(onsetReport);
  assert.deepEqual(expectedOnsetLots(onsetReport), ["GP-26Q3", "GP-26Q4"]);
  assert.equal(played.onsetText, expectedOnset);
  const beforeFlagged = app.reports.step.results.filter(flagged);
  const afterFlagged = onsetReport.results.filter(flagged);
  const cleared = beforeFlagged.filter(
    (row) => !afterFlagged.some((entry) => entry.measurementId === row.measurementId),
  );
  const cleanedInstruments = [...new Set(cleared.map((row) => row.instrumentId))].sort();
  const remainingLots = expectedOnsetLots(onsetReport);
  const remainingInstruments = [...new Set(afterFlagged.map((row) => row.instrumentId))].sort();
  const removedLots = expectedOnsetLots(app.reports.step).filter(
    (lot) => !remainingLots.includes(lot),
  );
  const expectedOnsetExplanation =
    `Under the 14 July onset, ${afterFlagged.length} results need review, down from ${beforeFlagged.length}. ` +
    `All ${cleared.length} previously flagged ${list(cleanedInstruments)} readings clear, taking ${list(removedLots)} off the list; ` +
    `${list(remainingLots)} still need review for ${list(remainingInstruments)}.`;
  assert.equal(
    played.onset.querySelector(".challenge-explanation")!.textContent,
    expectedOnsetExplanation,
  );
  assert.equal(
    played.onset.querySelector(".challenge-match")!.textContent,
    'You predicted "GP-26Q3 and GP-26Q4". That matches the engine.',
  );

  const comparison = engineExchange(app);
  const failure = computedFailure(comparison);
  const expectedTotals = expectedTotalsAnswer(failure);
  assert.equal(expectedTotals.changed, false);
  assert.equal(played.totalsText, expectedTotals.text);
  assert.equal(
    expectedTotals.text,
    "The totals stay the same: 49 conform, 8 fail, 8 indeterminate, 16 need review.",
  );
  const exchangeOutcomes = CHALLENGE_SWAP.map((id) => {
    const entry = comparison.exchanged!.find((item) => item.id === id)!;
    const result = entry.results.find((item) => item.failureId === FAILURE_ID)!;
    return `${id} turns from ${result.saved!.result.overall} into ${result.proposed!.result.overall}`;
  });
  assert.equal(
    played.totals.querySelector(".challenge-explanation")!.textContent,
    `${exchangeOutcomes.join(" and ")}, so the totals stay the same.`,
  );

  const customerRow = rowFor(failure, "Shipped customers needing review");
  const expectedCustomer = expectedCustomerAnswer(customerRow);
  assert.deepEqual(expectedCustomer.leaving, ["Fictional Customer B"]);
  assert.deepEqual(expectedCustomer.entering, []);
  assert.deepEqual(expectedCustomer.staying, ["Fictional Customer C"]);
  assert.equal(played.customerText, expectedCustomer.text);
  assert.equal(
    expectedCustomer.text,
    "Fictional Customer B leaves review. Fictional Customer C stays in review.",
  );
  const q2 = rowFor(failure, "GP-26Q2 flagged (shipped)");
  const q4 = rowFor(failure, "GP-26Q4 flagged (unshipped)");
  const expectedCustomerExplanation =
    `Shipped lot GP-26Q2 falls from ${q2.saved} flagged reading to ${q2.proposed}, which takes ${expectedCustomer.leaving[0]} off the list; ` +
    `unshipped lot GP-26Q4 rises from ${q4.saved} to ${q4.proposed} flagged readings, which does not change the customer list.`;
  assert.equal(
    played.customer.querySelector(".challenge-explanation")!.textContent,
    expectedCustomerExplanation,
  );
  assert.equal(
    played.customer.querySelector(".challenge-match")!.textContent,
    'You predicted "Fictional Customer B". That matches the engine.',
  );

  const writes = app.calls.filter(({ name }) => WRITE_RESOLVER.test(name));
  assert.deepEqual(writes, []);
  assert.deepEqual(app.writes, []);
  assert.ok(
    app.calls.every(({ name }) =>
      ["panelSnapshot", "onsetCandidates", "whatIf", "previewAmendment"].includes(
        name,
      ),
    ),
  );
  assert.deepEqual(
    app.calls.filter(({ name }) => name === "whatIf").map(({ payload }) => payload),
    [{ revision: before.revision, pinnedOnset: CHALLENGE_ONSET }],
  );
  assert.deepEqual(
    app.calls
      .filter(({ name }) => name === "previewAmendment")
      .map(({ payload }) => payload),
    [
      { revision: before.revision, exchange: [CHALLENGE_SWAP[0], CHALLENGE_SWAP[1]] },
    ],
    "cards 2 and 3 share one exchange preview",
  );
  assert.equal(app.panel().revision, before.revision);
  assert.equal(app.panel().report!.hash, beforeHash);
  const cardRegion = within(region);
  assert.ok(
    cardRegion.queryByRole("button", {
      name: /save|apply|import|hold|approve|notice/i,
    }) === null,
  );
});

test("a wrong prediction is marked against the engine and changing it updates the match line", async () => {
  const app = fixture();
  const { region } = await openChallenge(app);
  const card = cardElement(region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "Yes, more readings fail" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Reveal answer/ }));
  const answer = await revealedAnswer(card);
  const failure = computedFailure(engineExchange(app));
  assert.equal(answer, expectedTotalsAnswer(failure).text);
  const match = card.querySelector(".challenge-match")!;
  assert.equal(match.getAttribute("data-match"), "false");
  assert.equal(
    match.textContent,
    'You predicted "Yes, more readings fail". That does not match the engine.',
  );
  assert.equal(app.calls.filter(({ name }) => name === "previewAmendment").length, 1);
  fireEvent.click(
    view.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  assert.equal(match.getAttribute("data-match"), "true");
  assert.equal(
    match.textContent,
    'You predicted "No, the totals stay the same". That matches the engine.',
  );
  assert.equal(app.calls.filter(({ name }) => name === "previewAmendment").length, 1);
});

test("answers follow the current evidence after the corrected values are loaded", async () => {
  const app = fixture((measurements) => {
    for (const [id, value] of MASS_V3_CORRECTIONS) {
      const row = measurements.find((entry) => entry.id === id);
      assert.ok(row, `missing measurement ${id}`);
      row.value = value;
    }
  });
  const { region } = await openChallenge(app);
  const played = await playAll(region, "No customer leaves review");

  const onsetReport = engineOnset(app);
  assert.equal(played.onsetText, expectedOnsetAnswer(onsetReport));
  assert.equal(
    played.totalsText,
    expectedTotalsAnswer(computedFailure(engineExchange(app))).text,
  );
  const failure = computedFailure(engineExchange(app));
  const customerRow = rowFor(failure, "Shipped customers needing review");
  const expectedCustomer = expectedCustomerAnswer(customerRow);
  assert.deepEqual(expectedCustomer.leaving, []);
  assert.deepEqual(expectedCustomer.entering, ["Fictional Customer B"]);
  assert.deepEqual(expectedCustomer.staying, ["Fictional Customer C"]);
  assert.equal(played.customerText, expectedCustomer.text);
  assert.equal(
    played.customerText,
    "No customer leaves review. Fictional Customer B enters review. Fictional Customer C stays in review.",
  );
  const q2 = rowFor(failure, "GP-26Q2 flagged (shipped)");
  const q4 = rowFor(failure, "GP-26Q4 flagged (unshipped)");
  assert.equal(q2.saved, "0");
  assert.equal(q2.proposed, "1");
  assert.equal(
    played.customer.querySelector(".challenge-explanation")!.textContent,
    `Shipped lot GP-26Q2 rises from 0 flagged readings to ${q2.proposed}, which puts ${expectedCustomer.entering[0]} on the list; ` +
      `unshipped lot GP-26Q4 falls from ${q4.saved} to ${q4.proposed} flagged readings, which does not change the customer list.`,
  );
  assert.equal(
    played.customer.querySelector(".challenge-match")!.getAttribute("data-match"),
    "true",
    "no customer leaves review in the corrected evidence",
  );
});

test("a customer name with a comma stays one name in the customer answer", () => {
  const failure: Extract<FailureComparison, { rows: ComparisonRow[] }> = {
    failureId: FAILURE_ID,
    rows: [
      {
        kind: "outcome",
        label: "Shipped customers needing review",
        saved: "Acme, Inc., Fictional Customer C",
        proposed: "Fictional Customer C",
        changed: true,
      },
      {
        kind: "outcome",
        label: "GP-26Q2 flagged (shipped)",
        saved: "1",
        proposed: "0",
        changed: true,
      },
    ],
    consequence: true,
    renewal: false,
    unchanged: 0,
    alsoChanged: [],
    savedHash: "saved",
    proposedHash: "proposed",
    customers: {
      saved: ["Acme, Inc.", "Fictional Customer C"],
      proposed: ["Fictional Customer C"],
    },
  };
  const comparison: AmendmentComparison = {
    revision: "a".repeat(64),
    policy: "step",
    changed: [],
    exchanged: [],
    identical: 0,
    failures: [failure],
    unmatchedApprovals: [],
  };
  const saved = {
    customers: [
      { customer: "Acme, Inc.", lots: ["GP-26Q2"] },
      { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
    ],
    results: [],
  } as unknown as LookBackReport;
  const answer = customerAnswer(comparison, saved, FAILURE_ID);
  assert.ok(answer);
  assert.deepEqual(answer.leaving, ["Acme, Inc."]);
  assert.deepEqual(answer.entering, []);
  assert.deepEqual(answer.staying, ["Fictional Customer C"]);
  assert.equal(
    answer.answer,
    "Acme, Inc. leaves review. Fictional Customer C stays in review.",
  );
});

test("reset restores the start state with no request, and a late reply after reset is ignored", async () => {
  const app = fixture();
  const { view: firstView, region } = await openChallenge(app);
  await playAll(region);
  const callsBefore = app.calls.length;
  fireEvent.click(
    within(region).getByRole("button", { name: "Reset challenge" }),
  );
  const inputs = [...region.querySelectorAll<HTMLInputElement>("input")];
  assert.ok(inputs.length >= 10);
  assert.ok(inputs.every((input) => !input.checked));
  assert.equal(region.querySelectorAll(".challenge-answer").length, 0);
  for (const name of ["onset", "totals", "customer"] as const)
    assert.ok(
      (
        within(cardElement(region, name)).getByRole("button", {
          name: /^Reveal answer/,
        }) as HTMLButtonElement
      ).disabled,
    );
  assert.equal(app.calls.length, callsBefore);
  firstView.unmount();

  const delayed = fixture();
  const request = delayed.client.request.bind(delayed.client);
  let release: (() => void) | undefined;
  delayed.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "previewAmendment")
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    return request<T>(name, payload);
  };
  const second = await openChallenge(delayed);
  const card = cardElement(second.region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Reveal answer/ }));
  assert.ok(view.getByText("Computing the engine answer…"));
  fireEvent.click(
    within(second.region).getByRole("button", { name: "Reset challenge" }),
  );
  assert.ok(card.querySelector(".challenge-answer") === null);
  assert.ok(release, "the delayed exchange request started");
  await act(async () => {
    release!();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.ok(card.querySelector(".challenge-answer") === null);
  assert.ok(view.queryByText("Computing the engine answer…") === null);
  assert.equal(
    delayed.calls.filter(({ name }) => name === "previewAmendment").length,
    1,
  );
  assert.ok(
    (view.getByRole("radio", { name: "No, the totals stay the same" }) as HTMLInputElement)
      .checked === false,
  );
});

test("the keyboard path selects predictions, reveals answers and resets with native controls", async () => {
  const app = fixture();
  const { region } = await openChallenge(app);
  const controls = [...region.querySelectorAll<HTMLElement>("input, button")];
  assert.ok(controls.every((control) => control.tabIndex >= 0));
  assert.equal(region.querySelectorAll("[tabindex]").length, 0);
  const inputs = [...region.querySelectorAll<HTMLInputElement>("input")];
  assert.ok(
    inputs.every((input) => (input.labels?.length ?? 0) === 1),
    "every prediction control has a label",
  );
  for (const name of ["totals", "customer"] as const) {
    const radios = [
      ...cardElement(region, name).querySelectorAll<HTMLInputElement>(
        'input[type="radio"]',
      ),
    ];
    assert.ok(radios.length >= 3);
    assert.equal(new Set(radios.map((radio) => radio.name)).size, 1);
    assert.ok(radios.every((radio) => radio.name.length > 0));
  }

  /** Dispatches a key and applies the browser default for native controls we use. */
  function pressKey(control: HTMLElement, key: " " | "Enter") {
    control.focus();
    assert.ok(document.activeElement === control);
    const event = new dom.window.KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    const allowed = control.dispatchEvent(event);
    assert.equal(allowed, true, `no handler cancels native ${key === " " ? "Space" : key}`);
    if (event.defaultPrevented) return;
    if (control.tagName === "INPUT" || control.tagName === "BUTTON")
      fireEvent.click(control);
  }

  const onset = cardElement(region, "onset");
  const onsetView = within(onset);
  const q3 = onsetView.getByRole("checkbox", { name: "GP-26Q3" });
  const q4 = onsetView.getByRole("checkbox", { name: "GP-26Q4" });
  pressKey(q3, " ");
  pressKey(q4, " ");
  assert.equal((q3 as HTMLInputElement).checked, true);
  assert.equal((q4 as HTMLInputElement).checked, true);
  const onsetReveal = onsetView.getByRole("button", { name: /^Reveal answer/ });
  pressKey(onsetReveal, "Enter");
  assert.equal(await revealedAnswer(onset), expectedOnsetAnswer(engineOnset(app)));
  assert.ok(document.activeElement === onsetReveal, "focus stays on the reveal control");

  const totals = cardElement(region, "totals");
  const totalsView = within(totals);
  pressKey(
    totalsView.getByRole("radio", { name: "No, the totals stay the same" }),
    " ",
  );
  const totalsReveal = totalsView.getByRole("button", { name: /^Reveal answer/ });
  pressKey(totalsReveal, "Enter");
  assert.equal(
    await revealedAnswer(totals),
    expectedTotalsAnswer(computedFailure(engineExchange(app))).text,
  );
  assert.ok(document.activeElement === totalsReveal);

  const customer = cardElement(region, "customer");
  const customerView = within(customer);
  pressKey(
    customerView.getByRole("radio", { name: "Fictional Customer B" }),
    " ",
  );
  const customerReveal = customerView.getByRole("button", { name: /^Reveal answer/ });
  pressKey(customerReveal, "Enter");
  assert.equal(
    await revealedAnswer(customer),
    expectedCustomerAnswer(
      rowFor(
        computedFailure(engineExchange(app)),
        "Shipped customers needing review",
      ),
    ).text,
  );
  assert.ok(document.activeElement === customerReveal);

  const reset = within(region).getByRole("button", { name: "Reset challenge" });
  pressKey(reset, "Enter");
  assert.ok(document.activeElement === reset);
  assert.equal(region.querySelectorAll(".challenge-answer").length, 0);
  assert.ok(
    [...region.querySelectorAll<HTMLInputElement>("input")].every(
      (input) => !input.checked,
    ),
  );
});

test("a failed reveal shows an alert beside the prediction and keeps the other cards usable", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "previewAmendment") throw new Error("Preview unavailable");
    return request<T>(name, payload);
  };
  const { region } = await openChallenge(app);
  const card = cardElement(region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Reveal answer/ }));
  assert.match((await view.findByRole("alert")).textContent!, /Preview unavailable/);
  assert.ok(card.querySelector(".challenge-answer") === null);
  const onset = cardElement(region, "onset");
  fireEvent.click(within(onset).getByRole("checkbox", { name: "GP-26Q3" }));
  fireEvent.click(within(onset).getByRole("button", { name: /^Reveal answer/ }));
  assert.equal(await revealedAnswer(onset), expectedOnsetAnswer(engineOnset(app)));
});

test("totalsAnswer reports changed counts from a comparison whose rows move", () => {
  const rows: ComparisonRow[] = [
    { kind: "outcome", label: "Still conforms", saved: "49", proposed: "48", changed: true },
    { kind: "outcome", label: "Now fails", saved: "8", proposed: "9", changed: true },
    { kind: "outcome", label: "Indeterminate", saved: "8", proposed: "8", changed: false },
    { kind: "outcome", label: "Measurements needing review", saved: "16", proposed: "17", changed: true },
    { kind: "outcome", label: "Shipped customers needing review", saved: "None", proposed: "None", changed: false },
  ];
  const synthetic: AmendmentComparison = {
    revision: "a".repeat(64),
    policy: "step",
    changed: [],
    exchanged: [],
    identical: 69,
    failures: [
      {
        failureId: FAILURE_ID,
        rows,
        consequence: true,
        renewal: false,
        unchanged: 69,
        alsoChanged: [],
        savedHash: "saved",
        proposedHash: "proposed",
        customers: { saved: [], proposed: [] },
      },
    ],
    unmatchedApprovals: [],
  };
  const result = totalsAnswer(synthetic, FAILURE_ID);
  assert.ok(result);
  assert.equal(result.changed, true);
  assert.deepEqual(result.keys, ["fail", "other"]);
  assert.equal(
    result.answer,
    "The totals change: conform 49 to 48, fail 8 to 9, indeterminate 8 to 8, review 16 to 17.",
  );
  assert.equal(
    result.explanation,
    "The changed totals are Still conforms from 49 to 48, Now fails from 8 to 9, Measurements needing review from 16 to 17.",
  );
});

test("cards 2 and 3 read the comparison for the panel's own calibration when another failed calibration is listed first", async () => {
  const app = fixture(undefined, { otherFailureFirst: true });
  assert.deepEqual(
    app.snapshot.failures.map(({ id }) => id),
    [OTHER_FAILURE, FAILURE_ID],
  );
  const comparison = engineExchange(app);
  assert.deepEqual(
    comparison.failures.map(({ failureId }) => failureId),
    [OTHER_FAILURE, FAILURE_ID],
  );
  const own = computedFailure(comparison, FAILURE_ID);
  const other = computedFailure(comparison, OTHER_FAILURE);
  assert.notEqual(
    rowFor(other, "Still conforms").proposed,
    rowFor(own, "Still conforms").proposed,
    "the other failed calibration has different totals",
  );
  const { region } = await openChallenge(app);

  const totalsCard = cardElement(region, "totals");
  const totalsView = within(totalsCard);
  fireEvent.click(
    totalsView.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(totalsView.getByRole("button", { name: /^Reveal answer/ }));
  const totalsText = await revealedAnswer(totalsCard);
  assert.equal(totalsText, expectedTotalsAnswer(own).text);
  assert.notEqual(totalsText, expectedTotalsAnswer(other).text);

  const customerCard = cardElement(region, "customer");
  const customerView = within(customerCard);
  fireEvent.click(
    customerView.getByRole("radio", { name: "Fictional Customer B" }),
  );
  fireEvent.click(customerView.getByRole("button", { name: /^Reveal answer/ }));
  const customerText = await revealedAnswer(customerCard);
  assert.equal(
    customerText,
    expectedCustomerAnswer(
      rowFor(own, "Shipped customers needing review"),
    ).text,
  );
  assert.equal(
    customerText,
    "Fictional Customer B leaves review. Fictional Customer C stays in review.",
  );
  assert.equal(
    app.calls.filter(({ name }) => name === "previewAmendment").length,
    1,
  );

  // Exchange outcomes tagged for another failure are never borrowed.
  const foreign = structuredClone(comparison);
  for (const entry of foreign.exchanged ?? [])
    for (const result of entry.results) result.failureId = OTHER_FAILURE;
  const isolated = totalsAnswer(foreign, FAILURE_ID);
  assert.ok(isolated);
  assert.equal(
    isolated.explanation,
    "Neither swapped reading changes its verdict or review flag, so the totals stay the same.",
  );
});

test("an exchange preview without the panel's comparison shows an honest alert", async () => {
  const app = fixture();
  const comparison = engineExchange(app);
  assert.equal(
    totalsAnswer(
      {
        ...comparison,
        failures: comparison.failures.filter(
          ({ failureId }) => failureId !== FAILURE_ID,
        ),
      },
      FAILURE_ID,
    ),
    undefined,
  );
  assert.equal(
    totalsAnswer(
      { ...comparison, failures: [{ failureId: FAILURE_ID, error: "refused" }] },
      FAILURE_ID,
    ),
    undefined,
  );
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    const value = await request<T>(name, payload);
    if (name !== "previewAmendment") return value;
    return {
      ...(value as AmendmentComparison),
      failures: (value as AmendmentComparison).failures.filter(
        ({ failureId }) => failureId !== FAILURE_ID,
      ),
    } as T;
  };
  const { region } = await openChallenge(app);
  const card = cardElement(region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Reveal answer/ }));
  const alert = await view.findByRole("alert");
  assert.equal(
    alert.textContent,
    `The exchange preview did not include a comparison for ${FAILURE_ID}.`,
  );
  assert.ok(card.querySelector(".challenge-answer") === null);
});

test("Reveal keeps focus and an enabled control while pending, with a matching accessible name", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  let finish: (() => void) | undefined;
  let previews = 0;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "previewAmendment") {
      previews++;
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
    }
    return request<T>(name, payload);
  };
  const { region } = await openChallenge(app);
  const card = cardElement(region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  const button = view.getByRole("button", {
    name: "Reveal answer: swap the two readings",
  }) as HTMLButtonElement;
  button.focus();
  fireEvent.click(button);
  assert.ok(
    document.activeElement === button,
    "focus stays on Reveal while pending",
  );
  assert.equal(button.disabled, false, "the pending control is not disabled");
  assert.equal(button.getAttribute("aria-disabled"), "true");
  assert.equal(button.textContent, "Revealing…");
  assert.equal(
    button.getAttribute("aria-label"),
    "Revealing answer: swap the two readings",
  );
  assert.ok(
    view.getByRole("button", {
      name: "Revealing answer: swap the two readings",
    }) === button,
  );
  fireEvent.click(button);
  assert.equal(previews, 1, "a second click while pending is ignored");
  assert.ok(finish, "the exchange request started");
  await act(async () => {
    finish!();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await revealedAnswer(card);
  assert.ok(
    document.activeElement === button,
    "focus stays on Reveal after the answer",
  );
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-disabled"), "false");
  assert.equal(button.textContent, "Reveal answer");
  assert.equal(
    button.getAttribute("aria-label"),
    "Reveal answer: swap the two readings",
  );
  assert.ok(
    view.getByRole("button", {
      name: "Reveal answer: swap the two readings",
    }) === button,
  );
});

test("a stale exchange revision is refused and the card shows no answer", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    const value = await request<T>(name, payload);
    if (name === "previewAmendment")
      return {
        ...(value as AmendmentComparison),
        revision: "b".repeat(64),
      } as T;
    return value;
  };
  const { region } = await openChallenge(app);
  const card = cardElement(region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Reveal answer/ }));
  const alert = await view.findByRole("alert");
  assert.equal(
    alert.textContent,
    "The lab changed. Reload before previewing the exchange.",
  );
  assert.ok(card.querySelector(".challenge-answer") === null);
  const button = view.getByRole("button", {
    name: "Reveal answer: swap the two readings",
  }) as HTMLButtonElement;
  assert.equal(button.disabled, false);
  assert.equal(button.getAttribute("aria-disabled"), "false");
});

test("cards 2 and 3 share one exchange preview and Reset clears it", async () => {
  const app = fixture();
  const { region } = await openChallenge(app);
  const totalsCard = cardElement(region, "totals");
  const totalsView = within(totalsCard);
  fireEvent.click(
    totalsView.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(totalsView.getByRole("button", { name: /^Reveal answer/ }));
  await revealedAnswer(totalsCard);
  assert.equal(
    app.calls.filter(({ name }) => name === "previewAmendment").length,
    1,
  );
  const customerCard = cardElement(region, "customer");
  const customerView = within(customerCard);
  fireEvent.click(
    customerView.getByRole("radio", { name: "Fictional Customer B" }),
  );
  fireEvent.click(customerView.getByRole("button", { name: /^Reveal answer/ }));
  await revealedAnswer(customerCard);
  assert.equal(
    app.calls.filter(({ name }) => name === "previewAmendment").length,
    1,
    "the second card reuses the comparison",
  );
  fireEvent.click(
    within(region).getByRole("button", { name: "Reset challenge" }),
  );
  fireEvent.click(
    totalsView.getByRole("radio", { name: "No, the totals stay the same" }),
  );
  fireEvent.click(totalsView.getByRole("button", { name: /^Reveal answer/ }));
  await revealedAnswer(totalsCard);
  assert.equal(
    app.calls.filter(({ name }) => name === "previewAmendment").length,
    2,
    "Reset clears the shared comparison",
  );
});

test("totalsAnswer derives keys and release-acceptance changes from the full comparison", () => {
  const row = (label: string, saved: string, proposed: string): ComparisonRow => ({
    kind: "outcome",
    label,
    saved,
    proposed,
    changed: saved !== proposed,
  });
  const both = totalsAnswer(
    syntheticComparison([
      row("Still conforms", "48", "49"),
      row("Now fails", "8", "9"),
      row("Indeterminate", "9", "8"),
      row("Measurements needing review", "16", "16"),
    ]),
    FAILURE_ID,
  );
  assert.ok(both);
  assert.equal(both.changed, true);
  assert.deepEqual(both.keys, ["fail", "conform"]);
  assert.equal(both.answer, "The totals change: conform 48 to 49, fail 8 to 9, indeterminate 9 to 8, review 16 to 16.");

  const release = totalsAnswer(
    syntheticComparison([
      row("Still conforms", "49", "49"),
      row("Now fails", "8", "8"),
      row("Indeterminate", "8", "8"),
      row("Not made worse", "3", "2"),
      row("Not accepted at release", "1", "2"),
      row("Measurements needing review", "16", "16"),
    ]),
    FAILURE_ID,
  );
  assert.ok(release);
  assert.equal(release.changed, true);
  assert.deepEqual(release.keys, ["other"]);
  assert.equal(
    release.answer,
    "The totals change: conform 49 to 49, fail 8 to 8, indeterminate 8 to 8, not made worse 3 to 2, not accepted at release 1 to 2, review 16 to 16.",
  );
  assert.equal(
    release.explanation,
    "The changed totals are Not made worse from 3 to 2, Not accepted at release from 1 to 2.",
  );
  assert.deepEqual(release.totals["Not made worse"], { saved: 3, proposed: 2 });
  assert.deepEqual(release.totals["Not accepted at release"], { saved: 1, proposed: 2 });
});

test("the totals card offers the other-change option and matches a release-acceptance change", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const row = (label: string, saved: string, proposed: string): ComparisonRow => ({
    kind: "outcome",
    label,
    saved,
    proposed,
    changed: saved !== proposed,
  });
  const comparison = syntheticComparison([
    row("Still conforms", "49", "49"),
    row("Now fails", "8", "8"),
    row("Indeterminate", "8", "8"),
    row("Not made worse", "3", "2"),
    row("Not accepted at release", "1", "2"),
    row("Measurements needing review", "16", "16"),
  ]);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "previewAmendment")
      return { ...comparison, revision: app.snapshot.revision } as T;
    return request<T>(name, payload);
  };
  const { region } = await openChallenge(app);
  const card = cardElement(region, "totals");
  const view = within(card);
  fireEvent.click(
    view.getByRole("radio", { name: "Yes, the totals change in another way" }),
  );
  fireEvent.click(view.getByRole("button", { name: /^Reveal answer/ }));
  assert.equal(
    await revealedAnswer(card),
    "The totals change: conform 49 to 49, fail 8 to 8, indeterminate 8 to 8, not made worse 3 to 2, not accepted at release 1 to 2, review 16 to 16.",
  );
  const match = card.querySelector(".challenge-match")!;
  assert.equal(match.getAttribute("data-match"), "true");
  assert.equal(
    match.textContent,
    'You predicted "Yes, the totals change in another way". That matches the engine.',
  );
});

test("onsetAnswer says which lots newly need review and which stay", () => {
  const row = (
    measurementId: string,
    lot: string,
    instrumentId: string,
    flagged: boolean,
  ) =>
    ({
      measurementId,
      lot,
      instrumentId,
      overall: flagged ? "now fails" : "still conforms",
    }) as unknown as Measurement;
  const saved = {
    results: [
      row("A1", "LOT-A", "BAL-01", true),
      row("B1", "LOT-B", "BAL-02", false),
    ],
    lots: [{ lot: "LOT-A" }, { lot: "LOT-B" }],
  } as unknown as LookBackReport;
  const preview = {
    results: [
      row("A1", "LOT-A", "BAL-01", true),
      row("B1", "LOT-B", "BAL-02", true),
    ],
    lots: [{ lot: "LOT-A" }, { lot: "LOT-B" }],
  } as unknown as LookBackReport;
  const result = onsetAnswer(saved, preview);
  assert.deepEqual(result.beforeLots, ["LOT-A"]);
  assert.deepEqual(result.lots, ["LOT-A", "LOT-B"]);
  assert.equal(
    result.answer,
    "LOT-A and LOT-B need review under the 14 July onset.",
  );
  assert.equal(
    result.explanation,
    "Under the 14 July onset, 2 results need review, up from 1. 1 previously unflagged BAL-02 reading starts needing review, putting LOT-B on the list; LOT-B now needs review for BAL-02; LOT-A still needs review for BAL-01.",
  );
});

test("Test yourself is a collapsed disclosure after containment and evidence, and before the impact record", async () => {
  const app = fixture();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  const disclosure = view.container.querySelector<HTMLDetailsElement>(
    "section.challenge > details",
  );
  assert.ok(disclosure);
  assert.equal(disclosure.open, false, "collapsed by default");
  assert.equal(disclosure.querySelector("summary")!.textContent, "Show the challenge");
  const heading = view.getByRole("heading", { name: "Test yourself" });
  assert.ok(heading.closest("summary") === null, "the heading sits outside the summary control");
  assert.ok(disclosure.querySelector("summary h2, summary h3") === null);
  const containment = view.getByRole("heading", { name: "Lots and customers" });
  const evidence = view.getByText("Evidence and assumptions");
  const impact = view.getByRole("heading", {
    name: "Impact assessment record",
  });
  const before = (first: Node, second: Node) =>
    Boolean(
      first.compareDocumentPosition(second) &
        dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );
  assert.ok(before(containment, disclosure), "after Lots and customers");
  assert.ok(before(evidence, disclosure), "after Evidence and assumptions");
  assert.ok(before(disclosure, impact), "before Impact assessment record");
});

test("Challenge heading levels follow the panel heading context", () => {
  const app = fixture();
  const view = render(
    <Challenge
      client={app.client}
      revision={app.snapshot.revision}
      busy={false}
      report={app.reports.step}
      calibrationId={FAILURE_ID}
      heading="h2"
    />,
  );
  const disclosure = view.container.querySelector("details")!;
  const heading = view.getByRole("heading", { name: "Test yourself" });
  assert.equal(heading.tagName, "H3");
  assert.ok(heading.closest("details") === null, "the heading precedes the disclosure, not inside it");
  fireEvent.click(disclosure.querySelector("summary")!);
  for (const title of [
    "1. Move the onset to 14 July",
    "2. Swap two readings",
    "3. Who leaves the review list?",
  ])
    assert.equal(
      view.getByRole("heading", { name: title }).tagName,
      "H4",
    );
});

test("the Lab Look-back tab does not show the Test yourself exercise", async () => {
  const app = fixture();
  const data = labView(app.snapshot);
  const client: Client = {
    async request<T>(name: string): Promise<T> {
      if (name === "labSnapshot") return data as T;
      if (name === "onsetCandidates")
        return { onsetCandidates: [], checkProposals: [] } as T;
      throw new Error(`Unexpected resolver call: ${name}`);
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  const view = await act(async () =>
    render(<App mode="lab" client={client} />),
  );
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 2 });
  assert.ok(view.queryByText("Test yourself") === null);
  assert.ok(view.container.querySelector(".challenge") === null);
});

test("the challenge styling sits on the labelled section, not the inner details", () => {
  const css = readFileSync(
    new URL("../../../../ui/src/styles.css", import.meta.url),
    "utf8",
  );
  const base = css.match(/\.challenge\s*\{([^}]*)\}/);
  assert.ok(base, "missing base rule for .challenge");
  assert.match(base[1], /margin-top:\s*28px/);
  assert.match(base[1], /border-top:\s*1px solid var\(--line\)/);
  assert.match(base[1], /padding-top:\s*20px/);
  const summary = css.match(/\.challenge > details > summary\s*\{([^}]*)\}/);
  assert.ok(summary, "missing .challenge > details > summary rule");
  assert.match(summary[1], /color:\s*var\(--ink\)/);
  assert.doesNotMatch(css, /\.challenge > details > summary h2/);
  assert.doesNotMatch(css, /\.challenge > summary/);
});

test("the challenge grid is three columns at 1440 px and stacks at 375 px", () => {
  const css = readFileSync(
    new URL("../../../../ui/src/styles.css", import.meta.url),
    "utf8",
  );
  const base = css.match(/\.challenge-grid\s*\{([^}]*)\}/);
  assert.ok(base, "missing base rule for .challenge-grid");
  assert.match(base[1], /display:\s*grid/);
  assert.match(
    base[1],
    /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
  );
  const stack = css.match(
    /@media\s*\(max-width:\s*(\d+)px\)\s*\{\s*\.challenge-grid\s*\{([^}]*)\}/,
  );
  assert.ok(stack, "missing narrow layout rule for .challenge-grid");
  assert.ok(Number(stack[1]) >= 600 && Number(stack[1]) <= 900);
  assert.match(stack[2], /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  const card = css.match(/\.challenge-card\s*\{([^}]*)\}/);
  assert.ok(card, "missing rule for .challenge-card");
  assert.match(card[1], /min-width:\s*0/);
  assert.match(card[1], /overflow-wrap:\s*anywhere/);
});

test("the Challenge component exports the shared challenge constants", () => {
  assert.equal(CHALLENGE_ONSET, "2026-07-14T09:00:00.000Z");
  assert.equal(CHALLENGE_ONSET, MASS_V3_JULY_ONSET);
  assert.deepEqual([...CHALLENGE_SWAP], ["GP-BAL01-03", "GP-BAL01-20"]);
  assert.equal(typeof Challenge, "function");
});

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Measurement } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import {
  compareAmendment,
  MATERIALITY as GATE_MATERIALITY,
  type AmendmentComparison,
  type ComparisonRow,
} from "../../src/amend.ts";
import type { ContainmentRecord } from "../../src/containment.ts";
import type { MappedRecord } from "../../src/database.ts";
import {
  labView,
  sampleRecords,
  type LabSnapshot,
  type LabView,
} from "../../src/service.ts";
import { Amendment, MATERIALITY } from "../src/Amendment.tsx";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import { Lab } from "../src/Lab.tsx";
import { LookBack } from "../src/Panel.tsx";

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

/**
 * Each preview runs the real engine against the whole sample in this process.
 * Under parallel load it takes several seconds, so waits that depend on a
 * comparison allow more than the default one second.
 */
const COMPARISON_WAIT = { timeout: 15_000 };

const V3 = SAMPLES["mass-v3"];
const HEADER = "id,instrumentId,at,value,lot";
const HERO_PREVIEW_SENTENCE =
  "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.";
const FIGURE_PREVIEW_SENTENCE =
  "Verdict totals are unchanged: 50 still conforms, 7 now fails, 8 indeterminate; 15 results need review. No customer enters or leaves review. Fictional Customer A stays in review. GP-26Q1 rises from 2 to 3.";

/** A comparison with its own figures, to prove the sentence reads the rows. */
function syntheticComparison(
  edit: (rows: ComparisonRow[]) => ComparisonRow[] = (rows) => rows,
): AmendmentComparison {
  const row = (label: string, saved: string, proposed: string): ComparisonRow => ({
    kind: "outcome",
    label,
    saved,
    proposed,
    changed: saved !== proposed,
  });
  return {
    revision: "a".repeat(64),
    policy: "step",
    changed: [
      {
        id: "GP-SYN-01",
        instrumentId: "REF-100G",
        lot: "GP-26Q1",
        recorded: {
          unit: "mg",
          lower: 99900,
          upper: 100100,
          U: 13,
          k: 2,
          decisionRule: { kind: "guarded", guardBand: 0.2 },
        },
        original: { value: 100034, at: "2026-07-14T09:00:00.000Z" },
        corrected: { value: 100035, at: "2026-07-14T09:00:00.000Z" },
        results: [],
      },
    ],
    identical: 0,
    failures: [
      {
        failureId: "CAL-SYN",
        rows: edit([
          row("Still conforms", "50", "50"),
          row("Now fails", "7", "7"),
          row("Indeterminate", "8", "8"),
          row("Measurements needing review", "15", "15"),
          row(
            "Shipped customers needing review",
            "Fictional Customer A",
            "Fictional Customer A",
          ),
          row("GP-26Q1 flagged (unshipped)", "2", "3"),
          row("GP-26Q3 flagged (shipped)", "4", "3"),
        ]),
        consequence: true,
        renewal: false,
        unchanged: 1,
        alsoChanged: [],
        savedHash: "a".repeat(64),
        proposedHash: "b".repeat(64),
        customers: {
          saved: ["Fictional Customer A"],
          proposed: ["Fictional Customer A"],
        },
      },
    ],
    unmatchedApprovals: [],
  };
}

/** The mass-v3 notebook, selected explicitly, with a current second-person approval on Q4. */
function fixture(comparisonReady = Promise.resolve()) {
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    ready: true,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const base = V3.lab();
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
      measurements: base.measurements,
      checks: base.checks,
    },
    failures: [
      {
        id: V3.failureId,
        issueId: records.find((entry) => entry.record.data.id === V3.failureId)!
          .issueId!,
      },
    ],
  };
  const data = labView(snapshot);
  const assessment = data.lookBacks[0];
  assert(assessment && "report" in assessment);
  const { report } = assessment;
  const q4 = records.find(
    (entry) =>
      entry.record.kind === "lot" && entry.record.data.id === "GP-26Q4",
  )!.issueId!;
  const holds = new Map<string, ContainmentRecord>([
    [
      q4,
      {
        version: 1,
        lotId: "GP-26Q4",
        lotIssueId: q4,
        hold: {
          calibrationIssueId: snapshot.failures[0].issueId,
          hash: report.hash,
          revision: snapshot.revision,
          calculationSemanticsVersion: report.calculationSemanticsVersion,
          generation: "g1",
          by: "person-a",
          signer: "person-b",
          ready: true,
        },
      },
    ],
  ]);
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const saved: Measurement[][] = [];
  const client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      calls.push({ name, payload: structuredClone(payload) });
      if (name !== "previewAmendment") throw new Error(`Unexpected ${name}`);
      if (payload!.revision !== snapshot.revision)
        throw new Error(
          "The lab changed. Reload before previewing the amendment.",
        );
      await comparisonReady;
      if (payload?.exchange !== undefined)
        return compareAmendment(
          snapshot,
          payload.exchange,
          holds,
          undefined,
          "exchange",
        ) as T;
      return compareAmendment(snapshot, payload!.rows, holds) as T;
    },
  } as Client;
  const props = (value: LabView = data) => ({
    data: value,
    busy: false,
    epoch: 0,
    onDirty() {},
    async saveRecord() {},
    async saveMeasurements(rows: Measurement[]) {
      saved.push(rows);
    },
    openIssue() {},
    client,
  });
  return { snapshot, data, calls, saved, props, holds };
}

const reading = (snapshot: LabSnapshot, id: string) =>
  snapshot.lab.measurements.find((row) => row.id === id)!;
const swapCsv = (snapshot: LabSnapshot, a: string, b: string) => {
  const first = reading(snapshot, a);
  const second = reading(snapshot, b);
  return [
    HEADER,
    `${a},${first.instrumentId},${first.at},${second.value},${first.lot}`,
    `${b},${second.instrumentId},${second.at},${first.value},${second.lot}`,
  ].join("\n");
};

async function preview(view: ReturnType<typeof render>, csv: string) {
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: { value: csv },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  return view.findByRole(
    "heading",
    { name: "Saved evidence vs Proposed evidence" },
    COMPARISON_WAIT,
  );
}

const cells = (view: ReturnType<typeof render>, label: string) =>
  within(view.getByRole("row", { name: new RegExp(`^${label}`) }))
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

test("the mass-v3 corrected export shows saved against proposed evidence before anything is saved", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  await preview(view, swapCsv(app.snapshot, "GP-BAL01-03", "GP-BAL01-20"));
  assert.deepEqual(cells(view, "Still conforms"), ["49", "49"]);
  assert.deepEqual(cells(view, "Now fails"), ["8", "8"]);
  assert.deepEqual(cells(view, "Indeterminate"), ["8", "8"]);
  assert.deepEqual(cells(view, "Measurements needing review"), ["16", "16"]);
  assert.deepEqual(cells(view, "Shipped customers needing review"), [
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer C",
  ]);
  assert.deepEqual(cells(view, "GP-26Q2 flagged"), ["1", "0"]);
  assert.deepEqual(cells(view, "GP-26Q4 flagged"), ["7", "8"]);
  assert.deepEqual(cells(view, "Existing GP-26Q4 approval"), [
    "Current",
    "Requires renewed review",
  ]);
  assert(
    view
      .getByRole("row", { name: /^GP-26Q2 flagged/ })
      .classList.contains("amend-changed"),
  );
  assert(
    !view
      .getByRole("row", { name: /^Still conforms/ })
      .classList.contains("amend-changed"),
  );
  assert(view.getByText(HERO_PREVIEW_SENTENCE));
  assert.ok(
    view.queryByText("This correction changes the consequences marked above.") ===
      null,
  );
  assert(view.getByText(new RegExp(`${MATERIALITY}\\.`)));

  for (const id of ["GP-BAL01-03", "GP-BAL01-20"])
    assert.equal(
      view.getAllByRole("button", { name: new RegExp(`^${id} `) }).length,
      1,
    );
  fireEvent.click(view.getByRole("button", { name: /^GP-BAL01-03 / }));
  const detail = view.getByRole("heading", {
    name: "GP-BAL01-03",
  }).parentElement!;
  assert.match(detail.textContent!, /100,034 mg at 2026-06-25T09:00:00\.000Z/);
  assert.match(detail.textContent!, /100,015 mg at 2026-06-25T09:00:00\.000Z/);
  assert.match(detail.textContent!, /GP-26Q2/);
  assert.match(detail.textContent!, /REF-100G → BAL-01/);
  assert.match(detail.textContent!, /Guarded, band/);
  assert.deepEqual(
    within(detail)
      .getByRole("row", { name: /^Outcome/ })
      .textContent!.replace(/^Outcome/, ""),
    "now failsstill conforms",
  );
  const comparator = view.getByRole("button", {
    name: /^Unchanged comparator: GP-BAL01-/,
  });
  fireEvent.click(comparator);
  assert.match(view.getByText(/Same result in both/).textContent!, /62 other/);
  assert.equal(app.saved.length, 0);
  assert.deepEqual(
    app.calls.map((call) => call.name),
    ["previewAmendment"],
  );
});

test("the corrected export preview pins the unchanged-totals sentence above the consequence table", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  await preview(view, swapCsv(app.snapshot, "GP-BAL01-03", "GP-BAL01-20"));
  const summary = view.getByText(HERO_PREVIEW_SENTENCE);
  assert.equal(summary.className, "amend-verdict");
  assert.ok(
    view
      .getByRole("table", { name: /Consequences for/ })
      .compareDocumentPosition(summary) & 4,
  );
});

test("the one-click exchange preview pins the same unchanged-totals sentence", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  fireEvent.click(challenge.getByRole("button", { name: "Preview 03 ↔ 20" }));
  await challenge.findByRole(
    "heading",
    { name: "Saved evidence vs Proposed evidence" },
    COMPARISON_WAIT,
  );
  assert(challenge.getByText(HERO_PREVIEW_SENTENCE));
});

test("a correction that moves the verdict totals keeps the old consequence sentence", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  const corrected = reading(app.snapshot, "GP-BAL01-03");
  await preview(
    view,
    `${HEADER}\n${corrected.id},${corrected.instrumentId},${corrected.at},100015,${corrected.lot}`,
  );
  assert.deepEqual(cells(view, "Still conforms"), ["49", "50"]);
  assert.deepEqual(cells(view, "Now fails"), ["8", "7"]);
  assert(
    view.getByText("This correction changes the consequences marked above."),
  );
  assert.ok(view.queryByText(/Verdict totals are unchanged/) === null);
});

test("the unchanged-totals sentence reads every figure from the comparison rows", () => {
  const view = render(<Amendment comparison={syntheticComparison()} />);
  const summary = view.getByText(FIGURE_PREVIEW_SENTENCE);
  assert.equal(summary.className, "amend-verdict");
  assert.ok(
    view.queryByText(
      "This correction changes the consequences marked above.",
    ) === null,
  );
});

for (const missing of ["Still conforms", "Now fails", "Indeterminate"]) {
  test(`a comparison missing its ${missing} row shows no unchanged-totals sentence`, () => {
    const comparison = syntheticComparison((rows) =>
      rows.filter((row) => row.label !== missing),
    );
    const view = render(<Amendment comparison={comparison} />);
    assert(
      view.getByText("This correction changes the consequences marked above."),
    );
    assert.ok(view.queryByText(/Verdict totals are unchanged/) === null);
  });
}

test("the three one-click exchanges reveal both verdicts and consequences only after preview", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  assert.ok(
    challenge.queryByText(/now fails|indeterminate|still conforms/i) === null,
  );
  const options = [
    ["18", "now fails", "Fictional Customer B, Fictional Customer C"],
    ["14", "indeterminate", "Fictional Customer B, Fictional Customer C"],
    ["20", "still conforms", "Fictional Customer C"],
  ];
  for (const [other, verdict, customers] of options) {
    fireEvent.click(
      challenge.getByRole("button", { name: `Preview 03 ↔ ${other}` }),
    );
    const reading = await challenge.findByRole(
      "button",
      { name: /^GP-BAL01-03 / },
      COMPARISON_WAIT,
    );
    assert(
      reading.compareDocumentPosition(
        challenge.getByRole("table", { name: /Consequences for/ }),
      ) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    );
    assert.match(reading.textContent!, new RegExp(`now fails → ${verdict}`));
    assert.match(
      challenge.getByRole("button", { name: new RegExp(`^GP-BAL01-${other} `) })
        .textContent!,
      /→.*→/,
    );
    assert.deepEqual(cells(view, "Still conforms"), ["49", "49"]);
    assert.deepEqual(cells(view, "Now fails"), ["8", "8"]);
    assert.deepEqual(cells(view, "Indeterminate"), ["8", "8"]);
    assert.equal(cells(view, "Shipped customers needing review")[1], customers);
    assert.equal(
      cells(view, "Existing GP-26Q4 approval")[1],
      "Requires renewed review",
    );
    assert.match(
      challenge.getByText("Flagged measurement IDs").parentElement!
        .textContent!,
      /GP-BAL01-/,
    );
    assert.ok(
      challenge.queryByRole("button", { name: /import|apply|save/i }) === null,
    );
  }
  assert.equal(
    (view.getByLabelText("CSV contents") as HTMLTextAreaElement).value,
    "",
  );
  assert.equal(app.saved.length, 0);
  assert.deepEqual(
    app.calls.map(({ name, payload }) => [name, payload]),
    options.map(([other]) => [
      "previewAmendment",
      {
        revision: app.data.revision,
        exchange: ["GP-BAL01-03", `GP-BAL01-${other}`],
      },
    ]),
  );
  fireEvent.click(view.getByRole("button", { name: "Load corrected export" }));
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  const save = await view.findByRole("button", {
    name: "Import 2 measurements",
  });
  await waitFor(
    () => assert.equal((save as HTMLButtonElement).disabled, false),
    COMPARISON_WAIT,
  );
  fireEvent.click(save);
  assert.deepEqual(
    app.saved[0].map(({ id, value }) => [id, value]),
    [
      ["GP-BAL01-03", 100015],
      ["GP-BAL01-20", 100034],
    ],
  );
});

test("an arbitrary cross-lot pair can be previewed and a revision change discards the result", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  const first = challenge.getByLabelText("First reading");
  const second = challenge.getByLabelText("Second reading");
  assert.equal(within(first).getAllByRole("option").length, 24);
  assert.ok(challenge.queryByRole("option", { name: /GP-BAL01-PRE/ }) === null);
  fireEvent.change(first, { target: { value: "GP-BAL01-01" } });
  assert.equal(within(second).getAllByRole("option").length, 21);
  assert.ok(
    within(second).queryByRole("option", { name: /GP-BAL01-03/ }) === null,
  );
  fireEvent.change(second, { target: { value: "GP-BAL01-17" } });
  fireEvent.click(challenge.getByRole("button", { name: "Preview exchange" }));
  assert(
    await challenge.findByRole(
      "button",
      { name: /^GP-BAL01-01 / },
      COMPARISON_WAIT,
    ),
  );
  assert(challenge.getByRole("button", { name: /^GP-BAL01-17 / }));
  assert.deepEqual(cells(view, "Shipped customers needing review"), [
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer B, Fictional Customer C",
  ]);
  view.rerender(
    <Lab {...app.props({ ...app.data, revision: "b".repeat(64) })} />,
  );
  assert.ok(
    view.queryByRole("heading", {
      name: "Saved evidence vs Proposed evidence",
    }) === null,
  );
  assert.equal(app.saved.length, 0);
});

test("only the latest request or selection can reveal an exchange result", async () => {
  const app = fixture();
  const props = app.props();
  const pending: (() => void)[] = [];
  const request = props.client.request;
  props.client = {
    ...props.client,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      await new Promise<void>((complete) => pending.push(complete));
      return request<T>(name, payload);
    },
  };
  const view = render(<Lab {...props} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  fireEvent.click(challenge.getByRole("button", { name: "Preview 03 ↔ 18" }));
  fireEvent.click(challenge.getByRole("button", { name: "Preview 03 ↔ 14" }));
  await act(async () => pending[1]());
  assert.match(
    challenge.getByRole("button", { name: /^GP-BAL01-03 / }).textContent!,
    /now fails → indeterminate/,
  );
  await act(async () => pending[0]());
  assert.match(
    challenge.getByRole("button", { name: /^GP-BAL01-03 / }).textContent!,
    /now fails → indeterminate/,
  );
  fireEvent.click(challenge.getByRole("button", { name: "Preview 03 ↔ 20" }));
  fireEvent.change(challenge.getByLabelText("First reading"), {
    target: { value: "GP-BAL01-01" },
  });
  await act(async () => pending[2]());
  assert.ok(
    challenge.queryByRole("heading", {
      name: "Saved evidence vs Proposed evidence",
    }) === null,
  );
});

for (const timing of ["visible", "pending"] as const) {
  test(`a failed live Lab refresh invalidates a ${timing} exchange preview`, async () => {
    const app = fixture();
    const { request } = app.props().client;
    let onChange!: () => void;
    let rejectRefresh!: (error: Error) => void;
    let finishPreview: (() => void) | undefined;
    let failRefresh = false;
    let delayPreview = timing === "pending";
    const client: Client = {
      async request<T>(name: string, payload?: Record<string, unknown>) {
        if (name === "labSnapshot") {
          if (failRefresh)
            return new Promise<T>((_, reject) => {
              rejectRefresh = reject;
            });
          return app.data as T;
        }
        if (name === "onsetCandidates")
          return { onsetCandidates: [], checkProposals: [] } as T;
        const comparison = await request<T>(name, payload);
        if (delayPreview)
          await new Promise<void>((complete) => {
            finishPreview = complete;
          });
        return comparison;
      },
      async watch(listener) {
        onChange = listener;
        return async () => {};
      },
      async notify() {},
      async openIssue() {},
      async openLab() {},
    };
    const view = render(<App mode="lab" client={client} />);
    fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
    const heading = { name: "Saved evidence vs Proposed evidence" };
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Preview 03 ↔ 20" }));
    });
    if (timing === "pending") {
      assert(finishPreview);
      assert(view.getByText("Comparing with the saved evidence…"));
    } else {
      assert.deepEqual(cells(view, "Existing GP-26Q4 approval"), [
        "Current",
        "Requires renewed review",
      ]);
    }

    app.holds.clear();
    failRefresh = true;
    act(onChange);
    assert(view.getByText("Updating lab…"));
    const comparisonDuringRefresh = view.queryByRole("heading", heading);
    await act(async () => rejectRefresh(new Error("Lab snapshot failed")));
    assert.match(view.getByRole("alert").textContent!, /Lab snapshot failed/);
    if (finishPreview) await act(async () => finishPreview?.());

    assert.ok(view.queryByText("Current") === null, "Stale approval is visible");
    assert.ok(view.queryByRole("heading", heading) === null);
    assert.ok(comparisonDuringRefresh === null);

    failRefresh = false;
    delayPreview = false;
    await act(async () => {
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
    });
    assert.ok(view.queryByRole("alert") === null);
    fireEvent.click(view.getByRole("button", { name: "Preview 03 ↔ 20" }));
    await view.findByRole("heading", heading, COMPARISON_WAIT);
    assert.ok(view.queryByText("Current") === null);
  });
}

test("the exchange summary uses the challenge's failed calibration when another result comes first", () => {
  const { snapshot, holds } = fixture();
  const comparison = compareAmendment(
    snapshot,
    ["GP-BAL01-03", "GP-BAL01-20"],
    holds,
    undefined,
    "exchange",
  );
  const [reading] = comparison.exchanged!;
  const [challenge] = reading.results;
  const proposed = challenge.proposed!;
  reading.results.unshift({
    ...challenge,
    failureId: "CAL-ANOTHER-FAILURE",
    proposed: {
      ...proposed,
      result: { ...proposed.result, overall: "indeterminate" },
    },
  });
  const view = render(<Amendment comparison={comparison} />);
  assert.match(
    view.getByRole("button", { name: /^GP-BAL01-03 / }).textContent!,
    /still conforms · Corrected result 100095\.012 mg/,
  );
});

for (const approximate of [false, true]) {
  test(`amendment ${approximate ? "approximate" : "exact"} arithmetic preserves the decimal boundary in details and exchange summaries`, () => {
    const { snapshot, holds } = fixture();
    const comparison = compareAmendment(
      snapshot, ["GP-BAL01-03", "GP-BAL01-20"], holds, undefined, "exchange",
    );
    const entry = comparison.exchanged![0];
    const result = entry.results[0].proposed!.result;
    Object.assign(result, { value: 0.3, lower: 0.1, upper: 0.3,
      decisionRule: { kind: "guarded", guardBand: 0.1 } });
    Object.assign(entry.recorded, { lower: 0.1, upper: 0.3 });
    result.models.step = {
      bias: [-1e-18, -1e-18], corrected: [0.3, 0.3],
      U: [0, 0], interval: [0.3, 0.3], verdict: "fails",
      ...(approximate ? { arithmetic: "approximate" as const } : {}),
    };
    const view = render(<Amendment comparison={comparison} />);
    const button = view.getByRole("button", { name: /^GP-BAL01-03 / });
    const corrected = approximate ? "≈0.3" : "0.300000000000000001";
    assert(button.textContent!.includes(`Corrected result ${corrected} mg`));
    fireEvent.click(button);
    assert.equal(cells(view, "Corrected v − b")[1], corrected);
    assert.equal(cells(view, "Correction −b")[1], `${approximate ? "≈" : ""}1e-18`);
    assert.equal(cells(view, "Acceptance limits")[1], "0.2 to 0.2");
    assert.equal(cells(view, "Failure limits")[1], "0 to 0.4");
  });
}

test("a zero-consequence amendment says so and still names the approval renewal", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  await preview(view, swapCsv(app.snapshot, "GP-BAL01-01", "GP-BAL01-17"));
  assert(
    view.getByText(
      "No consequence: the totals, lot counts and shipped customers needing review are unchanged.",
    ),
  );
  assert(
    view.getByText(
      `An approval bound to the saved evidence requires renewed review after import: ${MATERIALITY}.`,
    ),
  );
  assert.equal(MATERIALITY, GATE_MATERIALITY);
});

test("import is bound to the revision the comparison was computed on", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  await preview(view, swapCsv(app.snapshot, "GP-BAL01-03", "GP-BAL01-20"));
  const button = view.getByRole("button", { name: "Import 2 measurements" });
  assert.equal((button as HTMLButtonElement).disabled, false);
  view.rerender(
    <Lab {...app.props({ ...app.data, revision: "b".repeat(64) })} />,
  );
  assert.equal(
    (
      view.getByRole("button", {
        name: "Import 2 measurements",
      }) as HTMLButtonElement
    ).disabled,
    true,
  );
  assert(view.getByText(/The lab changed after this comparison/));
  assert.equal(
    view.queryAllByRole("heading", { name: /ready to import/ }).length,
    0,
  );
  view.rerender(<Lab {...app.props()} />);
  fireEvent.click(view.getByRole("button", { name: "Import 2 measurements" }));
  await waitFor(() => assert.equal(app.saved.length, 1));
  assert.deepEqual(
    app.saved[0].map((row) => [row.id, row.value]),
    [
      ["GP-BAL01-03", reading(app.snapshot, "GP-BAL01-20").value],
      ["GP-BAL01-20", reading(app.snapshot, "GP-BAL01-03").value],
    ],
  );
});

test("import readiness waits for a successful comparison", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const app = fixture(pending);
  const view = render(<Lab {...app.props()} />);
  const comparison = preview(
    view,
    swapCsv(app.snapshot, "GP-BAL01-03", "GP-BAL01-20"),
  );
  try {
    assert(view.getByText(/Comparing with the saved evidence/));
    assert(
      (
        view.getByRole("button", {
          name: "Import 2 measurements",
        }) as HTMLButtonElement
      ).disabled,
    );
    assert.equal(
      view.queryAllByRole("heading", { name: /ready to import/ }).length,
      0,
    );
  } finally {
    finish();
    await comparison;
  }
  assert(view.getByRole("heading", { name: "2 measurements ready to import" }));
  assert(
    !(
      view.getByRole("button", {
        name: "Import 2 measurements",
      }) as HTMLButtonElement
    ).disabled,
  );
});

test("a failed comparison shows its error and offers no import", async () => {
  const app = fixture();
  const view = render(
    <Lab {...app.props({ ...app.data, revision: "c".repeat(64) })} />,
  );
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: { value: swapCsv(app.snapshot, "GP-BAL01-03", "GP-BAL01-20") },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  await waitFor(() =>
    assert.match(view.getByRole("alert").textContent!, /lab changed/),
  );
  assert.ok(view.queryByRole("button", { name: /^Import \d/ }) === null);
});

test("an uncomputable proposal cannot be imported", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  const row = reading(app.snapshot, "GP-BAL01-PRE-01");
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: {
      value: `${HEADER}\n${row.id},${row.instrumentId},${row.at},${Number.MAX_VALUE},${row.lot}`,
    },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /non-finite evidence/i,
  );
  assert.ok(view.queryByRole("button", { name: /^Import 1 / }) === null);
  assert.equal(app.saved.length, 0);
});

test("the changed measurement detail preserves precise readings and compares the calibration paths", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  const row = reading(app.snapshot, "GP-BAL01-03");
  await preview(
    view,
    `${HEADER}\n${row.id},${row.instrumentId},${row.at},100034.0000001,${row.lot}`,
  );
  const changed = view.getByRole("button", { name: /^GP-BAL01-03 / });
  assert.match(changed.textContent!, /100,034 → 100,034\.0000001/);
  fireEvent.click(changed);
  assert.deepEqual(cells(view, "Calibration path"), [
    "REF-100G → BAL-01",
    "REF-100G → BAL-01",
  ]);
});

test("an in-place correction outside the failed look-back still shows the recorded release terms", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  const pre = reading(app.snapshot, "GP-BAL01-PRE-01");
  await preview(
    view,
    `${HEADER}\n${pre.id},${pre.instrumentId},${pre.at},99989,${pre.lot}`,
  );
  fireEvent.click(view.getByRole("button", { name: /^GP-BAL01-PRE-01 / }));
  const detail = view.getByRole("heading", { name: pre.id }).parentElement!;
  assert.match(detail.textContent!, /99,988 mg at 2026-01-20T09:00:00\.000Z/);
  assert.match(detail.textContent!, /99,989 mg at 2026-01-20T09:00:00\.000Z/);
  assert.match(detail.textContent!, /99900 to 100100 mg/);
  assert(within(detail).getByText("Guarded, band 0.2 mg"));
  assert(
    within(detail).getByText(/Calibration path and arithmetic do not apply/),
  );
  assert.ok(within(detail).queryByRole("table") === null);
});

test("the comparison identifies row-level consequences when the totals stay fixed", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  await preview(view, swapCsv(app.snapshot, "GP-BAL01-01", "GP-BAL01-03"));
  assert(
    view.getByText("Individual measurement outcomes or review flags change."),
  );
});

test("a stored approval is shown once when its source no longer has a failed look-back", () => {
  const { snapshot, holds } = fixture();
  const source = snapshot.records.find(
    (entry) => entry.issueId === snapshot.failures[0].issueId,
  );
  assert(source?.record.kind === "calibration");
  source.record.data.result = "pass";
  snapshot.failures = [];
  const pre = reading(snapshot, "GP-BAL01-PRE-01");
  const view = render(
    <Amendment
      comparison={compareAmendment(
        snapshot,
        [{ ...pre, value: pre.value + 1 }],
        holds,
      )}
    />,
  );
  assert.equal(
    view.getAllByRole("rowheader", {
      name: `Existing GP-26Q4 approval (${source.issueKey})`,
    }).length,
    1,
  );
  assert.deepEqual(cells(view, "Existing GP-26Q4 approval"), [
    "Requires renewed review",
    "Requires renewed review",
  ]);
});

test("Lots and customers names a customer only for a lot recorded as shipped", () => {
  const app = fixture();
  const report = (
    app.data.lookBacks[0] as {
      report: Parameters<typeof LookBack>[0]["report"];
    }
  ).report;
  const view = render(
    <LookBack
      report={report}
      lab={app.data.lab}
      records={app.data.records}
      heading="h2"
      openIssue={() => {}}
      lotsNote={null}
    />,
  );
  const table = view
    .getByRole("heading", { name: "Lots and customers" })
    .parentElement!.querySelector("table")!;
  const customer = (lot: string) =>
    within(
      within(table!).getByRole("row", { name: new RegExp(`^${lot}`) }),
    ).getAllByRole("cell")[0].textContent;
  assert.equal(customer("GP-26Q1"), "Fictional Customer A");
  assert.equal(customer("GP-26Q2"), "Fictional Customer B");
  assert.equal(customer("GP-26Q4"), "Not recorded as shipped");
});

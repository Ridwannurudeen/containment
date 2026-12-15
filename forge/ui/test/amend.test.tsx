import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Measurement } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import {
  compareAmendment,
  MATERIALITY as GATE_MATERIALITY,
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
const { cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const HEADER = "id,instrumentId,at,value,lot";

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
  return view.findByRole("heading", {
    name: "Saved evidence vs Proposed evidence",
  });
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
  assert(view.getByText(/This correction changes the consequences/));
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
  assert.match(detail.textContent!, /99,900 to 100,100 mg/);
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

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Measurement } from "../../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  MASS_V3_ORIGINAL_HASH,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import { compareAmendment } from "../../src/amend.ts";
import type { ContainmentRecord } from "../../src/containment.ts";
import type { MappedRecord } from "../../src/database.ts";
import type { OnsetCalibration } from "../../src/records.ts";
import {
  labView,
  orderForCalculation,
  sampleRecords,
  type LabSnapshot,
  type LabView,
} from "../../src/service.ts";
import type { Client } from "../src/client.ts";
import { Lab } from "../src/Lab.tsx";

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
const { act, cleanup, fireEvent, render, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const SUMMARY =
  "How often do totals hide the wrong decision? Of all 151 cross-lot exchanges between in-scope BAL-01 readings in the original sample, every one keeps the verdict totals; 52 change which readings need review and 16 change which shipped customers need review.";
const NOTE = /^Your saved evidence differs from the original sample\./;

/** The walkthrough's saved GP-BAL01-03 and GP-BAL01-20 correction. */
function corrected(snapshot: LabSnapshot) {
  snapshot.lab.measurements = snapshot.lab.measurements.map((row) => {
    const correction = MASS_V3_CORRECTIONS.find(([id]) => id === row.id);
    return correction ? { ...row, value: correction[1] } : row;
  });
}

/** A saved calibration record edit: the failed calibration's as-found 80 to 40 mg. */
function asFoundHalved(snapshot: LabSnapshot) {
  snapshot.lab.calibrations = snapshot.lab.calibrations.map((row) =>
    row.id === V3.failureId ? { ...row, asFound: 40 } : row,
  );
}

/** The approved 14 July onset saved on the failed calibration. */
function julyOnset(snapshot: LabSnapshot) {
  snapshot.lab.calibrations = snapshot.lab.calibrations.map((row) =>
    row.id === V3.failureId
      ? ({
          ...row,
          savedOnset: {
            date: MASS_V3_JULY_ONSET,
            issueId: "30000",
            issueKey: "LAB-900",
            proposedBy: "person-a",
            approvedBy: "person-b",
          },
        } satisfies OnsetCalibration)
      : row,
  );
}

/**
 * The mass-v3 notebook with a current second-person approval on GP-26Q4,
 * ordered as the saved Lab orders it, after an optional saved evidence edit.
 */
function fixture(edit?: (snapshot: LabSnapshot) => void) {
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
      measurements: [...base.measurements],
      checks: base.checks && [...base.checks],
    },
    failures: [
      {
        id: V3.failureId,
        issueId: records.find((entry) => entry.record.data.id === V3.failureId)!
          .issueId!,
      },
    ],
  };
  edit?.(snapshot);
  orderForCalculation(snapshot.lab);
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
  let writes = 0;
  const client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      calls.push({ name, payload: structuredClone(payload) });
      if (name !== "previewAmendment") {
        writes++;
        throw new Error(`Unexpected ${name}`);
      }
      if (payload!.revision !== snapshot.revision)
        throw new Error(
          "The lab changed. Reload before previewing the amendment.",
        );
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
  const props = (overrides: { data?: LabView; client?: Client } = {}) => ({
    data,
    busy: false,
    epoch: 0,
    onDirty() {},
    async saveRecord() {},
    async saveMeasurements(rows: Measurement[]) {
      saved.push(rows);
    },
    openIssue() {},
    client,
    ...overrides,
  });
  return {
    snapshot,
    data,
    hash: report.hash,
    calls,
    saved,
    props,
    holds,
    writes: () => writes,
  };
}

function openAtlas(
  app: ReturnType<typeof fixture>,
  props: ReturnType<ReturnType<typeof fixture>["props"]> = app.props(),
) {
  const view = render(<Lab {...props} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const details = view.container.querySelector("details.swap-atlas");
  assert.ok(details !== null, "the swap atlas details is rendered");
  (details as HTMLDetailsElement).open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  return { view, details: details as unknown as HTMLElement };
}

const note = (details: HTMLElement) =>
  [...details.querySelectorAll("p")].find((node) =>
    NOTE.test(node.textContent ?? ""),
  );

const rowCount = (details: HTMLElement) =>
  details.querySelectorAll("tbody tr").length;

const pairButtons = (details: HTMLElement) =>
  [...details.querySelectorAll("tbody button")].map(
    (button) => button.textContent,
  );

const showing = (details: HTMLElement) =>
  [...details.querySelectorAll("[role='status']")]
    .map((node) => node.textContent ?? "")
    .find((text) => text.startsWith("Showing ")) ?? "";

test("the swap atlas is a collapsed native details with the census result in its summary", async () => {
  const app = fixture();
  const view = render(<Lab {...app.props()} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const details = view.container.querySelector("details.swap-atlas");
  assert.ok(details !== null, "the swap atlas details is rendered");
  assert.equal(details.tagName, "DETAILS");
  assert.equal(details.getAttribute("role"), null);
  assert.equal((details as HTMLDetailsElement).open, false);
  const summary = details.querySelector("summary");
  assert.ok(summary !== null);
  assert.equal(
    (summary.textContent ?? "").replace(/\s+/g, " ").trim(),
    SUMMARY,
  );
  assert.ok(
    within(details as unknown as HTMLElement).getByRole("heading", {
      level: 3,
      name: "How often do totals hide the wrong decision?",
    }) !== null,
  );
  assert.ok(
    details.querySelector(".swap-atlas-body") === null,
    "the census table renders only once the explorer is open",
  );
  assert.equal(details.querySelectorAll("tbody tr").length, 0);
  assert.equal(app.calls.length, 0, "collapsed at first and nothing computed");
  (details as HTMLDetailsElement).open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  assert.equal(app.calls.length, 0, "opening the explorer computes nothing");
  assert.equal(details.querySelectorAll("tbody tr").length, 151);
  const text = details.textContent ?? "";
  assert.match(text, /Read-only: nothing is saved, held or released\./);
  assert.match(text, /fictional mass-v3 sample/);
  assert.ok(!/[\u2013\u2014]/.test(text), "no em or en dashes in the copy");
  (details as HTMLDetailsElement).open = false;
  fireEvent(details, new dom.window.Event("toggle"));
  assert.equal(details.querySelectorAll("tbody tr").length, 0);
});

test("the filter uses labelled native radios and narrows the 151 exchanges to 52, 16 and 97", async () => {
  const app = fixture();
  const { view, details } = openAtlas(app);
  const body = within(details);
  const group = body.getByRole("group", { name: "Filter exchanges" });
  const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
  assert.deepEqual(
    radios.map((radio) => (radio.labels?.[0]?.textContent ?? "").trim()),
    [
      "All",
      "Changes flagged readings",
      "Changes shipped customers",
      "No change (negative controls)",
    ],
  );
  assert.equal(new Set(radios.map((radio) => radio.name)).size, 1);
  assert.ok(radios[0].name.length > 0);
  assert.ok(radios.every((radio) => radio.type === "radio"));
  assert.equal((view.getByLabelText("All") as HTMLInputElement).checked, true);
  assert.equal(rowCount(details), 151);
  assert.equal(new Set(pairButtons(details)).size, 151);
  assert.equal(showing(details), "Showing 151 of 151 exchanges.");
  assert.ok(
    details.querySelector("table.swap-atlas-table")?.parentElement?.classList.contains("table-scroll"),
    "the census table sits in the table-scroll wrapper",
  );

  fireEvent.click(view.getByLabelText("Changes flagged readings"));
  assert.equal(rowCount(details), 52);
  assert.equal(showing(details), "Showing 52 of 151 exchanges.");
  assert.ok(pairButtons(details).includes("GP-BAL01-03 ↔ GP-BAL01-20"));
  assert.ok(pairButtons(details).includes("GP-BAL01-01 ↔ GP-BAL01-18"));
  assert.ok(!pairButtons(details).includes("GP-BAL01-01 ↔ GP-BAL01-04"));

  fireEvent.click(view.getByLabelText("Changes shipped customers"));
  assert.equal(rowCount(details), 16);
  assert.equal(showing(details), "Showing 16 of 151 exchanges.");
  assert.ok(pairButtons(details).includes("GP-BAL01-03 ↔ GP-BAL01-20"));
  assert.ok(!pairButtons(details).includes("GP-BAL01-01 ↔ GP-BAL01-18"));
  assert.ok(!pairButtons(details).includes("GP-BAL01-01 ↔ GP-BAL01-17"));

  fireEvent.click(view.getByLabelText("No change (negative controls)"));
  assert.equal(rowCount(details), 97);
  assert.equal(showing(details), "Showing 97 of 151 exchanges.");
  assert.ok(pairButtons(details).includes("GP-BAL01-01 ↔ GP-BAL01-04"));
  assert.ok(pairButtons(details).includes("GP-BAL01-01 ↔ GP-BAL01-17"));
  assert.ok(!pairButtons(details).includes("GP-BAL01-03 ↔ GP-BAL01-20"));
  assert.ok(!pairButtons(details).includes("GP-BAL01-03 ↔ GP-BAL01-14"));
  assert.equal(
    app.calls.filter((call) => call.name === "previewAmendment").length,
    0,
    "filtering never recomputes a preview",
  );

  const css = readFileSync(
    new URL("../../../../ui/src/styles.css", import.meta.url),
    "utf8",
  );
  const scroll = css.match(/\.table-scroll\s*\{([^}]*)\}/);
  assert(scroll, "missing .table-scroll rule");
  assert.match(scroll[1], /overflow-x:\s*auto/);
});

test("selecting a pair previews through the existing resolver, keeps focus and reuses the comparison UI", async () => {
  const app = fixture();
  const { view, details } = openAtlas(app);
  fireEvent.click(view.getByLabelText("Changes shipped customers"));
  const button = view.getByRole("button", {
    name: "GP-BAL01-03 ↔ GP-BAL01-20",
  });
  button.focus();
  assert.ok(document.activeElement === button);
  fireEvent.click(button);
  await within(details).findByRole("heading", {
    level: 4,
    name: "Saved evidence vs Proposed evidence",
  });
  assert.ok(
    within(details).getByRole("heading", {
      level: 5,
      name: "Exchanged readings",
    }) !== null,
    "the reused comparison nests under the explorer's h3",
  );
  assert.ok(document.activeElement === button, "focus stays on the chosen pair");
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    app.calls.map((call) => [call.name, call.payload]),
    [
      [
        "previewAmendment",
        {
          revision: app.data.revision,
          exchange: ["GP-BAL01-03", "GP-BAL01-20"],
        },
      ],
    ],
  );
  const expected = compareAmendment(
    app.snapshot,
    ["GP-BAL01-03", "GP-BAL01-20"],
    app.holds,
    undefined,
    "exchange",
  );
  assert.ok(expected.exchanged !== undefined);
  const amendment = details.querySelector(".amendment");
  assert.ok(amendment !== null, "the existing comparison UI is reused");
  assert.ok(
    within(amendment as HTMLElement).getByRole("button", {
      name: /^GP-BAL01-03 /,
    }) !== null,
  );
  assert.ok(
    within(amendment as HTMLElement).getByRole("button", {
      name: /^GP-BAL01-20 /,
    }) !== null,
  );
  const cells = (label: string) => {
    const row = within(details).getByRole("row", {
      name: new RegExp(`^${label}`),
    });
    return [...row.querySelectorAll("td")].map((cell) => cell.textContent);
  };
  assert.deepEqual(cells("Still conforms"), ["49", "49"]);
  assert.deepEqual(cells("Now fails"), ["8", "8"]);
  assert.deepEqual(cells("Indeterminate"), ["8", "8"]);
  assert.deepEqual(cells("Measurements needing review"), ["16", "16"]);
  assert.deepEqual(cells("Shipped customers needing review"), [
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer C",
  ]);
  assert.ok(
    within(details).getByText("Customer review list changes") !== null,
  );
  assert.ok(
    within(details).getByText(
      "Fictional Customer B leaves review. Fictional Customer C stays in review.",
    ) !== null,
  );
  assert.ok(
    within(details).queryByRole("button", {
      name: /import|apply|save|hold|release|delete/i,
    }) === null,
  );
  assert.equal(app.writes(), 0);
  assert.equal(app.saved.length, 0);
  view.rerender(
    <Lab {...app.props({ data: { ...app.data, revision: "b".repeat(64) } })} />,
  );
  assert.ok(
    view.queryByRole("heading", {
      name: "Saved evidence vs Proposed evidence",
    }) === null,
    "a changed revision clears the preview",
  );
});

test("a negative-control pair shows no change through the engine comparison", async () => {
  const app = fixture();
  const { view, details } = openAtlas(app);
  fireEvent.click(view.getByLabelText("No change (negative controls)"));
  fireEvent.click(
    view.getByRole("button", { name: "GP-BAL01-01 ↔ GP-BAL01-17" }),
  );
  await within(details).findByRole("heading", {
    name: "Saved evidence vs Proposed evidence",
  });
  assert.deepEqual(
    app.calls.map((call) => [call.name, call.payload]),
    [
      [
        "previewAmendment",
        {
          revision: app.data.revision,
          exchange: ["GP-BAL01-01", "GP-BAL01-17"],
        },
      ],
    ],
  );
  assert.ok(
    within(details).getByText("Customer review list unchanged") !== null,
  );
  assert.ok(
    within(details).getByText(
      "No customer enters or leaves review. Fictional Customer B and Fictional Customer C stay in review.",
    ) !== null,
  );
  assert.ok(
    within(details).getByText(
      "No consequence: the totals, lot counts and shipped customers needing review are unchanged.",
    ) !== null,
  );
  const cells = (label: string) => {
    const row = within(details).getByRole("row", {
      name: new RegExp(`^${label}`),
    });
    return [...row.querySelectorAll("td")].map((cell) => cell.textContent);
  };
  assert.deepEqual(cells("Still conforms"), ["49", "49"]);
  assert.deepEqual(cells("Now fails"), ["8", "8"]);
  assert.deepEqual(cells("Indeterminate"), ["8", "8"]);
  assert.deepEqual(cells("Shipped customers needing review"), [
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer B, Fictional Customer C",
  ]);
  assert.equal(app.writes(), 0);
  assert.equal(app.saved.length, 0);
});

test("a failed swap atlas preview shows an alert and keeps the census list", async () => {
  const app = fixture();
  const broken: Client = {
    ...app.props().client,
    async request<T>(name: string): Promise<T> {
      if (name === "previewAmendment") throw new Error("Preview unavailable");
      throw new Error(`Unexpected ${name}`);
    },
  };
  const { view, details } = openAtlas(app, app.props({ client: broken }));
  fireEvent.click(
    view.getByRole("button", { name: "GP-BAL01-01 ↔ GP-BAL01-04" }),
  );
  const alert = await within(details).findByRole("alert");
  assert.match(alert.textContent ?? "", /Preview unavailable/);
  assert.ok(
    within(details).queryByRole("heading", {
      name: "Saved evidence vs Proposed evidence",
    }) === null,
  );
  assert.equal(rowCount(details), 151);
});

test("only the latest swap atlas selection shows its preview", async () => {
  const app = fixture();
  const props = app.props();
  const pending: (() => void)[] = [];
  const request = props.client.request.bind(props.client);
  props.client = {
    ...props.client,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      await new Promise<void>((resolve) => pending.push(resolve));
      return request<T>(name, payload);
    },
  };
  const { view, details } = openAtlas(app, props);
  fireEvent.click(
    view.getByRole("button", { name: "GP-BAL01-03 ↔ GP-BAL01-20" }),
  );
  fireEvent.click(
    view.getByRole("button", { name: "GP-BAL01-01 ↔ GP-BAL01-17" }),
  );
  assert.equal(pending.length, 2);
  assert.match(
    [...details.querySelectorAll("[role='status']")]
      .map((node) => node.textContent)
      .join(" "),
    /Comparing with the saved evidence/,
  );
  await act(async () => pending[1]());
  assert.ok(
    within(details).getByText(
      "No customer enters or leaves review. Fictional Customer B and Fictional Customer C stay in review.",
    ) !== null,
  );
  await act(async () => pending[0]());
  assert.ok(
    within(details).queryByText(
      "Fictional Customer B leaves review. Fictional Customer C stays in review.",
    ) === null,
  );
  assert.ok(
    within(details).getByText(
      "No customer enters or leaves review. Fictional Customer B and Fictional Customer C stay in review.",
    ) !== null,
  );
  assert.equal(app.calls.length, 2);
});

test("the original sample hashes to the saved original and shows no drift note", () => {
  const app = fixture();
  assert.equal(app.hash, MASS_V3_ORIGINAL_HASH, "the fixture matches the saved Lab");
  const { details } = openAtlas(app);
  assert.equal(rowCount(details), 151, "the explorer is open");
  assert.ok(note(details) === undefined, "no drift note on the original");
  assert.ok(
    within(details).getByRole("columnheader", {
      name: "Consequence on the original sample",
    }) !== null,
  );
});

test("after the saved 03 and 20 correction the explorer says the labels describe the original sample", async () => {
  const app = fixture(corrected);
  assert.ok(app.hash.startsWith("5598c915"), app.hash);
  const { view, details } = openAtlas(app);
  const shown = note(details);
  assert.ok(shown !== undefined, "the drift note appears");
  assert.ok(
    details.querySelector(".swap-atlas-note") === shown,
    "the note is the styled callout",
  );
  assert.ok(
    shown.compareDocumentPosition(details.querySelector("table")!) &
      dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the note sits above the table",
  );
  assert.match(
    shown.textContent ?? "",
    /each preview runs on your saved evidence, so the two can disagree\. To see the original consequences, open this explorer on a freshly created sample before any record, correction, onset or policy change is saved\./,
  );
  fireEvent.click(view.getByLabelText("No change (negative controls)"));
  fireEvent.click(
    view.getByRole("button", { name: "GP-BAL01-01 ↔ GP-BAL01-20" }),
  );
  await within(details).findByRole("heading", {
    name: "Saved evidence vs Proposed evidence",
  });
  assert.ok(
    within(details).getByText("Customer review list changes") !== null,
    "the preview on corrected evidence disagrees with the original label",
  );
});

test("a saved calibration record edit shows the drift note", async () => {
  const app = fixture(asFoundHalved);
  assert.ok(app.hash.startsWith("c31b4711"), app.hash);
  const { view, details } = openAtlas(app);
  assert.ok(note(details) !== undefined, "an as-found edit");
  fireEvent.click(view.getByLabelText("Changes shipped customers"));
  fireEvent.click(
    view.getByRole("button", { name: "GP-BAL01-03 ↔ GP-BAL01-20" }),
  );
  await within(details).findByRole("heading", {
    name: "Saved evidence vs Proposed evidence",
  });
  assert.ok(
    within(details).getByText("Customer review list unchanged") !== null,
    "the preview on edited evidence disagrees with the original label",
  );
});

test("a saved onset or another policy also shows the drift note", () => {
  for (const edit of [
    julyOnset,
    (snapshot: LabSnapshot) => {
      snapshot.settings = { ...snapshot.settings, policy: "linear" };
    },
  ]) {
    const app = fixture(edit);
    assert.notEqual(app.hash, MASS_V3_ORIGINAL_HASH);
    const { details } = openAtlas(app);
    assert.ok(note(details) !== undefined, edit.name || "a non-Step policy");
    cleanup();
  }
});

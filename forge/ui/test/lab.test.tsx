import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import type { MappedRecord } from "../../src/database.ts";
import {
  labView,
  sampleRecords,
  type LabSnapshot,
} from "../../src/service.ts";
import { uncertaintyNotes } from "../src/CaseImport.tsx";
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
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { cleanup, fireEvent, render } = await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];

function snapshot(): LabSnapshot {
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    ready: true,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const base = V3.lab();
  return {
    revision: "a".repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "none",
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
}

test("renders plain-English opener and resolution readability metadata note without altering saved values or engine hashes", () => {
  const data = labView(snapshot());
  const before = structuredClone(data);
  const assessment = data.lookBacks[0];
  assert(assessment && "report" in assessment);
  const notes = uncertaintyNotes(assessment.report, data.lab.instruments);
  assert.deepEqual(notes, {
    advisory: true,
    recorded: true,
    lowReadability: false,
  });
  assert.equal(
    uncertaintyNotes(
      assessment.report,
      data.lab.instruments.map((instrument) =>
        instrument.resolution === undefined
          ? instrument
          : { ...instrument, resolution: instrument.resolution * 10 },
      ),
    ).lowReadability,
    true,
  );
  const saves: unknown[] = [];
  const view = render(
    <Lab
      data={data}
      busy={false}
      epoch={0}
      onDirty={() => {}}
      saveRecord={async (record) => void saves.push(record)}
      saveMeasurements={async (rows) => void saves.push(rows)}
      openIssue={() => {}}
    />,
  );
  assert.match(
    view.container.querySelector(".opener")!.textContent!,
    /finds an instrument out of tolerance.*Lab recalculates each of those readings/s,
  );
  const terms = view.container.querySelector(".glossary")!.closest("details")!;
  assert.equal(terms.open, false, "the terms open on request, so the tabs sit higher");
  assert.match(terms.querySelector("summary")!.textContent!, /^Show the detail: terms used on this page$/);
  assert(
    view.getByText(
      "Combined expanded uncertainty: the uncertainty around a corrected reading, not a guaranteed bound",
    ),
  );
  assert(
    view.getByText(
      "Test uncertainty ratio: tolerance width ÷ 2U′; below 4:1 is flagged",
    ),
  );
  assert(
    view.getByText(
      "the instrument’s error as received for calibration, before any adjustment",
    ),
  );
  assert.match(
    view.getByRole("note", { name: "Uncertainty advisory" }).textContent!,
    /changes no verdict/,
  );
  const note = view.getByRole("note", { name: "Resolution note" });
  assert.match(note.textContent!, /not added again to\s+U′/);
  assert.doesNotMatch(note.textContent!, /below resolution/);
  fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
  fireEvent.click(view.getByRole("button", { name: "Instruments" }));
  assert.match(
    view.getByLabelText("Resolution").parentElement!.nextElementSibling!
      .textContent!,
    /recorded metadata.*not added again/s,
  );
  assert.deepEqual(saves, []);
  assert.deepEqual(data, before);
  const fresh = labView(snapshot()).lookBacks[0];
  assert(fresh && "report" in fresh);
  assert.equal(assessment.report.hash, fresh.report.hash);
});

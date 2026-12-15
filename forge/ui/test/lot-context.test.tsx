import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import { sampleRecords } from "../../src/service.ts";
import { Panel, type PanelData } from "../src/Panel.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
});
const { cleanup, render, fireEvent } = await import("@testing-library/react");
afterEach(cleanup);

function data(): PanelData {
  const sample = SAMPLES["mass-v3"];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(index + 10000),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const lab = sample.lab();
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  const failure = records.find(
    ({ record }) => record.data.id === sample.failureId,
  )!;
  const report = reportForCalibration(
    lab,
    lab.calibrations.find(({ id }) => id === sample.failureId)!,
    "step",
  );
  return {
    lab,
    records,
    revision: "a".repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      recordsMode: "jira",
      writeBack: "system",
    },
    failures: [
      {
        id: sample.failureId,
        issueId: failure.issueId,
        issueKey: failure.issueKey,
      },
    ],
    lots: [],
    report: null,
    reports: null,
    evidence: [],
    lotContext: {
      lotId: "GP-26Q4",
      held: true,
      approval: "stale",
      fictionalHolder: false,
      status: "Held",
      changes: [
        "The saved-policy look-back changed.",
        "The notebook records or settings changed.",
      ],
      sources: [
        {
          issueId: failure.issueId,
          issueKey: failure.issueKey,
          calibrationId: sample.failureId,
          heldSource: true,
          approvedSource: false,
          readings: report.results.filter(
            (row) =>
              row.lot === "GP-26Q4" &&
              (row.overall === "now fails" || row.overall === "indeterminate"),
          ),
        },
      ],
    },
  };
}

test("lot panel leads with its hold, explains changed evidence and opens the source", () => {
  const opened: string[] = [];
  const snapshot = data();
  const result = render(
    <Panel data={snapshot} openIssue={(key) => opened.push(key)} />,
  );
  assert.ok(result.getByRole("heading", { name: "Lot GP-26Q4", level: 1 }));
  assert.ok(result.queryByText("No failed calibration on this item") === null);
  assert.match(result.container.textContent!, /evidence changed since/);
  assert.match(
    result.container.textContent!,
    /Workflow protection is unverified/,
  );
  fireEvent.click(
    result.getByRole("button", { name: /Open source calibration/ }),
  );
  assert.deepEqual(opened, [snapshot.lotContext!.sources[0].issueKey]);
  assert.equal(result.getAllByRole("row").length, 8);
  assert.ok(result.queryByText("GP-BAL01-03") === null);
});

test("lot panel keeps a historical source discoverable with no affected readings", () => {
  const snapshot = data();
  snapshot.lotContext!.sources[0].readings = [];
  const result = render(<Panel data={snapshot} openIssue={() => {}} />);
  assert.ok(result.getByRole("button", { name: /Open source calibration/ }));
  assert.match(result.container.textContent!, /No readings require review/);
});

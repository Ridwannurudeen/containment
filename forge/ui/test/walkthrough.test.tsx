import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../../shared/sample-lab.ts";
import type { LotContainmentView } from "../../src/containment.ts";
import { labView, sampleRecords, type LabView } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import type { PanelData } from "../src/Panel.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
class TestResizeObserver implements ResizeObserver {
  observe() {}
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
const { act, cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

function snapshot(
  gate: LotContainmentView["gate"] = "no-hold",
  corrected = false,
): PanelData & LabView {
  const sample = SAMPLES["mass-v3"];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const lab = sample.lab();
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  if (corrected) {
    for (const [id, value] of MASS_V3_CORRECTIONS)
      lab.measurements.find((row) => row.id === id)!.value = value;
  }
  const failure = records.find(({ record }) => record.data.id === sample.failureId)!;
  const view = labView({
    lab,
    records,
    revision: (corrected ? "b" : "a").repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    },
    failures: [{ id: sample.failureId, issueId: failure.issueId, issueKey: failure.issueKey }],
  });
  const lookback = view.lookBacks[0];
  assert.ok("report" in lookback);
  return {
    ...view,
    calibrationId: sample.failureId,
    report: lookback.report,
    reports: null,
    lots: [],
    evidence: [],
    containment: {
      holds: [{
        lotId: "GP-26Q4",
        held: gate !== "no-hold",
        approved: gate === "approved",
        maySign: gate === "awaiting-approval",
        gate,
        fictionalHolder: true,
      }],
    },
  };
}

function harness(initial: PanelData & LabView) {
  let stored = initial;
  const requests: string[] = [];
  let invalidate = () => {};
  const client: Client = {
    async request<T>(name: string) {
      requests.push(name);
      if (name === "panelSnapshot" || name === "labSnapshot")
        return stored as T;
      if (name === "onsetCandidates")
        return { onsetCandidates: [], checkProposals: [] } as T;
      if (name === "listCases") return { cases: [] } as T;
      assert.fail(`Unexpected request: ${name}`);
    },
    async watch(onChange) {
      invalidate = onChange;
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  return {
    client,
    requests,
    update: async (next: typeof stored) => {
      stored = next;
      await act(async () => invalidate());
    },
  };
}

const ids = [
  "lookback", "held", "proposed", "approved", "corrected", "stale", "refused", "reapproved",
];

function states(rail: HTMLElement) {
  return ids.map((id) =>
    rail.querySelector(`[data-step="${id}"]`)?.getAttribute("data-state"),
  );
}

test("walkthrough maps saved evidence to done, current, next and unknown without inventing history", async () => {
  const cases: {
    gate: LotContainmentView["gate"];
    corrected: boolean;
    expected: string[];
    action: RegExp;
  }[] = [
    {
      gate: "no-hold", corrected: false,
      expected: ["done", "current", "unknown", "next", "next", "next", "unknown", "next"],
      action: /Finish optional sample setup/,
    },
    {
      gate: "awaiting-approval", corrected: false,
      expected: ["done", "done", "unknown", "current", "next", "next", "unknown", "next"],
      action: /Approve release/,
    },
    {
      gate: "approved", corrected: false,
      expected: ["done", "done", "unknown", "done", "current", "next", "unknown", "next"],
      action: /Load corrected export.*Preview import/,
    },
    {
      gate: "stale", corrected: true,
      expected: ["done", "done", "unknown", "next", "done", "done", "unknown", "next"],
      action: /Try the same release transition on GP-26Q4/,
    },
    {
      gate: "awaiting-approval", corrected: true,
      expected: ["done", "done", "unknown", "next", "done", "unknown", "unknown", "current"],
      action: /Approve release/,
    },
    {
      gate: "repair", corrected: true,
      expected: ["done", "done", "unknown", "next", "done", "unknown", "unknown", "current"],
      action: /Repair hold/,
    },
    {
      gate: "no-hold", corrected: true,
      expected: ["done", "next", "unknown", "next", "done", "unknown", "unknown", "current"],
      action: /choose Hold/,
    },
    {
      gate: "approved", corrected: true,
      expected: ["done", "done", "unknown", "done", "done", "unknown", "unknown", "done"],
      action: /complete the actual Jira release transition/i,
    },
  ];
  for (const entry of cases) {
    const app = harness(snapshot(entry.gate, entry.corrected));
    const view = render(<App mode="panel" client={app.client} />);
    const rail = await view.findByRole("region", { name: "Hero walkthrough" });
    assert.deepEqual(states(rail), entry.expected, `${entry.gate}, corrected=${entry.corrected}`);
    assert.match(within(rail).getByText(/^Next action:/).textContent!, entry.action);
    assert.match(rail.querySelector('[data-step="proposed"]')!.textContent!, /Unknown/);
    assert.match(rail.querySelector('[data-step="refused"]')!.textContent!, /Unknown/);
    view.unmount();
  }
});

test("walkthrough resumes from the reopened snapshot and never keeps a stale approval complete", async () => {
  const app = harness(snapshot("approved"));
  let view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(states(rail)[3], "done");
  await app.update(snapshot("stale", true));
  rail = view.getByRole("region", { name: "Hero walkthrough" });
  assert.equal(states(rail)[3], "next");
  assert.equal(states(rail)[7], "next");
  view.unmount();
  view = render(<App mode="panel" client={app.client} />);
  rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.deepEqual(states(rail), ["done", "done", "unknown", "next", "done", "done", "unknown", "next"]);
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "refused");
});

test("walkthrough dismiss and show preserve controls and do not make client requests", async () => {
  const app = harness(snapshot("awaiting-approval"));
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  await waitFor(() => assert.deepEqual(app.requests, ["panelSnapshot", "onsetCandidates"]));
  fireEvent.click(within(rail).getByRole("button", { name: "Dismiss walkthrough" }));
  assert.ok(view.queryByRole("region", { name: "Hero walkthrough" }) === null);
  assert.ok(view.getByRole("button", { name: "Approve release for lot GP-26Q4" }));
  const show = view.getByRole("button", { name: "Show walkthrough" });
  assert.ok(document.activeElement === show);
  fireEvent.click(show);
  assert.ok(view.getByRole("region", { name: "Hero walkthrough" }));
  assert.equal(view.getAllByRole("status").length, 1, "the investigation keeps one activity status");
  assert.deepEqual(app.requests, ["panelSnapshot", "onsetCandidates"]);
});

test("Lab reports hold and approval as unknown instead of carrying panel progress or counting preview clicks", async () => {
  const stored = snapshot("approved", true);
  delete stored.containment;
  const app = harness(stored);
  const view = render(<App mode="lab" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.deepEqual(states(rail), ["done", "unknown", "unknown", "unknown", "done", "unknown", "unknown", "unknown"]);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  assert.deepEqual(states(rail), ["done", "unknown", "unknown", "unknown", "done", "unknown", "unknown", "unknown"]);
  await waitFor(() => assert.deepEqual(app.requests, ["labSnapshot", "onsetCandidates"]));
});

test("lot-only evidence keeps the saved exchange unknown and uses its source approval, not an unrelated cause", async () => {
  const stored = snapshot();
  stored.lab = { instruments: [], calibrations: [], measurements: [] };
  stored.records = [];
  stored.failures = [];
  stored.report = null;
  delete stored.containment;
  stored.lotContext = {
    lotId: "GP-26Q4", status: "Held", held: true, approval: "current",
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: true,
    sources: [{
      issueId: "10000", issueKey: "LAB-1",
      calibrationId: SAMPLES["mass-v3"].failureId,
      readings: [], heldSource: true, approvedSource: false, approval: "stale",
    }],
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.deepEqual(states(rail), ["unknown", "done", "unknown", "next", "unknown", "done", "unknown", "unknown"]);
  assert.deepEqual(app.requests, ["panelSnapshot"]);
});

test("walkthrough never treats other edits, an onset proposal or a saved onset as the canonical exchange", async () => {
  const stored = snapshot("awaiting-approval");
  stored.lab.measurements.find(({ id }) => id === "GP-BAL01-03")!.value = 100016;
  stored.containment!.onset = {
    proposal: {
      generation: "proposal", date: "2026-07-14T09:00:00.000Z", issueKey: "LAB-42",
      summary: "Asset tag", fictionalProposer: true, proposedByYou: false, maySign: true,
      effect: { reviewBefore: 16, reviewAfter: 11, customersBefore: ["B", "C"],
        customersAfter: ["C"], heldBefore: ["GP-26Q4"], heldAfter: ["GP-26Q4"] },
    },
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(states(rail)[2], "unknown", "onset proposal is not a release-approval proposal");
  assert.equal(states(rail)[4], "unknown", "an arbitrary edit is not the documented exchange");
  const pinned = snapshot("approved", true);
  pinned.report!.pinnedOnset = "2026-07-14T09:00:00.000Z";
  await app.update(pinned);
  assert.equal(states(view.getByRole("region", { name: "Hero walkthrough" }))[4], "unknown");
});

test("refresh withdraws walkthrough completion until a fresh authorized read succeeds", async () => {
  const stored = snapshot("approved");
  let rejectRead!: (error: Error) => void;
  let read: Promise<typeof stored> = Promise.resolve(stored);
  const app = harness(stored);
  const client: Client = {
    ...app.client,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (name === "panelSnapshot") return (await read) as T;
      return app.client.request<T>(name, payload);
    },
  };
  const view = render(<App mode="panel" client={client} />);
  await view.findByRole("region", { name: "Hero walkthrough" });
  read = new Promise((_resolve, reject) => { rejectRead = reject; });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  assert.ok(view.queryByRole("region", { name: "Hero walkthrough" }) === null);
  await act(async () => rejectRead(new Error("Evidence unavailable.")));
  assert.ok(view.queryByRole("region", { name: "Hero walkthrough" }) === null);
});

test("dismiss stays in effect through a snapshot refresh without blocking the investigation", async () => {
  const app = harness(snapshot("approved"));
  let read = Promise.resolve(snapshot("approved"));
  const client: Client = {
    ...app.client,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (name === "panelSnapshot") return (await read) as T;
      return app.client.request<T>(name, payload);
    },
  };
  const view = render(<App mode="panel" client={client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  fireEvent.click(within(rail).getByRole("button", { name: "Dismiss walkthrough" }));
  let finish!: (data: PanelData & LabView) => void;
  read = new Promise((resolve) => { finish = resolve; });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await act(async () => finish(snapshot("stale", true)));
  assert.ok(view.queryByRole("region", { name: "Hero walkthrough" }) === null, "refresh must not undo dismissal");
  fireEvent.click(view.getByRole("button", { name: "Show walkthrough" }));
  assert.equal(states(view.getByRole("region", { name: "Hero walkthrough" }))[3], "next");
});

test("an unavailable look-back is current, not done, and keeps repair controls available", async () => {
  const stored = snapshot();
  stored.report = null;
  stored.lookBacks = [{ failureId: SAMPLES["mass-v3"].failureId, error: "Evidence unavailable." }];
  const app = harness(stored);
  const view = render(<App mode="lab" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(states(rail)[0], "current");
  assert.match(within(rail).getByText(/^Next action:/).textContent!, /Open failed calibration/);
  fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
  assert.ok(view.getByRole("heading", { name: "Edit a record" }));
});

test("the hero rail does not appear on unrelated calibrations, lots or an empty lab", async () => {
  for (const change of ["calibration", "lot", "empty"] as const) {
    const stored = snapshot();
    if (change === "calibration") stored.calibrationId = "ANOTHER-FAILURE";
    if (change === "lot") stored.lotContext = {
      lotId: "GP-26Q2", status: "Done", held: false, approval: "none",
      holdRenewalAvailable: false, fictionalHolder: false, changes: [], sources: [],
    };
    if (change === "empty") stored.failures = [];
    const app = harness(stored);
    const view = render(<App mode="panel" client={app.client} />);
    await waitFor(() => assert.ok(view.queryByText("Loading Look-back…") === null));
    assert.ok(view.queryByRole("region", { name: "Hero walkthrough" }) === null);
    view.unmount();
  }
});

test("approval without a gate state is unknown, and a stale gate overrides an approval flag", async () => {
  const stored = snapshot("approved", true);
  delete stored.containment!.holds[0].gate;
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(states(rail)[3], "unknown");
  assert.equal(states(rail)[7], "unknown");
  const stale = snapshot("stale", true);
  stale.containment!.holds[0].approved = true;
  await app.update(stale);
  rail = view.getByRole("region", { name: "Hero walkthrough" });
  assert.equal(states(rail)[3], "next");
  assert.equal(states(rail)[7], "next");
});

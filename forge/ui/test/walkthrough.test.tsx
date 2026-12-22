import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { MASS_V3_CORRECTIONS, MASS_V3_JULY_ONSET, SAMPLES } from "../../../shared/sample-lab.ts";
import type { LotContainmentView } from "../../src/containment.ts";
import type { OnsetCalibration } from "../../src/records.ts";
import type { CorrectionView } from "../../src/reversal.ts";
import { labView, orderForCalculation, sampleRecords, type LabView } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import type { PanelData } from "../src/Panel.tsx";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://walkthrough.test" });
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
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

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
  orderForCalculation(lab);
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
        lotId: "GP-26Q2", held: false, approved: false, maySign: false,
        noticeIssueId: "10099", noticeIssueKey: "LAB-99",
      }, {
        lotId: "GP-26Q4",
        held: gate !== "no-hold",
        approved: gate === "approved",
        maySign: gate === "awaiting-approval",
        gate,
        released: false,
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
  "lookback", "drafted", "approved", "corrected", "refused", "withdrawn", "reapproved", "preview",
];

function states(rail: HTMLElement) {
  return ids.map((id) =>
    rail.querySelector(`[data-step="${id}"]`)?.getAttribute("data-state"),
  );
}

test("WE-12: an interrupted draft with current approval uses notice guidance", async () => {
  const frame = snapshot("approved");
  const notice = frame.containment!.holds[0];
  delete notice.noticeIssueId;
  delete notice.noticeIssueKey;
  notice.noticeUnresolved = "interrupted";
  const { client } = harness(frame);
  const view = render(<App mode="panel" client={client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.match(within(rail).getByText(/^Step 5 of 7:/).textContent!,
    /^Step 5 of 7: Review Customer B's notice.*Draft notice/);
  assert.doesNotMatch(rail.querySelector('[data-step="refused"]')!.textContent!, /refus/i);
});

test("walkthrough maps saved evidence to done, current, next and unknown without inventing history", async () => {
  const cases: {
    gate: LotContainmentView["gate"];
    corrected: boolean;
    expected: string[];
    action: RegExp;
  }[] = [
    {
      gate: "no-hold", corrected: false,
      expected: ["done", "done", "current", "next", "check", "next", "next", "next"],
      action: /Finish optional sample setup/,
    },
    {
      gate: "awaiting-approval", corrected: false,
      expected: ["done", "done", "current", "next", "check", "next", "next", "next"],
      action: /Approve release/,
    },
    {
      gate: "approved", corrected: false,
      expected: ["done", "done", "done", "current", "check", "next", "next", "next"],
      action: /Load corrected export.*Preview import/,
    },
    {
      gate: "stale", corrected: true,
      expected: ["done", "done", "earlier", "done", "check", "next", "next", "next"],
      action: /Try the release transition on GP-26Q4 in Jira\. Check whether Jira refuses it/,
    },
    {
      gate: "awaiting-approval", corrected: true,
      expected: ["done", "done", "earlier", "done", "check", "next", "current", "next"],
      action: /Approve release/,
    },
    {
      gate: "repair", corrected: true,
      expected: ["done", "done", "earlier", "done", "check", "next", "current", "next"],
      action: /Repair hold/,
    },
    {
      gate: "no-hold", corrected: true,
      expected: ["done", "done", "earlier", "done", "check", "next", "current", "next"],
      action: /choose Hold\. A second person then chooses Approve release/,
    },
    {
      gate: "approved", corrected: true,
      expected: ["done", "done", "earlier", "done", "check", "next", "done", "next"],
      action: /complete the actual Jira release transition/i,
    },
  ];
  for (const entry of cases) {
    const app = harness(snapshot(entry.gate, entry.corrected));
    const view = render(<App mode="panel" client={app.client} />);
    const rail = await view.findByRole("region", { name: "Guided walkthrough" });
    assert.deepEqual(states(rail), entry.expected, `${entry.gate}, corrected=${entry.corrected}`);
    assert.match(within(rail).getByText(/^Step \d of 7:/).textContent!, entry.action);
    assert.ok(rail.querySelector('[data-step="proposed"]') === null);
    assert.match(rail.querySelector('[data-step="refused"]')!.textContent!, /Check in Jira/);
    assert.match(rail.querySelector('[data-step="lookback"]')!.textContent!, /Look-back: Done/);
    if (entry.corrected && entry.gate === "approved")
      assert.match(rail.querySelector('[data-step="reapproved"]')!.textContent!, /Approval: Done/);
    view.unmount();
  }
});

test("walkthrough resumes from the reopened snapshot and never keeps a stale approval complete", async () => {
  const app = harness(snapshot("approved"));
  let view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[2], "done");
  await app.update(snapshot("stale", true));
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[2], "earlier");
  assert.equal(states(rail)[6], "next");
  view.unmount();
  view = render(<App mode="panel" client={app.client} />);
  rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.deepEqual(states(rail), ["done", "done", "earlier", "done", "check", "next", "next", "next"]);
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "refused");
});

test("walkthrough dismiss and show preserve controls and do not make client requests", async () => {
  const app = harness(snapshot("awaiting-approval"));
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  await waitFor(() => assert.deepEqual(app.requests, ["panelSnapshot", "onsetCandidates"]));
  fireEvent.click(within(rail).getByRole("button", { name: "Dismiss walkthrough" }));
  assert.ok(view.queryByRole("region", { name: "Guided walkthrough" }) === null);
  assert.ok(view.getByRole("button", { name: "Approve release for lot GP-26Q4" }));
  const show = view.getByRole("button", { name: "Show walkthrough" });
  assert.ok(document.activeElement === show);
  fireEvent.click(show);
  assert.ok(view.getByRole("region", { name: "Guided walkthrough" }));
  assert.equal(view.getAllByRole("status").length, 1, "the investigation keeps one activity status");
  assert.deepEqual(app.requests, ["panelSnapshot", "onsetCandidates"]);
});

test("Lab marks earlier steps neutrally instead of carrying panel progress or counting preview clicks", async () => {
  const stored = snapshot("approved", true);
  delete stored.containment;
  const app = harness(stored);
  const view = render(<App mode="lab" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.deepEqual(states(rail), ["done", "elsewhere", "elsewhere", "done", "check", "elsewhere", "unknown", "next"]);
  fireEvent.click(within(rail).getByText("Show all steps"));
  assert.equal(rail.querySelector('[data-state="unknown"]')?.getAttribute("data-step"), "reapproved");
  assert.match(rail.querySelector('[data-step="drafted"]')!.textContent!, /In failed calibration/);
  const afterImport = within(rail).getByText(/^Step 5 of 7:/).textContent!;
  assert.match(afterImport, /^Step 5 of 7: Review Customer B's notice\. Next action: Return to the failed calibration to check GP-26Q4's Jira status and review Customer B's notice\./);
  assert.doesNotMatch(rail.textContent!, /Try the release transition|Complete the actual Jira release transition/i);
  assert.doesNotMatch(rail.textContent!, /Step 4 of 7:/, "step 4 is done and is not the current headline");
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "refused");
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  assert.deepEqual(states(rail), ["done", "elsewhere", "elsewhere", "done", "check", "elsewhere", "unknown", "next"]);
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
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.deepEqual(states(rail), ["unknown", "elsewhere", "earlier", "unknown", "check", "elsewhere", "unknown", "next"]);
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
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[2], "current", "onset proposal is not release approval");
  assert.equal(states(rail)[3], "unknown", "an arbitrary edit is not the documented exchange");
  const pinned = snapshot("approved", true);
  pinned.report!.pinnedOnset = "2026-07-14T09:00:00.000Z";
  await app.update(pinned);
  assert.equal(states(view.getByRole("region", { name: "Guided walkthrough" }))[3], "unknown");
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
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const headline = within(rail).getByText(/^Step \d of 7:/).textContent;
  read = new Promise((_resolve, reject) => { rejectRead = reject; });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  const checking = view.getByRole("region", { name: "Guided walkthrough" });
  assert.equal(checking.getAttribute("aria-busy"), "true");
  assert.deepEqual(states(checking), Array(8).fill("checking"));
  assert.equal(within(checking).getAllByText("Checking").length, 8);
  assert.equal(within(checking).getByText(/^Step \d of 7:/).textContent, headline);
  await act(async () => rejectRead(new Error("Evidence unavailable.")));
  assert.ok(view.queryByRole("region", { name: "Guided walkthrough" }) === null);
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
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  fireEvent.click(within(rail).getByRole("button", { name: "Dismiss walkthrough" }));
  let finish!: (data: PanelData & LabView) => void;
  read = new Promise((resolve) => { finish = resolve; });
  const show = view.getByRole("button", { name: "Show walkthrough" });
  show.focus();
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  assert.ok(view.getByRole("button", { name: "Show walkthrough" }) === show);
  assert.ok(document.activeElement === show);
  await act(async () => finish(snapshot("stale", true)));
  assert.ok(view.queryByRole("region", { name: "Guided walkthrough" }) === null, "refresh must not undo dismissal");
  fireEvent.click(view.getByRole("button", { name: "Show walkthrough" }));
  assert.equal(states(view.getByRole("region", { name: "Guided walkthrough" }))[2], "earlier");
});

test("an unavailable look-back is current, not done, and keeps repair controls available", async () => {
  const stored = snapshot();
  stored.report = null;
  stored.lookBacks = [{ failureId: SAMPLES["mass-v3"].failureId, error: "Evidence unavailable." }];
  const app = harness(stored);
  const view = render(<App mode="lab" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[0], "current");
  assert.match(within(rail).getByText(/^Step 1 of 7:/).textContent!, /Open failed calibration/);
  fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
  assert.ok(view.getByRole("heading", { name: "Edit a record" }));
});

test("the hero rail does not appear on unrelated calibrations, lots or an empty lab", async () => {
  for (const change of ["calibration", "lot", "empty", "instrument", "passing"] as const) {
    const stored = snapshot();
    if (change === "calibration") stored.calibrationId = "ANOTHER-FAILURE";
    if (change === "instrument" || change === "passing") delete stored.calibrationId;
    if (change === "lot") stored.lotContext = {
      lotId: "GP-26Q2", status: "Done", held: false, approval: "none",
      holdRenewalAvailable: false, fictionalHolder: false, changes: [], sources: [],
    };
    if (change === "empty") stored.failures = [];
    const app = harness(stored);
    const view = render(<App mode="panel" client={app.client} />);
    await waitFor(() => assert.ok(view.queryByText("Reading the calibration, lots and approvals…") === null));
    assert.ok(view.queryByRole("region", { name: "Guided walkthrough" }) === null);
    view.unmount();
  }
});

test("approval without a gate state is unknown, and a stale gate overrides an approval flag", async () => {
  const stored = snapshot("approved", true);
  delete stored.containment!.holds[1].gate;
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[2], "earlier");
  assert.equal(states(rail)[6], "unknown");
  const stale = snapshot("stale", true);
  stale.containment!.holds[1].approved = true;
  await app.update(stale);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[2], "earlier");
  assert.equal(states(rail)[6], "next");
});

test("Lab before correction keeps CSV import as the active next action", async () => {
  const stored = snapshot();
  delete stored.containment;
  const app = harness(stored);
  const view = render(<App mode="lab" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "corrected");
  const beforeImport = within(rail).getByText(/^Step 4 of 7:/).textContent!;
  assert.equal(beforeImport, "Step 4 of 7: Correct two values. Next action: Open CSV import, Load corrected export, Preview import, then Import 2 measurements.");
  assert.doesNotMatch(beforeImport, /Edit lab/, "Lab mode does not send the judge to Edit lab");
  assert.equal(states(rail)[3], "current");
  fireEvent.click(within(rail).getByText("Show all steps"));
  assert.ok(rail.querySelector('[data-state="unknown"]') === null);
  assert.equal(states(rail)[1], "elsewhere");
  assert.equal(states(rail)[2], "elsewhere");
  assert.equal(states(rail)[6], "next");
  assert.equal(within(rail).queryAllByText("Earlier").length, 0);
  await waitFor(() =>
    assert.deepEqual(app.requests, ["labSnapshot", "onsetCandidates"]),
  );
});

test("full-access lot uses the matching source hash and current approval, even when maySign is false", async () => {
  const stored = snapshot("approved", true);
  stored.report = null;
  delete stored.calibrationId;
  delete stored.containment;
  stored.lotContext = {
    lotId: "GP-26Q4", status: "Held", held: true, approval: "current",
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: false,
    sources: [{
      issueId: "10000", issueKey: "LAB-1", calibrationId: SAMPLES["mass-v3"].failureId,
      hash: "c".repeat(64), readings: [], heldSource: true, approvedSource: true,
      approval: "current", maySign: false, heroNoticeResolved: true,
    }],
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[0], "done");
  assert.equal(states(rail)[6], "done");
  assert.match(within(rail).getByText(/^Step 6 of 7:/).textContent!, /Then Preview 14 July: choose the 14 July marker in Linked onset candidates/);
  assert.deepEqual(app.requests, ["panelSnapshot"]);
  const stale = structuredClone(stored);
  stale.lotContext!.sources[0].approval = "stale";
  await app.update(stale);
  assert.equal(states(view.getByRole("region", { name: "Guided walkthrough" }))[6], "next");
});

test("a released lot is recognised by its stored release status id when the name differs", async () => {
  const stored = snapshot("approved", true);
  stored.report = null;
  stored.lab = { instruments: [], calibrations: [], measurements: [] };
  stored.records = [];
  stored.failures = [];
  delete stored.calibrationId;
  delete stored.containment;
  stored.settings.releaseStatus = "Erledigt";
  stored.settings.releaseStatusIds = ["done-42"];
  stored.lotContext = {
    lotId: "GP-26Q4", status: "Fertig", statusId: "done-42", held: true, approval: "current",
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: false,
    sources: [{
      issueId: "10000", issueKey: "LAB-1", calibrationId: SAMPLES["mass-v3"].failureId,
      hash: "c".repeat(64), readings: [], heldSource: true, approvedSource: true,
      approval: "current", heroCorrectionApplied: true, heroNoticeResolved: true,
    }],
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /^Step 7 of 7: Preview 14 July\. Next action: Choose Open source calibration.*14 July marker/, "WE-04: localized lot shows the Step 7 route");
  assert.doesNotMatch(headline, /Complete the actual Jira release transition/);
  assert.deepEqual(states(rail), ["done", "elsewhere", "earlier", "done", "check", "elsewhere", "done", "current"]);
  view.unmount();
});

test("a released lot moves the walkthrough header to step 7 and never asks for the release again", async () => {
  const stored = snapshot("approved", true);
  stored.report = null;
  delete stored.calibrationId;
  delete stored.containment;
  stored.settings.releaseStatus = "Done";
  stored.lotContext = {
    lotId: "GP-26Q4", status: "In Progress", held: true, approval: "current",
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: false,
    sources: [{
      issueId: "10000", issueKey: "LAB-1", calibrationId: SAMPLES["mass-v3"].failureId,
      hash: "c".repeat(64), readings: [], heldSource: true, approvedSource: true,
      approval: "current", heroNoticeResolved: true,
    }],
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.match(rail.querySelector(".walkthrough-action")!.textContent!, /^Step 6 of 7: Re-hold, approve and release\. Next action: Complete the actual Jira release transition/);
  const released = structuredClone(stored);
  released.lotContext!.status = "Done";
  await app.update(released);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /^Step 7 of 7: Preview 14 July\. Next action: /);
  assert.doesNotMatch(headline, /Complete the actual Jira release transition/);
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "preview");
  assert.deepEqual(states(rail), ["done", "elsewhere", "earlier", "done", "check", "elsewhere", "done", "current"]);
  fireEvent.click(within(rail).getByText("Show all steps"));
  const stepSix = rail.querySelector('[data-step="reapproved"]')!.textContent!;
  assert.match(stepSix, /Done/);
  assert.match(stepSix, /Released in Jira\. Then Preview 14 July/);
  assert.doesNotMatch(stepSix, /Complete the actual Jira release transition/);
  view.unmount();
});

test("the calibration panel moves to step 7 once the held lot is released in Jira", async () => {
  const pending = snapshot("approved", true);
  delete pending.containment!.holds[0].noticeIssueId;
  delete pending.containment!.holds[0].noticeIssueKey;
  pending.settings.releaseStatus = "Done";
  const app = harness(pending);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.match(rail.querySelector(".walkthrough-action")!.textContent!, /^Step 6 of 7: Re-hold, approve and release\. Next action: Complete the actual Jira release transition/);
  assert.deepEqual(states(rail), ["done", "earlier", "earlier", "done", "check", "next", "done", "next"]);
  const released = structuredClone(pending);
  released.containment!.holds[1].released = true;
  await app.update(released);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.equal(headline, "Step 7 of 7: Preview 14 July. Next action: After the Jira release, choose the 14 July marker in Linked onset candidates, then Clear preview.");
  assert.doesNotMatch(headline, /Complete the actual Jira release transition/);
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "preview");
  assert.deepEqual(states(rail), ["done", "earlier", "earlier", "done", "check", "next", "done", "current"]);
  fireEvent.click(within(rail).getByText("Show all steps"));
  const stepSix = rail.querySelector('[data-step="reapproved"]')!.textContent!;
  assert.match(stepSix, /Done/);
  assert.match(stepSix, /Released in Jira\. Then Preview 14 July/);
  assert.doesNotMatch(stepSix, /Complete the actual Jira release transition/);
  view.unmount();
});

test("a released unsigned stale hold uses hold wording until a prior signature is recorded", async () => {
  const unsigned = snapshot("stale", true);
  unsigned.containment!.holds[1].released = true;
  const counts = { "still conforms": 0, "now fails": 0, indeterminate: 0, "not made worse": 0, "not accepted at release": 0 };
  const side = (hash: string, revision: string) => ({
    hash, revision, counts, needingReview: 0, customers: [], held: [], lots: [],
  });
  const recorded: CorrectionView = {
    id: "unsigned-correction",
    recordedAt: "2026-12-15T09:00:00.000Z",
    calibrationId: SAMPLES["mass-v3"].failureId,
    calibrationIssueId: "10000",
    policy: "step",
    changes: MASS_V3_CORRECTIONS.map(([id, after]) => ({ id, lot: "GP-26Q2", unit: "mg", after })),
    before: side("a".repeat(64), "a".repeat(64)),
    after: side("b".repeat(64), "b".repeat(64)),
    staleApprovals: [],
    notices: { drafted: [], withdrawn: [] },
  };
  unsigned.containment!.corrections = [recorded];
  const app = harness(unsigned);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  let headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /GP-26Q4 already reached its Jira release status\./);
  assert.match(headline, /The hold covers older evidence\./);
  assert.doesNotMatch(headline, /Approval is stale/);
  assert.match(rail.textContent!, /Corrected before approval/);
  assert.match(rail.textContent!, /lists none for GP-26Q4/);

  const signed = structuredClone(unsigned);
  Object.assign(signed.containment!.holds[1], { priorApproval: true });
  await app.update(signed);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /Approval is stale on the current evidence\./);
});

test("the lot panel walkthrough uses hold wording for an unsigned stale hold and approval wording when signed", async () => {
  const stored = snapshot("stale", true);
  stored.settings.releaseStatus = "Done";
  delete stored.containment;
  stored.lotContext = {
    lotId: "GP-26Q4", status: "Done", held: true, approval: "stale",
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: true,
    revision: "b".repeat(64),
    sources: [{
      issueId: "10000", issueKey: "LAB-1", calibrationId: SAMPLES["mass-v3"].failureId,
      hash: "c".repeat(64), readings: [], heldSource: true, approvedSource: false,
      approval: "stale", heroCorrectionApplied: true, heroNoticeResolved: true,
    }],
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  let headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /GP-26Q4 already reached its Jira release status\./);
  assert.match(headline, /The hold covers older evidence\./);
  assert.doesNotMatch(headline, /Approval is stale/);

  const signed = structuredClone(stored);
  Object.assign(signed.lotContext!.sources[0], { priorApproval: true });
  await app.update(signed);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /Approval is stale on the current evidence\./);
});

test("an early Jira release and a stale approval stay separate after correction", async () => {
  const initial = snapshot("approved");
  initial.containment!.holds[1].released = true;
  const app = harness(initial);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const corrected = snapshot("stale", true);
  corrected.containment!.holds[1].released = true;
  Object.assign(corrected.containment!.holds[1], { priorApproval: true });
  delete corrected.containment!.holds[0].noticeIssueId;
  delete corrected.containment!.holds[0].noticeIssueKey;
  const identity = { calibrationIssueId: "10000", hash: "a".repeat(64), revision: "a".repeat(64) };
  const earlierWithdrawal = {
    issueId: "10098", issueKey: "LAB-98", customer: "B", original: identity,
    superseding: { ...identity, revision: "b".repeat(64) },
  };
  corrected.containment!.holds[0].withdrawals = [earlierWithdrawal];
  corrected.containment!.holds[0].obsoleteNotice = { issueId: "10099", issueKey: "LAB-99", mayWithdraw: true };
  await app.update(corrected);

  assert.notEqual(states(rail)[6], "done");
  assert.equal(states(rail)[3], "done");
  assert.equal(states(rail)[5], "current");
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /GP-26Q4 already reached its Jira release status/);
  assert.match(headline, /Approval is stale on the current evidence/);
  assert.match(headline, /Withdraw draft/);
  fireEvent.click(within(rail).getByText("Show all steps"));
  assert.match(rail.querySelector('[data-step="reapproved"]')!.textContent!, /Repair hold, then Approve release/);
  assert.doesNotMatch(rail.textContent!, /Approval: Done|Try the release transition|Complete the actual Jira release transition/);

  const blocked = structuredClone(corrected);
  blocked.containment!.holds[0].obsoleteNotice!.mayWithdraw = false;
  await app.update(blocked);
  assert.equal(states(rail)[5], "next");
  assert.doesNotMatch(rail.querySelector(".walkthrough-action")!.textContent!, /choose Withdraw draft/);

  const pending = structuredClone(corrected);
  delete pending.containment!.holds[0].obsoleteNotice;
  pending.containment!.historicalNoticeLots = ["GP-26Q2"];
  pending.containment!.holds[1].gate = "approved";
  pending.containment!.holds[1].approved = true;
  await app.update(pending);
  assert.equal(states(rail)[5], "next");
  assert.equal(states(rail)[6], "done");
  assert.equal(states(rail)[7], "next");
  assert.match(rail.querySelector(".walkthrough-action")!.textContent!, /Resume notice for GP-26Q2/);

  const withdrawn = structuredClone(corrected);
  delete withdrawn.containment!.holds[0].obsoleteNotice;
  withdrawn.containment!.holds[0].withdrawals!.push({
    ...earlierWithdrawal, issueId: "10099", issueKey: "LAB-99",
  });
  await app.update(withdrawn);
  assert.equal(states(rail)[5], "done");
  assert.notEqual(states(rail)[6], "done");
  assert.match(rail.querySelector(".walkthrough-action")!.textContent!, /Repair hold, then Approve release/);

  const renewed = structuredClone(withdrawn);
  renewed.containment!.holds[1].gate = "approved";
  renewed.containment!.holds[1].approved = true;
  await app.update(renewed);
  assert.equal(states(rail)[6], "done");
  assert.equal(states(rail)[7], "current");
  assert.doesNotMatch(rail.textContent!, /Try the release transition|Complete the actual Jira release transition/);
});

test("a released lot with a saved onset needing re-approval keeps the saved-onset header and no current step", async () => {
  const stored = snapshot("approved", true);
  stored.report = null;
  delete stored.calibrationId;
  delete stored.containment;
  stored.settings.releaseStatus = "Done";
  stored.lotContext = {
    lotId: "GP-26Q4", status: "Done", held: true, approval: "current",
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: false,
    sources: [{
      issueId: "10000", issueKey: "LAB-1", calibrationId: SAMPLES["mass-v3"].failureId,
      hash: "c".repeat(64), readings: [], heldSource: true, approvedSource: true,
      approval: "current", onsetNeedsReapproval: true,
    }],
  };
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /^Saved onset: An onset is saved\. Next action: Open the failed calibration, then choose Propose restoration\./);
  assert.doesNotMatch(headline, /^Step \d of 7:/);
  assert.ok(rail.querySelector('[aria-current="step"]') === null);
  fireEvent.click(within(rail).getByText("Show all steps"));
  assert.deepEqual(states(rail), ["done", "elsewhere", "earlier", "done", "check", "elsewhere", "done", "next"]);
  assert.ok(!states(rail).includes("current"), "a false-fact step under a saved onset is not marked current");
  view.unmount();
});

test("a saved 14 July onset replaces the hero step header with the saved-onset exercise", async () => {
  const stored = snapshot("stale", true);
  delete stored.containment!.holds[0].noticeIssueId;
  delete stored.containment!.holds[0].noticeIssueKey;
  const identity = { calibrationIssueId: "10000", hash: "a".repeat(64), revision: "a".repeat(64) };
  stored.containment!.holds[0].withdrawals = [{
    issueId: "10099", issueKey: "LAB-99", customer: "B", original: identity,
    superseding: { ...identity, revision: "b".repeat(64) },
  }];
  const calibration = stored.lab.calibrations.find(({ id }) => id === SAMPLES["mass-v3"].failureId) as OnsetCalibration;
  calibration.savedOnset = {
    date: MASS_V3_JULY_ONSET, issueId: "10042", issueKey: "LAB-42",
    proposedBy: "asfound-fixture-technician", approvedBy: "712020:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  };
  stored.report!.pinnedOnset = MASS_V3_JULY_ONSET;
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /^Saved-onset exercise: The 14 July onset is saved\. Next action: Continue the saved-onset exercise\. Use Edit lab, CSV import, Load corrected export, then Preview import/);
  assert.doesNotMatch(headline, /^Step \d of 7:/);
  assert.ok(rail.querySelector('[aria-current="step"]') === null);
  fireEvent.click(within(rail).getByText("Show all steps"));
  assert.ok(!states(rail).includes("current"), "no hero step is marked as the current step under a saved onset");
  assert.match(rail.querySelector('[data-deviation="different-onset"]')!.textContent!, /The 14 July onset is saved\. Still possible: The saved-onset exercise/);
  view.unmount();
});

test("lot hero frames expose no Unknown and keep the repair route after withdrawal elsewhere", async () => {
  for (const entry of [
    { gate: "awaiting-approval", corrected: false, approval: "awaiting", step: 3 },
    { gate: "stale", corrected: true, approval: "stale", step: 5 },
    { gate: "repair", corrected: true, approval: "repair", step: 6 },
    { gate: "approved", corrected: true, approval: "current", step: 6 },
  ] as const) {
    const stored = snapshot(entry.gate, entry.corrected);
    stored.report = null;
    delete stored.calibrationId;
    delete stored.containment;
    stored.lotContext = {
      lotId: "GP-26Q4", status: "Held", held: true, approval: entry.approval,
      holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: true,
      sources: [{
        issueId: "10000", issueKey: "LAB-1", calibrationId: SAMPLES["mass-v3"].failureId,
        hash: "c".repeat(64), readings: [], heldSource: true,
        approvedSource: entry.approval === "current", approval: entry.approval,
      }],
    };
    const app = harness(stored);
    const view = render(<App mode="panel" client={app.client} />);
    const rail = await view.findByRole("region", { name: "Guided walkthrough" });
    fireEvent.click(within(rail).getByText("Show all steps"));
    assert.ok(rail.querySelector("details")!.open);
    assert.ok(rail.querySelector('[data-state="unknown"]') === null, `lot step ${entry.step}, ${entry.approval}`);
    const headline = within(rail).getByText(new RegExp(`^Step ${entry.step} of 7:`)).textContent!;
    if (entry.approval === "stale")
      assert.ok(headline.endsWith("Then, in lot GP-26Q4's Containment panel, choose Repair hold, then Approve release."));
    assert.equal(states(rail)[4], "check", "Jira refusal never becomes Done");
    assert.deepEqual(app.requests, ["panelSnapshot"]);
    view.unmount();
  }
});

test("stale calibration without a draft points onward to Repair hold without claiming a withdrawal", async () => {
  const stored = snapshot("stale", true);
  delete stored.containment!.holds[0].noticeIssueId;
  delete stored.containment!.holds[0].noticeIssueKey;
  const app = harness(stored);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const headline = within(rail).getByText(/^Step 5 of 7:/).textContent!;
  assert.ok(headline.endsWith("Then, in lot GP-26Q4's Containment panel, choose Repair hold, then Approve release."));
  assert.equal(states(rail)[5], "next");
  assert.equal(states(rail)[6], "next");
});

test("notice guidance precedes approval and derives drafting and withdrawal from the snapshot", async () => {
  const initial = snapshot("awaiting-approval");
  delete initial.containment!.holds[0].noticeIssueId;
  delete initial.containment!.holds[0].noticeIssueKey;
  initial.containment!.holds[1].maySign = false;
  const app = harness(initial);
  const view = render(<App mode="panel" client={app.client} />);
  let rail = await view.findByRole("region", { name: "Guided walkthrough" });
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "drafted");
  assert.match(within(rail).getByText(/^Step 2 of 7:/).textContent!, /Draft notice on GP-26Q2/);
  assert.ok(!rail.textContent!.includes("Approval current"));
  const drafted = snapshot("awaiting-approval");
  drafted.containment!.holds[1].maySign = false;
  await app.update(drafted);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[1], "done");
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "approved");
  const obsolete = snapshot("stale", true);
  obsolete.containment!.holds[0].obsoleteNotice = { issueId: "10099", issueKey: "LAB-99", mayWithdraw: true };
  await app.update(obsolete);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[4], "check");
  assert.equal(states(rail)[5], "current");
  assert.match(within(rail).getByText(/^Step 5 of 7:/).textContent!, /Try the release transition.*Withdraw draft/);
  const withdrawn = snapshot("stale", true);
  delete withdrawn.containment!.holds[0].noticeIssueId;
  delete withdrawn.containment!.holds[0].noticeIssueKey;
  const identity = { calibrationIssueId: "10000", hash: "a".repeat(64), revision: "a".repeat(64) };
  withdrawn.containment!.holds[0].withdrawals = [{
    issueId: "10099", issueKey: "LAB-99", customer: "B", original: identity,
    superseding: { ...identity, revision: "b".repeat(64) },
  }];
  await app.update(withdrawn);
  rail = view.getByRole("region", { name: "Guided walkthrough" });
  assert.equal(states(rail)[5], "done");
  assert.equal(states(rail)[2], "earlier");
  assert.equal(rail.querySelector('[aria-current="step"]')?.getAttribute("data-step"), "reapproved");
  assert.match(within(rail).getByText(/^Step 6 of 7:/).textContent!, /Repair hold/);
  assert.match(rail.textContent!, /This view shows current evidence\. Impact record keeps both Lab revisions/);
});

test("walkthrough defaults to a compact disclosure and dismissal survives reopening in the session", async () => {
  const app = harness(snapshot("awaiting-approval"));
  let view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Guided walkthrough" });
  const disclosure = rail.querySelector("details")!;
  assert.ok(disclosure !== null);
  assert.equal(disclosure.open, false);
  fireEvent.click(within(rail).getByText("Show all steps"));
  assert.equal(disclosure.open, true);
  fireEvent.click(within(rail).getByRole("button", { name: "Dismiss walkthrough" }));
  view.unmount();
  view = render(<App mode="panel" client={app.client} />);
  const show = await view.findByRole("button", { name: "Show walkthrough" });
  assert.ok(view.queryByRole("region", { name: "Guided walkthrough" }) === null);
  fireEvent.click(show);
  assert.ok(view.getByRole("region", { name: "Guided walkthrough" }));
  assert.deepEqual(app.requests, ["panelSnapshot", "onsetCandidates", "panelSnapshot", "onsetCandidates"]);
});

test("blocked session storage keeps walkthrough controls usable and dismissal across reopen", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, "sessionStorage")!;
  Object.defineProperty(window, "sessionStorage", {
    configurable: true,
    get() { throw new dom.window.DOMException("Storage blocked.", "SecurityError"); },
  });
  try {
    const app = harness(snapshot("approved"));
    let view = render(<App mode="panel" client={app.client} />);
    const rail = await view.findByRole("region", { name: "Guided walkthrough" });
    fireEvent.click(within(rail).getByRole("button", { name: "Dismiss walkthrough" }));
    view.unmount();
    view = render(<App mode="panel" client={app.client} />);
    fireEvent.click(await view.findByRole("button", { name: "Show walkthrough" }));
    assert.ok(view.getByRole("region", { name: "Guided walkthrough" }));
  } finally {
    Object.defineProperty(window, "sessionStorage", descriptor);
  }
});

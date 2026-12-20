import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  MASS_V3_ONSET_CORRECTIONS,
  SAMPLE_V3_EVENTS,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import type { LotContainmentView } from "../../src/containment.ts";
import type { OnsetCalibration } from "../../src/records.ts";
import type { CorrectionView } from "../../src/reversal.ts";
import { labView, orderForCalculation, sampleRecords, type LabView, type LotContext } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import type { PanelData } from "../src/Panel.tsx";
import { walkthroughTable, walkthroughState, type Deviation } from "../src/walkthrough-state.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://walkthrough-recovery.test" });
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
const { cleanup, render, waitFor, within } = await import("@testing-library/react");
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

type Frame = PanelData & LabView;
type Source = LotContext["sources"][number];
type Result = NonNullable<ReturnType<typeof walkthroughState>>;
const sample = SAMPLES["mass-v3"];
const original = sample.lab();
const initial = (id: string) => original.measurements.find((row) => row.id === id)!;
const other = original.measurements.find(({ id }) =>
  ![...MASS_V3_CORRECTIONS, ...MASS_V3_ONSET_CORRECTIONS].some(([pairId]) => pairId === id))!;

function snapshot(gate: LotContainmentView["gate"] = "no-hold", corrected = false): Frame {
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
  if (corrected)
    for (const [id, value] of MASS_V3_CORRECTIONS)
      lab.measurements.find((row) => row.id === id)!.value = value;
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

/** A saved correction record as the failed Calibration panel receives it. */
function correction(changes: (readonly [string, number])[], staleLots: string[] = []): CorrectionView {
  const side = {
    hash: "a".repeat(64), revision: "a".repeat(64),
    counts: { "still conforms": 49, "now fails": 8, indeterminate: 8, "not made worse": 0, "not accepted at release": 0 },
    needingReview: 16, customers: [], held: [], lots: [],
  };
  return {
    id: `correction-${changes.map(([id, value]) => `${id}-${value}`).join("-")}`,
    recordedAt: "2026-12-01T09:00:00.000Z",
    calibrationId: sample.failureId,
    calibrationIssueId: "10000",
    policy: "step",
    changes: changes.map(([id, after]) => ({ id, lot: initial(id).lot, unit: "mg", before: initial(id).value, after })),
    before: side,
    after: { ...side, hash: "b".repeat(64), revision: "b".repeat(64) },
    staleApprovals: staleLots.map((lotId) => ({
      lotId, calibrationId: sample.failureId, generation: "generation-1",
      approvedHash: "a".repeat(64), approvedRevision: "a".repeat(64),
      holder: "fictional" as const, approver: "account" as const,
    })),
    notices: { drafted: [], withdrawn: [] },
  };
}
const hero = (staleLots = ["GP-26Q4"]) => correction([...MASS_V3_CORRECTIONS], staleLots);
const identity = { calibrationIssueId: "10000", hash: "a".repeat(64), revision: "a".repeat(64) };

function withRecords(frame: Frame, ...records: CorrectionView[]) {
  frame.containment!.corrections = records;
  return frame;
}
function withoutDraft(frame: Frame) {
  delete frame.containment!.holds[0].noticeIssueId;
  delete frame.containment!.holds[0].noticeIssueKey;
  return frame;
}
function withObsoleteDraft(frame: Frame) {
  withoutDraft(frame).containment!.holds[0].obsoleteNotice = { issueId: "10099", issueKey: "LAB-99", mayWithdraw: true };
  return frame;
}
function withWithdrawal(frame: Frame) {
  withoutDraft(frame).containment!.holds[0].withdrawals = [{
    issueId: "10099", issueKey: "LAB-99", customer: "B", original: identity,
    superseding: { ...identity, revision: "b".repeat(64) },
  }];
  return frame;
}
function setReading<T extends Frame | LabView>(frame: T, id: string, value: number) {
  frame.lab.measurements.find((row) => row.id === id)!.value = value;
  return frame;
}
function saveOnset<T extends Frame | LabView>(frame: T, date: string) {
  const entry = frame.lab.calibrations.find(({ id }) => id === sample.failureId) as OnsetCalibration;
  entry.savedOnset = {
    date, issueId: "10042", issueKey: "LAB-42",
    proposedBy: "asfound-fixture-technician", approvedBy: "judge",
  };
  if ("report" in frame && frame.report) frame.report.pinnedOnset = date;
  return frame;
}
function lotView(frame: Frame, approval: LotContext["approval"], extra: Partial<Source> = {}) {
  frame.report = null;
  delete frame.calibrationId;
  delete frame.containment;
  frame.lotContext = {
    lotId: "GP-26Q4", status: "Held", held: true, approval,
    holdRenewalAvailable: true, fictionalHolder: true, changes: [], releaseBlocked: approval !== "current",
    sources: [{
      issueId: "10000", issueKey: "LAB-1", calibrationId: sample.failureId,
      hash: "c".repeat(64), readings: [], heldSource: true,
      approvedSource: approval === "current", approval,
      ...(approval === "current" && !extra.readingsUnavailable ? { heroNoticeResolved: true as const } : {}),
      ...extra,
    }],
  };
  return frame;
}
function lotOnly(frame: Frame, approval: LotContext["approval"], extra: Partial<Source> = {}) {
  lotView(frame, approval, extra);
  frame.lab = { instruments: [], calibrations: [], measurements: [] };
  frame.records = [];
  frame.failures = [];
  return frame;
}
function labOnly(frame: Frame): LabView {
  const { containment: _containment, report: _report, calibrationId: _calibrationId, ...lab } = frame;
  return lab;
}

type Context = "calibration" | "lot" | "lot-only" | "lab";
const IMPORT = "Use Edit lab, CSV import, Load corrected export, Preview import, then Import 2 measurements.";
const LAB_IMPORT = "Open CSV import, Load corrected export, Preview import, then Import 2 measurements.";
const REFUSAL = "Try the release transition on GP-26Q4 in Jira. Check whether Jira refuses it and whether the lot's status changes.";
const CHECK_JIRA = "Return to the failed calibration to check GP-26Q4's Jira status and review Customer B's notice.";
const REVIEW_DRAFT = "Review B's draft and any withdrawal in the failed Calibration's Look-back. Then, under its source calibration, choose Repair hold, then Approve release.";
const WITHDRAW = "In the failed Calibration's Look-back, open B's obsolete draft on GP-26Q2, then choose Withdraw draft.";
const RELEASE = "Complete the actual Jira release transition, subject to Jira's other workflow rules. Then Preview 14 July: choose the 14 July marker in Linked onset candidates.";
const APPROVE = "Choose Approve release under the held source calibration.";
const REPAIR = "Under its source calibration, choose Repair hold, then Approve release.";
const REIMPORT = /Import 2 measurements|Load corrected export, Preview import/;

function run(context: Context, frame: Frame | LabView): Result {
  const result = walkthroughState(frame, context === "lab" ? "lab" : "panel");
  assert.ok(result, `${context}: the hero walkthrough applies`);
  return result;
}

/** Checks that hold for every frame, scripted or not. */
function invariants(label: string, frame: Frame | LabView, result: Result) {
  const state = (id: string) => result.steps.find((step) => step.id === id)!.state;
  const reading = (id: string) => frame.lab.measurements.find((row) => row.id === id)?.value;
  const saved = frame.lab.calibrations.some((entry) => (entry as OnsetCalibration).savedOnset);
  const heroApplied = !saved && MASS_V3_CORRECTIONS.every(([id, value]) => reading(id) === value);
  const onsetApplied = MASS_V3_ONSET_CORRECTIONS.every(([id, value]) => reading(id) === value);
  const texts = [
    ...result.steps.map(({ action }) => action),
    ...result.recoveries.flatMap(({ title, possible, next, unknown }) => [title, possible, next, unknown]),
  ];
  if (heroApplied || onsetApplied)
    for (const text of texts)
      assert.doesNotMatch(text, REIMPORT, `${label}: an applied correction is never imported again`);
  assert.equal(state("refused"), "check", `${label}: the Jira refusal stays Check in Jira`);
  assert.equal(state("preview"), "next", `${label}: Preview 14 July waits for the release`);
  const holds = "containment" in frame ? frame.containment?.holds : undefined;
  if (!holds?.[0].withdrawals?.length)
    assert.notEqual(result.withdrawalState, "done", `${label}: no withdrawal is invented`);
  if (!holds?.[0].noticeIssueId)
    assert.notEqual(state("drafted"), "done", `${label}: no draft is invented`);
  if (heroApplied)
    assert.notEqual(state("approved"), "done", `${label}: no approval of the original evidence is invented`);
  for (const text of texts) assert.ok(!text.includes("\u2014"), `${label}: no em dash`);
  for (const recovery of result.recoveries) {
    assert.ok(recovery.title && recovery.possible && recovery.next && recovery.unknown, `${label}: every recovery is complete`);
    for (const text of [recovery.possible, recovery.unknown])
      assert.ok(!text.includes(":"), `${label}: no second colon after its label`);
  }
}

test("walkthrough state table covers release, approval, report identity, notice evidence, view, onset and correction", () => {
  const approvals = [
    { approved: false, stale: false },
    { approved: true, stale: false },
    { approved: false, stale: true },
    { approved: undefined, stale: false },
  ] as const;
  const facts = [false, true, undefined] as const;
  const drafts = [
    { draft: "none", draftVisible: false, obsolete: false, mayWithdraw: false },
    { draft: "open", draftVisible: true, obsolete: false, mayWithdraw: false },
    { draft: "open", draftVisible: false, obsolete: true, mayWithdraw: true },
    { draft: "open", draftVisible: false, obsolete: true, mayWithdraw: false },
    { draft: "withdrawn", draftVisible: false, obsolete: false, mayWithdraw: false },
    { draft: "interrupted", draftVisible: false, obsolete: false, mayWithdraw: false },
  ] as const;
  const noticeFacts = ["readable", "unavailable", "unverified"] as const;
  const views = [
    { mode: "panel", hasLotContext: false }, { mode: "panel", hasLotContext: true },
    { mode: "lab", hasLotContext: false }, { mode: "lab", hasLotContext: true },
  ] as const;
  const onsets = ["unpinned", "exercise", "applied", "saved"] as const;
  let cases = 0;
  for (const released of facts)
    for (const approval of approvals)
      for (const draft of drafts)
        for (const view of views)
          for (const onset of onsets)
            for (const corrected of facts)
              for (const evidence of [false, true])
                for (const originalReport of facts)
                  for (const noticeEvidence of noticeFacts)
                    for (const lookback of facts)
                      for (const restricted of [false, true]) {
                        const input = {
                          ...view, ...draft, ...approval, lookback, released, corrected, onset,
                          restricted, originalEvidence: evidence, originalReport, noticeEvidence,
                        };
                        const label = JSON.stringify(input);
                        const calibrationPanel = view.mode === "panel" && !view.hasLotContext;
                        const result = walkthroughTable(input);
                        const visibleDraft = noticeEvidence === "readable" ? draft.draft : "unknown";
                        const currentCorrection = corrected === true && approval.approved === true;
                        const settled = visibleDraft === "none" || visibleDraft === "withdrawn";
                        const withdrawable = visibleDraft === "open" && draft.mayWithdraw;
                        cases += 1;
                        assert.equal(result.preview, currentCorrection && settled && onset === "unpinned" && released !== undefined
                          ? view.hasLotContext ? "source" : "marker" : "defer", label);
                        assert.equal(result.transition, released !== false ? "none" :
                          currentCorrection ? "release" : approval.approved === false ? "refusal" : "none", label);
                        assert.equal(result.checkReleaseOutcome, released === false && approval.approved === false, label);
                        assert.equal(result.noticeAction, visibleDraft === "unknown" ? "verify" :
                          visibleDraft === "interrupted" ? "reconcile" : withdrawable ? "withdraw" : "review", label);
                        const active = !view.hasLotContext && lookback !== true ? "lookback" :
                          view.mode === "lab" ? corrected === true ? "refused" : "corrected" :
                          visibleDraft === "interrupted" || draft.obsolete ? "refused" :
                          released === true && !settled && corrected !== false ? "refused" :
                          calibrationPanel && visibleDraft === "unknown" && corrected !== false ? "refused" :
                          released === true && currentCorrection && onset === "unpinned" && settled ? "preview" :
                          approval.stale && visibleDraft !== "withdrawn" ? "refused" :
                          corrected === true ? "reapproved" :
                          corrected === false && calibrationPanel && visibleDraft === "none" ? "drafted" :
                          approval.approved === true ? "corrected" :
                          released === true ? "reapproved" : "approved";
                        assert.equal(result.active, active, label);
                        assert.deepEqual(result.steps, {
                          lookback: lookback === true ? "done" : lookback === undefined ? "unknown" : "next",
                          drafted: noticeEvidence === "unverified" && calibrationPanel ? "unknown" :
                            noticeEvidence === "readable" && draft.draftVisible ? "done" : !calibrationPanel ? "elsewhere" :
                              corrected === true ? "earlier" : corrected === false ? "next" : "unknown",
                          approved: restricted ? "unknown" :
                            corrected === false && evidence && originalReport === true && approval.approved === true ? "done" :
                              view.mode === "panel" && corrected === true || approval.stale ? "earlier" :
                                view.mode === "lab" && approval.approved === undefined ? "elsewhere" :
                                  approval.approved === false ? "next" : "unknown",
                          corrected: corrected === true ? "done" : corrected === false ? "next" : "unknown",
                          refused: "check",
                          reapproved: currentCorrection ? "done" : view.mode === "lab" && corrected === false ? "next" :
                            corrected === undefined || approval.approved === undefined ? "unknown" : "next",
                          preview: "next",
                        }, label);
                        assert.equal(result.withdrawalState, visibleDraft === "withdrawn" ? "done" : withdrawable ? "current" :
                          visibleDraft === "unknown" ? calibrationPanel ? "unknown" : "elsewhere" :
                            !calibrationPanel && visibleDraft === "none" ? "elsewhere" : "next", label);
                      }
  assert.equal(cases, 373248);
});

test("WE-13: unknown notice evidence suppresses a stale withdrawal action", () => {
  const frame = withObsoleteDraft(snapshot("approved", true));
  frame.containment!.holds[1].released = true;
  const notice = frame.containment!.holds[0];
  notice.noticeUnresolved = "unknown";
  notice.withdrawals = withWithdrawal(snapshot("approved", true)).containment!.holds[0].withdrawals;
  const rail = walkthroughState(frame, "panel");
  assert.ok(rail);
  assert.equal(rail.withdrawalState, "unknown");
  assert.equal(rail.active, "refused");
  assert.match(rail.nextAction, /check Customer B's notice and its labels in Jira/i);
  assert.doesNotMatch(rail.nextAction, /choose Withdraw draft/i);
});

test("a current approval after editing or adding another measurement leaves Step 3 unknown", () => {
  const edited = setReading(snapshot("approved"), other.id, other.value + 1);
  const added = snapshot("approved");
  added.lab.measurements.push({ ...other, id: "GP-ADDED" });
  for (const frame of [edited, added]) {
    const result = run("calibration", frame);
    assert.equal(result.steps.find(({ id }) => id === "approved")!.state, "unknown");
  }
});

test("a released lot without readable approval or measurements keeps both unknown", () => {
  const frame = lotOnly(snapshot("approved", true), "current", {
    approval: undefined, approvedSource: false, readingsUnavailable: true,
  });
  frame.settings.releaseStatusIds = ["done-42"];
  frame.lotContext!.status = "Fertig";
  frame.lotContext!.statusId = "done-42";
  const result = run("lot-only", frame);
  assert.equal(result.steps.find(({ id }) => id === "reapproved")!.state, "unknown");
  assert.equal(result.steps.find(({ id }) => id === "corrected")!.state, "unknown");
  assert.equal(result.withdrawalState, "elsewhere");
  assert.match(result.headline!, /GP-26Q4 already reached its Jira release status/);
  assert.match(result.headline!, /Approval is unknown/);
  assert.match(result.nextAction, /failed [Cc]alibration/);
  for (const { action } of result.steps)
    assert.doesNotMatch(action, /Try the release transition|Complete the actual Jira release transition/);
});

test("every normal step keeps its scripted action and adds no recovery in calibration, lot and Lab contexts", () => {
  const rows: { context: Context; name: string; build: () => Frame | LabView; active: string; action: string }[] = [
    { context: "calibration", name: "step 1 before the look-back", active: "lookback",
      build: () => { const frame = snapshot(); frame.report = null; return frame; },
      action: "Use Open failed calibration and open its Look-back panel. Review the computed Look-back." },
    { context: "calibration", name: "step 2 draft", active: "drafted",
      build: () => withoutDraft(snapshot("awaiting-approval")),
      action: "In the failed Calibration's Look-back, choose Review containment, then Draft notice on GP-26Q2. Open the Jira draft and leave it unsent." },
    { context: "calibration", name: "step 3 unheld", active: "approved", build: () => snapshot("no-hold"),
      action: "If GP-26Q4 is not yet held, return to the Configure page and choose Finish optional sample setup." },
    { context: "calibration", name: "step 3 awaiting", active: "approved", build: () => snapshot("awaiting-approval"), action: APPROVE },
    { context: "calibration", name: "step 4", active: "corrected", build: () => snapshot("approved"), action: IMPORT },
    { context: "calibration", name: "step 5 draft open", active: "refused",
      build: () => withRecords(snapshot("stale", true), hero()), action: `${REFUSAL} ${REVIEW_DRAFT}` },
    { context: "calibration", name: "step 5 withdraw", active: "refused",
      build: () => withRecords(withObsoleteDraft(snapshot("stale", true)), hero()), action: `${REFUSAL} ${WITHDRAW}` },
    { context: "calibration", name: "step 6 repair", active: "reapproved",
      build: () => withRecords(withWithdrawal(snapshot("repair", true)), hero()), action: REPAIR },
    { context: "calibration", name: "step 6 approve", active: "reapproved",
      build: () => withRecords(withWithdrawal(snapshot("awaiting-approval", true)), hero()), action: APPROVE },
    { context: "calibration", name: "step 6 release", active: "reapproved",
      build: () => withRecords(withWithdrawal(snapshot("approved", true)), hero()), action: RELEASE },
    { context: "lot", name: "step 3", active: "approved",
      build: () => lotView(snapshot("awaiting-approval"), "awaiting"), action: APPROVE },
    { context: "lot", name: "step 4", active: "corrected", build: () => lotView(snapshot("approved"), "current"), action: IMPORT },
    { context: "lot", name: "step 5", active: "refused",
      build: () => lotView(snapshot("stale", true), "stale"), action: `${REFUSAL} ${REVIEW_DRAFT}` },
    { context: "lot", name: "step 6 repair", active: "reapproved", build: () => lotView(snapshot("repair", true), "repair"), action: REPAIR },
    { context: "lot", name: "step 6 release", active: "reapproved", build: () => lotView(snapshot("approved", true), "current"), action: RELEASE },
    { context: "lot-only", name: "step 5", active: "refused",
      build: () => lotOnly(snapshot("stale", true), "stale"), action: `${REFUSAL} ${REVIEW_DRAFT}` },
    { context: "lab", name: "step 1 before the look-back", active: "lookback",
      build: () => {
        const frame = labOnly(snapshot());
        frame.lookBacks = [{ failureId: sample.failureId, error: "Evidence unavailable." }];
        return frame;
      },
      action: "Use Open failed calibration and open its Look-back panel. Review the computed Look-back." },
    { context: "lab", name: "step 4", active: "corrected", build: () => labOnly(snapshot()), action: LAB_IMPORT },
    { context: "lab", name: "step 4 after import", active: "refused", build: () => labOnly(snapshot("no-hold", true)),
      action: CHECK_JIRA },
  ];
  for (const row of rows) {
    const label = `${row.context} ${row.name}`;
    const frame = row.build();
    const result = run(row.context, frame);
    assert.equal(result.active, row.active, label);
    assert.equal(result.current.action, row.action, `${label}: scripted text unchanged`);
    assert.deepEqual(result.recoveries, [], `${label}: the scripted path is not a deviation`);
    invariants(label, frame, result);
  }
});

test("each deviation names what is still possible, the next action and what cannot be established, per context", () => {
  const julyApplied = () =>
    MASS_V3_ONSET_CORRECTIONS.reduce((frame, [id, value]) => setReading(frame, id, value), saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET));
  const rows: {
    context: Context;
    deviation: Deviation | "none";
    name: string;
    build: () => Frame | LabView;
    expected: Deviation[];
    action?: string | RegExp;
    check?: (result: Result) => void;
  }[] = [
    { context: "calibration", deviation: "corrected-before-approval", name: "awaiting approval",
      build: () => withRecords(snapshot("awaiting-approval", true), hero([])),
      expected: ["corrected-before-approval"], action: APPROVE,
      check: ({ recoveries: [recovery] }) => {
        assert.match(recovery.possible, /Checking Jira's release response for GP-26Q4/);
        assert.match(recovery.next, /^Try the release transition on GP-26Q4 in Jira\. Check whether Jira refuses it and whether the lot's status changes\. Choose Approve release/);
        assert.match(recovery.next, /use a fresh sample and approve GP-26Q4 before you correct/);
        assert.match(recovery.unknown, /lists none for GP-26Q4/);
      } },
    { context: "calibration", deviation: "corrected-before-approval", name: "approved after correcting",
      build: () => withRecords(withWithdrawal(snapshot("approved", true)), hero([])),
      expected: ["corrected-before-approval"], action: RELEASE,
      check: ({ recoveries: [recovery] }) => assert.match(recovery.possible, /GP-26Q4 has a current approval/) },
    { context: "lot", deviation: "corrected-before-approval", name: "not visible from the lot",
      build: () => lotView(snapshot("awaiting-approval", true), "awaiting"), expected: [], action: APPROVE,
      check: ({ steps }) => assert.equal(steps[2].state, "earlier") },
    { context: "lab", deviation: "corrected-before-approval", name: "not visible from Lab",
      build: () => labOnly(snapshot("awaiting-approval", true)), expected: [],
      check: ({ steps }) => assert.equal(steps[2].state, "elsewhere") },
    { context: "calibration", deviation: "skipped-notice", name: "corrected without a draft",
      build: () => withRecords(withoutDraft(snapshot("stale", true)), hero()),
      expected: ["skipped-notice"], action: `${REFUSAL} ${REVIEW_DRAFT}`,
      check: ({ recoveries: [recovery], withdrawalState }) => {
        assert.equal(withdrawalState, "next");
        assert.match(recovery.next, /^Leave Withdraw draft aside\. Continue with step 5: Check release and review Customer B's notice\./);
        assert.match(recovery.unknown, /Whether B's notice was ever drafted/);
      } },
    { context: "calibration", deviation: "skipped-notice", name: "with correcting before approval",
      build: () => withRecords(withoutDraft(snapshot("awaiting-approval", true)), hero([])),
      expected: ["corrected-before-approval", "skipped-notice"], action: APPROVE },
    { context: "lot", deviation: "skipped-notice", name: "not visible from the lot",
      build: () => lotView(snapshot("stale", true), "stale"), expected: [],
      check: ({ steps }) => assert.equal(steps[1].state, "elsewhere") },
    { context: "lab", deviation: "skipped-notice", name: "not visible from Lab",
      build: () => labOnly(snapshot("stale", true)), expected: [],
      check: ({ steps }) => assert.equal(steps[1].state, "elsewhere") },
    { context: "calibration", deviation: "none", name: "an onset proposal alone",
      build: () => {
        const frame = snapshot("awaiting-approval");
        frame.containment!.onset = { proposal: {
          generation: "proposal", date: MASS_V3_JULY_ONSET, issueKey: "LAB-42", summary: "Asset tag",
          fictionalProposer: true, proposedByYou: false, maySign: true,
          effect: { reviewBefore: 16, reviewAfter: 11, customersBefore: ["B", "C"], customersAfter: ["C"],
            heldBefore: ["GP-26Q4"], heldAfter: ["GP-26Q4"] },
        } };
        return frame;
      },
      expected: [], action: APPROVE },
    { context: "calibration", deviation: "different-onset", name: "14 July saved",
      build: () => saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET), expected: ["different-onset"],
      check: ({ recoveries: [recovery], steps }) => {
        assert.equal(recovery.title, "The 14 July onset is saved");
        assert.match(recovery.possible, /saved-onset exercise, with 11 results needing review/);
        assert.match(recovery.next, /^Continue the saved-onset exercise\. Use Edit lab, CSV import, Load corrected export, then Preview import, and check that the total stays at 11/);
        assert.match(recovery.next, /To return to the hero run instead, choose Propose restoring the unpinned assessment\. A different person then chooses Approve restoration/);
        assert.match(recovery.unknown, /before the onset was saved/);
        assert.equal(steps[3].action, IMPORT, "the saved-onset exchange is still on offer");
      } },
    { context: "calibration", deviation: "different-onset", name: "14 July saved and its exchange applied",
      build: julyApplied, expected: ["different-onset"],
      check: ({ recoveries: [recovery], steps, headline }) => {
        assert.match(recovery.possible, /^The saved-onset exchange is applied, so GP-BAL03-03 reads 99964 mg and GP-BAL03-06 reads 100055 mg\./);
        assert.match(recovery.next, /^The saved-onset exchange is applied\. Hold, approve and release on this evidence if you want to show it\. To return to the hero run, choose Propose restoring the unpinned assessment\. A different person then chooses Approve restoration/);
        assert.equal(headline, `Saved onset: The 14 July onset is saved. Next action: ${recovery.next}`);
        assert.match(steps[3].action, /^Applied under the saved onset: .* Do not import the corrected export again\.$/);
      } },
    { context: "calibration", deviation: "different-onset", name: "another date saved",
      build: () => saveOnset(snapshot("stale"), SAMPLE_V3_EVENTS[0].at), expected: ["different-onset"],
      check: ({ recoveries: [recovery], steps }) => {
        assert.equal(recovery.title, "A different onset is saved");
        assert.match(recovery.possible, /The hero figures assume the unpinned assessment/);
        assert.match(steps[3].action, /^Load corrected export is not offered under the saved onset/);
      } },
    { context: "lot", deviation: "different-onset", name: "onset needs re-approval",
      build: () => lotView(snapshot("stale"), "stale", { onsetNeedsReapproval: true }), expected: ["different-onset"],
      check: ({ recoveries: [recovery], headline }) => {
        assert.equal(recovery.title, "An onset is saved");
        assert.equal(headline, `Saved onset: An onset is saved. Next action: ${recovery.next}`);
        assert.match(recovery.next, /^Open the failed calibration, then choose Propose restoring/);
      } },
    { context: "lot-only", deviation: "different-onset", name: "onset needs re-approval without readings",
      build: () => lotOnly(snapshot("stale"), "stale", { onsetNeedsReapproval: true }), expected: ["different-onset"],
      check: ({ recoveries: [recovery], steps }) => {
        assert.match(recovery.possible, /^A current hold, a second-person approval and the release on the saved onset's evidence/);
        assert.match(steps[3].action, /^This view cannot see the readings/);
      } },
    { context: "lab", deviation: "different-onset", name: "14 July saved",
      build: () => saveOnset(labOnly(snapshot()), MASS_V3_JULY_ONSET), expected: ["different-onset"],
      check: ({ recoveries: [recovery] }) => {
        assert.match(recovery.next, /^Continue the saved-onset exercise\./);
        assert.match(recovery.next, /To return to the hero run instead, open the failed calibration, then choose Propose restoring/);
      } },
    { context: "calibration", deviation: "newer-correction", name: "a later saved record",
      build: () => withRecords(snapshot("stale", true), hero(), correction([[other.id, other.value]])),
      expected: ["newer-correction"],
      check: ({ recoveries: [recovery] }) => {
        assert.match(recovery.possible, /one made before the newer correction is stale/);
        assert.equal(recovery.next, "Continue with step 5: Check release and review Customer B's notice.");
        assert.match(recovery.unknown, /and the saved correction records\.$/);
      } },
    { context: "calibration", deviation: "newer-correction", name: "another reading edited after the hero exchange",
      build: () => withRecords(setReading(snapshot("stale", true), other.id, other.value + 1), hero(), correction([[other.id, other.value + 1]])),
      expected: ["newer-correction"],
      check: ({ recoveries: [recovery] }) =>
        assert.match(recovery.next, new RegExp(`^To match the guide's figures, use Edit lab, CSV import to restore ${other.id} to the sample values\\.`)) },
    { context: "calibration", deviation: "newer-correction", name: "one of the pair edited otherwise",
      build: () => setReading(snapshot("awaiting-approval"), "GP-BAL01-03", 100016),
      expected: ["newer-correction"], action: APPROVE,
      check: ({ recoveries: [recovery], steps }) => {
        assert.match(steps[3].action, new RegExp(`^Load corrected export is offered only while GP-BAL01-03 reads ${initial("GP-BAL01-03").value} mg and GP-BAL01-20 reads ${initial("GP-BAL01-20").value} mg\\.`));
        assert.match(recovery.next, /then Load corrected export\.$/);
        assert.equal(steps[3].state, "unknown");
      } },
    { context: "calibration", deviation: "newer-correction", name: "the hero exchange undone",
      build: () => withRecords(snapshot("stale"), hero(), correction(MASS_V3_CORRECTIONS.map(([id]) => [id, initial(id).value]))),
      expected: ["newer-correction"],
      check: ({ recoveries: [recovery] }) => {
        assert.match(recovery.possible, /Load corrected export is offered again/);
        assert.equal(recovery.next, IMPORT, "the undone exchange may be imported again");
      } },
    { context: "lot", deviation: "newer-correction", name: "another reading edited",
      build: () => lotView(setReading(snapshot("stale", true), other.id, other.value + 1), "stale"),
      expected: ["newer-correction"],
      check: ({ recoveries: [recovery] }) => assert.match(recovery.next, new RegExp(`restore ${other.id}`)) },
    { context: "lot-only", deviation: "newer-correction", name: "readings not visible",
      build: () => lotOnly(setReading(snapshot("stale", true), other.id, other.value + 1), "stale"), expected: [] },
    { context: "lab", deviation: "newer-correction", name: "one of the pair edited otherwise",
      build: () => setReading(labOnly(snapshot()), "GP-BAL01-03", 100016), expected: ["newer-correction"],
      action: /^Load corrected export is offered only while GP-BAL01-03 reads/ },
    { context: "calibration", deviation: "reopened-corrected", name: "no correction record loaded",
      build: () => snapshot("stale", true), expected: ["reopened-corrected"], action: `${REFUSAL} ${REVIEW_DRAFT}`,
      check: ({ recoveries: [recovery], steps }) => {
        assert.equal(recovery.next, "Do not import the corrected export again. Continue with step 5: Check release and review Customer B's notice.");
        assert.match(recovery.unknown, /no saved correction record is loaded/);
        assert.equal(steps[3].action, "Applied: GP-BAL01-03 reads 100015 mg and GP-BAL01-20 reads 100034 mg. Do not import the corrected export again.");
      } },
    { context: "calibration", deviation: "reopened-corrected", name: "records truncated",
      build: () => { const frame = withWithdrawal(snapshot("approved", true)); frame.containment!.correctionsTruncated = 3; return frame; },
      expected: ["reopened-corrected"], action: RELEASE,
      check: ({ recoveries: [recovery] }) => {
        assert.match(recovery.possible, /GP-26Q4 has a current approval/);
        assert.match(recovery.unknown, /no saved correction record is still stored/);
      } },
    { context: "lot", deviation: "reopened-corrected", name: "lot resumes from evidence",
      build: () => lotView(snapshot("approved", true), "current"), expected: [], action: RELEASE,
      check: ({ steps }) => assert.match(steps[3].action, /^Applied: /) },
    { context: "lot-only", deviation: "reopened-corrected", name: "lot without readings",
      build: () => lotOnly(snapshot("approved", true), "current"), expected: [],
      action: "This view cannot see the readings. Open the failed calibration to check whether the two values are corrected before importing anything." },
    { context: "lab", deviation: "reopened-corrected", name: "Lab resumes from evidence",
      build: () => labOnly(snapshot("approved", true)), expected: [],
      action: CHECK_JIRA },
  ];
  const covered = new Set(rows.map(({ context, deviation }) => `${deviation}:${context === "lot-only" ? "lot" : context}`));
  for (const deviation of ["corrected-before-approval", "skipped-notice", "different-onset", "newer-correction", "reopened-corrected"])
    for (const context of ["calibration", "lot", "lab"])
      assert.ok(covered.has(`${deviation}:${context}`), `${deviation} is exercised in ${context}`);
  for (const row of rows) {
    const label = `${row.context} ${row.deviation} ${row.name}`;
    const frame = row.build();
    const result = run(row.context, frame);
    assert.deepEqual(result.recoveries.map(({ deviation }) => deviation), row.expected, label);
    if (typeof row.action === "string") assert.equal(result.current.action, row.action, `${label}: next action`);
    else if (row.action) assert.match(result.current.action, row.action, `${label}: next action`);
    row.check?.(result);
    invariants(label, frame, result);
  }
});

test("the saved-onset exercise continues instead of being sent back to the unpinned assessment", () => {
  const steps: { context: Context; name: string; build: () => Frame | LabView; next: "exercise" | "applied" | "restore" }[] = [
    { context: "calibration", name: "14 July saved, exchange not applied", next: "exercise",
      build: () => saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET) },
    { context: "lab", name: "14 July saved, exchange not applied", next: "exercise",
      build: () => saveOnset(labOnly(snapshot()), MASS_V3_JULY_ONSET) },
    { context: "calibration", name: "14 July saved, exchange applied", next: "applied",
      build: () => MASS_V3_ONSET_CORRECTIONS.reduce((frame, [id, value]) => setReading(frame, id, value),
        saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET)) },
    { context: "calibration", name: "another onset saved", next: "restore",
      build: () => saveOnset(snapshot("stale"), SAMPLE_V3_EVENTS[0].at) },
  ];
  for (const step of steps) {
    const label = `${step.context} ${step.name}`;
    const frame = step.build();
    const result = run(step.context, frame);
    const [recovery] = result.recoveries;
    assert.equal(recovery.deviation, "different-onset", label);
    if (step.next === "exercise") {
      assert.match(recovery.next, /^Continue the saved-onset exercise\. .*Preview import, and check that the total stays at 11 and one flagged result moves from GP-26Q3 to GP-26Q4\./, label);
      assert.doesNotMatch(recovery.next, /^(Open the failed calibration, then c|C)hoose Propose restoring/, `${label}: restoring is not the next step`);
      assert.match(recovery.next, /To return to the hero run instead, (open the failed calibration, then )?choose Propose restoring the unpinned assessment\. A different person/, label);
    } else if (step.next === "applied") {
      assert.match(recovery.next, /^The saved-onset exchange is applied\. Hold, approve and release on this evidence if you want to show it\. To return to the hero run, (open the failed calibration, then )?choose Propose restoring the unpinned assessment\. A different person then chooses Approve restoration/, label);
      assert.match(result.headline!, /^Saved onset: The 14 July onset is saved\. Next action: The saved-onset exchange is applied\./, label);
      assert.doesNotMatch(result.headline!, /Next action: (?:Open the failed calibration, then )?[Cc]hoose Propose restoring/, `${label}: the header does not lead with restoring`);
      assert.doesNotMatch(recovery.next, /saved-onset exercise/, label);
    } else {
      assert.match(recovery.next, /^Choose Propose restoring the unpinned assessment\./, label);
      assert.doesNotMatch(recovery.next, /saved-onset exercise/, label);
    }
    invariants(label, frame, result);
  }
});

test("WE-05: Lab checks Jira status for an applied saved-onset exchange", () => {
  const frame = MASS_V3_ONSET_CORRECTIONS.reduce(
    (current, [id, value]) => setReading(current, id, value),
    saveOnset(labOnly(snapshot()), MASS_V3_JULY_ONSET),
  );
  const result = run("lab", frame);
  assert.match(result.nextAction, /^The saved-onset exchange is applied\. .*check GP-26Q4's Jira status/);
  assert.match(result.nextAction, /Propose restoring the unpinned assessment/);
  assert.doesNotMatch(result.nextAction, /approve and release/);
  assert.doesNotMatch(result.recoveries[0].possible, /and the release/);
});

test("an applied saved-onset exchange keeps the header on hold, approve and release instead of leading with restoring", async () => {
  const frame = MASS_V3_ONSET_CORRECTIONS.reduce(
    (current, [id, value]) => setReading(current, id, value),
    saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET),
  );
  const app = harness(frame);
  const view = render(<App mode="panel" client={app.client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  const headline = rail.querySelector(".walkthrough-action")!.textContent!;
  assert.match(headline, /^Saved onset: The 14 July onset is saved\. Next action: The saved-onset exchange is applied\. Hold, approve and release on this evidence if you want to show it\./);
  const next = headline.slice(headline.indexOf("Next action: ") + "Next action: ".length);
  assert.doesNotMatch(next, /^(?:Open the failed calibration, then )?[Cc]hoose Propose restoring/);
  assert.match(next, /To return to the hero run, choose Propose restoring the unpinned assessment\. A different person then chooses Approve restoration/);
  assert.match(rail.querySelector('[data-deviation="different-onset"]')!.textContent!, /A current hold, a second-person approval and the release on this evidence remain possible/);
  view.unmount();
});

function harness(stored: Frame | LabView) {
  const requests: string[] = [];
  const client: Client = {
    async request<T>(name: string) {
      requests.push(name);
      if (name === "panelSnapshot" || name === "labSnapshot") return stored as T;
      if (name === "onsetCandidates") return { onsetCandidates: [], checkProposals: [] } as T;
      if (name === "listCases") return { cases: [] } as T;
      assert.fail(`Unexpected request: ${name}`);
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  return { client, requests };
}

test("the initial early release points to the current step without saved-onset guidance", async () => {
  const frame = snapshot("approved");
  frame.containment!.holds[1].released = true;
  const { client } = harness(frame);
  const view = render(<App mode="panel" client={client} />);
  const rail = await view.findByRole("region", { name: "Hero walkthrough" });
  assert.match(rail.textContent!, /GP-26Q4 already reached its Jira release status/);
  assert.ok(rail.querySelector('[data-deviation="different-onset"]') === null);
  assert.equal(
    view.container.querySelector("header.journey > p")!.textContent,
    "Holds, notices and approvals are in Lots and customers below. Follow the current step above.",
  );
});

test("the panel header follows the rail and points to a saved correction", async () => {
  const before = harness(snapshot("awaiting-approval"));
  let view = render(<App mode="panel" client={before.client} />);
  await view.findByRole("region", { name: "Hero walkthrough" });
  const header = () =>
    view.container.querySelector("header.journey > p")!.textContent!;
  assert.equal(
    header(),
    "Holds, notices and approvals are in Lots and customers below. Follow the current step above.",
  );
  assert.doesNotMatch(header(), /Use Edit lab to compare/);
  view.unmount();

  const frame = withRecords(snapshot("stale", true), hero());
  const latest = frame.containment!.corrections!.at(-1)!;
  latest.after = { ...latest.after, hash: frame.report!.hash };
  const corrected = harness(frame);
  view = render(<App mode="panel" client={corrected.client} />);
  await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(
    header(),
    "A correction is saved for this evidence. See What the correction changed below.",
  );
  view.unmount();

  const earlierFrame = withRecords(snapshot("stale", true), hero());
  const earlierCorrection = earlierFrame.containment!.corrections!.at(-1)!;
  earlierCorrection.after = {
    ...earlierCorrection.after,
    hash: `${earlierFrame.report!.hash.slice(0, -1)}${earlierFrame.report!.hash.endsWith("0") ? "1" : "0"}`,
  };
  assert.notEqual(earlierCorrection.after.hash, earlierFrame.report!.hash);
  const earlier = harness(earlierFrame);
  view = render(<App mode="panel" client={earlier.client} />);
  await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(
    header(),
    "A correction is saved for earlier evidence. See What the correction changed below.",
  );
  view.unmount();

  const saved = harness(saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET));
  view = render(<App mode="panel" client={saved.client} />);
  await view.findByRole("region", { name: "Hero walkthrough" });
  assert.equal(
    header(),
    "Holds, notices and approvals are in Lots and customers below. Follow the saved-onset guidance above.",
  );
  view.unmount();
});

test("the rendered rail shows each recovery with its headline without new requests", async () => {
  const cases: {
    mode: "panel" | "lab";
    stored: Frame | LabView;
    deviations: Deviation[];
    headline: RegExp;
    requests: string[];
  }[] = [
    { mode: "panel", stored: withRecords(withoutDraft(snapshot("awaiting-approval", true)), hero([])),
      deviations: ["corrected-before-approval", "skipped-notice"],
      headline: /^Step 6 of 7: Re-hold, approve and release\. Next action: Choose Approve release under the held source calibration\.$/,
      requests: ["panelSnapshot", "onsetCandidates"] },
    { mode: "panel", stored: lotView(snapshot("stale"), "stale", { onsetNeedsReapproval: true }),
      deviations: ["different-onset"],
      headline: /^Saved onset: An onset is saved\. Next action: Open the failed calibration, then choose Propose restoring the unpinned assessment\./,
      requests: ["panelSnapshot"] },
    { mode: "lab", stored: setReading(labOnly(snapshot()), "GP-BAL01-03", 100016),
      deviations: ["newer-correction"], headline: /^Step 4 of 7: Correct two values\. Next action: Load corrected export is offered only while/,
      requests: ["labSnapshot", "onsetCandidates"] },
    { mode: "panel", stored: snapshot("awaiting-approval"), deviations: [],
      headline: /^Step 3 of 7: Approve the original hold\. Next action: Choose Approve release under the held source calibration\.$/,
      requests: ["panelSnapshot", "onsetCandidates"] },
  ];
  for (const entry of cases) {
    const app = harness(entry.stored);
    const view = render(<App mode={entry.mode} client={app.client} />);
    const rail = await view.findByRole("region", { name: "Hero walkthrough" });
    assert.match(within(rail).getByText(/^(?:Step \d of 7:|Saved onset:)/).textContent!, entry.headline);
    const shown = [...rail.querySelectorAll("[data-deviation]")];
    assert.deepEqual(shown.map((node) => node.getAttribute("data-deviation")), entry.deviations);
    const headline = rail.querySelector(".walkthrough-action")!.textContent!;
    for (const node of shown) {
      assert.equal(node.getAttribute("role"), "note");
      assert.match(node.textContent!, /Still possible: /);
      const repeated = node.getAttribute("data-deviation") === "different-onset" && headline.includes("Next action: ");
      if (repeated) assert.doesNotMatch(node.textContent!, /Next: /, `${entry.mode}: the saved-onset body does not repeat the header's next action`);
      else assert.match(node.textContent!, /Next: /);
      assert.match(node.textContent!, /Not established by this view: /);
    }
    await waitFor(() => assert.deepEqual(app.requests, entry.requests));
    view.unmount();
  }
});

test("the saved-onset header says the next action once and every other line stays in the body", async () => {
  const julyApplied = () => MASS_V3_ONSET_CORRECTIONS.reduce(
    (frame, [id, value]) => setReading(frame, id, value),
    saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET),
  );
  const cases: { name: string; mode: "panel" | "lab"; stored: Frame | LabView }[] = [
    { name: "panel saved-onset exercise", mode: "panel",
      stored: saveOnset(snapshot("stale"), MASS_V3_JULY_ONSET) },
    { name: "lab saved-onset exercise", mode: "lab",
      stored: saveOnset(labOnly(snapshot()), MASS_V3_JULY_ONSET) },
    { name: "panel saved-onset exchange applied", mode: "panel", stored: julyApplied() },
    { name: "panel another onset saved", mode: "panel",
      stored: saveOnset(snapshot("stale"), SAMPLE_V3_EVENTS[0].at) },
    { name: "panel onset needs re-approval", mode: "panel",
      stored: lotView(snapshot("stale"), "stale", { onsetNeedsReapproval: true }) },
    { name: "panel lot without readings", mode: "panel",
      stored: lotOnly(snapshot("stale"), "stale", { onsetNeedsReapproval: true }) },
  ];
  for (const entry of cases) {
    const frame = entry.stored;
    const result = run(entry.mode === "lab" ? "lab" : "calibration", frame);
    const app = harness(frame);
    const view = render(<App mode={entry.mode} client={app.client} />);
    const rail = await view.findByRole("region", { name: "Hero walkthrough" });
    const headline = rail.querySelector(".walkthrough-action")!.textContent!;
    assert.ok(headline.startsWith("Saved onset: ") || headline.startsWith("Saved-onset exercise: "), entry.name);
    const marker = "Next action: ";
    assert.ok(headline.includes(marker), `${entry.name}: the header carries the next action`);
    const next = headline.slice(headline.indexOf(marker) + marker.length);
    assert.equal(next, result.recoveries[0].next, `${entry.name}: the header uses the saved-onset next action`);
    assert.equal(rail.textContent!.split(next).length - 1, 1, `${entry.name}: the next action is said once`);
    const recovery = rail.querySelector('[data-deviation="different-onset"]')!;
    const body = recovery.textContent!;
    assert.ok(body.includes(`${result.recoveries[0].title}. Still possible: ${result.recoveries[0].possible}`), entry.name);
    assert.ok(body.includes(`Not established by this view: ${result.recoveries[0].unknown}`), entry.name);
    assert.doesNotMatch(body, /Next: /, `${entry.name}: the body does not repeat the next action`);
    assert.ok(within(rail).getByText("Show all steps"), entry.name);
    view.unmount();
  }
});

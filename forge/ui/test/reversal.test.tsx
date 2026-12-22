import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  flagged,
  type LookBackReport,
  type Measurement,
} from "../../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import {
  ContainmentService,
  FIXTURE_HOLDER,
  HELD_LABEL,
  mirror,
  type ContainmentRecord,
} from "../../src/containment.ts";
import type { MappedRecord } from "../../src/database.ts";
import { SAMPLE_LABEL, commentBody, type JiraIssue } from "../../src/jira.ts";
import { correctionKey, correctionOutboxKey } from "../../src/onset-key.ts";
import { EvidenceUnavailable } from "../../src/read-auth.ts";
import { isReleaseStatus, type SiteSettings } from "../../src/records.ts";
import {
  addCorrectionRecords,
  changedMeasurements,
  CORRECTION_LIMIT,
  correctionSide,
  customerReviewChanges,
  flaggedForReview,
  totalsEqual,
  type CorrectionRecord,
  type CorrectionView,
} from "../../src/reversal.ts";
import {
  LabService,
  sampleRecords,
  type LabSnapshot,
} from "../../src/service.ts";
import { Panel, type PanelData } from "../src/Panel.tsx";
import { lotApprovalUnknown, ReleaseBlockers } from "../src/ReleaseBlockers.tsx";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import { recordTime } from "../src/Reversal.tsx";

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
const { cleanup, fireEvent, render, waitFor, within } = await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const SITE = "fictional-site";
const JUDGE = "fictional-judge-account";
const SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "jira",
  releaseStatus: "Done",
};
/** Writes Jira would receive; reads stay out of this list. */
const JIRA_READS = new Set(["issue", "findSample", "findComment", "transitions"]);

const byTime = (a: { at: string; id: string }, b: { at: string; id: string }) =>
  a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * A fictional Forge SQL and Jira for the mass-v3 walkthrough: records,
 * measurements, containment state and notice work items in memory. Saves are
 * written through the real LabService and ContainmentService.
 */
function heroFixture() {
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const base = V3.lab();
  const failureRecord = records.find(
    (entry) => entry.record.data.id === V3.failureId,
  )!;
  const failureIssueId = failureRecord.issueId!;
  const measurements = new Map<string, Measurement>(
    [...base.measurements].sort(byTime).map((row) => [row.id, structuredClone(row)]),
  );
  const checks = base.checks ?? [];
  const states = new Map<string, ContainmentRecord>();
  const settings: SiteSettings = { ...SETTINGS };
  const statuses = new Map<string, { name: string; id?: string }>();
  const extraIssues = new Map<string, JiraIssue>();
  const removedLabels = new Map<string, Set<string>>();
  const comments: { issueId: string; text: string; author?: string }[] = [];
  let notices = 0;
  const dbWrites = { putMeasurements: 0, putContainment: 0, putRecord: 0 };
  const jiraCalls: string[] = [];
  let lease: { owner: string; expiry: number } | undefined;

  const issueFor = (id: string): JiraIssue => {
    const entry = records.find((item) => item.issueId === id);
    if (entry) {
      const state = states.get(id);
      const source = state?.hold
        ? records.find((item) => item.issueId === state.hold!.calibrationIssueId)
        : undefined;
      return {
        id,
        key: entry.issueKey!,
        fields: {
          project: { id: SETTINGS.projectId },
          status: statuses.get(id) ?? { name: state?.hold ? "Held" : "Open" },
          labels: [SAMPLE_LABEL, ...(state?.hold ? [HELD_LABEL] : [])].filter(
            (label) => !removedLabels.get(id)?.has(label),
          ),
          issuelinks: records.flatMap((item) =>
            item.record.kind === "instrument"
              ? [
                  {
                    type: { id: SETTINGS.linkTypeId },
                    outwardIssue: { id: item.issueId! },
                  },
                ]
              : [],
          ),
        },
        properties: {
          asfound: entry.record,
          ...(state?.hold && source
            ? {
                "asfound-containment": mirror(
                  state,
                  `/browse/${source.issueKey}`,
                ),
              }
            : {}),
        },
      };
    }
    const issue = extraIssues.get(id);
    if (!issue) throw new Error(`Unknown work item ${id}`);
    return issue;
  };

  const jira = {
    async issue(id: string) {
      jiraCalls.push("issue");
      return issueFor(id);
    },
    async findSample(projectId: string, label: string) {
      jiraCalls.push("findSample");
      const found = [...extraIssues.values()].find(
        (issue) =>
          issue.fields.project.id === projectId &&
          issue.fields.labels.includes(label),
      );
      return found && { id: found.id, key: found.key };
    },
    async createNotice(
      projectId: string,
      _issueTypeId: string,
      lotId: string,
      label: string,
      text: string,
      property: unknown,
    ) {
      jiraCalls.push("createNotice");
      notices++;
      const id = String(90000 + notices);
      extraIssues.set(id, {
        id,
        key: `NOTICE-${notices}`,
        fields: {
          project: { id: projectId },
          status: { name: "To Do" },
          labels: [SAMPLE_LABEL, label, "asfound-draft-notice"],
          issuelinks: [],
          summary: `Draft customer notice: ${lotId}`,
          description: commentBody(text),
        },
        properties: { "asfound-notice": property },
      });
      return { id, key: `NOTICE-${notices}` };
    },
    async link() {
      jiraCalls.push("link");
      return true;
    },
    async markNoticeWithdrawn(issueId: string, evidence: unknown) {
      jiraCalls.push("markNoticeWithdrawn");
      const issue = extraIssues.get(issueId);
      if (!issue) throw new Error(`Unknown notice ${issueId}`);
      issue.fields.labels.push("asfound-notice-withdrawn");
      issue.properties = {
        ...issue.properties,
        "asfound-notice-withdrawal": evidence,
      };
    },
    async setContainment(issueId: string, value: unknown) {
      jiraCalls.push("setContainment");
      const issue = extraIssues.get(issueId);
      if (issue) issue.properties = { ...issue.properties, "asfound-containment": value };
    },
    async addLabel(issueId: string, label: string) {
      jiraCalls.push("addLabel");
      removedLabels.get(issueId)?.delete(label);
      const issue = extraIssues.get(issueId);
      if (issue && !issue.fields.labels.includes(label))
        issue.fields.labels.push(label);
    },
    async removeLabel(issueId: string, label: string) {
      jiraCalls.push("removeLabel");
      if (!removedLabels.has(issueId)) removedLabels.set(issueId, new Set());
      removedLabels.get(issueId)!.add(label);
      const issue = extraIssues.get(issueId);
      if (issue)
        issue.fields.labels = issue.fields.labels.filter((entry) => entry !== label);
    },
    async deleteContainment(issueId: string) {
      jiraCalls.push("deleteContainment");
      const issue = extraIssues.get(issueId);
      if (issue?.properties) delete issue.properties["asfound-containment"];
    },
    async findComment() {
      jiraCalls.push("findComment");
      return undefined;
    },
    async comment(issueId: string, text: string, author?: string) {
      jiraCalls.push("comment");
      comments.push({ issueId, text, author });
    },
    async transitions() {
      jiraCalls.push("transitions");
      return [];
    },
    async transition() {
      jiraCalls.push("transition");
    },
  };

  const db = {
    async getSettings() {
      return structuredClone(settings);
    },
    async isResetting() {
      return false;
    },
    async isSampleCreating() {
      return false;
    },
    async listRecords() {
      return structuredClone(records);
    },
    async lotCustomerConflicts() {
      return new Map();
    },
    async listMeasurements() {
      return structuredClone([...measurements.values()]);
    },
    async listChecks() {
      return structuredClone(checks);
    },
    async listRuns() {
      return [];
    },
    async listEvidenceInputs() {
      return [];
    },
    async listEvidenceConfirmers() {
      return [];
    },
    async getRun() {
      return undefined;
    },
    async getContainment(_site: string, issueId: string) {
      return structuredClone(states.get(issueId));
    },
    async putContainment(_site: string, state: ContainmentRecord) {
      dbWrites.putContainment++;
      states.set(state.lotIssueId, structuredClone(state));
    },
    async leaseSecondsRemaining() {
      return lease
        ? Math.max(0, lease.expiry - Math.floor(Date.now() / 1000))
        : 0;
    },
    async acquireLease(
      _site: string,
      _name: string,
      owner: string,
      ttl: number,
    ) {
      const now = Math.floor(Date.now() / 1000);
      if (lease && lease.expiry > now && lease.owner !== owner) return false;
      lease = { owner, expiry: now + ttl };
      return true;
    },
    async releaseLease(_site: string, _name: string, owner: string) {
      if (lease?.owner === owner) lease = undefined;
    },
    async putRecord() {
      dbWrites.putRecord++;
    },
    async putMeasurements(
      _site: string,
      rows: { row: Measurement }[],
    ) {
      dbWrites.putMeasurements++;
      for (const { row } of rows) measurements.set(row.id, structuredClone(row));
    },
  };

  const service = new LabService(
    db as unknown as ConstructorParameters<typeof LabService>[0],
    jira as unknown as ConstructorParameters<typeof LabService>[1],
    V3,
  );
  const containment = new ContainmentService(
    db as unknown as ConstructorParameters<typeof ContainmentService>[0],
    jira as unknown as ConstructorParameters<typeof ContainmentService>[1],
    service,
  );
  const dataWrites = () =>
    dbWrites.putMeasurements + dbWrites.putContainment + dbWrites.putRecord;
  const jiraWrites = () =>
    jiraCalls.filter((name) => !JIRA_READS.has(name)).length;
  const lotIssueId = (lotId: string) =>
    records.find(
      (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
    )!.issueId!;
  const setLotStatus = (lotId: string, status: { name: string; id?: string }) => {
    statuses.set(lotIssueId(lotId), status);
  };
  return {
    records,
    failureIssueId,
    states,
    statuses,
    settings,
    setLotStatus,
    extraIssues,
    db,
    jira,
    service,
    containment,
    dataWrites,
    jiraWrites,
    lotIssueId,
    resetCalls: () => {
      jiraCalls.length = 0;
    },
  };
}

type Fixture = ReturnType<typeof heroFixture>;

function snapshotReport(snapshot: LabSnapshot): LookBackReport {
  const calibration = snapshot.lab.calibrations.find(
    (entry) => entry.id === V3.failureId,
  )!;
  return reportForCalibration(snapshot.lab, calibration, snapshot.settings.policy);
}

/** The two recorded values swapped, read from the snapshot being amended. */
function exchange(
  snapshot: LabSnapshot,
  first: string,
  second: string,
): Measurement[] {
  const a = snapshot.lab.measurements.find((row) => row.id === first)!;
  const b = snapshot.lab.measurements.find((row) => row.id === second)!;
  return [
    { ...a, value: b.value },
    { ...b, value: a.value },
  ];
}

async function captureConsoleError<T>(
  action: () => Promise<T>,
): Promise<{ result: T; messages: string[] }> {
  const messages: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    messages.push(args.map((entry) => String(entry)).join(" "));
  };
  try {
    return { result: await action(), messages };
  } finally {
    console.error = original;
  }
}

async function panelData(f: Fixture): Promise<PanelData> {
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  const panel = await f.service.panel(SITE, f.failureIssueId);
  return { ...panel, containment: view };
}

/** The App lot view: ReleaseBlockers inside the Panel, with App's unknown-approval masking. */
function AppLot({ data }: { data: PanelData }) {
  const lot = data.lotContext!;
  const released = isReleaseStatus(data.settings, lot.status, lot.statusId);
  return (
    <Panel
      data={released && lotApprovalUnknown(lot)
        ? { ...data, lotContext: { ...lot, releaseBlocked: undefined } }
        : data}
      openIssue={() => {}}
      onLotAction={() => {}}
      readiness={<ReleaseBlockers lot={lot} released={released} />}
    />
  );
}

/**
 * The hero walkthrough up to the withdrawn draft: the fictional technician's
 * hold on GP-26Q4 approved by the judge, a draft for Customer B on GP-26Q2,
 * the saved 03 and 20 exchange, then the obsolete draft withdrawn.
 */
async function runHero() {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q4 = f.lotIssueId("GP-26Q4");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: q4,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "fixture-hold-1",
      by: FIXTURE_HOLDER,
      ready: true,
      privateEvidence: true,
    },
  });
  const approved = await f.containment.sign(
    SITE,
    f.failureIssueId,
    "GP-26Q4",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.equal(approved.approved, true);
  const signedAt = f.states.get(q4)!.hold!.signedAt;
  assert.ok(signedAt, "the approval records when it was approved");
  const drafted = await f.containment.draftNotice(
    SITE,
    f.failureIssueId,
    "GP-26Q2",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.ok(drafted.noticeIssueId);
  assert.ok(drafted.noticeIssueKey);
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in saved));
  const afterSave = await f.service.readSnapshot(SITE);
  const reportAfter = snapshotReport(afterSave);
  const access = {
    verifySnapshot: async () => {},
    readIssue: async (id: string) => f.jira.issue(id),
  };
  await f.containment.withdrawNotice(
    SITE,
    f.failureIssueId,
    "GP-26Q2",
    drafted.noticeIssueId!,
    reportAfter.hash,
    afterSave.revision,
    async () => {},
    access as unknown as Parameters<ContainmentService["withdrawNotice"]>[7],
  );
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  return {
    f,
    initial,
    afterSave,
    reportBefore,
    reportAfter,
    signedAt: signedAt!,
    noticeKey: drafted.noticeIssueKey!,
    view,
  };
}

/**
 * The released walkthrough: the fictional technician's hold on GP-26Q4 is
 * approved on the original evidence, a draft notice is written for its
 * customer, the lot reaches Done and the transition settles, and only then
 * the saved 03 and 20 exchange applies the correction.
 */
async function runReleasedHero() {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q4 = f.lotIssueId("GP-26Q4");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: q4,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "fixture-hold-1",
      by: FIXTURE_HOLDER,
      ready: true,
      privateEvidence: true,
    },
  });
  const approved = await f.containment.sign(
    SITE,
    f.failureIssueId,
    "GP-26Q4",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.equal(approved.approved, true);
  const drafted = await f.containment.draftNotice(
    SITE,
    f.failureIssueId,
    "GP-26Q4",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.ok(drafted.noticeIssueKey);
  // The lot reaches Done and the transition settles before the correction.
  f.setLotStatus("GP-26Q4", { name: "Done", id: "31" });
  const beforeCorrection = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  const releasedBefore = beforeCorrection.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(releasedBefore.released, true);
  assert.equal(releasedBefore.gate, "approved");
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in saved));
  const afterSave = await f.service.readSnapshot(SITE);
  const reportAfter = snapshotReport(afterSave);
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  return {
    f,
    initial,
    afterSave,
    reportBefore,
    reportAfter,
    noticeKey: drafted.noticeIssueKey!,
    view,
  };
}

const card = (region: HTMLElement, index = 0) => {
  const cards = region.querySelectorAll("article.correction-card");
  assert.ok(cards.length > index, "the correction card is shown");
  return cards[index] as HTMLElement;
};

function rowValues(scope: HTMLElement, rowHeading: string) {
  const rows = [...scope.querySelectorAll("tr")];
  const row = rows.find(
    (entry) => entry.querySelector('th[scope="row"]')?.textContent === rowHeading,
  );
  assert.ok(row, `row ${rowHeading}`);
  return [...row.querySelectorAll("td")].map((cell) => cell.textContent);
}

test("the hero correction shows equal totals, Customer B leaving review, the stale approval, the withdrawn draft and two different hashes", async () => {
  const hero = await runHero();
  const corrections = hero.view.corrections;
  assert.equal(corrections?.length, 1);
  const correction = corrections![0];
  assert.equal(correction.before.hash, hero.reportBefore.hash);
  assert.equal(correction.after.hash, hero.reportAfter.hash);
  assert.notEqual(correction.before.hash, correction.after.hash);
  assert.equal(totalsEqual(correction.before, correction.after), true);
  assert.deepEqual(customerReviewChanges(correction.before, correction.after), {
    left: ["Fictional Customer B"],
    entered: [],
    stayed: ["Fictional Customer C"],
  });
  const stale = correction.staleApprovals[0];
  assert.equal(stale?.lotId, "GP-26Q4");
  assert.equal(stale?.approver, "account");
  assert.equal(stale?.holder, "fictional");
  assert.equal(stale?.fictionalHolder, true);
  assert.equal(stale?.approvedAt, hero.signedAt);
  assert.equal(
    JSON.stringify(corrections).includes(JUDGE),
    false,
    "the correction view carries no approver account id",
  );
  assert.equal(
    JSON.stringify(corrections).includes(FIXTURE_HOLDER),
    false,
    "the correction view carries no holder account id",
  );
  assert.equal(correction.notices.withdrawn.length, 1);
  assert.equal(correction.notices.withdrawn[0].issueKey, hero.noticeKey);
  assert.equal(correction.notices.withdrawn[0].customer, "Fictional Customer B");
  assert.equal(correction.notices.withdrawn[0].lotId, "GP-26Q2");

  const data = await panelData(hero.f);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const region = view.getByRole("region", {
    name: "What the correction changed",
  });
  const first = card(region);
  assert.equal(first.querySelector("h3")?.textContent, "Correction 1 (latest)");
  // The decision summary reads the stored record and the lot's current gate.
  const delta = first.querySelector(".decision-delta");
  assert.ok(delta, "the decision summary is shown");
  assert.equal(
    delta.querySelector(".decision-delta-headline")?.textContent,
    "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.",
  );
  assert.equal(
    data.containment?.holds.find((hold) => hold.lotId === "GP-26Q4")?.gate,
    "stale",
  );
  assert.equal(
    delta.querySelector(".decision-delta-renew")?.textContent,
    "On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release.",
  );
  // Only a hold whose evidence is still stale earns the renew line.
  for (const gate of ["approved", "awaiting-approval"] as const) {
    const settled = render(
      <Panel
        data={{
          ...data,
          containment: {
            ...data.containment!,
            holds: data.containment!.holds.map((hold) =>
              hold.lotId === "GP-26Q4" ? { ...hold, gate, evidenceStale: undefined } : hold,
            ),
          },
        }}
        openIssue={() => {}}
      />,
    );
    const settledDelta = settled.container.querySelector(".decision-delta");
    assert.ok(settledDelta, `the decision summary is shown with gate ${gate}`);
    assert.ok(
      settled.container.querySelector(".decision-delta-renew") === null,
      `no renew line with gate ${gate}`,
    );
    settled.unmount();
  }
  assert.ok(
    within(first).getByText("Totals are equal before and after."),
    "the equal totals line is shown",
  );
  assert.deepEqual(rowValues(first, "Still conforms"), ["49", "49", "Same"]);
  assert.deepEqual(rowValues(first, "Now fails"), ["8", "8", "Same"]);
  assert.deepEqual(rowValues(first, "Indeterminate"), ["8", "8", "Same"]);
  assert.deepEqual(rowValues(first, "Readings needing review"), [
    "16",
    "16",
    "Same",
  ]);
  assert.deepEqual(rowValues(first, "GP-BAL01-03"), [
    "GP-26Q2",
    "100,034 mg",
    "100,015 mg",
  ]);
  assert.deepEqual(rowValues(first, "GP-BAL01-20"), [
    "GP-26Q4",
    "100,015 mg",
    "100,034 mg",
  ]);
  assert.deepEqual(rowValues(first, "GP-26Q2"), [
    "1",
    "0",
    "now fails",
    "still conforms",
  ]);
  assert.deepEqual(rowValues(first, "GP-26Q4"), [
    "7",
    "8",
    "now fails",
    "now fails",
  ]);
  const text = first.textContent ?? "";
  assert.match(text, /Fictional Customer B left review\./);
  assert.match(text, /Fictional Customer C stays in review\./);
  assert.doesNotMatch(text, /Fictional Customer B (?:stays|entered)/);
  assert.match(text, /GP-26Q4: approval by an Atlassian account recorded/);
  assert.ok(
    text.includes(`recorded ${recordTime(hero.signedAt)}`),
    "the approval time is shown",
  );
  assert.match(text, /fictional sample technician's hold/);
  assert.match(text, /no longer covers the corrected evidence/);
  assert.ok(text.includes(`Draft ${hero.noticeKey} for Fictional Customer B on GP-26Q2 was withdrawn.`));
  assert.ok(text.includes(hero.reportBefore.hash));
  assert.ok(text.includes(hero.reportAfter.hash));
  assert.ok(first.querySelectorAll(".hash").length >= 2);
  // Neither dashes nor assurance words appear in the new record's text.
  assert.doesNotMatch(text, /[\u2013\u2014]/);
  assert.doesNotMatch(
    text,
    /\b(signed|compliant|certified|validated|tamper-evident|immutable|recall|safe|first)\b/i,
  );
});

test("the panel repeats the latest saved correction headline under the consequence line", async () => {
  const hero = await runHero();
  const data = await panelData(hero.f);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const heading = view.container.querySelector(".failure-heading")!;
  const consequence = heading.querySelector(".consequence")!;
  const decision = heading.querySelector(".decision-headline")!;
  const agreement = heading.querySelector(".model-agreement")!;
  assert.ok(decision, "the latest saved correction headline is repeated at the top");
  assert.equal(
    decision.textContent,
    "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence. On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release. See what the correction changed",
  );
  assert.ok(
    consequence.compareDocumentPosition(decision) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the decision headline sits directly under the consequence line",
  );
  assert.ok(
    decision.compareDocumentPosition(agreement) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
    "the model agreement line stays under the decision headline",
  );
  // The outdated approval is stated beside the next action, never behind a disclosure.
  const next = heading.querySelector(".next-action")!;
  assert.match(
    next.textContent!,
    /On hold: lot GP-26Q4\. The hold or approval is for older evidence\. Renew the hold before release\./,
  );
  const safety = [decision, next, ...view.container.querySelectorAll(".gate, .gate-reason")];
  assert.ok(view.container.querySelectorAll(".gate").length > 0);
  for (const line of safety) assert.ok(line.closest("details") === null, line.textContent!);
  const link = decision.querySelector("a")!;
  assert.equal(link.getAttribute("href"), "#correction-record");
  assert.equal(link.textContent, "See what the correction changed");
  assert.ok(view.container.querySelector("#correction-record"), "the link target is on the panel");
  assert.equal(
    view.container.querySelectorAll(".decision-headline").length,
    1,
    "the full correction record keeps its own Decision summary",
  );
  view.unmount();

  const without = render(
    <Panel
      data={{ ...data, containment: { ...data.containment!, corrections: [] } }}
      openIssue={() => {}}
    />,
  );
  assert.ok(without.container.querySelector(".decision-headline") === null);
  without.unmount();

  const otherHash = render(
    <Panel
      data={{ ...data, report: { ...data.report!, hash: "f".repeat(64) } }}
      openIssue={() => {}}
    />,
  );
  assert.ok(
    otherHash.container.querySelector(".decision-headline") === null,
    "a correction for older evidence is not repeated under the current consequence",
  );
});

test("the correction record survives a reload from stored state", async () => {
  const hero = await runHero();
  const first = render(
    <Panel data={await panelData(hero.f)} openIssue={() => {}} />,
  );
  assert.ok(
    first.getByRole("region", { name: "What the correction changed" }),
  );
  first.unmount();
  // A reload reads storage again through fresh service instances.
  const reloadedService = new LabService(
    hero.f.db as unknown as ConstructorParameters<typeof LabService>[0],
    hero.f.jira as unknown as ConstructorParameters<typeof LabService>[1],
    V3,
  );
  const reloadedContainment = new ContainmentService(
    hero.f.db as unknown as ConstructorParameters<typeof ContainmentService>[0],
    hero.f.jira as unknown as ConstructorParameters<typeof ContainmentService>[1],
    reloadedService,
  );
  const view = await reloadedContainment.snapshot(
    SITE,
    hero.f.failureIssueId,
    JUDGE,
  );
  const panel = await reloadedService.panel(SITE, hero.f.failureIssueId);
  const stored = hero.f.states.get(correctionKey(hero.f.failureIssueId));
  assert.equal(stored?.corrections?.length, 1);
  const view2 = render(
    <Panel
      data={{ ...panel, containment: view }}
      openIssue={() => {}}
    />,
  );
  const region = view2.getByRole("region", {
    name: "What the correction changed",
  });
  const text = region.textContent ?? "";
  assert.match(text, /Totals are equal before and after\./);
  assert.match(text, /Fictional Customer B left review\./);
  assert.match(text, /no longer covers the corrected evidence/);
  assert.match(text, new RegExp(`Draft ${hero.noticeKey} .* was withdrawn\\.`));
  assert.ok(text.includes(hero.reportBefore.hash));
  assert.ok(text.includes(hero.reportAfter.hash));
  // The rendered record is the stored record, unchanged by the first view.
  assert.deepEqual(view.corrections, hero.view.corrections);
});

test("a second correction appends and the record lists corrections newest first", async () => {
  const hero = await runHero();
  const second = await hero.f.service.saveMeasurements(
    SITE,
    hero.afterSave.revision,
    exchange(hero.afterSave, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in second));
  const stored = hero.f.states.get(correctionKey(hero.f.failureIssueId))!
    .corrections!;
  assert.equal(stored.length, 2);
  assert.equal(stored[0].after.hash, hero.reportAfter.hash);
  assert.equal(stored[1].before.hash, hero.reportAfter.hash);
  assert.equal(stored[1].after.hash, hero.reportBefore.hash);
  const data = await panelData(hero.f);
  assert.equal(data.containment!.corrections!.length, 2);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const region = view.getByRole("region", {
    name: "What the correction changed",
  });
  const headings = [...region.querySelectorAll("article.correction-card h3")].map(
    (heading) => heading.textContent,
  );
  assert.deepEqual(headings, ["Correction 2 (latest)", "Correction 1 (earlier)"]);
  const newest = card(region, 0);
  const older = card(region, 1);
  const newestText = newest.textContent ?? "";
  const olderText = older.textContent ?? "";
  assert.match(newestText, /Totals are equal before and after\./);
  assert.ok(newestText.includes(hero.reportAfter.hash));
  assert.ok(newestText.includes(hero.reportBefore.hash));
  assert.ok(!newestText.includes(hero.noticeKey), "the earlier withdrawal stays on the earlier correction");
  // The earlier correction keeps its facts after the later save.
  assert.match(olderText, /Fictional Customer B left review\./);
  assert.match(olderText, /no longer covers the corrected evidence/);
  assert.ok(olderText.includes(`Draft ${hero.noticeKey} for Fictional Customer B on GP-26Q2 was withdrawn.`));
  const newestRows = rowValues(newest, "GP-BAL01-03");
  assert.deepEqual(newestRows, ["GP-26Q2", "100,015 mg", "100,034 mg"]);
});

test("viewing the correction record makes zero Jira writes and changes no stored data", async () => {
  const hero = await runHero();
  hero.f.resetCalls();
  const dataWrites = hero.f.dataWrites();
  const data = await panelData(hero.f);
  let attached = 0;
  const view = render(
    <Panel
      data={data}
      openIssue={() => {}}
      attachRecord={async () => {
        attached++;
      }}
    />,
  );
  const region = view.getByRole("region", {
    name: "What the correction changed",
  });
  assert.ok(region);
  assert.equal(hero.f.dataWrites(), dataWrites, "no stored row changed");
  assert.equal(hero.f.jiraWrites(), 0, "Jira received no writes");
  assert.equal(attached, 0, "nothing was attached");
  view.unmount();
  assert.equal(hero.f.jiraWrites(), 0);
});

test("correction sums, review membership and flagged status come from the two computed look-backs", () => {
  const lab = V3.lab();
  const calibration = lab.calibrations.find((entry) => entry.id === V3.failureId) ??
    sampleRecords(V3).flatMap((record) =>
      record.kind === "calibration" ? [record.data] : [],
    ).find((entry) => entry.id === V3.failureId)!;
  const sorted = {
    ...lab,
    calibrations: [...lab.calibrations, calibration],
    measurements: [...lab.measurements].sort(byTime),
  };
  const before = reportForCalibration(sorted, calibration, "step");
  const corrections = new Map(MASS_V3_CORRECTIONS);
  const correctedLab = {
    ...sorted,
    measurements: sorted.measurements.map((row) =>
      corrections.has(row.id) ? { ...row, value: corrections.get(row.id)! } : row,
    ),
  };
  const after = reportForCalibration(correctedLab, calibration, "step");
  // The local flagged copy matches the engine's for every result on both sides.
  for (const result of [...before.results, ...after.results])
    assert.equal(flaggedForReview(result), flagged(result));
  const beforeSide = correctionSide(before, "1".repeat(64));
  const afterSide = correctionSide(after, "2".repeat(64));
  assert.equal(totalsEqual(beforeSide, afterSide), true);
  assert.deepEqual(
    {
      still: [beforeSide.counts["still conforms"], afterSide.counts["still conforms"]],
      fails: [beforeSide.counts["now fails"], afterSide.counts["now fails"]],
      indeterminate: [beforeSide.counts.indeterminate, afterSide.counts.indeterminate],
      review: [beforeSide.needingReview, afterSide.needingReview],
    },
    { still: [49, 49], fails: [8, 8], indeterminate: [8, 8], review: [16, 16] },
  );
  const changed = { ...afterSide, counts: { ...afterSide.counts, "now fails": 7 } };
  assert.equal(totalsEqual(beforeSide, changed), false);
  assert.deepEqual(customerReviewChanges(beforeSide, afterSide), {
    left: ["Fictional Customer B"],
    entered: [],
    stayed: ["Fictional Customer C"],
  });
  assert.deepEqual(
    customerReviewChanges(beforeSide, {
      customers: [{ customer: "Fictional Customer D", lots: ["GP-26Q1"] }],
    }),
    { left: ["Fictional Customer B", "Fictional Customer C"], entered: ["Fictional Customer D"], stayed: [] },
  );
  const changes = changedMeasurements(sorted.measurements, correctedLab.measurements);
  assert.deepEqual(
    changes.map(({ id, lot, before: was, after: now }) => ({ id, lot, was, now })),
    [
      { id: "GP-BAL01-03", lot: "GP-26Q2", was: 100034, now: 100015 },
      { id: "GP-BAL01-20", lot: "GP-26Q4", was: 100015, now: 100034 },
    ],
  );
});

test("the correction record reflows on narrow screens and is absent without a correction", async () => {
  const css = await readFile("ui/src/styles.css", "utf8");
  const block = css.slice(css.indexOf(".correction-record"));
  assert.ok(block.length > 0);
  assert.match(block, /\.correction-card \{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere;/);
  assert.match(
    block,
    /@media screen and \(max-width: 650px\) \{[\s\S]*\.correction-table thead \{[\s\S]*\.correction-table td \{\s*display: grid;[\s\S]*\.correction-table td::before \{\s*content: attr\(data-label\);/,
  );
  assert.ok(block.includes(".correction-hashes {\n    grid-template-columns: minmax(0, 1fr);"));

  const hero = heroFixture();
  const initial = await hero.service.readSnapshot(SITE);
  const report = snapshotReport(initial);
  const panel = await hero.service.panel(SITE, hero.failureIssueId);
  const data: PanelData = {
    ...panel,
    report,
    containment: { holds: [] },
  };
  const view = render(<Panel data={data} openIssue={() => {}} />);
  assert.ok(view.queryByRole("region", { name: "What the correction changed" }) === null);
  cleanup();
});

test("each saved correction view carries its own notices and corrections stay ordered oldest first in storage", async () => {
  const hero = await runHero();
  const view1 = (await hero.f.containment.snapshot(SITE, hero.f.failureIssueId, JUDGE))
    .corrections as CorrectionView[];
  assert.equal(view1[0].notices.drafted.length, 0);
  assert.equal(view1[0].notices.withdrawn[0].superseding.hash, hero.reportAfter.hash);
  // Drafting a notice for the corrected evidence is recorded under that correction.
  const drafted = await hero.f.containment.draftNotice(
    SITE,
    hero.f.failureIssueId,
    "GP-26Q3",
    hero.reportAfter.hash,
    JUDGE,
    undefined,
    hero.afterSave.revision,
  );
  assert.ok(drafted.noticeIssueKey);
  const view2 = (await hero.f.containment.snapshot(SITE, hero.f.failureIssueId, JUDGE))
    .corrections as CorrectionView[];
  assert.equal(view2.length, 1);
  assert.ok(
    view2[0].notices.drafted.some(
      (notice) =>
        notice.issueKey === drafted.noticeIssueKey &&
        notice.lotId === "GP-26Q3" &&
        notice.customer === "Fictional Customer C",
    ),
    "the new draft is listed for the corrected evidence",
  );
  assert.ok(
    !view2[0].notices.drafted.some((notice) => notice.issueKey === hero.noticeKey),
    "a withdrawn draft is not listed as drafted for the corrected evidence",
  );
});

test("a failed correction write leaves the measurement save result unchanged and the record reconciles later", async () => {
  const control = heroFixture();
  const controlInitial = await control.service.readSnapshot(SITE);
  const controlSaved = await control.service.saveMeasurements(
    SITE,
    controlInitial.revision,
    exchange(controlInitial, "GP-BAL01-03", "GP-BAL01-20"),
  ) as LabSnapshot;

  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const correctionRow = correctionKey(f.failureIssueId);
  const putContainment = f.db.putContainment.bind(f.db);
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (state.lotIssueId === correctionRow)
      throw new Error("correction row unavailable");
    await putContainment(site, state);
  };
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in saved));
  // The save returns and stores exactly the snapshot it would without the record feature.
  assert.equal(JSON.stringify(saved), JSON.stringify(controlSaved));
  assert.equal(
    JSON.stringify(saved),
    JSON.stringify(await f.service.readSnapshot(SITE)),
  );
  assert.equal(f.states.get(correctionRow)?.corrections, undefined);
  assert.equal(f.states.get(correctionOutboxKey())?.pendingCorrections?.length, 1);
  assert.equal(
    f.states.get(correctionOutboxKey())?.pendingCorrections?.[0].batchId.length,
    36,
  );
  // The fault clears; a panel load holding the lease reconciles the record.
  f.db.putContainment = putContainment;
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  assert.equal(view.corrections?.length, 1);
  assert.equal(f.states.get(correctionOutboxKey())?.pendingCorrections, undefined);
  assert.equal(
    view.corrections![0].before.hash,
    snapshotReport(initial).hash,
  );
  assert.equal(
    view.corrections![0].after.hash,
    snapshotReport(saved as LabSnapshot).hash,
  );
  assert.equal(f.dataWrites(), control.dataWrites());
});

test("a save past the confirmation deadline still records its correction once reconciled", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const beforeReport = snapshotReport(initial);
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    undefined,
    Date.now() - 23_000,
  );
  assert.deepEqual(saved, { measurementSave: "reconciling" });
  const stored = await f.service.readSnapshot(SITE);
  const afterReport = snapshotReport(stored);
  assert.notEqual(stored.revision, initial.revision);
  assert.equal(f.states.get(correctionKey(f.failureIssueId))?.corrections, undefined);
  assert.equal(f.states.get(correctionOutboxKey())?.pendingCorrections?.length, 1);
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  assert.equal(view.corrections?.length, 1);
  assert.equal(view.corrections![0].before.hash, beforeReport.hash);
  assert.equal(view.corrections![0].after.hash, afterReport.hash);
  assert.equal(f.states.get(correctionOutboxKey())?.pendingCorrections, undefined);
});

test("two saves whose first correction write is held keep both corrections in order", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const beforeReport = snapshotReport(initial);
  const correctionRow = correctionKey(f.failureIssueId);
  const putContainment = f.db.putContainment.bind(f.db);
  let releaseHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseHeld = resolve;
  });
  let reachedWrite!: () => void;
  const atWrite = new Promise<void>((resolve) => {
    reachedWrite = resolve;
  });
  let holding = true;
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (holding && state.lotIssueId === correctionRow && state.corrections?.length) {
      holding = false;
      reachedWrite();
      await held;
    }
    await putContainment(site, state);
  };
  const first = f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  await atWrite;
  // The lease stays held while the first correction write waits.
  await assert.rejects(
    f.service.saveMeasurements(
      SITE,
      initial.revision,
      exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    ),
    /running|retry/i,
  );
  releaseHeld();
  const firstResult = await first;
  assert.ok(!("measurementSave" in firstResult));
  const saved = firstResult as LabSnapshot;
  const afterReport = snapshotReport(saved);
  const second = await f.service.saveMeasurements(
    SITE,
    saved.revision,
    exchange(saved, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in second));
  const stored = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(stored.length, 2);
  assert.equal(stored[0].before.hash, beforeReport.hash);
  assert.equal(stored[0].after.hash, afterReport.hash);
  assert.equal(stored[1].before.hash, afterReport.hash);
  assert.equal(stored[1].after.hash, beforeReport.hash);
});

test("a save that changes no reading inside the look-back, or only adds readings, records no correction", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const outside = initial.lab.measurements.find(
    (row) => row.id === "GP-BAL01-PRE-01",
  )!;
  const edited = await f.service.saveMeasurements(SITE, initial.revision, [
    { ...outside, value: outside.value + 1 },
  ]);
  assert.ok(!("measurementSave" in edited));
  assert.notEqual(
    snapshotReport(edited as LabSnapshot).hash,
    snapshotReport(initial).hash,
  );
  assert.equal(f.states.get(correctionKey(f.failureIssueId))?.corrections, undefined);
  assert.equal(f.states.get(correctionOutboxKey())?.pendingCorrections, undefined);

  const added = await f.service.saveMeasurements(
    SITE,
    (edited as LabSnapshot).revision,
    [{ ...outside, id: "REVIEW-NEW-1", value: outside.value + 1 }],
  );
  assert.ok(!("measurementSave" in added));
  assert.equal(f.states.get(correctionKey(f.failureIssueId))?.corrections, undefined);
  assert.equal(f.states.get(correctionOutboxKey())?.pendingCorrections, undefined);
});

test("a save that makes a current approval stale records the stale approval and its changed reading", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const beforeReport = snapshotReport(initial);
  const q4 = f.lotIssueId("GP-26Q4");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: q4,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: beforeReport.hash,
      revision: initial.revision,
      calculationSemanticsVersion: beforeReport.calculationSemanticsVersion,
      generation: "fixture-hold-1",
      by: FIXTURE_HOLDER,
      ready: true,
      privateEvidence: true,
    },
  });
  await f.containment.sign(
    SITE,
    f.failureIssueId,
    "GP-26Q4",
    beforeReport.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  const outside = initial.lab.measurements.find(
    (row) => row.id === "GP-BAL01-PRE-01",
  )!;
  const saved = await f.service.saveMeasurements(SITE, initial.revision, [
    { ...outside, value: outside.value + 1 },
  ]);
  assert.ok(!("measurementSave" in saved));
  const afterReport = snapshotReport(saved as LabSnapshot);
  const record = f.states.get(correctionKey(f.failureIssueId))?.corrections?.[0];
  assert.ok(record);
  assert.deepEqual(record.changes.map(({ id }) => id), ["GP-BAL01-PRE-01"]);
  assert.equal(record.staleApprovals.length, 1);
  assert.equal(record.staleApprovals[0].lotId, "GP-26Q4");
  assert.equal(record.staleApprovals[0].approvedBy, JUDGE);
  assert.equal(record.staleApprovals[0].heldBy, FIXTURE_HOLDER);
  assert.equal(record.staleApprovals[0].approvedHash, beforeReport.hash);
  assert.equal(record.staleApprovals[0].approvedRevision, initial.revision);
  assert.equal(record.before.hash, beforeReport.hash);
  assert.equal(record.after.hash, afterReport.hash);
});

test("saved corrections keep the newest 50 and the view notes the truncated count", async () => {
  const many = Array.from(
    { length: 55 },
    (_, index) => ({ id: `c${index + 1}` }) as CorrectionRecord,
  );
  const trimmed = addCorrectionRecords([], many, 0);
  assert.equal(trimmed.corrections.length, CORRECTION_LIMIT);
  assert.equal(trimmed.corrections[0].id, "c6");
  assert.equal(trimmed.corrections.at(-1)?.id, "c55");
  assert.equal(trimmed.truncated, 5);
  const repeated = addCorrectionRecords(trimmed.corrections, [many[5]], trimmed.truncated);
  assert.equal(repeated.changed, false);
  assert.equal(repeated.truncated, 5);
  const next = addCorrectionRecords(
    trimmed.corrections,
    [{ id: "c56" } as CorrectionRecord],
    trimmed.truncated,
  );
  assert.equal(next.corrections.length, 50);
  assert.equal(next.corrections[0].id, "c7");
  assert.equal(next.truncated, 6);

  const hero = await runHero();
  hero.f.states.get(correctionKey(hero.f.failureIssueId))!.correctionsTruncated = 3;
  const data = await panelData(hero.f);
  assert.equal(data.containment?.correctionsTruncated, 3);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  assert.ok(
    view.getByText(
      /3 earlier corrections are not kept; this record stores the newest 50\./,
    ),
  );
});

test("corrections are omitted when the panel snapshot has no current report", async () => {
  const hero = await runHero();
  const snapshot = await hero.f.service.panelUnderLease(
    SITE,
    hero.f.failureIssueId,
  );
  const containment = new ContainmentService(
    hero.f.db as unknown as ConstructorParameters<typeof ContainmentService>[0],
    hero.f.jira as unknown as ConstructorParameters<typeof ContainmentService>[1],
    {
      panelUnderLease: async () => ({ ...snapshot, report: null, reports: null }),
    } as unknown as ConstructorParameters<typeof ContainmentService>[2],
  );
  const view = await containment.snapshot(SITE, hero.f.failureIssueId, JUDGE);
  assert.equal(view.corrections, undefined);
});

test("N1: a failed outbox stage write keeps the computed correction so the save writes one record", async () => {
  const control = heroFixture();
  const controlInitial = await control.service.readSnapshot(SITE);
  const controlSaved = await control.service.saveMeasurements(
    SITE,
    controlInitial.revision,
    exchange(controlInitial, "GP-BAL01-03", "GP-BAL01-20"),
  ) as LabSnapshot;

  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const outboxKey = correctionOutboxKey();
  const putContainment = f.db.putContainment.bind(f.db);
  let stageAttempts = 0;
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (state.lotIssueId === outboxKey && state.pendingCorrections?.length) {
      stageAttempts++;
      throw new Error("outbox unavailable");
    }
    await putContainment(site, state);
  };
  const { result: saved, messages } = await captureConsoleError(() =>
    f.service.saveMeasurements(
      SITE,
      initial.revision,
      exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    ),
  );
  assert.ok(!("measurementSave" in saved));
  const savedSnapshot = saved as LabSnapshot;
  assert.equal(JSON.stringify(saved), JSON.stringify(controlSaved));
  assert.ok(stageAttempts >= 1);
  assert.ok(
    messages.some((message) => message.includes("outbox unavailable")),
    "the failed stage write is logged",
  );
  assert.ok(
    !messages.some(
      (message) =>
        message.includes(JUDGE) ||
        message.includes(FIXTURE_HOLDER) ||
        message.includes("Fictional Customer"),
    ),
    "the log carries no account id or customer name",
  );
  const correctionRow = correctionKey(f.failureIssueId);
  const records = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(records.length, 1);
  assert.equal(records[0].before.hash, snapshotReport(initial).hash);
  assert.equal(records[0].after.hash, snapshotReport(savedSnapshot).hash);
  assert.equal(records[0].after.revision, savedSnapshot.revision);
  // The fault clears; reconcile adds nothing and the stored snapshot is unchanged.
  f.db.putContainment = putContainment;
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  assert.equal(view.corrections?.length, 1);
  assert.equal(f.states.get(correctionRow)?.corrections?.length, 1);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections, undefined);
  assert.equal(
    JSON.stringify(await f.service.readSnapshot(SITE)),
    JSON.stringify(saved),
  );
});

test("N2: a policy change during the save with a failed outbox clear reconciles to one correct correction", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const putMeasurements = f.db.putMeasurements.bind(f.db);
  let switched = false;
  f.db.putMeasurements = async (
    site: string,
    rows: { row: Measurement }[],
  ) => {
    if (!switched) {
      switched = true;
      f.settings.policy = "linear";
    }
    await putMeasurements(site, rows);
  };
  const outboxKey = correctionOutboxKey();
  const putContainment = f.db.putContainment.bind(f.db);
  let clearFails = 1;
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (
      state.lotIssueId === outboxKey &&
      !state.pendingCorrections &&
      clearFails > 0
    ) {
      clearFails--;
      throw new Error("outbox clear unavailable");
    }
    await putContainment(site, state);
  };
  const { result: saved, messages } = await captureConsoleError(() =>
    f.service.saveMeasurements(
      SITE,
      initial.revision,
      exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    ),
  );
  assert.ok(!("measurementSave" in saved));
  const savedSnapshot = saved as LabSnapshot;
  assert.equal(switched, true);
  assert.equal(clearFails, 0);
  assert.equal(savedSnapshot.settings.policy, "linear");
  assert.notEqual(savedSnapshot.revision, initial.revision);
  const correctionRow = correctionKey(f.failureIssueId);
  const afterSave = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(afterSave.length, 1);
  assert.equal(afterSave[0].policy, "linear");
  assert.equal(afterSave[0].before.hash, snapshotReport(initial).hash);
  assert.equal(afterSave[0].after.revision, savedSnapshot.revision);
  assert.equal(afterSave[0].after.hash, snapshotReport(savedSnapshot).hash);
  // The staged batch was rewritten to the rebuilt job before the failed clear.
  assert.equal(f.states.get(outboxKey)?.pendingCorrections?.length, 1);
  assert.equal(
    f.states.get(outboxKey)?.pendingCorrections?.[0].afterRevision,
    savedSnapshot.revision,
  );
  assert.ok(
    messages.some((message) => message.includes("outbox clear unavailable")),
    "the failed confirmation is logged",
  );
  assert.ok(
    !messages.some(
      (message) =>
        message.includes(JUDGE) || message.includes(FIXTURE_HOLDER),
    ),
    "the log carries no account id",
  );
  f.db.putContainment = putContainment;
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  const records = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(records.length, 1);
  assert.equal(view.corrections?.length, 1);
  assert.equal(records[0].policy, "linear");
  assert.equal(records[0].after.revision, savedSnapshot.revision);
  assert.equal(records[0].after.hash, snapshotReport(savedSnapshot).hash);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections, undefined);
});

test("R2-1: a failed staged rewrite and correction row write reconcile to one record from the saved snapshot", async () => {
  const control = heroFixture();
  const controlInitial = await control.service.readSnapshot(SITE);
  const controlPutMeasurements = control.db.putMeasurements.bind(control.db);
  let controlSwitched = false;
  control.db.putMeasurements = async (
    site: string,
    rows: { row: Measurement }[],
  ) => {
    if (!controlSwitched) {
      controlSwitched = true;
      control.settings.policy = "linear";
    }
    await controlPutMeasurements(site, rows);
  };
  const controlSaved = (await control.service.saveMeasurements(
    SITE,
    controlInitial.revision,
    exchange(controlInitial, "GP-BAL01-03", "GP-BAL01-20"),
  )) as LabSnapshot;
  assert.equal(controlSaved.settings.policy, "linear");

  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const putMeasurements = f.db.putMeasurements.bind(f.db);
  let switched = false;
  f.db.putMeasurements = async (
    site: string,
    rows: { row: Measurement }[],
  ) => {
    if (!switched) {
      switched = true;
      f.settings.policy = "linear";
    }
    await putMeasurements(site, rows);
  };
  const outboxKey = correctionOutboxKey();
  const correctionRow = correctionKey(f.failureIssueId);
  const putContainment = f.db.putContainment.bind(f.db);
  let outboxStages = 0;
  let rewriteFails = 1;
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (state.lotIssueId === outboxKey && state.pendingCorrections?.length) {
      outboxStages++;
      if (outboxStages === 2 && rewriteFails > 0) {
        rewriteFails--;
        throw new Error("outbox rewrite unavailable");
      }
    }
    if (state.lotIssueId === correctionRow && state.corrections?.length)
      throw new Error("correction row unavailable");
    await putContainment(site, state);
  };
  const { result: saved, messages } = await captureConsoleError(() =>
    f.service.saveMeasurements(
      SITE,
      initial.revision,
      exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    ),
  );
  assert.ok(!("measurementSave" in saved));
  const savedSnapshot = saved as LabSnapshot;
  assert.equal(switched, true);
  assert.equal(rewriteFails, 0);
  assert.equal(JSON.stringify(saved), JSON.stringify(controlSaved));
  assert.equal(outboxStages, 3);
  assert.ok(
    messages.some((message) => message.includes("outbox rewrite unavailable")),
    "the failed staged rewrite is logged",
  );
  assert.ok(
    messages.some((message) => message.includes("correction row unavailable")),
    "the failed confirmation is logged",
  );
  assert.ok(
    !messages.some(
      (message) =>
        message.includes(JUDGE) || message.includes(FIXTURE_HOLDER),
    ),
    "the log carries no account id",
  );
  assert.equal(f.states.get(correctionRow)?.corrections, undefined);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections?.length, 1);
  assert.equal(
    f.states.get(outboxKey)?.pendingCorrections?.[0].afterRevision,
    savedSnapshot.revision,
  );
  f.db.putContainment = putContainment;
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  const records = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(records.length, 1);
  assert.equal(view.corrections?.length, 1);
  assert.equal(records[0].policy, "linear");
  assert.equal(records[0].after.revision, savedSnapshot.revision);
  assert.equal(records[0].after.hash, snapshotReport(savedSnapshot).hash);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections, undefined);
});

test("N3: a failed panel-load correction reconcile is logged and keeps the outbox for the next attempt", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const correctionRow = correctionKey(f.failureIssueId);
  const outboxKey = correctionOutboxKey();
  const putContainment = f.db.putContainment.bind(f.db);
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (state.lotIssueId === correctionRow)
      throw new Error("correction row unavailable");
    await putContainment(site, state);
  };
  const { messages: saveMessages } = await captureConsoleError(() =>
    f.service.saveMeasurements(
      SITE,
      initial.revision,
      exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    ),
  );
  assert.ok(
    saveMessages.some((message) => message.includes("correction row unavailable")),
    "the failed confirmation is logged",
  );
  const { result: view, messages } = await captureConsoleError(() =>
    f.containment.snapshot(SITE, f.failureIssueId, JUDGE),
  );
  assert.equal(view.corrections, undefined);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections?.length, 1);
  assert.ok(
    messages.some((message) => message.includes("correction row unavailable")),
    "the failed panel-load reconcile is logged",
  );
  f.db.putContainment = putContainment;
  const reconciled = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  assert.equal(reconciled.corrections?.length, 1);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections, undefined);
});

test("N4: a failed save preflight with a passing fallback validation still stages one correction", async () => {
  const control = heroFixture();
  const controlInitial = await control.service.readSnapshot(SITE);
  const controlSaved = await control.service.saveMeasurements(
    SITE,
    controlInitial.revision,
    exchange(controlInitial, "GP-BAL01-03", "GP-BAL01-20"),
  ) as LabSnapshot;

  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const outboxKey = correctionOutboxKey();
  const putContainment = f.db.putContainment.bind(f.db);
  let stagedDuringSave = false;
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (state.lotIssueId === outboxKey && state.pendingCorrections?.length)
      stagedDuringSave = true;
    await putContainment(site, state);
  };
  const originalToSorted = Array.prototype.toSorted;
  let toSortedThrew = false;
  (
    Array.prototype as unknown as {
      toSorted: (
        this: unknown[],
        compareFn?: (a: unknown, b: unknown) => number,
      ) => unknown[];
    }
  ).toSorted = function (
    this: unknown[],
    compareFn?: (a: unknown, b: unknown) => number,
  ) {
    if (!toSortedThrew) {
      toSortedThrew = true;
      throw new Error("preflight unavailable");
    }
    return originalToSorted.call(this, compareFn as never);
  };
  let outcome: {
    result: LabSnapshot | { measurementSave: "reconciling" };
    messages: string[];
  };
  try {
    outcome = await captureConsoleError(() =>
      f.service.saveMeasurements(
        SITE,
        initial.revision,
        exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
      ),
    );
  } finally {
    (Array.prototype as unknown as { toSorted: unknown }).toSorted =
      originalToSorted;
  }
  const { result: saved, messages } = outcome;
  assert.equal(toSortedThrew, true);
  assert.ok(
    messages.some((message) => message.includes("preflight unavailable")),
    "the preflight failure is logged",
  );
  assert.ok(!("measurementSave" in saved));
  const savedSnapshot = saved as LabSnapshot;
  assert.equal(JSON.stringify(saved), JSON.stringify(controlSaved));
  assert.equal(stagedDuringSave, true);
  const correctionRow = correctionKey(f.failureIssueId);
  const records = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(records.length, 1);
  assert.equal(records[0].policy, "step");
  assert.equal(records[0].before.hash, snapshotReport(initial).hash);
  assert.equal(records[0].after.hash, snapshotReport(savedSnapshot).hash);
  assert.equal(records[0].after.revision, savedSnapshot.revision);
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  assert.equal(view.corrections?.length, 1);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections, undefined);
});

// ---- Post-release correction escalation (calibration summary, affected-lot guidance and attribution) ----

const RELEASE_ESCALATION =
  "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.";

function lotEscalation(view: ReturnType<typeof render>, lotId: string): string {
  const region = view.getByRole("region", { name: `Release readiness for lot ${lotId}` });
  const sentence = Array.from(region.querySelectorAll("p"))
    .find((p) => p.textContent?.includes("Escalate to Quality"));
  assert.equal(sentence?.textContent, RELEASE_ESCALATION, `lot ${lotId} shows the council sentence`);
  return region.textContent ?? "";
}

test("after approval, release to Done and a correction, both Jira panels show the escalation state", async () => {
  const hero = await runReleasedHero();
  const data = await panelData(hero.f);
  const q4 = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4.released, true);
  assert.equal(q4.gate, "stale");

  const view = render(<Panel data={data} openIssue={() => {}} />);
  // Failed calibration panel: the decision headline stays, with the review state under it.
  const heading = view.container.querySelector(".failure-heading")!;
  const decision = heading.querySelector(".decision-headline")!;
  assert.equal(
    decision.textContent,
    "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence. See what the correction changed",
  );
  const topEscalation = heading.querySelector(".decision-escalation") as HTMLElement | null;
  assert.ok(topEscalation, "the escalation state is shown under the decision headline");
  assert.equal(topEscalation.dataset.state, "released-stale");
  assert.equal(
    topEscalation.textContent,
    `GP-26Q4: ${RELEASE_ESCALATION}`,
  );

  // Affected-lot guidance in the Lots and customers table.
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q4"]') as HTMLElement;
  const gate = row.querySelector('[data-gate="stale"]') as HTMLElement;
  assert.ok(gate, "the stale gate is shown for the released lot");
  assert.equal(gate.dataset.state, "released-stale");
  assert.equal(gate.textContent, RELEASE_ESCALATION);
  const rowText = row.textContent ?? "";
  assert.match(rowText, /Hold recorded\./);
  assert.doesNotMatch(rowText, /approval covers older evidence/);
  assert.doesNotMatch(rowText, /Renew the hold before release|a new hold is needed/);
  assert.match(rowText, /Source needing action: CAL-REF100G-NOV-FAILED\./);
  assert.match(
    rowText,
    new RegExp(
      `Customer draft ${hero.noticeKey} was written for older evidence\\. Review it\\.`,
    ),
  );
  // This draft's flagged shipment association cannot be verified, so withdrawal is not offered.
  assert.ok(within(row).getByRole("button", { name: `Open obsolete draft ${hero.noticeKey}` }));
  assert.ok(!within(row).queryByRole("button", { name: `Withdraw draft ${hero.noticeKey}` }));

  // The correction record carries the same escalation, not the renewal line.
  const record = view.getByRole("region", { name: "What the correction changed" });
  const deltaEscalation = record.querySelector(".decision-delta-escalation") as HTMLElement | null;
  assert.ok(deltaEscalation);
  assert.equal(deltaEscalation.dataset.state, "released-stale");
  assert.equal(
    deltaEscalation.textContent,
    `GP-26Q4: ${RELEASE_ESCALATION}`,
  );
  assert.ok(!record.querySelector(".decision-delta-renew"));
  // The original approval history stays intact on the record.
  assert.match(record.textContent ?? "", /GP-26Q4: approval by an Atlassian account recorded/);
  assert.match(record.textContent ?? "", /no longer covers the corrected evidence/);
  view.unmount();

  // Lot panel: the observed status and the same review state.
  const lotPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(lotPanel.lotContext?.status, "Done");
  const lotView = render(<AppLot data={lotPanel} />);
  const reviewText = lotEscalation(lotView, "GP-26Q4");
  assert.match(reviewText, /Repair the hold for CAL-REF100G-NOV-FAILED\. It covers older evidence\./);
  assert.match(reviewText, /Jira status Done\./);
  assert.doesNotMatch(reviewText, /Renew the hold|before renewed approval|before release/);
  assert.equal((lotView.container.textContent ?? "").match(/Escalate to Quality/g)?.length, 1);
  assert.ok(!lotView.container.querySelector('.advisory[data-state="released-stale"]'));
  // Existing remediation controls remain available, and no action ran by itself.
  assert.ok(
    lotView.getByRole("button", {
      name: /Repair hold for CAL-REF100G-NOV-FAILED on lot GP-26Q4/,
    }),
  );
});


test("a Graph outage describes completed Jira-link context until a Jira refresh fails", async () => {
  const f = heroFixture();
  const data = await panelData(f);
  const context = {
    checkProposals: [],
    onsetCandidates: [{
      issueKey: "LAB-954",
      date: data.report!.failure.at,
      dateSource: "created",
      summary: "Fictional Jira-linked onset",
      source: "jira-link",
    }],
  };
  let failRefresh = false;
  const investigation = {
    client: {
      async request<T>(name: string) {
        assert.equal(name, "onsetCandidates");
        if (failRefresh) throw new Error("Fictional Jira context refresh failure");
        return context as T;
      },
      async watch() { return async () => {}; },
      async notify() {},
      async openIssue() {},
      async openLab() {},
      graph: {
        async cloudId() { return "fictional-cloud"; },
        async query() { throw new Error("Fictional Graph outage"); },
        async wait() {},
      },
    },
    issueId: f.failureIssueId,
    revision: data.revision,
    snapshotEpoch: 0,
    busy: false,
    canAccept: false,
    async onAccept() {},
  };
  const openIssue = () => {};
  const view = render(<Panel data={data} openIssue={openIssue} investigation={investigation} />);
  const graphNote =
    "The investigation is complete using Jira links. Teamwork Graph adds hierarchy context when available.";
  assert.ok(await view.findByRole("button", { name: "Open context LAB-954" }));
  assert.ok(await view.findByText(graphNote));

  failRefresh = true;
  view.rerender(
    <Panel data={data} openIssue={openIssue} investigation={{ ...investigation, snapshotEpoch: 1 }} />,
  );
  assert.ok(await view.findByText("Fictional Jira context refresh failure"));
  assert.ok(view.getByRole("button", { name: "Open context LAB-954" }));
  assert.ok(!view.queryByText(graphNote), "a failed Jira refresh clears the completion note");
});

test("a released lot with a withdrawable customer draft stops escalating once no reading is flagged", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q2 = f.lotIssueId("GP-26Q2");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q2",
    lotIssueId: q2,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "fixture-hold-q2",
      by: "fictional-holder-account",
      ready: true,
      privateEvidence: true,
    },
  });
  const approved = await f.containment.sign(
    SITE,
    f.failureIssueId,
    "GP-26Q2",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.equal(approved.approved, true);
  const drafted = await f.containment.draftNotice(
    SITE,
    f.failureIssueId,
    "GP-26Q2",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.ok(drafted.noticeIssueKey);
  f.setLotStatus("GP-26Q2", { name: "Done", id: "31" });
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in saved));
  const data = await panelData(f);
  assert.equal(data.report!.held.includes("GP-26Q2"), false);
  assert.equal(data.report!.customers.some(({ lots }) => lots.includes("GP-26Q2")), false);
  const q2Hold = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q2")!;
  assert.equal(q2Hold.released, true);
  assert.equal(q2Hold.gate, "stale");
  assert.equal(q2Hold.obsoleteNotice?.mayWithdraw, true);
  const opened: string[] = [];
  const view = render(<Panel data={data} openIssue={(key) => opened.push(key)} />);
  // Neither correction summary escalates a lot whose source no longer flags it.
  assert.ok(!view.container.querySelector(".decision-escalation"), "element is absent");
  assert.ok(!view.container.querySelector(".decision-delta-escalation"), "element is absent");
  assert.ok(!view.container.querySelector(".decision-delta-renew"), "element is absent");
  assert.match(
    view.container.querySelector(".decision-headline")!.textContent!,
    /GP-26Q2's approval no longer covers the corrected evidence\./,
  );
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q2"]') as HTMLElement;
  const gate = row.querySelector('[data-gate="stale"]') as HTMLElement;
  assert.equal(gate.dataset.state, undefined);
  assert.equal(
    gate.textContent,
    "This source no longer flags the lot. Clear its stale hold from lot GP-26Q2.",
  );
  const rowText = row.textContent ?? "";
  assert.doesNotMatch(rowText, /Escalate to Quality/);
  assert.match(rowText, /no longer flags this lot/);
  assert.doesNotMatch(rowText, /Use Repair hold/);
  assert.ok(within(row).queryByRole("button", { name: "Repair hold on lot GP-26Q2" }) === null);
  const lotKey = data.lots.find(({ id }) => id === "GP-26Q2")!.issueKey!;
  fireEvent.click(within(row).getByRole("button", { name: "Open lot GP-26Q2 to clear its stale hold" }));
  assert.deepEqual(opened, [lotKey]);
  assert.doesNotMatch(rowText, /approval covers older evidence/);
  assert.match(
    rowText,
    new RegExp(
      `Customer draft ${drafted.noticeIssueKey} was written for older evidence\\. Review it and withdraw it if it no longer applies\\.`,
    ),
  );
  assert.ok(within(row).getByRole("button", { name: `Withdraw draft ${drafted.noticeIssueKey}` }));
  assert.doesNotMatch(rowText, /Renew the hold before release/);
  view.unmount();

  // The lot panel keeps stale hold clearance and never escalates the unflagged lot.
  const lotPanel = await f.service.panel(
    SITE,
    q2,
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  const source = lotPanel.lotContext!.sources[0];
  assert.equal(source.clearable, true);
  assert.equal(source.readings.length, 0);
  assert.equal(source.approval, "stale");
  assert.equal(lotPanel.lotContext!.status, "Done");
  assert.equal(lotPanel.lotContext!.approval, "stale");
  const lotView = render(<AppLot data={lotPanel} />);
  assert.ok(!lotView.container.querySelector('.advisory[data-state="released-stale"]'), "element is absent");
  assert.doesNotMatch(lotView.container.textContent ?? "", /Escalate to Quality|This lot is in a release status/);
  assert.match(lotView.container.textContent ?? "", /no longer flags this lot/);
  assert.ok(lotView.getByRole("button", { name: `Clear stale hold from ${source.calibrationId} on lot GP-26Q2` }));
});

/** What to do next, one text per line, and a lot's Disposition cell gate sentence. */
function nextLines(container: HTMLElement) {
  return [...container.querySelectorAll(".next-action p")].map((line) =>
    line.textContent!.replace(/\s+/g, " ").trim(),
  );
}
const gateLine = (container: HTMLElement, lotId: string) =>
  container.querySelector(`tr[data-lot-id="${lotId}"] .gate`)!.textContent!.trim();

/** A hold on one lot against the original evidence, optionally approved. */
async function heldFixture(lotId: string, approve = false) {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const report = snapshotReport(initial);
  await f.db.putContainment(SITE, {
    version: 1,
    lotId,
    lotIssueId: f.lotIssueId(lotId),
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: report.hash,
      revision: initial.revision,
      calculationSemanticsVersion: report.calculationSemanticsVersion,
      generation: `hold-${lotId}`,
      by: "fictional-holder-account",
      ready: true,
      privateEvidence: true,
    },
  });
  if (approve)
    await f.containment.sign(SITE, f.failureIssueId, lotId, report.hash, JUDGE, undefined, initial.revision);
  return { f, initial };
}

test("a shipped lot with no hold is asked about a customer notice, an unshipped one about a hold", async () => {
  const data = await panelData(heroFixture());
  const report = data.report!;
  const { customers, held } = report;
  const only = (shipped: string[], unshipped: string[]): PanelData => ({
    ...data,
    report: {
      ...report,
      customers: customers.filter(({ lots }) => lots.some((lot) => shipped.includes(lot))),
      held: held.filter((lot) => unshipped.includes(lot)),
    },
  });
  const show = (value: PanelData) => {
    const view = render(<Panel data={value} openIssue={() => {}} />);
    const shown = {
      lines: nextLines(view.container),
      gate: (lotId: string) => gateLine(view.container, lotId),
      buttons: [...view.container.querySelectorAll('tr[data-lot-id="GP-26Q2"] .actions button')].map((button) => button.textContent),
    };
    const gates = Object.fromEntries(["GP-26Q2", "GP-26Q3", "GP-26Q4"].map((lot) => [lot, shown.gate(lot)]));
    view.unmount();
    return { ...shown, gates };
  };
  const shippedGate = "Every flagged reading in this lot has already shipped. Decide whether customers need a notice. A hold is still available.";
  const unshippedGate = "This flagged lot has no hold. Release requires a hold and a different person's approval.";
  const shippedLine = "Already shipped: lots GP-26Q2 and GP-26Q3. Decide whether customers need a notice.";
  const unshippedLine = "No hold yet: lot GP-26Q4. Decide whether to hold it and whether customers need a notice.";

  const both = show(data);
  assert.deepEqual(both.lines, [unshippedLine, shippedLine]);
  assert.deepEqual(both.gates, { "GP-26Q2": shippedGate, "GP-26Q3": shippedGate, "GP-26Q4": unshippedGate });
  assert.deepEqual(both.buttons, ["Hold", "Draft notice"]);
  assert.deepEqual(show(only(["GP-26Q2", "GP-26Q3"], [])).lines, [shippedLine]);
  assert.deepEqual(show(only([], ["GP-26Q4"])).lines, [unshippedLine]);
  assert.deepEqual(show(only(["GP-26Q3"], [])).lines, [
    "Already shipped: lot GP-26Q3. Decide whether customers need a notice.",
  ]);
  // Part shipped, part not: the unshipped readings still need a hold decision.
  assert.deepEqual(show(only(["GP-26Q3"], ["GP-26Q4"])).lines.length, 2);
  const mixed = show({ ...data, report: { ...report, customers: customers.slice(0, 1), held: ["GP-26Q2"] } });
  assert.deepEqual(mixed.lines, [unshippedLine.replace("GP-26Q4", "GP-26Q2")]);
  assert.equal(mixed.gates["GP-26Q2"], unshippedGate);
});

test("the shaded correction line says an approval was renewed only when every lot it names has a current one", async () => {
  const headline =
    "16 readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.";
  const link = "See what the correction changed";
  const hero = await runHero();
  const line = (data: PanelData) => {
    const view = render(<Panel data={data} openIssue={() => {}} />);
    const text = view.container.querySelector(".decision-headline")!.textContent!;
    view.unmount();
    return text;
  };
  const stale = await panelData(hero.f);
  assert.equal(
    line(stale),
    `${headline} On the evidence shown now, GP-26Q4's hold or approval is still for older evidence: renew the hold and approval before release. ${link}`,
  );

  const { hash } = hero.reportAfter;
  const { revision } = hero.afterSave;
  await hero.f.containment.hold(SITE, hero.f.failureIssueId, "GP-26Q4", hash, JUDGE, undefined, revision);
  assert.equal(line(await panelData(hero.f)), `${headline} ${link}`, "a new hold alone is not an approval");
  await hero.f.containment.sign(SITE, hero.f.failureIssueId, "GP-26Q4", hash, "fictional-second-account", undefined, revision);
  const renewed = await panelData(hero.f);
  assert.equal(renewed.containment!.holds.find(({ lotId }) => lotId === "GP-26Q4")!.gate, "approved");
  assert.equal(line(renewed), `${headline} That approval has since been renewed. ${link}`, "still To Do");
  hero.f.setLotStatus("GP-26Q4", { name: "Done", id: "31" });
  const done = await panelData(hero.f);
  assert.equal(done.containment!.holds.find(({ lotId }) => lotId === "GP-26Q4")!.released, true);
  assert.equal(line(done), `${headline} That approval has since been renewed. ${link}`, "Done");

  // The same approval counting again, because a save was undone exactly, is not a renewal.
  const undone = structuredClone(done);
  const { staleApprovals } = undone.containment!.corrections!.at(-1)!;
  undone.containment!.holds.find(({ lotId }) => lotId === "GP-26Q4")!.generation = staleApprovals[0].generation;
  assert.equal(line(undone), `${headline} ${link}`, "the original approval was never renewed");

  // Not loaded: the records can be read without the holds.
  assert.equal(
    line({ ...done, containment: { ...done.containment!, holds: [] } }),
    `${headline} ${link}`,
  );

  // Two stale approvals: nothing while one is outstanding, the plural once both are renewed.
  const two = (q3: Partial<NonNullable<PanelData["containment"]>["holds"][number]>): PanelData => ({
    ...done,
    containment: {
      ...done.containment!,
      corrections: done.containment!.corrections!.map((entry) => ({
        ...entry,
        staleApprovals: [entry.staleApprovals[0], { ...entry.staleApprovals[0], lotId: "GP-26Q3" }],
      })),
      holds: done.containment!.holds.map((hold) => hold.lotId === "GP-26Q3" ? { ...hold, ...q3 } : hold),
    },
  });
  assert.doesNotMatch(line(two({ held: true, approved: false, gate: "awaiting-approval" })), /renewed/);
  assert.match(line(two({ held: true, approved: true, gate: "approved" })), /Those approvals have since been renewed\. See what/);
});

test("What to do next: an approved lot asks for a check of other causes, and once Done it is not called on hold", async () => {
  const { f } = await heldFixture("GP-26Q4", true);
  let view = render(<Panel data={await panelData(f)} openIssue={() => {}} />);
  assert.ok(nextLines(view.container).includes(
    "On hold: lot GP-26Q4. Approval from this calibration covers the current evidence. Open the lot to check for other causes before release.",
  ));
  view.unmount();
  f.setLotStatus("GP-26Q4", { name: "Done", id: "31" });
  view = render(<Panel data={await panelData(f)} openIssue={() => {}} />);
  const lines = nextLines(view.container);
  assert.ok(lines.includes(
    "In a release status: lot GP-26Q4. Approval from this calibration covers the current evidence, so this calibration needs nothing more on this lot.",
  ), lines.join(" | "));
  assert.ok(!lines.some((line) => /On hold: lot GP-26Q4/.test(line)));
});

test("What to do next: a flagged lot in a release status with no hold shows the escalation its Disposition cell shows", async () => {
  const f = heroFixture();
  f.setLotStatus("GP-26Q2", { name: "Done", id: "31" });
  const view = render(<Panel data={await panelData(f)} openIssue={() => {}} />);
  assert.equal(gateLine(view.container, "GP-26Q2"), RELEASE_ESCALATION);
  const lines = nextLines(view.container);
  assert.equal(lines[0], `No hold recorded: lot GP-26Q2. ${RELEASE_ESCALATION}`);
  assert.deepEqual(lines.slice(1), [
    "No hold yet: lot GP-26Q4. Decide whether to hold it and whether customers need a notice.",
    "Already shipped: lot GP-26Q3. Decide whether customers need a notice.",
  ]);
});

test("What to do next: a held lot that is no longer flagged offers clearing its stale hold", async () => {
  const { f, initial } = await heldFixture("GP-26Q2");
  await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  const data = await panelData(f);
  const opened: string[] = [];
  const view = render(<Panel data={data} openIssue={(key) => opened.push(key)} />);
  assert.ok(nextLines(view.container).includes(`On hold: lot GP-26Q2. ${gateLine(view.container, "GP-26Q2")}`));
  assert.match(gateLine(view.container, "GP-26Q2"), /Clear its stale hold from lot GP-26Q2\.$/);
  const next = view.container.querySelector<HTMLElement>(".next-action")!;
  fireEvent.click(within(next).getByRole("button", { name: "Open lot GP-26Q2" }));
  assert.deepEqual(opened, [data.lots.find(({ id }) => id === "GP-26Q2")!.issueKey]);
});

test("What to do next: it says when no lot needs a hold and when the hold status was not read", async () => {
  const data = await panelData(heroFixture());
  const missing = render(<Panel data={{ ...data, containment: undefined }} openIssue={() => {}} />);
  assert.deepEqual(nextLines(missing.container), [
    "Hold and approval status is not loaded. Choose Refresh to read it.",
  ]);
  missing.unmount();
  const report = data.report!;
  const clean = {
    ...data,
    report: {
      ...report,
      results: report.results.map((row) => ({ ...row, overall: "still conforms" as const })),
      lots: report.lots.map((lot) => ({ ...lot, verdict: "still conforms" as const })),
      customers: [],
      held: [],
    },
    containment: {
      ...data.containment!,
      holds: data.containment!.holds.map((hold) => ({ ...hold, gate: "clear" as const })),
    },
  };
  const view = render(<Panel data={clean} openIssue={() => {}} />);
  assert.deepEqual(nextLines(view.container), ["No lot needs a hold under the saved policy."]);
});

test("an unreleased human hold whose source no longer flags the lot points to the lot panel to clear the stale hold", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q2 = f.lotIssueId("GP-26Q2");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q2",
    lotIssueId: q2,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "human-hold-q2",
      by: "fictional-holder-account",
      ready: true,
      privateEvidence: true,
    },
  });
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in saved));
  const data = await panelData(f);
  assert.equal(data.report!.held.includes("GP-26Q2"), false);
  assert.equal(data.report!.customers.some(({ lots }) => lots.includes("GP-26Q2")), false);
  const q2Hold = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q2")!;
  assert.equal(q2Hold.released, false);
  assert.equal(q2Hold.evidenceStale, true);
  assert.equal(q2Hold.gate, "stale");
  const opened: string[] = [];
  const view = render(<Panel data={data} openIssue={(key) => opened.push(key)} onContainment={() => {}} />);
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q2"]') as HTMLElement;
  assert.equal(
    within(row).getByText(/no longer flags the lot/).textContent,
    "This source no longer flags the lot. Clear its stale hold from lot GP-26Q2.",
  );
  const rowText = row.textContent ?? "";
  assert.doesNotMatch(rowText, /Use Repair hold/);
  assert.doesNotMatch(rowText, /A different person/);
  assert.ok(within(row).queryByRole("button", { name: "Repair hold on lot GP-26Q2" }) === null);
  const lotKey = data.lots.find(({ id }) => id === "GP-26Q2")!.issueKey!;
  fireEvent.click(within(row).getByRole("button", { name: "Open lot GP-26Q2 to clear its stale hold" }));
  assert.deepEqual(opened, [lotKey]);
  view.unmount();
  const lotPanel = await f.service.panel(
    SITE,
    q2,
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  const source = lotPanel.lotContext!.sources[0];
  assert.equal(source.clearable, true);
  const lotView = render(<Panel data={lotPanel} openIssue={() => {}} onLotAction={() => {}} />);
  assert.ok(lotView.getByRole("button", { name: `Clear stale hold from ${source.calibrationId} on lot GP-26Q2` }));
});

test("a released, unflagged lot with no hold never escalates", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  assert.equal(reportBefore.held.includes("GP-26Q1"), false);
  assert.equal(reportBefore.customers.some(({ lots }) => lots.includes("GP-26Q1")), false);
  f.setLotStatus("GP-26Q1", { name: "Done", id: "31" });
  const data = await panelData(f);
  assert.equal(data.report!.held.includes("GP-26Q1"), false);
  assert.equal(data.report!.customers.some(({ lots }) => lots.includes("GP-26Q1")), false);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  assert.ok(!view.container.querySelector(".decision-escalation"), "element is absent");
  assert.ok(!view.container.querySelector(".decision-delta-escalation"), "element is absent");
  assert.ok(!view.container.querySelector(".decision-delta-renew"), "element is absent");
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q1"]') as HTMLElement;
  assert.doesNotMatch(row.textContent ?? "", /Escalate to Quality|no longer flags/);
  view.unmount();
  const lotPanel = await f.service.panel(
    SITE,
    f.lotIssueId("GP-26Q1"),
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  const lot = lotPanel.lotContext!;
  assert.equal(lot.status, "Done");
  assert.equal(lot.held, false);
  assert.equal(lot.sources.length, 0);
  assert.equal(lot.releaseBlocked, false);
  const lotView = render(<AppLot data={lotPanel} />);
  assert.ok(!lotView.container.querySelector('.advisory[data-state="released-stale"]'), "element is absent");
  assert.doesNotMatch(lotView.container.textContent ?? "", /Escalate to Quality|no longer flags/);
  assert.match(
    lotView.container.textContent ?? "",
    /No readings requiring review are visible under the saved policy/,
  );
  assert.ok(!lotView.queryByRole("button", { name: /Repair hold|Clear stale hold/ }), "element is absent");
});

test("a released lot flagged with no hold escalates on both panels and keeps the Hold button", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const report = snapshotReport(initial);
  assert.equal(
    report.held.includes("GP-26Q4") ||
      report.customers.some(({ lots }) => lots.includes("GP-26Q4")),
    true,
    "the sample report flags GP-26Q4",
  );
  f.setLotStatus("GP-26Q4", { name: "Done", id: "31" });
  f.resetCalls();
  const data = await panelData(f);
  const q4Hold = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4Hold.released, true);
  assert.equal(q4Hold.gate, "no-hold");
  const view = render(<Panel data={data} openIssue={() => {}} onContainment={() => {}} />);
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q4"]') as HTMLElement;
  const gate = row.querySelector('[data-gate="no-hold"]') as HTMLElement;
  assert.equal(gate.dataset.state, "released-stale");
  assert.equal(gate.textContent, RELEASE_ESCALATION);
  assert.doesNotMatch(row.textContent ?? "", /Release requires a hold/);
  assert.ok(within(row).getByRole("button", { name: "Hold lot GP-26Q4" }));
  view.unmount();

  const lotPanel = await f.service.panel(
    SITE,
    f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(lotPanel.lotContext!.status, "Done");
  const lotView = render(<AppLot data={lotPanel} />);
  lotEscalation(lotView, "GP-26Q4");
  assert.ok(lotView.getByRole("button", { name: /^Hold for .* on lot GP-26Q4$/ }));
  assert.equal(f.jiraWrites(), 0);
  assert.equal(f.dataWrites(), 0);
});

test("shipped flagged lots moved to Done with no hold escalate on the calibration row and lot panel", async () => {
  const f = heroFixture();
  const report = snapshotReport(await f.service.readSnapshot(SITE));
  const shipped = report.customers.flatMap(({ lots }) => lots);
  for (const lotId of ["GP-26Q2", "GP-26Q3"]) {
    assert.ok(shipped.includes(lotId), `the sample report ships flagged ${lotId}`);
    f.setLotStatus(lotId, { name: "Done", id: "31" });
  }
  const data = await panelData(f);
  const view = render(<Panel data={data} openIssue={() => {}} onContainment={() => {}} />);
  for (const lotId of ["GP-26Q2", "GP-26Q3"]) {
    const hold = data.containment!.holds.find((entry) => entry.lotId === lotId);
    assert.ok(hold, `${lotId} is in the containment view`);
    assert.equal(hold.released, true, lotId);
    assert.equal(hold.gate, "no-hold", lotId);
    const row = view.container.querySelector(`tr[data-lot-id="${lotId}"]`) as HTMLElement;
    const gate = row.querySelector('[data-gate="no-hold"]') as HTMLElement;
    assert.equal(gate.dataset.state, "released-stale", lotId);
    assert.equal(gate.textContent, RELEASE_ESCALATION, lotId);
    assert.doesNotMatch(row.textContent ?? "", /Release requires a hold/, lotId);
    assert.ok(within(row).getByRole("button", { name: `Hold lot ${lotId}` }), lotId);
  }
  view.unmount();
  for (const lotId of ["GP-26Q2", "GP-26Q3"]) {
    const lotPanel = await f.service.panel(
      SITE,
      f.lotIssueId(lotId),
      undefined,
      undefined,
      { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
    );
    assert.equal(lotPanel.lotContext!.status, "Done", lotId);
    const lotView = render(<AppLot data={lotPanel} />);
    lotEscalation(lotView, lotId);
    assert.equal((lotView.container.textContent ?? "").match(/Escalate to Quality/g)?.length, 1, lotId);
    assert.ok(lotView.getByRole("button", { name: new RegExp(`^Hold for .* on lot ${lotId}$`) }), lotId);
    lotView.unmount();
  }
  assert.equal(f.jiraWrites(), 0);
  assert.equal(f.dataWrites(), 0);
});

test("a blocked clear-only lot hides the refused Clear button and shows the blocked reason", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q2 = f.lotIssueId("GP-26Q2");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q2",
    lotIssueId: q2,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "fixture-hold-q2",
      by: "fictional-holder-account",
      ready: true,
      privateEvidence: true,
    },
  });
  const approved = await f.containment.sign(
    SITE,
    f.failureIssueId,
    "GP-26Q2",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.equal(approved.approved, true);
  f.setLotStatus("GP-26Q2", { name: "Done", id: "31" });
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in saved));
  const state = f.states.get(q2)!;
  state.releaseCheck = {
    reference: "release-reference",
    statusId: "31",
    holdGeneration: state.hold!.generation,
  };
  await f.db.putContainment(SITE, state);
  f.resetCalls();
  const lotPanel = await f.service.panel(
    SITE,
    q2,
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  const lot = lotPanel.lotContext!;
  assert.equal(lot.status, "Done");
  assert.equal(lot.sources[0].clearable, true);
  const lotView = render(
    <Panel data={lotPanel} openIssue={() => {}} onLotAction={() => assert.fail("blocked lot action")} />,
  );
  assert.equal(lotView.queryByRole("button", { name: /Clear stale hold/ }) === null, true);
  assert.match(lotView.container.textContent ?? "", /workflow protection check is unconfirmed/i);
});

test("a blocked fixture lot hides lot actions and never points to a hidden button", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q4 = f.lotIssueId("GP-26Q4");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: q4,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "fixture-hold-blocked",
      by: FIXTURE_HOLDER,
      ready: true,
      privateEvidence: true,
    },
  });
  const state = f.states.get(q4)!;
  state.releaseCheck = {
    reference: "release-reference",
    statusId: "31",
    holdGeneration: state.hold!.generation,
  };
  await f.db.putContainment(SITE, state);
  const lotPanel = await f.service.panel(
    SITE,
    q4,
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  const lot = lotPanel.lotContext!;
  assert.equal(lot.approval, "repair");
  assert.match(lot.blocked ?? "", /workflow protection check is unconfirmed/i);
  const lotView = render(
    <Panel data={lotPanel} openIssue={() => {}} onLotAction={() => assert.fail("blocked lot action")} />,
  );
  const text = lotView.container.textContent ?? "";
  assert.equal(lotView.queryByRole("button", { name: /^Repair hold for / }) === null, true);
  assert.doesNotMatch(text, /Use Repair hold below|Repair this source's hold before approval/);
  assert.match(text, /workflow protection check is unconfirmed/i);
  assert.doesNotMatch(text, /Repair/);
  lotView.unmount();

  // Repairing the hold is accepted, but the unconfirmed check still blocks the lot.
  const repaired = await f.containment.hold(
    SITE,
    f.failureIssueId,
    "GP-26Q4",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.equal(repaired.gate, "awaiting-approval");
  const afterPanel = await f.service.panel(
    SITE,
    q4,
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(afterPanel.lotContext!.blocked, lot.blocked, "the check stays unconfirmed after repair");
  const afterBlocked = render(
    <Panel data={afterPanel} openIssue={() => {}} onLotAction={() => assert.fail("blocked lot action")} />,
  );
  const blockedText = afterBlocked.container.textContent ?? "";
  assert.match(blockedText, /workflow protection check is unconfirmed/i);
  assert.match(blockedText, /reset the fictional sample/i);
  assert.doesNotMatch(blockedText, /Repair/);
  afterBlocked.unmount();

  // The App lot view names the working remedy (reset) and never tells the user to repair.
  const appView = render(<AppLot data={afterPanel} />);
  const appText = appView.container.textContent ?? "";
  assert.match(appText, /workflow protection check is unconfirmed/i);
  assert.match(appText, /reset the fictional sample/i);
  assert.doesNotMatch(appText, /Repair/);
});

test("removing the Jira hold label from a released, still-flagged corrected lot keeps the escalation on both panels", async () => {
  const hero = await runReleasedHero();
  const q4 = hero.f.lotIssueId("GP-26Q4");
  assert.equal(
    hero.reportAfter.held.includes("GP-26Q4") ||
      hero.reportAfter.customers.some(({ lots }) => lots.includes("GP-26Q4")),
    true,
    "the corrected evidence still flags GP-26Q4",
  );
  await hero.f.jira.removeLabel(q4, HELD_LABEL);
  hero.f.resetCalls();
  const writesBefore = hero.f.dataWrites();
  const data = await panelData(hero.f);
  const q4Hold = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4Hold.released, true);
  assert.equal(q4Hold.gate, "repair");
  assert.equal(q4Hold.held, true);
  const view = render(<Panel data={data} openIssue={() => {}} onContainment={() => {}} />);
  const topEscalation = view.container.querySelector(".failure-heading .decision-escalation") as HTMLElement | null;
  assert.ok(topEscalation, "the calibration headline summary keeps the escalation");
  assert.equal(topEscalation.textContent, `GP-26Q4: ${RELEASE_ESCALATION}`);
  const record = view.getByRole("region", { name: "What the correction changed" });
  const cardEscalation = record.querySelector(".decision-delta-escalation") as HTMLElement | null;
  assert.ok(cardEscalation, "the correction record summary keeps the escalation");
  assert.equal(cardEscalation.textContent, `GP-26Q4: ${RELEASE_ESCALATION}`);
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q4"]') as HTMLElement;
  const gate = row.querySelector('[data-gate="repair"]') as HTMLElement;
  assert.ok(gate, "the repair gate stays on the row");
  assert.equal(gate.dataset.state, "released-stale");
  assert.equal(gate.textContent, RELEASE_ESCALATION);
  const rowText = row.textContent ?? "";
  assert.match(rowText, /held marker no longer matches the saved hold/i);
  assert.ok(within(row).getByRole("button", { name: "Repair hold on lot GP-26Q4" }));
  view.unmount();

  const lotPanel = await hero.f.service.panel(
    SITE,
    q4,
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(lotPanel.lotContext!.status, "Done");
  assert.equal(lotPanel.lotContext!.sources[0].readings.length, 8);
  const lotView = render(<AppLot data={lotPanel} />);
  const reviewText = lotEscalation(lotView, "GP-26Q4");
  assert.match(reviewText, new RegExp(`Repair the hold for ${lotPanel.lotContext!.sources[0].calibrationId}\\. It covers older evidence\\.`));
  assert.equal((lotView.container.textContent ?? "").match(/Escalate to Quality/g)?.length, 1);
  assert.ok(
    lotView.getByRole("button", {
      name: `Repair hold for ${lotPanel.lotContext!.sources[0].calibrationId} on lot GP-26Q4`,
    }),
  );
  assert.equal(hero.f.jiraWrites(), 0, "refreshing both views makes no Jira write");
  assert.equal(hero.f.dataWrites(), writesBefore, "refreshing both views changes no stored data");
});

test("a damaged Jira hold marker on a released flagged lot escalates on both panels like Rovo", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const q4 = f.lotIssueId("GP-26Q4");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: q4,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash: reportBefore.hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "fixture-hold-1",
      by: FIXTURE_HOLDER,
      ready: true,
      privateEvidence: true,
    },
  });
  const approved = await f.containment.sign(
    SITE,
    f.failureIssueId,
    "GP-26Q4",
    reportBefore.hash,
    JUDGE,
    undefined,
    initial.revision,
  );
  assert.equal(approved.approved, true);
  f.setLotStatus("GP-26Q4", { name: "Done", id: "31" });
  await f.jira.removeLabel(q4, HELD_LABEL);
  f.resetCalls();
  const data = await panelData(f);
  const q4Hold = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4Hold.released, true);
  assert.equal(q4Hold.gate, "repair");
  assert.equal(data.report!.held.includes("GP-26Q4"), true, "the lot is still flagged");
  const view = render(<Panel data={data} openIssue={() => {}} onContainment={() => {}} />);
  assert.ok(!view.container.querySelector(".decision-escalation"), "element is absent");
  assert.ok(!view.container.querySelector(".decision-delta-escalation"), "element is absent");
  assert.ok(!view.container.querySelector(".decision-delta-renew"), "element is absent");
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q4"]') as HTMLElement;
  const gate = row.querySelector('[data-gate="repair"]') as HTMLElement;
  assert.equal(gate.dataset.state, "released-stale");
  assert.equal(gate.textContent, RELEASE_ESCALATION);
  assert.ok(within(row).getByRole("button", { name: "Repair hold on lot GP-26Q4" }));
  view.unmount();
  const lotPanel = await f.service.panel(
    SITE,
    q4,
    undefined,
    undefined,
    { readIssue: async (id: string) => f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(lotPanel.lotContext!.sources[0].approval, "repair");
  const lotView = render(<AppLot data={lotPanel} />);
  const reviewText = lotEscalation(lotView, "GP-26Q4");
  assert.match(reviewText, new RegExp(`Repair the hold for ${lotPanel.lotContext!.sources[0].calibrationId} before approval\\.`));
  assert.match(lotView.container.textContent ?? "", /Use Repair hold below/);
  assert.ok(
    lotView.getByRole("button", {
      name: `Repair hold for ${lotPanel.lotContext!.sources[0].calibrationId} on lot GP-26Q4`,
    }),
  );
});

test("repairing a human-held signed hold announces the refreshed approval instead of requesting a signature", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const reportBefore = snapshotReport(initial);
  const hash = reportBefore.hash;
  const q2 = f.lotIssueId("GP-26Q2");
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: "GP-26Q2",
    lotIssueId: q2,
    hold: {
      calibrationIssueId: f.failureIssueId,
      hash,
      revision: initial.revision,
      calculationSemanticsVersion: reportBefore.calculationSemanticsVersion,
      generation: "human-hold-q2",
      by: "fictional-holder-account",
      signer: JUDGE,
      signedAt: "2026-12-14T10:30:00.000Z",
      ready: true,
      privateEvidence: true,
    },
  });
  f.setLotStatus("GP-26Q2", { name: "Done", id: "31" });
  let data: PanelData = await panelData(f);
  const calls: string[] = [];
  const client: Client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      calls.push(name);
      if (name === "onsetCandidates") return { onsetCandidates: [], checkProposals: [] } as T;
      if (name === "panelSnapshot") return data as T;
      assert.equal(name, "holdLot");
      assert.equal(payload?.lotId, "GP-26Q2");
      const repaired = await f.containment.hold(
        SITE,
        f.failureIssueId,
        "GP-26Q2",
        hash,
        JUDGE,
        undefined,
        initial.revision,
      );
      assert.equal(repaired.held, true);
      assert.equal(repaired.approved, true);
      assert.equal(repaired.gate, "approved");
      assert.equal(f.states.get(q2)!.hold!.signer, JUDGE, "the recorded signature is retained");
      data = await panelData(f);
      const refreshed = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q2")!;
      assert.equal(refreshed.held, true);
      assert.equal(refreshed.approved, true);
      assert.equal(refreshed.gate, "approved");
      assert.equal(refreshed.released, true);
      return repaired as T;
    },
    async watch() { return async () => {}; },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  const view = render(<App mode="panel" client={client} />);
  fireEvent.click(await view.findByRole("button", { name: "Repair hold on lot GP-26Q2" }));
  const notice = await waitFor(() => {
    const line = view.container.querySelector(".status");
    assert.match(line?.textContent ?? "", /Hold recorded\. Jira shows a release status\./);
    return line!;
  });
  assert.equal(
    notice.textContent,
    "Hold recorded. Jira shows a release status. Second-person approval is recorded for the current evidence.",
  );
  assert.doesNotMatch(view.container.textContent ?? "", /A different person must approve the current evidence/);
  assert.deepEqual(calls.filter((name) => name !== "onsetCandidates"), ["panelSnapshot", "holdLot", "panelSnapshot"]);
});

test("an unreleased stale lot keeps release refusal and renewal guidance on both panels", async () => {
  const hero = await runHero();
  const data = await panelData(hero.f);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const heading = view.container.querySelector(".failure-heading")!;
  assert.match(
    heading.querySelector(".decision-headline")!.textContent!,
    /renew the hold and approval before release\./,
  );
  assert.ok(!heading.querySelector(".decision-escalation"));
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q4"]') as HTMLElement;
  const gate = row.querySelector('[data-gate="stale"]') as HTMLElement;
  assert.equal(
    gate.textContent,
    "The hold or approval is for older evidence. Renew the hold before release.",
  );
  assert.equal(gate.dataset.state, undefined);
  assert.match(row.textContent ?? "", /Held · older evidence, a new hold is needed/);
  assert.doesNotMatch(view.container.textContent ?? "", /already in Done|Escalate to Quality/);
  const record = view.getByRole("region", { name: "What the correction changed" });
  assert.ok(record.querySelector(".decision-delta-renew"));
  assert.ok(!record.querySelector(".decision-delta-escalation"));
  view.unmount();

  const lotPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  const lotView = render(<AppLot data={lotPanel} />);
  assert.ok(!lotView.container.querySelector('.advisory[data-state="released-stale"]'));
  assert.doesNotMatch(lotView.container.textContent ?? "", /already in Done|Escalate to Quality/);
  assert.match(lotView.container.textContent ?? "", /Release requirements are outstanding\./);
  assert.match(lotView.container.textContent ?? "", /use Repair hold before renewed approval/);
});

test("a released lot with renewed valid approval receives no false escalation", async () => {
  const hero = await runReleasedHero();
  const repaired = await hero.f.containment.hold(
    SITE,
    hero.f.failureIssueId,
    "GP-26Q4",
    hero.reportAfter.hash,
    JUDGE,
    undefined,
    hero.afterSave.revision,
  );
  assert.equal(repaired.gate, "awaiting-approval");
  const approved = await hero.f.containment.sign(
    SITE,
    hero.f.failureIssueId,
    "GP-26Q4",
    hero.reportAfter.hash,
    "fictional-second-approver",
    undefined,
    hero.afterSave.revision,
  );
  assert.equal(approved.approved, true);

  const data = await panelData(hero.f);
  const q4 = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4.gate, "approved");
  assert.equal(q4.released, true);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const heading = view.container.querySelector(".failure-heading")!;
  assert.doesNotMatch(
    heading.querySelector(".decision-headline")!.textContent!,
    /renew the hold|already in Done|Escalate/,
  );
  assert.ok(!heading.querySelector(".decision-escalation"));
  const row = view.container.querySelector('tr[data-lot-id="GP-26Q4"]') as HTMLElement;
  assert.ok(!row.querySelector('[data-gate="stale"]'));
  assert.match(
    row.querySelector('[data-gate="approved"]')!.textContent!,
    /Approval applies to this evidence only\./,
  );
  assert.doesNotMatch(
    view.container.textContent ?? "",
    /already in Done|Escalate to Quality|approval covers older evidence/,
  );
  const record = view.getByRole("region", { name: "What the correction changed" });
  assert.ok(!record.querySelector(".decision-delta-escalation"));
  assert.ok(!record.querySelector(".decision-delta-renew"));
  view.unmount();

  const lotPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    {
      readIssue: async (id: string) => hero.f.jira.issue(id),
      actor: "fictional-second-approver",
    },
  );
  assert.equal(lotPanel.lotContext?.approval, "current");
  const lotView = render(<AppLot data={lotPanel} />);
  assert.ok(!lotView.container.querySelector('.advisory[data-state="released-stale"]'));
  assert.doesNotMatch(lotView.container.textContent ?? "", /already in Done|Escalate to Quality/);
  assert.match(
    lotView.container.textContent ?? "",
    /Second-person approval is current for the held source calibration\./,
  );
});

test("restricted or missing evidence on a released stale lot shows an unknown state without disclosing hidden sources", async () => {
  const hero = await runReleasedHero();
  const hiddenIssue = hero.f.records.find(
    (entry) => entry.record.kind === "instrument" && entry.record.data.id === "DOSE-01",
  )!;
  const lotPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    {
      actor: JUDGE,
      readIssue: async (id: string) => {
        if (id === hiddenIssue.issueId) throw new EvidenceUnavailable();
        return hero.f.jira.issue(id);
      },
    },
  );
  const lot = lotPanel.lotContext!;
  assert.equal(lot.revision, undefined, "the restricted view binds to no Lab revision");
  assert.equal(lot.approval, "stale");
  assert.equal(lot.sources.length, 1, "hidden sources are not listed");
  assert.equal(lot.sources[0].readingsUnavailable, true);
  const lotView = render(<AppLot data={lotPanel} />);
  const unknown = lotView.container.querySelector(
    '.advisory[data-state="unknown"]',
  ) as HTMLElement | null;
  assert.ok(unknown, "the restricted view shows an unknown review state");
  const text = unknown.textContent ?? "";
  assert.match(text, /This lot is already in Done\./);
  assert.match(text, /Some source calibrations could not be checked in this view/);
  assert.match(text, /cannot be confirmed/);
  assert.match(text, /Ask someone who can view every source calibration for this lot/);
  const whole = lotView.container.textContent ?? "";
  assert.doesNotMatch(whole, /hidden|restricted/i);
  assert.doesNotMatch(whole, new RegExp(`\\b${hiddenIssue.issueKey!}\\b`), "no hidden source is named");
  assert.equal(whole.includes(hiddenIssue.issueId!), false, "no hidden source id is shown");
  assert.doesNotMatch(whole, /Escalate to Quality|Check whether the lot shipped/);
  assert.ok(
    !lotView.queryByRole("button", { name: /Repair hold|Approve release|Clear stale hold/ }),
    "no action is offered against evidence the viewer cannot bind to",
  );
});

test("multiple calibration causes on a released lot remain independently represented", async () => {
  const hero = await runReleasedHero();
  const lotPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  const lot = lotPanel.lotContext!;
  const stale = lot.sources[0];
  assert.equal(stale.approval, "stale");
  const current = {
    ...stale,
    issueId: "29999",
    issueKey: "LAB-SECOND",
    calibrationId: "CAL-SECOND-CAUSE",
    approval: "current" as const,
    approvedSource: true,
    heldSource: true,
    clearable: undefined,
  };
  lot.sources = [stale, current];
  const view = render(<AppLot data={lotPanel} />);
  const reviewText = lotEscalation(view, "GP-26Q4");
  assert.match(reviewText, new RegExp(`Repair the hold for ${stale.calibrationId}\\. It covers older evidence\\.`));
  const items = within(view.getByRole("region", { name: "Release readiness for lot GP-26Q4" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
  assert.ok(items.some((item) => item.startsWith("Done: CAL-SECOND-CAUSE: current second-person approval covers the current evidence.")));
  assert.equal((view.container.textContent ?? "").match(/Escalate to Quality/g)?.length, 1);
  const currentRegion = view.getByRole("region", { name: "Source calibration CAL-SECOND-CAUSE" });
  assert.match(currentRegion.textContent ?? "", /Current approval covers this source\./);
  assert.ok(!within(currentRegion).queryByRole("button", { name: /Repair hold|Approve release|Clear stale hold/ }));
  const staleRegion = view.getByRole("region", {
    name: `Source calibration ${stale.calibrationId}`,
  });
  assert.match(
    staleRegion.textContent ?? "",
    /Repair the hold on the current evidence, then a different person approves it\./,
  );
  assert.ok(
    within(staleRegion).getByRole("button", {
      name: new RegExp(`Repair hold for ${stale.calibrationId} on lot GP-26Q4`),
    }),
  );
});

test("a historical correction is not attributed to a later hold generation", async () => {
  const hero = await runReleasedHero();
  await hero.f.containment.hold(
    SITE,
    hero.f.failureIssueId,
    "GP-26Q4",
    hero.reportAfter.hash,
    JUDGE,
    undefined,
    hero.afterSave.revision,
  );
  const approved = await hero.f.containment.sign(
    SITE,
    hero.f.failureIssueId,
    "GP-26Q4",
    hero.reportAfter.hash,
    "fictional-second-approver",
    undefined,
    hero.afterSave.revision,
  );
  assert.equal(approved.approved, true);
  const second = await hero.f.service.saveMeasurements(
    SITE,
    hero.afterSave.revision,
    exchange(hero.afterSave, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in second));
  const data = await panelData(hero.f);
  const q4 = data.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4.released, true);
  assert.equal(q4.gate, "stale");
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const cards = [
    ...view
      .getByRole("region", { name: "What the correction changed" })
      .querySelectorAll("article.correction-card"),
  ];
  assert.equal(cards.length, 2);
  assert.ok(
    cards[0].querySelector(".decision-delta-escalation"),
    "the latest correction escalates the approval it made stale",
  );
  assert.ok(
    !cards[1].querySelector(".decision-delta-escalation"),
    "the earlier correction is not attributed to the later hold generation",
  );
  assert.ok(!cards[1].querySelector(".decision-delta-renew"));
});

test("exact restoration, hold replacement and renewed approval each produce the correct current state", async () => {
  // Exact restoration: correcting back to the approved evidence makes the original hold current again.
  const restoredHero = await runReleasedHero();
  const back = await restoredHero.f.service.saveMeasurements(
    SITE,
    restoredHero.afterSave.revision,
    exchange(restoredHero.afterSave, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.ok(!("measurementSave" in back));
  const restoredData = await panelData(restoredHero.f);
  const restoredQ4 = restoredData.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(restoredQ4.released, true);
  assert.equal(restoredQ4.gate, "approved");
  const restoredView = render(<Panel data={restoredData} openIssue={() => {}} />);
  assert.ok(!restoredView.container.querySelector(".decision-escalation"));
  assert.ok(!restoredView.container.querySelector(".decision-delta-escalation"));
  assert.ok(!restoredView.container.querySelector(".decision-delta-renew"));
  assert.match(
    restoredView.container.querySelector('tr[data-lot-id="GP-26Q4"] [data-gate="approved"]')!
      .textContent!,
    /Approval applies to this evidence only\./,
  );
  restoredView.unmount();

  // Hold replacement: a new hold on the corrected evidence awaits approval and escalates like Rovo.
  const replacedHero = await runReleasedHero();
  const replaced = await replacedHero.f.containment.hold(
    SITE,
    replacedHero.f.failureIssueId,
    "GP-26Q4",
    replacedHero.reportAfter.hash,
    JUDGE,
    undefined,
    replacedHero.afterSave.revision,
  );
  assert.equal(replaced.gate, "awaiting-approval");
  const replacedData = await panelData(replacedHero.f);
  const replacedQ4 = replacedData.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(replacedQ4.released, true);
  assert.equal(replacedQ4.gate, "awaiting-approval");
  const replacedView = render(<Panel data={replacedData} openIssue={() => {}} />);
  assert.ok(!replacedView.container.querySelector(".decision-escalation"));
  assert.ok(!replacedView.container.querySelector(".decision-delta-escalation"));
  assert.ok(!replacedView.container.querySelector(".decision-delta-renew"));
  const replacedGate = replacedView.container.querySelector(
    'tr[data-lot-id="GP-26Q4"] [data-gate="awaiting-approval"]',
  ) as HTMLElement;
  assert.equal(replacedGate.dataset.state, "released-stale");
  assert.equal(replacedGate.textContent, RELEASE_ESCALATION);
  replacedView.unmount();
  const replacedPanel = await replacedHero.f.service.panel(
    SITE,
    replacedHero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => replacedHero.f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(replacedPanel.lotContext?.approval, "awaiting");
  const replacedLotView = render(<AppLot data={replacedPanel} />);
  lotEscalation(replacedLotView, "GP-26Q4");
  assert.equal((replacedLotView.container.textContent ?? "").match(/Escalate to Quality/g)?.length, 1);
  assert.match(
    replacedLotView.container.textContent ?? "",
    /The hold needs approval from a different person\./,
  );
  assert.match(
    replacedLotView.container.textContent ?? "",
    /The current evidence does not have valid approval for every source calibration\./,
  );
  replacedLotView.unmount();

  // Renewed approval: a different person approves the new hold on the corrected evidence.
  const renewed = await replacedHero.f.containment.sign(
    SITE,
    replacedHero.f.failureIssueId,
    "GP-26Q4",
    replacedHero.reportAfter.hash,
    "fictional-second-approver",
    undefined,
    replacedHero.afterSave.revision,
  );
  assert.equal(renewed.approved, true);
  const renewedData = await panelData(replacedHero.f);
  const renewedQ4 = renewedData.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(renewedQ4.released, true);
  assert.equal(renewedQ4.gate, "approved");
  const renewedView = render(<Panel data={renewedData} openIssue={() => {}} />);
  assert.ok(!renewedView.container.querySelector(".decision-escalation"));
  assert.ok(!renewedView.container.querySelector(".decision-delta-escalation"));
  assert.ok(!renewedView.container.querySelector(".decision-delta-renew"));
  assert.match(
    renewedView.container.querySelector('tr[data-lot-id="GP-26Q4"] [data-gate="approved"]')!
      .textContent!,
    /Approval applies to this evidence only\./,
  );
});

test("reading the escalation on both panels makes no Jira write and changes no stored data", async () => {
  const hero = await runReleasedHero();
  const statesBefore = structuredClone([...hero.f.states.entries()]);
  const writesBefore = hero.f.dataWrites();
  hero.f.resetCalls();
  const data = await panelData(hero.f);
  const lotPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const lotView = render(<AppLot data={lotPanel} />);
  assert.ok(view.container.querySelector(".decision-delta-escalation"));
  assert.ok(view.container.querySelector(".decision-escalation"));
  lotEscalation(lotView, "GP-26Q4");
  assert.equal(hero.f.jiraWrites(), 0, "no Jira write");
  assert.equal(hero.f.dataWrites(), writesBefore, "no stored data write");
  assert.deepEqual([...hero.f.states.entries()], statesBefore, "stored containment state is unchanged");
});

test("delayed or reordered Jira release events do not produce false claims", async () => {
  const hero = await runHero();
  // Delayed: the correction lands while the lot is not observed in a release status.
  const delayed = await panelData(hero.f);
  const q4Delayed = delayed.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4Delayed.released, false);
  assert.equal(q4Delayed.gate, "stale");
  const delayedView = render(<Panel data={delayed} openIssue={() => {}} />);
  assert.ok(!delayedView.container.querySelector(".decision-escalation"));
  assert.ok(!delayedView.container.querySelector(".decision-delta-escalation"));
  assert.match(
    delayedView.container.querySelector(".decision-delta-renew")!.textContent!,
    /renew the hold and approval before release\./,
  );
  delayedView.unmount();

  // Reordered: a release event observed after the correction, while the approval was already stale.
  hero.f.setLotStatus("GP-26Q4", { name: "Done", id: "31" });
  const reordered = await panelData(hero.f);
  const q4Reordered = reordered.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!;
  assert.equal(q4Reordered.released, true);
  const reorderedView = render(<Panel data={reordered} openIssue={() => {}} />);
  const escalation = reorderedView.container.querySelector(".decision-escalation")!;
  const text = escalation.textContent ?? "";
  assert.equal(text, `GP-26Q4: ${RELEASE_ESCALATION}`);
  // It asks the reviewer to check shipment; it never claims the lot shipped or when the release happened.
  assert.doesNotMatch(
    text,
    /\b(already shipped|was shipped|shipped before|shipped after|released before|released after|recall|permanent)\b/i,
  );
  assert.doesNotMatch(text, /[\u2013\u2014]/);
  reorderedView.unmount();
  const reorderedPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(reorderedPanel.lotContext?.status, "Done");
  const reorderedLotView = render(<AppLot data={reorderedPanel} />);
  lotEscalation(reorderedLotView, "GP-26Q4");
  reorderedLotView.unmount();

  // The release guard moves the item back: the next read observes that and stops escalating.
  hero.f.setLotStatus("GP-26Q4", { name: "Held" });
  const reverted = await panelData(hero.f);
  assert.equal(
    reverted.containment!.holds.find((hold) => hold.lotId === "GP-26Q4")!.released,
    false,
  );
  const revertedView = render(<Panel data={reverted} openIssue={() => {}} />);
  assert.ok(!revertedView.container.querySelector(".decision-escalation"));
  assert.ok(!revertedView.container.querySelector(".decision-delta-escalation"));
  assert.match(
    revertedView.container.querySelector(".decision-delta-renew")!.textContent!,
    /renew the hold and approval before release\./,
  );
  revertedView.unmount();
  const revertedPanel = await hero.f.service.panel(
    SITE,
    hero.f.lotIssueId("GP-26Q4"),
    undefined,
    undefined,
    { readIssue: async (id: string) => hero.f.jira.issue(id), actor: JUDGE },
  );
  assert.equal(revertedPanel.lotContext?.status, "Held");
  const revertedLotView = render(<AppLot data={revertedPanel} />);
  assert.doesNotMatch(revertedLotView.container.textContent ?? "", /Escalate to Quality/);
  assert.doesNotMatch(revertedLotView.container.textContent ?? "", /This lot is in a release status/);
});

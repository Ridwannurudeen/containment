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
import type { SiteSettings } from "../../src/records.ts";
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
const { cleanup, render, within } = await import("@testing-library/react");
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
  const extraIssues = new Map<string, JiraIssue>();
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
          status: { name: state?.hold ? "Held" : "Open" },
          labels: [SAMPLE_LABEL, ...(state?.hold ? [HELD_LABEL] : [])],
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
      const issue = extraIssues.get(issueId);
      if (issue && !issue.fields.labels.includes(label))
        issue.fields.labels.push(label);
    },
    async removeLabel(issueId: string, label: string) {
      jiraCalls.push("removeLabel");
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
  return {
    records,
    failureIssueId,
    states,
    settings,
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
  // Only a hold whose live gate is stale earns the renew line.
  for (const gate of ["approved", "awaiting-approval"] as const) {
    const settled = render(
      <Panel
        data={{
          ...data,
          containment: {
            ...data.containment!,
            holds: data.containment!.holds.map((hold) =>
              hold.lotId === "GP-26Q4" ? { ...hold, gate } : hold,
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

test("LO-1: a policy change during a save past the deadline reconciles to the saved policy and revision", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const beforeReport = snapshotReport(initial);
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
  const saved = await f.service.saveMeasurements(
    SITE,
    initial.revision,
    exchange(initial, "GP-BAL01-03", "GP-BAL01-20"),
    undefined,
    Date.now() - 23_000,
  );
  assert.deepEqual(saved, { measurementSave: "reconciling" });
  assert.equal(switched, true);
  const stored = await f.service.readSnapshot(SITE);
  assert.equal(stored.settings.policy, "linear");
  assert.notEqual(stored.revision, initial.revision);
  const afterReport = snapshotReport(stored);
  const outboxKey = correctionOutboxKey();
  const correctionRow = correctionKey(f.failureIssueId);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections?.length, 1);
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  const records = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(view.corrections?.length, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].policy, "linear");
  assert.equal(records[0].before.hash, beforeReport.hash);
  assert.equal(records[0].after.revision, stored.revision);
  assert.equal(records[0].after.hash, afterReport.hash);
  assert.equal(f.states.get(outboxKey)?.pendingCorrections, undefined);
});

test("LO-2: a failed rewrite, failed retry and failed row write reconcile to the rebuilt record", async () => {
  const f = heroFixture();
  const initial = await f.service.readSnapshot(SITE);
  const beforeReport = snapshotReport(initial);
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
  f.db.putContainment = async (site: string, state: ContainmentRecord) => {
    if (state.lotIssueId === outboxKey && state.pendingCorrections?.length) {
      outboxStages++;
      if (outboxStages === 2 || outboxStages === 3)
        throw new Error("outbox rewrite unavailable");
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
  assert.equal(outboxStages, 3);
  assert.equal(
    messages.filter((message) =>
      message.includes("outbox rewrite unavailable"),
    ).length,
    2,
  );
  assert.ok(
    messages.some((message) => message.includes("correction row unavailable")),
  );
  assert.equal(f.states.get(correctionRow)?.corrections, undefined);
  const pending = f.states.get(outboxKey)?.pendingCorrections ?? [];
  assert.equal(pending.length, 1);
  assert.equal(pending[0].record.policy, "step");
  assert.notEqual(pending[0].afterRevision, savedSnapshot.revision);
  f.db.putContainment = putContainment;
  const view = await f.containment.snapshot(SITE, f.failureIssueId, JUDGE);
  const records = f.states.get(correctionRow)?.corrections ?? [];
  assert.equal(view.corrections?.length, 1);
  assert.equal(records.length, 1);
  assert.equal(records[0].policy, "linear");
  assert.equal(records[0].before.hash, beforeReport.hash);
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

import assert from "node:assert/strict";
import { createHash, Hash, randomUUID } from "node:crypto";
import { test } from "node:test";
import type {
  InterimCheck,
  LookBackReport,
  Measurement,
  Model,
} from "../../shared/engine.ts";
import { CALCULATION_SEMANTICS_VERSION, canonical, flagged, lookBack } from "../../shared/engine.ts";
import {
  DEFAULT_SAMPLE,
  MASS_V3_ORIGINAL_HASH,
  SAMPLE_FAILURE,
  SAMPLE_THERMAL_EVENTS,
  SAMPLE_V3_EVENTS,
  SAMPLES,
  SELECTABLE_SAMPLES,
  sampleLab,
  type Sample,
} from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import {
  assertValidEvidenceBody,
  evidenceInput,
  renderEvidenceComment,
  SUMMARY_LIMIT,
} from "../src/evidence-comment.ts";
import {
  ContainmentService,
  FIXTURE_HOLDER,
  HELD_LABEL,
  ONSET_UNAVAILABLE,
  type ContainmentRecord,
} from "../src/containment.ts";
import { authorizeLabRead, EvidenceUnavailable } from "../src/read-auth.ts";
import { createAdminResolver, createIssueUpdated, createLabResolver, createReconcile, createReleaseValidator, reconcile, type InvestigationPreview } from "../src/index.ts";
import { createAmendmentPreview, type AmendmentComparison } from "../src/amend.ts";
import { createAgentActions } from "../src/actions.ts";
import { onsetKey } from "../src/onset-key.ts";
import {
  Database,
  StoragePendingError,
  type MappedRecord,
  type ReleaseGuard,
  type EvidencePostClaim,
  type EvidenceRendererInput,
  type EvidenceConfirmer,
  type LotCustomerConflict,
} from "../src/database.ts";
import {
  handoffReceipt,
  handoffProperty,
  handoffProperties,
  type EvidenceHandoff,
} from "../src/evidence-handoff.ts";
import {
  Jira,
  JiraError,
  PRIVATE_LOT_CUSTOMER,
  SAMPLE_LABEL,
  commentBody,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import type {
  LabRecord,
  LookBackSummary,
  SiteSettings,
} from "../src/records.ts";
import {
  eventIssueId,
  labView,
  LabService,
  sampleOf,
  sampleRecords as seedRecords,
  settingsVersion,
  snapshotRevision,
  WRITE_LEASE_SECONDS,
  type LabView,
  type MeasurementSavePending,
  type PanelView,
} from "../src/service.ts";
import type { ContainmentView, LotContainmentView } from "../src/containment.ts";
import { correctedExport } from "../ui/src/corrected-export.ts";
import { parseMeasurementCsv } from "../ui/src/csv.ts";
import {
  CHILD_WORK_ITEMS,
  LINKED_WORK_ITEMS,
  PARENT_WORK_ITEMS,
  discoverIssueIds,
  type TeamworkGraph,
} from "../ui/src/graph.ts";

// These fixtures model a site created with mass-v2, the previous default sample.
const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;
const sampleRecords = (sample: Sample = SAMPLES["mass-v2"]) =>
  seedRecords(sample);
const DEFAULT_SAMPLE_BATCHES =
  sampleRecords(DEFAULT_SAMPLE).length + DEFAULT_SAMPLE.events.length;
/**
 * Create steps that place the fictional technician's hold on the sample lot,
 * and the one in which the same fixture proposes the dated ticket as the onset.
 */
const holdSteps = (sample: Sample) =>
  (sampleRecords(sample).some(
    (record) => record.kind === "lot" && record.data.id === "GP-26Q4",
  )
    ? 2
    : 0) + (sample.events.some((event) => event.kind === "asset tag") ? 1 : 0);
/** Every Create step before the SQL completion marker. */
const DEFAULT_SAMPLE_STEPS = DEFAULT_SAMPLE_BATCHES + holdSteps(DEFAULT_SAMPLE);

const SITE = "fictional-site";
const SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "jira",
};

class MemoryNotebook {
  lotCustomerConflicts() {
    return Promise.resolve(new Map<string, LotCustomerConflict>());
  }
  preserveLotCustomerConflict() {
    return Promise.reject(new Error("Unexpected legacy customer conflict write."));
  }
  clearLotCustomerConflict() {
    return Promise.reject(new Error("Unexpected legacy customer conflict deletion."));
  }
  async ensureSchema() {}
  eventSetups = new Map<string, unknown>();
  async getSampleEvents(site: string, issueId: string) {
    return structuredClone(this.eventSetups.get(`${site}:${issueId}`));
  }
  async putSampleEvents(site: string, issueId: string, setup: unknown) {
    this.eventSetups.set(`${site}:${issueId}`, structuredClone(setup));
  }
  settings = new Map<string, SiteSettings>([[SITE, SETTINGS]]);
  sampleChoices = new Map<string, string>();
  sampleOperations = new Map<string, string>();
  creating = new Set<string>();
  async getSampleChoice(site: string) {
    return this.sampleChoices.get(site);
  }
  async getSampleOperation(site: string, anyState = false) {
    if (anyState || this.creating.has(site))
      return this.sampleOperations.get(site);
  }
  async setSampleChoice(site: string, sampleId: string, operation: string = randomUUID()) {
    this.sampleChoices.set(site, sampleId);
    this.sampleOperations.set(site, operation);
    this.creating.add(site);
  }
  async isSampleCreating(site: string) {
    return this.creating.has(site);
  }
  async finishSampleCreation(site: string) {
    this.creating.delete(site);
  }
  records = new Map<string, MappedRecord[]>();
  measurements = new Map<string, Measurement[]>();
  checks = new Map<string, InterimCheck[]>();
  runs = new Map<string, { report: LookBackReport; commentId?: string }>();
  leases = new Map<string, { owner: string; expiry: number }>();
  resetting = new Set<string>();
  results = new Map<string, LookBackReport["results"]>();
  containment = new Map<string, ContainmentRecord>();
  failCommentAck = false;
  evidenceClaims = new Map<string, EvidencePostClaim>();
  async claimEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    owner: string,
  ) {
    const key = `${site}:${issueId}:${hash}`;
    if (this.evidenceClaims.has(key)) return false;
    this.evidenceClaims.set(key, { hash, owner });
    return true;
  }
  async acknowledgeEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    commentId: string,
  ) {
    const key = `${site}:${issueId}:${hash}`;
    this.evidenceClaims.set(key, {
      hash,
      owner: this.evidenceClaims.get(key)?.owner ?? "recovered",
      commentId,
    });
  }
  async releaseEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    owner: string,
  ) {
    const key = `${site}:${issueId}:${hash}`;
    const claim = this.evidenceClaims.get(key);
    if (claim?.owner === owner && !claim.commentId)
      this.evidenceClaims.delete(key);
  }
  async listRunComments(site: string, issueId: string) {
    return [...this.runs.entries()]
      .filter(([key]) => key.startsWith(`${site}:${issueId}:`))
      .flatMap(([key, run]) =>
        run.commentId
          ? [
              {
                hash: key.slice(`${site}:${issueId}:`.length),
                commentId: run.commentId,
              },
            ]
          : [],
      );
  }
  async listEvidenceClaims(site: string, issueId: string) {
    return structuredClone(
      [...this.evidenceClaims.entries()]
        .filter(([key]) => key.startsWith(`${site}:${issueId}:`))
        .map(([, value]) => value),
    );
  }
  evidenceInputs = new Map<string, EvidenceRendererInput[]>();
  async saveEvidenceInput(
    site: string,
    issueId: string,
    input: EvidenceRendererInput,
  ) {
    const key = `${site}:${issueId}`;
    const values = this.evidenceInputs.get(key) ?? [];
    if (
      !values.some(
        (value) => value.hash === input.hash && value.receipt === input.receipt,
      )
    )
      values.push(structuredClone(input));
    this.evidenceInputs.set(key, values);
  }
  async listEvidenceInputs(site: string, issueId: string) {
    return structuredClone(this.evidenceInputs.get(`${site}:${issueId}`) ?? []);
  }
  async getEvidenceInput(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
  ) {
    const input = this.evidenceInputs
      .get(`${site}:${issueId}`)
      ?.find((value) => value.hash === hash && value.receipt === receipt);
    return input && { headline: input.headline, evidence: input.evidence };
  }
  evidenceConfirmers = new Map<string, EvidenceConfirmer[]>();
  async saveEvidenceConfirmers(
    site: string,
    issueId: string,
    hash: string,
    accountIds: string[],
  ) {
    if (accountIds.some((id) => !id.trim() || id.length > 128))
      throw new Error("Invalid confirmer account id.");
    const key = `${site}:${issueId}`;
    const values = this.evidenceConfirmers.get(key) ?? [];
    for (const accountId of accountIds)
      if (
        !values.some(
          (value) => value.hash === hash && value.accountId === accountId,
        )
      )
        values.push({ hash, accountId });
    this.evidenceConfirmers.set(key, values);
  }
  async listEvidenceConfirmers(site: string, issueId: string) {
    return structuredClone(
      this.evidenceConfirmers.get(`${site}:${issueId}`) ?? [],
    ).sort(
      (a, b) =>
        a.hash.localeCompare(b.hash) || a.accountId.localeCompare(b.accountId),
    );
  }
  async deleteEvidence(site: string, issueId: string) {
    this.evidenceInputs.delete(`${site}:${issueId}`);
    this.evidenceConfirmers.delete(`${site}:${issueId}`);
  }
  async listRuns(site: string, issueId: string) {
    return [...this.runs.entries()]
      .filter(([key]) => key.startsWith(`${site}:${issueId}:`))
      .map(([, run]) => structuredClone(run.report))
      .sort((a, b) => a.hash.localeCompare(b.hash));
  }
  async getSettings(site: string) {
    return structuredClone(this.settings.get(site));
  }
  async getContainment(site: string, issueId: string) {
    return structuredClone(this.containment.get(`${site}:${issueId}`));
  }
  async putContainment(site: string, state: ContainmentRecord) {
    this.containment.set(`${site}:${state.lotIssueId}`, structuredClone(state));
  }
  releaseGuards = new Map<string, ReleaseGuard>();
  async queueReleaseGuard(site: string, guard: ReleaseGuard) {
    this.releaseGuards.set(
      `${site}:${guard.issueId}:${guard.changeId}`,
      structuredClone(guard),
    );
  }
  async listReleaseGuards(site: string) {
    return [...this.releaseGuards.entries()]
      .filter(([key]) => key.startsWith(`${site}:`))
      .map(([, guard]) => structuredClone(guard));
  }
  async completeReleaseGuard(site: string, issueId: string, changeId: string) {
    this.releaseGuards.delete(`${site}:${issueId}:${changeId}`);
  }
  async saveSettings(site: string, value: SiteSettings) {
    this.settings.set(site, structuredClone(value));
  }
  async isResetting(site: string) {
    return this.resetting.has(site);
  }
  async setResetting(site: string, value: boolean, operation?: string) {
    if (operation) this.sampleOperations.set(site, operation);
    if (value) this.resetting.add(site);
    else this.resetting.delete(site);
  }
  async listRecords(site: string) {
    return structuredClone(this.records.get(site) ?? []);
  }
  async putRecord(
    site: string,
    record: LabRecord,
    issueId?: string,
    issueKey?: string,
    ready = false,
  ) {
    const records = this.records.get(site) ?? [];
    const previous = records.findIndex(
      (entry) =>
        entry.record.kind === record.kind &&
        entry.record.data.id === record.data.id,
    );
    const value = structuredClone({ record, issueId, issueKey, ready });
    if (previous < 0) records.push(value);
    else records[previous] = value;
    this.records.set(site, records);
  }
  async deleteRecord(site: string, kind: string, id: string) {
    this.records.set(
      site,
      (this.records.get(site) ?? []).filter(
        (entry) => entry.record.kind !== kind || entry.record.data.id !== id,
      ),
    );
  }
  async listMeasurements(site: string) {
    return structuredClone(this.measurements.get(site) ?? []);
  }
  async putMeasurements(
    site: string,
    values: { lotIssueId: string; row: Measurement }[],
  ) {
    const rows = new Map(
      (this.measurements.get(site) ?? []).map((row) => [row.id, row]),
    );
    for (const { row } of values) rows.set(row.id, structuredClone(row));
    this.measurements.set(site, [...rows.values()]);
  }
  async listChecks(site: string) {
    return structuredClone(this.checks.get(site) ?? []);
  }
  async putChecks(site: string, values: InterimCheck[]) {
    this.checks.set(site, [
      ...(this.checks.get(site) ?? []),
      ...structuredClone(values),
    ]);
  }
  async deleteCheck(site: string, id: string) {
    this.checks.set(
      site,
      (this.checks.get(site) ?? []).filter((check) => check.id !== id),
    );
  }
  async getRun(site: string, issueId: string, hash: string) {
    return structuredClone(this.runs.get(`${site}:${issueId}:${hash}`));
  }
  async saveRun(
    site: string,
    issueId: string,
    report: LookBackReport,
    commentId?: string,
  ) {
    if (commentId && this.failCommentAck) {
      this.failCommentAck = false;
      throw new Error("SQL acknowledgement interrupted");
    }
    this.runs.set(
      `${site}:${issueId}:${report.hash}`,
      structuredClone({ report, commentId }),
    );
  }
  async putResults(site: string, issueId: string, report: LookBackReport) {
    this.results.set(
      `${site}:${issueId}:${report.hash}`,
      structuredClone(report.results),
    );
  }
  async leaseSecondsRemaining(site: string, name: string) {
    const lease = this.leases.get(`${site}:${name}`);
    return lease ? Math.max(0, lease.expiry - Math.floor(Date.now() / 1000)) : 0;
  }
  async acquireLease(site: string, name: string, owner: string, ttl: number) {
    const key = `${site}:${name}`;
    const now = Math.floor(Date.now() / 1000);
    const lease = this.leases.get(key);
    if (lease && lease.expiry > now && lease.owner !== owner) return false;
    this.leases.set(key, { owner, expiry: now + ttl });
    return true;
  }
  async releaseLease(site: string, name: string, owner: string) {
    const key = `${site}:${name}`;
    if (this.leases.get(key)?.owner === owner) this.leases.delete(key);
  }
  async releaseLeaseAndCheckOwner(site: string, name: string, owner: string) {
    const lease = this.leases.get(`${site}:${name}`);
    if (lease?.owner !== owner || lease.expiry <= Math.floor(Date.now() / 1000))
      return false;
    lease.expiry = 0;
    return true;
  }
  async reset(site: string) {
    this.sampleChoices.delete(site);
    this.sampleOperations.delete(site);
    this.creating.delete(site);
    for (const key of this.eventSetups.keys())
      if (key.startsWith(`${site}:`)) this.eventSetups.delete(key);
    this.records.delete(site);
    this.measurements.delete(site);
    this.checks.delete(site);
    for (const map of [this.runs, this.results, this.containment])
      for (const key of map.keys())
        if (key.startsWith(`${site}:`)) map.delete(key);
    this.resetting.delete(site);
  }
}

/**
 * Records every "sample" lease that is still held when its lifetime has
 * passed in simulated time, which would let a second owner in mid-operation.
 */
function watchLeases(db: MemoryNotebook) {
  const acquire = db.acquireLease.bind(db);
  const release = db.releaseLease.bind(db);
  const held = new Map<string, { at: number; ttl: number }>();
  const lapsed: string[] = [];
  const ttls = new Set<number>();
  db.acquireLease = async (site, name, owner, ttl) => {
    const acquired = await acquire(site, name, owner, ttl);
    if (acquired && name === "sample") {
      held.set(owner, { at: Date.now(), ttl });
      ttls.add(ttl);
    }
    return acquired;
  };
  db.releaseLease = async (site, name, owner) => {
    const lease = held.get(owner);
    if (name === "sample" && lease) {
      if (Date.now() - lease.at >= lease.ttl * 1000)
        lapsed.push(`${owner} held ${Date.now() - lease.at} ms past a ${lease.ttl} s lease`);
      held.delete(owner);
    }
    return release(site, name, owner);
  };
  return { lapsed, ttls };
}

for (const mode of ["jira", "forge-storage"] as const)
  for (const flow of ["continuous", "optional"] as const)
  test(`W1 slow Jira leaves each native v3 Create step under 25 seconds (${mode}, ${flow})`, async (context) => {
    const db = new MemoryNotebook();
    db.settings.set(SITE, { ...SETTINGS, recordsMode: mode });
    const fake = new FakeJira();
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const leases = watchLeases(db);
    const jira = new Jira(async (path, options) => {
      await new Promise<void>((resolve) => setTimeout(resolve, 1000));
      return fake.transport(path, options);
    });
    let operation: string | undefined;
    let optionalSetup = false;
    const eventBatches: number[] = [];
    const durations: number[] = [];
    const eventCount = () =>
      [...fake.issues.values()].filter((item) => item.properties?.["asfound-event"]).length;
    await untilDone(async () => {
      const before = Date.now();
      const eventsBefore = eventCount();
      let done = false;
      const step = jira.requireAdmin().then(() => new LabService(db, jira).createSample(
        SITE, undefined, operation
          ? { operation, optionalSetup, pauseAfterEvidence: flow === "optional" && !optionalSetup }
          : { projectId: SETTINGS.projectId, pauseAfterEvidence: flow === "optional" },
      )).finally(() => { done = true; });
      for (let second = 0; second < 25 && !done; second++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (!done) context.mock.timers.tick(1000);
      }
      assert.ok(done, "Create exceeded the invocation budget");
      const result = await step;
      const elapsed = Date.now() - before;
      durations.push(elapsed);
      assert.ok(elapsed < 25_000, `Create took ${elapsed} ms`);
      const created = eventCount() - eventsBefore;
      if (created) eventBatches.push(created);
      if (!result.done) {
        if (operation) assert.equal(result.operation, operation);
        operation = result.operation;
      } else if (flow === "optional" && !optionalSetup) {
        assert.equal(await db.isSampleCreating(SITE), false);
        assert.equal((await fixtureHoldState(db)).state?.hold, undefined);
        optionalSetup = true;
        return { done: false };
      }
      return result;
    });
    context.diagnostic(`Slowest Create step took ${Math.max(...durations)} simulated ms`);
    assert.deepEqual(leases.lapsed, []);
    assert.deepEqual([...leases.ttls], [WRITE_LEASE_SECONDS]);
    assert.deepEqual(
      eventBatches,
      DEFAULT_SAMPLE.events.map(() => 1),
    );
    assert.equal((await db.listRecords(SITE)).length, sampleRecords(DEFAULT_SAMPLE).length);
    assert.equal((await db.listMeasurements(SITE)).length, DEFAULT_SAMPLE.lab().measurements.length);
    assert.equal(await db.isSampleCreating(SITE), false);
    assert.equal((await fixtureHoldState(db)).state?.hold?.ready, true);
    assert(!fake.requests.some(({ path }) => path.includes("/properties/asfound-notebook")));
  });

for (const chosen of ["legacy mass-v2", "mass-v2", "mass-v3"] as const)
  for (let prefix = 1; prefix <= 6; prefix++)
  test(`W1 a reload resumes ${chosen} after ${prefix} shared records`, async () => {
    const id = chosen === "mass-v3" ? "mass-v3" : "mass-v2";
    const db = new MemoryNotebook();
    const fake = new FakeJira();
    const jira = new Jira(fake.transport);
    const initial = new LabService(db, jira);
    const putRecord = db.putRecord.bind(db);
    db.putRecord = async (site, record, issueId, issueKey, ready) => {
      assert.equal(await db.getSampleChoice(site), id);
      await putRecord(site, record, issueId, issueKey, ready);
    };
    for (let i = 0; i < prefix; i++)
      await initial.createSample(SITE, SAMPLES[id]);
    if (chosen === "legacy mass-v2") {
      db.sampleChoices.delete(SITE);
      await db.finishSampleCreation(SITE);
    }
    const creates = fake.creates;
    const other = id === "mass-v2" ? "mass-v3" : "mass-v2";
    const resumed = new LabService(db, jira, SAMPLES[other]);
    await assert.rejects(
      resumed.createSample(SITE, SAMPLES[other]),
      /records of another sample/,
    );
    assert.equal(fake.creates, creates);
    await untilDone(() => resumed.createSample(SITE));
    assert.equal(await db.getSampleChoice(SITE), id);
    assert.equal(
      fake.creates,
      sampleRecords(SAMPLES[id]).length + SAMPLES[id].events.length,
    );
    assert.equal(sampleOf(await db.listRecords(SITE)), SAMPLES[id]);
    await untilDone(() => resumed.resetSample(SITE));
    assert.equal(await db.getSampleChoice(SITE), undefined);
  });

test("an interrupted SQL completion leaves sample creation pending until recovery", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  for (let i = 0; i < DEFAULT_SAMPLE_STEPS; i++)
    await service.createSample(SITE);
  const finish = db.finishSampleCreation.bind(db);
  db.finishSampleCreation = async () => {
    throw new Error("SQL completion interrupted");
  };
  await assert.rejects(service.createSample(SITE), /SQL completion interrupted/);
  assert.equal(await db.isSampleCreating(SITE), true);
  assert.equal(
    (await db.listMeasurements(SITE)).length,
    DEFAULT_SAMPLE.lab().measurements.length,
  );
  db.finishSampleCreation = finish;
  const creates = fake.creates;
  const restarted = new LabService(db, new Jira(fake.transport));
  assert.equal((await restarted.createSample(SITE)).done, true);
  assert.equal(await db.isSampleCreating(SITE), false);
  assert.equal(fake.creates, creates);
  assert(!fake.requests.some(({ path }) => path.includes("/properties/asfound-notebook")));
});

test("W1 a sample operation with no records keeps its original project until Reset", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(async (path, options) => {
    if (path === "/rest/api/3/project/90000")
      return Response.json({ id: "90000", key: "NEXT", name: "Another lab", projectTypeKey: "software" });
    if (path.startsWith("/rest/api/3/issue/createmeta/90000/issuetypes"))
      return Response.json({ issueTypes: [{ id: SETTINGS.issueTypeId, name: "Task" }], total: 1 });
    return fake.transport(path, options);
  }));
  const target = { ...SETTINGS, projectId: "90000" };
  fake.rejectedCreate = true;
  await assert.rejects(service.createSample(SITE), /400/);
  assert.deepEqual(await db.listRecords(SITE), []);
  await assert.rejects(service.configure(SITE, target, "jira", settingsVersion(SETTINGS)), /Reset the existing sample/);
  assert.equal((await db.getSettings(SITE))?.projectId, SETTINGS.projectId);
  await untilDone(() => service.resetSample(SITE));
  await service.configure(SITE, target, "jira", settingsVersion(SETTINGS));
  assert.equal((await db.getSettings(SITE))?.projectId, target.projectId);
});

test("W1 a continuation from before Reset cannot start a sample or advance a later operation", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const firstTab = new LabService(db, new Jira(fake.transport));
  const secondTab = new LabService(db, new Jira(fake.transport));
  const progress = await firstTab.createSample(SITE, SAMPLES["mass-v2"]);
  assert.equal(progress.done, false);
  assert.ok("operation" in progress && typeof progress.operation === "string");
  const resume = () => firstTab.createSample(SITE, undefined, { operation: progress.operation });
  await untilDone(() => secondTab.resetSample(SITE));
  const creates = fake.creates;
  await assert.rejects(resume, /no longer active/);
  assert.equal(fake.creates, creates);
  await secondTab.createSample(SITE, SAMPLES["mass-v2"]);
  await assert.rejects(resume, /no longer active/);
  assert.equal(fake.creates, creates + 1);
});

test("W1 a stale Reset start and continuation cannot delete a same-sample replacement", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const first = new LabService(db, new Jira(fake.transport));
  const second = new LabService(db, new Jira(fake.transport));
  const reset: (
    site: string,
    request: { generation: string } | { operation: string },
  ) => Promise<{ done: boolean; operation?: string }> = first.resetSample.bind(first);
  const created = await first.createSample(SITE, SAMPLES["mass-v2"]);
  assert.equal(created.done, false);
  const start = { generation: created.operation };
  const pending = await reset(SITE, start);
  assert.equal(pending.done, false);
  assert.ok(pending.operation);
  assert.notEqual(pending.operation, created.operation);
  const continuation = { operation: pending.operation };
  assert.equal((await reset(SITE, continuation)).done, true);
  await second.createSample(SITE, SAMPLES["mass-v2"]);
  const replacement = await db.listRecords(SITE);
  assert.equal(replacement.length, 1);
  await assert.rejects(reset(SITE, start), /sample lab changed/i);
  await assert.rejects(reset(SITE, continuation), /reset is no longer active/i);
  assert.deepEqual(await db.listRecords(SITE), replacement);
  assert.equal(await db.isResetting(SITE), false);
});

test("W1 a retired thermal operation can be reset but cannot resume or restart through Create", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const jira = new Jira(fake.transport);
  const previous = new LabService(db, jira, SAMPLES.thermal);
  const progress = await previous.createSample(SITE);
  assert.equal(progress.done, false);
  const service = new LabService(db, jira, SAMPLES["mass-v3"], ["mass-v2"]);
  const creates = fake.creates;
  await assert.rejects(
    service.createSample(SITE, undefined, { operation: progress.operation }),
    /Reset sample lab/,
  );
  await assert.rejects(
    service.createSample(SITE, SAMPLES.thermal, { projectId: SETTINGS.projectId, repair: true }),
    /Reset sample lab/,
  );
  await untilDone(() => service.resetSample(SITE));
  await assert.rejects(service.createSample(SITE, SAMPLES.thermal), /Reset sample lab/);
  assert.equal(fake.creates, creates);
  assertResetClean(db, fake);
});

test("W1 a Create request for a previously displayed project cannot start in the active project", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  await assert.rejects(
    service.createSample(SITE, DEFAULT_SAMPLE, { projectId: "90000" }),
    /saved software space changed/,
  );
  assert.equal(fake.creates, 0);
  assert.equal(await db.isSampleCreating(SITE), false);
});

test("W1 choice persistence failure leaves Jira and records untouched", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  db.setSampleChoice = async () => {
    throw new Error("SQL choice write interrupted");
  };
  await assert.rejects(
    service.createSample(SITE),
    /SQL choice write interrupted/,
  );
  assert.equal(fake.creates, 0);
  assert.deepEqual(await db.listRecords(SITE), []);
});

test("W1 omitted Create preserves a recognizable legacy sample after the build default changes", async () => {
  const { db, fake } = await fixture();
  db.sampleChoices.delete(SITE);
  const creates = fake.creates;
  const service = new LabService(db, new Jira(fake.transport), SAMPLES["mass-v3"]);
  assert.equal((await service.createSample(SITE)).done, true);
  assert.equal(fake.creates, creates);
  assert.equal(await db.getSampleChoice(SITE), "mass-v2");
  assert.equal(
    (await db.listMeasurements(SITE)).length,
    SAMPLES["mass-v2"].lab().measurements.length,
  );
});

test("configuration cannot complete a sample with its final SQL step pending", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  for (let i = 0; i < DEFAULT_SAMPLE_STEPS; i++)
    await service.createSample(SITE);
  const records = await db.listRecords(SITE);
  await db.putMeasurements(
    SITE,
    DEFAULT_SAMPLE.lab().measurements.map((row) => ({
      lotIssueId: records.find(
        (entry) =>
          entry.record.kind === "lot" && entry.record.data.id === row.lot,
      )!.issueId!,
      row,
    })),
  );
  await db.putChecks(SITE, DEFAULT_SAMPLE.lab().checks ?? []);
  await service.configure(SITE, SETTINGS, "jira", settingsVersion(SETTINGS));
  assert.equal(await db.isSampleCreating(SITE), true);
  await service.createSample(SITE);
  assert.equal(await db.isSampleCreating(SITE), false);
});

for (const state of ["new record", "ready SQL-only instrument"] as const)
  test(`W1 a lost pre-create SQL acknowledgement recovers a ${state} without a duplicate`, async () => {
    const app =
      state === "new record"
        ? (() => {
            const db = new MemoryNotebook();
            const fake = new FakeJira();
            return {
              db,
              fake,
              service: new LabService(db, new Jira(fake.transport)),
            };
          })()
        : await sqlOnlyInstrumentFixture(SAMPLES["mass-v2"]);
    const { db, fake, service } = app;
    const before = await db.listRecords(SITE);
    const creates = fake.creates;
    const issueCount = fake.issues.size;
    const putRecord = db.putRecord.bind(db);
    let interrupted = false;
    db.putRecord = async (site, record, issueId, issueKey, ready) => {
      await putRecord(site, record, issueId, issueKey, ready);
      if (!interrupted && !issueId && ready !== true) {
        interrupted = true;
        throw new Error("SQL create-intent acknowledgement interrupted");
      }
    };
    await assert.rejects(
      service.createSample(SITE),
      /SQL create-intent acknowledgement interrupted/,
    );
    assert.equal(fake.creates, creates);
    assert.deepEqual(await db.listRecords(SITE), before);
    const restarted = new LabService(db, new Jira(fake.transport));
    await untilDone(() => restarted.createSample(SITE));
    assert.equal(
      fake.creates - creates,
      state === "new record" ? DEFAULT_SAMPLE_BATCHES : 1,
    );
    assert.equal(
      fake.issues.size,
      state === "new record" ? DEFAULT_SAMPLE_BATCHES : issueCount + 1,
    );
    assert.equal(
      (await db.listRecords(SITE)).every((entry) => entry.ready),
      true,
    );
  });

test("automatic look-back waits for sample creation to complete", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  for (let i = 0; i < DEFAULT_SAMPLE_STEPS; i++)
    await service.createSample(SITE);
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === DEFAULT_SAMPLE.failureId,
  )!;
  assert.equal(await db.isSampleCreating(SITE), true);
  assert.equal(await service.run(SITE, failure.issueId!), undefined);
  await service.reconcile(SITE);
  assert.equal(db.runs.size, 0);
  // Only the sample hold comment on the lot exists; no evidence comment yet.
  assert.equal(fake.comments.has(failure.issueId!), false);
  assert.equal(
    fake.issues.get(failure.issueId!)!.properties?.["asfound-lookback"],
    undefined,
  );
  await service.createSample(SITE);
  assert.ok(await service.run(SITE, failure.issueId!));
  assert.equal(fake.comments.get(failure.issueId!)!.length, 1);
});

class FakeJira {
  issues = new Map<string, JiraIssue>();
  evidenceProperties = new Map<string, unknown>();
  comments = new Map<
    string,
    {
      id: string;
      body: unknown;
      author: { accountType: string; accountId?: string };
      visibility?: unknown;
    }[]
  >();
  creates = 0;
  writes = 0;
  hiddenSearch = false;
  ambiguousCreate = false;
  rejectedCreate = false;
  ambiguousDelete = false;
  commentSeq = 0;
  appIdentity: unknown = { accountType: "app", accountId: "self-app" };
  identityStatus = 200;
  beforeCommentPost?: (issueId: string) => Promise<void>;
  admin = true;
  projectType = "software";
  requests: { path: string; method: string }[] = [];
  readonly transport: JiraTransport = async (path, options) => {
    this.requests.push({ path, method: options.method });
    const url = new URL(path, "https://fictional.invalid");
    const body = options.body
      ? (JSON.parse(options.body) as Record<string, unknown>)
      : undefined;
    const response = (value: unknown, status = 200) => ({
      status,
      ok: status < 400,
      text: async () => (value === undefined ? "" : JSON.stringify(value)),
    });
    if (url.pathname === "/rest/api/3/myself")
      return response(this.appIdentity, this.identityStatus);
    if (url.pathname === "/rest/api/3/mypermissions")
      return response({
        permissions: {
          ADMINISTER: { havePermission: this.admin },
          BROWSE_PROJECTS: { havePermission: true },
        },
      });
    if (url.pathname === "/rest/api/3/project/10000")
      return response({
        id: "10000",
        key: "LAB",
        name: "Fictional lab",
        projectTypeKey: this.projectType,
      });
    if (url.pathname === "/rest/api/3/issue/createmeta/10000/issuetypes")
      return response({
        issueTypes: [{ id: "10001", name: "Task", subtask: false }],
        total: 1,
      });
    if (url.pathname === "/rest/api/3/issueLinkType")
      return response({
        issueLinkTypes: [{ id: "10002", name: "relates to" }],
      });
    if (url.pathname === "/rest/api/3/search/jql") {
      const label = /labels = "([^"]+)"/.exec(String(body?.jql))?.[1];
      return response({
        issues: this.hiddenSearch
          ? []
          : [...this.issues.values()].filter((issue) =>
              issue.fields.labels.includes(label ?? ""),
            ),
      });
    }
    if (url.pathname === "/rest/api/3/issue" && options.method === "POST") {
      if (this.rejectedCreate) return response(undefined, 400);
      this.creates++;
      const data = body as {
        fields: { project: { id: string }; labels: string[]; summary?: string; description?: JiraIssue["fields"]["description"] };
        properties: { key: string; value: LabRecord }[];
      };
      const id = String(20000 + this.creates);
      this.issues.set(id, {
        id,
        key: `LAB-${this.creates}`,
        fields: {
          project: data.fields.project,
          labels: data.fields.labels,
          status: { name: "To Do" },
          issuelinks: [],
          summary: data.fields.summary,
          description: data.fields.description,
        },
        properties: Object.fromEntries(
          data.properties.map((property) => [property.key, property.value]),
        ),
      });
      if (this.ambiguousCreate) {
        this.ambiguousCreate = false;
        throw new Error("response interrupted");
      }
      return response({ id, key: `LAB-${this.creates}` }, 201);
    }
    if (url.pathname === "/rest/api/3/issueLink") {
      const link = body as {
        type: { id: string };
        inwardIssue: { id: string };
        outwardIssue: { id: string };
      };
      this.issues.get(link.inwardIssue.id)!.fields.issuelinks.push({
        type: link.type,
        outwardIssue: link.outwardIssue,
      });
      this.issues.get(link.outwardIssue.id)!.fields.issuelinks.push({
        type: link.type,
        inwardIssue: link.inwardIssue,
      });
      return response(undefined, 201);
    }
    const match = /^\/rest\/api\/3\/issue\/(\d+)(.*)$/.exec(url.pathname);
    if (match) {
      const issue = this.issues.get(match[1]);
      if (!issue) return response(undefined, 404);
      if (match[2] === "/properties" && options.method === "GET") {
        const prefix = `${issue.id}:`;
        return response({
          keys: [
            ...Object.keys(issue.properties ?? {}),
            ...[...this.evidenceProperties.keys()]
              .filter((key) => key.startsWith(prefix))
              .map((key) => key.slice(prefix.length)),
          ].map((key) => ({ key })),
        });
      }
      if (
        match[2] === "" &&
        options.method === "GET" &&
        url.searchParams.get("properties")?.startsWith("asfound-evidence-")
      ) {
        const found: Record<string, unknown> = {};
        for (const key of url.searchParams.get("properties")!.split(",")) {
          const value = this.evidenceProperties.get(`${issue.id}:${key}`);
          if (value) found[key] = value;
        }
        return response({ id: issue.id, fields: issue.fields, properties: found });
      }
      if (match[2].startsWith("/properties/asfound-evidence-") && options.method === "DELETE") {
        const key = match[2].slice("/properties/".length);
        const deleted = this.evidenceProperties.delete(`${issue.id}:${key}`);
        return response(undefined, deleted ? 204 : 404);
      }
      assert(!match[2].startsWith("/properties/asfound-notebook"), "Native operation accessed a retired notebook export");
      if (match[2] === "/properties/asfound-lookback") {
        issue.properties = {
          ...issue.properties,
          "asfound-lookback": body as unknown as Pick<LookBackSummary, "hash">,
        };
        this.writes++;
        return response(undefined, 201);
      }
      if (match[2] === "/properties/asfound-containment") {
        issue.properties = { ...issue.properties, "asfound-containment": body };
        return response(undefined, 201);
      }
      if (match[2] === "/transitions") return response({ transitions: [] });
      if (match[2] === "" && options.method === "PUT") {
        const changes = body as {
          update: { labels: { add: string }[] };
          properties?: { key: string; value: unknown }[];
        };
        for (const change of changes.update.labels)
          if (!issue.fields.labels.includes(change.add))
            issue.fields.labels.push(change.add);
        for (const { key, value } of changes.properties ?? [])
          issue.properties = { ...issue.properties, [key]: value };
        return response(undefined, 204);
      }
      if (match[2] === "/properties/asfound") {
        issue.properties = { ...issue.properties, asfound: body };
        return response(undefined, 201);
      }
      if (
        match[2] === "/properties/asfound-event-setup" &&
        options.method === "PUT"
      ) {
        issue.properties = { ...issue.properties, "asfound-event-setup": body };
        return response(undefined, 201);
      }
      const removal = /^\/comment\/([^/]+)$/.exec(match[2]);
      if (removal && options.method === "GET") {
        const entry = this.comments.get(issue.id)?.find(({ id }) => id === removal[1]);
        return response(entry, entry ? 200 : 404);
      }
      if (removal && options.method === "PUT") {
        const entry = (this.comments.get(issue.id) ?? []).find(
          (value) => value.id === removal[1],
        );
        if (!entry) return response(undefined, 404);
        if (JSON.stringify(body?.body).length > 32767)
          return response({ errorMessages: ["too long"] }, 400);
        entry.body = body?.body;
        return response(undefined, 204);
      }
      if (removal && options.method === "DELETE") {
        const comments = this.comments.get(issue.id) ?? [];
        const at = comments.findIndex((entry) => entry.id === removal[1]);
        if (at < 0) return response(undefined, 404);
        comments.splice(at, 1);
        return response(undefined, 204);
      }
      if (match[2] === "/comment") {
        if (options.method === "POST") {
          const hook = this.beforeCommentPost;
          this.beforeCommentPost = undefined;
          await hook?.(issue.id);
        }
        const comments = this.comments.get(issue.id) ?? [];
        if (
          options.method === "POST" &&
          JSON.stringify(body?.body).length > 32767
        )
          return response({ errorMessages: ["too long"] }, 400);
        if (options.method === "POST") {
          const value = {
            id: String(30000 + this.commentSeq++),
            body: body?.body,
            author: { accountType: "app", accountId: "self-app" },
          };
          comments.push(value);
          this.comments.set(issue.id, comments);
          return response(value, 201);
        }
        const startAt = Number(url.searchParams.get("startAt") ?? 0);
        const maxResults = Number(url.searchParams.get("maxResults") ?? 100);
        return response({
          comments: comments.slice(startAt, startAt + maxResults),
          total: comments.length,
        });
      }
      if (options.method === "DELETE") {
        this.issues.delete(issue.id);
        if (this.ambiguousDelete) {
          this.ambiguousDelete = false;
          throw new Error("delete acknowledgement interrupted");
        }
        return response(undefined, 204);
      }
      return response(issue);
    }
    throw new Error(`Unexpected mock request ${options.method} ${path}`);
  };
}

async function fixture(
  mode: SiteSettings["recordsMode"] = "jira",
  sample: Sample = SAMPLES["mass-v2"],
  creationPending: boolean | "optional" = false,
) {
  const db = new MemoryNotebook();
  db.settings.set(SITE, { ...SETTINGS, recordsMode: mode });
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport), sample);
  if (creationPending === "optional") {
    let operation: string | undefined;
    await untilDone(async () => {
      const request = operation
        ? { operation, pauseAfterEvidence: true }
        : { projectId: SETTINGS.projectId, pauseAfterEvidence: true };
      const result = await service.createSample(SITE, undefined, request);
      if (!result.done) operation = result.operation;
      return result;
    });
  } else if (creationPending) {
    for (let step = 0; step < sampleRecords(sample).length + sample.events.length + holdSteps(sample); step++)
      assert.equal((await service.createSample(SITE)).done, false);
  } else await untilDone(() => service.createSample(SITE));
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  return { db, fake, service, issueId: failure.issueId! };
}

function fakeTeamworkGraph(fake: FakeJira): TeamworkGraph {
  return {
    async cloudId() {
      return "fictional-cloud";
    },
    async query(query, variables) {
      const id = /:issue\/(\d+)$/.exec(String(variables?.id))?.[1];
      if (query === PARENT_WORK_ITEMS || query === CHILD_WORK_ITEMS)
        return {
          data: {
            jiraWorkItemHierarchy: {
              edges: [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        };
      assert.equal(query, LINKED_WORK_ITEMS);
      const issue = id ? fake.issues.get(id) : undefined;
      const linked = [
        ...new Set(
          (issue?.fields.issuelinks ?? []).flatMap((link) => {
            const target = link.outwardIssue?.id ?? link.inwardIssue?.id;
            return target ? [target] : [];
          }),
        ),
      ];
      return {
        data: {
          jiraWorkItemHierarchy: {
            edges: linked.map((issueId) => ({ node: { issueId } })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      };
    },
  };
}

test("Jira property mock lists ordinary and evidence keys only for the requested issue", async () => {
  const { fake, issueId } = await fixture();
  const other = [...fake.issues.keys()].find((id) => id !== issueId)!;
  fake.evidenceProperties.set(`${issueId}:asfound-evidence-current`, { hash: "a".repeat(64) });
  fake.evidenceProperties.set(`${other}:asfound-evidence-other`, { hash: "b".repeat(64) });
  const response = await fake.transport(`/rest/api/3/issue/${issueId}/properties`, { method: "GET", headers: {} });
  assert.equal(response.status, 200);
  const value = JSON.parse(await response.text()) as { keys: { key: string }[] };
  assert.deepEqual(value.keys.map(({ key }) => key).sort(), [
    ...Object.keys(fake.issues.get(issueId)!.properties ?? {}),
    "asfound-evidence-current",
  ].sort());
});

async function storedEvidence(
  service: LabService,
  issueId: string,
  hash: string,
) {
  const entry = (await service.panel(SITE, issueId)).evidence.find(
    (value) => value.hash === hash,
  );
  assert.ok(entry, "stored evidence for the hash");
  return JSON.stringify(entry);
}

async function assertNativeContainment(
  db: MemoryNotebook,
  fake: FakeJira,
  service: LabService,
  issueId: string,
  report: LookBackReport,
) {
  const containment = new ContainmentService(
    db,
    new Jira(fake.transport),
    service,
  );
  const lotId = report.lots[0].lot;
  const lot = (await db.listRecords(SITE)).find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
  )!;
  const held = await containment.hold(
    SITE,
    issueId,
    lotId,
    report.hash,
    "person-a",
  );
  assert.equal(held.held, true);
  assert.equal(held.approved, false);
  assert.equal(
    await containment.validateRelease(SITE, lot.issueId!, "Released"),
    false,
  );
  await assert.rejects(
    containment.sign(SITE, issueId, lotId, report.hash, "person-a"),
    /different person/,
  );
  assert.equal(
    (await containment.sign(SITE, issueId, lotId, report.hash, "person-b"))
      .approved,
    true,
  );
  assert.equal(
    await containment.validateRelease(SITE, lot.issueId!, "Released"),
    true,
  );
}

test("R8 reuses an app-authored remote summary with an exact hash marker", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  fake.comments.set(issueId, [
    {
      id: "remote-summary",
      body: commentBody(
        `Remote agent evidence summary\nlook-back ${report.hash}`,
      ),
      author: { accountType: "app", accountId: "self-app" },
    },
  ]);
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)?.length, 1);
  assert.equal(
    (await db.getRun(SITE, issueId, report.hash))?.commentId,
    "remote-summary",
  );
});

for (const mode of ["jira", "forge-storage"] as const) {
  test(`native ${mode} configure, create, edit, look-back, approval and reset issue no notebook or handoff requests`, async () => {
    const { db, fake, issueId, service } = await fixture(mode);
    await service.configure(
      SITE, { ...SETTINGS, policy: "linear", recordsMode: mode }, mode,
      settingsVersion({ ...SETTINGS, recordsMode: mode }),
    );
    assert.equal((await db.getSettings(SITE))?.policy, "linear");
    assert.equal((await service.createSample(SITE)).done, true);
    let snapshot = await service.snapshot(SITE);
    const record = structuredClone(
      snapshot.records.find(
        (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
      )!.record,
    );
    if (record.kind !== "calibration")
      throw new Error("fixture calibration missing");
    record.data.asFound = 40;
    snapshot = await service.saveRecord(SITE, snapshot.revision, record);
    assert.equal(
      snapshot.lab.calibrations.find((entry) => entry.id === SAMPLE_FAILURE_ID)!
        .asFound,
      40,
    );
    const row = { ...snapshot.lab.measurements[0], id: "CSV-OFFLINE" };
    const saved = await service.saveMeasurements(SITE, snapshot.revision, [row]);
    assert("revision" in saved);
    snapshot = saved;
    assert(snapshot.lab.measurements.some((entry) => entry.id === row.id));
    const report = (await service.run(SITE, issueId))!;
    assert.equal(report.failure.asFound, 40);
    await assertNativeContainment(db, fake, service, issueId, report);
    const restarted = new LabService(db, new Jira(fake.transport));
    await restarted.reconcile(SITE);
    assert.equal((await restarted.snapshot(SITE)).revision, snapshot.revision);
    let done = false;
    for (let i = 0; i < 20 && !done; i++)
      done = (await service.resetSample(SITE)).done;
    assert.equal(done, true);
    assert.equal((await db.listRecords(SITE)).length, 0);
    await restarted.reconcile(SITE);
    assert(fake.requests.every(({ path }) => path.startsWith("/rest/api/3/")));
    assert(!fake.requests.some(({ path }) => /asfound-(?:notebook|evidence-)/.test(path)));
  });
}

test("a native record save writes one Jira record and rechecks the saved snapshot", async () => {
  const { db, fake, service } = await fixture();
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.asFound = 40;
  let passes = 0;
  const listRecords = db.listRecords.bind(db);
  db.listRecords = async (site) => {
    passes++;
    return listRecords(site);
  };
  const before = fake.requests.length;
  await service.saveRecord(SITE, snapshot.revision, record);
  const puts = fake.requests
    .slice(before)
    .filter((request) => request.method === "PUT");
  assert.equal(puts.length, 1);
  assert(passes <= 5, `${passes} full snapshots`);
  assert.equal(
    puts.filter((request) => request.path.endsWith("/properties/asfound"))
      .length,
    1,
  );
});

test("native sample save stays under ten seconds with slow SQL and Jira", async (context) => {
  const { db, fake, service: initial } = await fixture();
  const snapshot = await initial.snapshot(SITE);
  assert.equal(snapshot.records.length, 16);
  const record = structuredClone(
    snapshot.records.find(
      (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.asFound = 40;
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const delay = (milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
  const delayed =
    <Args extends unknown[], Result>(
      operation: (...args: Args) => Promise<Result>,
    ) =>
    async (...args: Args): Promise<Result> => {
      await delay(25);
      return operation(...args);
    };
  let passes = 0;
  const listRecords = db.listRecords.bind(db);
  Object.assign(db, {
    acquireLease: delayed(db.acquireLease.bind(db)),
    releaseLease: delayed(db.releaseLease.bind(db)),
    isResetting: delayed(db.isResetting.bind(db)),
    getSettings: delayed(db.getSettings.bind(db)),
    listRecords: delayed(async (site: string) => {
      passes++;
      return listRecords(site);
    }),
    listMeasurements: delayed(db.listMeasurements.bind(db)),
    listChecks: delayed(db.listChecks.bind(db)),
    putRecord: delayed(db.putRecord.bind(db)),
  });
  const service = new LabService(
    db,
    new Jira(async (path, options) => {
      await delay(200);
      return fake.transport(path, options);
    }),
  );
  const before = fake.requests.length;
  const started = Date.now();
  let settled = false;
  const saving = service.saveRecord(SITE, snapshot.revision, record);
  void saving.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let i = 0; i < 400 && !settled; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!settled) context.mock.timers.tick(25);
  }
  assert.equal(settled, true, "save must finish within the ten-second budget");
  const saved = await saving;
  const elapsed = Date.now() - started;
  assert(elapsed > 0 && elapsed < 10000, `${elapsed}ms save`);
  context.diagnostic(
    `Modeled save completed in ${elapsed}ms (budget <10000ms).`,
  );
  assert.equal(passes, 4);
  const requests = fake.requests.slice(before);
  assert.equal(
    requests.filter((request) => request.method === "GET").length,
    passes * 16,
  );
  assert.equal(requests.filter((request) => request.method === "PUT").length, 1);
  assert.deepEqual(
    (await listRecords(SITE)).find((entry) => entry.record.data.id === record.data.id)
      ?.record,
    record,
  );
  assert.equal(
    saved.lab.calibrations.find((entry) => entry.id === SAMPLE_FAILURE_ID)
      ?.asFound,
    40,
  );
  assert.equal(db.leases.has(`${SITE}:sample`), false);
});

for (const marker of [
  "human",
  "prefix",
  "suffix",
  "other-hash",
  "later-page",
  "code-block",
  "split-nodes",
  "hard-break",
] as const) {
  test(`R8 remote summary marker ${marker} preserves app attribution and exact-line pagination`, async () => {
    const { db, fake, service, issueId } = await fixture();
    const report = (await service.panel(SITE, issueId)).report!;
    const line = `look-back ${report.hash}`;
    const text =
      marker === "prefix"
        ? `Quoted ${line}`
        : marker === "suffix"
          ? `${line} quoted`
          : marker === "other-hash"
            ? `look-back ${"0".repeat(64)}`
            : line;
    const comments: {
      id: string;
      body: unknown;
      author: { accountType: string; accountId?: string };
    }[] = Array.from({ length: marker === "later-page" ? 100 : 0 }, (_, i) => ({
      id: `old-${i}`,
      body: commentBody(`Older unrelated evidence ${i}`),
      author: { accountType: "app", accountId: "self-app" },
    }));
    const body =
      marker === "code-block"
        ? {
            version: 1,
            type: "doc",
            content: [
              {
                type: "codeBlock",
                content: [
                  {
                    type: "text",
                    text: `Remote agent's different summary\n${line}\nEnd of evidence`,
                  },
                ],
              },
            ],
          }
        : marker === "split-nodes"
          ? {
              version: 1,
              type: "doc",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "look-" },
                    { type: "text", text: `back ${report.hash}` },
                  ],
                },
              ],
            }
          : marker === "hard-break"
            ? {
                version: 1,
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      { type: "text", text: "Remote evidence" },
                      { type: "hardBreak" },
                      { type: "text", text: line },
                      { type: "hardBreak" },
                      { type: "text", text: "End" },
                    ],
                  },
                ],
              }
            : commentBody(`Different remote summary\n${text}`);
    comments.push({
      id: "remote-marker",
      body,
      author: {
        accountType: marker === "human" ? "atlassian" : "app",
        accountId: marker === "human" ? "person" : "self-app",
      },
    });
    fake.comments.set(issueId, comments);
    const count = comments.length;
    await service.run(SITE, issueId);
    const matches = ["later-page", "split-nodes"].includes(marker);
    assert.equal(fake.comments.get(issueId)?.length, count + (matches ? 0 : 1));
    const saved = await db.getRun(SITE, issueId, report.hash);
    if (matches) {
      assert.equal(saved?.commentId, "remote-marker");
      if (marker === "later-page")
        assert(
          fake.requests.some((request) =>
            request.path.includes("/comment?startAt=100&"),
          ),
        );
    } else assert.notEqual(saved?.commentId, "remote-marker");
  });
}

test("sample creation is resumable and idempotent, including measurements, links and edited properties", async () => {
  const { db, fake, service } = await fixture();
  assert.equal(fake.creates, 16);
  assert.equal((await db.listMeasurements(SITE)).length, 63);
  const original = fake.issues.values().next().value!;
  const record = original.properties!.asfound as LabRecord;
  if (record.kind === "instrument") record.data.resolution = 0.5;
  const links = [...fake.issues.values()].reduce(
    (count, issue) => count + issue.fields.issuelinks.length,
    0,
  );
  await service.createSample(SITE);
  assert.equal(fake.creates, 16);
  assert.equal((await db.listMeasurements(SITE)).length, 63);
  assert.equal(
    [...fake.issues.values()].reduce(
      (count, issue) => count + issue.fields.issuelinks.length,
      0,
    ),
    links,
  );
  assert.equal(
    (original.properties!.asfound as { data: { resolution: number } }).data
      .resolution,
    0.5,
  );
});

test("ambiguous create is never blindly repeated while Jira search is stale", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  fake.ambiguousCreate = true;
  await assert.rejects(service.createSample(SITE), /response interrupted/);
  fake.hiddenSearch = true;
  await assert.rejects(service.createSample(SITE), /unknown outcome/);
  assert.equal(fake.creates, 1);
  fake.hiddenSearch = false;
  await service.createSample(SITE);
  assert.equal(fake.creates, 1);
  assert.equal((await db.listRecords(SITE))[0].ready, true);
});

test("a definitive Jira create rejection releases its intent for correction and retry", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  fake.rejectedCreate = true;
  await assert.rejects(service.createSample(SITE), /returned 400/);
  assert.equal((await db.listRecords(SITE)).length, 0);
  fake.rejectedCreate = false;
  await service.createSample(SITE);
  assert.equal(fake.creates, 1);
  assert.equal((await db.listRecords(SITE))[0].ready, true);
});

test("concurrent setup refuses the second lease and recovers after the first invocation", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  const results = await Promise.allSettled([
    service.createSample(SITE),
    service.createSample(SITE),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(fake.creates, 1);
  await service.createSample(SITE);
  assert.equal(fake.creates, 2);
});

test("Forge writes every verdict, roll-ups and one app summary; duplicate events reuse the hash", async () => {
  const { service, fake, db, issueId } = await fixture();
  const first = await service.run(SITE, issueId);
  const second = await service.run(SITE, issueId);
  assert.equal(first?.hash, second?.hash);
  assert.deepEqual(
    [
      first?.counts["still conforms"],
      first?.counts["now fails"],
      first?.counts.indeterminate,
    ],
    [42, 4, 11],
  );
  assert.equal(db.results.get(`${SITE}:${issueId}:${first!.hash}`)?.length, 57);
  assert.equal(fake.comments.get(issueId)?.length, 1);
  assert.equal(fake.writes, 1);
  assert.deepEqual(fake.issues.get(issueId)!.properties!["asfound-lookback"], { hash: first!.hash });
  assert.deepEqual((await db.getRun(SITE, issueId, first!.hash))!.report, first);
});

test("retry after comment acknowledgement loss recovers the existing comment", async () => {
  const { service, fake, db, issueId } = await fixture();
  db.failCommentAck = true;
  await assert.rejects(
    service.run(SITE, issueId),
    /acknowledgement interrupted/,
  );
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)?.length, 1);
});

test("a quoted user summary cannot replace the app's summary after an interrupted acknowledgement", async () => {
  const { service, fake, db, issueId } = await fixture();
  db.failCommentAck = true;
  await assert.rejects(
    service.run(SITE, issueId),
    /acknowledgement interrupted/,
  );
  fake.comments.get(issueId)![0].author = {
    accountType: "atlassian",
    accountId: "person",
  };
  await assert.rejects(service.run(SITE, issueId), /unknown outcome|pending/i);
  assert.equal(fake.comments.get(issueId)?.length, 1);
});

test("look-back uses the loaded calibration snapshot without overwriting a concurrent Jira edit", async () => {
  const { fake, db, issueId } = await fixture();
  let reads = 0;
  const service = new LabService(
    db,
    new Jira(async (path, options) => {
      if (path.startsWith(`/rest/api/3/issue/${issueId}?`) && ++reads === 2) {
        (
          fake.issues.get(issueId)!.properties!.asfound as Extract<
            LabRecord,
            { kind: "calibration" }
          >
        ).data.asFound = 40;
      }
      return fake.transport(path, options);
    }),
  );
  const report = await service.run(SITE, issueId);
  assert.equal(report?.failure.asFound, 40);
  const stored = fake.issues.get(issueId)!.properties!.asfound as Extract<
    LabRecord,
    { kind: "calibration" }
  >;
  assert.equal(stored.data.asFound, 40);
  assert.equal(
    fake.requests.filter(
      (request) =>
        request.method === "PUT" &&
        request.path.endsWith("/properties/asfound"),
    ).length,
    0,
  );
});

test("Jira property values are authoritative and a real status named Failed also triggers", async () => {
  const { service, fake, issueId } = await fixture();
  const issue = fake.issues.get(issueId)!;
  const property = issue.properties!.asfound as Extract<
    LabRecord,
    { kind: "calibration" }
  >;
  property.data.result = "pass";
  assert.equal(await service.run(SITE, issueId), undefined);
  issue.fields.status.name = "Failed";
  const first = await service.run(SITE, issueId);
  property.data.asFound = 40;
  issue.properties!.asfound = property;
  const second = await service.run(SITE, issueId);
  assert.notEqual(first?.hash, second?.hash);
});

test("missing links and incomplete measurements fail closed without posting", async () => {
  const { service, fake, db, issueId } = await fixture();
  const guarded = { measurements: 0, checks: 0, containment: 0 };
  const listMeasurements = db.listMeasurements.bind(db);
  db.listMeasurements = async (site: string) => {
    guarded.measurements += 1;
    return listMeasurements(site);
  };
  const listChecks = db.listChecks.bind(db);
  db.listChecks = async (site: string) => {
    guarded.checks += 1;
    return listChecks(site);
  };
  const getContainment = db.getContainment.bind(db);
  db.getContainment = async (site: string, issueId: string) => {
    guarded.containment += 1;
    return getContainment(site, issueId);
  };
  const lot = [...fake.issues.values()].find(
    (issue) => (issue.properties?.asfound as LabRecord).kind === "lot",
  )!;
  const links = lot.fields.issuelinks;
  lot.fields.issuelinks = [];
  await assert.rejects(service.run(SITE, issueId), /Missing issue link/);
  assert.deepEqual(
    guarded,
    { measurements: 0, checks: 0, containment: 0 },
    "a missing-link refusal issued guarded reads",
  );
  lot.fields.issuelinks = links;
  db.measurements.set(SITE, []);
  await assert.rejects(service.run(SITE, issueId), /Finish creating/);
  assert.equal(fake.comments.size, 0);
});

test("a lot conflict refusal keeps its repair sentence when Jira omits issuelinks", async () => {
  const { db, fake, service, issueId } = await fixture();
  const lot = [...fake.issues.values()].find(
    (issue) => (issue.properties?.asfound as LabRecord).kind === "lot",
  )!;
  const record = lot.properties!.asfound as Extract<LabRecord, { kind: "lot" }>;
  for (const issue of fake.issues.values())
    delete (issue.fields as { issuelinks?: unknown }).issuelinks;
  db.lotCustomerConflicts = async () => new Map([[lot.id!, {
    projectId: SETTINGS.projectId,
    lotId: record.data.id,
    jiraCustomer: "Saved Jira customer",
    sqlCustomer: "Saved SQL customer",
    observedAt: "2026-12-17T00:00:00.000Z",
  }]]);
  await assert.rejects(service.run(SITE, issueId), {
    message: "Resolve the legacy Jira lot customer conflict before opening current evidence.",
  });
});

test("a Jira lot specification conflicting with recorded release evidence fails closed", async () => {
  const { service, fake, issueId } = await fixture();
  const issue = [...fake.issues.values()].find(
    (item) => (item.properties?.asfound as LabRecord).kind === "lot",
  )!;
  const lot = issue.properties!.asfound as Extract<LabRecord, { kind: "lot" }>;
  lot.data.specifications[0].upper += 1;
  await assert.rejects(
    service.run(SITE, issueId),
    /specification.*recorded release/,
  );
  assert.equal(fake.comments.size, 0);
});

test("wrong site, wrong item and a moved issue do not compute or post", async () => {
  const { service, fake, issueId } = await fixture();
  assert.equal(await service.run("other-fictional-site", issueId), undefined);
  assert.equal(await service.run(SITE, "99999"), undefined);
  fake.issues.get(issueId)!.fields.project.id = "90000";
  assert.equal(await service.run(SITE, issueId), undefined);
  assert.equal(fake.comments.size, 0);
});

test("fallback keeps full records in SQL and mirrors instruments, failure and lot items", async () => {
  const { service, fake, db, issueId } = await fixture("forge-storage");
  assert.equal(fake.creates, 10);
  const records = await db.listRecords(SITE);
  assert.equal(records.length, 16);
  for (const entry of records.filter(
    (row) => row.record.kind === "instrument",
  )) {
    assert.ok(entry.issueId);
    assert.equal(entry.ready, true);
    const item = fake.issues.get(entry.issueId)!;
    assert.ok(item.fields.labels.includes(SAMPLE_LABEL));
    assert.deepEqual(item.properties!.asfound, entry.record);
  }
  const report = await service.run(SITE, issueId);
  assert.deepEqual(
    [
      report?.counts["still conforms"],
      report?.counts["now fails"],
      report?.counts.indeterminate,
    ],
    [42, 4, 11],
  );
});

for (const mode of ["jira", "forge-storage"] as const)
  test(`${mode} keeps the lot customer in SQL and restores it only in the native snapshot`, async () => {
    const { db, fake, service } = await fixture(mode);
    const snapshot = await service.snapshot(SITE);
    for (const { record, issueId } of await db.listRecords(SITE)) {
      if (record.kind !== "lot") continue;
      const property = fake.issues.get(issueId!)!.properties!.asfound as LabRecord;
      assert.equal(property.kind, "lot");
      assert.equal(property.data.customer, PRIVATE_LOT_CUSTOMER);
      assert.notEqual(record.data.customer, PRIVATE_LOT_CUSTOMER);
      assert.deepEqual(snapshot.records.find((row) => row.issueId === issueId)?.record, record);
      assert(snapshot.lab.measurements.some((row) =>
        row.lot === record.data.id && row.customer === record.data.customer,
      ));
    }
  });

test("a raw customer restored in Jira blocks read and unrelated save until reviewed", async () => {
  const { db, fake, service } = await fixture();
  const lot = (await db.listRecords(SITE)).find(
    (entry) => entry.record.kind === "lot",
  )!;
  const property = fake.issues.get(lot.issueId!)!.properties!.asfound as LabRecord;
  assert.equal(property.kind, "lot");
  assert.equal(property.data.customer, PRIVATE_LOT_CUSTOMER);
  const before = await service.snapshot(SITE);
  const calibration = structuredClone(
    before.records.find((entry) => entry.record.data.id === SAMPLE_FAILURE_ID)!.record,
  );
  assert.equal(calibration.kind, "calibration");
  calibration.data.asFound = 40;
  property.data.customer = "Restored Jira customer";
  await assert.rejects(service.snapshot(SITE), /lot customer conflict/);
  await assert.rejects(service.saveRecord(SITE, before.revision, calibration), /lot customer conflict/);
  assert.equal(property.data.customer, "Restored Jira customer");
  assert.deepEqual(
    (await db.listRecords(SITE)).find((row) => row.issueId === lot.issueId)?.record,
    lot.record,
  );
});

test("bootstrap lists raw Jira and saved lot customer conflicts by identity only", async () => {
  const { db, fake, service } = await fixture();
  const jira = new Jira(fake.transport);
  const admin = createAdminResolver({
    db, user: jira, service, appContext: () => ({}), recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
    jira: { projects: async () => [], project: (id) => jira.project(id), linkTypes: async () => [] },
    prepareStorage: async () => {},
    installGate: async () => assert.fail("Unused."),
    preflightWorkflow: async () => assert.fail("Unused."),
    selfTest: async () => assert.fail("Unused."),
  });
  const bootstrap = async () => {
    const reply = await admin({ call: { functionKey: "bootstrap", payload: {} }, context: { cloudId: SITE } },
      { principal: { accountId: "fictional-admin" } }) as { ok: boolean; value: { lotCustomerConflicts: unknown }; error?: string };
    assert(reply.ok, reply.error);
    return reply.value;
  };
  assert.deepEqual((await bootstrap()).lotCustomerConflicts, []);
  const [restored, saved] = (await db.listRecords(SITE)).filter((entry) => entry.record.kind === "lot");
  const property = fake.issues.get(restored.issueId!)!.properties!.asfound as LabRecord;
  assert.equal(property.kind, "lot");
  property.data.customer = "Restored Jira customer";
  db.lotCustomerConflicts = async () => new Map([[saved.issueId!, {
    projectId: SETTINGS.projectId, lotId: saved.record.data.id, jiraCustomer: "Saved Jira customer",
    sqlCustomer: "Saved SQL customer", observedAt: "2026-12-17T00:00:00.000Z",
  }]]);
  const value = await bootstrap();
  assert.deepEqual(value.lotCustomerConflicts, [restored, saved].map(({ issueId, issueKey, record }) => ({
    issueId, issueKey, lotId: record.data.id,
  })));
  assert.doesNotMatch(JSON.stringify(value), /Restored Jira customer|Saved (Jira|SQL) customer/);
  // In Forge storage mode the Jira property is not the record, so only saved conflicts count.
  db.settings.set(SITE, { ...SETTINGS, recordsMode: "forge-storage" });
  assert.deepEqual((await bootstrap()).lotCustomerConflicts, [{
    issueId: saved.issueId, issueKey: saved.issueKey, lotId: saved.record.data.id,
  }]);
});

test("write-back none preserves SQL and the evidence hash without a comment", async () => {
  const { service, fake, db, issueId } = await fixture();
  db.settings.set(SITE, { ...SETTINGS, writeBack: "none" });
  const report = await service.run(SITE, issueId);
  assert.equal(report?.results.length, 57);
  assert.equal(fake.comments.size, 0);
});

test("configuration rejects service management and changing a populated sample's space", async () => {
  const { service, fake, db } = await fixture();
  fake.projectType = "service_desk";
  await assert.rejects(
    service.configure(SITE, SETTINGS, "jira", settingsVersion(SETTINGS)),
    /software space/,
  );
  fake.projectType = "software";
  await assert.rejects(
    service.configure(SITE, SETTINGS, "forge-storage", settingsVersion(SETTINGS)),
    /Reset the existing sample/,
  );
  assert.equal((await db.getSettings(SITE))?.recordsMode, "jira");
});

test("settings saves refuse stale tabs, including changes before acquiring the write lease", async (t) => {
  const db = new MemoryNotebook();
  db.settings.delete(SITE);
  const jira = new Jira(new FakeJira().transport);
  const admin = createAdminResolver({
    db, user: jira, service: new LabService(db, jira), appContext: () => ({}),
    recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
    jira: { projects: async () => [], project: (id) => jira.project(id), linkTypes: async () => [] },
    prepareStorage: async () => {},
    installGate: async () => assert.fail("Unused."),
    preflightWorkflow: async () => assert.fail("Unused."),
    selfTest: async () => assert.fail("Unused."),
  });
  const invoke = (functionKey: string, payload: unknown = {}) =>
    admin({ call: { functionKey, payload }, context: { cloudId: SITE } },
      { principal: { accountId: "fictional-admin" } });
  const version = async () => {
    const reply = await invoke("bootstrap") as { ok: boolean; value: { settingsVersion: string | null } };
    assert.equal(reply.ok, true);
    return reply.value.settingsVersion;
  };
  const refused = { ok: false, error: "Settings changed in another tab. Reload before saving." };
  const versionMissing = { ok: false, error: "Configure was updated. Reload the page before saving." };
  const write = db.saveSettings.bind(db);
  const writes = t.mock.method(db, "saveSettings");
  assert.deepEqual(await invoke("saveSettings", SETTINGS), versionMissing);
  assert.equal(writes.mock.callCount(), 0);
  const firstVersion = await version();
  assert.equal(firstVersion, null);
  assert.deepEqual(await invoke("saveSettings", { ...SETTINGS, settingsVersion: firstVersion }),
    { ok: true, value: { message: "Settings saved." } });
  assert.deepEqual(await db.getSettings(SITE), SETTINGS);
  assert.deepEqual(await invoke("saveSettings", SETTINGS), versionMissing);

  const before = await version();
  assert.match(before ?? "", /^[a-f0-9]{64}$/);
  assert.equal(await version(), before);
  const guarded = { ...SETTINGS, additionalReleaseStatuses: ["Shipped"], approverGroup: "QA" };
  const draft = { ...SETTINGS, writeBack: "none", settingsVersion: before };
  const acquire = db.acquireLease.bind(db);
  const concurrent = t.mock.method(db, "acquireLease", async (...args: Parameters<typeof acquire>) => {
    // The other admin commits before this request acquires the lease.
    await write(SITE, guarded);
    return acquire(...args);
  });
  assert.deepEqual(await invoke("saveSettings", draft), refused);
  concurrent.mock.restore();
  assert.deepEqual(await invoke("saveSettings", draft), refused);
  assert.deepEqual(await invoke("saveSettings", { ...draft, settingsVersion: firstVersion }), refused);
  assert.equal(writes.mock.callCount(), 1, "only the original first save called the writer");
  assert.deepEqual(await db.getSettings(SITE), guarded);
  const latest = await version();
  assert.notEqual(latest, before);
  assert.deepEqual(await invoke("saveSettings", { ...guarded, writeBack: "none", settingsVersion: latest }),
    { ok: true, value: { message: "Settings saved." } });
  assert.deepEqual(await db.getSettings(SITE), { ...guarded, writeBack: "none" });
});

test("configuration and look-back share the setup/reset lease", async (context) => {
  const { service, db, issueId } = await fixture();
  await db.acquireLease(SITE, "sample", "setup", 300);
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const rejected = async (operation: Promise<unknown>) => {
    let settled = false;
    let error: unknown;
    const running = operation.then(
      () => {
        settled = true;
      },
      (cause: unknown) => {
        settled = true;
        error = cause;
      },
    );
    for (let i = 0; i < 80 && !settled; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!settled) context.mock.timers.tick(250);
    }
    if (!settled) context.mock.timers.reset();
    assert.equal(settled, true, "the busy wait must end");
    await running;
    context.mock.timers.reset();
    assert.match(String((error as Error).message), /running/);
  };
  await rejected(service.configure(SITE, SETTINGS, "jira", settingsVersion(SETTINGS)));
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  await rejected(service.run(SITE, issueId));
  assert.deepEqual(await db.getSettings(SITE), SETTINGS);
});

test("Create cannot restart a partially reset lab until Reset completes", async () => {
  const { service, fake } = await fixture();
  await service.resetSample(SITE);
  await assert.rejects(service.createSample(SITE), /Finish.*reset/);
  assert.equal(fake.creates, 16);
  let done = false;
  for (let i = 0; i < 20 && !done; i++)
    done = (await service.resetSample(SITE)).done;
  assert.equal(done, true);
  await service.createSample(SITE);
  assert.equal(fake.creates, 17);
});

test("admin permission is checked from Jira, and reset deletes only mapped sample items", async () => {
  const { service, fake, db } = await fixture();
  const jira = new Jira(fake.transport);
  fake.admin = false;
  await assert.rejects(jira.requireAdmin(), /administrator permission/);
  fake.admin = true;
  await jira.requireAdmin();
  const copied = structuredClone(fake.issues.values().next().value!);
  copied.id = "99998";
  fake.issues.set(copied.id, copied);
  let done = false;
  for (let i = 0; i < 20 && !done; i++)
    done = (await service.resetSample(SITE)).done;
  assert.equal(done, true);
  assert.equal(fake.issues.size, 1);
  assert.equal(fake.issues.has(copied.id), true);
  assert.equal((await db.listMeasurements(SITE)).length, 0);
  assert.deepEqual(await db.getSettings(SITE), SETTINGS);
});

test("reset refuses an item whose ownership marker was changed", async () => {
  const { service, fake, db } = await fixture();
  const records = await db.listRecords(SITE);
  fake.issues.get(records.at(-1)!.issueId!)!.fields.labels = [];
  await assert.rejects(service.resetSample(SITE), /no longer identifies/);
  assert.equal(fake.issues.size, 16);
});

test("reset retains an unknown create intent until setup recovers its issue id", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  fake.ambiguousCreate = true;
  await assert.rejects(service.createSample(SITE), /response interrupted/);
  fake.hiddenSearch = true;
  await assert.rejects(service.resetSample(SITE), /unknown outcome/);
  assert.equal((await db.listRecords(SITE)).length, 1);
  assert.equal(fake.issues.size, 1);
  fake.hiddenSearch = false;
  await service.createSample(SITE);
  await service.resetSample(SITE);
  assert.equal(fake.issues.size, 0);
});

test("reset resumes after a successful delete with a lost acknowledgement", async () => {
  const { service, fake, db } = await fixture();
  fake.ambiguousDelete = true;
  await assert.rejects(
    service.resetSample(SITE),
    /delete acknowledgement interrupted/,
  );
  assert.equal(fake.issues.size, 15);
  assert.equal((await db.listRecords(SITE)).length, 16);
  await service.resetSample(SITE);
  assert.equal((await db.listRecords(SITE)).length, 15);
});

test("R8-D follow-up: sample reset deletes the stored evidence and confirmers of the work items it deletes", async () => {
  const { service, fake, db, issueId } = await fixture();
  const hash = "c".repeat(64);
  const input = (receipt: string) => ({
    hash,
    receipt,
    headline: "Remote",
    evidence: `Space Instructions satisfied\nlook-back ${hash}`,
  });
  const lot = (await db.listRecords(SITE)).find(
    (entry) => entry.record.kind === "lot",
  )!.issueId!;
  for (const target of [issueId, lot]) {
    await db.saveEvidenceInput(SITE, target, input("d".repeat(64)));
    await db.saveEvidenceConfirmers(SITE, target, hash, ["fictional-alice"]);
  }
  const kept = [
    [SITE, "99997"],
    ["other-site", issueId],
  ];
  for (const [site, target] of kept) {
    await db.saveEvidenceInput(site, target, input("e".repeat(64)));
    await db.saveEvidenceConfirmers(site, target, hash, ["fictional-bob"]);
  }
  let done = false;
  for (let i = 0; i < 20 && !done; i++)
    done = (await service.resetSample(SITE)).done;
  assert.equal(done, true);
  assert.equal(fake.issues.size, 0);
  for (const target of [issueId, lot]) {
    assert.deepEqual(await db.listEvidenceInputs(SITE, target), []);
    assert.deepEqual(await db.listEvidenceConfirmers(SITE, target), []);
  }
  for (const [site, target] of kept) {
    assert.deepEqual(await db.listEvidenceInputs(site, target), [
      input("e".repeat(64)),
    ]);
    assert.deepEqual(await db.listEvidenceConfirmers(site, target), [
      { hash, accountId: "fictional-bob" },
    ]);
  }
});

test("R8-D follow-up: an interrupted evidence delete keeps the record so the next reset removes the evidence", async () => {
  const { service, fake, db } = await fixture();
  const last = (await db.listRecords(SITE)).at(-1)!;
  const hash = "c".repeat(64);
  await db.saveEvidenceConfirmers(SITE, last.issueId!, hash, [
    "fictional-alice",
  ]);
  const remove = db.deleteEvidence.bind(db);
  db.deleteEvidence = async () => {
    throw new Error("SQL request interrupted");
  };
  await assert.rejects(service.resetSample(SITE), /request interrupted/);
  db.deleteEvidence = remove;
  assert.equal(fake.issues.has(last.issueId!), false);
  assert.equal((await db.listRecords(SITE)).length, 16);
  await service.resetSample(SITE);
  assert.equal((await db.listRecords(SITE)).length, 15);
  assert.deepEqual(await db.listEvidenceConfirmers(SITE, last.issueId!), []);
});

test("R8-D follow-up: the panel bounds stored remote evidence, marks each shortened input and keeps computed evidence whole", async () => {
  const { service, db, issueId } = await fixture();
  const report = (await service.run(SITE, issueId))!;
  const computed = (await service.panel(SITE, issueId)).evidence[0].computed!;
  const hash = report.hash;
  const receipt = (n: number) => String(n).repeat(64);
  const small = {
    hash,
    receipt: receipt(1),
    headline: "Small",
    evidence: `Space Instructions satisfied\nlook-back ${hash}`,
  };
  const large = [
    { headline: "Escapes", evidence: '\u0001"\\'.repeat(90_000) },
    { headline: "Emoji", evidence: "a😀".repeat(90_000) },
    { headline: "H".repeat(300_000), evidence: "tail" },
  ].map((input, i) => ({ hash, receipt: receipt(i + 2), ...input }));
  for (const input of [small, ...large])
    await db.saveEvidenceInput(SITE, issueId, input);
  const panel = await service.panel(SITE, issueId);
  const bytes = (text: string) =>
    Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
  const entry = panel.evidence.find((value) => value.hash === hash)!;
  assert.equal(entry.computed, computed);
  assert.ok(
    panel.evidence.reduce(
      (total, value) =>
        total +
        bytes(value.computed ?? "") +
        value.inputs.reduce(
          (sum, input) => sum + bytes(input.headline) + bytes(input.evidence),
          0,
        ),
      0,
    ) <= 262_144,
  );
  const shown = new Map(
    entry.inputs.map((input) => [input.headline.slice(0, 5), input]),
  );
  assert.deepEqual(shown.get("Small"), {
    headline: small.headline,
    evidence: small.evidence,
  });
  for (const full of large) {
    const input = shown.get(full.headline.slice(0, 5))!;
    assert.deepEqual(
      input.shortened,
      {
        receipt: full.receipt,
        characters: [...full.evidence].length,
        ...(full.headline.length > 100
          ? { headlineCharacters: full.headline.length }
          : {}),
      },
      full.headline.slice(0, 5),
    );
    assert.ok(full.headline.startsWith(input.headline));
    assert.ok(full.evidence.startsWith(input.evidence));
    assert.doesNotMatch(input.headline + input.evidence, /[\uD800-\uDBFF]$/);
  }
  assert.ok(shown.get("Escap")!.evidence.length > 20_000);
  assert.ok(shown.get("Emoji")!.evidence.length > 20_000);
  assert.equal(shown.get("Emoji")!.shortened!.characters, 180_000);
  assert.equal(shown.get("HHHHH")!.evidence, "");
  assert.deepEqual(await db.listEvidenceInputs(SITE, issueId), [
    small,
    ...large,
  ]);
  for (const full of large)
    assert.deepEqual(
      await service.storedInput(SITE, issueId, hash, full.receipt),
      { headline: full.headline, evidence: full.evidence },
    );
  await assert.rejects(
    service.storedInput(SITE, "99997", hash, large[0].receipt),
    /no longer available/,
  );
  await assert.rejects(
    service.storedInput("other-site", issueId, hash, large[0].receipt),
    /no longer available/,
  );
});

test("R8-D review fix: older runs' computed evidence shares the panel budget and loads in full on request", async () => {
  const { service, db, issueId } = await fixture();
  const report = (await service.run(SITE, issueId))!;
  const current = (await service.panel(SITE, issueId)).evidence[0].computed!;
  const older = Array.from({ length: 200 }, (_, i) =>
    i.toString(16).padStart(64, "0"),
  );
  for (const hash of older)
    await db.saveRun(SITE, issueId, { ...report, hash });
  await db.saveEvidenceInput(SITE, issueId, {
    hash: report.hash,
    receipt: "1".repeat(64),
    headline: "Remote",
    evidence: "r".repeat(100_000),
  });
  const panel = await service.panel(SITE, issueId);
  const bytes = (text: string) =>
    Buffer.byteLength(JSON.stringify(text), "utf8") - 2;
  assert.ok(
    older.length * bytes(current) > 262_144,
    "computed evidence alone exceeds the budget",
  );
  assert.ok(
    panel.evidence.reduce(
      (total, value) =>
        total +
        bytes(value.computed ?? "") +
        value.inputs.reduce(
          (sum, input) => sum + bytes(input.headline) + bytes(input.evidence),
          0,
        ),
      0,
    ) <= 262_144,
  );
  const entry = panel.evidence.find((value) => value.hash === report.hash)!;
  assert.equal(entry.computed, current);
  assert.ok(entry.inputs[0].evidence.length > 0);
  const old = panel.evidence.filter((value) => value.hash !== report.hash);
  assert.equal(old.length, older.length);
  for (const value of old) {
    const full = await service.storedComputed(SITE, issueId, value.hash);
    assert.ok(full.startsWith(value.computed!));
    assert.deepEqual(value.computedShortened, {
      characters: [...full].length,
    });
  }
  await assert.rejects(
    service.storedComputed(SITE, "99997", older[0]),
    /no longer available/,
  );
});

test("property-only changes are picked up by scheduled reconciliation", async () => {
  const { service, fake, issueId } = await fixture();
  await service.reconcile(SITE);
  assert.equal(fake.comments.get(issueId)?.length, 1);
});

test("event parsing accepts only a structured numeric issue id", () => {
  assert.equal(eventIssueId({ issue: { id: "12345" } }), "12345");
  for (const value of [
    undefined,
    {},
    { issue: { id: "../issue" } },
    { issue: { id: 12345 } },
    { issue: null },
  ])
    assert.equal(eventIssueId(value), undefined);
});

for (const policy of ["step", "linear", "bounded"] as Model[]) {
  test(`the native Calibration produces the same ${policy} hash and verdicts as the engine`, () => {
    const lab = sampleLab();
    const failure = { ...SAMPLE_FAILURE, dateSource: "Jira calibration property" };
    const calibration = {
      id: "failure",
      ...failure,
      link: "relative" as const,
      result: "fail" as const,
      adjusted: false,
    };
    const forge = reportForCalibration(lab, calibration, policy);
    const expected = lookBack(lab, failure, policy);
    assert.equal(forge.hash, expected.hash);
    assert.deepEqual(forge.results, expected.results);
  });
}

test("all seeded records carry the sample label only at the Jira boundary", () => {
  assert.equal(SAMPLE_LABEL, "asfound-sample-v1");
  assert.equal(sampleRecords().length, 16);
});

test("reset recovers when a calibration delete succeeded but its acknowledgement was lost", async () => {
  const { fake, db, service } = await fixture();
  while ((await db.listRecords(SITE)).at(-1)?.record.kind !== "calibration")
    await service.resetSample(SITE);
  fake.ambiguousDelete = true;
  await assert.rejects(
    service.resetSample(SITE),
    /delete acknowledgement interrupted/,
  );
  const count = (await db.listRecords(SITE)).length;
  await service.resetSample(SITE);
  assert.equal((await db.listRecords(SITE)).length, count - 1);
});

test("panel reads current Jira data and all three engine reports without writing evidence", async () => {
  const { fake, db, service, issueId } = await fixture();
  const property = fake.issues.get(issueId)!.properties!.asfound as Extract<
    LabRecord,
    { kind: "calibration" }
  >;
  property.data.asFound = 40;
  const before = fake.requests.length;
  const panel = await service.panel(SITE, issueId);
  assert.equal(panel.report?.failure.asFound, 40);
  assert.equal(panel.report?.hash, panel.reports?.step.hash);
  for (const policy of ["step", "linear", "bounded"] as Model[]) {
    const calibration = panel.lab.calibrations.find(
      (row) => row.id === SAMPLE_FAILURE_ID,
    )!;
    assert.deepEqual(
      panel.reports?.[policy],
      reportForCalibration(panel.lab, calibration, policy),
    );
  }
  assert.equal(panel.failures[0].issueId, issueId);
  assert.equal(panel.lots.length, 4);
  assert.match(panel.revision, /^[a-f0-9]{64}$/);
  assert.equal(
    fake.requests.slice(before).filter((request) => request.method !== "GET")
      .length,
    0,
  );
  assert.equal(db.runs.size, 0);
});

test("panel returns no report for an unrelated or passing item but honours workflow Failed", async () => {
  const { fake, db, service } = await fixture();
  const records = await db.listRecords(SITE);
  const passing = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.result === "pass",
  )!;
  assert.equal((await service.panel(SITE, "99999")).report, null);
  assert.equal((await service.panel(SITE, passing.issueId!)).report, null);
  fake.issues.get(passing.issueId!)!.fields.status.name = "Failed";
  assert.equal(
    (await service.panel(SITE, passing.issueId!)).report?.failure.instrumentId,
    (passing.record as Extract<LabRecord, { kind: "calibration" }>).data
      .instrumentId,
  );
});

test("record edits update Jira and SQL and reject stale editors before side effects", async () => {
  const { db, fake, service, issueId } = await fixture();
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
    )!.record,
  );
  assert.equal(record.kind, "calibration");
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.asFound = 40;
  const after = await service.saveRecord(SITE, snapshot.revision, record);
  assert.notEqual(after.revision, snapshot.revision);
  assert.deepEqual(
    (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
    )!.record,
    record,
  );
  assert.deepEqual(fake.issues.get(issueId)!.properties!.asfound, record);
  const requests = fake.requests.length;
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, record),
    /changed.*reload/i,
  );
  assert.equal(
    fake.requests.slice(requests).filter((request) => request.method !== "GET")
      .length,
    0,
  );
});

for (const mode of ["jira", "forge-storage"] as const)
  test(`legacy guard-band recovery preserves source data and repairs matching measurements in ${mode}`, async () => {
    const { db, fake, service, issueId } = await fixture(mode);
    const original = await service.snapshot(SITE);
    const mapped = original.records.find((entry) => entry.record.kind === "lot")!;
    const record = structuredClone(mapped.record);
    if (record.kind !== "lot") throw new Error("fixture lot missing");
    const specification = record.data.specifications[0];
    Object.assign(specification, {
      lower: 0.1,
      upper: 0.4,
      decisionRule: { kind: "guarded", guardBand: 0.15000000000000002 },
    });
    await db.putRecord(SITE, record, mapped.issueId, mapped.issueKey, true);
    fake.issues.get(mapped.issueId!)!.properties = { asfound: record };
    const secondMapped = original.records.find((entry) => entry.record.kind === "lot" && entry.record.data.id !== record.data.id)!;
    const secondRecord = structuredClone(secondMapped.record);
    if (secondRecord.kind !== "lot") throw new Error("second fixture lot missing");
    Object.assign(secondRecord.data.specifications[0], specification);
    await db.putRecord(SITE, secondRecord, secondMapped.issueId, secondMapped.issueKey, true);
    fake.issues.get(secondMapped.issueId!)!.properties = { asfound: secondRecord };
    const rows = (await db.listMeasurements(SITE)).map((row) =>
      [record.data.id, secondRecord.data.id].includes(row.lot) && row.instrumentId === specification.instrumentId
        ? { ...row, lower: specification.lower, upper: specification.upper, decisionRule: specification.decisionRule }
        : row,
    );
    await db.putMeasurements(SITE, rows.map((row) => ({ lotIssueId: mapped.issueId!, row })));
    const snapshot = await service.snapshot(SITE);
    assert.deepEqual(Reflect.get(snapshot, "guardBandRepairs"), [record.data.id, secondRecord.data.id].sort().map((lotId) => ({ lotId, instrumentId: specification.instrumentId })));
    assert.equal(snapshot.lab.measurements.find((row) => row.lot === record.data.id && row.instrumentId === specification.instrumentId)!.decisionRule.kind, "guarded");
    assert.match(JSON.stringify(labView(snapshot).lookBacks), /guard band.*Record edit/i);
    await assert.rejects(service.panel(SITE, issueId), /guard band/i);
    await assert.rejects(service.run(SITE, issueId), /guard band/i);
    const requests = fake.requests.length;
    const invalidRepair = structuredClone(record);
    invalidRepair.data.specifications[0].decisionRule = { kind: "guarded", guardBand: 0.2 };
    await assert.rejects(service.saveRecord(SITE, snapshot.revision, invalidRepair), /guard band|decision rule/i);
    assert.equal(fake.requests.slice(requests).filter((request) => request.method !== "GET").length, 0);
    const repaired = structuredClone(record);
    repaired.data.specifications[0].decisionRule = { kind: "guarded", guardBand: 0.15 };
    const putMeasurements = db.putMeasurements.bind(db);
    db.putMeasurements = async () => { throw new Error("repair measurement write interrupted"); };
    await assert.rejects(service.saveRecord(SITE, snapshot.revision, repaired), /write interrupted/);
    db.putMeasurements = putMeasurements;
    const interrupted = await service.snapshot(SITE);
    assert.deepEqual(Reflect.get(interrupted, "guardBandRepairs"), Reflect.get(snapshot, "guardBandRepairs"));
    await assert.rejects(service.panel(SITE, issueId), /guard band/i);
    const saved = await service.saveRecord(SITE, interrupted.revision, repaired);
    assert.deepEqual(Reflect.get(saved, "guardBandRepairs"), [{ lotId: secondRecord.data.id, instrumentId: specification.instrumentId }]);
    await assert.rejects(service.panel(SITE, issueId), /guard band/i);
    assert.equal(saved.lab.measurements.length, rows.length);
    for (const row of saved.lab.measurements) {
      const previous = rows.find((entry) => entry.id === row.id)!;
      assert.deepEqual(row, row.lot === record.data.id && row.instrumentId === specification.instrumentId
        ? { ...previous, decisionRule: { kind: "guarded", guardBand: 0.15 } }
        : previous);
    }
    const secondRepair = structuredClone(secondRecord);
    secondRepair.data.specifications[0].decisionRule = { kind: "guarded", guardBand: 0.15 };
    const complete = await service.saveRecord(SITE, saved.revision, secondRepair);
    assert.equal(Reflect.get(complete, "guardBandRepairs"), undefined);
    assert.ok((await service.panel(SITE, issueId)).report);
  });

test("partial guard-band repair rechecks the revision after record-cache persistence", async () => {
  const { db, fake, service } = await fixture("jira");
  const original = await service.snapshot(SITE);
  const lots = original.records.filter((entry) => entry.record.kind === "lot").slice(0, 2);
  for (const mapped of lots) {
    const record = structuredClone(mapped.record);
    assert(record.kind === "lot");
    Object.assign(record.data.specifications[0], {
      lower: 0.1,
      upper: 0.4,
      decisionRule: { kind: "guarded", guardBand: 0.15000000000000002 },
    });
    await db.putRecord(SITE, record, mapped.issueId, mapped.issueKey, true);
    fake.issues.get(mapped.issueId!)!.properties!.asfound = record;
  }
  const rows = (await db.listMeasurements(SITE)).map((row) => {
    const mapped = lots.find((entry) => entry.record.data.id === row.lot);
    if (!mapped || mapped.record.kind !== "lot" || row.instrumentId !== mapped.record.data.specifications[0].instrumentId) return row;
    return {
      ...row,
      lower: 0.1,
      upper: 0.4,
      decisionRule: { kind: "guarded" as const, guardBand: 0.15000000000000002 },
    };
  });
  await db.putMeasurements(SITE, rows.map((row) => ({
    lotIssueId: original.records.find((entry) => entry.record.kind === "lot" && entry.record.data.id === row.lot)!.issueId!,
    row,
  })));
  const snapshot = await service.snapshot(SITE);
  assert.equal(snapshot.guardBandRepairs?.length, 2);
  const repair = structuredClone(snapshot.records.find((entry) => entry.record.data.id === lots[0].record.data.id)!.record);
  assert(repair.kind === "lot");
  repair.data.specifications[0].decisionRule = { kind: "guarded", guardBand: 0.15 };
  const instrument = original.records.find(({ record }) => record.kind === "instrument" && record.data.id === "REF-100G")!;
  const putRecord = db.putRecord.bind(db);
  let changed = false;
  db.putRecord = async (...parameters) => {
    await putRecord(...parameters);
    if (changed) return;
    changed = true;
    const record = fake.issues.get(instrument.issueId!)!.properties!.asfound as LabRecord;
    assert(record.kind === "instrument");
    record.data.resolution = 0.001;
  };
  await assert.rejects(service.saveRecord(SITE, snapshot.revision, repair), /lab changed.*reload/i);
  assert.equal(changed, true);
  const after = await service.snapshot(SITE);
  assert.equal(after.guardBandRepairs?.length, 1);
});

test("record edit validates shape, fixed identities and traceability before writes", async () => {
  const { service, fake } = await fixture();
  const before = fake.requests.length;
  const snapshot = await service.snapshot(SITE);
  const record = snapshot.records.find(
    (entry) =>
      entry.record.kind === "calibration" && entry.record.data.standardId,
  )!.record;
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  for (const change of [
    { id: "unknown" },
    { standardId: "unknown" },
    { asFoundU: -1 },
    { at: "tomorrow" },
    { point: 0 },
  ]) {
    await assert.rejects(
      service.saveRecord(SITE, snapshot.revision, {
        ...record,
        data: { ...record.data, ...change },
      }),
    );
  }
  const lot = snapshot.records.find(
    (entry) => entry.record.kind === "lot",
  )!.record;
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, lot),
    /instrument.*calibration/i,
  );
  assert(fake.requests.slice(before).every(({ method }) => method === "GET"));
});

test("measurement edits and CSV batches retain release evidence, lot ownership and engine arithmetic", async () => {
  const { service, db, issueId } = await fixture();
  const before = await service.snapshot(SITE);
  const row = before.lab.measurements[0];
  const changed = { ...row, value: row.value + 10 };
  const imported = { ...row, id: "CSV-NEW", value: row.value - 1 };
  const after = await service.saveMeasurements(SITE, before.revision, [
    changed,
    imported,
  ]);
  assert("revision" in after);
  assert.equal(
    after.lab.measurements.length,
    before.lab.measurements.length + 1,
  );
  assert.equal(
    after.lab.measurements.find((entry) => entry.id === row.id)!.value,
    changed.value,
  );
  assert.equal(
    (await db.listMeasurements(SITE)).find(
      (entry) => entry.id === "CSV-NEW",
    )!.value,
    imported.value,
  );
  const panel = await service.panel(SITE, issueId);
  const calibration = panel.lab.calibrations.find(
    (entry) => entry.id === SAMPLE_FAILURE_ID,
  )!;
  assert.deepEqual(
    panel.report,
    reportForCalibration(panel.lab, calibration, "step"),
  );
});

test("one invalid CSV row rejects the entire batch before any persistent mutation", async () => {
  const { service, fake } = await fixture();
  const before = await service.snapshot(SITE);
  const row = before.lab.measurements[0];
  for (const changes of [
    { U: row.U + 1 },
    { upper: row.upper + 1 },
    { instrumentId: "unknown" },
    { decisionRule: { kind: "simple" } },
  ]) {
    const requests = fake.requests.length;
    await assert.rejects(
      service.saveMeasurements(SITE, before.revision, [
        { ...row, value: row.value + 1 },
        { ...row, ...changes, id: "CSV-INVALID" },
      ]),
    );
    assert.equal(
      fake.requests
        .slice(requests)
        .filter((request) => request.method !== "GET").length,
      0,
    );
    assert.equal((await service.snapshot(SITE)).revision, before.revision);
  }
  await assert.rejects(
    service.saveMeasurements(SITE, before.revision, [row, row]),
    /Duplicate/,
  );
  await assert.rejects(
    service.saveMeasurements(SITE, before.revision, []),
    /at least one/i,
  );
});

test("fallback retains instrument edits in SQL and mirrors instrument and failed calibration properties", async () => {
  const { service, db, fake, issueId } = await fixture("forge-storage");
  let snapshot = await service.snapshot(SITE);
  const entry = snapshot.records.find(
    (item) => item.record.kind === "instrument",
  )!;
  assert.ok(entry.issueId);
  assert.ok(
    fake.issues.get(entry.issueId)!.fields.labels.includes(SAMPLE_LABEL),
  );
  const record = structuredClone(entry.record);
  if (record.kind !== "instrument")
    throw new Error("fixture instrument missing");
  record.data.resolution = 0.5;
  snapshot = await service.saveRecord(SITE, snapshot.revision, record);
  assert.deepEqual(
    (await db.listRecords(SITE)).find(
      (item) => item.record.data.id === record.data.id,
    )!.record,
    record,
  );
  assert.deepEqual(fake.issues.get(entry.issueId)!.properties!.asfound, record);
  const failed = structuredClone(
    snapshot.records.find((item) => item.record.data.id === SAMPLE_FAILURE_ID)!
      .record,
  );
  if (failed.kind !== "calibration")
    throw new Error("fixture calibration missing");
  failed.data.asFound = 40;
  await service.saveRecord(SITE, snapshot.revision, failed);
  assert.deepEqual(fake.issues.get(issueId)!.properties!.asfound, failed);
  assert.deepEqual(
    (await service.snapshot(SITE)).records.find(
      (item) => item.record.data.id === record.data.id,
    )!.record,
    record,
  );
});

test("editor writes share the setup/reset/look-back lease", async (context) => {
  const { db, service } = await fixture();
  const snapshot = await service.snapshot(SITE);
  await db.acquireLease(SITE, "sample", "other-operation", 300);
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const errors = Array<unknown>(2);
  let settled = 0;
  const saveRecord = service
    .saveRecord(SITE, snapshot.revision, snapshot.records[0].record)
    .catch((error: unknown) => {
      errors[0] = error;
      settled++;
    });
  const saveMeasurements = service
    .saveMeasurements(SITE, snapshot.revision, [snapshot.lab.measurements[0]])
    .catch((error: unknown) => {
      errors[1] = error;
      settled++;
    });
  for (let i = 0; i < 80 && settled < 2; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (settled < 2) context.mock.timers.tick(250);
  }
  if (settled < 2) context.mock.timers.reset();
  assert.equal(settled, 2, "the busy wait must end");
  await Promise.all([saveRecord, saveMeasurements]);
  context.mock.timers.reset();
  assert.match(String((errors[0] as Error).message), /running/);
  assert.match(String((errors[1] as Error).message), /running/);
});

test("a user look-back waits for a background holder that finishes within the wait window", async () => {
  const { db, service, issueId } = await fixture();
  assert.equal(
    await db.acquireLease(SITE, "sample", "background-trigger", WRITE_LEASE_SECONDS),
    true,
  );
  setTimeout(() => {
    void db.releaseLease(SITE, "sample", "background-trigger");
  }, 100);
  const report = await service.run(SITE, issueId);
  assert.ok(report);
  assert.equal(db.leases.has(`${SITE}:sample`), false);
});

test("the look-back releases the write lease after an error inside the leased work", async () => {
  const { db, fake, issueId } = await fixture();
  const failing = new LabService(
    db,
    new Jira(async (path, options) => {
      if (
        options.method === "GET" &&
        path.startsWith(`/rest/api/3/issue/${issueId}/comment`)
      )
        return { status: 503, ok: false, text: async () => "" };
      return fake.transport(path, options);
    }),
  );
  await assert.rejects(
    failing.run(SITE, issueId),
    (error: unknown) => error instanceof JiraError && error.status === 503,
  );
  assert.equal(db.leases.has(`${SITE}:sample`), false);
});

test("issueUpdated takes no lease for a self-write or an update the look-back ignores", async () => {
  const { db, service, issueId } = await fixture();
  let leases = 0;
  const acquire = db.acquireLease.bind(db);
  db.acquireLease = async (...args) => {
    leases++;
    return acquire(...args);
  };
  const issueUpdated = createIssueUpdated({
    appContext: () => ({}),
    releaseIntake: { getSettings: (site) => db.getSettings(site) },
    prepareStorage: async () => {},
    service,
    containment: {
      queueReleaseGuard: async () => false,
      revertRelease: async () => {},
    },
    labPath: (key) => `/lab/${key}`,
    pause: async () => {},
  });
  const envelope = {
    issue: { id: issueId, fields: { project: { id: SETTINGS.projectId } } },
  };
  await issueUpdated(
    {
      ...envelope,
      selfGenerated: true,
      changelog: {
        id: "1",
        items: [
          {
            field: "status",
            fieldId: "status",
            from: "1",
            fromString: "To Do",
            to: "2",
            toString: "Failed",
          },
        ],
      },
    },
    { cloudId: SITE },
  );
  await issueUpdated(
    {
      ...envelope,
      changelog: {
        id: "2",
        items: [
          {
            field: "labels",
            fieldId: "labels",
            from: null,
            fromString: "",
            to: null,
            toString: "asfound-held",
          },
        ],
      },
    },
    { cloudId: SITE },
  );
  await issueUpdated(envelope, { cloudId: SITE });
  const lot = (await db.listRecords(SITE)).find(
    (entry) => entry.record.kind === "lot" && entry.issueId,
  )!;
  await issueUpdated(
    {
      issue: { id: lot.issueId!, fields: { project: { id: SETTINGS.projectId } } },
      changelog: {
        id: "4",
        items: [
          {
            field: "status",
            fieldId: "status",
            from: "1",
            fromString: "To Do",
            to: "2",
            toString: "Failed",
          },
        ],
      },
    },
    { cloudId: SITE },
  );
  assert.equal(leases, 0);
});

test("a background look-back gives up quietly without waiting while a user action holds the lease", async (context) => {
  const { db, service, issueId } = await fixture();
  assert.equal(
    await db.acquireLease(SITE, "sample", "user-action", WRITE_LEASE_SECONDS),
    true,
  );
  let leases = 0;
  const acquire = db.acquireLease.bind(db);
  db.acquireLease = async (...args) => {
    leases++;
    return acquire(...args);
  };
  const issueUpdated = createIssueUpdated({
    appContext: () => ({}),
    releaseIntake: { getSettings: (site) => db.getSettings(site) },
    prepareStorage: async () => {},
    service,
    containment: {
      queueReleaseGuard: async () => false,
      revertRelease: async () => {},
    },
    labPath: (key) => `/lab/${key}`,
    pause: async () => {},
  });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const immediate = async <T>(operation: Promise<T>, label: string): Promise<T> => {
    let done = false;
    let error: unknown;
    let value: T | undefined;
    const running = operation.then(
      (result) => {
        done = true;
        value = result;
      },
      (cause: unknown) => {
        done = true;
        error = cause;
      },
    );
    for (let i = 0; i < 40 && !done; i++)
      await new Promise<void>((resolve) => setImmediate(resolve));
    if (!done) context.mock.timers.reset();
    assert.equal(done, true, `${label} must settle without waiting`);
    await running;
    if (error !== undefined) throw error;
    return value as T;
  };
  const event = {
    issue: { id: issueId, fields: { project: { id: SETTINGS.projectId } } },
    changelog: {
      id: "3",
      items: [
        {
          field: "status",
          fieldId: "status",
          from: "1",
          fromString: "To Do",
          to: "2",
          toString: "Failed",
        },
      ],
    },
  };
  let before = leases;
  await immediate(issueUpdated(event, { cloudId: SITE }), "issueUpdated");
  assert.equal(leases - before, 1);
  before = leases;
  assert.equal(
    await immediate(service.run(SITE, issueId, undefined, true), "background run"),
    undefined,
  );
  assert.equal(leases - before, 1);
  const calibrations = (await db.listRecords(SITE)).filter(
    (entry) =>
      entry.record.kind === "calibration" && entry.issueId && entry.ready,
  );
  assert.ok(calibrations.length > 0);
  before = leases;
  await immediate(service.reconcile(SITE), "reconcile");
  assert.equal(leases - before, calibrations.length);
  assert.equal(db.leases.get(`${SITE}:sample`)?.owner, "user-action");
  context.mock.timers.reset();
  await db.releaseLease(SITE, "sample", "user-action");
  assert.equal(db.leases.has(`${SITE}:sample`), false);
});

test("a user look-back returns the busy message even in a world with no wait window", { timeout: 20_000 }, async () => {
  const { db, fake } = await fixture();
  const jira = new Jira(fake.transport);
  const service = new LabService(db, jira, SAMPLES["mass-v2"], undefined, 0);
  const admin = createAdminResolver({
    db,
    jira,
    user: jira,
    service,
    appContext: () => ({}),
    recordsMode: "jira",
    selectable: SELECTABLE_SAMPLES,
    prepareStorage: async () => {},
    installGate: async () => assert.fail("Unused."),
    preflightWorkflow: async () => assert.fail("Unused."),
    selfTest: async () => assert.fail("Unused."),
  });
  assert.equal(
    await db.acquireLease(SITE, "sample", "background-trigger", WRITE_LEASE_SECONDS),
    true,
  );
  const reply = await admin(
    { call: { functionKey: "runLookBack", payload: {} }, context: { cloudId: SITE } },
    { principal: { accountId: "fictional-admin" } },
  ) as { ok: boolean; error?: string };
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "Lab setup or another look-back is running; retry shortly.");
  await db.releaseLease(SITE, "sample", "background-trigger");
});

test("a user look-back caps its lease wait at 10 s into the invocation", async (context) => {
  const { db, fake, service } = await fixture();
  const jira = new Jira(fake.transport);
  const admin = createAdminResolver({
    db,
    jira,
    user: jira,
    service,
    appContext: () => ({}),
    recordsMode: "jira",
    selectable: SELECTABLE_SAMPLES,
    prepareStorage: async () => {},
    installGate: async () => assert.fail("Unused."),
    preflightWorkflow: async () => assert.fail("Unused."),
    selfTest: async () => assert.fail("Unused."),
  });
  assert.equal(
    await db.acquireLease(SITE, "sample", "background-trigger", WRITE_LEASE_SECONDS),
    true,
  );
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const started = Date.now();
  const requireAdmin = jira.requireAdmin.bind(jira);
  jira.requireAdmin = async () => {
    await requireAdmin();
    context.mock.timers.tick(7_000);
  };
  let settled = false;
  let error: string | undefined;
  void admin(
    { call: { functionKey: "runLookBack", payload: {} }, context: { cloudId: SITE } },
    { principal: { accountId: "fictional-admin" } },
  ).then((reply) => {
    const value = reply as { ok: boolean; error?: string };
    settled = true;
    error = value.ok ? undefined : value.error;
  });
  for (let i = 0; i < 80 && !settled; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!settled) context.mock.timers.tick(250);
  }
  if (!settled) context.mock.timers.reset();
  assert.equal(settled, true, "the busy wait must end");
  const elapsed = Date.now() - started;
  context.mock.timers.reset();
  assert.match(
    String(error ?? "ok"),
    /Lab setup or another look-back is running; retry shortly\./,
  );
  assert.ok(elapsed <= 10_000, `acquired at ${elapsed} ms`);
  await db.releaseLease(SITE, "sample", "background-trigger");
});

test("reconcile stops starting new calibrations after its 12 s time budget", async (context) => {
  const { db, service } = await fixture();
  const calibrations = (await db.listRecords(SITE)).filter(
    (entry) => entry.record.kind === "calibration" && entry.issueId,
  );
  assert.ok(calibrations.length > 1);
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const runs: string[] = [];
  service.run = async (_site: string, issueId: string) => {
    runs.push(issueId);
    context.mock.timers.tick(12_001);
    return undefined;
  };
  await service.reconcile(SITE);
  context.mock.timers.reset();
  assert.deepEqual(runs, [calibrations[0].issueId]);
});

test("scheduled reconcile counts storage preparation and pending release guards against its 12 s budget", async (context) => {
  const { db } = await fixture();
  const records = await db.listRecords(SITE);
  const calibrations = records.filter(
    (entry) => entry.record.kind === "calibration" && entry.issueId,
  );
  assert.ok(calibrations.length > 0);
  const runtime = {
    aaid: "scheduled-reconcile",
    appContext: {
      appId: "fictional-app",
      environmentId: "fictional-environment",
      installationId: "fictional-installation",
      invocationId: "scheduled-reconcile",
      installation: { contexts: [{ cloudId: SITE }] },
    },
    lambdaContext: {},
  };
  const previous = Object.getOwnPropertyDescriptor(
    globalThis,
    "__forge_runtime__",
  );
  Object.defineProperty(globalThis, "__forge_runtime__", {
    configurable: true,
    value: runtime,
  });
  context.after(() => {
    if (previous)
      Object.defineProperty(globalThis, "__forge_runtime__", previous);
    else Reflect.deleteProperty(globalThis, "__forge_runtime__");
  });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  context.mock.method(Database.prototype, "ensureSchema", async (feature?: string) => {
    if (feature === undefined) context.mock.timers.tick(5_000);
  });
  context.mock.method(ContainmentService.prototype, "reconcileReleases", async () => {
    context.mock.timers.tick(7_001);
  });
  context.mock.method(Database.prototype, "getReleaseSweepRecord", async () => ({
    state: { cursor: "", confirmed: {}, flagged: {} },
  }));
  context.mock.method(Database.prototype, "getSettings", async () => undefined);
  context.mock.method(Database.prototype, "reconcileProbe", async () =>
    assert.fail("The probe must not run once the budget is spent."),
  );
  context.mock.method(Database.prototype, "listRecords", async () => records);
  const runs: string[] = [];
  context.mock.method(LabService.prototype, "run", async (_site: string, issueId: string) => {
    runs.push(issueId);
    return undefined;
  });
  assert.deepEqual(await reconcile({}, { cloudId: SITE }), { statusCode: 204 });
  assert.deepEqual(runs, []);
  context.mock.timers.reset();
});

test("reconcile counts its own probe and Jira change reads against the 12 s budget", async (context) => {
  const { db, service } = await fixture();
  const probing = db as typeof db &
    Partial<Pick<Database, "reconcileProbe" | "saveReconcileStamp">>;
  let probeMs = 12_001;
  let jiraMs = 0;
  const saved: (string | null)[] = [];
  probing.reconcileProbe = async () => {
    context.mock.timers.tick(probeMs);
    return {
      fingerprint: "f",
      stamp: undefined,
      issueIds: ["1"],
      calibrationIssueIds: [],
    };
  };
  probing.saveReconcileStamp = async (_site, stamp) => {
    saved.push(stamp);
  };
  const reader = (service as unknown as { jira: Jira }).jira;
  context.mock.method(reader, "issue", async () => {
    context.mock.timers.tick(jiraMs);
    return {} as never;
  });
  const runs: string[] = [];
  context.mock.method(
    service as unknown as { runWork(site: string, issueId: string): Promise<undefined> },
    "runWork",
    async (_site: string, issueId: string) => {
      runs.push(issueId);
      return undefined;
    },
  );
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  await service.reconcile(SITE);
  assert.deepEqual(runs, [], "a slow probe leaves no budget for a calibration");
  probeMs = 0;
  jiraMs = 12_001;
  await service.reconcile(SITE);
  assert.deepEqual(runs, [], "slow Jira change reads leave no budget for a calibration");
  assert.deepEqual(saved, [], "an unfinished tick saves no stamp");
  jiraMs = 0;
  await service.reconcile(SITE);
  context.mock.timers.reset();
  assert.ok(runs.length > 0, "a fast probe leaves the budget to the calibrations");
  assert.equal(saved.length, 1, "a finished tick saves its stamp");
});

test("scheduled reconcile runs pending release guards first, then service work, then the sweep even when the guards fail", async () => {
  const order: string[] = [];
  const reconcile = createReconcile({
    appContext: () => ({}) as never,
    db: {
      ensureSchema: async () => {},
      getReleaseSweepRecord: async () => {
        order.push("sweep");
        return {
          state: { cursor: "", confirmed: {}, flagged: {} },
        };
      },
      getSettings: async () => undefined,
    } as never,
    prepareStorage: async () => {},
    containment: {
      reconcileReleases: async () => {
        order.push("guards");
        throw new Error("persistent guard failure");
      },
    },
    jira: {} as never,
    service: {
      reconcile: async () => {
        order.push("service");
      },
    },
    labPath: () => "/lab",
  });
  await assert.rejects(
    reconcile({}, { cloudId: SITE }),
    /persistent guard failure/,
  );
  assert.deepEqual(order, ["guards", "service", "sweep"]);
});

test("scheduled reconcile always runs the guards and the sweep when there is no calibration work, and a service failure does not skip the sweep", async () => {
  const order: string[] = [];
  const make = (moreWork: boolean) =>
    createReconcile({
      appContext: () => ({}) as never,
      db: {
        ensureSchema: async () => {},
        getReleaseSweepRecord: async () => {
          order.push("sweep");
          return {
            state: { cursor: "", confirmed: {}, flagged: {} },
          };
        },
        getSettings: async () => undefined,
      } as never,
      prepareStorage: async () => {},
      containment: {
        reconcileReleases: async () => {
          order.push("guards");
          return moreWork;
        },
      },
      jira: {} as never,
      service: {
        reconcile: async () => {
          order.push("service");
          throw new Error("persistent service failure");
        },
      },
      labPath: () => "/lab",
    });
  assert.deepEqual(await make(false)({}, { cloudId: SITE }), { statusCode: 204 });
  assert.deepEqual(order, ["guards", "sweep"]);
  order.length = 0;
  await assert.rejects(
    make(true)({}, { cloudId: SITE }),
    /persistent service failure/,
  );
  assert.deepEqual(order, ["guards", "service", "sweep"]);
});

test("reconcile swallows a pending cases storage preparation and rethrows a real cases preparation error", async () => {
  const make = (preparationError: unknown) => {
    const prepared: string[] = [];
    const reconcile = createReconcile({
      appContext: () => ({}) as never,
      db: {
        ensureSchema: async (feature?: string) => {
          if (feature === "cases") throw new StoragePendingError("cases schema pending");
        },
        getReleaseSweepRecord: async () => ({
          verifiedSince: new Date().toISOString(),
          state: { cursor: "", confirmed: {}, flagged: {} },
        }),
        listReleaseSweepIds: async () => [],
      } as never,
      prepareStorage: async (feature) => {
        prepared.push(feature);
        throw preparationError;
      },
      containment: { reconcileReleases: async () => undefined },
      jira: {} as never,
      service: { reconcile: async () => {} },
      labPath: () => "/lab",
    });
    return { reconcile, prepared };
  };
  const pending = make(new StoragePendingError("cases schema still pending"));
  assert.deepEqual(await pending.reconcile({}, { cloudId: SITE }), { statusCode: 204 });
  assert.deepEqual(pending.prepared, ["cases"]);
  const real = make(new Error("cases storage failed"));
  await assert.rejects(
    real.reconcile({}, { cloudId: SITE }),
    /cases storage failed/,
  );
  assert.deepEqual(real.prepared, ["cases"]);
});

test("reconcile rotates the starting calibration on each tick so slow ones do not starve later ones", async (context) => {
  const { db, service } = await fixture();
  const calibrations = (await db.listRecords(SITE)).filter(
    (entry) => entry.record.kind === "calibration" && entry.issueId,
  );
  assert.ok(calibrations.length > 1);
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const started: string[] = [];
  service.run = async (_site: string, issueId: string) => {
    started.push(issueId);
    context.mock.timers.tick(12_001);
    return undefined;
  };
  for (let index = 0; index < calibrations.length; index++) {
    context.mock.timers.setTime(index * 300_000);
    const before = started.length;
    await service.reconcile(SITE);
    assert.deepEqual(started.slice(before), [calibrations[index].issueId!]);
  }
  context.mock.timers.reset();
});

test("authorizeLabRead caps concurrent Jira issue fetches at 6 and read-only snapshot does not block on or hold a 300 s write lease", async () => {
  const mapped = Array.from({ length: 20 }, (_, index) => ({ issueId: String(500 + index) }));
  const pending = Array.from({ length: 9 }, (_, index) => ({ issueId: String(600 + index) }));
  let active = 0;
  let peak = 0;
  const read: string[] = [];
  const user = {
    async requirePermission() {},
    async issue(id: string) {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      read.push(id);
      return { id, fields: { project: { id: SETTINGS.projectId } } } as JiraIssue;
    },
  };
  const access = await authorizeLabRead(
    { listRecords: async () => mapped as MappedRecord[] }, user, SITE, SETTINGS,
  );
  assert.equal(peak, 6);
  assert.deepEqual(read.toSorted(), mapped.map(({ issueId }) => issueId).toSorted());
  peak = 0;
  await access.verifyRecords([...mapped, ...pending] as MappedRecord[]);
  assert.equal(peak, 6);
  assert.equal(read.length, mapped.length + pending.length);
  let reads = 0;
  const failing = {
    async requirePermission() {},
    async issue(id: string): Promise<JiraIssue> {
      reads++;
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (id === "500") throw new JiraError(429, "Jira reached its rate limit (HTTP 429).", 2);
      return { id, fields: { project: { id: SETTINGS.projectId } } } as JiraIssue;
    },
  };
  await assert.rejects(
    authorizeLabRead({ listRecords: async () => mapped as MappedRecord[] }, failing, SITE, SETTINGS),
    (error) => error instanceof JiraError && error.status === 429,
  );
  // Let any remaining queued reads run before counting.
  for (let tick = 0; tick < mapped.length; tick++) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reads, 6, `a failed pool kept reading (${reads} reads)`);

  const { db, service, issueId } = await fixture();
  const leases: string[] = [];
  const acquire = db.acquireLease.bind(db);
  db.acquireLease = async (site, name, owner, ttl) => {
    leases.push(name);
    return acquire(site, name, owner, ttl);
  };
  await db.acquireLease(SITE, "sample", "other-operation", 300);
  leases.length = 0;
  const snapshot = await service.snapshot(SITE);
  assert.equal((await service.panel(SITE, issueId)).revision, snapshot.revision);
  assert.deepEqual(leases, []);
  assert.equal(await db.leaseSecondsRemaining(SITE, "sample") > 0, true);
});

test("a Jira write followed by interrupted SQL synchronisation recovers from the authoritative edit", async () => {
  const { service, db, fake } = await fixture();
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.asFound = 40;
  const putRecord = db.putRecord.bind(db);
  db.putRecord = async () => {
    throw new Error("SQL synchronisation interrupted");
  };
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, record),
    /SQL synchronisation interrupted/,
  );
  assert(!fake.requests.some(({ path }) => path.includes("/properties/asfound-notebook")));
  const fresh = await service.snapshot(SITE);
  assert.equal(
    fresh.lab.calibrations.find((entry) => entry.id === SAMPLE_FAILURE_ID)!
      .asFound,
    40,
  );
  db.putRecord = putRecord;
  await service.saveRecord(SITE, fresh.revision, record);
  assert.deepEqual(
    (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
    )!.record,
    record,
  );
});

for (const phase of ["pre-write recheck", "record cache"] as const) {
  test(`an authoritative edit during ${phase} stops a stale native save`, async () => {
    const { db, fake, issueId, service } = await fixture();
    let injected = false;
    const external = () => {
      if (injected) return;
      injected = true;
      const record = fake.issues.get(issueId)!.properties!.asfound as Extract<
        LabRecord,
        { kind: "calibration" }
      >;
      record.data.asFound = 60;
    };
    const putRecord = db.putRecord.bind(db);
    db.putRecord = async (...args) => {
      await putRecord(...args);
      if (phase === "record cache") external();
    };
    const before = await service.snapshot(SITE);
    const record = structuredClone(
      before.records.find(
        (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
      )!.record,
    );
    if (record.kind !== "calibration")
      throw new Error("fixture calibration missing");
    record.data.asFound = 40;
    let checks = 0;
    await assert.rejects(
      service.saveRecord(SITE, before.revision, record, undefined, async () => {
        if (++checks === 2 && phase === "pre-write recheck") external();
      }),
      /changed.*reload/i,
    );
    assert.equal(injected, true);
    const current = await service.snapshot(SITE);
    assert.equal(
      current.lab.calibrations.find((entry) => entry.id === SAMPLE_FAILURE_ID)!.asFound,
      60,
    );
    await service.saveRecord(
      SITE,
      current.revision,
      current.records.find(
        (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
      )!.record,
    );
    assert.equal((await service.snapshot(SITE)).revision, current.revision);
  });
}

test("native measurement save acknowledges the write when an unrelated edit interrupts confirmation", async () => {
  const { db, fake, service } = await fixture();
  const before = await service.snapshot(SITE);
  const instrument = [...fake.issues.values()].find(
    (issue) => (issue.properties?.asfound as LabRecord).kind === "instrument",
  )!;
  const property = instrument.properties!.asfound as Extract<LabRecord, { kind: "instrument" }>;
  const putRecord = db.putRecord.bind(db);
  db.putRecord = async (...args) => {
    await putRecord(...args);
    property.data.resolution = 0.6;
  };
  const reading = {
    ...before.lab.measurements[0],
    value: before.lab.measurements[0].value + 1,
  };
  assert.deepEqual(
    await service.saveMeasurements(SITE, before.revision, [reading]),
    { measurementSave: "reconciling" },
  );
  assert.equal(db.leases.has(`${SITE}:sample`), false);
  const recovered = await service.snapshot(SITE);
  assert(recovered.lab.instruments.some((entry) => entry.resolution === 0.6));
  assert.equal(recovered.lab.measurements.find((entry) => entry.id === reading.id)?.value, reading.value);
});

test("a newly failed fallback calibration creates a mapped Jira failure with a live panel", async () => {
  const { service, fake } = await fixture("forge-storage");
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "pass" &&
        !entry.issueId,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.result = "fail";
  const after = await service.saveRecord(SITE, snapshot.revision, record);
  const mapped = after.records.find(
    (entry) => entry.record.data.id === record.data.id,
  )!;
  assert.equal(mapped.ready, true);
  assert(mapped.issueId);
  assert.equal(fake.creates, 11);
  assert.deepEqual(
    fake.issues.get(mapped.issueId)!.properties!.asfound,
    record,
  );
  assert(after.failures.some((entry) => entry.issueId === mapped.issueId));
  assert.equal(
    (await service.panel(SITE, mapped.issueId)).report?.failure.instrumentId,
    record.data.instrumentId,
  );
});

test("an unknown fallback mirror create survives restart and reload without a duplicate", async () => {
  const { service, db, fake } = await fixture("forge-storage");
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "pass" &&
        !entry.issueId,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.result = "fail";
  fake.ambiguousCreate = true;
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, record),
    /response interrupted/,
  );
  const restarted = new LabService(db, new Jira(fake.transport));
  const pending = await restarted.snapshot(SITE);
  const intent = pending.records.find(
    (entry) => entry.record.data.id === record.data.id,
  )!;
  assert.equal(intent.ready, false);
  assert.equal(intent.issueId, undefined);
  assert.deepEqual(intent.record, record);
  await assert.rejects(
    restarted.saveRecord(SITE, pending.revision, {
      ...record,
      data: { ...record.data, asFound: record.data.asFound + 1 },
    }),
    /exact pending/,
  );
  await assert.rejects(
    restarted.panel(SITE, snapshot.failures[0].issueId),
    /Finish saving/,
  );
  fake.hiddenSearch = true;
  await assert.rejects(
    restarted.saveRecord(SITE, snapshot.revision, record),
    /unknown outcome/,
  );
  assert.equal(fake.creates, 11);
  fake.hiddenSearch = false;
  const recovered = await restarted.saveRecord(SITE, pending.revision, record);
  assert.equal(fake.creates, 11);
  assert(
    recovered.records.find((entry) => entry.record.data.id === record.data.id)!
      .issueId,
  );
  assert(recovered.records.every((entry) => entry.ready));
});

test("a definitive fallback mirror rejection restores the previous record and allows retry", async () => {
  const { service, fake } = await fixture("forge-storage");
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "pass" &&
        !entry.issueId,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.result = "fail";
  fake.rejectedCreate = true;
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, record),
    /400/,
  );
  assert.equal((await service.snapshot(SITE)).revision, snapshot.revision);
  fake.rejectedCreate = false;
  const after = await service.saveRecord(SITE, snapshot.revision, record);
  assert(after.failures.some((entry) => entry.id === record.data.id));
});

test("mirror recovery authorises an existing target before changing its property or ready state", async () => {
  const { service, db, fake } = await fixture("forge-storage");
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "pass" &&
        !entry.issueId,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.result = "fail";
  fake.ambiguousCreate = true;
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, record),
    /response interrupted/,
  );
  const mirror = [...fake.issues.values()].find(
    (issue) =>
      (issue.properties?.asfound as LabRecord).data.id === record.data.id,
  )!;
  (
    mirror.properties!.asfound as Extract<LabRecord, { kind: "calibration" }>
  ).data.asFound = 123;
  const pending = await service.snapshot(SITE);
  let checked: string | undefined;
  await assert.rejects(
    service.saveRecord(SITE, pending.revision, record, async (id) => {
      checked = id;
      throw new Error("Target edit denied");
    }),
    /Target edit denied/,
  );
  assert.equal(checked, mirror.id);
  assert.equal(
    (mirror.properties!.asfound as Extract<LabRecord, { kind: "calibration" }>)
      .data.asFound,
    123,
  );
  assert.equal(
    (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === record.data.id,
    )!.ready,
    false,
  );
  await service.saveRecord(SITE, pending.revision, record, async (id) => {
    assert.equal(id, mirror.id);
  });
  assert.deepEqual(mirror.properties!.asfound, record);
  assert.equal(fake.creates, 11);
});

test("administrator sample recovery finishes a pending edited fallback calibration", async () => {
  const { service, fake } = await fixture("forge-storage");
  const snapshot = await service.snapshot(SITE);
  const record = structuredClone(
    snapshot.records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "pass" &&
        !entry.issueId,
    )!.record,
  );
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.result = "fail";
  fake.ambiguousCreate = true;
  await assert.rejects(
    service.saveRecord(SITE, snapshot.revision, record),
    /response interrupted/,
  );
  await service.createSample(SITE);
  assert.equal((await service.createSample(SITE)).done, true);
  const after = await service.snapshot(SITE);
  assert(after.records.every((entry) => entry.ready));
  assert(after.failures.some((entry) => entry.id === record.data.id));
  assert.equal(fake.creates, 11);
});

test("the saved snapshot reloads authoritative edits made after the requested SQL observation write", async () => {
  const { service, db, fake } = await fixture();
  const before = await service.snapshot(SITE);
  const instrument = [...fake.issues.values()].find(
    (issue) => (issue.properties?.asfound as LabRecord).kind === "instrument",
  )!;
  const property = instrument.properties!.asfound as Extract<
    LabRecord,
    { kind: "instrument" }
  >;
  const putMeasurements = db.putMeasurements.bind(db);
  db.putMeasurements = async (site, rows) => {
    await putMeasurements(site, rows);
    property.data.resolution = 0.6;
  };
  const row = {
    ...before.lab.measurements[0],
    value: before.lab.measurements[0].value + 1,
  };
  const after = await service.saveMeasurements(SITE, before.revision, [row]);
  assert("revision" in after);
  assert.equal(
    after.lab.instruments.find((entry) => entry.id === property.data.id)!
      .resolution,
    0.6,
  );
  assert.deepEqual(
    (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === property.data.id,
    )!.record,
    property,
  );
  assert.deepEqual(labView(after), labView(await service.snapshot(SITE)));
});

test("a measurement save revalidates an invalid onset that appeared after the write", async () => {
  const { service, db, issueId } = await fixture();
  const before = await service.snapshot(SITE);
  const row = { ...before.lab.measurements[0], value: before.lab.measurements[0].value + 1 };
  const putMeasurements = db.putMeasurements.bind(db);
  db.putMeasurements = async (site, rows) => {
    await putMeasurements(site, rows);
    await db.putContainment(site, {
      version: 1,
      lotId: "onset",
      lotIssueId: onsetKey(SAMPLE_FAILURE_ID),
      onset: { applied: {
        date: "2099-01-01T00:00:00.000Z",
        issueId,
        issueKey: before.failures[0].issueKey!,
        proposedBy: "proposer",
        approvedBy: "approver",
      } },
    });
  };
  assert.deepEqual(
    await service.saveMeasurements(SITE, before.revision, [row]),
    { measurementSave: "reconciling" },
  );
  assert.equal((await db.listMeasurements(SITE)).find(({ id }) => id === row.id)?.value, row.value);

  const current = await service.snapshot(SITE);
  await assert.rejects(
    service.saveMeasurements(SITE, current.revision, [{ ...row, value: row.value + 1 }]),
    { message: "pinned onset: choose a timestamp inside the suspect window, no later than the failure" },
  );
  assert.equal((await db.listMeasurements(SITE)).find(({ id }) => id === row.id)?.value, row.value);
});

test("a measurement save revalidates a lot guard band changed after the write", async () => {
  const { service, db, fake } = await fixture();
  const before = await service.snapshot(SITE);
  const row = { ...before.lab.measurements[0], value: before.lab.measurements[0].value + 1 };
  const lot = before.records.find((entry) => entry.record.kind === "lot")!;
  const putMeasurements = db.putMeasurements.bind(db);
  db.putMeasurements = async (site, rows) => {
    await putMeasurements(site, rows);
    const record = fake.issues.get(lot.issueId!)!.properties!.asfound as LabRecord;
    assert(record.kind === "lot");
    const specification = record.data.specifications[0];
    specification.decisionRule = {
      kind: "guarded",
      guardBand: Math.abs(specification.upper - specification.lower) + 1,
    };
  };
  assert.deepEqual(
    await service.saveMeasurements(SITE, before.revision, [row]),
    { measurementSave: "reconciling" },
  );
  assert.equal((await db.listMeasurements(SITE)).find(({ id }) => id === row.id)?.value, row.value);
});

test("a measurement save revalidates a saved policy changed after the write", async (context) => {
  const { service, db, fake } = await fixture();
  const before = await service.snapshot(SITE);
  const row = { ...before.lab.measurements[0], value: before.lab.measurements[0].value + 1 };
  const putMeasurements = db.putMeasurements.bind(db);
  db.putMeasurements = async (site, rows) => {
    await putMeasurements(site, rows);
    const settings = await db.getSettings(site);
    await db.saveSettings(site, { ...settings!, policy: "linear" });
  };
  const update = context.mock.method(Hash.prototype, "update");
  const saved = await service.saveMeasurements(SITE, before.revision, [row]);
  assert("revision" in saved);
  const response = labView(saved);
  const lookBacks = update.mock.calls.filter(({ arguments: [data] }) =>
    typeof data === "string" && data.startsWith('{"input":'),
  ).length;
  update.mock.restore();

  const reloaded = await new LabService(db, new Jira(fake.transport)).snapshot(SITE);
  assert.equal(saved.settings.policy, "linear");
  assert.equal(reloaded.settings.policy, "linear");
  assert.equal(JSON.stringify(response), JSON.stringify(labView(reloaded)));
  const reports = response.lookBacks.flatMap((entry) => "report" in entry ? [entry.report] : []);
  assert(reports.length > 0);
  assert(reports.every((report) => report.policy === "linear"));
  assert.equal(lookBacks, saved.lab.calibrations.length * 2);
});

test("a measurement save revalidates a failure binding changed after the write", async (context) => {
  const { service, db, fake } = await fixture();
  const before = await service.snapshot(SITE);
  const row = { ...before.lab.measurements[0], value: before.lab.measurements[0].value + 1 };
  const passing = before.records.find(
    (entry) => entry.record.kind === "calibration" && entry.record.data.result !== "fail" && entry.issueId,
  )!;
  assert(passing.record.kind === "calibration");
  const putMeasurements = db.putMeasurements.bind(db);
  db.putMeasurements = async (site, rows) => {
    await putMeasurements(site, rows);
    fake.issues.get(passing.issueId!)!.fields.status.name = "Failed";
  };
  const update = context.mock.method(Hash.prototype, "update");
  const saved = await service.saveMeasurements(SITE, before.revision, [row]);
  assert("revision" in saved);
  const response = labView(saved);
  const lookBacks = update.mock.calls.filter(({ arguments: [data] }) =>
    typeof data === "string" && data.startsWith('{"input":'),
  ).length;
  update.mock.restore();

  const reloaded = await new LabService(db, new Jira(fake.transport)).snapshot(SITE);
  const newFailureId = passing.record.data.id;
  assert(saved.failures.some(({ id }) => id === newFailureId));
  assert.equal(JSON.stringify(response.lookBacks), JSON.stringify(labView(reloaded).lookBacks));
  assert(response.lookBacks.some((entry) => entry.failureId === newFailureId && "report" in entry));
  assert.equal(lookBacks, saved.lab.calibrations.length * 2);
});

test("labView recomputes look-backs when the cached validation does not match the snapshot", async () => {
  const { service, db, fake } = await fixture();
  const before = await service.snapshot(SITE);
  const row = { ...before.lab.measurements[0], value: before.lab.measurements[0].value + 1 };
  const saved = await service.saveMeasurements(SITE, before.revision, [row]);
  assert("revision" in saved);
  saved.settings.policy = "linear";
  const settings = await db.getSettings(SITE);
  await db.saveSettings(SITE, { ...settings!, policy: "linear" });
  const response = labView(saved);
  const reloaded = await new LabService(db, new Jira(fake.transport)).snapshot(SITE);
  assert.equal(JSON.stringify(response.lookBacks), JSON.stringify(labView(reloaded).lookBacks));
  const reports = response.lookBacks.flatMap((entry) => "report" in entry ? [entry.report] : []);
  assert(reports.length > 0);
  assert(reports.every((report) => report.policy === "linear"));
});

// The revisions and full report digests were captured on 55f5ae4. The digest
// covers every calibration's serialized report, including its evidence hash.
for (const [count, revision, reportBytesHash] of [
  [1, "aec53270e557e3112b1c2b4962355099ec0e404985f200b0b016103976f46aae", "4f20bb4623e95c8cf57ddb001a11dd4fab279b53fa30753b105b0d72f2ce7515"],
  [500, "654e6c6ea1b73b696da8adffb49b3786f0c86f22f69a82499a933bd49a77536c", "8fa343c27159f67bbc057c3c8fb1285db3d137fb568547726fcccb123a91ef28"],
] as const) {
  test(`a ${count}-row measurement save reuses validation and preserves report bytes`, async (context) => {
    const { db, fake, service } = await fixture("forge-storage");
    const before = await service.snapshot(SITE);
    const rows = Array.from({ length: count }, (_, i) => ({
      ...before.lab.measurements[0],
      id: `IMPORT-${String(count - i).padStart(3, "0")}`,
      value: before.lab.measurements[0].value + i / 100,
    }));
    context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
    const update = context.mock.method(Hash.prototype, "update");
    const saved = await service.saveMeasurements(SITE, before.revision, rows);
    assert("revision" in saved);
    const response = labView(saved);
    // The engine hashes { lab, input } once for every full look-back.
    const lookBacks = update.mock.calls.filter(({ arguments: [data] }) =>
      typeof data === "string" && data.startsWith('{"input":'),
    ).length;
    update.mock.restore();

    const reloaded = await new LabService(db, new Jira(fake.transport)).snapshot(SITE);
    assert.equal(saved.revision, revision);
    assert.equal(saved.revision, reloaded.revision);
    assert.equal(saved.lab.measurements.length, before.lab.measurements.length + count);
    assert.equal(JSON.stringify(response), JSON.stringify(labView(reloaded)));
    const reports = reloaded.lab.calibrations.map((calibration) =>
      reportForCalibration(reloaded.lab, calibration, reloaded.settings.policy),
    );
    assert.equal(createHash("sha256").update(JSON.stringify(reports)).digest("hex"), reportBytesHash);
    assert.equal(lookBacks, saved.lab.calibrations.length);
  });
}

test("measurement validation shares exact repeats and refuses a distinct non-finite reading before writing", async (context) => {
  const { db, service } = await fixture("forge-storage");
  const mapped = (await db.listRecords(SITE)).find(({ record }) => record.data.id === "CAL-BAL01-JUN")!;
  assert(mapped.record.kind === "calibration");
  mapped.record.data.asFound = -40;
  await db.putRecord(SITE, mapped.record, mapped.issueId, mapped.issueKey, mapped.ready);

  const before = await service.snapshot(SITE);
  const original = before.lab.measurements[0];
  const row = { ...original, id: `${original.id}-REPEAT` };
  const update = context.mock.method(Hash.prototype, "update");
  const saved = await service.saveMeasurements(SITE, before.revision, [row]);
  assert("revision" in saved);
  const reports = update.mock.calls.flatMap(({ arguments: [data] }) =>
    typeof data === "string" && data.startsWith('{"input":') ? [data] : [],
  );
  update.mock.restore();
  assert.equal(reports.length, saved.lab.calibrations.length);
  assert.equal(reports.filter((report) => report.includes(`"id":"${row.id}"`)).length, 1);
  assert.equal(saved.lab.measurements.length, before.lab.measurements.length + 1);

  await assert.rejects(
    service.saveMeasurements(SITE, saved.revision, [{ ...row, id: "DISTINCT-READING", value: Number.MAX_VALUE }]),
    { message: "The proposed metrology produces non-finite evidence. Check its uncertainty, coverage and comparison load." },
  );
  assert.equal((await service.snapshot(SITE)).revision, saved.revision);
});

for (const mode of ["jira", "forge-storage"] as const) {
  test(`${mode} rejects historical instrument and standard unit changes before any write`, async () => {
    const { fake, service } = await fixture(mode);
    const before = await service.snapshot(SITE);
    for (const id of ["BAL-01", "REF-100G"]) {
      const record = structuredClone(
        before.records.find(
          (entry) =>
            entry.record.kind === "instrument" && entry.record.data.id === id,
        )!.record,
      );
      if (record.kind !== "instrument")
        throw new Error("fixture instrument missing");
      assert.equal(record.data.unit, "mg");
      record.data.unit = "g";
      const requests = fake.requests.length;
      await assert.rejects(
        service.saveRecord(SITE, before.revision, record),
        /unit.*historical evidence/i,
      );
      assert.equal(
        fake.requests
          .slice(requests)
          .filter((request) => request.method !== "GET").length,
        0,
      );
      assert.deepEqual(await service.snapshot(SITE), before);
    }
  });
}

test("a native measurement import can exceed the retired export size limit without writing Jira properties", async (context) => {
  const { db, fake, service } = await fixture("forge-storage");
  const seed = await db.listMeasurements(SITE);
  db.measurements.set(SITE, [
    ...seed,
    ...Array.from({ length: 8400 }, (_, i) => ({
      ...seed[0],
      id: `CSV-${String(i).padStart(6, "0")}`,
    })),
  ]);
  await service.configure(
    SITE,
    { ...SETTINGS, recordsMode: "forge-storage" },
    "forge-storage",
    settingsVersion({ ...SETTINGS, recordsMode: "forge-storage" }),
  );
  const before = await service.snapshot(SITE);
  const requests = fake.requests.length;
  const rows = Array.from({ length: 500 }, (_, i) => ({
    ...seed[0],
    id: `CSV-ADDED-${String(i).padStart(6, "0")}`,
  }));
  // Saving revalidates every calibration's look-back over all 8900 rows, which
  // is real CPU work. Freeze the confirmation clock so a loaded machine cannot
  // turn that work into the 22-second timeout this test does not measure.
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const imported = await service.saveMeasurements(SITE, before.revision, rows);
  assert("revision" in imported);
  assert.equal(imported.lab.measurements.length, before.lab.measurements.length + rows.length);
  assert.equal((await db.listMeasurements(SITE)).length, imported.lab.measurements.length);
  assert.equal(
    fake.requests.slice(requests).filter((request) => request.method !== "GET")
      .length,
    0,
  );
  const updated = { ...seed[0], value: seed[0].value + 1 };
  const after = await service.saveMeasurements(SITE, imported.revision, [
    updated,
  ]);
  context.mock.timers.reset();
  assert("revision" in after);
  const reloaded = await new LabService(db, new Jira(fake.transport)).snapshot(SITE);
  assert.equal(reloaded.revision, after.revision);
  assert.equal(
    reloaded.lab.measurements.find((row) => row.id === updated.id)?.value,
    updated.value,
  );
  const saved = new Set(reloaded.lab.measurements.map((row) => row.id));
  assert(rows.every((row) => saved.has(row.id)));
});

test("unit edits remain available for an instrument with no dependent evidence", async () => {
  const { db, service } = await fixture("forge-storage");
  const record: LabRecord = {
    version: 1,
    kind: "instrument",
    sample: true,
    data: { id: "UNUSED-01", kind: "instrument", unit: "mg", resolution: 0.1 },
  };
  await db.putRecord(SITE, record, undefined, undefined, true);
  const before = await service.snapshot(SITE);
  const after = await service.saveRecord(SITE, before.revision, {
    ...record,
    data: { ...record.data, unit: "g" },
  });
  assert.equal(
    after.lab.instruments.find((entry) => entry.id === record.data.id)?.unit,
    "g",
  );
});

test("a legacy Jira handoff appearing mid-POST cannot inject new evidence or a confirmer", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  fake.beforeCommentPost = async (id) => {
    const payload: EvidenceHandoff = {
      version: 1,
      issueId: id,
      hash: report.hash,
      revision: "a".repeat(64),
      body: renderEvidenceComment({
        headline: "Unverified context",
        evidence: `Unverified evidence\nlook-back ${report.hash}`,
        confirmedBy: "unverified-confirmer",
      }),
    };
    fake.evidenceProperties.set(`${id}:${handoffProperty(handoffReceipt(payload))}`, payload);
  };
  await service.run(SITE, issueId);
  await service.reconcile(SITE);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 1);
  assert.equal((await db.getRun(SITE, issueId, report.hash))?.commentId, comments[0].id);
  assert.deepEqual(await db.listEvidenceInputs(SITE, issueId), []);
  assert.deepEqual(await db.listEvidenceConfirmers(SITE, issueId), []);
  assert.doesNotMatch(JSON.stringify(comments), /Unverified|unverified-confirmer/);
});

test("K3 historical Jira links remain readable after property cleanup without exposing archived SQL text", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  const line = `look-back ${report.hash}`;
  for (const key of [...fake.comments.keys()]) fake.comments.delete(key);
  await db.saveRun(SITE, issueId, report, "30000");
  fake.comments.set(issueId, [
    {
      id: "30000",
      body: commentBody(`Forge summary\n${line}`),
      author: { accountType: "app", accountId: "self-app" },
    },
    {
      id: "30001",
      body: {
        type: "doc",
        version: 1,
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Agent" }] },
          {
            type: "codeBlock",
            content: [
              {
                type: "text",
                text: `Evidence\nhttps://example.invalid/procedure\nhttps://example.invalid/certificate\n${line}`,
              },
            ],
          },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Confirmed by " },
              { type: "mention", attrs: { id: "fictional-confirmer" } },
            ],
          },
        ],
      },
      author: { accountType: "app", accountId: "self-app" },
    },
  ]);
  const payload: EvidenceHandoff = {
    version: 1,
    issueId,
    hash: report.hash,
    revision: "a".repeat(64),
    body: renderEvidenceComment({
      headline: "Stored remote context",
      evidence: `Stored links\nhttps://example.invalid/procedure\nhttps://example.invalid/certificate\n${line}`,
    }),
  };
  const receipt = handoffReceipt(payload);
  fake.evidenceProperties.set(
    `${issueId}:${handoffProperty(receipt)}`,
    payload,
  );
  await db.saveEvidenceInput(SITE, issueId, {
    hash: report.hash, receipt, ...evidenceInput(payload.body),
  });
  const jira = new Jira(async (path, options) => {
    assert.equal(options.method, "GET");
    return fake.transport(path, options);
  });
  const access = {
    ...await authorizeLabRead(db, jira, SITE, SETTINGS, issueId, true),
    jira,
  };
  assert.match(JSON.stringify((await service.panel(SITE, issueId, access)).evidence), /Stored remote context/);
  await new Jira(fake.transport).reconcilePrivateProperties(issueId, SETTINGS.projectId);
  assert.deepEqual(await jira.evidenceReceipts(issueId), []);
  await service.reconcile(SITE);
  await service.run(SITE, issueId);
  assert.deepEqual(fake.comments.get(issueId)?.map(({ id }) => id), ["30000", "30001"]);
  const body = JSON.stringify(await jira.evidenceComment(issueId, "30001"));
  assert.match(body, /"type":"mention","attrs":\{"id":"fictional-confirmer"\}/);
  assert.match(body, /https:\/\/example\.invalid\/procedure/);
  assert.match(body, /https:\/\/example\.invalid\/certificate/);
  const evidence = (await service.panel(SITE, issueId, access)).evidence.find(({ hash }) => hash === report.hash);
  assert.match(evidence?.computed ?? "", /Computed evidence/);
  assert.deepEqual(evidence?.inputs, []);
});

for (const visibility of [{ type: "role", value: "Administrators", identifier: "10002" }, {}]) {
  test(`K3 duplicate recovery preserves ${"type" in visibility ? "restricted" : "unverified"} comment audiences`, async () => {
    const { db, fake, service, issueId } = await fixture();
    const report = (await service.panel(SITE, issueId)).report!;
    await db.saveRun(SITE, issueId, report, "30000");
    const comments = ["public", "restricted"].map((audience, index) => ({
      id: String(30000 + index),
      author: { accountType: "app", accountId: "self-app" },
      body: renderEvidenceComment({
        headline: "Saved evidence",
        evidence: `look-back ${report.hash}`,
        confirmedBy: `${audience}-confirmer`,
      }),
      ...(index ? { visibility } : {}),
    }));
    fake.comments.set(issueId, structuredClone(comments));
    const caller = new Jira(async (path, options) => {
      if (path.endsWith(`/issue/${issueId}/comment/30001`))
        return new Response(null, { status: 404 });
      return fake.transport(path, options);
    });
    await service.reconcile(SITE);
    const access = {
      ...await authorizeLabRead(db, caller, SITE, SETTINGS, issueId, true),
      jira: caller,
    };
    const evidence = (await service.panel(SITE, issueId, access)).evidence.find(({ hash }) => hash === report.hash);
    assert.deepEqual(evidence?.confirmers, ["public-confirmer"]);
    assert.deepEqual(fake.comments.get(issueId), comments);
    assert.equal((await db.getRun(SITE, issueId, report.hash))?.commentId, "30000");
  });
}

test("R8-D stored recovery ignores rule, wide code and centred donor formatting but retains every exact confirmer", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  const line = `look-back ${report.hash}`;
  await db.saveRun(SITE, issueId, report, "30000");
  const confirm = (id: string) => ({
    type: "paragraph",
    content: [
      { type: "text", text: "Confirmed by " },
      { type: "mention", attrs: { id } },
    ],
  });
  const donor = {
    type: "doc",
    version: 1,
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Discard donor headline" }],
      },
      { type: "rule" },
      {
        type: "codeBlock",
        marks: [{ type: "breakout", attrs: { mode: "wide" } }],
        content: [{ type: "text", text: `Discard donor evidence\n${line}` }],
      },
      {
        type: "paragraph",
        marks: [{ type: "alignment", attrs: { align: "center" } }],
        content: [{ type: "text", text: "Discard centred paragraph" }],
      },
      confirm("fictional-bob"),
      confirm("fictional-carol"),
      { type: "blockquote", content: [confirm("fictional-quoted")] },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Not Confirmed by " },
          { type: "mention", attrs: { id: "fictional-substring" } },
        ],
      },
    ],
  };
  assertValidEvidenceBody(donor);
  fake.comments.set(issueId, [
    {
      id: "30000",
      body: renderEvidenceComment({
        headline: "Discard primary",
        evidence: line,
        confirmedBy: "fictional-alice",
      }),
      author: { accountType: "app", accountId: "self-app" },
    },
    {
      id: "30001",
      body: donor,
      author: { accountType: "app", accountId: "self-app" },
    },
  ]);
  await service.reconcile(SITE);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 1);
  assertValidEvidenceBody(
    comments[0].body as Parameters<typeof assertValidEvidenceBody>[0],
  );
  const body = JSON.stringify(comments[0].body);
  for (const id of ["alice", "bob", "carol"])
    assert.match(body, new RegExp(`fictional-${id}`));
  assert.doesNotMatch(
    body,
    /Discard|fictional-quoted|fictional-substring|"type":"rule"|breakout|alignment|blockquote/,
  );
  assert.match(body, /Computed evidence; disposition by a qualified person/);
  assert.equal(body.split(line).length - 1, 1);
  assert.equal(fake.evidenceProperties.size, 0, "no donor archive created");
  await service.reconcile(SITE);
  assert.equal(fake.comments.get(issueId)!.length, 1);
});

test("R8 missing own historical records refuses duplicate deletion without reading donor evidence as source", async () => {
  const { fake, service, issueId } = await fixture();
  const hash = "d".repeat(64);
  fake.comments.set(
    issueId,
    ["alice", "bob"].map((person, i) => ({
      id: String(i + 1),
      author: { accountType: "app", accountId: "self-app" },
      body: renderEvidenceComment({
        headline: "Missing stored history",
        evidence: `Donor is not a source\nlook-back ${hash}`,
        confirmedBy: `fictional-${person}`,
      }),
    })),
  );
  const before = structuredClone(fake.comments.get(issueId));
  fake.requests.length = 0;
  await assert.rejects(
    service.run(SITE, issueId),
    /Stored evidence records are missing/,
  );
  assert.deepEqual(fake.comments.get(issueId), before);
  assert.deepEqual(
    fake.requests.filter(
      (r) => r.path.includes("/comment") && r.method !== "GET",
    ),
    [],
  );
  assert.equal(fake.evidenceProperties.size, 0);
});

test("R8 redesign recovers an accepted POST with a lost response after policy change", async () => {
  const { db, fake, issueId } = await fixture();
  let loseResponse = true;
  const jira = new Jira(async (path, options) => {
    const response = await fake.transport(path, options);
    if (
      loseResponse &&
      options.method === "POST" &&
      path.endsWith("/comment")
    ) {
      loseResponse = false;
      throw new Error("accepted POST response lost");
    }
    return response;
  });
  await assert.rejects(
    new LabService(db, jira).run(SITE, issueId),
    /response lost/,
  );
  const old = structuredClone(fake.comments.get(issueId)![0]);
  // A duplicate left by the retired two-writer version must also be recovered.
  fake.comments.get(issueId)!.push({ ...old, id: "99999" });
  db.settings.set(SITE, { ...SETTINGS, policy: "linear" });
  await new LabService(db, jira).reconcile(SITE);
  assert.equal(
    fake.comments.get(issueId)!.length,
    2,
    "one historical step and one linear report",
  );
  assert.equal(
    fake.comments
      .get(issueId)!
      .filter(
        (entry) => JSON.stringify(entry.body) === JSON.stringify(old.body),
      ).length,
    1,
  );
});

test("R8 redesign never retries an invisible in-flight POST after the sample lease expires", async () => {
  const { db, fake, issueId } = await fixture();
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.beforeCommentPost = async () => {
    enter();
    await blocked;
  };
  const first = new LabService(db, new Jira(fake.transport)).run(SITE, issueId);
  await entered;
  db.leases.clear(); // Model a function still in flight after the SQL lease expires.
  const second = new LabService(db, new Jira(fake.transport)).run(
    SITE,
    issueId,
  );
  try {
    await assert.rejects(second, /unknown outcome|pending/i);
  } finally {
    release();
  }
  await first;
  assert.equal(fake.comments.get(issueId)!.length, 1);
  assert.equal(
    fake.requests.filter(
      (request) =>
        request.method === "POST" && request.path.endsWith("/comment"),
    ).length,
    1,
  );
});

test("R8 redesign isolates a linear report quoting a step marker during issue-wide recovery", async () => {
  const { service, fake, issueId } = await fixture();
  const panel = await service.panel(SITE, issueId);
  const step = panel.reports!.step.hash;
  const linear = panel.reports!.linear.hash;
  const linearBody = renderEvidenceComment({
    headline: "Linear",
    evidence: `Policy: linear\nRelevant Context\nlook-back ${step}\nQuoted report ends here\nlook-back ${linear}`,
  });
  fake.comments.set(issueId, [
    {
      id: "1",
      author: { accountType: "app", accountId: "self-app" },
      body: linearBody,
    },
  ]);
  await service.run(SITE, issueId);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 2);
  assert.deepEqual(
    comments.find((entry) => entry.id === "1")!.body,
    linearBody,
  );
  assert.match(
    JSON.stringify(comments.find((entry) => entry.id !== "1")!.body),
    /Policy: step/,
  );
});

test("R8 stored authenticated inputs retain every instruction and distinct complete citation while donors contribute only confirmers", async () => {
  const { db, service, fake, issueId } = await fixture();
  const hash = (await service.panel(SITE, issueId)).report!.hash;
  fake.comments.set(
    issueId,
    ["alice", "bob"].map((person, index) => ({
      id: String(index + 1),
      author: { accountType: "app", accountId: "self-app" },
      body: renderEvidenceComment({
        headline: "Untrusted duplicate",
        evidence: `Untrusted duplicate instruction\nlook-back ${hash}`,
        confirmedBy: `fictional-${person}`,
      }),
    })),
  );
  for (const [person, link] of [
    ["alice", "procedure"],
    ["bob", "procedure-v2"],
  ]) {
    const payload: EvidenceHandoff = {
      version: 1,
      issueId,
      hash,
      revision: "a".repeat(64),
      body: renderEvidenceComment({
        headline: `Stored ${person}`,
        evidence: `${person} instruction\nhttps://example.invalid/${link}\nlook-back ${hash}`,
      }),
    };
    const receipt = handoffReceipt(payload);
    await db.saveEvidenceInput(SITE, issueId, { hash, receipt, ...evidenceInput(payload.body) });
    fake.evidenceProperties.set(
      `${issueId}:${handoffProperty(receipt)}`,
      payload,
    );
  }
  await service.reconcile(SITE);
  assert.equal(fake.comments.get(issueId)!.length, 1);
  const body = JSON.stringify(fake.comments.get(issueId)![0].body);
  for (const expected of ["fictional-alice", "fictional-bob"])
    assert.ok(body.includes(expected), expected);
  const stored = (await service.panel(SITE, issueId)).evidence.find(
    (entry) => entry.hash === hash,
  )!;
  for (const expected of ["alice instruction", "bob instruction"])
    assert.ok(JSON.stringify(stored).includes(expected), expected);
  const lines = stored.inputs.flatMap((input) => input.evidence.split("\n"));
  assert.ok(lines.includes("https://example.invalid/procedure"));
  assert.ok(lines.includes("https://example.invalid/procedure-v2"));
  assert.deepEqual(stored.confirmers, ["fictional-alice", "fictional-bob"]);
  assert.doesNotMatch(body, /Untrusted duplicate/);
  assert.doesNotMatch(JSON.stringify(stored), /Untrusted duplicate/);
  assert.equal((await db.listEvidenceInputs(SITE, issueId)).length, 2);
});

test("native reconciliation never publishes orphaned SQL evidence or confirmers", async () => {
  const { db, fake, service, issueId } = await fixture();
  const { reports } = await service.panel(SITE, issueId);
  for (const { hash } of [reports!.linear, reports!.step]) {
    await db.saveEvidenceInput(SITE, issueId, {
      hash,
      receipt: createHash("sha256").update(hash).digest("hex"),
      headline: "Private historical context",
      evidence: `Unpublished instruction\nlook-back ${hash}`,
    });
    await db.saveEvidenceConfirmers(SITE, issueId, hash, ["fictional-orphan"]);
  }
  await service.reconcile(SITE);
  await service.reconcile(SITE);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 1);
  const body = JSON.stringify(comments[0].body);
  assert.match(body, new RegExp(`look-back ${reports!.step.hash}`));
  assert.doesNotMatch(
    body,
    /Private historical context|Unpublished instruction|fictional-orphan|"mention"/,
  );
  assert.deepEqual(
    (await db.listEvidenceClaims(SITE, issueId)).map((claim) => claim.hash),
    [reports!.step.hash],
  );
});

test("stored inputs survive policy changes without republication and altered Jira copies cannot overwrite SQL", async () => {
  const { db, fake, service, issueId } = await fixture();
  const hash = (await service.panel(SITE, issueId)).report!.hash;
  const payloads: EvidenceHandoff[] = ["alice", "bob"].map((person) => ({
    version: 1,
    issueId,
    hash,
    revision: "a".repeat(64),
    body: renderEvidenceComment({
      headline: "Policy: step",
      evidence: `${person} instruction\nhttps://example.invalid/${person === "alice" ? "procedure" : "procedure-v2"}\nlook-back ${hash}`,
      confirmedBy: `fictional-${person}`,
    }),
  }));
  const receipts = payloads.map((payload) => handoffReceipt(payload));
  for (const [i, payload] of payloads.entries()) {
    const receipt = receipts[i];
    fake.evidenceProperties.set(`${issueId}:${handoffProperty(receipt)}`, payload);
    await db.saveEvidenceInput(SITE, issueId, { hash, receipt, ...evidenceInput(payload.body) });
  }
  await db.saveEvidenceConfirmers(SITE, issueId, hash, ["fictional-alice", "fictional-bob"]);
  db.settings.set(SITE, { ...SETTINGS, policy: "linear" });
  const writer = new LabService(db, new Jira(fake.transport));
  const report = (await writer.run(SITE, issueId))!;
  assert.notEqual(report.hash, hash);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 1);
  const body = JSON.stringify(comments[0].body);
  assert.match(body, new RegExp(`look-back ${report.hash}`));
  assert.doesNotMatch(
    body,
    /fictional-alice|fictional-bob|alice instruction|bob instruction|example\.invalid/,
  );
  const stored = await storedEvidence(writer, issueId, hash);
  for (const expected of [
    "alice instruction",
    "bob instruction",
    "fictional-alice",
    "fictional-bob",
    "https://example.invalid/procedure\\n",
    "https://example.invalid/procedure-v2",
  ])
    assert.ok(stored.includes(expected), expected);
  const snapshot = structuredClone(comments);
  payloads[0].body = renderEvidenceComment({
    headline: "Forged",
    evidence: `wrong context\nlook-back ${hash}`,
    confirmedBy: "fictional-forged",
  });
  await writer.run(SITE, issueId);
  assert.equal(await storedEvidence(writer, issueId, hash), stored);
  assert.deepEqual(comments, snapshot);
});

test("R8 arbitrary Jira properties cannot inject an unregistered confirmer", async () => {
  const { fake, service, issueId } = await fixture();
  const hash = (await service.panel(SITE, issueId)).report!.hash;
  const payload: EvidenceHandoff = {
    version: 1,
    issueId,
    hash,
    revision: "a".repeat(64),
    body: renderEvidenceComment({
      headline: "Forged",
      evidence: `look-back ${hash}`,
      confirmedBy: "fictional-unregistered",
    }),
  };
  fake.evidenceProperties.set(
    `${issueId}:${handoffProperty(handoffReceipt(payload))}`,
    payload,
  );
  await service.run(SITE, issueId);
  assert.doesNotMatch(
    JSON.stringify(fake.comments.get(issueId)),
    /fictional-unregistered/,
  );
});

test("R8 a permanently pending Calibration cannot starve another Calibration's legacy recovery", async () => {
  const { db, fake, service, issueId } = await fixture();
  const earlier = (await db.listRecords(SITE)).find(
    (entry) => entry.record.kind === "calibration" && entry.issueId !== issueId,
  )!;
  fake.issues.get(earlier.issueId!)!.fields.status.name = "Failed";
  const pendingHash = (await service.panel(SITE, earlier.issueId!)).report!
    .hash;
  db.evidenceClaims.set(`${SITE}:${earlier.issueId}:${pendingHash}`, {
    hash: pendingHash,
    owner: "interrupted-owner",
  });
  const otherHash = (await service.panel(SITE, issueId)).report!.hash;
  fake.comments.set(
    issueId,
    ["1", "2"].map((id) => ({
      id,
      author: { accountType: "app", accountId: "self-app" },
      body: renderEvidenceComment({
        headline: "Step",
        evidence: `Evidence ${id}\nlook-back ${otherHash}`,
        confirmedBy: `fictional-${id}`,
      }),
    })),
  );
  await assert.rejects(service.reconcile(SITE), /unknown outcome|pending/i);
  assert.equal(fake.comments.get(issueId)!.length, 1);
  assert.match(JSON.stringify(fake.comments.get(issueId)), /fictional-1/);
  assert.match(JSON.stringify(fake.comments.get(issueId)), /fictional-2/);
});

for (const failure of [
  "canonical update",
  "duplicate deletion",
] as const) {
  test(`R8 interrupted ${failure} retains all confirmers and retries reconstruction without copying`, async () => {
    const { db, fake, service, issueId } = await fixture();
    const hash = (await service.panel(SITE, issueId)).report!.hash;
    fake.comments.set(
      issueId,
      ["alice", "bob"].map((person, i) => ({
        id: String(i + 1),
        author: { accountType: "app", accountId: "self-app" },
        body: renderEvidenceComment({
          headline: "Discard donor",
          evidence: `Discard donor instruction\nlook-back ${hash}`,
          confirmedBy: `fictional-${person}`,
        }),
      })),
    );
    const payload: EvidenceHandoff = {
      version: 1,
      issueId,
      hash,
      revision: "a".repeat(64),
      body: renderEvidenceComment({
        headline: "Stored remote",
        evidence: `Stored instruction\nlook-back ${hash}`,
      }),
    };
    const receipt = handoffReceipt(payload);
    fake.evidenceProperties.set(
      `${issueId}:${handoffProperty(receipt)}`,
      payload,
    );
    await db.saveEvidenceInput(SITE, issueId, { hash, receipt, ...evidenceInput(payload.body) });
    let interrupted = false;
    const writer = new LabService(
      db,
      new Jira(async (path, options) => {
        if (
          !interrupted &&
          path.includes("/comment/") &&
          options.method ===
            (failure === "duplicate deletion" ? "DELETE" : "PUT")
        ) {
          interrupted = true;
          throw new Error(`${failure} interrupted`);
        }
        return fake.transport(path, options);
      }),
    );
    await assert.rejects(writer.run(SITE, issueId), /interrupted/);
    assert.equal(fake.comments.get(issueId)!.length, 2);
    assert.equal(
      fake.requests.filter((entry) => entry.method === "DELETE").length,
      0,
    );
    await new LabService(db, new Jira(fake.transport)).run(SITE, issueId);
    assert.equal(fake.comments.get(issueId)!.length, 1);
    const body = JSON.stringify(fake.comments.get(issueId));
    assert.match(body, /fictional-alice/);
    assert.match(body, /fictional-bob/);
    assert.doesNotMatch(body, /Discard donor/);
    const stored = await storedEvidence(service, issueId, hash);
    assert.match(stored, /fictional-alice/);
    assert.match(stored, /fictional-bob/);
    assert.match(stored, /Stored instruction/);
    assert.doesNotMatch(stored, /Discard donor/);
  });
}

test("legacy archived bodies cannot reintroduce erased identities during comment recovery", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  await db.saveRun(SITE, issueId, report);
  const entries = ["alice", "bob"].map((person, i) => ({
    id: String(i + 1),
    author: { accountType: "app", accountId: "self-app" },
    body: renderEvidenceComment({
      headline: "Discard legacy archive",
      evidence: `Discard ${person} instruction\nlook-back ${report.hash}`,
      confirmedBy: `fictional-${person}`,
    }),
  }));
  fake.comments.set(issueId, structuredClone(entries));
  for (const entry of entries) {
    const payload: EvidenceHandoff = {
      version: 1,
      issueId,
      hash: report.hash,
      revision: "0".repeat(64),
      body: entry.body,
    };
    const receipt = handoffReceipt(payload);
    fake.evidenceProperties.set(
      `${issueId}:${handoffProperty(receipt)}`,
      payload,
    );
  }
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)!.length, 1);
  await db.deleteEvidence(SITE, issueId);
  fake.comments.get(issueId)![0].body = commentBody(`Computed evidence\nlook-back ${report.hash}`);
  await new LabService(db, new Jira(fake.transport)).run(SITE, issueId);
  const body = JSON.stringify(fake.comments.get(issueId)![0].body);
  assert.doesNotMatch(body, /fictional-alice|fictional-bob|Discard/);
  assert.deepEqual(await db.listEvidenceInputs(SITE, issueId), []);
  assert.deepEqual(await db.listEvidenceConfirmers(SITE, issueId), []);
  assert.equal(fake.evidenceProperties.size, 2, "no new donor archives");
});

test("R8-D review: saved comment ids become acknowledged claims, so an invisible comment is never reposted", async () => {
  const { db, fake, issueId } = await fixture();
  const service = new LabService(db, new Jira(fake.transport));
  const report = (await service.panel(SITE, issueId)).report!;
  const old = "c".repeat(64);
  await db.saveRun(SITE, issueId, report, "777");
  await db.saveRun(SITE, issueId, { ...report, hash: old }, "888");
  db.evidenceClaims.clear();
  fake.comments.set(issueId, []);
  await assert.rejects(service.run(SITE, issueId), /unknown outcome|pending/);
  assert.equal(fake.commentSeq, 0);
  assert.deepEqual(
    (await db.listEvidenceClaims(SITE, issueId))
      .map((claim) => [claim.hash, claim.commentId])
      .sort(),
    [
      [report.hash, "777"],
      [old, "888"],
    ].sort(),
  );
});

test("R8-D review: a definitive Jira rejection releases the claim and a later run posts once", async () => {
  const { db, fake, issueId } = await fixture();
  let rejecting = true;
  let posts = 0;
  const jira = new Jira(async (path, options) => {
    if (options.method === "POST" && path.endsWith("/comment")) {
      posts++;
      if (rejecting) return { status: 403, ok: false, text: async () => "" };
    }
    return fake.transport(path, options);
  });
  const service = new LabService(db, jira);
  await assert.rejects(service.run(SITE, issueId), /403/);
  assert.equal(db.evidenceClaims.size, 0);
  rejecting = false;
  await service.run(SITE, issueId);
  await service.run(SITE, issueId);
  assert.equal(posts, 2);
  assert.equal(fake.comments.get(issueId)?.length, 1);
});

test("a queued Jira handoff cannot create a comment after the calibration stops failing", async () => {
  const { db, fake, issueId } = await fixture();
  const report = (
    await new LabService(db, new Jira(fake.transport)).panel(SITE, issueId)
  ).report!;
  const payload: EvidenceHandoff = {
    version: 1,
    issueId,
    hash: report.hash,
    revision: "a".repeat(64),
    body: renderEvidenceComment({
      headline: "Remote",
      evidence: `Queued remote evidence\nlook-back ${report.hash}`,
    }),
  };
  const receipt = handoffReceipt(payload);
  fake.evidenceProperties.set(
    `${issueId}:${handoffProperty(receipt)}`,
    payload,
  );
  (
    fake.issues.get(issueId)!.properties!.asfound as unknown as {
      data: { result: string };
    }
  ).data.result = "pass";
  const service = new LabService(db, new Jira(fake.transport));
  assert.equal(await service.run(SITE, issueId), undefined);
  const comments = fake.comments.get(issueId) ?? [];
  assert.equal(comments.length, 0);
  assert.deepEqual(await db.listEvidenceInputs(SITE, issueId), []);
});

test("R8-D review: pre-R8 remote comments take part in recovery and merging", async () => {
  const { db, fake, issueId } = await fixture();
  const service = new LabService(db, new Jira(fake.transport));
  const report = (await service.panel(SITE, issueId)).report!;
  const legacy = (id: string, text: string, digest: string) => ({
    id,
    author: { accountType: "app", accountId: "self-app" },
    body: {
      type: "doc",
      version: 1,
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Agent" }] },
        {
          type: "codeBlock",
          content: [
            {
              type: "text",
              text: `${text}\n\nasfound-agent ${report.hash} context ${digest.repeat(64)}`,
            },
          ],
        },
      ],
    },
  });
  fake.comments.set(issueId, [legacy("100", "First legacy evidence", "d")]);
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)?.length, 1, "no second summary");
  assert.equal(fake.commentSeq, 0);
  fake.comments
    .get(issueId)!
    .push(legacy("101", "Second legacy evidence", "e"));
  await service.run(SITE, issueId);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 1);
  const body = JSON.stringify(comments[0].body);
  assert.doesNotMatch(
    body,
    /First legacy evidence|Second legacy evidence|asfound-agent/,
  );
  assert.match(body, /Computed evidence; disposition by a qualified person/);
  assert.equal(body.split(`look-back ${report.hash}`).length - 1, 1);
});

test("a previously stored 154-measurement handoff survives native recovery", async () => {
  const { db, fake, issueId } = await fixture();
  const report = (
    await new LabService(db, new Jira(fake.transport)).panel(SITE, issueId)
  ).report!;
  const filler = Array.from(
    { length: 154 },
    (_, i) =>
      `M-${i} reading 0.${String(i).padStart(6, "0")} verdict still conforms`,
  ).join("\n");
  const payload: EvidenceHandoff = {
    version: 1,
    issueId,
    hash: report.hash,
    revision: "a".repeat(64),
    body: renderEvidenceComment({
      headline: "Remote",
      evidence: `${filler.repeat(5)}\nlook-back ${report.hash}`,
    }),
  };
  const receipt = handoffReceipt(payload);
  for (const property of handoffProperties(payload))
    fake.evidenceProperties.set(`${issueId}:${property.key}`, property.value);
  assert.deepEqual(
    await new Jira(fake.transport).evidenceHandoff(issueId, receipt),
    payload,
  );
  await db.saveEvidenceInput(SITE, issueId, {
    hash: report.hash, receipt, ...evidenceInput(payload.body),
  });
  const service = new LabService(db, new Jira(fake.transport));
  await service.run(SITE, issueId);
  const comments = fake.comments.get(issueId) ?? [];
  assert.equal(comments.length, 1);
  assert.ok(JSON.stringify(comments[0].body).length <= SUMMARY_LIMIT);
  assert.match(
    JSON.stringify(comments[0].body),
    new RegExp(`look-back ${report.hash}`),
  );
  assert.match(JSON.stringify(comments[0].body), /Look-back panel/);
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)?.length, 1);
  assert.deepEqual(
    (await service.panel(SITE, issueId)).evidence.find(
      (entry) => entry.hash === report.hash,
    )!.inputs,
    [
      {
        headline: "Remote",
        evidence: `${filler.repeat(5)}
look-back ${report.hash}`,
      },
    ],
  );
});

test("R8-D review: recovery never rewrites or deletes another app's marker comment", async () => {
  const { service, fake, issueId } = await fixture();
  await service.run(SITE, issueId);
  const own = fake.comments.get(issueId)![0];
  assert.equal(own.author.accountId, "self-app");
  const foreign = {
    id: "1",
    author: { accountType: "app", accountId: "other-app" },
    body: renderEvidenceComment({
      headline: "Other app",
      evidence: `look-back ${(await service.panel(SITE, issueId)).report!.hash}`,
    }),
  };
  fake.comments.get(issueId)!.unshift(foreign);
  const before = structuredClone(fake.comments.get(issueId)!);
  fake.requests.length = 0;
  await service.run(SITE, issueId);
  assert.deepEqual(fake.comments.get(issueId), before);
  assert.deepEqual(
    fake.requests.filter(
      (request) =>
        request.path.includes("/comment/") && request.method !== "GET",
    ),
    [],
  );
});

test("R8-D review: platform identity distinguishes our comment without a saved anchor", async () => {
  const { service, fake, issueId } = await fixture();
  const hash = (await service.panel(SITE, issueId)).report!.hash;
  const make = (id: string, accountId: string) => ({
    id,
    author: { accountType: "app", accountId },
    body: renderEvidenceComment({
      headline: accountId,
      evidence: `look-back ${hash}`,
    }),
  });
  fake.comments.set(issueId, [make("1", "other-app"), make("2", "self-app")]);
  const before = structuredClone(fake.comments.get(issueId)!);
  await service.run(SITE, issueId);
  assert.deepEqual(fake.comments.get(issueId), before);
});

test("R8-D root cause: two foreign-app comments with the same hash are never adopted", async () => {
  const { service, fake, db, issueId } = await fixture();
  const hash = (await service.panel(SITE, issueId)).report!.hash;
  const foreign = ["1", "2"].map((id) => ({
    id,
    author: { accountType: "app", accountId: "other-app" },
    body: renderEvidenceComment({
      headline: `Foreign ${id}`,
      evidence: `look-back ${hash}`,
    }),
  }));
  fake.comments.set(issueId, structuredClone(foreign));
  await service.run(SITE, issueId);
  await service.run(SITE, issueId);
  assert.deepEqual(fake.comments.get(issueId)!.slice(0, 2), foreign);
  assert.equal(fake.comments.get(issueId)!.length, 3);
  assert.equal((await db.getRun(SITE, issueId, hash))?.commentId, "30000");
  assert.equal(
    fake.evidenceProperties.size,
    0,
    "foreign bodies are not archived as trusted sources",
  );
});

for (const identity of [
  undefined,
  {},
  { accountType: "app", accountId: "" },
  { accountType: "app", accountId: "unknown" },
  { accountType: "atlassian", accountId: "person" },
]) {
  test(`R8-D root cause: unresolved platform identity ${JSON.stringify(identity)} fails closed before recovery or posting`, async () => {
    const { service, fake, db, issueId } = await fixture();
    const hash = (await service.panel(SITE, issueId)).report!.hash;
    fake.comments.set(
      issueId,
      ["1", "2"].map((id) => ({
        id,
        author: { accountType: "app", accountId: "self-app" },
        body: renderEvidenceComment({
          headline: id,
          evidence: `look-back ${hash}`,
        }),
      })),
    );
    const before = structuredClone(fake.comments.get(issueId));
    fake.appIdentity = identity;
    fake.requests.length = 0;
    await assert.rejects(service.run(SITE, issueId), /app.*identity/i);
    assert.deepEqual(fake.comments.get(issueId), before);
    assert.equal(
      fake.requests.filter(
        (r) => r.path.includes("/comment") && r.method !== "GET",
      ).length,
      0,
    );
    assert.equal(db.evidenceClaims.size, 0);
    assert.equal(fake.evidenceProperties.size, 0);
    fake.comments.set(issueId, []);
    await assert.rejects(service.run(SITE, issueId), /app.*identity/i);
    assert.equal(fake.commentSeq, 0);
  });
}

test("R8-D root cause: an unavailable identity retries and never authorizes an empty-search POST", async () => {
  const { service, fake, issueId } = await fixture();
  fake.identityStatus = 403;
  for (let i = 0; i < 2; i++)
    await assert.rejects(service.run(SITE, issueId), /403/);
  assert.equal(fake.commentSeq, 0);
  assert.equal(
    fake.requests.filter((r) => r.path === "/rest/api/3/myself").length,
    2,
  );
});

test("R8-D root cause: saved foreign ids from an earlier version cannot establish ownership", async () => {
  const { service, fake, db, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  const foreign = ["1", "2"].map((id) => ({
    id,
    author: { accountType: "app", accountId: "other-app" },
    body: renderEvidenceComment({
      headline: `Foreign ${id}`,
      evidence: `look-back ${report.hash}`,
    }),
  }));
  const own = {
    id: "3",
    author: { accountType: "app", accountId: "self-app" },
    body: renderEvidenceComment({
      headline: "Ours",
      evidence: `look-back ${report.hash}`,
    }),
  };
  fake.comments.set(issueId, [...structuredClone(foreign), own]);
  await db.saveRun(SITE, issueId, report, "1");
  await db.acknowledgeEvidencePost(SITE, issueId, report.hash, "1");
  await service.run(SITE, issueId);
  assert.deepEqual(fake.comments.get(issueId), [...foreign, own]);
  assert.equal((await db.getRun(SITE, issueId, report.hash))?.commentId, "3");
  assert.equal(fake.evidenceProperties.size, 0);
});

test("R8-D root cause: concurrent comment reads resolve platform identity only once", async () => {
  const fake = new FakeJira();
  const jira = new Jira(fake.transport);
  const issueId = "100";
  fake.issues.set(issueId, {
    id: issueId,
    key: "LAB-1",
    fields: {
      project: { id: "10000" },
      status: { name: "Open" },
      labels: [],
      issuelinks: [],
    },
  });
  await Promise.all([
    jira.evidenceComments(issueId),
    jira.evidenceComments(issueId),
    jira.findComment(issueId, "refusal"),
  ]);
  assert.equal(
    fake.requests.filter((r) => r.path === "/rest/api/3/myself").length,
    1,
  );
});

test("R8-D root cause: a warm Jira adapter never reuses another installation's identity", async () => {
  const { fake, service, issueId } = await fixture();
  const hash = (await service.panel(SITE, issueId)).report!.hash;
  fake.comments.set(
    issueId,
    ["self-app", "twin-app"].map((accountId) => ({
      id: accountId,
      author: { accountType: "app", accountId },
      body: renderEvidenceComment({
        headline: accountId,
        evidence: `look-back ${hash}`,
      }),
    })),
  );
  let installation = "first";
  const jira: Jira = Reflect.construct(Jira, [
    fake.transport,
    () => installation,
  ]);
  assert.deepEqual(
    (await jira.evidenceComments(issueId)).map((c) => c.id),
    ["self-app"],
  );
  installation = "second";
  fake.appIdentity = { accountType: "app", accountId: "twin-app" };
  assert.deepEqual(
    (await jira.evidenceComments(issueId)).map((c) => c.id),
    ["twin-app"],
  );
  installation = "first";
  assert.deepEqual(
    (await jira.evidenceComments(issueId)).map((c) => c.id),
    ["self-app"],
  );
  assert.equal(
    fake.requests.filter((r) => r.path === "/rest/api/3/myself").length,
    2,
  );
});

test("R8-D root cause: an acknowledged own comment whose marker was edited stays pending", async () => {
  const { service, fake, issueId } = await fixture();
  await service.run(SITE, issueId);
  fake.comments.get(issueId)![0].body = commentBody("Edited primary evidence");
  fake.requests.length = 0;
  await assert.rejects(service.run(SITE, issueId), /unknown outcome|pending/);
  assert.equal(fake.commentSeq, 1);
  assert.equal(
    fake.requests.filter(
      (r) => r.path.includes("/comment") && r.method !== "GET",
    ).length,
    0,
  );
});

function ownedEvidence(id: string, hash: string, text: string, ids: string[]) {
  return {
    id,
    author: { accountType: "app", accountId: "self-app" },
    body: {
      type: "doc",
      version: 1,
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Legacy" }] },
        {
          type: "codeBlock",
          content: [{ type: "text", text: `${text}\nlook-back ${hash}` }],
        },
        ...ids.map((account) => ({
          type: "paragraph",
          content: [
            { type: "text", text: "Confirmed by " },
            { type: "mention", attrs: { id: account } },
          ],
        })),
      ],
    },
  };
}

const ROWS_154 = Array.from(
  { length: 154 },
  (_, i) =>
    `M-${i} reading 0.${String(i).padStart(6, "0")} verdict still conforms`,
).join("\n");

test("R8-D round ten: 101 confirmers across owned comments and an oversized handoff survive recovery and show in the panel", async () => {
  const { db, fake, issueId } = await fixture();
  const report = (
    await new LabService(db, new Jira(fake.transport)).panel(SITE, issueId)
  ).report!;
  const ids = Array.from(
    { length: 101 },
    (_, i) => `fictional-c-${String(i).padStart(3, "0")}`,
  );
  fake.comments.set(issueId, [
    ownedEvidence("1", report.hash, "Legacy A", ids.slice(0, 50)),
    ownedEvidence("2", report.hash, "Legacy B", ids.slice(50, 100)),
  ]);
  const evidence = `${ROWS_154.repeat(5)}\nhttps://example.invalid/procedure\nlook-back ${report.hash}`;
  const payload: EvidenceHandoff = {
    version: 1,
    issueId,
    hash: report.hash,
    revision: "a".repeat(64),
    body: renderEvidenceComment({
      headline: "Remote",
      evidence,
      confirmedBy: ids[100],
    }),
  };
  const receipt = handoffReceipt(payload);
  for (const property of handoffProperties(payload))
    fake.evidenceProperties.set(`${issueId}:${property.key}`, property.value);
  await db.saveEvidenceInput(SITE, issueId, {
    hash: report.hash, receipt, ...evidenceInput(payload.body),
  });
  await db.saveEvidenceConfirmers(SITE, issueId, report.hash, [ids[100]]);
  const service = new LabService(db, new Jira(fake.transport));
  await service.run(SITE, issueId);
  const comments = fake.comments.get(issueId)!;
  assert.equal(comments.length, 1);
  assert.equal(comments[0].id, "1");
  const text = JSON.stringify(comments[0].body);
  assert.ok(text.length <= SUMMARY_LIMIT);
  assert.match(text, /Look-back panel/);
  assert.match(text, /available under your Jira access/);
  assert.match(text, /90 further confirmers were omitted from this comment/);
  assert.match(text, new RegExp(`look-back ${report.hash}`));
  assert.deepEqual(
    (await db.listEvidenceConfirmers(SITE, issueId)).map(
      (entry) => entry.accountId,
    ),
    ids,
  );
  const stored = (await service.panel(SITE, issueId)).evidence.find(
    (entry) => entry.hash === report.hash,
  )!;
  assert.deepEqual(stored.confirmers, ids);
  assert.deepEqual(stored.inputs, [{ headline: "Remote", evidence }]);
  assert.match(
    stored.computed!,
    /Computed evidence; disposition by a qualified person/,
  );
  const requests = fake.requests.length;
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)!.length, 1);
  assert.equal(
    fake.requests
      .slice(requests)
      .filter(
        (entry) => entry.method !== "GET" && entry.path.includes("/comment"),
      ).length,
    0,
  );
  assert.deepEqual(
    (await service.panel(SITE, issueId)).evidence.find(
      (entry) => entry.hash === report.hash,
    )!.confirmers,
    ids,
  );
});

test("R8-D round ten: legacy comment confirmers are in SQL before any owned comment is rewritten or deleted", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  await db.saveRun(SITE, issueId, report);
  fake.comments.set(issueId, [
    ownedEvidence("1", report.hash, "Legacy A", ["fictional-alice"]),
    ownedEvidence("2", report.hash, "Legacy B", ["fictional-bob"]),
  ]);
  const writes: string[] = [];
  await new LabService(
    db,
    new Jira(async (path, options) => {
      if (path.includes("/comment/") && options.method !== "GET") {
        writes.push(options.method);
        assert.deepEqual(
          (await db.listEvidenceConfirmers(SITE, issueId)).map(
            (entry) => entry.accountId,
          ),
          ["fictional-alice", "fictional-bob"],
        );
      }
      return fake.transport(path, options);
    }),
  ).run(SITE, issueId);
  assert.deepEqual(writes, ["PUT", "DELETE"]);
  assert.equal(fake.comments.get(issueId)!.length, 1);
  assert.deepEqual(
    (await service.panel(SITE, issueId)).evidence.find(
      (entry) => entry.hash === report.hash,
    )!.confirmers,
    ["fictional-alice", "fictional-bob"],
  );
});

test("R8-D round ten: a failed confirmer import leaves every owned comment untouched and retries", async () => {
  const { db, fake, service, issueId } = await fixture();
  const report = (await service.panel(SITE, issueId)).report!;
  await db.saveRun(SITE, issueId, report);
  const original = [
    ownedEvidence("1", report.hash, "Legacy A", ["fictional-alice"]),
    ownedEvidence("2", report.hash, "Legacy B", ["fictional-bob"]),
  ];
  fake.comments.set(issueId, structuredClone(original));
  const save = db.saveEvidenceConfirmers.bind(db);
  db.saveEvidenceConfirmers = async () => {
    throw new Error("confirmer import interrupted");
  };
  const requests = fake.requests.length;
  await assert.rejects(
    service.run(SITE, issueId),
    /confirmer import interrupted/,
  );
  assert.deepEqual(fake.comments.get(issueId), original);
  assert.equal(
    fake.requests
      .slice(requests)
      .filter(
        (entry) =>
          entry.path.includes("/comment") &&
          (entry.method === "PUT" || entry.method === "DELETE"),
      ).length,
    0,
  );
  db.saveEvidenceConfirmers = save;
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)!.length, 1);
  assert.deepEqual(
    (await db.listEvidenceConfirmers(SITE, issueId)).map(
      (entry) => entry.accountId,
    ),
    ["fictional-alice", "fictional-bob"],
  );
});

test("R8-D round ten: the panel keeps showing stored evidence after a policy switch", async () => {
  const { db, service, issueId } = await fixture();
  const report = (await service.run(SITE, issueId))!;
  await db.saveEvidenceConfirmers(SITE, issueId, report.hash, [
    "fictional-alice",
  ]);
  db.settings.set(SITE, { ...SETTINGS, policy: "linear" });
  const panel = await service.panel(SITE, issueId);
  assert.notEqual(panel.report!.hash, report.hash);
  assert.deepEqual(
    panel.evidence.map((entry) => entry.hash),
    [report.hash],
  );
  assert.deepEqual(panel.evidence[0].confirmers, ["fictional-alice"]);
  assert.match(panel.evidence[0].computed!, new RegExp(report.hash));
  assert.match(panel.evidence[0].computed!, /Policy: step/);
});

test("calculation upgrade revalidates saved evidence while preserving the legacy run", async () => {
  const { db, fake, service, issueId } = await fixture();
  const preview = (await service.panel(SITE, issueId)).report!;
  const legacy = { ...preview, hash: "8".repeat(64) };
  Reflect.deleteProperty(legacy, "calculationSemanticsVersion");
  await db.saveRun(SITE, issueId, legacy);
  const issue = fake.issues.get(issueId)!;
  issue.properties!["asfound-lookback"] = { hash: legacy.hash };

  const { report } = await service.panel(SITE, issueId);
  assert.equal(report!.hash, preview.hash);
  assert.notEqual(report!.hash, legacy.hash);
  assert.equal(report!.calculationSemanticsVersion, 2);
  assert.deepEqual(report!.counts, legacy.counts);

  const current = (await service.run(SITE, issueId))!;
  assert.equal(current.hash, report!.hash);
  const summary = issue.properties!["asfound-lookback"]!;
  assert.deepEqual(summary, { hash: current.hash });
  assert.deepEqual((await db.getRun(SITE, issueId, legacy.hash))?.report, legacy);
  assert.deepEqual((await db.getRun(SITE, issueId, current.hash))?.report, current);
});

async function untilDone(step: () => Promise<{ done: boolean }>) {
  for (let i = 0; i < 30; i++) if ((await step()).done) return;
  assert.fail("sample operation did not finish");
}

const STEP_COUNTS = {
  "mass-v2": [42, 4, 11],
  "mass-v3": [49, 8, 8],
  thermal: [21, 4, 0],
} as const;

for (const [seeded, target] of [
  ["mass-v2", "mass-v3"],
  ["mass-v3", "mass-v2"],
] as const)
  test(`R9 a site seeded with ${seeded} refuses to mix in ${target}; Reset then Create gives ${target}'s counts`, async () => {
    const db = new MemoryNotebook();
    db.settings.set(SITE, SETTINGS);
    const jira = new Jira(new FakeJira().transport);
    const old = new LabService(db, jira, SAMPLES[seeded]);
    await untilDone(() => old.createSample(SITE));
    const service = new LabService(
      db,
      jira,
      SAMPLES[target],
    );
    const before = await db.listRecords(SITE);
    await assert.rejects(
      service.createSample(SITE, SAMPLES[target]),
      /records of another sample\. Reset sample lab/,
    );
    assert.deepEqual(await db.listRecords(SITE), before);
    await untilDone(() => service.resetSample(SITE));
    assert.deepEqual(await db.listRecords(SITE), []);
    assert.deepEqual(await db.listMeasurements(SITE), []);
    await untilDone(() => service.createSample(SITE));
    const failure = (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLES[target].failureId,
    )!;
    const report = (await service.run(SITE, failure.issueId!))!;
    assert.deepEqual(
      [
        report.counts["still conforms"],
        report.counts["now fails"],
        report.counts.indeterminate,
      ],
      STEP_COUNTS[target],
    );
  });

test("R9 thermal Create names its own failure item and gives its counts", async () => {
  const db = new MemoryNotebook();
  db.settings.set(SITE, SETTINGS);
  const service = new LabService(
    db,
    new Jira(new FakeJira().transport),
    SAMPLES.thermal,
  );
  await untilDone(() => service.createSample(SITE));
  const records = await db.listRecords(SITE);
  assert.ok(
    !records.some(
      (entry) => entry.record.data.id === SAMPLES["mass-v2"].failureId,
    ),
  );
  const failure = records.find(
    (entry) => entry.record.data.id === "CAL-PRT-OCT-FAILED",
  )!;
  assert.equal(failure.record.kind, "calibration");
  if (failure.record.kind === "calibration") {
    assert.equal(failure.record.data.instrumentId, "REF-PRT");
    assert.equal(failure.record.data.link, "offset");
  }
  const report = (await service.run(SITE, failure.issueId!))!;
  assert.deepEqual(
    [
      report.counts["still conforms"],
      report.counts["now fails"],
      report.counts.indeterminate,
    ],
    STEP_COUNTS.thermal,
  );
});

test("R9 an id shared between samples always names identical content", () => {
  const contents = new Map<string, string>();
  for (const sample of Object.values(SAMPLES)) {
    const lab = sample.lab();
    for (const [key, value] of [
      ...sampleRecords(sample).map(
        (record) => [`${record.kind}:${record.data.id}`, record.data] as const,
      ),
      ...lab.measurements.map((row) => [`measurement:${row.id}`, row] as const),
      ...(lab.checks ?? []).map((row) => [`check:${row.id}`, row] as const),
    ]) {
      const text = canonical(value);
      assert.equal(contents.get(key) ?? text, text, key);
      contents.set(key, text);
    }
  }
  assert.equal(
    new Set(Object.values(SAMPLES).map((sample) => sample.failureId)).size,
    3,
  );
});

/** The old build's Create is interrupted by a lost create response on its seventh item. */
async function interruptedV2(fake: FakeJira, db: MemoryNotebook) {
  db.settings.set(SITE, SETTINGS);
  const jira = new Jira(fake.transport);
  const old = new LabService(
    db,
    jira,
    SAMPLES["mass-v2"],
  );
  for (let i = 0; i < 6; i++) await old.createSample(SITE);
  fake.ambiguousCreate = true;
  await assert.rejects(old.createSample(SITE), /response interrupted/);
  const pending = (await db.listRecords(SITE)).filter(
    (entry) => !entry.issueId && !entry.ready,
  );
  assert.equal(pending.length, 1);
  return jira;
}

async function assertV3Created(service: LabService, db: MemoryNotebook) {
  await untilDone(() => service.createSample(SITE));
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const report = (await service.run(SITE, failure.issueId!))!;
  assert.deepEqual(
    [
      report.counts["still conforms"],
      report.counts["now fails"],
      report.counts.indeterminate,
    ],
    STEP_COUNTS["mass-v3"],
  );
}

test("after the default changes, resuming an identifiable mass-v2 sample recovers a lost work-item response", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const jira = await interruptedV2(fake, db);
  const service = new LabService(db, jira);
  const sample = sampleOf(await db.listRecords(SITE));
  assert.equal(sample, SAMPLES["mass-v2"]);
  const created = new Set(fake.issues.keys());
  await untilDone(() => service.createSample(SITE, sample));
  assert.ok([...created].every((id) => fake.issues.has(id)));
  assert.equal(fake.issues.size, sampleRecords(sample).length);
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  const report = (await service.run(SITE, failure.issueId!))!;
  const explicit = await fixture();
  assert.deepEqual(counts(report), STEP_COUNTS["mass-v2"]);
  assert.equal(
    report.hash,
    (await explicit.service.run(SITE, explicit.issueId))!.hash,
  );
});

test("R9 after the flip, Create and Reset recover an old-sample create whose response was lost", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, await interruptedV2(fake, db));
  await assert.rejects(
    service.createSample(SITE, SAMPLES["mass-v3"]),
    /records of another sample\. Reset sample lab/,
  );
  assert.ok((await db.listRecords(SITE)).every((entry) => entry.issueId));
  await untilDone(() => service.resetSample(SITE));
  assert.equal(fake.issues.size, 0);
  await assertV3Created(service, db);
  assert.equal(
    fake.issues.size,
    sampleRecords(SAMPLES["mass-v3"]).length + SAMPLES["mass-v3"].events.length,
  );
});

test("R9 Reset keeps a create intent when Jira search cannot prove what happened", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(
    db,
    await interruptedV2(fake, db),
    SAMPLES["mass-v3"],
    [],
  );
  const mapped = new Set(
    (await db.listRecords(SITE)).map((entry) => entry.issueId),
  );
  for (const id of [...fake.issues.keys()])
    if (!mapped.has(id)) fake.issues.delete(id);
  const records = await db.listRecords(SITE);
  await assert.rejects(service.resetSample(SITE), /unknown outcome.*retry Reset/i);
  assert.deepEqual(await db.listRecords(SITE), records);
  assert.equal(fake.issues.size, 6);
});

test("R9 Reset waits for a lost create to appear in Jira search before deleting it", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(
    db,
    await interruptedV2(fake, db),
    SAMPLES["mass-v3"],
    [],
  );
  fake.hiddenSearch = true;
  const records = await db.listRecords(SITE);
  await assert.rejects(service.resetSample(SITE), /unknown outcome.*retry Reset/i);
  assert.deepEqual(await db.listRecords(SITE), records);
  assert.equal(fake.issues.size, 7);
  fake.hiddenSearch = false;
  await untilDone(() => service.resetSample(SITE));
  assertResetClean(db, fake);
});

test("confirmed reset can recover a pending create when a previous mapping was deleted", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const jira = await interruptedV2(fake, db);
  const service = new LabService(db, jira, SAMPLES["mass-v2"]);
  const generation = (await db.getSampleOperation(SITE, true))!;
  const records = await db.listRecords(SITE);
  const deleted = records.find((entry) => entry.issueId)!.issueId!;
  assert(fake.issues.delete(deleted));
  const user = {
    issue: (id: string) => jira.issue(id),
    async requirePermission(project: string, permission: string) {
      assert.equal(project, SETTINGS.projectId);
      assert.equal(permission, "BROWSE_PROJECTS");
    },
  };
  const verify = async (settings: SiteSettings, current: MappedRecord[]) => {
    const access = await authorizeLabRead(
      { listRecords: async () => current }, user, SITE, settings,
      undefined, false, async (id) => id === deleted,
    );
    return access.records.length !== current.length;
  };
  const reset = () => service.resetSample(SITE, { generation }, verify);
  fake.hiddenSearch = true;
  await assert.rejects(reset(), /unknown outcome.*retry Reset/i);
  assert.deepEqual(await db.listRecords(SITE), records);
  assert.equal(await db.isResetting(SITE), false);

  fake.hiddenSearch = false;
  const started = await reset();
  assert(!started.done);
  await untilDone(() => service.resetSample(SITE, { operation: started.operation }, verify));
  assertResetClean(db, fake);
});

function counts(report: LookBackReport) {
  return [
    report.counts["still conforms"],
    report.counts["now fails"],
    report.counts.indeterminate,
  ];
}

/** Nothing of a reset sample remains in SQL or Jira for the site. */
function assertResetClean(db: MemoryNotebook, fake: FakeJira) {
  assert.equal(fake.issues.size, 0);
  assert.equal(db.records.get(SITE)?.length ?? 0, 0);
  assert.equal(db.measurements.get(SITE)?.length ?? 0, 0);
  assert.equal(db.checks.get(SITE)?.length ?? 0, 0);
  for (const map of [
    db.runs,
    db.results,
    db.containment,
    db.eventSetups,
    db.evidenceInputs,
    db.evidenceConfirmers,
  ] as Map<string, unknown>[])
    assert.deepEqual(
      [...map.keys()].filter((key) => key.startsWith(`${SITE}:`)),
      [],
    );
}

test("Create without a choice seeds mass-v3 and its dated work items", async () => {
  const sample = SAMPLES["mass-v3"];
  assert.equal(DEFAULT_SAMPLE, sample);
  assert.equal(SELECTABLE_SAMPLES[0], "mass-v3");
  assert.equal(SAMPLES.thermal.name, "Sterilisation temperature chain (fictional)");
  assert.doesNotMatch(SAMPLES["mass-v2"].name, /review/i);
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const jira = new Jira(fake.transport);
  const service = new LabService(db, jira);
  await untilDone(() => service.createSample(SITE));
  const records = await db.listRecords(SITE);
  assert.equal(sampleOf(records), sample);
  assert.equal(records.length, sampleRecords(sample).length);
  const failure = records.find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  const report = (await service.run(SITE, failure.issueId!))!;
  assert.deepEqual(counts(report), STEP_COUNTS["mass-v3"]);
  const context = await service.investigationContext(
    SITE,
    failure.issueId!,
    (id) => jira.issue(id),
  );
  assert.deepEqual(
    context.onsetCandidates.map((entry) => entry.date),
    sample.events
      .filter((event) => event.linkedTo === undefined)
      .map((event) => event.at),
  );
});

for (const mode of ["jira", "forge-storage"] as const)
  test(`R12 the default service reads and resets an existing thermal sample (${mode})`, async () => {
    const db = new MemoryNotebook();
    db.settings.set(SITE, { ...SETTINGS, recordsMode: mode });
    const fake = new FakeJira();
    const jira = new Jira(fake.transport);
    const previous = new LabService(db, jira, SAMPLES.thermal);
    await untilDone(() => previous.createSample(SITE));
    const service = new LabService(db, jira);
    const records = await db.listRecords(SITE);
    assert.equal(sampleOf(records), SAMPLES.thermal);
    assert.ok(
      !records.some((entry) =>
        sampleRecords(SAMPLES["mass-v2"]).some(
          (record) => record.data.id === entry.record.data.id,
        ),
      ),
    );
    const failure = records.find(
      (entry) => entry.record.data.id === SAMPLES.thermal.failureId,
    )!;
    assert(records.every(({ ready }) => ready));
    assert(!fake.requests.some(({ path }) => path.includes("/properties/asfound-notebook")));
    const report = (await service.run(SITE, failure.issueId!))!;
    assert.deepEqual(counts(report), STEP_COUNTS.thermal);
    const reader = new LabService(db, jira);
    const panel = await reader.panel(SITE, failure.issueId!);
    assert.equal(panel.report?.failure.instrumentId, "REF-PRT");
    assert.equal(panel.report?.hash, report.hash);
    const context = await reader.investigationContext(
      SITE,
      failure.issueId!,
      (id) => jira.issue(id),
    );
    assert.deepEqual(
      context.onsetCandidates.map((c) => [c.date, c.dateSource, c.summary]),
      SAMPLE_THERMAL_EVENTS.map((e) => [e.at, "asfound-event", e.summary]),
    );
    const deviation = SAMPLE_THERMAL_EVENTS.find(
      (e) => e.kind === "deviation",
    )!;
    const preview = await reader.whatIf(SITE, failure.issueId!, {
      pinnedOnset: deviation.at,
    });
    assert.equal(preview.saved, false);
    assert.ok(
      preview.report.counts["still conforms"] > report.counts["still conforms"],
    );
    await service.configure(
      SITE,
      { ...SETTINGS, recordsMode: mode, policy: "linear" },
      mode,
      settingsVersion({ ...SETTINGS, recordsMode: mode }),
    );
    assert.deepEqual(
      counts((await reader.run(SITE, failure.issueId!))!),
      [21, 1, 3],
    );
    await untilDone(() => service.resetSample(SITE));
    assertResetClean(db, fake);
  });

for (const [seeded, target] of [
  ["mass-v2", "thermal"],
  ["thermal", "mass-v2"],
] as const)
  test(`R12 when thermal was offered, Reset was required to switch from ${seeded} to ${target}`, async () => {
    const db = new MemoryNotebook();
    const fake = new FakeJira();
    const service = new LabService(
      db,
      new Jira(fake.transport),
      SAMPLES["mass-v2"],
      ["thermal"],
    );
    await untilDone(() => service.createSample(SITE, SAMPLES[seeded]));
    const seededFailure = (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLES[seeded].failureId,
    )!;
    const seededReport = (await service.run(SITE, seededFailure.issueId!))!;
    assert.deepEqual(counts(seededReport), STEP_COUNTS[seeded]);
    await assertNativeContainment(
      db,
      fake,
      service,
      seededFailure.issueId!,
      seededReport,
    );
    assert.ok(
      [...db.containment.keys()].some((key) => key.startsWith(`${SITE}:`)),
    );
    const before = await db.listRecords(SITE);
    const creates = fake.creates;
    await assert.rejects(
      service.createSample(SITE, SAMPLES[target]),
      /records of another sample\. Reset sample lab/,
    );
    assert.deepEqual(await db.listRecords(SITE), before);
    assert.equal(fake.creates, creates);
    await untilDone(() => service.resetSample(SITE));
    assertResetClean(db, fake);
    await untilDone(() => service.createSample(SITE, SAMPLES[target]));
    const failure = (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLES[target].failureId,
    )!;
    assert.deepEqual(
      counts((await service.run(SITE, failure.issueId!))!),
      STEP_COUNTS[target],
    );
  });

test("R12 while thermal is offered, Create recovers the lost thermal response before Reset", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(
    db,
    new Jira(fake.transport),
    SAMPLES["mass-v2"],
    ["thermal"],
  );
  for (let i = 0; i < 4; i++) await service.createSample(SITE, SAMPLES.thermal);
  fake.ambiguousCreate = true;
  await assert.rejects(
    service.createSample(SITE, SAMPLES.thermal),
    /response interrupted/,
  );
  await assert.rejects(service.resetSample(SITE), /unknown outcome/);
  assert.equal(
    (await db.listRecords(SITE)).filter((entry) => !entry.issueId).length,
    1,
  );
  await untilDone(() => service.createSample(SITE, SAMPLES.thermal));
  assert.equal(
    fake.issues.size,
    sampleRecords(SAMPLES.thermal).length + SAMPLE_THERMAL_EVENTS.length,
  );
  await untilDone(() => service.resetSample(SITE));
  assertResetClean(db, fake);
});

for (const lost of [false, true])
  test(`with thermal hidden, the default service still runs and resets a thermal site${lost ? " with a lost create" : ""}`, async () => {
    const db = new MemoryNotebook();
    const fake = new FakeJira();
    const jira = new Jira(fake.transport);
    const before = new LabService(
      db,
      jira,
      SAMPLES["mass-v2"],
      ["thermal"],
    );
    await untilDone(() => before.createSample(SITE, SAMPLES.thermal));
    const removed = new LabService(db, jira, SAMPLES["mass-v3"], ["mass-v2"]);
    const failure = (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLES.thermal.failureId,
    )!;
    assert.deepEqual(
      counts((await removed.run(SITE, failure.issueId!))!),
      STEP_COUNTS.thermal,
    );
    if (lost) {
      await untilDone(() => removed.resetSample(SITE));
      for (let i = 0; i < 4; i++)
        await before.createSample(SITE, SAMPLES.thermal);
      fake.ambiguousCreate = true;
      await assert.rejects(
        before.createSample(SITE, SAMPLES.thermal),
        /response interrupted/,
      );
      const records = await db.listRecords(SITE);
      fake.hiddenSearch = true;
      await assert.rejects(removed.resetSample(SITE), /unknown outcome.*retry Reset/i);
      assert.deepEqual(await db.listRecords(SITE), records);
      assert.equal(fake.issues.size, 5);
      fake.hiddenSearch = false;
    }
    await untilDone(() => removed.resetSample(SITE));
    assertResetClean(db, fake);
    await untilDone(() => removed.createSample(SITE));
    assert.equal(sampleOf(await db.listRecords(SITE)), SAMPLES["mass-v3"]);
  });

test("R12 thermal shares no record, label, row, lot, event or failure id with either mass sample", () => {
  const keys = (sample: Sample) => {
    const lab = sample.lab();
    return new Set([
      ...sampleRecords(sample).map(
        (record) => `${record.kind}:${record.data.id}`,
      ),
      ...lab.measurements.map((row) => `measurement:${row.id}`),
      ...lab.measurements.map((row) => `lot:${row.lot}`),
      ...(lab.checks ?? []).map((row) => `check:${row.id}`),
      ...sample.events.map((event) => `event:${event.id}`),
      `failure:${sample.failureId}`,
    ]);
  };
  const thermal = keys(SAMPLES.thermal);
  for (const mass of [SAMPLES["mass-v2"], SAMPLES["mass-v3"]])
    assert.deepEqual(
      [...keys(mass)].filter((key) => thermal.has(key)),
      [],
    );
  assert.deepEqual(SAMPLES["mass-v3"].events, SAMPLE_V3_EVENTS);
  assert.deepEqual(SAMPLES.thermal.events, SAMPLE_THERMAL_EVENTS);
  assert.deepEqual(SAMPLES["mass-v2"].events, []);
});

test("R10 preview changes the actual failed observation and performs no mutation", async () => {
  const { db, fake, service, issueId } = await fixture();
  const before = structuredClone({
    records: db.records,
    checks: db.checks,
    runs: db.runs,
  });
  const start = fake.requests.length;
  const preview = await service.whatIf(SITE, issueId, { error: 0 });
  assert.equal(preview.saved, false);
  assert.equal(preview.report.failure.asFound, 0);
  assert.notEqual(
    preview.report.hash,
    (await service.panelUnderLease(SITE, issueId)).report!.hash,
  );
  assert.deepEqual(
    {
      records: db.records,
      checks: db.checks,
      runs: db.runs,
    },
    before,
  );
  assert.equal(db.leases.size, 0);
  assert.ok(fake.requests.slice(start).every((r) => r.method === "GET"));
});

test("R10 context prefers event then due then created and reads each linked item as the user", async () => {
  const { db, fake, service, issueId } = await fixture();
  const root = (await db.listRecords(SITE)).find(
    (r) => r.record.kind === "instrument" && r.record.data.id === "REF-100G",
  )!;
  const standard = fake.issues.get(root.issueId!)!;
  const dates = [
    "2026-10-02T00:00:00.000Z",
    "2026-10-03T00:00:00.000Z",
    "2026-10-04T00:00:00.000Z",
  ];
  for (let i = 0; i < 3; i++) {
    const id = String(90000 + i);
    const item = structuredClone(standard);
    item.id = id;
    item.key = `LAB-${90 + i}`;
    Object.assign(item.fields, {
      summary: `Fictional event ${i}`,
      created: dates[2].replace("Z", "+0000"),
      duedate: i < 2 ? dates[1].slice(0, 10) : undefined,
    });
    item.properties =
      i === 0
        ? ({
            "asfound-event": { version: 1, at: dates[0] },
          } as JiraIssue["properties"])
        : {};
    fake.issues.set(id, item);
    standard.fields.issuelinks.push({
      type: { id: SETTINGS.linkTypeId },
      inwardIssue: { id },
    });
  }
  const seen: string[] = [];
  const context = await service.investigationContext(
    SITE,
    issueId,
    async (id: string) => {
      seen.push(id);
      return fake.issues.get(id)!;
    },
  );
  assert.deepEqual(
    context.onsetCandidates.map((c: { date: string }) => c.date),
    [dates[0], dates[1], dates[2].replace("Z", "+00:00")],
  );
  assert.deepEqual(
    context.onsetCandidates.map((c: { dateSource: string }) => c.dateSource),
    ["asfound-event", "due date", "created"],
  );
  assert.ok(["90000", "90001", "90002"].every((id) => seen.includes(id)));
  await assert.rejects(
    service.investigationContext(SITE, issueId, async () => {
      throw new Error("Hidden context");
    }),
    /Hidden context/,
  );
});

test("R12 graph item ids merge with Jira links under the same rules, deduplicated and marked by source", async () => {
  const { db, fake, service, issueId } = await fixture();
  const records = await db.listRecords(SITE);
  const root = records.find(
    (r) => r.record.kind === "instrument" && r.record.data.id === "REF-100G",
  )!;
  const standard = fake.issues.get(root.issueId!)!;
  const add = (id: string, key: string, at: string, project?: string) => {
    const item = structuredClone(standard);
    item.id = id;
    item.key = key;
    Object.assign(item.fields, {
      summary: `Fictional context ${key}`,
      duedate: undefined,
    });
    if (project) item.fields.project = { id: project };
    item.properties = {
      "asfound-event": { version: 1, at },
    } as JiraIssue["properties"];
    fake.issues.set(id, item);
  };
  add("91000", "LAB-910", "2026-10-02T00:00:00.000Z");
  add("91001", "LAB-911", "2026-10-03T00:00:00.000Z");
  add("91002", "LAB-912", "2026-10-04T00:00:00.000Z", "99999");
  add("91003", "LAB-913", "2030-01-01T00:00:00.000Z");
  standard.fields.issuelinks.push({
    type: { id: SETTINGS.linkTypeId },
    inwardIssue: { id: "91000" },
  });
  const seen: string[] = [];
  const read = async (id: string) => {
    seen.push(id);
    return fake.issues.get(id)!;
  };
  const linkOnly = await service.investigationContext(SITE, issueId, read);
  assert.deepEqual(
    linkOnly.onsetCandidates.map((c) => [c.issueKey, c.source]),
    [["LAB-910", "jira-link"]],
  );
  seen.length = 0;
  const merged = await service.investigationContext(
    SITE,
    issueId,
    read,
    undefined,
    ["91000", "91001", "91002", "91003", issueId, root.issueId!],
  );
  assert.deepEqual(
    merged.onsetCandidates.map((c) => [c.issueKey, c.dateSource, c.source]),
    [
      ["LAB-910", "asfound-event", "jira-link"],
      ["LAB-911", "asfound-event", "teamwork-graph"],
    ],
  );
  assert.equal(seen.filter((id) => id === "91000").length, 1);
  assert.ok(["91001", "91002", "91003"].every((id) => seen.includes(id)));
  assert.ok(!seen.includes(issueId));
  assert.deepEqual(merged.checkProposals, linkOnly.checkProposals);
});

test("R12 graph source labels keep direct precedence and restricted graph items stay hidden", async () => {
  const { db, fake, service, issueId } = await fixture();
  const records = await db.listRecords(SITE);
  const root = records.find(
    (entry) =>
      entry.record.kind === "instrument" && entry.record.data.id === "REF-100G",
  )!;
  const standard = fake.issues.get(root.issueId!)!;
  const add = (id: string, key: string, at: string, project?: string) => {
    const item = structuredClone(standard);
    item.id = id;
    item.key = key;
    Object.assign(item.fields, {
      summary: `Fictional graph source ${key}`,
      duedate: undefined,
    });
    if (project) item.fields.project = { id: project };
    item.properties = {
      "asfound-event": { version: 1, at },
    } as JiraIssue["properties"];
    fake.issues.set(id, item);
  };
  add("94000", "LAB-940", "2026-10-02T00:00:00.000Z");
  add("94001", "LAB-941", "2026-10-03T00:00:00.000Z");
  add("94002", "LAB-942", "2026-10-04T00:00:00.000Z");
  add("94003", "LAB-943", "2026-10-05T00:00:00.000Z", "99999");
  add("94004", "LAB-944", "2026-10-06T00:00:00.000Z");
  standard.fields.issuelinks.push({
    type: { id: SETTINGS.linkTypeId },
    inwardIssue: { id: "94000" },
  });
  const read = async (id: string) => {
    if (id === "94004") throw new JiraError(403, "Fictional restricted graph item");
    return fake.issues.get(id)!;
  };
  const context = await service.investigationContext(
    SITE,
    issueId,
    read,
    undefined,
    ["94000", "94001", "94002", "94003", "94004"],
    {
      "94000": "two-hops",
      "94001": "same-parent",
      "94002": "two-hops",
      "94003": "same-parent",
      "94004": "linked",
    },
  );
  assert.deepEqual(
    context.onsetCandidates.map((candidate) => [
      candidate.issueKey,
      candidate.source,
      candidate.graphSource,
    ]),
    [
      ["LAB-940", "jira-link", undefined],
      ["LAB-941", "teamwork-graph", "same-parent"],
      ["LAB-942", "teamwork-graph", "two-hops"],
    ],
  );
  assert.equal(context.graphSkipped, 1);
});

test("R12 mass-v3 sample has exactly one dated two-hop clue that only Teamwork Graph finds", async () => {
  const db = new MemoryNotebook();
  db.settings.set(SITE, { ...SETTINGS, recordsMode: "jira" });
  const fake = new FakeJira();
  const jira = new Jira(fake.transport);
  const service = new LabService(db, jira, SAMPLES["mass-v3"]);
  await untilDone(() => service.createSample(SITE));
  const records = await db.listRecords(SITE);
  const failure = records.find(
    (entry) => entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const standard = records.find(
    (entry) =>
      entry.record.kind === "instrument" && entry.record.data.id === "REF-100G",
  )!;
  const read = (id: string) => jira.issue(id);
  const linkOnly = await service.investigationContext(SITE, failure.issueId!, read);
  assert.equal(linkOnly.onsetCandidates.length, 3);
  assert.ok(
    linkOnly.onsetCandidates.every(
      (candidate) =>
        candidate.source === "jira-link" && candidate.graphSource === undefined,
    ),
  );
  const discovery = await discoverIssueIds(fakeTeamworkGraph(fake), standard.issueId!);
  assert.equal(discovery.hierarchyUnavailable, false);
  const merged = await service.investigationContext(
    SITE,
    failure.issueId!,
    read,
    undefined,
    discovery.candidates.map((candidate) => candidate.issueId),
    Object.fromEntries(
      discovery.candidates.map((candidate) => [
        candidate.issueId,
        candidate.relation,
      ]),
    ),
  );
  const graphOnly = merged.onsetCandidates.filter(
    (candidate) => candidate.source === "teamwork-graph",
  );
  assert.equal(graphOnly.length, 1);
  const clue = SAMPLE_V3_EVENTS.find((event) => event.linkedTo !== undefined)!;
  assert.equal(clue.linkedTo, SAMPLE_V3_EVENTS[1].id);
  assert.equal(graphOnly[0].summary, clue.summary);
  assert.equal(graphOnly[0].date, clue.at);
  assert.equal(graphOnly[0].date, "2026-07-14T09:00:00.000Z");
  assert.equal(graphOnly[0].graphSource, "two-hops");
  assert.equal(
    merged.onsetCandidates.filter((candidate) => candidate.source === "jira-link")
      .length,
    3,
  );
  const tagIssue = [...fake.issues.values()].find(
    (issue) => issue.fields.summary === SAMPLE_V3_EVENTS[1].summary,
  )!;
  const sibling = [...fake.issues.values()].find(
    (issue) => issue.fields.summary === clue.summary,
  )!;
  assert.ok(
    tagIssue.fields.issuelinks.some(
      (link) =>
        link.outwardIssue?.id === sibling.id ||
        link.inwardIssue?.id === sibling.id,
    ),
  );
  assert.ok(
    !sibling.fields.issuelinks.some(
      (link) =>
        link.outwardIssue?.id === standard.issueId ||
        link.inwardIssue?.id === standard.issueId,
    ),
  );
});

test("R12 graph reads stay within 200 items, run in bounded parallel chunks and skip unreadable graph items", async (t) => {
  const { db, fake, service, issueId } = await fixture();
  const records = await db.listRecords(SITE);
  const root = records.find(
    (r) => r.record.kind === "instrument" && r.record.data.id === "REF-100G",
  )!;
  const standard = fake.issues.get(root.issueId!)!;
  const add = (id: string, linked: boolean) => {
    const item = structuredClone(standard);
    item.id = id;
    item.key = `LAB-${id}`;
    Object.assign(item.fields, { summary: `Fictional ${id}` });
    item.properties = {
      "asfound-event": { version: 1, at: "2026-10-02T00:00:00.000Z" },
    } as JiraIssue["properties"];
    fake.issues.set(id, item);
    if (linked)
      standard.fields.issuelinks.push({
        type: { id: SETTINGS.linkTypeId },
        inwardIssue: { id },
      });
  };
  for (let i = 0; i < 190; i++) add(String(92000 + i), true);
  const graph = Array.from({ length: 30 }, (_, i) => String(93000 + i));
  graph.forEach((id) => add(id, false));
  const lab = new Set(records.map((r) => r.issueId));
  let active = 0;
  let peak = 0;
  const reads: string[] = [];
  const read = async (id: string) => {
    if (!lab.has(id)) reads.push(id);
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    if (id === "93001") throw new JiraError(404, "Fictional missing item");
    if (id === "93002") throw new JiraError(403, "Fictional hidden item");
    return fake.issues.get(id)!;
  };
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const investigate = async (graphIssueIds?: string[]) => {
    const started = Date.now();
    let settled = false;
    const running = service.investigationContext(
      SITE,
      issueId,
      read,
      undefined,
      graphIssueIds,
    ).finally(() => { settled = true; });
    const advanceClock = async () => {
      while (!settled && Date.now() - started < 5000) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (!settled) t.mock.timers.tick(5);
      }
      assert.ok(settled && Date.now() - started < 5000);
    };
    const [result] = await Promise.all([running, advanceClock()]);
    return result;
  };
  const context = await investigate(graph);
  assert.equal(reads.length, 200);
  assert.ok(peak > 1 && peak <= 10, `peak ${peak}`);
  assert.equal(context.graphSkipped, 22);
  assert.equal(
    context.onsetCandidates.filter((c) => c.source === "teamwork-graph").length,
    8,
  );
  assert.equal(
    context.onsetCandidates.filter((c) => c.source === "jira-link").length,
    190,
  );
  assert.equal(
    (await investigate()).graphSkipped,
    undefined,
  );
  await assert.rejects(
    service.investigationContext(
      SITE,
      issueId,
      async (id) => {
        if (id === "93000") throw new JiraError(500, "Fictional outage");
        return fake.issues.get(id)!;
      },
      undefined,
      ["93000"],
    ),
    /Fictional outage/,
  );
});

test("R10 accepts the stored full proposal, persists source and reruns idempotently", async () => {
  const { db, fake, service, issueId } = await fixture();
  const snapshot = await service.snapshot(SITE);
  const instrument = snapshot.records.find(
    (r) => r.record.kind === "instrument" && r.record.data.id === "BAL-01",
  )!;
  const proposal = {
    instrumentId: "BAL-01",
    referenceId: "REF-B",
    at: "2026-11-18T00:00:00.000Z",
    value: 0,
    U: 0.2,
    k: 2,
    lower: -1,
    upper: 1,
    point: 100000,
    source: "fictional virtual balance",
  };
  const item = fake.issues.get(instrument.issueId!)!;
  item.fields.labels.push("asfound-check-proposal");
  Object.assign(item.properties!, { "asfound-check-proposal": proposal });
  const hash = createHash("sha256").update(canonical(proposal)).digest("hex");
  const authorized: string[] = [];
  const accept = () =>
    service.acceptCheckProposal(
      SITE,
      issueId,
      instrument.issueId!,
      snapshot.revision,
      hash,
      undefined,
      async (id: string) => {
        authorized.push(id);
      },
    );
  const result = await accept();
  assert.equal(result.report.hash, (await service.run(SITE, issueId))!.hash);
  assert.ok(
    authorized.includes(issueId) && authorized.includes(instrument.issueId!),
  );
  const stored = (await db.listChecks(SITE)).filter(
    (c) => c.id === `check-${hash}`,
  );
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0], { id: `check-${hash}`, ...proposal });
  assert.equal((await accept()).report.hash, result.report.hash);
  assert.equal(
    (await db.listChecks(SITE)).filter((c) => c.id === `check-${hash}`).length,
    1,
  );
  assert.deepEqual(
    item.properties![
      "asfound-check-proposal" as keyof NonNullable<JiraIssue["properties"]>
    ],
    proposal,
  );
});

async function proposalFixture(
  mode: SiteSettings["recordsMode"] = "jira",
  sample: Sample = SAMPLES["mass-v2"],
  creationPending: boolean | "optional" = false,
) {
  const app = await fixture(mode, sample, creationPending);
  const snapshot = await app.service.snapshot(SITE);
  const instrument = snapshot.records.find(
    (r) => r.record.kind === "instrument" && r.record.data.id === "BAL-01",
  )!;
  assert.ok(instrument.issueId, "BAL-01 has a mapped proposal work item");
  const proposal = {
    instrumentId: "BAL-01",
    referenceId: "REF-B",
    at: "2026-11-18T00:00:00.000Z",
    value: 0,
    U: 0.2,
    k: 2,
    lower: -1,
    upper: 1,
    point: 100000,
    source: "fictional virtual balance",
  };
  const item = app.fake.issues.get(instrument.issueId!)!;
  item.fields.labels.push("asfound-check-proposal");
  item.properties!["asfound-check-proposal"] = proposal;
  const hash = createHash("sha256").update(canonical(proposal)).digest("hex");
  return { ...app, snapshot, instrument, proposal, item, hash };
}

for (const setup of ["skipped", "denied"] as const)
  test(`scheduled evidence, check acceptance and policy changes work with optional setup ${setup}`, async (t) => {
    const app = await proposalFixture("jira", DEFAULT_SAMPLE, "optional");
    const { db, fake, service, issueId, instrument, snapshot, hash } = app;
    assert.equal((await fixtureHoldState(db)).state?.hold, undefined);
    if (setup === "denied") {
      const jira = new Jira(fake.transport);
      t.mock.method(jira, "setContainment", async () => { throw new Error("Denied optional write"); });
      const resumed = new LabService(db, jira);
      const request = { operation: (await db.getSampleOperation(SITE, true))!, optionalSetup: true };
      await assert.rejects(untilDone(() => resumed.createSample(SITE, undefined, request)), /Denied optional write/);
    }
    assert.equal(await db.isSampleCreating(SITE), false);
    await service.reconcile(SITE);
    const report = (await service.panelUnderLease(SITE, issueId)).report!;
    assert.ok(await db.getRun(SITE, issueId, report.hash));
    await service.acceptCheckProposal(SITE, issueId, instrument.issueId!, snapshot.revision, hash, undefined, async () => {});
    assert.ok((await db.listChecks(SITE)).some((entry) => entry.id === `check-${hash}`));
    await service.configure(
      SITE, { ...SETTINGS, policy: "linear", releaseStatus: "Shipped" }, "jira",
      settingsVersion(snapshot.settings),
    );
    assert.partialDeepStrictEqual(await db.getSettings(SITE), { policy: "linear", releaseStatus: "Shipped" });
  });

test("proposal acceptance writes nothing until sample creation completes", async () => {
  const app = await proposalFixture("jira", DEFAULT_SAMPLE, true);
  const before = await app.db.listChecks(SITE);
  const accept = () => app.service.acceptCheckProposal(
    SITE, app.issueId, app.instrument.issueId!, app.snapshot.revision,
    app.hash, undefined, async () => {},
  );
  await assert.rejects(accept, /Finish creating the sample lab/);
  assert.deepEqual(await app.db.listChecks(SITE), before);
  assert.equal((await app.service.createSample(SITE)).done, true);
  await accept();
  assert.equal((await app.db.listChecks(SITE)).filter((entry) => entry.id === `check-${app.hash}`).length, 1);
});

test("accepted stability matches preview arithmetic and survives a lost comment acknowledgement", async () => {
  const app = await proposalFixture();
  const check = { id: `check-${app.hash}`, ...app.proposal };
  const previewCheck = { ...check };
  Reflect.deleteProperty(previewCheck, "source");
  const preview = await app.service.whatIf(SITE, app.issueId, {
    check: previewCheck,
    checkStability: "since-calibration",
  });
  app.db.failCommentAck = true;
  const accept = () =>
    app.service.acceptCheckProposal(
      SITE,
      app.issueId,
      app.instrument.issueId!,
      app.snapshot.revision,
      app.hash,
      "since-calibration",
      async () => {},
    );
  await assert.rejects(accept(), /acknowledgement interrupted/);
  assert.equal(
    (await app.db.listChecks(SITE)).filter((c) => c.id === check.id).length,
    1,
  );
  const accepted = await accept();
  assert.deepEqual(accepted.report.results, preview.report.results);
  assert.deepEqual(accepted.report.stableChecks, preview.report.stableChecks);
  assert.deepEqual(
    (await app.service.whatIf(SITE, app.issueId, {})).report,
    accepted.report,
  );
  assert.deepEqual(
    (await app.service.panel(SITE, app.issueId)).report,
    accepted.report,
  );
  assert.equal(
    (await app.service.run(SITE, app.issueId))!.hash,
    accepted.report.hash,
  );
  const reloaded = new LabService(app.db, new Jira(app.fake.transport));
  assert.equal((await reloaded.panel(SITE, app.issueId)).report!.hash, accepted.report.hash);
  assert.equal(app.fake.comments.get(app.issueId)?.length, 1);
});

for (const change of [
  "stale revision",
  "changed proposal",
  "missing uncertainty",
  "denied edit",
  "suspect reference",
] as const)
  test(`R10 acceptance refuses ${change} before saving a check`, async () => {
    const app = await proposalFixture();
    const before = await app.db.listChecks(SITE);
    if (change === "changed proposal")
      app.item.properties!["asfound-check-proposal"] = {
        ...app.proposal,
        value: 0.5,
      };
    if (change === "missing uncertainty")
      app.item.properties!["asfound-check-proposal"] = {
        ...app.proposal,
        U: undefined,
      };
    if (change === "suspect reference") {
      app.proposal.referenceId = "REF-100G";
      app.hash = createHash("sha256")
        .update(canonical(app.proposal))
        .digest("hex");
    }
    await assert.rejects(
      app.service.acceptCheckProposal(
        SITE,
        app.issueId,
        app.instrument.issueId!,
        change === "stale revision" ? "0".repeat(64) : app.snapshot.revision,
        app.hash,
        change === "suspect reference" ? "since-calibration" : undefined,
        async () => {
          if (change === "denied edit") throw new Error("Edit denied");
        },
      ),
    );
    assert.deepEqual(await app.db.listChecks(SITE), before);
  });

test("proposal replacement during final authorization cannot accept a stale reading", async () => {
  const app = await proposalFixture();
  const before = await app.db.listChecks(SITE);
  let approvals = 0;
  await assert.rejects(
    app.service.acceptCheckProposal(
      SITE,
      app.issueId,
      app.instrument.issueId!,
      app.snapshot.revision,
      app.hash,
      undefined,
      async (id) => {
        if (id === app.instrument.issueId && ++approvals === 2)
          app.item.properties!["asfound-check-proposal"] = { ...app.proposal, value: 1 };
      },
    ),
    /proposal changed/,
  );
  assert.deepEqual(await app.db.listChecks(SITE), before);
});

test("existing-check retries reject newly hidden mapped items before writes", async () => {
  const app = await proposalFixture();
  await app.service.acceptCheckProposal(
    SITE,
    app.issueId,
    app.instrument.issueId!,
    app.snapshot.revision,
    app.hash,
    undefined,
    async () => {},
  );
  const start = app.fake.requests.length;
  let verified = 0;
  await assert.rejects(
    app.service.acceptCheckProposal(
      SITE,
      app.issueId,
      app.instrument.issueId!,
      app.snapshot.revision,
      app.hash,
      undefined,
      async () => {},
      async (snapshot) => {
        verified++;
        assert.equal(snapshot.records.length, app.snapshot.records.length);
        throw new Error("New item hidden by issue security");
      },
    ),
    /hidden/,
  );
  assert.equal(verified, 1);
  assert.ok(
    app.fake.requests.slice(start).every((request) => request.method === "GET"),
  );
});

test("R10 previews refuse non-finite derived evidence without changing the lab", async () => {
  const app = await fixture();
  const root = (await app.db.listRecords(SITE)).find(
    (entry) =>
      entry.record.kind === "instrument" && entry.record.data.id === "REF-100G",
  )!;
  const item = app.fake.issues.get(root.issueId!)!;
  const record = structuredClone(root.record);
  if (record.kind !== "instrument") assert.fail("Expected instrument");
  record.data.nominal = Number.MIN_VALUE;
  item.properties!.asfound = record;
  const start = app.fake.requests.length;
  await assert.rejects(
    app.service.whatIf(SITE, app.issueId, {}),
    /non-finite|comparison|calibration/,
  );
  assert.ok(
    app.fake.requests.slice(start).every((request) => request.method === "GET"),
  );
  assert.equal(app.db.runs.size, 0);
});

test("R10 context excludes lab records, invalid explicit dates and dates outside the suspect window", async () => {
  const app = await fixture();
  const root = (await app.db.listRecords(SITE)).find(
    (entry) =>
      entry.record.kind === "instrument" && entry.record.data.id === "REF-100G",
  )!;
  const standard = app.fake.issues.get(root.issueId!)!;
  const dates = [
    "2026-05-04T09:00:00.000Z",
    "2026-11-19T00:00:00.000Z",
    "2026-02-30T00:00:00Z",
    "bad",
    "2026-10-01T00:00:00Z",
  ];
  for (const [index, at] of dates.entries()) {
    const item = structuredClone(standard);
    item.id = String(95000 + index);
    item.key = `LAB-${95000 + index}`;
    Object.assign(item.fields, {
      summary: "Fictional context",
      created: "2026-10-01T00:00:00.000+0000",
      duedate: "2026-10-02",
    });
    item.properties = {
      "asfound-event": { at },
      ...(index === 4 ? { asfound: root.record } : {}),
    };
    app.fake.issues.set(item.id, item);
    standard.fields.issuelinks.push({
      type: { id: SETTINGS.linkTypeId },
      outwardIssue: { id: item.id },
    });
  }
  assert.deepEqual(
    (
      await app.service.investigationContext(
        SITE,
        app.issueId,
        async (id) => app.fake.issues.get(id)!,
      )
    ).onsetCandidates,
    [],
  );
});

for (const mode of ["jira", "forge-storage"] as const)
  test(`R10 v3 events are dated linked context and reset with their standard (${mode})`, async () => {
    const db = new MemoryNotebook();
    db.settings.set(SITE, { ...SETTINGS, recordsMode: mode });
    const fake = new FakeJira();
    const jira = new Jira(fake.transport);
    const service = new LabService(
      db,
      jira,
      SAMPLES["mass-v3"],
    );
    await untilDone(() => service.createSample(SITE));
    const failure = (await db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === SAMPLES["mass-v3"].failureId,
    )!;
    const context = await service.investigationContext(
      SITE,
      failure.issueId!,
      (id) => jira.issue(id),
    );
    assert.equal(context.onsetCandidates.length, 3);
    const tag = context.onsetCandidates.find((c) =>
      c.summary.includes("adhesive"),
    )!;
    assert.equal(tag.date, "2026-07-14T09:00:00.000Z");
    const preview = await service.whatIf(SITE, failure.issueId!, {
      pinnedOnset: tag.date,
    });
    assert.ok(
      preview.report.counts["still conforms"] >
        (await service.run(SITE, failure.issueId!))!.counts["still conforms"],
    );
    const creates = fake.creates;
    await service.createSample(SITE);
    assert.equal(fake.creates, creates);
    await untilDone(() => service.resetSample(SITE));
    assert.equal(fake.issues.size, 0);
  });

for (const accepted of [false, true])
  for (const invalid of [
    "missing link",
    "metrology",
    "snapshot access",
  ] as const)
    test(`R10 review final snapshot ${invalid} ${accepted ? "retains an accepted" : "rolls back a new"} check and stability choice`, async () => {
      const app = await proposalFixture();
      if (accepted)
        await app.service.acceptCheckProposal(
          SITE,
          app.issueId,
          app.instrument.issueId!,
          app.snapshot.revision,
          app.hash,
          "since-calibration",
          async () => {},
        );
      const checks = await app.db.listChecks(SITE);
      const baseline = (await app.service.panelUnderLease(SITE, app.issueId))
        .report!;
      const before = structuredClone({
        runs: app.db.runs,
        results: app.db.results,
        comments: app.fake.comments,
        writes: app.fake.writes,
      });
      const failure = app.fake.issues.get(app.issueId)!;
      const original = structuredClone(failure);
      const accessError = new Error("Final snapshot access denied");
      let recordWrites = 0;
      const putRecord = app.db.putRecord.bind(app.db);
      app.db.putRecord = async (...args) => {
        await putRecord(...args);
        if (++recordWrites !== app.snapshot.records.length) return;
        if (invalid === "missing link") failure.fields.issuelinks = [];
        if (invalid === "metrology")
          (failure.properties!.asfound as Extract<LabRecord, { kind: "calibration" }>).data.asFoundU = -1;
      };
      let refusal: unknown;
      await assert.rejects(
        app.service.acceptCheckProposal(
          SITE,
          app.issueId,
          app.instrument.issueId!,
          app.snapshot.revision,
          app.hash,
          "since-calibration",
          async () => {},
          async () => {
            if (recordWrites && invalid === "snapshot access") throw accessError;
          },
        ),
        (error: unknown) => {
          refusal = error;
          assert.ok(error instanceof Error);
          return true;
        },
      );
      assert.equal(recordWrites, app.snapshot.records.length);
      app.db.putRecord = putRecord;
      assert.deepEqual(await app.db.listChecks(SITE), checks);
      assert.deepEqual(
        {
          runs: app.db.runs,
          results: app.db.results,
          comments: app.fake.comments,
          writes: app.fake.writes,
        },
        before,
      );
      assert.equal(app.db.leases.size, 0);
      assert.ok(refusal instanceof Error);
      assert.match(refusal.message, /changed.*reload/i);
      assert.ok(refusal.cause instanceof Error);
      if (invalid === "snapshot access")
        assert.equal(refusal.cause, accessError);
      else
        assert.match(
          refusal.cause.message,
          invalid === "missing link"
            ? /Missing issue link/
            : /Invalid asFoundU/,
        );
      app.fake.issues.set(app.issueId, original);
      assert.equal(
        (await app.service.run(SITE, app.issueId))!.hash,
        baseline.hash,
        "repair and rerun must not reuse a rejected stability assessment",
      );
      assert.deepEqual(
        (await app.service.whatIf(SITE, app.issueId, {})).report,
        baseline,
      );
      await app.service.acceptCheckProposal(
        SITE,
        app.issueId,
        app.instrument.issueId!,
        app.snapshot.revision,
        app.hash,
        "since-calibration",
        async () => {},
      );
      assert.equal(
        (await app.db.listChecks(SITE)).filter(
          (check) => check.id === `check-${app.hash}`,
        ).length,
        1,
      );
    });

for (const accepted of [false, true])
  for (const phase of [
    "final authorization",
    "final proposal read",
    ...(accepted
      ? []
      : ["check insertion", "check acknowledgement", "record cache"]),
    "final snapshot",
  ])
    for (const change of phase === "record cache"
      ? (["reading", "passing", "unchanged"] as const)
      : !accepted && phase === "final snapshot"
        ? (["reading", "passing", "invalid"] as const)
        : (["reading", "passing"] as const))
      test(`R10 review ${accepted ? "accepted retry retains" : "new acceptance rolls back"} its check after ${change === "unchanged" ? "an interruption without a calibration change" : `${change} changes`} during ${phase}`, async () => {
        const app = await proposalFixture();
        if (accepted)
          await app.service.acceptCheckProposal(
            SITE,
            app.issueId,
            app.instrument.issueId!,
            app.snapshot.revision,
            app.hash,
            "since-calibration",
            async () => {},
          );
        const checks = await app.db.listChecks(SITE);
        const before = structuredClone({
          runs: app.db.runs,
          results: app.db.results,
          claims: app.db.evidenceClaims,
          inputs: app.db.evidenceInputs,
          confirmers: app.db.evidenceConfirmers,
          comments: app.fake.comments,
          evidence: app.fake.evidenceProperties,
          writes: app.fake.writes,
        });
        let injected = false;
        let finalAuthorization = false;
        let authorizations = 0;
        const mutate = () => {
          injected = true;
          const failure = app.fake.issues.get(app.issueId)!.properties!
            .asfound as Extract<LabRecord, { kind: "calibration" }>;
          if (change === "reading") failure.data.asFound = 5;
          else if (change === "passing") failure.data.result = "pass";
          else if (change === "invalid") failure.data.asFound = Number.NaN;
        };
        const putChecks = app.db.putChecks.bind(app.db);
        app.db.putChecks = async (site, values) => {
          await putChecks(site, values);
          if (
            !injected &&
            (phase === "check insertion" || phase === "check acknowledgement")
          ) {
            mutate();
            if (phase === "check acknowledgement")
              throw new Error("SQL acknowledgement interrupted");
          }
        };
        const putRecord = app.db.putRecord.bind(app.db);
        app.db.putRecord = async (site, record, issueId, issueKey, ready) => {
          await putRecord(site, record, issueId, issueKey, ready);
          if (phase === "record cache" && !injected) {
            mutate();
            throw new Error("SQL record cache interrupted");
          }
          if (phase === "final snapshot" && !injected) mutate();
        };
        const service = new LabService(
          app.db,
          new Jira(async (path, options) => {
            if (
              !injected &&
              phase === "final proposal read" &&
              finalAuthorization &&
              options.method === "GET" &&
              path.startsWith(`/rest/api/3/issue/${app.instrument.issueId}?`)
            )
              mutate();
            return app.fake.transport(path, options);
          }),
        );
        let refusal: unknown;
        await assert.rejects(
          service.acceptCheckProposal(
            SITE,
            app.issueId,
            app.instrument.issueId!,
            app.snapshot.revision,
            app.hash,
            "since-calibration",
            async (id) => {
              if (id === app.instrument.issueId && ++authorizations === 2) {
                finalAuthorization = true;
                if (phase === "final authorization") mutate();
              }
            },
          ),
          (error: unknown) => {
            refusal = error;
            assert.ok(error instanceof Error);
            assert.match(
              error.message,
              phase === "check acknowledgement"
                ? /SQL acknowledgement interrupted/
                : phase === "record cache"
                  ? /SQL record cache interrupted/
                  : change === "invalid"
                    ? /Invalid asFound|changed.*reload/i
                    : /changed.*reload/i,
            );
            return true;
          },
        );
        assert.equal(injected, true);
        assert.deepEqual(await app.db.listChecks(SITE), checks);
        assert.deepEqual(
          {
            runs: app.db.runs,
            results: app.db.results,
            claims: app.db.evidenceClaims,
            inputs: app.db.evidenceInputs,
            confirmers: app.db.evidenceConfirmers,
            comments: app.fake.comments,
            evidence: app.fake.evidenceProperties,
            writes: app.fake.writes,
          },
          before,
        );
        assert.equal(app.db.leases.size, 0);
        if (change === "invalid") {
          assert.ok(refusal instanceof Error);
          assert.ok(refusal.cause instanceof Error);
          assert.match(refusal.cause.message, /Invalid asFound/);
        }
      });

for (const sample of ["mass-v2", "mass-v3"] as const)
  for (const mode of ["jira", "forge-storage"] as const)
    test(`R10 review BAL-01 proposal discovery and acceptance completes for ${sample} (${mode})`, async () => {
      const app = await proposalFixture(mode, SAMPLES[sample]);
      const seen: string[] = [];
      const context = await app.service.investigationContext(
        SITE,
        app.issueId,
        async (id) => {
          seen.push(id);
          return app.fake.issues.get(id)!;
        },
      );
      assert.deepEqual(context.checkProposals, [
        {
          issueId: app.instrument.issueId,
          issueKey: app.instrument.issueKey,
          hash: app.hash,
          proposal: app.proposal,
          accepted: false,
        },
      ]);
      assert.ok(seen.includes(app.instrument.issueId!));
      const authorized: string[] = [];
      const result = await app.service.acceptCheckProposal(
        SITE,
        app.issueId,
        app.instrument.issueId!,
        app.snapshot.revision,
        app.hash,
        "since-calibration",
        async (id) => {
          authorized.push(id);
        },
      );
      assert.ok(
        authorized.includes(app.issueId) &&
          authorized.includes(app.instrument.issueId!),
      );
      assert.deepEqual(
        (await app.db.listChecks(SITE)).find(
          (check) => check.id === `check-${app.hash}`,
        ),
        {
          id: `check-${app.hash}`,
          ...app.proposal,
          assessment: {
            calibrationId: SAMPLES[sample].failureId,
            checkStability: "since-calibration",
          },
        },
      );
      assert.equal(
        (await app.service.run(SITE, app.issueId))!.hash,
        result.report.hash,
      );
      assert.equal(
        (
          await app.service.investigationContext(
            SITE,
            app.issueId,
            async (id) => app.fake.issues.get(id)!,
          )
        ).checkProposals[0].accepted,
        true,
      );
      const creates = app.fake.creates;
      await app.service.createSample(SITE);
      assert.equal(app.fake.creates, creates);
      assert.equal(app.fake.comments.get(app.issueId)?.length, 1);
      await untilDone(() => app.service.resetSample(SITE));
      assert.equal(app.fake.issues.size, 0);
    });

async function sqlOnlyInstrumentFixture(sample: Sample, owned = false) {
  const app = await fixture("forge-storage", sample);
  const entry = (await app.db.listRecords(SITE)).find(
    (row) =>
      row.record.kind === "instrument" && row.record.data.id === "BAL-01",
  )!;
  const record = structuredClone(entry.record);
  if (record.kind !== "instrument") assert.fail("Expected instrument");
  record.data.resolution = 0.25;
  let item = entry.issueId ? app.fake.issues.get(entry.issueId) : undefined;
  if (owned) {
    if (!item) {
      const label = `asfound-${createHash("sha256")
        .update("instrument:BAL-01")
        .digest("hex")
        .slice(0, 20)}`;
      const created = await new Jira(app.fake.transport).create(
        SETTINGS.projectId,
        SETTINGS.issueTypeId,
        record,
        label,
      );
      item = app.fake.issues.get(created.id)!;
    }
    item.properties!.asfound = structuredClone(record);
  } else if (item) {
    app.fake.issues.delete(item.id);
    item = undefined;
  }
  await app.db.putRecord(SITE, record, undefined, undefined, true);
  return { ...app, record, item };
}

for (const sample of ["mass-v2", "mass-v3"] as const) {
  test(`R10 review ${sample} upgrades a ready SQL-only instrument with its edited record and a journaled create`, async () => {
    const app = await sqlOnlyInstrumentFixture(SAMPLES[sample]);
    const creates = app.fake.creates;
    let posts = 0;
    const service = new LabService(
      app.db,
      new Jira(async (path, options) => {
        if (path === "/rest/api/3/issue" && options.method === "POST") {
          posts++;
          const intent = (await app.db.listRecords(SITE)).find(
            (entry) => entry.record.data.id === app.record.data.id,
          )!;
          assert.equal(intent.ready, false);
          assert.equal(intent.issueId, undefined);
          assert.deepEqual(intent.record, app.record);
        }
        return app.fake.transport(path, options);
      }),
      SAMPLES[sample],
    );
    assert.equal((await service.createSample(SITE)).done, false);
    assert.equal(posts, 1);
    await untilDone(() => service.createSample(SITE));
    assert.equal(app.fake.creates, creates + 1);
    const mapped = (await app.db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === app.record.data.id,
    )!;
    assert.equal(mapped.ready, true);
    assert.ok(mapped.issueId);
    assert.deepEqual(mapped.record, app.record);
    assert.deepEqual(
      app.fake.issues.get(mapped.issueId)!.properties!.asfound,
      app.record,
    );
    assert.equal((await service.createSample(SITE)).done, true);
    assert.equal(app.fake.creates, creates + 1);
  });

  test(`R10 review ${sample} recovers an owned ready SQL-only instrument without creating a duplicate`, async () => {
    const app = await sqlOnlyInstrumentFixture(SAMPLES[sample], true);
    const creates = app.fake.creates;
    assert.equal((await app.service.createSample(SITE)).done, false);
    await untilDone(() => app.service.createSample(SITE));
    assert.equal(app.fake.creates, creates);
    const mapped = (await app.db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === app.record.data.id,
    )!;
    assert.equal(mapped.issueId, app.item!.id);
    assert.equal(mapped.ready, true);
    assert.deepEqual(mapped.record, app.record);
  });

  test(`R10 review ${sample} recovers a lost instrument create response after restart without recreating while search is stale`, async () => {
    const app = await sqlOnlyInstrumentFixture(SAMPLES[sample]);
    const creates = app.fake.creates;
    app.fake.ambiguousCreate = true;
    await assert.rejects(
      app.service.createSample(SITE),
      /response interrupted/,
    );
    const intent = (await app.db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === app.record.data.id,
    )!;
    assert.equal(intent.ready, false);
    assert.equal(intent.issueId, undefined);
    assert.deepEqual(intent.record, app.record);
    const service = new LabService(
      app.db,
      new Jira(app.fake.transport),
      SAMPLES[sample],
    );
    app.fake.hiddenSearch = true;
    await assert.rejects(service.createSample(SITE), /unknown outcome/);
    assert.equal(app.fake.creates, creates + 1);
    assert.deepEqual(
      (await app.db.listRecords(SITE)).find(
        (entry) => entry.record.data.id === app.record.data.id,
      ),
      intent,
    );
    app.fake.hiddenSearch = false;
    await untilDone(() => service.createSample(SITE));
    assert.equal(app.fake.creates, creates + 1);
    const mapped = (await app.db.listRecords(SITE)).find(
      (entry) => entry.record.data.id === app.record.data.id,
    )!;
    assert.ok(mapped.issueId);
    assert.equal(mapped.ready, true);
    assert.deepEqual(mapped.record, app.record);
    assert.equal(
      [...app.fake.issues.values()].filter(
        (item) =>
          (item.properties?.asfound as LabRecord | undefined)?.data.id ===
          app.record.data.id,
      ).length,
      1,
    );
  });

  test(`R10 review ${sample} restores the ready SQL-only instrument after a definitive create rejection`, async () => {
    const app = await sqlOnlyInstrumentFixture(SAMPLES[sample]);
    const before = await app.db.listRecords(SITE);
    const creates = app.fake.creates;
    app.fake.rejectedCreate = true;
    await assert.rejects(app.service.createSample(SITE), /400/);
    assert.deepEqual(await app.db.listRecords(SITE), before);
    assert.equal(app.fake.creates, creates);
    app.fake.rejectedCreate = false;
    await untilDone(() => app.service.createSample(SITE));
    assert.equal(app.fake.creates, creates + 1);
    assert.deepEqual(
      (await app.db.listRecords(SITE)).find(
        (entry) => entry.record.data.id === app.record.data.id,
      )!.record,
      app.record,
    );
  });

  for (const change of ["sample label", "project", "record identity"] as const)
    test(`R10 review ${sample} refuses SQL-only instrument recovery after its ${change} changes`, async () => {
      const app = await sqlOnlyInstrumentFixture(SAMPLES[sample], true);
      const before = await app.db.listRecords(SITE);
      const creates = app.fake.creates;
      const item = app.item!;
      if (change === "sample label")
        item.fields.labels = item.fields.labels.filter(
          (label) => label !== SAMPLE_LABEL,
        );
      if (change === "project") item.fields.project.id = "99999";
      if (change === "record identity")
        item.properties!.asfound = {
          ...app.record,
          data: { ...app.record.data, id: "REF-B" },
        };
      const property = structuredClone(item.properties!.asfound);
      await assert.rejects(
        app.service.createSample(SITE),
        /identity|identif|space/,
      );
      assert.equal(app.fake.creates, creates);
      assert.deepEqual(await app.db.listRecords(SITE), before);
      assert.deepEqual(item.properties!.asfound, property);
      assert(!app.fake.requests.some(({ path }) => path.includes("/properties/asfound-notebook")));
    });
}

for (const kind of ["record", "dated event"] as const) {
  for (const recovery of ["retry", "reset"] as const)
    test(`W1 a rate-limited ${kind} create can ${recovery} after definitive rejection`, async (context) => {
      context.mock.timers.enable({ apis: ["Date"], now: 0 });
      const sample = SAMPLES["mass-v3"];
      const db = new MemoryNotebook();
      const fake = new FakeJira();
      const globalThrottle = kind === "dated event" && recovery === "retry";
      let limited = false;
      let attempts = 0;
      let requestsWhileThrottled = 0;
      let interruptedStandard: string | undefined;
      const headers = new Headers();
      if (recovery === "retry") {
        if (kind === "record") headers.set("Retry-After", "7");
        else headers.set("X-RateLimit-Reset", "1970-01-01T00:00:07Z");
      }
      const makeService = () =>
        new LabService(
          db,
          new Jira(async (path, options) => {
            if (globalThrottle && limited && Date.now() < 7_000) {
              requestsWhileThrottled++;
              return new Response(null, {
                status: 429,
                headers: { "Retry-After": "1" },
              });
            }
            if (path === "/rest/api/3/issue" && options.method === "POST") {
              attempts++;
              const event = options.body?.includes('"key":"asfound-event"');
              if (!limited && Boolean(event) === (kind === "dated event")) {
                limited = true;
                return new Response(null, { status: 429, headers });
              }
            }
            if (
              interruptedStandard !== undefined &&
              path === `/rest/api/3/issue/${interruptedStandard}` &&
              options.method === "DELETE"
            ) {
              interruptedStandard = undefined;
              fake.ambiguousDelete = true;
            }
            return fake.transport(path, options);
          }),
          sample,
        );
      const service = makeService();
      await assert.rejects(
        untilDone(() => service.createSample(SITE)),
        recovery === "retry" ? /429.*7 seconds/ : /429.*2 seconds/,
      );
      const created = kind === "record" ? 0 : sampleRecords(sample).length;
      assert.equal(fake.creates, created);
      if (kind === "dated event") {
        const [setup] = db.eventSetups.values() as Iterable<{
          standardIssueId: string;
          events: { pending: boolean }[];
        }>;
        assert.equal(setup.events[0].pending, false);
        interruptedStandard = setup.standardIssueId;
      }

      const restarted = makeService();
      if (recovery === "reset") {
        if (kind === "dated event")
          await assert.rejects(
            untilDone(() => restarted.resetSample(SITE)),
            /delete acknowledgement interrupted/,
          );
        await untilDone(() => restarted.resetSample(SITE));
        assert.equal(fake.issues.size, 0);
        assert.equal((await db.listRecords(SITE)).length, 0);
      } else {
        context.mock.timers.tick(6_900);
        await assert.rejects(restarted.createSample(SITE), /rate limit/i);
        assert.equal(requestsWhileThrottled, 0);
        assert.equal(attempts, created + 1);
        context.mock.timers.tick(1_100);
        await untilDone(() => restarted.createSample(SITE));
        await restarted.createSample(SITE);
        const issues = [...fake.issues.values()];
        assert.equal(
          issues.length,
          sampleRecords(sample).length + sample.events.length,
        );
        const labels = issues.map((issue) => issue.fields.labels.at(-1));
        assert.equal(new Set(labels).size, labels.length);
        assert.equal(attempts, issues.length + 1);
      }
    });
}

for (const phase of ["intent", "mapping"] as const) {
  test(`W1 a throttled event ledger ${phase} preserves the original 45-second backoff`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 0 });
    const sample = SAMPLES["mass-v3"];
    const db = new MemoryNotebook();
    const fake = new FakeJira();
    let throttled = false;
    let prematureRequests = 0;
    let eventCreates = 0;
    const jira = new Jira(async (path, options) => {
      if (throttled && Date.now() < 45_000) {
        prematureRequests++;
        return new Response(null, { status: 429, headers: { "Retry-After": "1" } });
      }
      if (options.method === "POST" && path === "/rest/api/3/issue" &&
          options.body?.includes('"key":"asfound-event"'))
        eventCreates++;
      if (!throttled && options.method === "PUT" && path.endsWith("/properties/asfound-event-setup")) {
        const { events } = JSON.parse(options.body!) as { events: { pending: boolean }[] };
        if (events[0].pending === (phase === "intent")) {
          throttled = true;
          return new Response(null, { status: 429, headers: { "Retry-After": "45" } });
        }
      }
      return fake.transport(path, options);
    });
    const service = new LabService(db, jira);
    await assert.rejects(untilDone(() => service.createSample(SITE)), /429.*45 seconds/);
    assert.equal(prematureRequests, 0);
    assert.equal(eventCreates, phase === "intent" ? 0 : 1);
    const [setup] = db.eventSetups.values() as Iterable<{
      events: { pending: boolean; issueId?: string }[];
    }>;
    assert.equal(setup.events[0].pending, false);
    assert.equal(!!setup.events[0].issueId, phase === "mapping");

    const restarted = new LabService(db, jira);
    t.mock.timers.tick(44_900);
    await assert.rejects(restarted.createSample(SITE), /rate limit is still active/);
    assert.equal(prematureRequests, 0);
    t.mock.timers.tick(1_100);
    await untilDone(() => restarted.createSample(SITE));
    assert.equal(eventCreates, sample.events.length);
    assert.equal(fake.issues.size, sampleRecords(sample).length + sample.events.length);
  });
}


// ---- Lane s: the fixture hold at sample creation ----

async function fixtureHoldState(db: MemoryNotebook) {
  const lots = (await db.listRecords(SITE)).filter(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q4",
  );
  assert.equal(lots.length, 1);
  return { lot: lots[0], state: await db.getContainment(SITE, lots[0].issueId!) };
}

const fixtureComments = (fake: FakeJira, issueId: string) =>
  (fake.comments.get(issueId) ?? []).filter((entry) =>
    JSON.stringify(entry.body).includes("held for review by the fictional sample technician"),
  );

test("Create places the GP-26Q4 hold as the fictional technician, and a solo judge can approve it", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  await untilDone(() => service.createSample(SITE));
  const { lot, state } = await fixtureHoldState(db);
  assert.equal(state?.hold?.by, FIXTURE_HOLDER);
  assert.equal(state?.hold?.ready, true);
  assert.equal(state?.hold?.signer, undefined);
  const issue = fake.issues.get(lot.issueId!)!;
  assert(issue.fields.labels.includes(HELD_LABEL));
  assert.equal(fixtureComments(fake, lot.issueId!).length, 1);
  assert.doesNotMatch(
    JSON.stringify(fake.comments.get(lot.issueId!)),
    /"mention"/,
  );
  // The other lots are not held.
  const held = [...db.containment.values()].filter(({ hold }) => hold);
  assert.equal(held.length, 1);

  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const panel = await service.panel(SITE, failure.issueId!);
  assert.equal(state!.hold!.hash, panel.report!.hash);
  assert.equal(state!.hold!.revision, panel.revision);
  const containment = new ContainmentService(db, new Jira(fake.transport), service);
  assert.equal(
    await containment.validateRelease(SITE, lot.issueId!, "Released"),
    false,
  );
  const judge = "fictional-solo-judge";
  const view = (await containment.snapshot(SITE, failure.issueId!, judge, panel.revision)).holds.find(
    ({ lotId }) => lotId === "GP-26Q4",
  )!;
  assert.equal(view.maySign, true);
  assert.equal(view.fictionalHolder, true);
  const approved = await containment.sign(
    SITE,
    failure.issueId!,
    "GP-26Q4",
    panel.report!.hash,
    judge,
    undefined,
    panel.revision,
  );
  assert.equal(approved.approved, true);
  assert.equal(
    await containment.validateRelease(SITE, lot.issueId!, "Released"),
    true,
  );
  // Create again after it finished: the same single hold.
  const generation = state!.hold!.generation;
  await untilDone(() => service.createSample(SITE));
  assert.equal((await fixtureHoldState(db)).state?.hold?.generation, generation);
  assert.equal(fixtureComments(fake, lot.issueId!).length, 1);
});

test("the Configure preview matches a real mass-v3 createSample and look-back report", async () => {
  const db = new MemoryNotebook();
  const jira = new Jira(new FakeJira().transport);
  const service = new LabService(db, jira);
  await untilDone(() => service.createSample(SITE, SAMPLES["mass-v3"]));
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const saved = await service.panel(SITE, failure.issueId!);
  const admin = createAdminResolver({
    db, jira, user: jira, service, appContext: () => ({}), recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
    prepareStorage: async () => assert.fail("The preview must not prepare storage."),
    installGate: async () => assert.fail("The preview must not install the release gate."),
    preflightWorkflow: async () => assert.fail("The preview must not check the workflow."),
    selfTest: async () => assert.fail("The preview must not run Self-test."),
  });
  const reply = await admin({
    call: { functionKey: "previewInvestigation", payload: {} },
    context: { cloudId: SITE },
  }) as { ok: boolean; value?: InvestigationPreview; error?: string };
  assert.equal(reply.ok, true, reply.error);
  const preview = reply.value!;
  assert.equal(preview.sample, "mass-v3");
  assert.equal(preview.unit, "mg");
  assert.equal(preview.measurements, saved.lab.measurements.length);
  assert.equal(preview.measurements, 71);
  assert.deepEqual(preview.report.counts, saved.report!.counts);
  assert.deepEqual(preview.report.lots, saved.report!.lots);
  assert.deepEqual(preview.report.customers, saved.report!.customers);
  assert.deepEqual(preview.report.held, saved.report!.held);
  assert.equal(preview.report.hash, saved.report!.hash);
  assert.equal(preview.report.hash, MASS_V3_ORIGINAL_HASH);
  assert.deepEqual(
    JSON.parse(JSON.stringify(preview.report)),
    JSON.parse(JSON.stringify(saved.report)),
  );

  // The preview's after-side matches what a real LabService swap on the saved sample produces.
  assert.deepEqual(preview.correction.exchange, ["GP-BAL01-03", "GP-BAL01-20"]);
  const rows = parseMeasurementCsv(
    correctedExport(saved.lab)!,
    (await db.listRecords(SITE)).map(({ record }) => record),
  );
  assert.deepEqual(rows.map(({ id, value }) => [id, value]), [
    ["GP-BAL01-03", 100015],
    ["GP-BAL01-20", 100034],
  ]);
  const savedAfter = await service.saveMeasurements(SITE, saved.revision, rows);
  assert.ok("revision" in savedAfter, "the swap saved through LabService");
  const corrected = await service.panel(SITE, failure.issueId!);
  const after = preview.correction.report;
  assert.notEqual(corrected.report!.hash, saved.report!.hash);
  assert.equal(after.hash, corrected.report!.hash);
  assert.equal(after.hash, "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72");
  assert.deepEqual(after.counts, corrected.report!.counts);
  assert.deepEqual(after.customers, corrected.report!.customers);
  assert.deepEqual(after.lots, corrected.report!.lots);
  assert.deepEqual(after.held, corrected.report!.held);
  assert.deepEqual(
    JSON.parse(JSON.stringify(after)),
    JSON.parse(JSON.stringify(corrected.report)),
  );
  // Hero consequences from the real saved Lab.
  assert.deepEqual(corrected.report!.counts, saved.report!.counts);
  assert.deepEqual(corrected.report!.customers, [
    { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
  ]);
  const lotReview = (report: LookBackReport, lot: string) =>
    report.results.filter((row) => row.lot === lot && flagged(row)).length;
  assert.deepEqual(
    ["GP-26Q2", "GP-26Q4"].map((lot) => [
      lotReview(saved.report!, lot),
      lotReview(corrected.report!, lot),
    ]),
    [[1, 0], [7, 8]],
  );
  assert.deepEqual(after.lots, [
    { lot: "GP-26Q1", verdict: "still conforms", measurements: 3 },
    { lot: "GP-26Q2", verdict: "still conforms", measurements: 9 },
    { lot: "GP-26Q3", verdict: "now fails", measurements: 29 },
    { lot: "GP-26Q4", verdict: "now fails", measurements: 24 },
  ]);
});

test("a fresh solo judge reverses Customer B's notice and Q4's release decision, then previews July and resets", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  let deniedEdit: string | undefined;
  let interruptedWithdrawal = false;
  let refusedWithdrawal = false;
  let withdrawalWrites = 0;
  const jira = new Jira(async (path, options) => {
    const url = new URL(path, "https://fictional.invalid");
    if (url.pathname === "/rest/api/3/mypermissions") {
      const permission = url.searchParams.get("permissions")!;
      const allowed = permission !== "EDIT_ISSUES" || url.searchParams.get("issueId") !== deniedEdit;
      return new Response(JSON.stringify({ permissions: { [permission]: { havePermission: allowed } } }));
    }
    if (options.method === "PUT" && options.body?.includes("asfound-notice-withdrawn")) {
      if (refusedWithdrawal) {
        refusedWithdrawal = false;
        return new Response(null, { status: 429 });
      }
      withdrawalWrites++;
      const response = await fake.transport(path, options);
      if (interruptedWithdrawal) {
        interruptedWithdrawal = false;
        throw new Error("Withdrawal acknowledgement interrupted.");
      }
      return response;
    }
    return fake.transport(path, options);
  });
  const service = new LabService(db, jira);
  const containment = new ContainmentService(db, jira, service);
  const appContext = () => ({});
  const admin = createAdminResolver({
    db, jira, user: jira, service, appContext, recordsMode: "jira", selectable: SELECTABLE_SAMPLES,
    prepareStorage: async () => {},
    installGate: async () => assert.fail("This fixture uses the production validator directly."),
    preflightWorkflow: async () => ({ compatible: true, message: "Workflow is ready." }),
    selfTest: async () => assert.fail("Self-test is outside this fixture."),
  });
  const lab = createLabResolver({
    db, readDb: db, service, readService: service, user: jira, appContext, containment,
    previewAmendment: createAmendmentPreview({ readDb: db, readService: service, user: jira, appContext }),
  });
  const validator = createReleaseValidator({
    appContext, containment, jira: { status: async () => ({ name: "Released" }) },
  });
  const principal = { accountId: "fictional-solo-judge" };
  let issueId: string | undefined;
  function call(resolver: typeof lab, functionKey: string, payload: object, asPanel = false) {
    return resolver({
      call: { functionKey, payload },
      context: {
        cloudId: SITE,
        extension: { project: { id: SETTINGS.projectId }, ...(asPanel ? { issue: { id: issueId } } : {}) },
      },
    }, { principal });
  }
  async function value<T>(resolver: typeof lab, name: string, payload: object, asPanel = false): Promise<T> {
    const result = await call(resolver, name, payload, asPanel) as { ok: boolean; value: T; error?: string };
    assert.equal(result.ok, true, result.error);
    return result.value;
  }
  async function sampleOperation(name: "createSample" | "resetSample", input: object) {
    let operation: string | undefined;
    await untilDone(async () => {
      const result = await value<{ done: boolean; operation?: string }>(admin, name, operation ? { operation } : input);
      operation = result.operation;
      return result;
    });
  }
  const panel = () => value<PanelView & { containment: ContainmentView }>(lab, "panelSnapshot", {}, true);
  const evidence = ({ report, revision }: PanelView, lotId: string) => ({ lotId, hash: report!.hash, revision });
  const totals = (report: LookBackReport) => [
    report.counts["still conforms"], report.counts["now fails"], report.counts.indeterminate,
    report.results.filter(flagged).length,
  ];
  const countLot = (report: LookBackReport, lot: string, matches = flagged) =>
    report.results.filter((row) => row.lot === lot && matches(row)).length;
  const create = { sample: "mass-v3", projectId: SETTINGS.projectId };
  await sampleOperation("createSample", create);
  const records = await db.listRecords(SITE);
  issueId = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId)!.issueId!;
  const q4Id = records.find(({ record }) => record.data.id === "GP-26Q4")!.issueId!;
  const q4 = fake.issues.get(q4Id)!;
  async function release() {
    const result = await validator({ context: { cloudId: SITE }, issue: { id: q4Id }, transition: { to: { id: "50" } } });
    if (result.result) q4.fields.status.name = "Released";
    return result;
  }
  const original = await panel();
  const originalReport = original.report!;
  assert.equal(original.lab.measurements.length, 71);
  assert.equal(originalReport.results.length, 65);
  assert.deepEqual(totals(originalReport), [49, 8, 8, 16]);
  assert.deepEqual(originalReport.customers, [
    { customer: "Fictional Customer B", lots: ["GP-26Q2"] },
    { customer: "Fictional Customer C", lots: ["GP-26Q3"] },
  ]);
  assert.deepEqual([countLot(originalReport, "GP-26Q2"), countLot(originalReport, "GP-26Q4")], [1, 7]);
  assert.deepEqual(originalReport.held, ["GP-26Q4"]);
  assert.equal(original.containment.holds.find(({ lotId }) => lotId === "GP-26Q4")?.gate, "awaiting-approval");
  assert.equal(original.containment.holds.find(({ lotId }) => lotId === "GP-26Q2")?.noticeIssueId, undefined);
  assert.equal((await release()).result, false);

  const draft = await value<LotContainmentView>(lab, "draftNotice", evidence(original, "GP-26Q2"), true);
  const noticeIssueId = draft.noticeIssueId!;
  const notice = fake.issues.get(noticeIssueId)!;
  assert.doesNotMatch(JSON.stringify(notice.fields), /Fictional Customer B/);
  assert.match(JSON.stringify(notice.fields.description), /Customer: \[held in protected Forge SQL: review in Look-back\]\. Lot: GP-26Q2\./);
  const edited = commentBody("Quality manager's edits to the unsent draft");
  notice.fields.description = edited;
  const stillFlagged = await call(lab, "withdrawNotice", {
    ...evidence(original, "GP-26Q2"), noticeIssueId,
  }, true) as { ok: boolean; error?: string };
  assert.equal(stillFlagged.ok, false);
  assert.match(stillFlagged.error!, /still needs review/);
  assert.equal((await value<LotContainmentView>(lab, "signRelease", evidence(original, "GP-26Q4"), true)).gate, "approved");
  const approved = await panel();
  assert.equal(approved.containment.holds.find(({ lotId }) => lotId === "GP-26Q2")?.noticeIssueId, noticeIssueId);
  assert.equal(approved.containment.holds.find(({ lotId }) => lotId === "GP-26Q4")?.approved, true);
  assert.equal(q4.fields.status.name, "To Do");

  const rows = parseMeasurementCsv(correctedExport(approved.lab)!, records.map(({ record }) => record));
  assert.deepEqual(rows.map(({ id, value }) => [id, value]), [["GP-BAL01-03", 100015], ["GP-BAL01-20", 100034]]);
  const amendment = { rows, revision: approved.revision };
  const comparison = await value<AmendmentComparison>(lab, "previewAmendment", amendment);
  assert.equal(comparison.changed.length, 2);
  assert.equal((await panel()).revision, approved.revision);
  await value(lab, "saveMeasurements", amendment);
  const corrected = await panel();
  const report = corrected.report!;
  assert.notEqual(corrected.revision, approved.revision);
  assert.deepEqual(totals(report), [49, 8, 8, 16]);
  assert.deepEqual(report.customers, [{ customer: "Fictional Customer C", lots: ["GP-26Q3"] }]);
  const retainedQ2 = report.results.filter(({ lot }) => lot === "GP-26Q2");
  assert(retainedQ2.length > 0 && retainedQ2.every(({ customer, shipped }) => shipped && customer === "Fictional Customer B"));
  assert.deepEqual([countLot(report, "GP-26Q2"), countLot(report, "GP-26Q4")], [0, 8]);
  const fails = (row: LookBackReport["results"][number]) => row.overall === "now fails";
  assert.deepEqual([countLot(originalReport, "GP-26Q4", fails), countLot(report, "GP-26Q4", fails)], [2, 3]);
  assert.equal(corrected.containment.holds.find(({ lotId }) => lotId === "GP-26Q4")?.gate, "stale");
  const refusal = await release();
  assert.equal(refusal.result, false);
  assert.equal(refusal.errorMessage,
    "The recorded approval covers earlier evidence. Use Repair hold, then a different person approves, or Clear stale hold if the panel shows it.");
  assert.equal(q4.fields.status.name, "To Do");
  const available = corrected.containment.holds.find(({ lotId }) => lotId === "GP-26Q2");
  assert.deepEqual(available && "obsoleteNotice" in available && available.obsoleteNotice, {
    issueId: noticeIssueId, issueKey: notice.key, mayWithdraw: true,
  });
  const withdrawal = { ...evidence(corrected, "GP-26Q2"), noticeIssueId };
  deniedEdit = noticeIssueId;
  assert.equal((await call(lab, "withdrawNotice", withdrawal, true) as { ok: boolean }).ok, false);
  deniedEdit = undefined;
  assert.equal((await call(lab, "withdrawNotice", { ...withdrawal, revision: approved.revision }, true) as { ok: boolean }).ok, false);
  assert.equal(withdrawalWrites, 0);
  refusedWithdrawal = true;
  const refusedWrite = await call(lab, "withdrawNotice", withdrawal, true) as { ok: boolean; error?: string };
  assert.equal(refusedWrite.ok, false);
  assert.match(refusedWrite.error!, /429/);
  const q2Id = records.find(({ record }) => record.data.id === "GP-26Q2")!.issueId!;
  const pending = await db.getContainment(SITE, q2Id);
  assert(!pending || !("withdrawals" in pending) || !pending.withdrawals?.length);
  assert(!notice.fields.labels.includes("asfound-notice-withdrawn"));
  interruptedWithdrawal = true;
  const interrupted = await call(lab, "withdrawNotice", withdrawal, true) as { ok: boolean; error?: string };
  assert.equal(interrupted.ok, false);
  assert.match(interrupted.error!, /Containment stopped on an unexpected reply from Jira or storage/);
  await value(lab, "withdrawNotice", withdrawal, true);
  await value(lab, "withdrawNotice", withdrawal, true);
  assert.equal(withdrawalWrites, 1);
  assert.equal(notice.fields.labels.filter((label) => label === "asfound-notice-withdrawn").length, 1);
  assert.deepEqual(notice.fields.description, edited);
  assert.deepEqual(notice.properties?.["asfound-notice-withdrawal"], {
    version: 1,
    original: { calibrationIssueId: issueId, revision: approved.revision, hash: originalReport.hash },
    superseding: { calibrationIssueId: issueId, revision: corrected.revision, hash: report.hash },
  });
  const afterWithdrawal = (await panel()).containment.holds.find(({ lotId }) => lotId === "GP-26Q2")!;
  const receipts = "withdrawals" in afterWithdrawal ? afterWithdrawal.withdrawals : undefined;
  assert.deepEqual(receipts, [{
    issueId: noticeIssueId, issueKey: notice.key, customer: "Fictional Customer B",
    original: { calibrationIssueId: issueId, revision: approved.revision, hash: originalReport.hash },
    superseding: { calibrationIssueId: issueId, revision: corrected.revision, hash: report.hash },
  }]);

  const repaired = await value<LotContainmentView>(lab, "holdLot", evidence(corrected, "GP-26Q4"), true);
  assert.equal(repaired.fictionalHolder, true);
  assert.equal(repaired.gate, "awaiting-approval");
  assert.equal((await release()).result, false);
  assert.equal((await value<LotContainmentView>(lab, "signRelease", evidence(corrected, "GP-26Q4"), true)).gate, "approved");
  assert.equal((await release()).result, true);
  assert.equal(q4.fields.status.name, "Released");
  const changes = fake.requests.filter(({ method }) => method !== "GET").length;
  const savedOnsetBefore = await db.getContainment(SITE, onsetKey(SAMPLES["mass-v3"].failureId));
  const context = await value<Awaited<ReturnType<LabService["investigationContext"]>>>(lab, "onsetCandidates", {}, true);
  const july = context.onsetCandidates.find(({ date }) => date === "2026-07-14T09:00:00.000Z");
  assert.ok(july);
  const preview = await value<Awaited<ReturnType<LabService["whatIf"]>>>(
    lab, "whatIf", { revision: corrected.revision, pinnedOnset: july.date }, true,
  );
  assert.equal(preview.saved, false);
  assert.deepEqual(totals(preview.report), [54, 4, 7, 11]);
  assert.deepEqual(preview.report.customers, report.customers);
  const afterPreview = await panel();
  assert.equal(afterPreview.revision, corrected.revision);
  assert.equal(afterPreview.report?.pinnedOnset, undefined);
  assert.deepEqual(totals(afterPreview.report!), [49, 8, 8, 16]);
  assert.deepEqual(await db.getContainment(SITE, onsetKey(SAMPLES["mass-v3"].failureId)), savedOnsetBefore);
  assert.equal(fake.requests.filter(({ method }) => method !== "GET").length, changes);

  const reset = { confirmation: "RESET", generation: await db.getSampleOperation(SITE, true) };
  await sampleOperation("resetSample", reset);
  const resetWrites = fake.requests.filter(({ method }) => method !== "GET").length;
  const repeated = await call(admin, "resetSample", reset) as { ok: boolean; error?: string };
  assert.equal(repeated.ok, false);
  assert.match(repeated.error!, /sample lab changed/i);
  assert.equal(fake.requests.filter(({ method }) => method !== "GET").length, resetWrites);
  assert.equal((await db.listRecords(SITE)).length, 0);
  assert.equal(db.containment.size, 0);
  assert.deepEqual([...fake.issues.keys()], [noticeIssueId]);
  const retainedNotice = fake.issues.get(noticeIssueId);
  assert.ok(retainedNotice, "Reset retains the standalone notice draft for human disposition");
  assert.deepEqual(retainedNotice.fields.description, edited);
  await sampleOperation("createSample", create);
  const fresh = await fixtureHoldState(db);
  assert.equal(fresh.state?.hold?.by, FIXTURE_HOLDER);
  assert.equal(fresh.state?.hold?.signer, undefined);
  assert.equal(fixtureComments(fake, fresh.lot.issueId!).length, 1);
  assert(!fake.requests.some(({ path }) => path.includes("expand=groups")));
});

test("a lost draft acknowledgement can be recovered after a human edit and shipment clearance", async () => {
  const { db, fake, service, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  const jira = new Jira(fake.transport);
  const containment = new ContainmentService(db, jira, service);
  const judge = "fictional-solo-judge";
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => jira.issue(id) };
  const before = await service.panelUnderLease(SITE, issueId);
  fake.ambiguousCreate = true;
  await assert.rejects(
    containment.draftNotice(SITE, issueId, "GP-26Q2", before.report!.hash, judge, undefined, before.revision, access),
    /response interrupted/,
  );
  const issue = [...fake.issues.values()].find((item) => item.properties?.["asfound-notice"]);
  assert.ok(issue?.properties);
  const description = commentBody("Quality manager's independently edited draft.");
  issue.fields.description = description;
  const csv = correctedExport(before.lab)!;
  await service.saveMeasurements(SITE, before.revision, parseMeasurementCsv(csv, before.records.map(({ record }) => record)));
  const corrected = await service.panelUnderLease(SITE, issueId);
  assert(corrected.report!.lots.some(({ lot }) => lot === "GP-26Q2"));
  const creates = fake.creates;
  const view = await containment.snapshot(SITE, issueId, judge, corrected.revision, access);
  assert.deepEqual(view.historicalNoticeLots, ["GP-26Q2"]);
  const authorized: string[] = [];
  const recover = () => containment.recoverNotice(SITE, issueId, "GP-26Q2", corrected.revision, async (id, operation) => {
    authorized.push(`${id}:${operation}`);
  }, access);
  await assert.rejects(containment.recoverNotice(SITE, issueId, "GP-26Q2", corrected.revision, async (id) => {
    if (id === issue.id) throw new Error("Draft edit denied");
  }, access), /Draft edit denied/);
  const marker = issue.properties["asfound-notice"];
  issue.properties["asfound-notice"] = { draft: true, hash: "incorrect evidence" };
  await assert.rejects(recover(), /no longer identifies this engine draft/);
  const lot = corrected.records.find(({ record }) => record.kind === "lot" && record.data.id === "GP-26Q2")!;
  assert.equal((await db.getContainment(SITE, lot.issueId!))?.notice?.issueId, undefined);
  issue.properties["asfound-notice"] = marker;
  await recover();
  assert(authorized.includes(`${issue.id}:edit`));
  const recovered = await containment.snapshot(SITE, issueId, judge, corrected.revision, access);
  assert.equal(recovered.historicalNoticeLots, undefined);
  const draft = recovered.holds.find(({ lotId }) => lotId === "GP-26Q2")?.obsoleteNotice;
  assert(draft?.mayWithdraw);
  assert.equal(draft.issueId, issue.id);
  const withdraw = () => containment.withdrawNotice(
    SITE, issueId, "GP-26Q2", draft.issueId, corrected.report!.hash, corrected.revision,
    async () => {}, access,
  );
  await withdraw();
  await withdraw();
  assert.equal(fake.creates, creates);
  assert.equal(issue.fields.labels.filter((label) => label === "asfound-notice-withdrawn").length, 1);
  assert.deepEqual(issue.fields.description, description);
  assert.deepEqual(issue.properties["asfound-notice-withdrawal"], {
    version: 1,
    original: { calibrationIssueId: issueId, hash: before.report!.hash, revision: before.revision },
    superseding: { calibrationIssueId: issueId, hash: corrected.report!.hash, revision: corrected.revision },
  });
});

for (const restore of ["one reading", "both readings"] as const)
test(`a renewed shipment review can replace an uncertain withdrawal after restoring ${restore}`, async () => {
  const { db, fake, service, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  let delayed: Parameters<JiraTransport> | undefined;
  const jira = new Jira(async (path, options) => {
    if (options.body?.includes("asfound-notice-withdrawn")) {
      delayed = [path, options];
      throw new Error("Jira withdrawal transport interrupted.");
    }
    return fake.transport(path, options);
  });
  const containment = new ContainmentService(db, jira, service);
  const judge = "fictional-solo-judge";
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => jira.issue(id) };
  const authorize = async () => {};
  const before = await service.panelUnderLease(SITE, issueId);
  const draft = await containment.draftNotice(SITE, issueId, "GP-26Q2", before.report!.hash, judge, authorize, before.revision, access);
  const csv = correctedExport(before.lab)!;
  await service.saveMeasurements(SITE, before.revision, parseMeasurementCsv(csv, before.records.map(({ record }) => record)));
  const corrected = await service.panelUnderLease(SITE, issueId);
  const originalId = draft.noticeIssueId!;
  await assert.rejects(
    containment.withdrawNotice(SITE, issueId, "GP-26Q2", originalId, corrected.report!.hash, corrected.revision, authorize, access),
    /transport interrupted/,
  );
  const restoreIds = restore === "one reading" ? ["GP-BAL01-03"] : ["GP-BAL01-03", "GP-BAL01-20"];
  await service.saveMeasurements(SITE, corrected.revision, before.lab.measurements.filter(({ id }) => restoreIds.includes(id)));
  const reflagged = await service.panelUnderLease(SITE, issueId);
  if (restore === "one reading") assert.notEqual(reflagged.revision, before.revision);
  else assert.equal(reflagged.revision, before.revision);
  assert(reflagged.report!.customers.some(({ customer, lots }) => customer === "Fictional Customer B" && lots.includes("GP-26Q2")));
  const pending = (await containment.snapshot(SITE, issueId, judge, reflagged.revision, access)).holds.find(({ lotId }) => lotId === "GP-26Q2");
  assert.equal(pending?.noticeIssueId, undefined);
  assert.equal(pending?.obsoleteNotice?.mayWithdraw, false);
  const replacement = await containment.draftNotice(SITE, issueId, "GP-26Q2", reflagged.report!.hash, judge, authorize, reflagged.revision, access);
  assert(replacement.noticeIssueId && replacement.noticeIssueId !== originalId);
  assert(delayed);
  await fake.transport(...delayed);
  const view = async () => (await containment.snapshot(SITE, issueId, judge, reflagged.revision, access)).holds.find(({ lotId }) => lotId === "GP-26Q2")!;
  const reflected = await view();
  assert.equal(reflected.noticeIssueId, replacement.noticeIssueId);
  assert.equal(reflected.withdrawals?.[0]?.superseding.revision, corrected.revision);
  await containment.withdrawNotice(SITE, issueId, "GP-26Q2", originalId, reflagged.report!.hash, reflagged.revision, authorize, access);
  assert.deepEqual(await view(), reflected);
});

for (const delayedDelivery of [false, true])
test(`a changed revision requires explicit withdrawal reconciliation (${delayedDelivery ? "delayed marker" : "undelivered edit"})`, async () => {
  const { db, fake, service, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  let delayed: Parameters<JiraTransport> | undefined;
  let attempts = 0;
  const jira = new Jira(async (path, options) => {
    if (options.body?.includes("asfound-notice-withdrawn")) {
      if (++attempts === 1) {
        delayed = [path, options];
        throw new Error("Jira withdrawal transport interrupted.");
      }
    }
    return fake.transport(path, options);
  });
  const containment = new ContainmentService(db, jira, service);
  const actor = "fictional-solo-judge";
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => jira.issue(id) };
  const authorize = async () => {};
  const before = await service.panelUnderLease(SITE, issueId);
  const draft = await containment.draftNotice(SITE, issueId, "GP-26Q2", before.report!.hash, actor, authorize, before.revision, access);
  const rows = parseMeasurementCsv(correctedExport(before.lab)!, before.records.map(({ record }) => record));
  await service.saveMeasurements(SITE, before.revision, rows);
  const corrected = await service.panelUnderLease(SITE, issueId);
  const withdraw = (panel: typeof corrected) => containment.withdrawNotice(
    SITE, issueId, "GP-26Q2", draft.noticeIssueId!, panel.report!.hash, panel.revision, authorize, access,
  );
  await assert.rejects(withdraw(corrected), /transport interrupted/);
  const [first, second] = ["GP-BAL03-03", "GP-BAL03-06"].map((id) => corrected.lab.measurements.find((row) => row.id === id)!);
  await service.saveMeasurements(SITE, corrected.revision, [{ ...first, value: second.value }, { ...second, value: first.value }]);
  const amended = await service.panelUnderLease(SITE, issueId);
  assert.notEqual(amended.revision, corrected.revision);
  const lot = async () => (await containment.snapshot(SITE, issueId, actor, amended.revision, access)).holds.find(({ lotId }) => lotId === "GP-26Q2")!;
  await assert.rejects(withdraw(amended), /previous evidence.*reconcile/i);
  assert.equal((await lot()).obsoleteNotice?.mayWithdraw, false);
  assert.match((await lot()).obsoleteNotice?.withdrawalReason ?? "", /previous evidence.*reconcile/i);
  assert.equal(attempts, 1);
  if (delayedDelivery) {
    assert(delayed);
    await fake.transport(...delayed);
    await withdraw(amended);
  } else {
    const resume = (resumeRevision: string) => containment.withdrawNotice(
      SITE, issueId, "GP-26Q2", draft.noticeIssueId!, amended.report!.hash, amended.revision, authorize, access, resumeRevision,
    );
    await assert.rejects(resume(before.revision), /withdrawal.*changed/i);
    assert.equal((await lot()).obsoleteNotice?.resumeRevision, corrected.revision);
    await resume(corrected.revision);
  }
  assert.deepEqual((await lot()).withdrawals?.[0]?.superseding, {
    calibrationIssueId: issueId, hash: corrected.report!.hash, revision: corrected.revision,
  });
  assert.equal(attempts, delayedDelivery ? 1 : 2);
});

test("Reset after fixture repair and approval recreates one fresh unsigned hold", async () => {
  const { db, fake, service, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  const containment = new ContainmentService(db, new Jira(fake.transport), service);
  const first = await fixtureHoldState(db);
  const panel = await service.panelUnderLease(SITE, issueId);
  const csv = correctedExport(panel.lab);
  assert.ok(csv);
  const revised = await service.saveMeasurements(
    SITE,
    panel.revision,
    parseMeasurementCsv(csv, panel.records.map(({ record }) => record)),
  );
  assert("revision" in revised);
  const updated = await service.panelUnderLease(SITE, issueId);
  const judge = "fictional-solo-judge";
  const repaired = await containment.hold(
    SITE, issueId, "GP-26Q4", updated.report!.hash, judge, undefined, revised.revision,
  );
  assert.equal(repaired.fictionalHolder, true);
  assert.notEqual(repaired.generation, first.state?.hold?.generation);
  const approved = await containment.sign(
    SITE, issueId, "GP-26Q4", updated.report!.hash, judge, undefined, revised.revision,
  );
  assert.equal(approved.approved, true);
  assert.equal((await fixtureHoldState(db)).state?.hold?.signer, judge);

  await untilDone(() => service.resetSample(SITE));
  assertResetClean(db, fake);
  await untilDone(() => service.createSample(SITE));
  const second = await fixtureHoldState(db);
  assert.notEqual(second.lot.issueId, first.lot.issueId);
  assert.equal(second.state?.hold?.by, FIXTURE_HOLDER);
  assert.equal(second.state?.hold?.ready, true);
  assert.equal(second.state?.hold?.signer, undefined);
  assert.notEqual(second.state?.hold?.generation, repaired.generation);
  assert.equal(await containment.validateRelease(SITE, second.lot.issueId!, "Released"), false);
  const comments = fixtureComments(fake, second.lot.issueId!);
  assert.equal(comments.length, 1);
  assert.ok(JSON.stringify(comments[0].body).includes(`Hold ${second.state!.hold!.generation}.`));
  assert.equal(
    [...db.containment.values()].filter(({ hold }) => hold).length,
    1,
  );
  const beforeRepeat = fake.requests.length;
  await untilDone(() => service.createSample(SITE));
  assert.deepEqual(await fixtureHoldState(db), second);
  assert.deepEqual(fixtureComments(fake, second.lot.issueId!), comments);
  assert.equal(
    fake.requests.slice(beforeRepeat).filter(({ method, path }) =>
      method !== "GET" && path.startsWith(`/rest/api/3/issue/${second.lot.issueId}/`),
    ).length,
    0,
  );
});

test("optional setup never publishes a hold bound before a CSV correction", async () => {
  const { db, fake, service, issueId } = await fixture("jira", DEFAULT_SAMPLE, "optional");
  const request = { operation: (await db.getSampleOperation(SITE, true))!, optionalSetup: true };
  const advance = () => service.createSample(SITE, undefined, request);
  const original = await service.panelUnderLease(SITE, issueId);
  assert.equal((await advance()).done, false);
  const { lot, state } = await fixtureHoldState(db);
  assert.equal(state?.hold?.hash, original.report!.hash);
  assert.equal(state?.hold?.ready, false);
  const rows = parseMeasurementCsv(correctedExport(original.lab)!, original.records.map(({ record }) => record));
  const saved = await service.saveMeasurements(SITE, original.revision, rows);
  assert.ok("revision" in saved);
  assert.notEqual((await service.panelUnderLease(SITE, issueId)).report!.hash, original.report!.hash);
  const before = fake.requests.length;
  await assert.rejects(advance, /Repair hold/);
  assert.deepEqual(fake.requests.slice(before).filter(({ method }) => method !== "GET"), []);
  assert.equal(fake.issues.get(lot.issueId!)!.fields.labels.includes(HELD_LABEL), false);
  assert.deepEqual((await fixtureHoldState(db)).state, state);
  assert.equal(await db.isSampleCreating(SITE), false);
});

test("optional setup binds a new hold to the current corrected evidence and never restarts creation", async () => {
  const { db, fake, service, issueId } = await fixture("jira", DEFAULT_SAMPLE, "optional");
  const request = { operation: (await db.getSampleOperation(SITE, true))!, optionalSetup: true };
  const advance = () => service.createSample(SITE, undefined, request);
  const original = await service.panelUnderLease(SITE, issueId);
  const rows = parseMeasurementCsv(correctedExport(original.lab)!, original.records.map(({ record }) => record));
  await service.saveMeasurements(SITE, original.revision, rows);
  const corrected = await service.panelUnderLease(SITE, issueId);
  assert.notEqual(corrected.report!.hash, original.report!.hash);
  await untilDone(advance);
  const { lot, state } = await fixtureHoldState(db);
  assert.equal(state?.hold?.ready, true);
  assert.equal(state?.hold?.hash, corrected.report!.hash);
  assert.equal(state?.hold?.revision, corrected.revision);
  assert.equal(fixtureComments(fake, lot.issueId!).length, 1);
  assert.ok((await db.getContainment(SITE, onsetKey(DEFAULT_SAMPLE.failureId)))?.onset?.proposal);
  await untilDone(advance);
  assert.equal(fixtureComments(fake, lot.issueId!).length, 1);
  assert.equal(await db.getSampleOperation(SITE, true), request.operation);
  await untilDone(() => service.resetSample(SITE));
  await service.createSample(SITE);
  const before = fake.requests.length;
  await assert.rejects(advance, /no longer active/);
  assert.equal(fake.requests.length, before);
});

test("an interrupted fixture hold write is resumed by Create without a second hold", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  let message = "";
  for (let i = 0; i < 40 && !message.includes("as the fictional sample technician"); i++)
    message = (await service.createSample(SITE)).message;
  const { lot, state } = await fixtureHoldState(db);
  // Undo the last step as if its final save was lost.
  state!.hold!.ready = false;
  await db.putContainment(SITE, state!);
  await untilDone(() => service.createSample(SITE));
  const resumed = await fixtureHoldState(db);
  assert.equal(resumed.state?.hold?.generation, state!.hold!.generation);
  assert.equal(resumed.state?.hold?.ready, true);
  assert.equal(fixtureComments(fake, lot.issueId!).length, 1);
});

test("Create rebinds an unfinished legacy fixture hold before publishing the sample", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const jira = new Jira(fake.transport);
  const service = new LabService(db, jira);
  let progress = await service.createSample(SITE);
  for (let i = 0; i < 40 && !progress.done && !progress.message.includes("Bound the sample hold"); i++)
    progress = await service.createSample(SITE, undefined, { operation: progress.operation });
  assert.equal(progress.done, false);
  assert.match(progress.message, /Bound the sample hold/);
  const { lot, state } = await fixtureHoldState(db);
  assert.ok(state?.hold && lot.issueId);
  const previous = state.hold.generation;
  delete state.hold.calculationSemanticsVersion;
  state.hold.hash = "8".repeat(64);
  await db.putContainment(SITE, state);

  const resumed = new LabService(db, jira);
  const operation = progress.operation;
  const rebound = await resumed.createSample(SITE, undefined, { operation });
  assert.equal(rebound.done, false);
  assert.equal(await db.getSampleOperation(SITE), operation);
  const reboundHold = (await fixtureHoldState(db)).state?.hold;
  assert.equal(reboundHold?.calculationSemanticsVersion, CALCULATION_SEMANTICS_VERSION);
  assert.notEqual(reboundHold?.generation, previous);
  assert.equal(reboundHold?.ready, false);
  assert.equal(reboundHold?.signer, undefined);
  assert.equal(fixtureComments(fake, lot.issueId).length, 0);

  const placed = await resumed.createSample(SITE, undefined, { operation });
  assert.equal(placed.done, false);
  const readyHold = (await fixtureHoldState(db)).state?.hold;
  assert.equal(readyHold?.generation, reboundHold?.generation);
  assert.equal(readyHold?.ready, true);
  assert.equal(readyHold?.signer, undefined);
  assert.equal(fake.issues.get(lot.issueId)?.fields.labels.includes(HELD_LABEL), true);
  assert.equal(fixtureComments(fake, lot.issueId).length, 1);
  assert.equal(
    await new ContainmentService(db, jira, resumed).validateRelease(SITE, lot.issueId, "Released"),
    false,
  );
  const proposal = await resumed.createSample(SITE, undefined, { operation });
  assert.equal(proposal.done, false);
  assert.match(proposal.message, /Proposed the dated sample ticket/);
  assert.equal((await resumed.createSample(SITE, undefined, { operation })).done, true);
});

test("Create requires explicit repair when an unfinished legacy hold has changed sample evidence", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  let progress = await service.createSample(SITE);
  for (let i = 0; i < 40 && !progress.done && !progress.message.includes("Bound the sample hold"); i++)
    progress = await service.createSample(SITE, undefined, { operation: progress.operation });
  assert.equal(progress.done, false);
  assert.match(progress.message, /Bound the sample hold/);
  const { lot, state } = await fixtureHoldState(db);
  assert.ok(state?.hold && lot.issueId);
  delete state.hold.calculationSemanticsVersion;
  await db.putContainment(SITE, state);
  const row = (await db.listMeasurements(SITE)).find((entry) => entry.lot === "GP-26Q4");
  assert.ok(row);
  await db.putMeasurements(SITE, [{ lotIssueId: lot.issueId, row: { ...row, value: row.value + 1 } }]);

  const operation = progress.operation;
  await assert.rejects(
    service.createSample(SITE, undefined, { operation }),
    /Calculation semantics changed.*Repair hold.*resume/i,
  );
  assert.equal(await db.getSampleOperation(SITE), operation);
  assert.deepEqual((await fixtureHoldState(db)).state, state);
  assert.equal(fake.issues.get(lot.issueId)?.fields.labels.includes(HELD_LABEL), false);
  assert.equal(fixtureComments(fake, lot.issueId).length, 0);

  const panel = await service.panel(SITE, state.hold.calibrationIssueId);
  assert.ok(panel.report);
  const containment = new ContainmentService(db, new Jira(fake.transport), service);
  const repaired = await containment.hold(
    SITE, state.hold.calibrationIssueId, state.lotId, panel.report.hash,
    "fictional-setup-owner", undefined, panel.revision,
  );
  assert.equal(repaired.gate, "awaiting-approval");
  assert.equal(repaired.fictionalHolder, false);
  const proposal = await service.createSample(SITE, undefined, { operation });
  assert.equal(proposal.done, false);
  assert.match(proposal.message, /Proposed the dated sample ticket/);
  assert.equal((await service.createSample(SITE, undefined, { operation })).done, true);
});

test("measurement import never places a fixture hold, and a sample without GP-26Q4 gets none", async () => {
  const { db, service, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  // The sample hold exists; remove it so that only an import could place one.
  assert(db.containment.size > 0);
  db.containment.clear();
  const panel = await service.panel(SITE, issueId);
  const rows = panel.lab.measurements.slice(0, 1);
  await service.saveMeasurements(SITE, panel.revision, rows);
  assert.equal(
    [...db.containment.values()].filter(
      (state) => !!state.hold || !!state.additionalHolds?.length,
    ).length,
    0,
  );

  const thermalDb = new MemoryNotebook();
  const thermalFake = new FakeJira();
  const thermal = new LabService(
    thermalDb,
    new Jira(thermalFake.transport),
    SAMPLES.thermal,
  );
  await untilDone(() => thermal.createSample(SITE));
  assert.equal(
    [...thermalDb.containment.keys()].filter(
      (key) =>
        key.startsWith(`${SITE}:`) &&
        !key.endsWith(":asfound-evidence-revision"),
    ).length,
    0,
  );
});

test("a policy or release-status change between the two Create hold steps is refused", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  let message = "";
  for (let i = 0; i < 40 && !message.includes("Bound the sample hold"); i++)
    message = (await service.createSample(SITE)).message;
  assert.match(message, /Bound the sample hold/);
  await assert.rejects(
    service.configure(SITE, { ...SETTINGS, policy: "linear" }, "jira", settingsVersion(SETTINGS)),
    /Finish creating the sample/,
  );
  await assert.rejects(
    service.configure(SITE, { ...SETTINGS, releaseStatus: "Shipped" }, "jira", settingsVersion(SETTINGS)),
    /Finish creating the sample/,
  );
  await untilDone(() => service.createSample(SITE));
  const { state } = await fixtureHoldState(db);
  assert.equal(state?.hold?.ready, true);
  await service.configure(SITE, { ...SETTINGS, policy: "linear" }, "jira", settingsVersion(SETTINGS));
});

test("saved onset text stays in authorized Forge evidence, outside Jira write-back", async () => {
  const { db, fake, issueId, service } = await fixture("jira", SAMPLES["mass-v3"]);
  const failure = SAMPLES["mass-v3"].failureId;
  const event = [...fake.issues.values()].find((item) => item.fields.summary === SAMPLE_V3_EVENTS[1].summary)!;
  const date = SAMPLE_V3_EVENTS[1].at;
  await db.putContainment(SITE, {
    version: 1,
    lotId: "onset",
    lotIssueId: onsetKey(failure),
    onset: { applied: { date, issueId: event.id, issueKey: event.key, proposedBy: "proposer", approvedBy: "approver" } },
  });
  const report = (await service.run(SITE, issueId))!;
  assert.equal(report.pinnedOnset, date);
  assert.match(await service.storedComputed(SITE, issueId, report.hash), /2026-07-14/);
  const property = fake.issues.get(issueId)?.properties?.["asfound-lookback"];
  assert.equal(property?.hash, report.hash);
  assert.doesNotMatch(JSON.stringify(property), /2026-07-14/);
  assert.doesNotMatch(JSON.stringify(fake.comments.get(issueId)), /2026-07-14/);
});

test("a calibration date edit expires an out-of-window onset proposal without closing Look-back", async () => {
  const { db, fake, service, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  const jira = new Jira(fake.transport);
  const containment = new ContainmentService(db, jira, service);
  const access = { async verifySnapshot() {}, readIssue: (id: string) => jira.issue(id) };
  const before = await service.panel(SITE, issueId);
  const proposed = (await containment.snapshot(SITE, issueId, "reviewer", before.revision, access)).onset!.proposal!;
  const { record } = before.records.find((entry) => entry.issueId === issueId)!;
  assert.equal(record.kind, "calibration");
  const edited = await service.saveRecord(SITE, before.revision, {
    ...record, data: { ...record.data, at: "2026-07-13T09:00:00.000Z" },
  });
  const saved = await service.panel(SITE, issueId);
  assert.equal(saved.revision, edited.revision);
  assert.ok(saved.report);
  assert.equal(saved.report.pinnedOnset, undefined);
  const view = await containment.snapshot(SITE, issueId, "reviewer", edited.revision, access);
  assert.equal(view.onset?.proposal, undefined);
  await assert.rejects(containment.approveOnset(SITE, issueId, proposed.generation, "reviewer", undefined, edited.revision, access), { message: ONSET_UNAVAILABLE });
  const candidate = [...fake.issues.values()].find((issue) => issue.fields.summary === SAMPLE_V3_EVENTS[0].summary)!;
  const replacement = await containment.proposeOnset(SITE, issueId, candidate.key, "proposer", edited.revision, access, "Review the dated event on the amended evidence.");
  assert.notEqual(replacement.proposal?.generation, proposed.generation);
  assert.equal(replacement.proposal?.date, SAMPLE_V3_EVENTS[0].at);
});

for (const mode of ["jira", "forge-storage"] as const)
  test(`an approved native onset survives safe edits and offers redacted recovery for hidden sources in ${mode}`, async () => {
    const { db, fake, service, issueId } = await fixture(mode, SAMPLES["mass-v3"]);
    const jira = new Jira(fake.transport);
    const containment = new ContainmentService(db, jira, service);
    const actor = "fictional-onset-reviewer";
    const access = { async verifySnapshot() {}, readIssue: (id: string) => jira.issue(id) };
    const before = await service.panel(SITE, issueId);
    const proposal = (await containment.snapshot(SITE, issueId, actor, before.revision, access)).onset!.proposal!;
    const source = [...fake.issues.values()].find((issue) => issue.key === proposal.issueKey)!;
    await untilDone(async () => ({
      done: !(await containment.approveOnset(SITE, issueId, proposal.generation, actor, undefined, before.revision, access)).pending,
    }));
    const saved = await service.panel(SITE, issueId);
    assert.equal(saved.report?.pinnedOnset, proposal.date);
    assert.notEqual(saved.revision, before.revision);
    const record = saved.records.find((entry) => entry.issueId === issueId)!.record;
    assert.equal(record.kind, "calibration");
    const earlier = { ...record, data: { ...record.data, at: "2026-07-13T09:00:00.000Z" } };
    const requestStart = fake.requests.length;
    await assert.rejects(service.saveRecord(SITE, saved.revision, earlier), /pinned onset: choose a timestamp inside the suspect window/);
    assert.ok(fake.requests.slice(requestStart).every(({ method }) => method === "GET"));
    assert.deepEqual(await service.panel(SITE, issueId), saved);

    const restricted = await authorizeLabRead(db, {
      async requirePermission() {},
      async issue(id) {
        if (id === source.id) throw new JiraError(404, "Hidden source event");
        return jira.issue(id);
      },
    }, SITE, SETTINGS, issueId, true);
    const recovery = await service.panel(SITE, issueId, { ...restricted, jira });
    assert.equal(recovery.onsetRecovery, true);
    assert.equal(recovery.report, null);
    assert.equal(recovery.reports, null);
    assert.deepEqual(recovery.evidence, []);
    assert(!JSON.stringify(recovery).includes(source.key));
    await assert.rejects(
      service.storedComputed(SITE, issueId, saved.report!.hash, { ...restricted, jira }),
      EvidenceUnavailable,
    );
    fake.issues.get(issueId)!.fields.status.name = "To Do";
    const dormant = await service.saveRecord(SITE, saved.revision, {
      ...record, data: { ...record.data, result: "pass" },
    });
    assert.equal((await service.panel(SITE, issueId)).report, null);
    const reactivationStart = fake.requests.length;
    await assert.rejects(service.saveRecord(SITE, dormant.revision, record, undefined, restricted.verifySnapshot), EvidenceUnavailable);
    assert.ok(fake.requests.slice(reactivationStart).every(({ method }) => method === "GET"));
    await service.saveRecord(SITE, dormant.revision, record);
    assert.equal((await service.panel(SITE, issueId)).report?.pinnedOnset, proposal.date);
    assert.ok(fake.requests.every(({ path }) => !path.includes("/properties/asfound-notebook")));
  });

test("slow measurement save authorizes five distinct onset sources within the resolver budget", async (context) => {
  const { db, fake, service } = await fixture("jira", SAMPLES["mass-v3"]);
  const leases = watchLeases(db);
  const source = [...fake.issues.values()].find(({ fields }) => fields.summary === SAMPLE_V3_EVENTS[0].summary)!;
  const sources = Array.from({ length: 5 }, (_, index) => {
    const id = String(40_000 + index);
    const issue = { ...structuredClone(source), id, key: `LAB-${id}` };
    fake.issues.set(id, issue);
    return issue;
  });
  const calibrations = (await db.listRecords(SITE)).filter(({ record }) => record.kind === "calibration").slice(0, 6);
  assert.equal(calibrations.length, 6);
  for (const [index, { issueId, record }] of calibrations.entries()) {
    assert(record.kind === "calibration" && issueId);
    fake.issues.get(issueId)!.fields.status.name = "Failed";
    const ticket = sources[index % sources.length];
    await db.putContainment(SITE, {
      version: 1, lotId: "onset", lotIssueId: onsetKey(record.data.id),
      onset: { applied: {
        date: new Date(Date.parse(record.data.at) - 1).toISOString(),
        issueId: ticket.id, issueKey: ticket.key, proposedBy: "proposer", approvedBy: "approver",
      } },
    });
  }
  const before = await service.readSnapshot(SITE);
  const row = before.lab.measurements[0];
  const revised = { ...row, value: row.value + 1 };
  const sourceReads = new Map(sources.map(({ id }) => [`/rest/api/3/issue/${id}`, 0]));
  const slow = (user: boolean): JiraTransport => async (path, options) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const permission = new URL(path, "https://fictional.invalid").searchParams.get("permissions")!;
      return { ok: true, status: 200, text: async () => JSON.stringify({ permissions: { [permission]: { havePermission: true } } }) };
    }
    const issuePath = path.split("?", 1)[0];
    if (user && sourceReads.has(issuePath)) sourceReads.set(issuePath, sourceReads.get(issuePath)! + 1);
    return fake.transport(path, options);
  };
  const jira = new Jira(slow(false));
  const writer = new LabService(db, jira);
  const resolver = createLabResolver({
    db, readDb: db, service: writer, readService: writer, user: new Jira(slow(true)),
    appContext: () => ({}), containment: new ContainmentService(db, jira, writer),
  });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const start = Date.now();
  let done = false;
  const reply = resolver({
    call: { functionKey: "saveMeasurements", payload: { revision: before.revision, rows: [revised] } },
    context: { cloudId: SITE, extension: { project: { id: SETTINGS.projectId } } },
  }, { principal: { accountId: "editor" } }).finally(() => { done = true; });
  for (let step = 0; step < 90 && !done; step++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (!done) context.mock.timers.tick(1000);
  }
  assert.ok(done, "save never completed");
  const result = await reply as
    | { ok: true; value: LabView | MeasurementSavePending }
    | { ok: false; error: string };
  assert(result.ok, JSON.stringify(result));
  assert("revision" in result.value, "The save must return a confirmed snapshot.");
  assert.equal(result.value.revision, snapshotRevision(result.value));
  assert.notEqual(result.value.revision, before.revision);
  assert.equal(result.value.lab.measurements.find(({ id }) => id === row.id)?.value, revised.value);
  const elapsed = Date.now() - start;
  context.diagnostic(`Simulated save reply took ${elapsed} ms`);
  assert.ok(elapsed < 25_000, `save reply took ${elapsed} ms`);
  assert.deepEqual([...sourceReads.values()], [5, 5, 5, 5, 5]);
  assert.equal((await service.readSnapshot(SITE)).lab.measurements.find(({ id }) => id === row.id)?.value, revised.value);
  assert.deepEqual(leases.lapsed, []);
  assert.deepEqual([...leases.ttls], [WRITE_LEASE_SECONDS]);
});

test("the slow solo resolver resumes approval and keeps the saved onset after a fixture write failure", async (context) => {
  const { db, fake, service: initial, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  const leases = watchLeases(db);
  const before = await initial.panel(SITE, issueId);
  const judge = "fictional-solo-judge";
  const fast = new Jira(fake.transport);
  const proposal = (await new ContainmentService(db, fast, initial).snapshot(SITE, issueId, judge, before.revision, {
    async verifySnapshot() {}, readIssue: (id) => fast.issue(id),
  })).onset!.proposal!;
  let failHold = false;
  const jira = new Jira(async (path, options) => {
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const permission = new URL(path, "https://fictional.invalid").searchParams.get("permissions")!;
      return { ok: true, status: 200, text: async () => JSON.stringify({ permissions: { [permission]: { havePermission: true } } }) };
    }
    if (failHold && options.method === "PUT" && path.endsWith("/properties/asfound-containment"))
      return { ok: false, status: 503, text: async () => "" };
    return fake.transport(path, options);
  });
  context.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const advance = async (actor = judge) => {
    const service = new LabService(db, jira);
    const resolver = createLabResolver({
      db, readDb: db, service, readService: service, user: jira,
      appContext: () => ({}), containment: new ContainmentService(db, jira, service),
    });
    let done = false;
    const start = Date.now();
    const result = resolver({
      call: { functionKey: "approveOnset", payload: { generation: proposal.generation, revision: before.revision } },
      context: { cloudId: SITE, extension: { issue: { id: issueId } } },
    }, { principal: { accountId: actor } }).finally(() => { done = true; });
    for (let step = 0; step < 25 && !done; step++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!done) context.mock.timers.tick(1000);
    }
    assert.ok(done && Date.now() - start < 25_000, "approval exceeded the invocation budget");
    return await result as { ok: boolean; value?: { pending?: boolean }; error?: string };
  };
  const first = await advance();
  assert.equal(first.value?.pending, true, JSON.stringify(first));
  assert.equal((await advance("another-person")).ok, false);
  failHold = true;
  const failed = await advance();
  assert.equal(failed.ok, false, JSON.stringify(failed));
  assert.equal((await initial.panel(SITE, issueId)).report!.pinnedOnset, proposal.date);
  failHold = false;
  const final = await advance();
  assert.ok(final.ok && !final.value?.pending, JSON.stringify(final));
  assert.equal((await fixtureHoldState(db)).state?.hold?.ready, true);
  context.diagnostic(`Approval lease lifetimes: ${[...leases.ttls].join(", ")} s`);
  assert.deepEqual(leases.lapsed, []);
});

for (const interrupted of [false, true]) {
  test(`onset QA group changes restore the flagged lot until re-approval (${interrupted ? "interrupted" : "completed"} approval)`, async (context) => {
    const sample = SAMPLES["mass-v3"];
    const { db, fake, issueId } = await fixture("jira", sample);
    const lotId = "GP-26Q2";
    const lotIssueId = (await db.listRecords(SITE)).find(({ record }) => record.data.id === lotId)!.issueId!;
    const onsetState = () => db.getContainment(SITE, onsetKey(sample.failureId));
    const message = "Onset needs re-approval under the current approval rules.";
    let memberOf: string | undefined;
    let changeGroupDuringAuthorization: (() => Promise<void>) | undefined;
    const jira = new Jira(async (path, options) => {
      if (path.startsWith("/rest/api/3/mypermissions?")) {
        const permission = new URL(path, "https://fictional.invalid").searchParams.get("permissions")!;
        if (permission === "EDIT_ISSUES" && changeGroupDuringAuthorization) {
          const change = changeGroupDuringAuthorization;
          changeGroupDuringAuthorization = undefined;
          await change();
        }
        return new Response(JSON.stringify({ permissions: { [permission]: { havePermission: true } } }));
      }
      if (path === "/rest/api/3/myself?expand=groups")
        return new Response(JSON.stringify({ groups: { items: memberOf ? [{ name: memberOf }] : [] } }));
      return fake.transport(path, options);
    });
    const service = new LabService(db, jira);
    const containment = new ContainmentService(db, jira, service);
    const appContext = () => ({});
    const resolver = createLabResolver({ db, readDb: db, service, readService: service, user: jira, appContext, containment });
    const validator = createReleaseValidator({ appContext, containment, jira: { status: async () => ({ name: "Released" }) } });
    const actions = createAgentActions({
      db: {
        getSettings: db.getSettings.bind(db),
        listRecords: db.listRecords.bind(db),
        getContainment: db.getContainment.bind(db),
        getImportedCase: async () => assert.fail("A mapped calibration must use the live notebook."),
        listImportedCases: async () => ({ cases: [] }),
      },
      service, user: jira, now: () => sample.failure.at,
    });
    const call = async <T,>(functionKey: string, payload: object, actor = "reviewer", id = issueId) =>
      await resolver({
        call: { functionKey, payload },
        context: { cloudId: SITE, extension: { issue: { id } } },
      }, { principal: { accountId: actor } }) as { ok: true; value: T } | { ok: false; error: string };
    const value = async <T,>(name: string, payload: object, actor?: string, id?: string) => {
      const reply = await call<T>(name, payload, actor, id);
      assert(reply.ok, JSON.stringify(reply));
      return reply.value;
    };
    const panel = (id = issueId) => value<PanelView & { containment?: ContainmentView }>("panelSnapshot", {}, undefined, id);
    const release = () => validator({ context: { cloudId: SITE }, issue: { id: lotIssueId }, transition: { to: { id: "50" } } });
    const flagsLot = (report: LookBackReport) => report.results.some((row) => row.lot === lotId && flagged(row));
    const configure = async (group?: string) => service.configure(
      SITE,
      { ...SETTINGS, ...(group ? { approverGroup: group } : {}) },
      "jira",
      settingsVersion(await db.getSettings(SITE)),
    );

    const baseline = await panel();
    assert(flagsLot(baseline.report!));
    assert.equal((await release()).result, false);
    const original = baseline.containment!.onset!.proposal!;
    const originalApproval = { revision: baseline.revision, generation: original.generation };
    assert.equal((await value<{ pending?: boolean }>("approveOnset", originalApproval)).pending, true);
    assert.equal((await panel()).report!.pinnedOnset, original.date, "no-group approval remains effective");
    if (!interrupted) await value("approveOnset", originalApproval);
    assert.equal((await release()).result, true);
    assert.equal(Object.hasOwn((await onsetState())!.onset!.applied!, "approverGroup"), false);
    assert.equal(JSON.stringify(db.settings.get(SITE)), JSON.stringify(SETTINGS));

    for (const group of ["QA Reviewers", "Other QA Reviewers", undefined]) {
      await configure(group);
      const stale = await panel();
      assert.equal((await release()).result, false, "the workflow validator must refuse the previously excluded lot");
      assert.equal(stale.report!.pinnedOnset, undefined);
      assert.equal(stale.report!.hash, baseline.report!.hash);
      assert.equal(stale.onsetNeedsReapproval, true);
      assert(flagsLot(stale.report!));
      const lotPanel = await panel(lotIssueId);
      const lot = lotPanel.lotContext!;
      assert.equal(lot.releaseBlocked, true);
      const source = lot.sources.find((source) => source.issueId === issueId);
      assert.equal(source?.readings.length, 1);
      assert.equal(source?.onsetNeedsReapproval, true);
      const rovo = await actions("run_lookback", { issueId }, SITE);
      assert.match(JSON.stringify(rovo), /Onset needs re-approval under the current approval rules\./);
      await context.test(`fit-for-use notes stale onsets for affected instruments (${group ?? "no group"})`, async () => {
        const fit = await actions("check_fit_for_use", { instrumentId: "REF-100G" }, SITE);
        assert("onsetNote" in fit);
        assert.equal(fit.onsetNote, message);
        const unrelatedFit = await actions("check_fit_for_use", { instrumentId: "REF-B" }, SITE);
        assert.equal(Object.hasOwn(unrelatedFit, "onsetNote"), false);
      });
      assert("continuationHash" in rovo);
      const explanation = await actions("explain_verdict", { issueId, lotId, hash: rovo.continuationHash }, SITE);
      assert(JSON.stringify(explanation).includes(message));
      assert.equal(stale.containment?.onset?.pending, undefined, "do not offer to resume obsolete evidence");
      if (group === "QA Reviewers") {
        memberOf = group;
        assert.deepEqual(await call("approveOnset", { ...originalApproval, revision: stale.revision }), {
          ok: false, error: message,
        });
        memberOf = undefined;
      }

      const candidates = await value<Awaited<ReturnType<LabService["investigationContext"]>>>("onsetCandidates", {});
      const candidate = candidates.onsetCandidates.find(({ date }) => date === original.date)!;
      const replacement = await value<NonNullable<ContainmentView["onset"]>>("proposeOnset", {
        issueKey: candidate.issueKey, fingerprint: candidate.fingerprint, revision: stale.revision,
        rationale: "Review the same dated event under the current approval rules.",
      }, "proposer");
      assert.ok(replacement.proposal, "a fresh proposal replaces the interrupted approval");
      const generation = replacement.proposal.generation;
      assert.notEqual(generation, original.generation);
      assert.equal((await release()).result, false, "a fresh proposal is not an approval");
      const payload = { revision: stale.revision, generation };
      if (group) {
        const outsider = await call("approveOnset", payload);
        assert(!outsider.ok, "a nonmember must not approve an onset");
        assert(outsider.error.includes(group));
        assert.equal((await release()).result, false);
      }
      if (!interrupted && group === "QA Reviewers") {
        memberOf = "Previous QA Reviewers";
        await configure(memberOf);
        changeGroupDuringAuthorization = () => configure(group);
        assert.deepEqual(await call("approveOnset", payload), {
          ok: false, error: "The QA approver group changed. Refresh the Look-back panel before approving the onset.",
        });
        assert.equal((await release()).result, false);
        await context.test("a case-only edit during authorization still checks the evidence revision", async () => {
          memberOf = " qa reviewers ";
          changeGroupDuringAuthorization = () => configure("QA REVIEWERS");
          assert.deepEqual(await call("approveOnset", payload), {
            ok: false, error: "The Lab revision changed. Refresh the Look-back panel before approving the onset.",
          });
        });
        await configure(group);
      }
      memberOf = group;
      await value("approveOnset", payload);
      const saved = (await onsetState())!.onset!.applied!;
      assert.equal(saved.approvedBy, "reviewer");
      assert.equal(Object.hasOwn(saved, "approverGroup"), group !== undefined);
      assert.equal((await panel()).report!.pinnedOnset, original.date);
      assert.equal((await release()).result, true);
      assert(!JSON.stringify(await actions("run_lookback", { issueId }, SITE)).includes(message));
      assert.equal(Object.hasOwn(await actions("check_fit_for_use", { instrumentId: "REF-100G" }, SITE), "onsetNote"), false);
      if (group === "QA Reviewers") {
        await context.test("a case-only edit preserves the saved onset and its evidence hash", async () => {
          const pinned = (await panel()).report!;
          await configure(" qa reviewers ");
          const sameGroup = await panel();
          assert.equal(sameGroup.report!.pinnedOnset, original.date);
          assert.equal(sameGroup.report!.hash, pinned.hash);
          assert.equal(sameGroup.onsetNeedsReapproval, undefined);
          assert.deepEqual((await onsetState())!.onset!.applied, saved);
          assert.equal((await release()).result, true);
        });
      }
    }
  });
}

test("approverGroup rejects signRelease and approveOnset when caller is not in group or groups expansion is missing, while unset approverGroup preserves solo-judge walkthrough", async () => {
  const { db, fake, service: initial, issueId } = await fixture("jira", SAMPLES["mass-v3"]);
  const judge = "fictional-solo-judge";
  let groups: unknown;
  let groupReads = 0;
  const jira = new Jira(async (path, options) => {
    if (path.startsWith("/rest/api/3/mypermissions?")) {
      const permission = new URL(path, "https://fictional.invalid").searchParams.get("permissions")!;
      return { ok: true, status: 200, text: async () => JSON.stringify({ permissions: { [permission]: { havePermission: true } } }) };
    }
    if (path === "/rest/api/3/myself?expand=groups") {
      groupReads++;
      // Without a groups value the fake returns an identity with no groups expansion.
      if (groups !== undefined)
        return { ok: true, status: 200, text: async () => JSON.stringify({ accountId: judge, groups }) };
    }
    return fake.transport(path, options);
  });
  const service = new LabService(db, jira);
  const resolver = createLabResolver({
    db, readDb: db, service, readService: service, user: jira,
    appContext: () => ({}), containment: new ContainmentService(db, jira, service),
  });
  const call = async (functionKey: string, payload: object) => await resolver({
    call: { functionKey, payload },
    context: { cloudId: SITE, extension: { issue: { id: issueId } } },
  }, { principal: { accountId: judge } }) as { ok: boolean; value?: { pending?: boolean; gate?: string }; error?: string };
  db.settings.set(SITE, { ...db.settings.get(SITE)!, approverGroup: "QA Approvers" });
  const before = await initial.panel(SITE, issueId);
  const proposal = (await new ContainmentService(db, jira, initial).snapshot(SITE, issueId, judge, before.revision, {
    async verifySnapshot() {}, readIssue: (id) => jira.issue(id),
  })).onset!.proposal!;
  const approve = () => call("approveOnset", { generation: proposal.generation, revision: before.revision });
  const outsiders = [undefined, { size: 0 }, { size: 1, items: [{ name: "QA Approvers Backup", groupId: "QA Approvers" }] }];
  for (const value of outsiders) {
    groups = value;
    const refused = await approve();
    assert.equal(refused.ok, false);
    assert.match(refused.error!, /"QA Approvers"/);
  }
  assert.equal(groupReads, outsiders.length);
  assert.equal((await initial.panel(SITE, issueId)).report!.pinnedOnset, undefined);
  groups = { size: 1, items: [{ name: "qa approvers", groupId: "fictional-group" }] };
  await untilDone(async () => {
    const result = await approve();
    assert(result.ok, result.error);
    return { done: !result.value?.pending };
  });
  const approved = await initial.panel(SITE, issueId);
  assert.equal(approved.report!.pinnedOnset, proposal.date);
  assert.equal((await fixtureHoldState(db)).state?.hold?.ready, true);
  const sign = () => call("signRelease", { lotId: "GP-26Q4", hash: approved.report!.hash, revision: approved.revision });
  for (const value of outsiders) {
    groups = value;
    const refused = await sign();
    assert.equal(refused.ok, false);
    assert.match(refused.error!, /"QA Approvers"/);
  }
  assert.equal((await fixtureHoldState(db)).state?.hold?.signer, undefined);
  groups = { size: 1, items: [{ name: "QA Approvers" }] };
  const signed = await sign();
  assert(signed.ok, signed.error);
  assert.equal(signed.value?.gate, "approved");

  const missing = createLabResolver({
    db, readDb: db, service, readService: service,
    user: { requirePermission: jira.requirePermission.bind(jira), issue: jira.issue.bind(jira),
      evidenceHandoff: jira.evidenceHandoff.bind(jira), evidenceComment: jira.evidenceComment.bind(jira),
      evidenceReceipts: jira.evidenceReceipts.bind(jira) },
    appContext: () => ({}), containment: new ContainmentService(db, jira, service),
  });
  const unavailable = await missing({
    call: { functionKey: "signRelease", payload: { lotId: "GP-26Q4", hash: approved.report!.hash, revision: approved.revision } },
    context: { cloudId: SITE, extension: { issue: { id: issueId } } },
  }, { principal: { accountId: judge } }) as { ok: boolean; error?: string };
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.error!, /"QA Approvers"/);
});

// Lane o: Create proposes the dated sample ticket as the onset; a lone judge approves it.
test("Create proposes the 14 July ticket as the onset as the fictional technician; a solo judge saves it and still releases", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const jira = new Jira(fake.transport);
  const service = new LabService(db, jira);
  const messages: string[] = [];
  await untilDone(async () => {
    const result = await service.createSample(SITE);
    messages.push(result.message);
    return result;
  });
  assert.equal(messages.filter((message) => /Proposed the dated sample ticket/.test(message)).length, 1);
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === SAMPLES["mass-v3"].failureId,
  )!;
  const before = await service.panel(SITE, failure.issueId!);
  // Proposed, not saved: the saved look-back is unchanged.
  assert.equal(before.report!.pinnedOnset, undefined);
  assert.equal(before.report!.results.filter(flagged).length, 16);
  const containment = new ContainmentService(db, jira, service);
  const judge = "fictional-solo-judge";
  const access = {
    async verifySnapshot() {},
    readIssue: (id: string) => jira.issue(id),
  };
  const view = await containment.snapshot(SITE, failure.issueId!, judge, before.revision, access);
  const proposal = view.onset!.proposal!;
  assert.equal(proposal.fictionalProposer, true);
  assert.equal(proposal.maySign, true);
  assert.equal(proposal.date, "2026-07-14T09:00:00.000Z");
  assert.equal(proposal.effect.reviewAfter, 11);
  await untilDone(async () => ({ done: !(await containment.approveOnset(SITE, failure.issueId!, proposal.generation, judge, undefined, before.revision, access)).pending }));
  const after = await service.panel(SITE, failure.issueId!);
  assert.equal(after.report!.pinnedOnset, "2026-07-14T09:00:00.000Z");
  assert.equal(after.report!.results.filter(flagged).length, 11);
  assert.deepEqual(after.report!.customers.map(({ customer }) => customer), ["Fictional Customer C"]);
  const check = {
    id: "july-ranking",
    instrumentId: "BAL-03",
    referenceId: "REF-B",
    at: "2026-11-18T00:00:00.000Z",
    value: 0,
    U: 0.2,
    k: 2,
    lower: -1,
    upper: 1,
    point: 100000,
  };
  const implicit = await service.whatIf(SITE, failure.issueId!, { check });
  const explicit = await service.whatIf(SITE, failure.issueId!, { check, pinnedOnset: proposal.date });
  assert.deepEqual(implicit.report, explicit.report);
  assert.deepEqual(implicit.ranking, explicit.ranking);
  assert.equal(Object.values(implicit.ranking[0].reviewed).reduce((sum, count) => sum + count, 0), 11);
  const earlier = await service.whatIf(SITE, failure.issueId!, { check, pinnedOnset: SAMPLE_V3_EVENTS[0].at });
  assert.equal(earlier.report.pinnedOnset, SAMPLE_V3_EVENTS[0].at);
  assert.equal(Object.values(earlier.ranking[0].reviewed).reduce((sum, count) => sum + count, 0), 16);
  // The fixture hold follows the new evidence; the judge is still the second person.
  const { lot, state } = await fixtureHoldState(db);
  assert.equal(state?.hold?.by, FIXTURE_HOLDER);
  assert.equal(state?.hold?.hash, after.report!.hash);
  assert.equal(state?.hold?.calculationSemanticsVersion, CALCULATION_SEMANTICS_VERSION);
  assert.equal(state?.hold?.ready, true);
  assert.equal(await containment.validateRelease(SITE, lot.issueId!, "Released"), false);
  await containment.sign(SITE, failure.issueId!, "GP-26Q4", after.report!.hash, judge, undefined, after.revision);
  assert.equal(await containment.validateRelease(SITE, lot.issueId!, "Released"), true);
  // Create after it finished proposes nothing new.
  await untilDone(() => service.createSample(SITE));
  const again = await containment.snapshot(SITE, failure.issueId!, judge, undefined, access);
  assert.equal(again.onset, undefined);
  const csv = correctedExport(after.lab)!;
  assert.match(csv, /GP-BAL03-03/);
  assert.doesNotMatch(csv, /GP-BAL01/);
  await service.saveMeasurements(SITE, after.revision, parseMeasurementCsv(csv, after.records.map(({ record }) => record)));
  const amended = await service.panel(SITE, failure.issueId!);
  assert.equal(await containment.validateRelease(SITE, lot.issueId!, "Released"), false);
  const renewed = await containment.hold(SITE, failure.issueId!, "GP-26Q4", amended.report!.hash, judge, undefined, amended.revision);
  assert.equal(renewed.fictionalHolder, true);
  assert.equal(renewed.maySign, true);
  await containment.sign(SITE, failure.issueId!, "GP-26Q4", amended.report!.hash, judge, undefined, amended.revision);
  assert.equal(await containment.validateRelease(SITE, lot.issueId!, "Released"), true);
});

async function rovoMassV3Fixture() {
  const sample = SAMPLES["mass-v3"];
  const { db, fake, service, issueId } = await fixture("jira", sample);
  const jira = new Jira(fake.transport);
  const containment = new ContainmentService(db, jira, service);
  const issueKey = (await jira.issue(issueId)).key;
  assert.equal(issueKey, "LAB-14");
  const actions = createAgentActions({
    db: {
      getSettings: db.getSettings.bind(db),
      listRecords: db.listRecords.bind(db),
      getContainment: db.getContainment.bind(db),
      getImportedCase: async () => assert.fail("A mapped calibration must use the live notebook."),
      listImportedCases: async () => ({ cases: [] }),
    },
    service, user: jira, now: () => sample.failure.at,
  });
  const explainLot = async (lotId: string, panel: PanelView) => {
    const releases = [];
    for (const target of [issueKey, issueId]) {
      const run = await actions("run_lookback", { issueId: target }, SITE);
      assert("continuationHash" in run && "report" in run);
      assert.equal(run.report.hash, panel.report!.hash);
      assert.equal(run.revision, panel.revision);
      const explanation = await actions("explain_verdict", {
        issueId: target, lotId, hash: run.continuationHash,
      }, SITE);
      assert("release" in explanation && explanation.release);
      releases.push(explanation.release);
    }
    assert.deepEqual(releases[0], releases[1]);
    return releases[0];
  };
  return { db, fake, jira, service, containment, issueId, issueKey, actions, explainLot };
}

async function approveSampleOnsetForRovo(
  { service, containment, issueId, jira }: Awaited<ReturnType<typeof rovoMassV3Fixture>>,
  judge: string,
) {
  const before = await service.panel(SITE, issueId);
  const access = { async verifySnapshot() {}, readIssue: (id: string) => jira.issue(id) };
  const proposal = (await containment.snapshot(SITE, issueId, judge, before.revision, access)).onset!.proposal!;
  assert.equal(proposal.date, "2026-07-14T09:00:00.000Z");
  await untilDone(async () => ({
    done: !(await containment.approveOnset(SITE, issueId, proposal.generation, judge, undefined, before.revision, access)).pending,
  }));
  const pinned = await service.panel(SITE, issueId);
  assert.equal(pinned.report!.pinnedOnset, proposal.date);
  assert.equal((await containment.sign(SITE, issueId, "GP-26Q4", pinned.report!.hash, judge, undefined, pinned.revision)).approved, true);
  return pinned;
}

test("RL-20 a current signed hold on an unflagged lot agrees with the release validator", async (context) => {
  const { fake, service, containment, issueId, explainLot } = await rovoMassV3Fixture();
  const panel = await service.panel(SITE, issueId);
  const lotId = "GP-26Q1";
  const lot = panel.records.find(({ record }) => record.kind === "lot" && record.data.id === lotId)!;
  assert.equal(lot.issueKey, "LAB-15");
  assert.equal(panel.report!.pinnedOnset, undefined);
  const rows = panel.report!.results.filter(({ lot }) => lot === lotId);
  assert(rows.length > 0);
  assert.equal(rows.some(flagged), false);
  await containment.hold(SITE, issueId, lotId, panel.report!.hash, "holder", undefined, panel.revision);
  assert.equal((await containment.sign(SITE, issueId, lotId, panel.report!.hash, "reviewer", undefined, panel.revision)).approved, true);

  for (const status of ["To Do", "Released"]) {
    await context.test(status, async () => {
      const issue = fake.issues.get(lot.issueId!)!;
      issue.fields.status.name = status;
      const lotPanel = (await service.panel(SITE, lot.issueId!)).lotContext!;
      const source = lotPanel.sources.find((source) => source.issueId === issueId);
      assert.equal(source?.approval, "current");
      assert.equal(source?.clearable, true);
      assert.equal(lotPanel.releaseBlocked, false);
      assert.equal(await containment.validateRelease(SITE, lot.issueId!, "Released"), true);

      const release = await explainLot(lotId, panel);
      assert.equal(release.affectedBySource, false);
      assert.equal(release.inReleaseStatus, status === "Released");
      assert.equal(release.approvalMatch.hashMatches, true);
      assert.equal(release.approvalMatch.revisionMatches, true);
      assert.equal(release.approvalMatch.calculationSemanticsMatches, true);
      assert.equal(release.requiredAction.code, "none-outstanding", release.requiredAction.summary);
      assert.equal(release.requiredAction.outstanding, false);
      assert.equal(release.approvalState, "current");
      assert.doesNotMatch(release.requirement, /needs review/i);
      assert.equal(release.conflicts.some(({ code }) => code === "historical-hold"), false);
      assert.doesNotMatch(JSON.stringify(release.requiredAction), /release is refused|escalate to quality|choose clear stale hold/i);
    });
  }
});

test("RL-21 the judge can renew and approve the corrected sample while a human hold needs a second reviewer", async (context) => {
  const app = await rovoMassV3Fixture();
  const { service, containment, issueId, issueKey, explainLot } = app;
  const judge = "fictional-solo-judge";
  const sampleLot = "GP-26Q4";
  const humanLot = "GP-26Q3";
  const pinned = await approveSampleOnsetForRovo(app, judge);
  const lotIssueId = (lotId: string) => pinned.records.find(({ record }) => record.kind === "lot" && record.data.id === lotId)!.issueId!;
  await containment.hold(SITE, issueId, humanLot, pinned.report!.hash, judge, undefined, pinned.revision);
  assert.equal((await containment.sign(SITE, issueId, humanLot, pinned.report!.hash, "reviewer", undefined, pinned.revision)).approved, true);
  const csv = correctedExport(pinned.lab)!;
  await service.saveMeasurements(SITE, pinned.revision, parseMeasurementCsv(csv, pinned.records.map(({ record }) => record)));
  const amended = await service.panel(SITE, issueId);
  assert.notEqual(amended.report!.hash, pinned.report!.hash);

  for (const lotId of [sampleLot, humanLot]) {
    const fictional = lotId === sampleLot;
    const id = lotIssueId(lotId);
    assert.equal(await containment.validateRelease(SITE, id, "Released"), false);
    const stale = await explainLot(lotId, amended);
    const renewed = await containment.hold(SITE, issueId, lotId, amended.report!.hash, judge, undefined, amended.revision);
    assert.equal(renewed.fictionalHolder, fictional);
    assert.equal(renewed.maySign, fictional);
    const awaiting = await explainLot(lotId, amended);
    const sign = (actor: string) => containment.sign(SITE, issueId, lotId, amended.report!.hash, actor, undefined, amended.revision);
    if (!fictional)
      await assert.rejects(sign(judge), /A different person must give the second-person approval/);
    assert.equal((await sign(fictional ? judge : "reviewer")).approved, true);
    assert.equal(await containment.validateRelease(SITE, id, "Released"), true);

    for (const [phase, release] of [["before repair", stale], ["after repair", awaiting]] as const) {
      await context.test(`${lotId} ${phase}`, () => {
        const { summary, steps, whoMayApprove } = release.requiredAction;
        const directions = [summary, ...steps].join(" ");
        assert.equal(release.requiredAction.outstanding, true);
        assert.match(directions, new RegExp(`Approve release under source calibration ${issueKey}`));
        if (phase === "before repair")
          assert.match(directions, new RegExp(`Repair hold under source calibration ${issueKey}`));
        assert.match(whoMayApprove!, /permission to edit and comment on lot/);
        if (fictional) {
          assert.match(directions, /fictional sample technician/i);
          assert.doesNotMatch(directions, /(?:a different|another|a second) person/i);
          assert.match(whoMayApprove!, /other than the fictional sample technician who placed the hold/i);
          assert.doesNotMatch(whoMayApprove!, /other than the person who place[ds] the (?:renewed )?hold/i);
        } else {
          assert.match(directions, /a different person/i);
          assert.match(whoMayApprove!, /other than the person who place[ds] the (?:renewed )?hold/i);
        }
      });
    }
  }
});

test("RL-22 repair guidance requires the saved calibration link even with a readable Jira item", async () => {
  const app = await rovoMassV3Fixture();
  const { db, jira, service, containment, issueId, issueKey, actions, explainLot } = app;
  const judge = "fictional-solo-judge";
  const lotId = "GP-26Q4";
  const pinned = await approveSampleOnsetForRovo(app, judge);
  const csv = correctedExport(pinned.lab)!;
  await service.saveMeasurements(SITE, pinned.revision, parseMeasurementCsv(csv, pinned.records.map(({ record }) => record)));
  const calibration = (await db.listRecords(SITE)).find((entry) => entry.issueId === issueId)!;
  assert.equal(calibration.issueKey, issueKey);
  await db.putRecord(SITE, calibration.record, calibration.issueId, undefined, calibration.ready);
  assert.equal((await jira.issue(issueId)).key, issueKey);
  const amended = await service.panel(SITE, issueId);
  assert.notEqual(amended.report!.hash, pinned.report!.hash);
  await assert.rejects(
    containment.hold(SITE, issueId, lotId, amended.report!.hash, judge, undefined, amended.revision),
    /The calibration has no evidence work-item link/,
  );

  const { requiredAction } = await explainLot(lotId, amended);
  const guidance = [requiredAction.summary, requiredAction.where, ...requiredAction.steps].join(" ");
  assert.match(guidance, /mapping/i);
  assert.match(guidance, /reconcil|administrator/i);
  assert.match(guidance, /refresh/i);
  assert.doesNotMatch(guidance, /(?:Repair hold|Approve release|Choose Hold) under source calibration/i);
  assert.equal(requiredAction.whoMayApprove, null);

  const run = await actions("run_lookback", { issueId: issueKey }, SITE);
  assert("continuationHash" in run && "report" in run);
  const target = { issueId: issueKey, hash: run.continuationHash };
  const suspects = await actions("list_suspect_results", target, SITE);
  const measurement = await actions("explain_verdict", {
    ...target, measurementId: run.report.results.find(({ lot }) => lot === lotId)!.measurementId,
  }, SITE);
  for (const reply of [suspects, measurement]) {
    assert("nextStep" in reply && typeof reply.nextStep === "string");
    assert.doesNotMatch(reply.nextStep, /Repair hold|Approve release|Clear stale hold/i);
    assert.match(reply.nextStep, /open the Look-back panel/i);
  }
});
test("a measurement save stamps its revision mark with the pre-write time and keeps revision history", async () => {
  const { service, db } = await fixture();
  const before = await service.snapshot(SITE);
  const row = before.lab.measurements[0];
  const started = Date.now();
  const after = await service.saveMeasurements(SITE, before.revision, [
    { ...row, value: row.value + 10 },
  ]);
  assert("revision" in after, "the save returned a snapshot");
  const ended = Date.now();
  const mark = await db.getContainment(SITE, "asfound-evidence-revision");
  assert.ok(mark?.evidenceRevision, "the save recorded an evidence revision mark");
  assert.equal(mark!.evidenceRevision!.revision, after.revision);
  const history = mark!.evidenceRevisions ?? [];
  assert.ok(history.length >= 2, "the mark row keeps a revision history");
  assert.deepEqual(
    history.slice(-2).map((entry) => entry.revision),
    [before.revision, after.revision],
  );
  const at = Date.parse(mark!.evidenceRevision!.at);
  assert.ok(at >= started && at <= ended, `stamp ${at} within save ${started}..${ended}`);
});

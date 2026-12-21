import assert from "node:assert/strict";

const FIXED_UNEXPECTED =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { reportForCalibration } from "../src/core.ts";
import {
  caseReviewRefusalMessage,
  ContainmentService,
  draftNoticeText,
  finishFixtureHold,
  FIXTURE_HOLDER,
  HELD_LABEL,
  mirror,
  NATIVE_RELEASE_REFUSAL_MESSAGES,
  ONSET_UNAVAILABLE,
  placeFixtureHold,
  placeFixtureOnsetProposal,
  RELEASE_APPROVAL_REQUIRED,
  UNAPPROVED_LABEL,
  type ReleaseRefusalContext,
  type WorkflowProtection,
} from "../src/containment.ts";
import {
  commentBody,
  Jira,
  JiraError,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import {
  SAMPLE_V3_ONSET_AMENDMENT,
  SAMPLES,
  type Sample,
} from "../../shared/sample-lab.ts";
import {
  canonical,
  flagged,
  type Measurement,
  type LookBackReport,
} from "../../shared/engine.ts";
import type {
  EvidenceConfirmer,
  EvidencePostClaim,
} from "../src/database.ts";
import { createIssueUpdated, createLabResolver, createReleaseValidator, workflowInput } from "../src/index.ts";
import {
  LEGACY_RELEASE_STATUS,
  type OnsetCalibration,
} from "../src/records.ts";
import { evidenceRevisionKey, onsetKey } from "../src/onset-key.ts";
import { WorkflowSetup } from "../src/workflow.ts";
import {
  LabService,
  legacyResetGeneration,
  sampleRecords,
  settingsVersion,
  type LabSnapshot,
  type PanelSnapshot,
  type PanelView,
} from "../src/service.ts";
import type { ContainmentRecord } from "../src/containment.ts";
import { EvidenceUnavailable } from "../src/read-auth.ts";
import { correctedExport } from "../ui/src/corrected-export.ts";
import { parseMeasurementCsv } from "../ui/src/csv.ts";
import { impactRecord } from "../ui/src/impact-record.ts";

const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;

const SITE = "fictional-site";
const HOLDER = "fictional-holding-person";
const SIGNER = "fictional-second-person";

function fixture(sample: Sample = SAMPLES["mass-v2"]) {
  const lab = sample.lab();
  const records = sampleRecords(sample).map((record, i) => ({
    record,
    issueId: String(20000 + i),
    issueKey: `LAB-${i}`,
    ready: true,
  }));
  const failure = records.find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  const calibration = failure.record;
  assert.equal(calibration.kind, "calibration");
  if (calibration.kind !== "calibration") throw new Error("fixture");
  lab.calibrations.push(calibration.data);
  const report = reportForCalibration(lab, calibration.data, "step");
  const panel: PanelSnapshot = {
    revision: "a".repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    },
    lab,
    records,
    failures: [{ id: sample.failureId, issueId: failure.issueId }],
    report,
    reports: { step: report, linear: report, bounded: report },
    lots: records.flatMap((entry) =>
      entry.record.kind === "lot"
        ? [
            {
              id: entry.record.data.id,
              issueId: entry.issueId,
              issueKey: entry.issueKey,
            },
          ]
        : [],
    ),
  };
  const issues = new Map<string, JiraIssue>(
    records.map((entry) => [
      entry.issueId,
      {
        id: entry.issueId,
        key: entry.issueKey,
        fields: {
          project: { id: "10000" },
          status: { name: "To Do" },
          labels: [SAMPLE_LABEL],
          issuelinks: [],
        },
        properties: { asfound: entry.record },
      },
    ]),
  );
  const states = new Map<string, ContainmentRecord>();
  const leases = new Map<string, string>();
  let leaseRequests = 0;
  const guards = new Map<
    string,
    { issueId: string; changeId: string; from: string }
  >();
  const db = {
    async getSettings() {
      return panel.settings;
    },
    async getSampleOperation(_site: string, _includeInactive = false) {
      return undefined;
    },
    async isResetting() {
      return false;
    },
    async listRecords() {
      return records;
    },
    async getContainment(_site: string, issueId: string) {
      return structuredClone(states.get(issueId));
    },
    async putContainment(_site: string, state: ContainmentRecord) {
      states.set(state.lotIssueId, structuredClone(state));
    },
    async acquireLease(_site: string, name: string, owner: string) {
      leaseRequests++;
      if (leases.has(name) && leases.get(name) !== owner) return false;
      leases.set(name, owner);
      return true;
    },
    async releaseLease(_site: string, name: string, owner: string) {
      if (leases.get(name) === owner) leases.delete(name);
    },
    async releaseLeaseAndCheckOwner(_site: string, name: string, owner: string) {
      return leases.get(name) === owner && leases.delete(name);
    },
    async queueReleaseGuard(
      _site: string,
      guard: { issueId: string; changeId: string; from: string },
    ) {
      guards.set(`${guard.issueId}:${guard.changeId}`, { ...guard });
    },
    async listReleaseGuards() {
      return [...guards.values()].map((guard) => ({ ...guard }));
    },
    async completeReleaseGuard(
      _site: string,
      issueId: string,
      changeId: string,
    ) {
      guards.delete(`${issueId}:${changeId}`);
    },
  };
  const calls: { path: string; method: string; body?: unknown }[] = [];
  const comments = new Map<
    string,
    {
      id: string;
      body: unknown;
      author: { accountType: string; accountId: string };
    }[]
  >();
  const faults = {
    refuse: false,
    unready: false,
    property: false,
    comment: false,
    label: false,
    transition: false,
    create: false,
    hidden: false,
    link: false,
    rejectCreate: 0,
  };
  let creates = 0;
  let releaseValidator: ((id: string) => Promise<{ result: boolean; errorMessage?: string }>) | undefined;
  const back: { id: string; name: string; to: { id: string; name: string } }[] =
    [];
  const transport: JiraTransport = async (path, options) => {
    const body: unknown = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method, body });
    const response = (value: unknown, status = 200) => ({
      status,
      ok: status < 400,
      text: async () => (value === undefined ? "" : JSON.stringify(value)),
    });
    if (path === "/rest/api/3/myself")
      return response({ accountType: "app", accountId: "self-app" });
    if (path === "/rest/api/3/status/42") return response({ name: "Done" });
    if (path === "/rest/api/3/search/jql") {
      const label = /labels = "([^"]+)"/.exec(
        String((body as { jql: string }).jql),
      )?.[1];
      return response({
        issues: faults.hidden
          ? []
          : [...issues.values()].filter((issue) =>
              issue.fields.labels.includes(label!),
            ),
      });
    }
    if (path === "/rest/api/3/issue" && options.method === "POST") {
      if (faults.rejectCreate) return response({}, faults.rejectCreate);
      creates++;
      const value = body as {
        fields: { labels: string[]; project: { id: string } };
        properties: { key: string; value: unknown }[];
      };
      const issue = {
        id: String(30000 + creates),
        key: `LAB-N${creates}`,
        fields: { ...value.fields, status: { name: "To Do" }, issuelinks: [] },
        properties: Object.fromEntries(
          value.properties.map((item) => [item.key, item.value]),
        ),
      };
      issues.set(issue.id, issue);
      if (faults.create) {
        faults.create = false;
        throw new Error("Create acknowledgement interrupted");
      }
      return response({ id: issue.id, key: issue.key }, 201);
    }
    if (path === "/rest/api/3/issueLink") {
      const value = body as {
        inwardIssue: { id: string };
        outwardIssue: { id: string };
        type: { id: string };
      };
      issues.get(value.inwardIssue.id)!.fields.issuelinks.push({
        type: value.type,
        outwardIssue: value.outwardIssue,
      });
      if (faults.link) {
        faults.link = false;
        throw new Error("Link acknowledgement interrupted");
      }
      return response(undefined, 204);
    }
    const match = /^\/rest\/api\/3\/issue\/(\d+)([^?]*)/.exec(path);
    assert(match, `Unexpected mock ${path}`);
    const issue = issues.get(match[1])!;
    assert(issue, `Missing mock issue ${match[1]}`);
    if (match[2].startsWith("/properties/")) {
      const name = decodeURIComponent(match[2].slice(12));
      if (options.method === "DELETE") {
        const rest: Record<string, unknown> = { ...issue.properties };
        delete rest[name];
        issue.properties = rest;
        return response(undefined, 204);
      }
      issue.properties = { ...issue.properties, [name]: body };
      if (faults.property) {
        faults.property = false;
        throw new Error("Property acknowledgement interrupted");
      }
      return response(undefined, 204);
    }
    if (match[2] === "/transitions") {
      const available =
        issue.fields.status.name === "Done"
          ? back
          : issue.fields.status.name === "Held"
            ? releaseValidator ? [{ id: "32", name: "Release", to: { id: "42", name: "Done" } }] : []
            : [{ id: "31", name: "Hold", to: { id: "41", name: "Held" } }];
      if (options.method === "GET") return response({ transitions: available });
      const chosen = available.find(
        (entry) =>
          entry.id === (body as { transition: { id: string } }).transition.id,
      );
      assert(chosen, "Unavailable mock transition");
      if (faults.refuse)
        return response(
          { errorMessages: ["A required field is missing."] },
          400,
        );
      if (chosen.id === "32" && releaseValidator) {
        const verdict = await releaseValidator(issue.id);
        if (!verdict.result) return response({ errorMessages: [verdict.errorMessage] }, 400);
      }
      issue.fields.status = chosen.to;
      if (faults.transition) {
        faults.transition = false;
        throw new Error("Transition acknowledgement interrupted");
      }
      return response(undefined, 204);
    }
    if (match[2] === "/comment") {
      const entries = comments.get(issue.id) ?? [];
      if (options.method === "GET")
        return response({ comments: entries, total: entries.length });
      const value = {
        id: String(entries.length + 1),
        body: (body as { body: unknown }).body,
        author: { accountType: "app", accountId: "self-app" },
      };
      comments.set(issue.id, [...entries, value]);
      if (faults.comment) {
        faults.comment = false;
        throw new Error("Comment acknowledgement interrupted");
      }
      return response(value, 201);
    }
    if (options.method === "PUT") {
      const { update, properties } = body as {
        update: { labels: { add?: string; remove?: string }[] };
        properties?: { key: string; value: unknown }[];
      };
      for (const change of update.labels)
        if (change.add !== undefined) issue.fields.labels.push(change.add);
        else issue.fields.labels = issue.fields.labels.filter((label) => label !== change.remove);
      if (properties)
        issue.properties = { ...issue.properties, ...Object.fromEntries(properties.map(({ key, value }) => [key, value])) };
      if (faults.label) {
        faults.label = false;
        throw new Error("Label acknowledgement interrupted");
      }
      return response(undefined, 204);
    }
    return response(issue);
  };
  const jira = new Jira(transport);
  const service = new ContainmentService(db, jira, {
    async panelUnderLease() {
      if (faults.unready)
        throw new Error(
          "Finish saving the pending failed calibration on the Lab page before opening its look-back.",
        );
      return structuredClone(panel);
    },
  });
  const lot = panel.lots[0];
  return {
    service,
    jira,
    transport,
    enableRelease(validator: NonNullable<typeof releaseValidator>) {
      releaseValidator = validator;
    },
    db,
    panel,
    report,
    lot,
    failure,
    issues,
    states,
    faults,
    calls,
    comments,
    back,
    guards,
    get leaseRequests() {
      return leaseRequests;
    },
    expireSampleLease() {
      leases.delete("sample");
    },
    get creates() {
      return creates;
    },
  };
}

function massV3() {
  const sample = SAMPLES["mass-v3"];
  const f = fixture(sample);
  f.panel.settings.releaseStatus = "Done";
  f.panel.settings.releaseStatusIds = ["42"];
  f.panel.settings.recordsMode = "forge-storage";
  const measurements = new Map(
    f.panel.lab.measurements.map((row) => [row.id, row]),
  );
  const runs = new Map<
    string,
    { report: LookBackReport; commentId?: string }
  >();
  const results = new Map<string, LookBackReport["results"]>();
  const claims = new Map<string, EvidencePostClaim>();
  const confirmers = new Map<string, EvidenceConfirmer>();
  const db = {
    ...f.db,
    async lotCustomerConflicts() {
      return new Map();
    },
    async isResetting() {
      return false;
    },
    async isSampleCreating() {
      return false;
    },
    async listMeasurements() {
      return structuredClone([...measurements.values()]);
    },
    async listChecks() {
      return structuredClone(f.panel.lab.checks ?? []);
    },
    async putMeasurements(_site: string, rows: { row: Measurement }[]) {
      for (const { row } of rows)
        measurements.set(row.id, structuredClone(row));
    },
    async putRecord(_site, record, issueId, issueKey, ready = true) {
      const saved = f.panel.records.find(
        (entry) => entry.record.data.id === record.data.id,
      )!;
      Object.assign(saved, {
        record: structuredClone(record),
        issueId,
        issueKey,
        ready,
      });
    },
    async getRun(_site: string, _issue: string, hash: string) {
      return runs.get(hash);
    },
    async listRuns() {
      return [...runs.values()].map(({ report }) => report);
    },
    async putResults(_site, issueId, report) {
      results.set(issueId, structuredClone(report.results));
    },
    async saveRun(_site, _issue, report, commentId) {
      runs.set(report.hash, { report: structuredClone(report), commentId });
    },
    async listRunComments() {
      return [...runs].flatMap(([hash, { commentId }]) =>
        commentId ? [{ hash, commentId }] : [],
      );
    },
    async listEvidenceClaims() {
      return [...claims.values()];
    },
    async claimEvidencePost(_site, _issue, hash, owner) {
      if (claims.has(hash)) return false;
      claims.set(hash, { hash, owner });
      return true;
    },
    async acknowledgeEvidencePost(_site, _issue, hash, commentId) {
      claims.set(hash, {
        hash,
        owner: claims.get(hash)?.owner ?? "recovered",
        commentId,
      });
    },
    async listEvidenceInputs() {
      return [];
    },
    async listEvidenceConfirmers() {
      return [...confirmers.values()];
    },
    async saveEvidenceConfirmers(_site, _issue, hash, accountIds) {
      for (const accountId of accountIds)
        confirmers.set(`${hash}:${accountId}`, { hash, accountId });
    },
  } satisfies Partial<ConstructorParameters<typeof LabService>[0]>;
  const lab = new LabService(
    db as unknown as ConstructorParameters<typeof LabService>[0],
    f.jira,
    sample,
  );
  const containment = new ContainmentService(db, f.jira, lab);
  const lot = f.panel.lots.find(({ id }) => id === "GP-26Q4")!;
  const validate = createReleaseValidator({
    appContext: () => ({}),
    jira: f.jira,
    containment,
  });
  const release = (id = lot.issueId) =>
    validate({
      context: { cloudId: SITE },
      issue: { id },
      transition: { to: { id: "42" } },
    });
  return {
    ...f,
    lab,
    containment,
    lot,
    runs,
    results,
    release,
    panelNow: () => lab.panelUnderLease(SITE, f.failure.issueId),
  };
}

function swap(
  panel: PanelSnapshot,
  first: string,
  second: string,
): Measurement[] {
  const a = panel.lab.measurements.find(({ id }) => id === first)!;
  const b = panel.lab.measurements.find(({ id }) => id === second)!;
  return [
    { ...a, value: b.value },
    { ...b, value: a.value },
  ];
}

async function refuseAfterWait(
  context: TestContext,
  operation: Promise<unknown>,
  pattern: RegExp,
) {
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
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
  assert.match(String((error as Error).message), pattern);
}

function outcomes(report: LookBackReport) {
  const rows = report.results.filter(flagged);
  return {
    counts: report.counts,
    customers: report.customers,
    flagged: rows.length,
    lots: Object.fromEntries(
      report.lots.map(({ lot }) => [
        lot,
        rows.filter((row) => row.lot === lot).length,
      ]),
    ),
  };
}

test("the published evidence hashes match the saved Lab, July preview and corrected CSV", async () => {
  const f = massV3();
  const failureId = f.failure.issueId;
  const baseline = await f.panelNow();
  const event = SAMPLES["mass-v3"].events.find(({ kind }) => kind === "asset tag")!;
  const preview = await f.lab.whatIf(SITE, failureId, { pinnedOnset: event.at });
  assert.equal(preview.saved, false);
  assert.equal((await f.panelNow()).revision, baseline.revision);
  const doc = readFileSync(new URL("../../../../docs/numbers.md", import.meta.url), "utf8");
  const csv = /\n## Corrected export\n[\s\S]*?```csv\n([\s\S]*?)```/.exec(doc)?.[1];
  assert.ok(csv);
  await f.lab.saveMeasurements(SITE, baseline.revision, parseMeasurementCsv(csv, baseline.records.map(({ record }) => record)));
  const corrected = await f.panelNow();
  assert.notEqual(corrected.revision, baseline.revision);
  const published = doc.split("\n## Evidence hashes after the calculation upgrade\n")[1]?.split("\n## ")[0];
  assert.ok(published);
  for (const [scenario, report] of [
    ["Baseline", baseline.report],
    ["July 14 preview", preview.report],
    ["Corrected export", corrected.report],
  ] as const) {
    assert.ok(report);
    const row = published.split("\n").find((line) => line.startsWith(`| ${scenario} |`));
    assert.equal(row?.match(/`([a-f0-9]{64})`\s*\|$/)?.[1], report.hash, scenario);
    assert.equal(report.calculationSemanticsVersion, 2);
  }
});

test("a legacy Customer B draft can be withdrawn only with its matching original evidence", async () => {
  const f = massV3();
  const issueId = f.failure.issueId;
  const lotId = "GP-26Q2";
  const before = await f.panelNow();
  const lot = before.lots.find(({ id }) => id === lotId)!;
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => f.jira.issue(id) };
  const draft = await f.containment.draftNotice(SITE, issueId, lotId, before.report!.hash, HOLDER, undefined, before.revision, access);
  const state = f.states.get(lot.issueId!)!;
  delete state.notice!.flaggedCustomer;
  const issue = f.issues.get(draft.noticeIssueId!)!;
  const edited = { type: "doc", version: 1, content: [] };
  issue.fields.description = edited;
  await f.lab.saveMeasurements(SITE, before.revision, swap(before, "GP-BAL01-03", "GP-BAL01-20"));
  const corrected = await f.panelNow();
  const obsolete = async () => (await f.containment.snapshot(SITE, issueId, HOLDER, corrected.revision, access))
    .holds.find((hold) => hold.lotId === lotId)?.obsoleteNotice;
  const withdraw = () => f.containment.withdrawNotice(SITE, issueId, lotId, issue.id, corrected.report!.hash, corrected.revision, async () => {}, access);
  assert.equal((await obsolete())?.mayWithdraw, false);
  assert.match((await obsolete())?.withdrawalReason ?? "", /reconcile it manually in Jira/);
  await assert.rejects(withdraw(), /could not be verified/);
  assert(!issue.fields.labels.includes("asfound-notice-withdrawn"));
  f.runs.set(before.report!.hash, { report: corrected.report! });
  assert.equal((await obsolete())?.mayWithdraw, false);
  f.runs.set(before.report!.hash, { report: before.report! });
  assert.equal((await obsolete())?.mayWithdraw, true);
  assert.equal((await obsolete())?.withdrawalReason, undefined);
  await assert.rejects(
    f.containment.draftNotice(SITE, issueId, lotId, corrected.report!.hash, HOLDER, undefined, corrected.revision, access),
    /review the obsolete draft/i,
  );
  await withdraw();
  await withdraw();
  assert.equal(issue.fields.labels.filter((label) => label === "asfound-notice-withdrawn").length, 1);
  assert.deepEqual(issue.fields.description, edited);
  assert.deepEqual(issue.properties?.["asfound-notice-withdrawal"], {
    version: 1,
    original: { calibrationIssueId: issueId, hash: before.report!.hash, revision: before.revision },
    superseding: { calibrationIssueId: issueId, hash: corrected.report!.hash, revision: corrected.revision },
  });
});

test("a rejected replacement leaves the original Customer B draft available for withdrawal", async () => {
  const f = massV3();
  const issueId = f.failure.issueId;
  const lotId = "GP-26Q2";
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => f.jira.issue(id) };
  const draft = (panel: PanelSnapshot) => f.containment.draftNotice(
    SITE, issueId, lotId, panel.report!.hash, HOLDER, undefined, panel.revision, access,
  );
  const baseline = await f.panelNow();
  const original = await draft(baseline);
  const originalIssue = f.issues.get(original.noticeIssueId!)!;
  const edited = { type: "doc", version: 1, content: [] };
  originalIssue.fields.description = edited;
  const q4 = baseline.lab.measurements.find(({ id }) => id === "GP-BAL01-20")!;
  await f.lab.saveMeasurements(SITE, baseline.revision, [{ ...q4, value: q4.value + 1 }]);
  const revised = await f.panelNow();
  assert(revised.report!.customers.some(({ lots }) => lots.includes(lotId)));
  f.faults.rejectCreate = 429;
  await assert.rejects(draft(revised), /429/);
  assert(!originalIssue.fields.labels.includes("asfound-notice-superseded"));
  await f.lab.saveMeasurements(SITE, revised.revision, swap(baseline, "GP-BAL01-03", "GP-BAL01-20"));
  const corrected = await f.panelNow();
  assert(!corrected.report!.customers.some(({ lots }) => lots.includes(lotId)));
  const snapshot = await f.containment.snapshot(SITE, issueId, HOLDER, corrected.revision, access);
  assert.deepEqual(snapshot.holds.find((hold) => hold.lotId === lotId)?.obsoleteNotice, {
    issueId: originalIssue.id,
    issueKey: originalIssue.key,
    mayWithdraw: true,
  });
  await f.containment.withdrawNotice(
    SITE, issueId, lotId, originalIssue.id, corrected.report!.hash, corrected.revision, async () => {}, access,
  );
  assert.deepEqual(
    [...f.issues.values()].filter(({ properties }) => properties?.["asfound-notice"]).map(({ id }) => id),
    [originalIssue.id],
  );
  assert(originalIssue.fields.labels.includes("asfound-notice-withdrawn"));
  assert.deepEqual(originalIssue.fields.description, edited);
  assert.deepEqual(originalIssue.properties?.["asfound-notice-withdrawal"], {
    version: 1,
    original: { calibrationIssueId: issueId, hash: baseline.report!.hash, revision: baseline.revision },
    superseding: { calibrationIssueId: issueId, hash: corrected.report!.hash, revision: corrected.revision },
  });
});

test("an interrupted legacy Customer B draft can be recovered after verified shipment clearance", async () => {
  const f = massV3();
  const issueId = f.failure.issueId;
  const lotId = "GP-26Q2";
  const before = await f.panelNow();
  const lot = before.lots.find(({ id }) => id === lotId)!;
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => f.jira.issue(id) };
  f.faults.create = true;
  await assert.rejects(
    f.containment.draftNotice(SITE, issueId, lotId, before.report!.hash, HOLDER, undefined, before.revision, access),
    /create acknowledgement interrupted/i,
  );
  const state = f.states.get(lot.issueId!)!;
  assert.equal(state.notice?.pending, true);
  delete state.notice!.flaggedCustomer;
  const issue = [...f.issues.values()].find((item) => item.properties?.["asfound-notice"])!;
  const edited = { type: "doc", version: 1, content: [] };
  issue.fields.description = edited;
  await f.lab.saveMeasurements(SITE, before.revision, swap(before, "GP-BAL01-03", "GP-BAL01-20"));
  const corrected = await f.panelNow();
  assert(corrected.report!.lots.some(({ lot }) => lot === lotId));
  const snapshot = () => f.containment.snapshot(SITE, issueId, HOLDER, corrected.revision, access);
  assert.equal((await snapshot()).historicalNoticeLots, undefined);
  f.runs.set(before.report!.hash, { report: before.report! });
  assert.deepEqual((await snapshot()).historicalNoticeLots, [lotId]);
  await f.containment.recoverNotice(SITE, issueId, lotId, corrected.revision, async () => {}, access);
  const draft = (await snapshot()).holds.find((hold) => hold.lotId === lotId)?.obsoleteNotice;
  assert.equal(draft?.issueId, issue.id);
  assert.equal(draft?.mayWithdraw, true);
  assert.equal([...f.issues.values()].filter((item) => item.properties?.["asfound-notice"]).length, 1);
  assert.deepEqual(issue.fields.description, edited);
});

test("mass-v3 corrected export exercises the native eight-step Jira approval sequence", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const old = start.report!;
  assert.equal((await f.lab.run(SITE, f.failure.issueId))?.hash, old.hash);
  assert.equal(start.lab.measurements.length, 71);
  assert.equal(old.results.length, 65);
  assert.deepEqual(
    [
      old.counts["still conforms"],
      old.counts["now fails"],
      old.counts.indeterminate,
    ],
    [49, 8, 8],
  );
  assert.deepEqual(outcomes(old).lots, {
    "GP-26Q1": 0,
    "GP-26Q2": 1,
    "GP-26Q3": 8,
    "GP-26Q4": 7,
  });
  assert.deepEqual(
    old.customers.map(({ customer }) => customer),
    ["Fictional Customer B", "Fictional Customer C"],
  );
  const hold = (hash: string) =>
    f.containment.hold(SITE, f.failure.issueId, f.lot.id, hash, HOLDER);
  const approve = (panel: PanelSnapshot, actor: string) =>
    f.containment.sign(
      SITE,
      f.failure.issueId,
      f.lot.id,
      panel.report!.hash,
      actor,
      undefined,
      panel.revision,
    );
  f.enableRelease(f.release);
  const releaseLot = () => f.jira.transition(f.lot.issueId!, "32");
  const requireRefusal = async () => {
    await assert.rejects(releaseLot(), (error) => error instanceof JiraError && error.status === 400);
    assert.equal(f.issues.get(f.lot.issueId!)!.fields.status.name, "Held");
  };
  const first = await hold(old.hash);
  await requireRefusal();
  await assert.rejects(approve(start, HOLDER), /different person/);
  assert.equal((await f.release()).result, false);
  await approve(start, SIGNER);
  assert.equal((await f.release()).result, true);

  const before = f.calls.length;
  const state = structuredClone(f.states);
  const pinned = await f.lab.whatIf(SITE, f.failure.issueId, {
    pinnedOnset: "2026-07-14T09:00:00.000Z",
  });
  const virtual = await f.lab.whatIf(SITE, f.failure.issueId, {
    check: {
      id: "virtual-check",
      instrumentId: "BAL-01",
      referenceId: "REF-B",
      at: "2026-11-18T10:00:00.000Z",
      value: -0.03,
      U: 0.2,
      k: 2,
      lower: -1,
      upper: 1,
      point: 100000,
    },
  });
  assert.equal(pinned.saved, false);
  assert.equal(virtual.saved, false);
  assert.equal(outcomes(pinned.report).flagged, 11);
  assert.equal(outcomes(virtual.report).flagged, 16);
  assert.equal(virtual.report.counts["now fails"], 4);
  assert.notEqual(virtual.report.hash, old.hash);
  assert.deepEqual(f.states, state);
  assert.equal(f.runs.size, 1);
  assert.equal((await f.panelNow()).revision, start.revision);
  assert(f.calls.slice(before).every(({ method }) => method === "GET"));
  assert.equal((await f.release()).result, true);

  const corrected = swap(start, "GP-BAL01-03", "GP-BAL01-20");
  assert.deepEqual(
    corrected.map(({ value }) => value),
    [100015, 100034],
  );
  await f.lab.saveMeasurements(SITE, start.revision, corrected);
  const revised = await f.panelNow();
  await requireRefusal();
  const lotContext = (await f.lab.panel(SITE, f.lot.issueId!)).lotContext;
  assert(lotContext?.changes.includes("GP-BAL01-20 now requires review."));
  assert(lotContext?.changes.every((change) => !change.includes("GP-BAL01-03")));
  assert.doesNotMatch(JSON.stringify(lotContext), /reviewedLot|fingerprint/);
  const refusal = await f.release();
  assert.deepEqual(refusal, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
  });
  for (const identity of [
    f.failure.issueId,
    old.hash,
    revised.report!.hash,
    start.revision,
    revised.revision,
  ])
    assert(!refusal.errorMessage?.includes(identity), "workflow refusal exposed evidence identity");
  const run = (await f.lab.run(SITE, f.failure.issueId))!;
  assert.equal(run.hash, revised.report!.hash);
  assert.deepEqual(f.results.get(f.failure.issueId), run.results);
  assert.deepEqual(run.counts, old.counts);
  assert.equal(outcomes(run).flagged, 16);
  assert.deepEqual(outcomes(run).lots, {
    "GP-26Q1": 0,
    "GP-26Q2": 0,
    "GP-26Q3": 8,
    "GP-26Q4": 8,
  });
  assert.deepEqual(
    run.customers.map(({ customer }) => customer),
    ["Fictional Customer C"],
  );
  assert.equal((await f.release()).result, false);
  const renewed = await hold(run.hash);
  assert.notEqual(renewed.generation, first.generation);
  assert.equal((await f.release()).result, false);
  await approve(revised, SIGNER);
  await releaseLot();
  assert.equal(f.issues.get(f.lot.issueId!)!.fields.status.name, "Done");
  assert(!f.calls.some(({ path }) => path.includes("/properties/asfound-notebook")));
  assert.equal(f.comments.get(f.lot.issueId!)?.length, 4);
  const evidenceHistory = f.comments.get(f.failure.issueId)!;
  assert.equal(evidenceHistory.length, 2);
  assert(JSON.stringify(evidenceHistory[0].body).includes(old.hash));
  assert(JSON.stringify(evidenceHistory[1].body).includes(run.hash));
});

for (const outcome of [
  "refused", "matching static error", "unrelated error", "changed status", "accepted",
  "changed workflow", "failed reinspection", "partial coverage", "stale tab",
  "ambiguous POST", "HTTP 503", "legacy calculation", "no available release",
] as const)
  test(`the release check records proof only with complete coverage and an unchanged Jira refusal (${outcome})`, async (context) => {
    const f = massV3();
    const start = await f.panelNow();
    const { settings } = start;
    const deps = { db: f.db, jira: f.jira };
    assert.equal(await placeFixtureHold(deps, SITE, start, f.failure.issueId, SAMPLES["mass-v3"].failureId), true);
    const item = f.issues.get(f.lot.issueId!)!;
    Object.assign(item.fields, { issuetype: { id: settings.issueTypeId } });
    assert.equal(item.fields.status.name, "Held");
    if (outcome === "legacy calculation")
      f.states.get(item.id)!.hold!.calculationSemanticsVersion = 1;
    if (outcome === "refused") {
      const state = f.states.get(item.id)!;
      state.workflowProtection = {
        scope: JSON.stringify([settings.projectId, settings.issueTypeId, "done"]),
        receipt: { transitionId: "32", transition: "Release", status: "Held", checkedAt: "2026-12-12T12:00:00Z", coverageId: "legacy", releaseStatus: "Done" },
      };
      assert.equal(await f.containment.workflowProtection(SITE, settings, start.records), undefined);
    }
    f.enableRelease(async (id) => {
      if (outcome === "matching static error")
        return { result: false, errorMessage: RELEASE_APPROVAL_REQUIRED };
      if (outcome === "unrelated error")
        return { result: false, errorMessage: "Fill in a required field." };
      if (outcome === "changed status") {
        const moved = { id: "43", name: "In Review" };
        item.fields.status = moved;
      }
      return f.release(id);
    });
    const input = {
      projectId: settings.projectId,
      issueTypeId: settings.issueTypeId,
      releaseStatus: "Done",
      appId: "fictional-app",
      environmentId: "fictional-environment",
      moduleKey: "asfound-release-gate",
    };
    const validator = {
      ruleKey: "forge:expression-validator",
      parameters: { key: "ari:cloud:ecosystem::extension/fictional-app/fictional-environment/static/asfound-release-gate" },
    };
    let reads = 0;
    const posts: unknown[] = [];
    const alternate = outcome === "accepted" || outcome === "ambiguous POST";
    const workflow = new WorkflowSetup(async (path, options) => {
      if (path === "/rest/api/3/workflows") {
        reads++;
        if (outcome === "failed reinspection" && reads === 2)
          throw new Error("Workflow inspection interrupted");
        return {
          ok: true, status: 200, text: async () => JSON.stringify({
            statuses: [{ id: "42", statusReference: "release", name: "Done" }],
            workflows: [{
              id: "fictional-workflow",
              version: { id: "workflow-version", versionNumber: outcome === "changed workflow" ? reads : 1 },
              statuses: [{ statusReference: "release" }],
              transitions: [
                { id: "32", toStatusReference: "release", validators: [validator] },
                { id: "33", toStatusReference: "release", validators: outcome === "partial coverage" ? [] : [validator] },
              ],
            }],
          }),
        };
      }
      if (outcome === "refused" && path.endsWith("/transitions") && options.method === "GET") {
        await refuseAfterWait(
          context,
          f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER),
          /another operation is running/i,
        );
        await refuseAfterWait(
          context,
          f.lab.configure(
            SITE, { ...settings, releaseStatus: "Another status" }, settings.recordsMode,
            settingsVersion(settings),
          ),
          /another operation is running/i,
        );
        await assert.rejects(f.lab.resetSample(SITE), /setup or reset is already running/i);
      }
      if (path.endsWith("/transitions") && options.method === "GET" && (alternate || outcome === "no available release"))
        return {
          ok: true, status: 200, text: async () => JSON.stringify({
            transitions: alternate ? [
              { id: "33", name: "Release directly", to: { id: "42" } },
              { id: "32", name: "Release", to: { id: "42" } },
            ] : [],
          }),
        };
      if (path.endsWith("/transitions") && options.method === "POST") {
        posts.push(JSON.parse(options.body!));
        if (outcome === "ambiguous POST") throw new Error("Jira transition response interrupted");
        if (outcome === "HTTP 503") return { ok: false, status: 503, text: async () => "" };
        if (outcome === "accepted") return { ok: true, status: 204, text: async () => "" };
      }
      return f.transport(path, options);
    });
    const result = await f.containment.verifyWorkflowProtection(
      SITE, {
        projectId: settings.projectId, issueTypeId: settings.issueTypeId, releaseStatus: "Done",
        generation: outcome === "stale tab" ? "0".repeat(64) : legacyResetGeneration(await f.db.listRecords()),
      },
      { verifySnapshot: async () => {}, readIssue: (id) => f.jira.issue(id) },
      () => workflow.inspect(input),
      (_settings, issueId, coverage, beforePost) => workflow.observeReleaseRefusal(input, issueId, coverage, beforePost),
    );
    assert.equal(result.verified, outcome === "refused");
    const preflight = ["partial coverage", "stale tab", "legacy calculation", "no available release"].includes(outcome);
    assert.deepEqual(posts, preflight ? [] : [{ transition: { id: alternate ? "33" : "32" } }]);
    if (outcome === "legacy calculation")
      assert.match(result.message, /repair its current, unapproved sample hold/);
    if (outcome === "stale tab") {
      assert.equal(reads, 0);
      assert.match(result.message, /Reload Setup/);
    }
    if (outcome === "ambiguous POST" || outcome === "HTTP 503") {
      assert.match(result.message, /did not confirm the check outcome/);
      assert.equal((await f.release()).result, false);
      await refuseAfterWait(
        context,
        f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER),
        /another operation is running/i,
      );
      f.expireSampleLease();
      await assert.rejects(
        f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER),
        /reset the fictional sample/i,
      );
      f.panel.settings.releaseStatus = "Another status";
      assert.equal((await f.release()).result, false, "a delayed Jira request must still be refused");
    } else {
      assert.equal(f.states.get(item.id)?.releaseCheck, undefined);
    }
    const proof = await f.containment.workflowProtection(SITE, settings, start.records);
    if (outcome === "refused") {
      assert.equal(proof?.status, "Held");
      assert.equal(proof?.transitionId, "32");
      assert.match(result.message, /refused "Release" \(Jira transition ID 32\).*stayed "Held"/);
      assert.match(result.message, /coverage inspected separately on all 2 configured release transitions/);
      const changed = { ...settings, releaseStatus: "Another release status" };
      assert.equal(await f.containment.workflowProtection(SITE, changed, start.records), undefined);
      await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER);
      await f.jira.transition(f.lot.issueId!, "32");
      assert.equal(item.fields.status.name, "Done");
      assert.equal(item.properties?.["asfound-containment"] !== undefined, true);
    } else {
      assert.equal(proof, undefined);
      assert.match(result.message, /workflow protection is unverified/i);
      if (preflight) assert.doesNotMatch(result.message, /attempted|Jira transition ID/i);
      else {
        assert.match(result.message, alternate
          ? /attempted "Release directly" \(Jira transition ID 33\)/i
          : /attempted "Release" \(Jira transition ID 32\)/i);
        assert.doesNotMatch(result.message, /the validator refused/i);
      }
    }
  });

test("mass-v3 approval sequence: a principal without project access is refused identically and never sees evidence identities", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const old = start.report!;
  const readable = new Set<string>();
  const access = (allowed: boolean) => ({
    async verifySnapshot(snapshot: LabSnapshot) {
      if (!allowed) throw new EvidenceUnavailable();
      readable.add(snapshot.revision);
    },
    async readIssue(id: string) {
      if (!allowed) throw new EvidenceUnavailable();
      return f.issues.get(id)!;
    },
  });
  const member = access(true);
  const outsider = access(false);
  const refusals: string[] = [];
  const outsiderAttempts = async (panel: PanelSnapshot, label: string) => {
    const writes = f.calls.filter(({ method }) => method !== "GET").length;
    const states = structuredClone(f.states);
    const hash = panel.report?.hash ?? old.hash;
    const attempts = [
      () => f.containment.snapshot(SITE, f.failure.issueId, HOLDER, panel.revision, outsider),
      // A stale pair, a current pair and a fabricated pair must all look alike.
      ...[
        [hash, panel.revision],
        [old.hash, start.revision],
        ["f".repeat(64), "e".repeat(64)],
      ].map(([h, r]) => [
        () => f.containment.hold(SITE, f.failure.issueId, f.lot.id, h, HOLDER, undefined, r, outsider),
        () => f.containment.sign(SITE, f.failure.issueId, f.lot.id, h, SIGNER, undefined, r, outsider),
        () => f.containment.draftNotice(SITE, f.failure.issueId, f.lot.id, h, HOLDER, undefined, r, outsider),
      ]).flat(),
      () => f.containment.recoverNotice(SITE, f.failure.issueId, f.lot.id, panel.revision, async () => {}, outsider),
    ];
    for (const attempt of attempts) {
      const error = await attempt().then(
        () => assert.fail(`${label}: outsider was served`),
        (caught: unknown) => caught,
      );
      assert(error instanceof EvidenceUnavailable, label);
      refusals.push((error as Error).message);
      for (const identity of [old.hash, panel.report?.hash, start.revision, panel.revision])
        if (identity) assert(!(error as Error).message.includes(identity), label);
    }
    assert.equal(f.calls.filter(({ method }) => method !== "GET").length, writes, `${label}: no Jira write`);
    assert.deepEqual(f.states, states, `${label}: no state change`);
  };
  const hold = (hash: string, revision: string, who = member) =>
    f.containment.hold(SITE, f.failure.issueId, f.lot.id, hash, HOLDER, undefined, revision, who);
  const approve = (panel: PanelSnapshot, revision = panel.revision) =>
    f.containment.sign(SITE, f.failure.issueId, f.lot.id, panel.report!.hash, SIGNER, undefined, revision, member);

  await outsiderAttempts(start, "before any hold");
  const first = await hold(old.hash, start.revision);
  await outsiderAttempts(start, "after hold");
  await approve(start);
  assert.equal((await f.release()).result, true);
  await outsiderAttempts(start, "after approval");

  await f.lab.saveMeasurements(SITE, start.revision, swap(start, "GP-BAL01-03", "GP-BAL01-20"));
  const revised = await f.panelNow();
  assert.equal((await f.release()).result, false);
  // E: a member holding the stale pair is told both identities. J: the outsider is not.
  await assert.rejects(approve(start), (error: Error) => {
    for (const identity of [old.hash, revised.report!.hash, start.revision, revised.revision])
      assert(error.message.includes(identity), identity);
    return true;
  });
  await outsiderAttempts(revised, "after correction");
  const renewed = await hold(revised.report!.hash, revised.revision);
  assert.notEqual(renewed.generation, first.generation);
  await outsiderAttempts(revised, "after renewed hold");
  await approve(revised);
  assert.equal((await f.release()).result, true);
  await outsiderAttempts(revised, "after second approval");
  assert(readable.has(start.revision) && readable.has(revised.revision));
  assert.equal(new Set(refusals).size, 1);
  assert.equal(refusals[0], "The requested evidence is unavailable.");
});
test("the Jira validator refuses release without identifying a calibration corrected to pass", async () => {
  const f = massV3();
  const reviewed = await f.panelNow();
  const hash = reviewed.report!.hash;
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, hash, SIGNER);
  assert.equal((await f.release()).result, true);

  const calibration = f.failure.record;
  assert(calibration.kind === "calibration");
  await f.lab.saveRecord(SITE, reviewed.revision, {
    ...calibration,
    data: { ...calibration.data, result: "pass", asFound: 0 },
  });
  const current = await f.panelNow();
  assert.equal(current.report, null);
  assert.notEqual(current.revision, reviewed.revision);
  const refusal = await f.release();
  assert.deepEqual(refusal, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["source-cleared"],
  });
  for (const identity of [f.failure.issueId, hash, reviewed.revision, current.revision])
    assert(!refusal.errorMessage?.includes(identity), "workflow refusal exposed evidence identity");
  assert.equal(f.issues.get(f.lot.issueId!)!.fields.status.name, "Held");
});

for (const check of ["decision", "workflow receipt"] as const)
test(`the native lot panel scopes its ${check} to caller visibility`, async () => {
  const f = massV3();
  let denySource = false;
  let denyFixture = false;
  const resolver = createLabResolver({
    db: f.db,
    readDb: f.db,
    appContext: () => ({}),
    service: f.lab,
    readService: f.lab,
    containment: f.containment,
    user: {
      async issue(id) {
        if (denySource && id === f.failure.issueId)
          throw new JiraError(403, "Private calibration");
        if (denyFixture && id === f.lot.issueId)
          throw new JiraError(403, "Private fixture lot");
        return f.jira.issue(id);
      },
      async requirePermission() {},
      async evidenceHandoff() { return undefined; },
      async evidenceReceipts() { return []; },
      async evidenceComment() { return undefined; },
    },
  });
  const read = (id = f.lot.issueId) => resolver({
    call: { functionKey: "panelSnapshot", payload: {} },
    context: { cloudId: SITE, extension: { issue: { id } } },
  }, { principal: { accountId: HOLDER } }) as Promise<{ ok: boolean; value: PanelView & { protection?: WorkflowProtection } }>;
  const reply = await read();
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.value.report, null);
  assert.equal(reply.value.lotContext?.lotId, f.lot.id);
  assert.equal(reply.value.lotContext?.sources[0].issueKey, f.failure.issueKey);
  assert.equal(reply.value.lotContext?.sources[0].readings.length, 7);
  const start = await f.panelNow();
  if (check === "workflow receipt") {
    const receipt = {
      transitionId: "32", transition: "Fixture transition", status: "Held",
      checkedAt: "2026-12-12T12:00:00Z", coverageId: "coverage", releaseStatus: "Done",
    };
    await f.db.putContainment(SITE, {
      version: 1, lotId: f.lot.id, lotIssueId: f.lot.issueId!,
      workflowProtection: {
        scope: JSON.stringify([start.settings.projectId, start.settings.issueTypeId, "done"]),
        correlated: true,
        receipt,
      },
    });
    const another = start.lots.find(({ id }) => id === "GP-26Q1")!;
    assert.deepEqual((await read(another.issueId)).value.protection, receipt);
    denyFixture = true;
    const otherLot = await read(another.issueId);
    assert.equal(otherLot.ok, true);
    assert.equal(otherLot.value.protection, undefined);
    return;
  }
  denySource = true;
  const unheld = await f.release();
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, start.report!.hash, HOLDER);
  const unsigned = await f.release();
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER);
  const approved = await read();
  assert.equal(approved.ok, true);
  assert.deepEqual(approved.value.lotContext?.sources, []);
  assert.equal(approved.value.lotContext?.held, false);
  assert.equal(approved.value.lotContext?.approval, "none");
  assert.equal(approved.value.lotContext?.releaseBlocked, false);
  await f.lab.saveMeasurements(SITE, start.revision, swap(start, "GP-BAL01-03", "GP-BAL01-20"));
  const revised = await f.panelNow();
  const restricted = await read() as { ok: boolean; value: PanelView & {
    lotContext?: { releaseBlocked?: boolean };
  } };
  assert.equal(restricted.ok, true);
  assert.deepEqual(restricted.value.lotContext?.sources, []);
  assert.equal(restricted.value.lotContext?.releaseBlocked, true);
  for (const identity of [f.failure.issueId, f.failure.issueKey, start.report!.hash, revised.revision])
    assert(!JSON.stringify(restricted).includes(identity), "lot panel exposed restricted evidence identity");
  const validate = createReleaseValidator({ appContext: () => ({}), jira: f.jira, containment: f.containment });
  const refusal = await validate({
    context: { cloudId: SITE, accountId: HOLDER },
    issue: { id: f.lot.issueId },
    transition: { to: { id: "42" } },
  });
  assert.equal(refusal.result, false);
  assert.deepEqual(unheld, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
  });
  assert.deepEqual(unsigned, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
  });
  assert.deepEqual(refusal, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
  });
  assert.equal(refusal.errorMessage,
    "The recorded approval covers earlier evidence. Use Repair hold, then a different person approves, or Clear stale hold if the panel shows it.");
  for (const identity of [f.failure.issueId, start.report!.hash, revised.report!.hash, start.revision, revised.revision])
    assert(!refusal.errorMessage?.includes(identity), "workflow refusal exposed restricted evidence identity");
});

test("the panel resolver completes original notice history when the source has no current failure", async () => {
  const f = massV3();
  const reviewed = await f.panelNow();
  f.faults.create = true;
  await assert.rejects(
    f.containment.draftNotice(SITE, f.failure.issueId, f.lot.id, reviewed.report!.hash, HOLDER),
    /Create acknowledgement interrupted/,
  );
  const calibration = f.failure.record;
  assert(calibration.kind === "calibration");
  await f.lab.saveRecord(SITE, reviewed.revision, {
    ...calibration,
    data: { ...calibration.data, result: "pass", asFound: 0 },
  });
  const resolver = createLabResolver({
    db: f.db,
    readDb: f.db,
    appContext: () => ({}),
    service: f.lab,
    readService: f.lab,
    containment: f.containment,
    user: {
      issue: (id) => f.jira.issue(id),
      async requirePermission(_project, permission) {
        assert.notEqual(permission, "CREATE_ISSUES");
      },
      async evidenceHandoff() {
        return undefined;
      },
      async evidenceReceipts() {
        return [];
      },
      async evidenceComment() {
        return undefined;
      },
    },
  });
  const invoke = (functionKey: string, payload: object) => resolver({
    call: { functionKey, payload },
    context: {
      cloudId: SITE,
      extension: { issue: { id: f.failure.issueId } },
    },
  }, { principal: { accountId: HOLDER } });
  const read = async () => {
    const reply = await invoke("panelSnapshot", {}) as { ok: boolean; value: PanelSnapshot & { containment: { historicalNoticeLots?: string[] } } };
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.value.report, null);
    return reply.value;
  };
  const pending = await read();
  assert.deepEqual(pending.containment.historicalNoticeLots, [f.lot.id]);
  const reply = await invoke("recoverNotice", { lotId: f.lot.id, revision: pending.revision });
  assert.deepEqual(reply, { ok: true, value: { lotId: f.lot.id } });
  assert.equal((await read()).containment.historicalNoticeLots, undefined);
  assert.equal(f.calls.filter(({ path, method }) => path === "/rest/api/3/issue" && method === "POST").length, 1);
  const notice = f.states.get(f.lot.issueId!)!.notice!;
  assert.equal(notice.ready, true);
  assert.equal(notice.hash, reviewed.report!.hash);
  assert.equal(notice.revision, reviewed.revision);
});

async function interruptedHistorical() {
  const f = fixture();
  f.faults.link = true;
  await assert.rejects(
    f.service.draftNotice(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
    /interrupted/,
  );
  const original = [...f.issues.values()].find(
    (issue) => issue.properties?.["asfound-notice"],
  )!;
  for (const row of f.panel.lab.measurements)
    if (row.lot === f.lot.id) row.at = "2026-01-20T09:00:00.000Z";
  const calibration = f.panel.lab.calibrations.find(
    (entry) => entry.id === SAMPLE_FAILURE_ID,
  )!;
  f.panel.report = reportForCalibration(f.panel.lab, calibration, "step");
  f.panel.revision = "b".repeat(64);
  return { f, original };
}

test("an unfinished historical notice is not disclosed to a caller who cannot read its Jira item", async () => {
  const { f, original } = await interruptedHistorical();
  const open = {
    async verifySnapshot() {},
    async readIssue(id: string) {
      return f.issues.get(id)!;
    },
  };
  const hidden = {
    ...open,
    async readIssue(id: string) {
      if (id === original.id) throw new EvidenceUnavailable();
      return f.issues.get(id)!;
    },
  };
  assert.deepEqual(
    (await f.service.snapshot(SITE, f.failure.issueId, HOLDER, f.panel.revision, open)).historicalNoticeLots,
    [f.lot.id],
  );
  await assert.rejects(
    f.service.snapshot(SITE, f.failure.issueId, HOLDER, f.panel.revision, hidden),
    EvidenceUnavailable,
  );
  await assert.rejects(
    f.service.recoverNotice(SITE, f.failure.issueId, f.lot.id, f.panel.revision, async () => {}, hidden),
    EvidenceUnavailable,
  );
});

test("WE-14: a known historical draft with unavailable labels stays unknown until restored", async (t) => {
  const { f, original } = await interruptedHistorical();
  const access = {
    async verifySnapshot() {},
    readIssue: (id: string) => f.jira.issue(id),
  };
  const read = () => f.service.snapshot(SITE, f.failure.issueId, HOLDER, f.panel.revision, access);
  const recover = () =>
    f.service.recoverNotice(SITE, f.failure.issueId, f.lot.id, f.panel.revision, async () => {}, access);
  const labels = original.fields.labels;
  for (const shape of ["null", "absent"] as const) {
    await t.test(shape, async () => {
      if (shape === "null") Object.assign(original.fields, { labels: null });
      else Reflect.deleteProperty(original.fields, "labels");
      try {
        const snapshot = await read();
        await assert.rejects(recover(), /notice work item no longer identifies this engine draft/i);
        assert.deepEqual({
          recovery: snapshot.historicalNoticeLots,
          draft: snapshot.holds.find(({ lotId }) => lotId === f.lot.id)?.noticeUnresolved,
        }, { recovery: undefined, draft: "unknown" });
      } finally {
        original.fields.labels = labels;
      }
    });
  }
  assert.deepEqual((await read()).historicalNoticeLots, [f.lot.id]);
  assert.deepEqual(await recover(), { lotId: f.lot.id });
  assert.equal((await read()).historicalNoticeLots, undefined);
  assert.equal(f.creates, 1);
});

test("the calibration behind a superseded notice is verified as a decision source", async () => {
  const f = fixture();
  await f.service.draftNotice(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER);
  const state = f.states.get(f.lot.issueId!)!;
  state.notice!.supersedes = {
    issueId: "88888",
    calibrationIssueId: "99999",
    hash: "c".repeat(64),
    revision: "d".repeat(64),
    label: "asfound-notice-old",
  };
  const access = {
    async verifySnapshot() {},
    async readIssue(id: string) {
      if (id === "99999" || id === "88888") throw new EvidenceUnavailable();
      return f.issues.get(id)!;
    },
  };
  await assert.rejects(
    f.service.snapshot(SITE, f.failure.issueId, HOLDER, undefined, access),
    EvidenceUnavailable,
  );
});

test("recoverNotice stays pending if verification fails after the Jira write and retries without duplicates", async () => {
  const { f, original } = await interruptedHistorical();
  let checks = 0;
  const denied = new EvidenceUnavailable();
  const access = {
    async verifySnapshot() {
      if (++checks === 2) throw denied;
    },
    async readIssue(id: string) {
      return f.issues.get(id)!;
    },
  };
  const run = () =>
    f.service.recoverNotice(SITE, f.failure.issueId, f.lot.id, f.panel.revision, async () => {}, access);
  await assert.rejects(run, denied);
  assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, false);
  const issues = structuredClone(f.issues);
  assert.deepEqual(await run(), { lotId: f.lot.id });
  assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, true);
  assert.deepEqual(f.issues, issues);
  assert.equal(original.fields.issuelinks.length, 1);
  assert.equal(f.creates, 1);
});
test("mass-v3 zero-consequence swap expires approval and explains the identity rule", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const old = start.report!;
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, old.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, old.hash, SIGNER);
  assert.equal((await f.release()).result, true);
  await f.lab.saveMeasurements(
    SITE,
    start.revision,
    swap(start, "GP-BAL01-01", "GP-BAL01-17"),
  );
  const revised = await f.panelNow();
  assert.deepEqual(outcomes(revised.report!), outcomes(old));
  assert.deepEqual(revised.report!.lots, old.lots);
  assert.deepEqual(revised.report!.held, old.held);
  assert.notEqual(revised.report!.hash, old.hash);
  assert.notEqual(revised.revision, start.revision);
  const refusal = await f.release();
  assert.deepEqual(refusal, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
  });
  await assert.rejects(
    f.containment.sign(
      SITE,
      f.failure.issueId,
      f.lot.id,
      revised.report!.hash,
      SIGNER,
      undefined,
      revised.revision,
    ),
    (error: Error) => {
      assert.match(error.message, /binds approval to evidence identity.*does not judge materiality/i);
      return [old.hash, revised.report!.hash, start.revision, revised.revision].every(
        (identity) => error.message.includes(identity),
      );
    },
  );
});

test("release blocks without an independent signature and permits the current second signature", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
    /different person/,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    true,
  );
  assert.equal(
    (await f.service.snapshot(SITE, f.failure.issueId, HOLDER)).holds[0]
      .maySign,
    false,
  );
});

test("containment verifies the lease-held evidence before replying or changing Jira", async () => {
  const f = fixture();
  const denied = new Error("The requested evidence is unavailable.");
  const access = {
    async verifySnapshot(snapshot: LabSnapshot) {
      assert.equal(snapshot.revision, f.panel.revision);
      throw denied;
    },
    async readIssue(id: string) {
      return f.issues.get(id)!;
    },
  };
  await assert.rejects(f.service.snapshot(SITE, f.failure.issueId, HOLDER, undefined, access), denied);
  for (const operation of ["hold", "sign", "draftNotice"] as const)
    await assert.rejects(f.service[operation](
      SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER, undefined, undefined, access,
    ), denied);
  assert.equal(f.calls.length, 0);
  assert.equal(f.states.size, 0);
});

for (const operation of ["hold", "sign", "draftNotice"] as const)
  test(`${operation} stays pending if verification fails after Jira writes and retries without duplicates`, async () => {
    const f = fixture();
    const args = [SITE, f.failure.issueId, f.lot.id, f.report.hash] as const;
    if (operation === "sign") await f.service.hold(...args, HOLDER);
    const actor = operation === "sign" ? SIGNER : HOLDER;
    const denied = new Error("The requested evidence is unavailable.");
    let checks = 0;
    const access = {
      async verifySnapshot(snapshot: LabSnapshot) {
        assert.equal(snapshot.revision, f.panel.revision);
        if (++checks === 2) throw denied;
      },
      async readIssue(id: string) {
        return f.issues.get(id)!;
      },
    };
    const run = () => f.service[operation](...args, actor, undefined, undefined, access);
    await assert.rejects(run, denied);
    assert.equal(checks, 2);
    const issueId = f.lot.issueId!;
    const decision = operation === "draftNotice" ? "notice" : "hold";
    const pending = f.states.get(issueId)!;
    assert.equal(pending[decision]!.ready, false);
    if (operation === "draftNotice") {
      assert.equal(f.creates, 1);
      const notice = f.issues.get(pending.notice!.issueId!)!;
      assert.equal(notice.fields.issuelinks.length, 1);
    } else {
      assert.equal(f.comments.get(issueId)?.length, operation === "sign" ? 2 : 1);
      assert.equal(await f.service.validateRelease(SITE, issueId, "Released"), false);
    }

    const issues = structuredClone(f.issues);
    const comments = structuredClone(f.comments);
    const result = await run();
    assert.equal(checks, 4);
    assert.equal(f.states.get(issueId)![decision]!.ready, true);
    assert.deepEqual(f.issues, issues);
    assert.deepEqual(f.comments, comments);
    if (operation === "draftNotice")
      assert.equal(result.noticeIssueId, pending.notice!.issueId);
    else {
      assert.equal(result.generation, pending.hold!.generation);
      assert.equal(result.approved, operation === "sign");
    }
  });

test("containment verifies prior decision sources before their status appears in a view", async () => {
  const f = fixture();
  await f.service.hold(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER);
  const state = f.states.get(f.lot.issueId!)!;
  state.hold!.calibrationIssueId = "99999";
  const denied = new Error("The requested evidence is unavailable.");
  const access = {
    async verifySnapshot() {},
    async readIssue(id: string) {
      if (id === "99999") throw denied;
      return f.issues.get(id)!;
    },
  };
  await assert.rejects(f.service.snapshot(SITE, f.failure.issueId, HOLDER, undefined, access), denied);
});

test("orphan Jira hold markers remain unresolved through ordinary hold and approval", async () => {
  for (const kind of ["label", "property", "both"]) {
    const f = fixture();
    const issue = f.issues.get(f.lot.issueId!)!;
    if (kind !== "label") issue.properties!["asfound-containment"] = { held: true, approved: true };
    if (kind !== "property") issue.fields.labels.push(HELD_LABEL);
    const original = structuredClone(issue);
    await assert.rejects(
      f.service.hold(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
      /unresolved Jira hold/i,
    );
    await assert.rejects(f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, SIGNER), /place a hold/i);
    assert.equal(await f.service.validateRelease(SITE, issue.id, "Released"), false);
    assert.deepEqual(issue, original);
    assert.equal(f.states.get(issue.id), undefined);
    assert.deepEqual(f.calls.filter(({ method }) => method !== "GET"), []);
  }
});

test("the validator ignores erased markers, and stale evidence invalidates approval", async () => {
  const f = fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  issue.properties = { asfound: issue.properties?.asfound };
  issue.fields.labels = [SAMPLE_LABEL];
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Released"),
    false,
  );
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  f.panel.revision = "b".repeat(64);
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Released"),
    false,
  );
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, SIGNER),
    /changed|new hold/i,
  );
});

for (const phase of ["property", "label", "transition"] as const)
  test(`hold recovers an interrupted ${phase} without a duplicate transition or audit`, async () => {
    const f = fixture();
    f.faults[phase] = true;
    await assert.rejects(
      f.service.hold(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
      /interrupted/,
    );
    assert.equal(
      await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
      false,
    );
    await f.service.hold(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    );
    await f.service.hold(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    );
    assert.equal(
      f.calls.filter(
        (call) => call.path.endsWith("/transitions") && call.method === "POST",
      ).length,
      1,
    );
    assert.equal(f.comments.get(f.lot.issueId!)?.length, 1);
    assert.equal(
      f.issues
        .get(f.lot.issueId!)!
        .fields.labels.filter((label) => label === HELD_LABEL).length,
      1,
    );
  });

test("draft numbers and text are deterministic engine output and an uncertain create is recovered before linking", async () => {
  const f = fixture();
  f.faults.create = true;
  const unit = f.panel.lab.instruments.find(
    ({ id }) => id === f.report.failure.instrumentId,
  )!.unit;
  const text = draftNoticeText(
    f.report,
    f.lot.id,
    `/browse/${f.failure.issueKey}`,
    unit,
  );
  assert.equal(
    text,
    draftNoticeText(f.report, f.lot.id, `/browse/${f.failure.issueKey}`, unit),
  );
  assert(text.includes(String(f.report.failure.asFound)));
  assert(
    text.includes(f.report.lots.find((lot) => lot.lot === f.lot.id)!.verdict),
  );
  assert.match(text, /draft|human/i);
  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    ),
    /interrupted/,
  );
  f.faults.hidden = true;
  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    ),
    /unknown outcome/,
  );
  f.faults.hidden = false;
  const state = await f.service.draftNotice(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert(state.noticeIssueId);
  await f.service.draftNotice(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(f.creates, 1);
  assert.equal(
    f.calls.filter((call) => call.path === "/rest/api/3/issueLink").length,
    1,
  );
});

test("rejects stale clients, missing holds, denied target permission, and concurrent mutations before writes", async (context) => {
  const f = fixture();
  await assert.rejects(
    f.service.hold(SITE, f.failure.issueId, f.lot.id, "0".repeat(64), HOLDER),
    /changed|reload/i,
  );
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, SIGNER),
    /hold/i,
  );
  await assert.rejects(
    f.service.hold(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
      async () => {
        throw new Error("Edit denied");
      },
    ),
    /Edit denied/,
  );
  assert.equal(f.calls.filter((call) => call.method !== "GET").length, 0);
  await f.db.acquireLease(SITE, "sample", "another-operation");
  await refuseAfterWait(
    context,
    f.service.hold(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
    /running|retry/i,
  );
});

test("a user containment action bounds its lease wait by elapsed invocation time", async (context) => {
  const f = fixture();
  assert.equal(await f.db.acquireLease(SITE, "sample", "background-trigger"), true);
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 7_000 });
  let settled = false;
  let error: unknown;
  const running = f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
    undefined,
    undefined,
    undefined,
    0,
  ).then(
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
  const elapsed = Date.now();
  context.mock.timers.reset();
  assert.match(String((error as Error).message), /running/);
  assert.ok(elapsed <= 10_000, `acquired at ${elapsed} ms`);
});

test("a user action waits for a background holder that finishes within the wait window", async () => {
  const f = fixture();
  assert.equal(
    await f.db.acquireLease(SITE, "sample", "background-trigger"),
    true,
  );
  setTimeout(() => {
    void f.db.releaseLease(SITE, "sample", "background-trigger");
  }, 100);
  const held = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(held.held, true);
  assert.equal(await f.db.acquireLease(SITE, "sample", "after-action"), true);
  await f.db.releaseLease(SITE, "sample", "after-action");
});

test("a new hold generation invalidates the old signer after the notebook changes", async () => {
  const f = fixture();
  const first = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  f.panel.revision = "c".repeat(64);
  const next = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.notEqual(next.generation, first.generation);
  assert.equal(next.approved, false);
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  assert.equal(
    (await f.service.snapshot(SITE, f.failure.issueId, SIGNER)).holds.find(
      (entry) => entry.lotId === f.lot.id,
    )!.maySign,
    true,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    true,
  );
});

test("repairing a self-approved hold clears the signer so a different person can approve", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const state = f.states.get(f.lot.issueId!)!;
  state.hold!.signer = HOLDER;
  state.hold!.signedAt = "2026-01-01T00:00:00.000Z";
  const selfApproved = state.hold!.generation;
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  const repaired = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  const renewed = f.states.get(f.lot.issueId!)!.hold!;
  assert.notEqual(renewed.generation, selfApproved);
  assert.equal(renewed.by, SIGNER);
  assert.equal(renewed.signer, undefined);
  assert.equal(renewed.ready, true);
  assert.equal(repaired.gate, "awaiting-approval");
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    JUDGE,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    true,
  );
});

test("repairing a self-signed interrupted hold clears the signer so a different person can approve", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const state = f.states.get(f.lot.issueId!)!;
  state.hold!.signer = HOLDER;
  state.hold!.signedAt = "2026-01-01T00:00:00.000Z";
  state.hold!.ready = false;
  const selfApproved = state.hold!.generation;
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  const repaired = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  const renewed = f.states.get(f.lot.issueId!)!.hold!;
  assert.notEqual(renewed.generation, selfApproved);
  assert.equal(renewed.by, SIGNER);
  assert.equal(renewed.signer, undefined);
  assert.equal(renewed.ready, true);
  assert.equal(repaired.gate, "awaiting-approval");
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    JUDGE,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    true,
  );
});

test("an earlier panel cannot approve a renewed hold with the same report hash", async () => {
  const f = fixture();
  const hash = f.report.hash;
  const old = f.panel.revision;
  f.panel.revision = "b".repeat(64);
  await f.service.hold(SITE, f.failure.issueId, f.lot.id, hash, HOLDER);
  await assert.rejects(
    f.service.sign(
      SITE,
      f.failure.issueId,
      f.lot.id,
      hash,
      SIGNER,
      undefined,
      old,
    ),
    (error: Error) =>
      [hash, old, f.panel.revision].every((identity) =>
        error.message.includes(identity),
      ),
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
});

for (const operation of ["hold", "draftNotice"] as const)
  test(`${operation} refuses an earlier revision with the same report hash before writing`, async () => {
    const f = fixture();
    const old = f.panel.revision;
    f.panel.revision = "b".repeat(64);
    await assert.rejects(
      f.service[operation](
        SITE,
        f.failure.issueId,
        f.lot.id,
        f.report.hash,
        HOLDER,
        undefined,
        old,
      ),
      (error: Error) =>
        [f.report.hash, old, f.panel.revision].every((identity) =>
          error.message.includes(identity),
        ),
    );
    assert(f.calls.every(({ method }) => method === "GET"));
    assert.equal(f.states.size, 0);
  });

test("retrying a second signature creates one audit and safe views contain no account identifiers", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  f.faults.property = true;
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, SIGNER),
    /interrupted/,
  );
  assert.equal(
    (await f.service.snapshot(SITE, f.failure.issueId, SIGNER)).holds.find(
      (entry) => entry.lotId === f.lot.id,
    )!.maySign,
    true,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  assert.equal(f.comments.get(f.lot.issueId!)?.length, 2);
  const safe = JSON.stringify(
    await f.service.snapshot(SITE, f.failure.issueId, SIGNER),
  );
  assert(!safe.includes(HOLDER));
  assert(!safe.includes(SIGNER));
  f.issues.get(f.lot.issueId!)!.properties!["asfound-containment"] = {
    held: true,
    approved: true,
  };
  const current = (
    await f.service.snapshot(SITE, f.failure.issueId, SIGNER)
  ).holds.find((entry) => entry.lotId === f.lot.id)!;
  assert.equal(current.approved, false);
});

test("release gating follows the administrator's destination status; unflagged unheld lots remain available", async () => {
  const f = fixture(SAMPLES["mass-v3"]);
  f.panel.settings.releaseStatus = "Quality released";
  const clear = f.panel.lots.find(({ id }) => id === "GP-26Q1")!;
  const flaggedLot = f.panel.lots.find(({ id }) => id === "GP-26Q4")!;
  assert.equal(
    await f.service.validateRelease(SITE, clear.issueId!, "Quality released"),
    true,
  );
  assert.equal(
    await f.service.validateRelease(SITE, flaggedLot.issueId!, "Quality released"),
    false,
  );
  await f.service.hold(
    SITE,
    f.failure.issueId,
    "GP-26Q1",
    f.report.hash,
    HOLDER,
  );
  assert.equal(
    await f.service.validateRelease(SITE, clear.issueId!, "QUALITY RELEASED"),
    false,
  );
  assert.equal(
    await f.service.validateRelease(SITE, clear.issueId!, "Released"),
    true,
  );
});

test("an interrupted notice link is retried once and a hidden target cannot be linked or marked ready", async () => {
  const f = fixture();
  f.faults.link = true;
  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    ),
    /interrupted/,
  );
  await f.service.draftNotice(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(f.creates, 1);
  assert.equal(
    f.calls.filter((call) => call.path === "/rest/api/3/issueLink").length,
    1,
  );
  const second = fixture();
  await assert.rejects(
    second.service.draftNotice(
      SITE,
      second.failure.issueId,
      second.lot.id,
      second.report.hash,
      HOLDER,
      async (id) => {
        if (id !== second.lot.issueId) throw new Error("Hidden notice");
      },
    ),
    /Hidden notice/,
  );
  assert.equal(second.states.get(second.lot.issueId!)!.notice!.ready, false);
  assert.equal(
    second.calls.filter((call) => call.path === "/rest/api/3/issueLink").length,
    0,
  );
});

test("a recovered notice with forged engine text cannot be returned as the deterministic draft", async () => {
  const f = fixture();
  f.faults.create = true;
  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    ),
    /interrupted/,
  );
  const notice = [...f.issues.values()].find(
    (issue) => issue.properties?.["asfound-notice"],
  );
  assert(notice);
  notice.fields.description = { type: "doc", version: 1, content: [] };
  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    ),
    /differs from the engine/,
  );
  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    ),
    /differs from the engine/,
  );
  assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, false);
  assert.equal(f.creates, 1);
});

test("an already-ready notice preserves later human edits", async () => {
  const f = fixture();
  const initial = await f.service.draftNotice(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  f.issues.get(initial.noticeIssueId!)!.fields.description = {
    type: "doc",
    version: 1,
    content: [],
  };
  const retried = await f.service.draftNotice(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(retried.noticeIssueId, initial.noticeIssueId);
  assert.equal(f.creates, 1);
});

test("the panel and action views hide a Jira draft already marked superseded", async () => {
  const f = fixture();
  const draft = await f.service.draftNotice(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  await f.jira.addLabel(draft.noticeIssueId!, "asfound-notice-superseded");
  const panel = await f.service.snapshot(SITE, f.failure.issueId);
  assert.equal(
    panel.holds.find(({ lotId }) => lotId === f.lot.id)?.noticeIssueId,
    undefined,
  );
  const held = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(held.noticeIssueId, undefined);
  const signed = await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  assert.equal(signed.noticeIssueId, undefined);
  assert.equal(signed.approved, true);
});

test("an obsolete draft disappears from current views and its replacement retains the Jira history", async () => {
  const f = fixture();
  const draft = () =>
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    );
  const first = await draft();
  const old = f.issues.get(first.noticeIssueId!)!;
  old.fields.description = { type: "doc", version: 1, content: [] };
  await f.jira.comment(old.id, "Human disposition is still pending.");
  const history = structuredClone({
    description: old.fields.description,
    properties: old.properties,
    comments: f.comments.get(old.id),
  });
  f.panel.revision = "b".repeat(64); // The report hash may be unchanged.
  const before = f.calls.length;
  const snapshot = await f.service.snapshot(SITE, f.failure.issueId);
  assert.equal(
    snapshot.holds.find(({ lotId }) => lotId === f.lot.id)?.noticeIssueId,
    undefined,
  );
  assert(f.calls.slice(before).every(({ method }) => method === "GET"));
  const hold = await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const approval = await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  assert.equal(hold.noticeIssueKey, undefined);
  assert.equal(approval.noticeIssueKey, undefined);

  await assert.rejects(
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
      async (id) => {
        if (id === old.id)
          throw new Error("Historical draft permission denied");
      },
    ),
    /Historical draft permission denied/,
  );
  assert.equal(f.creates, 1);

  f.faults.create = true;
  await assert.rejects(draft(), /Create acknowledgement interrupted/);
  f.faults.hidden = true;
  await assert.rejects(draft(), /unknown outcome/);
  f.faults.hidden = false;
  f.faults.label = true;
  await assert.rejects(draft(), /Label acknowledgement interrupted/);
  const current = await draft();
  assert.equal((await draft()).noticeIssueId, current.noticeIssueId);
  assert.equal(f.creates, 2);
  assert.deepEqual(
    f.issues
      .get(current.noticeIssueId!)!
      .fields.issuelinks.map((link) => link.outwardIssue?.id),
    [f.lot.issueId, old.id],
  );
  assert.equal(
    old.fields.labels.filter((label) => label === "asfound-notice-superseded")
      .length,
    1,
  );
  assert.deepEqual(
    {
      description: old.fields.description,
      properties: old.properties,
      comments: f.comments.get(old.id),
    },
    history,
  );

  // Restoring byte-identical evidence creates a new successor, never a cycle.
  f.panel.revision = "a".repeat(64);
  const restored = await draft();
  assert.notEqual(restored.noticeIssueId, old.id);
  assert.equal(f.creates, 3);
  assert.deepEqual(
    f.issues
      .get(restored.noticeIssueId!)!
      .fields.issuelinks.map((link) => link.outwardIssue?.id),
    [f.lot.issueId, current.noticeIssueId],
  );
  assert(
    f.issues
      .get(current.noticeIssueId!)!
      .fields.labels.includes("asfound-notice-superseded"),
  );
});

test("a definitive create refusal between revisions retains the actual predecessor", async () => {
  const f = fixture();
  const draft = () =>
    f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    );
  const original = await draft();
  const old = f.issues.get(original.noticeIssueId!)!;
  f.panel.revision = "b".repeat(64);
  for (const status of [400, 429]) {
    f.faults.rejectCreate = status;
    await assert.rejects(draft(), new RegExp(String(status)));
  }
  assert(!old.fields.labels.includes("asfound-notice-superseded"));
  f.panel.revision = "c".repeat(64);
  f.faults.rejectCreate = 0;
  const current = await draft();
  assert.equal(f.creates, 2);
  assert(
    f.issues
      .get(current.noticeIssueId!)!
      .fields.issuelinks.some((link) => link.outwardIssue?.id === old.id),
  );
  assert(old.fields.labels.includes("asfound-notice-superseded"));
});

for (const phase of ["create", "link"] as const) {
  test(`an interrupted notice ${phase} recovers its original evidence after Lab edits`, async () => {
    const f = fixture();
    f.faults[phase] = true;
    await assert.rejects(
      f.service.draftNotice(
        SITE,
        f.failure.issueId,
        f.lot.id,
        f.report.hash,
        HOLDER,
      ),
      /interrupted/,
    );
    const original = [...f.issues.values()].find(
      (issue) => issue.properties?.["asfound-notice"],
    )!;
    const description = structuredClone(original.fields.description);
    const property = structuredClone(original.properties!["asfound-notice"]);
    f.panel.revision = "b".repeat(64);
    f.panel.lab.measurements[0].value += 1;
    const calibration = f.panel.lab.calibrations.find(
      (entry) => entry.id === SAMPLE_FAILURE_ID,
    )!;
    const changed = reportForCalibration(f.panel.lab, calibration, "step");
    assert.notEqual(changed.hash, f.report.hash);
    f.panel.report = changed;
    if (phase === "create") {
      f.faults.hidden = true;
      await assert.rejects(
        f.service.draftNotice(
          SITE,
          f.failure.issueId,
          f.lot.id,
          changed.hash,
          HOLDER,
        ),
        /unknown outcome/,
      );
      assert.equal(f.creates, 1);
      f.faults.hidden = false;
    }
    const current = await f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      changed.hash,
      HOLDER,
    );
    assert.notEqual(current.noticeIssueId, original.id);
    assert.equal(f.creates, 2);
    assert.deepEqual(original.fields.description, description);
    assert.deepEqual(original.properties!["asfound-notice"], property);
    const saved = f.states.get(f.lot.issueId!)!.notice!;
    assert.equal(saved.hash, changed.hash);
    assert.equal(saved.revision, "b".repeat(64));
    assert.equal(saved.ready, true);
    assert.equal(saved.pending, false);
    assert.equal(
      f.calls.filter((call) => call.path === "/rest/api/3/issueLink").length,
      3,
    );
    const retry = await f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      changed.hash,
      HOLDER,
    );
    assert.equal(current.noticeIssueId, retry.noticeIssueId);
    assert.equal(f.creates, 2);
    assert.equal(f.states.get(f.lot.issueId!)!.notice!.hash, changed.hash);
    assert.deepEqual(original.fields.description, description);
  });

  test(`an interrupted notice ${phase} still rejects altered original text after a revision change`, async () => {
    const f = fixture();
    f.faults[phase] = true;
    await assert.rejects(
      f.service.draftNotice(
        SITE,
        f.failure.issueId,
        f.lot.id,
        f.report.hash,
        HOLDER,
      ),
      /interrupted/,
    );
    f.panel.revision = "b".repeat(64);
    const original = [...f.issues.values()].find(
      (issue) => issue.properties?.["asfound-notice"],
    )!;
    original.fields.description = { type: "doc", version: 1, content: [] };
    for (let attempt = 0; attempt < 2; attempt++)
      await assert.rejects(
        f.service.draftNotice(
          SITE,
          f.failure.issueId,
          f.lot.id,
          f.report.hash,
          HOLDER,
        ),
        /differs from the engine/,
      );
    assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, false);
    assert.equal(f.creates, 1);
  });

  test(`an interrupted notice ${phase} recovers when edited measurement dates remove its lot from the report`, async () => {
    const f = fixture();
    f.faults[phase] = true;
    await assert.rejects(
      f.service.draftNotice(
        SITE,
        f.failure.issueId,
        f.lot.id,
        f.report.hash,
        HOLDER,
      ),
      /interrupted/,
    );
    const original = [...f.issues.values()].find(
      (issue) => issue.properties?.["asfound-notice"],
    )!;
    const description = structuredClone(original.fields.description);
    for (const row of f.panel.lab.measurements)
      if (row.lot === f.lot.id) row.at = "2026-01-20T09:00:00.000Z";
    const calibration = f.panel.lab.calibrations.find(
      (entry) => entry.id === SAMPLE_FAILURE_ID,
    )!;
    const changed = reportForCalibration(f.panel.lab, calibration, "step");
    assert(!changed.lots.some((lot) => lot.lot === f.lot.id));
    f.panel.report = changed;
    f.panel.revision = "b".repeat(64);
    await assert.rejects(
      f.service.draftNotice(
        SITE,
        f.failure.issueId,
        f.lot.id,
        f.report.hash,
        HOLDER,
      ),
      /evidence changed/,
    );
    await assert.rejects(
      f.service.hold(SITE, f.failure.issueId, f.lot.id, changed.hash, HOLDER),
      /mapped lot/,
    );
    const snapshot = await f.service.snapshot(SITE, f.failure.issueId, HOLDER, f.panel.revision);
    assert.deepEqual(snapshot.historicalNoticeLots, [f.lot.id]);
    const recover = f.service.recoverNotice.bind(f.service, SITE, f.failure.issueId, f.lot.id);
    await assert.rejects(recover("d".repeat(64), async () => {}), /revision changed/);
    await assert.rejects(
      recover(f.panel.revision, async (id: string, action: string) => {
        if (id === original.id && action === "link")
          throw new Error("Notice link denied");
      }),
      /Notice link denied/,
    );
    assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, false);
    assert.deepEqual(
      await recover(f.panel.revision, async () => {}),
      { lotId: f.lot.id },
    );
    assert.equal(
      (await f.service.snapshot(SITE, f.failure.issueId)).holds.find(
        ({ lotId }) => lotId === f.lot.id,
      )?.noticeIssueId,
      undefined,
    );
    assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, true);
    assert.deepEqual(original.fields.description, description);
    assert.deepEqual(await recover(f.panel.revision, async () => {}), { lotId: f.lot.id });
    assert.equal(f.creates, 1);
    assert.equal(
      f.calls.filter((call) => call.path === "/rest/api/3/issueLink").length,
      1,
    );
  });
}

test("settings saved without a release status keep the old Released gate", async () => {
  const f = fixture();
  assert.equal(LEGACY_RELEASE_STATUS, "Released");
  assert.equal(f.panel.settings.releaseStatus, undefined);
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    false,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Done"),
    true,
  );
  f.panel.settings.releaseStatus = "Done";
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Done"),
    false,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
    true,
  );
});

const labPath = (key: string) => `/jira/software/projects/${key}/apps/a/e`;
const guardComments = (f: ReturnType<typeof fixture>, issueId: string) =>
  (f.comments.get(issueId) ?? [])
    .map((entry) => JSON.stringify(entry.body))
    .filter((body) => body.includes("Jira change"));

async function releasedUnapproved(f: ReturnType<typeof fixture>) {
  f.panel.settings.releaseStatus = "Done";
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.fields.status = { name: "Done" };
  return issue;
}

test("the release revert guard does not wait for a lease held by a user action", async (context) => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  assert.equal(await f.db.acquireLease(SITE, "sample", "user-action"), true);
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  let settled = false;
  let error: unknown;
  const running = f.service.revertRelease(
    SITE,
    issue.id,
    { id: "9002", from: "41" },
    labPath,
  ).then(
    () => {
      settled = true;
    },
    (cause: unknown) => {
      settled = true;
      error = cause;
    },
  );
  for (let i = 0; i < 40 && !settled; i++)
    await new Promise<void>((resolve) => setImmediate(resolve));
  if (!settled) context.mock.timers.reset();
  assert.equal(settled, true, "the revert guard must not wait for the lease");
  await running;
  context.mock.timers.reset();
  assert.match(String((error as Error).message), /running/);
  assert.equal(issue.fields.status.name, "Done");
});

test("revert guard moves an unapproved release back as the app with one comment linking the Lab page", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const before = f.calls.length;
  await f.service.revertRelease(
    SITE,
    issue.id,
    { id: "9001", from: "41" },
    labPath,
  );
  assert.equal(issue.fields.status.name, "Held");
  assert.deepEqual(
    f.calls
      .slice(before)
      .filter(
        (call) => call.method === "POST" && call.path.endsWith("/transitions"),
      )
      .map((call) => call.body),
    [{ transition: { id: "51" } }],
  );
  const posted = guardComments(f, issue.id);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /moved back to Held/);
  assert.match(posted[0], /\/jira\/software\/projects\/LAB\/apps\/a\/e/);
  assert.match(posted[0], /Jira change 9001/);
  assert.match(posted[0], /second-person approval/);
  assert.doesNotMatch(posted[0], /sign/i);
  assert.doesNotMatch(posted[0], /"mention"/);
  assert(!issue.fields.labels.includes(UNAPPROVED_LABEL));

  // The same event delivered again, and the event of the app's own move
  // back, find the item outside the release status: nothing more happens.
  const after = f.calls.length;
  await f.service.revertRelease(
    SITE,
    issue.id,
    { id: "9001", from: "41" },
    labPath,
  );
  assert.equal(
    f.calls.slice(after).filter((call) => call.method !== "GET").length,
    0,
  );
  assert.equal(guardComments(f, issue.id).length, 1);
});

test("revert guard is idle when the release has second-person approval", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  issue.fields.status = { name: "Held" };
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  issue.fields.status = { name: "Done" };
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const before = f.calls.length;
  await f.service.revertRelease(
    SITE,
    issue.id,
    { id: "9002", from: "41" },
    labPath,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(
    f.calls.slice(before).filter((call) => call.method !== "GET").length,
    0,
  );
  assert.equal(guardComments(f, issue.id).length, 0);
});

test("revert guard labels, and never moves, a lot whose previous status is another release status, in either direction", async () => {
  // Moves between the primary and an additional release status, both ways.
  for (const [primary, additional] of [["Done", "Shipped"], ["Shipped", "Done"]]) {
    const f = fixture();
    const issue = await releasedUnapproved(f);
    f.panel.settings.releaseStatus = primary;
    f.panel.settings.additionalReleaseStatuses = [additional];
    f.back.push({ id: "52", name: "Return", to: { id: "43", name: "Shipped" } });
    const before = f.calls.length;
    await f.service.revertRelease(SITE, issue.id, { id: "9010", from: "43" }, labPath);
    assert.equal(issue.fields.status.name, "Done", primary);
    assert.equal(
      f.calls.slice(before).filter((call) => call.method === "POST" && call.path.endsWith("/transitions")).length,
      0,
      primary,
    );
    assert(issue.fields.labels.includes(UNAPPROVED_LABEL), primary);
    const posted = guardComments(f, issue.id);
    assert.equal(posted.length, 1, primary);
    assert.match(posted[0], /left in place: its previous status is also a release status/);
    assert.match(posted[0], new RegExp(`Label ${UNAPPROVED_LABEL} added`));
    assert.doesNotMatch(posted[0], /moved back/);
  }
});

test("revert guard leaves an approved lot moved between release statuses alone, and labels it in place once its evidence changes", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.panel.settings.additionalReleaseStatuses = ["Shipped"];
  issue.fields.status = { name: "Held" };
  await f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, SIGNER);
  issue.fields.status = { name: "Done" };
  f.back.push({ id: "52", name: "Return", to: { id: "43", name: "Shipped" } });
  const before = f.calls.length;
  await f.service.revertRelease(SITE, issue.id, { id: "9011", from: "43" }, labPath);
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(f.calls.slice(before).filter((call) => call.method !== "GET").length, 0);
  assert.equal(guardComments(f, issue.id).length, 0);
  // A later Lab save makes the approval stale: the lot is labelled where it is, not moved back.
  f.panel.revision = "b".repeat(64);
  await f.service.revertRelease(SITE, issue.id, { id: "9012", from: "43" }, labPath);
  assert.equal(issue.fields.status.name, "Done");
  assert(issue.fields.labels.includes(UNAPPROVED_LABEL));
  assert.match(guardComments(f, issue.id)[0], /previous status is also a release status/);
});

test("revert guard without a transition back comments once and labels the item, idempotently", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  for (let i = 0; i < 2; i++)
    await f.service.revertRelease(
      SITE,
      issue.id,
      { id: "9003", from: "41" },
      labPath,
    );
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(
    issue.fields.labels.filter((label) => label === UNAPPROVED_LABEL).length,
    1,
  );
  const posted = guardComments(f, issue.id);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /could not be moved back/);
  assert.match(posted[0], /asfound-release-unapproved/);
  assert.match(posted[0], /\/jira\/software\/projects\/LAB\/apps\/a\/e/);

  // A later, separate release attempt gets its own comment; the label stays single.
  await f.service.revertRelease(
    SITE,
    issue.id,
    { id: "9004", from: "41" },
    labPath,
  );
  assert.equal(guardComments(f, issue.id).length, 2);
  assert.equal(
    issue.fields.labels.filter((label) => label === UNAPPROVED_LABEL).length,
    1,
  );
});

test("revert guard never touches an item without a hold", async () => {
  const f = fixture();
  f.panel.settings.releaseStatus = "Done";
  const instrument = f.issues.get(
    f.panel.records.find((entry) => entry.record.kind === "instrument")!
      .issueId!,
  )!;
  instrument.fields.status = { name: "Done" };
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const before = f.calls.length;
  await f.service.revertRelease(
    SITE,
    instrument.id,
    { id: "9005", from: "41" },
    labPath,
  );
  assert.equal(instrument.fields.status.name, "Done");
  assert.equal(
    f.calls.slice(before).filter((call) => call.method !== "GET").length,
    0,
  );
});

/** A held lot that a second person approved, then released. */
async function releasedApproved(f: ReturnType<typeof fixture>) {
  const issue = await releasedUnapproved(f);
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  issue.fields.status = { name: "Done" };
  return issue;
}

test("release refuses an approval invalidated by erasure during the Jira evidence read", async () => {
  const f = fixture();
  const issue = await releasedApproved(f);
  assert.equal(await f.service.validateRelease(SITE, issue.id, "Done"), true);
  const readIssue = f.jira.issue.bind(f.jira);
  f.jira.issue = async (id) => {
    const result = await readIssue(id);
    if (id === issue.id) {
      const hold = f.states.get(id)!.hold!;
      hold.by = "asfound-erased-holder";
      hold.ready = false;
      delete hold.signer;
    }
    return result;
  };
  assert.equal(await f.service.validateRelease(SITE, issue.id, "Done"), false);
  assert.equal(f.states.get(issue.id)!.hold!.ready, false);
});

for (const canReturn of [false, true])
  test(`revert guard keeps an expired calculation approval private with return transition ${canReturn}`, async () => {
    const f = fixture();
    const issue = await releasedApproved(f);
    const state = f.states.get(issue.id)!;
    delete state.hold!.calculationSemanticsVersion;
    issue.properties!["asfound-containment"] = mirror(state, `/browse/${f.failure.issueKey}`);
    if (canReturn)
      f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
    for (let attempt = 0; attempt < 2; attempt++)
      await f.service.revertRelease(SITE, issue.id, { id: "9019", from: "41" }, labPath);
    const posted = guardComments(f, issue.id);
    assert.equal(posted.length, 1);
    assert.doesNotMatch(posted[0], /calculation semantics changed|Review the recalculated evidence/i);
    assert.doesNotMatch(posted[0], /Reviewed evidence:|Current evidence:|Lab revision/);
    assert.doesNotMatch(posted[0], new RegExp(f.report.hash));
    assert.doesNotMatch(posted[0], /was released without second-person approval/);
    assert.equal(issue.fields.status.name, canReturn ? "Held" : "Done");
    assert.equal(issue.fields.labels.includes(UNAPPROVED_LABEL), !canReturn);
  });

test("revert guard reports a legacy calculation approval safely when the current failure is unavailable", async () => {
  const f = fixture();
  const issue = await releasedApproved(f);
  delete f.states.get(issue.id)!.hold!.calculationSemanticsVersion;
  f.panel.report = null;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  await f.service.revertRelease(SITE, issue.id, { id: "9020", from: "41" }, labPath);
  const posted = guardComments(f, issue.id);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /could not verify/);
  assert.doesNotMatch(posted[0], /calculation semantics changed/i);
  assert.doesNotMatch(posted[0], /Reviewed evidence:|Current evidence:|Lab revision/);
  assert.equal(issue.fields.status.name, "Done");
  assert(issue.fields.labels.includes(UNAPPROVED_LABEL));
});

for (const [name, drift] of [
  [
    "the calibration is no longer failed",
    (f: ReturnType<typeof fixture>) => {
      f.panel.report = null;
    },
  ],
  [
    "the lot dropped out of the report",
    (f: ReturnType<typeof fixture>) => {
      f.panel.report = {
        ...f.report,
        lots: f.report.lots.filter((entry) => entry.lot !== f.lot.id),
      };
    },
  ],
  [
    "a record is unsaved",
    (f: ReturnType<typeof fixture>) => {
      f.faults.unready = true;
    },
  ],
] as const)
  test(`revert guard fails closed when ${name}: one comment and the unapproved label`, async () => {
    const f = fixture();
    const issue = await releasedApproved(f);
    f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
    drift(f);
    await assert.rejects(
      f.service.validateRelease(SITE, issue.id, "Done"),
      Error,
    );
    for (let i = 0; i < 2; i++)
      await f.service.revertRelease(
        SITE,
        issue.id,
        { id: "9010", from: "41" },
        labPath,
      );
    assert.equal(issue.fields.status.name, "Done");
    const posted = guardComments(f, issue.id);
    assert.equal(posted.length, 1);
    assert.match(posted[0], /could not verify/);
    assert.match(posted[0], /asfound-release-unapproved/);
    assert.equal(
      issue.fields.labels.filter((label) => label === UNAPPROVED_LABEL).length,
      1,
    );
  });

test("revert guard labels the item when the move back is refused", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.faults.refuse = true;
  for (let i = 0; i < 2; i++)
    await f.service.revertRelease(
      SITE,
      issue.id,
      { id: "9011", from: "41" },
      labPath,
    );
  assert.equal(issue.fields.status.name, "Done");
  const posted = guardComments(f, issue.id);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /could not be moved back/);
  assert.equal(
    issue.fields.labels.filter((label) => label === UNAPPROVED_LABEL).length,
    1,
  );
});

test("a busy lab leaves a pending guard that reconcile completes once", { timeout: 20_000 }, async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  assert.equal(
    await f.service.queueReleaseGuard(SITE, issue.id, {
      id: "9012",
      from: "41",
    }),
    true,
  );
  assert(await f.db.acquireLease(SITE, "sample", "someone-else"));
  await assert.rejects(
    f.service.revertRelease(
      SITE,
      issue.id,
      { id: "9012", from: "41" },
      labPath,
    ),
    /another operation/,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(
    [...f.guards.values()],
    [{ issueId: issue.id, changeId: "9012", from: "41" }],
  );
  await assert.rejects(f.service.reconcileReleases(SITE, labPath));
  assert.equal(f.guards.size, 1);
  await f.db.releaseLease(SITE, "sample", "someone-else");
  await f.service.reconcileReleases(SITE, labPath);
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(guardComments(f, issue.id).length, 1);
  assert.equal(f.guards.size, 0);
  const after = f.calls.length;
  await f.service.reconcileReleases(SITE, labPath);
  assert.equal(f.calls.length, after);
});

test("only lab lot items are queued, without taking the lab lease", async () => {
  const f = fixture();
  f.panel.settings.releaseStatus = "Done";
  f.issues.set("29999", {
    id: "29999",
    key: "LAB-99",
    fields: {
      project: { id: "10000" },
      status: { name: "Done" },
      labels: [],
      issuelinks: [],
    },
  });
  const leases = f.leaseRequests;
  assert.equal(
    await f.service.queueReleaseGuard(SITE, "29999", { id: "1", from: "41" }),
    false,
  );
  const instrument = f.panel.records.find(
    (entry) => entry.record.kind === "instrument",
  )!.issueId!;
  assert.equal(
    await f.service.queueReleaseGuard(SITE, instrument, {
      id: "2",
      from: "41",
    }),
    false,
  );
  assert.equal(f.guards.size, 0);
  assert.equal(
    await f.service.queueReleaseGuard(SITE, f.lot.issueId!, { from: "41" }),
    true,
  );
  assert.deepEqual(
    [...f.guards.values()],
    [{ issueId: f.lot.issueId, changeId: "", from: "41" }],
  );
  // An item carrying the held marker is guarded even without a mapping.
  f.issues.get("29999")!.fields.labels.push(HELD_LABEL);
  assert.equal(
    await f.service.queueReleaseGuard(SITE, "29999", { id: "3", from: "41" }),
    true,
  );
  assert.equal(f.leaseRequests, leases);
});

test("approval messages and the audit comment say second-person approval", async () => {
  const f = fixture();
  const wording = (error: unknown) => {
    assert(error instanceof Error);
    assert.match(error.message, /approv/);
    assert.doesNotMatch(error.message, /sign/i);
    return true;
  };
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, SIGNER),
    wording,
  );
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
    wording,
  );
  await f.service.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    SIGNER,
  );
  await assert.rejects(
    f.service.sign(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      "fictional-third-person",
    ),
    wording,
  );
  const audit = (f.comments.get(f.lot.issueId!) ?? [])
    .map((entry) => JSON.stringify(entry.body))
    .filter((body) => body.includes("Second-person approval recorded"));
  assert.equal(audit.length, 1);
  assert.doesNotMatch(audit[0], /sign/i);
});

test("revert guard leaves items outside the configured space alone", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  issue.fields.project = { id: "10099" };
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const before = f.calls.length;
  await f.service.revertRelease(
    SITE,
    issue.id,
    { id: "9007", from: "41" },
    labPath,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(
    f.calls.slice(before).filter((call) => call.method !== "GET").length,
    0,
  );
});

test("revert guard without a Jira change id still comments once", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  for (let i = 0; i < 2; i++)
    await f.service.revertRelease(SITE, issue.id, { from: "41" }, labPath);
  const posted = (f.comments.get(issue.id) ?? [])
    .map((entry) => JSON.stringify(entry.body))
    .filter((body) => body.includes("could not be moved back"));
  assert.equal(posted.length, 1);
  assert.doesNotMatch(posted[0], /Jira change/);
  assert(issue.fields.labels.includes(UNAPPROVED_LABEL));
});


// ---- Lane s: solo judge path and gate truth ----

const JUDGE = "fictional-solo-judge";

function v3Fixture() {
  const f = fixture(SAMPLES["mass-v3"]);
  f.panel.settings.releaseStatus = "Done";
  f.panel.settings.releaseStatusIds = ["42"];
  const lot = f.panel.lots.find(({ id }) => id === "GP-26Q4")!;
  const place = () =>
    placeFixtureHold(
      { db: f.db, jira: f.jira },
      SITE,
      structuredClone(f.panel),
      f.failure.issueId,
      SAMPLES["mass-v3"].failureId,
    );
  const release = (target = "Done", id = lot.issueId!) =>
    f.service.validateRelease(SITE, id, target);
  return Object.assign(f, { lot, place, release });
}

test("fixture hold: a solo judge approves the fictional technician's hold and release follows", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  const state = f.states.get(f.lot.issueId!)!;
  assert.equal(state.hold?.by, FIXTURE_HOLDER);
  assert.equal(state.hold?.ready, true);
  assert.equal(state.hold?.signer, undefined);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.deepEqual(issue.properties?.["asfound-containment"], {
    version: 2, held: true, generation: state.hold?.generation,
  });
  assert(issue.fields.labels.includes(HELD_LABEL));
  assert.equal(issue.fields.status.name, "Held");
  // The comment names the fixture as fictional and mentions nobody.
  const posted = JSON.stringify(f.comments.get(f.lot.issueId!));
  assert.match(posted, /fictional sample technician/);
  assert.doesNotMatch(posted, /"mention"/);
  assert.equal(await f.release(), false);
  const before = await f.service.snapshot(SITE, f.failure.issueId, JUDGE);
  const held = before.holds.find(({ lotId }) => lotId === "GP-26Q4")!;
  assert.equal(held.fictionalHolder, true);
  assert.equal(held.maySign, true);
  assert.equal(held.gate, "awaiting-approval");
  assert.equal(held.reason, undefined);
  const view = await f.service.sign(
    SITE,
    f.failure.issueId,
    "GP-26Q4",
    f.report.hash,
    JUDGE,
    undefined,
    f.panel.revision,
  );
  assert.equal(view.approved, true);
  assert.equal(view.gate, "approved");
  assert.equal(await f.release(), true);
  const approval = JSON.stringify(f.comments.get(f.lot.issueId!));
  assert.match(approval, /not a real quality decision/);
  assert.doesNotMatch(approval, /\/browse\/|Look-back [0-9a-f]{64}/);
});

test("approving a historical v1 hold writes only opaque Jira data, including after an interrupted comment", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  delete state.hold!.privateEvidence;
  issue.properties!["asfound-containment"] = mirror(state, `/browse/${f.failure.issueKey}`);
  const before = f.calls.length;
  const approve = () => f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, JUDGE);
  f.faults.comment = true;
  await assert.rejects(approve(), /acknowledgement interrupted/);
  assert.equal(await f.release(), false);
  assert.equal((await approve()).approved, true);
  assert.equal(await f.release(), true);
  const writes = f.calls.slice(before).filter(({ method }) => method !== "GET");
  const properties = writes.filter(({ path }) => path.endsWith("/properties/asfound-containment"));
  assert(properties.length > 0);
  for (const { body } of properties)
    assert.deepEqual(body, { version: 2, held: true, generation: state.hold!.generation });
  const comments = writes.filter(({ path }) => path.endsWith("/comment"));
  assert.equal(comments.length, 1);
  assert.doesNotMatch(JSON.stringify(comments[0].body), /\/browse\/|Look-back [0-9a-f]{64}/);
});

for (const suffix of [
  "This approval covers this source only. Release requires current approval of every outstanding cause.",
  "This approval permits the configured release transition; it does not send a customer notice.",
]) test(`retry recognizes the historical approval comment: ${suffix}`, async () => {
  const f = v3Fixture();
  await f.place();
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const hold = state.hold!;
  const link = `/browse/${f.failure.issueKey}`;
  delete hold.privateEvidence;
  hold.ready = false;
  hold.signer = JUDGE;
  issue.properties!["asfound-containment"] = mirror(state, link);
  await f.jira.comment(issue.id,
    `Second-person approval recorded for lot ${f.lot.id}. Computed evidence; disposition by a qualified person. Evidence: ${link}. Look-back ${hold.hash}. Hold ${hold.generation}. ${suffix} The hold was placed by a fictional sample technician on sample data. This approval is part of the sample walkthrough, not a real quality decision.`, JUDGE);
  assert.equal((await f.service.sign(SITE, f.failure.issueId, f.lot.id, hold.hash, JUDGE)).approved, true);
  assert.equal(f.comments.get(issue.id)!.length, 2);
  assert.deepEqual(issue.properties!["asfound-containment"], { version: 2, held: true, generation: hold.generation });
});

test("starting a sample hold preserves an unresolved Jira marker", async () => {
  const f = v3Fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.fields.labels.push(HELD_LABEL);
  await assert.rejects(f.place(), /unresolved Jira hold/i);
  assert.equal(f.states.get(issue.id), undefined);
  assert.equal(await f.release(), false);
  assert.deepEqual(f.calls.filter(({ method }) => method !== "GET"), []);
});

test("fixture hold: placing twice and resuming an interrupted write keep one hold", async () => {
  const f = v3Fixture();
  f.faults.label = true;
  await assert.rejects(f.place(), /acknowledgement interrupted/);
  const first = f.states.get(f.lot.issueId!)!.hold!;
  assert.equal(first.ready, false);
  assert.equal(await f.place(), true);
  const resumed = f.states.get(f.lot.issueId!)!.hold!;
  assert.equal(resumed.generation, first.generation);
  assert.equal(resumed.ready, true);
  const writes = f.calls.filter(({ method }) => method !== "GET").length;
  assert.equal(await f.place(), true);
  assert.equal(
    f.calls.filter(({ method }) => method !== "GET").length,
    writes,
    "a second call writes nothing",
  );
  const comments = (f.comments.get(f.lot.issueId!) ?? []).filter((entry) =>
    JSON.stringify(entry.body).includes("fictional sample technician"),
  );
  assert.equal(comments.length, 1);
});

test("fixture hold never replaces a person's hold and never applies to other data", async () => {
  const f = v3Fixture();
  await f.service.hold(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, HOLDER);
  const person = f.states.get(f.lot.issueId!)!.hold!;
  assert.equal(await f.place(), false);
  assert.deepEqual(f.states.get(f.lot.issueId!)!.hold, person);

  const other = v3Fixture();
  const writes = other.calls.filter(({ method }) => method !== "GET").length;
  // A failed calibration that is not the registered sample's failure.
  assert.equal(
    await placeFixtureHold(
      { db: other.db, jira: other.jira },
      SITE,
      structuredClone(other.panel),
      other.failure.issueId,
      "CAL-IMPORTED",
    ),
    false,
  );
  assert.equal(other.states.size, 0);
  // A lot work item that does not carry the sample label is never written to.
  other.issues.get(other.lot.issueId!)!.fields.labels = [];
  await assert.rejects(other.place(), /no longer identifies/);
  assert.equal(
    other.calls.filter(({ method }) => method !== "GET").length,
    writes,
  );
});

test("a person still cannot approve their own hold, and the gate says why", async () => {
  const f = v3Fixture();
  await f.place();
  const other = f.panel.lots.find(({ id }) => id === "GP-26Q3")!;
  await f.service.hold(SITE, f.failure.issueId, "GP-26Q3", f.report.hash, JUDGE);
  await assert.rejects(
    f.service.sign(
      SITE,
      f.failure.issueId,
      "GP-26Q3",
      f.report.hash,
      JUDGE,
      undefined,
      f.panel.revision,
    ),
    /different person/,
  );
  const holds = (await f.service.snapshot(SITE, f.failure.issueId, JUDGE)).holds;
  const own = holds.find(({ lotId }) => lotId === "GP-26Q3")!;
  assert.equal(own.maySign, false);
  assert.equal(own.fictionalHolder, false);
  assert.equal(own.gate, "awaiting-approval");
  assert.match(own.reason!, /placed this hold/);
  assert.equal(await f.release("Done", other.issueId!), false);
});

test("release refuses a flagged lot with no hold and allows a clear lot", async () => {
  const f = v3Fixture();
  const reasons: string[] = [];
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Done", (reason) =>
      reasons.push(reason),
    ),
    false,
  );
  assert.match(reasons[0], /ask a different person to approve/);
  assert.doesNotMatch(reasons[0], /GP-26Q4/);
  const clear = f.panel.lots.find(({ id }) => id === "GP-26Q1")!;
  assert.equal(f.report.held.includes("GP-26Q1"), false);
  assert.equal(await f.release("Done", clear.issueId!), true);
  const views = (await f.service.snapshot(SITE, f.failure.issueId, JUDGE)).holds;
  assert.equal(views.find(({ lotId }) => lotId === "GP-26Q1")!.gate, "clear");
  assert.equal(views.find(({ lotId }) => lotId === "GP-26Q4")!.gate, "no-hold");
});

test("an approval stops opening release after an amendment, and the gate and reason say so", async () => {
  const f = massV3();
  const start = await f.panelNow();
  assert.equal((await f.release()).result, false);
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, start.report!.hash, HOLDER);
  await f.containment.sign(
    SITE,
    f.failure.issueId,
    f.lot.id,
    start.report!.hash,
    JUDGE,
    undefined,
    start.revision,
  );
  assert.equal((await f.release()).result, true);
  await f.lab.saveMeasurements(
    SITE,
    start.revision,
    swap(start, "GP-BAL01-03", "GP-BAL01-20"),
  );
  assert.equal((await f.release()).result, false);
  const views = (await f.containment.snapshot(SITE, f.failure.issueId, JUDGE)).holds;
  const stale = views.find(({ lotId }) => lotId === f.lot.id)!;
  assert.equal(stale.gate, "stale");
  assert.equal(stale.maySign, false);
  assert.match(stale.reason!, /evidence changed/);
  assert.match(stale.reason!, /Use Repair hold.*A different person must approve/);
});

test("the calibration panel requires repair when a signed human hold loses its Jira lot identity", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const { id: lotId, issueId: lotIssueId } = f.lot;
  await f.containment.hold(SITE, f.failure.issueId, lotId, start.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, lotId, start.report!.hash, SIGNER);
  const calibrationHold = async () =>
    (await f.containment.snapshot(SITE, f.failure.issueId, SIGNER)).holds.find(
      (hold) => hold.lotId === lotId,
    )!;
  assert.equal((await calibrationHold()).gate, "approved");
  assert.equal((await f.release()).result, true);

  const issue = f.issues.get(lotIssueId!)!;
  issue.fields.labels = issue.fields.labels.filter((label) => label !== SAMPLE_LABEL);
  assert(issue.fields.labels.includes(HELD_LABEL));
  assert.deepEqual(issue.properties?.["asfound-containment"], mirror(
    f.states.get(lotIssueId!)!, `/browse/${f.failure.issueKey}`,
  ));
  assert.equal((await f.lab.panel(SITE, lotIssueId!)).lotContext?.approval, "repair");
  assert.equal((await f.release()).result, false);
  const invalid = await calibrationHold();
  assert.equal(invalid.gate, "repair");
  assert.equal(invalid.approved, false);
  assert.equal(invalid.maySign, false);
});

test("a held lot view reports release only from the lot's Jira status, never from approval", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const lotIssue = f.issues.get(f.lot.issueId!)!;
  const calibrationHold = async () =>
    (await f.containment.snapshot(SITE, f.failure.issueId, HOLDER)).holds.find(
      ({ lotId }) => lotId === f.lot.id,
    )!;
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, start.report!.hash, HOLDER);
  assert.equal((await calibrationHold()).gate, "awaiting-approval");
  assert.equal((await calibrationHold()).released, false, "a held lot outside a release status is not released");
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER);
  assert.equal((await calibrationHold()).gate, "approved");
  assert.equal((await calibrationHold()).released, false, "an approval is not a release");
  lotIssue.fields.status = { name: "Done" };
  assert.equal((await calibrationHold()).released, true);
  lotIssue.fields.status = { name: "Held" };
  assert.equal((await calibrationHold()).released, false, "leaving the release status clears release");
  Reflect.deleteProperty(lotIssue.fields.status, "name");
  assert.equal((await calibrationHold()).released, undefined, "a missing Jira status remains unknown");
  lotIssue.fields.status = { name: "Done" };
  const panelUnderLease = f.lab.panelUnderLease.bind(f.lab);
  let armLotRead = true;
  let failLotRead = false;
  f.lab.panelUnderLease = async (site, issueId, allowOnsetRecovery) => {
    const snapshot = await panelUnderLease(site, issueId, allowOnsetRecovery);
    if (armLotRead) failLotRead = true;
    armLotRead = false;
    return snapshot;
  };
  const read = f.jira.issue.bind(f.jira);
  f.jira.issue = async (id) => {
    if (id === lotIssue.id && failLotRead) {
      failLotRead = false;
      throw new JiraError(404, "Issue does not exist or you do not have permission to see it.");
    }
    return read(id);
  };
  const unread = await calibrationHold();
  assert.equal(unread.gate, "repair", "a missing lot work item needs repair");
  assert.equal(unread.released, undefined, "a failed lot read leaves release unknown");
  assert.equal((await calibrationHold()).released, true);
});

test("a released lot whose work item fails the lot check stays in repair and is not reported as released", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const { id: lotId, issueId: lotIssueId } = f.lot;
  await f.containment.hold(SITE, f.failure.issueId, lotId, start.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, lotId, start.report!.hash, SIGNER);
  const calibrationHold = async () =>
    (await f.containment.snapshot(SITE, f.failure.issueId, SIGNER)).holds.find(
      ({ lotId: id }) => id === lotId,
    )!;
  const lotIssue = f.issues.get(lotIssueId!)!;
  lotIssue.fields.status = { name: "Done" };
  const released = await calibrationHold();
  assert.equal(released.gate, "approved");
  assert.equal(released.released, true);
  lotIssue.fields.labels = lotIssue.fields.labels.filter((label) => label !== SAMPLE_LABEL);
  const mismatch = await calibrationHold();
  assert.equal(mismatch.gate, "repair");
  assert.equal(mismatch.approved, false);
  assert.equal(mismatch.released, undefined, "a lot that fails the lot check is not reported as released");
});

test("the release status filter runs before the lease", async () => {
  const f = v3Fixture();
  const leases = f.leaseRequests;
  assert.equal(await f.release("In Progress"), true);
  assert.equal(await f.release("In Progress", "999999"), true);
  assert.equal(f.leaseRequests, leases);
  assert.equal(await f.release("Done"), false);
  assert.equal(f.leaseRequests, leases + 1);
});

test("Repair hold on a sample fixture hold keeps the fictional technician as holder, resumes an interrupted write and mentions no account", async () => {
  const f = v3Fixture();
  await f.place();
  const first = f.states.get(f.lot.issueId!)!.hold!.generation;
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.fields.labels = issue.fields.labels.filter((l) => l !== HELD_LABEL);
  f.faults.comment = true;
  await assert.rejects(
    f.service.hold(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision),
    /Comment acknowledgement interrupted/,
  );
  const interrupted = f.states.get(f.lot.issueId!)!.hold!;
  assert.notEqual(interrupted.generation, first);
  assert.equal(interrupted.ready, false);
  const repairComments = () => (f.comments.get(f.lot.issueId!) ?? [])
    .map(({ body }) => JSON.stringify(body))
    .filter((body) => body.includes(`Hold ${interrupted.generation}.`));
  assert.equal(repairComments().length, 1, "Jira accepted the comment before the response was lost");
  // Another person recovers it; the interrupted write is not tied to a person.
  const view = await f.service.hold(
    SITE, f.failure.issueId, "GP-26Q4", f.report.hash, HOLDER, undefined, f.panel.revision,
  );
  const state = f.states.get(f.lot.issueId!)!.hold!;
  assert.equal(state.by, FIXTURE_HOLDER);
  assert.equal(state.generation, interrupted.generation);
  assert.equal(state.signer, undefined);
  assert.equal(state.ready, true);
  assert.equal(view.fictionalHolder, true);
  assert.equal(view.maySign, true);
  assert.equal(repairComments().length, 1);
  assert.equal(f.comments.get(f.lot.issueId!)!.length, 2);
  assert.doesNotMatch(repairComments()[0], /"mention"/);
  assert.match(repairComments()[0], /fictional sample technician/);
});

test("an approved fixture hold needs a new approval after it is repaired", async () => {
  const f = v3Fixture();
  await f.place();
  await f.service.sign(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision);
  assert.equal(await f.release(), true);
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.fields.labels = issue.fields.labels.filter((l) => l !== HELD_LABEL);
  const repair = (await f.service.snapshot(SITE, f.failure.issueId, JUDGE)).holds.find(
    ({ lotId }) => lotId === f.lot.id,
  )!;
  assert.equal(repair.gate, "repair");
  assert.match(repair.reason!, /Use Repair hold.*You can then approve the fictional sample technician's hold/);
  await f.service.hold(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision);
  assert.equal(f.states.get(f.lot.issueId!)!.hold!.by, FIXTURE_HOLDER);
  assert.equal(f.states.get(f.lot.issueId!)!.hold!.signer, undefined);
  assert.equal(await f.release(), false);
  await f.service.sign(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision);
  assert.equal(await f.release(), true);
});

test("legacy calculation approvals go stale and require a new approval", async () => {
  const f = v3Fixture();
  const issueId = f.lot.issueId!;
  assert.equal(await f.place(), true);
  await f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, JUDGE);
  assert.equal(await f.release(), true);
  const state = f.states.get(issueId)!;
  const hold = state.hold!;

  // Model a persisted, signed hold and Jira mirror from before the upgrade.
  const legacyGeneration = hold.generation;
  delete hold.calculationSemanticsVersion;
  hold.hash = "8".repeat(64);
  const issue = f.issues.get(issueId)!;
  issue.properties!["asfound-containment"] = mirror(state, `/browse/${f.failure.issueKey}`);
  const legacy = structuredClone(state);
  const stale = (await f.service.snapshot(SITE, f.failure.issueId, JUDGE)).holds.find(
    ({ lotId }) => lotId === f.lot.id,
  )!;
  assert.equal(stale.gate, "stale");
  assert.equal(stale.approved, false);
  assert.equal(stale.maySign, false);
  const reason = /calculation semantics changed from version 1 to version 2/i;
  assert.match(stale.reason!, reason);
  let releaseReason: string | undefined;
  assert.equal(await f.service.validateRelease(SITE, issueId, "Done", (value) => {
    releaseReason = value;
  }), false);
  assert.match(releaseReason!, reason);
  for (const hash of [hold.hash, f.report.hash])
    await assert.rejects(
      f.service.sign(SITE, f.failure.issueId, f.lot.id, hash, JUDGE, undefined, f.panel.revision),
      reason,
    );
  assert.deepEqual(f.states.get(issueId), legacy);

  const repaired = await f.service.hold(SITE, f.failure.issueId, f.lot.id, f.report.hash, JUDGE);
  assert.equal(repaired.gate, "awaiting-approval");
  assert.equal(repaired.fictionalHolder, true);
  assert.notEqual(repaired.generation, legacyGeneration);
  const current = f.states.get(issueId)!.hold!;
  assert.equal(current.calculationSemanticsVersion, 2);
  assert.equal(current.signer, undefined);
  assert.equal(await f.release(), false);
  await f.service.sign(SITE, f.failure.issueId, f.lot.id, f.report.hash, JUDGE);
  assert.equal(await f.release(), true);
});

test("sample create leaves an interrupted legacy hold for explicit repair", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  const state = f.states.get(f.lot.issueId!)!;
  delete state.hold!.calculationSemanticsVersion;
  state.hold!.ready = false;
  const requests = f.calls.length;
  assert.equal(await finishFixtureHold(
    { db: f.db, jira: f.jira }, SITE, state, f.failure.issueKey, f.panel.settings.projectId,
  ), false);
  assert.equal(f.calls.length, requests);
  assert.equal(state.hold!.ready, false);
});

test("a solo judge loads the corrected evidence, repairs the hold, approves it and releases", async () => {
  const f = massV3();
  const start = await f.panelNow();
  const dep = { db: f.db, jira: f.jira };
  assert.equal(
    await placeFixtureHold(dep, SITE, structuredClone(start), f.failure.issueId, SAMPLES["mass-v3"].failureId),
    true,
  );
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, JUDGE, undefined, start.revision);
  assert.equal((await f.release()).result, true);
  // The corrected export changes the evidence: the old approval is stale.
  const csv = correctedExport(start.lab);
  assert.ok(csv);
  await f.lab.saveMeasurements(
    SITE,
    start.revision,
    parseMeasurementCsv(csv, start.records.map(({ record }) => record)),
  );
  assert.equal((await f.release()).result, false);
  const now = await f.panelNow();
  const stale = (await f.containment.snapshot(SITE, f.failure.issueId, JUDGE)).holds.find(
    ({ lotId }) => lotId === f.lot.id,
  )!;
  assert.equal(stale.gate, "stale");
  assert.match(stale.reason!, /Use Repair hold.*You can then approve the fictional sample technician's hold/);
  // The judge repairs the hold. The fictional technician holds the new one.
  const held = await f.containment.hold(SITE, f.failure.issueId, f.lot.id, now.report!.hash, JUDGE, undefined, now.revision);
  assert.equal(held.fictionalHolder, true);
  assert.equal(held.gate, "awaiting-approval");
  assert.equal(held.maySign, true);
  assert.equal(f.states.get(f.lot.issueId!)!.hold!.by, FIXTURE_HOLDER);
  assert.equal((await f.release()).result, false, "the old approval does not carry over");
  const signed = await f.containment.sign(SITE, f.failure.issueId, f.lot.id, now.report!.hash, JUDGE, undefined, now.revision);
  assert.equal(signed.gate, "approved");
  assert.equal((await f.release()).result, true);
  assert.deepEqual(impactRecord(now.report!, "mg", [signed], []).holds, [
    { lotId: f.lot.id, held: true, approved: true, fictionalHolder: true },
  ]);
  const generation = f.states.get(f.lot.issueId!)!.hold!.generation;
  const comments = f.comments.get(f.lot.issueId!)!
    .map(({ body }) => JSON.stringify(body))
    .filter((body) => body.includes(`Hold ${generation}.`));
  assert.equal(comments.length, 2);
  assert.match(comments[0], /held for review by the fictional sample technician/);
  assert.doesNotMatch(comments[0], /"mention"/);
  assert.match(comments[1], /fictional sample technician.*not a real quality decision/);
});

for (const change of ["an extra GP-26Q4 row", "a partial correction"] as const) {
  test(`fixture repair on ${change} belongs to the human repairer`, async () => {
    const f = massV3();
    const start = await f.panelNow();
    const dep = { db: f.db, jira: f.jira };
    const place = (panel: PanelSnapshot) => placeFixtureHold(
      dep, SITE, panel, f.failure.issueId, SAMPLES["mass-v3"].failureId,
    );
    assert.equal(await place(start), true);
    const csv = correctedExport(start.lab);
    assert.ok(csv);
    const [header, q2, q4] = csv.split("\n");
    const row = change === "a partial correction"
      ? q2
      : q4.replace("GP-BAL01-20,", "IMPORTED-Q4,");
    await f.lab.saveMeasurements(
      SITE,
      start.revision,
      parseMeasurementCsv(`${header}\n${row}`, start.records.map(({ record }) => record)),
    );
    const current = await f.panelNow();
    assert.ok(f.issues.get(f.failure.issueId)!.fields.labels.includes(SAMPLE_LABEL));
    assert.ok(f.issues.get(f.lot.issueId!)!.fields.labels.includes(SAMPLE_LABEL));
    const stale = (await f.containment.snapshot(SITE, f.failure.issueId, JUDGE)).holds.find(
      ({ lotId }) => lotId === f.lot.id,
    )!;
    assert.equal(stale.gate, "stale");
    assert.match(stale.reason!, /Use Repair hold.*A different person must approve/);
    const held = await f.containment.hold(
      SITE, f.failure.issueId, f.lot.id, current.report!.hash, JUDGE, undefined, current.revision,
    );
    assert.equal(held.fictionalHolder, false);
    assert.equal(f.states.get(f.lot.issueId!)!.hold!.by, JUDGE);
    await assert.rejects(
      f.containment.sign(SITE, f.failure.issueId, f.lot.id, current.report!.hash, JUDGE, undefined, current.revision),
      /different person/,
    );
    assert.equal((await f.release()).result, false);
    f.states.delete(f.lot.issueId!);
    assert.equal(await place(current), false, "Create also declines mixed evidence");
  });
}

test("an unrelated sample-labelled failure cannot inherit the fictional hold", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  const second = structuredClone(f.failure);
  assert.equal(second.record.kind, "calibration");
  second.issueId = "29999";
  second.issueKey = "LAB-X";
  second.record.data.id = "CAL-SECOND";
  const issue = structuredClone(f.issues.get(f.failure.issueId)!);
  f.issues.set(second.issueId, { ...issue, id: second.issueId, key: second.issueKey, properties: { asfound: second.record } });
  f.panel.records.push(second);
  f.panel.lab.calibrations.push(second.record.data);
  f.panel.failures.push({ id: second.record.data.id, issueId: second.issueId });
  f.panel.report = reportForCalibration(f.panel.lab, second.record.data, "step");
  const held = await f.service.hold(SITE, second.issueId, f.lot.id, f.panel.report.hash, JUDGE);
  assert.equal(held.fictionalHolder, false);
  const state = f.states.get(f.lot.issueId!)!;
  assert.equal(state.hold!.by, FIXTURE_HOLDER);
  assert.equal(state.additionalHolds?.[0]?.by, JUDGE);
  await assert.rejects(
    f.service.sign(SITE, second.issueId, f.lot.id, f.panel.report.hash, JUDGE),
    /different person/,
  );
});

test("an existing fictional hold on edited source evidence needs human repair before approval or release", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  const calibration = f.failure.record;
  assert.equal(calibration.kind, "calibration");
  calibration.data.asFound += 1;
  f.panel.report = reportForCalibration(f.panel.lab, calibration.data, "step");
  f.panel.revision = "b".repeat(64);
  const state = f.states.get(f.lot.issueId!)!;
  const hold = state.hold!;
  hold.hash = f.panel.report.hash;
  hold.revision = f.panel.revision;
  const issue = f.issues.get(f.lot.issueId!)!;
  const evidenceLink = `/browse/${f.failure.issueKey}`;
  issue.properties!["asfound-containment"] = mirror(state, evidenceLink);

  const view = (await f.service.snapshot(SITE, f.failure.issueId, JUDGE)).holds.find(
    ({ lotId }) => lotId === f.lot.id,
  )!;
  assert.equal(view.gate, "repair");
  assert.equal(view.maySign, false);
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, hold.hash, JUDGE, undefined, hold.revision),
    /requires a human hold/,
  );
  hold.signer = JUDGE;
  issue.properties!["asfound-containment"] = mirror(state, evidenceLink);
  assert.equal(await f.release(), false);

  const repaired = await f.service.hold(
    SITE, f.failure.issueId, f.lot.id, hold.hash, JUDGE, undefined, hold.revision,
  );
  assert.equal(repaired.fictionalHolder, false);
  assert.equal(f.states.get(f.lot.issueId!)!.hold!.by, JUDGE);
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, f.lot.id, hold.hash, JUDGE, undefined, hold.revision),
    /different person/,
  );
  await f.service.sign(SITE, f.failure.issueId, f.lot.id, hold.hash, SIGNER, undefined, hold.revision);
  assert.equal(await f.release(), true);
});

test("the person who repaired a sample fixture hold still cannot approve a hold they placed themselves", async () => {
  const f = v3Fixture();
  // A person holds another sample lot: they stay the holder and cannot approve it.
  await f.service.hold(SITE, f.failure.issueId, "GP-26Q3", f.report.hash, JUDGE);
  assert.equal(f.states.get(f.issues.get(f.panel.lots.find(({ id }) => id === "GP-26Q3")!.issueId!)!.id)!.hold!.by, JUDGE);
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, "GP-26Q3", f.report.hash, JUDGE, undefined, f.panel.revision),
    /different person/,
  );
});

test("a repair keeps the real user as holder for non-sample data and for a person's hold", async () => {
  // A person's hold on the sample lot, repaired by a person: stays a person.
  const person = v3Fixture();
  await person.service.hold(SITE, person.failure.issueId, "GP-26Q4", person.report.hash, HOLDER);
  const personIssue = person.issues.get(person.lot.issueId!)!;
  personIssue.fields.labels = personIssue.fields.labels.filter((label) => label !== HELD_LABEL);
  const repair = (await person.service.snapshot(SITE, person.failure.issueId, JUDGE)).holds.find(
    ({ lotId }) => lotId === person.lot.id,
  )!;
  assert.equal(repair.gate, "repair");
  assert.match(repair.reason!, /Use Repair hold.*A different person from the holder must approve/);
  await person.service.hold(SITE, person.failure.issueId, "GP-26Q4", person.report.hash, JUDGE);
  assert.equal(person.states.get(person.lot.issueId!)!.hold!.by, HOLDER);

  // A fixture-held lot whose failed calibration is not sample data.
  const cal = v3Fixture();
  await cal.place();
  const calIssue = cal.issues.get(cal.failure.issueId)!;
  calIssue.fields.labels = calIssue.fields.labels.filter((l) => l !== SAMPLE_LABEL);
  await cal.service.hold(SITE, cal.failure.issueId, "GP-26Q4", cal.report.hash, JUDGE, undefined, cal.panel.revision);
  assert.equal(cal.states.get(cal.lot.issueId!)!.hold!.by, JUDGE);
  assert.doesNotMatch(
    JSON.stringify(cal.comments.get(cal.lot.issueId!)).replaceAll(/fictional sample technician[^"]*/g, ""),
    /Hold [0-9a-f-]+\.[^"]*fictional/,
  );
});

test("an interrupted approval stays on the approval path for the person who started it", async () => {
  const f = v3Fixture();
  await f.place();
  f.faults.property = true;
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision),
    /acknowledgement interrupted/,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.properties = { ...issue.properties, "asfound-containment": {} };
  const mine = (await f.service.snapshot(SITE, f.failure.issueId, JUDGE)).holds.find(
    ({ lotId }) => lotId === "GP-26Q4",
  )!;
  assert.equal(mine.maySign, true);
  assert.equal(mine.gate, "awaiting-approval");
  const other = (await f.service.snapshot(SITE, f.failure.issueId, HOLDER)).holds.find(
    ({ lotId }) => lotId === "GP-26Q4",
  )!;
  assert.equal(other.maySign, false);
  assert.equal(other.gate, "awaiting-approval");
  assert.match(other.reason!, /finish that interrupted approval/);
});

test("another person's interrupted approval is not described as recorded approval", async () => {
  const f = v3Fixture();
  await f.place();
  f.faults.property = true;
  await assert.rejects(
    f.service.sign(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision),
    /acknowledgement interrupted/,
  );
  const other = (await f.service.snapshot(SITE, f.failure.issueId, HOLDER)).holds.find(
    ({ lotId }) => lotId === "GP-26Q4",
  )!;
  assert.match(other.reason!, /interrupted approval/);
});

for (const fictional of [false, true])
  test(`a hold retry cannot complete an interrupted approval (fictional holder: ${fictional})`, async () => {
    const f = v3Fixture();
    const { issueId, id: lotId } = f.lot;
    const hold = () => f.service.hold(SITE, f.failure.issueId, lotId, f.report.hash, HOLDER);
    const approve = () => f.service.sign(SITE, f.failure.issueId, lotId, f.report.hash, JUDGE);
    if (fictional) assert.equal(await f.place(), true);
    else await hold();
    f.faults.property = true;
    await assert.rejects(approve(), /acknowledgement interrupted/);
    await assert.rejects(hold(), /finish the interrupted approval/i);
    if (fictional) assert.equal(await f.place(), false);
    assert.equal(f.states.get(issueId!)?.hold?.ready, false);
    assert.equal(await f.release(), false);
    assert.doesNotMatch(JSON.stringify(f.comments.get(issueId!)), /Second-person approval recorded/);
    assert.equal((await approve()).approved, true);
    assert.equal(await f.release(), true);
  });

test("each of two flagging calibrations must be independently approved before release", async () => {
  const f = v3Fixture();
  const second = structuredClone(f.panel.records.find(({ issueId }) => issueId === f.failure.issueId)!);
  // A second failed calibration (its own id) over the same lab data.
  const secondId = "CAL-SECOND";
  second.issueId = "29999";
  second.issueKey = "LAB-X";
  if (second.record.kind !== "calibration") throw new Error("fixture");
  second.record.data.id = secondId;
  f.panel.records.push(second);
  f.panel.lab.calibrations.push(second.record.data);
  f.panel.failures.push({ id: secondId, issueId: second.issueId });
  let reads = 0;
  const lab = {
    async panelUnderLease(_site: string, issueId: string) {
      reads++;
      const copy = structuredClone(f.panel);
      if (issueId === second.issueId) {
        copy.report = reportForCalibration(copy.lab, second.record.data as never, "step");
      }
      return copy;
    },
  };
  const service = new ContainmentService(f.db, f.jira, lab as never);
  assert.equal(await service.validateRelease(SITE, f.lot.issueId!, "Done"), false);
  assert.equal(reads, 1, "one lab read for an unheld lot");
  // Approve the first calibration's hold; the second still flags the lot.
  await service.hold(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, HOLDER, undefined, f.panel.revision);
  await service.sign(SITE, f.failure.issueId, "GP-26Q4", f.report.hash, JUDGE, undefined, f.panel.revision);
  reads = 0;
  assert.equal(await service.validateRelease(SITE, f.lot.issueId!, "Done"), false);
  assert.equal(reads, 1, "one lab read for an approved lot");
  const secondReport = reportForCalibration(f.panel.lab, second.record.data, "step");
  await service.hold(SITE, second.issueId, "GP-26Q4", secondReport.hash, JUDGE, undefined, f.panel.revision);
  assert.equal(await service.validateRelease(SITE, f.lot.issueId!, "Done"), false);
  await assert.rejects(
    service.sign(SITE, second.issueId, "GP-26Q4", secondReport.hash, JUDGE, undefined, f.panel.revision),
    /different person/,
  );
  await service.sign(SITE, second.issueId, "GP-26Q4", secondReport.hash, HOLDER, undefined, f.panel.revision);
  const approvalWrites = f.calls.filter(({ method }) => method !== "GET").length;
  await service.sign(SITE, second.issueId, "GP-26Q4", secondReport.hash, HOLDER, undefined, f.panel.revision);
  assert.equal(f.calls.filter(({ method }) => method !== "GET").length, approvalWrites);
  reads = 0;
  assert.equal(await service.validateRelease(SITE, f.lot.issueId!, "Done"), true);
  assert.equal(reads, 1, "one lab read for both approvals");
  assert.equal((await service.snapshot(SITE, f.failure.issueId)).holds.find(({ lotId }) => lotId === "GP-26Q4")?.approved, true);
  const state = f.states.get(f.lot.issueId!)!;
  const firstGeneration = state.hold!.generation;
  const secondHold = state.additionalHolds![0];
  assert.notEqual(firstGeneration, secondHold.generation);
  assert.equal(secondHold.signer, HOLDER);
  secondHold.hash = "0".repeat(64);
  assert.equal(await service.validateRelease(SITE, f.lot.issueId!, "Done"), false);
  await service.hold(SITE, second.issueId, "GP-26Q4", secondReport.hash, JUDGE, undefined, f.panel.revision);
  assert.equal(f.states.get(f.lot.issueId!)?.additionalHolds?.[0]?.signer, undefined);
  await service.sign(SITE, second.issueId, "GP-26Q4", secondReport.hash, HOLDER, undefined, f.panel.revision);
  assert.equal(f.states.get(f.lot.issueId!)?.hold?.generation, firstGeneration);
  assert.equal(await service.validateRelease(SITE, f.lot.issueId!, "Done"), true);
});

test("the lot resolver lists authorized approvals while an omitted cause still blocks release", async () => {
  const f = massV3();
  const second = structuredClone(f.failure);
  assert.equal(second.record.kind, "calibration");
  if (second.record.kind !== "calibration") throw new Error("fixture");
  second.issueId = "29999";
  second.issueKey = "LAB-9999";
  second.record.data.id = "PRIVATE-CALIBRATION";
  f.panel.records.push(second);
  const original = f.issues.get(f.failure.issueId)!;
  f.issues.set(second.issueId, {
    ...structuredClone(original),
    id: second.issueId,
    key: second.issueKey,
    properties: { asfound: second.record },
  });
  const first = await f.panelNow();
  const other = await f.lab.panelUnderLease(SITE, second.issueId);
  assert(first.report && other.report);
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, first.report.hash, HOLDER);
  const unsignedRefusal = await f.release();
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, first.report.hash, SIGNER);

  let restricted = false;
  const resolver = createLabResolver({
    db: f.db,
    readDb: f.db,
    appContext: () => ({}),
    service: f.lab,
    readService: f.lab,
    containment: f.containment,
    user: {
      async issue(id) {
        if (restricted && id === second.issueId)
          throw new JiraError(403, "Restricted calibration");
        return f.jira.issue(id);
      },
      async requirePermission() {},
      async evidenceHandoff() { return undefined; },
      async evidenceReceipts() { return []; },
      async evidenceComment() { return undefined; },
    },
  });
  const read = async () => {
    const reply = await resolver({
      call: { functionKey: "panelSnapshot", payload: {} },
      context: { cloudId: SITE, extension: { issue: { id: f.lot.issueId } } },
    }, { principal: { accountId: HOLDER } }) as { ok: boolean; value: PanelView };
    assert(reply.ok, JSON.stringify(reply));
    return reply.value;
  };
  const full = await read();
  assert.equal(full.lotContext?.sources.find(({ issueId }) => issueId === f.failure.issueId)?.approval, "current");
  assert.equal(full.lotContext?.sources.find(({ issueId }) => issueId === second.issueId)?.approval, "none");
  assert.equal(full.lotContext?.releaseBlocked, true);
  restricted = true;
  const visible = await read();
  assert.deepEqual(visible.lotContext?.sources.map(({ issueId, approval }) => [issueId, approval]),
    [[f.failure.issueId, "current"]]);
  assert.equal(visible.lotContext?.releaseBlocked, true);
  for (const identity of [second.issueId, second.issueKey, second.record.data.id, other.report.hash])
    assert(!JSON.stringify(visible).includes(identity), "hidden evidence escaped the lot projection");
  assert.deepEqual(unsignedRefusal, {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
  });
  assert.deepEqual(await f.release(), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["other-source"],
  });

  await f.containment.hold(SITE, second.issueId, f.lot.id, other.report.hash, SIGNER);
  await f.containment.sign(SITE, second.issueId, f.lot.id, other.report.hash, HOLDER);
  assert.equal((await f.release()).result, true);
  const cleared = await read();
  assert.equal(cleared.lotContext?.releaseBlocked, false);
  assert.deepEqual(cleared.lotContext?.sources, visible.lotContext?.sources);
  assert.doesNotMatch(JSON.stringify(f.issues.get(f.lot.issueId!)?.properties?.["asfound-containment"]), /calibrationIssueId|hash|revision|evidenceLink/);
});

// Lane o: a saved onset adopted from a linked Jira ticket.

const TAG_AT = "2026-07-14T09:00:00.000Z";

function onsetFixture() {
  const f = massV3();
  const standard = f.panel.records.find(
    (entry) =>
      entry.record.kind === "instrument" && entry.record.data.id === "REF-100G",
  )!;
  const tickets = [
    { id: "40001", key: "LAB-EVT1", at: TAG_AT, summary: "Fixed-asset audit: an adhesive label was applied." },
    { id: "40002", key: "LAB-EVT2", at: "2026-08-03T09:00:00.000Z", summary: "Air conditioning failed for two days." },
  ];
  for (const ticket of tickets) {
    f.issues.set(ticket.id, {
      id: ticket.id,
      key: ticket.key,
      fields: {
        project: { id: "10000" },
        status: { name: "Done" },
        labels: [],
        summary: ticket.summary,
        issuelinks: [],
      },
      properties: { "asfound-event": { at: ticket.at } },
    });
    f.issues
      .get(standard.issueId!)!
      .fields.issuelinks.push({
        type: { id: "10002" },
        outwardIssue: { id: ticket.id },
      });
  }
  const hidden = new Set<string>();
  const access = {
    async verifySnapshot() {},
    async readIssue(id: string) {
      if (hidden.has(id)) throw new EvidenceUnavailable();
      return f.issues.get(id)!;
    },
  };
  const propose = (key = "LAB-EVT1", who = HOLDER, revision?: string) =>
    f.containment.proposeOnset(
      SITE, f.failure.issueId, key, who, revision, access, "The dated audit records a label added to the standard.",
    );
  const approve = async (generation: string, who = SIGNER, revision?: string) => {
    for (let step = 0; step < 30; step++) {
      const result = await f.containment.approveOnset(SITE, f.failure.issueId, generation, who, undefined, revision, access);
      if (!result.pending) return result;
    }
    assert.fail("Onset approval did not finish");
  };
  const proposalOf = async (who = SIGNER) =>
    (await f.containment.snapshot(SITE, f.failure.issueId, who, undefined, access))
      .onset?.proposal;
  const review = (report: LookBackReport) => report.results.filter(flagged).length;
  return Object.assign(f, { tickets, hidden, access, propose, approve, proposalOf, review });
}

test("onset: due and creation dates are preview-only, including fallback after proposal", async () => {
  const f = onsetFixture();
  const proposal = (await f.propose()).proposal!;
  const ticket = f.issues.get("40001")!;
  delete ticket.properties!["asfound-event"];
  ticket.fields.created = TAG_AT;
  f.issues.get("40002")!.properties = {};
  f.issues.get("40002")!.fields.duedate = "2026-08-03";
  const context = await f.lab.investigationContext(SITE, f.failure.issueId, f.access.readIssue);
  assert.deepEqual(context.onsetCandidates.map((candidate) => candidate.dateSource), ["created", "due date"]);
  await assert.rejects(f.approve(proposal.generation), { message: ONSET_UNAVAILABLE });
  for (const ticket of f.tickets)
    await assert.rejects(f.propose(ticket.key), { message: ONSET_UNAVAILABLE });
  assert.equal((await f.panelNow()).report!.pinnedOnset, undefined);
});

test("onset: a reason is required and a second-person reversal never revives older approval", async () => {
  const f = onsetFixture();
  const before = await f.panelNow();
  await assert.rejects(
    f.containment.proposeOnset(SITE, f.failure.issueId, "LAB-EVT1", HOLDER, before.revision, f.access),
    /written reason/i,
  );
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, before.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, before.report!.hash, SIGNER, undefined, before.revision);
  assert.equal((await f.release()).result, true);
  const proposed = (await f.propose()).proposal!;
  assert.match(proposed.rationale ?? "", /dated audit/);
  await f.approve(proposed.generation);
  const pinned = await f.panelNow();
  const reversal = await f.containment.proposeOnset(
    SITE, f.failure.issueId, "LAB-EVT1", HOLDER, pinned.revision, f.access,
    "An independent check superseded the ticket.", true,
  );
  assert.equal(reversal.proposal!.effect.reviewAfter, 16);
  assert.equal((await f.panelNow()).revision, pinned.revision);
  await assert.rejects(f.approve(reversal.proposal!.generation, HOLDER, pinned.revision), /different person/);
  await f.approve(reversal.proposal!.generation, SIGNER, pinned.revision);
  await f.approve(reversal.proposal!.generation, SIGNER, pinned.revision);
  const restored = await f.panelNow();
  assert.equal(restored.report!.pinnedOnset, undefined);
  assert.equal(restored.report!.hash, before.report!.hash);
  assert.notEqual(restored.revision, before.revision);
  assert.equal((await f.release()).result, false);
});

test("onset: a proposal changes nothing, and the second person's approval saves the ticket and date", async () => {
  const f = onsetFixture();
  const before = await f.panelNow();
  assert.equal(f.review(before.report!), 16);
  assert.deepEqual(before.report!.customers.map(({ customer }) => customer), [
    "Fictional Customer B",
    "Fictional Customer C",
  ]);
  await f.propose();
  const proposed = await f.panelNow();
  assert.equal(proposed.revision, before.revision);
  assert.equal(proposed.report!.hash, before.report!.hash);
  assert.equal(proposed.report!.pinnedOnset, undefined);
  const mine = (await f.containment.snapshot(SITE, f.failure.issueId, HOLDER, undefined, f.access)).onset!.proposal!;
  assert.equal(mine.maySign, false);
  assert.match(mine.reason!, /different person/);
  const theirs = await f.proposalOf();
  assert.equal(theirs!.maySign, true);
  assert.equal(theirs!.issueKey, "LAB-EVT1");
  assert.equal(theirs!.date, TAG_AT);
  assert.deepEqual(theirs!.effect, {
    reviewBefore: 16,
    reviewAfter: 11,
    customersBefore: ["Fictional Customer B", "Fictional Customer C"],
    customersAfter: ["Fictional Customer C"],
    heldBefore: ["GP-26Q4"],
    heldAfter: ["GP-26Q4"],
  });
  await f.approve(theirs!.generation);
  const saved = await f.panelNow();
  assert.notEqual(saved.revision, before.revision);
  assert.notEqual(saved.report!.hash, before.report!.hash);
  assert.equal(saved.report!.pinnedOnset, TAG_AT);
  assert.equal(f.review(saved.report!), 11);
  assert.deepEqual(saved.report!.customers.map(({ customer }) => customer), ["Fictional Customer C"]);
  const calibration = saved.lab.calibrations.find(({ id }) => id === SAMPLES["mass-v3"].failureId) as OnsetCalibration;
  assert.deepEqual(calibration.savedOnset, {
    date: TAG_AT,
    issueId: "40001",
    issueKey: "LAB-EVT1",
    proposedBy: HOLDER,
    approvedBy: SIGNER,
    rationale: "The dated audit records a label added to the standard.",
  });
  assert.equal(await f.proposalOf(), undefined, "the proposal is consumed");
  // The stored lab record itself is untouched.
  const stored = f.panel.records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId)!;
  assert.equal("savedOnset" in stored.record.data, false);
  // The same state is stored under one containment key.
  assert.equal(f.states.get(onsetKey(SAMPLES["mass-v3"].failureId))?.onset?.applied?.approvedBy, SIGNER);
});

test("onset: the same person cannot approve their own proposal", async () => {
  const f = onsetFixture();
  const before = await f.panelNow();
  const view = await f.propose();
  await assert.rejects(f.approve(view.proposal!.generation, HOLDER), /different person must approve/);
  const stored = structuredClone(f.states.get(onsetKey(SAMPLES["mass-v3"].failureId)));
  assert.equal(stored?.onset?.applied, undefined);
  assert.equal((await f.panelNow()).revision, before.revision);
  // A stale or invented proposal id is refused too.
  await assert.rejects(f.approve("00000000-0000-4000-8000-000000000000"), /no longer current/);
  assert.equal((await f.panelNow()).report!.pinnedOnset, undefined);
});

test("onset: a summary-only ticket correction hides the stale proposal and refuses approval", async () => {
  const f = onsetFixture();
  const proposal = (await f.propose()).proposal!;
  f.issues.get("40001")!.fields.summary = "Corrected audit: the label was unrelated to this standard.";
  assert.equal(await f.proposalOf(), undefined);
  await assert.rejects(f.approve(proposal.generation), /ticket.*changed.*Propose it again/i);
  assert.equal((await f.panelNow()).report!.pinnedOnset, undefined);
  const fresh = (await f.propose()).proposal!;
  assert.notEqual(fresh.generation, proposal.generation);
  assert.equal(fresh.summary, f.issues.get("40001")!.fields.summary);
  await f.approve(fresh.generation);
  assert.equal((await f.panelNow()).report!.pinnedOnset, TAG_AT);
});

test("onset: event edits while writing the reason cannot change the proposed source", async () => {
  const f = onsetFixture();
  const panel = await f.panelNow();
  const [candidate] = (await f.lab.investigationContext(SITE, f.failure.issueId, f.access.readIssue)).onsetCandidates;
  const fingerprint = createHash("sha256").update(canonical({
    issueId: "40001", issueKey: candidate.issueKey, date: candidate.date, summary: candidate.summary,
  })).digest("hex");
  assert.equal(Reflect.get(candidate, "fingerprint"), fingerprint);
  const propose = (displayed: string) => f.containment.proposeOnset(
    SITE, f.failure.issueId, candidate.issueKey, HOLDER, panel.revision, f.access,
    "The dated audit records a label added to the standard.", undefined, displayed,
  );
  const ticket = f.issues.get("40001")!;
  ticket.fields.summary = "Corrected audit: a label was removed from the standard.";
  assert.equal((await f.panelNow()).revision, panel.revision);
  await assert.rejects(propose(fingerprint), /event changed.*review/i);
  assert.equal(f.states.get(onsetKey(SAMPLES["mass-v3"].failureId)), undefined);
  const [changed] = (await f.lab.investigationContext(SITE, f.failure.issueId, f.access.readIssue)).onsetCandidates;
  assert.equal((await propose(changed.fingerprint!)).proposal?.summary, ticket.fields.summary);
});

test("computed evidence from before the trace presentation upgrade stays readable", async () => {
  const f = massV3();
  const panel = await f.panelNow();
  const { readingTraces: _traces, ...stored } = panel.report!;
  stored.exposures = stored.exposures.map(({ calibrationId: _id, ...entry }) => entry);
  f.runs.set(stored.hash, { report: stored });
  const access = {
    issues: new Map(), readIssue: (id: string) => f.jira.issue(id),
    async verifySnapshot() {},
    jira: {
      async evidenceReceipts() { return []; },
      async evidenceHandoff() { return undefined; },
      async evidenceComment() { return undefined; },
    },
  };
  assert.match(await f.lab.storedComputed(SITE, f.failure.issueId, stored.hash, access), /REF-100G/);
  const view = await f.lab.panel(SITE, f.failure.issueId, access);
  assert(view.evidence.some((entry) => entry.hash === stored.hash && entry.computed));
});

test("onset: re-proposing the unchanged seeded source preserves the fictional proposer and generation on reload", async () => {
  const f = onsetFixture();
  const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", f.access.readIssue);
  await placeFixtureOnsetProposal(f.db, SITE, SAMPLES["mass-v3"].failureId, source!);
  const seeded = (await f.proposalOf(JUDGE))!;
  const repeated = (await f.propose("LAB-EVT1", JUDGE)).proposal!;
  const reloaded = (await f.proposalOf(JUDGE))!;
  for (const proposal of [repeated, reloaded]) {
    assert.equal(proposal.generation, seeded.generation);
    assert.equal(proposal.fictionalProposer, true);
    assert.equal(proposal.maySign, true);
  }
  await f.approve(seeded.generation, JUDGE);
  assert.equal(f.states.get(onsetKey(SAMPLES["mass-v3"].failureId))?.onset?.applied?.proposedBy, FIXTURE_HOLDER);
});

test("onset: a same-date source replacement keeps the report hash, changes the revision and invalidates approval", async () => {
  const f = onsetFixture();
  await f.approve((await f.propose()).proposal!.generation);
  const july = await f.panelNow();
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, july.report!.hash, HOLDER, undefined, july.revision);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, july.report!.hash, SIGNER, undefined, july.revision);
  assert.equal((await f.release()).result, true);
  f.issues.get("40002")!.properties!["asfound-event"] = { at: TAG_AT };
  const replacement = (await f.propose("LAB-EVT2")).proposal!;
  await f.approve(replacement.generation);
  const replaced = await f.panelNow();
  assert.equal(replaced.report!.hash, july.report!.hash);
  assert.notEqual(replaced.revision, july.revision);
  assert.equal((await f.release()).result, false);
});

test("onset: a hidden, unlinked or missing ticket is refused with one message that names nothing", async () => {
  const f = onsetFixture();
  f.hidden.add("40001");
  const messages: string[] = [];
  for (const key of ["LAB-EVT1", "LAB-NOPE-1", "LAB-EVT2-X", "LAB-999"]) {
    const error = await f.propose(key).then(
      () => assert.fail(`${key} was accepted`),
      (caught: Error) => caught,
    );
    messages.push(error.message);
  }
  assert.deepEqual([...new Set(messages)], [ONSET_UNAVAILABLE]);
  assert.doesNotMatch(ONSET_UNAVAILABLE, /LAB-|40001|July/);
  assert.equal(f.states.get(onsetKey(SAMPLES["mass-v3"].failureId)), undefined, "nothing stored");
  // A ticket the proposer sees is not available to an approver who cannot read it.
  f.hidden.clear();
  const view = await f.propose();
  f.hidden.add("40001");
  await assert.rejects(f.approve(view.proposal!.generation), (error: Error) => error.message === ONSET_UNAVAILABLE);
  assert.equal((await f.panelNow()).report!.pinnedOnset, undefined);
  // The proposal is not shown to a caller who cannot read its ticket.
  assert.equal(await f.proposalOf(), undefined);
});

test("onset: unreadable saved tickets do not authorize a hold or disclose evidence", async () => {
  const f = onsetFixture();
  const view = await f.propose();
  await f.approve(view.proposal!.generation);
  f.hidden.add("40001");
  for (const attempt of [
    () => f.lab.snapshot(SITE, { issues: new Map(), readIssue: f.access.readIssue }),
    () => f.containment.hold(SITE, f.failure.issueId, f.lot.id, "a".repeat(64), HOLDER, undefined, "b".repeat(64), f.access),
  ]) {
    const error = await attempt().then(
      () => assert.fail("served"),
      (caught: unknown) => caught,
    );
    assert(error instanceof EvidenceUnavailable);
    assert.doesNotMatch((error as Error).message, /LAB-EVT1|40001|2026-07-14/);
  }
});

for (const fault of ["deleted", "moved", "outside the window"] as const) {
  test(`onset: two people can restore an onset whose source is ${fault}`, async () => {
    const f = onsetFixture();
    await f.approve((await f.propose()).proposal!.generation);
    if (fault === "deleted") f.issues.delete("40001");
    else if (fault === "moved") f.issues.get("40001")!.fields.project.id = "99999";
    else {
      const reset = f.panel.records.find(({ record }) =>
        record.kind === "calibration" && record.data.instrumentId === "REF-100G" &&
        record.data.at < TAG_AT,
      )!;
      assert.equal(reset.record.kind, "calibration");
      reset.record.data.at = "2026-07-16T09:00:00.000Z";
    }
    const access = {
      ...f.access,
      async readIssue(id: string) {
        const issue = await f.access.readIssue(id);
        if (!issue || issue.fields.project.id !== f.panel.settings.projectId)
          throw new EvidenceUnavailable();
        return issue;
      },
    };
    const panel = await f.lab.panel(SITE, f.failure.issueId, {
      ...access, issues: new Map(), jira: f.jira,
    });
    assert.equal(panel.report, null);
    assert.equal(panel.reports, null);
    assert.deepEqual(panel.evidence, []);
    assert.doesNotMatch(JSON.stringify(panel.lab.calibrations), /LAB-EVT1|40001|dated audit/);
    assert.equal((await f.release(f.panel.lots.find(({ id }) => id === "GP-26Q2")!.issueId)).result, false);
    const revision = panel.revision;
    const propose = () => f.containment.proposeOnset(
      SITE, f.failure.issueId, undefined, HOLDER, revision, access,
      "Restore the original assessment for review.", true,
    );
    const reversal = (await propose()).proposal!;
    const approve = (actor: string, displayed = revision, generation = reversal.generation) =>
      f.containment.approveOnset(SITE, f.failure.issueId, generation, actor, undefined, displayed, access);
    assert.equal(reversal.effect.reviewBefore, null);
    assert.equal(typeof reversal.effect.reviewAfter, "number");
    assert.doesNotMatch(JSON.stringify(reversal), /LAB-EVT1|40001|2026-07-14/);
    assert.equal((await f.containment.snapshot(SITE, f.failure.issueId, SIGNER, revision, access)).onset?.proposal?.generation, reversal.generation);
    await assert.rejects(approve(HOLDER), /different person/);
    await assert.rejects(approve(SIGNER, "a".repeat(64)), /revision changed/);
    await approve(SIGNER);
    assert.equal((await f.panelNow()).report?.pinnedOnset, undefined);
    assert.notEqual((await f.panelNow()).revision, revision);
  });
}

test("the native resolver opens the Lab and restricts both missing-source restoration signatures", async () => {
  const f = onsetFixture();
  await f.approve((await f.propose()).proposal!.generation);
  f.issues.delete("40001");
  let hidden: string | undefined;
  let commentAllowed = true;
  const resolver = createLabResolver({
    db: f.db, readDb: f.db, appContext: () => ({}), service: f.lab,
    readService: f.lab, containment: f.containment,
    user: {
      async issue(id) {
        if (id === hidden) throw new JiraError(403, "Private record");
        return f.jira.issue(id);
      },
      async requirePermission(_project, permission) {
        if (permission === "ADD_COMMENTS" && !commentAllowed) throw new Error("Comment denied");
      },
      async evidenceHandoff() { return undefined; },
      async evidenceReceipts() { return []; },
      async evidenceComment() { return undefined; },
    },
  });
  const invoke = (functionKey: string, accountId: string, payload: Record<string, unknown> = {}) =>
    resolver({
      call: { functionKey, payload },
      context: { cloudId: SITE, extension: {
        project: { id: f.panel.settings.projectId }, issue: { id: f.failure.issueId },
      } },
    }, { principal: { accountId } });
  const lab = await invoke("labSnapshot", HOLDER) as { ok: boolean; value: { lookBacks: unknown[] } };
  assert.equal(lab.ok, true, JSON.stringify(lab));
  assert.match(JSON.stringify(lab.value.lookBacks), /saved onset is unavailable/);
  const panel = await invoke("panelSnapshot", HOLDER) as { ok: boolean; value: PanelView };
  assert.equal(panel.ok, true, JSON.stringify(panel));
  assert.equal(panel.value.onsetRecovery, true);
  assert.doesNotMatch(JSON.stringify(panel), /LAB-EVT1|40001|dated audit/);
  const revision = panel.value.revision;
  const payload = { revision, restore: true, rationale: "Restore the original assessment for review." };
  for (const issueKey of ["LAB-EVT1", "LAB-EVT2"])
    assert.deepEqual(await invoke("proposeOnset", HOLDER, { ...payload, issueKey }), {
      ok: false, error: "Propose restoration from the calibration panel without a source ticket.",
    });
  hidden = f.lot.issueId;
  assert.deepEqual(await invoke("proposeOnset", HOLDER, payload), { ok: false, error: "The requested evidence is unavailable." });
  hidden = undefined;
  commentAllowed = false;
  assert.deepEqual(await invoke("proposeOnset", HOLDER, payload), { ok: false, error: FIXED_UNEXPECTED });
  commentAllowed = true;
  const proposed = await invoke("proposeOnset", HOLDER, payload) as {
    ok: boolean; value: { proposal: { generation: string } };
  };
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  const { generation } = proposed.value.proposal;
  commentAllowed = false;
  assert.deepEqual(await invoke("approveOnset", SIGNER, { revision, generation }), { ok: false, error: FIXED_UNEXPECTED });
  commentAllowed = true;
  const resets = f.panel.records.find(({ record }) => record.kind === "calibration" &&
    record.data.instrumentId === "REF-100G" && record.data.at < TAG_AT)!;
  assert.equal(resets.record.kind, "calibration");
  resets.record.data.asFound += 1;
  const changed = await invoke("panelSnapshot", SIGNER) as { ok: boolean; value: PanelView };
  const fresh = changed.value.revision;
  assert.notEqual(fresh, revision);
  assert.deepEqual(await invoke("approveOnset", SIGNER, { revision: fresh, generation }), {
    ok: false, error: "The Lab revision changed. Propose restoration again.",
  });
  const renewed = await invoke("proposeOnset", HOLDER, { ...payload, revision: fresh }) as typeof proposed;
  assert.equal(renewed.ok, true);
  assert.deepEqual(await invoke("approveOnset", SIGNER, {
    revision: fresh, generation: renewed.value.proposal.generation,
  }), { ok: true, value: {} });
  assert.equal((await f.panelNow()).report?.pinnedOnset, undefined);
});

test("onset: restoring a later dormant calibration keeps the original release approval stale", async () => {
  const f = onsetFixture();
  const second = structuredClone(f.panel.records.find(({ issueId }) => issueId === f.failure.issueId)!);
  assert.equal(second.record.kind, "calibration");
  second.record.data.id = "CAL-SECOND";
  second.record.data.result = "pass";
  second.record.data.asFound = 0;
  second.issueId = "29999";
  second.issueKey = "LAB-999";
  f.panel.records.push(second);
  f.issues.set(second.issueId, {
    ...structuredClone(f.issues.get(f.failure.issueId)!),
    id: second.issueId, key: second.issueKey,
  });
  const baseline = await f.panelNow();
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, baseline.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, baseline.report!.hash, SIGNER, undefined, baseline.revision);
  assert.equal((await f.release()).result, true);
  const issue = f.issues.get(second.issueId)!;
  issue.fields.status.name = "Failed";
  const adopt = (await f.containment.proposeOnset(SITE, second.issueId, "LAB-EVT1", HOLDER, undefined, f.access, "Dated audit.")).proposal!;
  await f.containment.approveOnset(SITE, second.issueId, adopt.generation, SIGNER, undefined, undefined, f.access);
  const restore = (await f.containment.proposeOnset(SITE, second.issueId, "LAB-EVT1", HOLDER, undefined, f.access, "Restore baseline.", true)).proposal!;
  await f.containment.approveOnset(SITE, second.issueId, restore.generation, SIGNER, undefined, undefined, f.access);
  issue.fields.status.name = "To Do";
  const final = await f.panelNow();
  assert.equal(final.report!.hash, baseline.report!.hash);
  assert.notEqual(final.revision, baseline.revision);
  assert.equal((await f.release()).result, false);
});

test("onset: an approval and a restoration are reported as saved when the evidence revision mark fails", async () => {
  const f = onsetFixture();
  const save = f.states.set.bind(f.states);
  let failedMarks = 0;
  f.states.set = (key, state) => {
    if (key === evidenceRevisionKey()) {
      failedMarks += 1;
      throw new Error("Simulated SQL failure on the revision mark");
    }
    return save(key, state);
  };
  const key = onsetKey(SAMPLES["mass-v3"].failureId);
  const adopt = (await f.propose()).proposal!.generation;
  await f.containment.approveOnset(SITE, f.failure.issueId, adopt, SIGNER, undefined, undefined, f.access);
  assert.equal(failedMarks, 1);
  assert.equal(f.states.get(key)?.onset?.applied?.date, TAG_AT);
  const restore = (await f.containment.proposeOnset(
    SITE, f.failure.issueId, "LAB-EVT1", HOLDER, undefined, f.access, "Restore baseline.", true,
  )).proposal!.generation;
  await f.containment.approveOnset(SITE, f.failure.issueId, restore, SIGNER, undefined, undefined, f.access);
  assert.equal(failedMarks, 2);
  assert.equal(f.states.get(key)?.onset?.applied, undefined);
  assert.equal(f.states.get(key)?.onset?.revision, restore);
});

test("onset: a hold and an approval bound to the old identity go stale when the onset changes", async () => {
  const f = onsetFixture();
  const start = await f.panelNow();
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, start.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER, undefined, start.revision);
  assert.equal((await f.release()).result, true);
  // Saving the onset is an evidence change: approval stops counting.
  await f.approve((await f.propose()).proposal!.generation);
  const july = await f.panelNow();
  assert.equal((await f.release()).result, false);
  await assert.rejects(
    f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, "fictional-third-person", undefined, start.revision),
    (error: Error) => {
      for (const identity of [start.report!.hash, july.report!.hash, start.revision, july.revision])
        assert(error.message.includes(identity), identity);
      return true;
    },
  );
  const stale = (await f.containment.snapshot(SITE, f.failure.issueId, SIGNER)).holds.find(({ lotId }) => lotId === f.lot.id)!;
  assert.equal(stale.gate, "stale");
  // A hold and approval on the new evidence open release again.
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, july.report!.hash, HOLDER, undefined, july.revision);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, july.report!.hash, SIGNER, undefined, july.revision);
  assert.equal((await f.release()).result, true);
  // Replacing the onset with another approved ticket changes the identity again.
  const second = await f.propose("LAB-EVT2", SIGNER);
  assert.equal(second.proposal!.date, "2026-08-03T09:00:00.000Z");
  await f.approve(second.proposal!.generation, HOLDER);
  const august = await f.panelNow();
  assert.notEqual(august.report!.hash, july.report!.hash);
  assert.notEqual(august.revision, july.revision);
  assert.equal((await f.release()).result, false);
});

test("onset: the saved onset reaches the gate, so a lot it clears releases without approval", async () => {
  const f = onsetFixture();
  const q2 = f.panel.lots.find(({ id }) => id === "GP-26Q2")!;
  // Before: GP-26Q2 is flagged in the saved look-back, so release is refused.
  assert.equal(await f.containment.validateRelease(SITE, q2.issueId!, "Done"), false);
  await f.approve((await f.propose()).proposal!.generation);
  const after = await f.panelNow();
  assert(!after.report!.customers.some(({ lots }) => lots.includes("GP-26Q2")));
  assert.equal(await f.containment.validateRelease(SITE, q2.issueId!, "Done"), true);
  // GP-26Q4 is still flagged and still needs a hold and a second person.
  assert.equal((await f.release()).result, false);
});

test("onset: the sample's fictional technician proposes, a lone judge approves, and the fictional hold follows the new evidence", async () => {
  const f = onsetFixture();
  const failureId = SAMPLES["mass-v3"].failureId;
  const start = await f.panelNow();
  assert.equal(
    await placeFixtureHold({ db: f.db, jira: f.jira }, SITE, start, f.failure.issueId, failureId),
    true,
  );
  const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", (id) => f.jira.issue(id));
  assert.equal(source?.date, TAG_AT);
  assert.equal(await placeFixtureOnsetProposal(f.db, SITE, failureId, source!), true);
  assert.equal(await placeFixtureOnsetProposal(f.db, SITE, failureId, source!), false, "idempotent");
  const view = await f.proposalOf(JUDGE);
  assert.equal(view!.fictionalProposer, true);
  assert.equal(view!.maySign, true);
  await f.approve(view!.generation, JUDGE);
  const july = await f.panelNow();
  const state = f.states.get(f.lot.issueId!)!;
  assert.equal(state.hold?.by, FIXTURE_HOLDER);
  assert.equal(state.hold?.hash, july.report!.hash);
  assert.equal(state.hold?.revision, july.revision);
  assert.equal(state.hold?.ready, true);
  assert.equal(state.hold?.signer, undefined);
  assert.equal((await f.release()).result, false);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, july.report!.hash, JUDGE, undefined, july.revision);
  assert.equal((await f.release()).result, true);
  const proposer = (f.states.get(onsetKey(failureId))!.onset!.applied!).proposedBy;
  assert.equal(proposer, FIXTURE_HOLDER);
});

test("onset: a person's hold is never replaced by the fixture when the onset changes", async () => {
  const f = onsetFixture();
  const start = await f.panelNow();
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, start.report!.hash, HOLDER);
  const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", (id) => f.jira.issue(id));
  await placeFixtureOnsetProposal(f.db, SITE, SAMPLES["mass-v3"].failureId, source!);
  await f.approve((await f.proposalOf(JUDGE))!.generation, JUDGE);
  assert.equal(f.states.get(f.lot.issueId!)!.hold?.by, HOLDER);
  assert.equal(f.states.get(f.lot.issueId!)!.hold?.hash, start.report!.hash);
});

for (const change of ["extra reading", "removed sample label"] as const) {
  test(`onset: a fictional proposal needs a human replacement after ${change}`, async () => {
    const f = onsetFixture();
    const baseline = await f.panelNow();
    const q2 = baseline.lots.find(({ id }) => id === "GP-26Q2")!;
    const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", (id) => f.jira.issue(id));
    await placeFixtureOnsetProposal(f.db, SITE, SAMPLES["mass-v3"].failureId, source!);
    const seed = (await f.proposalOf(JUDGE))!;
    assert.equal(seed.fictionalProposer, true);
    if (change === "extra reading") {
      const row = baseline.lab.measurements.find(({ id }) => id === "GP-BAL01-03")!;
      await f.lab.saveMeasurements(SITE, baseline.revision, [{ ...row, id: "EXTRA-BAL01-03" }]);
    } else {
      const calibration = f.issues.get(f.failure.issueId)!;
      calibration.fields.labels = calibration.fields.labels.filter((label) => label !== SAMPLE_LABEL);
    }
    const current = await f.panelNow();
    await assert.rejects(f.approve(seed.generation, JUDGE, current.revision), /propose.*person|person.*propose/i);
    assert.equal(await f.proposalOf(JUDGE), undefined);
    assert.equal((await f.panelNow()).report!.pinnedOnset, undefined);
    assert.equal(await f.containment.validateRelease(SITE, q2.issueId!, "Done"), false);
    const replacement = (await f.propose("LAB-EVT1", JUDGE, current.revision)).proposal!;
    assert.notEqual(replacement.generation, seed.generation);
    assert.equal(replacement.fictionalProposer, false);
    await assert.rejects(f.approve(replacement.generation, JUDGE), /different person/);
    await f.approve(replacement.generation, SIGNER);
    assert.equal((await f.panelNow()).report!.pinnedOnset, TAG_AT);
    assert.equal(await f.containment.validateRelease(SITE, q2.issueId!, "Done"), true);
  });
}

test("onset: the post-July amendment pair keeps the verdict totals under the saved onset and still moves the review set", async () => {
  const f = onsetFixture();
  await f.approve((await f.propose()).proposal!.generation);
  const july = await f.panelNow();
  const [first, second] = SAMPLE_V3_ONSET_AMENDMENT;
  for (const id of [first, second])
    assert(july.lab.measurements.find((row) => row.id === id)!.at > TAG_AT, id);
  const sameBefore = outcomes(july.report!);
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, july.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, july.report!.hash, SIGNER, undefined, july.revision);
  assert.equal((await f.release()).result, true);
  await f.lab.saveMeasurements(SITE, july.revision, swap(july, first, second));
  const amended = await f.panelNow();
  assert.equal(amended.report!.pinnedOnset, TAG_AT, "the saved onset survives the import");
  const after = outcomes(amended.report!);
  assert.deepEqual(after.counts, sameBefore.counts);
  assert.deepEqual(after.customers, sameBefore.customers);
  assert.deepEqual(
    [sameBefore.lots["GP-26Q3"], sameBefore.lots["GP-26Q4"], after.lots["GP-26Q3"], after.lots["GP-26Q4"]],
    [5, 6, 4, 7],
  );
  assert.equal((await f.release()).result, false, "the approval no longer counts");
});

test("onset: a fictional approval checks sample identity after reading the linked ticket", async () => {
  const f = onsetFixture();
  const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", (id) => f.jira.issue(id));
  await placeFixtureOnsetProposal(f.db, SITE, SAMPLES["mass-v3"].failureId, source!);
  const { generation } = (await f.proposalOf(JUDGE))!;
  const access = {
    ...f.access,
    async readIssue(id: string) {
      if (id === source!.issueId) {
        const calibration = f.issues.get(f.failure.issueId)!;
        calibration.fields.labels = calibration.fields.labels.filter((label) => label !== SAMPLE_LABEL);
      }
      return f.access.readIssue(id);
    },
  };
  await assert.rejects(
    f.containment.approveOnset(SITE, f.failure.issueId, generation, JUDGE, undefined, undefined, access),
    /person must propose/,
  );
  assert.equal((await f.panelNow()).report!.pinnedOnset, undefined);
});

test("onset: a proposal made on an older Lab revision is refused", async () => {
  const f = onsetFixture();
  await assert.rejects(f.propose("LAB-EVT1", HOLDER, "c".repeat(64)), /revision changed/);
});
test("onset: an interrupted fixture hold rebind keeps the proposal and a retry finishes it", async () => {
  const f = onsetFixture();
  const failureId = SAMPLES["mass-v3"].failureId;
  const start = await f.panelNow();
  await placeFixtureHold({ db: f.db, jira: f.jira }, SITE, start, f.failure.issueId, failureId);
  const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", (id) => f.jira.issue(id));
  await placeFixtureOnsetProposal(f.db, SITE, failureId, source!);
  const generation = (await f.proposalOf(JUDGE))!.generation;
  const advance = () => f.containment.approveOnset(SITE, f.failure.issueId, generation, JUDGE, undefined, start.revision, f.access);
  assert.equal((await advance()).pending, true);
  f.faults.property = true;
  await assert.rejects(advance());
  assert.equal(f.states.get(onsetKey(failureId))?.onset?.applied?.date, TAG_AT);
  assert.equal((await f.proposalOf(JUDGE))?.generation, generation);
  await f.approve(generation, JUDGE);
  const july = await f.panelNow();
  const hold = f.states.get(f.lot.issueId!)!.hold!;
  assert.equal(hold.by, FIXTURE_HOLDER);
  assert.equal(hold.ready, true);
  assert.equal(hold.hash, july.report!.hash);
  assert.equal(f.states.get(onsetKey(failureId))?.onset?.applied?.approvedBy, JUDGE);
});

test("onset: approving the sample proposal asks for edit and transition only when a fixture hold needs rebinding", async () => {
  const failureId = SAMPLES["mass-v3"].failureId;
  const asked = async (placeHold: boolean, held: boolean) => {
    const f = onsetFixture();
    if (placeHold) {
      const start = await f.panelNow();
      await placeFixtureHold({ db: f.db, jira: f.jira }, SITE, start, f.failure.issueId, failureId);
      if (!held) f.issues.get(f.lot.issueId!)!.fields.status.name = "To Do";
    }
    const source = await f.lab.onsetSource(SITE, f.failure.issueId, "LAB-EVT1", (id) => f.jira.issue(id));
    await placeFixtureOnsetProposal(f.db, SITE, failureId, source!);
    const generation = (await f.proposalOf(JUDGE))!.generation;
    const seen: string[] = [];
    await f.containment.approveOnset(
      SITE,
      f.failure.issueId,
      generation,
      JUDGE,
      async (id, action) => {
        seen.push(`${id === f.lot.issueId ? "lot" : id}:${action}`);
      },
      undefined,
      f.access,
    );
    return seen;
  };
  assert.deepEqual(await asked(false, true), [], "no fixture hold, no lot permission needed");
  assert.deepEqual(await asked(true, true), ["lot:edit"]);
  assert.deepEqual(await asked(true, false), ["lot:edit", "lot:transition"]);
});

test("onset: proposing and approving reuse the lab already read under the lease", async () => {
  const f = onsetFixture();
  let reads = 0;
  const lab = f.lab as unknown as { readSnapshot: (...args: unknown[]) => unknown };
  const original = lab.readSnapshot.bind(f.lab);
  lab.readSnapshot = (...args) => {
    reads++;
    return original(...args);
  };
  const generation = (await f.propose()).proposal!.generation;
  await f.approve(generation);
  assert.equal(reads, 2, "one read under the lease per invocation, none for the ticket scan");
});

// Lane w3-multi-cause-closure: secondary causes, stale-hold clearance and draft redaction.

/** Two failed calibrations over the same mass-v3 data, both flagging GP-26Q4. */
function twoCauses() {
  const f = v3Fixture();
  const second = {
    ...structuredClone(f.panel.records.find(({ issueId }) => issueId === f.failure.issueId)!),
    issueId: "29999",
    issueKey: "LAB-X",
  };
  if (second.record.kind !== "calibration") throw new Error("fixture");
  second.record.data.id = "CAL-SECOND";
  f.panel.records.push(second);
  f.panel.lab.calibrations.push(second.record.data);
  f.panel.failures.push({ id: second.record.data.id, issueId: second.issueId });
  f.issues.set(second.issueId, {
    ...structuredClone(f.issues.get(f.failure.issueId)!),
    id: second.issueId,
    key: second.issueKey,
    properties: { asfound: second.record },
  });
  const secondReport = reportForCalibration(f.panel.lab, second.record.data, "step");
  // The first source's report over the lab that now holds both calibrations.
  const first = f.panel.lab.calibrations.find(({ id }) => id === SAMPLES["mass-v3"].failureId)!;
  f.panel.report = reportForCalibration(f.panel.lab, first, "step");
  f.panel.reports = { step: f.panel.report, linear: f.panel.report, bounded: f.panel.report };
  /** Calibrations that no longer fail. */
  const passed = new Set<string>();
  /** Failing calibrations whose panel report is unavailable. */
  const unloaded = new Set<string>();
  const lab = {
    async panelUnderLease(_site: string, issueId: string) {
      const copy = structuredClone(f.panel);
      copy.failures = copy.failures.filter((failure) => !passed.has(failure.issueId));
      const loaded = copy.failures.some((failure) => failure.issueId === issueId) && !unloaded.has(issueId);
      copy.report = !loaded ? null : issueId === second.issueId ? structuredClone(secondReport) : copy.report;
      copy.reports = copy.report ? { step: copy.report, linear: copy.report, bounded: copy.report } : null;
      return copy;
    },
  };
  const service = new ContainmentService(f.db, f.jira, lab as never);
  const hashOf = (source: string) => source === second.issueId ? secondReport.hash : f.panel.report!.hash;
  const access = {
    async verifySnapshot() {},
    readIssue: (id: string) => f.jira.issue(id),
  };
  return {
    f,
    service,
    second,
    secondReport,
    passed,
    unloaded,
    access,
    first: f.failure.issueId!,
    lotIssueId: f.lot.issueId!,
    hold: (source: string, actor: string, evidence?: typeof access) =>
      service.hold(SITE, source, "GP-26Q4", hashOf(source), actor, undefined, f.panel.revision, evidence),
    sign: (source: string, actor: string, evidence?: typeof access) =>
      service.sign(SITE, source, "GP-26Q4", hashOf(source), actor, undefined, f.panel.revision, evidence),
    clear: (
      source: string,
      authorize: (issueId: string, action: "edit" | "transition" | "link") => Promise<void> = async () => {},
      evidence: typeof access = access,
      expectedRevision?: string,
    ) => service.clearStaleHold(SITE, f.lot.issueId!, source, JUDGE, authorize, evidence, expectedRevision),
    release: () => service.validateRelease(SITE, f.lot.issueId!, "Done"),
    writes: () => f.calls.filter(({ method }) => method !== "GET").length,
  };
}

test("verifyDecisionSources checks additionalHolds and fails closed when a secondary source issue is unreadable", async () => {
  const t = twoCauses();
  await t.hold(t.first, HOLDER);
  await t.hold(t.second.issueId, HOLDER);
  assert.equal(t.f.states.get(t.lotIssueId)?.additionalHolds?.[0]?.calibrationIssueId, t.second.issueId);
  // The caller can read the first source and the lab, but not the secondary cause.
  const restricted = {
    async verifySnapshot() {},
    async readIssue(id: string) {
      if (id === t.second.issueId) throw new JiraError(403, "Restricted secondary calibration");
      return t.f.jira.issue(id);
    },
  };
  const readable = await t.service.snapshot(SITE, t.first, SIGNER, undefined, t.access);
  assert.equal(readable.holds.find(({ lotId }) => lotId === "GP-26Q4")?.held, true);
  await assert.rejects(t.service.snapshot(SITE, t.first, SIGNER, undefined, restricted), /Restricted secondary/);
  const writes = t.writes();
  await assert.rejects(t.sign(t.first, SIGNER, restricted), /Restricted secondary/);
  await assert.rejects(t.hold(t.first, HOLDER, restricted), /Restricted secondary/);
  await assert.rejects(t.clear(t.first, async () => {}, restricted), /Restricted secondary/);
  assert.equal(t.writes(), writes, "no Jira write after an unreadable secondary source");
  assert.equal(t.f.states.get(t.lotIssueId)?.hold?.signer, undefined);
});

test("secondary holds and approvals post an audit comment without clobbering the primary Jira mirror", async () => {
  const t = twoCauses();
  await t.hold(t.first, HOLDER);
  const primaryMirror = structuredClone(t.f.issues.get(t.lotIssueId)!.properties?.["asfound-containment"]);
  await t.hold(t.second.issueId, JUDGE);
  await t.sign(t.second.issueId, HOLDER);
  const writes = t.writes();
  await t.sign(t.second.issueId, HOLDER);
  assert.equal(t.writes(), writes, "a repeated approval writes nothing");
  assert.deepEqual(t.f.issues.get(t.lotIssueId)!.properties?.["asfound-containment"], primaryMirror);
  const secondary = t.f.states.get(t.lotIssueId)!.additionalHolds![0];
  const posted = JSON.stringify(t.f.comments.get(t.lotIssueId));
  assert.match(posted, new RegExp(`held for review for an additional cause\\.[^"]*Hold ${secondary.generation}`));
  assert.match(posted, new RegExp(`Second-person approval recorded for lot GP-26Q4\\.[^"]*Hold ${secondary.generation}\\. This approval covers this source only`));
  for (const identity of [t.second.issueId, t.second.issueKey, t.secondReport.hash, t.second.record.data.id])
    assert(!posted.includes(identity), "a secondary audit comment names no evidence identity");
});

test("clearStaleHold releases a lot when NoCurrentFailure clears its sole cause, promotes remaining additionalHolds when another cause stays active, and refuses while any cause still flags the lot", async () => {
  // A sole cause whose calibration stops failing.
  const sole = twoCauses();
  sole.passed.add(sole.second.issueId);
  await sole.hold(sole.first, HOLDER);
  await sole.sign(sole.first, JUDGE);
  assert.equal(await sole.release(), true);
  await assert.rejects(sole.clear(sole.first), /still flags this lot/);
  // A failing source whose report is merely unavailable is not stale.
  sole.unloaded.add(sole.first);
  await assert.rejects(sole.clear(sole.first), /still flags this lot/);
  sole.unloaded.clear();
  sole.passed.add(sole.first);
  // The trap: the gate can never again verify this hold.
  await assert.rejects(sole.release(), /Open a failed calibration with current engine evidence/);
  const held = structuredClone(sole.f.states.get(sole.lotIssueId));
  const writes = sole.writes();
  await assert.rejects(
    sole.clear(sole.first, async (issueId, action) => {
      assert.deepEqual([issueId, action], [sole.lotIssueId, "edit"]);
      throw new JiraError(403, "No edit permission on the lot");
    }),
    /No edit permission/,
  );
  assert.equal(sole.writes(), writes);
  assert.deepEqual(sole.f.states.get(sole.lotIssueId), held);
  // An interrupted Jira cleanup leaves the lot held, and a retry finishes once.
  sole.f.faults.label = true;
  await assert.rejects(sole.clear(sole.first), /Label acknowledgement interrupted/);
  assert.deepEqual(sole.f.states.get(sole.lotIssueId), held);
  await assert.rejects(sole.release());
  const authorized: string[] = [];
  assert.deepEqual(
    await sole.clear(sole.first, async (issueId, action) => {
      authorized.push(`${issueId}:${action}`);
    }),
    { lotId: "GP-26Q4", held: false },
  );
  assert.deepEqual(authorized, [`${sole.lotIssueId}:edit`]);
  const cleared = sole.f.states.get(sole.lotIssueId)!;
  assert.equal(cleared.hold, undefined);
  assert.equal(cleared.additionalHolds, undefined);
  const lotIssue = sole.f.issues.get(sole.lotIssueId)!;
  assert(!lotIssue.fields.labels.includes(HELD_LABEL));
  assert(!Object.hasOwn(lotIssue.properties ?? {}, "asfound-containment"));
  const audit = JSON.stringify(sole.f.comments.get(sole.lotIssueId));
  assert.equal(audit.split(`Stale hold cleared for lot GP-26Q4`).length - 1, 1, "one audit comment");
  assert.match(audit, new RegExp(`No hold remains\\.[^"]*Hold ${held!.hold!.generation}`));
  for (const identity of [sole.first, sole.f.failure.issueKey, sole.f.panel.report!.hash, held!.hold!.revision])
    assert(!audit.includes(identity), "the audit comment names no evidence identity");
  assert.equal(await sole.release(), true);
  await assert.rejects(sole.clear(sole.first), /no hold for this source/i);

  // Two causes: the stale primary yields to the other cause only once it is approved.
  const two = twoCauses();
  await two.hold(two.first, HOLDER);
  await two.sign(two.first, JUDGE);
  await two.hold(two.second.issueId, JUDGE);
  two.passed.add(two.first);
  const before = structuredClone(two.f.states.get(two.lotIssueId));
  const mirrorBefore = structuredClone(two.f.issues.get(two.lotIssueId)!.properties?.["asfound-containment"]);
  const twoWrites = two.writes();
  await assert.rejects(two.clear(two.first), new RegExp(RELEASE_APPROVAL_REQUIRED.slice(0, 20)));
  assert.equal(two.writes(), twoWrites);
  assert.deepEqual(two.f.states.get(two.lotIssueId), before);
  assert.deepEqual(two.f.issues.get(two.lotIssueId)!.properties?.["asfound-containment"], mirrorBefore);
  await two.sign(two.second.issueId, HOLDER);
  const secondary = two.f.states.get(two.lotIssueId)!.additionalHolds![0];
  assert.deepEqual(await two.clear(two.first), { lotId: "GP-26Q4", held: true });
  const promoted = two.f.states.get(two.lotIssueId)!;
  assert.equal(promoted.hold?.calibrationIssueId, two.second.issueId);
  assert.equal(promoted.hold?.generation, secondary.generation);
  assert.equal(promoted.hold?.signer, HOLDER);
  assert.equal(promoted.hold?.ready, true);
  assert.equal(promoted.additionalHolds, undefined);
  const lot = two.f.issues.get(two.lotIssueId)!;
  assert(lot.fields.labels.includes(HELD_LABEL));
  assert.deepEqual(lot.properties?.["asfound-containment"], { version: 2, held: true, generation: secondary.generation });
  assert.match(JSON.stringify(two.f.comments.get(two.lotIssueId)), /Another cause still holds this lot/);
  assert.equal(await two.release(), true);
  assert.equal((await two.service.snapshot(SITE, two.second.issueId)).holds.find(({ lotId }) => lotId === "GP-26Q4")?.approved, true);
  two.passed.add(two.second.issueId);
  assert.deepEqual(await two.clear(two.second.issueId), { lotId: "GP-26Q4", held: false });
  assert.equal(await two.release(), true);

  // A cleared secondary leaves the primary hold and its Jira mirror untouched.
  const secondaryOnly = twoCauses();
  await secondaryOnly.hold(secondaryOnly.first, HOLDER);
  await secondaryOnly.sign(secondaryOnly.first, JUDGE);
  await secondaryOnly.hold(secondaryOnly.second.issueId, JUDGE);
  assert.equal(await secondaryOnly.release(), false);
  await assert.rejects(secondaryOnly.clear(secondaryOnly.second.issueId), /still flags this lot/);
  secondaryOnly.passed.add(secondaryOnly.second.issueId);
  const primary = structuredClone(secondaryOnly.f.states.get(secondaryOnly.lotIssueId)!.hold);
  const primaryMirror = structuredClone(secondaryOnly.f.issues.get(secondaryOnly.lotIssueId)!.properties?.["asfound-containment"]);
  assert.deepEqual(await secondaryOnly.clear(secondaryOnly.second.issueId), { lotId: "GP-26Q4", held: true });
  assert.deepEqual(secondaryOnly.f.states.get(secondaryOnly.lotIssueId)!.hold, primary);
  assert.equal(secondaryOnly.f.states.get(secondaryOnly.lotIssueId)!.additionalHolds, undefined);
  assert.deepEqual(secondaryOnly.f.issues.get(secondaryOnly.lotIssueId)!.properties?.["asfound-containment"], primaryMirror);
  assert.equal(await secondaryOnly.release(), true);
});

test("validateRelease reports source-cleared when the held source has no current failure report", async () => {
  const t = twoCauses();
  await t.hold(t.first, HOLDER);
  await t.sign(t.first, JUDGE);
  t.passed.add(t.first);
  const seen: { reason: string; context: ReleaseRefusalContext | undefined }[] = [];
  const allowed = await t.service.validateRelease(SITE, t.lotIssueId, "Done", (reason, context) => {
    seen.push({ reason, context });
  });
  assert.equal(allowed, false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].context, "source-cleared");
  assert.equal(caseReviewRefusalMessage(seen[0].context), NATIVE_RELEASE_REFUSAL_MESSAGES["source-cleared"]);
});

test("RL-25: two stale holds clear in either order without approval after both flags are gone", async () => {
  for (const firstIsPrimary of [true, false]) {
    const t = twoCauses();
    const [first, second] = firstIsPrimary ? [t.first, t.second.issueId] : [t.second.issueId, t.first];
    await t.hold(t.first, HOLDER);
    await t.hold(t.second.issueId, JUDGE);
    t.passed.add(first);
    await assert.rejects(t.clear(first), new RegExp(RELEASE_APPROVAL_REQUIRED.slice(0, 20)));
    t.passed.add(second);

    assert.deepEqual(await t.clear(first), { lotId: "GP-26Q4", held: true });
    const remaining = t.f.states.get(t.lotIssueId)!;
    assert.equal(remaining.hold?.calibrationIssueId, second);
    assert.equal(remaining.hold?.signer, undefined);
    assert.equal(remaining.additionalHolds, undefined);
    assert.deepEqual(await t.clear(second), { lotId: "GP-26Q4", held: false });
    assert.equal(t.f.states.get(t.lotIssueId)?.hold, undefined);
    const issue = t.f.issues.get(t.lotIssueId)!;
    assert(!issue.fields.labels.includes(HELD_LABEL));
    assert(!Object.hasOwn(issue.properties ?? {}, "asfound-containment"));
  }
});

test("clearStaleHold refuses an unheld second flagging cause and an in-flight release check", async () => {
  const t = twoCauses();
  await t.hold(t.first, HOLDER);
  await t.sign(t.first, JUDGE);
  t.passed.add(t.first);
  // The second calibration still flags the lot and has no hold at all.
  await assert.rejects(t.clear(t.first), new RegExp(RELEASE_APPROVAL_REQUIRED.slice(0, 20)));
  assert.equal(t.f.states.get(t.lotIssueId)?.hold?.calibrationIssueId, t.first);
  t.passed.add(t.second.issueId);
  const state = t.f.states.get(t.lotIssueId)!;
  state.releaseCheck = { reference: "r", statusId: "42", holdGeneration: state.hold!.generation };
  await assert.rejects(t.clear(t.first), /did not confirm the check outcome/);
  assert.equal(t.f.states.get(t.lotIssueId)?.hold?.calibrationIssueId, t.first);
});

test("clearStaleHold refuses past another cause with changed evidence, an interrupted approval, a self-approval or a fictional secondary holder", async () => {
  const t = twoCauses();
  await t.hold(t.first, HOLDER);
  await t.sign(t.first, JUDGE);
  await t.hold(t.second.issueId, JUDGE);
  await t.sign(t.second.issueId, HOLDER);
  t.passed.add(t.first);
  const approved = structuredClone(t.f.states.get(t.lotIssueId)!);
  const mirror = structuredClone(t.f.issues.get(t.lotIssueId)!.properties?.["asfound-containment"]);
  const refused = async (why: string, change: (cause: NonNullable<ContainmentRecord["hold"]>) => void) => {
    const state = structuredClone(approved);
    change(state.additionalHolds![0]);
    t.f.states.set(t.lotIssueId, structuredClone(state));
    const writes = t.writes();
    await assert.rejects(t.clear(t.first), new RegExp(RELEASE_APPROVAL_REQUIRED.slice(0, 20)), why);
    assert.equal(t.writes(), writes, why);
    assert.deepEqual(t.f.states.get(t.lotIssueId), state, why);
    assert.deepEqual(t.f.issues.get(t.lotIssueId)!.properties?.["asfound-containment"], mirror, why);
  };
  await refused("changed evidence", (cause) => { cause.revision = "an-earlier-lab-revision"; });
  await refused("changed look-back", (cause) => { cause.hash = "an-earlier-look-back"; });
  await refused("interrupted approval", (cause) => { cause.ready = false; });
  await refused("self-approval", (cause) => { cause.signer = cause.by; });
  await refused("fictional secondary holder", (cause) => { cause.by = FIXTURE_HOLDER; });
  // The unchanged approved cause lets the stale primary go.
  t.f.states.set(t.lotIssueId, structuredClone(approved));
  assert.deepEqual(await t.clear(t.first), { lotId: "GP-26Q4", held: true });
});

test("clearStaleHold refuses a stale displayed revision and removes the Jira marker when its last hold was an additional one", async () => {
  const t = twoCauses();
  await t.hold(t.first, HOLDER);
  await t.hold(t.second.issueId, JUDGE);
  t.passed.add(t.first);
  t.passed.add(t.second.issueId);
  // A state with additionalHolds and no primary hold, as releaseAllowed and actions.ts allow.
  const state = t.f.states.get(t.lotIssueId)!;
  delete state.hold;
  const before = structuredClone(state);
  const writes = t.writes();
  await assert.rejects(t.clear(t.second.issueId, async () => {}, t.access, "an-earlier-lab-revision"), /Refresh the lot panel/);
  assert.equal(t.writes(), writes);
  assert.deepEqual(t.f.states.get(t.lotIssueId), before);
  assert.deepEqual(
    await t.clear(t.second.issueId, async () => {}, t.access, t.f.panel.revision),
    { lotId: "GP-26Q4", held: false },
  );
  const cleared = t.f.states.get(t.lotIssueId)!;
  assert.equal(cleared.hold, undefined);
  assert.equal(cleared.additionalHolds, undefined);
  const lot = t.f.issues.get(t.lotIssueId)!;
  assert(!lot.fields.labels.includes(HELD_LABEL));
  assert(!Object.hasOwn(lot.properties ?? {}, "asfound-containment"));
  assert.match(JSON.stringify(t.f.comments.get(t.lotIssueId)), /No hold remains/);
  assert.equal(await t.release(), true);
});

test("clearStaleHold promotes the remaining additional hold to primary when a row has no primary hold", async () => {
  for (const approved of [true, false]) {
    const t = twoCauses();
    await t.hold(t.first, HOLDER);
    await t.hold(t.second.issueId, JUDGE);
    if (approved) await t.sign(t.second.issueId, HOLDER);
    else t.passed.add(t.second.issueId);
    t.passed.add(t.first);
    // Both holds recorded as additional, with no primary hold.
    const state = t.f.states.get(t.lotIssueId)!;
    state.additionalHolds = [state.hold!, ...state.additionalHolds!];
    delete state.hold;
    const remaining = structuredClone(state.additionalHolds[1]);
    assert.deepEqual(await t.clear(t.first), { lotId: "GP-26Q4", held: true });
    const promoted = t.f.states.get(t.lotIssueId)!;
    assert.equal(promoted.hold?.calibrationIssueId, t.second.issueId);
    assert.equal(promoted.hold?.generation, remaining.generation);
    assert.equal(promoted.hold?.signer, remaining.signer);
    assert.equal(promoted.additionalHolds, undefined);
    const lot = t.f.issues.get(t.lotIssueId)!;
    assert(lot.fields.labels.includes(HELD_LABEL));
    assert.deepEqual(lot.properties?.["asfound-containment"], { version: 2, held: true, generation: remaining.generation });
    // Release follows only the promoted hold's own current approval.
    assert.equal(await t.release().catch(() => false), approved);
  }
});

test("promotion never moves the fictional technician's hold into additionalHolds", async () => {
  const t = twoCauses();
  // The sample places the fictional hold on the unmodified mass-v3 lab as the primary hold.
  const sample = structuredClone(t.f.panel);
  sample.records = sample.records.filter(({ issueId }) => issueId !== t.second.issueId);
  sample.lab.calibrations = sample.lab.calibrations.filter(({ id }) => id !== t.second.record.data.id);
  sample.failures = sample.failures.filter(({ issueId }) => issueId !== t.second.issueId);
  assert.equal(
    await placeFixtureHold({ db: t.f.db, jira: t.f.jira }, SITE, sample, t.first, SAMPLES["mass-v3"].failureId),
    true,
  );
  assert.equal(t.f.states.get(t.lotIssueId)?.hold?.by, FIXTURE_HOLDER);
  await t.hold(t.second.issueId, HOLDER);
  await t.sign(t.second.issueId, JUDGE);
  // The unapproved fictional cause still flags the lot, so the secondary cannot be cleared past it.
  t.passed.add(t.second.issueId);
  await assert.rejects(t.clear(t.second.issueId), new RegExp(RELEASE_APPROVAL_REQUIRED.slice(0, 20)));
  t.passed.delete(t.second.issueId);
  // The fixture source clears: the approved human hold is promoted, never the reverse.
  t.passed.add(t.first);
  assert.deepEqual(await t.clear(t.first), { lotId: "GP-26Q4", held: true });
  const state = t.f.states.get(t.lotIssueId)!;
  assert.equal(state.hold?.by, HOLDER);
  assert.equal(state.hold?.calibrationIssueId, t.second.issueId);
  assert(!(state.additionalHolds ?? []).some(({ by }) => by === FIXTURE_HOLDER));
  assert.equal(await t.release(), true);
});

test("draftNoticeText redacts customer name in Jira description while SQL flaggedCustomer still detects obsolete customer notices", async () => {
  const f = massV3();
  const issueId = f.failure.issueId;
  const lotId = "GP-26Q2";
  const before = await f.panelNow();
  const lot = before.lots.find(({ id }) => id === lotId)!;
  const customer = before.report!.results.find((row) => row.lot === lotId)!.customer!;
  assert(before.report!.customers.some((group) => group.customer === customer && group.lots.includes(lotId)));
  const text = draftNoticeText(before.report!, lotId, `/browse/${f.failure.issueKey}`, "mg");
  assert(!text.includes(customer));
  assert.equal(text.split("\n")[2], `Customer: [held in protected Forge SQL: review in Look-back]. Lot: ${lotId}.`);
  assert(!text.includes("\u2014"), "generated notice text carries no em dash");
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => f.jira.issue(id) };
  const draft = await f.containment.draftNotice(SITE, issueId, lotId, before.report!.hash, HOLDER, undefined, before.revision, access);
  const issue = f.issues.get(draft.noticeIssueId!)!;
  assert(!JSON.stringify(issue).includes(customer), "the Jira draft names no customer");
  const state = f.states.get(lot.issueId!)!;
  assert.equal(state.notice?.flaggedCustomer, customer);
  assert(!state.notice!.text.includes(customer));
  // The correction clears the shipment. With no saved run, SQL flaggedCustomer alone detects the obsolete draft.
  await f.lab.saveMeasurements(SITE, before.revision, swap(before, "GP-BAL01-03", "GP-BAL01-20"));
  const corrected = await f.panelNow();
  assert(!corrected.report!.customers.some(({ lots }) => lots.includes(lotId)));
  const obsolete = async () => (await f.containment.snapshot(SITE, issueId, HOLDER, corrected.revision, access))
    .holds.find((hold) => hold.lotId === lotId)?.obsoleteNotice;
  assert.equal(f.runs.get(before.report!.hash), undefined);
  assert.deepEqual(await obsolete(), { issueId: issue.id, issueKey: issue.key, mayWithdraw: true });
  // Without flaggedCustomer, a redacted or legacy line verifies only against the hash-matched saved report.
  const saved = f.states.get(lot.issueId!)!;
  delete saved.notice!.flaggedCustomer;
  assert.equal((await obsolete())?.mayWithdraw, false);
  f.runs.set(before.report!.hash, { report: before.report! });
  // The newly generated placeholder matches the saved report.
  assert.equal((await obsolete())?.mayWithdraw, true);
  const lines = saved.notice!.text.split("\n");
  saved.notice!.text = [...lines.slice(0, 2), `Customer: ${customer}. Lot: ${lotId}.`, ...lines.slice(3)].join("\n");
  assert.equal((await obsolete())?.mayWithdraw, true);
  saved.notice!.text = [...lines.slice(0, 2), `Customer: Fictional Customer A. Lot: ${lotId}.`, ...lines.slice(3)].join("\n");
  assert.equal((await obsolete())?.mayWithdraw, false);
  assert.match((await obsolete())?.withdrawalReason ?? "", /reconcile it manually in Jira/);
  // A draft written with the earlier placeholder still matches and withdraws.
  saved.notice!.text = [
    ...lines.slice(0, 2),
    `Customer: [held in protected Forge SQL \u2014 review in Look-back]. Lot: ${lotId}.`,
    ...lines.slice(3),
  ].join("\n");
  assert.equal((await obsolete())?.mayWithdraw, true);
  await f.containment.withdrawNotice(
    SITE, issueId, lotId, issue.id, corrected.report!.hash, corrected.revision, async () => {}, access,
  );
  assert(issue.fields.labels.includes("asfound-notice-withdrawn"));
});

test("an interrupted notice create resumes with its stored pre-brief text and refuses a body holding the current draft", async () => {
  const f = massV3();
  const issueId = f.failure.issueId;
  const lotId = "GP-26Q2";
  const before = await f.panelNow();
  const lot = before.lots.find(({ id }) => id === lotId)!;
  const access = { verifySnapshot: async () => {}, readIssue: (id: string) => f.jira.issue(id) };
  const draft = () =>
    f.containment.draftNotice(SITE, issueId, lotId, before.report!.hash, HOLDER, undefined, before.revision, access);
  f.faults.create = true;
  await assert.rejects(draft(), /create acknowledgement interrupted/i);
  const state = f.states.get(lot.issueId!)!;
  const current = state.notice!.text;
  // The service passes the failed standard's unit from the lab.
  assert(current.includes("the as-found deviation was 80 mg (U 0.1 mg, k 2)."));
  assert(current.includes("As-found 80 mg, U 0.1 mg, k 2."));
  // A draft stored before the brief and the unit were added.
  const lines = current.split("\n");
  const legacy = [
    ...lines.slice(0, 3),
    ...lines.slice(lines.findIndex((line) => line.startsWith("Policy: "))),
  ]
    .join("\n")
    .replace("As-found 80 mg, U 0.1 mg, k 2.", "As-found 80, U 0.1, k 2.");
  assert(!legacy.includes("Investigation brief") && !legacy.includes("As-found 80 mg"));
  state.notice!.text = legacy;
  const notices = () => [...f.issues.values()].filter((item) => item.properties?.["asfound-notice"]);
  assert.equal(notices().length, 1);
  const issue = notices()[0];
  await assert.rejects(draft(), /differs from the engine draft/);
  issue.fields.description = commentBody(legacy);
  const resumed = await draft();
  assert.equal(resumed.noticeIssueId, issue.id);
  assert.equal(notices().length, 1);
  const stored = f.states.get(lot.issueId!)!.notice!;
  assert.equal(stored.text, legacy);
  assert.equal(stored.ready, true);
  assert.deepEqual(issue.fields.description, commentBody(legacy));
});

test("the gate guards every configured release status and keeps legacy protection receipts", async () => {
  const f = v3Fixture();
  const state: ContainmentRecord = {
    version: 1,
    lotId: "GP-26Q4",
    lotIssueId: f.lot.issueId!,
    workflowProtection: {
      correlated: true,
      scope: canonical(["10000", "10001", "done"]),
      receipt: { coverageId: "c" } as WorkflowProtection,
    },
  };
  f.states.set(f.lot.issueId!, state);
  assert.deepEqual(await f.service.workflowProtection(SITE, f.panel.settings, f.panel.records), { coverageId: "c" });
  assert.equal(await f.release("Shipped"), true, "an unconfigured status is not guarded");
  f.panel.settings.additionalReleaseStatuses = [" Shipped "];
  // The flagged, unheld lot is refused on the additional status like the primary one.
  assert.equal(await f.release("shipped"), false);
  assert.equal(await f.release("Done"), false);
  assert.equal(await f.release("In Review"), true);
  // A receipt observed before the extra status was configured no longer counts.
  assert.equal(await f.service.workflowProtection(SITE, f.panel.settings, f.panel.records), undefined);
  // The revert guard acts on an item moved into the additional status.
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.fields.status = { name: "Shipped" };
  await f.service.revertRelease(SITE, f.lot.issueId!, { id: "c1", from: "41" }, labPath);
  assert.equal(issue.fields.status.name, "Held");
  assert.match(JSON.stringify(f.comments.get(f.lot.issueId!)), /moved back to Held by Containment/);
  // The issueUpdated trigger queues and runs that guard for a direct move into the additional status.
  const issueUpdated = createIssueUpdated({
    appContext: () => ({}),
    releaseIntake: { getSettings: async () => f.panel.settings },
    async prepareStorage() {},
    service: { run: async () => undefined },
    containment: f.service,
    labPath,
    async pause() {},
  });
  issue.fields.status = { name: "Shipped" };
  await issueUpdated(
    {
      issue: { id: f.lot.issueId, fields: { project: { id: f.panel.settings.projectId } } },
      changelog: {
        id: "c2",
        items: [{ field: "status", fieldId: "status", from: "41", fromString: "Held", to: "42", toString: "Shipped" }],
      },
    },
    { cloudId: SITE },
  );
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(JSON.stringify(f.comments.get(f.lot.issueId!)).split("moved back to Held by Containment").length - 1, 2);
});

test("the lot panel acts on each cause with its own evidence binding and release waits for every cause", async () => {
  const f = massV3();
  const second = structuredClone(f.failure);
  if (second.record.kind !== "calibration") throw new Error("fixture");
  second.issueId = "29999";
  second.issueKey = "LAB-9999";
  second.record.data.id = "SECOND-CALIBRATION";
  f.panel.records.push(second);
  f.issues.set(second.issueId, {
    ...structuredClone(f.issues.get(f.failure.issueId)!),
    id: second.issueId,
    key: second.issueKey,
    properties: { asfound: second.record },
  });
  const first = await f.panelNow();
  const other = await f.lab.panelUnderLease(SITE, second.issueId);
  assert(first.report && other.report);
  assert.notEqual(first.report.hash, other.report.hash);
  const resolver = createLabResolver({
    db: f.db,
    readDb: f.db,
    appContext: () => ({}),
    service: f.lab,
    readService: f.lab,
    containment: f.containment,
    user: {
      issue: (id) => f.jira.issue(id),
      async requirePermission() {},
      async evidenceHandoff() { return undefined; },
      async evidenceReceipts() { return []; },
      async evidenceComment() { return undefined; },
    },
  });
  const invoke = (functionKey: string, payload: Record<string, unknown>, accountId: string) =>
    resolver({
      call: { functionKey, payload },
      context: { cloudId: SITE, extension: { issue: { id: f.lot.issueId } } },
    }, { principal: { accountId } }) as Promise<{ ok: boolean; error?: string; value: PanelView }>;
  const lot = async (accountId = HOLDER) => {
    const reply = await invoke("panelSnapshot", {}, accountId);
    assert(reply.ok, reply.error);
    return reply.value.lotContext!;
  };
  const act = async (name: string, source: string, accountId: string) => {
    const view = await lot(accountId);
    const entry = view.sources.find(({ issueId }) => issueId === source)!;
    const reply = await invoke(name, { lotId: view.lotId, calibrationIssueId: source, hash: entry.hash, revision: view.revision }, accountId);
    assert(reply.ok, reply.error);
  };

  const unheld = await lot();
  assert.deepEqual(
    unheld.sources.map(({ issueId, hash, heldSource }) => [issueId, hash, heldSource]),
    [[f.failure.issueId, first.report.hash, false], [second.issueId, other.report.hash, false]],
  );
  await act("holdLot", f.failure.issueId, HOLDER);
  await act("holdLot", second.issueId, JUDGE);
  const state = f.states.get(f.lot.issueId!)!;
  assert.equal(state.hold?.calibrationIssueId, f.failure.issueId);
  assert.equal(state.additionalHolds?.[0]?.calibrationIssueId, second.issueId);
  const reviewer = await lot(SIGNER);
  assert.deepEqual(reviewer.sources.map(({ approval, maySign }) => [approval, maySign]), [["awaiting", true], ["awaiting", true]]);
  const holder = await lot(HOLDER);
  assert.deepEqual(holder.sources.map(({ maySign }) => maySign), [false, true]);

  await act("signRelease", f.failure.issueId, SIGNER);
  const partly = await lot();
  assert.deepEqual(partly.sources.map(({ approval }) => approval), ["current", "awaiting"]);
  assert.equal(partly.releaseBlocked, true);
  assert.equal((await f.release()).result, false, "one approved cause must not release the lot");
  // Binding one cause's approval to another cause's displayed hash is refused.
  const crossed = await invoke("signRelease", {
    lotId: partly.lotId,
    calibrationIssueId: second.issueId,
    hash: first.report.hash,
    revision: partly.revision,
  }, HOLDER);
  assert.equal(crossed.ok, false);
  assert.match(crossed.error ?? "", /^Reload the source Look-back and confirm a current hold before second-person approval\./);
  assert.equal(f.states.get(f.lot.issueId!)?.additionalHolds?.[0]?.signer, undefined);
  await act("signRelease", second.issueId, HOLDER);
  const approved = await lot();
  assert.deepEqual(approved.sources.map(({ approval }) => approval), ["current", "current"]);
  assert.equal(approved.releaseBlocked, false);
  assert.equal((await f.release()).result, true);

  const withoutClear = createLabResolver({
    db: f.db,
    readDb: f.db,
    appContext: () => ({}),
    service: f.lab,
    readService: f.lab,
    containment: Object.assign(Object.create(f.containment), { clearStaleHold: undefined }),
    user: {
      issue: (id) => f.jira.issue(id),
      async requirePermission() {},
      async evidenceHandoff() { return undefined; },
      async evidenceReceipts() { return []; },
      async evidenceComment() { return undefined; },
    },
  });
  assert.deepEqual(await withoutClear({
    call: { functionKey: "clearStaleHold", payload: { calibrationIssueId: second.issueId, revision: approved.revision } },
    context: { cloudId: SITE, extension: { issue: { id: f.lot.issueId } } },
  }, { principal: { accountId: HOLDER } }), { ok: false, error: "Clearing a stale hold is unavailable." });
});

for (const shipping of ["gated", "ungated", "unreached"] as const)
  test(`an additional release status is refused by the workflow validator until approved, and a protection receipt needs every configured status gated (${shipping})`, async () => {
    const f = massV3();
    f.panel.settings.additionalReleaseStatuses = ["Shipped"];
    const start = await f.panelNow();
    const { settings } = start;
    assert.deepEqual(settings.additionalReleaseStatuses, ["Shipped"]);
    assert.equal(await placeFixtureHold({ db: f.db, jira: f.jira }, SITE, start, f.failure.issueId, SAMPLES["mass-v3"].failureId), true);
    const item = f.issues.get(f.lot.issueId!)!;
    Object.assign(item.fields, { issuetype: { id: settings.issueTypeId } });
    const extension = "ari:cloud:ecosystem::extension/fictional-app/fictional-environment/static/asfound-release-gate";
    const gate = { ruleKey: "forge:expression-validator", parameters: { key: extension } };
    const posts: string[] = [];
    const reply = (value: unknown, status = 200) => ({
      ok: status < 400, status, text: async () => (value === undefined ? "" : JSON.stringify(value)),
    });
    let validate: ReturnType<typeof createReleaseValidator> | undefined;
    const transport: JiraTransport = async (path, options) => {
      if (path === "/rest/api/3/status/44") return reply({ name: "Shipped" });
      if (path === "/rest/api/3/status/45") return reply({ name: "In Review" });
      if (path === "/rest/api/3/workflows")
        return reply({
          statuses: [
            { id: "42", statusReference: "release", name: "Done" },
            { id: "44", statusReference: "ship", name: "Shipped" },
          ],
          workflows: [{
            id: "fictional-workflow",
            version: { id: "workflow-version", versionNumber: 1 },
            statuses: [{ statusReference: "release" }, { statusReference: "ship" }],
            transitions: [
              { id: "32", toStatusReference: "release", validators: [gate] },
              ...(shipping === "unreached" ? [] : [{ id: "34", toStatusReference: "ship", validators: shipping === "gated" ? [gate] : [] }]),
            ],
          }],
        });
      if (path === `/rest/api/3/issue/${item.id}/transitions`) {
        if (options.method === "GET")
          return reply({ transitions: item.fields.status.name === "Held" ? [{ id: "34", name: "Ship", to: { id: "44" } }] : [] });
        posts.push(String((JSON.parse(options.body!) as { transition: { id: string } }).transition.id));
        const verdict = await validate!({ context: { cloudId: SITE }, issue: { id: item.id }, transition: { to: { id: "44" } } });
        if (!verdict.result) return reply({ errorMessages: [verdict.errorMessage] }, 400);
        item.fields.status = { id: "44", name: "Shipped" } as typeof item.fields.status;
        return reply(undefined, 204);
      }
      return f.transport(path, options);
    };
    const jira = new Jira(transport);
    validate = createReleaseValidator({ appContext: () => ({}), jira, containment: f.containment });
    const into = (statusId: string) =>
      validate!({ context: { cloudId: SITE }, issue: { id: item.id }, transition: { to: { id: statusId } } });
    // The app's own wiring: both closures build their input from the settings they are passed.
    const runtime = {
      appAri: { appId: "fictional-app" }, environmentAri: { environmentId: "fictional-environment" },
    } as unknown as Parameters<typeof workflowInput>[1];
    const workflow = new WorkflowSetup(transport);
    const result = await f.containment.verifyWorkflowProtection(
      SITE,
      {
        projectId: settings.projectId, issueTypeId: settings.issueTypeId, releaseStatus: "Done",
        generation: legacyResetGeneration(await f.db.listRecords()),
      },
      { verifySnapshot: async () => {}, readIssue: (id) => f.jira.issue(id) },
      (saved) => workflow.inspect(workflowInput(saved, runtime)),
      (saved, issueId, coverage, beforePost) =>
        workflow.observeReleaseRefusal(workflowInput(saved, runtime), issueId, coverage, beforePost),
    );
    const proof = await f.containment.workflowProtection(SITE, settings, start.records);
    assert.equal(item.fields.status.name, "Held");
    if (shipping === "gated") {
      assert.equal(result.verified, true, result.message);
      assert.deepEqual(posts, ["34"]);
      assert.match(result.message, /refused "Ship" \(Jira transition ID 34\).*coverage inspected separately on all 2 configured release transitions/);
      assert.equal(proof?.transitionId, "34");
      const primaryOnly = { ...settings };
      delete primaryOnly.additionalReleaseStatuses;
      assert.equal(await f.containment.workflowProtection(SITE, primaryOnly, start.records), undefined);
    } else {
      assert.equal(result.verified, false);
      assert.deepEqual(posts, []);
      assert.equal(proof, undefined);
      assert.match(result.message, shipping === "unreached" ? /unverified.*"Shipped"/ : /unverified.*missing this installation's enabled release validator/);
    }
    // The ordinary gate: unapproved, the additional status is refused with the approval message.
    assert.deepEqual(await into("44"), {
      result: false,
      errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"],
    });
    assert.deepEqual(await into("45"), { result: true }, "an unconfigured status is not gated");
    await assert.rejects(jira.transition(item.id, "34"), (error) => error instanceof JiraError && error.status === 400);
    assert.equal(item.fields.status.name, "Held");
    await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER);
    assert.deepEqual(await into("44"), { result: true });
    await jira.transition(item.id, "34");
    assert.equal(item.fields.status.name, "Shipped");
  });

test("setting or changing the QA approver group invalidates outstanding approvals until a fresh hold is approved", async () => {
  const f = massV3();
  const start = await f.panelNow();
  assert.equal(await placeFixtureHold({ db: f.db, jira: f.jira }, SITE, start, f.failure.issueId, SAMPLES["mass-v3"].failureId), true);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, start.report!.hash, SIGNER);
  assert.deepEqual(await f.release(), { result: true });
  // Settings are part of the Lab revision, so the group invalidates the earlier approval.
  f.panel.settings.approverGroup = "QA Approvers";
  const grouped = await f.panelNow();
  assert.notEqual(grouped.revision, start.revision);
  assert.deepEqual(await f.release(), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
  }, "an approval given before the group was set no longer releases");
  const view = (await f.containment.snapshot(SITE, f.failure.issueId, "fictional-qa-member")).holds.find(({ lotId }) => lotId === f.lot.id)!;
  assert.deepEqual([view.approved, view.gate], [false, "stale"]);
  await assert.rejects(
    f.containment.sign(SITE, f.failure.issueId, f.lot.id, grouped.report!.hash, "fictional-qa-member"),
    /evidence changed|Repair hold|place a new hold/i,
  );
  // The way out: a fresh hold on the current revision, approved by another person, releases again.
  await f.containment.hold(SITE, f.failure.issueId, f.lot.id, grouped.report!.hash, HOLDER);
  await f.containment.sign(SITE, f.failure.issueId, f.lot.id, grouped.report!.hash, SIGNER);
  assert.deepEqual(await f.release(), { result: true });
  f.panel.settings.approverGroup = "Other QA";
  assert.deepEqual(await f.release(), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
  });
  delete f.panel.settings.approverGroup;
  assert.deepEqual(await f.release(), {
    result: false,
    errorMessage: NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"],
  });
});

test("release gate uses a stored release status id when the status name does not match", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  f.panel.settings.releaseStatus = "Erledigt";
  f.panel.settings.releaseStatusIds = ["42"];
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Done", undefined, "42"),
    false,
    "the stored status id alone marks the target as a release",
  );
});

test("release gate still refuses when only the release status name matches", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  f.panel.settings.releaseStatus = "Done";
  f.panel.settings.releaseStatusIds = ["other-status-id"];
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Done", undefined, "99"),
    false,
  );
});

test("release gate allows a transition when neither the stored id nor the name matches", async () => {
  const f = v3Fixture();
  f.panel.settings.releaseStatus = "Done";
  f.panel.settings.releaseStatusIds = ["42"];
  const leases = f.leaseRequests;
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "In Progress", undefined, "99"),
    true,
  );
  assert.equal(f.leaseRequests, leases, "an unguarded transition takes no lease");
});

test("a missing stored release status id list falls back to the name match only", async () => {
  const f = v3Fixture();
  assert.equal(await f.place(), true);
  f.panel.settings.releaseStatus = "Done";
  delete f.panel.settings.releaseStatusIds;
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Done", undefined, "42"),
    false,
    "the name match still refuses without a stored id list",
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Erledigt", undefined, "42"),
    true,
    "a missing id list never treats an id alone as a release",
  );
});

test("the revert guard and the lot snapshot use the stored release status id rule", async () => {
  const guard = fixture();
  const issue = await releasedUnapproved(guard);
  guard.panel.settings.releaseStatus = "Erledigt";
  guard.panel.settings.releaseStatusIds = ["41"];
  issue.fields.status = { id: "41", name: "Done" };
  guard.back.push({ id: "51", name: "Reopen", to: { id: "40", name: "Held" } });
  await guard.service.revertRelease(SITE, issue.id, { id: "9030", from: "40" }, labPath);
  assert.equal(issue.fields.status.name, "Held");

  const snapshot = massV3();
  snapshot.panel.settings.releaseStatus = "Erledigt";
  const start = await snapshot.panelNow();
  await snapshot.containment.hold(SITE, snapshot.failure.issueId, snapshot.lot.id, start.report!.hash, HOLDER);
  await snapshot.containment.sign(SITE, snapshot.failure.issueId, snapshot.lot.id, start.report!.hash, SIGNER);
  snapshot.panel.settings.releaseStatusIds = ["done-42"];
  const lotIssue = snapshot.issues.get(snapshot.lot.issueId!)!;
  lotIssue.fields.status = { id: "done-42", name: "Fertig" };
  const lotHold = async () =>
    (await snapshot.containment.snapshot(SITE, snapshot.failure.issueId, HOLDER)).holds.find(
      ({ lotId }) => lotId === snapshot.lot.id,
    )!;
  const released = await lotHold();
  assert.equal(released.gate, "approved");
  assert.equal(released.released, true);
  delete snapshot.panel.settings.releaseStatusIds;
  const fallback = await lotHold();
  assert.equal(fallback.gate, "approved");
  assert.equal(fallback.released, false, "a missing id list falls back to the name match");
  lotIssue.fields.status = { name: "Erledigt" };
  assert.equal((await lotHold()).released, true, "the name match still reports release");
});

test("revert guard leaves the lot in place when its previous status is a release status id only", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.panel.settings.releaseStatus = "Erledigt";
  f.panel.settings.releaseStatusIds = ["42", "41"];
  issue.fields.status = { id: "42", name: "Fertig" };
  const before = f.calls.length;
  await f.service.revertRelease(SITE, issue.id, { id: "9031", from: "41" }, labPath);
  assert.deepEqual(issue.fields.status, { id: "42", name: "Fertig" });
  assert.equal(
    f.calls.slice(before).filter(
      (call) => call.method === "POST" && call.path.endsWith("/transitions"),
    ).length,
    0,
    "a previous status that is a release status by id is not moved back to",
  );
  assert(issue.fields.labels.includes(UNAPPROVED_LABEL));
  const posted = guardComments(f, issue.id);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /left in place: its previous status is also a release status/);
});

test("revert guard reads a numeric Jira status id as a string against stored release status ids", async () => {
  const f = fixture();
  const issue = await releasedUnapproved(f);
  f.panel.settings.releaseStatus = "Erledigt";
  f.panel.settings.releaseStatusIds = ["42"];
  issue.fields.status = { id: 42 as unknown as string, name: "Done" };
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const read = await f.jira.issue(issue.id);
  assert.deepEqual(read.fields.status, { id: "42", name: "Done" });
  const before = f.calls.length;
  await f.service.revertRelease(SITE, issue.id, { id: "9032", from: "41" }, labPath);
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(
    f.calls.slice(before).filter(
      (call) => call.method === "POST" && call.path.endsWith("/transitions"),
    ).length,
    1,
  );
  const posted = guardComments(f, issue.id);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /moved back to Held/);
});

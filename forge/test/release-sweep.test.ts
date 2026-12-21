import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { reportForCalibration } from "../src/core.ts";
import {
  Database,
  StoragePendingError,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import {
  ContainmentService,
  HELD_LABEL,
  UNAPPROVED_LABEL,
  type ContainmentRecord,
} from "../src/containment.ts";
import {
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { SAMPLES, type Sample } from "../../shared/sample-lab.ts";
import {
  createIssueUpdated,
  createReconcile,
} from "../src/index.ts";
import {
  RELEASE_SWEEP_LIMIT,
} from "../src/release-sweep.ts";
import {
  sampleRecords,
  type PanelSnapshot,
} from "../src/service.ts";

const SITE = "fictional-site";
const HOLDER = "fictional-holding-person";
const SIGNER = "fictional-second-person";
const labPath = (key: string) => `/jira/software/projects/${key}/apps/a/e`;

interface HistoryItem {
  field: "status";
  fieldId: "status";
  from: string;
  fromString: string;
  to: string;
  toString: string;
}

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
      releaseStatus: "Done",
      releaseStatusIds: ["42"],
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
          status: { id: "40", name: "To Do" },
          labels: [SAMPLE_LABEL],
          issuelinks: [],
        },
        properties: { asfound: entry.record },
      },
    ]),
  );
  // Evidence revision time marks: the release sweep compares the Jira
  // transition time into a release status with the time the current evidence
  // revision existed. History times run 60 s ahead of the test clock so a
  // validator pass recorded with the real clock precedes the transition.
  const REVISION_KEY = "asfound-evidence-revision";
  let historyMs = Date.now() + 60_000;
  const histories = new Map<
    string,
    { created: string; items: HistoryItem[] }[]
  >();
  const recordHistory = (
    issue: JiraIssue,
    fromId: string,
    fromName: string,
    toId: string,
    toName: string,
  ) => {
    const entries = histories.get(issue.id) ?? [];
    entries.push({
      created: new Date(historyMs).toISOString(),
      items: [
        {
          field: "status",
          fieldId: "status",
          from: fromId,
          fromString: fromName,
          to: toId,
          toString: toName,
        },
      ],
    });
    historyMs += 1000;
    histories.set(issue.id, entries);
  };
  const states = new Map<string, ContainmentRecord>();
  states.set(REVISION_KEY, {
    version: 1,
    lotId: "evidence-revision",
    lotIssueId: REVISION_KEY,
    evidenceRevision: {
      revision: panel.revision,
      at: new Date().toISOString(),
    },
  } as never);
  const leases = new Map<string, string>();
  const guards = new Map<
    string,
    { issueId: string; changeId: string; from: string }
  >();
  const cursorStore = new Map<string, string>();
  let cursorWrites = 0;
  const db = {
    async ensureSchema() {},
    async getSettings() {
      return panel.settings;
    },
    async getSampleOperation() {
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
    async listReleaseSweepIds(_site: string, after: string, limit: number) {
      return [...states.keys()]
        .filter(
          (key) =>
            states.has(key) &&
            /^\d+$/.test(key) &&
            key > after &&
            key < ":",
        )
        .sort()
        .slice(0, limit);
    },
    async getReleaseSweepCursor(site: string) {
      return cursorStore.get(site) ?? "";
    },
    async putReleaseSweepCursor(site: string, cursor: string) {
      cursorWrites++;
      cursorStore.set(site, cursor);
    },
    reset() {
      states.clear();
      guards.clear();
      leases.clear();
      cursorStore.clear();
      histories.clear();
      comments.clear();
      calls.length = 0;
      back.length = 0;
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
    unready: false,
    hideHistoryTimes: false,
    failIssueRead: new Set<string>(),
  };
  const back: { id: string; name: string; to: { id: string; name: string } }[] =
    [];
  const transport: JiraTransport = async (path, options) => {
    const parsed = new URL(path, "https://fictional.invalid");
    const pathname = parsed.pathname;
    const body: unknown = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ path, method: options.method, body });
    const response = (value: unknown, status = 200) => ({
      status,
      ok: status < 400,
      text: async () => (value === undefined ? "" : JSON.stringify(value)),
    });
    if (pathname === "/rest/api/3/myself")
      return response({ accountType: "app", accountId: "self-app" });
    if (pathname.startsWith("/rest/api/3/status/")) {
      const id = pathname.slice("/rest/api/3/status/".length);
      return response({ id, name: id === "42" ? "Done" : id === "41" ? "Held" : "To Do" });
    }
    if (pathname === "/rest/api/3/search/jql") {
      const label = /labels = "([^"]+)"/.exec(
        String((body as { jql: string }).jql),
      )?.[1];
      return response({
        issues: [...issues.values()].filter((issue) =>
          issue.fields.labels.includes(label!),
        ),
      });
    }
    const propertyMatch = /^\/rest\/api\/3\/issue\/(\d+)\/properties\/([^/]+)$/.exec(
      pathname,
    );
    if (propertyMatch) {
      const issue = issues.get(propertyMatch[1])!;
      const name = decodeURIComponent(propertyMatch[2]);
      if (options.method === "PUT") {
        issue.properties = { ...issue.properties, [name]: body };
        return response(undefined, 204);
      }
      if (options.method === "GET")
        return response({ key: name, value: issue.properties?.[name as keyof typeof issue.properties] });
    }
    const issueMatch = /^\/rest\/api\/3\/issue\/(\d+)$/.exec(pathname);
    if (issueMatch) {
      const issue = issues.get(issueMatch[1]);
      if (!issue) return response({ errorMessages: ["Not found"] }, 404);
      if (options.method === "GET") {
        if (faults.failIssueRead.has(issue.id)) {
          throw new Error("Simulated Jira read failure");
        }
        return response({
          id: issue.id,
          key: issue.key,
          fields: issue.fields,
          properties: issue.properties,
          changelog: {
            histories: faults.hideHistoryTimes
              ? (histories.get(issue.id) ?? []).map(({ created: _created, ...entry }) => entry)
              : histories.get(issue.id) ?? [],
          },
        });
      }
      if (options.method === "PUT") {
        const { update } = body as {
          update: { labels?: { add?: string; remove?: string }[] };
        };
        for (const change of update.labels ?? [])
          if (change.add !== undefined) issue.fields.labels.push(change.add);
          else
            issue.fields.labels = issue.fields.labels.filter(
              (label) => label !== change.remove,
            );
        return response(undefined, 204);
      }
    }
    const transitionsMatch = /^\/rest\/api\/3\/issue\/(\d+)\/transitions$/.exec(
      pathname,
    );
    if (transitionsMatch) {
      const issue = issues.get(transitionsMatch[1])!;
      if (options.method === "GET") {
        const available =
          issue.fields.status.name === "Done"
            ? back
            : issue.fields.status.name === "Held"
              ? []
              : [
                  {
                    id: "31",
                    name: "Hold",
                    to: { id: "41", name: "Held" },
                  },
                ];
        return response({ transitions: available });
      }
      const chosen = (
        issue.fields.status.name === "Done"
          ? back
          : issue.fields.status.name === "Held"
            ? []
            : [{ id: "31", name: "Hold", to: { id: "41", name: "Held" } }]
      ).find(
        (entry) =>
          entry.id === (body as { transition: { id: string } }).transition.id,
      );
      assert(chosen, "Unavailable mock transition");
      const previous = issue.fields.status;
      issue.fields.status = { id: chosen.to.id, name: chosen.to.name };
      recordHistory(
        issue,
        previous.id ?? "",
        previous.name,
        chosen.to.id,
        chosen.to.name,
      );
      return response(undefined, 204);
    }
    const commentMatch = /^\/rest\/api\/3\/issue\/(\d+)\/comment$/.exec(
      pathname,
    );
    if (commentMatch) {
      const issue = issues.get(commentMatch[1])!;
      const entries = comments.get(issue.id) ?? [];
      if (options.method === "GET")
        return response({ comments: entries, total: entries.length });
      const value = {
        id: String(entries.length + 1),
        body: (body as { body: unknown }).body,
        author: { accountType: "app", accountId: "self-app" },
      };
      comments.set(issue.id, [...entries, value]);
      return response(value, 201);
    }
    throw new Error(`Unexpected mock request ${options.method} ${path}`);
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
  const reconcile = createReconcile((() => {
    const dependencies = {
      appContext: () => ({}) as never,
      db,
      prepareStorage: async () => {},
      containment: service,
      jira,
      service: { reconcile: async () => {} },
      labPath,
    };
    return dependencies as never;
  })());
  const issueUpdated = createIssueUpdated({
    appContext: () => ({}) as never,
    releaseIntake: { getSettings: async () => panel.settings },
    prepareStorage: async () => {},
    service: { run: async () => undefined },
    containment: service,
    labPath,
    pause: async () => {},
  });
  return {
    service,
    jira,
    db,
    panel,
    report,
    lot,
    failure,
    issues,
    histories,
    states,
    guards,
    leases,
    calls,
    comments,
    back,
    faults,
    reconcile,
    issueUpdated,
    cursor: () => cursorStore.get(SITE),
    cursorWrites: () => cursorWrites,
    recordHistory,
    historyClock: () => historyMs,
    revisionMark: () =>
      (
        states.get(REVISION_KEY) as
          | { evidenceRevision?: { revision: string; at: string } }
          | undefined
      )?.evidenceRevision,
    async setRevision(revision: string, atMs: number) {
      panel.revision = revision;
      states.set(REVISION_KEY, {
        version: 1,
        lotId: "evidence-revision",
        lotIssueId: REVISION_KEY,
        evidenceRevision: {
          revision,
          at: new Date(atMs).toISOString(),
        },
      } as never);
    },
    clearRevisionMark() {
      states.delete(REVISION_KEY);
    },
    async recordCorrection(recordedAtMs: number, revision = panel.revision) {
      const key = `asfound-correction:${failure.issueId}`;
      const existing = states.get(key) as
        | (ContainmentRecord & { corrections?: unknown[] })
        | undefined;
      const counts = {
        "still conforms": 0,
        "not made worse": 0,
        "not accepted at release": 0,
        indeterminate: 0,
        "now fails": 0,
      };
      const side = { hash: report.hash, revision, counts, needingReview: 0, customers: [], held: [], lots: [] };
      states.set(key, {
        ...(existing ?? { version: 1, lotId: "correction", lotIssueId: key }),
        corrections: [
          ...(existing?.corrections ?? []),
          {
            id: `correction-${recordedAtMs}`,
            recordedAt: new Date(recordedAtMs).toISOString(),
            calibrationId: failure.record.data.id,
            calibrationIssueId: failure.issueId,
            policy: "step",
            changes: [],
            before: { ...side, revision: "a".repeat(64) },
            after: side,
            staleApprovals: [],
          },
        ],
      } as never);
    },
    commitStatus(issueId: string, id: string, name: string) {
      const issue = issues.get(issueId)!;
      const previous = issue.fields.status;
      issue.fields.status = { id, name };
      recordHistory(issue, previous.id ?? "", previous.name, id, name);
    },
    guardComments(issueId: string) {
      return (comments.get(issueId) ?? [])
        .map((entry) => {
          const doc = entry.body as {
            content?: { content?: { text?: string }[] }[];
          };
          return (doc?.content ?? [])
            .map((paragraph) =>
              (paragraph.content ?? [])
                .map((node) => node.text ?? "")
                .join(""),
            )
            .join("\n");
        })
        .filter((text) => text.includes("Release needs second-person approval"));
    },
  };
}

const eventFor = (issue: JiraIssue) => ({
  issue: { id: issue.id, fields: { project: { id: issue.fields.project.id } } },
  changelog: {
    id: "777",
    items: [
      {
        field: "status",
        fieldId: "status",
        from: "41",
        to: "42",
        toString: "Done",
      },
    ],
  },
});

async function heldInDone(
  f: ReturnType<typeof fixture>,
  options: { approve?: boolean; back?: boolean; stale?: boolean } = {},
) {
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  if (options.approve)
    await f.service.sign(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      SIGNER,
    );
  if (options.stale)
    await f.setRevision("b".repeat(64), f.historyClock() - 1000);
  const issue = f.issues.get(f.lot.issueId!)!;
  if (options.back !== false)
    f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  return issue;
}

function verifiedReleaseOf(
  f: ReturnType<typeof fixture>,
  issueId: string,
): { hash: string; revision: string; at: string } | undefined {
  return (
    f.states.get(issueId) as
      | { verifiedRelease?: { hash: string; revision: string; at: string } }
      | undefined
  )?.verifiedRelease;
}

function flaggedLotSeed(f: ReturnType<typeof fixture>) {
  const result = f.report.results.find(
    (row) => row.overall === "now fails" || row.overall === "indeterminate",
  );
  assert.ok(result, "the fixture report flags at least one reading");
  const entry = f.panel.records.find(
    ({ record }) => record.kind === "lot" && record.data.id === result.lot,
  );
  assert.ok(entry?.issueId, "the flagged lot is a mapped lot");
  return { lotId: result.lot, issueId: entry.issueId };
}

function writesSince(f: ReturnType<typeof fixture>, from: number) {
  return f.calls.slice(from).filter((call) => call.method !== "GET");
}

function transitionPosts(
  f: ReturnType<typeof fixture>,
  issueId: string,
  from = 0,
) {
  return f.calls
    .slice(from)
    .filter(
      (call) =>
        call.method === "POST" &&
        call.path.includes(`/issue/${issueId}/transitions`),
    );
}

test("a correction committed after the validator's final read, the lot reaching Done and a lost event are recovered by the next scheduled run", async () => {
  const f = fixture();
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
  const issue = f.issues.get(f.lot.issueId!)!;
  const readOwner = f.db.releaseLeaseAndCheckOwner.bind(f.db);
  f.db.releaseLeaseAndCheckOwner = async (site, name, owner) => {
    const owns = await readOwner(site, name, owner);
    // The correction commits just after the validator's final SQL read and
    // records when its new evidence revision was written.
    f.panel.revision = "b".repeat(64);
    await f.recordCorrection(Date.now(), "b".repeat(64));
    return owns;
  };
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  f.db.releaseLeaseAndCheckOwner = readOwner;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  assert.equal(issue.fields.status.name, "Done");
  const callsBefore = f.calls.length;

  // No issue-updated event is delivered. The scheduled run sweeps the tracked
  // lot and applies the same guard recovery as the event path.
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(
    f.calls
      .slice(callsBefore)
      .filter(
        (call) =>
          call.method === "POST" &&
          call.path.includes(`/issue/${issue.id}/transitions`),
      ).length,
    1,
  );
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.match(f.guardComments(issue.id)[0], /moved back to Held/);
});

test("a legitimate release that passes the validator records verifiedRelease on the containment state", async () => {
  const f = fixture();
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
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id);
  assert.ok(verified, "the validator recorded the verified release");
  assert.equal(verified.hash, f.report.hash);
  assert.equal(verified.revision, "a".repeat(64));
  assert.ok(
    Date.parse(verified.at) <= Date.now() &&
      Date.parse(verified.at) > Date.now() - 60_000,
    "the verified release carries its recorded time",
  );
});

test("a legitimately released lot corrected after release is left in its release status with zero Jira writes", async () => {
  const f = fixture();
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
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  // Hours later a correction produces a newer evidence revision.
  await f.setRevision("b".repeat(64), f.historyClock() + 3_600_000);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(f.guardComments(issue.id).length, 0);
  assert.equal(f.guards.size, 0);
  // A second run is equally untouched.
  const afterFirst = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, afterFirst), []);
  assert.equal(f.guardComments(issue.id).length, 0);
});

test("a pre-upgrade released lot with no verifiedRelease is untouched unless the changelog proves a race", async () => {
  // A release before this version shipped: no verifiedRelease record. The
  // newer evidence revision was written after the transition, so untouched.
  const untouched = fixture();
  const issue = await heldInDone(untouched, { approve: true });
  assert.equal(verifiedReleaseOf(untouched, issue.id), undefined);
  await untouched.setRevision("b".repeat(64), untouched.historyClock() + 3_600_000);
  const before = untouched.calls.length;
  await untouched.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(untouched, before), []);
  assert.equal(untouched.guardComments(issue.id).length, 0);

  // No record and no evidence revision time: the changelog cannot prove a
  // race, so the lot is left in place.
  const unknown = fixture();
  const unknownIssue = await heldInDone(unknown, { approve: true });
  unknown.clearRevisionMark();
  unknown.panel.revision = "b".repeat(64);
  const unknownBefore = unknown.calls.length;
  await unknown.reconcile({}, { cloudId: SITE });
  assert.equal(unknownIssue.fields.status.name, "Done");
  assert.deepEqual(writesSince(unknown, unknownBefore), []);

  // The changelog proves a race: the current evidence revision was recorded
  // before the entry, here from the stored correction record alone.
  const raced = fixture();
  await raced.service.hold(
    SITE,
    raced.failure.issueId,
    raced.lot.id,
    raced.report.hash,
    HOLDER,
  );
  await raced.service.sign(
    SITE,
    raced.failure.issueId,
    raced.lot.id,
    raced.report.hash,
    SIGNER,
  );
  await raced.setRevision("b".repeat(64), raced.historyClock() - 2000);
  raced.clearRevisionMark();
  await raced.recordCorrection(raced.historyClock() - 1000, "b".repeat(64));
  const racedIssue = raced.issues.get(raced.lot.issueId!)!;
  raced.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  raced.commitStatus(racedIssue.id, "42", "Done");
  await raced.reconcile({}, { cloudId: SITE });
  assert.equal(racedIssue.fields.status.name, "Held");
  assert.equal(raced.guardComments(racedIssue.id).length, 1);
});

test("a release that bypassed the validator is recovered", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { back: true });
  assert.equal(verifiedReleaseOf(f, issue.id), undefined);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(transitionPosts(f, issue.id, before).length, 1);
  assert.equal(f.guardComments(issue.id).length, 1);
});

test("an entry time that cannot be established fails closed to the same guard recovery as the event path", async () => {
  const f = fixture();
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
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  await f.setRevision("b".repeat(64), f.historyClock() + 3_600_000);
  f.faults.hideHistoryTimes = true;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.equal(f.guards.size, 0);
});

test("a tracked lot flagged without a hold row is swept and recovered through the guard", async () => {
  const f = fixture();
  const { lotId, issueId } = flaggedLotSeed(f);
  const issue: JiraIssue = {
    id: issueId,
    key: `LAB-${issueId}`,
    fields: {
      project: { id: "10000" },
      status: { id: "42", name: "Done" },
      labels: [SAMPLE_LABEL],
      issuelinks: [],
    },
    properties: {},
  };
  f.issues.set(issueId, issue);
  f.recordHistory(issue, "41", "Held", "42", "Done");
  f.states.set(issueId, {
    version: 1,
    lotId,
    lotIssueId: issueId,
  });
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(transitionPosts(f, issueId, before).length, 1);
  assert.equal(f.guardComments(issueId).length, 1);
});

test("the sweep applies the same guard recovery wording as the event path", async () => {
  const swept = fixture();
  const sweptIssue = await heldInDone(swept, { approve: true, stale: true });
  await swept.reconcile({}, { cloudId: SITE });

  const evented = fixture();
  const eventIssue = await heldInDone(evented, { approve: true });
  evented.panel.revision = "b".repeat(64);
  await evented.issueUpdated(eventFor(eventIssue), { cloudId: SITE });

  assert.equal(sweptIssue.fields.status.name, "Held");
  assert.equal(eventIssue.fields.status.name, "Held");
  assert.equal(swept.guardComments(sweptIssue.id).length, 1);
  assert.equal(evented.guardComments(eventIssue.id).length, 1);
  assert.equal(
    evented.guardComments(eventIssue.id)[0].replace(" Jira change 777.", ""),
    swept.guardComments(sweptIssue.id)[0],
  );
});

test("a lot in Done whose approval covers current evidence is left untouched with zero Jira writes", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { approve: true });
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(f.guardComments(issue.id).length, 0);
  assert.equal(f.guards.size, 0);
});

test("idempotence: two consecutive scheduled runs recover a stale approval once", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { approve: true, stale: true });
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(transitionPosts(f, issue.id, before).length, 1);
  assert.equal(f.guardComments(issue.id).length, 1);
  const afterFirst = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.deepEqual(writesSince(f, afterFirst), []);
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.equal(f.guards.size, 0);
});

test("idempotence: a labeled lot without a move back is labeled and commented once across two runs", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { back: false });
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(
    issue.fields.labels.filter((label) => label === UNAPPROVED_LABEL).length,
    1,
  );
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.match(f.guardComments(issue.id)[0], /could not be moved back/);
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  const afterFirst = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.deepEqual(writesSince(f, afterFirst), []);
  assert.equal(
    issue.fields.labels.filter((label) => label === UNAPPROVED_LABEL).length,
    1,
  );
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.equal(f.guards.size, 0);
});

test("a lease held by a user action leaves a pending guard that the next scheduled run settles once", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { back: true });
  assert.equal(await f.db.acquireLease(SITE, "sample", "user-action"), true);
  const before = f.calls.length;
  await assert.rejects(
    f.reconcile({}, { cloudId: SITE }),
    /another operation|running/,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(f.guards.size, 1);
  assert.deepEqual(writesSince(f, before), []);
  await f.db.releaseLease(SITE, "sample", "user-action");
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(transitionPosts(f, issue.id, before).length, 1);
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.equal(f.guards.size, 0);
});

test("a concurrent issue-updated event and sweep recover the lot once", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { approve: true, stale: true });
  const before = f.calls.length;
  await Promise.allSettled([
    f.reconcile({}, { cloudId: SITE }),
    f.issueUpdated(eventFor(issue), { cloudId: SITE }),
  ]);
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(transitionPosts(f, issue.id, before).length, 1);
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.equal(f.guards.size, 0);
});

test("a Jira read failure fails closed and takes no Jira write, as the event path does", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { back: true });
  f.faults.failIssueRead.add(issue.id);
  const before = f.calls.length;
  await assert.rejects(
    f.reconcile({}, { cloudId: SITE }),
    /Simulated Jira read failure/,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(f.guardComments(issue.id).length, 0);

  const evented = fixture();
  const eventIssue = await heldInDone(evented, { back: true });
  evented.faults.failIssueRead.add(eventIssue.id);
  const eventBefore = evented.calls.length;
  await assert.rejects(
    evented.issueUpdated(eventFor(eventIssue), { cloudId: SITE }),
    /Simulated Jira read failure/,
  );
  assert.equal(eventIssue.fields.status.name, "Done");
  assert.deepEqual(writesSince(evented, eventBefore), []);
});

test("unverifiable evidence labels and comments exactly as the event path does", async () => {
  const f = fixture();
  const issue = await heldInDone(f, { approve: true, back: true });
  f.faults.unready = true;
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert(issue.fields.labels.includes(UNAPPROVED_LABEL));
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(f.guardComments(issue.id).length, 1);
  assert.match(f.guardComments(issue.id)[0], /could not verify/);

  const evented = fixture();
  const eventIssue = await heldInDone(evented, {
    approve: true,
    back: true,
  });
  evented.faults.unready = true;
  await evented.issueUpdated(eventFor(eventIssue), { cloudId: SITE });
  assert.equal(eventIssue.fields.status.name, "Done");
  assert(eventIssue.fields.labels.includes(UNAPPROVED_LABEL));
  assert.equal(evented.guardComments(eventIssue.id).length, 1);
  assert.equal(
    evented.guardComments(eventIssue.id)[0].replace(" Jira change 777.", ""),
    f.guardComments(issue.id)[0],
  );
});

test("a stale approval, an unsigned hold, a repaired hold and another-source hold all recover through the guard", async () => {
  for (const reason of ["stale", "unsigned", "repaired", "other-source"] as const) {
    const f = fixture();
    await f.service.hold(
      SITE,
      f.failure.issueId,
      f.lot.id,
      f.report.hash,
      HOLDER,
    );
    if (reason !== "unsigned")
      await f.service.sign(
        SITE,
        f.failure.issueId,
        f.lot.id,
        f.report.hash,
        SIGNER,
      );
    const issue = f.issues.get(f.lot.issueId!)!;
    const state = f.states.get(issue.id)!;
    if (reason === "stale")
      await f.setRevision("b".repeat(64), f.historyClock() - 1000);
    if (reason === "repaired") state.hold!.ready = false;
    if (reason === "other-source")
      state.additionalHolds = [
        { ...state.hold!, calibrationIssueId: "29999", generation: "other" },
      ];
    f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
    f.commitStatus(issue.id, "42", "Done");
    const before = f.calls.length;
    await f.reconcile({}, { cloudId: SITE });
    assert.equal(issue.fields.status.name, "Held", reason);
    assert.equal(transitionPosts(f, issue.id, before).length, 1, reason);
    assert.equal(f.guardComments(issue.id).length, 1, reason);
    assert.equal(f.guards.size, 0, reason);
  }
});

test(`at most ${RELEASE_SWEEP_LIMIT} tracked lots are examined per run with a cursor for the next run`, async () => {
  const f = fixture();
  const ids = Array.from(
    { length: RELEASE_SWEEP_LIMIT + 3 },
    (_, index) => String(30001 + index),
  );
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  for (const id of ids) {
    const issue: JiraIssue = {
      id,
      key: `LAB-${id}`,
      fields: {
        project: { id: "10000" },
        status: { id: "42", name: "Done" },
        labels: [HELD_LABEL],
        issuelinks: [],
      },
      properties: {},
    };
    f.issues.set(id, issue);
    f.recordHistory(issue, "41", "Held", "42", "Done");
    f.states.set(id, {
      version: 1,
      lotId: `LOT-${id}`,
      lotIssueId: id,
      hold: {
        calibrationIssueId: "99999",
        hash: "h",
        revision: "r",
        generation: `g-${id}`,
        by: HOLDER,
        ready: true,
      },
    });
  }
  const firstBefore = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  const firstRecovered = ids.filter(
    (id) => transitionPosts(f, id, firstBefore).length === 1,
  );
  assert.deepEqual(firstRecovered, ids.slice(0, RELEASE_SWEEP_LIMIT));
  assert.equal(f.cursor(), ids[RELEASE_SWEEP_LIMIT - 1]);
  const firstRead = new Set(
    f.calls
      .slice(firstBefore)
      .filter(
        (call) =>
          call.method === "GET" &&
          /^\/rest\/api\/3\/issue\/\d+(\?|$)/.test(call.path),
      )
      .map((call) => /\/issue\/(\d+)/.exec(call.path)![1]),
  );
  assert.deepEqual([...firstRead].sort(), ids.slice(0, RELEASE_SWEEP_LIMIT));

  const secondBefore = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  const secondRecovered = ids.filter(
    (id) => transitionPosts(f, id, secondBefore).length === 1,
  );
  assert.deepEqual(secondRecovered, ids.slice(RELEASE_SWEEP_LIMIT));
  assert.equal(f.cursor(), "");
  const secondRead = new Set(
    f.calls
      .slice(secondBefore)
      .filter(
        (call) =>
          call.method === "GET" &&
          /^\/rest\/api\/3\/issue\/\d+(\?|$)/.test(call.path),
      )
      .map((call) => /\/issue\/(\d+)/.exec(call.path)![1]),
  );
  assert.deepEqual([...secondRead].sort(), ids.slice(RELEASE_SWEEP_LIMIT));
});

test("non-release statuses, untracked issues and lots of other sources are skipped", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const heldIssue = f.issues.get(f.lot.issueId!)!;
  assert.equal(heldIssue.fields.status.name, "Held");

  const untrackedId = "39999";
  f.issues.set(untrackedId, {
    id: untrackedId,
    key: "LAB-39999",
    fields: {
      project: { id: "10000" },
      status: { id: "42", name: "Done" },
      labels: [SAMPLE_LABEL],
      issuelinks: [],
    },
    properties: {},
  });

  const otherProjectId = "39998";
  const otherProject = {
    id: otherProjectId,
    key: "OTHER-1",
    fields: {
      project: { id: "20000" },
      status: { id: "42", name: "Done" },
      labels: [HELD_LABEL],
      issuelinks: [],
    },
    properties: {},
  };
  f.issues.set(otherProjectId, otherProject);
  f.recordHistory(otherProject, "41", "Held", "42", "Done");
  f.states.set(otherProjectId, {
    version: 1,
    lotId: "OTHER-LOT",
    lotIssueId: otherProjectId,
    hold: {
      calibrationIssueId: "99999",
      hash: "h",
      revision: "r",
      generation: "other",
      by: HOLDER,
      ready: true,
    },
  });

  const trackedId = "39997";
  const tracked = {
    id: trackedId,
    key: "LAB-39997",
    fields: {
      project: { id: "10000" },
      status: { id: "42", name: "Done" },
      labels: [HELD_LABEL],
      issuelinks: [],
    },
    properties: {},
  };
  f.issues.set(trackedId, tracked);
  f.recordHistory(tracked, "41", "Held", "42", "Done");
  f.states.set(trackedId, {
    version: 1,
    lotId: "TRACKED-LOT",
    lotIssueId: trackedId,
    hold: {
      calibrationIssueId: "99999",
      hash: "h",
      revision: "r",
      generation: "tracked",
      by: HOLDER,
      ready: true,
    },
  });
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });

  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(heldIssue.fields.status.name, "Held");
  assert.equal(f.issues.get(untrackedId)!.fields.status.name, "Done");
  assert.equal(f.issues.get(otherProjectId)!.fields.status.name, "Done");
  assert.equal(f.issues.get(trackedId)!.fields.status.name, "Held");
  assert.equal(transitionPosts(f, heldIssue.id, before).length, 0);
  assert.equal(transitionPosts(f, untrackedId, before).length, 0);
  assert.equal(transitionPosts(f, otherProjectId, before).length, 0);
  assert.equal(transitionPosts(f, trackedId, before).length, 1);
  assert.equal(f.guardComments(untrackedId).length, 0);
  assert.equal(f.guardComments(otherProjectId).length, 0);
});

class SweepMemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();

  constructor() {
    this.db.function("UNIX_TIMESTAMP", () => 1_800_000_000);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number> {
    for (const migration of migrations) {
      if (this.migrations.has(migration.name)) continue;
      if (!proceed()) break;
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(
        migration.statement,
      );
      if (
        !column ||
        !this.db
          .prepare(`PRAGMA table_info(${column[1]})`)
          .all()
          .some((row) => row.name === column[2])
      )
        this.db.exec(
          migration.statement
            .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
            .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"),
        );
      this.migrations.add(migration.name);
    }
    return migrations.filter((migration) => !this.migrations.has(migration.name))
      .length;
  }

  async execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }> {
    if (statement === "SELECT name FROM __migrations")
      return {
        rows: [...this.migrations].map((name) => ({ name })),
      };
    if (/\bLIMIT \?/i.test(statement))
      throw new Error("Forge SQL rejects a bound LIMIT parameter");
    const table =
      /(?:FROM|INTO) (asfound_schema|asfound_release_guards)\b/.exec(
        statement,
      )?.[1];
    if (
      table &&
      !this.db
        .prepare("SELECT name FROM sqlite_master WHERE name = ?")
        .get(table)
    )
      throw new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Table does not exist",
          context: {
            debug: {
              code: "ER_NO_SUCH_TABLE",
              errno: 1146,
              sqlState: "42S02",
            },
          },
        },
      );
    const translated = statement
      .replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO")
      .replace("ON DUPLICATE KEY UPDATE", "ON CONFLICT DO UPDATE SET")
      .replace(/VALUES\((\w+)\)/g, "excluded.$1");
    const handle = this.db.prepare(translated);
    if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(translated)) {
      handle.run(...parameters);
      return { rows: [] };
    }
    return { rows: handle.all(...parameters) };
  }
}

test("the sweep store lists numeric containment rows after the cursor and stores its cursor in containment", async () => {
  const adapter = new SweepMemorySql();
  const database = new Database(adapter);
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await database.ensureSchema();
      break;
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError)) throw error;
    }
  }
  const insert = adapter.db.prepare(
    "INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)",
  );
  insert.run(
    "site-a",
    "30001",
    JSON.stringify({ version: 1, lotId: "LOT-1", lotIssueId: "30001" }),
  );
  insert.run(
    "site-a",
    "30002",
    JSON.stringify({ version: 1, lotId: "LOT-2", lotIssueId: "30002" }),
  );
  insert.run("site-a", "release-guard:abc", "{}");
  insert.run("site-a", "asfound-onset:123", "{}");
  insert.run(
    "site-b",
    "30003",
    JSON.stringify({ version: 1, lotId: "LOT-3", lotIssueId: "30003" }),
  );

  assert.deepEqual(await database.listReleaseSweepIds("site-a", "", 1), [
    "30001",
  ]);
  assert.deepEqual(await database.listReleaseSweepIds("site-a", "30001", 5), [
    "30002",
  ]);
  assert.deepEqual(await database.listReleaseSweepIds("site-a", "30002", 5), []);
  assert.equal(await database.getReleaseSweepCursor("site-a"), "");

  await database.putReleaseSweepCursor("site-a", "30002");
  assert.equal(await database.getReleaseSweepCursor("site-a"), "30002");
  assert.deepEqual(await database.listReleaseSweepIds("site-a", "", 5), [
    "30001",
    "30002",
  ]);
  assert.equal((await database.getContainment("site-a", "30001"))?.lotId, "LOT-1");
  await database.privacyAccounts("site-a");
  adapter.db.close();
});

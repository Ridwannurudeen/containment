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
  recordEvidenceRevision,
  type ContainmentRecord,
} from "../src/containment.ts";
import {
  Jira,
  JiraError,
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
  CONFIRMED_RECHECK_MS,
  RELEASE_SWEEP_LIMIT,
  sweepReleasedLots,
  type ReleaseSweepJira,
} from "../src/release-sweep.ts";
import {
  sampleRecords,
  type PanelSnapshot,
} from "../src/service.ts";

const SITE = "fictional-site";
const HOLDER = "fictional-holding-person";
const SIGNER = "fictional-second-person";
const labPath = (key: string) => `/jira/software/projects/${key}/apps/a/e`;
const REVIEW_LABEL = "asfound-release-review";
const VERIFIED_KEY = "asfound-verified-since";
const SWEEP_KEY = "asfound-release-sweep";
const REVISION_KEY = "asfound-evidence-revision";

interface TestState extends ContainmentRecord {
  verifiedRelease?: {
    hash: string;
    revision: string;
    at: string;
    generation: string;
    enteredAt?: number;
  };
  evidenceRevision?: { revision: string; at: string };
  evidenceRevisions?: { revision: string; at: string }[];
  verifiedSince?: string;
  releaseSweep?: ReturnType<typeof emptySweepState>;
}

interface HistoryItem {
  field: "status";
  fieldId: "status";
  from: string;
  fromString: string;
  to: string;
  toString: string;
}

function emptySweepState() {
  return {
    cursor: "",
    confirmed: {} as Record<
      string,
      { enteredAt: number; decidedAt: number }
    >,
    flagged: {} as Record<string, { enteredAt: number; decidedAt: number }>,
  };
}

function fixture(
  options: { sample?: Sample; verifiedSince?: number | null } = {},
) {
  const sample = options.sample ?? SAMPLES["mass-v2"];
  const lab = sample.lab();
  const records = sampleRecords(sample).map((record, i) => ({
    record,
    issueId: String(40000 + i),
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
    atMs?: number,
  ) => {
    const entries = histories.get(issue.id) ?? [];
    const created = atMs ?? historyMs;
    entries.push({
      created: new Date(created).toISOString(),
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
    if (atMs === undefined) historyMs += 1000;
    else historyMs = Math.max(historyMs, atMs + 1);
    histories.set(issue.id, entries);
  };
  const states = new Map<string, TestState>();
  if (options.verifiedSince !== null)
    states.set(VERIFIED_KEY, {
      version: 1,
      lotId: "verified-since",
      lotIssueId: VERIFIED_KEY,
      verifiedSince: new Date(
        options.verifiedSince ?? Date.now() - 3_600_000,
      ).toISOString(),
    } as never);
  const leases = new Map<string, string>();
  const guards = new Map<
    string,
    { issueId: string; changeId: string; from: string }
  >();
  const flaggedIds = new Set<string>();
  const confirmedIds = new Set<string>();
  const sweepState = () =>
    states.get(SWEEP_KEY)?.releaseSweep ?? emptySweepState();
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
      if (faults.failContainment.has(issueId))
        throw new Error("Simulated SQL containment read failure");
      return structuredClone(states.get(issueId)) as unknown as ContainmentRecord | undefined;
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
    async getReleaseSweepRecord() {
      const mark = states.get(VERIFIED_KEY);
      return {
        ...(mark?.verifiedSince ? { verifiedSince: mark.verifiedSince } : {}),
        state: structuredClone(sweepState()),
      };
    },
    async putVerifiedSinceOnce(_site: string, at: string) {
      const mark = states.get(VERIFIED_KEY);
      if (mark?.verifiedSince) return mark.verifiedSince;
      states.set(VERIFIED_KEY, {
        version: 1,
        lotId: "verified-since",
        lotIssueId: VERIFIED_KEY,
        verifiedSince: at,
      } as never);
      return at;
    },
    async putReleaseSweepState(_site: string, state: unknown) {
      states.set(SWEEP_KEY, {
        version: 1,
        lotId: "release-sweep",
        lotIssueId: SWEEP_KEY,
        releaseSweep: structuredClone(state),
      } as never);
    },
    async forgetReleaseSweepDecision(_site: string, issueId: string) {
      const state = sweepState();
      const had =
        issueId in state.confirmed ||
        issueId in state.flagged ||
        flaggedIds.has(issueId) ||
        confirmedIds.has(issueId);
      delete state.confirmed[issueId];
      delete state.flagged[issueId];
      flaggedIds.delete(issueId);
      confirmedIds.delete(issueId);
      if (had) await db.putReleaseSweepState(SITE, state);
    },
    async listCorrectionRows() {
      const rows: {
        recordedAt: string;
        beforeRevision: string;
        afterRevision: string;
      }[] = [];
      for (const [key, state] of states) {
        if (!key.startsWith("asfound-correction:")) continue;
        for (const entry of (state as { corrections?: unknown[] }).corrections ?? []) {
          const correction = entry as {
            recordedAt: string;
            before: { revision: string };
            after: { revision: string };
          };
          rows.push({
            recordedAt: correction.recordedAt,
            beforeRevision: correction.before.revision,
            afterRevision: correction.after.revision,
          });
        }
      }
      return rows;
    },
    async listReleaseSweepIds(_site: string, after: string, limit: number) {
      const recordIds = records.flatMap((entry) =>
        entry.record.kind === "lot" && entry.issueId ? [entry.issueId] : [],
      );
      return [
        ...new Set([
          ...[...states.keys()].filter((key) => /^\d+$/.test(key)),
          ...recordIds,
        ]),
      ]
        .filter((id) => id > after)
        .sort()
        .slice(0, limit);
    },
    reset() {
      states.clear();
      guards.clear();
      leases.clear();
      histories.clear();
      comments.clear();
      calls.length = 0;
      back.length = 0;
      faults.failContainment.clear();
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
    failContainment: new Set<string>(),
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
      if (options.method === "DELETE") {
        if (issue.properties) delete issue.properties[name as keyof NonNullable<JiraIssue["properties"]>];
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
            total: (histories.get(issue.id) ?? []).length,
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
          if (change.add !== undefined) {
            if (!issue.fields.labels.includes(change.add))
              issue.fields.labels.push(change.add);
          } else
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
    sweepState,
    verifiedSince: () => states.get(VERIFIED_KEY)?.verifiedSince,
    recordHistory,
    historyClock: () => historyMs,
    async setVerifiedSince(atMs: number) {
      states.set(VERIFIED_KEY, {
        version: 1,
        lotId: "verified-since",
        lotIssueId: VERIFIED_KEY,
        verifiedSince: new Date(atMs).toISOString(),
      } as never);
    },
    clearVerifiedSince() {
      states.delete(VERIFIED_KEY);
    },
    async setRevision(revision: string, atMs: number) {
      panel.revision = revision;
      await recordEvidenceRevision(
        db,
        SITE,
        revision,
        new Date(atMs).toISOString(),
      );
    },
    revisionMark: () => states.get(REVISION_KEY),
    clearRevisionMark() {
      states.delete(REVISION_KEY);
    },
    async recordCorrection(
      recordedAtMs: number,
      revision = panel.revision,
      beforeRevision = "a".repeat(64),
    ) {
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
      const side = (rev: string) => ({
        hash: report.hash,
        revision: rev,
        counts,
        needingReview: 0,
        customers: [],
        held: [],
        lots: [],
      });
      states.set(key, {
        ...(existing ?? { version: 1, lotId: "correction", lotIssueId: key }),
        corrections: [
          ...(existing?.corrections ?? []),
          {
            id: `correction-${recordedAtMs}-${revision}`,
            recordedAt: new Date(recordedAtMs).toISOString(),
            calibrationId: failure.record.data.id,
            calibrationIssueId: failure.issueId,
            policy: "step",
            changes: [],
            before: side(beforeRevision),
            after: side(revision),
            staleApprovals: [],
          },
        ],
      } as never);
    },
    commitStatus(issueId: string, id: string, name: string, atMs?: number) {
      const issue = issues.get(issueId)!;
      const previous = issue.fields.status;
      issue.fields.status = { id, name };
      recordHistory(issue, previous.id ?? "", previous.name, id, name, atMs);
    },
    reviewComments(issueId: string) {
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
        .filter((text) => text.includes("could not confirm"));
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

function verifiedReleaseOf(
  f: ReturnType<typeof fixture>,
  issueId: string,
): TestState["verifiedRelease"] {
  return f.states.get(issueId)?.verifiedRelease;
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

async function validHold(
  f: ReturnType<typeof fixture>,
  lot = f.lot,
) {
  await f.service.hold(SITE, f.failure.issueId, lot.id, f.report.hash, HOLDER);
  await f.service.sign(SITE, f.failure.issueId, lot.id, f.report.hash, SIGNER);
}

async function clearStaleHoldForLot(f: ReturnType<typeof fixture>) {
  // The source no longer flags the lot on the current evidence.
  const report = f.panel.report!;
  f.panel.report = {
    ...report,
    held: report.held.filter((id) => id !== f.lot.id),
    customers: report.customers.map((customer) => ({
      ...customer,
      lots: customer.lots.filter((id) => id !== f.lot.id),
    })),
  };
  return f.service.clearStaleHold(
    SITE,
    f.lot.issueId!,
    f.failure.issueId!,
    HOLDER,
    async () => {},
    {
      async verifySnapshot() {},
      readIssue: (id: string) => f.jira.issue(id),
    },
  );
}

function ageDecision(
  f: ReturnType<typeof fixture>,
  kind: "confirmed" | "flagged",
  issueId: string,
) {
  const decision = f.sweepState()[kind][issueId];
  assert.ok(decision, `the lot has a ${kind} decision`);
  decision.decidedAt = Date.now() - CONFIRMED_RECHECK_MS - 1;
}

test("the first run writes asfound-verified-since once and later runs leave it unchanged", async () => {
  const f = fixture({ verifiedSince: null });
  assert.equal(f.verifiedSince(), undefined);
  const before = Date.now();
  await f.reconcile({}, { cloudId: SITE });
  const written = f.verifiedSince();
  assert.ok(written, "the first run wrote the mark");
  assert.ok(Date.parse(written!) >= before - 1000 && Date.parse(written!) <= Date.now() + 1000);
  const second = fixture({ verifiedSince: null });
  await second.reconcile({}, { cloudId: SITE });
  const firstAt = second.verifiedSince();
  await second.reconcile({}, { cloudId: SITE });
  assert.equal(second.verifiedSince(), firstAt, "the mark is never overwritten");
});

test("a legitimate release that passes the validator records a bound verifiedRelease", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id);
  assert.ok(verified, "the validator recorded the verified release");
  assert.equal(verified!.hash, f.report.hash);
  assert.equal(verified!.revision, "a".repeat(64));
  assert.equal(
    verified!.generation,
    (f.states.get(issue.id) as ContainmentRecord).hold!.generation,
  );
  assert.ok(
    Date.parse(verified!.at) <= Date.now() &&
      Date.parse(verified!.at) > Date.now() - 60_000,
    "the verified release carries its recorded time",
  );
});

test("a legitimately released lot corrected after release is left alone with zero Jira writes", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", Date.parse(verified.at) + 500);
  // Hours later a correction produces a newer evidence revision.
  const later = Date.parse(verified.at) + 3_600_000;
  await f.setRevision("b".repeat(64), later);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(f.reviewComments(issue.id).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.guardComments(issue.id).length, 0);
  // Repeated runs stay untouched.
  const afterFirst = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, afterFirst), []);
  assert.equal(f.reviewComments(issue.id).length, 0);
});

test("H2: a legitimate release with no hold row is recorded and a later correction leaves it alone", async () => {
  const f = fixture({ sample: SAMPLES["mass-v3"] });
  const clean = f.panel.lots.find(({ id }) => id === "GP-26Q1")!;
  await f.db.putContainment(SITE, {
    version: 1,
    lotId: clean.id,
    lotIssueId: clean.issueId!,
  } as ContainmentRecord);
  const issue = f.issues.get(clean.issueId!)!;
  const allowed = await f.service.validateRelease(
    SITE,
    issue.id,
    "Done",
    undefined,
    "42",
  );
  assert.equal(allowed, true);
  const verified = verifiedReleaseOf(f, issue.id);
  assert.ok(verified, "the no-hold validator pass recorded verifiedRelease");
  assert.equal(verified!.hash, "");
  assert.equal(verified!.generation, "");
  assert.equal(verified!.revision, f.panel.revision);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", Date.parse(verified!.at) + 500);
  // A later correction and an unreadable panel must not turn this into a guard revert.
  await f.setRevision("b".repeat(64), Date.parse(verified!.at) + 3_600_000);
  f.faults.unready = true;
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(f.reviewComments(issue.id).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(issue.fields.labels.includes(UNAPPROVED_LABEL), false);
  assert.equal(f.guardComments(issue.id).length, 0);
});

test("H3: a calculation semantics upgrade that changes the hash leaves a released lot alone", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const entry = Date.now() + 30_000;
  // The release was verified under the older calculation semantics: its stored
  // hash differs from the current report hash, while the lab revision is the same.
  state.verifiedRelease = {
    hash: "f".repeat(64),
    revision: f.panel.revision,
    at: new Date(entry - 1000).toISOString(),
    generation: state.hold!.generation,
  };
  // Simulate the upgraded hold being seen as stale by the old guard.
  state.hold!.calculationSemanticsVersion = 1;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(f.reviewComments(issue.id).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(issue.fields.labels.includes(UNAPPROVED_LABEL), false);
});

test("H4: erasing the approver after a bound release leaves the lot alone", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const entry = Date.now() + 30_000;
  state.verifiedRelease = {
    hash: "",
    revision: f.panel.revision,
    at: new Date(entry - 1000).toISOString(),
    generation: state.hold!.generation,
    enteredAt: entry,
  };
  // Erasure of the approver: the stored hold keeps its generation but is no
  // longer ready and has no signer.
  state.hold!.by = "asfound-erased-holder";
  state.hold!.ready = false;
  delete state.hold!.signer;
  delete state.hold!.signedAt;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(f.reviewComments(issue.id).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(issue.fields.labels.includes(UNAPPROVED_LABEL), false);
});

test("the issue-update guard records an entry-bound verifiedRelease when it allows a release, and the sweep then leaves it alone", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const entry = Date.now() + 30_000;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  await f.issueUpdated(eventFor(issue), { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  const verified = verifiedReleaseOf(f, issue.id);
  assert.ok(verified, "the guard recorded the release it allowed");
  assert.equal(verified!.enteredAt, entry);
  assert.equal(verified!.generation, state.hold!.generation);
  assert.equal(verified!.revision, f.panel.revision);
  // A much later delayed check time must not stop the entry being bound.
  verified!.at = new Date(entry + 3_600_000).toISOString();
  state.hold!.by = "asfound-erased-holder";
  state.hold!.ready = false;
  delete state.hold!.signer;
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
});

test("H1: a checked validator release is not flagged after its hold is cleared or replaced", async () => {
  for (const change of ["cleared", "replaced"] as const) {
    const f = fixture();
    await validHold(f);
    const issue = f.issues.get(f.lot.issueId!)!;
    assert.equal(
      await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
      true,
    );
    const verified = verifiedReleaseOf(f, issue.id)!;
    f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
    f.commitStatus(issue.id, "42", "Done", Date.parse(verified.at) + 500);
    await f.reconcile({}, { cloudId: SITE });
    assert.ok(f.sweepState().confirmed[issue.id], "the checked release was confirmed");
    if (change === "cleared") {
      assert.deepEqual(await clearStaleHoldForLot(f), {
        lotId: f.lot.id,
        held: false,
      });
      assert.equal(f.states.get(issue.id)?.hold, undefined, "the hold was cleared");
    } else {
      const state = f.states.get(issue.id)!;
      // Clear stale hold promotes another hold with a different generation.
      state.hold!.generation = "promoted-generation";
      await f.db.putContainment(SITE, state);
      assert.equal(f.states.get(issue.id)?.hold?.generation, "promoted-generation");
    }
    assert.ok(verifiedReleaseOf(f, issue.id), "verifiedRelease is kept");
    ageDecision(f, "confirmed", issue.id);
    const before = f.calls.length;
    await f.reconcile({}, { cloudId: SITE });
    assert.equal(issue.fields.status.name, "Done");
    assert.deepEqual(writesSince(f, before), [], change);
    assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false, change);
    assert.equal(f.reviewComments(issue.id).length, 0, change);
  }
});

test("H1: a checked guard-bound release is not flagged after Clear stale hold", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const entry = Date.now() + 30_000;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  await f.issueUpdated(eventFor(issue), { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(verifiedReleaseOf(f, issue.id)?.enteredAt, entry);
  await f.reconcile({}, { cloudId: SITE });
  assert.ok(f.sweepState().confirmed[issue.id], "the checked release was confirmed");
  assert.deepEqual(await clearStaleHoldForLot(f), {
    lotId: f.lot.id,
    held: false,
  });
  assert.equal(f.states.get(issue.id)?.hold, undefined, "the hold was cleared");
  ageDecision(f, "confirmed", issue.id);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 0);
});

test("H1: a guard-bound release whose hold is cleared before the first sweep visit is confirmed", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const entry = Date.now() + 30_000;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  await f.issueUpdated(eventFor(issue), { cloudId: SITE });
  assert.equal(f.sweepState().confirmed[issue.id], undefined, "the sweep has not visited yet");
  assert.deepEqual(await clearStaleHoldForLot(f), {
    lotId: f.lot.id,
    held: false,
  });
  assert.equal(f.states.get(issue.id)?.hold, undefined, "the hold was cleared");
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 0);
  assert.equal(f.sweepState().confirmed[issue.id]?.enteredAt, entry);
});

test("M2: superseded revision marks from before the verified revision do not flag a checked release", async () => {
  const f = fixture();
  const nowMs = Date.now();
  await f.setRevision("a".repeat(64), nowMs - 100_000);
  await f.setRevision("b".repeat(64), nowMs - 50_000);
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id)!;
  assert.equal(verified.revision, "b".repeat(64));
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", Date.parse(verified.at) + 500);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 0);
  assert.equal(f.sweepState().confirmed[issue.id]?.enteredAt, Date.parse(verified.at) + 500);
});

test("M5: a flagged lot is rechecked hourly and a new release entry after the label was removed is flagged again", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  const entry1 = f.historyClock();
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry1);
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.sweepState().flagged[issue.id]?.enteredAt, entry1);
  assert.equal(f.reviewComments(issue.id).length, 1);

  // The hourly recheck with the same entry costs Jira reads only and keeps the flag.
  ageDecision(f, "flagged", issue.id);
  const aged = f.sweepState().flagged[issue.id]!.decidedAt;
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
  assert.ok(
    f.sweepState().flagged[issue.id]!.decidedAt > aged,
    "the recheck refreshed the decision time",
  );

  // A person removes the label; later a new release entry through a lost event is flagged again.
  issue.fields.labels = issue.fields.labels.filter((label) => label !== REVIEW_LABEL);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  f.commitStatus(issue.id, "41", "Held", entry1 + 1_000);
  const entry2 = entry1 + 2_000;
  f.commitStatus(issue.id, "42", "Done", entry2);
  ageDecision(f, "flagged", issue.id);
  const second = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, issue.id, second).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.sweepState().flagged[issue.id]?.enteredAt, entry2);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a reviewed flag on an unreadable entry time is not re-raised", async () => {
  const f = fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  f.faults.hideHistoryTimes = true;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);

  // A person reviews the lot and removes the label. The hourly recheck must not add it back.
  issue.fields.labels = issue.fields.labels.filter((label) => label !== REVIEW_LABEL);
  ageDecision(f, "flagged", issue.id);
  const aged = f.sweepState().flagged[issue.id]!.decidedAt;
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 1);
  assert.ok(
    f.sweepState().flagged[issue.id]!.decidedAt > aged,
    "the recheck refreshed the decision time",
  );
});

test("N1: a lot seen out of release loses its unreadable-time decision, so a second lost event is flagged again", async () => {
  const f = fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  f.faults.hideHistoryTimes = true;
  f.commitStatus(issue.id, "42", "Done");
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.ok(f.sweepState().flagged[issue.id], "the first bypass is flagged");

  // A person reviews it and moves it out of release; the hourly recheck sees that.
  issue.fields.labels = issue.fields.labels.filter((label) => label !== REVIEW_LABEL);
  f.commitStatus(issue.id, "41", "Held");
  ageDecision(f, "flagged", issue.id);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(f.sweepState().flagged[issue.id], undefined);
  assert.equal(f.sweepState().confirmed[issue.id], undefined);
  assert.deepEqual(writesSince(f, before), [], "leaving release writes nothing to Jira");

  // It returns to release, that event is lost too and the time is still unreadable.
  f.commitStatus(issue.id, "42", "Done");
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("M4: the sweep returns before any read under 2 s left and caps its slice at 20 s from started", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    const make = (
      onRecord: () => void = () => {},
      onIds: () => void = () => {},
    ) => {
      const reads: string[] = [];
      const db = {
        async getReleaseSweepRecord() {
          reads.push("record");
          onRecord();
          return {
            verifiedSince: new Date().toISOString(),
            state: emptySweepState(),
          };
        },
        async getSettings() {
          reads.push("settings");
          return undefined;
        },
        async putVerifiedSinceOnce() {
          reads.push("verified");
          return "";
        },
        async listReleaseSweepIds() {
          reads.push("ids");
          onIds();
          return ["30001"];
        },
        async getContainment() {
          reads.push("containment");
          return undefined;
        },
        async putReleaseSweepState() {
          reads.push("state");
        },
        async listCorrectionRows() {
          reads.push("corrections");
          return [];
        },
      };
      const jira = {
        async issue() {
          reads.push("issue");
          throw new Error("unexpected Jira read");
        },
        async previousStatusChange() {
          reads.push("previous");
          return undefined;
        },
        async findComment() {
          reads.push("findComment");
          return undefined;
        },
        async comment() {
          reads.push("comment");
          return "1";
        },
        async addLabel() {
          reads.push("label");
        },
      } as unknown as ReleaseSweepJira;
      return { db: db as never, jira, reads };
    };
    const early = make();
    await sweepReleasedLots({
      db: early.db,
      jira: early.jira,
      site: SITE,
      started: Date.now() - 19_000,
    });
    assert.deepEqual(early.reads, [], "no read when 1 s remains");
    const edge = make();
    await sweepReleasedLots({
      db: edge.db,
      jira: edge.jira,
      site: SITE,
      started: Date.now() - 18_000,
    });
    assert.deepEqual(edge.reads, ["record", "ids", "settings"], "2 s left still reads");
    const capped = make(
      () => context.mock.timers.tick(4_000),
      () => context.mock.timers.tick(2_500),
    );
    await sweepReleasedLots({
      db: capped.db,
      jira: capped.jira,
      site: SITE,
      started: Date.now() - 14_000,
    });
    assert.deepEqual(
      capped.reads,
      ["record", "ids"],
      "the 20 s cap stops the run before examining a lot",
    );
  } finally {
    context.mock.timers.reset();
  }
});

test("M4: scheduled reconcile passes its start time to the sweep", async (context) => {
  context.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  try {
    let sweepReads = 0;
    const reconcile = createReconcile({
      appContext: () => ({}) as never,
      db: {
        async ensureSchema() {},
        async getReleaseSweepRecord() {
          sweepReads += 1;
          return { state: emptySweepState() };
        },
      } as never,
      prepareStorage: async () => {},
      containment: { reconcileReleases: async () => undefined },
      jira: {} as never,
      service: {
        async reconcile() {
          context.mock.timers.tick(19_000);
        },
      },
      labPath: () => "/lab",
    });
    assert.deepEqual(
      await reconcile({}, { cloudId: SITE }),
      { statusCode: 204 },
    );
    assert.equal(sweepReads, 0, "the sweep skipped its read with 1 s left");
  } finally {
    context.mock.timers.reset();
  }
});

test("H5: a bypass followed by a later evidence save is flagged for human review without moving the lot", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  const entry = f.historyClock();
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  // Any later save anywhere on the site records a newer revision after the entry.
  await f.setRevision("b".repeat(64), entry + 5_000);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done", "the sweep never moves a lot back");
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(issue.fields.labels.includes(UNAPPROVED_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 1);
  assert.equal(f.guardComments(issue.id).length, 0);
});

test("H5: an unsigned bypass with no revision mark yet is flagged for human review", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  f.clearRevisionMark();
  f.panel.revision = "c".repeat(64);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("an entry before asfound-verified-since is never flagged automatically", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  const entry = f.historyClock();
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  await f.setVerifiedSince(entry + 1);
  await f.setRevision("b".repeat(64), entry + 5_000);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(f.reviewComments(f.lot.issueId!).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
});

test("a correction recorded within the skew window before the entry flags the release for review", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id)!;
  const verifiedAt = Date.parse(verified.at);
  const entry = verifiedAt + 500;
  // A correction landed after the validator read and before the status commit.
  await f.setRevision("b".repeat(64), verifiedAt - 1);
  f.panel.revision = "b".repeat(64);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a stored correction record that moved the verified revision before the entry flags the release", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const entry = Date.now() + 30_000;
  state.verifiedRelease = {
    hash: f.report.hash,
    revision: "a".repeat(64),
    at: new Date(entry - 1000).toISOString(),
    generation: state.hold!.generation,
  };
  await f.recordCorrection(entry - 600, "b".repeat(64), "a".repeat(64));
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a stale verifiedRelease does not cover a later entry", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const firstEntry = Date.now() + 20_000;
  state.verifiedRelease = {
    hash: f.report.hash,
    revision: f.panel.revision,
    at: new Date(firstEntry - 1000).toISOString(),
    generation: state.hold!.generation,
  };
  // The lot returns from Done to Held and is released again later without a
  // validator pass. The old record is far more than 120 s before this entry.
  const secondEntry = firstEntry + 121_000;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", secondEntry);
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a verifiedRelease matches its entry within the stated 120 s skew and not beyond it", async () => {
  for (const [offset, confirmed] of [
    [-120_000, true],
    [-119_999, true],
    [120_000, true],
    [120_001, false],
  ] as const) {
    const f = fixture();
    await validHold(f);
    const issue = f.issues.get(f.lot.issueId!)!;
    const state = f.states.get(issue.id)!;
    const entry = Date.now() + 20_000;
    state.verifiedRelease = {
      hash: f.report.hash,
      revision: f.panel.revision,
      at: new Date(entry + offset).toISOString(),
      generation: state.hold!.generation,
    };
    f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
    f.commitStatus(issue.id, "42", "Done", entry);
    await f.reconcile({}, { cloudId: SITE });
    assert.equal(
      issue.fields.labels.includes(REVIEW_LABEL),
      !confirmed,
      `record offset ${offset} ms`,
    );
    assert.equal(f.reviewComments(issue.id).length, confirmed ? 0 : 1);
    assert.equal(issue.fields.status.name, "Done");
  }
});

test("M1 tie rule: a new revision 1 ms either side of the entry is treated as raced and a much later one is not", async () => {
  for (const [offset, flagged] of [
    [-1, true],
    [1, true],
    [120_001, false],
  ] as const) {
    const f = fixture();
    await validHold(f);
    const issue = f.issues.get(f.lot.issueId!)!;
    const state = f.states.get(issue.id)!;
    const entry = Date.now() + 30_000;
    state.verifiedRelease = {
      hash: f.report.hash,
      revision: "a".repeat(64),
      at: new Date(entry - 1000).toISOString(),
      generation: state.hold!.generation,
    };
    await f.setRevision("b".repeat(64), entry + offset);
    f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
    f.commitStatus(issue.id, "42", "Done", entry);
    await f.reconcile({}, { cloudId: SITE });
    assert.equal(
      issue.fields.labels.includes(REVIEW_LABEL),
      flagged,
      `revision offset ${offset} ms`,
    );
    assert.equal(issue.fields.status.name, "Done");
  }
});

test("a hold renewed after the record was written makes the old record stale", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  const state = f.states.get(issue.id)!;
  const entry = Date.now() + 30_000;
  state.verifiedRelease = {
    hash: f.report.hash,
    revision: f.panel.revision,
    at: new Date(entry - 1000).toISOString(),
    generation: state.hold!.generation,
  };
  // hold() renewal writes a new generation and keeps the old record in state.
  state.hold!.generation = "renewed-generation";
  state.hold!.ready = false;
  delete state.hold!.signer;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", entry);
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("the review flag is one label and one comment, idempotent, and never claims the release was wrong", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(
    issue.fields.labels.filter((label) => label === REVIEW_LABEL).length,
    1,
  );
  assert.equal(issue.fields.labels.includes(UNAPPROVED_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 1);
  const text = f.reviewComments(issue.id)[0];
  assert.match(text, /could not confirm that this release was checked/i);
  assert.match(text, /person should review/i);
  assert.match(text, new RegExp(REVIEW_LABEL));
  assert.doesNotMatch(text, /unapproved|wrong|moved back|not allowed/i);
  assert.equal(f.guardComments(issue.id).length, 0);

  const afterFirst = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.deepEqual(writesSince(f, afterFirst), []);
  assert.equal(f.reviewComments(issue.id).length, 1);
  assert.equal(
    issue.fields.labels.filter((label) => label === REVIEW_LABEL).length,
    1,
  );
  assert.equal(f.guards.size, 0);
});

test("an entry time that cannot be established raises the review flag instead of moving the lot", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", Date.parse(verified.at) + 500);
  await f.setRevision("b".repeat(64), Date.parse(verified.at) + 3_600_000);
  f.faults.hideHistoryTimes = true;
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, issue.id, before).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
  assert.equal(f.guards.size, 0);
});

test("a Jira read error skips the lot without flagging it and the next run flags it", async () => {
  const f = fixture();
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  const issue = f.issues.get(f.lot.issueId!)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  f.faults.failIssueRead.add(issue.id);
  const before = f.calls.length;
  await assert.rejects(
    f.reconcile({}, { cloudId: SITE }),
    /Simulated Jira read failure/,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 0);
  f.faults.failIssueRead.clear();
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a deleted tracked lot neither fails the scheduled run nor stops the other lots or cases preparation", async () => {
  const f = fixture();
  const deleted = "30001";
  f.states.set(deleted, {
    version: 1,
    lotId: "LOT-DELETED",
    lotIssueId: deleted,
  } as TestState);
  const issue = f.issues.get(f.lot.issueId!)!;
  f.commitStatus(issue.id, "42", "Done");
  const prepared: (string | undefined)[] = [];
  (f.db as unknown as { ensureSchema(feature?: string): Promise<void> }).ensureSchema =
    async (feature) => {
      prepared.push(feature);
    };
  await f.reconcile({}, { cloudId: SITE });
  assert.ok(f.calls.some((call) => call.path.includes(`/issue/${deleted}`)));
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
  assert.deepEqual(prepared, [undefined, "cases"]);
});

test("any Jira error other than a deleted lot still fails the scheduled run after the other lots", async () => {
  const f = fixture();
  const refused = "30001";
  f.states.set(refused, {
    version: 1,
    lotId: "LOT-REFUSED",
    lotIssueId: refused,
  } as TestState);
  const issue = f.issues.get(f.lot.issueId!)!;
  f.commitStatus(issue.id, "42", "Done");
  const read = f.jira.issue.bind(f.jira);
  f.jira.issue = async (...args) => {
    if (args[0] === refused) throw new JiraError(403, "Simulated Jira refusal");
    return read(...args);
  };
  await assert.rejects(
    f.reconcile({}, { cloudId: SITE }),
    /Simulated Jira refusal/,
  );
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
});

test("a failed sweep bookkeeping write never stops the issue-update guard", async () => {
  const f = fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  (f.db as unknown as { forgetReleaseSweepDecision(): Promise<void> }).forgetReleaseSweepDecision =
    async () => {
      throw new StoragePendingError("Preparing storage.");
    };
  f.commitStatus(issue.id, "42", "Done");
  await f.issueUpdated(eventFor(issue), { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(f.guards.size, 0);
});

test("a failed release work probe falls back to the plain guard list", async () => {
  const f = fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done");
  await f.service.queueReleaseGuard(SITE, issue.id, { id: "777", from: "41" });
  (f.db as unknown as { reconcileReleaseWork(): Promise<never> }).reconcileReleaseWork =
    async () => {
      throw new Error("probe SQL failed");
    };
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Held");
  assert.equal(f.guards.size, 0);
});

test("a SQL read error skips the lot without flagging it and the next run flags it", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", Date.parse(verified.at) + 500);
  // A stale stored record makes the lot read containment; make that SQL read fail once.
  f.faults.failContainment.add(issue.id);
  f.states.get(issue.id)!.verifiedRelease = {
    ...f.states.get(issue.id)!.verifiedRelease!,
    at: new Date(Date.parse(verified.at) - 1_000_000).toISOString(),
  };
  const before = f.calls.length;
  await assert.rejects(
    f.reconcile({}, { cloudId: SITE }),
    /Simulated SQL containment read failure/,
  );
  assert.equal(issue.fields.status.name, "Done");
  assert.deepEqual(writesSince(f, before), []);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), false);
  assert.equal(f.reviewComments(issue.id).length, 0);
  f.faults.failContainment.clear();
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a flagged lot with no hold row is flagged for review and not moved back", async () => {
  const f = fixture();
  const result = f.report.results.find(
    (row) => row.overall === "now fails" || row.overall === "indeterminate",
  )!;
  const entry = f.panel.records.find(
    ({ record }) => record.kind === "lot" && record.data.id === result.lot,
  )!;
  const issue: JiraIssue = {
    id: entry.issueId!,
    key: `LAB-${entry.issueId}`,
    fields: {
      project: { id: "10000" },
      status: { id: "42", name: "Done" },
      labels: [SAMPLE_LABEL],
      issuelinks: [],
    },
    properties: {},
  };
  f.issues.set(entry.issueId!, issue);
  f.recordHistory(issue, "41", "Held", "42", "Done");
  f.states.set(entry.issueId!, {
    version: 1,
    lotId: result.lot,
    lotIssueId: entry.issueId!,
  } as ContainmentRecord);
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(transitionPosts(f, entry.issueId!, before).length, 0);
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(entry.issueId!).length, 1);
});

test("a mapped lot with no containment row at all is swept and a bypass is flagged", async () => {
  const f = fixture();
  // Remove the stale seed and promote a clean lot through a direct Jira move.
  const lotEntry = f.panel.records.find(
    ({ record }) => record.kind === "lot",
  )!;
  const issue: JiraIssue = {
    id: lotEntry.issueId!,
    key: `LAB-${lotEntry.issueId}`,
    fields: {
      project: { id: "10000" },
      status: { id: "42", name: "Done" },
      labels: [SAMPLE_LABEL],
      issuelinks: [],
    },
    properties: { asfound: lotEntry.record },
  };
  f.issues.set(issue.id, issue);
  f.recordHistory(issue, "41", "Held", "42", "Done");
  assert.equal(await f.db.getContainment(SITE, issue.id), undefined);
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(issue.fields.status.name, "Done");
  assert.equal(issue.fields.labels.includes(REVIEW_LABEL), true);
  assert.equal(f.reviewComments(issue.id).length, 1);
});

test("a lot with a confirmed bound release is not read again on the next run", async () => {
  const f = fixture();
  await validHold(f);
  const issue = f.issues.get(f.lot.issueId!)!;
  assert.equal(
    await f.service.validateRelease(SITE, issue.id, "Done", undefined, "42"),
    true,
  );
  const verified = verifiedReleaseOf(f, issue.id)!;
  f.back.push({ id: "51", name: "Reopen", to: { id: "41", name: "Held" } });
  f.commitStatus(issue.id, "42", "Done", Date.parse(verified.at) + 500);
  await f.reconcile({}, { cloudId: SITE });
  const confirmedId = issue.id;
  const second = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  const reads = f.calls
    .slice(second)
    .filter(
      (call) =>
        call.method === "GET" &&
        call.path.includes(`/issue/${confirmedId}`),
    );
  assert.equal(reads.length, 0, "a confirmed lot is not re-read every pass");
});

test(`at most ${RELEASE_SWEEP_LIMIT} lots are examined per run with a cursor for the next run`, async () => {
  const f = fixture();
  const ids = Array.from(
    { length: RELEASE_SWEEP_LIMIT + 3 },
    (_, index) => String(30001 + index),
  );
  for (const id of ids) {
    const issue: JiraIssue = {
      id,
      key: `LAB-${id}`,
      fields: {
        project: { id: "10000" },
        status: { id: "42", name: "Done" },
        labels: [SAMPLE_LABEL],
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
    } as TestState);
  }
  const firstBefore = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  const flagged = () =>
    ids.filter((id) => f.issues.get(id)!.fields.labels.includes(REVIEW_LABEL));
  assert.deepEqual(flagged(), ids.slice(0, RELEASE_SWEEP_LIMIT));
  assert.equal(f.sweepState().cursor, ids[RELEASE_SWEEP_LIMIT - 1]);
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
  assert.deepEqual(flagged(), ids);
  const secondFlagged = ids.filter((id) =>
    transitionPosts(f, id, secondBefore).length === 0 &&
    f.issues.get(id)!.fields.labels.includes(REVIEW_LABEL),
  );
  assert.deepEqual(
    secondFlagged.slice(RELEASE_SWEEP_LIMIT),
    ids.slice(RELEASE_SWEEP_LIMIT),
  );
  const examinedOnSecond = new Set(
    f.calls
      .slice(secondBefore)
      .filter(
        (call) =>
          call.method === "GET" &&
          /^\/rest\/api\/3\/issue\/\d+(\?|$)/.test(call.path),
      )
      .map((call) => /\/issue\/(\d+)/.exec(call.path)![1]),
  );
  for (const id of ids.slice(0, RELEASE_SWEEP_LIMIT))
    assert.equal(examinedOnSecond.has(id), false, `flagged lot ${id} was not re-read`);
});

test("non-release statuses, other projects and unconfigured lots are skipped", async () => {
  const f = fixture();
  await validHold(f);
  const heldIssue = f.issues.get(f.lot.issueId!)!;
  assert.equal(heldIssue.fields.status.name, "Held");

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
  } as ContainmentRecord);

  const before = f.calls.length;
  await f.reconcile({}, { cloudId: SITE });
  assert.equal(heldIssue.fields.status.name, "Held");
  assert.equal(f.issues.get(otherProjectId)!.fields.status.name, "Done");
  assert.equal(transitionPosts(f, heldIssue.id, before).length, 0);
  assert.equal(transitionPosts(f, otherProjectId, before).length, 0);
  assert.equal(f.reviewComments(otherProjectId).length, 0);
  assert.equal(f.issues.get(otherProjectId)!.fields.labels.includes(REVIEW_LABEL), false);
});

test("recordEvidenceRevision keeps a bounded history of revision marks", async () => {
  const f = fixture();
  f.clearRevisionMark();
  const times = [
    Date.parse("2026-12-21T10:00:00.000Z"),
    Date.parse("2026-12-21T10:05:00.000Z"),
  ];
  await recordEvidenceRevision(f.db, SITE, "a".repeat(64), new Date(times[0]).toISOString());
  await recordEvidenceRevision(f.db, SITE, "b".repeat(64), new Date(times[1]).toISOString());
  // Repeating the latest revision does not append a duplicate.
  await recordEvidenceRevision(f.db, SITE, "b".repeat(64), new Date(times[1] + 1000).toISOString());
  const mark = f.revisionMark();
  assert.equal(mark?.evidenceRevision?.revision, "b".repeat(64));
  assert.deepEqual(
    mark?.evidenceRevisions?.map(({ revision, at }) => ({ revision, at })),
    [
      { revision: "a".repeat(64), at: new Date(times[0]).toISOString() },
      { revision: "b".repeat(64), at: new Date(times[1]).toISOString() },
    ],
  );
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

test("the sweep store lists numeric containment keys and mapped lots after the cursor and keeps its state in containment", async () => {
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
  adapter.db
    .prepare(
      "INSERT INTO asfound_records (site_id, record_kind, record_id, record_json, issue_id, issue_key, ready) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "site-a",
      "lot",
      "LOT-4",
      JSON.stringify({ version: 1, kind: "lot", sample: true, data: { id: "LOT-4" } }),
      "30004",
      "LAB-4",
      1,
    );

  assert.deepEqual(await database.listReleaseSweepIds("site-a", "", 1), [
    "30001",
  ]);
  assert.deepEqual(await database.listReleaseSweepIds("site-a", "30001", 5), [
    "30002",
    "30004",
  ]);
  assert.equal(await database.listReleaseSweepIds("site-a", "30004", 5).then((rows) => rows.length), 0);

  const store = database as unknown as {
    getReleaseSweepRecord(site: string): Promise<{
      verifiedSince?: string;
      state: ReturnType<typeof emptySweepState>;
    }>;
    putVerifiedSinceOnce(site: string, at: string): Promise<string>;
    putReleaseSweepState(
      site: string,
      state: ReturnType<typeof emptySweepState>,
    ): Promise<void>;
    forgetReleaseSweepDecision(site: string, issueId: string): Promise<void>;
  };
  const initial = await store.getReleaseSweepRecord("site-a");
  assert.equal(initial.verifiedSince, undefined);
  assert.deepEqual(initial.state, emptySweepState());
  const first = await store.putVerifiedSinceOnce(
    "site-a",
    "2026-12-21T10:00:00.000Z",
  );
  assert.equal(first, "2026-12-21T10:00:00.000Z");
  const second = await store.putVerifiedSinceOnce(
    "site-a",
    "2026-12-21T11:00:00.000Z",
  );
  assert.equal(second, "2026-12-21T10:00:00.000Z", "written once");
  const state = emptySweepState();
  state.cursor = "30002";
  state.confirmed["30001"] = { enteredAt: 1000, decidedAt: 2000 };
  await store.putReleaseSweepState("site-a", state);
  const stored = await store.getReleaseSweepRecord("site-a");
  assert.equal(stored.verifiedSince, "2026-12-21T10:00:00.000Z");
  assert.deepEqual(stored.state, state);
  await store.forgetReleaseSweepDecision("site-a", "30001");
  const forgotten = await store.getReleaseSweepRecord("site-a");
  assert.equal("30001" in forgotten.state.confirmed, false);
  assert.equal(forgotten.state.cursor, "30002");
  await database.privacyAccounts("site-a");
  adapter.db.close();
});

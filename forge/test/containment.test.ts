import assert from "node:assert/strict";
import { test } from "node:test";
import { reportForCalibration } from "../src/core.ts";
import {
  ContainmentService,
  draftNoticeText,
  HELD_LABEL,
  UNAPPROVED_LABEL,
} from "../src/containment.ts";
import {
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { sampleLab, SAMPLES } from "../../shared/sample-lab.ts";
import { LEGACY_RELEASE_STATUS } from "../src/records.ts";
import {
  sampleRecords,
  type LabSnapshot,
  type PanelSnapshot,
} from "../src/service.ts";
import type { ContainmentRecord } from "../src/containment.ts";

const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;

const SITE = "fictional-site";
const HOLDER = "fictional-holding-person";
const SIGNER = "fictional-second-person";

function fixture() {
  const lab = sampleLab();
  const records = sampleRecords(SAMPLES["mass-v2"]).map((record, i) => ({
    record,
    issueId: String(20000 + i),
    issueKey: `LAB-${i}`,
    ready: true,
  }));
  const failure = records.find(
    (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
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
    failures: [{ id: SAMPLE_FAILURE_ID, issueId: failure.issueId }],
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
  let lease: string | undefined;
  let leaseRequests = 0;
  const guards = new Map<
    string,
    { issueId: string; changeId: string; from: string }
  >();
  const db = {
    async getSettings() {
      return panel.settings;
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
    async acquireLease(_site: string, _name: string, owner: string) {
      leaseRequests++;
      if (lease && lease !== owner) return false;
      lease = owner;
      return true;
    },
    async releaseLease(_site: string, _name: string, owner: string) {
      if (lease === owner) lease = undefined;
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
    label: false,
    transition: false,
    create: false,
    hidden: false,
    link: false,
  };
  let creates = 0;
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
            ? []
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
      issue.fields.status = { name: chosen.to.name };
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
      return response(value, 201);
    }
    if (options.method === "PUT") {
      for (const change of (body as { update: { labels: { add: string }[] } })
        .update.labels)
        issue.fields.labels.push(change.add);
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
    get creates() {
      return creates;
    },
  };
}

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
  await assert.rejects(f.service.snapshot(SITE, f.failure.issueId, HOLDER, access), denied);
  for (const operation of ["hold", "sign", "draftNotice"] as const)
    await assert.rejects(f.service[operation](
      SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER, undefined, access,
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
    const run = () => f.service[operation](...args, actor, undefined, access);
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
  await assert.rejects(f.service.snapshot(SITE, f.failure.issueId, HOLDER, access), denied);
});

test("the validator ignores erased markers and forged approvals, and stale evidence invalidates approval", async () => {
  const f = fixture();
  const issue = f.issues.get(f.lot.issueId!)!;
  issue.properties = {
    ...issue.properties,
    "asfound-containment": { held: true, approved: true },
  };
  issue.fields.labels.push(HELD_LABEL);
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
  const text = draftNoticeText(
    f.report,
    f.lot.id,
    `/browse/${f.failure.issueKey}`,
  );
  assert.equal(
    text,
    draftNoticeText(f.report, f.lot.id, `/browse/${f.failure.issueKey}`),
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

test("rejects stale clients, missing holds, denied target permission, and concurrent mutations before writes", async () => {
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
  await assert.rejects(
    f.service.hold(SITE, f.failure.issueId, f.lot.id, f.report.hash, HOLDER),
    /running|retry/i,
  );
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

test("release gating follows the administrator's destination status and unheld lots remain available", async () => {
  const f = fixture();
  f.panel.settings.releaseStatus = "Quality released";
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Quality released"),
    true,
  );
  await f.service.hold(
    SITE,
    f.failure.issueId,
    f.lot.id,
    f.report.hash,
    HOLDER,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "QUALITY RELEASED"),
    false,
  );
  assert.equal(
    await f.service.validateRelease(SITE, f.lot.issueId!, "Released"),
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
    const recovered = await f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      changed.hash,
      HOLDER,
    );
    assert.equal(recovered.noticeIssueId, original.id);
    assert.equal(f.creates, 1);
    assert.deepEqual(original.fields.description, description);
    assert.deepEqual(original.properties!["asfound-notice"], property);
    const saved = f.states.get(f.lot.issueId!)!.notice!;
    assert.equal(saved.hash, f.report.hash);
    assert.equal(saved.revision, "a".repeat(64));
    assert.equal(saved.ready, true);
    assert.equal(saved.pending, false);
    assert.equal(
      f.calls.filter((call) => call.path === "/rest/api/3/issueLink").length,
      1,
    );
    const current = await f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      changed.hash,
      HOLDER,
    );
    assert.notEqual(current.noticeIssueId, original.id);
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
    await assert.rejects(
      f.service.draftNotice(
        SITE,
        f.failure.issueId,
        f.lot.id,
        changed.hash,
        HOLDER,
        async (id, action) => {
          if (id === original.id && action === "link")
            throw new Error("Notice link denied");
        },
      ),
      /Notice link denied/,
    );
    assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, false);
    const recovered = await f.service.draftNotice(
      SITE,
      f.failure.issueId,
      f.lot.id,
      changed.hash,
      HOLDER,
    );
    assert.equal(recovered.noticeIssueId, original.id);
    assert.equal(f.states.get(f.lot.issueId!)!.notice!.ready, true);
    assert.deepEqual(original.fields.description, description);
    await assert.rejects(
      f.service.draftNotice(
        SITE,
        f.failure.issueId,
        f.lot.id,
        changed.hash,
        HOLDER,
      ),
      /not in the current engine evidence/,
    );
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

test("a busy lab leaves a pending guard that reconcile completes once", async () => {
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

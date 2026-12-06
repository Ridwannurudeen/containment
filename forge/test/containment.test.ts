import assert from "node:assert/strict";
import { test } from "node:test";
import { reportForCalibration } from "../src/core.ts";
import {
  ContainmentService,
  draftNoticeText,
  HELD_LABEL,
} from "../src/containment.ts";
import {
  Jira,
  SAMPLE_LABEL,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { sampleLab } from "../../shared/sample-lab.ts";
import {
  sampleRecords,
  SAMPLE_FAILURE_ID,
  type PanelSnapshot,
} from "../src/service.ts";
import type { ContainmentRecord } from "../src/containment.ts";

const SITE = "fictional-site";
const HOLDER = "fictional-holding-person";
const SIGNER = "fictional-second-person";

function fixture() {
  const lab = sampleLab();
  const records = sampleRecords().map((record, i) => ({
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
      if (lease && lease !== owner) return false;
      lease = owner;
      return true;
    },
    async releaseLease(_site: string, _name: string, owner: string) {
      if (lease === owner) lease = undefined;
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
    property: false,
    label: false,
    transition: false,
    create: false,
    hidden: false,
    link: false,
  };
  let creates = 0;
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
      if (options.method === "GET")
        return response({
          transitions:
            issue.fields.status.name === "Held"
              ? []
              : [{ id: "31", name: "Hold", to: { id: "41", name: "Held" } }],
        });
      issue.fields.status = { name: "Held" };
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
      issue.fields.labels.push(HELD_LABEL);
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

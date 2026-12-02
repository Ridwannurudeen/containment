import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import type {
  InterimCheck,
  LookBackReport,
  Measurement,
  Model,
} from "../../shared/engine.ts";
import { canonical } from "../../shared/engine.ts";
import { SAMPLE_FAILURE, sampleLab } from "../../shared/sample-lab.ts";
import { LabStore } from "../../remote/src/store.ts";
import { reportForCalibration } from "../src/core.ts";
import type { MappedRecord } from "../src/database.ts";
import {
  Jira,
  SAMPLE_LABEL,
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
  LabService,
  SAMPLE_FAILURE_ID,
  sampleRecords,
} from "../src/service.ts";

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
  settings = new Map<string, SiteSettings>([[SITE, SETTINGS]]);
  records = new Map<string, MappedRecord[]>();
  measurements = new Map<string, Measurement[]>();
  checks = new Map<string, InterimCheck[]>();
  runs = new Map<string, { report: LookBackReport; commentId?: string }>();
  leases = new Map<string, string>();
  resetting = new Set<string>();
  results = new Map<string, LookBackReport["results"]>();
  failCommentAck = false;
  async getSettings(site: string) {
    return structuredClone(this.settings.get(site));
  }
  async saveSettings(site: string, value: SiteSettings) {
    this.settings.set(site, structuredClone(value));
  }
  async isResetting(site: string) {
    return this.resetting.has(site);
  }
  async setResetting(site: string, value: boolean) {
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
    this.measurements.set(site, [
      ...(this.measurements.get(site) ?? []),
      ...structuredClone(values.map((value) => value.row)),
    ]);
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
  async acquireLease(site: string, name: string, owner: string, _ttl: number) {
    const key = `${site}:${name}`;
    if (this.leases.has(key)) return false;
    this.leases.set(key, owner);
    return true;
  }
  async releaseLease(site: string, name: string, owner: string) {
    if (this.leases.get(`${site}:${name}`) === owner)
      this.leases.delete(`${site}:${name}`);
  }
  async reset(site: string) {
    this.records.delete(site);
    this.measurements.delete(site);
    this.checks.delete(site);
    for (const map of [this.runs, this.results])
      for (const key of map.keys())
        if (key.startsWith(`${site}:`)) map.delete(key);
    this.resetting.delete(site);
  }
}

class FakeJira {
  issues = new Map<string, JiraIssue>();
  notebookProperties = new Map<string, unknown>();
  failNotebookChunk = false;
  failNotebookIndex = false;
  comments = new Map<
    string,
    { id: string; body: unknown; author: { accountType: string } }[]
  >();
  creates = 0;
  writes = 0;
  hiddenSearch = false;
  ambiguousCreate = false;
  rejectedCreate = false;
  ambiguousDelete = false;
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
    if (url.pathname === "/rest/api/3/mypermissions")
      return response({
        permissions: { ADMINISTER: { havePermission: this.admin } },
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
        fields: { project: { id: string }; labels: string[] };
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
        },
        properties: { asfound: data.properties[0].value },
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
      return response(undefined, 201);
    }
    const match = /^\/rest\/api\/3\/issue\/(\d+)(.*)$/.exec(url.pathname);
    if (match) {
      const issue = this.issues.get(match[1]);
      if (!issue) return response(undefined, 404);
      if (match[2].startsWith("/properties/asfound-notebook")) {
        const key = `${issue.id}:${decodeURIComponent(match[2].slice(12))}`;
        if (
          match[2] !== "/properties/asfound-notebook" &&
          this.failNotebookChunk
        )
          return response(undefined, 503);
        if (
          match[2] === "/properties/asfound-notebook" &&
          body?.ready === true &&
          this.failNotebookIndex
        )
          return response(undefined, 503);
        this.notebookProperties.set(key, body);
        return response(undefined, 201);
      }
      if (match[2] === "/properties/asfound-lookback") {
        issue.properties = {
          ...issue.properties,
          "asfound-lookback": body as unknown as LookBackSummary,
        };
        this.writes++;
        return response(undefined, 201);
      }
      if (match[2] === "/comment") {
        const comments = this.comments.get(issue.id) ?? [];
        if (options.method === "POST") {
          const value = {
            id: String(30000 + comments.length),
            body: body?.body,
            author: { accountType: "app" },
          };
          comments.push(value);
          this.comments.set(issue.id, comments);
          return response(value, 201);
        }
        return response({ comments, total: comments.length });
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

async function fixture(mode: SiteSettings["recordsMode"] = "jira") {
  const db = new MemoryNotebook();
  db.settings.set(SITE, { ...SETTINGS, recordsMode: mode });
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  let result;
  for (let i = 0; i < 20; i++) {
    result = await service.createSample(SITE);
    if (result.done) break;
  }
  assert.equal(result?.done, true);
  const failure = (await db.listRecords(SITE)).find(
    (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
  )!;
  return { db, fake, service, issueId: failure.issueId! };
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
  assert.equal(
    fake.issues.get(issueId)!.properties!["asfound-lookback"]!.hash,
    first!.hash,
  );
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
  fake.comments.get(issueId)![0].author.accountType = "atlassian";
  await service.run(SITE, issueId);
  assert.equal(fake.comments.get(issueId)?.length, 2);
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
  const lot = [...fake.issues.values()].find(
    (issue) => (issue.properties?.asfound as LabRecord).kind === "lot",
  )!;
  const links = lot.fields.issuelinks;
  lot.fields.issuelinks = [];
  await assert.rejects(service.run(SITE, issueId), /Missing issue link/);
  lot.fields.issuelinks = links;
  db.measurements.set(SITE, []);
  await assert.rejects(service.run(SITE, issueId), /Finish creating/);
  assert.equal(fake.comments.size, 0);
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

test("fallback keeps full records in SQL and mirrors only failure and lot items", async () => {
  const { service, fake, db, issueId } = await fixture("forge-storage");
  assert.equal(fake.creates, 5);
  assert.equal((await db.listRecords(SITE)).length, 16);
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

test("write-back none preserves SQL and property evidence without a comment", async () => {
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
    service.configure(SITE, SETTINGS, "jira"),
    /software space/,
  );
  fake.projectType = "software";
  await assert.rejects(
    service.configure(SITE, SETTINGS, "forge-storage"),
    /Reset the existing sample/,
  );
  assert.equal((await db.getSettings(SITE))?.recordsMode, "jira");
});

test("configuration and look-back share the setup/reset lease", async () => {
  const { service, db, issueId } = await fixture();
  await db.acquireLease(SITE, "sample", "setup", 300);
  await assert.rejects(service.configure(SITE, SETTINGS, "jira"), /running/);
  await assert.rejects(service.run(SITE, issueId), /running/);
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
  test(`Forge and actual remote store produce the same ${policy} hash`, () => {
    const store = new LabStore(":memory:");
    try {
      const lab = store.labFor(SITE);
      const failure = {
        ...SAMPLE_FAILURE,
        dateSource: "Jira calibration property",
      };
      const calibration = {
        id: "failure",
        ...failure,
        link: "relative" as const,
        result: "fail" as const,
        adjusted: false,
      };
      const forge = reportForCalibration(lab, calibration, policy);
      const remote = store.recordFailure(SITE, "LAB-1", failure, policy).report;
      assert.equal(forge.hash, remote.hash);
      assert.deepEqual(forge.results, remote.results);
    } finally {
      store.close();
    }
  });
}

test("all seeded records carry the sample label only at the Jira boundary", () => {
  assert.equal(SAMPLE_LABEL, "asfound-sample-v1");
  assert.equal(sampleRecords().length, 16);
});

function exportedNotebook(fake: FakeJira, issueId: string) {
  const index = fake.notebookProperties.get(`${issueId}:asfound-notebook`) as {
    version: number;
    ready: boolean;
    revision: string;
    chunks: string[];
  };
  assert.equal(index.version, 1);
  assert.equal(index.ready, true);
  const content = index.chunks
    .map((key, position) => {
      const chunk = fake.notebookProperties.get(`${issueId}:${key}`) as {
        version: number;
        revision: string;
        index: number;
        data: string;
      };
      assert.deepEqual(
        [chunk.version, chunk.revision, chunk.index],
        [1, index.revision, position],
      );
      assert.equal(key, `asfound-notebook-${index.revision}-${position}`);
      assert(Buffer.byteLength(JSON.stringify(chunk), "utf8") <= 24 * 1024);
      return chunk.data;
    })
    .join("");
  const payload = JSON.parse(content) as {
    settings: SiteSettings;
    records: MappedRecord[];
    measurements: Measurement[];
    checks: InterimCheck[];
  };
  assert.equal(content, canonical(payload));
  assert.equal(
    createHash("sha256").update(content).digest("hex"),
    index.revision,
  );
  return { index, payload };
}

test("only a fully created sample publishes hash-bound SQL evidence on every mapped calibration", async () => {
  const db = new MemoryNotebook();
  const fake = new FakeJira();
  const service = new LabService(db, new Jira(fake.transport));
  for (let i = 0; i < sampleRecords().length; i++) {
    assert.equal((await service.createSample(SITE)).done, false);
    assert(
      [...fake.notebookProperties.values()].every(
        (value) => (value as { ready?: boolean }).ready !== true,
      ),
    );
  }
  assert.equal((await service.createSample(SITE)).done, true);
  for (const entry of await db.listRecords(SITE)) {
    if (entry.record.kind !== "calibration") continue;
    const { payload } = exportedNotebook(fake, entry.issueId!);
    assert.deepEqual(payload.settings, SETTINGS);
    assert.deepEqual(
      payload.records,
      JSON.parse(JSON.stringify(await db.listRecords(SITE))),
    );
    assert.deepEqual(payload.measurements, sampleLab().measurements);
    assert.deepEqual(payload.checks, sampleLab().checks);
  }
});

test("fallback transport exports full unmirrored instruments and calibration records", async () => {
  const { fake, db, issueId } = await fixture("forge-storage");
  const { payload } = exportedNotebook(fake, issueId);
  assert.equal(payload.settings.recordsMode, "forge-storage");
  assert.equal(payload.records.length, 16);
  assert.equal(payload.records.filter((entry) => entry.issueId).length, 5);
  assert.deepEqual(
    payload.records,
    JSON.parse(JSON.stringify(await db.listRecords(SITE))),
  );
});

test("settings invalidate before SQL writes and publish the new policy and write-back mode", async () => {
  const { fake, db, service, issueId } = await fixture();
  const before = exportedNotebook(fake, issueId).index;
  const save = db.saveSettings.bind(db);
  db.saveSettings = async (site, settings) => {
    assert.deepEqual(
      fake.notebookProperties.get(`${issueId}:asfound-notebook`),
      { version: 1, ready: false },
    );
    await save(site, settings);
  };
  await service.configure(
    SITE,
    { ...SETTINGS, policy: "linear", writeBack: "none" },
    "jira",
  );
  const after = exportedNotebook(fake, issueId);
  assert.notEqual(after.index.revision, before.revision);
  assert.deepEqual(after.payload.settings, {
    ...SETTINGS,
    policy: "linear",
    writeBack: "none",
  });
  for (const key of before.chunks)
    assert(fake.notebookProperties.has(`${issueId}:${key}`));
});

test("a failed chunk or index write leaves no readable old revision and retries recover", async () => {
  for (const failure of ["failNotebookChunk", "failNotebookIndex"] as const) {
    const { fake, db, service, issueId } = await fixture();
    fake[failure] = true;
    await assert.rejects(
      service.configure(SITE, { ...SETTINGS, policy: "bounded" }, "jira"),
      /503/,
    );
    assert.equal((await db.getSettings(SITE))?.policy, "bounded");
    const calibrations = (await db.listRecords(SITE)).filter(
      (entry) => entry.record.kind === "calibration",
    );
    for (const entry of calibrations)
      assert.deepEqual(
        fake.notebookProperties.get(`${entry.issueId}:asfound-notebook`),
        { version: 1, ready: false },
      );
    fake[failure] = false;
    await service.configure(SITE, { ...SETTINGS, policy: "bounded" }, "jira");
    assert.equal(
      exportedNotebook(fake, issueId).payload.settings.policy,
      "bounded",
    );
  }
});

test("reset invalidates the notebook before deleting SQL rows and keeps it blocked through completion", async () => {
  const { fake, db, service, issueId } = await fixture();
  const setResetting = db.setResetting.bind(db);
  db.setResetting = async (site, value) => {
    assert.deepEqual(
      fake.notebookProperties.get(`${issueId}:asfound-notebook`),
      { version: 1, ready: false },
    );
    await setResetting(site, value);
  };
  let done = false;
  for (let i = 0; i < 20 && !done; i++)
    done = (await service.resetSample(SITE)).done;
  assert.equal(done, true);
  assert.deepEqual(fake.notebookProperties.get(`${issueId}:asfound-notebook`), {
    version: 1,
    ready: false,
  });
});

test("an incomplete notebook cannot republish on settings save or an interrupted final setup write", async () => {
  const { fake, db, service, issueId } = await fixture();
  db.checks.set(SITE, []);
  await service.configure(SITE, SETTINGS, "jira");
  assert.deepEqual(fake.notebookProperties.get(`${issueId}:asfound-notebook`), {
    version: 1,
    ready: false,
  });
  const putChecks = db.putChecks.bind(db);
  db.putChecks = async () => {
    throw new Error("SQL check write interrupted");
  };
  await assert.rejects(
    service.createSample(SITE),
    /SQL check write interrupted/,
  );
  assert.deepEqual(fake.notebookProperties.get(`${issueId}:asfound-notebook`), {
    version: 1,
    ready: false,
  });
  db.putChecks = putChecks;
  await service.createSample(SITE);
  exportedNotebook(fake, issueId);
});

test("notebook chunks fit the serialized UTF8 property limit with multibyte and escaped data", async () => {
  const { fake, db, service, issueId } = await fixture("forge-storage");
  const rows = await db.listMeasurements(SITE);
  db.measurements.set(
    SITE,
    rows.map((row) => ({ ...row, customer: '測定🧪"\\\n'.repeat(100) })),
  );
  await service.configure(
    SITE,
    { ...SETTINGS, recordsMode: "forge-storage" },
    "forge-storage",
  );
  const { index, payload } = exportedNotebook(fake, issueId);
  assert(index.chunks.length > 3);
  assert.deepEqual(payload.measurements, await db.listMeasurements(SITE));
  const writes = fake.requests.filter(
    (request) =>
      request.method === "PUT" &&
      request.path.includes("/properties/asfound-notebook"),
  );
  assert(writes.at(-1)?.path.endsWith("/properties/asfound-notebook"));
});

test("failed invalidation stops settings and reset before SQL mutation", async () => {
  const { fake, db, issueId } = await fixture();
  const service = new LabService(
    db,
    new Jira(async (path, options) => {
      if (path.endsWith("/properties/asfound-notebook"))
        return { status: 403, ok: false, text: async () => "" };
      return fake.transport(path, options);
    }),
  );
  const before = exportedNotebook(fake, issueId).index;
  await assert.rejects(
    service.configure(SITE, { ...SETTINGS, policy: "linear" }, "jira"),
    /403/,
  );
  assert.deepEqual(await db.getSettings(SITE), SETTINGS);
  await assert.rejects(service.resetSample(SITE), /403/);
  assert.equal(await db.isResetting(SITE), false);
  assert.equal((await db.listRecords(SITE)).length, 16);
  assert.deepEqual(exportedNotebook(fake, issueId).index, before);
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

test("trusted revision registration brackets SQL mutation and precedes every ready index", async () => {
  const { fake, db, issueId } = await fixture();
  const registrations: (string | null)[] = [];
  const save = db.saveSettings.bind(db);
  db.saveSettings = async (site, settings) => {
    assert.deepEqual(registrations, [null]);
    await save(site, settings);
  };
  const service = new LabService(
    db,
    new Jira(fake.transport),
    async (site, projectId, revision) => {
      assert.equal(site, SITE);
      assert.equal(projectId, SETTINGS.projectId);
      registrations.push(revision);
      if (revision !== null) {
        assert.deepEqual(
          fake.notebookProperties.get(`${issueId}:asfound-notebook`),
          { version: 1, ready: false },
        );
        assert.equal((await db.getSettings(SITE))?.policy, "bounded");
        const chunks = [...fake.notebookProperties.entries()].filter(
          ([key, value]) =>
            key.startsWith(`${issueId}:asfound-notebook-${revision}-`) &&
            typeof value === "object",
        );
        assert(chunks.length > 0);
      }
    },
  );
  await service.configure(SITE, { ...SETTINGS, policy: "bounded" }, "jira");
  assert.deepEqual(registrations, [
    null,
    exportedNotebook(fake, issueId).index.revision,
  ]);
});

test("failed trust invalidation or revision registration leaves the notebook fail closed", async () => {
  for (const failAt of ["invalidate", "publish"]) {
    const { fake, db, issueId } = await fixture();
    const service = new LabService(
      db,
      new Jira(fake.transport),
      async (_site, _projectId, revision) => {
        if ((revision === null) === (failAt === "invalidate"))
          throw new Error("Remote registration unavailable");
      },
    );
    await assert.rejects(
      service.configure(SITE, { ...SETTINGS, policy: "linear" }, "jira"),
      /registration unavailable/,
    );
    if (failAt === "invalidate") {
      assert.deepEqual(await db.getSettings(SITE), SETTINGS);
      exportedNotebook(fake, issueId);
    } else {
      assert.equal((await db.getSettings(SITE))?.policy, "linear");
      assert.deepEqual(
        fake.notebookProperties.get(`${issueId}:asfound-notebook`),
        { version: 1, ready: false },
      );
    }
  }
});

test("project changes revoke the previous trusted export even when no records remain", async () => {
  const db = new MemoryNotebook();
  db.settings.set(SITE, { ...SETTINGS, projectId: "99999" });
  const fake = new FakeJira();
  const registrations: [string, string | null][] = [];
  const service = new LabService(
    db,
    new Jira(fake.transport),
    async (_site, projectId, revision) => {
      registrations.push([projectId, revision]);
    },
  );
  await service.configure(SITE, SETTINGS, "jira");
  assert.deepEqual(registrations, [
    ["99999", null],
    [SETTINGS.projectId, null],
  ]);
});

test("sample creation and reset revoke trust before SQL observations or reset state change", async () => {
  const { fake, db, issueId } = await fixture();
  const registrations: (string | null)[] = [];
  const service = new LabService(
    db,
    new Jira(fake.transport),
    async (_site, _projectId, revision) => {
      registrations.push(revision);
    },
  );
  const putMeasurements = db.putMeasurements.bind(db);
  db.putMeasurements = async (site, rows) => {
    assert.deepEqual(registrations, [null]);
    await putMeasurements(site, rows);
  };
  await service.createSample(SITE);
  assert.deepEqual(registrations, [
    null,
    exportedNotebook(fake, issueId).index.revision,
  ]);
  registrations.length = 0;
  const setResetting = db.setResetting.bind(db);
  db.setResetting = async (site, resetting) => {
    assert.deepEqual(registrations, [null]);
    await setResetting(site, resetting);
  };
  await service.resetSample(SITE);
  assert.deepEqual(registrations, [null]);
});

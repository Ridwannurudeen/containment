import assert from "node:assert/strict";
import { test } from "node:test";
import type { LookBackReport } from "../../shared/engine.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import type {
  EvidenceConfirmer,
  EvidencePostClaim,
  EvidenceRendererInput,
  MappedRecord,
} from "../src/database.ts";
import { renderEvidenceComment } from "../src/evidence-comment.ts";
import {
  handoffProperties,
  handoffReceipt,
  type EvidenceHandoff,
} from "../src/evidence-handoff.ts";
import { Jira, JiraError, type JiraIssue } from "../src/jira.ts";
import { createLabResolver } from "../src/index.ts";
import { authorizeLabRead, EvidenceUnavailable } from "../src/read-auth.ts";
import type { SiteSettings } from "../src/records.ts";
import { LabService, legacyResetGeneration, sampleRecords, type LabSnapshot } from "../src/service.ts";

const site = "fictional-site";
const denied = { message: "The requested evidence is unavailable." };
type Notebook = ConstructorParameters<typeof LabService>[0];

async function fixture() {
  const sample = SAMPLES["mass-v3"];
  const settings: SiteSettings = {
    projectId: "100",
    issueTypeId: "101",
    linkTypeId: "102",
    policy: "step",
    writeBack: "none",
    recordsMode: "forge-storage",
  };
  const records = sampleRecords(sample).map((record, i) => ({
    record,
    issueId: String(200 + i),
    issueKey: `LAB-${i + 1}`,
    ready: true,
  }));
  const issueId = records.find(
    (r) => r.record.data.id === sample.failureId,
  )!.issueId;
  const items = new Map<string, JiraIssue>(
    records.map(({ issueId: id, issueKey, record }) => [
      id,
      {
        id,
        key: issueKey,
        fields: {
          project: { id: settings.projectId },
          labels: [],
          status: { name: "Open" },
          issuelinks: [],
        },
        properties: { asfound: record },
      },
    ]),
  );
  const runs: LookBackReport[] = [];
  const inputs: EvidenceRendererInput[] = [];
  const confirmers: EvidenceConfirmer[] = [];
  const claims: EvidencePostClaim[] = [];
  const properties = new Map<string, unknown>();
  const comments = new Map<string, unknown>();
  const requests: string[] = [];
  const state = { locked: false, writes: 0, status: 200, rateLimitPath: "" };
  const db: Partial<Notebook> & Pick<Notebook, "listRecords"> = {
    async acquireLease() {
      state.locked = true;
      return true;
    },
    async releaseLease() {
      state.locked = false;
    },
    async isResetting() {
      return false;
    },
    async getSampleOperation() {
      return undefined;
    },
    async isSampleCreating() {
      return false;
    },
    async getSettings() {
      return settings;
    },
    async listRecords() {
      return records;
    },
    async lotCustomerConflicts() {
      return new Map();
    },
    async listMeasurements() {
      return sample.lab().measurements;
    },
    async listChecks() {
      return sample.lab().checks ?? [];
    },
    async listRuns() {
      return runs;
    },
    async listEvidenceInputs() {
      return inputs;
    },
    async listEvidenceConfirmers() {
      return confirmers;
    },
    async listEvidenceClaims() {
      return claims;
    },
    async listRunComments() {
      return [];
    },
    async getRun(_site, _issue, hash) {
      const report = runs.find((entry) => entry.hash === hash);
      return report && { report };
    },
    async getEvidenceInput(_site, _issue, hash, receipt) {
      const input = inputs.find(
        (entry) => entry.hash === hash && entry.receipt === receipt,
      );
      return input && { headline: input.headline, evidence: input.evidence };
    },
    async putResults() {
      state.writes++;
    },
    async saveRun() {
      state.writes++;
    },
  };
  const app = new Jira(async (path, { method }) => {
    if (method !== "GET") state.writes++;
    const id = /^\/rest\/api\/3\/issue\/(\d+)/.exec(path)?.[1];
    assert(
      id &&
        !path.includes("/comment") &&
        !path.includes("properties=asfound-evidence"),
    );
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(items.get(id)),
    };
  });
  const user = new Jira(async (path, { method }) => {
    requests.push(path);
    assert.equal(method, "GET");
    if (state.rateLimitPath && path.includes(state.rateLimitPath)) return {
      ok: false,
      status: 429,
      headers: new Headers({ "Retry-After": "17" }),
      text: async () => "Private Jira response",
    };
    const url = new URL(path, "https://example.invalid");
    const id = url.pathname.split("/")[5];
    const keys = url.searchParams.get("properties")?.split(",") ?? [];
    let response: unknown;
    if (url.pathname.endsWith("/mypermissions"))
      response = { permissions: { BROWSE_PROJECTS: { havePermission: true } } };
    else if (url.pathname.endsWith("/properties"))
      response = { keys: [...properties.keys()].map((key) => ({ key })) };
    else if (url.pathname.includes("/comment/"))
      response = comments.get(url.pathname.split("/").at(-1)!);
    else if (keys[0]?.startsWith("asfound-evidence-"))
      response = {
        id,
        fields: items.get(id)?.fields,
        properties: Object.fromEntries(
          keys.map((key) => [key, properties.get(key)]),
        ),
      };
    else response = items.get(id);
    const status = response === undefined ? 404 : url.pathname.endsWith("/properties") ? 200 : state.status;
    return {
      ok: status === 200,
      status,
      text: async () => JSON.stringify(response),
    };
  });
  const service = new LabService(db as Notebook, app, sample);
  const access = {
    ...(await authorizeLabRead(db, user, site, settings, issueId)),
    jira: user,
  };
  const view = await service.panelUnderLease(site, issueId);
  const report = view.report!;
  const { hash } = report;
  const addInput = (text: string, confirmedBy: string, sourceId = issueId) => {
    const input = {
      headline: "Remote",
      evidence: `${text}\nlook-back ${hash}`,
    };
    const payload: EvidenceHandoff = {
      version: 1,
      issueId: sourceId,
      hash,
      revision: "a".repeat(64),
      body: renderEvidenceComment({ ...input, confirmedBy }),
    };
    const receipt = handoffReceipt(payload);
    for (const { key, value } of handoffProperties(payload))
      properties.set(key, value);
    inputs.push({ hash, receipt, ...input });
    confirmers.push({ hash, accountId: confirmedBy });
    return { input, receipt, payload };
  };
  requests.length = 0;
  return {
    service,
    db,
    access,
    hash,
    issueId,
    report,
    view,
    items,
    records,
    state,
    inputs,
    runs,
    confirmers,
    claims,
    comments,
    properties,
    requests,
    addInput,
  };
}

test("the panel sizes only reproducible runs and exact caller-visible handoffs", async () => {
  const f = await fixture();
  const { service, issueId, hash, access, report } = f;
  const old = {
    ...report,
    hash: "b".repeat(64),
    assumptions: ["old private data"],
  };
  f.runs.push(report, old, f.view.reports!.linear);
  const { input, receipt } = f.addInput("v".repeat(150_000), "visible");
  f.addInput("h".repeat(150_000), "hidden");
  f.inputs[1].evidence += "SQL only";
  f.addInput("other item", "wrong-item", "999");
  f.confirmers.push({ hash: old.hash, accountId: "private" });
  const panel = await service.panel(site, issueId, access);
  assert.deepEqual(
    panel.evidence.map((entry) => entry.hash).sort(),
    [hash, f.view.reports!.linear.hash].sort(),
  );
  const entry = panel.evidence.find((item) => item.hash === hash)!;
  assert.equal(entry.inputs.length, 1);
  assert.equal(entry.inputs[0].shortened, undefined);
  assert.deepEqual(entry.inputs[0], input);
  assert.deepEqual(entry.confirmers, ["visible"]);
  assert.equal(
    await service.storedComputed(site, issueId, hash, access),
    entry.computed,
  );
  assert.deepEqual(
    await service.storedInput(site, issueId, hash, receipt, access),
    input,
  );
  await assert.rejects(
    service.storedComputed(site, issueId, old.hash, access),
    denied,
  );
  for (const hidden of f.inputs.slice(1))
    await assert.rejects(
      service.storedInput(site, issueId, hash, hidden.receipt, access),
      denied,
    );
});

const rateLimited = {
  message: "Jira reached its rate limit (HTTP 429). Wait at least 17 seconds before retrying.",
  status: 429,
  retryAfterSeconds: 17,
};

test("panel and expansion preserve rate-limit guidance on chunked historical handoffs", async () => {
  const f = await fixture();
  const { receipt, payload } = f.addInput("v".repeat(35_000), "visible");
  f.addInput("later input", "second");
  f.state.rateLimitPath = handoffProperties(payload).find(({ key }) => key.endsWith("-0"))!.key;
  await assert.rejects(f.service.panel(site, f.issueId, f.access), rateLimited);
  assert(f.requests.at(-1)?.includes(f.state.rateLimitPath));
  f.requests.length = 0;
  await assert.rejects(f.service.storedInput(site, f.issueId, f.hash, receipt, f.access), rateLimited);
  assert.equal(f.requests.length, 2);
});

test("a rate-limited acknowledged comment stops panel evidence assembly", async () => {
  const f = await fixture();
  f.confirmers.push({ hash: f.hash, accountId: "confirmed" });
  f.claims.push({ hash: f.hash, owner: "owner", commentId: "55" });
  f.state.rateLimitPath = "/comment/55";
  await assert.rejects(f.service.panel(site, f.issueId, f.access), rateLimited);
  assert(f.requests.at(-1)?.endsWith("/comment/55"));
});

test("a temporary Jira response cannot look like complete stored evidence", async () => {
  const handoff = await fixture();
  handoff.addInput("retryable context", "visible");
  handoff.state.status = 503;
  await assert.rejects(handoff.service.panel(site, handoff.issueId, handoff.access), /could not verify stored evidence/);

  const comment = await fixture();
  comment.confirmers.push({ hash: comment.hash, accountId: "visible" });
  comment.claims.push({ hash: comment.hash, owner: "owner", commentId: "55" });
  comment.comments.set("55", { id: "55", body: renderEvidenceComment({
    headline: "Run", evidence: `look-back ${comment.hash}`, confirmedBy: "visible",
  }) });
  comment.state.status = 503;
  await assert.rejects(comment.service.panel(site, comment.issueId, comment.access), /could not verify stored evidence/);
});

test("a rate-limited handoff manifest stops sibling chunk reads and later batches", async () => {
  const f = await fixture();
  const receipts = Array.from({ length: 10 }, (_, i) =>
    f.addInput(`${i} ${"v".repeat(35_000)}`, "visible").receipt,
  ).sort();
  f.state.rateLimitPath = receipts[0];
  await assert.rejects(f.service.panel(site, f.issueId, f.access), rateLimited);
  await new Promise<void>((complete) => setImmediate(complete));
  assert.deepEqual(f.requests, [
    `/rest/api/3/issue/${f.issueId}/properties`,
    ...receipts.slice(0, 4).map((receipt) =>
      `/rest/api/3/issue/${f.issueId}?fields=project&properties=asfound-evidence-${receipt}`,
    ),
  ]);
});

test("a request verifies a bounded page when 50 chunked handoffs match", async () => {
  const f = await fixture();
  const expected = new Map<number, string>();
  for (let i = 0; i < 50; i++) {
    const { input, payload } = f.addInput(`${i} ${"v".repeat(35_000)}`, "visible");
    assert.equal(handoffProperties(payload).length, 3);
    expected.set(i, input.evidence);
  }
  f.inputs.push({ hash: f.hash, receipt: "a".repeat(64), headline: "Private", evidence: "SQL only" });
  let cursor: string | undefined;
  let pages = 0;
  do {
    f.requests.length = 0;
    const panel = await f.service.panel(site, f.issueId, f.access, cursor);
    const inputs = panel.evidence[0].inputs;
    assert.equal(inputs.length, pages < 6 ? 8 : 2);
    assert.equal(f.requests.length, 1 + 2 * inputs.length);
    assert(f.requests.length * 250 <= 4250, "250 ms/request scenario stays inside the page budget");
    for (const input of inputs) {
      const id = Number.parseInt(input.evidence, 10);
      assert(expected.get(id)?.startsWith(input.evidence));
      assert(expected.delete(id));
    }
    cursor = panel.evidenceCursor;
    pages++;
  } while (cursor && pages <= 7);
  assert.equal(pages, 7);
  assert.equal(cursor, undefined);
  assert.equal(expected.size, 0);
});

test("a slow historical page stops scheduling proof reads after the deadline", async (t) => {
  const f = await fixture();
  const { receipt } = f.addInput("visible input", "visible");
  let resolve!: (receipts: string[]) => void;
  let start!: () => void;
  const listing = new Promise<string[]>((complete) => { resolve = complete; });
  const started = new Promise<void>((complete) => { start = complete; });
  f.access.jira.evidenceReceipts = () => {
    start();
    return listing;
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const resolver = createLabResolver({
    db: f.db,
    readDb: f.db,
    service: f.service,
    readService: f.service,
    user: f.access.jira,
    appContext: () => ({}),
    containment: { async snapshot() { return { holds: [], notices: [] }; } },
  } as unknown as Parameters<typeof createLabResolver>[0]);
  const panel = (payload?: Record<string, unknown>) => resolver(
    { call: { functionKey: "panelSnapshot", payload }, context: { cloudId: site, extension: { issue: { id: f.issueId } } } },
    { principal: { accountId: "ordinary-reader" } },
  );
  // Fail promptly if initial resolution attempts to list receipts.
  const initial = await Promise.race([panel(), started.then(() => "listed receipts")]);
  assert.notEqual(initial, "listed receipts");
  assert.partialDeepStrictEqual(initial, {
    ok: true, value: { report: { hash: f.hash }, evidence: [], evidenceCursor: `0.${f.view.revision}` },
  });
  f.requests.length = 0;
  const pending = panel({ evidenceCursor: `0.${f.view.revision}` });
  await started;
  t.mock.timers.tick(8_000);
  assert.partialDeepStrictEqual(await pending, { ok: false });
  resolve([receipt]);
  await new Promise<void>((complete) => setImmediate(complete));
  assert.equal(f.requests.some((path) => path.includes("asfound-evidence-")), false);
  assert.partialDeepStrictEqual(await panel({ evidenceCursor: `0.${f.view.revision}` }), {
    ok: true, value: { evidence: [{ hash: f.hash }] },
  });
});

test("a missing, inaccessible or changed source never reveals text, metadata or existence", async () => {
  const f = await fixture();
  const { service, issueId, hash, access, properties, state } = f;
  const { receipt, payload } = f.addInput("private", "private-confirmer");
  const key = handoffProperties(payload)[0].key;
  for (const reason of ["changed", "missing", "denied", "unavailable"]) {
    state.status =
      reason === "denied" ? 403 : reason === "unavailable" ? 404 : 200;
    properties.set(
      key,
      reason === "changed"
        ? { ...payload, revision: "c".repeat(64) }
        : reason === "missing"
          ? undefined
          : payload,
    );
    assert.deepEqual((await service.panel(site, issueId, access)).evidence, []);
    await assert.rejects(
      service.storedInput(site, issueId, hash, receipt, access),
      denied,
    );
  }
  await assert.rejects(
    service.storedInput(site, issueId, hash, "d".repeat(64), access),
    denied,
  );
  await assert.rejects(
    service.storedComputed(site, issueId, hash, access),
    denied,
  );
});

test("the stored hash alone cannot authorize different computed text or a retired failure", async () => {
  const f = await fixture();
  const { service, issueId, hash, access, records, report } = f;
  f.runs.push({ ...report, assumptions: ["private stored assumption"] });
  assert.deepEqual((await service.panel(site, issueId, access)).evidence, []);
  await assert.rejects(
    service.storedComputed(site, issueId, hash, access),
    denied,
  );
  f.runs[0] = report;
  const { receipt } = f.addInput("retired evidence", "prior-reader");
  f.requests.length = 0;
  const failure = records.find((entry) => entry.issueId === issueId)!.record;
  assert(failure.kind === "calibration");
  failure.data.result = "pass";
  assert.deepEqual((await service.panel(site, issueId, access)).evidence, []);
  await assert.rejects(
    service.storedComputed(site, issueId, hash, access),
    denied,
  );
  await assert.rejects(
    service.storedInput(site, issueId, hash, receipt, access),
    denied,
  );
  assert.equal(f.requests.length, 0);
});

test("only persisted confirmers on a caller-visible acknowledged comment for the current hash appear", async () => {
  const f = await fixture();
  const { service, issueId, hash, access, comments } = f;
  const body = renderEvidenceComment({
    headline: "Run",
    evidence: `look-back ${hash}`,
    confirmedBy: "seen",
  });
  f.confirmers.push(
    { hash, accountId: "seen" },
    { hash, accountId: "private" },
  );
  f.claims.push({ hash, owner: "owner", commentId: "55" });
  comments.set("55", { id: "55", body });
  assert.deepEqual((await service.panel(site, issueId, access)).evidence, [
    { hash, inputs: [], confirmers: ["seen"] },
  ]);
  assert.deepEqual(f.requests, [
    `/rest/api/3/issue/${issueId}/properties`,
    `/rest/api/3/issue/${issueId}/comment/55`,
  ]);
  for (const value of [
    undefined,
    { id: "77", body },
    {
      id: "55",
      body: renderEvidenceComment({
        headline: "Old",
        evidence: `look-back ${"c".repeat(64)}`,
        confirmedBy: "seen",
      }),
    },
  ]) {
    comments.set("55", value);
    assert.deepEqual((await service.panel(site, issueId, access)).evidence, []);
  }
});

test("all evidence reads verify the exact snapshot and reject mappings hidden during assembly", async () => {
  const f = await fixture();
  const { service, issueId, hash, access, records, items } = f;
  f.runs.push(f.report);
  const { receipt } = f.addInput("trusted", "reader");
  const hidden = { ...records[0], issueId: "999" };
  items.set(hidden.issueId, {
    ...items.get(records[0].issueId)!,
    id: hidden.issueId,
  });
  records[0] = hidden;
  f.state.status = 403;
  await assert.rejects(service.panel(site, issueId, access), denied);
  await assert.rejects(
    service.storedComputed(site, issueId, hash, access),
    denied,
  );
  await assert.rejects(
    service.storedInput(site, issueId, hash, receipt, access),
    denied,
  );
  assert.equal(f.state.locked, false);
});

test("admin look-back verifies under the sample lease before publishing or saving", async () => {
  const f = await fixture();
  let verified = false;
  await assert.rejects(
    f.service.run(site, f.issueId, async (value) => {
      assert(f.state.locked);
      assert.equal(value.records.length, f.records.length);
      verified = true;
      throw new EvidenceUnavailable();
    }),
    denied,
  );
  assert(verified);
  assert.equal(f.state.locked, false);
  assert.equal(f.state.writes, 0);
});

test("sample reset reauthorizes the full saved mapping under lease before writing", async () => {
  const f = await fixture();
  let verified = false;
  const verify = async (settings: SiteSettings, records: MappedRecord[]) => {
    assert(f.state.locked);
    assert.equal(settings.projectId, "100");
    assert.deepEqual(records, f.records);
    verified = true;
    throw new EvidenceUnavailable();
  };
  await assert.rejects(f.service.resetSample(
    site, { generation: legacyResetGeneration(f.records) }, verify,
  ), denied);
  assert(verified);
  assert.equal(f.state.locked, false);
  assert.equal(f.state.writes, 0);
});

for (const operation of ["saveRecord", "saveMeasurements"] as const) {
  test(`${operation} checks lease-held evidence before validation and native writes`, async () => {
    for (const stop of [1, 2, 3]) {
      const { state, view, service, records } = await fixture();
      const record = records.find(
        (entry) => entry.record.kind === "instrument",
      )!.record;
      let verified = 0;
      const verify = async (value: LabSnapshot) => {
        assert(state.locked);
        assert.equal(value.revision, view.revision);
        if (++verified === stop) throw new EvidenceUnavailable();
      };
      const revision = stop === 1 ? "f".repeat(64) : view.revision;
      await assert.rejects(
        operation === "saveRecord"
          ? service.saveRecord(site, revision, record, undefined, verify)
          : service.saveMeasurements(
              site,
              revision,
              [view.lab.measurements[0]],
              verify,
            ),
        denied,
      );
      assert.equal(verified, stop);
      assert.equal(state.locked, false);
      assert.equal(state.writes, 0);
    }
  });
}

test("unreadable linked events add no candidate, identifier or skipped count", async () => {
  const f = await fixture();
  const standard = f.records.find(
    (entry) => entry.record.data.id === f.report.failure.instrumentId,
  )!;
  f.items
    .get(standard.issueId)!
    .fields.issuelinks.push(
      { type: { id: "102" }, inwardIssue: { id: "901" } },
      { type: { id: "102" }, inwardIssue: { id: "902" } },
    );
  const result = await f.service.investigationContext(
    site,
    f.issueId,
    async (id) => {
      if (id === "901" || id === "902")
        throw new JiraError(id === "901" ? 403 : 404, `Private event ${id}`);
      return f.items.get(id)!;
    },
  );
  assert.deepEqual(result, { onsetCandidates: [], checkProposals: [] });
});

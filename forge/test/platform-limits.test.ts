import assert from "node:assert/strict";
import { test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { FIXTURE_HOLD_LOT } from "../src/containment.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import type { CaseReview, CaseView } from "../src/case-import.ts";
import { Jira, type JiraTransport } from "../src/jira.ts";
import { createFreshSpace } from "../src/space-create.ts";
import { MemorySql as CaseReviewMemorySql, createReviewWorld, type ReviewWorld } from "./case-review-fixture.ts";
import {
  ContractRecorder,
  PLATFORM_LIMITS,
  assertContractClean,
  assertProjectPageNavigation,
  contractRouter,
  jiraViolation,
  rovoPayload,
} from "./platform-contract.ts";
import {
  createWorld,
  LINK_TYPE_ID,
  MemorySql as SetupMemorySql,
  MEMBER_ACCOUNT,
  PROJECT_ID,
  response,
  SITE,
  TASK_ISSUE_TYPE_ID,
  type ResolverReply,
  type World,
  type WorldOptions,
} from "./setup-world.ts";

const WORLD_OPTIONS: WorldOptions = {
  fixture: "team-managed-workflow.json",
  projectId: PROJECT_ID,
  issueTypeId: TASK_ISSUE_TYPE_ID,
  projectShape: "standard",
  linkShape: "standard",
  releaseStatus: "Done",
  payloadShape: "string",
};

const JSON_HEADERS = {
  Accept: "application/json",
  "Content-Type": "application/json",
};

async function createIssue(world: World, labels: string[]): Promise<string> {
  const created = await world.userTransport("/rest/api/3/issue", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      fields: {
        project: { id: PROJECT_ID },
        issuetype: { id: TASK_ISSUE_TYPE_ID },
        summary: "Contract probe",
        labels,
      },
    }),
  });
  assert.equal(created.status, 201);
  return (JSON.parse(await created.text()) as { id: string }).id;
}

async function prepareConfiguredWorld(world: World): Promise<void> {
  let prepared: ResolverReply | undefined;
  for (let attempt = 0; attempt < 12; attempt++) {
    prepared = await world.invokeAdmin("prepareStorage");
    if (prepared.ok) break;
  }
  assert.equal(prepared?.ok, true, prepared?.error);
  const boot = await world.invokeAdmin("bootstrap");
  assert.equal(boot.ok, true, boot.error);
  const saved = await world.invokeAdmin("saveSettings", {
    settingsVersion: boot.value!.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  assert.equal(saved.ok, true, saved.error);
}

type Progress = { done?: unknown; operation?: unknown; value?: unknown };

async function finishCreate(world: World, first: ResolverReply): Promise<void> {
  let created = first;
  assert.equal(created.ok, true, created.error);
  let steps = 0;
  while ((created.value as Progress | undefined)?.done !== true) {
    const operation = (created.value as Progress | undefined)?.operation;
    assert.equal(typeof operation, "string", `create progress without an operation: ${JSON.stringify(created.value)}`);
    created = await world.invokeAdmin("createSample", { operation });
    assert.equal(created.ok, true, created.error);
    steps++;
    assert.ok(steps < 100, "sample create finishes");
  }
}

async function createSample(world: World, sample: "mass-v3" | "thermal" = "mass-v3"): Promise<void> {
  const first = await world.invokeAdmin("createSample", { sample, projectId: PROJECT_ID });
  await finishCreate(world, first);
}

async function guidedSetup(world: World): Promise<void> {
  await prepareConfiguredWorld(world);
  await createSample(world, "mass-v3");
  const boot = await world.invokeAdmin("bootstrap");
  assert.equal(boot.ok, true, boot.error);
  const generation = (boot.value!.sample as { generation?: unknown }).generation;
  assert.equal(typeof generation, "string");
  const installed = await world.invokeAdmin("installReleaseGate");
  assert.equal(installed.ok, true, installed.error);
  const verified = await world.invokeAdmin("verifyReleaseGate", {
    generation,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    releaseStatus: "Done",
  });
  assert.equal(verified.ok, true, verified.error);
  const selfTest = await world.invokeAdmin("selfTest");
  assert.equal(selfTest.ok, true, selfTest.error);
}

async function recordsOf(world: World) {
  const records = await world.db.listRecords(SITE);
  const failure = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.id === SAMPLES["mass-v3"].failureId,
  );
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(failure?.issueId, "failed calibration is mapped");
  assert.ok(lot?.issueId, "held lot is mapped");
  return { failure, lot };
}

async function memberPanel(world: World, issueId: string) {
  const reply = await world.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: issueId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(reply.ok, true, reply.error);
  return reply.value as unknown as {
    revision: string;
    report: { hash: string };
    lab: { measurements: Array<Record<string, unknown> & { id: string; value: number }> };
  };
}

async function attempt<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() };
  } catch (error: unknown) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

test("platform contract lists every proven limit with its source", () => {
  for (const key of [
    "jiraSearchProperties",
    "forgeSqlBoundLimit",
    "rovoActionExtraKeys",
    "routerProjectKey",
  ] as const) {
    assert.equal(PLATFORM_LIMITS[key].status, "live-observed");
    assert.ok(PLATFORM_LIMITS[key].source.length > 0);
  }
  for (const key of [
    "jiraPropertyValueBytes",
    "jiraCommentChars",
    "jiraSearchPagination",
    "resolverInvocationMs",
    "rovoActionInvocationMs",
    "resolverRequestBytes",
    "resolverResponseBytes",
    "rovoActionResponseBytes",
  ] as const) {
    assert.equal(PLATFORM_LIMITS[key].status, "sourced");
    assert.ok(PLATFORM_LIMITS[key].source.length > 0);
  }
  for (const key of [
    "jiraSearchMaxResults",
    "jiraLabelLength",
    "jiraDescriptionChars",
    "jiraIssueGetProperties",
    "jiraPagingCaps",
  ] as const) {
    assert.equal(PLATFORM_LIMITS[key].status, "unverified");
    assert.match(PLATFORM_LIMITS[key].source, /Call sites:/);
  }
  assert.equal(PLATFORM_LIMITS.jiraDescriptionChars.value, 32767);
  assert.equal(PLATFORM_LIMITS.resolverRequestBytes.value, 500000);
  assert.equal(PLATFORM_LIMITS.resolverResponseBytes.value, 5000000);
});

test("both SQL fakes reject a bound LIMIT and a bound OFFSET", async () => {
  for (const Sql of [SetupMemorySql, CaseReviewMemorySql]) {
    const sql = new Sql();
    await assert.rejects(
      () => sql.execute("SELECT 1 LIMIT 1 OFFSET ?", [0]),
      (error: unknown) =>
        error instanceof ForgeSQLAPIError &&
        /Incorrect arguments to OFFSET/.test(error.message),
    );
    await assert.rejects(
      () => sql.execute("SELECT 1 LIMIT ?", [1]),
      (error: unknown) =>
        error instanceof ForgeSQLAPIError &&
        /Incorrect arguments to LIMIT/.test(error.message),
    );
    await assert.rejects(
      () => sql.execute("SELECT 1 LIMIT 10, ?", [0]),
      (error: unknown) =>
        error instanceof ForgeSQLAPIError &&
        /Incorrect arguments to LIMIT/.test(error.message),
    );
    await assert.doesNotReject(() => sql.execute("SELECT 1 LIMIT 1", []));
    await assert.doesNotReject(() => sql.execute("SELECT 1 LIMIT 10, 20", []));
  }
});

test("the Jira fakes refuse oversized properties and comments on an issue key path", async () => {
  const recorder = new ContractRecorder();
  const property = recorder.jira("PUT", "/rest/api/3/issue/LAB-1/properties/asfound", {
    blob: "x".repeat(40000),
  });
  assert.equal(property?.limit, "jiraPropertyValueBytes");
  assert.equal(property?.status, 400);
  const comment = recorder.jira("post", "/rest/api/3/issue/LAB-1/comment", {
    body: {
      type: "doc",
      version: 1,
      content: [{ type: "paragraph", content: [{ type: "text", text: "a".repeat(40000) }] }],
    },
  });
  assert.equal(comment?.limit, "jiraCommentChars");
  assert.equal(comment?.status, 400);
  assert.ok(recorder.maxCommentChars > 32767);
  assert.equal(recorder.violations.length, 2);
  const world = createWorld(WORLD_OPTIONS);
  try {
    const keyedProperty = await world.userTransport("/rest/api/3/issue/LAB-1/properties/asfound", {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({ blob: "x".repeat(40000) }),
    });
    assert.equal(keyedProperty.status, 400);
    const keyedComment = await world.userTransport("/rest/api/3/issue/LAB-1/comment", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        body: {
          type: "doc",
          version: 1,
          content: [{ type: "paragraph", content: [{ type: "text", text: "a".repeat(40000) }] }],
        },
      }),
    });
    assert.equal(keyedComment.status, 400);
  } finally {
    world.close();
  }
});

test("the description cap is its own unverified limit", () => {
  assert.equal(PLATFORM_LIMITS.jiraDescriptionChars.status, "unverified");
  assert.equal(PLATFORM_LIMITS.jiraDescriptionChars.value, 32767);
  assert.match(PLATFORM_LIMITS.jiraDescriptionChars.source, /Call sites:/);
  const oversized = jiraViolation("POST", "/rest/api/3/issue", {
    fields: { description: "a".repeat(33000) },
  });
  assert.equal(oversized?.limit, "jiraDescriptionChars");
  assert.equal(oversized?.status, 400);
  const within = jiraViolation("POST", "/rest/api/3/issue", {
    fields: { description: "a".repeat(100) },
  });
  assert.equal(within, undefined);
});

test("the contract refuses resolver payloads and replies above the decimal 500 KB and 5 MB caps", () => {
  const boundaryRequest = new ContractRecorder();
  boundaryRequest.resolver({ d: "x".repeat(500000 - 8) }, { ok: true }, 0);
  assert.deepEqual(boundaryRequest.violations, []);
  const request = new ContractRecorder();
  request.resolver({ d: "x".repeat(500000) }, { ok: true }, 0);
  assert.deepEqual(request.violations.map((entry) => entry.limit), ["resolverRequestBytes"]);
  const boundaryReply = new ContractRecorder();
  boundaryReply.resolver({}, { d: "x".repeat(5000000 - 8) }, 0);
  assert.deepEqual(boundaryReply.violations, []);
  const reply = new ContractRecorder();
  reply.resolver({}, { d: "x".repeat(5000000) }, 0);
  assert.deepEqual(reply.violations.map((entry) => entry.limit), ["resolverResponseBytes"]);
});

test("the setup-world Jira fake rejects a property value above 32768 bytes", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    const id = await createIssue(world, []);
    const value = { blob: "x".repeat(32768) };
    const reply = await world.userTransport(`/rest/api/3/issue/${id}/properties/asfound`, {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify(value),
    });
    assert.equal(reply.status, 400);
    const payload = JSON.parse(await reply.text()) as { errorMessages?: string[] };
    assert.match(payload.errorMessages?.[0] ?? "", /32768/);
    const small = await world.userTransport(`/rest/api/3/issue/${id}/properties/asfound`, {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({ ok: true }),
    });
    assert.equal(small.status, 200);
  } finally {
    world.close();
  }
});

test("the setup-world Jira fake rejects a comment above 32767 characters", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    const id = await createIssue(world, []);
    const reply = await world.userTransport(`/rest/api/3/issue/${id}/comment`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        body: {
          type: "doc",
          version: 1,
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "a".repeat(33000) }],
            },
          ],
        },
      }),
    });
    assert.equal(reply.status, 400);
    const payload = JSON.parse(await reply.text()) as { errorMessages?: string[] };
    assert.match(payload.errorMessages?.[0] ?? "", /32,767/);
    const ok = await world.userTransport(`/rest/api/3/issue/${id}/comment`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        body: {
          type: "doc",
          version: 1,
          content: [{ type: "paragraph", content: [{ type: "text", text: "short" }] }],
        },
      }),
    });
    assert.equal(ok.status, 201);
  } finally {
    world.close();
  }
});

test("the setup-world Jira fake pages search results with nextPageToken", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await createIssue(world, ["contract-page"]);
    await createIssue(world, ["contract-page"]);
    const first = await world.userTransport("/rest/api/3/search/jql", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        jql: 'labels = "contract-page"',
        fields: ["project", "status", "labels"],
        maxResults: 1,
      }),
    });
    assert.equal(first.status, 200);
    const firstPage = JSON.parse(await first.text()) as {
      issues: unknown[];
      isLast: boolean;
      nextPageToken?: string;
    };
    assert.equal(firstPage.issues.length, 1);
    assert.equal(firstPage.isLast, false);
    assert.equal(typeof firstPage.nextPageToken, "string");
    const second = await world.userTransport("/rest/api/3/search/jql", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        jql: 'labels = "contract-page"',
        fields: ["project", "status", "labels"],
        maxResults: 1,
        nextPageToken: firstPage.nextPageToken,
      }),
    });
    assert.equal(second.status, 200);
    const secondPage = JSON.parse(await second.text()) as {
      issues: unknown[];
      isLast: boolean;
      nextPageToken?: string;
    };
    assert.equal(secondPage.issues.length, 1);
    assert.equal(secondPage.isLast, true);
    assert.equal(secondPage.nextPageToken, undefined);
    const invalid = await world.userTransport("/rest/api/3/search/jql", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ jql: 'labels = "contract-page"', nextPageToken: "not-a-token" }),
    });
    assert.equal(invalid.status, 400);
  } finally {
    world.close();
  }
});

test("both Jira fakes refuse a sixth search property", async () => {
  const review = await createReviewWorld();
  for (const properties of [
    ["a", "b", "c", "d", "e", "f"],
    ["a", "b", "c", "d", "e"],
  ]) {
    const reply = await review.transport("/rest/api/3/search/jql", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ jql: 'labels = "none"', properties }),
    });
    assert.equal(reply.status, properties.length > 5 ? 400 : 200);
  }
  const world = createWorld(WORLD_OPTIONS);
  try {
    const reply = await world.userTransport("/rest/api/3/search/jql", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({
        jql: 'labels = "none"',
        properties: ["a", "b", "c", "d", "e", "f"],
      }),
    });
    assert.equal(reply.status, 400);
  } finally {
    world.close();
  }
});

test("the case review Jira fake enforces property and comment size limits", async () => {
  const review = await createReviewWorld();
  const property = await review.transport("/rest/api/3/issue", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      fields: { labels: [], summary: "Oversized property" },
      properties: [{ key: "asfound", value: { blob: "x".repeat(32768) } }],
    }),
  });
  assert.equal(property.status, 400);
  const comment = await review.transport("/rest/api/3/issue/321/comment", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "a".repeat(33000) }] }] } }),
  });
  assert.equal(comment.status, 400);
});

test("the contract router refuses project-page navigation without projectKey", async () => {
  const calls: unknown[] = [];
  const router = contractRouter({
    open: async () => {},
    navigate: async (target: unknown) => {
      calls.push(target);
    },
  });
  await assert.rejects(
    async () => router.navigate({ target: "module", moduleKey: "asfound-lab" }),
    /projectKey/,
  );
  assert.equal(calls.length, 0);
  assert.doesNotThrow(() =>
    assertProjectPageNavigation({ target: "module", moduleKey: "asfound-lab", projectKey: "OPS" }),
  );
  await router.navigate({ target: "module", moduleKey: "asfound-lab", projectKey: "OPS" });
  assert.equal(calls.length, 1);
});

test("the Rovo payload carries orgId and context beside the declared inputs", () => {
  const payload = rovoPayload({ issueId: "OPS-1" });
  assert.equal(payload.issueId, "OPS-1");
  assert.equal(typeof payload.orgId, "string");
  assert.equal(typeof payload.context, "object");
});

test("path: guided setup, Reset sample lab and a second guided setup stay inside the contract", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await guidedSetup(world);
    const before = await world.db.listRecords(SITE);
    assert.equal(before.length, 18);
    const boot = await world.invokeAdmin("bootstrap");
    assert.equal(boot.ok, true, boot.error);
    const generation = (boot.value!.sample as { generation?: unknown }).generation;
    assert.equal(typeof generation, "string");
    let reset = await world.invokeAdmin("resetSample", {
      confirmation: "RESET",
      generation,
    });
    assert.equal(reset.ok, true, reset.error);
    let steps = 0;
    while ((reset.value as Progress | undefined)?.done !== true) {
      const operation = (reset.value as Progress | undefined)?.operation;
      assert.equal(typeof operation, "string");
      reset = await world.invokeAdmin("resetSample", { operation });
      assert.equal(reset.ok, true, reset.error);
      steps++;
      assert.ok(steps < 100, "Reset finishes");
    }
    assert.deepEqual(await world.db.listRecords(SITE), []);
    await guidedSetup(world);
    assert.equal((await world.db.listRecords(SITE)).length, 18);
    assertContractClean(world.contract);
    assert.ok(world.contract.maxSearchProperties <= 5);
    assert.ok(world.contract.maxResolverRequestBytes <= PLATFORM_LIMITS.resolverRequestBytes.value);
  } finally {
    world.close();
  }
});

test("the self-test look-back probe uses the direct action path production uses", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await guidedSetup(world);
    assert.equal(world.contract.actionCalls, 0, "guided self-test does not route through invokeRovo");
    const { failure } = await recordsOf(world);
    const run = await world.invokeRovo("run_lookback", { issueId: failure.issueId });
    assert.equal(run.ok, true, run.error);
    assert.equal(world.contract.actionCalls, 1);
  } finally {
    world.close();
  }
});

test("path: the thermal sample create runs inside the contract", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await prepareConfiguredWorld(world);
    await createSample(world, "thermal");
    const records = await world.db.listRecords(SITE);
    assert.equal(records.length, 13);
    assert.ok(records.some(({ record }) => record.data.id === "CAL-PRT-OCT-FAILED"));
    assertContractClean(world.contract);
  } finally {
    world.close();
  }
});

test("path: all four Rovo actions accept orgId and context beside their inputs", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await guidedSetup(world);
    const { failure } = await recordsOf(world);
    const run = await world.invokeRovo("run_lookback", { issueId: failure.issueId });
    assert.equal(run.ok, true, run.error);
    const value = run.value as { continuationHash?: unknown; report?: { hash?: unknown } };
    assert.equal(typeof value.report?.hash, "string");
    const hash = String(value.report!.hash);
    const fit = await world.invokeRovo("check_fit_for_use", { instrumentId: "BAL-01" });
    assert.equal(fit.ok, true, fit.error);
    const suspects = await world.invokeRovo("list_suspect_results", {
      issueId: failure.issueId,
      hash,
    });
    assert.equal(suspects.ok, true, suspects.error);
    const explained = await world.invokeRovo("explain_verdict", {
      issueId: failure.issueId,
      hash,
      lotId: FIXTURE_HOLD_LOT,
    });
    assert.equal(explained.ok, true, explained.error);
    assert.ok(world.contract.actionCalls >= 4);
    assertContractClean(world.contract);
  } finally {
    world.close();
  }
});

test("path: import case with Jira review create, resend and confirm stays inside the contract", async () => {
  const review: ReviewWorld = await createReviewWorld();
  const saved = await review.savePressure();
  review.issues.set("900", {
    id: "900",
    key: "LAB-900",
    properties: {},
    fields: {
      project: { id: review.settings.projectId },
      status: { name: "Open", id: "1" },
      labels: [],
      issuelinks: [],
    },
  });
  const hidden = new Set<string>();
  const values = review.issues.values.bind(review.issues);
  (review.issues as unknown as { values: () => IterableIterator<unknown> }).values = () =>
    [...values()].filter((issue) => !hidden.has((issue as { id: string }).id))[Symbol.iterator]() as
      IterableIterator<unknown>;
  review.afterCreate(() => {
    hidden.add(review.lastCreatedIssueId()!);
    throw new Error("Jira create response timed out");
  });
  const first = await attempt(() => review.createReview(saved));
  assert.equal(first.ok, false);
  const originalId = review.lastCreatedIssueId()!;
  const stored = JSON.parse(review.storedRow(saved.caseId).case_json) as {
    reviews?: (CaseReview & { jiraSentAt?: string })[];
  };
  const sending = stored.reviews?.[0];
  assert.ok(sending);
  sending.jiraSentAt = new Date(Date.now() - 5 * 60_000).toISOString();
  review.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  const payload = {
    caseId: saved.caseId,
    revision: saved.revision,
    calibrationId: saved.calibrationId,
    reportHash: saved.report!.hash,
  };
  const check = (confirmIssueKey?: string) =>
    review.invoke<CaseView>("checkCaseReview", {
      ...payload,
      ...(confirmIssueKey ? { confirmIssueKey } : {}),
    });
  const ready = await attempt(() => check());
  assert.equal(ready.ok, false);
  assert.match(ready.error, /yet to confirm/i);
  const view = await review.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(view.reviews?.[0]?.canResend, true);
  const resent = await review.invoke<CaseView>("resendCaseReview", payload);
  assert.equal(resent.reviews?.filter(({ state }) => state === "current").length, 1);
  const newId = review.lastCreatedIssueId()!;
  assert.notEqual(newId, originalId);
  hidden.clear();
  const confirmed = await check(`LAB-${newId}`);
  assert.equal(confirmed.reviews?.filter(({ state }) => state === "current").length, 1);
  assert.equal(confirmed.reviews?.find(({ retained }) => retained)?.state, "pending");
  assert.equal((await review.validateEvent(newId, "Released")).result, true);
  assert.equal((await review.validateEvent("900", "Released")).result, true);
  assertContractClean(review.contract);
});

test("path: clearing a stale hold stays inside the contract", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await prepareConfiguredWorld(world);
    await createSample(world, "mass-v3");
    const { failure, lot } = await recordsOf(world);
    const failed = failure.record;
    assert.equal(failed.kind, "calibration");
    const project = { id: PROJECT_ID };
    const extension = { project, issue: { id: failure.issueId } };
    const lotExtension = { project, issue: { id: lot.issueId } };
    const before = await memberPanel(world, failure.issueId!);
    const signed = await world.invokeLab(
      "signRelease",
      { hash: before.report.hash, revision: before.revision, lotId: FIXTURE_HOLD_LOT },
      extension,
      "account-signer",
    );
    assert.equal(signed.ok, true, signed.error);
    const done = world.guardedTransitions.find(
      (transition) => transition.to.name.trim().toLowerCase() === "done",
    );
    assert.ok(done);
    assert.equal((await world.releasePost(lot.issueId!, done.id)).status, 204);
    const changeCalibration = async (result: typeof failed.data.result) => {
      const current = await world.invokeLab("labSnapshot", {}, { project }, "account-signer");
      assert.equal(current.ok, true, current.error);
      const changed = await world.invokeLab(
        "saveRecord",
        {
          revision: (current.value as { revision?: unknown }).revision,
          record: { ...failed, data: { ...failed.data, result } },
        },
        { project },
        "account-signer",
      );
      assert.equal(changed.ok, true, changed.error);
    };
    await changeCalibration("pass");
    const lotReply = await world.invokeLab("panelSnapshot", {}, lotExtension, MEMBER_ACCOUNT);
    assert.equal(lotReply.ok, true, lotReply.error);
    const context = (lotReply.value as { lotContext?: { revision: string; sources: Array<{ calibrationId: string; clearable?: boolean }> } }).lotContext;
    assert.ok(context?.sources.find(({ calibrationId }) => calibrationId === failed.data.id)?.clearable);
    const cleared = await world.invokeLab(
      "clearStaleHold",
      {
        lotId: FIXTURE_HOLD_LOT,
        calibrationIssueId: failure.issueId,
        revision: context.revision,
      },
      lotExtension,
      MEMBER_ACCOUNT,
    );
    assert.equal(cleared.ok, true, cleared.error);
    assertContractClean(world.contract);
  } finally {
    world.close();
  }
});

test("path: Draft notice and Withdraw stay inside the contract", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    await prepareConfiguredWorld(world);
    await createSample(world, "mass-v3");
    const { failure } = await recordsOf(world);
    const project = { id: PROJECT_ID };
    const failExt = { project, issue: { id: failure.issueId } };
    const before = await memberPanel(world, failure.issueId!);
    const drafted = await world.invokeLab(
      "draftNotice",
      { lotId: "GP-26Q2", hash: before.report.hash, revision: before.revision },
      failExt,
      MEMBER_ACCOUNT,
    );
    assert.equal(drafted.ok, true, drafted.error);
    const noticeId = (drafted.value as { noticeIssueId: string }).noticeIssueId;
    const m03 = before.lab.measurements.find((row) => row.id === "GP-BAL01-03");
    const m20 = before.lab.measurements.find((row) => row.id === "GP-BAL01-20");
    assert.ok(m03 && m20);
    const saved = await world.invokeLab(
      "saveMeasurements",
      { revision: before.revision, rows: [{ ...m03, value: m20.value }, { ...m20, value: m03.value }] },
      { project },
      MEMBER_ACCOUNT,
    );
    assert.equal(saved.ok, true, saved.error);
    const after = await memberPanel(world, failure.issueId!);
    const withdrawn = await world.invokeLab(
      "withdrawNotice",
      { lotId: "GP-26Q2", noticeIssueId: noticeId, hash: after.report.hash, revision: after.revision },
      failExt,
      MEMBER_ACCOUNT,
    );
    assert.equal(withdrawn.ok, true, withdrawn.error);
    assertContractClean(world.contract);
  } finally {
    world.close();
  }
});

test("path: fresh space create runs inside the contract", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    let prepared: ResolverReply | undefined;
    for (let attempt = 0; attempt < 12; attempt++) {
      prepared = await world.invokeAdmin("prepareStorage");
      if (prepared.ok) break;
    }
    assert.equal(prepared?.ok, true, prepared?.error);
    const contract = new ContractRecorder();
    const projects = new Map<string, Record<string, unknown>>();
    let nextId = 50000;
    const transport: JiraTransport = async (path, init) => {
      const method = (init.method ?? "GET").toUpperCase();
      const body = init.body ? JSON.parse(init.body) as Record<string, unknown> : undefined;
      const violation = contract.jira(method, path, body);
      if (violation) return response(violation.status, { errorMessages: [violation.message] });
      if (method === "GET" && path === "/rest/api/3/myself")
        return response(200, { accountId: "account-admin" });
      if (method === "POST" && path === "/rest/api/3/project") {
        const input = body as { key: string; name: string; description: string };
        const id = String(++nextId);
        const project = {
          id,
          key: input.key,
          name: input.name,
          description: input.description,
          projectTypeKey: "software",
          style: "next-gen",
        };
        projects.set(input.key, project);
        projects.set(id, project);
        return response(201, { id: Number(id), key: project.key });
      }
      const key = /^\/rest\/api\/3\/project\/([^/?]+)$/.exec(path)?.[1];
      if (method === "GET" && key !== undefined) {
        const found = projects.get(decodeURIComponent(key));
        return found ? response(200, found) : response(404);
      }
      return world.userTransport(path, init);
    };
    const project = await createFreshSpace({ db: world.db, jira: new Jira(transport) }, SITE);
    assert.match(project.key, /^AF[0-9A-F]{8}$/);
    assert.equal(projects.get(project.key)?.key, project.key);
    assert.ok(contract.jiraCalls >= 3);
    assertContractClean(contract);
  } finally {
    world.close();
  }
});

test("path: the 14 July investigation preview stays inside the resolver budget", async () => {
  const world = createWorld(WORLD_OPTIONS);
  try {
    const preview = await world.invokeAdmin("previewInvestigation", {});
    assert.equal(preview.ok, true, preview.error);
    const value = preview.value as { sample?: unknown; correction?: { report?: { policy?: unknown } } };
    assert.equal(value.sample, "mass-v3");
    assert.ok(world.contract.resolverCalls >= 1);
    assert.ok(world.contract.maxResolverRequestBytes <= PLATFORM_LIMITS.resolverRequestBytes.value);
    assert.ok(world.contract.maxResolverResponseBytes <= PLATFORM_LIMITS.resolverResponseBytes.value);
    assertContractClean(world.contract);
  } finally {
    world.close();
  }
});

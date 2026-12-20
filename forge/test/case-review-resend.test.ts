import assert from "node:assert/strict";
import { test } from "node:test";
import { CASE_REVIEW_LIFECYCLE, type CaseReview, type CaseView } from "../src/case-import.ts";
import { JiraError } from "../src/jira.ts";
import { createReviewWorld, type ReviewWorld } from "./case-review-fixture.ts";

function ordinaryIssue(world: ReviewWorld, labels: string[] = []) {
  world.issues.set("900", {
    id: "900", key: "LAB-900", properties: {},
    fields: { project: { id: world.settings.projectId }, status: { name: "Open", id: "1" }, labels, issuelinks: [] },
  });
}
async function closes(world: ReviewWorld, id: string) {
  const results = [];
  for (const target of ["Done", "Released"]) results.push((await world.validateEvent(id, target)).result);
  return results;
}
const check = (world: ReviewWorld, view: CaseView, confirmIssueKey?: string) =>
  world.invoke<CaseView>("checkCaseReview", {
    caseId: view.caseId, revision: view.revision, calibrationId: view.calibrationId,
    reportHash: view.report!.hash, ...(confirmIssueKey ? { confirmIssueKey } : {}),
  });
const resend = (world: ReviewWorld, view: CaseView) => world.invoke<CaseView>("resendCaseReview", {
  caseId: view.caseId, revision: view.revision, calibrationId: view.calibrationId, reportHash: view.report!.hash,
});
const attempt = async <T>(op: () => Promise<T>) => {
  try { return { ok: true as const, value: await op() }; }
  catch (error: unknown) { return { ok: false as const, error: error instanceof Error ? error.message : String(error) }; }
};
const posts = (world: ReviewWorld) => world.writes.filter(({ method, path }) => method === "POST" && path === "/rest/api/3/issue").length;
const reviewIssues = (world: ReviewWorld) => [...world.issues.values()].filter((issue) =>
  issue.fields.labels.includes("asfound-case-review")).length;
function hideFromSearch(world: ReviewWorld, hidden: Set<string>) {
  const values = world.issues.values.bind(world.issues);
  (world.issues as unknown as { values: () => IterableIterator<unknown> }).values =
    () => [...values()].filter((issue) => !hidden.has((issue as { id: string }).id))[Symbol.iterator]() as IterableIterator<unknown>;
}
function ageSend(world: ReviewWorld, caseId: string) {
  const stored = JSON.parse(world.storedRow(caseId).case_json) as {
    reviews?: (CaseReview & { jiraSentAt?: string })[];
  };
  for (const review of stored.reviews ?? []) {
    if (review.jiraCreation === "sending")
      review.jiraSentAt = new Date(Date.now() - 121_000).toISOString();
  }
  world.corruptStoredCase(caseId, JSON.stringify(stored));
}
function uiActions(view: CaseView) {
  const actions: string[] = [];
  for (const review of view.reviews ?? []) {
    if (review.retained) continue;
    if (review.hasIssue) actions.push("open");
    if (review.state === "stale") actions.push("sync");
    if (review.state === "pending" && review.canConfirm) actions.push("confirm");
    else if (review.state === "pending") { actions.push("check"); if (review.canResend) actions.push("resend"); }
  }
  if (!view.reviews?.some((review) =>
    !review.retained && review.state !== "stale" && review.calibrationId === view.calibrationId)) actions.push("create");
  return actions;
}

test("resend lifecycle rows and flow are exposed by the shared table", () => {
  const steps = CASE_REVIEW_LIFECYCLE
    .filter(({ flows }) => (flows as readonly string[]).includes("resend"))
    .map(({ step }) => step);
  assert.ok(steps.includes("mark resend ready"));
  assert.ok(steps.includes("retain attempt"));
  assert.ok(steps.includes("reserve send"));
  assert.ok(steps.includes("claim index"));
});

for (const mode of ["index lag", "late commit"] as const) {
  test(`R4-B lost reply + ${mode}: settle window, then Check surfaces the late original on the retained attempt`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    ordinaryIssue(world);
    const hidden = new Set<string>();
    let parked: ReturnType<typeof world.issues.get>;
    world.afterCreate(() => {
      const id = world.lastCreatedIssueId()!;
      if (mode === "index lag") hidden.add(id);
      else { parked = world.issues.get(id); world.issues.delete(id); }
      throw new Error("Jira create response timed out");
    });
    hideFromSearch(world, hidden);
    await attempt(() => world.createReview(saved));
    const origId = world.lastCreatedIssueId()!;
    const stored = world.storedReviews(saved.caseId)[0] as CaseReview & { jiraSentAt?: string };
    assert.equal(typeof stored.jiraSentAt, "string");
    assert.ok(Number.isFinite(Date.parse(stored.jiraSentAt!)));

    const early = await attempt(() => check(world, saved));
    assert.equal(early.ok, false);
    assert.match(early.error, /Check again in \d+ s/);
    let view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.equal(view.reviews?.[0]?.canResend ?? false, false);
    const earlyResend = await attempt(() => resend(world, saved));
    assert.equal(earlyResend.ok, false);
    assert.equal(posts(world), 1);

    ageSend(world, saved.caseId);
    const ready = await attempt(() => check(world, saved));
    assert.equal(ready.ok, false);
    assert.match(ready.error, /yet to confirm/i);
    view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.equal(view.reviews?.[0]?.canResend, true);
    const resent = await resend(world, saved);
    assert.equal(resent.reviews?.filter(({ state }) => state === "current").length, 1);
    const newId = world.lastCreatedIssueId()!;
    assert.notEqual(newId, origId);

    hidden.clear();
    if (parked) world.issues.set(origId, parked);
    const checked = await check(world, saved);
    const retained = checked.reviews?.find(({ retained }) => retained);
    assert.deepEqual([retained?.state, retained?.hasIssue], ["pending", true]);
    const reopened = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.equal(reopened.reviews?.find(({ retained }) => retained)?.hasIssue, true);
    const payload = {
      caseId: saved.caseId, revision: saved.revision,
      calibrationId: saved.calibrationId, reportHash: saved.report!.hash,
    };
    assert.equal(await world.invoke<string>("openCaseReview", { ...payload, retained: true }), `LAB-${origId}`);
    assert.equal(await world.invoke<string>("openCaseReview", payload), `LAB-${newId}`);
    assert.deepEqual(await closes(world, origId), [false, false]);
    assert.deepEqual(await closes(world, newId), [true, true]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
    assert.equal(posts(world), 2);
    assert.equal(reviewIssues(world), 2);
    const refused = await attempt(() => resend(world, saved));
    assert.equal(refused.ok, false);
  });
}

for (const failure of ["429", "403", "400", "lab url 503"] as const) {
  test(`R4-L resend Jira-only failure: ${failure} leaves a UI-reachable create`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    ordinaryIssue(world);
    let n = 0;
    let failLab = false;
    world.beforeJira((path, request) => {
      if (request.method === "POST" && path === "/rest/api/3/issue") {
        n++;
        if (n === 1) throw new TypeError("fetch failed");
        if (n === 2 && failure !== "lab url 503") throw new JiraError(Number(failure), "refused");
      }
      if (failLab && request.method === "GET" && /^\/rest\/api\/3\/project\/\d+$/.test(path)) {
        failLab = false;
        throw new JiraError(503, "unavailable");
      }
    });
    await attempt(() => world.createReview(saved));
    const waiting = await attempt(() => check(world, saved));
    assert.equal(waiting.ok, false);
    assert.match(waiting.error, /Check again in \d+ s/);
    ageSend(world, saved.caseId);
    const ready = await attempt(() => check(world, saved));
    assert.match(ready.error ?? "", /yet to confirm/i);
    if (failure === "lab url 503") failLab = true;
    const refused = await attempt(() => resend(world, saved));
    assert.equal(refused.ok, false);
    const view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.deepEqual(
      view.reviews?.map((review) => [review.state, review.hasIssue, review.retained ?? false]),
      [["pending", false, true]],
    );
    assert.ok(uiActions(view).includes("create"));
    const created = await world.invoke<CaseView>("createCaseReview", {
      caseId: saved.caseId, revision: saved.revision, calibrationId: saved.calibrationId,
      reportHash: saved.report!.hash, acknowledged: true,
    });
    assert.equal(created.reviews?.filter(({ state }) => state === "current").length, 1);
    assert.equal(created.reviews?.find(({ retained }) => retained)?.state, "pending");
    const newId = world.lastCreatedIssueId()!;
    assert.equal(posts(world), 1);
    assert.deepEqual(await closes(world, newId), [true, true]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
  });
}

for (const failure of ["429", "lab url 503"] as const) {
  test(`R4-M server create recovers after resend ${failure} (fix viability)`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    ordinaryIssue(world);
    let n = 0;
    let failLab = false;
    world.beforeJira((path, request) => {
      if (request.method === "POST" && path === "/rest/api/3/issue") {
        n++;
        if (n === 1) throw new TypeError("fetch failed");
        if (n === 2 && failure === "429") throw new JiraError(429, "slow down");
      }
      if (failLab && request.method === "GET" && /^\/rest\/api\/3\/project\/\d+$/.test(path)) {
        failLab = false;
        throw new JiraError(503, "unavailable");
      }
    });
    await attempt(() => world.createReview(saved));
    const waiting = await attempt(() => check(world, saved));
    assert.equal(waiting.ok, false);
    assert.match(waiting.error, /Check again in \d+ s/);
    ageSend(world, saved.caseId);
    await attempt(() => check(world, saved));
    if (failure === "lab url 503") failLab = true;
    await attempt(() => resend(world, saved));
    const created = await world.invoke<CaseView>("createCaseReview", {
      caseId: saved.caseId, revision: saved.revision, calibrationId: saved.calibrationId,
      reportHash: saved.report!.hash, acknowledged: true,
    });
    assert.equal(created.reviews?.filter(({ state }) => state === "current").length, 1);
    assert.equal(created.reviews?.find(({ retained }) => retained)?.state, "pending");
    const newId = world.lastCreatedIssueId()!;
    assert.equal(posts(world), 1);
    assert.deepEqual(await closes(world, newId), [true, true]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
  });
}

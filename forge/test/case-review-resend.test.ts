import assert from "node:assert/strict";
import { test } from "node:test";
import { CASE_REVIEW_LIFECYCLE, CASE_REVIEW_RESEND_SETTLE_MS, type CaseReview, type CaseView } from "../src/case-import.ts";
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
      review.jiraSentAt = new Date(Date.now() - CASE_REVIEW_RESEND_SETTLE_MS - 1_000).toISOString();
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
  test(`R4-B lost reply + ${mode}: settle window, then Check surfaces the late original on the earlier review attempt`, async () => {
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

async function lateOriginal() {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  let parked: ReturnType<typeof world.issues.get>;
  world.afterCreate(() => {
    const id = world.lastCreatedIssueId()!;
    parked = world.issues.get(id);
    world.issues.delete(id);
    throw new Error("Jira create response timed out");
  });
  await attempt(() => world.createReview(saved));
  const origId = world.lastCreatedIssueId()!;
  const early = await attempt(() => check(world, saved));
  assert.equal(early.ok, false);
  assert.match(early.error, /Check again in \d+ s/);
  const earlyResend = await attempt(() => resend(world, saved));
  assert.equal(earlyResend.ok, false);
  ageSend(world, saved.caseId);
  const ready = await attempt(() => check(world, saved));
  assert.equal(ready.ok, false);
  assert.match(ready.error, /yet to confirm/i);
  return {
    world, saved, origId,
    restore: () => {
      if (parked) world.issues.set(origId, parked);
    },
  };
}

test("IE-22 P2 late original plus lost resend reply converges to Confirm and closure", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  world.afterCreate(() => {
    throw new Error("Jira create response timed out");
  });
  const r = await attempt(() => resend(world, saved));
  assert.equal(r.ok, false);
  const newId = world.lastCreatedIssueId()!;
  assert.notEqual(newId, s.origId);
  s.restore();
  const checked = await attempt(() => check(world, saved));
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error);
  const view = checked.value;
  const retained = view.reviews?.find((review) => review.retained);
  const live = view.reviews?.find((review) => !review.retained);
  assert.equal(retained?.hasIssue, true);
  assert.equal(retained?.state, "pending");
  assert.equal(live?.hasIssue, true);
  assert.equal(live?.state, "pending");
  assert.equal(live?.canConfirm, true);
  assert.equal(live?.canResend ?? false, false);
  const confirmed = await check(world, saved, `LAB-${newId}`);
  assert.equal(confirmed.reviews?.filter((review) => review.state === "current").length, 1);
  assert.equal(confirmed.reviews?.find((review) => review.retained)?.state, "pending");
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 2);
  assert.equal(reviewIssues(world), 2);
});

test("IE-22 P2c control lost resend reply checked before the late original appears still converges", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  world.afterCreate(() => {
    throw new Error("Jira create response timed out");
  });
  await attempt(() => resend(world, saved));
  const newId = world.lastCreatedIssueId()!;
  const checked = await check(world, saved);
  const live = checked.reviews?.find((review) => !review.retained);
  const retained = checked.reviews?.find((review) => review.retained);
  assert.deepEqual([live?.state, live?.hasIssue, live?.canConfirm], ["pending", true, true]);
  assert.deepEqual([retained?.state, retained?.hasIssue], ["pending", false]);
  const confirmed = await check(world, saved, `LAB-${newId}`);
  assert.equal(confirmed.reviews?.find((review) => !review.retained)?.state, "current");
  assert.equal(confirmed.reviews?.find((review) => review.retained)?.state, "pending");
  s.restore();
  const after = await check(world, saved);
  assert.equal(after.reviews?.find((review) => !review.retained)?.state, "current");
  assert.equal(after.reviews?.find((review) => review.retained)?.hasIssue, true);
  assert.equal(after.reviews?.find((review) => review.retained)?.state, "pending");
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.equal(posts(world), 2);
});

test("IE-22 P2b failed resend then late original still offers Resend after the window", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  let refused = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && refused++ === 0)
      throw new TypeError("fetch failed");
  });
  const r = await attempt(() => resend(world, saved));
  assert.equal(r.ok, false);
  assert.equal(refused, 1);
  assert.equal(posts(world), 1);
  s.restore();
  const early = await attempt(() => check(world, saved));
  assert.equal(early.ok, false);
  assert.match(early.error, /Check again in \d+ s/);
  ageSend(world, saved.caseId);
  const ready = await attempt(() => check(world, saved));
  assert.equal(ready.ok, false);
  assert.match(ready.error, /yet to confirm/i);
  const view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  const retained = view.reviews?.find((review) => review.retained);
  const live = view.reviews?.find((review) => !review.retained);
  assert.deepEqual([retained?.state, retained?.hasIssue], ["pending", true]);
  assert.deepEqual([live?.state, live?.hasIssue, live?.canResend], ["pending", false, true]);
  const resent = await resend(world, saved);
  assert.equal(resent.reviews?.filter((review) => review.state === "current").length, 1);
  const newId = world.lastCreatedIssueId()!;
  assert.notEqual(newId, s.origId);
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 2);
  assert.equal(reviewIssues(world), 2);
});

test("IE-22 Confirm on the retained late original reaches Current without another Jira item", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  let refused = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && refused++ === 0)
      throw new TypeError("fetch failed");
  });
  const r = await attempt(() => resend(world, saved));
  assert.equal(r.ok, false);
  s.restore();
  const first = await attempt(() => check(world, saved));
  assert.equal(first.ok, false);
  const attached = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.deepEqual(
    [attached.reviews?.find((review) => review.retained)?.hasIssue,
      attached.reviews?.find((review) => review.retained)?.state],
    [true, "pending"],
  );
  const confirmed = await check(world, saved, `LAB-${s.origId}`);
  assert.equal(confirmed.reviews?.filter((review) => review.state === "current").length, 1);
  const retainedAfter = confirmed.reviews?.find((review) => review.retained);
  assert.deepEqual([retainedAfter?.state, retainedAfter?.hasIssue], ["pending", false]);
  assert.deepEqual(await closes(world, s.origId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 1);
});

test("IE-23 full P2b path: after retained Confirm and the window, no Resend is offered and 1 POST is kept", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  let refused = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && refused++ === 0)
      throw new TypeError("fetch failed");
  });
  const r = await attempt(() => resend(world, saved));
  assert.equal(r.ok, false);
  assert.equal(refused, 1);
  assert.equal(posts(world), 1);
  s.restore();
  const first = await attempt(() => check(world, saved));
  assert.equal(first.ok, false);
  assert.match(first.error, /Check again in \d+ s/);
  const confirmed = await check(world, saved, `LAB-${s.origId}`);
  assert.equal(confirmed.reviews?.filter((review) => review.state === "current").length, 1);
  const swapped = confirmed.reviews?.find((review) => review.retained);
  assert.deepEqual([swapped?.state, swapped?.hasIssue, swapped?.canResend ?? false], ["pending", false, false]);
  assert.deepEqual(await closes(world, s.origId), [true, true]);
  ageSend(world, saved.caseId);
  const afterWindow = await attempt(() => check(world, saved));
  assert.equal(afterWindow.ok, true, afterWindow.ok ? "" : afterWindow.error);
  const view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(view.reviews?.length, 2);
  assert.equal(view.reviews?.some((review) => review.canResend), false);
  assert.equal(uiActions(view).includes("resend"), false);
  const again = await attempt(() => resend(world, saved));
  assert.equal(again.ok, false);
  assert.equal(posts(world), 1);
  assert.equal(reviewIssues(world), 1);
  assert.deepEqual(await closes(world, s.origId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
});

test("IE-24 P2 with two candidates refuses the retained Confirm and keeps the live Confirm as the only route", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  world.afterCreate(() => {
    throw new Error("Jira create response timed out");
  });
  const resent = await attempt(() => resend(world, saved));
  assert.equal(resent.ok, false);
  const newId = world.lastCreatedIssueId()!;
  assert.notEqual(newId, s.origId);
  s.restore();
  const checked = await attempt(() => check(world, saved));
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error);
  const shapeOf = (view: CaseView) =>
    view.reviews?.map((review) => [review.state, review.hasIssue, review.retained ?? false, review.canConfirm ?? false]);
  assert.deepEqual(shapeOf(checked.value), [["pending", true, false, true], ["pending", true, true, false]]);
  const refused = await attempt(() => check(world, saved, `LAB-${s.origId}`));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /Confirm the other Jira review instead\. This earlier review attempt stays blocked on closure\./);
  const afterRefusal = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.deepEqual(shapeOf(afterRefusal), [["pending", true, false, true], ["pending", true, true, false]]);
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, newId), [false, false]);
  const liveConfirmed = await check(world, saved, `LAB-${newId}`);
  assert.deepEqual(
    liveConfirmed.reviews?.map((review) => [review.state, review.hasIssue, review.retained ?? false]),
    [["current", true, false], ["pending", true, true]],
  );
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 2);
});

test("IE-24 direct server call refuses retained Confirm while a current replacement exists", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  const resent = await resend(world, saved);
  assert.equal(resent.reviews?.filter((review) => review.state === "current").length, 1);
  const newId = world.lastCreatedIssueId()!;
  assert.notEqual(newId, s.origId);
  s.restore();
  const attached = await check(world, saved);
  assert.deepEqual(
    attached.reviews?.map((review) => [review.state, review.hasIssue, review.retained ?? false]),
    [["current", true, false], ["pending", true, true]],
  );
  const refused = await attempt(() => check(world, saved, `LAB-${s.origId}`));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /Confirm the current Jira review instead\. This earlier review attempt stays blocked on closure\./);
  const after = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.deepEqual(
    after.reviews?.map((review) => [review.state, review.hasIssue, review.retained ?? false]),
    [["current", true, false], ["pending", true, true]],
  );
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 2);
});

test("IE-24 stale second tab refuses retained Confirm after another tab creates a current peer", async () => {
  const s = await lateOriginal();
  const { world, saved } = s;
  let refused = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && refused++ === 0)
      throw new TypeError("fetch failed");
  });
  const failed = await attempt(() => resend(world, saved));
  assert.equal(failed.ok, false);
  assert.equal(posts(world), 1);
  s.restore();
  const first = await attempt(() => check(world, saved));
  assert.equal(first.ok, false);
  const stale = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(stale.reviews?.find((review) => review.retained)?.hasIssue, true);
  ageSend(world, saved.caseId);
  const ready = await attempt(() => check(world, saved));
  assert.equal(ready.ok, false);
  const otherTab = await resend(world, saved);
  const newId = world.lastCreatedIssueId()!;
  assert.equal(otherTab.reviews?.filter((review) => review.state === "current").length, 1);
  const conflict = await attempt(() => check(world, saved, `LAB-${s.origId}`));
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /Confirm the current Jira review instead\. This earlier review attempt stays blocked on closure\./);
  const after = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(after.reviews?.filter((review) => review.state === "current").length, 1);
  assert.deepEqual(await closes(world, s.origId), [false, false]);
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 2);
});

async function twoPendingReview() {
  const s = await lateOriginal();
  const { world, saved } = s;
  world.afterCreate(() => {
    throw new Error("Jira create response timed out");
  });
  const resent = await attempt(() => resend(world, saved));
  assert.equal(resent.ok, false);
  const newId = world.lastCreatedIssueId()!;
  assert.notEqual(newId, s.origId);
  s.restore();
  const checked = await attempt(() => check(world, saved));
  assert.equal(checked.ok, true, checked.ok ? "" : checked.error);
  return { ...s, newId, view: checked.value };
}
const reviewShape = (view: CaseView) =>
  view.reviews?.map((review) =>
    [review.state, review.hasIssue, review.retained ?? false, review.canConfirm ?? false]);

for (const mode of ["deleted", "moved"] as const) {
  test(`IE-25 P2 retained Confirm recovers when the pending peer is ${mode} in Jira`, async () => {
    const { world, saved, origId, newId, view } = await twoPendingReview();
    assert.deepEqual(reviewShape(view), [
      ["pending", true, false, true],
      ["pending", true, true, false],
    ]);
    if (mode === "deleted") world.issues.delete(newId);
    else world.issues.get(newId)!.fields.project = { id: "99999" };
    const confirmed = await check(world, saved, `LAB-${origId}`);
    assert.deepEqual(reviewShape(confirmed), [
      ["pending", true, true, false],
      ["current", true, false, false],
    ]);
    const stored = world.storedReviews(saved.caseId);
    assert.equal(stored.find((entry) => entry.issueId === newId)?.jiraSuperseded, true);
    assert.equal(stored.find((entry) => entry.issueId === origId)?.jiraReceipt, true);
    assert.deepEqual(await closes(world, origId), [true, true]);
    assert.deepEqual(await closes(world, newId), [false, false]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
    assert.equal(posts(world), 2);
  });
}

for (const failure of ["503", "429", "network"] as const) {
  test(`IE-25 transient peer read failure (${failure}) keeps the retained Confirm gate closed`, async () => {
    const { world, saved, origId, newId } = await twoPendingReview();
    let failed = 0;
    world.beforeJira((path, request) => {
      if (request.method === "GET" && path.startsWith(`/rest/api/3/issue/${newId}`)) {
        failed++;
        if (failure === "503") throw new JiraError(503, "unavailable");
        if (failure === "429") throw new JiraError(429, "slow down");
        throw new TypeError("fetch failed");
      }
    });
    const refused = await attempt(() => check(world, saved, `LAB-${origId}`));
    assert.equal(failed, 1);
    assert.equal(refused.ok, false);
    assert.match(refused.error,
      /Confirm the other Jira review instead\. This earlier review attempt stays blocked on closure\./);
    const stored = world.storedReviews(saved.caseId);
    assert.equal(stored.find((entry) => entry.issueId === newId)?.jiraSuperseded ?? false, false);
    assert.equal(stored.find((entry) => entry.issueId === origId)?.jiraReceipt ?? false, false);
    const after = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.deepEqual(reviewShape(after), [
      ["pending", true, false, true],
      ["pending", true, true, false],
    ]);
    assert.deepEqual(await closes(world, origId), [false, false]);
    assert.deepEqual(await closes(world, newId), [false, false]);
    assert.equal(posts(world), 2);
  });
}

test("IE-25 openCaseReview separates a moved peer, a transient read failure and a gone peer", async () => {
  const { world, saved, origId, newId } = await twoPendingReview();
  const payload = {
    caseId: saved.caseId, revision: saved.revision,
    calibrationId: saved.calibrationId, reportHash: saved.report!.hash,
  };
  assert.equal(await world.invoke<string>("openCaseReview", payload), `LAB-${newId}`);
  assert.equal(await world.invoke<string>("openCaseReview", { ...payload, retained: true }), `LAB-${origId}`);
  const peer = world.issues.get(newId)!;
  let failPeerRead = false;
  world.beforeJira((path, request) => {
    if (failPeerRead && request.method === "GET" && path.startsWith(`/rest/api/3/issue/${newId}`))
      throw new JiraError(503, "unavailable");
  });
  failPeerRead = true;
  const unreadable = await attempt(() => world.invoke("openCaseReview", payload));
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.error, "This Jira review could not be read. Retry after Jira responds.");
  failPeerRead = false;
  peer.fields.project = { id: "99999" };
  const moved = await attempt(() => world.invoke("openCaseReview", payload));
  assert.equal(moved.ok, false);
  assert.equal(moved.error, "This Jira review is in another project.");
  peer.fields.project = { id: world.settings.projectId };
  world.issues.delete(newId);
  const gone = await attempt(() => world.invoke("openCaseReview", payload));
  assert.equal(gone.ok, false);
  assert.equal(gone.error, "The requested evidence is unavailable.");
});

for (const variant of [
  "lost reply",
  "lost reply, duplicate deleted",
  "receipt write fault",
] as const) {
  test(`IE-22 P3 attached retained row then amendment and new create: ${variant}`, async () => {
    const s = await lateOriginal();
    const { world, saved } = s;
    const resent = await resend(world, saved);
    assert.equal(resent.reviews?.filter((review) => review.state === "current").length, 1);
    s.restore();
    await check(world, saved);
    if (variant.includes("deleted")) world.issues.delete(s.origId);
    const amended = await world.amend(saved);
    const execute = world.adapter.execute.bind(world.adapter);
    if (variant === "receipt write fault") {
      let hit = false;
      world.adapter.execute = async (statement, args) => {
        if (!hit && statement.startsWith("INSERT") &&
            statement.includes("asfound_case_review_bindings") &&
            JSON.stringify(args ?? []).includes("receipt:")) {
          hit = true;
          throw new Error("receipt write lost");
        }
        return execute(statement, args);
      };
    } else {
      world.afterCreate(() => {
        throw new Error("Jira create response timed out");
      });
    }
    const created = await attempt(() => world.invoke<CaseView>("createCaseReview", {
      caseId: amended.caseId, revision: amended.revision,
      calibrationId: amended.calibrationId, reportHash: amended.report!.hash,
      acknowledged: true,
    }));
    world.adapter.execute = execute;
    assert.equal(created.ok, false);
    const newId = world.lastCreatedIssueId()!;
    const checked = await attempt(() => check(world, amended));
    assert.equal(checked.ok, true, checked.ok ? "" : checked.error);
    const live = checked.value.reviews?.find((review) =>
      !review.retained && review.revision === amended.revision && review.state !== "stale");
    assert.deepEqual([live?.state, live?.hasIssue, live?.canConfirm], ["pending", true, true]);
    const confirmed = await check(world, amended, `LAB-${newId}`);
    assert.equal(confirmed.reviews?.filter((review) => review.state === "current").length, 1);
    assert.equal(confirmed.reviews?.filter((review) => !review.retained && review.state === "current").length, 1);
    assert.deepEqual(await closes(world, newId), [true, true]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
    if (!variant.includes("deleted"))
      assert.deepEqual(await closes(world, s.origId), [false, false]);
    assert.equal(posts(world), 3);
  });
}

test("IE-22 a sending claim with no timestamp starts its window at the first Check", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  let failed = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && failed++ === 0)
      throw new TypeError("fetch failed");
  });
  await attempt(() => world.createReview(saved));
  assert.equal(failed, 1);
  assert.equal(world.lastCreatedIssueId(), undefined);
  const stored = JSON.parse(world.storedRow(saved.caseId).case_json) as {
    reviews?: (CaseReview & { jiraSentAt?: string })[];
  };
  for (const review of stored.reviews ?? []) {
    if (review.jiraCreation === "sending") {
      delete review.jiraSentAt;
      review.jiraResendReady = true;
    }
  }
  world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  const before = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(before.reviews?.[0]?.canResend ?? false, false);
  const first = await attempt(() => check(world, saved));
  assert.equal(first.ok, false);
  assert.match(first.error, /Check again in \d+ s/);
  const stamped = world.storedReviews(saved.caseId).find((review) => review.jiraCreation === "sending");
  assert.equal(typeof stamped?.jiraSentAt, "string");
  assert.ok(Number.isFinite(Date.parse(stamped!.jiraSentAt!)));
  assert.ok(Math.abs(Date.now() - Date.parse(stamped!.jiraSentAt!)) < 5_000);
  const during = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(during.reviews?.[0]?.canResend ?? false, false);
  ageSend(world, saved.caseId);
  const ready = await attempt(() => check(world, saved));
  assert.equal(ready.ok, false);
  assert.match(ready.error, /yet to confirm/i);
  const offered = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(offered.reviews?.[0]?.canResend, true);
  const resent = await world.invoke<CaseView>("resendCaseReview", {
    caseId: saved.caseId, revision: saved.revision,
    calibrationId: saved.calibrationId, reportHash: saved.report!.hash,
  });
  assert.equal(resent.reviews?.filter((review) => review.state === "current").length, 1);
  const newId = world.lastCreatedIssueId()!;
  assert.deepEqual(await closes(world, newId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(posts(world), 1);
});

test("IE-22 a future-dated sending timestamp is capped at now", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  let failed = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && failed++ === 0)
      throw new TypeError("fetch failed");
  });
  await attempt(() => world.createReview(saved));
  const stored = JSON.parse(world.storedRow(saved.caseId).case_json) as {
    reviews?: (CaseReview & { jiraSentAt?: string })[];
  };
  for (const review of stored.reviews ?? []) {
    if (review.jiraCreation === "sending")
      review.jiraSentAt = new Date(Date.now() + 3_600_000).toISOString();
  }
  world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  const first = await attempt(() => check(world, saved));
  assert.equal(first.ok, false);
  assert.match(first.error, /Check again in 120 s/);
  const stamped = world.storedReviews(saved.caseId).find((review) => review.jiraCreation === "sending");
  assert.equal(typeof stamped?.jiraSentAt, "string");
  assert.ok(Math.abs(Date.now() - Date.parse(stamped!.jiraSentAt!)) < 5_000);
  ageSend(world, saved.caseId);
  const ready = await attempt(() => check(world, saved));
  assert.equal(ready.ok, false);
  assert.match(ready.error, /yet to confirm/i);
  const view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(view.reviews?.[0]?.canResend, true);
  await resend(world, saved);
  assert.equal(posts(world), 1);
});

test("IE-22 direct Resend with a future timestamp already resend-ready reports the capped 120 s wait", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  let failed = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue" && failed++ === 0)
      throw new TypeError("fetch failed");
  });
  await attempt(() => world.createReview(saved));
  assert.equal(failed, 1);
  const stored = JSON.parse(world.storedRow(saved.caseId).case_json) as {
    reviews?: (CaseReview & { jiraSentAt?: string })[];
  };
  for (const review of stored.reviews ?? []) {
    if (review.jiraCreation === "sending") {
      review.jiraSentAt = new Date(Date.now() + 3_600_000).toISOString();
      review.jiraResendReady = true;
    }
  }
  world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  const refused = await attempt(() => resend(world, saved));
  assert.equal(refused.ok, false);
  assert.match(refused.error, /Check again in 120 s before resending it\./);
  assert.equal(posts(world), 0);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CASE_REVIEW_LIFECYCLE, CASE_REVIEW_RESEND_SETTLE_MS, type CaseReview, type CaseView,
} from "../src/case-import.ts";
import { Database } from "../src/database.ts";
import { JiraError } from "../src/jira.ts";
import { createReviewWorld, type ReviewWorld } from "./case-review-fixture.ts";

function ordinaryIssue(world: ReviewWorld, labels: string[] = []) {
  world.issues.set("900", {
    id: "900", key: "LAB-900", properties: {},
    fields: { project: { id: world.settings.projectId }, status: { name: "Open", id: "1" }, labels, issuelinks: [] },
  });
}

async function closes(world: ReviewWorld, id: string, fault?: string) {
  const results = [];
  for (const target of ["Done", "Released"]) {
    if (fault) world.adapter.failBeforeQuery = fault;
    results.push((await world.validateEvent(id, target)).result);
  }
  return results;
}

function check(world: ReviewWorld, view: CaseView, confirmIssueKey?: string) {
  return world.invoke<CaseView>("checkCaseReview", {
    caseId: view.caseId, revision: view.revision, calibrationId: view.calibrationId,
    reportHash: view.report!.hash, ...(confirmIssueKey ? { confirmIssueKey } : {}),
  });
}

const lostJira = () => { throw new Error("Jira create response timed out"); };
const bindingRead = "FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?";
const attempt = async <T>(operation: () => Promise<T>) => {
  try { return { ok: true as const, value: await operation() }; }
  catch (error: unknown) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
};
const resendPayload = (view: CaseView) => ({
  caseId: view.caseId, revision: view.revision,
  calibrationId: view.calibrationId, reportHash: view.report!.hash,
});
const resend = (world: ReviewWorld, view: CaseView) =>
  world.invoke<CaseView>("resendCaseReview", resendPayload(view));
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
const posts = (world: ReviewWorld) => world.writes.filter(({ method, path }) =>
  method === "POST" && path === "/rest/api/3/issue").length;

for (const lost of ["Jira acknowledgement", "receipt insert"] as const) {
  for (const field of ["case", "assessment"] as const) {
    test(`IE-14 retains edited review identity after a lost ${lost} (${field})`, async () => {
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      world.afterCreate(lost === "Jira acknowledgement" ? lostJira : () => {
        world.adapter.failBeforeQuery = "INSERT IGNORE INTO asfound_case_review_bindings";
      });
      await assert.rejects(world.createReview(saved));
      const id = world.lastCreatedIssueId()!;
      assert.deepEqual(await closes(world, id), [false, false]);
      const issue = world.issues.get(id)!;
      const description = issue.fields.description as { content: { content: { text: string }[] }[] };
      if (field === "case") description.content[0].content[0].text =
        "Reviewed by QA. " + description.content[0].content[0].text;
      else description.content.find((node) =>
        node.content[0].text.startsWith("Assessment evidence: "))!.content[0].text += " (reviewed)";
      ordinaryIssue(world, [...issue.fields.labels]);
      const amended = await world.amend(saved);
      const replacement = await world.createReview(amended);
      assert.deepEqual(await closes(world, id), [false, false]);
      issue.fields.labels = [];
      assert.deepEqual(await closes(world, id, bindingRead), [false, false]);
      const copied = world.issues.get("900")!;
      issue.fields.labels = [...copied.fields.labels];
      const staleCheck = {
        caseId: saved.caseId, revision: amended.revision, calibrationId: saved.calibrationId,
        reviewRevision: saved.revision, reportHash: saved.report!.hash,
      };
      await assert.rejects(world.invoke("syncStaleCaseReview", staleCheck), /multiple Jira work items/i);
      copied.fields.labels = [];
      await world.invoke("syncStaleCaseReview", staleCheck);
      assert.deepEqual(await closes(world, replacement.issueId), [true, true]);
      assert.deepEqual(await closes(world, "900"), [true, true]);
    });
  }
}

test("IE-15 a transient binding SELECT scopes the refusal to the imported review", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  const unrelated = await closes(world, "900", bindingRead);
  const review = await world.createReview(saved);
  await world.amend(saved);
  world.issues.get(review.issueId)!.fields.labels = [];
  world.issues.get(review.issueId)!.fields.description = undefined;
  assert.deepEqual(await closes(world, review.issueId, bindingRead), [false, false]);
  assert.deepEqual(await closes(world, "900", bindingRead), [true, true]);
  assert.deepEqual(unrelated, [true, true]);
});

test("IE-16 a committed sending update with no reply can retry without duplicating a POST", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const execute = world.adapter.execute.bind(world.adapter);
  world.adapter.execute = async (statement, parameters) => {
    const reply = await execute(statement, parameters);
    if (statement.startsWith("UPDATE asfound_imported_cases") &&
        parameters.some((value) => typeof value === "string" && value.includes('"jiraCreation":"sending"'))) {
      world.adapter.execute = execute;
      throw new Error("Lost SQL sending response");
    }
    return reply;
  };
  await assert.rejects(world.createReview(saved));
  assert.equal(world.writes.length, 0);
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(check(world, saved));
  const outcomes = await Promise.allSettled([world.createReview(saved), world.createReview(saved)]);
  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
  assert.deepEqual(await closes(world, world.lastCreatedIssueId()!), [true, true]);
});

test("IE-17 discovery stays pending until same-issue confirmation and never creates a duplicate", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(lostJira);
  await assert.rejects(world.createReview(saved));
  const id = world.lastCreatedIssueId()!;
  assert.deepEqual(await closes(world, id), [false, false]);
  const recovered = await check(world, saved);
  assert.deepEqual([recovered.reviews?.[0].state, recovered.reviews?.[0].hasIssue], ["pending", true]);
  assert.deepEqual(await closes(world, id), [false, false]);
  const checkedAgain = await check(world, saved);
  assert.equal(checkedAgain.reviews?.[0].state, "pending");
  await assert.rejects(check(world, saved, "LAB-900"));
  world.issues.get(id)!.fields.labels = [];
  const confirmed = await check(world, saved, `LAB-${id}`);
  assert.equal(confirmed.reviews?.[0].state, "current");
  assert.deepEqual(await closes(world, id), [true, true]);
  assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
  await world.amend(saved);
  assert.deepEqual(await closes(world, id), [false, false]);
});

const lifecycleSteps = (flow: "create" | "confirm" | "check" | "resend") =>
  CASE_REVIEW_LIFECYCLE.filter(({ flows }) => flows.includes(flow));

for (const { step, matches } of lifecycleSteps("create")) {
  for (const fault of ["transient before write", "lost reply", "timeout after commit"] as const) {
    test(`review lifecycle recovers ${step} / ${fault}`, async () => {
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      ordinaryIssue(world);
      const execute = world.adapter.execute.bind(world.adapter);
      let interrupted = false;
      world.adapter.execute = async (statement, args) => {
        if (interrupted || !matches(statement, args)) return execute(statement, args);
        interrupted = true;
        if (fault !== "transient before write") await execute(statement, args);
        if (fault === "timeout after commit") throw new DOMException("SQL response timed out", "TimeoutError");
        throw new Error(fault);
      };
      await Promise.allSettled([world.createReview(saved)]);
      assert.equal(interrupted, true);
      assert.deepEqual(await closes(world, "900"), [true, true]);
      const initialIssue = world.lastCreatedIssueId();
      let view: CaseView;
      if (!initialIssue) {
        assert.equal(world.writes.length, 0);
        view = (await world.createReview(saved)).view;
      } else {
        const before = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
        const allowed = await closes(world, initialIssue);
        assert.deepEqual(allowed, Array(2).fill(before.reviews?.[0].state === "current"));
        view = await check(world, saved);
        if (view.reviews?.[0].state === "pending") view = await check(world, saved, `LAB-${initialIssue}`);
      }
      assert.equal(view.reviews?.[0].state, "current");
      assert.deepEqual(await closes(world, world.lastCreatedIssueId()!), [true, true]);
      assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
    });
  }
}

for (const { step, matches } of lifecycleSteps("confirm")) {
  for (const fault of ["transient before write", "lost reply"] as const) {
    test(`review confirm recovers ${step} / ${fault}`, async () => {
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      ordinaryIssue(world);
      let id: string;
      let confirmKey: string;
      if (step === "retained confirm") {
        let parked: ReturnType<typeof world.issues.get>;
        world.afterCreate(() => {
          id = world.lastCreatedIssueId()!;
          parked = world.issues.get(id);
          world.issues.delete(id);
          throw new Error("Jira create response timed out");
        });
        await assert.rejects(world.createReview(saved));
        id = world.lastCreatedIssueId()!;
        const waiting = await attempt(() => check(world, saved));
        assert.equal(waiting.ok, false);
        assert.match(waiting.error, /Check again in \d+ s/);
        ageSend(world, saved.caseId);
        await assert.rejects(check(world, saved), /yet to confirm/i);
        let failedPost = false;
        world.beforeJira((path, request) => {
          if (!failedPost && request.method === "POST" && path === "/rest/api/3/issue") {
            failedPost = true;
            throw new TypeError("fetch failed");
          }
        });
        await assert.rejects(resend(world, saved));
        if (parked) world.issues.set(id, parked);
        const attached = await attempt(() => check(world, saved));
        assert.equal(attached.ok, false);
        confirmKey = `LAB-${id}`;
      } else {
        world.afterCreate(lostJira);
        await assert.rejects(world.createReview(saved));
        id = world.lastCreatedIssueId()!;
        await check(world, saved);
        confirmKey = `LAB-${id}`;
      }
      const execute = world.adapter.execute.bind(world.adapter);
      let interrupted = false;
      world.adapter.execute = async (statement, args) => {
        if (interrupted || !matches(statement, args ?? [])) return execute(statement, args);
        interrupted = true;
        if (fault !== "transient before write") await execute(statement, args);
        throw new Error(`confirm ${fault}`);
      };
      await attempt(() => check(world, saved, confirmKey));
      world.adapter.execute = execute;
      assert.equal(interrupted, true);
      const mid = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
      const midAllowed = await closes(world, id);
      const midLabCurrent = mid.reviews?.some((review) => review.state === "current") ?? false;
      assert.equal(midLabCurrent && midAllowed.includes(false), false);
      assert.deepEqual(await closes(world, "900"), [true, true]);
      const retry = await attempt(() => {
        const retainedPending = mid.reviews?.some((review) =>
          review.retained && review.hasIssue && review.state === "pending");
        const canConfirm = mid.reviews?.some((review) =>
          !review.retained && review.canConfirm);
        return retainedPending || canConfirm
          ? check(world, saved, confirmKey) : check(world, saved);
      });
      assert.equal(retry.ok, true, retry.ok ? "" : retry.error);
      const end = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
      assert.equal(end.reviews?.find((review) => !review.retained)?.state, "current");
      assert.deepEqual(await closes(world, id), [true, true]);
      assert.deepEqual(await closes(world, "900"), [true, true]);
      assert.equal(posts(world), 1);
    });
  }
}

for (const { step, matches } of lifecycleSteps("check")) {
  for (const fault of ["transient before write", "lost reply", "timeout after commit"] as const) {
    test(`review check recovers ${step} / ${fault}`, async () => {
      if (step === "timestamp stamp") {
        const world = await createReviewWorld();
        const saved = await world.savePressure();
        ordinaryIssue(world);
        let failed = 0;
        world.beforeJira((path, request) => {
          if (request.method === "POST" && path === "/rest/api/3/issue" && failed++ === 0)
            throw new TypeError("fetch failed");
        });
        await assert.rejects(world.createReview(saved));
        assert.equal(failed, 1);
        const stored = JSON.parse(world.storedRow(saved.caseId).case_json) as {
          reviews?: (CaseReview & { jiraSentAt?: string })[];
        };
        for (const review of stored.reviews ?? []) {
          if (review.jiraCreation === "sending") delete review.jiraSentAt;
        }
        world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
        const execute = world.adapter.execute.bind(world.adapter);
        let interrupted = false;
        world.adapter.execute = async (statement, args) => {
          if (interrupted || !matches(statement, args ?? [])) return execute(statement, args);
          interrupted = true;
          if (fault !== "transient before write") await execute(statement, args);
          if (fault === "timeout after commit")
            throw new DOMException("SQL response timed out", "TimeoutError");
          throw new Error(`check ${fault}`);
        };
        const first = await attempt(() => check(world, saved));
        world.adapter.execute = execute;
        assert.equal(interrupted, true);
        assert.equal(first.ok, false);
        if (fault !== "transient before write")
          assert.match(first.error, /Check again in \d+ s/);
        const mid = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
        assert.equal(mid.reviews?.[0]?.canResend ?? false, false);
        const early = await attempt(() => resend(world, saved));
        assert.equal(early.ok, false);
        const stamped = await attempt(() => check(world, saved));
        assert.equal(stamped.ok, false);
        assert.match(stamped.error, /Check again in \d+ s/);
        const stamp = world.storedReviews(saved.caseId).find((review) =>
          review.jiraCreation === "sending")?.jiraSentAt;
        assert.equal(typeof stamp, "string");
        assert.ok(Math.abs(Date.now() - Date.parse(stamp!)) < 5_000);
        ageSend(world, saved.caseId);
        const ready = await attempt(() => check(world, saved));
        assert.equal(ready.ok, false);
        assert.match(ready.error, /yet to confirm/i);
        const offered = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
        assert.equal(offered.reviews?.[0]?.canResend, true);
        const resent = await resend(world, saved);
        assert.equal(resent.reviews?.filter((review) => review.state === "current").length, 1);
        assert.equal(posts(world), 1);
        assert.deepEqual(await closes(world, world.lastCreatedIssueId()!), [true, true]);
        assert.deepEqual(await closes(world, "900"), [true, true]);
        return;
      }
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      world.afterCreate(lostJira);
      await assert.rejects(world.createReview(saved));
      const id = world.lastCreatedIssueId()!;
      const execute = world.adapter.execute.bind(world.adapter);
      let interrupted = false;
      world.adapter.execute = async (statement, args) => {
        if (interrupted || !matches(statement, args)) return execute(statement, args);
        interrupted = true;
        if (fault !== "transient before write") await execute(statement, args);
        if (fault === "timeout after commit")
          throw new DOMException("SQL response timed out", "TimeoutError");
        throw new Error(`check ${fault}`);
      };
      const first = await attempt(() => check(world, saved));
      world.adapter.execute = execute;
      assert.equal(interrupted, true);
      assert.equal(first.ok, false);
      const mid = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
      assert.equal(mid.reviews?.[0]?.state, "pending");
      assert.deepEqual(await closes(world, id), [false, false]);
      const again = await check(world, saved);
      assert.deepEqual(
        [again.reviews?.[0]?.state, again.reviews?.[0]?.hasIssue, again.reviews?.[0]?.canConfirm],
        ["pending", true, true],
      );
      const confirmed = await check(world, saved, `LAB-${id}`);
      assert.equal(confirmed.reviews?.[0]?.state, "current");
      assert.deepEqual(await closes(world, id), [true, true]);
      assert.equal(posts(world), 1);
    });
  }
}

for (const { step, matches } of lifecycleSteps("resend")) {
  for (const fault of ["transient before write", "lost reply", "lost reply + readback fails", "timeout after commit"] as const) {
    test(`review resend recovers ${step} / ${fault}`, async () => {
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      ordinaryIssue(world);
      let firstPost = true;
      world.beforeJira((path, request) => {
        if (request.method === "POST" && path === "/rest/api/3/issue" && firstPost) {
          firstPost = false;
          throw new TypeError("fetch failed");
        }
      });
      await assert.rejects(world.createReview(saved));
      assert.equal(posts(world), 0);
      ageSend(world, saved.caseId);
      if (step !== "mark resend ready")
        await assert.rejects(check(world, saved), /yet to confirm/i);
      const execute = world.adapter.execute.bind(world.adapter);
      let hit = false;
      let failReads = false;
      let skippedRetain = false;
      world.adapter.execute = async (statement, args) => {
        const parameters = args ?? [];
        if (failReads && statement.includes("FROM asfound_imported_cases")) {
          failReads = false;
          throw new Error("readback fails");
        }
        if (step === "reserve send" && !skippedRetain && statement.startsWith("UPDATE asfound_imported_cases") &&
            typeof parameters[0] === "string" && parameters[0].includes('"jiraSuperseded":true')) {
          skippedRetain = true;
          return execute(statement, args);
        }
        if (hit || !matches(statement, parameters)) return execute(statement, args);
        hit = true;
        if (fault !== "transient before write") await execute(statement, args);
        if (fault === "lost reply + readback fails") failReads = true;
        if (fault === "timeout after commit")
          throw new DOMException("SQL response timed out", "TimeoutError");
        throw new Error(`resend ${fault}`);
      };
      if (step === "mark resend ready") await attempt(() => check(world, saved));
      else await attempt(() => world.invoke<CaseView>("resendCaseReview", resendPayload(saved)));
      world.adapter.execute = execute;
      assert.equal(hit, true);
      for (let click = 0; click < 6; click++) {
        const view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
        const live = view.reviews?.find((review) => !review.retained);
        if (live?.state === "current") break;
        const offered = uiActions(view);
        if (offered.includes("create")) {
          await world.invoke<CaseView>("createCaseReview", {
            ...resendPayload(saved), acknowledged: true,
          });
        } else if (live?.state === "pending" && live.canConfirm) {
          await attempt(() => check(world, saved, `LAB-${world.lastCreatedIssueId()!}`));
        } else if (live?.canResend) {
          await attempt(() => world.invoke<CaseView>("resendCaseReview", resendPayload(saved)));
        } else if (offered.includes("check")) {
          const checked = await attempt(() => check(world, saved));
          if (!checked.ok && /Check again in \d+ s/.test(checked.error)) ageSend(world, saved.caseId);
        } else {
          assert.fail(`no UI-reachable action for ${step} / ${fault}`);
        }
      }
      const end = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
      assert.equal(end.reviews?.find((review) => !review.retained)?.state, "current");
      assert.equal(posts(world), 1);
      assert.deepEqual(await closes(world, world.lastCreatedIssueId()!), [true, true]);
      assert.deepEqual(await closes(world, "900"), [true, true]);
    });
  }
}

for (const fault of ["empty", "timeout", "transient"] as const) {
  test(`Jira search ${fault} retains a pending issue until discovery is available`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    world.afterCreate(lostJira);
    await assert.rejects(world.createReview(saved));
    const id = world.lastCreatedIssueId()!;
    const issue = world.issues.get(id)!;
    const labels = issue.fields.labels;
    let interrupted = false;
    if (fault === "empty") issue.fields.labels = [];
    else world.beforeJira((path) => {
      if (path !== "/rest/api/3/search/jql" || interrupted) return;
      interrupted = true;
      if (fault === "timeout") throw new DOMException("Search timed out", "TimeoutError");
      throw new JiraError(503, "Search unavailable");
    });
    try {
      await assert.rejects(check(world, saved));
      assert.deepEqual(await closes(world, id), [false, false]);
    } finally {
      issue.fields.labels = labels;
    }
    const candidate = await check(world, saved);
    assert.deepEqual([candidate.reviews?.[0].state, candidate.reviews?.[0].hasIssue], ["pending", true]);
    assert.deepEqual(await closes(world, id), [false, false]);
    const confirmed = await check(world, saved, issue.key);
    assert.equal(confirmed.reviews?.[0].state, "current");
    assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
  });
}

for (const failure of ["500", "network", "timeout"] as const) {
  test(`IE-18 a Jira create ${failure} without an item has an explicit resend exit`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    ordinaryIssue(world);
    let requests = 0;
    world.beforeJira((path, request) => {
      if (request.method !== "POST" || path !== "/rest/api/3/issue" || requests++ !== 0) return;
      if (failure === "500") throw new JiraError(500, "Internal");
      if (failure === "network") throw new TypeError("fetch failed");
      throw new DOMException("Jira POST timed out", "TimeoutError");
    });
    await assert.rejects(world.createReview(saved));
    assert.equal(requests, 1);
    assert.equal(world.lastCreatedIssueId(), undefined);
    await assert.rejects(world.createReview(saved));
    assert.equal(requests, 1);
    assert.deepEqual(await closes(world, "900"), [true, true]);
    await assert.rejects(world.invoke("resendCaseReview", resendPayload(saved)),
      /Check the existing Jira review/i);
    assert.equal(requests, 1);
    await assert.rejects(check(world, saved), /Check again in \d+ s/);
    assert.equal(requests, 1);
    ageSend(world, saved.caseId);
    await assert.rejects(check(world, saved), /yet to confirm/i);
    const checked = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.deepEqual(
      [checked.reviews?.[0]?.state, checked.reviews?.[0]?.hasIssue, checked.reviews?.[0]?.canResend],
      ["pending", false, true],
    );
    assert.deepEqual(await closes(world, "900"), [true, true]);
    const resent = await world.invoke<CaseView>("resendCaseReview", resendPayload(saved));
    assert.equal(requests, 2);
    assert.equal(resent.reviews?.filter(({ state }) => state === "current").length, 1);
    const retained = resent.reviews?.find(({ retained }) => retained);
    assert.deepEqual([retained?.state, retained?.hasIssue], ["pending", false]);
    const created = world.lastCreatedIssueId()!;
    assert.deepEqual(await closes(world, created), [true, true]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
    const original = world.storedReviews(saved.caseId).find(({ jiraSuperseded }) => jiraSuperseded)!;
    assert.ok(original.jiraMarker);
    world.issues.set("777", {
      id: "777", key: "LAB-777",
      properties: { "asfound-case-review": { marker: original.jiraMarker } },
      fields: {
        project: { id: world.settings.projectId }, status: { name: "Open", id: "1" },
        labels: ["asfound-case-review", original.label], issuelinks: [],
      },
    });
    assert.deepEqual(await closes(world, "777"), [false, false]);
    assert.deepEqual(await closes(world, "900"), [true, true]);
    assert.equal(requests, 2);
  });
}

test("IE-18 resend checks for an existing review before sending and never duplicates it", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  let requests = 0;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue") requests++;
  });
  world.afterCreate(lostJira);
  await assert.rejects(world.createReview(saved));
  const id = world.lastCreatedIssueId()!;
  const issue = world.issues.get(id)!;
  const labels = [...issue.fields.labels];
  issue.fields.labels = [];
  await assert.rejects(check(world, saved), /Check again in \d+ s/);
  ageSend(world, saved.caseId);
  await assert.rejects(check(world, saved), /yet to confirm/i);
  assert.deepEqual(await closes(world, id), [false, false]);
  const checked = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.deepEqual([checked.reviews?.[0]?.state, checked.reviews?.[0]?.canResend], ["pending", true]);
  let searchFails = true;
  world.beforeJira((path, request) => {
    if (request.method === "POST" && path === "/rest/api/3/issue") requests++;
    if (searchFails && path === "/rest/api/3/search/jql") {
      searchFails = false;
      throw new JiraError(503, "Search unavailable");
    }
  });
  await assert.rejects(world.invoke("resendCaseReview", resendPayload(saved)));
  assert.equal(requests, 1);
  issue.fields.labels = labels;
  const adopted = await world.invoke<CaseView>("resendCaseReview", resendPayload(saved));
  assert.equal(requests, 1);
  assert.equal(world.storedReviews(saved.caseId).length, 1);
  const pending = adopted.reviews?.find(({ state }) => state === "pending");
  assert.deepEqual([pending?.hasIssue, pending?.canConfirm], [true, true]);
  assert.deepEqual(await closes(world, id), [false, false]);
  const confirmed = await check(world, saved, `LAB-${id}`);
  assert.equal(confirmed.reviews?.[0]?.state, "current");
  assert.deepEqual(await closes(world, id), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  assert.equal(requests, 1);
});

test("a pre-branch review with an issue ID and no provenance can be confirmed in Lab", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  const { issueId } = await world.createReview(saved);
  const row = world.storedRow(saved.caseId);
  const stored = JSON.parse(row.case_json) as { reviews: CaseReview[] };
  stored.reviews = stored.reviews.map(({ jiraReceipt, jiraMarker, ...rest }) => rest);
  world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  const issue = world.issues.get(issueId)!;
  delete issue.properties["asfound-case-review"];
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  await new Database(world.adapter).ensureSchema("cases");
  const view = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.deepEqual(
    [view.reviews?.[0]?.state, view.reviews?.[0]?.hasIssue, view.reviews?.[0]?.canConfirm],
    ["pending", true, true],
  );
  assert.deepEqual(await closes(world, issueId), [false, false]);
  const checked = await check(world, saved);
  assert.equal(checked.reviews?.[0]?.state, "pending");
  assert.deepEqual(await closes(world, issueId), [false, false]);
  const labels = [...issue.fields.labels];
  issue.fields.labels = ["asfound-case-review"];
  await assert.rejects(check(world, saved, `LAB-${issueId}`), /does not match/i);
  issue.fields.labels = labels;
  const description = issue.fields.description;
  issue.fields.description = undefined;
  await assert.rejects(check(world, saved, `LAB-${issueId}`), /does not match/i);
  issue.fields.description = description;
  const confirmed = await check(world, saved, `LAB-${issueId}`);
  assert.equal(confirmed.reviews?.[0]?.state, "current");
  assert.equal(world.storedReviews(saved.caseId)[0].jiraReceipt, true);
  assert.deepEqual(await closes(world, issueId), [true, true]);
  assert.deepEqual(await closes(world, "900"), [true, true]);
});

test("a confirmed association retains an unresolved origin after rebuilding the index", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(lostJira);
  await assert.rejects(world.createReview(saved));
  const associated = world.lastCreatedIssueId()!;
  await check(world, saved);
  await check(world, saved, `LAB-${associated}`);
  const issue = world.issues.get(associated)!;
  world.issues.set("401", {
    ...structuredClone(issue), id: "401", key: "LAB-401",
    fields: { ...issue.fields, labels: [], description: undefined },
  });
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  await new Database(world.adapter).ensureSchema("cases");
  assert.deepEqual(await closes(world, associated), [true, true]);
  assert.deepEqual(await closes(world, "401"), [false, false]);
  ordinaryIssue(world, issue.fields.labels);
  assert.deepEqual(await closes(world, "900"), [true, true]);
});

for (const missing of ["binding", "receipt"] as const) {
  test(`Lab shows a confirmed review as pending while its ${missing} is missing`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    const { issueId } = await world.createReview(saved);
    if (missing === "binding")
      world.adapter.db.prepare("DELETE FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?")
        .run(world.site, issueId);
    else
      world.adapter.db.prepare("DELETE FROM asfound_case_review_bindings WHERE site_id = ? AND binding_key = ?")
        .run(world.site, `receipt:${issueId}`);
    assert.deepEqual(await closes(world, issueId), [false, false]);
    const reopened = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.equal(reopened.reviews?.[0].state, "pending");
    const importedAgain = await world.invoke<CaseView>("importCase", { json: world.json, digest: saved.digest });
    assert.equal(importedAgain.reviews?.[0].state, "pending");
    assert.equal((await check(world, reopened)).reviews?.[0].state, "current");
    assert.deepEqual(await closes(world, issueId), [true, true]);
  });
}

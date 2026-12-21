import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaseView } from "../src/case-import.ts";
import { Database } from "../src/database.ts";
import {
  caseReviewRefusalMessage,
  NATIVE_RELEASE_REFUSAL_MESSAGES,
  RELEASE_APPROVAL_REQUIRED,
} from "../src/containment.ts";
import { createReviewWorld } from "./case-review-fixture.ts";

for (const interruption of ["SQL confirmation", "Jira reply"] as const) {
  test(`IE-02 refuses closure after interrupted ${interruption}, including before label recovery`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    world.afterCreate(() => {
      if (interruption === "Jira reply") throw new Error("Jira create acknowledgement interrupted");
      world.adapter.failBeforeQuery = "UPDATE asfound_imported_cases";
    });
    await assert.rejects(world.createReview(saved));
    const id = world.lastCreatedIssueId()!;
    assert.ok(id);
    assert.equal(world.storedReviews(saved.caseId)[0].issueId, undefined);
    const before = [];
    before.push((await world.validateEvent(id, "Released")).result);
    before.push((await world.validateEvent(id, "Done")).result);
    const issue = world.issues.get(id)!;
    if (interruption === "SQL confirmation") issue.fields.labels = [];
    world.failLabelUpdateOnce(403);
    const amended = await world.amend(saved);
    before.push((await world.validateEvent(id)).result);
    const review = world.storedReviews(saved.caseId)[0];
    const retry = {
      caseId: saved.caseId, revision: amended.revision, calibrationId: review.calibrationId,
      reviewRevision: review.revision, reportHash: review.reportHash,
    };
    world.failLabelUpdateOnce(403);
    await assert.rejects(world.invoke("syncStaleCaseReview", retry), /evidence is unavailable/i);
    assert.equal(world.storedReviews(saved.caseId)[0].issueId, id);
    assert.deepEqual(before, [false, false, false]);
    assert.equal((await world.validateEvent(id)).result, false);
    await world.invoke("syncStaleCaseReview", retry);
    assert.equal(world.storedReviews(saved.caseId)[0].jiraStale, true);
    assert.equal((await world.validateEvent(id, "Done")).result, false);
    const replacement = await world.createReview(amended);
    assert.deepEqual(await world.validateEvent(replacement.issueId, "Done"), { result: true });
    assert.equal((await world.validateEvent(id, "Done")).result, false);
  });
}

test("IE-03 a deferred upgrade never mistakes retained stale reviews for fresh storage", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  await world.amend(saved);
  assert.equal((await world.validateEvent(issueId)).result, false);
  assert.ok(world.adapter.migrations.delete("asfound_027_lot_customer_conflicts"));
  const before = world.adapter.migrationCalls;
  const pending = await world.validateEvent(issueId);
  world.adapter.migrations.add("asfound_027_lot_customer_conflicts");
  assert.equal(world.adapter.migrationCalls, before);
  assert.equal((await world.validateEvent(issueId)).result, false);
  assert.equal(pending.result, false);
});

test("IE-03 a fresh core-only install does no DDL during ordinary validation", async () => {
  const world = await createReviewWorld();
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings; DROP TABLE asfound_imported_cases");
  world.adapter.migrations.delete("asfound_022_imported_cases");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  world.adapter.db.exec("UPDATE asfound_schema SET version = 5");
  world.issues.set("900", {
    id: "900", key: "LAB-900", properties: {},
    fields: { project: { id: world.settings.projectId }, status: { name: "Open", id: "1" }, labels: [], issuelinks: [] },
  });
  const calls = world.adapter.migrationCalls;
  assert.deepEqual(await world.validateEvent("900"), { result: true });
  assert.equal(world.adapter.migrationCalls, calls);
  assert.equal(world.adapter.migrations.has("asfound_022_imported_cases"), false);
});

test("IE-03 the lazy migration binds retained reviews before admitting current evidence", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const original = await world.createReview(saved);
  const replacement = await world.createReview(await world.amend(saved));
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  assert.equal((await world.validateEvent(original.issueId)).result, false);
  assert.equal((await world.validateEvent(replacement.issueId)).result, false);
  await new Database(world.adapter).ensureSchema("cases");
  assert.equal((await world.validateEvent(original.issueId)).result, false);
  assert.equal((await world.validateEvent(replacement.issueId)).result, true);
});

test("IE-03 slow backfill resumes inside a retained case with many reviews", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  await world.createReview(saved);
  const stored = JSON.parse(world.storedRow(saved.caseId).case_json);
  for (let i = 0; i < 20; i++) stored.reviews.push({
    ...stored.reviews[0], issueId: String(400 + i), label: `retained-${i}`,
  });
  world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  let time = 0;
  let invocationStart = 0;
  world.adapter.beforeQuery = async () => {
    time += 1_000;
    if (time - invocationStart >= 25_000) throw new Error("SQL invocation timed out");
  };
  let ready = false;
  for (let step = 0; step < 10 && !ready; step++) {
    invocationStart = time;
    try {
      await new Database(world.adapter, () => time).ensureSchema("cases");
      ready = true;
    } catch (error: unknown) {
      assert.match(String(error), /Finishing lab storage setup/);
    }
  }
  world.adapter.beforeQuery = undefined;
  assert.equal(ready, true);
  const rows = world.adapter.db.prepare(
    "SELECT issue_id FROM asfound_case_review_bindings WHERE site_id = ? AND verified = TRUE",
  ).all(world.site);
  assert.equal(rows.length, 21);
});

test("IE-04 a current review cannot override the native orphan-hold refusal", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  world.issues.get(issueId)!.fields.labels.push("asfound-held");
  assert.equal((await world.validateEvent(issueId)).result, false);
});

test("IE-04 a retained hold marker reports hold-marker and an item read mismatch reports unverifiable", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  const issue = world.issues.get(issueId)!;
  issue.fields.labels.push("asfound-held");
  const held = await world.validate(issueId, "Released");
  assert.deepEqual(held, {
    allowed: false,
    reason: RELEASE_APPROVAL_REQUIRED,
    context: "hold-marker",
  });
  assert.equal(caseReviewRefusalMessage(held.context), NATIVE_RELEASE_REFUSAL_MESSAGES["hold-marker"]);
  issue.id = "999";
  const unverified = await world.validate(issueId, "Released");
  assert.deepEqual(unverified, {
    allowed: false,
    reason: RELEASE_APPROVAL_REQUIRED,
    context: "unverifiable",
  });
  assert.equal(caseReviewRefusalMessage(unverified.context), RELEASE_APPROVAL_REQUIRED);
});

test("IE-04 unrelated issues ignore corrupt and unreadable case bodies across two pages", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  world.issues.set("900", { ...world.issues.get(issueId)!, id: "900", key: "LAB-900" });
  for (let i = 0; i < 50; i++) {
    await world.database.insertImportedCase(
      world.site, world.settings.projectId,
      { ...JSON.parse(world.json), caseId: `other-${i}` }, "step", "", saved.revision,
      JSON.stringify(world.settings),
    );
  }
  const lookup = (statement: string) => statement.includes("FROM asfound_imported_cases");
  const start = world.adapter.calls.length;
  const healthy = await world.validateEvent("900");
  const reads = world.adapter.calls.slice(start).filter(({ statement }) => lookup(statement));
  assert.deepEqual(healthy, { result: true });
  world.corruptStoredCase("other-49", "{");
  const corrupt = await world.validateEvent("900");
  world.adapter.failBeforeQuery = "FROM asfound_imported_cases";
  const unavailable = await world.validateEvent("900");
  assert.deepEqual({ corrupt, unavailable, reads: reads.length }, {
    corrupt: { result: true }, unavailable: { result: true }, reads: 0,
  });
});

test("IE-05 retained review uses its original case after project change and refuses missing evidence", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  await world.amend(saved);
  await world.resetAndConfigure("20000");
  const moved = await world.validateEvent(issueId);
  world.adapter.db.prepare("DELETE FROM asfound_imported_cases WHERE case_id = ?").run(saved.caseId);
  const missing = await world.validateEvent(issueId);
  assert.deepEqual([moved.result, missing.result], [false, false]);
  assert.doesNotMatch(missing.errorMessage!, /10000|20000|Harbor/);
});

test("IE-05 missing settings do not hide an acknowledged retained review from Done validation", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  await world.amend(saved);
  world.adapter.db.prepare("DELETE FROM asfound_settings WHERE site_id = ?").run(world.site);
  assert.equal((await world.validateEvent(issueId, "Done")).result, false);
});

test("IE-02 an authoritative receipt supersedes provisional Lab recovery", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(() => { throw new Error("Jira create acknowledgement interrupted"); });
  await assert.rejects(world.createReview(saved));
  const issueId = world.lastCreatedIssueId()!;
  const review = world.storedReviews(saved.caseId)[0];
  await world.invoke("checkCaseReview", {
    caseId: saved.caseId, revision: review.revision,
    calibrationId: review.calibrationId, reportHash: review.reportHash,
  });
  assert.equal(world.storedReviews(saved.caseId)[0].jiraIdentityUnverified, true);
  assert.equal((await world.validateEvent(issueId)).result, false);
  await world.database.bindCaseReview(world.site, world.settings.projectId, saved.caseId, review.label, issueId);
  assert.deepEqual(await world.validateEvent(issueId), { result: true });
});

test("IE-06 missing comparison fields and duplicate matching review entries fail closed", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  const original = JSON.parse(world.storedRow(saved.caseId).case_json);
  const entry = original.reviews[0];
  const { reportHash: _hash, calibrationId: _calibration, ...incomplete } = entry;
  world.corruptStoredCase(saved.caseId, JSON.stringify({ ...original, reviews: [incomplete] }));
  const missing = await world.validateEvent(issueId);
  world.corruptStoredCase(saved.caseId, JSON.stringify({ ...original, reviews: [entry, entry] }));
  const duplicate = await world.validateEvent(issueId);
  const reopened = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.deepEqual([missing.result, duplicate.result], [false, false]);
  assert.deepEqual(reopened.reviews?.map(({ state }) => state), ["pending", "pending"]);
});

test("IE-08 the validator exposes fixed typed guidance for the Jira adapter", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  await world.amend(saved);
  const stale = await world.validate(issueId);
  world.corruptStoredCase(saved.caseId, "{");
  const unavailable = await world.validate(issueId);
  assert.deepEqual([stale.allowed, stale.context, unavailable.allowed, unavailable.context],
    [false, "review-stale", false, "review-unavailable"]);
  assert.match(stale.reason!, /use its current review, or choose Create Jira review if none exists/);
  assert.match(unavailable.reason!, /Retry, or open the saved case in Lab and use the Jira review action shown there/);
  for (const { reason, context } of [stale, unavailable]) {
    assert.equal(reason, caseReviewRefusalMessage(context));
    assert.doesNotMatch(reason!, /second-person|Harbor|PRS-|[0-9a-f]{64}/i);
  }
  assert.equal(caseReviewRefusalMessage("setup-check"), undefined);
});

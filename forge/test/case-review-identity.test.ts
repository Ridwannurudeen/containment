import assert from "node:assert/strict";
import { test } from "node:test";
import { Database } from "../src/database.ts";
import { JiraError } from "../src/jira.ts";
import { createReviewWorld, type ReviewWorld } from "./case-review-fixture.ts";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function ordinaryIssue(world: ReviewWorld) {
  world.issues.set("900", {
    id: "900", key: "LAB-900", properties: {},
    fields: { project: { id: world.settings.projectId }, status: { name: "Open", id: "1" }, labels: [], issuelinks: [] },
  });
}

async function destinations(world: ReviewWorld, issueId: string) {
  return [
    (await world.validateEvent(issueId, "Done")).result,
    (await world.validateEvent(issueId, "Released")).result,
  ];
}

test("IE-10 a claim readback failure before POST neither blocks unrelated transitions nor strands the create", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  world.adapter.failBeforeQuery = "SELECT project_id, case_id, claim_label, issue_id FROM asfound_case_review_bindings";
  await assert.rejects(world.createReview(saved));
  assert.equal(world.writes.length, 0);
  assert.deepEqual(await destinations(world, "900"), [true, true]);
  const review = await world.createReview(saved);
  assert.equal(world.writes.length, 1);
  assert.deepEqual(await destinations(world, review.issueId), [true, true]);
});

for (const fault of ["Jira reply", "binding write"]) {
  test(`IE-10 ${fault} recovery and replacement leave unrelated transitions available`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    ordinaryIssue(world);
    world.afterCreate(() => {
      if (fault === "Jira reply") throw new Error("Lost Jira create acknowledgement");
      world.adapter.failBeforeQuery = "UPDATE asfound_case_review_bindings SET issue_id";
    });
    await assert.rejects(world.createReview(saved));
    const original = world.lastCreatedIssueId()!;
    const amended = await world.amend(saved);
    const review = world.storedReviews(saved.caseId)[0];
    await world.invoke("syncStaleCaseReview", {
      caseId: saved.caseId, revision: amended.revision, calibrationId: review.calibrationId,
      reviewRevision: review.revision, reportHash: review.reportHash,
    });
    const replacement = await world.createReview(amended);
    assert.deepEqual(await destinations(world, original), [false, false]);
    assert.deepEqual(await destinations(world, replacement.issueId), [true, true]);
    assert.deepEqual(await destinations(world, "900"), [true, true]);
  });
}

test("IE-11 a delayed backfill cannot resurrect a definitively rejected claim", { timeout: 5000 }, async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  const resumeCases = signal();
  const casesPaused = signal();
  const resumeBinding = signal();
  const bindingPaused = signal();
  const createReached = signal();
  const ready = world.adapter.db.prepare(
    "DELETE FROM asfound_case_review_bindings WHERE binding_key LIKE 'migration:ready%'",
  );
  ready.run();
  world.adapter.beforeQuery = async (statement) => {
    if (!statement.includes("SELECT site_id, project_id, case_key, case_id, case_json")) return;
    world.adapter.beforeQuery = undefined;
    casesPaused.resolve();
    await resumeCases.promise;
  };
  const delayed = new Database(world.adapter).ensureSchema("cases");
  await casesPaused.promise;
  await new Database(world.adapter).ensureSchema("cases");
  let reject = false;
  world.afterCreate(() => {
    createReached.resolve();
    // Delay the simulated definite response at the SQL cleanup boundary.
    reject = true;
    throw new JiraError(429, "Rate limited");
  });
  const create = world.createReview(saved);
  const rejected = assert.rejects(create);
  try {
    await createReached.promise;
    world.adapter.beforeQuery = async (statement) => {
      if (reject && statement.startsWith("UPDATE asfound_imported_cases")) {
        reject = false;
        resumeCases.resolve();
        // A fenced worker may decline to write the snapshot at all.
        await Promise.race([bindingPaused.promise, delayed]);
      } else if (statement.includes("INSERT IGNORE INTO asfound_case_review_bindings")) {
        bindingPaused.resolve();
        await resumeBinding.promise;
      }
    };
    await rejected;
    world.issues.delete(world.lastCreatedIssueId()!);
    assert.equal(world.storedReviews(saved.caseId).length, 0);
    assert.deepEqual(await destinations(world, "900"), [true, true]);
  } finally {
    resumeCases.resolve();
    resumeBinding.resolve();
    await delayed;
    world.adapter.beforeQuery = undefined;
  }
  assert.equal(world.adapter.db.prepare(
    "SELECT binding_key FROM asfound_case_review_bindings WHERE site_id = ? AND binding_key LIKE 'claim:%'",
  ).all(world.site).length, 0);
  assert.deepEqual(await destinations(world, "900"), [true, true]);
});

test("IE-12 legacy search recovery does not certify the copied issue or release the original", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  await world.amend(saved);
  const issue = world.issues.get(issueId)!;
  world.issues.set("900", { ...structuredClone(issue), id: "900", key: "LAB-900" });
  issue.fields.labels = [];
  const stored = JSON.parse(world.storedRow(saved.caseId).case_json);
  const { revision, calibrationId, reportHash, label, jiraStale } = world.storedReviews(saved.caseId)[0];
  // The legacy resolver persisted the search result in exactly this shape,
  // identical to an acknowledgement. It never stored receipt provenance.
  stored.reviews = [{ revision, calibrationId, reportHash, label, issueId: "900", jiraStale }];
  world.corruptStoredCase(saved.caseId, JSON.stringify(stored));
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  assert.deepEqual(await destinations(world, issueId), [false, false]);
  await new Database(world.adapter).ensureSchema("cases");
  assert.deepEqual(await destinations(world, issueId), [false, false]);
  assert.deepEqual(await destinations(world, "900"), [false, false]);
  assert.equal(await world.database.getVerifiedCaseReviewIssue(world.site, world.settings.projectId, saved.caseId, label), undefined);
});

test("IE-13 retained issue identity survives loss of its binding, settings and migration receipts", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const original = await world.createReview(saved);
  const replacement = await world.createReview(await world.amend(saved));
  ordinaryIssue(world);
  world.issues.get(original.issueId)!.fields.labels = [];
  world.issues.get(original.issueId)!.fields.description = undefined;
  world.adapter.db.prepare("DELETE FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?")
    .run(world.site, original.issueId);
  assert.deepEqual(await destinations(world, original.issueId), [false, false]);
  assert.deepEqual(await destinations(world, replacement.issueId), [true, true]);
  assert.deepEqual(await destinations(world, "900"), [true, true]);
  world.adapter.db.prepare("DELETE FROM asfound_settings WHERE site_id = ?").run(world.site);
  world.adapter.migrations.delete("asfound_022_imported_cases");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  assert.deepEqual(await destinations(world, original.issueId), [false, false]);
  assert.deepEqual(await destinations(world, "900"), [true, true]);
});

test("IE-11 a delayed create retry cannot recreate a claim removed after a definite rejection", { timeout: 5000 }, async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.adapter.failBeforeQuery = "INSERT IGNORE INTO asfound_case_review_bindings";
  await assert.rejects(world.createReview(saved));
  const paused = signal();
  const resume = signal();
  world.adapter.beforeQuery = async (statement) => {
    if (!statement.startsWith("INSERT IGNORE INTO asfound_case_review_bindings")) return;
    world.adapter.beforeQuery = undefined;
    paused.resolve();
    await resume.promise;
  };
  const delayed = assert.rejects(world.createReview(saved));
  await paused.promise;
  try {
    world.afterCreate(() => { throw new JiraError(429, "Rate limited"); });
    await assert.rejects(world.createReview(saved));
  } finally {
    resume.resolve();
    await delayed;
  }
  assert.equal(world.writes.length, 1);
  assert.equal(world.storedReviews(saved.caseId).length, 0);
  assert.deepEqual(world.adapter.db.prepare(
    "SELECT binding_key FROM asfound_case_review_bindings WHERE site_id = ? AND binding_key LIKE 'claim:%'",
  ).all(world.site), []);
});

test("IE-12 a recovered reference remains refused if the Jira description changes", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(() => { throw new Error("Lost Jira create acknowledgement"); });
  await assert.rejects(world.createReview(saved));
  const issueId = world.lastCreatedIssueId()!;
  await world.amend(saved);
  assert.equal(world.storedReviews(saved.caseId)[0].issueId, issueId);
  world.issues.get(issueId)!.fields.description = undefined;
  assert.deepEqual(await destinations(world, issueId), [false, false]);
  ordinaryIssue(world);
  assert.deepEqual(await destinations(world, "900"), [true, true]);
});

for (const state of ["missing", "incomplete"] as const) {
  test(`IE-13 the retained case can refuse a known issue while the index is ${state}`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    const { issueId } = await world.createReview(saved);
    await world.amend(saved);
    world.issues.get(issueId)!.fields.labels = [];
    world.issues.get(issueId)!.fields.description = undefined;
    if (state === "missing") {
      world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
      world.adapter.migrations.delete("asfound_028_case_review_bindings");
    } else {
      world.adapter.db.exec("DELETE FROM asfound_case_review_bindings");
    }
    assert.deepEqual(await destinations(world, issueId), [false, false]);
    ordinaryIssue(world);
    assert.deepEqual(await destinations(world, "900"), [true, true]);
  });
}

test("IE-12 a late create receipt replaces provisional provenance in retained history", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(() => { throw new Error("Lost Jira create acknowledgement"); });
  await assert.rejects(world.createReview(saved));
  const issueId = world.lastCreatedIssueId()!;
  const { label, revision, calibrationId, reportHash } = world.storedReviews(saved.caseId)[0];
  const check = { caseId: saved.caseId, revision, calibrationId, reportHash };
  await world.invoke("checkCaseReview", check);
  assert.equal(world.storedReviews(saved.caseId)[0].jiraIdentityUnverified, true);
  await world.database.bindCaseReview(world.site, world.settings.projectId, saved.caseId, label, issueId);
  await world.invoke("checkCaseReview", check);
  assert.equal(world.storedReviews(saved.caseId)[0].jiraReceipt, true);
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  await new Database(world.adapter).ensureSchema("cases");
  assert.deepEqual(await destinations(world, issueId), [true, true]);
});

test("IE-10 a recovered authoritative ID releases an unrelated provisional search match", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(() => { throw new Error("Lost Jira create acknowledgement"); });
  await assert.rejects(world.createReview(saved));
  const issueId = world.lastCreatedIssueId()!;
  const original = world.issues.get(issueId)!;
  world.issues.set("900", { ...structuredClone(original), id: "900", key: "LAB-900" });
  original.fields.labels = [];
  const { label, revision, calibrationId, reportHash } = world.storedReviews(saved.caseId)[0];
  const check = { caseId: saved.caseId, revision, calibrationId, reportHash };
  await world.invoke("checkCaseReview", check);
  assert.equal(world.storedReviews(saved.caseId)[0].issueId, "900");
  await world.database.bindCaseReview(world.site, world.settings.projectId, saved.caseId, label, issueId);
  await world.invoke("checkCaseReview", check);
  assert.equal(world.storedReviews(saved.caseId)[0].issueId, issueId);
  assert.deepEqual(await destinations(world, "900"), [true, true]);
  for (const target of ["Done", "Released"]) {
    world.adapter.failBeforeQuery = "FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?";
    assert.equal((await world.validateEvent("900", target)).result, true);
  }
  await world.amend(saved);
  assert.deepEqual(await destinations(world, issueId), [false, false]);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaseView } from "../src/case-import.ts";
import { createReviewWorld } from "./case-review-fixture.ts";

test("a stale review after a revision change is refused for closing or releasing, and a current replacement is accepted", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const first = await world.createReview(saved);
  const amended = await world.amend(saved);
  const current = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(current.reviews?.[0].state, "stale");
  assert.notEqual(amended.revision, saved.revision);

  const closing = await world.validate(first.issueId, "Done");
  assert.equal(closing.allowed, false);
  assert.ok(closing.reason);
  const releasing = await world.validate(first.issueId, "Released");
  assert.equal(releasing.allowed, false);
  assert.ok(releasing.reason);

  const replacement = await world.createReview(amended);
  assert.notEqual(replacement.issueId, first.issueId);
  assert.equal((await world.validate(replacement.issueId, "Released")).allowed, true);
  assert.equal((await world.validate(replacement.issueId, "Done")).allowed, true);
  assert.equal((await world.validate(first.issueId, "Released")).allowed, false);
  assert.equal((await world.validate(first.issueId, "Done")).allowed, false);

  // Closing (Done) is refused even when Done is not a configured release status.
  const plain = await createReviewWorld({ settings: { additionalReleaseStatuses: [] } });
  const savedPlain = await plain.savePressure();
  const stalePlain = await plain.createReview(savedPlain);
  const amendedPlain = await plain.amend(savedPlain);
  assert.equal((await plain.validate(stalePlain.issueId, "Done")).allowed, false);
  const currentPlain = await plain.createReview(amendedPlain);
  assert.equal((await plain.validate(currentPlain.issueId, "Done")).allowed, true);
});

test("a hash-only change is refused even when the saved revision is unchanged", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  world.rewriteStoredCase(saved.caseId, (document) => {
    document.measurements[0].value += 1;
  });
  const current = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(current.revision, saved.revision);
  assert.equal(world.storedRow(saved.caseId).revision, saved.revision);
  assert.notEqual(current.report!.hash, saved.report!.hash);
  assert.equal(current.reviews?.[0].state, "stale");
  const result = await world.validate(issueId, "Released");
  assert.equal(result.allowed, false);
  assert.ok(result.reason);
});

test("a failed stale-label sync does not bypass refusal of the stale review", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  world.failLabelUpdateOnce(403);
  await world.amend(saved);
  const current = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.equal(current.reviews?.[0].state, "stale");
  assert.equal(current.reviews?.[0].jiraStalePending, true);
  assert.ok(!world.issues.get(issueId)!.fields.labels.includes("asfound-case-review-stale"));
  const result = await world.validate(issueId, "Released");
  assert.equal(result.allowed, false);
  assert.ok(result.reason);
});

test("removed labels, copied labels and unrelated issues do not bypass or forge the review check", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const first = await world.createReview(saved);
  const amended = await world.amend(saved);
  const replacement = await world.createReview(amended);
  const staleIssue = world.issues.get(first.issueId)!;
  const currentIssue = world.issues.get(replacement.issueId)!;
  const staleLabels = [...staleIssue.fields.labels];
  const currentLabels = [...currentIssue.fields.labels];
  assert.ok(staleLabels.includes("asfound-case-review-stale"));
  assert.ok(!currentLabels.includes("asfound-case-review-stale"));

  // Removing every label from the stale review does not make it current.
  staleIssue.fields.labels = [];
  assert.equal((await world.validate(first.issueId, "Released")).allowed, false);

  // Copying the current replacement's labels onto the stale review does not make it current.
  staleIssue.fields.labels = [...currentLabels];
  assert.equal((await world.validate(first.issueId, "Released")).allowed, false);

  // Copying the stale labels onto the current replacement does not make it stale.
  currentIssue.fields.labels = [...staleLabels];
  assert.equal((await world.validate(replacement.issueId, "Released")).allowed, true);

  // An unrelated Jira item carrying copied review labels is not a saved review claim.
  world.issues.set("900", {
    id: "900",
    key: "LAB-900",
    properties: {},
    fields: {
      project: { id: world.settings.projectId },
      status: { id: "10", name: "To Do" },
      labels: [...staleLabels],
      summary: "Unrelated Jira item",
      issuelinks: [],
    },
  });
  assert.equal((await world.validate("900", "Released")).allowed, true);
  assert.equal((await world.validate(first.issueId, "Released")).allowed, false);
});

test("an amendment racing validation fails closed", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const { issueId } = await world.createReview(saved);
  assert.equal((await world.validate(issueId, "Released")).allowed, true);

  let caseReads = 0;
  let amendedDuringRace = false;
  world.adapter.beforeQuery = async (statement) => {
    if (!statement.includes("FROM asfound_imported_cases") || !statement.includes("case_key = ?"))
      return;
    caseReads++;
    if (caseReads === 2) {
      world.adapter.beforeQuery = undefined;
      await world.amend(saved);
      amendedDuringRace = true;
    }
  };
  const raced = await world.validate(issueId, "Released");
  world.adapter.beforeQuery = undefined;
  assert.equal(amendedDuringRace, true);
  assert.equal(caseReads, 2);
  assert.equal(raced.allowed, false);
  assert.ok(raced.reason);
});

test("unavailable imported-case evidence fails closed", async () => {
  // A storage read failure while checking the saved review.
  const unreadable = await createReviewWorld();
  const savedUnreadable = await unreadable.savePressure();
  const itemUnreadable = await unreadable.createReview(savedUnreadable);
  unreadable.adapter.failBeforeQuery = "FROM asfound_imported_cases";
  const readFailure = await unreadable.validate(itemUnreadable.issueId, "Released");
  assert.equal(readFailure.allowed, false);
  assert.ok(readFailure.reason);

  // A corrupt stored case row.
  const corrupt = await createReviewWorld();
  const savedCorrupt = await corrupt.savePressure();
  const itemCorrupt = await corrupt.createReview(savedCorrupt);
  corrupt.corruptStoredCase(savedCorrupt.caseId, "{");
  const corruptResult = await corrupt.validate(itemCorrupt.issueId, "Released");
  assert.equal(corruptResult.allowed, false);
  assert.ok(corruptResult.reason);

  // A stored case whose evidence cannot be recomputed.
  const invalid = await createReviewWorld();
  const savedInvalid = await invalid.savePressure();
  const itemInvalid = await invalid.createReview(savedInvalid);
  invalid.rewriteStoredCase(savedInvalid.caseId, (document) => {
    document.measurements[0].value = 1e99;
  });
  const invalidResult = await invalid.validate(itemInvalid.issueId, "Released");
  assert.equal(invalidResult.allowed, false);
  assert.ok(invalidResult.reason);
});

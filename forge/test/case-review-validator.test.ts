import assert from "node:assert/strict";
import { test } from "node:test";
import { createReviewWorld } from "./case-review-fixture.ts";

const stale = {
  result: false,
  errorMessage: "This imported case review is stale. Open the saved case in Lab and use its current review, or choose Create Jira review if none exists.",
};
const unavailable = {
  result: false,
  errorMessage: "The imported case review could not be verified. Retry, or open the saved case in Lab and use the Jira review action shown there.",
};

for (const target of ["Done", "Released"]) {
  test(`IE-08 Jira ${target} guides an outdated review to its replacement`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    const { issueId } = await world.createReview(saved);
    const amended = await world.amend(saved);
    const replacement = await world.createReview(amended);

    assert.deepEqual(await world.validateEvent(issueId, target), stale);
    assert.deepEqual(await world.validateEvent(replacement.issueId, target), { result: true });
  });

  test(`IE-08 Jira ${target} gives recovery guidance for unreadable review evidence`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    const { issueId } = await world.createReview(saved);
    world.corruptStoredCase(saved.caseId, "{");

    assert.deepEqual(await world.validateEvent(issueId, target), unavailable);
  });

  test(`IE-08 Jira ${target} gives recovery guidance when an amendment races verification`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    const { issueId } = await world.createReview(saved);
    let caseReads = 0;
    let amended = false;
    world.adapter.beforeQuery = async (statement) => {
      if (!statement.includes("FROM asfound_imported_cases") || !statement.includes("case_key = ?"))
        return;
      if (++caseReads !== 2) return;
      world.adapter.beforeQuery = undefined;
      await world.amend(saved);
      amended = true;
    };

    const result = await world.validateEvent(issueId, target);
    assert.equal(amended, true);
    assert.deepEqual(result, unavailable);
  });
}

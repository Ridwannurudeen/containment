import assert from "node:assert/strict";
import { test } from "node:test";
import { renderEvidenceComment } from "../../forge/src/evidence-comment.ts";
import { createEvidenceCommentFinder } from "../src/jira.js";

test("R8-D: a 503 app identity lookup retries and recovers on the same remote finder", async () => {
  const hash = "a".repeat(64);
  const body = renderEvidenceComment({
    headline: "Stored evidence",
    evidence: `look-back ${hash}`,
  });
  let identityReads = 0;
  let commentReads = 0;
  const finder = createEvidenceCommentFinder(
    async (input) => {
      if (new URL(String(input)).pathname === "/rest/api/3/myself") {
        identityReads++;
        return identityReads === 1
          ? new Response(null, { status: 503 })
          : Response.json({ accountId: "asfound-app", accountType: "app" });
      }
      commentReads++;
      return Response.json({
        comments: [
          { body, author: { accountId: "foreign-app" } },
          ...(commentReads > 1
            ? [{ body, author: { accountId: "asfound-app" } }]
            : []),
        ],
        total: commentReads > 1 ? 2 : 1,
      });
    },
    "https://jira.invalid",
    "system-token",
  );
  await assert.rejects(finder("LAB-100", `look-back ${hash}`), /HTTP 503/);
  assert.equal(commentReads, 0);
  assert.equal(await finder("LAB-100", `look-back ${hash}`), false);
  assert.equal(await finder("LAB-100", `look-back ${hash}`), true);
  assert.equal(identityReads, 2);
  assert.equal(commentReads, 2);
});

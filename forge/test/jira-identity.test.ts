import assert from "node:assert/strict";
import { test } from "node:test";
import { renderEvidenceComment } from "../src/evidence-comment.ts";
import { Jira, JiraError } from "../src/jira.ts";

test("R8-D: a 503 app identity lookup retries and recovers on the same Jira adapter", async () => {
  const body = renderEvidenceComment({
    headline: "Stored evidence",
    evidence: `look-back ${"a".repeat(64)}`,
  });
  let identityReads = 0;
  let commentReads = 0;
  const jira = new Jira(async (path, options) => {
    assert.equal(options.method, "GET");
    if (path === "/rest/api/3/myself") {
      identityReads++;
      const status = identityReads === 1 ? 503 : 200;
      return {
        status,
        ok: status === 200,
        text: async () =>
          JSON.stringify({ accountId: "asfound-app", accountType: "app" }),
      };
    }
    commentReads++;
    return {
      status: 200,
      ok: true,
      text: async () =>
        JSON.stringify({
          comments: [
            { id: "1", body, author: { accountId: "foreign-app" } },
            { id: "2", body, author: { accountId: "asfound-app" } },
          ],
          total: 2,
        }),
    };
  });
  await assert.rejects(
    jira.evidenceComments("100"),
    (error: unknown) => error instanceof JiraError && error.status === 503,
  );
  assert.equal(commentReads, 0);
  assert.deepEqual(await jira.evidenceComments("100"), [{ id: "2", body }]);
  assert.deepEqual(await jira.evidenceComments("100"), [{ id: "2", body }]);
  assert.equal(identityReads, 2);
  assert.equal(commentReads, 2);
});

test("R8-D: every Forge document write rejects invalid ADF before transport", async () => {
  let writes = 0;
  const jira = new Jira(async () => {
    writes++;
    return { status: 201, ok: true, text: async () => '{"id":"1"}' };
  });
  const invalid = {
    type: "doc",
    version: 1,
    content: [{ type: "mention", attrs: { id: "alice" } }],
  };
  await assert.rejects(jira.postEvidenceBody("100", invalid), /invalid/i);
  await assert.rejects(
    jira.updateEvidenceComment("100", "1", invalid),
    /invalid/i,
  );
  assert.equal(writes, 0);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { renderEvidenceComment } from "../src/evidence-comment.js";
import { Jira, JiraError } from "../src/jira.js";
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
                text: async () => JSON.stringify({ accountId: "asfound-app", accountType: "app" }),
            };
        }
        commentReads++;
        return {
            status: 200,
            ok: true,
            text: async () => JSON.stringify({
                comments: [
                    { id: "1", body, author: { accountId: "foreign-app" } },
                    { id: "2", body, author: { accountId: "asfound-app" } },
                ],
                total: 2,
            }),
        };
    });
    await assert.rejects(jira.evidenceComments("100"), (error) => error instanceof JiraError && error.status === 503);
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
    await assert.rejects(jira.updateEvidenceComment("100", "1", invalid), /invalid/i);
    assert.equal(writes, 0);
});
test("K3 erasing a mention preserves the original Jira comment audience", async () => {
    let visibility = { type: "role", value: "Administrators", identifier: "10002" };
    const writes = [];
    const jira = new Jira(async (path, options) => {
        if (path === "/rest/api/3/myself")
            return Response.json({ accountId: "asfound-app", accountType: "app" });
        if (options.method === "PUT") {
            writes.push(JSON.parse(options.body));
            return new Response(null, { status: 204 });
        }
        return Response.json({
            comments: [{
                    id: "1",
                    author: { accountId: "asfound-app" },
                    body: renderEvidenceComment({
                        headline: "Historical evidence",
                        evidence: `look-back ${"a".repeat(64)}`,
                        confirmedBy: "restricted-confirmer",
                    }),
                    visibility,
                }],
            total: 1,
        });
    });
    await jira.privacyCommentPage("100", 0, "restricted-confirmer");
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].visibility, visibility);
    assert.match(JSON.stringify(writes[0]), /Former user/);
    assert.doesNotMatch(JSON.stringify(writes[0]), /restricted-confirmer/);
    visibility = { type: "role" };
    await assert.rejects(jira.privacyCommentPage("100", 0, "restricted-confirmer"), /audience could not be verified/);
    assert.equal(writes.length, 1);
});

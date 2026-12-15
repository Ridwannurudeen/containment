import assert from "node:assert/strict";
import { test } from "node:test";
import { createReleaseValidator } from "../src/index.js";
function fixture() {
    const calls = [];
    let allowed = false;
    let unavailable = false;
    const validate = createReleaseValidator({
        appContext: () => ({}),
        jira: {
            async status(id) {
                calls.push(["status", id]);
                return { name: "Released" };
            },
        },
        containment: {
            async validateRelease(site, issueId, target) {
                calls.push([site, issueId, target]);
                if (unavailable)
                    throw new Error("SQL unavailable");
                return allowed;
            },
        },
    });
    const event = {
        context: { cloudId: "site-a" },
        issue: { id: "10001" },
        transition: { to: { id: "20001" } },
    };
    return {
        validate,
        event,
        calls,
        allow() {
            allowed = true;
        },
        fail() {
            unavailable = true;
        },
    };
}
test("validator resolves the trusted destination status ID and blocks missing approval", async () => {
    const app = fixture();
    const result = await app.validate(app.event);
    assert.equal(result.result, false);
    assert.match(result.errorMessage, /different person/);
    assert.match(result.errorMessage, /second-person approval/);
    assert.doesNotMatch(result.errorMessage, /sign/i);
    assert.deepEqual(app.calls, [
        ["status", "20001"],
        ["site-a", "10001", "Released"],
    ]);
    app.allow();
    assert.deepEqual(await app.validate(app.event), { result: true });
});
test("validator cannot be unlocked by client signature fields and fails closed on infrastructure errors", async () => {
    const app = fixture();
    assert.equal((await app.validate({ ...app.event, signedBy: "forged", approved: true }))
        .result, false);
    app.allow();
    app.fail();
    const result = await app.validate(app.event);
    assert.equal(result.result, false);
    assert.match(result.errorMessage, /could not verify/);
    assert.match(result.errorMessage, /second-person approval/);
    assert.doesNotMatch(result.errorMessage, /sign/i);
    assert.doesNotMatch(result.errorMessage, /SQL unavailable/);
});
test("validator rejects missing site, source or destination before accessing SQL", async () => {
    const app = fixture();
    for (const change of [
        { context: {} },
        { issue: { id: "../../other" } },
        { transition: {} },
        { transition: { to: { id: "" } } },
    ])
        assert.equal((await app.validate({ ...app.event, ...change })).result, false);
    assert.deepEqual(app.calls, []);
});

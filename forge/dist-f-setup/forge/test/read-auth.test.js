import assert from "node:assert/strict";
import { test } from "node:test";
import { Jira, JiraError } from "../src/jira.js";
import { authorizeLabRead } from "../src/read-auth.js";
test("caller authorization preserves Jira's safe retry interval on both read edges", async () => {
    for (const edge of ["browse", "issue"]) {
        const user = new Jira(async (path) => {
            const browse = path.startsWith("/rest/api/3/mypermissions?");
            const status = (edge === "browse") === browse ? 429 : 200;
            return {
                ok: status === 200,
                status,
                headers: new Headers({ "Retry-After": "7" }),
                async text() {
                    return JSON.stringify({ permissions: { BROWSE_PROJECTS: { havePermission: true } } });
                },
            };
        });
        await assert.rejects(authorizeLabRead({
            async listRecords() { assert.fail("A rate-limited caller reached SQL mappings"); },
        }, user, "site-a", { projectId: "123" }, "456"), (error) => error instanceof JiraError &&
            error.status === 429 && /7 seconds/.test(error.message) && !error.message.includes("456"));
    }
});

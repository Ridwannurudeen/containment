import assert from "node:assert/strict";
import { test } from "node:test";
import { Jira, JiraError } from "../src/jira.ts";
import { authorizeLabRead } from "../src/read-auth.ts";
import { LabService } from "../src/service.ts";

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
    await assert.rejects(
      authorizeLabRead({
        async listRecords() { assert.fail("A rate-limited caller reached SQL mappings"); },
      }, user, "site-a", { projectId: "123" }, "456"),
      (error: unknown) => error instanceof JiraError &&
        error.status === 429 && /7 seconds/.test(error.message) && !error.message.includes("456"),
    );
  }
});

test("pending sync from another project stays out of current lab status", async () => {
  const pending = [{ projectId: "998" }];
  const service = new LabService({
    async getSettings() { return { projectId: "123" }; },
    async isSampleCreating() { return false; },
    async pendingNotebookSync() { return pending; },
  } as unknown as ConstructorParameters<typeof LabService>[0], new Jira(async () => {
    assert.fail("Reading sync status should not call Jira");
  }));
  assert.equal(await service.agentSync("site-a"), "ready");
  pending.push({ projectId: "123" });
  assert.equal(await service.agentSync("site-a"), "pending");
});

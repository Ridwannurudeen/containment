import assert from "node:assert/strict";
import { test } from "node:test";
import { Jira, JiraError, type JiraIssue } from "../src/jira.ts";
import type { MappedRecord } from "../src/database.ts";
import { authorizeLabRead } from "../src/read-auth.ts";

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

test("the shared six-slot limiter caps overlapping user issue reads through readIssue", async () => {
  const mapped = Array.from({ length: 4 }, (_, index) => ({ issueId: String(700 + index) }));
  let active = 0;
  let peak = 0;
  const user = {
    async requirePermission() {},
    async issue(id: string) {
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => setImmediate(resolve));
      active--;
      return { id, fields: { project: { id: "123" } } } as JiraIssue;
    },
  };
  const access = await authorizeLabRead(
    { listRecords: async () => mapped as MappedRecord[] },
    user,
    "site-a",
    { projectId: "123" },
  );
  peak = 0;
  const extra = Array.from({ length: 8 }, (_, index) => ({ issueId: String(800 + index) }));
  await Promise.all([
    ...Array.from({ length: 12 }, (_, index) => access.readIssue(String(900 + index))),
    access.verifyRecords([...mapped, ...extra] as MappedRecord[]),
  ]);
  assert.equal(peak, 6, `overlapping user issue reads reached a peak of ${peak}`);
});

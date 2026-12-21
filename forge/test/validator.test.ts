import assert from "node:assert/strict";
import { test } from "node:test";
import { StoragePendingError } from "../src/database.ts";
import { RELEASE_APPROVAL_REQUIRED } from "../src/containment.ts";
import { createReleaseValidator } from "../src/index.ts";
import { Jira } from "../src/jira.ts";
import { EvidenceUnavailable } from "../src/read-auth.ts";

function fixture() {
  const calls: unknown[] = [];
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
        if (unavailable) throw new Error("SQL unavailable");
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
  assert.equal(result.errorMessage, RELEASE_APPROVAL_REQUIRED);
  assert.match(result.errorMessage!, /not verified/i);
  assert.match(result.errorMessage!, /lot panel/);
  assert.doesNotMatch(result.errorMessage!, /sign/i);
  assert.deepEqual(app.calls, [
    ["status", "20001"],
    ["site-a", "10001", "Released"],
  ]);
  app.allow();
  assert.deepEqual(await app.validate(app.event), { result: true });
});

test("validator cannot be unlocked by client signature fields and fails closed on infrastructure errors", async () => {
  const app = fixture();
  assert.equal(
    (await app.validate({ ...app.event, signedBy: "forged", approved: true }))
      .result,
    false,
  );
  app.allow();
  app.fail();
  const result = await app.validate(app.event);
  assert.equal(result.result, false);
  assert.match(result.errorMessage!, /could not verify/);
  assert.match(result.errorMessage!, /second-person approval/);
  assert.doesNotMatch(result.errorMessage!, /sign/i);
  assert.doesNotMatch(result.errorMessage!, /SQL unavailable/);
});

test("validator rejects missing site, source or destination before accessing SQL", async () => {
  const app = fixture();
  for (const change of [
    { context: {} },
    { issue: { id: "../../other" } },
    { transition: {} },
    { transition: { to: { id: "" } } },
  ])
    assert.equal(
      (await app.validate({ ...app.event, ...change })).result,
      false,
    );
  assert.deepEqual(app.calls, []);
});

const REFUSAL =
  "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.";

async function captureError<T>(
  run: () => Promise<T>,
): Promise<{ result: T; logs: unknown[][] }> {
  const original = console.error;
  const logs: unknown[][] = [];
  console.error = (...args: unknown[]) => {
    logs.push(args);
  };
  try {
    return { result: await run(), logs };
  } finally {
    console.error = original;
  }
}

function throwingValidator(options: {
  status?: () => Promise<{ name: string }>;
  validateRelease?: () => Promise<boolean>;
} = {}) {
  return createReleaseValidator({
    appContext: () =>
      ({
        installation: {
          ari: {},
          contexts: [
            {
              cloudId: "site-a",
              toString: () => "ari:cloud:jira::site/site-a",
            },
          ],
        },
      }) as never,
    jira: {
      status: options.status ?? (async () => ({ name: "Released" })),
    },
    containment: {
      validateRelease:
        options.validateRelease ??
        (async () => {
          throw new Error("SQL unavailable");
        }),
    },
  });
}

test("validator catch logs each failing step and key names without values", async () => {
  const cases: {
    event: unknown;
    validate: (event: unknown) => Promise<{ result: boolean; errorMessage?: string }>;
    step: string;
    summary: string;
    secret: string[];
  }[] = [
    {
      event: ["payload-secret"],
      validate: throwingValidator(),
      step: "payload",
      summary: "Error: Invalid request.",
      secret: ["payload-secret"],
    },
    {
      event: {
        context: { cloudId: "untrusted-site-secret" },
        issue: { id: "10001" },
        transition: { to: { id: "20001" } },
      },
      validate: throwingValidator(),
      step: "site",
      summary: "Error: The Jira installation context could not be verified. Reload the page and retry.",
      secret: ["untrusted-site-secret", "10001", "20001"],
    },
    {
      event: {
        context: { cloudId: "site-a" },
        issue: { id: "secret-nonnumeric" },
        transition: { to: { id: "20001" } },
      },
      validate: throwingValidator(),
      step: "ids",
      summary: "Error: Invalid workflow invocation",
      secret: ["secret-nonnumeric", "20001"],
    },
    {
      event: {
        context: { cloudId: "site-a" },
        issue: { id: "10001" },
        transition: { to: { id: "20001" } },
      },
      validate: throwingValidator({
        status: async () => {
          throw new RangeError("status unavailable");
        },
      }),
      step: "status",
      summary: "RangeError: message withheld",
      secret: ["site-a", "10001", "20001", "status unavailable"],
    },
    {
      event: {
        context: { cloudId: "site-a" },
        issue: { id: "10001" },
        transition: { to: { id: "20001" } },
      },
      validate: throwingValidator(),
      step: "validate",
      summary: "Error: message withheld",
      secret: ["site-a", "10001", "20001", "SQL unavailable"],
    },
  ];
  for (const entry of cases) {
    const { result, logs } = await captureError(() =>
      entry.validate(entry.event),
    );
    assert.deepEqual(result, { result: false, errorMessage: REFUSAL });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].length, 1);
    const line = String(logs[0][0]);
    assert.ok(
      line.startsWith(`release validator failed at ${entry.step}: ${entry.summary}`),
      line,
    );
    for (const value of entry.secret) assert.equal(line.includes(value), false, value);
  }

  const detailed = await captureError(() =>
    throwingValidator()({
      context: { cloudId: "site-a" },
      issue: { id: "10001", key: "KAN-21" },
      transition: { id: "31", to: { id: "20001" }, note: "transition-secret" },
      extra: "top-secret",
    }),
  );
  assert.equal(detailed.logs.length, 1);
  const line = String(detailed.logs[0][0]);
  assert.match(line, /\[event keys: context, issue, transition, extra;/);
  assert.match(line, /issue keys: id, key;/);
  assert.match(line, /transition keys: id, to, note;/);
  assert.match(line, /transition\.to keys: id\]$/);
  for (const value of [
    "site-a",
    "10001",
    "KAN-21",
    "31,",
    "20001",
    "transition-secret",
    "top-secret",
  ])
    assert.equal(line.includes(value), false, value);
});

test("validator accepts documented numeric IDs as strings or numbers", async () => {
  const calls: unknown[] = [];
  const validate = createReleaseValidator({
    appContext: () => ({}),
    jira: {
      async status(id) {
        calls.push(["status", id]);
        return { name: "Released" };
      },
    },
    containment: {
      async validateRelease(site, issueId, target, _onStale, targetId) {
        calls.push([site, issueId, target, targetId]);
        return true;
      },
    },
  });
  assert.deepEqual(
    await validate({
      context: { cloudId: "site-a" },
      issue: { id: 10001 },
      transition: { to: { id: 20001 } },
    }),
    { result: true },
  );
  assert.deepEqual(calls, [
    ["status", "20001"],
    ["site-a", "10001", "Released", "20001"],
  ]);
});

test("validator catch keeps only allow-listed app messages", async () => {
  const cases: { error: unknown; summary: string; secret: string[] }[] = [
    {
      error: new Error("Lab setup or another operation is running; retry shortly."),
      summary: "Error: Lab setup or another operation is running; retry shortly.",
      secret: [],
    },
    {
      error: new EvidenceUnavailable(),
      summary: "Error: The requested evidence is unavailable.",
      secret: [],
    },
    {
      error: new StoragePendingError("Finishing lab storage setup. Retry continues setup."),
      summary: "Error: Finishing lab storage setup. Retry continues setup.",
      secret: [],
    },
    {
      error: new StoragePendingError(
        "Preparing lab storage for first use: 3 of 22 steps are ready. Retry continues setup. Forge SQL DDL cooldown active (2 s).",
      ),
      summary:
        "Error: Preparing lab storage for first use: 3 of 22 steps are ready. Retry continues setup. Forge SQL DDL cooldown active (2 s).",
      secret: [],
    },
    {
      error: new StoragePendingError("Preparing lab storage for first use: customer-secret"),
      summary: "Error: message withheld",
      secret: ["customer-secret"],
    },
  ];
  for (const entry of cases) {
    const { result, logs } = await captureError(() =>
      throwingValidator({
        validateRelease: async () => {
          throw entry.error;
        },
      })({
        context: { cloudId: "site-a" },
        issue: { id: "10001" },
        transition: { to: { id: "20001" } },
      }),
    );
    assert.deepEqual(result, { result: false, errorMessage: REFUSAL });
    assert.equal(logs.length, 1);
    const line = String(logs[0][0]);
    assert.ok(line.startsWith(`release validator failed at validate: ${entry.summary}`), line);
    for (const value of ["site-a", "10001", "20001", ...entry.secret])
      assert.equal(line.includes(value), false, value);
  }
});

test("validator catch logs Jira HTTP status and withholds downstream text from JSON.parse", async () => {
  const transport = async () => ({
    status: 404,
    ok: false,
    text: async () => "",
  });
  const jira = new Jira(transport);
  const event = {
    context: { cloudId: "site-a" },
    issue: { id: "10001", key: "ACME-77" },
    transition: { to: { id: "20001" } },
  };
  const statusFailure = await captureError(() =>
    createReleaseValidator({
      appContext: () => ({}),
      jira,
      containment: { validateRelease: async () => true },
    })(event),
  );
  assert.deepEqual(statusFailure.result, { result: false, errorMessage: REFUSAL });
  assert.equal(statusFailure.logs.length, 1);
  const statusLine = String(statusFailure.logs[0][0]);
  assert.ok(
    statusLine.startsWith("release validator failed at status: Error: HTTP 404"),
    statusLine,
  );
  for (const value of ["ACME-77", "10001", "20001", "site-a", "/rest/api"])
    assert.equal(statusLine.includes(value), false, value);

  const validateCalls: string[] = [];
  const issueFailure = await captureError(() =>
    createReleaseValidator({
      appContext: () => ({}),
      jira: { status: async () => ({ name: "Released" }) },
      containment: {
        async validateRelease() {
          validateCalls.push("validate");
          await jira.issue("ACME-77");
          return true;
        },
      },
    })(event),
  );
  assert.deepEqual(issueFailure.result, { result: false, errorMessage: REFUSAL });
  assert.equal(issueFailure.logs.length, 1);
  const issueLine = String(issueFailure.logs[0][0]);
  assert.ok(
    issueLine.startsWith("release validator failed at validate: Error: HTTP 404"),
    issueLine,
  );
  for (const value of ["ACME-77", "10001", "20001", "site-a", "/rest/api"])
    assert.equal(issueLine.includes(value), false, value);
  assert.deepEqual(validateCalls, ["validate"]);

  const parseFailure = await captureError(() =>
    createReleaseValidator({
      appContext: () => ({}),
      jira: { status: async () => ({ name: "Released" }) },
      containment: {
        async validateRelease() {
          JSON.parse("Acme Pharma Ltd");
          return true;
        },
      },
    })(event),
  );
  assert.deepEqual(parseFailure.result, { result: false, errorMessage: REFUSAL });
  assert.equal(parseFailure.logs.length, 1);
  const parseLine = String(parseFailure.logs[0][0]);
  assert.ok(
    parseLine.startsWith("release validator failed at validate: SyntaxError: message withheld"),
    parseLine,
  );
  for (const value of ["Acme", "Pharma", "is not valid JSON", "ACME-77", "10001", "20001", "site-a"])
    assert.equal(parseLine.includes(value), false, value);
});

test("validator rejects non-numeric, unsafe and over-long destination identifiers before Jira or SQL calls", async () => {
  const app = fixture();
  for (const id of [
    "status:release-42",
    "bad/id",
    "bad id",
    "x".repeat(129),
    "\u0000",
    "1".repeat(33),
    "",
  ]) {
    const { result, logs } = await captureError(() =>
      app.validate({
        ...app.event,
        transition: { to: { id } },
      }),
    );
    assert.deepEqual(result, { result: false, errorMessage: REFUSAL });
    assert.match(String(logs[0][0]), /failed at ids: Error: Invalid workflow invocation/);
  }
  assert.deepEqual(app.calls, []);

  const longIssue = await captureError(() =>
    app.validate({
      ...app.event,
      issue: { id: "1".repeat(33) },
    }),
  );
  assert.deepEqual(longIssue.result, { result: false, errorMessage: REFUSAL });
  assert.match(String(longIssue.logs[0][0]), /failed at ids: Error: Invalid workflow invocation/);
  assert.deepEqual(app.calls, []);

  for (const issue of [{ key: "KAN-21" }, { id: 0 }, { id: -1 }, { id: 1.5 }]) {
    const { result } = await captureError(() =>
      app.validate({ ...app.event, issue }),
    );
    assert.deepEqual(result, { result: false, errorMessage: REFUSAL });
  }
  assert.deepEqual(app.calls, []);
});

test("validator accepts a single installed site when the payload context is absent and rejects ambiguous sites", async () => {
  const calls: unknown[] = [];
  const runtime = (cloudIds: string[]) => ({
    installation: {
      ari: {} as never,
      contexts: cloudIds.map((cloudId) => ({
        cloudId,
        toString: () => `ari:cloud:jira::site/${cloudId}`,
      })),
    },
  });
  const validate = (appContext: () => never) =>
    createReleaseValidator({
      appContext,
      jira: {
        async status(id) {
          calls.push(["status", id]);
          return { name: "Released" };
        },
      },
      containment: {
        async validateRelease(site, issueId, target) {
          calls.push([site, issueId, target]);
          return true;
        },
      },
    });
  const event = {
    issue: { id: "10001" },
    transition: { to: { id: "20001" } },
  };
  const single = validate(() => runtime(["site-a"]) as never);
  assert.deepEqual(await single(event), { result: true });
  assert.deepEqual(await single({
    ...event,
    context: { cloudId: "site-a" },
  }), { result: true });
  assert.deepEqual(calls, [
    ["status", "20001"],
    ["site-a", "10001", "Released"],
    ["status", "20001"],
    ["site-a", "10001", "Released"],
  ]);
  calls.length = 0;
  const ambiguous = validate(() => runtime(["site-a", "site-b"]) as never);
  const refused = await captureError(() => ambiguous(event));
  assert.deepEqual(refused.result, { result: false, errorMessage: REFUSAL });
  assert.deepEqual(calls, []);
  const unauthorized = await captureError(() =>
    validate(() => runtime(["site-a"]) as never)({
      ...event,
      context: { cloudId: "site-b" },
    }),
  );
  assert.deepEqual(unauthorized.result, { result: false, errorMessage: REFUSAL });
  assert.deepEqual(calls, []);
});

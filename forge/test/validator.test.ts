import assert from "node:assert/strict";
import { test } from "node:test";
import { createReleaseValidator } from "../src/index.ts";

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
  assert.match(result.errorMessage!, /different person/);
  assert.match(result.errorMessage!, /second-person approval/);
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
  issue?: (id: string) => Promise<{ id: string; key: string }>;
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
      ...(options.issue ? { issue: options.issue } : {}),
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
      summary: "RangeError: status unavailable",
      secret: ["site-a", "10001", "20001"],
    },
    {
      event: {
        context: { cloudId: "site-a" },
        issue: { id: "10001" },
        transition: { to: { id: "20001" } },
      },
      validate: throwingValidator(),
      step: "validate",
      summary: "Error: SQL unavailable",
      secret: ["site-a", "10001", "20001"],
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

test("validator resolves a key-only issue through Jira when lookup is available", async () => {
  const calls: unknown[] = [];
  const lookups: string[] = [];
  const validate = createReleaseValidator({
    appContext: () => ({}),
    jira: {
      async status(id) {
        calls.push(["status", id]);
        return { name: "Released" };
      },
      async issue(key) {
        lookups.push(key);
        return { id: "10001", key };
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
    context: { cloudId: "site-a" },
    issue: { key: "KAN-21" },
    transition: { to: { id: "20001" } },
  };
  assert.deepEqual(await validate(event), { result: true });
  assert.deepEqual(lookups, ["KAN-21"]);
  assert.deepEqual(calls, [
    ["status", "20001"],
    ["site-a", "10001", "Released"],
  ]);

  const refusedApp = fixture();
  const { result, logs } = await captureError(() =>
    refusedApp.validate({ ...refusedApp.event, issue: { key: "KAN-21" } }),
  );
  assert.deepEqual(result, { result: false, errorMessage: REFUSAL });
  assert.match(String(logs[0][0]), /failed at ids: Error: Invalid workflow invocation/);
  assert.deepEqual(refusedApp.calls, []);

  const unsafe: string[] = [];
  const mismatched = createReleaseValidator({
    appContext: () => ({}),
    jira: {
      async status(id) {
        unsafe.push(`status:${id}`);
        return { name: "Released" };
      },
      async issue() {
        unsafe.push("issue");
        return { id: "../10001", key: "KAN-21" };
      },
    },
    containment: {
      async validateRelease() {
        unsafe.push("validate");
        return true;
      },
    },
  });
  const mismatch = await captureError(() =>
    mismatched({
      context: { cloudId: "site-a" },
      issue: { key: "KAN-21" },
      transition: { to: { id: "20001" } },
    }),
  );
  assert.deepEqual(mismatch.result, { result: false, errorMessage: REFUSAL });
  assert.deepEqual(unsafe, ["issue"]);
});

test("validator accepts a bounded non-numeric destination identifier and rejects unsafe ones", async () => {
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
      issue: { id: "10001" },
      transition: { to: { id: "status:release-42" } },
    }),
    { result: true },
  );
  assert.deepEqual(calls, [
    ["status", "status:release-42"],
    ["site-a", "10001", "Released", "status:release-42"],
  ]);

  const app = fixture();
  for (const id of ["bad/id", "bad id", "x".repeat(129), "\u0000"]) {
    const { result } = await captureError(() =>
      app.validate({
        ...app.event,
        transition: { to: { id } },
      }),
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

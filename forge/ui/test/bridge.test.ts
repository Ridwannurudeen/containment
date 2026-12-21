import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import type { Client } from "../src/client.ts";
import { contractRouter, jiraViolation } from "../../test/platform-contract.ts";

const bundle = await build({
  entryPoints: ["ui/src/bridge.ts"],
  bundle: true,
  write: false,
  format: "iife",
  globalName: "bridge",
  plugins: [
    {
      name: "local-bridge",
      setup(plugin) {
        plugin.onResolve({ filter: /^@forge\/bridge(?:\/realtime)?$/ }, () => ({
          path: "bridge",
          namespace: "fixture",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            "export const invoke = (...args) => testBridge.invoke(...args); export const router = testBridge.router; export const view = testBridge.view; export const requestJira = (...args) => testBridge.requestJira(...args); export const requestTeamworkGraph = () => {}; export const Jira = { Project: 'project' }; export const realtime = {};",
        }));
      },
    },
  ],
});

function fixture(
  invoke: (name: string) => Promise<unknown>,
  host: {
    router?: Record<string, unknown>;
    view?: Record<string, unknown>;
    requestJira?: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
  } = {},
) {
  const hostJira = host.requestJira ?? (async () => {
    throw new Error("unexpected Jira request");
  });
  const requestJira = async (path: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    if (typeof init?.body === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(init.body);
      } catch {
        parsed = undefined;
      }
      const violation = jiraViolation(method, path, parsed);
      if (violation) {
        return {
          ok: false,
          status: violation.status,
          json: async () => ({ errorMessages: [violation.message] }),
        };
      }
    }
    return hostJira(path, init);
  };
  const context = {
    testBridge: {
      invoke,
      router: contractRouter(host.router ?? {}),
      view: host.view ?? {},
      requestJira,
    },
    bridge: undefined as { client: Client } | undefined,
    setTimeout,
    clearTimeout,
    FormData,
  };
  runInNewContext(bundle.outputFiles[0].text, context);
  return context.bridge!.client;
}

const READ_SENTENCE =
  "Forge did not return a reply. This can happen on the first open after install or an update.";
const WRITE_SENTENCE =
  "Forge did not confirm this action. Refresh to see whether it finished before trying again.";

test("native bridge replies return values without exposing remote synchronization", async () => {
  const held = { lotId: "GP-26Q4", held: true, approved: false };
  const replies: unknown[] = [
    { body: { ok: true, value: held, agentSync: "pending" } },
    { ok: true, value: "context" },
    { ok: true, value: "refreshed", agentSync: "ready" },
  ];
  const client = fixture(async () => replies.shift());
  assert.equal("onAgentSync" in client, false);
  assert.deepEqual(await client.request("holdLot", { lotId: held.lotId }), held);
  assert.equal(await client.request("openCaseReview"), "context");
  assert.equal(await client.request("openCaseReview"), "refreshed");
});

test("concurrent native bridge replies keep their individual values", async () => {
  const held = { lotId: "GP-26Q4", held: true, approved: false };
  let finishOld: (value: unknown) => void = () =>
    assert.fail("Old request did not start");
  const client = fixture(async (name) =>
    name === "openCaseReview"
      ? new Promise((resolve) => {
          finishOld = resolve;
        })
      : { ok: true, value: held, agentSync: "pending" },
  );
  const old = client.request("openCaseReview");
  assert.deepEqual(await client.request("holdLot", { lotId: held.lotId }), held);
  finishOld({ ok: true, value: "snapshot", agentSync: "ready" });
  assert.equal(await old, "snapshot");
});

test("failed mutations preserve the error and are attempted once", async () => {
  const calls: string[] = [];
  const client = fixture(async (name) => {
    calls.push(name);
    return { ok: false, error: "Evidence changed. Refresh and retry." };
  });
  await assert.rejects(client.request("saveRecord"), /Evidence changed/);
  assert.deepEqual(calls, ["saveRecord"]);
});

test("a lost measurement reply is distinguished from a resolver rejection", async () => {
  const calls: string[] = [];
  const client = fixture(async (name) => {
    calls.push(name);
    if (calls.length === 1) throw new Error("Forge bridge disconnected");
    return { ok: false, error: "Evidence changed. Refresh and retry." };
  });
  await assert.rejects(client.request("saveMeasurements"), { name: "MeasurementSaveOutcomeUnknown" });
  await assert.rejects(client.request("saveMeasurements"), /Evidence changed/);
  assert.deepEqual(calls, ["saveMeasurements", "saveMeasurements"]);
});

test("a measurement reply that never arrives times out without a second write", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let attempts = 0;
  const client = fixture(() => {
    attempts++;
    return new Promise(() => {});
  });
  const reply = assert.rejects(client.request("saveMeasurements"), { name: "MeasurementSaveOutcomeUnknown" });
  t.mock.timers.tick(30_000);
  const outcome = await Promise.race([
    reply.then(() => "unknown"),
    new Promise((resolve) => setImmediate(() => resolve("pending"))),
  ]);
  assert.equal(outcome, "unknown");
  assert.equal(attempts, 1);
});

test("a storage pending bridge reply keeps its cooldown for the retry loop", async () => {
  const message =
    "Preparing lab storage for first use: 0 of 22 steps are ready. Retry continues setup.";
  for (const wrapped of [false, true]) {
    const reply = {
      ok: false,
      pending: "storage",
      retryAfterSeconds: 12,
      error: message,
    };
    const client = fixture(async () => (wrapped ? { body: reply } : reply));
    await assert.rejects(client.request("labSnapshot"), (error: unknown) => {
      const pending = error as {
        name?: unknown;
        message?: unknown;
        retryAfterSeconds?: unknown;
      };
      return (
        pending.name === "StoragePendingError" &&
        pending.message === message &&
        pending.retryAfterSeconds === 12
      );
    });
  }
});

test("a rejected invoke is wrapped as a fixed read or write reply error", async () => {
  const host = "HOST-ONLY upstream invocation crashed at /var/task/handler.js";
  for (const name of [
    "panelSnapshot",
    "labSnapshot",
    "storedEvidence",
    "whatIf",
    "onsetCandidates",
    "previewAmendment",
  ]) {
    const client = fixture(async () => {
      throw new Error(host);
    });
    await assert.rejects(client.request(name), (error: unknown) => {
      const reply = error as { name?: unknown; message?: unknown };
      assert.equal(reply.name, "PlatformReplyError");
      assert.equal(
        reply.message,
        "Forge did not return a reply. This can happen on the first open after install or an update.",
      );
      return true;
    });
  }
  for (const name of ["holdLot", "signRelease", "draftNotice", "saveRecord", "prepareStorage"]) {
    const client = fixture(async () => {
      throw new Error(host);
    });
    await assert.rejects(client.request(name), (error: unknown) => {
      const reply = error as { name?: unknown; message?: unknown };
      assert.equal(reply.name, "PlatformReplyError");
      assert.equal(
        reply.message,
        "Forge did not confirm this action. Refresh to see whether it finished before trying again.",
      );
      return true;
    });
  }
});

test("malformed bridge replies show the fixed read or write sentence without decoding errors", async () => {
  const malformed: unknown[] = [
    null,
    undefined,
    {},
    { body: null },
    { body: undefined },
    { ok: true },
    { body: { ok: true } },
    { ok: false },
    { ok: false, error: 42 },
    "not an envelope",
  ];
  for (const response of malformed) {
    for (const name of ["panelSnapshot", "listCases"]) {
      const client = fixture(async () => response);
      await assert.rejects(client.request(name), (error: unknown) => {
        const reply = error as { name?: unknown; message?: unknown };
        assert.equal(reply.name, "PlatformReplyError");
        assert.equal(reply.message, READ_SENTENCE);
        return true;
      });
    }
    for (const name of ["holdLot", "saveRecord", "prepareStorage"]) {
      const client = fixture(async () => response);
      await assert.rejects(client.request(name), (error: unknown) => {
        const reply = error as { name?: unknown; message?: unknown };
        assert.equal(reply.name, "PlatformReplyError");
        assert.equal(reply.message, WRITE_SENTENCE);
        return true;
      });
    }
    const client = fixture(async () => response);
    await assert.rejects(client.request("saveMeasurements"), {
      name: "MeasurementSaveOutcomeUnknown",
    });
  }
});

test("valid app errors still pass through the bridge verbatim", async () => {
  const client = fixture(async () => ({
    body: { ok: false, error: READ_SENTENCE },
  }));
  await assert.rejects(client.request("panelSnapshot"), (error: unknown) => {
    const failure = error as { name?: unknown; message?: unknown };
    assert.equal(failure.name, "Error");
    assert.equal(failure.message, READ_SENTENCE);
    return true;
  });
});

test("bridge navigation and context rejections map to fixed sentences", async () => {
  const host = "HOST-ONLY navigation crashed at /var/task/router.js";
  const router = {
    open: async () => {
      throw new Error(host);
    },
    navigate: async () => {
      throw new Error(host);
    },
  };
  const view = {
    getContext: async () => {
      throw new Error(host);
    },
  };
  const client = fixture(async () => ({ ok: true, value: {} }), { router, view });
  await assert.rejects(client.openIssue("LAB-7"), (error: unknown) => {
    assert.equal((error as Error).name, "PlatformReplyError");
    assert.equal((error as Error).message, WRITE_SENTENCE);
    assert.doesNotMatch((error as Error).message, /HOST-ONLY|router\.js/);
    return true;
  });
  await assert.rejects(client.openLab(), (error: unknown) => {
    assert.equal((error as Error).name, "PlatformReplyError");
    assert.equal((error as Error).message, READ_SENTENCE);
    assert.doesNotMatch((error as Error).message, /HOST-ONLY|router\.js/);
    return true;
  });
  const targets: unknown[] = [];
  const spaceClient = fixture(async () => ({ ok: true, value: {} }), {
    router: {
      navigate: async (target: unknown) => {
        targets.push(target);
        throw new Error(host);
      },
    },
    view: { getContext: async () => ({ extension: { project: { key: "LAB" } } }) },
  });
  await assert.rejects(spaceClient.openLab(), (error: unknown) => {
    assert.equal((error as Error).name, "PlatformReplyError");
    assert.equal((error as Error).message, WRITE_SENTENCE);
    assert.doesNotMatch((error as Error).message, /HOST-ONLY|router\.js/);
    return true;
  });
  assert.deepEqual(JSON.parse(JSON.stringify(targets)), [
    { target: "module", moduleKey: "asfound-lab", projectKey: "LAB" },
  ]);
  const noSpaceClient = fixture(async () => ({ ok: true, value: {} }), {
    router: { navigate: async () => assert.fail("navigated without a space key") },
    view: { getContext: async () => ({ extension: {} }) },
  });
  await assert.rejects(noSpaceClient.openLab(), /this view has no Jira space/);
  await assert.rejects(client.graph!.cloudId(), (error: unknown) => {
    assert.equal((error as Error).name, "PlatformReplyError");
    assert.equal((error as Error).message, READ_SENTENCE);
    assert.doesNotMatch((error as Error).message, /HOST-ONLY|router\.js/);
    return true;
  });
  const file = { size: 4, name: "record.html" } as unknown as File;
  await assert.rejects(client.attachRecord!(file), (error: unknown) => {
    assert.equal(
      (error as Error).message,
      "The record could not be attached. Print or download it instead.",
    );
    return true;
  });
  const working = fixture(async () => ({ ok: true, value: {} }), {
    router: { open: async () => {}, navigate: async () => {} },
    view: { getContext: async () => ({ cloudId: "cloud-1" }) },
  });
  assert.equal(await working.graph!.cloudId(), "cloud-1");
});

test("attachment Jira transport and decoding failures show fixed text and never repeat the upload", async () => {
  const host = "HOST-ONLY attach upstream crashed at /var/task/attach.js";
  const fixed = "The record could not be attached. Print or download it instead.";
  const view = { getContext: async () => ({ extension: { issue: { id: "42" } } }) };
  const file = { size: 4, name: "record.html" } as unknown as File;
  const server = (responses: Array<() => Promise<unknown>>) => {
    const calls: Array<{ path: string; method?: string }> = [];
    const requestJira = async (path: unknown, init?: { method?: string }) => {
      calls.push({ path: String(path), method: init?.method });
      const next = responses.shift();
      if (!next) throw new Error("unexpected extra Jira request");
      return next();
    };
    return { calls, requestJira };
  };
  const allowed = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      permissions: {
        BROWSE_PROJECTS: { havePermission: true },
        CREATE_ATTACHMENTS: { havePermission: true },
      },
    }),
  });
  const attachments = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ fields: { attachment: [] } }),
  });

  let fake = server([
    async () => {
      throw new Error(host);
    },
  ]);
  let client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: fake.requestJira,
  });
  await assert.rejects(client.attachRecord!(file), (error: unknown) => {
    assert.equal((error as Error).message, fixed);
    assert.doesNotMatch((error as Error).message, /HOST-ONLY|attach\.js/);
    return true;
  });
  assert.equal(fake.calls.length, 1);

  fake = server([
    async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token < in JSON at position 0");
      },
    }),
  ]);
  client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: fake.requestJira,
  });
  await assert.rejects(client.attachRecord!(file), (error: unknown) => {
    assert.equal((error as Error).message, fixed);
    assert.doesNotMatch((error as Error).message, /Unexpected token|JSON/);
    return true;
  });

  fake = server([
    allowed,
    async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    }),
  ]);
  client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: fake.requestJira,
  });
  await assert.rejects(client.attachRecord!(file), (error: unknown) => {
    assert.equal((error as Error).message, fixed);
    return true;
  });

  fake = server([
    allowed,
    attachments,
    async () => {
      throw new Error(host);
    },
  ]);
  client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: fake.requestJira,
  });
  await assert.rejects(client.attachRecord!(file), (error: unknown) => {
    assert.equal((error as Error).message, fixed);
    assert.doesNotMatch((error as Error).message, /HOST-ONLY/);
    return true;
  });
  assert.equal(fake.calls.length, 3);
  assert.equal(
    fake.calls.filter((call) => call.method === "POST").length,
    1,
    "the attachment upload is never repeated",
  );

  fake = server([
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        permissions: {
          BROWSE_PROJECTS: { havePermission: true },
          CREATE_ATTACHMENTS: { havePermission: false },
        },
      }),
    }),
  ]);
  client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: fake.requestJira,
  });
  await assert.rejects(client.attachRecord!(file), /You cannot attach files to this work item/);

  fake = server([
    allowed,
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({ fields: { attachment: [{ filename: "record.html" }] } }),
    }),
  ]);
  client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: fake.requestJira,
  });
  await assert.rejects(client.attachRecord!(file), /already attached to this work item/);

  const big = { size: 10 * 1024 * 1024 + 1, name: "record.html" } as unknown as File;
  client = fixture(async () => ({ ok: true, value: {} }), {
    view,
    requestJira: async () => assert.fail("an oversized file is refused before any request"),
  });
  await assert.rejects(client.attachRecord!(big), /too large to attach/);
});


test("attachment context and listing shapes fail closed before duplicate checking or upload", async () => {
  const file = { size: 4, name: "record.html" } as unknown as File;
  let calls: { path: string; method?: string }[] = [];
  const permission = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      permissions: {
        BROWSE_PROJECTS: { havePermission: true },
        CREATE_ATTACHMENTS: { havePermission: true },
      },
    }),
  });
  const malformedContexts: unknown[] = [{}, null, 5, { extension: {} }];
  for (const context of malformedContexts) {
    calls = [];
    const client = fixture(async () => ({ ok: true, value: {} }), {
      view: { getContext: async () => context },
      requestJira: async (path, init) => {
        calls.push({ path, method: init?.method });
        throw new Error("unexpected Jira request");
      },
    });
    await assert.rejects(client.attachRecord!(file), (error: unknown) => {
      assert.equal(
        (error as Error).message,
        "This view has no work item to attach the record to.",
      );
      assert.doesNotMatch((error as Error).message, /reading 'issue'|TypeError/);
      return true;
    });
    assert.equal(calls.length, 0);
  }
  const malformedListings: unknown[] = [
    [null],
    [{}],
    [{ filename: 5 }],
    [{ filename: "other.html" }, null],
  ];
  for (const attachment of malformedListings) {
    calls = [];
    const client = fixture(async () => ({ ok: true, value: {} }), {
      view: { getContext: async () => ({ extension: { issue: { id: "42" } } }) },
      requestJira: async (path, init) => {
        calls.push({ path, method: init?.method });
        if (calls.length === 1) return permission();
        if (calls.length === 2)
          return { ok: true, status: 200, json: async () => ({ fields: { attachment } }) };
        return assert.fail("malformed attachment listing must never upload");
      },
    });
    await assert.rejects(client.attachRecord!(file), (error: unknown) => {
      assert.equal(
        (error as Error).message,
        "Jira did not list this work item's attachments, so a duplicate cannot be ruled out. Print or download the record instead.",
      );
      assert.doesNotMatch((error as Error).message, /reading 'filename'|TypeError/);
      return true;
    });
    assert.equal(calls.length, 2);
    assert.equal(calls.some((call) => call.method === "POST"), false);
  }
  calls = [];
  const duplicate = fixture(async () => ({ ok: true, value: {} }), {
    view: { getContext: async () => ({ extension: { issue: { id: "42" } } }) },
    requestJira: async (path, init) => {
      calls.push({ path, method: init?.method });
      if (calls.length === 1) return permission();
      return {
        ok: true,
        status: 200,
        json: async () => ({
          fields: { attachment: [{ filename: "other.html" }, { filename: "record.html" }] },
        }),
      };
    },
  });
  await assert.rejects(duplicate.attachRecord!(file), /already attached to this work item/);
  assert.equal(calls.length, 2);
  assert.equal(calls.some((call) => call.method === "POST"), false);
});

test("R2-11 malformed attachment preflight data makes zero POSTs and fails closed", async () => {
  const file = { size: 4, name: "record.html" } as unknown as File;
  const denial = "You cannot attach files to this work item: Browse projects and Create attachments are required. Print or download the record instead.";
  const unlisted = "Jira did not list this work item's attachments, so a duplicate cannot be ruled out. Print or download the record instead.";
  const malformedPermissions: unknown[] = [
    { BROWSE_PROJECTS: { havePermission: true }, CREATE_ATTACHMENTS: { havePermission: "false" } },
    { BROWSE_PROJECTS: { havePermission: "true" }, CREATE_ATTACHMENTS: { havePermission: true } },
    { BROWSE_PROJECTS: { havePermission: true } },
    { BROWSE_PROJECTS: { havePermission: true }, CREATE_ATTACHMENTS: {} },
    {},
    null,
  ];
  for (const permissions of malformedPermissions) {
    const calls: Array<{ path: string; method?: string }> = [];
    const client = fixture(async () => ({ ok: true, value: {} }), {
      view: { getContext: async () => ({ extension: { issue: { id: "42" } } }) },
      requestJira: async (path, init) => {
        calls.push({ path: String(path), method: init?.method });
        return { ok: true, status: 200, json: async () => ({ permissions }) };
      },
    });
    await assert.rejects(client.attachRecord!(file), (error: unknown) => {
      assert.equal((error as Error).message, denial);
      return true;
    });
    assert.equal(calls.length, 1, "malformed permission data stops after the preflight GET");
    assert.equal(calls.some((call) => call.method === "POST"), false);
  }
  for (const permissions of [undefined, {}, { permissions: undefined }]) {
    const calls: Array<{ path: string; method?: string }> = [];
    const client = fixture(async () => ({ ok: true, value: {} }), {
      view: { getContext: async () => ({ extension: { issue: { id: "42" } } }) },
      requestJira: async (path, init) => {
        calls.push({ path: String(path), method: init?.method });
        return { ok: true, status: 200, json: async () => permissions };
      },
    });
    await assert.rejects(client.attachRecord!(file), (error: unknown) => {
      assert.equal((error as Error).message, denial);
      return true;
    });
    assert.equal(calls.some((call) => call.method === "POST"), false);
  }
  for (const attachment of [
    [{ filename: "" }],
    [{ filename: "   " }],
    [{ filename: "other.html" }, { filename: "\t" }],
    [{ filename: 5 }],
    [{}],
  ]) {
    const calls: Array<{ path: string; method?: string }> = [];
    const client = fixture(async () => ({ ok: true, value: {} }), {
      view: { getContext: async () => ({ extension: { issue: { id: "42" } } }) },
      requestJira: async (path, init) => {
        calls.push({ path: String(path), method: init?.method });
        if (calls.length === 1)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              permissions: {
                BROWSE_PROJECTS: { havePermission: true },
                CREATE_ATTACHMENTS: { havePermission: true },
              },
            }),
          };
        return { ok: true, status: 200, json: async () => ({ fields: { attachment } }) };
      },
    });
    await assert.rejects(client.attachRecord!(file), (error: unknown) => {
      assert.equal((error as Error).message, unlisted);
      return true;
    });
    assert.equal(calls.length, 2);
    assert.equal(calls.some((call) => call.method === "POST"), false);
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import type { Client } from "../src/client.ts";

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
            "export const invoke = (...args) => testBridge.invoke(...args); export const router = {}; export const view = {}; export const requestJira = () => {}; export const requestTeamworkGraph = () => {}; export const Jira = { Project: 'project' }; export const realtime = {};",
        }));
      },
    },
  ],
});

function fixture(invoke: (name: string) => Promise<unknown>) {
  const context = {
    testBridge: { invoke },
    bridge: undefined as { client: Client } | undefined,
    setTimeout,
    clearTimeout,
  };
  runInNewContext(bundle.outputFiles[0].text, context);
  return context.bridge!.client;
}

test("native bridge replies return values without exposing remote synchronization", async () => {
  const replies: unknown[] = [
    { body: { ok: true, value: "saved", agentSync: "pending" } },
    { ok: true, value: "context" },
    { ok: true, value: "refreshed", agentSync: "ready" },
  ];
  const client = fixture(async () => replies.shift());
  assert.equal("onAgentSync" in client, false);
  assert.equal(await client.request("saveRecord"), "saved");
  assert.equal(await client.request("investigationContext"), "context");
  assert.equal(await client.request("labSnapshot"), "refreshed");
});

test("concurrent native bridge replies keep their individual values", async () => {
  let finishOld: (value: unknown) => void = () =>
    assert.fail("Old request did not start");
  const client = fixture(async (name) =>
    name === "labSnapshot"
      ? new Promise((resolve) => {
          finishOld = resolve;
        })
      : { ok: true, value: "saved", agentSync: "pending" },
  );
  const old = client.request("labSnapshot");
  assert.equal(await client.request("saveRecord"), "saved");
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

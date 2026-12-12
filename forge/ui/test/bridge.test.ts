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
  };
  runInNewContext(bundle.outputFiles[0].text, context);
  return context.bridge!.client;
}

test("the bridge forwards synchronization state from wrapped and direct replies while returning the value", async () => {
  const replies: unknown[] = [
    { body: { ok: true, value: "saved", agentSync: "pending" } },
    { ok: true, value: "context" },
    { ok: true, value: "refreshed", agentSync: "ready" },
  ];
  const client = fixture(async () => replies.shift());
  const states: string[] = [];
  const stop = client.onAgentSync!((state) => states.push(state));
  assert.equal(await client.request("saveRecord"), "saved");
  assert.equal(await client.request("investigationContext"), "context");
  assert.deepEqual(states, ["pending"]);
  const restored: string[] = [];
  const stopRestored = client.onAgentSync!((state) => restored.push(state));
  assert.deepEqual(restored, ["pending"]);
  stop();
  assert.equal(await client.request("labSnapshot"), "refreshed");
  assert.deepEqual(states, ["pending"]);
  assert.deepEqual(restored, ["pending", "ready"]);
  stopRestored();
});

test("an older response cannot clear synchronization pending on a newer request", async () => {
  let finishOld: (value: unknown) => void = () =>
    assert.fail("Old request did not start");
  const client = fixture(async (name) =>
    name === "labSnapshot"
      ? new Promise((resolve) => {
          finishOld = resolve;
        })
      : { ok: true, value: {}, agentSync: "pending" },
  );
  const states: string[] = [];
  client.onAgentSync!((state) => states.push(state));
  const old = client.request("labSnapshot");
  await client.request("saveRecord");
  finishOld({ ok: true, value: {}, agentSync: "ready" });
  await old;
  assert.deepEqual(states, ["pending"]);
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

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

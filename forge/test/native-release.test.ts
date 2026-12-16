import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Jira } from "../src/jira.ts";
import type { LabRecord } from "../src/records.ts";

test("the release declares the native agent and no remote modules or tokens", () => {
  const manifest = readFileSync("manifest.yml", "utf8");
  assert.match(manifest, /^  rovo:agent:$/m);
  assert.match(manifest, /^  rovo:mcp:$/m);
  assert.match(manifest, /^    - read:graph:issue:jira$/m);
  assert.match(manifest, /^    - report:personal-data$/m);
  assert.match(manifest, /key: asfound-privacy-report\s+function: lab-privacy\s+interval: hour\b/);
  assert.match(manifest, /key: lab-privacy\s+handler: generated\/forge\/src\/index\.reportPrivacy\b/);
  assert.doesNotMatch(manifest, /^ *(?:rovo:agentConnector|endpoint|remotes):|read:app-(?:user|system)-token/m);
});

test("the release invokes no remote endpoint, notebook writer or synchronization", () => {
  for (const file of ["index", "service", "setup", "jira"]) {
    const source = readFileSync(`src/${file}.ts`, "utf8");
    assert.doesNotMatch(
      source,
      /asfound\.gudman\.xyz|\binvokeRemote\b|\b(?:withAgentSync|agentSync|publishNotebook|registerNotebook|retryNotebookSync|remoteRegister|remoteEvidence)\b|\/notebook-trust|["']\/evidence-receipts["']/,
      file,
    );
  }
});

test("Jira lot creation and updates omit the private SQL customer value", async () => {
  const requests: string[] = [];
  const jira = new Jira(async (_path, { body }) => {
    assert.ok(body);
    requests.push(body);
    return { status: 201, ok: true, text: async () => '{"id":"100","key":"LAB-1"}' };
  });
  const record: LabRecord = {
    version: 1,
    kind: "lot",
    sample: true,
    data: {
      id: "lot-1",
      customer: "Private-customer-277",
      shipped: false,
      instrumentIds: ["BAL-1"],
      specifications: [{ instrumentId: "BAL-1", lower: -1, upper: 1, U: 0.2, k: 2, decisionRule: { kind: "simple" } }],
    },
  };
  await jira.create("10", "11", record, "asfound-test-lot");
  await jira.setRecord("100", record);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.match(request, /lot-1/);
    assert.doesNotMatch(request, /Private-customer-277/);
  }
  assert.equal(record.data.customer, "Private-customer-277");
});

test("package test scripts clean dist before compiling so stale compiled tests never run", () => {
  const forgePkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const remotePkg = JSON.parse(readFileSync("../remote/package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  for (const script of [forgePkg.scripts.test, forgePkg.scripts["test:ui"], remotePkg.scripts.test]) {
    assert.match(script, /rmSync\(['"]dist['"]/);
    assert.ok(script.indexOf("rmSync") < script.indexOf("tsc"), script);
  }
});

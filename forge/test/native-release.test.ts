import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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

test("check-notice verifies a native-only tree without remote/node_modules and rejects stale NOTICE or disallowed licenses", () => {
  const repoRoot = path.resolve("..");
  const tempRoot = mkdtempSync(path.join(tmpdir(), "asfound-notice-"));
  const dirLinkType = process.platform === "win32" ? "junction" : "dir";
  try {
    mkdirSync(path.join(tempRoot, "scripts"), { recursive: true });
    cpSync(
      path.join(repoRoot, "scripts/check-notice.mjs"),
      path.join(tempRoot, "scripts/check-notice.mjs"),
    );
    cpSync(path.join(repoRoot, "NOTICE"), path.join(tempRoot, "NOTICE"));
    for (const pkg of ["forge", "bench-bridge"]) {
      mkdirSync(path.join(tempRoot, pkg), { recursive: true });
      cpSync(
        path.join(repoRoot, pkg, "package.json"),
        path.join(tempRoot, pkg, "package.json"),
      );
      cpSync(
        path.join(repoRoot, pkg, "package-lock.json"),
        path.join(tempRoot, pkg, "package-lock.json"),
      );
      symlinkSync(
        path.join(repoRoot, pkg, "node_modules"),
        path.join(tempRoot, pkg, "node_modules"),
        dirLinkType,
      );
    }
    assert.equal(existsSync(path.join(tempRoot, "remote")), false);

    const okOut = execFileSync(process.execPath, ["scripts/check-notice.mjs"], {
      cwd: tempRoot,
      encoding: "utf8",
    });
    assert.match(okOut, /^NOTICE verified:/);
    assert.doesNotMatch(okOut, /\bremote\b/);

    writeFileSync(
      path.join(tempRoot, "NOTICE"),
      `${readFileSync(path.join(repoRoot, "NOTICE"), "utf8")}\n# stale\n`,
    );
    assert.throws(
      () =>
        execFileSync(process.execPath, ["scripts/check-notice.mjs"], {
          cwd: tempRoot,
          encoding: "utf8",
          stdio: "pipe",
        }),
      /NOTICE is stale or incomplete/,
    );

    const badRoot = path.join(tempRoot, "bad-license");
    mkdirSync(path.join(badRoot, "scripts"), { recursive: true });
    cpSync(
      path.join(repoRoot, "scripts/check-notice.mjs"),
      path.join(badRoot, "scripts/check-notice.mjs"),
    );
    writeFileSync(path.join(badRoot, "NOTICE"), "");
    for (const rel of [
      "@babel/code-frame/LICENSE",
      "@statsig/js-client/LICENSE",
      "@opentelemetry/api/LICENSE",
    ]) {
      const dest = path.join(badRoot, "forge/node_modules", rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      cpSync(path.join(repoRoot, "forge/node_modules", rel), dest);
    }
    mkdirSync(path.join(badRoot, "forge/node_modules/bad-pkg"), { recursive: true });
    writeFileSync(
      path.join(badRoot, "forge/package.json"),
      JSON.stringify({ name: "asfound", dependencies: { "bad-pkg": "1.0.0" } }),
    );
    writeFileSync(
      path.join(badRoot, "forge/package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { "bad-pkg": "1.0.0" } },
          "node_modules/bad-pkg": { version: "1.0.0", license: "GPL-3.0-only" },
        },
      }),
    );
    writeFileSync(
      path.join(badRoot, "forge/node_modules/bad-pkg/package.json"),
      JSON.stringify({ name: "bad-pkg", version: "1.0.0", license: "GPL-3.0-only" }),
    );
    mkdirSync(path.join(badRoot, "bench-bridge"), { recursive: true });
    writeFileSync(
      path.join(badRoot, "bench-bridge/package.json"),
      JSON.stringify({ name: "bench-bridge", dependencies: {} }),
    );
    writeFileSync(
      path.join(badRoot, "bench-bridge/package-lock.json"),
      JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: {} } } }),
    );
    assert.throws(
      () =>
        execFileSync(process.execPath, ["scripts/check-notice.mjs"], {
          cwd: badRoot,
          encoding: "utf8",
          stdio: "pipe",
        }),
      /Review runtime licence: bad-pkg: GPL-3\.0-only/,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_RUNS,
  FUZZ_WORKERS,
  LIFECYCLE_WORKERS,
  MAX_RUNS,
  fuzzRepro,
  lifecycleRepro,
  parseArgs,
  parseFailingSeeds,
  shellQuote,
} from "./run-soak.mjs";

const RUNNER = fileURLToPath(new URL("./run-soak.mjs", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));

function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_TEST_WORKER_ID;
  return env;
}

function makeWorktree(files) {
  const root = mkdtempSync(path.join(tmpdir(), "soak-runner-test-"));
  const forge = path.join(root, "forge");
  mkdirSync(path.join(forge, "node_modules", "typescript", "bin"), {
    recursive: true,
  });
  mkdirSync(path.join(forge, "dist", "forge", "test", "lifecycle"), {
    recursive: true,
  });
  writeFileSync(path.join(forge, "package.json"), "{}\n");
  writeFileSync(
    path.join(forge, "node_modules", "typescript", "bin", "tsc"),
    files.compile ?? "process.exit(0);\n",
  );
  writeFileSync(
    path.join(forge, "dist", "forge", "test", "recovery-fuzz.test.js"),
    files.fuzz,
  );
  writeFileSync(
    path.join(
      forge,
      "dist",
      "forge",
      "test",
      "lifecycle",
      "swap-lifecycle.test.js",
    ),
    files.lifecycle,
  );
  return root;
}

function onlySummary(outBase) {
  const dirs = readdirSync(outBase);
  assert.equal(dirs.length, 1);
  return JSON.parse(
    readFileSync(path.join(outBase, dirs[0], "summary.json"), "utf8"),
  );
}

test("repro commands are exact and single-quote the worktree path", () => {
  assert.equal(
    fuzzRepro("/tmp/with space/forge", 42, 50),
    "cd '/tmp/with space/forge' && FUZZ_SEED=42 FUZZ_RUNS=50 RECOVERY_FUZZ_WORKERS=1 node --test --test-force-exit dist/forge/test/recovery-fuzz.test.js",
  );
  assert.equal(
    lifecycleRepro("/tmp/with space/forge"),
    "cd '/tmp/with space/forge' && RECOVERY_LIFECYCLE_WORKERS=2 node --test --test-force-exit dist/forge/test/lifecycle/swap-lifecycle.test.js",
  );
  assert.equal(shellQuote("/tmp/it's"), "'/tmp/it'\\''s'");
  assert.ok(!fuzzRepro("C:\\a b\\forge", 1, 2).includes('"'));
  assert.equal(DEFAULT_RUNS, 50);
  assert.equal(MAX_RUNS, 150);
  assert.equal(FUZZ_WORKERS, 1);
  assert.equal(LIFECYCLE_WORKERS, 2);
  assert.throws(
    () => parseArgs(["/tmp/worktree", "--seconds", "5", "--runs", "151"]),
    /at most 150/,
  );
  assert.equal(
    parseArgs(["/tmp/worktree", "--seconds", "5", "--runs", "150"]).runs,
    150,
  );
  assert.deepEqual(
    parseFailingSeeds(
      "seed 3000000001 (offset 1619729153, ready) failed: INJECTED\nseed 3000000001 (offset 1619729153, ready) failed: INJECTED\n",
    ),
    [3000000001],
  );
});

test("a seed batch advances by --runs, failures are reported once and lifecycle runs once", () => {
  const root = makeWorktree({
    fuzz: `const fs = require("node:fs");
const seed = Number(process.env.FUZZ_SEED);
const runs = Number(process.env.FUZZ_RUNS);
fs.appendFileSync(process.env.FAKE_FUZZ_LOG, JSON.stringify({ seed, runs, workers: process.env.RECOVERY_FUZZ_WORKERS }) + "\\n");
const failedSeed = 3000000001;
const hit = seed <= failedSeed && failedSeed < seed + runs;
setTimeout(() => {
  if (hit) {
    console.error(\`seed \${failedSeed} (offset 1619729153, ready) failed: INJECTED\`);
    process.exit(1);
  }
  console.log("ok");
}, 450);
`,
    lifecycle: `require("node:fs").appendFileSync(process.env.FAKE_LIFECYCLE_LOG, JSON.stringify({ workers: process.env.RECOVERY_LIFECYCLE_WORKERS }) + "\\n");
`,
  });
  const outBase = path.join(root, "out");
  const fuzzLog = path.join(root, "fuzz-calls.jsonl");
  const lifecycleLog = path.join(root, "lifecycle-calls.jsonl");
  const git = (...args) => {
    const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q");
  git("config", "user.email", "soak-test@example.invalid");
  git("config", "user.name", "Soak Test");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const expectedCommit = git("rev-parse", "HEAD");
  writeFileSync(path.join(root, "dirty-marker.txt"), "uncommitted\n");
  try {
    const result = spawnSync(
      process.execPath,
      [
        RUNNER,
        root,
        "--seed",
        "3000000000",
        "--runs",
        "3",
        "--seconds",
        "4",
        "--out",
        outBase,
      ],
      {
        cwd: REPO,
        encoding: "utf8",
        env: {
          ...cleanEnv(),
          FAKE_FUZZ_LOG: fuzzLog,
          FAKE_LIFECYCLE_LOG: lifecycleLog,
        },
        timeout: 30000,
      },
    );
    assert.equal(result.status, 1, result.stderr);
    const summary = onlySummary(outBase);
    assert.equal(summary.commit, expectedCommit);
    assert.equal(summary.dirty, true);
    assert.equal(summary.stoppedBy, "budget");
    assert.equal(summary.fuzzRunsPerSeed, 3);
    assert.equal(summary.fuzzWorkers, 1);
    assert.equal(summary.lifecycleWorkers, 2);
    assert.ok(summary.runs.length >= 2, "expected at least two fuzz batches");
    assert.equal(summary.runs[0].firstSeed, 3000000000);
    for (let index = 1; index < summary.runs.length; index++) {
      assert.equal(
        summary.runs[index].firstSeed,
        (summary.runs[index - 1].firstSeed + 3) >>> 0,
      );
    }
    assert.equal(summary.seedCount, summary.runs.length * 3);
    assert.equal(summary.failureCount, 1);
    assert.equal(summary.failures.length, 1);
    const failure = summary.failures[0];
    assert.equal(failure.suite, "recovery-fuzz");
    assert.equal(failure.seed, 3000000000);
    assert.equal(failure.runs, 3);
    assert.deepEqual(failure.failingSeeds, [3000000001]);
    assert.match(failure.assertion, /seed 3000000001/);
    assert.match(failure.repro, /RECOVERY_FUZZ_WORKERS=1/);
    assert.ok(!failure.repro.includes('cd "'));
    assert.ok(!failure.repro.includes("max-old-space-size"));
    assert.equal(summary.lifecycle.ok, true);
    assert.equal(summary.passes.length, (summary.runs.length - 1) * 3);

    const lifecycleCalls = readFileSync(lifecycleLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(lifecycleCalls.length, 1);
    assert.equal(lifecycleCalls[0].workers, "2");

    const fuzzCalls = readFileSync(fuzzLog, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(fuzzCalls.length, summary.runs.length);
    for (const call of fuzzCalls) {
      assert.equal(call.runs, 3);
      assert.equal(call.workers, "1");
    }
    const ranges = new Set(fuzzCalls.map((call) => call.seed));
    assert.equal(ranges.size, fuzzCalls.length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function signalWorktree() {
  return makeWorktree({
    fuzz: `const fs = require("node:fs");
fs.writeFileSync(process.env.FAKE_READY, String(process.pid));
setTimeout(() => {
  fs.writeFileSync(process.env.FAKE_DONE, "done");
  process.exit(0);
}, 30000);
`,
    lifecycle: "process.exit(0);\n",
  });
}

function waitForFile(file, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (existsSync(file)) return resolve();
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`timed out waiting for ${file}`));
      }
      setTimeout(poll, 25);
    };
    poll();
  });
}

function waitForRunDir(outBase, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (existsSync(outBase)) {
        const dir = readdirSync(outBase).find((name) =>
          existsSync(path.join(outBase, name, "summary.json")),
        );
        if (dir) return resolve(path.join(outBase, dir));
      }
      if (Date.now() - started > timeoutMs) {
        return reject(new Error(`timed out waiting for a summary in ${outBase}`));
      }
      setTimeout(poll, 25);
    };
    poll();
  });
}

function runStopped(root, outBase, trigger) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        RUNNER,
        root,
        "--seed",
        "4000000000",
        "--runs",
        "1",
        "--seconds",
        "120",
        "--out",
        outBase,
      ],
      {
        cwd: REPO,
        env: {
          ...cleanEnv(),
          FAKE_READY: path.join(root, "ready"),
          FAKE_DONE: path.join(root, "done"),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const guard = setTimeout(() => {
      child.kill();
      reject(new Error("runner did not exit"));
    }, 25000);
    child.once("exit", (code, exitSignal) => {
      clearTimeout(guard);
      resolve({
        code,
        exitSignal,
        elapsedMs: Date.now() - started,
        stdout,
        stderr,
        outBase,
      });
    });
    Promise.resolve()
      .then(() => trigger(child))
      .catch((error) => {
        clearTimeout(guard);
        child.kill();
        reject(error);
      });
  });
}

function assertAbortedSummary(result, signalName) {
  assert.ok(result.elapsedMs < 10000, `took ${result.elapsedMs} ms`);
  const summary = onlySummary(result.outBase);
  assert.equal(summary.stoppedBy, "aborted");
  assert.ok(summary.finishedAt);
  assert.equal(typeof summary.elapsedSeconds, "number");
  assert.equal(summary.lifecycle.ok, true);
  assert.equal(summary.runs.length, 1);
  assert.equal(summary.runs[0].status, "aborted");
  assert.equal(summary.runs[0].fuzz.aborted, true);
  assert.equal(summary.runs[0].fuzz.timedOut, false);
  assert.equal(summary.failureCount, 0);
  assert.ok(
    result.stderr.includes(`aborted by ${signalName}`),
    `stderr did not mention ${signalName}: ${result.stderr}`,
  );
}

test(
  "a real SIGINT or SIGTERM to the runner child writes a final aborted summary and stops the active child",
  {
    skip:
      process.platform === "win32"
        ? "Windows cannot deliver catchable SIGINT/SIGTERM from another process; use the STOP file test"
        : false,
  },
  async () => {
    const root = signalWorktree();
    const ready = path.join(root, "ready");
    const done = path.join(root, "done");
    try {
      for (const [signal, code] of [
        ["SIGINT", 130],
        ["SIGTERM", 143],
      ]) {
        rmSync(ready, { force: true });
        rmSync(done, { force: true });
        const outBase = path.join(root, `out-${signal}`);
        const result = await runStopped(root, outBase, async (child) => {
          await waitForFile(ready);
          process.kill(child.pid, signal);
        });
        assert.equal(result.code, code, result.stderr);
        assert.ok(existsSync(ready), "the fuzz child did not start");
        assert.ok(!existsSync(done), "the fuzz child was not killed");
        assertAbortedSummary(result, signal);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("creating a STOP file in the run directory stops the runner child gracefully", async () => {
  const root = signalWorktree();
  const ready = path.join(root, "ready");
  const done = path.join(root, "done");
  try {
    const outBase = path.join(root, "out-stop");
    const result = await runStopped(root, outBase, async () => {
      await waitForFile(ready);
      const runDir = await waitForRunDir(outBase);
      writeFileSync(path.join(runDir, "STOP"), "stop\n");
    });
    assert.equal(result.code, 143, result.stderr);
    assert.ok(existsSync(ready), "the fuzz child did not start");
    assert.ok(!existsSync(done), "the fuzz child was not killed");
    assertAbortedSummary(result, "STOP");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a budget that cuts the only fuzz batch before completion exits non-zero", () => {
  const root = makeWorktree({
    fuzz: "setTimeout(() => process.exit(0), 12000);\n",
    lifecycle: "process.exit(0);\n",
  });
  const outBase = path.join(root, "out");
  try {
    const result = spawnSync(
      process.execPath,
      [
        RUNNER,
        root,
        "--seed",
        "4000000000",
        "--runs",
        "1",
        "--seconds",
        "3",
        "--out",
        outBase,
      ],
      { cwd: REPO, encoding: "utf8", timeout: 20000, env: cleanEnv() },
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /complete any seed/);
    const summary = onlySummary(outBase);
    assert.equal(summary.stoppedBy, "budget-before-first-seed");
    assert.equal(summary.seedCount, 1);
    assert.equal(summary.passCount, 0);
    assert.equal(summary.failureCount, 0);
    assert.equal(summary.runs.length, 1);
    assert.equal(summary.runs[0].status, "interrupted");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--runs above the safe cap is rejected with exit code 2", () => {
  const root = makeWorktree({
    fuzz: "process.exit(0);\n",
    lifecycle: "process.exit(0);\n",
  });
  try {
    const result = spawnSync(
      process.execPath,
      [RUNNER, root, "--seconds", "5", "--runs", String(MAX_RUNS + 1)],
      { cwd: REPO, encoding: "utf8", timeout: 10000, env: cleanEnv() },
    );
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /at most 150/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a budget too short for any seed exits non-zero with a clear message", () => {
  const root = makeWorktree({
    compile: "setTimeout(() => process.exit(0), 10000);\n",
    fuzz: "process.exit(0);\n",
    lifecycle: "process.exit(0);\n",
  });
  const outBase = path.join(root, "out");
  try {
    const result = spawnSync(
      process.execPath,
      [RUNNER, root, "--seconds", "0.4", "--out", outBase],
      { cwd: REPO, encoding: "utf8", timeout: 15000, env: cleanEnv() },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no seed could run/);
    const summary = onlySummary(outBase);
    assert.equal(summary.stoppedBy, "budget-before-first-seed");
    assert.equal(summary.seedCount, 0);
    assert.equal(summary.compile.ok, false);
    assert.equal(summary.compile.timedOut, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

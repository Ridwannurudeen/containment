#!/usr/bin/env node
// Unattended recovery soak runner.
//
// Given a candidate worktree and a time budget, this runs the recovery fuzz
// for fresh seeds and the lifecycle suite one at a time until the budget is
// spent. Each child node process is capped at a 4096 MB old space. Results go
// to soak-results/<timestamp>/summary.json plus per-run logs in logs/.

import { spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MEMORY_FLAG = "--max-old-space-size=4096";
const DEFAULT_SEED = 0x52454300;
const MIN_START_MS = 2000;
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNNER_REPO = path.resolve(SCRIPT_DIR, "..", "..");
const FUZZ_TEST = path.join("dist", "forge", "test", "recovery-fuzz.test.js");
const LIFECYCLE_TEST = path.join(
  "dist",
  "forge",
  "test",
  "lifecycle",
  "swap-lifecycle.test.js",
);

function usage() {
  console.error(
    [
      "Usage: node scripts/soak/run-soak.mjs <worktree-path> (--minutes N | --seconds N) [options]",
      "",
      "Options:",
      "  --minutes N     Time budget in minutes.",
      "  --seconds N     Time budget in seconds.",
      "  --seed N        First fuzz seed (unsigned 32-bit integer). Default: fresh from the clock.",
      "  --runs N        FUZZ_RUNS for each seed. Default: 1.",
      "  --out DIR       Output base directory. Default: <runner repo>/soak-results.",
      "  --help          Show this message.",
    ].join("\n"),
  );
}

function parseArgs(argv) {
  const options = {
    worktree: undefined,
    minutes: undefined,
    seconds: undefined,
    seed: undefined,
    runs: 1,
    out: undefined,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    }
    const next = () => {
      const value = argv[++index];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      return value;
    };
    if (arg === "--minutes") options.minutes = Number(next());
    else if (arg === "--seconds") options.seconds = Number(next());
    else if (arg === "--seed") options.seed = Number(next());
    else if (arg === "--runs") options.runs = Number(next());
    else if (arg === "--out") options.out = next();
    else if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}`);
    else if (options.worktree === undefined) options.worktree = arg;
    else throw new Error(`Unexpected argument ${arg}`);
  }
  if (!options.worktree) throw new Error("A worktree path is required");
  if (options.minutes !== undefined && options.seconds !== undefined)
    throw new Error("Use either --minutes or --seconds, not both");
  let budgetSeconds;
  if (options.minutes !== undefined) budgetSeconds = options.minutes * 60;
  else if (options.seconds !== undefined) budgetSeconds = options.seconds;
  else throw new Error("A time budget is required (--minutes or --seconds)");
  if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0)
    throw new Error("The time budget must be a positive number");
  if (
    options.seed !== undefined &&
    (!Number.isInteger(options.seed) ||
      options.seed < 0 ||
      options.seed > 0xffffffff)
  )
    throw new Error("--seed must be an unsigned 32-bit integer");
  if (!Number.isInteger(options.runs) || options.runs < 1)
    throw new Error("--runs must be a positive integer");
  options.budgetSeconds = budgetSeconds;
  return options;
}

function freshStartSeed() {
  // Stay well clear of the default 0 to 304 offset range so every soak seed is
  // a fresh non-directed sequence while keeping the value inside 32 bits.
  return (DEFAULT_SEED + 1_000_000 + (Date.now() % 1_000_000_000)) >>> 0;
}

function timestampFor(date) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace("T", "-")
    .replace(".", "-")
    .replace("Z", "");
}

function cappedEnv(extra = {}) {
  const existing = (process.env.NODE_OPTIONS ?? "").split(/\s+/).filter(Boolean);
  const kept = existing.filter((part) => !part.startsWith("--max-old-space-size"));
  kept.push(MEMORY_FLAG);
  return { ...process.env, NODE_OPTIONS: kept.join(" "), ...extra };
}

function extractAssertion(output) {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  const lines = clean.split(/\r?\n/);
  let start = lines.findIndex((line) => /AssertionError|ERR_ASSERTION/.test(line));
  if (start < 0)
    start = lines.findIndex(
      (line) => /Error:|failed:/i.test(line) && !/^\s*#/.test(line),
    );
  if (start >= 0) {
    const picked = [];
    for (let index = start; index < lines.length && picked.length < 16; index++) {
      const line = lines[index];
      if (index > start && /^\s*(at |\.\.\.|duration_ms)/.test(line)) break;
      if (line.trim()) picked.push(line);
    }
    return picked.join("\n").slice(0, 2000);
  }
  return lines
    .filter((line) => line.trim())
    .slice(-12)
    .join("\n")
    .slice(0, 2000);
}

function runLogged(command, args, options) {
  const started = Date.now();
  const fd = openSync(options.logFile, "w");
  let result;
  try {
    result = spawnSync(command, args, {
      cwd: options.cwd,
      env: options.env,
      timeout: Math.max(1, options.timeoutMs),
      killSignal: "SIGTERM",
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
  const durationMs = Date.now() - started;
  const timedOut = result.error?.code === "ETIMEDOUT";
  const ok = !timedOut && !result.error && result.status === 0;
  return {
    ok,
    timedOut,
    status: result.status,
    signal: result.signal ?? null,
    error: result.error ? result.error.message : undefined,
    durationMs,
    logFile: options.logFile,
  };
}

function posixPath(value) {
  return value.replace(/\\/g, "/");
}

function fuzzRepro(forgeDir, seed, runs) {
  return `cd "${posixPath(forgeDir)}" && FUZZ_SEED=${seed} FUZZ_RUNS=${runs} node ${MEMORY_FLAG} --test --test-force-exit ${FUZZ_TEST.replace(/\\/g, "/")}`;
}

function lifecycleRepro(forgeDir) {
  return `cd "${posixPath(forgeDir)}" && node ${MEMORY_FLAG} --test --test-force-exit ${LIFECYCLE_TEST.replace(/\\/g, "/")}`;
}

function failureEntry(seed, suite, result, outDir, repro) {
  const output = readFileSync(result.logFile, "utf8");
  return {
    seed,
    suite,
    exitCode: result.status,
    signal: result.signal,
    durationMs: result.durationMs,
    assertion: extractAssertion(output),
    log: path.relative(outDir, result.logFile).replace(/\\/g, "/"),
    repro,
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const worktreeDir = path.resolve(options.worktree);
  const forgeDir = path.join(worktreeDir, "forge");
  const entry = path.join(forgeDir, "package.json");
  if (!existsSync(entry)) {
    throw new Error(`No forge/package.json in ${worktreeDir}`);
  }
  const tscBin = path.join(forgeDir, "node_modules", "typescript", "bin", "tsc");
  if (!existsSync(tscBin)) {
    throw new Error(
      `Missing TypeScript in ${path.join(forgeDir, "node_modules")}. Link or install forge/node_modules first.`,
    );
  }

  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const outBase = path.resolve(
    options.out ?? path.join(RUNNER_REPO, "soak-results"),
  );
  const outDir = path.join(outBase, timestampFor(new Date(startedMs)));
  const logsDir = path.join(outDir, "logs");
  mkdirSync(logsDir, { recursive: true });
  const summaryPath = path.join(outDir, "summary.json");

  let commit = null;
  try {
    const git = spawnSync("git", ["-C", worktreeDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    });
    if (git.status === 0) commit = git.stdout.trim();
  } catch {
    commit = null;
  }

  const startSeed = options.seed ?? freshStartSeed();
  const summary = {
    worktree: worktreeDir,
    commit,
    startedAt,
    finishedAt: null,
    elapsedSeconds: null,
    budgetSeconds: options.budgetSeconds,
    maxOldSpaceSizeMb: 4096,
    fuzzRunsPerSeed: options.runs,
    startSeed,
    stoppedBy: null,
    compile: null,
    seedsRun: [],
    passes: [],
    failures: [],
    seedCount: 0,
    passCount: 0,
    failureCount: 0,
    runs: [],
    summaryPath,
  };
  const writeSummary = () => {
    summary.seedCount = summary.seedsRun.length;
    summary.passCount = summary.passes.length;
    summary.failureCount = summary.failures.length;
    writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  };
  writeSummary();

  console.log(`[soak] worktree ${worktreeDir}`);
  console.log(
    `[soak] budget ${options.budgetSeconds}s, start seed ${startSeed}, FUZZ_RUNS ${options.runs}`,
  );
  console.log(`[soak] output ${outDir}`);

  const compileLog = path.join(logsDir, "compile.log");
  const compileStarted = Date.now();
  const baseEnv = cappedEnv();
  const compileSteps = [
    ["backend", [MEMORY_FLAG, tscBin, "-p", "tsconfig.backend.json"]],
    ["tests", [MEMORY_FLAG, tscBin]],
  ];
  let compileOk = true;
  let compileFailure = null;
  const compileParts = [];
  for (const [name, args] of compileSteps) {
    const result = spawnSync(process.execPath, args, {
      cwd: forgeDir,
      env: baseEnv,
      encoding: "utf8",
      timeout: 180_000,
      killSignal: "SIGTERM",
      windowsHide: true,
    });
    compileParts.push(
      `== ${name} ==\n${result.stdout ?? ""}${result.stderr ?? ""}`,
    );
    if (result.error || result.status !== 0) {
      compileOk = false;
      compileFailure = name;
      break;
    }
  }
  writeFileSync(compileLog, compileParts.join("\n"), "utf8");
  summary.compile = {
    ok: compileOk,
    failedStep: compileFailure,
    durationMs: Date.now() - compileStarted,
    log: path.relative(outDir, compileLog).replace(/\\/g, "/"),
  };
  writeSummary();
  if (!compileOk) {
    summary.stoppedBy = "compile-failed";
    summary.finishedAt = new Date().toISOString();
    summary.elapsedSeconds = Number(((Date.now() - startedMs) / 1000).toFixed(3));
    writeSummary();
    console.error(`[soak] compile failed at ${compileFailure}; see ${compileLog}`);
    process.exit(1);
  }
  console.log(`[soak] compile ok (${summary.compile.durationMs} ms)`);

  const deadline = startedMs + options.budgetSeconds * 1000;
  let seed = startSeed;
  while (true) {
    if (deadline - Date.now() <= MIN_START_MS) {
      summary.stoppedBy = "budget";
      break;
    }
    const run = {
      seed,
      status: "running",
      fuzz: null,
      lifecycle: null,
      durationMs: null,
    };
    summary.seedsRun.push(seed);
    summary.runs.push(run);
    writeSummary();

    const iterationStarted = Date.now();
    const fuzzLog = path.join(logsDir, `seed-${seed}-fuzz.log`);
    const remainingForFuzz = deadline - Date.now();
    if (remainingForFuzz <= 0) {
      run.status = "interrupted";
      summary.stoppedBy = "budget";
      break;
    }
    console.log(`[soak] seed ${seed}: recovery fuzz (FUZZ_RUNS=${options.runs})`);
    const fuzzResult = runLogged(
      process.execPath,
      [MEMORY_FLAG, "--test", "--test-force-exit", FUZZ_TEST],
      {
        cwd: forgeDir,
        env: cappedEnv({
          FUZZ_SEED: String(seed),
          FUZZ_RUNS: String(options.runs),
          RECOVERY_FUZZ_WORKERS: "1",
        }),
        logFile: fuzzLog,
        timeoutMs: remainingForFuzz,
      },
    );
    run.fuzz = {
      ok: fuzzResult.ok,
      timedOut: fuzzResult.timedOut,
      exitCode: fuzzResult.status,
      durationMs: fuzzResult.durationMs,
      log: path.relative(outDir, fuzzLog).replace(/\\/g, "/"),
    };
    if (fuzzResult.timedOut) {
      run.status = "interrupted";
      summary.stoppedBy = "budget";
      writeSummary();
      console.log(`[soak] seed ${seed}: fuzz interrupted by budget`);
      break;
    }
    if (!fuzzResult.ok) {
      const failure = failureEntry(
        seed,
        "recovery-fuzz",
        fuzzResult,
        outDir,
        fuzzRepro(forgeDir, seed, options.runs),
      );
      summary.failures.push(failure);
      console.log(
        `[soak] seed ${seed}: recovery fuzz FAILED (${fuzzResult.durationMs} ms)`,
      );
    } else {
      console.log(
        `[soak] seed ${seed}: recovery fuzz passed (${fuzzResult.durationMs} ms)`,
      );
    }
    writeSummary();

    const remainingForLifecycle = deadline - Date.now();
    if (remainingForLifecycle <= MIN_START_MS) {
      run.status = fuzzResult.ok ? "interrupted" : "fail";
      summary.stoppedBy = "budget";
      writeSummary();
      break;
    }
    const lifecycleLog = path.join(logsDir, `seed-${seed}-lifecycle.log`);
    console.log(`[soak] seed ${seed}: lifecycle suite`);
    const lifecycleResult = runLogged(
      process.execPath,
      [MEMORY_FLAG, "--test", "--test-force-exit", LIFECYCLE_TEST],
      {
        cwd: forgeDir,
        env: baseEnv,
        logFile: lifecycleLog,
        timeoutMs: remainingForLifecycle,
      },
    );
    run.lifecycle = {
      ok: lifecycleResult.ok,
      timedOut: lifecycleResult.timedOut,
      exitCode: lifecycleResult.status,
      durationMs: lifecycleResult.durationMs,
      log: path.relative(outDir, lifecycleLog).replace(/\\/g, "/"),
    };
    if (lifecycleResult.timedOut) {
      run.status = fuzzResult.ok ? "interrupted" : "fail";
      summary.stoppedBy = "budget";
      writeSummary();
      console.log(`[soak] seed ${seed}: lifecycle interrupted by budget`);
      break;
    }
    if (!lifecycleResult.ok) {
      summary.failures.push(
        failureEntry(
          seed,
          "lifecycle",
          lifecycleResult,
          outDir,
          lifecycleRepro(forgeDir),
        ),
      );
      console.log(
        `[soak] seed ${seed}: lifecycle FAILED (${lifecycleResult.durationMs} ms)`,
      );
    } else {
      console.log(
        `[soak] seed ${seed}: lifecycle passed (${lifecycleResult.durationMs} ms)`,
      );
    }

    run.durationMs = Date.now() - iterationStarted;
    if (fuzzResult.ok && lifecycleResult.ok) {
      run.status = "pass";
      summary.passes.push(seed);
    } else {
      run.status = "fail";
    }
    writeSummary();
    seed = (seed + 1) >>> 0;
    if (Date.now() >= deadline) {
      summary.stoppedBy = "budget";
      break;
    }
  }

  if (summary.stoppedBy === null) summary.stoppedBy = "budget";
  summary.finishedAt = new Date().toISOString();
  summary.elapsedSeconds = Number(((Date.now() - startedMs) / 1000).toFixed(3));
  writeSummary();
  console.log(
    `[soak] done: ${summary.passCount} passed, ${summary.failureCount} failures, ` +
      `${summary.seedCount} seeds run in ${summary.elapsedSeconds}s`,
  );
  console.log(`[soak] summary ${summaryPath}`);
  process.exit(summary.failureCount > 0 ? 1 : 0);
}

try {
  main();
} catch (error) {
  console.error(`[soak] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

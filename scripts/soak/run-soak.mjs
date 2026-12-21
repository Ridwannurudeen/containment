#!/usr/bin/env node
// Unattended recovery soak runner.
//
// Given a candidate worktree and a time budget, this runs the deterministic
// lifecycle suite once at the start, then runs recovery fuzz batches with
// fresh, non-overlapping seed ranges until the budget is spent. The fuzz runs
// in one worker process (RECOVERY_FUZZ_WORKERS=1) and the lifecycle suite uses
// a bounded worker count (RECOVERY_LIFECYCLE_WORKERS=2). Results go to
// soak-results/<timestamp>/summary.json plus per-run logs in logs/.

import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_SEED = 0x52454300;
export const DEFAULT_RUNS = 50;
export const MAX_RUNS = 400;
export const FUZZ_WORKERS = 1;
export const LIFECYCLE_WORKERS = 2;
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

let stopSignal = null;
let abortActiveChild = null;

function usage() {
  console.error(
    [
      "Usage: node scripts/soak/run-soak.mjs <worktree-path> (--minutes N | --seconds N) [options]",
      "",
      "Options:",
      "  --minutes N     Time budget in minutes (compile and lifecycle count inside it).",
      "  --seconds N     Time budget in seconds (compile and lifecycle count inside it).",
      "  --seed N        First fuzz seed (unsigned 32-bit integer). Default: fresh from the clock.",
      "  --runs N        FUZZ_RUNS per batch (1 to 400); the next batch advances the seed by N. Default: 50.",
      "  --out DIR       Output base directory. Default: <runner repo>/soak-results.",
      "  --help          Show this message.",
      "",
      `The fuzz always runs with RECOVERY_FUZZ_WORKERS=${FUZZ_WORKERS}; the lifecycle suite runs with RECOVERY_LIFECYCLE_WORKERS=${LIFECYCLE_WORKERS}.`,
      "Create a STOP file in the run directory to stop gracefully (including on Windows).",
    ].join("\n"),
  );
}

export function parseArgs(argv) {
  const options = {
    worktree: undefined,
    minutes: undefined,
    seconds: undefined,
    seed: undefined,
    runs: DEFAULT_RUNS,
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
  if (options.runs > MAX_RUNS)
    throw new Error(`--runs must be at most ${MAX_RUNS} so one batch stays inside its timeout`);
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

export function parseFailingSeeds(output) {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  const seeds = new Set();
  for (const match of clean.matchAll(/seed (\d+) \(offset \d+[^)]*\) failed:/g))
    seeds.add(Number(match[1]));
  return [...seeds];
}

function killTree(child) {
  if (!child.pid) {
    child.kill();
    return;
  }
  if (process.platform === "win32") {
    const result = spawnSync(
      "taskkill",
      ["/PID", String(child.pid), "/T", "/F"],
      { stdio: "ignore", windowsHide: true },
    );
    if (result.error || result.status !== 0) child.kill();
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  const force = setTimeout(() => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }, 2000);
  force.unref();
}

function runLogged(command, args, options) {
  return new Promise((resolve) => {
    const started = Date.now();
    const fd = openSync(options.logFile, options.append ? "a" : "w");
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", fd, fd],
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch (error) {
      closeSync(fd);
      resolve({
        ok: false,
        timedOut: false,
        aborted: false,
        status: null,
        signal: null,
        error: error.message,
        durationMs: Date.now() - started,
        logFile: options.logFile,
      });
      return;
    }
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let stopping = false;
    let timer = null;
    let forceTimer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      if (abortActiveChild === cancelAbort) abortActiveChild = null;
      closeSync(fd);
      resolve(result);
    };
    const stopChild = () => {
      if (stopping) return;
      stopping = true;
      killTree(child);
      forceTimer = setTimeout(() => {
        finish({
          ok: false,
          timedOut,
          aborted,
          status: null,
          signal: null,
          error: "child did not exit after kill",
          durationMs: Date.now() - started,
          logFile: options.logFile,
        });
      }, 5000);
      forceTimer.unref();
    };
    const cancelAbort = () => {
      if (settled) return;
      aborted = true;
      stopChild();
    };
    abortActiveChild = cancelAbort;
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      stopChild();
    }, Math.max(1, options.timeoutMs));
    child.once("error", (error) => {
      finish({
        ok: false,
        timedOut,
        aborted,
        status: null,
        signal: null,
        error: error.message,
        durationMs: Date.now() - started,
        logFile: options.logFile,
      });
    });
    child.once("close", (code, signal) => {
      finish({
        ok: !timedOut && !aborted && code === 0,
        timedOut,
        aborted,
        status: code,
        signal: signal ?? null,
        durationMs: Date.now() - started,
        logFile: options.logFile,
      });
    });
  });
}

function posixPath(value) {
  return value.replace(/\\/g, "/");
}

export function shellQuote(value) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function fuzzRepro(forgeDir, seed, runs) {
  return `cd ${shellQuote(posixPath(forgeDir))} && FUZZ_SEED=${seed} FUZZ_RUNS=${runs} RECOVERY_FUZZ_WORKERS=${FUZZ_WORKERS} node --test --test-force-exit ${FUZZ_TEST.replace(/\\/g, "/")}`;
}

export function lifecycleRepro(forgeDir) {
  return `cd ${shellQuote(posixPath(forgeDir))} && RECOVERY_LIFECYCLE_WORKERS=${LIFECYCLE_WORKERS} node --test --test-force-exit ${LIFECYCLE_TEST.replace(/\\/g, "/")}`;
}

function failureEntry(options) {
  const { seed, runs, failingSeeds, suite, result, outDir, repro } = options;
  const output = readFileSync(result.logFile, "utf8");
  return {
    seed,
    runs,
    failingSeeds,
    suite,
    exitCode: result.status,
    signal: result.signal,
    durationMs: result.durationMs,
    assertion: extractAssertion(output),
    log: path.relative(outDir, result.logFile).replace(/\\/g, "/"),
    repro,
  };
}

async function main() {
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
  let dirty = null;
  try {
    const git = spawnSync("git", ["-C", worktreeDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    });
    if (git.status === 0) commit = git.stdout.trim();
    const status = spawnSync("git", ["-C", worktreeDir, "status", "--porcelain"], {
      encoding: "utf8",
    });
    if (status.status === 0) dirty = status.stdout.trim().length > 0;
  } catch {
    commit = null;
    dirty = null;
  }

  const startSeed = options.seed ?? freshStartSeed();
  const summary = {
    worktree: worktreeDir,
    commit,
    dirty,
    startedAt,
    finishedAt: null,
    elapsedSeconds: null,
    budgetSeconds: options.budgetSeconds,
    fuzzRunsPerSeed: options.runs,
    fuzzWorkers: FUZZ_WORKERS,
    lifecycleWorkers: LIFECYCLE_WORKERS,
    startSeed,
    stoppedBy: null,
    compile: null,
    lifecycle: null,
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

  const stopFile = path.join(outDir, "STOP");
  const checkStopFile = () => {
    if (stopSignal !== null) return;
    if (existsSync(stopFile)) {
      stopSignal = "STOP";
      abortActiveChild?.();
    }
  };
  const stopPoll = setInterval(checkStopFile, 1000);
  const onSignal = (signal) => {
    if (stopSignal !== null) return;
    stopSignal = signal;
    abortActiveChild?.();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  if (process.platform === "win32") process.on("SIGBREAK", onSignal);

  const signalExitCode = () => (stopSignal === "SIGINT" ? 130 : 143);
  const finalize = (exitCode) => {
    clearInterval(stopPoll);
    summary.finishedAt = new Date().toISOString();
    summary.elapsedSeconds = Number(
      ((Date.now() - startedMs) / 1000).toFixed(3),
    );
    writeSummary();
    process.exit(exitCode);
  };

  console.log(`[soak] worktree ${worktreeDir}`);
  console.log(
    `[soak] budget ${options.budgetSeconds}s, start seed ${startSeed}, FUZZ_RUNS ${options.runs}`,
  );
  console.log(`[soak] output ${outDir}`);
  console.log(`[soak] stop file ${stopFile} (create it to stop gracefully)`);

  const deadline = startedMs + options.budgetSeconds * 1000;
  const compileLog = path.join(logsDir, "compile.log");
  writeFileSync(compileLog, "", "utf8");
  const compileStarted = Date.now();
  const compileSteps = [
    ["backend", [tscBin, "-p", "tsconfig.backend.json"]],
    ["tests", [tscBin]],
  ];
  let compileOk = true;
  let compileFailure = null;
  let compileTimedOut = false;
  let compileAborted = false;
  let compileBudgetCut = false;
  for (const [name, args] of compileSteps) {
    checkStopFile();
    if (stopSignal !== null) {
      compileOk = false;
      compileFailure = name;
      compileAborted = true;
      break;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      compileOk = false;
      compileFailure = name;
      compileTimedOut = true;
      compileBudgetCut = true;
      break;
    }
    appendFileSync(compileLog, `== ${name} ==\n`, "utf8");
    const result = await runLogged(process.execPath, args, {
      cwd: forgeDir,
      env: process.env,
      logFile: compileLog,
      append: true,
      timeoutMs: remaining,
    });
    if (result.aborted) {
      compileOk = false;
      compileFailure = name;
      compileAborted = true;
      break;
    }
    if (result.timedOut) {
      compileOk = false;
      compileFailure = name;
      compileTimedOut = true;
      compileBudgetCut = true;
      break;
    }
    if (!result.ok) {
      compileOk = false;
      compileFailure = name;
      break;
    }
  }
  summary.compile = {
    ok: compileOk,
    failedStep: compileFailure,
    timedOut: compileTimedOut,
    aborted: compileAborted,
    durationMs: Date.now() - compileStarted,
    log: path.relative(outDir, compileLog).replace(/\\/g, "/"),
  };
  writeSummary();
  if (compileAborted || stopSignal !== null) {
    summary.stoppedBy = "aborted";
    console.error(`[soak] aborted by ${stopSignal} during compile`);
    finalize(signalExitCode());
  }
  if (!compileOk) {
    if (compileBudgetCut) {
      summary.stoppedBy = "budget-before-first-seed";
      console.error(
        `[soak] budget of ${options.budgetSeconds}s ran out during compile (${compileFailure}); no seed could run`,
      );
      finalize(1);
    }
    summary.stoppedBy = "compile-failed";
    console.error(`[soak] compile failed at ${compileFailure}; see ${compileLog}`);
    finalize(1);
  }
  console.log(`[soak] compile ok (${summary.compile.durationMs} ms)`);
  checkStopFile();
  if (stopSignal !== null) {
    summary.stoppedBy = "aborted";
    console.error(`[soak] aborted by ${stopSignal} after compile`);
    finalize(signalExitCode());
  }

  if (deadline - Date.now() > MIN_START_MS) {
    const lifecycleLog = path.join(logsDir, "lifecycle.log");
    const repro = lifecycleRepro(forgeDir);
    console.log("[soak] lifecycle suite (once)");
    const result = await runLogged(
      process.execPath,
      ["--test", "--test-force-exit", LIFECYCLE_TEST],
      {
        cwd: forgeDir,
        env: {
          ...process.env,
          RECOVERY_LIFECYCLE_WORKERS: String(LIFECYCLE_WORKERS),
        },
        logFile: lifecycleLog,
        append: false,
        timeoutMs: deadline - Date.now(),
      },
    );
    const lifecycle = {
      ok: result.ok,
      timedOut: result.timedOut,
      aborted: result.aborted,
      exitCode: result.status,
      signal: result.signal,
      durationMs: result.durationMs,
      log: path.relative(outDir, lifecycleLog).replace(/\\/g, "/"),
      repro,
    };
    summary.lifecycle = lifecycle;
    writeSummary();
    if (result.aborted || stopSignal !== null) {
      summary.stoppedBy = "aborted";
      console.error(`[soak] aborted by ${stopSignal} during lifecycle suite`);
      finalize(signalExitCode());
    }
    if (result.timedOut) {
      summary.stoppedBy = "budget";
      writeSummary();
      console.log("[soak] lifecycle interrupted by budget");
    } else if (!result.ok) {
      summary.failures.push(
        failureEntry({
          seed: null,
          runs: null,
          failingSeeds: [],
          suite: "lifecycle",
          result,
          outDir,
          repro,
        }),
      );
      writeSummary();
      console.log(`[soak] lifecycle FAILED (${result.durationMs} ms)`);
    } else {
      console.log(`[soak] lifecycle passed (${result.durationMs} ms)`);
    }
  }

  let seed = startSeed;
  while (stopSignal === null) {
    checkStopFile();
    if (stopSignal !== null) break;
    const remaining = deadline - Date.now();
    if (remaining <= MIN_START_MS) {
      summary.stoppedBy = "budget";
      break;
    }
    const firstSeed = seed;
    const lastSeed = (seed + options.runs - 1) >>> 0;
    const batchSeeds = Array.from(
      { length: options.runs },
      (_, index) => (seed + index) >>> 0,
    );
    const run = {
      firstSeed,
      runs: options.runs,
      lastSeed,
      status: "running",
      fuzz: null,
      durationMs: null,
    };
    summary.runs.push(run);
    summary.seedsRun.push(...batchSeeds);
    writeSummary();
    const iterationStarted = Date.now();
    const fuzzLog = path.join(logsDir, `batch-${firstSeed}-fuzz.log`);
    const repro = fuzzRepro(forgeDir, firstSeed, options.runs);
    console.log(
      `[soak] seed ${firstSeed}: recovery fuzz (FUZZ_RUNS=${options.runs}, batch ${firstSeed}..${lastSeed})`,
    );
    const fuzzResult = await runLogged(
      process.execPath,
      ["--test", "--test-force-exit", FUZZ_TEST],
      {
        cwd: forgeDir,
        env: {
          ...process.env,
          FUZZ_SEED: String(firstSeed),
          FUZZ_RUNS: String(options.runs),
          RECOVERY_FUZZ_WORKERS: String(FUZZ_WORKERS),
        },
        logFile: fuzzLog,
        append: false,
        timeoutMs: remaining,
      },
    );
    run.fuzz = {
      ok: fuzzResult.ok,
      timedOut: fuzzResult.timedOut,
      aborted: fuzzResult.aborted,
      exitCode: fuzzResult.status,
      signal: fuzzResult.signal,
      durationMs: fuzzResult.durationMs,
      log: path.relative(outDir, fuzzLog).replace(/\\/g, "/"),
    };
    if (fuzzResult.aborted || stopSignal !== null) {
      run.status = "aborted";
      run.durationMs = Date.now() - iterationStarted;
      summary.stoppedBy = "aborted";
      writeSummary();
      console.error(`[soak] aborted by ${stopSignal} during batch ${firstSeed}`);
      finalize(signalExitCode());
    }
    if (fuzzResult.timedOut) {
      run.status = "interrupted";
      run.durationMs = Date.now() - iterationStarted;
      summary.stoppedBy = "budget";
      writeSummary();
      console.log(`[soak] batch ${firstSeed}: fuzz interrupted by budget`);
      break;
    }
    if (!fuzzResult.ok) {
      const failure = failureEntry({
        seed: firstSeed,
        runs: options.runs,
        failingSeeds: parseFailingSeeds(readFileSync(fuzzResult.logFile, "utf8")),
        suite: "recovery-fuzz",
        result: fuzzResult,
        outDir,
        repro,
      });
      summary.failures.push(failure);
      run.status = "fail";
      console.log(
        `[soak] batch ${firstSeed}: recovery fuzz FAILED (${fuzzResult.durationMs} ms)`,
      );
    } else {
      run.status = "pass";
      summary.passes.push(...batchSeeds);
      console.log(
        `[soak] batch ${firstSeed}: recovery fuzz passed (${fuzzResult.durationMs} ms)`,
      );
    }
    run.durationMs = Date.now() - iterationStarted;
    writeSummary();
    seed = (seed + options.runs) >>> 0;
    if (Date.now() >= deadline) {
      summary.stoppedBy = "budget";
      break;
    }
  }

  if (stopSignal !== null) {
    summary.stoppedBy = "aborted";
    for (const run of summary.runs) {
      if (run.status === "running") {
        run.status = "aborted";
        if (run.durationMs === null) run.durationMs = 0;
      }
    }
    console.error(`[soak] aborted by ${stopSignal}`);
    finalize(signalExitCode());
  }

  const completed = summary.runs.some(
    (run) => run.status === "pass" || run.status === "fail",
  );
  if (!completed) {
    summary.stoppedBy = "budget-before-first-seed";
    console.error(
      `[soak] budget of ${options.budgetSeconds}s is too short to complete any seed ` +
        `(compile ${summary.compile.durationMs} ms, lifecycle ${summary.lifecycle?.durationMs ?? 0} ms); ` +
        "increase --seconds or --minutes",
    );
    finalize(1);
  }

  if (summary.stoppedBy === null) summary.stoppedBy = "budget";
  summary.finishedAt = new Date().toISOString();
  summary.elapsedSeconds = Number(
    ((Date.now() - startedMs) / 1000).toFixed(3),
  );
  writeSummary();
  console.log(
    `[soak] done: ${summary.seedCount} seeds in ${summary.runs.length} batches, ` +
      `${summary.passCount} passed, ${summary.failureCount} failure entries in ${summary.elapsedSeconds}s`,
  );
  console.log(`[soak] summary ${summaryPath}`);
  process.exit(summary.failureCount > 0 ? 1 : 0);
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`[soak] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  });
}

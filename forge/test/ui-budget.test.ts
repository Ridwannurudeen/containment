import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const script = fileURLToPath(
  new URL("../../../scripts/check-ui-budget.mjs", import.meta.url),
);

test("built UI assets stay within the initial gzip budget", () => {
  const output = execFileSync(process.execPath, [script], {
    encoding: "utf8",
  });
  assert.match(output, /^lookback initial:\n/m);
  assert.match(output, /^lookback deferred:\n/m);
  assert.match(output, /^admin initial:\n/m);
  assert.match(output, /^Initial gzip total: \d+ bytes \(baseline \d+ bytes on \d{4}-\d{2}-\d{2}\); Budget: \d+ bytes$/m);
  assert.match(output, /^PASS: initial gzip total is \d+ bytes under budget\.$/m);
});

test("the UI asset budget check fails when the initial gzip total exceeds the budget", () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, "--budget", "1"], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    (error: Error & { status?: number; stderr?: string }) =>
      error.status === 1 &&
      /FAIL: initial gzip total \d+ bytes exceeds budget 1 bytes/.test(
        error.stderr ?? "",
      ),
  );
});

function syntheticBuild(files: Record<string, string>): string {
  const forgeRoot = mkdtempSync(path.join(tmpdir(), "asfound-ui-budget-"));
  mkdirSync(path.join(forgeRoot, "scripts"));
  cpSync(script, path.join(forgeRoot, "scripts/check-ui-budget.mjs"));
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(forgeRoot, relative)), { recursive: true });
    writeFileSync(path.join(forgeRoot, relative), content);
  }
  return forgeRoot;
}

const syntheticApps = {
  "static/lookback/index.html":
    '<script type="module" src="./assets/index-A1.js"></script><link rel="stylesheet" href="./assets/index-A1.css">',
  "static/lookback/assets/index-A1.js": 'import("./lazy-B2.js");',
  "static/lookback/assets/index-A1.css": "body{margin:0}",
  "static/lookback/assets/lazy-B2.js": 'export const load = () => import("./nested-C3.js");',
  "static/lookback/assets/nested-C3.js": "export const nested = 1;",
  "static/build/index.html":
    '<script src="admin.js"></script><link rel="stylesheet" href="admin.css">',
  "static/build/admin.js": "console.log(1);",
  "static/build/admin.css": "p{color:red}",
};

test("the UI asset budget check follows lazy imports through deferred chunks", () => {
  const forgeRoot = syntheticBuild(syntheticApps);
  try {
    const output = execFileSync(
      process.execPath,
      [path.join(forgeRoot, "scripts/check-ui-budget.mjs")],
      { encoding: "utf8", stdio: "pipe" },
    );
    const lookbackDeferred = output.split("lookback deferred:\n")[1].split("lookback totals:")[0];
    assert.match(lookbackDeferred, /static\/lookback\/assets\/lazy-B2\.js$/m);
    assert.match(lookbackDeferred, /static\/lookback\/assets\/nested-C3\.js$/m);
    assert.doesNotMatch(output, /WARNING/);
    assert.match(output, /^PASS: /m);
  } finally {
    rmSync(forgeRoot, { recursive: true, force: true });
  }
});

test("the UI asset budget check warns about stale build files and leaves them out of the totals", () => {
  const cleanRoot = syntheticBuild(syntheticApps);
  const staleRoot = syntheticBuild({
    ...syntheticApps,
    "static/build/stale-old.js": "console.log(\"stale\");".repeat(50),
    "static/lookback/assets/index-OLD9.js": "export const old = true;",
  });
  try {
    const run = (forgeRoot: string) =>
      execFileSync(
        process.execPath,
        [path.join(forgeRoot, "scripts/check-ui-budget.mjs")],
        { encoding: "utf8", stdio: "pipe" },
      );
    const clean = run(cleanRoot);
    const stale = run(staleRoot);
    assert.match(
      stale,
      /^WARNING: static\/build\/stale-old\.js is not referenced by index\.html or by any chunk it loads/m,
    );
    assert.match(
      stale,
      /^WARNING: static\/lookback\/assets\/index-OLD9\.js is not referenced by index\.html or by any chunk it loads/m,
    );
    const totals = (output: string) =>
      /^Initial totals: .*$/m.exec(output)?.[0];
    assert.ok(totals(clean));
    assert.equal(totals(stale), totals(clean));
    assert.doesNotMatch(stale, /^ .*stale-old\.js$/m);
    assert.match(stale, /^PASS: /m);
  } finally {
    rmSync(cleanRoot, { recursive: true, force: true });
    rmSync(staleRoot, { recursive: true, force: true });
  }
});

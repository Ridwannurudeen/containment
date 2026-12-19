import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
  assert.match(output, /^Initial gzip total: \d+ bytes \(baseline \d+ bytes on 2026-12-19\); Budget: \d+ bytes$/m);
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

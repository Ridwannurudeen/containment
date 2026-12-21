import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BUILD_STAMP, codeVersionOf } from "../src/build-stamp.ts";

const stampScript = fileURLToPath(
  new URL("../../../scripts/build-stamp.mjs", import.meta.url),
);
const emittedModule = fileURLToPath(new URL("../src/build-stamp.js", import.meta.url));

test("the reconcile code version keeps the app version and folds in the build stamp", () => {
  assert.equal(codeVersionOf("4.2.0"), `4.2.0+${BUILD_STAMP}`);
  assert.notEqual(codeVersionOf("4.2.0"), "4.2.0");
  assert.notEqual(codeVersionOf("4.2.0", "a".repeat(64)), codeVersionOf("4.2.0", "b".repeat(64)));
  assert.equal(codeVersionOf(undefined), `+${BUILD_STAMP}`);
});

test("the build stamp hashes the generated backend into the emitted module", async () => {
  const script = (await import(pathToFileURL(stampScript).href)) as {
    stampBuild(directory: string): Promise<string>;
  };
  const root = mkdtempSync(path.join(tmpdir(), "asfound-build-stamp-"));
  const stage = (backend: string, shared: string) => {
    rmSync(path.join(root, "src"), { recursive: true, force: true });
    mkdirSync(path.join(root, "src/generated/forge/src"), { recursive: true });
    mkdirSync(path.join(root, "src/generated/shared"), { recursive: true });
    cpSync(emittedModule, path.join(root, "src/generated/forge/src/build-stamp.js"));
    writeFileSync(
      path.join(root, "src/generated/forge/src/service.js"),
      `export const backend = ${JSON.stringify(backend)};\n`,
    );
    writeFileSync(
      path.join(root, "src/generated/shared/engine.js"),
      `export const engine = ${JSON.stringify(shared)};\n`,
    );
  };
  try {
    stage("first", "a");
    const first = await script.stampBuild(root);
    assert.match(first, /^[a-f0-9]{64}$/);
    const stamped = (await import(
      `${pathToFileURL(path.join(root, "src/generated/forge/src/build-stamp.js")).href}?first`
    )) as { BUILD_STAMP: string; codeVersionOf(appVersion: string): string };
    assert.equal(stamped.BUILD_STAMP, first);
    assert.equal(stamped.codeVersionOf("4.2.0"), `4.2.0+${first}`);

    stage("first", "a");
    assert.equal(await script.stampBuild(root), first, "the same backend content keeps the same stamp");

    stage("first", "b");
    const sharedChanged = await script.stampBuild(root);
    assert.notEqual(sharedChanged, first, "a shared module change produces a new stamp");

    stage("second", "a");
    const backendChanged = await script.stampBuild(root);
    assert.notEqual(backendChanged, first, "a backend module change produces a new stamp");
    const rebuilt = (await import(
      `${pathToFileURL(path.join(root, "src/generated/forge/src/build-stamp.js")).href}?second`
    )) as { codeVersionOf(appVersion: string): string };
    assert.equal(rebuilt.codeVersionOf("4.2.0"), `4.2.0+${backendChanged}`);
    assert.notEqual(
      rebuilt.codeVersionOf("4.2.0"),
      stamped.codeVersionOf("4.2.0"),
      "the same app version gets a new code version after a new build",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

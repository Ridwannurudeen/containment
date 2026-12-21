import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Client } from "../src/client.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://fictional.invalid",
});
class TestResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe() {
    this.callback(
      [{ contentRect: { width: 600 } } as ResizeObserverEntry],
      this,
    );
  }
  unobserve() {}
  disconnect() {}
}
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
  FormData: { value: dom.window.FormData, configurable: true },
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { cleanup, render } = await import("@testing-library/react");
const { App } = await import("../src/App.tsx");
afterEach(cleanup);

const forgeRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const lookbackRoot = path.join(forgeRoot, "static/lookback");
const LAB_MARKER =
  "A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below.";
const AMENDMENT_MARKER = "Preview a reading exchange";
const PRE_SPLIT_INITIAL_GZIP_BYTES = 195_096;
const PRE_SPLIT_BASELINE_BYTES = 186_096;
const MINIMUM_SPLIT_SAVING_BYTES = 8_000;

function pendingClient(): Client {
  return {
    request: <T,>() => new Promise<T>(() => {}),
    watch: async () => async () => {},
    notify: async () => {},
    openIssue: async () => {},
    openLab: async () => {},
  };
}

test("the built initial lookback chunk leaves Lab and Amendment code to a deferred chunk", () => {
  const html = readFileSync(path.join(lookbackRoot, "index.html"), "utf8");
  const assetsDirectory = path.join(lookbackRoot, "assets");
  const initialFiles = [
    ...html.matchAll(
      /<(?:script|link)\b[^>]*\b(?:src|href)\s*=\s*["']([^"']+)["']/gi,
    ),
  ]
    .map((match) => match[1].split(/[?#]/)[0])
    .filter((reference) => /\.(?:js|mjs)$/i.test(reference))
    .map((reference) => path.resolve(lookbackRoot, reference));
  const jsFiles = readdirSync(assetsDirectory)
    .filter((name) => name.endsWith(".js"))
    .map((name) => path.join(assetsDirectory, name));
  const deferredFiles = jsFiles.filter((file) => !initialFiles.includes(file));
  const initialCode = initialFiles
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const deferredCode = deferredFiles
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  assert.ok(initialFiles.length > 0, "index.html references an initial script");
  assert.equal(
    initialCode.includes(LAB_MARKER),
    false,
    "the initial chunk carries no Lab copy",
  );
  assert.equal(
    initialCode.includes(AMENDMENT_MARKER),
    false,
    "the initial chunk carries no Amendment copy",
  );
  assert.ok(deferredFiles.length > 0, "a deferred chunk exists");
  assert.ok(deferredCode.includes(LAB_MARKER), "a deferred chunk carries Lab");
  assert.ok(
    deferredCode.includes(AMENDMENT_MARKER),
    "a deferred chunk carries Amendment",
  );
});

test("the Suspense fallback shows a status with the existing loading copy before the Lab chunk loads", () => {
  const view = render(<App mode="lab" client={pendingClient()} />);
  const status = view.getByRole("status");
  assert.equal(status.textContent, "Loading lab…");
  assert.ok(
    view.queryByRole("heading", { name: "Lab" }) === null,
    "the Lab route waits for its chunk instead of rendering synchronously",
  );
});

test("the Lab route renders after its chunk loads", async () => {
  const view = render(<App mode="lab" client={pendingClient()} />);
  assert.ok(await view.findByRole("heading", { name: "Lab", level: 1 }));
  assert.equal(view.getByRole("status").textContent, "Loading lab…");
});

test("the initial gzip total drops and the budget baseline is lowered to the measured total", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(forgeRoot, "scripts/check-ui-budget.mjs")],
    { encoding: "utf8" },
  );
  const measured =
    /^Initial gzip total: (\d+) bytes \(baseline (\d+) bytes on (\d{4}-\d{2}-\d{2})\); Budget: (\d+) bytes$/m.exec(
      output,
    );
  assert.ok(measured, "the budget script reports the initial gzip total");
  const total = Number(measured[1]);
  const baseline = Number(measured[2]);
  const budget = Number(measured[4]);
  assert.match(output, /^PASS: initial gzip total is \d+ bytes under budget\.$/m);
  assert.ok(
    total <= PRE_SPLIT_INITIAL_GZIP_BYTES - MINIMUM_SPLIT_SAVING_BYTES,
    `initial gzip total ${total} should drop by at least ${MINIMUM_SPLIT_SAVING_BYTES} bytes from ${PRE_SPLIT_INITIAL_GZIP_BYTES}`,
  );
  assert.equal(
    baseline,
    total,
    "the baseline is the measured post-split initial gzip total",
  );
  assert.ok(
    baseline < PRE_SPLIT_BASELINE_BYTES,
    "the baseline is lowered from the pre-split figure",
  );
  assert.equal(budget, Math.ceil(baseline * 1.05));
});

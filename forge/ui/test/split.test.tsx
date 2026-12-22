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
const { act, cleanup, fireEvent, render } = await import("@testing-library/react");
const { App, LabChunkBoundary } = await import("../src/App.tsx");
afterEach(cleanup);

async function quietly<T>(action: () => T | Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await action();
  } finally {
    console.error = original;
  }
}

const forgeRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const lookbackRoot = path.join(forgeRoot, "static/lookback");
const LAB_MARKER =
  "A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below.";
const AMENDMENT_MARKER = "Preview a reading exchange";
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
  assert.equal(status.textContent, "Reading the instruments, calibrations and measurements…");
  assert.ok(
    view.queryByRole("heading", { name: "Lab" }) === null,
    "the Lab route waits for its chunk instead of rendering synchronously",
  );
});

test("the Lab route renders after its chunk loads", async () => {
  const view = render(<App mode="lab" client={pendingClient()} />);
  assert.ok(await view.findByRole("heading", { name: "Lab", level: 1 }));
  assert.equal(view.getByRole("status").textContent, "Reading the instruments, calibrations and measurements…");
});

test("the Lab chunk boundary shows an alert and asks for a rebuild on Retry", async () => {
  let retries = 0;
  function BrokenLab(): never {
    throw new Error("Failed to fetch dynamically imported module");
  }
  await quietly(() => {
    const view = render(
      <LabChunkBoundary onRetry={() => { retries += 1; }}>
        <BrokenLab />
      </LabChunkBoundary>,
    );
    const alert = view.getByRole("alert");
    assert.match(
      alert.textContent ?? "",
      /The Lab view could not load\. Retry, or reload the page if it keeps failing\./,
    );
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    assert.equal(retries, 1);
    view.unmount();
  });
});

test("a failed Lab chunk load shows the alert and Retry loads the Lab once the loader succeeds", async () => {
  let calls = 0;
  const loadLabChunk = async () => {
    calls += 1;
    if (calls === 1) throw new Error("Failed to fetch dynamically imported module");
    return await import("../src/Lab.tsx");
  };
  await quietly(async () => {
    const view = render(
      <App mode="lab" client={pendingClient()} loadLabChunk={loadLabChunk} />,
    );
    const alert = await view.findByRole("alert");
    assert.match(
      alert.textContent ?? "",
      /The Lab view could not load\. Retry, or reload the page if it keeps failing\./,
    );
    assert.equal(view.queryByRole("heading", { name: "Lab" }) === null, true);
    assert.equal(calls, 1);
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    assert.ok(await view.findByRole("heading", { name: "Lab", level: 1 }));
    assert.equal(
      calls,
      2,
      "Retry builds a new lazy component and calls the loader again",
    );
    assert.equal(view.queryByRole("alert") === null, true);
    view.unmount();
  });
});

test("a successful Retry moves focus to the Lab heading without scrolling", async () => {
  let calls = 0;
  const loadLabChunk = async () => {
    calls += 1;
    if (calls === 1) throw new Error("Failed to fetch dynamically imported module");
    return await import("../src/Lab.tsx");
  };
  await quietly(async () => {
    const view = render(
      <App mode="lab" client={pendingClient()} loadLabChunk={loadLabChunk} />,
    );
    const retry = await view.findByRole("button", { name: "Retry" });
    retry.focus();
    const focusCalls: (FocusOptions | undefined)[] = [];
    const proto = dom.window.HTMLElement.prototype as unknown as {
      focus: (this: HTMLElement, options?: FocusOptions) => void;
    };
    const originalFocus = proto.focus;
    proto.focus = function (this: HTMLElement, options?: FocusOptions) {
      focusCalls.push(options);
      originalFocus.call(this, options);
    };
    try {
      fireEvent.click(retry);
      const heading = await view.findByRole("heading", { name: "Lab", level: 1 });
      assert.equal(
        document.activeElement === heading,
        true,
        "focus moves to the Lab heading after Retry succeeds",
      );
      assert.deepEqual(focusCalls, [{ preventScroll: true }]);
    } finally {
      proto.focus = originalFocus;
      view.unmount();
    }
  });
});

test("the idle prefetch starts only after the panel cold load finishes", async () => {
  let rejectLoad!: (problem: Error) => void;
  const client: Client = {
    ...pendingClient(),
    request: <T,>() =>
      new Promise<T>((_resolve, reject) => {
        rejectLoad = reject;
      }),
  };
  const idleCalls: IdleRequestCallback[] = [];
  const originalIdle = window.requestIdleCallback;
  const originalCancelIdle = window.cancelIdleCallback;
  window.requestIdleCallback = (callback) => {
    idleCalls.push(callback);
    return idleCalls.length;
  };
  window.cancelIdleCallback = () => {};
  const view = render(<App mode="panel" client={client} />);
  try {
    assert.equal(
      idleCalls.length,
      0,
      "no idle prefetch is scheduled while the cold read is in flight",
    );
    await act(async () => {
      rejectLoad(new Error("offline"));
      await Promise.resolve();
    });
    assert.equal(
      idleCalls.length,
      1,
      "the idle prefetch is scheduled once the cold read finishes",
    );
  } finally {
    view.unmount();
    if (originalIdle) window.requestIdleCallback = originalIdle;
    else Reflect.deleteProperty(window, "requestIdleCallback");
    if (originalCancelIdle) window.cancelIdleCallback = originalCancelIdle;
    else Reflect.deleteProperty(window, "cancelIdleCallback");
  }
});

test("the deferred Lab chunk carries the split saving and the budget baseline is lowered", () => {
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
  const baseline = Number(measured[2]);
  const budget = Number(measured[4]);
  assert.match(output, /^PASS: initial gzip total is \d+ bytes under budget\.$/m);
  const lab =
    /^lookback deferred:\n(?:\s+\d+ gzip.*\n)*?\s*(\d+) gzip\s+\d+ raw\s+static\/lookback\/assets\/Lab-[\w-]+\.js$/m.exec(
      output,
    );
  assert.ok(
    lab && Number(lab[1]) >= MINIMUM_SPLIT_SAVING_BYTES,
    "the deferred Lab chunk carries the split saving",
  );
  assert.ok(
    baseline < PRE_SPLIT_BASELINE_BYTES,
    "the baseline is lowered from the pre-split figure",
  );
  assert.equal(budget, Math.ceil(baseline * 1.05));
});

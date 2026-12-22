import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import { sampleRecords } from "../../src/service.ts";
import { LookBack } from "../src/Panel.tsx";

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
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { cleanup, render } = await import("@testing-library/react");
afterEach(cleanup);

test("the hero Look-back states how the drift models read the results in the header's detail", () => {
  const hero = SAMPLES["mass-v3"];
  const lab = hero.lab();
  const calibration = sampleRecords(hero).find(
    (row) => row.kind === "calibration" && row.data.id === hero.failureId,
  );
  assert.ok(calibration?.kind === "calibration");
  const report = reportForCalibration(lab, calibration.data, "step");
  const view = render(
    <LookBack
      report={report}
      lab={lab}
      records={[]}
      heading="h2"
      lotsNote={null}
      openIssue={() => {}}
    />,
  );
  const line = view.container.querySelector(".model-agreement");
  assert.ok(line, "the model agreement line renders");
  assert.equal(
    line.textContent,
    "8 results fail under at least one drift model, and no saved model clears any of them: under Unknown timing all 8 are indeterminate, none conforms. " +
      "Whether they fail outright depends on when the drift began: 6 fail only under Step change; 2 fail only under Step change and Gradual. " +
      "All three models agree on 51 of 65 results. " +
      "Most onset-sensitive result: GP-BAL01-03 in lot GP-26Q2 (shipped to Fictional Customer B), which fails under Step change, conforms under Gradual and is indeterminate under Unknown timing.",
  );
  const detail = line.closest("details")!;
  assert.ok(detail.closest("header.failure-heading"), "the line stays in the header");
  assert.equal(detail.open, false, "the line opens on request");
});

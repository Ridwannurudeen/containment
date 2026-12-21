import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  lookBack,
  type DecisionRule,
  type Lab as Laboratory,
  type Model,
} from "../../../shared/engine.ts";
import { draftNoticeText } from "../../src/containment.ts";
import {
  createCaseHandlers,
  evaluateImportedCase,
  parseCase,
  type CasePage,
  type CasePreview,
  type CaseReview,
  type CaseView,
} from "../../src/case-import.ts";
import pressureFixture from "../../test/fixtures/cases/pressure.json" with { type: "json" };
import pressureReversal from "../../test/fixtures/cases/pressure-reversal.json" with { type: "json" };
import torqueFixture from "../../test/fixtures/cases/torque.json" with { type: "json" };
import type { JiraIssue } from "../../src/jira.ts";
import { App } from "../src/App.tsx";
import { CaseImport } from "../src/CaseImport.tsx";
import type { Client } from "../src/client.ts";
import { Lab } from "../src/Lab.tsx";
import { Arithmetic, LookBack } from "../src/Panel.tsx";

const EMPTY_LAB_COPY =
  "A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below.";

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
const { act, cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

function fixture({
  value = 100,
  upper = 101,
  asFound = 2,
  asFoundU = 0.1,
  decisionRule = { kind: "simple" } as DecisionRule,
} = {}) {
  const lab: Laboratory = {
    instruments: [
      { id: "PRESS-REF", kind: "standard", unit: "kPa", nominal: 100 },
      { id: "PRESS-17", kind: "instrument", unit: "kPa" },
    ],
    calibrations: [
      {
        id: "P-START",
        instrumentId: "PRESS-REF",
        at: "2026-01-01T00:00:00Z",
        link: "offset",
        result: "pass",
        asFound: 0,
        asFoundU: 0.1,
        k: 2,
        adjusted: false,
      },
      {
        id: "P-ADJUST",
        instrumentId: "PRESS-17",
        standardId: "PRESS-REF",
        at: "2026-02-01T00:00:00Z",
        link: "offset",
        result: "pass",
        asFound: 0,
        asFoundU: 0.1,
        k: 2,
        adjusted: true,
        asLeft: 0,
        asLeftU: 0.1,
      },
      {
        id: "P-FAIL",
        instrumentId: "PRESS-REF",
        at: "2026-11-01T00:00:00Z",
        link: "offset",
        result: "fail",
        asFound,
        asFoundU,
        k: 2,
        adjusted: false,
      },
    ],
    measurements: [
      {
        id: "P-M1",
        instrumentId: "PRESS-17",
        at: "2026-06-01T00:00:00Z",
        value,
        lower: 99,
        upper,
        U: 0.1,
        k: 2,
        decisionRule,
        lot: "P-LOT",
        customer: "Customer P",
        shipped: true,
      },
    ],
  };
  const failure = lab.calibrations[2];
  const report = lookBack(
    {
      ...lab,
      calibrations: lab.calibrations.filter((row) => row.id !== failure.id),
    },
    {
      instrumentId: failure.instrumentId,
      at: failure.at,
      asFound: failure.asFound,
      asFoundU: failure.asFoundU,
      k: failure.k,
      dateSource: "Imported case",
    },
    "step",
    failure,
  );
  const preview: CasePreview = {
    caseId: "pressure-review",
    title: "Pressure review",
    source: "imported",
    digest: "d".repeat(64),
    policy: "step",
    counts: {
      instruments: 2,
      calibrations: 3,
      lots: 1,
      measurements: 1,
      evidence: 1,
    },
    instruments: lab.instruments,
    calibrations: lab.calibrations,
    measurements: lab.measurements.map(
      ({ id, instrumentId, at, value, lot }) => ({
        id,
        instrumentId,
        at,
        value,
        lot,
        unit: "kPa",
      }),
    ),
    lots: [
      {
        id: "P-LOT",
        customer: "Customer P",
        shipped: true,
        instrumentIds: ["PRESS-17"],
        specifications: [
          {
            instrumentId: "PRESS-17",
            lower: 99,
            upper,
            U: 0.1,
            k: 2,
            decisionRule,
          },
        ],
      },
    ],
    evidence: [
      {
        id: "P-EVENT",
        instrumentId: "PRESS-REF",
        at: "2026-03-10T00:00:00Z",
        kind: "maintenance",
        reference: "MAINT-17",
        summary: "Pressure seal replaced",
      },
    ],
    lookBacks: [
      {
        calibrationId: failure.id,
        counts: report.counts,
        customers: report.customers,
        lots: report.lots,
        held: report.held,
      },
    ],
  };
  const saved: CaseView = {
    ...preview,
    revision: "a".repeat(64),
    lab,
    report,
    calibrationId: failure.id,
  };
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const client: Client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      calls.push({ name, payload });
      switch (name) {
        case "labSnapshot":
          return {
            revision: "a".repeat(64),
            settings: {
              projectId: "10000",
              issueTypeId: "10001",
              linkTypeId: "10002",
              policy: "step",
              writeBack: "none",
              recordsMode: "jira",
            },
            records: [],
            lab: { instruments: [], calibrations: [], measurements: [] },
            failures: [],
            lookBacks: [],
          } as T;
        case "listCases":
          return {
            cases: [{
              caseId: preview.caseId,
              title: preview.title,
              source: "imported",
            }],
          } as T;
        case "previewCase":
          return preview as T;
        case "importCase":
        case "openCase":
        case "previewCaseAmendment":
        case "amendCaseMeasurements":
          return saved as T;
        default:
          throw new Error(
            "Finish creating the sample lab before running a look-back.",
          );
      }
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  return { client, calls, preview, saved };
}

async function open(view: ReturnType<typeof render>) {
  fireEvent.click(view.getByRole("button", { name: "Import case" }));
  await view.findByRole("button", { name: "Open Pressure review" });
}

test("import case opener is visible before the Import case form is expanded", () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  const toggle = view.getByRole("button", { name: "Import case" });
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  const opener = view.getByText(
    /Import a version 1 laboratory case JSON file containing your own records/,
  );
  assert.equal(opener.className, "opener");
  assert.equal(opener.closest("[hidden]") === null, true);
  assert.equal(
    view.getByRole("heading", { name: "Import case", level: 2 })
      .compareDocumentPosition(opener) & 4,
    4,
  );
  assert.equal(
    view.getByLabelText("Case JSON").closest("[hidden]") !== null,
    true,
  );
});

test("case import is available in Lab before the sample is created", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  const empty = await view.findByRole("heading", {
    name: "No sample lab is set up",
  });
  assert(
    view.getByText("No sample lab is set up. Follow the setup steps below."),
  );
  assert.equal(
    view.container.textContent!.split(EMPTY_LAB_COPY).length - 1,
    1,
  );
  assert.ok(view.queryByText(/Use Record edit/) === null);
  assert.ok(view.queryByText(/configuration/) === null);
  const heading = view.getByRole("heading", { name: "Lab", level: 1 });
  const entry = view.getByRole("heading", { name: "Import case", level: 2 });
  assert(heading.compareDocumentPosition(empty) & 4);
  assert(empty.compareDocumentPosition(entry) & 4);
  await open(view);
  assert(view.getByLabelText("Case JSON"));
  assert.equal(app.calls.filter((call) => call.name === "listCases").length, 1);
});

test("a populated Lab keeps Import case above the notebook", async () => {
  const app = fixture();
  const failureId = app.saved.calibrationId!;
  const report = app.saved.report!;
  const view = render(
    <Lab
      data={{
        revision: app.saved.revision,
        settings: {
          projectId: "10000",
          issueTypeId: "10001",
          linkTypeId: "10002",
          policy: "step",
          writeBack: "none",
          recordsMode: "jira",
        },
        records: [],
        lab: app.saved.lab,
        failures: [{ id: failureId, issueId: "30000" }],
        lookBacks: [{ failureId, report }],
      }}
      busy={false}
      epoch={0}
      onDirty={() => {}}
      saveRecord={async () => {}}
      saveMeasurements={async () => {}}
      openIssue={() => {}}
      client={app.client}
    />,
  );
  fireEvent.click(view.getByRole("button", { name: "Import case" }));
  await view.findByRole("button", { name: "Open Pressure review" });
  const entry = view.getByRole("heading", { name: "Import case", level: 2 });
  const tabs = view.getByRole("tablist", { name: "Lab views" });
  const heading = view.getByRole("heading", { name: /^Look-back:/ });
  assert(entry.compareDocumentPosition(tabs) & 4);
  assert(entry.compareDocumentPosition(heading) & 4);
});

test("a refused sample snapshot leaves independent cases available in Lab", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "labSnapshot"
      ? Promise.reject(new Error("A mapped sample issue is not visible."))
      : original<T>(name, payload);
  const view = render(<App mode="lab" client={app.client} />);
  assert.match((await view.findByRole("alert")).textContent!, /sample issue/);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  assert(await view.findByRole("heading", { name: "Imported case: Pressure review" }));
  assert.equal(view.queryByRole("tab", { name: "Record edit" }) === null, true);
});

test("an empty sample notebook explains first-time setup without inviting an empty record edit", () => {
  const view = render(
    <Lab
      data={{
        revision: "a".repeat(64),
        settings: {
          projectId: "10000",
          issueTypeId: "10001",
          linkTypeId: "10002",
          policy: "step",
          writeBack: "none",
          recordsMode: "jira",
        },
        records: [],
        lab: { instruments: [], calibrations: [], measurements: [] },
        failures: [],
        lookBacks: [],
      }}
      busy={false}
      epoch={0}
      onDirty={() => {}}
      saveRecord={async () => {}}
      saveMeasurements={async () => {}}
      openIssue={() => {}}
    />,
  );
  const empty = view.getByRole("heading", { name: "No sample lab is set up" });
  assert(empty);
  const card = empty.parentElement!;
  assert.equal(card.querySelector("p")!.textContent, EMPTY_LAB_COPY);
  assert.doesNotMatch(card.textContent!, /configuration|Record edit/);
  assert.ok(view.queryByRole("button", { name: "Open Record edit" }) === null);
});

test("case preview shows ancestry, shipment and dated evidence and confirmation binds its digest", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: '{"version":1}' },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: "Preview Pressure review" });
  fireEvent.click(view.getByText(/Instruments, calibrations, lots/));
  assert(
    view.getByRole("row", {
      name: /P-ADJUST PRESS-REF PRESS-17.*Offset.*k = 2.*Pass.*Adjusted/,
    }),
  );
  assert(view.getByText(/PRESS-REF.*nominal 100 kPa/));
  assert(view.getByRole("row", { name: /P-LOT Customer P Shipped/ }));
  assert(view.getByRole("row", { name: /P-LOT PRESS-17 99 101 0.1 2 Simple/ }));
  assert(view.getByRole("row", { name: /P-M1 PRESS-17.*100 kPa P-LOT/ }));
  assert(view.getByText("Pressure seal replaced"));
  assert.equal(
    app.calls.filter((call) => call.name === "importCase").length,
    0,
  );
  fireEvent.click(view.getByRole("button", { name: "Import Pressure review" }));
  await view.findByRole("heading", { name: "Imported case: Pressure review" });
  assert.deepEqual(
    app.calls.find((call) => call.name === "importCase")!.payload,
    { json: '{"version":1}', digest: app.preview.digest },
  );
  assert(view.getByRole("heading", { name: "Look-back: PRESS-REF" }));
  assert(view.getByText(/Jira release checks use the sample workflow/));
});

test("case tables preserve recorded digits on either side of a release limit", async () => {
  const app = fixture();
  app.preview.lots[0].specifications[0].upper = 100.00000000001;
  app.preview.measurements[0].value = 100.00000000002;
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: "Preview Pressure review" });
  fireEvent.click(view.getByText(/Instruments, calibrations, lots/));
  assert(view.getByRole("cell", { name: "100.00000000001" }));
  assert(view.getByRole("cell", { name: "100.00000000002 kPa" }));
});

test("saved case arithmetic distinguishes a corrected value from a nearby acceptance limit", async () => {
  const app = fixture({ upper: 101.99999999999 });
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const arithmetic = await view.findByRole("region", { name: "P-M1" });
  assert.match(arithmetic.textContent!, /Acceptance limits: 99 to 101\.99999999999 kPa/);
  assert.match(arithmetic.textContent!, /Step change \(step\)2102.*fails/);
});

test("saved case arithmetic shows a verdict-critical correction smaller than a number's spacing", async () => {
  const app = fixture({ upper: 100, asFound: 1e-17 });
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const arithmetic = await view.findByRole("region", { name: "P-M1" });
  assert.equal(app.saved.report?.results[0].models.step.verdict, "fails");
  assert.match(arithmetic.textContent!, /Acceptance limits: 99 to 100 kPa/);
  assert.match(arithmetic.textContent!, /Corrected value 100\.00000000000000001 kPa/);
});

test("native and imported arithmetic preserve the same exact failing endpoint", () => {
  const report = fixture({ upper: 100, asFound: 1e-17 }).saved.report!;
  const row = report.results[0];
  assert.equal(row.models.step.verdict, "fails");
  assert.equal(row.models.step.arithmetic, undefined);
  const view = render(<Arithmetic row={row} model="step" />);
  for (const imported of [false, true]) {
    view.rerender(<Arithmetic row={row} model="step" imported={imported} />);
    const text = view.getByRole("region", { name: "P-M1" }).textContent!;
    assert.match(text, /Corrected value 100\.00000000000000001 kPa/);
    assert.match(text, /Acceptance limits: 99 to 100 kPa/);
  }
});

test("the customer notice preserves an engine-generated failing endpoint beyond binary64 spacing", () => {
  const report = fixture({ upper: 100, asFound: 1e-17 }).saved.report!;
  const text = draftNoticeText(report, "P-LOT", "/browse/P-FAIL", "kPa");
  assert.match(text, /corrected \[100\.00000000000000001, 100\.00000000000000001\]/);
  assert.match(text, /; fails;/);
});

test("native worked arithmetic preserves the recorded value, correction and agreed band", () => {
  const row = fixture({ value: 100.00000000001, upper: 103, asFound: 2.000000000001 }).saved.report!.results[0];
  row.decisionRule = { kind: "guarded", guardBand: 0.1000000000001 };
  const view = render(<Arithmetic row={row} model="step" />);
  const text = view.getByRole("region", { name: "P-M1" }).textContent!;
  assert.match(text, /Recorded v100\.00000000001 kPa/);
  assert.match(text, /Guarded, band 0\.1000000000001 kPa/);
  assert.equal(view.container.querySelector('td[data-label="Correction −b"]')!.textContent, "2.000000000001");
});

test("the customer notice marks a rounded engine ratio", () => {
  const lab = fixture().saved.lab;
  lab.calibrations[1].link = "relative";
  lab.calibrations[1].point = 3;
  const failure = lab.calibrations[2];
  failure.asFound = 1;
  const report = lookBack(
    { ...lab, calibrations: lab.calibrations.slice(0, 2) },
    { ...failure, dateSource: "Imported case" },
    "step",
    failure,
  );
  assert.equal(report.results[0].models.step.arithmetic, "approximate");
  const text = draftNoticeText(report, "P-LOT", "/browse/P-FAIL", "kPa");
  assert.match(text, /correction ≈\[/);
  assert.match(text, /corrected ≈\[/);
});

test("rounded corrections are marked without rounding the printed decision limits", () => {
  const row = fixture().saved.report!.results[0];
  row.lower = 0.1;
  row.upper = 1.1333333333333333;
  row.decisionRule = { kind: "guarded", guardBand: 0.2 };
  row.models.step.arithmetic = "approximate";
  row.models.step.corrected = [1.3333333333333333, 1.3333333333333333];
  const view = render(<Arithmetic row={row} model="step" imported />);
  const text = view.getByRole("region", { name: "P-M1" }).textContent!;
  assert.match(text, /Acceptance limits: 0\.3 to 0\.9333333333333333 kPa/);
  assert.match(text, /Failure limits: -0\.1 to 1\.3333333333333333 kPa/);
  assert.match(text, /Corrected value ≈1\.3333333333333333 kPa/);
  view.rerender(<Arithmetic row={row} model="step" />);
  const nativeText = view.getByRole("region", { name: "P-M1" }).textContent!;
  assert.match(nativeText, /Specification0\.1 to 1\.1333333333333333 kPa/);
  assert.match(nativeText, /Shaded: specification 0\.1 to 1\.1333333333333333/);
  assert.match(nativeText, /Acceptance limits: 0\.3 to 0\.9333333333333333 kPa/);
  assert.match(nativeText, /Corrected value ≈1\.33333333333 kPa/);
});

test("the saved case header preserves the recorded as-found value and uncertainty", async () => {
  const app = fixture({ asFound: 2.000000000001, asFoundU: 0.1000000000001 });
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("heading", { name: "Look-back: PRESS-REF" });
  assert(view.getByText(/as-found 2\.000000000001 ± 0\.1000000000001 kPa/));
});

test("shows uncertaintyAdvisory when U′ exceeds fixed guardBand and displays Rovo query key with no release-authority claim", async () => {
  for (const guardBand of [0.05, 0.5]) {
    const app = fixture({ decisionRule: { kind: "guarded", guardBand } });
    const report = app.saved.report!;
    const before = structuredClone(report);
    const [row] = report.results;
    const uPrime = row.models[report.policy].U[1];
    assert((row.upper - row.lower) / (2 * uPrime) >= 4);
    assert.equal(uPrime > guardBand, guardBand === 0.05);
    const view = render(<CaseImport client={app.client} />);
    await open(view);
    fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
    await view.findByRole("heading", { name: "Imported case: Pressure review" });
    const advisory = view.queryByRole("note", { name: "Uncertainty advisory" });
    assert.equal(advisory !== null, uPrime > guardBand);
    if (advisory) {
      assert.match(advisory.textContent!, /U′ is larger than the guard band/);
      assert.match(
        advisory.textContent!,
        /limits and any fixed guard band agreed at release/,
      );
      assert.match(advisory.textContent!, /changes no verdict/);
    }
    const key = view.getByText("case:pressure-review:P-FAIL");
    assert.equal(key.tagName, "CODE");
    assert.match(
      key.parentElement!.textContent!,
      /Rovo: ask with this case’s Jira review key\. MCP and direct tools: case:pressure-review:P-FAIL \(run_lookback, list_suspect_results, explain_verdict\)\./,
    );
    assert.match(
      key.parentElement!.textContent!,
      /read-only and carry no release authority/,
    );
    assert.doesNotMatch(
      view.container.textContent!,
      /(grants?|has|holds) release authority|approved for release/i,
    );
    assert.deepEqual(report, before);
    assert.deepEqual(
      app.calls.map(({ name }) => name),
      ["listCases", "openCase"],
    );
    cleanup();
  }
});

test("shows the uncertainty advisory for a simple-rule reading when TUR is below 4", async () => {
  for (const upper of [101, 100.3]) {
    const app = fixture({ upper });
    const report = app.saved.report!;
    const [row] = report.results;
    assert.equal(row.decisionRule.kind, "simple");
    const uPrime = row.models[report.policy].U[1];
    const tur = (row.upper - row.lower) / (2 * uPrime);
    assert.equal(tur < 4, upper < 101);
    const view = render(<CaseImport client={app.client} />);
    await open(view);
    fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
    await view.findByRole("heading", { name: "Imported case: Pressure review" });
    const advisory = view.queryByRole("note", { name: "Uncertainty advisory" });
    assert.equal(advisory !== null, tur < 4);
    if (advisory) {
      assert.match(advisory.textContent!, /TUR is below 4:1/);
    }
    cleanup();
  }
});

test("sample and imported Look-backs label their own regions when both are mounted", async () => {
  const app = fixture();
  const report = structuredClone(app.saved.report!);
  report.results[0].measurementId = "SAMPLE-READING";
  const view = render(
    <>
      <CaseImport client={app.client} />
      <LookBack
        report={report}
        lab={app.saved.lab}
        records={[]}
        heading="h2"
        lotsNote={null}
        openIssue={() => {}}
      />
    </>,
  );
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("region", { name: "P-M1" });
  assert(view.getByRole("region", { name: "SAMPLE-READING" }));
  const duplicateIds = [...view.container.querySelectorAll("[id]")]
    .map((element) => element.id)
    .filter((id, index, ids) => ids.indexOf(id) !== index);
  assert.deepEqual(duplicateIds, []);
});

test("editing the JSON invalidates confirmation and late previews cannot revive it", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  let finish!: (value: CasePreview) => void;
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "previewCase"
      ? new Promise<T>((resolve) => {
          finish = (value) => resolve(value as T);
        })
      : original<T>(name, payload);
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "old" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "new" },
  });
  await act(async () => finish(app.preview));
  assert(
    view.queryByRole("button", { name: "Import Pressure review" }) === null,
  );
  assert.equal(
    (view.getByLabelText("Case JSON") as HTMLTextAreaElement).value,
    "new",
  );
});

test("precise server field errors preserve the JSON and provide no confirmation", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "previewCase"
      ? Promise.reject(
          new Error("calibrations[2].standardId: Unknown instrument LOST"),
        )
      : original<T>(name, payload);
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "bad source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /calibrations\[2\]\.standardId: Unknown instrument LOST/,
  );
  assert.equal(
    (view.getByLabelText("Case JSON") as HTMLTextAreaElement).value,
    "bad source",
  );
  assert(
    view.queryByRole("button", { name: "Import Pressure review" }) === null,
  );
});

test("saved imported cases use a read-only CSV preview before a revision-bound amendment", async () => {
  const app = fixture();
  const reviewedDigest = "e".repeat(64);
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const result = await request<T>(name, payload);
    return name === "previewCaseAmendment"
      ? { ...app.saved, digest: reviewedDigest } as T
      : result;
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("heading", { name: "Imported case: Pressure review" });
  fireEvent.change(view.getByLabelText("Case measurement CSV"), {
    target: {
      value:
        "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,100.2,P-LOT",
    },
  });
  fireEvent.click(
    view.getByRole("button", { name: "Preview measurement amendment" }),
  );
  await view.findByRole("heading", { name: "Measurement amendment preview" });
  assert.equal(
    app.calls.filter((call) => call.name === "amendCaseMeasurements").length,
    0,
  );
  fireEvent.click(
    view.getByRole("button", { name: "Save 1 case measurement" }),
  );
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "amendCaseMeasurements").length,
      1,
    ),
  );
  const payload = app.calls.find(
    (call) => call.name === "amendCaseMeasurements",
  )!.payload!;
  assert.equal(payload.revision, app.saved.revision);
  assert.equal(payload.digest, reviewedDigest);
  assert.deepEqual(payload.rows, [
    {
      id: "P-M1",
      instrumentId: "PRESS-17",
      at: "2026-06-01T00:00:00Z",
      value: 100.2,
      lot: "P-LOT",
    },
  ]);
  assert(
    view.queryByRole("button", { name: "Save 1 case measurement" }) === null,
  );
});

test("discarding a case CSV clears the measurement amendment preview status", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  fireEvent.change(await view.findByLabelText("Case measurement CSV"), {
    target: {
      value:
        "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,100.2,P-LOT",
    },
  });
  fireEvent.click(
    view.getByRole("button", { name: "Preview measurement amendment" }),
  );
  await view.findByRole("heading", { name: "Measurement amendment preview" });
  await view.findByText("Measurement amendment preview ready.");
  fireEvent.click(view.getByRole("button", { name: "Discard case CSV" }));
  assert.ok(
    view.queryByRole("heading", { name: "Measurement amendment preview" }) ===
      null,
    "the amendment preview is cleared with the CSV",
  );
  assert.ok(
    view.queryByRole("status") === null,
    "the preview status is cleared with the CSV",
  );
});

test("invalid imported-case CSV never previews or writes a partial batch", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByLabelText("Case measurement CSV");
  fireEvent.change(view.getByLabelText("Case measurement CSV"), {
    target: {
      value:
        "id,instrumentId,at,value,lot\nP-M1,UNKNOWN,2026-06-01T00:00:00Z,100.2,P-LOT",
    },
  });
  fireEvent.click(
    view.getByRole("button", { name: "Preview measurement amendment" }),
  );
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /Row 2: Unknown instrumentId/,
  );
  assert.equal(
    app.calls.filter(
      (call) =>
        call.name === "previewCaseAmendment" ||
        call.name === "amendCaseMeasurements",
    ).length,
    0,
  );
});

test("oversize files are rejected before reading and failed file reads can retry", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  const large = {
    size: 262145,
    arrayBuffer: async () => {
      throw new Error("must not read");
    },
  };
  fireEvent.change(view.getByLabelText("Case file"), {
    target: { files: [large] },
  });
  assert.match((await view.findByRole("alert")).textContent!, /256 KiB/);
  fireEvent.change(view.getByLabelText("Case file"), {
    target: {
      files: [
        {
          size: 1,
          arrayBuffer: async () => {
            throw new Error("disk");
          },
        },
      ],
    },
  });
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /Case file could not be read/,
  );
  fireEvent.change(view.getByLabelText("Case file"), {
    target: { files: [new File(["replacement"], "replacement.json")] },
  });
  await waitFor(() =>
    assert.equal(
      (view.getByLabelText("Case JSON") as HTMLTextAreaElement).value,
      "replacement",
    ),
  );
});

test("case file decoding rejects malformed UTF-8 in a customer identifier", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  const previous = '{"customer":"Harbor Components"}';
  fireEvent.change(view.getByLabelText("Case file"), {
    target: { files: [new File([previous], "original-case.json")] },
  });
  const json = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
  await waitFor(() => assert.equal(json.value, previous));
  const file = new File(
    ['{"customer":"', Uint8Array.of(0xff), 'arbor Components"}'],
    "invalid-case.json",
  );
  assert.match(await file.text(), /\uFFFDarbor Components/);
  fireEvent.change(view.getByLabelText("Case file"), {
    target: { files: [file] },
  });
  assert.match((await view.findByRole("alert")).textContent!, /valid UTF-8/);
  assert.equal(json.value, "");
  assert.equal((view.getByRole("button", { name: "Preview case" }) as HTMLButtonElement).disabled, true);
  assert.equal(app.calls.some((call) => call.name === "previewCase"), false);
});

test("imported evidence is displayed as text", async () => {
  const app = fixture();
  app.preview.evidence[0].summary = '<img src=x onerror="alert(1)">';
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  assert(await view.findByText('<img src=x onerror="alert(1)">'));
  assert(view.container.querySelector("img") === null);
});

test("an obsolete case list response cannot remove a just imported case", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  let finish!: (value: CasePage) => void;
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "listCases"
      ? new Promise<T>((resolve) => {
          finish = (value) => resolve(value as T);
        })
      : original<T>(name, payload);
  const view = render(<CaseImport client={app.client} />);
  fireEvent.click(view.getByRole("button", { name: "Import case" }));
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Import Pressure review" }),
  );
  await view.findByRole("heading", { name: "Imported case: Pressure review" });
  await act(async () => finish({ cases: [] }));
  assert(view.getByRole("button", { name: "Open Pressure review" }));
});

test("case preview accounts for every verdict and flagged unshipped lots", async () => {
  const app = fixture();
  app.preview.lookBacks[0].counts["not made worse"] = 2;
  app.preview.lookBacks[0].counts["not accepted at release"] = 3;
  app.preview.lookBacks[0].held = ["UNSHIPPED-P"];
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  assert(await view.findByRole("columnheader", { name: "Not made worse" }));
  assert(view.getByRole("columnheader", { name: "Not accepted at release" }));
  assert(view.getByRole("cell", { name: "UNSHIPPED-P" }));
});

test("a dry run without a failure explains the result without an empty consequence table", async () => {
  const app = fixture();
  app.preview.lookBacks = [];
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  assert(await view.findByText("No failed calibration recorded in this case."));
  assert(
    view.queryByRole("columnheader", { name: "Failed calibration" }) === null,
  );
});

test("a saved case with no failed calibration confirms the import without promising a look-back", async () => {
  const app = fixture();
  app.preview.lookBacks = [];
  app.saved.lookBacks = [];
  delete app.saved.report;
  delete app.saved.calibrationId;
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Import Pressure review" }),
  );
  await view.findByRole("heading", { name: "Imported case: Pressure review" });
  assert.equal(view.getByRole("status").textContent, "Case imported.");
  assert(view.getByText("No failed calibration recorded in this case."));
});

test("a case CSV draft prevents a new case import from discarding it", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  fireEvent.change(await view.findByLabelText("Case measurement CSV"), {
    target: { value: "measurement draft" },
  });
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  assert(
    (
      (await view.findByRole("button", {
        name: "Import Pressure review",
      })) as HTMLButtonElement
    ).disabled,
  );
  assert.equal(
    (view.getByLabelText("Case measurement CSV") as HTMLTextAreaElement).value,
    "measurement draft",
  );
});

test("a failed case list refresh leaves the CSV draft available to save or discard", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  fireEvent.change(await view.findByLabelText("Case measurement CSV"), {
    target: { value: "draft" },
  });
  const original = app.client.request.bind(app.client);
  let first = true;
  app.client.request = <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "listCases" && first) {
      first = false;
      return Promise.reject(new Error("List unavailable"));
    }
    return original<T>(name, payload);
  };
  const reload = view.getByRole("button", { name: "Reload cases" });
  fireEvent.click(reload);
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /List unavailable/,
  );
  assert.equal(
    (view.getByLabelText("Case measurement CSV") as HTMLTextAreaElement).value,
    "draft",
  );
  fireEvent.click(reload);
  await waitFor(() => assert(!view.queryByRole("alert")));
  fireEvent.click(view.getByRole("button", { name: "Discard case CSV" }));
  assert.equal(
    (
      view.getByRole("button", {
        name: "Open Pressure review",
      }) as HTMLButtonElement
    ).disabled,
    false,
  );
});

for (const refresh of ["Reload cases", "Refresh"]) {
  test(`${refresh} reloads the selected calibration and clears outdated previews while retaining the drafts`, async () => {
    const app = fixture();
    app.preview.existingCase = "same-source";
    const view = render(<App mode="lab" client={app.client} />);
    await view.findByRole("heading", { name: "No sample lab is set up" });
    await open(view);
    fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
    const json = await view.findByLabelText("Case JSON") as HTMLTextAreaElement;
    const csv = await view.findByLabelText("Case measurement CSV") as HTMLTextAreaElement;
    fireEvent.change(json, { target: { value: "source" } });
    fireEvent.click(view.getByRole("button", { name: "Preview case" }));
    await view.findByRole("heading", { name: "Preview Pressure review" });
    const draft = "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,99.2,P-LOT";
    fireEvent.change(csv, { target: { value: draft } });
    fireEvent.click(view.getByRole("button", { name: "Preview measurement amendment" }));
    await view.findByRole("heading", { name: "Measurement amendment preview" });

    const changed = fixture({ value: 100.7 }).saved;
    changed.revision = "new-revision";
    const original = app.client.request.bind(app.client);
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "openCase") {
        assert.deepEqual(payload, { caseId: "pressure-review", calibrationId: "P-FAIL" });
        return changed as T;
      }
      return original<T>(name, payload);
    };
    fireEvent.click(view.getByRole("button", { name: refresh }));
    await waitFor(() => assert.match(view.getByRole("region", { name: "P-M1" }).textContent!, /Recorded v100\.7 kPa/));
    assert.equal(json.value, "source");
    assert.equal(csv.value, draft);
    assert.equal(view.queryByRole("heading", { name: "Preview Pressure review" }) === null, true);
    assert.equal(view.queryByRole("heading", { name: "Measurement amendment preview" }) === null, true);
  });
}

test("a failed reload marks last-loaded case evidence and prevents preview until a successful retry", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const csv = await view.findByLabelText("Case measurement CSV") as HTMLTextAreaElement;
  const draft = "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,99.2,P-LOT";
  fireEvent.change(csv, { target: { value: draft } });
  const original = app.client.request.bind(app.client);
  let refuse = true;
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    refuse && name === "openCase"
      ? Promise.reject(new Error("Case unavailable"))
      : original<T>(name, payload);
  const reload = view.getByRole("button", { name: "Reload cases" });
  fireEvent.click(reload);
  assert.match((await view.findByRole("alert")).textContent!, /last loaded evidence.*Case unavailable/i);
  assert.equal(csv.value, draft);
  const preview = view.getByRole("button", { name: "Preview measurement amendment" }) as HTMLButtonElement;
  assert.equal(preview.disabled, true);
  refuse = false;
  fireEvent.click(reload);
  await waitFor(() => assert.equal(preview.disabled, false));
  assert.equal(view.queryByRole("alert") === null, true);
});

test("a refused amendment can reload the current revision without losing its CSV draft", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "amendCaseMeasurements"
      ? Promise.reject(
          new Error("The case changed. Open the saved case again."),
        )
      : original<T>(name, payload);
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const csv =
    "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,100.2,P-LOT";
  fireEvent.change(await view.findByLabelText("Case measurement CSV"), {
    target: { value: csv },
  });
  const preview = view.getByRole("button", {
    name: "Preview measurement amendment",
  });
  fireEvent.click(preview);
  fireEvent.click(
    await view.findByRole("button", { name: "Save 1 case measurement" }),
  );
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /The case changed/,
  );
  assert(
    view.queryByRole("button", { name: "Save 1 case measurement" }) === null,
  );
  const beforeReload = app.client.request.bind(app.client);
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "openCase"
      ? Promise.resolve({ ...app.saved, revision: "new-revision" } as T)
      : beforeReload<T>(name, payload);
  fireEvent.click(view.getByRole("button", { name: "Reload current case" }));
  await waitFor(() =>
    assert.equal((preview as HTMLButtonElement).disabled, false),
  );
  assert.equal(
    (view.getByLabelText("Case measurement CSV") as HTMLTextAreaElement).value,
    csv,
  );
  fireEvent.click(preview);
  await view.findByRole("button", { name: "Save 1 case measurement" });
  assert.equal(
    app.calls.filter((call) => call.name === "previewCaseAmendment").at(-1)
      ?.payload?.revision,
    "new-revision",
  );
});

for (const existingCase of ["same-source", "different-source"] as const) {
  test(`preview of an existing ${existingCase} case offers the correct recovery without promising creation`, async () => {
    const app = fixture();
    app.preview.existingCase = existingCase;
    const view = render(<CaseImport client={app.client} />);
    await open(view);
    fireEvent.change(view.getByLabelText("Case JSON"), {
      target: { value: "source" },
    });
    fireEvent.click(view.getByRole("button", { name: "Preview case" }));
    await view.findByRole("heading", { name: "Preview Pressure review" });
    assert(
      view.queryByRole("button", { name: "Import Pressure review" }) === null,
    );
    assert(view.queryByText(/will be created/) === null);
    if (existingCase === "same-source")
      assert(view.getByRole("button", { name: "Open saved Pressure review" }));
    else assert(view.getByText(/Give the file a new case ID/));
  });
}

test("an acknowledged retry names the existing case accurately", async () => {
  const app = fixture();
  app.saved.existingCase = "same-source";
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), {
    target: { value: "source" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Import Pressure review" }),
  );
  assert(
    await view.findByText(
      "Existing case loaded. The saved Look-back is shown below.",
    ),
  );
});

test("measurement preview explicitly compares saved and proposed consequences", async () => {
  const app = fixture();
  app.saved.lots[0].id = "SEAL-2605-A";
  app.saved.lots[0].customer = "Harbor Components";
  const measured = {
    reading: 100, unit: "kPa", lot: "SEAL-2605-A", at: "2026-06-01T00:00:00Z",
    instrumentId: "PRESS-17", paths: [["P-REF", "PRESS-17"]], customer: "Harbor Components",
    shipped: true, bias: "-2", corrected: "102", uncertainty: "0.1",
    coverage: "101.9 to 102.1", limits: "97 to 101", rule: "Simple",
    verdict: "fails", overall: "now fails",
  };
  const original = app.client.request.bind(app.client);
  app.client.request = <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name !== "previewCaseAmendment") return original<T>(name, payload);
    const proposed = structuredClone(app.saved);
    proposed.lookBacks[0].counts["still conforms"] = 1;
    proposed.lookBacks[0].customers[0].lots = ["P-LOT-2"];
    proposed.comparison = {
      calibrationId: "P-FAIL",
      savedFailures: ["PRS-READ-001", "PRS-READ-003"],
      proposedFailures: ["PRS-READ-002", "PRS-READ-003"],
      savedCustomers: [{ customer: "Harbor Components", lots: ["SEAL-2605-A"] }],
      proposedCustomers: [{ customer: "Harbor Components", lots: ["SEAL-2605-A"] }],
      measurements: [
        { id: "PRS-READ-001", saved: measured, proposed: { ...measured, reading: 98, corrected: "100", coverage: "99.9 to 100.1", verdict: "conforms", overall: "still conforms" } },
        { id: "PRS-READ-002", saved: { ...measured, reading: 98, corrected: "100", coverage: "99.9 to 100.1", verdict: "conforms", overall: "still conforms" }, proposed: measured },
      ],
    };
    return Promise.resolve(proposed as T);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  fireEvent.change(await view.findByLabelText("Case measurement CSV"), {
    target: {
      value:
        "id,instrumentId,at,value,lot\nPRS-READ-001,PRESS-17,2026-06-01T00:00:00Z,98,SEAL-2605-A\nPRS-READ-002,PRESS-17,2026-06-01T00:00:00Z,100,SEAL-2605-A",
    },
  });
  fireEvent.click(
    view.getByRole("button", { name: "Preview measurement amendment" }),
  );
  await view.findByRole("heading", { name: "Measurement amendment preview" });
  const table = view.getByRole("table", {
    name: /Saved evidence against proposed measurement amendment/,
  });
  assert.match(table.textContent!, /Saved 0Proposed 1/);
  assert.match(
    table.textContent!,
    /Saved Customer P \(P-LOT\)Proposed Customer P \(P-LOT-2\)/,
  );
  const outcomes = view.getByRole("table", { name: /saved and proposed outcomes/i });
  assert.equal(outcomes.querySelector('tbody tr:first-child td[data-label="Saved"]')?.textContent, "PRS-READ-001, PRS-READ-003");
  assert.equal(outcomes.querySelector('tbody tr:first-child td[data-label="Proposed"]')?.textContent, "PRS-READ-002, PRS-READ-003");
  assert.equal(outcomes.querySelector('tbody tr:last-child td[data-label="Saved"]')?.textContent, "Harbor Components (SEAL-2605-A)");
  assert.equal(outcomes.querySelector('tbody tr:last-child td[data-label="Proposed"]')?.textContent, "Harbor Components (SEAL-2605-A)");
  for (const [id, saved, proposed] of [["PRS-READ-001", "102 kPa", "100 kPa"], ["PRS-READ-002", "100 kPa", "102 kPa"]]) {
    fireEvent.click(view.getByText(id, { selector: "summary" }));
    const arithmetic = view.getByRole("table", { name: `${id} arithmetic` });
    const correction = [...arithmetic.querySelectorAll("tr")].find((row) => row.querySelector("th")?.textContent === "Corrected v − b")!;
    assert.equal(correction.querySelector('td[data-label="Saved"]')?.textContent, saved);
    assert.equal(correction.querySelector('td[data-label="Proposed"]')?.textContent, proposed);
  }
});

test("Jira review acknowledgement binds the shown revision, displays the key and opens the stored issue", async () => {
  const app = fixture();
  const messages: { name: string; payload?: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const request = app.client.request.bind(app.client);
  app.client.openIssue = async (issue) => { opened.push(issue); };
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    messages.push({ name, payload });
    if (name === "createCaseReview") return {
      ...app.saved,
      reviews: [{ revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: app.saved.report?.hash, state: "current", hasIssue: true, jiraStalePending: false }],
    } as T;
    if (name === "openCaseReview") return "LAB-321" as T;
    return request<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const create = await view.findByRole("button", { name: "Create Jira review" });
  assert.ok(view.queryByText("LAB-321") === null);
  assert.equal((create as HTMLButtonElement).disabled, true);
  fireEvent.click(view.getByRole("checkbox", { name: /acknowledge this saved evidence/i }));
  fireEvent.click(create);
  assert.deepEqual(messages.find(({ name }) => name === "createCaseReview")?.payload, {
    caseId: app.saved.caseId,
    calibrationId: app.saved.calibrationId,
    revision: app.saved.revision,
    reportHash: app.saved.report?.hash,
    acknowledged: true,
  });
  const openReview = await view.findByRole("button", { name: /open current jira review/i });
  const key = await view.findByText("LAB-321");
  assert.match(key.parentElement!.textContent!, /^Jira review key: LAB-321$/);
  assert.ok(key.parentElement!.parentElement === openReview.parentElement);
  assert.deepEqual(opened, []);
  fireEvent.click(openReview);
  await waitFor(() => assert.deepEqual(opened, ["LAB-321"]));
});

test("an empty Jira review check refreshes the pending entry and offers an explicit resend", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [{
    revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
    state: "pending", hasIssue: false, jiraStalePending: false,
  }];
  const original = app.client.request.bind(app.client);
  const sent: Array<Record<string, unknown> | undefined> = [];
  let checked = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "checkCaseReview") {
      checked = true;
      throw new Error("Jira has yet to confirm this review. Check again if the work item appears, or resend it to create a new work item.");
    }
    if (name === "openCase" && checked) return {
      ...app.saved,
      reviews: [{ ...app.saved.reviews![0], canResend: true }],
    } as T;
    if (name === "resendCaseReview") {
      sent.push(payload);
      return {
        ...app.saved,
        reviews: [
          { revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
            state: "pending", hasIssue: false, retained: true, jiraStalePending: false },
          { revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
            state: "current", hasIssue: true, jiraStalePending: false },
        ],
      } as T;
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  fireEvent.click(await view.findByRole("button", { name: "Check Jira review" }));
  const resend = await view.findByRole("button", { name: "Resend Jira review" });
  assert.match((await view.findByRole("alert")).textContent!, /yet to confirm/i);
  fireEvent.click(resend);
  await waitFor(() => assert.equal(sent.length, 1));
  assert.deepEqual(sent[0], {
    caseId: app.saved.caseId, revision: app.saved.revision,
    calibrationId: "P-FAIL", reportHash: hash,
  });
  await view.findByRole("button", { name: /Open current Jira review/i });
  assert.match(view.getByText(/Awaiting Jira confirmation \(earlier review attempt\)/).textContent!, /earlier review attempt/i);
  assert.match(view.getByRole("status").textContent!, /Jira review resent/i);
});

test("an earlier review attempt alone keeps Create Jira review available after reload", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [{
    revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
    state: "pending", hasIssue: false, retained: true, jiraStalePending: false,
  }];
  const original = app.client.request.bind(app.client);
  const created: Array<Record<string, unknown> | undefined> = [];
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "createCaseReview") {
      created.push(payload);
      return {
        ...app.saved,
        reviews: [
          { revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
            state: "current", hasIssue: true, jiraStalePending: false },
          ...app.saved.reviews!,
        ],
      } as T;
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const create = await view.findByRole("button", { name: "Create Jira review" });
  fireEvent.click(view.getByRole("checkbox", { name: /acknowledge this saved evidence/i }));
  fireEvent.click(create);
  await waitFor(() => assert.equal(created.length, 1));
  assert.deepEqual(created[0], {
    caseId: app.saved.caseId, revision: app.saved.revision,
    calibrationId: "P-FAIL", reportHash: hash, acknowledged: true,
  });
  await view.findByRole("button", { name: /Open current Jira review/i });
  assert.match(view.getByText(/Awaiting Jira confirmation \(earlier review attempt\)/).textContent!, /earlier review attempt/i);
});

test("Check searches an earlier review attempt and shows a late original with Open and duplicate guidance", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  const opened: string[] = [];
  app.client.openIssue = async (issue) => { opened.push(issue); };
  app.saved.reviews = [
    { revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "current", hasIssue: true, jiraStalePending: false },
    { revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: false, retained: true, jiraStalePending: false },
  ];
  const original = app.client.request.bind(app.client);
  let checkPayload: Record<string, unknown> | undefined;
  let checked = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    if (name === "checkCaseReview") {
      checked = true;
      checkPayload = payload;
      return {
        ...app.saved,
        reviews: [
          app.saved.reviews![0],
          { ...app.saved.reviews![1], hasIssue: true },
        ],
      } as T;
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const checkRetained = await view.findByRole("button", { name: "Check retained Jira review" });
  fireEvent.click(checkRetained);
  await waitFor(() => assert.equal(checked, true));
  assert.deepEqual(checkPayload, {
    caseId: app.saved.caseId, revision: app.saved.revision,
    calibrationId: "P-FAIL", reportHash: hash,
  });
  await view.findByText(/Delete this duplicate in Jira/);
  await view.findByText("LAB-321");
  const openRetained = await view.findByRole("button", { name: "Open Jira review" });
  fireEvent.click(openRetained);
  await waitFor(() => assert.deepEqual(opened, ["LAB-321"]));
});

test("an interrupted Jira create reconciles a pending claim and exposes its check", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  let interrupted = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "createCaseReview") {
      interrupted = true;
      throw new Error("Jira create acknowledgement interrupted");
    }
    if (name === "openCase" && interrupted) return {
      ...app.saved,
      reviews: [{ revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: app.saved.report!.hash,
        state: "pending", hasIssue: false, jiraStalePending: false }],
    } as T;
    if (name === "openCaseReview") return "LAB-321" as T;
    if (name === "checkCaseReview") return {
      ...app.saved,
      reviews: [{ revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: app.saved.report!.hash,
        state: payload?.confirmIssueKey === "LAB-321" ? "current" : "pending",
        hasIssue: true, canConfirm: payload?.confirmIssueKey ? undefined : true,
        jiraStalePending: false }],
    } as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Create Jira review" });
  fireEvent.click(view.getByRole("checkbox", { name: /acknowledge this saved evidence/i }));
  fireEvent.click(view.getByRole("button", { name: "Create Jira review" }));
  assert.match((await view.findByRole("alert")).textContent!, /Jira create acknowledgement interrupted/);
  const check = await view.findByRole("button", { name: "Check Jira review" });
  assert.ok(view.queryByRole("button", { name: "Create Jira review" }) === null);
  assert.ok(view.queryByText(/^Jira review key:/) === null);
  fireEvent.click(check);
  const confirm = await view.findByRole("button", { name: "Confirm LAB-321 for closure" });
  assert.ok(view.queryByRole("button", { name: "Open current Jira review" }) === null);
  assert.match(view.getByRole("button", { name: "Open Jira review" }).textContent!, /Open Jira review/i);
  fireEvent.click(confirm);
  await view.findByRole("button", { name: "Open current Jira review" });
});

test("an interrupted Jira create requires reload when reconciliation fails", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  let interrupted = false;
  let reloadWorks = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "createCaseReview") {
      interrupted = true;
      throw new Error("Jira create acknowledgement interrupted");
    }
    if (name === "openCase" && interrupted && !reloadWorks) throw new Error("Case unavailable");
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Create Jira review" });
  fireEvent.click(view.getByRole("checkbox", { name: /acknowledge this saved evidence/i }));
  fireEvent.click(view.getByRole("button", { name: "Create Jira review" }));
  await view.findByText(/Reload this case.*last loaded evidence/);
  assert(view.getByText("Jira create acknowledgement interrupted"));
  const acknowledgement = view.getByRole("checkbox", { name: /acknowledge this saved evidence/i }) as HTMLInputElement;
  assert.equal(acknowledgement.disabled, true);
  assert.equal((view.getByRole("button", { name: "Create Jira review" }) as HTMLButtonElement).disabled, true);
  reloadWorks = true;
  fireEvent.click(view.getByRole("button", { name: "Reload cases" }));
  await waitFor(() => assert.equal(acknowledgement.disabled, false));
});

for (const pending of [true, false]) {
  test(`stale Jira reviews expose an authorized ${pending ? "retry" : "recheck"}`, async () => {
    const app = fixture();
    app.saved.reviews = [{ revision: "earlier", calibrationId: "P-FAIL", reportHash: app.saved.report!.hash,
      state: "stale", hasIssue: true, jiraStalePending: pending }];
    const original = app.client.request.bind(app.client);
    let synced = false;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "syncStaleCaseReview") {
        assert.deepEqual(payload, { caseId: app.saved.caseId, revision: app.saved.revision,
          reviewRevision: "earlier", calibrationId: "P-FAIL", reportHash: app.saved.report!.hash });
        synced = true;
        return { ...app.saved, reviews: [{ ...app.saved.reviews![0], jiraStalePending: false }] } as T;
      }
      return original<T>(name, payload);
    };
    const view = render(<CaseImport client={app.client} />);
    await open(view);
    fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
    fireEvent.click(await view.findByRole("button", { name: pending ? "Retry stale label" : "Check stale label" }));
    await waitFor(() => assert.equal(synced, true));
    await view.findByRole("button", { name: "Check stale label" });
  });
}

test("review creation on a newer revision dismisses its obsolete comparison and announces stale evidence", async () => {
  const app = fixture();
  app.preview.existingCase = "same-source";
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "createCaseReview") return {
      ...app.saved, revision: "new-revision",
      reviews: [{ revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: app.saved.report!.hash,
        state: "stale", hasIssue: true, jiraStalePending: false }],
    } as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const json = await view.findByLabelText("Case JSON") as HTMLTextAreaElement;
  fireEvent.change(json, { target: { value: "source" } });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: "Preview Pressure review" });
  fireEvent.click(view.getByRole("checkbox", { name: /acknowledge this saved evidence/i }));
  fireEvent.click(view.getByRole("button", { name: "Create Jira review" }));
  await view.findByRole("button", { name: "Open stale Jira review" });
  assert.match(view.getByRole("status").textContent!, /Jira review confirmed.*stale.*case changed/i);
  assert.ok(view.queryByRole("heading", { name: "Preview Pressure review" }) === null);
  assert.equal(json.value, "source");
});

test("syncing another calibration's stale review preserves the selected calculation and CSV draft", async () => {
  const app = fixture();
  app.saved.lookBacks.push({ ...app.saved.lookBacks[0], calibrationId: "OTHER-FAIL" });
  app.saved.reviews = [{ revision: "earlier", calibrationId: "OTHER-FAIL", reportHash: "b".repeat(64),
    state: "stale", hasIssue: true, jiraStalePending: true }];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "syncStaleCaseReview") return {
      ...app.saved, calibrationId: "OTHER-FAIL",
      reviews: [{ ...app.saved.reviews![0], jiraStalePending: false }],
    } as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const csv = await view.findByLabelText("Case measurement CSV") as HTMLTextAreaElement;
  const draft = "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,100.2,P-LOT";
  fireEvent.change(csv, { target: { value: draft } });
  fireEvent.click(view.getByRole("button", { name: "Preview measurement amendment" }));
  await view.findByRole("heading", { name: "Measurement amendment preview" });
  fireEvent.click(view.getByRole("button", { name: "Retry stale label" }));
  await waitFor(() => assert.equal((view.getByLabelText("Case failed calibration") as HTMLSelectElement).value, "P-FAIL"));
  await waitFor(() => assert.ok(view.queryByRole("heading", { name: "Measurement amendment preview" }) === null));
  assert.equal(csv.value, draft);
});

test("an edited shipment preview shows retained failures and unchanged arithmetic", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const measured = {
    reading: 100, unit: "kPa", lot: "P-LOT", at: "2026-06-01T00:00:00Z",
    instrumentId: "PRESS-17", paths: [["P-REF", "PRESS-17"]],
    customer: "Customer P", shipped: true, bias: "-2", corrected: "102", uncertainty: "0.1",
    coverage: "101.9 to 102.1", limits: "97 to 101", rule: "Simple",
    verdict: "fail", overall: "now fails",
  };
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "previewCase") return {
      ...app.preview, existingCase: "different-source",
      comparison: {
        calibrationId: "P-FAIL", savedFailures: ["P-M1"], proposedFailures: ["P-M1"],
        savedCustomers: [{ customer: "Customer P", lots: ["P-LOT"] }], proposedCustomers: [],
        measurements: [{ id: "P-M1", saved: measured, proposed: { ...measured, shipped: false } }],
      },
    } as T;
    return request<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), { target: { value: "{}" } });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  const comparison = await view.findByRole("table", { name: /saved and proposed outcomes/i });
  assert.match(comparison.textContent!, /P-M1.*P-M1/);
  assert.match(comparison.textContent!, /Customer P.*None/);
  fireEvent.click(view.getByText("P-M1", { selector: "summary" }));
  const arithmetic = view.getByRole("table", { name: /P-M1 arithmetic/i });
  assert.match(arithmetic.textContent!, /ShippedUnshipped/);
  assert.match(arithmetic.textContent!, /102 kPa102 kPa/);
});

test("a customer-only change names both assignments in the comparison", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  const measured = {
    reading: 100, unit: "kPa", lot: "SEAL-2606-B", at: "2026-06-01T00:00:00Z",
    instrumentId: "PRESS-17", paths: [["P-REF", "PRESS-17"]], customer: "Harbor Components",
    shipped: false, bias: "-2", corrected: "102", uncertainty: "0.1",
    coverage: "101.9 to 102.1", limits: "97 to 101", rule: "Simple",
    verdict: "fails", overall: "now fails",
  };
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "previewCase") return {
      ...app.preview, existingCase: "different-source",
      comparison: {
        calibrationId: "P-FAIL", savedFailures: ["PRS-READ-003"], proposedFailures: ["PRS-READ-003"],
        savedCustomers: [], proposedCustomers: [],
        measurements: [{ id: "PRS-READ-003", saved: measured, proposed: { ...measured, customer: "West Dock" } }],
      },
    } as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.change(view.getByLabelText("Case JSON"), { target: { value: "{}" } });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  fireEvent.click(await view.findByText("PRS-READ-003", { selector: "summary" }));
  const arithmetic = view.getByRole("table", { name: "PRS-READ-003 arithmetic" });
  const customer = [...arithmetic.querySelectorAll("tr")].find((row) => row.querySelector("th")?.textContent === "Customer");
  assert.equal(customer?.querySelector('td[data-label="Saved"]')?.textContent, "Harbor Components");
  assert.equal(customer?.querySelector('td[data-label="Proposed"]')?.textContent, "West Dock");
});

test("saving an amendment dismisses the original JSON preview for the updated case", async () => {
  const app = fixture();
  app.preview.existingCase = "same-source";
  const updated = fixture({ value: 101 }).saved;
  updated.revision = "new-revision";
  const original = app.client.request.bind(app.client);
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "amendCaseMeasurements"
      ? Promise.resolve(updated as T)
      : original<T>(name, payload);
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const json = await view.findByLabelText("Case JSON") as HTMLTextAreaElement;
  fireEvent.change(json, { target: { value: "source" } });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: "Preview Pressure review" });
  fireEvent.change(view.getByLabelText("Case measurement CSV"), {
    target: { value: "id,instrumentId,at,value,lot\nP-M1,PRESS-17,2026-06-01T00:00:00Z,101,P-LOT" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview measurement amendment" }));
  fireEvent.click(await view.findByRole("button", { name: "Save 1 case measurement" }));
  await view.findByText(/Case measurements saved/);
  assert.match(view.getByRole("region", { name: "P-M1" }).textContent!, /Recorded v101 kPa/);
  assert.equal(view.queryByRole("heading", { name: "Preview Pressure review" }) === null, true);
  assert.equal(json.value, "source");
});

test("loading another case page retains previous cases and passes the exact cursor", async () => {
  const app = fixture();
  const cursor = { caseId: app.preview.caseId, caseKey: "a".repeat(64) };
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name !== "listCases") return original<T>(name, payload);
    if (payload?.cursor) {
      assert.deepEqual(payload.cursor, cursor);
      return { cases: [{ caseId: "torque-review", title: "Torque review", source: "imported" }] } as T;
    }
    return { cases: [{ caseId: app.preview.caseId, title: app.preview.title, source: "imported" }], nextCursor: cursor } as T;
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Load more cases" }));
  await view.findByRole("button", { name: "Open Torque review" });
  assert.equal(view.getAllByRole("button", { name: "Open Pressure review" }).length, 1);
  assert.equal(view.queryByRole("button", { name: "Load more cases" }) === null, true);
});

type Verdict = "conforms" | "fails" | "indeterminate";
type Overall =
  | "still conforms"
  | "not made worse"
  | "not accepted at release"
  | "indeterminate"
  | "now fails";

interface LotRule {
  customer: string;
  shipped: boolean;
  lower: number;
  upper: number;
  guardBand: number;
}

interface ExamplePlan {
  title: string;
  calibrationId: string;
  /** Reporting error of the measured instrument under the step policy, in the unit. */
  stepBias: (value: number) => number;
  rows: { id: string; value: number; lot: string }[];
  lots: Record<string, LotRule>;
}

// Independent first-principles inputs for the fictional pressure fixture.
// PRS-PRIMARY-100 failed as a standard with as-found +2 kPa. A standard is
// heavy by its as-found amount, so its reporting error is -2 kPa. Both links
// (PRS-TRANSFER-MAR and PRS-GAUGE-APR) are adjusted offset calibrations with
// as-left 0, so the -2 kPa error carries unchanged to PRS-GAUGE-42.
const PRESSURE_PLAN: ExamplePlan = {
  title: "Pressure seal bench investigation",
  calibrationId: "PRS-FAILED-OCT",
  stepBias: () => -2,
  rows: [
    { id: "PRS-READ-001", value: 100, lot: "SEAL-2605-A" },
    { id: "PRS-READ-002", value: 98, lot: "SEAL-2605-A" },
    { id: "PRS-READ-003", value: 100, lot: "SEAL-2606-B" },
  ],
  lots: {
    "SEAL-2605-A": {
      customer: "Harbor Components",
      shipped: true,
      lower: 97,
      upper: 101,
      guardBand: 0,
    },
    "SEAL-2606-B": {
      customer: "Valley Assemblies",
      shipped: false,
      lower: 97,
      upper: 101,
      guardBand: 0.1,
    },
  },
};

// Independent first-principles inputs for the fictional torque fixture.
// TRQ-REFERENCE-100 failed as a standard with as-found +2 Nm, so its reporting
// error is -2 Nm. TRQ-TRANSDUCER-MAR is an adjusted relative calibration at
// 100 Nm, which turns -2 Nm into a span error of -2 / 100 = -0.02 per Nm.
// TRQ-WRENCH-APR is another adjusted relative calibration, so it carries the
// same -0.02 span error and a reading v is reported low by 0.02 v.
const TORQUE_PLAN: ExamplePlan = {
  title: "Torque fastener bench investigation",
  calibrationId: "TRQ-FAILED-NOV",
  stepBias: (value) => -0.02 * value,
  rows: [
    { id: "TRQ-READ-001", value: 50, lot: "BOLT-2608-C" },
    { id: "TRQ-READ-002", value: 49, lot: "BOLT-2609-D" },
  ],
  lots: {
    "BOLT-2608-C": {
      customer: "Northline Drives",
      shipped: true,
      lower: 48,
      upper: 50.5,
      guardBand: 0.1,
    },
    "BOLT-2609-D": {
      customer: "Southbank Motors",
      shipped: false,
      lower: 48,
      upper: 50.5,
      guardBand: 0,
    },
  },
};

function judgeFromFirstPrinciples(
  [low, high]: [number, number],
  rule: { lower: number; upper: number; guardBand: number },
): Verdict {
  const innerLower = rule.lower + rule.guardBand;
  const innerUpper = rule.upper - rule.guardBand;
  const outerLower = rule.lower - rule.guardBand;
  const outerUpper = rule.upper + rule.guardBand;
  if (low >= innerLower && high <= innerUpper) return "conforms";
  if (low > outerUpper || high < outerLower) return "fails";
  return "indeterminate";
}

function expectedRows(plan: ExamplePlan) {
  return plan.rows.map((row) => {
    const lot = plan.lots[row.lot];
    const rule = {
      lower: lot.lower,
      upper: lot.upper,
      guardBand: lot.guardBand,
    };
    const bias = plan.stepBias(row.value);
    const stepCorrected: [number, number] = [
      row.value - bias,
      row.value - bias,
    ];
    const biasLow = Math.min(bias, 0);
    const biasHigh = Math.max(bias, 0);
    const boundedCorrected: [number, number] = [
      row.value - biasHigh,
      row.value - biasLow,
    ];
    const stepVerdict = judgeFromFirstPrinciples(stepCorrected, rule);
    const boundedVerdict = judgeFromFirstPrinciples(boundedCorrected, rule);
    const originalVerdict = judgeFromFirstPrinciples(
      [row.value, row.value],
      rule,
    );
    const innerLower = rule.lower + rule.guardBand;
    const innerUpper = rule.upper - rule.guardBand;
    const madeWorse =
      (biasHigh > 0 && boundedCorrected[0] < innerLower) ||
      (biasLow < 0 && boundedCorrected[1] > innerUpper);
    const overall: Overall =
      originalVerdict !== "conforms"
        ? "not accepted at release"
        : boundedVerdict === "conforms"
          ? "still conforms"
          : !madeWorse
            ? "not made worse"
            : stepVerdict === "fails"
              ? "now fails"
              : "indeterminate";
    return {
      id: row.id,
      lot: row.lot,
      customer: lot.customer,
      shipped: lot.shipped,
      bias,
      biasLow,
      biasHigh,
      stepCorrected,
      boundedCorrected,
      stepVerdict,
      boundedVerdict,
      overall,
      madeWorse,
    };
  });
}

function expectedSummary(rows: ReturnType<typeof expectedRows>) {
  const counts: Record<Overall, number> = {
    "still conforms": 0,
    "not made worse": 0,
    "not accepted at release": 0,
    indeterminate: 0,
    "now fails": 0,
  };
  const customers = new Map<string, Set<string>>();
  const held = new Set<string>();
  for (const row of rows) {
    counts[row.overall]++;
    const flagged =
      row.overall === "now fails" ||
      row.overall === "indeterminate" ||
      (row.overall === "not accepted at release" && row.madeWorse);
    if (!flagged) continue;
    if (row.shipped) {
      const lots = customers.get(row.customer) ?? new Set<string>();
      lots.add(row.lot);
      customers.set(row.customer, lots);
    } else {
      held.add(row.lot);
    }
  }
  return {
    counts,
    customers: [...customers.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([customer, lots]) => ({ customer, lots: [...lots].sort() })),
    held: [...held].sort(),
  };
}

function assertEngineMatchesFirstPrinciples(
  json: string,
  expected: ReturnType<typeof expectedRows>,
) {
  const evaluated = evaluateImportedCase(parseCase(json), "step");
  const results = evaluated.report!.results;
  assert.deepEqual(
    results.map((row) => row.measurementId).sort(),
    expected.map((row) => row.id).sort(),
  );
  const close = (actual: number, wanted: number, label: string) =>
    assert.ok(
      Math.abs(actual - wanted) < 1e-9,
      `${label}: engine ${actual} vs expected ${wanted}`,
    );
  for (const row of expected) {
    const actual = results.find(
      (entry) => entry.measurementId === row.id,
    )!;
    assert.equal(actual.overall, row.overall, `${row.id} overall`);
    assert.equal(
      actual.models.step.verdict,
      row.stepVerdict,
      `${row.id} step verdict`,
    );
    assert.equal(
      actual.models.bounded.verdict,
      row.boundedVerdict,
      `${row.id} bounded verdict`,
    );
    for (const model of ["step", "bounded"] as const) {
      const result = actual.models[model];
      const bias =
        model === "step"
          ? [row.bias, row.bias]
          : [row.biasLow, row.biasHigh];
      const corrected =
        model === "step" ? row.stepCorrected : row.boundedCorrected;
      close(result.bias[0], bias[0], `${row.id} ${model} bias low`);
      close(result.bias[1], bias[1], `${row.id} ${model} bias high`);
      close(
        result.corrected[0],
        corrected[0],
        `${row.id} ${model} corrected low`,
      );
      close(
        result.corrected[1],
        corrected[1],
        `${row.id} ${model} corrected high`,
      );
    }
  }
}

function displayedConsequences(
  view: ReturnType<typeof render>,
  calibrationId: string,
) {
  const table = view.getByRole("table", {
    name: /Calculated consequences under the saved step policy/,
  });
  const labels = [...table.querySelectorAll("thead th")].map(
    (cell) => cell.textContent ?? "",
  );
  const row = [...table.querySelectorAll("tbody tr")].find(
    (entry) => entry.querySelector("th")?.textContent === calibrationId,
  );
  assert.ok(row, `missing consequences row ${calibrationId}`);
  const values = [...row.querySelectorAll("td")].map(
    (cell) => cell.textContent ?? "",
  );
  return Object.fromEntries(
    labels.slice(1).map((label, index) => [label, values[index]]),
  );
}

function expectedDisplay(summary: ReturnType<typeof expectedSummary>) {
  const { counts, customers, held } = summary;
  return {
    "Still conforms": String(counts["still conforms"]),
    "Now fails": String(counts["now fails"]),
    Indeterminate: String(counts.indeterminate),
    ...(counts["not made worse"] > 0
      ? { "Not made worse": String(counts["not made worse"]) }
      : {}),
    ...(counts["not accepted at release"] > 0
      ? {
          "Not accepted at release": String(
            counts["not accepted at release"],
          ),
        }
      : {}),
    "Shipped customers requiring review":
      customers
        .map(({ customer, lots }) => `${customer} (${lots.join(", ")})`)
        .join(", ") || "None",
    ...(held.length
      ? { "Unshipped lots requiring review": held.join(", ") }
      : {}),
  };
}

const WRITE_RESOLVERS = new Set([
  "importCase",
  "amendCaseMeasurements",
  "createCaseReview",
  "checkCaseReview",
  "resendCaseReview",
  "syncStaleCaseReview",
]);

function realImportClient() {
  const settings = {
    projectId: "100",
    issueTypeId: "101",
    linkTypeId: "102",
    policy: "step" as const,
    writeBack: "none" as const,
    recordsMode: "forge-storage" as const,
  };
  const settingsJson = JSON.stringify(settings);
  type SavedCaseRow = {
    json: string;
    storageJson: string;
    reviews: CaseReview[];
    policy: Model;
    sourceDigest: string;
    revision: string;
  };
  const stored = new Map<string, SavedCaseRow>();
  const issues = new Map<string, JiraIssue>();
  const claims = new Map<string, { projectId: string; caseId: string; issueId?: string }>();
  const writes: string[] = [];
  const read = async (_site: string, _project: string, caseId: string) =>
    stored.get(caseId);
  const handlers = createCaseHandlers({
    readDb: {
      getSettingsSnapshot: async () => ({ settings, json: settingsJson }),
      listImportedCases: async () => ({ cases: [] }),
      getImportedCase: read,
      getCaseReviewTarget: async (_site, issueId) => {
        for (const [claimLabel, entry] of claims) {
          if (entry.issueId === issueId) return { ...entry, claimLabel };
        }
        return undefined;
      },
    },
    db: {
      writeCaseReviewClaim: async (_site, projectId, caseId, label) => {
        if (!claims.has(label)) claims.set(label, { projectId, caseId });
      },
      clearCaseReviewClaim: async (_site, label) => { claims.delete(label); },
      bindCaseReview: async (_site, projectId, caseId, label, issueId) => {
        const claim = claims.get(label);
        assert.equal(claim?.projectId, projectId);
        assert.equal(claim?.caseId, caseId);
        assert.ok(issues.has(issueId));
        claims.set(label, { projectId, caseId, issueId });
      },
      getVerifiedCaseReviewIssue: async (_site, projectId, caseId, label) => {
        const claim = claims.get(label);
        return claim?.projectId === projectId && claim.caseId === caseId ? claim.issueId : undefined;
      },
      getImportedCase: read,
      insertImportedCase: async (
        _site,
        _project,
        document,
        policy,
        sourceDigest,
        revision,
        savedSettings,
      ) => {
        writes.push("insertImportedCase");
        stored.set(document.caseId, {
          json: JSON.stringify(document),
          storageJson: JSON.stringify({
            document,
            reviews: [],
            settings: savedSettings,
          }),
          reviews: [],
          policy,
          sourceDigest,
          revision,
        });
      },
      updateImportedCase: async (
        _site, _project, document, expected, revision, savedSettings, reviews,
      ) => {
        const current = stored.get(document.caseId);
        if (!current || current.revision !== expected.revision ||
            current.storageJson !== expected.storageJson || savedSettings !== settingsJson)
          return false;
        writes.push("updateImportedCase");
        stored.set(document.caseId, {
          ...current,
          json: JSON.stringify(document),
          storageJson: JSON.stringify({ document, reviews }),
          reviews,
          revision,
        });
        return true;
      },
    },
    user: { requirePermission: async () => {} },
    reviewJira: {
      caseLabUrl: async () => "https://jira.example/lab",
      createCaseReview: async (projectId, _issueType, _summary, description, label) => {
        const id = String(issues.size + 1);
        issues.set(id, {
          id, key: `LAB-${id}`,
          fields: {
            project: { id: projectId }, status: { name: "Open" },
            labels: ["asfound-case-review", label], description, issuelinks: [],
          },
        });
        return { id };
      },
      findCaseReview: async () => {
        throw new Error("Unexpected review Jira call");
      },
      issue: async (id) => {
        const issue = issues.get(id);
        assert.ok(issue);
        return issue;
      },
      addLabel: async (id, label) => {
        const issue = issues.get(id);
        assert.ok(issue);
        issue.fields.labels.push(label);
      },
    },
    labPath: () => "/lab",
    appContext: () => ({}),
  });
  const context = {
    cloudId: "example-site",
    accountId: "test-reviewer",
    extension: { project: { id: settings.projectId } },
  };
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const client: Client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      calls.push({ name, payload });
      if (name === "listCases") {
        return {
          cases: [...stored.values()].map((entry) => {
            const document = JSON.parse(entry.json) as {
              caseId: string;
              title: string;
            };
            return {
              caseId: document.caseId,
              title: document.title,
              source: "imported",
            };
          }),
        } as T;
      }
      const handler = handlers[name as keyof typeof handlers];
      if (!handler) throw new Error(`No resolver handler for ${name}`);
      const result = await handler({ context, payload } as never);
      if (!result.ok) throw new Error(result.error);
      return result.value as T;
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
  return { client, calls, writes, stored, issues };
}

async function openFresh(
  view: ReturnType<typeof render>,
  calls: { name: string }[],
) {
  fireEvent.click(view.getByRole("button", { name: "Import case" }));
  await waitFor(() =>
    assert.equal(
      calls.filter((call) => call.name === "listCases").length,
      1,
    ),
  );
}

async function loadExample(name: "pressure" | "torque") {
  const app = realImportClient();
  const view = render(<CaseImport client={app.client} />);
  await openFresh(view, app.calls);
  const group = view.getByRole("group", { name: "Fictional examples" });
  assert.match(group.textContent!, /fictional laboratory case/);
  assert.match(group.textContent!, /read-only preview/);
  assert.match(group.textContent!, /Nothing is saved until you choose Import/);
  const button = within(group).getByRole("button", {
    name: `Load ${name} example`,
  });
  assert.equal(button.tagName, "BUTTON");
  assert.equal(button.getAttribute("type"), "button");
  assert.equal(button.getAttribute("tabindex"), null);
  assert.equal((button as HTMLButtonElement).disabled, false);
  button.focus();
  assert.equal(document.activeElement === button, true);
  fireEvent.click(button);
  const plan = name === "pressure" ? PRESSURE_PLAN : TORQUE_PLAN;
  const heading = await view.findByRole("heading", {
    name: `Preview ${plan.title}`,
  });
  assert.equal(heading.getAttribute("tabindex"), "-1");
  await waitFor(() => assert.equal(document.activeElement === heading, true));
  assert.equal(document.activeElement === document.body, false);
  return { app, view, plan };
}

const FIXTURE_EXPECTATIONS: Record<
  "pressure" | "torque",
  {
    counts: Record<Overall, number>;
    customers: { customer: string; lots: string[] }[];
    held: string[];
  }
> = {
  pressure: {
    counts: {
      "still conforms": 1,
      "now fails": 2,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 0,
    },
    customers: [{ customer: "Harbor Components", lots: ["SEAL-2605-A"] }],
    held: ["SEAL-2606-B"],
  },
  torque: {
    counts: {
      "still conforms": 1,
      "now fails": 1,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 0,
    },
    customers: [{ customer: "Northline Drives", lots: ["BOLT-2608-C"] }],
    held: [],
  },
};

for (const example of [
  { name: "pressure", plan: PRESSURE_PLAN, fixture: pressureFixture },
  { name: "torque", plan: TORQUE_PLAN, fixture: torqueFixture },
] as const) {
  test(`one-click ${example.name} example fills Case JSON and previews real engine verdicts without writing`, async () => {
    const { app, view, plan } = await loadExample(example.name);
    const json = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
    assert.deepEqual(JSON.parse(json.value), example.fixture);
    assert.deepEqual(
      app.calls.filter((call) => call.name === "previewCase"),
      [{ name: "previewCase", payload: { json: json.value } }],
    );
    const oracle = expectedRows(plan);
    const summary = expectedSummary(oracle);
    assert.deepEqual(summary, FIXTURE_EXPECTATIONS[example.name]);
    assertEngineMatchesFirstPrinciples(json.value, oracle);
    assert.deepEqual(
      displayedConsequences(view, plan.calibrationId),
      expectedDisplay(expectedSummary(oracle)),
    );
    assert.equal(
      view.getByRole("status").textContent,
      `Fictional example previewed. Nothing is saved until you choose Import ${plan.title}.`,
    );
    assert.equal(
      app.calls.filter((call) => WRITE_RESOLVERS.has(call.name)).length,
      0,
    );
    assert.deepEqual(app.writes, []);
    const loadedJson = json.value;
    fireEvent.click(
      view.getByRole("button", { name: `Import ${plan.title}` }),
    );
    await view.findByRole("heading", {
      name: `Imported case: ${plan.title}`,
    });
    const fictionalNote = view.getByText(
      "This case ID matches a built-in fictional example.",
    );
    assert.equal(fictionalNote.tagName, "P");
    assert.equal(fictionalNote.closest(".case-saved") !== null, true);
    const imports = app.calls.filter((call) => call.name === "importCase");
    assert.equal(imports.length, 1);
    assert.equal(imports[0].payload?.json, loadedJson);
    assert.match(String(imports[0].payload?.digest), /^[0-9a-f]{64}$/);
    assert.deepEqual(app.writes, ["insertImportedCase"]);
    assert.equal(app.stored.size, 1);
    const listItem = view
      .getByRole("button", { name: `Open ${plan.title}` })
      .closest("li");
    assert.ok(listItem);
    const tag = within(listItem).getByText("Matches fictional example ID");
    assert.equal(tag.tagName, "SPAN");
    assert.equal(tag.className, "case-example-tag");
  });
}

test("loading a pressure example that is already saved says so and offers no second import", async () => {
  const { app, view, plan } = await loadExample("pressure");
  fireEvent.click(
    view.getByRole("button", { name: `Import ${plan.title}` }),
  );
  await view.findByRole("heading", {
    name: `Imported case: ${plan.title}`,
  });
  assert.deepEqual(app.writes, ["insertImportedCase"]);
  const group = view.getByRole("group", { name: "Fictional examples" });
  const loadAgain = within(group).getByRole("button", {
    name: "Load pressure example",
  });
  await waitFor(() =>
    assert.equal((loadAgain as HTMLButtonElement).disabled, false),
  );
  fireEvent.click(loadAgain);
  await view.findByRole("heading", { name: `Preview ${plan.title}` });
  await waitFor(() =>
    assert.equal(
      view.getByRole("status").textContent,
      `This fictional example is already saved. Open saved ${plan.title} to review it.`,
    ),
  );
  assert.equal(
    view.queryByRole("button", { name: `Import ${plan.title}` }) === null,
    true,
  );
  assert.equal(
    view.getByRole("button", { name: `Open saved ${plan.title}` }).tagName,
    "BUTTON",
  );
  assert.deepEqual(app.writes, ["insertImportedCase"]);
  assert.equal(
    app.calls.filter((call) => call.name === "importCase").length,
    1,
  );
});

test("loading an example whose saved case ID has different data reports that nothing new is saved", async () => {
  const { app, view, plan } = await loadExample("torque");
  const json = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
  const edited = JSON.parse(json.value) as {
    measurements: { value: number }[];
  };
  edited.measurements[1].value = 49.5;
  fireEvent.change(json, {
    target: { value: JSON.stringify(edited, null, 2) },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: `Preview ${plan.title}` });
  fireEvent.click(
    view.getByRole("button", { name: `Import ${plan.title}` }),
  );
  await view.findByRole("heading", {
    name: `Imported case: ${plan.title}`,
  });
  assert.deepEqual(app.writes, ["insertImportedCase"]);
  const group = view.getByRole("group", { name: "Fictional examples" });
  const loadAgain = within(group).getByRole("button", {
    name: "Load torque example",
  });
  await waitFor(() =>
    assert.equal((loadAgain as HTMLButtonElement).disabled, false),
  );
  fireEvent.click(loadAgain);
  await view.findByRole("heading", { name: `Preview ${plan.title}` });
  await waitFor(() =>
    assert.equal(
      view.getByRole("status").textContent,
      "A saved case with this case ID has different data from this fictional example. Nothing new is saved.",
    ),
  );
  assert.equal(
    view.queryByRole("button", { name: `Import ${plan.title}` }) === null,
    true,
  );
  assert.deepEqual(app.writes, ["insertImportedCase"]);
  assert.equal(
    app.calls.filter((call) => call.name === "importCase").length,
    1,
  );
});

test("a saved case with an unrelated ID has no fictional example match", async () => {
  const app = fixture();
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("heading", { name: "Imported case: Pressure review" });
  assert.equal(view.queryByText("This case ID matches a built-in fictional example.") === null, true);
  const listItem = view
    .getByRole("button", { name: "Open Pressure review" })
    .closest("li");
  assert.ok(listItem);
  assert.equal(within(listItem).queryByText("Matches fictional example ID") === null, true);
});

test("editing the loaded pressure reading invalidates the old preview and the real preview shows changed verdicts", async () => {
  const { app, view, plan } = await loadExample("pressure");
  const json = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
  const loaded = expectedRows(plan);
  assert.deepEqual(
    displayedConsequences(view, plan.calibrationId),
    expectedDisplay(expectedSummary(loaded)),
  );
  const edited = JSON.parse(json.value) as {
    measurements: { id: string; value: number }[];
  };
  edited.measurements[0].value = 98;
  fireEvent.change(json, {
    target: { value: JSON.stringify(edited, null, 2) },
  });
  assert.equal(
    view.queryByRole("heading", { name: `Preview ${plan.title}` }) === null,
    true,
  );
  assert.equal(
    app.calls.filter((call) => call.name === "previewCase").length,
    1,
  );
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: `Preview ${plan.title}` });
  const editedPlan: ExamplePlan = {
    ...plan,
    rows: plan.rows.map((row, index) =>
      index === 0 ? { ...row, value: 98 } : row,
    ),
  };
  const oracle = expectedRows(editedPlan);
  const summary = expectedSummary(oracle);
  assert.equal(summary.counts["still conforms"], 2);
  assert.equal(summary.counts["now fails"], 1);
  assert.deepEqual(summary.customers, []);
  assert.deepEqual(summary.held, ["SEAL-2606-B"]);
  assertEngineMatchesFirstPrinciples(json.value, oracle);
  assert.deepEqual(
    displayedConsequences(view, plan.calibrationId),
    expectedDisplay(summary),
  );
  assert.equal(
    app.calls.filter((call) => call.name === "importCase").length,
    0,
  );
  assert.deepEqual(app.writes, []);
});

test("adding a third torque reading through the editor previews its independently computed verdict", async () => {
  const { app, view, plan } = await loadExample("torque");
  const json = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
  const edited = JSON.parse(json.value) as {
    measurements: Record<string, unknown>[];
  };
  edited.measurements.push({
    id: "TRQ-READ-003",
    instrumentId: "TRQ-WRENCH-88",
    at: "2026-10-05T10:00:00.000Z",
    unit: "Nm",
    value: 50,
    lot: "BOLT-2609-D",
  });
  fireEvent.change(json, {
    target: { value: JSON.stringify(edited, null, 2) },
  });
  assert.equal(
    view.queryByRole("heading", { name: `Preview ${plan.title}` }) === null,
    true,
  );
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: `Preview ${plan.title}` });
  const editedPlan: ExamplePlan = {
    ...plan,
    rows: [
      ...plan.rows,
      { id: "TRQ-READ-003", value: 50, lot: "BOLT-2609-D" },
    ],
  };
  const oracle = expectedRows(editedPlan);
  const summary = expectedSummary(oracle);
  assert.equal(oracle.length, 3);
  assert.equal(summary.counts["still conforms"], 1);
  assert.equal(summary.counts["now fails"], 2);
  assert.deepEqual(summary.customers, [
    { customer: "Northline Drives", lots: ["BOLT-2608-C"] },
  ]);
  assert.deepEqual(summary.held, ["BOLT-2609-D"]);
  assertEngineMatchesFirstPrinciples(json.value, oracle);
  assert.deepEqual(
    displayedConsequences(view, plan.calibrationId),
    expectedDisplay(summary),
  );
  assert.equal(
    app.calls.filter((call) => call.name === "importCase").length,
    0,
  );
  assert.deepEqual(app.writes, []);
});


test("the fictional pressure reversal compares both engine outcomes without saving", async () => {
  const app = realImportClient();
  const view = render(<CaseImport client={app.client} />);
  await openFresh(view, app.calls);
  const examples = view.getByRole("group", { name: "Fictional examples" });
  fireEvent.click(within(examples).getByRole("button", { name: "Load pressure reversal example" }));
  const heading = await view.findByRole("heading", { name: "Preview Pressure seal customer reversal" });
  await waitFor(() => assert.ok(document.activeElement === heading));
  const editor = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
  const source = editor.value;
  const original = parseCase(source);
  assert.notEqual(original.caseId, pressureFixture.caseId);
  assert.deepEqual(original.lots.map(({ shipped }) => shipped), [true, true]);

  fireEvent.click(view.getByRole("button", { name: "Preview 001 ↔ 003 exchange" }));
  const table = await view.findByRole("table", { name: /Before and after the pressure exchange/ });
  const result = within(table).getByRole("row", { name: /PRS-FAILED-OCT/ });
  assert.deepEqual(
    within(result).getAllByRole("cell").map((cell) => cell.textContent),
    [
      "Before exchange 2After exchange 2",
      "Before exchange 1After exchange 1",
      "Before exchange 0After exchange 0",
      "Before exchange Harbor Components (SEAL-2605-A)After exchange Valley Assemblies (SEAL-2606-B)",
    ],
  );
  const previews = app.calls.filter(({ name }) => name === "previewCase");
  assert.equal(previews.length, 2);
  const proposed = parseCase(previews[1].payload?.json);
  assert.deepEqual(proposed.measurements, original.measurements.map((row) => ({
    ...row,
    value: row.id === "PRS-READ-001" ? 98 : row.id === "PRS-READ-003" ? 100 : row.value,
  })));
  assert.equal(editor.value, source);
  assert.ok(view.getByRole("button", { name: "Import Pressure seal customer reversal" }));
  assert.deepEqual(app.writes, []);
  assert.equal(app.issues.size, 0);
  assert.equal(app.calls.some(({ name }) => WRITE_RESOLVERS.has(name)), false);

  fireEvent.change(editor, { target: { value: source + " " } });
  assert.ok(view.queryByRole("table", { name: /Before and after the pressure exchange/ }) === null);
});

test("an uploaded case sharing the pressure reversal ID shows an ID match and omits the exchange", async () => {
  const app = realImportClient();
  const view = render(<CaseImport client={app.client} />);
  await openFresh(view, app.calls);

  const upload = {
    ...pressureReversal,
    title: "Independent records",
    lots: pressureReversal.lots.map((lot, index) =>
      index === 0
        ? { ...lot, customer: "Independent Customer" }
        : { ...lot, shipped: false },
    ),
  };
  const editor = view.getByLabelText("Case JSON") as HTMLTextAreaElement;
  const json = JSON.stringify(upload);
  const file = new File([json], "independent-records.json", {
    type: "application/json",
  });
  fireEvent.change(view.getByLabelText("Case file"), {
    target: { files: [file] },
  });
  await waitFor(() => assert.equal(editor.value, json));
  fireEvent.click(view.getByRole("button", { name: "Preview case" }));
  await view.findByRole("heading", { name: "Preview Independent records" });
  const exchange = { name: "Preview 001 ↔ 003 exchange" };
  assert.equal(view.queryByRole("button", exchange) === null, true);
  assert.deepEqual(app.writes, []);

  fireEvent.click(view.getByRole("button", { name: "Import Independent records" }));
  const heading = await view.findByRole("heading", {
    name: "Imported case: Independent records",
  });
  const saved = heading.closest(".case-saved");
  const item = (await view.findByRole("button", {
    name: "Open Independent records",
  })).closest("li");
  assert.ok(saved && item);
  assert.deepEqual(
    {
      library: item.querySelector(".case-example-tag")?.textContent,
      saved: saved.querySelector(".field-note")?.textContent,
      exchange: within(saved as HTMLElement).queryByRole("button", exchange) !== null,
    },
    {
      library: "Matches fictional example ID",
      saved: "This case ID matches a built-in fictional example.",
      exchange: false,
    },
  );
  assert.deepEqual(app.writes, ["insertImportedCase"]);
});

test("saving the pressure exchange stales the Harbor review and a new acknowledgement creates its Valley replacement", async () => {
  const app = realImportClient();
  const view = render(<CaseImport client={app.client} />);
  await openFresh(view, app.calls);
  fireEvent.click(view.getByRole("button", { name: "Load pressure reversal example" }));
  fireEvent.click(await view.findByRole("button", { name: "Import Pressure seal customer reversal" }));
  const createReview = () => {
    fireEvent.click(view.getByRole("checkbox", { name: /I acknowledge this saved evidence/ }));
    fireEvent.click(view.getByRole("button", { name: "Create Jira review" }));
  };
  await view.findByRole("heading", { name: "Imported case: Pressure seal customer reversal" });
  fireEvent.click(await view.findByRole("button", { name: "Open Pressure seal customer reversal" }));
  await view.findByRole("heading", { name: "Imported case: Pressure seal customer reversal" });
  createReview();
  await view.findByRole("button", { name: "Open current Jira review" });
  await view.findByText("LAB-1");
  const original = [...app.stored.values()][0];
  const originalReport = evaluateImportedCase(parseCase(original.json), original.policy).report!;
  assert.deepEqual(originalReport.customers.map(({ customer }) => customer), ["Harbor Components"]);
  assert.match(JSON.stringify(app.issues.get("1")?.fields.description), /Affected measurements: PRS-READ-001/);
  const beforePreview = [...app.writes];

  fireEvent.click(view.getByRole("button", { name: "Preview 001 ↔ 003 exchange" }));
  await view.findByRole("heading", { name: "Measurement amendment preview" });
  assert.deepEqual(app.writes, beforePreview);
  assert.equal(app.issues.size, 1);
  assert.deepEqual(
    within(view.getByRole("table", { name: /Saved and proposed outcomes/ }))
      .getByRole("row", { name: /Shipped customers requiring review/ })
      .textContent,
    "Shipped customers requiring reviewHarbor Components (SEAL-2605-A)Valley Assemblies (SEAL-2606-B)",
  );
  fireEvent.click(view.getByRole("button", { name: "Save 2 case measurements" }));
  await view.findByRole("button", { name: "Open stale Jira review" });
  assert.ok(app.issues.get("1")?.fields.labels.includes("asfound-case-review-stale"));
  const updated = [...app.stored.values()][0];
  const updatedReport = evaluateImportedCase(parseCase(updated.json), updated.policy).report!;
  assert.notEqual(updated.revision, original.revision);
  assert.notEqual(updatedReport.hash, originalReport.hash);
  assert.deepEqual(updatedReport.customers.map(({ customer }) => customer), ["Valley Assemblies"]);
  assert.deepEqual(updatedReport.counts, originalReport.counts);
  assert.equal(app.issues.size, 1);
  assert.ok(view.queryByRole("button", { name: "Preview 001 ↔ 003 exchange" }) === null);

  createReview();
  await view.findByRole("button", { name: "Open current Jira review" });
  await view.findByText("LAB-2");
  assert.ok(view.getByRole("button", { name: "Open stale Jira review" }));
  assert.match(JSON.stringify(app.issues.get("2")?.fields.description), /Affected measurements: PRS-READ-003/);
  assert.deepEqual([...app.stored.values()][0].reviews.map(({ revision, reportHash }) => ({
    revision, reportHash,
  })), [
    { revision: original.revision, reportHash: originalReport.hash },
    { revision: updated.revision, reportHash: updatedReport.hash },
  ]);
});

test("a retained late original without a current review offers Confirm instead of delete guidance", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [{
    revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
    state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
  }];
  const original = app.client.request.bind(app.client);
  let confirmPayload: Record<string, unknown> | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") return "LAB-321" as T;
    if (name === "checkCaseReview" && payload?.confirmIssueKey) {
      confirmPayload = payload;
      return {
        ...app.saved,
        reviews: [{
          revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
          state: "current", hasIssue: true, jiraStalePending: false,
        }],
      } as T;
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  const confirm = await view.findByRole("button", { name: "Confirm LAB-321 for closure" });
  assert.equal(view.queryByText(/Delete this duplicate in Jira/) === null, true);
  fireEvent.click(confirm);
  await waitFor(() => assert.ok(confirmPayload));
  assert.deepEqual(confirmPayload, {
    caseId: app.saved.caseId, revision: app.saved.revision,
    calibrationId: "P-FAIL", reportHash: hash, confirmIssueKey: "LAB-321",
  });
  await view.findByRole("button", { name: /Open current Jira review/i });
});

test("a pending live attempt does not count as a current review for delete guidance", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: false, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview")
      return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Confirm LAB-321 for closure" });
  assert.equal(view.queryByText(/Delete this duplicate in Jira/) === null, true);
  assert.equal(view.queryByText(/late duplicate of the current review/) === null, true);
});

test("delete guidance requires the current review to match the same evidence", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: "b".repeat(64),
      state: "current", hasIssue: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview")
      return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Confirm LAB-321 for closure" });
  assert.equal(view.queryByText(/Delete this duplicate in Jira/) === null, true);
});

test("a retained late original does not offer Confirm while a pending peer has an issue", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, canConfirm: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview")
      return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Confirm LAB-322 for closure" });
  await view.findByText(/Confirm LAB-322 for closure instead\./);
  const confirms = view.queryAllByRole("button", { name: /^Confirm .* for closure$/ });
  assert.deepEqual(confirms.map((button) => button.textContent), ["Confirm LAB-322 for closure"]);
  assert.equal(view.queryByRole("button", { name: "Confirm LAB-321 for closure" }) === null, true);
  assert.equal(view.queryByText(/only saved review/) === null, true);
  assert.match(view.getByText(/stays blocked on closure/).textContent!, /stays blocked on closure/);
});

test("a retained late original does not offer Confirm while a current peer exists", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "current", hasIssue: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview")
      return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByText(/Delete this duplicate in Jira/);
  assert.equal(view.queryAllByRole("button", { name: /^Confirm .* for closure$/ }).length, 0);
  assert.equal(view.queryByText(/only saved review/) === null, true);
});

test("IE-26 a stale retained row after an amendment never names a stale peer or one without Confirm", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: "1", calibrationId: "P-FAIL", reportHash: hash,
      state: "stale", hasIssue: true, jiraStalePending: false,
    },
    {
      revision: "1", calibrationId: "P-FAIL", reportHash: hash,
      state: "stale", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findAllByText(/Jira review key:/);
  await waitFor(() => assert.ok(view.getByText(/stays blocked on closure/)));
  const note = view.getByText(/stays blocked on closure/).textContent!;
  assert.equal(note, "This earlier review attempt stays blocked on closure. Open the current Jira review or delete the duplicate in Jira.");
  assert.equal(view.queryByText(/Confirm LAB-322 for closure instead/) === null, true);
  assert.equal(view.queryAllByRole("button", { name: /^Confirm .* for closure$/ }).length, 0);
});

test("IE-25 a pending peer whose Jira key cannot load does not block the retained Confirm", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, canConfirm: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") {
      if (payload?.retained) return "LAB-321" as T;
      throw new Error("The requested evidence is unavailable.");
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Confirm LAB-321 for closure" });
  assert.match(view.getByText(/only saved review for this evidence/).textContent!,
    /Confirm LAB-321 for closure\./);
  assert.equal(view.queryByText(/Confirm LAB-322 for closure instead/) === null, true);
  assert.equal(view.queryByText(/Confirm the other Jira review for closure instead/) === null, true);
  assert.equal(view.queryByText(/Check the other Jira review for closure instead/) === null, true);
  const confirms = view.queryAllByRole("button", { name: /^Confirm .* for closure$/ });
  assert.deepEqual(confirms.map((button) => button.textContent), ["Confirm LAB-321 for closure"]);
});

test("a pending peer without a Confirm button says the other Jira review and offers no retained Confirm", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview")
      return (payload?.retained ? "LAB-321" : "LAB-322") as T;
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByText(/Check the other Jira review for closure instead\./);
  assert.equal(view.queryByText(/Confirm the other Jira review for closure instead\./) === null, true);
  assert.equal(view.queryByText(/only saved review/) === null, true);
  assert.equal(view.queryByText(/Confirm LAB-322 for closure instead/) === null, true);
  assert.equal(view.queryAllByRole("button", { name: /^Confirm .* for closure$/ }).length, 0);
});

test("IE-25 a transient peer read outage says the other Jira review and offers no refused Confirm", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, canConfirm: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") {
      if (payload?.retained) return "LAB-321" as T;
      throw new Error("This Jira review could not be read. Retry after Jira responds.");
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByText("LAB-321");
  await view.findByText(/Check the other Jira review for closure instead\./);
  assert.equal(view.queryByText(/Confirm the other Jira review for closure instead\./) === null, true);
  assert.equal(view.queryByText(/only saved review/) === null, true);
  assert.equal(view.queryByText(/Confirm LAB-322 for closure instead/) === null, true);
  assert.equal(view.queryAllByRole("button", { name: /^Confirm .* for closure$/ }).length, 0);
  assert.match(view.getByText(/the other Jira review/).textContent!, /stays blocked on closure/);
});

test("IE-25 after deleted-peer recovery the set-aside row does not advise deleting the gone duplicate", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "current", hasIssue: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") {
      if (payload?.retained) throw new Error("The requested evidence is unavailable.");
      return "LAB-321" as T;
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByText("LAB-321");
  await view.findByText("This earlier review attempt stays blocked on closure. Open the current Jira review or delete the duplicate in Jira.");
  assert.equal(view.queryByText(/Delete this duplicate in Jira/) === null, true);
  assert.equal(view.queryByText(/late duplicate of the current review/) === null, true);
  assert.equal(view.queryAllByRole("button", { name: /^Confirm .* for closure$/ }).length, 0);
});

test("IE-25 after moved-peer recovery the set-aside row still advises deleting the duplicate", async () => {
  const app = fixture();
  const hash = app.saved.report!.hash;
  app.saved.reviews = [
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "current", hasIssue: true, jiraStalePending: false,
    },
    {
      revision: app.saved.revision, calibrationId: "P-FAIL", reportHash: hash,
      state: "pending", hasIssue: true, retained: true, jiraStalePending: false,
    },
  ];
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "openCaseReview") {
      if (payload?.retained) throw new Error("This Jira review is in another project.");
      return "LAB-321" as T;
    }
    return original<T>(name, payload);
  };
  const view = render(<CaseImport client={app.client} />);
  await open(view);
  fireEvent.click(view.getByRole("button", { name: "Open Pressure review" }));
  await view.findByRole("button", { name: "Open current Jira review" });
  await view.findByText(/Delete this duplicate in Jira/);
});

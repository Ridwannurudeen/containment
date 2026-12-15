import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { lookBack, type Lab as Laboratory } from "../../../shared/engine.ts";
import type { CasePreview, CaseView } from "../../src/case-import.ts";
import { App } from "../src/App.tsx";
import { CaseImport } from "../src/CaseImport.tsx";
import type { Client } from "../src/client.ts";
import { Lab } from "../src/Lab.tsx";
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
const { act, cleanup, fireEvent, render, waitFor } =
  await import("@testing-library/react");
afterEach(cleanup);

function fixture() {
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
        asFound: 2,
        asFoundU: 0.1,
        k: 2,
        adjusted: false,
      },
    ],
    measurements: [
      {
        id: "P-M1",
        instrumentId: "PRESS-17",
        at: "2026-06-01T00:00:00Z",
        value: 100,
        lower: 99,
        upper: 101,
        U: 0.1,
        k: 2,
        decisionRule: { kind: "simple" },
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
            upper: 101,
            U: 0.1,
            k: 2,
            decisionRule: { kind: "simple" },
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
          return [
            {
              caseId: preview.caseId,
              title: preview.title,
              source: "imported",
            },
          ] as T;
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

test("case import is available in Lab before the sample is created", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  const heading = await view.findByRole("heading", { name: "Lab", level: 1 });
  const entry = view.getByRole("heading", { name: "Import case", level: 2 });
  assert(heading.compareDocumentPosition(entry) & 4);
  assert(view.getByRole("heading", { name: "No sample lab is set up" }));
  await open(view);
  assert(view.getByLabelText("Case JSON"));
  assert.equal(app.calls.filter((call) => call.name === "listCases").length, 1);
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
  assert(view.getByRole("heading", { name: "No sample lab is set up" }));
  assert(view.queryByRole("button", { name: "Open Record edit" }) === null);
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
    text: async () => {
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
          text: async () => {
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
    target: { files: [{ size: 1, text: async () => "replacement" }] },
  });
  await waitFor(() =>
    assert.equal(
      (view.getByLabelText("Case JSON") as HTMLTextAreaElement).value,
      "replacement",
    ),
  );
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
  let finish!: (value: []) => void;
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
  await act(async () => finish([]));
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
    else assert(view.getByText(/Give the file a new caseId/));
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
  const original = app.client.request.bind(app.client);
  app.client.request = <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name !== "previewCaseAmendment") return original<T>(name, payload);
    const proposed = structuredClone(app.saved);
    proposed.lookBacks[0].counts["still conforms"] = 1;
    proposed.lookBacks[0].customers[0].lots = ["P-LOT-2"];
    return Promise.resolve(proposed as T);
  };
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
  const table = view.getByRole("table", {
    name: /Saved evidence against proposed measurement amendment/,
  });
  assert.match(table.textContent!, /Saved 0Proposed 1/);
  assert.match(
    table.textContent!,
    /Saved Customer P \(P-LOT\)Proposed Customer P \(P-LOT-2\)/,
  );
});

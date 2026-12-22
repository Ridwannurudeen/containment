import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { decimalSumText } from "../../../shared/decimal.ts";
import type { Measurement, Model } from "../../../shared/engine.ts";
import { SAMPLES, type SampleId } from "../../../shared/sample-lab.ts";
import { compareAmendment } from "../../src/amend.ts";
import { reportForCalibration } from "../../src/core.ts";
import { parseWhatIf, type LabRecord, type OnsetCalibration } from "../../src/records.ts";
import { sampleRecords, SETUP_REQUIRED, type PanelSnapshot } from "../../src/service.ts";
import { App } from "../src/App.tsx";
import { Lab } from "../src/Lab.tsx";
import { MeasurementSaveOutcomeUnknown, StoragePendingError, type Client } from "../src/client.ts";
import { correctedExport } from "../src/corrected-export.ts";
import { parseMeasurementCsv } from "../src/csv.ts";
import { flagged } from "../../../shared/engine.ts";
import { canonical, impactRecord } from "../src/impact-record.ts";
import {
  Arithmetic,
  consequence,
  MODELS,
  needsReview,
  number,
  ONSETS,
  Panel,
  type PanelData,
} from "../src/Panel.tsx";
import type { FullEvidence } from "../../src/service.ts";

const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;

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
const { cleanup, fireEvent, render, waitFor, within, act } =
  await import("@testing-library/react");
afterEach(cleanup);

function fixture(sampleId: SampleId = "mass-v2") {
  const sample = SAMPLES[sampleId];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const flags = {
    failRead: false,
    failSave: false,
    failNotify: false,
    failWatch: false,
    empty: false,
    failContainment: false,
    secondPerson: false,
  };
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const watchers = new Set<() => void>();
  const evidence: PanelData["evidence"] = [];
  let version = 1;
  const held = new Set<string>();
  const signed = new Set<string>();
  const notices = new Set<string>();
  const measurements = sample.lab().measurements;
  const failure = records.find(({ record }) => record.data.id === sample.failureId)!;
  function snapshot(): PanelData {
    const lab = sample.lab();
    lab.instruments = records.flatMap(({ record }) =>
      record.kind === "instrument" ? [record.data] : [],
    );
    lab.calibrations = records.flatMap(({ record }) =>
      record.kind === "calibration" ? [record.data] : [],
    );
    lab.measurements = measurements;
    const calibration = lab.calibrations.find(
      (row) => row.id === sample.failureId,
    )!;
    const reports = Object.fromEntries(
      MODELS.map((model) => [
        model,
        reportForCalibration(lab, calibration, model),
      ]),
    ) as Record<Model, ReturnType<typeof reportForCalibration>>;
    return structuredClone({
      revision: version.toString(16).padStart(64, "0"),
      settings: {
        projectId: "10000",
        issueTypeId: "10001",
        linkTypeId: "10002",
        policy: "step",
        writeBack: "system",
        recordsMode: "jira",
      },
      lab,
      records,
      calibrationId: sample.failureId,
      failures: [
        { id: sample.failureId, issueId: failure.issueId, issueKey: failure.issueKey },
      ],
      report: flags.empty ? null : reports.step,
      reports: flags.empty ? null : reports,
      lookBacks: flags.empty
        ? []
        : [{ failureId: sample.failureId, report: reports.step }],
      lots: records.flatMap(({ record, issueId, issueKey }) =>
        record.kind === "lot"
          ? [{ id: record.data.id, issueId, issueKey }]
          : [],
      ),
      containment: {
        holds: records.flatMap(({ record }) =>
          record.kind === "lot"
            ? [
                {
                  lotId: record.data.id,
                  held: held.has(record.data.id),
                  approved: signed.has(record.data.id),
                  maySign:
                    held.has(record.data.id) &&
                    !signed.has(record.data.id) &&
                    flags.secondPerson,
                  ...(notices.has(record.data.id)
                    ? { noticeIssueId: "99901", noticeIssueKey: "LAB-99" }
                    : {}),
                },
              ]
            : [],
        ),
      },
      evidence,
    });
  }
  const client: Client = {
    async request<T>(
      name: string,
      payload?: Record<string, unknown>,
    ): Promise<T> {
      calls.push({ name, payload: structuredClone(payload) });
      if (name === "onsetCandidates")
        return { onsetCandidates: [], checkProposals: [] } as T;
      if (["holdLot", "signRelease", "draftNotice"].includes(name)) {
        if (flags.failContainment)
          throw new Error("The evidence changed. Reload before continuing.");
        const lotId = String(payload?.lotId);
        if (name === "holdLot") held.add(lotId);
        if (name === "signRelease") signed.add(lotId);
        if (name === "draftNotice") notices.add(lotId);
      }
      if (name === "previewAmendment")
        return compareAmendment(snapshot(), payload!.rows, new Map()) as T;
      if (name.endsWith("Snapshot") && flags.failRead)
        throw new Error("Jira permission denied. Check access and retry.");
      if (name.startsWith("save")) {
        if (flags.failSave)
          throw new Error(
            "Lab save interrupted. Reload and retry saving.",
          );
        if (payload?.revision !== snapshot().revision)
          throw new Error("The lab changed. Reload before saving.");
        if (name === "saveRecord") {
          const record = payload.record as LabRecord;
          records.find(
            (entry) =>
              entry.record.kind === record.kind &&
              entry.record.data.id === record.data.id,
          )!.record = structuredClone(record);
        } else {
          for (const row of payload.rows as Measurement[]) {
            const index = measurements.findIndex(
              (entry) => entry.id === row.id,
            );
            if (index < 0) measurements.push(row);
            else measurements[index] = row;
          }
        }
        version++;
      }
      return snapshot() as T;
    },
    async watch(onChange) {
      if (flags.failWatch) throw new Error("Realtime unavailable");
      watchers.add(onChange);
      return async () => {
        watchers.delete(onChange);
      };
    },
    async notify() {
      if (flags.failNotify) throw new Error("Realtime unavailable");
      watchers.forEach((notify) => notify());
    },
    async openIssue(key) {
      calls.push({ name: "openIssue", payload: { key } });
    },
    async openLab() {
      calls.push({ name: "openLab" });
    },
  };
  return {
    client,
    calls,
    flags,
    evidence,
    snapshot,
    watchers,
    externalChange: () => {
      version++;
      watchers.forEach((notify) => notify());
    },
  };
}

test("the mass-v3 issue leads through the Lab amendment and back to containment and the impact record", async () => {
  const app = fixture("mass-v3");
  let view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const initial = app.snapshot();
  const initialReport = initial.report!;
  const journey = within(view.getByRole("navigation", { name: "Investigation" }));
  const beforeOpeningLab = app.calls.length;
  fireEvent.click(journey.getByRole("button", { name: "Edit lab" }));
  await waitFor(() =>
    assert.deepEqual(
      app.calls.slice(beforeOpeningLab).filter((call) => call.name === "openLab"),
      [{ name: "openLab" }],
    ),
  );
  view.unmount();

  view = await act(async () =>
    render(<App mode="lab" client={app.client} />),
  );
  const firstTab = await view.findByRole("tab", { name: "Look-back" });
  firstTab.focus();
  fireEvent.keyDown(firstTab, { key: "End" });
  assert.ok(document.activeElement === view.getByRole("tab", { name: "CSV import" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: {
      value: [
        "id,instrumentId,at,value,lot",
        "GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100015,GP-26Q2",
        "GP-BAL01-20,BAL-01,2026-10-22T09:00:00.000Z,100034,GP-26Q4",
      ].join("\n"),
    },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  await view.findByRole("heading", { name: "Saved evidence vs Proposed evidence" });
  assert.equal(app.snapshot().report!.hash, initialReport.hash);
  assert.equal(app.calls.some((call) => call.name === "saveMeasurements"), false);
  const importButton = view.getByRole("button", { name: "Import 2 measurements" });
  importButton.focus();
  fireEvent.click(importButton);
  const returnButton = await view.findByRole("button", { name: "Return to failed calibration" });
  await waitFor(() =>
    assert(
      document.activeElement === returnButton,
      "Focus should continue at the saved amendment's return action",
    ),
  );
  await act(async () => app.watchers.forEach((onChange) => onChange()));
  assert.ok(view.getByRole("button", { name: "Return to failed calibration" }) === returnButton);
  assert.ok(document.activeElement === returnButton);
  const beforeOpeningCalibration = app.calls.length;
  fireEvent.click(returnButton);
  await waitFor(() =>
    assert.deepEqual(
      app.calls.slice(beforeOpeningCalibration).filter((call) => call.name === "openIssue"),
      [{ name: "openIssue", payload: { key: initial.failures[0].issueKey } }],
    ),
  );
  assert.deepEqual(app.snapshot().report!.counts, initialReport.counts);
  assert.notEqual(app.snapshot().report!.hash, initialReport.hash);
  view.unmount();

  view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  const containment = await view.findByRole("link", { name: "Review containment" });
  const destination = document.getElementById((containment as HTMLAnchorElement).hash.slice(1));
  assert.equal(destination?.textContent, "Lots and customers");
  assert.equal(destination.getAttribute("tabindex"), "-1");
  destination.focus();
  assert.ok(document.activeElement === destination);
  const hold = view.getByRole("button", { name: "Hold lot GP-26Q4" });
  const revision = app.snapshot().revision;
  fireEvent.click(hold);
  await view.findByText("Held · awaiting second-person approval");
  assert.deepEqual(app.calls.find((call) => call.name === "holdLot")?.payload, {
    lotId: "GP-26Q4",
    hash: app.snapshot().report!.hash,
    revision,
  });
  const impact = view.getByRole("link", { name: "Impact record" }) as HTMLAnchorElement;
  const impactDestination = document.getElementById(impact.hash.slice(1));
  assert.equal(impactDestination?.textContent, "Impact assessment record");
  assert.equal(impactDestination.getAttribute("tabindex"), "-1");
  impactDestination.focus();
  assert.ok(document.activeElement === impactDestination);
  const summary = view.getByText("Show the record");
  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  await view.findByRole("heading", { name: "Impact assessment record: REF-100G" });
  const recordTables = details.querySelectorAll("table");
  assert.equal(recordTables.length, 2);
  for (const table of recordTables) {
    const headings = [...table.querySelectorAll("thead th")].map((cell) => cell.textContent);
    for (const row of table.querySelectorAll<HTMLTableRowElement>("tbody tr"))
      [...row.cells].forEach((cell, index) => {
        if (cell.tagName === "TD") assert.equal(cell.dataset.label, headings[index]);
      });
  }
  summary.focus();
  fireEvent.keyDown(summary, { key: "Escape" });
  assert.equal(details.open, false);
  assert.ok(document.activeElement === summary);
});

test("Review containment scrolls the Lots and customers heading into view every time", async () => {
  const app = fixture("mass-v3");
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (options?: unknown) => void;
  };
  const originalScroll = proto.scrollIntoView;
  const scrolled: { node: Element; options?: unknown }[] = [];
  proto.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ node: this, options });
  };
  try {
    const view = render(<App mode="panel" client={app.client} />);
    const link = await view.findByRole("link", { name: "Review containment" });
    const lots = view.getByRole("heading", { name: "Lots and customers" });
    const checkHeading = view.getByRole("heading", { name: "Control chart" });
    assert.ok(view.container.querySelector(".anchor-space") === null, "no spacer is rendered");
    const focusCalls: (FocusOptions | undefined)[] = [];
    const focus = lots.focus.bind(lots);
    lots.focus = (options?: FocusOptions) => {
      focusCalls.push(options);
      focus(options);
    };
    fireEvent.click(link);
    assert.equal(scrolled.length, 1);
    assert.ok(scrolled[0].node === lots);
    assert.equal(scrolled[0].node === checkHeading, false);
    assert.deepEqual(scrolled[0].options, { block: "start" });
    assert.deepEqual(focusCalls, [{ preventScroll: true }]);
    assert.ok(document.activeElement === lots);
    assert.equal(dom.window.location.hash, "#containment");
    fireEvent.click(link);
    assert.equal(scrolled.length, 2);
    assert.ok(scrolled[1].node === lots);
    assert.deepEqual(scrolled[1].options, { block: "start" });
    assert.ok(view.container.querySelector(".anchor-space") === null, "no spacer returns");
  } finally {
    if (originalScroll) proto.scrollIntoView = originalScroll;
    else delete proto.scrollIntoView;
    dom.window.history.replaceState(null, "", "/");
  }
});

const CHECK_PROPOSAL = {
  issueId: "19991",
  issueKey: "LAB-CHK1",
  hash: "a".repeat(64),
  accepted: false,
  proposal: {
    instrumentId: "BAL-01",
    referenceId: "REF-B",
    at: "2026-11-18T10:00:00.000Z",
    value: 0.2,
    U: 0.1,
    k: 2,
    lower: -1,
    upper: 1,
    point: 100000,
    source: "Fictional virtual bench reading",
  },
};
const ONSET_CANDIDATE = {
  issueKey: "LAB-EVT1",
  date: "2026-07-14T09:00:00.000Z",
  summary: "An adhesive asset label was applied to REF-100G.",
  dateSource: "asfound-event",
  source: "jira-link",
};
function linkedContext(source: string) {
  return {
    onsetCandidates: [ONSET_CANDIDATE],
    checkProposals: [
      { ...CHECK_PROPOSAL, proposal: { ...CHECK_PROPOSAL.proposal, source } },
    ],
  };
}

test("a panel refresh keeps the proposed checks rendered and disables stale actions until the context reply lands", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let deferContext = false;
  let contextReads = 0;
  const pendingContexts: (() => void)[] = [];
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "onsetCandidates") {
      contextReads += 1;
      if (deferContext) {
        deferContext = false;
        await new Promise<void>((resolve) => pendingContexts.push(resolve));
      }
      return linkedContext(
        contextReads > 1 ? "Refreshed bench reading" : "Fictional virtual bench reading",
      ) as T;
    }
    return request<T>(name, payload);
  };
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const accept = await view.findByRole("button", { name: "Accept check LAB-CHK1" }) as HTMLButtonElement;
  const pin = await view.findByRole("button", { name: "Pin onset to LAB-EVT1" }) as HTMLButtonElement;
  const article = accept.closest("article")!;
  const text = article.textContent!;
  assert.match(text, /reference REF-B · source: Fictional virtual bench reading/);
  const proposals = accept.closest("section")!;
  assert.equal(proposals.getAttribute("aria-busy"), "false");
  assert.equal(accept.disabled, false);
  assert.equal(pin.disabled, false);
  assert.ok(view.queryByText("Loading linked context and proposed checks…") === null);
  assert.equal(contextReads, 1);

  deferContext = true;
  fireEvent.click(view.getByRole("button", { name: "Hold lot GP-26Q4" }));
  await view.findByText("Held · awaiting second-person approval");
  await waitFor(() => {
    assert.equal(pendingContexts.length, 1);
    assert.equal(
      view.getByRole("heading", { name: "Proposed checks" }).closest("section")!.getAttribute("aria-busy"),
      "true",
    );
  });

  // Before the context reply lands, nothing above Lots and customers collapses.
  assert.ok(view.queryByText("Loading linked context and proposed checks…") === null);
  assert.ok(article.isConnected, "the proposed checks article stays mounted");
  assert.equal(article.textContent, text, "the proposed checks content is unchanged");
  assert.ok(view.getByRole("button", { name: "Accept check LAB-CHK1" }) === accept);
  assert.equal(accept.disabled, true, "Accept waits for fresh context");
  assert.equal(pin.disabled, true, "Pin waits for fresh context");
  const propose = view.getByRole("button", { name: "Propose LAB-EVT1 as the saved onset" }) as HTMLButtonElement;
  assert.equal(propose.disabled, true, "Propose waits for fresh context");

  await act(async () => {
    for (const resolve of pendingContexts.splice(0)) resolve();
  });
  await waitFor(() => assert.match(article.textContent!, /source: Refreshed bench reading/));
  assert.equal(proposals.getAttribute("aria-busy"), "false");
  assert.ok(view.queryByText("Loading linked context and proposed checks…") === null);
  assert.equal((view.getByRole("button", { name: "Accept check LAB-CHK1" }) as HTMLButtonElement).disabled, false);
  assert.equal((view.getByRole("button", { name: "Pin onset to LAB-EVT1" }) as HTMLButtonElement).disabled, false);
  assert.equal((view.getByRole("button", { name: "Propose LAB-EVT1 as the saved onset" }) as HTMLButtonElement).disabled, false);
});

test("Review containment keeps the Lots and customers heading as its target while the linked context refreshes", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let deferContext = false;
  let contextReads = 0;
  const pendingContexts: (() => void)[] = [];
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "onsetCandidates") {
      contextReads += 1;
      if (deferContext) {
        deferContext = false;
        await new Promise<void>((resolve) => pendingContexts.push(resolve));
      }
      return linkedContext(
        contextReads > 1 ? "Refreshed bench reading" : "Fictional virtual bench reading",
      ) as T;
    }
    return request<T>(name, payload);
  };
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (options?: unknown) => void;
  };
  const originalScroll = proto.scrollIntoView;
  const scrolled: { node: Element; options?: unknown }[] = [];
  proto.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ node: this, options });
  };
  try {
    const view = render(<App mode="panel" client={app.client} />);
    const heading = await view.findByRole("heading", { name: "Lots and customers" });
    const accept = await view.findByRole("button", { name: "Accept check LAB-CHK1" });
    const article = accept.closest("article")!;
    const aboveHeading = () => {
      const all = [...view.container.querySelectorAll("*")];
      return all.slice(0, all.indexOf(heading)).length;
    };
    deferContext = true;
    fireEvent.click(view.getByRole("button", { name: "Hold lot GP-26Q4" }));
    await view.findByText("Held · awaiting second-person approval");
    await waitFor(() => {
      assert.equal(pendingContexts.length, 1);
      assert.equal(
        view.getByRole("heading", { name: "Proposed checks" }).closest("section")!.getAttribute("aria-busy"),
        "true",
      );
    });
    const pendingCount = aboveHeading();
    fireEvent.click(view.getByRole("link", { name: "Review containment" }));
    assert.ok(scrolled.length > 0);
    assert.ok(scrolled.at(-1)!.node === heading, "Review containment targets the Lots and customers heading");
    assert.deepEqual(scrolled.at(-1)!.options, { block: "start" });
    assert.ok(document.activeElement === heading);
    assert.equal(dom.window.location.hash, "#containment");
    assert.ok(article.isConnected);
    assert.ok(view.queryByText("Loading linked context and proposed checks…") === null);
    assert.equal(aboveHeading(), pendingCount, "nothing above the heading changes while the context is pending");
    const scrollsAtClick = scrolled.length;
    await act(async () => {
      for (const resolve of pendingContexts.splice(0)) resolve();
    });
    await waitFor(() => assert.match(article.textContent!, /source: Refreshed bench reading/));
    assert.equal(
      view.getByRole("heading", { name: "Proposed checks" }).closest("section")!.getAttribute("aria-busy"),
      "false",
    );
    assert.ok(view.queryByText("Loading linked context and proposed checks…") === null);
    assert.ok(heading.isConnected);
    assert.ok(article.isConnected, "the landed context replaces content in place");
    assert.equal(aboveHeading(), pendingCount, "the landed context leaves the elements above the heading in place");
    assert.equal(scrolled.length, scrollsAtClick);
    assert.ok(scrolled.at(-1)!.node === heading, "the heading is still the scroll target after the context lands");
    assert.ok(document.activeElement === heading);
  } finally {
    if (originalScroll) proto.scrollIntoView = originalScroll;
    else delete proto.scrollIntoView;
    dom.window.history.replaceState(null, "", "/");
  }
});

test("lot buttons in Lots and customers name the lot they open and keep the visible lot id", () => {
  const app = fixture("mass-v3");
  const opened: string[] = [];
  const data = app.snapshot();
  const view = render(
    <Panel data={data} openIssue={(key) => opened.push(key)} />,
  );
  const section = view.getByRole("heading", { name: "Lots and customers" }).closest("section")!;
  for (const lot of ["GP-26Q1", "GP-26Q2", "GP-26Q3", "GP-26Q4"]) {
    const button = within(section).getByRole("button", { name: `Open lot ${lot}` });
    assert.ok(button.textContent!.includes(lot), "the accessible name keeps the visible lot id");
  }
  fireEvent.click(within(section).getByRole("button", { name: "Open lot GP-26Q2" }));
  const mapped = data.records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q2",
  )!;
  assert.deepEqual(opened, [mapped.issueKey]);
});

test("first-three-minute styles keep strip bars at 3:1, non-colour selection cues and legible disabled controls", () => {
  const css = readFileSync(new URL("../../../../ui/src/styles.css", import.meta.url), "utf8");
  const adminCss = readFileSync(new URL("../../../../static/admin.css", import.meta.url), "utf8");
  const bar = css.match(/\.strip-bar\s*\{([^}]*)\}/)![1];
  assert.doesNotMatch(bar, /opacity\s*:/);
  assert.match(bar, /border:\s*1px solid currentColor/);
  assert.match(
    css,
    /button:disabled,\s*button\[aria-disabled="true"\],\s*fieldset:disabled button\s*\{[^}]*opacity:\s*0?\.7\b/,
  );
  assert.match(
    adminCss,
    /button:disabled,\s*select:disabled,\s*input:disabled,\s*textarea:disabled\s*\{[^}]*opacity:\s*0?\.7\b/,
  );
  const tokens = (block: string) =>
    Object.fromEntries(
      [...block.matchAll(/--fallback-([a-z-]+):\s*(#[0-9a-f]{3,6})/gi)].map(([, name, hex]) => [name, hex]),
    ) as Record<string, string>;
  const light = tokens(css.match(/:root\s*\{([^}]*)\}/)![1]);
  const dark = tokens(css.match(/html\[data-color-mode="dark"\]\s*\{([^}]*)\}/)![1]);
  const rgb = (hex: string) => {
    const full = hex.length === 4
      ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
      : hex;
    return [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16));
  };
  const luminance = (value: number[]) => {
    const [r, g, b] = value.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => {
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  for (const [palette, name] of [[light, "light"], [dark, "dark"]] as const) {
    const background = rgb(palette.selected);
    for (const role of ["success", "danger", "warning"]) {
      const measure = ratio(rgb(palette[role]), background);
      assert.ok(measure >= 3, `${name} ${role} strip bar contrast ${measure.toFixed(2)}`);
    }
  }
  for (const cue of [
    /\.walkthrough li\[aria-current="step"\]\s*\{[^}]*border-inline-start:\s*4px solid var\(--ink\)[^}]*font-weight:\s*600/s,
    /\.onset label\.selected\s*\{[^}]*border-inline-start:\s*3px solid var\(--ink\)[^}]*font-weight:\s*600/s,
    /\.model-table tr\.explored > \*\s*\{[^}]*font-weight:\s*600/s,
    /\.model-table tr\.explored > :first-child\s*\{[^}]*box-shadow:\s*inset 4px 0 0 var\(--ink\)/s,
    /\.strip-row\.explored\s*\{[^}]*border-inline-start:\s*4px solid var\(--ink\)[^}]*font-weight:\s*600/s,
    /\.record-kinds \[aria-pressed="true"\]\s*\{[^}]*box-shadow:\s*inset 0 -3px 0 var\(--ink\)/s,
    /\.case-list button\[aria-pressed="true"\]\s*\{[^}]*box-shadow:\s*inset 0 -3px 0 var\(--ink\)/s,
    /\.amend-list button\[aria-pressed="true"\]\s*\{[^}]*box-shadow:\s*inset 3px 0 0 var\(--ink\)/s,
    /\.measurement-dot\[aria-pressed="true"\]\s*\{[^}]*border:\s*2px solid var\(--ink\)/s,
    /\.candidate-marker\[aria-pressed="true"\]\s*\{[^}]*border:\s*2px solid var\(--ink\)/s,
    /\.challenge-option\.selected\s*\{[^}]*border-inline-start:\s*3px solid var\(--ink\)[^}]*font-weight:\s*600/s,
  ])
    assert.match(css, cue);
});

test("narrow layouts keep the key wide containers inside the page and clear the explored row bar", async () => {
  const css = readFileSync(new URL("../../../../ui/src/styles.css", import.meta.url), "utf8");
  const explored = css.match(/\.model-table tr\.explored > :first-child\s*\{([^}]*)\}/);
  assert.ok(explored, "missing .model-table tr.explored > :first-child rule");
  const bar = explored[1].match(/box-shadow:\s*inset\s+(\d+)px\s+0\s+0/);
  assert.ok(bar, "missing the explored row selection bar");
  const padding = explored[1].match(/padding-left:\s*(\d+)px/);
  assert.ok(padding, "the explored row first cell needs left padding so the bar does not cover its text");
  assert.ok(Number(padding[1]) >= Number(bar[1]), "left padding must clear the inset selection bar");
  const scroll = css.match(/\.table-scroll\s*\{([^}]*)\}/);
  assert.ok(scroll && /overflow-x:\s*auto/.test(scroll[1]), "missing the horizontal scroll wrapper");
  const chart650 = css.match(/@media \(max-width: 650px\) \{([\s\S]*?)\n\}/);
  assert.ok(chart650 && /\.control-chart text\s*\{[^}]*font-size:\s*16px/.test(chart650[1]), "control chart labels scale up to 16 px at or below 650 px");
  const chart480 = css.match(/@media \(max-width: 480px\) \{([\s\S]*?)\n\}/);
  assert.ok(chart480 && /\.control-chart text\s*\{[^}]*font-size:\s*20px/.test(chart480[1]), "control chart labels scale up to 20 px at or below 480 px");
  assert.match(css, /\.lots-table tbody,\s*\.lots-table tr,\s*\.lots-table th,\s*\.lots-table td\s*\{\s*display: block;/);
  assert.match(css, /\.model-table tbody,\s*\.model-table tr,\s*\.model-table th,\s*\.model-table td \{\s*display: block;/);
  assert.match(css, /\.check-table tbody,[\s\S]*?\.ranking-table td \{\s*display: block;/);
  assert.match(css, /\.impact-document tbody,[\s\S]*?\.amendment-table td \{\s*display: block;/);
  const app = fixture("mass-v3");
  const view = render(<Panel data={app.snapshot()} openIssue={() => {}} />);
  const lots = view.container.querySelector("table.lots-table");
  assert.ok(lots && lots.closest("section"), "the lots table renders in its section");
  assert.ok(view.container.querySelector("table.model-table tr.explored"), "the explored model row renders");
  assert.ok(view.container.querySelector("table.check-table"), "the control chart readings table renders");
  assert.ok(view.container.querySelector(".control-chart svg"), "the control chart renders inside the figure");
  const region = view.getByRole("region", { name: "Impact assessment record" });
  fireEvent.click(within(region).getByText("Show the record"));
  await waitFor(() => assert.ok(region.querySelector("article.impact-document table"), "the impact record renders its tables"));
});

test("charts and timeline fit a 375 px viewport on first render before ResizeObserver reports", () => {
  const css = readFileSync(new URL("../../../../ui/src/styles.css", import.meta.url), "utf8");
  const adminCss = readFileSync(new URL("../../../../static/admin.css", import.meta.url), "utf8");
  const rule = (source: string, selector: string) => {
    const start = source.indexOf(`${selector} {`);
    assert.ok(start >= 0, `missing ${selector} rule`);
    const body = source.slice(start + selector.length + 2);
    const end = body.indexOf("}");
    assert.ok(end >= 0, `unterminated ${selector} rule`);
    return body.slice(0, end);
  };
  const chartSvg = rule(css, ".control-chart svg");
  assert.match(chartSvg, /width:\s*100%/);
  assert.match(chartSvg, /max-width:\s*min\(100%,\s*760px\)/);
  assert.match(chartSvg, /height:\s*auto/);
  for (const selector of [".timeline", ".timeline-track", ".interval-strip", ".strip-track", ".control-chart"]) {
    const declarations = rule(css, selector);
    assert.match(declarations, /max-width:\s*(?:100%|min\(100%,\s*\d+px\))/, `${selector} must cap width at the viewport`);
    for (const declared of declarations.matchAll(/(?<![-\w])(width|min-width)\s*:\s*([^;]+);/g))
      for (const px of declared[2].matchAll(/(\d+(?:\.\d+)?)px/g))
        assert.ok(Number(px[1]) <= 375, `${selector} hard-codes ${declared[0]} wider than 375 px`);
  }
  for (const [name, sheet] of [["styles.css", css], ["admin.css", adminCss]] as const)
    for (const declared of sheet.matchAll(/\.(?:control-chart|timeline|interval-strip|strip-track)[^{]*\{([^}]*)\}/g))
      for (const width of declared[1].matchAll(/(?<![-\w])(width|min-width)\s*:\s*([^;]+);/g))
        for (const px of width[2].matchAll(/(\d+(?:\.\d+)?)px/g))
          assert.ok(Number(px[1]) <= 375, `${name} gives a chart container a fixed width above 375 px`);
  const markup = [
    readFileSync(new URL("../../../../ui/src/Panel.tsx", import.meta.url), "utf8"),
    readFileSync(new URL("../../../../static/index.html", import.meta.url), "utf8"),
    readFileSync(new URL("../../../../ui/index.html", import.meta.url), "utf8"),
    readFileSync(new URL("../../../../ui/public/lookback.svg", import.meta.url), "utf8"),
  ].join("\n");
  const svgs = [...markup.matchAll(/<svg\b[^>]*>/g)].map((match) => match[0]);
  assert.ok(svgs.length >= 2, "the control chart and lookback SVGs are present");
  for (const svg of svgs) {
    assert.match(svg, /viewBox\s*=/, "every SVG scales through a viewBox");
    const width = svg.match(/\swidth\s*=\s*["'](\d+(?:\.\d+)?)/);
    if (width) assert.ok(Number(width[1]) <= 375, `SVG width attribute ${width[1]} exceeds 375 px`);
  }
  const originalObserver = globalThis.ResizeObserver;
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    configurable: true,
  });
  let view: ReturnType<typeof render> | undefined;
  try {
    const app = fixture("mass-v3");
    view = render(<Panel data={app.snapshot()} openIssue={() => {}} />);
  } finally {
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: originalObserver,
      configurable: true,
    });
  }
  assert.ok(view, "the panel renders");
  const markers = [
    ...view.container.querySelectorAll<HTMLElement>(".measurement-dot, .candidate-marker, .failure-marker"),
  ];
  assert.ok(markers.length > 0, "timeline markers render before ResizeObserver reports a size");
  for (const marker of markers) {
    const styleLeft = marker.style.left;
    assert.match(styleLeft, /%/, "timeline markers use a percentage of the track, not a measured pixel width");
    assert.doesNotMatch(styleLeft, /^\d+(?:\.\d+)?px$/, "timeline markers must not use a first-render pixel left");
    for (const px of styleLeft.matchAll(/(\d+(?:\.\d+)?)px/g))
      assert.ok(Number(px[1]) <= 375, `timeline marker offset ${px[0]} exceeds 375 px`);
  }
  const chart = view.container.querySelector(".control-chart svg")!;
  assert.ok(chart.getAttribute("viewBox"), "the control chart scales with its viewBox");
  assert.equal(chart.getAttribute("width"), null, "the control chart has no fixed pixel width attribute");
});

test("timeline lanes use the measured container width before ResizeObserver reports", () => {
  const app = fixture("mass-v3");
  const data = app.snapshot();
  const report = data.report;
  assert.ok(report, "the fixture has a look-back report");
  const originalObserver = globalThis.ResizeObserver;
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    configurable: true,
  });
  const descriptor = Object.getOwnPropertyDescriptor(
    dom.window.HTMLElement.prototype,
    "clientWidth",
  );
  Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 343,
  });
  let view: ReturnType<typeof render> | undefined;
  try {
    view = render(<Panel data={data} openIssue={() => {}} />);
  } finally {
    Object.defineProperty(globalThis, "ResizeObserver", {
      value: originalObserver,
      configurable: true,
    });
    if (descriptor)
      Object.defineProperty(dom.window.HTMLElement.prototype, "clientWidth", descriptor);
    else
      delete (dom.window.HTMLElement.prototype as { clientWidth?: unknown }).clientWidth;
  }
  assert.ok(view, "the panel renders");
  const times = report.results.map((row) => Date.parse(row.at));
  const from = Math.min(
    ...report.exposures.flatMap((entry) =>
      entry.from ? [Date.parse(entry.from)] : [],
    ),
    ...times,
    Date.parse(report.failure.at),
  );
  const to = Math.max(Date.parse(report.failure.at), ...times);
  const share = (time: number) => (time - from) / (to - from || 1);
  const instruments = [
    ...new Set(report.exposures.map((entry) => entry.instrumentId)),
  ];
  const tracks = [
    ...view.container.querySelectorAll<HTMLElement>(".timeline-instrument"),
  ];
  assert.equal(tracks.length, instruments.length, "one timeline track per instrument");
  instruments.forEach((id, index) => {
    const rows = report.results
      .filter((row) => row.instrumentId === id)
      .sort(
        (a, b) =>
          Date.parse(a.at) - Date.parse(b.at) ||
          a.measurementId.localeCompare(b.measurementId),
      );
    const lanes: number[] = [];
    const expected = rows.map((row) => {
      const x = share(Date.parse(row.at)) * (343 - 44);
      let lane = lanes.findIndex((last) => x - last >= 44);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = x;
      return `${lane * 44}px`;
    });
    const dots = [
      ...tracks[index].querySelectorAll<HTMLElement>(".measurement-dot"),
    ];
    assert.deepEqual(
      dots.map((dot) => dot.style.top),
      expected,
      `${id} lanes match lanes computed for the measured 343 px width`,
    );
  });
});

test("the panel verdict counts come first, then the measurement and scope totals from the sample", () => {
  const app = fixture("mass-v3");
  const data = app.snapshot();
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const counts = view.container.querySelector(".verdict-counts")!;
  const text = counts.textContent!.replace(/\s+/g, " ").trim();
  assert.equal(data.lab.measurements.length, 71);
  assert.equal(data.report!.results.length, 65);
  assert.match(text, /71 measurements, 65 in scope\.$/);
  assert.deepEqual(
    [...counts.querySelectorAll("span")].map((span) => span.textContent!.replace(/\s+/g, " ").trim()),
    ["49 still conforms", "8 now fails", "8 indeterminate", "71 measurements, 65 in scope."],
  );
  const terms = counts.nextElementSibling!.textContent!;
  assert.match(terms, /Indeterminate: too close to the limit to call\./);
  assert.match(terms, /Saved policy, Step change: we assume the fault appeared all at once, right after the last good check\./);
  view.unmount();

  const other = fixture();
  const otherData = other.snapshot();
  const otherView = render(<Panel data={otherData} openIssue={() => {}} />);
  assert.equal(
    otherView.container.querySelector(".verdict-counts .scope")!.textContent!.replace(/\s+/g, " ").trim(),
    `${otherData.lab.measurements.length} measurements, ${otherData.report!.results.length} in scope.`,
    "the measurement and scope counts come from the loaded lab and report",
  );
});

test("the impact strip repeats the page's own counts and lot dates keep their exact time", () => {
  const app = fixture("mass-v3");
  const data = app.snapshot();
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const strip = view.getByRole("list", { name: "What the failure reaches" });
  assert.deepEqual(
    [...strip.querySelectorAll("li")].map((step) => step.textContent),
    ["REF-100G failed calibration", "65 readings in scope", "16 results to review", "3 lots flagged", "2 shipped customers in review"],
  );
  const table = view.container.querySelector(".lots-table")!;
  assert.doesNotMatch(table.textContent!, /\d{4}-\d\d-\d\dT/);
  const onset = data.report!.lotOnsets![0];
  const time = table.querySelector(`tr[data-lot-id="${onset.lot}"] time`)!;
  assert.equal(time.getAttribute("datetime"), onset.unaffectedAfter);
  assert.equal(time.getAttribute("title"), onset.unaffectedAfter);
});

test("the consequence headline names the review count, shipped customers and unshipped lot above the counts", async () => {
  const app = fixture("mass-v3");
  const view = render(<App mode="panel" client={app.client} />);
  const heading = await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const headline = view.container.querySelector(".consequence")!;
  assert.equal(
    headline.textContent,
    "16 results need review. Shipped to Fictional Customer B (lot GP-26Q2) and Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, 7 results.",
  );
  assert.equal(headline.querySelector("strong")!.textContent, "16 results need review.");
  const following = dom.window.Node.DOCUMENT_POSITION_FOLLOWING;
  assert.ok(heading.compareDocumentPosition(headline) & following, "the headline follows the look-back heading");
  assert.ok(headline.compareDocumentPosition(view.container.querySelector(".verdict-counts")!) & following, "the counts follow the headline");
  const report = app.snapshot().report!;
  assert.equal(headline.textContent!.startsWith(`${report.results.filter((row) => row.overall === "now fails" || row.overall === "indeterminate").length} results`), true);
});

test("the first screen answers what failed, what it means and what to do next before the walkthrough, lots and analysis", async () => {
  const app = fixture("mass-v3");
  const view = render(<App mode="panel" client={app.client} />);
  const heading = await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const header = heading.closest("header")!;
  assert.equal(
    header.querySelector(".opener")!.textContent,
    "REF-100G failed calibration on 18 Nov 2026: it was off by 80 mg. Readings that relied on it since its last calibration may carry that error.",
  );
  const link = view.getByRole("link", { name: "Review containment" });
  assert.ok(header.contains(link), "the next action sits in the first answer");
  const order = [
    heading,
    header.querySelector(".opener")!,
    header.querySelector(".consequence")!,
    header.querySelector(".verdict-counts")!,
    view.getByRole("heading", { name: "What to do next" }),
    link,
    view.getByRole("region", { name: "Guided walkthrough" }),
    view.getByRole("heading", { name: "Lots and customers" }),
    view.getByRole("heading", { name: "When did the fault begin?" }),
    view.getByRole("heading", { name: "Traceability chain" }),
    view.getByRole("heading", { name: "Measurement timeline" }),
  ];
  for (let index = 1; index < order.length; index++)
    assert.ok(
      order[index - 1].compareDocumentPosition(order[index]) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING,
      `${order[index].textContent} comes after ${order[index - 1].textContent}`,
    );
});

test("Show the detail is a closed native disclosure per area and hides no safety line", async () => {
  const app = fixture("mass-v3");
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const details = [...view.container.querySelectorAll<HTMLDetailsElement>("details.detail")];
  assert.equal(details.length, 2, "one for the summary and one for the selected measurement");
  for (const entry of details) {
    assert.equal(entry.open, false);
    assert.match(entry.querySelector(":scope > summary")!.textContent!, /^Show the detail: /);
  }
  // Everything that left the first screen is still there.
  assert.ok(details[0].querySelector(".model-agreement"));
  assert.ok(details[0].querySelector(".glossary"));
  assert.match(details[0].textContent!, /as-found 80 ± 0\.1 mg · k = 2/);
  assert.ok(details[1].querySelector(".formula"));
  assert.ok(details[1].querySelector(".model-table"));
  // Refusals, outdated evidence, required people and actions stay in the open.
  const closed = [...view.container.querySelectorAll("details")];
  for (const line of view.container.querySelectorAll(
    ".next-action, .gate, .gate-reason, .decision-headline, .decision-escalation, .fixture-note, .saved-onset, .onset-proposal, .lots-table button",
  ))
    assert.ok(!closed.some((entry) => entry.contains(line)), `${line.textContent} is not behind a disclosure`);
  assert.ok(view.container.querySelector(".next-action"));
  // Only the two uncertainty notes are inside, and the advisory has a visible line outside.
  const inside = [...view.container.querySelectorAll('[role="note"], .advisory')]
    .filter((note) => closed.some((entry) => entry.contains(note)))
    .map((note) => note.getAttribute("aria-label"));
  assert.deepEqual(inside, ["Uncertainty advisory", "Resolution note"]);
  const line = view.container.querySelector("header.failure-heading .uncertainty-line")!;
  assert.match(line.textContent!, /^Uncertainty advisory: .*This changes no verdict\. See Show the detail\.$/);
  assert.ok(line.closest("details") === null);
});

test("the header's words for the window, the policy and indeterminate hold for every policy and history", () => {
  const app = fixture("mass-v3");
  const base = app.snapshot();
  const calibration = base.lab.calibrations.find(({ id }) => id === base.calibrationId)!;
  const show = (lab: typeof base.lab, policy: (typeof MODELS)[number]) => {
    const report = reportForCalibration(lab, calibration, policy);
    const view = render(<Panel data={{ ...base, lab, report, settings: { ...base.settings, policy } }} openIssue={() => {}} />);
    const text = (selector: string) =>
      view.container.querySelector(selector)!.textContent!.replace(/\s+/g, " ").trim();
    const shown = { report, opener: text(".opener"), terms: text(".terms") };
    view.unmount();
    return shown;
  };
  const close = "Indeterminate: too close to the limit to call.";
  const either = "Indeterminate: the corrected value is too close to the limit, or the answer depends on when the fault began.";
  assert.ok(show(base.lab, "step").terms.startsWith(close));
  const gradual = show(base.lab, "linear");
  assert.ok(gradual.report.results.some((row) => row.overall === "indeterminate" && row.models.linear.verdict === "conforms"));
  assert.ok(gradual.terms.startsWith(either));
  for (const policy of MODELS) {
    const { report, terms } = show(base.lab, policy);
    const byTiming = policy === "bounded" || report.results.some((row) => row.overall === "indeterminate" && row.models[policy].verdict !== "indeterminate");
    assert.ok(terms.startsWith(byTiming ? either : close), `${policy}: ${terms}`);
  }

  // Nothing on record for the failed standard before its failure.
  const id = calibration.instrumentId;
  const bare = {
    ...base.lab,
    calibrations: base.lab.calibrations.filter((row) => row.instrumentId !== id || row.id === calibration.id),
    checks: base.lab.checks?.filter((row) => row.instrumentId !== id),
  };
  const step = show(bare, "step");
  assert.equal(step.report.exposures[0].from, null);
  assert.match(step.opener, /No earlier calibration is on record, so every earlier reading that relied on it may carry that error\.$/);
  assert.match(step.terms, /Saved policy, Step change: we assume the error was present in every earlier reading\.$/);
  assert.match(show(bare, "bounded").terms, /Unknown timing: we assume the fault could have begun at any earlier time\.$/);
});

test("the panel's review rule is the engine's flagged rule for every sample result", () => {
  for (const id of Object.keys(SAMPLES) as SampleId[]) {
    const sample = SAMPLES[id];
    const records = sampleRecords(sample);
    const failure = records.find((record) => record.data.id === sample.failureId);
    assert.ok(failure?.kind === "calibration");
    for (const policy of MODELS) {
      const report = reportForCalibration(sample.lab(), failure.data, policy);
      for (const row of report.results) assert.equal(needsReview(row), flagged(row), `${id} ${policy} ${row.measurementId}`);
      for (const overall of ["not accepted at release"] as const)
        for (const madeWorse of [true, false])
          assert.equal(needsReview({ ...report.results[0], overall, madeWorse }), flagged({ ...report.results[0], overall, madeWorse }));
    }
  }
});
test("the consequence headline states a clean look-back plainly", () => {
  const app = fixture("mass-v3");
  const data = app.snapshot();
  const report = data.report!;
  const clean = {
    ...data,
    report: {
      ...report,
      results: report.results.map((row) => ({ ...row, overall: "still conforms" as const })),
      customers: [],
      held: [],
    },
  };
  const view = render(<Panel data={clean} openIssue={() => {}} />);
  assert.equal(
    view.container.querySelector(".consequence")!.textContent,
    "No result needs review under the saved policy.",
  );
});

test("the arithmetic and interval strip open on the first undecided result", async () => {
  const app = fixture("mass-v3");
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const first = app.snapshot().report!.results.find((row) => row.overall === "indeterminate")!;
  const arithmetic = view.getByRole("region", { name: first.measurementId });
  assert(arithmetic.querySelector(".interval-strip"));
  assert.match(arithmetic.textContent!, /indeterminate/);
});
test("the corrected export is the published two-row CSV, built from the sample's own rows", () => {
  const numbers = readFileSync(new URL("../../../../../docs/numbers.md", import.meta.url), "utf8");
  const published = /## Corrected export[\s\S]*?```csv\n([\s\S]*?)```/.exec(numbers)![1].trim();
  const lab = SAMPLES["mass-v3"].lab();
  assert.equal(correctedExport(lab), published);
  assert.equal(correctedExport(SAMPLES["mass-v2"].lab()), undefined);
  const corrected = {
    ...lab,
    measurements: lab.measurements.map((row) =>
      row.id === "GP-BAL01-03" ? { ...row, value: 100015 } : row.id === "GP-BAL01-20" ? { ...row, value: 100034 } : row,
    ),
  };
  assert.equal(correctedExport(corrected), undefined);
});

test("Load corrected export fills the CSV import and previews without writing", async () => {
  const app = fixture("mass-v3");
  const view = await act(async () =>
    render(<App mode="lab" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  const load = view.getByRole("button", { name: "Load corrected export" });
  load.focus();
  fireEvent.click(load);
  const contents = view.getByLabelText("CSV contents") as HTMLTextAreaElement;
  assert.equal(contents.value, correctedExport(app.snapshot().lab));
  assert.ok(document.activeElement === view.getByRole("button", { name: "Preview import" }));
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  await view.findByRole("heading", { name: "Saved evidence vs Proposed evidence" });
  assert.equal(app.calls.some((call) => call.name === "saveMeasurements"), false);
  cleanup();
  const other = fixture();
  const plain = await act(async () =>
    render(<App mode="lab" client={other.client} />),
  );
  fireEvent.click(await plain.findByRole("tab", { name: "CSV import" }));
  assert.ok(plain.queryByRole("button", { name: "Load corrected export" }) === null);
});

test("the saved-onset corrected export matches the documented BAL-03 pair and moves review into the held lot", () => {
  const numbers = readFileSync(new URL("../../../../../docs/numbers.md", import.meta.url), "utf8");
  const published = /## Saved-onset amendment[\s\S]*?```csv\n([\s\S]*?)```/.exec(numbers)![1].trim();
  const sample = SAMPLES["mass-v3"];
  const lab = fixture("mass-v3").snapshot().lab;
  const failure = lab.calibrations.find((row) => row.id === sample.failureId)! as OnsetCalibration;
  failure.savedOnset = {
    date: "2026-07-14T09:00:00.000Z",
    issueId: "40001",
    issueKey: "LAB-EVT1",
    proposedBy: "asfound-fixture-technician",
    approvedBy: "fictional-approver",
  };
  assert.equal(correctedExport(lab), published);
  const before = reportForCalibration(lab, failure, "step");
  const rows = parseMeasurementCsv(published, sampleRecords(sample));
  lab.measurements = lab.measurements.map((row) => rows.find((amended) => amended.id === row.id) ?? row);
  const after = reportForCalibration(lab, failure, "step");
  assert.deepEqual(after.counts, before.counts);
  assert.equal(after.results.filter(flagged).length, 11);
  for (const [lot, was, now] of [["GP-26Q3", 5, 4], ["GP-26Q4", 6, 7]] as const) {
    assert.equal(before.results.filter((row) => row.lot === lot && flagged(row)).length, was);
    assert.equal(after.results.filter((row) => row.lot === lot && flagged(row)).length, now);
  }
  assert.equal(correctedExport(lab), undefined);
});

test("the corrected export refuses edited sample readings and alternate saved onsets", () => {
  for (const saved of [false, true]) {
    const lab = fixture("mass-v3").snapshot().lab;
    const failure = lab.calibrations.find((row) => row.id === SAMPLES["mass-v3"].failureId)! as OnsetCalibration;
    if (saved)
      failure.savedOnset = {
        date: "2026-07-14T09:00:00.000Z", issueId: "40001", issueKey: "LAB-EVT1",
        proposedBy: "asfound-fixture-technician", approvedBy: "fictional-approver",
      };
    const id = saved ? "GP-BAL03-03" : "GP-BAL01-03";
    lab.measurements.find((row) => row.id === id)!.value += 1;
    assert.equal(correctedExport(lab), undefined, "a manual reading must survive the sample loader");
  }
  const lab = fixture("mass-v3").snapshot().lab;
  const failure = lab.calibrations.find((row) => row.id === SAMPLES["mass-v3"].failureId)! as OnsetCalibration;
  failure.savedOnset = {
    date: "2026-08-03T09:00:00.000Z", issueId: "40002", issueKey: "LAB-EVT2",
    proposedBy: "fictional-proposer", approvedBy: "fictional-approver",
  };
  assert.equal(correctedExport(lab), undefined);
});

test("Load corrected export uses BAL-03 after saving the onset and keeps focus on Preview import", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const value = await request<T>(name, payload);
    if (name === "labSnapshot") {
      const data = value as PanelData;
      const calibration = data.lab.calibrations.find((row) => row.id === SAMPLES["mass-v3"].failureId)! as OnsetCalibration;
      calibration.savedOnset = {
        date: "2026-07-14T09:00:00.000Z",
        issueId: "40001",
        issueKey: "LAB-EVT1",
        proposedBy: "asfound-fixture-technician",
        approvedBy: "fictional-approver",
      };
    }
    return value;
  };
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  fireEvent.click(view.getByRole("button", { name: "Load corrected export" }));
  const contents = view.getByLabelText("CSV contents") as HTMLTextAreaElement;
  assert.match(contents.value, /GP-BAL03-03,BAL-03/);
  assert.match(contents.value, /GP-BAL03-06,BAL-03/);
  assert.ok(document.activeElement === view.getByRole("button", { name: "Preview import" }));
  assert.equal(app.calls.some((call) => call.name === "saveMeasurements"), false);
});
test("a failed work-item handoff retries the same navigation without refreshing a dirty Lab", async () => {
  const app = fixture();
  const key = app.snapshot().failures[0].issueKey!;
  let finish: ((error?: Error) => void) | undefined;
  app.client.openIssue = (next) => {
    assert.equal(next, key);
    return new Promise<void>((resolve, reject) => {
      finish = (error) => (error ? reject(error) : resolve());
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  const draft = view.getByLabelText("CSV contents") as HTMLTextAreaElement;
  fireEvent.change(draft, { target: { value: "draft stays here" } });
  fireEvent.click(view.getByRole("button", { name: `Open ${key}` }));
  assert.match(view.getByRole("status").textContent!, /Opening .*…/);
  assert.ok(view.getByRole("status").closest('[aria-busy="true"]') === null);
  await act(async () => finish!(new Error("Jira navigation unavailable")));
  assert.match(view.getByRole("alert").textContent!, /Jira navigation unavailable/);
  const retry = view.getByRole("button", { name: "Retry opening work item" });
  retry.focus();
  fireEvent.click(retry);
  assert.ok(document.activeElement === retry);
  assert.equal(retry.getAttribute("aria-disabled"), "true");
  await act(async () => finish!(new Error("Jira navigation still unavailable")));
  assert.ok(document.activeElement === retry);
  assert.equal(retry.getAttribute("aria-disabled"), "false");
  fireEvent.click(retry);
  await act(async () => finish!());
  assert.ok(view.queryByRole("alert") === null);
  assert.equal(draft.value, "draft stays here");
  assert.equal(app.calls.filter((call) => call.name === "labSnapshot").length, 1);
});

test("retrying a Lab read cannot silently discard a newly edited CSV", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  app.flags.failRead = true;
  await act(async () => app.externalChange());
  const error = view.getByRole("alert");
  assert(within(error).getByRole("button", { name: "Retry" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: { value: "draft stays here" },
  });
  assert.ok(within(error).queryByRole("button", { name: "Retry" }) === null);
  assert(view.getByRole("button", { name: "Discard edits and refresh" }));
});

test("containment stays busy and announces synchronization until publication finishes", async () => {
  const app = fixture();
  let finish: (() => void) | undefined;
  app.client.notify = () => new Promise<void>((resolve) => { finish = resolve; });
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const lot = view.getByRole("rowheader", { name: "2292" }).closest("tr")!;
  const hold = within(lot).getByRole("button", { name: "Hold lot 2292" });
  hold.focus();
  fireEvent.click(hold);
  assert.match(view.getByRole("status").textContent!, /Placing hold/);
  assert.equal(hold.getAttribute("aria-disabled"), "true");
  assert.equal((hold as HTMLButtonElement).disabled, false);
  await view.findByText("Syncing live updates…");
  assert(view.getByRole("button", { name: "Refresh" }).hasAttribute("disabled"));
  fireEvent.click(view.getByRole("button", { name: "Edit lab" }));
  assert.equal(app.calls.some((call) => call.name === "openLab"), false);
  assert.ok(view.getByText("Syncing live updates…").closest('[aria-busy="true"]') === null);
  await act(async () => finish!());
  assert.match(view.getByRole("status").textContent!, /Lot held/);
  assert.ok(document.activeElement === view.getByRole("status"), "focus moves to the confirmation status");
  assert.equal(hold.getAttribute("aria-disabled"), "false");
});

test("a panel action keeps the acted lot row, disposition text and controls mounted until the refresh lands", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let defer = false;
  let finishSnapshot: (() => void) | undefined;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "panelSnapshot" && defer) {
      await new Promise<void>((resolve) => {
        finishSnapshot = resolve;
      });
    }
    const result = await request<T>(name, payload);
    if (name === "panelSnapshot") {
      const panel = result as unknown as PanelData;
      const state = panel.containment?.holds.find((entry) => entry.lotId === "GP-26Q4");
      if (state) state.gate = state.held ? "awaiting-approval" : "no-hold";
    }
    return result;
  };
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (options?: unknown) => void;
  };
  const originalScroll = proto.scrollIntoView;
  const scrolled: { node: Element; options?: unknown }[] = [];
  proto.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ node: this, options });
  };
  try {
    const view = render(<App mode="panel" client={app.client} />);
    const row = (await view.findByRole("rowheader", { name: "GP-26Q4" })).closest("tr")!;
    const disposition = () =>
      row.querySelector<HTMLTableCellElement>('td[data-label="Disposition"]')!
        .textContent!;
    const before = disposition();
    assert.match(before, /This flagged lot has no hold/);
    const hold = within(row).getByRole("button", { name: "Hold lot GP-26Q4" });
    hold.focus();
    defer = true;
    fireEvent.click(hold);
    await waitFor(() => assert.ok(finishSnapshot));
    const pendingRow = view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!;
    assert.ok(pendingRow === row, "the acted row is updated in place");
    assert.equal(disposition(), before, "the disposition text stays while the refresh is in flight");
    assert.ok(pendingRow.contains(hold), "the action button stays mounted");
    assert.equal(hold.getAttribute("aria-disabled"), "true");
    assert.equal(hold.hasAttribute("disabled"), false, "busy uses aria-disabled so focus stays");
    assert.ok(document.activeElement === hold);
    assert.equal(
      view.getByRole("region", { name: "Look-back content" }).getAttribute("aria-busy"),
      "true",
    );
    assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1);
    await act(async () => finishSnapshot!());
    await waitFor(() => assert.match(disposition(), /Held · awaiting second-person approval/));
    assert.ok(view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr") === row);
    assert.ok(pendingRow.contains(hold), "the same button node survives the refresh");
    assert.equal(hold.textContent, "Repair hold");
    const status = view.container.querySelector<HTMLElement>(".notebook-feedback p.status")!;
    assert.match(status.textContent!, /Lot held/);
    assert.ok(document.activeElement === status, "focus moves to the confirmation status after the refresh");
    assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1, "nothing is auto-clicked");
    assert.ok(
      scrolled.some(
        ({ node, options }) =>
          node === row &&
          (options as { block?: string } | undefined)?.block === "nearest",
      ),
      "the acted row is kept in view after the refresh",
    );
    assert.equal(
      view.getByRole("region", { name: "Look-back content" }).getAttribute("aria-busy"),
      "false",
    );
  } finally {
    if (originalScroll) proto.scrollIntoView = originalScroll;
    else delete proto.scrollIntoView;
  }
});

test("a realtime invalidation during the post-write refresh keeps the disposition text and row until the follow-up read lands", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  const deferred: (() => void)[] = [];
  let deferSnapshots = false;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "panelSnapshot" && deferSnapshots)
      await new Promise<void>((resolve) => deferred.push(resolve));
    return request<T>(name, payload);
  };
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (options?: unknown) => void;
  };
  const originalScroll = proto.scrollIntoView;
  const scrolled: { node: Element; options?: unknown }[] = [];
  proto.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ node: this, options });
  };
  try {
    const view = render(<App mode="panel" client={app.client} />);
    const row = (await view.findByRole("rowheader", { name: "GP-26Q4" })).closest("tr")!;
    const disposition = () =>
      row.querySelector<HTMLTableCellElement>('td[data-label="Disposition"]')!.textContent!;
    const before = disposition();
    deferSnapshots = true;
    fireEvent.click(within(row).getByRole("button", { name: "Hold lot GP-26Q4" }));
    await waitFor(() => assert.equal(deferred.length, 1));
    // A realtime update arrives while the post-write snapshot is still pending.
    await act(async () => app.watchers.forEach((onChange) => onChange()));
    assert.equal(disposition(), before);
    await act(async () => deferred.shift()!());
    await waitFor(() => assert.equal(deferred.length, 1));
    // The follow-up read is now pending: the row must not collapse.
    assert.ok(view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr") === row);
    assert.match(
      disposition(),
      /Held · awaiting second-person approval/,
      "the disposition text stays while the follow-up read is pending",
    );
    assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1);
    await act(async () => deferred.shift()!());
    await waitFor(() => assert.equal(deferred.length, 0));
    assert.match(disposition(), /Held · awaiting second-person approval/);
    await waitFor(() =>
      assert.ok(
        scrolled.some(
          ({ node, options }) =>
            node === row &&
            (options as { block?: string } | undefined)?.block === "nearest",
        ),
        "the acted row is kept in view after the follow-up read lands",
      ),
    );
    assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1);
  } finally {
    if (originalScroll) proto.scrollIntoView = originalScroll;
    else delete proto.scrollIntoView;
  }
});

test("a confirmed hold blocks all stale impact exports until a read-only refresh succeeds", async (t) => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let finishHold!: () => void;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "holdLot")
      await new Promise<void>((resolve) => (finishHold = resolve));
    return request<T>(name, payload);
  };
  app.client.notify = async () => {};
  const attachRecord = t.mock.fn(async (_file: File) => {});
  app.client.attachRecord = attachRecord;
  const printed: string[] = [];
  t.mock.method(dom.window, "print", () => {
    printed.push(document.querySelector(".impact-document")!.textContent!);
  });
  const download = t.mock.method(URL, "createObjectURL", () => "blob:fictional");
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  const record = within(await view.findByRole("region", { name: "Impact assessment record" }));
  const summary = record.getByText("Show the record");
  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  const disposition = () =>
    within(record.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!)
      .getByRole("cell", { name: /No hold placed|Held ·/ }).textContent;
  const unflagged = () =>
    within(record.getByRole("rowheader", { name: "GP-26Q1" }).closest("tr")!)
      .getByRole("cell", { name: /No hold/ }).textContent;
  await record.findByText("Record evidence hash (SHA-256)");
  assert(record.getByText(/Workflow protection is unverified/i));
  assert.equal(disposition(), "No hold placed · hold and approval required");
  assert.equal(unflagged(), "No hold needed · not flagged in this look-back");
  const exports = ["Print", "Download", "Attach record"].map(
    (name) => record.getByRole("button", { name }) as HTMLButtonElement,
  );
  app.flags.failRead = true;
  fireEvent.click(view.getByRole("button", { name: "Hold lot GP-26Q4" }));
  for (const button of exports) assert.equal(button.disabled, true, button.textContent!);
  await act(async () => finishHold());
  assert(app.snapshot().containment!.holds.some((entry) => entry.lotId === "GP-26Q4" && entry.held));
  assert.match(view.getByRole("status").textContent!, /saved, but the refreshed look-back could not be read/);
  for (const button of exports) {
    assert.equal(button.disabled, true, button.textContent!);
    fireEvent.click(button);
  }
  assert.ok(record.queryByText("Record evidence hash (SHA-256)") === null);
  assert.equal(printed.length, 0);
  assert.equal(download.mock.callCount(), 0);
  assert.equal(attachRecord.mock.callCount(), 0);

  const refresh = record.getByRole("button", { name: "Refresh Look-back" });
  refresh.focus();
  app.flags.failRead = false;
  await act(async () => fireEvent.click(refresh));
  await record.findByText("Record evidence hash (SHA-256)");
  assert.ok(document.activeElement === record.getByRole("heading", { name: "Impact assessment record" }));
  assert.equal(disposition(), "Held · awaiting second-person approval");
  assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1);
  assert.equal(printed.length, 0);
  for (const button of exports) assert.equal(button.disabled, false);
  fireEvent.click(exports[0]);
  await waitFor(() => assert.match(printed[0], /GP-26Q4: Held · awaiting second-person approval/));
});

test("containment cancels a Print queued behind stored evidence", async (t) => {
  const app = fixture("mass-v3");
  app.evidence.push({
    hash: "a".repeat(64),
    computed: "Comp",
    computedShortened: { characters: 17 },
    inputs: [],
    confirmers: [],
  });
  const request = app.client.request.bind(app.client);
  const reads: ((value: FullEvidence) => void)[] = [];
  let finishHold!: () => void;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "storedEvidence")
      return await new Promise<FullEvidence>((resolve) => reads.push(resolve)) as T;
    if (name === "holdLot")
      await new Promise<void>((resolve) => (finishHold = resolve));
    return request<T>(name, payload);
  };
  app.client.notify = async () => {};
  const print = t.mock.method(dom.window, "print", () => {});
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  const trigger = await view.findByRole("button", { name: "Print" });
  fireEvent.click(trigger);
  assert.equal(reads.length, 1);
  fireEvent.click(view.getByRole("button", { name: "Hold lot GP-26Q4" }));
  await act(async () => reads[0]({ computed: "Complete evidence" }));
  assert.equal(print.mock.callCount(), 0);
  await act(async () => finishHold());
  assert.equal(reads.length, 2);
  await act(async () => reads[1]({ computed: "Complete evidence" }));
  await view.findByText("GP-26Q4: Held · awaiting second-person approval");
  assert.equal(print.mock.callCount(), 0);
  fireEvent.click(trigger);
  assert.equal(print.mock.callCount(), 1);
});

test("Refresh retries failed record evidence on an unchanged snapshot without replaying Print", async (t) => {
  const app = fixture("mass-v3");
  const hash = "a".repeat(64);
  app.evidence.push({
    hash,
    computed: "Comp",
    computedShortened: { characters: 17 },
    inputs: [],
    confirmers: [],
  });
  const request = app.client.request.bind(app.client);
  const reads: { resolve(value: FullEvidence): void; reject(error: Error): void }[] = [];
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name !== "storedEvidence") return request<T>(name, payload);
    assert.deepEqual(payload, { hash });
    return new Promise<FullEvidence>((resolve, reject) => reads.push({ resolve, reject })) as Promise<T>;
  };
  const print = t.mock.method(dom.window, "print", () => {});
  const view = render(<App mode="panel" client={app.client} />);
  const record = within(await view.findByRole("region", { name: "Impact assessment record" }));
  const trigger = record.getByRole("button", { name: "Print" });
  fireEvent.click(trigger);
  assert.equal(reads.length, 1);
  await act(async () => reads[0].reject(new Error("Stored evidence unavailable")));
  assert.match(record.getByRole("alert").textContent!, /could not be loaded/);
  assert.equal(print.mock.callCount(), 0);
  assert(trigger.hasAttribute("disabled"));
  const snapshot = app.snapshot();
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Refresh" })));
  assert.deepEqual(app.snapshot(), snapshot);
  assert.equal(reads.length, 2);
  await act(async () => reads[1].resolve({ computed: "Complete evidence" }));
  await record.findByText("Complete evidence");
  assert.equal(print.mock.callCount(), 0);
  fireEvent.click(trigger);
  assert.equal(print.mock.callCount(), 1);
});

test("a save that supersedes a pending snapshot clears its busy state", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  let releaseSnapshot: (() => void) | undefined;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    const reply = await request<T>(name, payload);
    if (name === "labSnapshot" &&
        app.calls.filter((call) => call.name === "labSnapshot").length === 2)
      await new Promise<void>((resolve) => { releaseSnapshot = resolve; });
    return reply;
  };
  app.client.notify = async () => {};
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  const save = view.getByRole("button", { name: "Save changes" });
  await act(async () => {
    app.watchers.forEach((onChange) => onChange());
    fireEvent.click(save);
  });
  assert(releaseSnapshot);
  assert(app.calls.some((call) => call.name === "saveMeasurements"));
  await act(async () => releaseSnapshot!());
  assert.match(view.getByRole("status").textContent!, /Saved/);
  assert.equal(view.getByRole("region", { name: "Lab content" }).getAttribute("aria-busy"), "false");
});

test("Escape dismisses inline evidence and returns focus to its summary", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={app.client} />);
  const summary = await view.findByText("Evidence and assumptions");
  const details = summary.closest("details")!;
  details.open = true;
  summary.focus();
  fireEvent.keyDown(summary, { key: "Escape" });
  assert.equal(details.open, false);
  assert(document.activeElement === summary);
});

test("Escape cancels a queued print from its keyboard trigger", async (t) => {
  const app = fixture();
  const print = t.mock.method(dom.window, "print", () => {});
  const view = render(<App mode="panel" client={app.client} />);
  const trigger = await view.findByRole("button", { name: "Print" });
  const summary = view.getByText("Show the record");
  trigger.focus();
  fireEvent.click(trigger);
  fireEvent.keyDown(trigger, { key: "Escape" });
  assert.equal(summary.closest("details")!.open, false);
  assert.ok(document.activeElement === summary);

  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  await view.findByRole("heading", { name: "Impact assessment record: REF-100G" });
  assert.equal(print.mock.callCount(), 0);
});

for (const mode of ["lab", "panel"] as const)
  test(`native ${mode} loads without subscribing to legacy remote synchronization`, async () => {
    const app = fixture();
    const listeners = new Set<
      (value: "pending" | "ready" | "unverified") => void
    >();
    Object.assign(app.client, {
      onAgentSync(
        listener: (value: "pending" | "ready" | "unverified") => void,
      ) {
        listeners.add(listener);
        listener("pending");
        return () => listeners.delete(listener);
      },
    });
    const view = await act(async () =>
      render(<App mode={mode} client={app.client} />),
    );
    assert.equal(listeners.size, 0);
    assert.doesNotMatch(view.container.textContent!, /Agent synchronization/);
    assert.equal(
      (view.getByRole("button", { name: "Refresh" }) as HTMLButtonElement).disabled,
      false,
    );
    assert(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    view.unmount();
    assert.equal(listeners.size, 0);
  });

test("exploring onset recolours dots to that model's verdict and recounts the caption, never the header", () => {
  const app = fixture();
  const data = app.snapshot();
  const report = data.report!;
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const header = () =>
    view.container.querySelector(".failure-heading")!.textContent;
  const before = header();
  assert.match(before!, /Saved policy, Step change:/);
  for (const [verdict, count] of Object.entries(report.counts))
    if (count > 0) assert(before!.includes(`${count} ${verdict}`), verdict);
  const dots = report.results.map((row) => ({
    row,
    dot: view.getByRole("button", {
      name: new RegExp(`^${row.measurementId},`),
    }),
  }));
  const selected = view.container.querySelector(".arithmetic h2")!.textContent;
  for (const [model, name] of [
    ["linear", "Gradual"],
    ["bounded", "Unknown timing"],
    ["step", "Step change Saved policy"],
  ] as const) {
    fireEvent.click(view.getByRole("radio", { name }));
    for (const { row, dot } of dots)
      assert.equal(
        dot.getAttribute("data-verdict"),
        row.models[model].verdict,
        `${row.measurementId} ${model}`,
      );
    const tally = (verdict: string) =>
      report.results.filter((row) => row.models[model].verdict === verdict)
        .length;
    assert.equal(
      view.getByText(/^Under this assumption alone:/).textContent,
      `Under this assumption alone: ${tally("conforms")} conform, ${tally("fails")} fail, ${tally("indeterminate")} indeterminate`,
    );
    assert.equal(header(), before, model);
    assert.equal(
      view.container.querySelector(".arithmetic h2")!.textContent,
      selected,
    );
  }
  assert(
    report.results.some(
      (row) => row.models.step.verdict !== row.models.bounded.verdict,
    ),
  );
  assert.match(
    view.getByText(/Exploring is not saved/).textContent!,
    /saved policy/,
  );
  assert.equal(app.calls.length, 0);
});

test("measurement drill-down displays the exact engine arithmetic and retained release rule for every model", () => {
  const data = fixture().snapshot();
  const row = data.report!.results.find(
    (entry) => entry.measurementId === "DOSE01-03",
  )!;
  const original = structuredClone(row);
  const view = render(<Arithmetic row={row} model="step" />);
  assert(view.getByText("50030 mg"));
  assert(view.getByText("Guarded, band 15 mg"));
  for (const model of MODELS) {
    const tr = view
      .getByRole("rowheader", { name: `${ONSETS[model]} (${model})` })
      .closest("tr")!;
    const cells = within(tr).getAllByRole("cell");
    const result = row.models[model];
    const textRange = (
      values: [number, number],
      format: (value: number) => string = number,
    ) =>
      format(values[0]) === format(values[1])
        ? format(values[0])
        : `${format(values[0])} to ${format(values[1])}`;
    const corrected = result.arithmetic === "approximate"
      ? result.corrected.map(number)
      : [decimalSumText(row.value, -result.bias[1]), decimalSumText(row.value, -result.bias[0])];
    assert.deepEqual(
      cells.map((cell) => cell.textContent),
      [
        `${result.arithmetic === "approximate" ? "≈" : ""}${textRange([-result.bias[1], -result.bias[0]], String)}`,
        `${result.arithmetic === "approximate" ? "≈" : ""}${corrected[0] === corrected[1] ? corrected[0] : corrected.join(" to ")}`,
        textRange(result.U, (value) =>
          value.toLocaleString("en-GB", { maximumSignificantDigits: 2 }),
        ),
        textRange(result.interval),
        result.verdict,
      ],
    );
  }
  assert.deepEqual(row, original);
  assert.match(
    view.getByText(/^Acceptance limits:/).textContent!,
    /49965 to 50035 mg.*49935 to 50065 mg/,
  );
});

test("U′ is displayed to two significant figures while stored values keep full precision", () => {
  const data = fixture().snapshot();
  const row = structuredClone(
    data.report!.results.find((entry) => entry.measurementId === "DOSE01-03")!,
  );
  row.models.step.U = [0.0812345, 0.0812999];
  row.models.linear.U = [12.3456, 12.9876];
  row.models.step.corrected = [50_000.123456, 50_000.123456];
  row.models.step.bias = [29.876544, 29.876544];
  const original = structuredClone(row);
  const view = render(<Arithmetic row={row} model="step" />);
  const cell = (model: "step" | "linear", label: string) =>
    within(
      view
        .getByRole("rowheader", { name: `${ONSETS[model]} (${model})` })
        .closest("tr")!,
    ).getAllByRole("cell")[
      ["Correction −b", "Corrected v − b", "U′", "Coverage interval"].indexOf(
        label,
      )
    ].textContent;
  assert.equal(cell("step", "U′"), "0.081");
  assert.equal(cell("linear", "U′"), "12 to 13");
  assert.equal(cell("step", "Corrected v − b"), "50000.123456");
  assert.match(
    view.getByRole("table").querySelector("caption")!.textContent!,
    /U′ to 2 significant figures/,
  );
  assert.deepEqual(row, original);
});

test("each result shows its coverage interval against the limits for every onset model", () => {
  const data = fixture().snapshot();
  const row = data.report!.results.find(
    (entry) => entry.measurementId === "DOSE01-03",
  )!;
  const view = render(<Arithmetic row={row} model="linear" />);
  const strip = view.getByRole("figure", {
    name: /Coverage interval against the limits/,
  });
  const rows = strip.querySelectorAll(".strip-row");
  assert.equal(rows.length, MODELS.length);
  MODELS.forEach((model, index) => {
    const line = rows[index] as HTMLElement;
    assert.match(line.textContent!, new RegExp(ONSETS[model]));
    assert.match(line.textContent!, new RegExp(row.models[model].verdict));
    const bar = line.querySelector<HTMLElement>(".strip-bar")!;
    assert(bar.classList.contains(row.models[model].verdict));
    const left = parseFloat(bar.style.left);
    const width = parseFloat(bar.style.width);
    assert(left >= 0 && width >= 0 && left + width <= 100.0001, model);
    assert.equal(line.classList.contains("explored"), model === "linear");
  });
  const zone = strip.querySelector<HTMLElement>(".strip-zone")!;
  const at = (value: number) => {
    const low = Math.min(
      row.lower - 15,
      ...MODELS.map((model) => row.models[model].interval[0]),
    );
    const high = Math.max(
      row.upper + 15,
      ...MODELS.map((model) => row.models[model].interval[1]),
    );
    const pad = (high - low) * 0.08;
    return ((value - low + pad) / (high - low + 2 * pad)) * 100;
  };
  assert(Math.abs(parseFloat(zone.style.left) - at(row.lower)) < 0.001);
  for (const line of rows)
    assert.equal(line.querySelectorAll(".strip-limit").length, 4);
  assert(strip.querySelector(".strip-track")!.getAttribute("aria-hidden"));
  assert.match(
    strip.querySelector("figcaption")!.textContent!,
    /The verdict compares the corrected value \(dark ticks\) with the dashed limits; the bar is its coverage interval\./,
  );
  MODELS.forEach((model, index) => {
    const result = row.models[model];
    const ends = result.arithmetic === "approximate"
      ? result.corrected.map(number)
      : [decimalSumText(row.value, -result.bias[1]), decimalSumText(row.value, -result.bias[0])];
    const corrected = ends[0] === ends[1] ? ends[0] : ends.join(" to ");
    assert.equal(
      rows[index].querySelector(".sr-only")!.textContent,
      `Corrected value ${result.arithmetic === "approximate" ? "≈" : ""}${corrected} ${row.unit}; coverage interval ${number(result.interval[0])} to ${number(result.interval[1])} ${row.unit}.`,
    );
  });
});

test("the Lab page opens on its Look-back; Record edit and CSV import are keyboard tabs that keep drafts", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  const lookBack = await view.findByRole("tab", { name: "Look-back" });
  assert.equal(lookBack.getAttribute("aria-selected"), "true");
  const tabs = view.getAllByRole("tab");
  assert.deepEqual(
    tabs.map((tab) => tab.textContent),
    ["Look-back", "Record edit", "CSV import"],
  );
  assert.deepEqual(
    tabs.map((tab) => tab.tabIndex),
    [0, -1, -1],
  );
  const panel = view.getByRole("tabpanel", { name: "Look-back" });
  const report = app.snapshot().report!;
  assert(within(panel).getByRole("heading", { name: "Look-back: REF-100G" }));
  assert(
    within(panel).getByRole("radio", { name: "Step change Saved policy" }),
  );
  assert.equal(
    panel.querySelectorAll(".measurement-dot").length,
    report.results.length,
  );
  assert.ok(within(panel).queryByRole("button", { name: /^Hold lot / }) === null);
  assert.ok(within(panel).queryByRole("columnheader", { name: "Disposition" }) === null);
  assert.match(panel.textContent!, /second-person approval/);
  assert.ok(view.queryByRole("region", { name: "Stored evidence" }) === null);
  assert.ok(view.queryByRole("button", { name: "Save changes" }) === null);
  fireEvent.keyDown(lookBack, { key: "ArrowRight" });
  const edit = view.getByRole("tab", { name: "Record edit" });
  assert.equal(edit.getAttribute("aria-selected"), "true");
  assert.ok(document.activeElement === edit);
  assert(view.getByRole("tabpanel", { name: "Record edit" }));
  assert.ok(view.queryByRole("tabpanel", { name: "Look-back" }) === null);
  fireEvent.change(view.getByLabelText("Recorded value"), {
    target: { value: "99977" },
  });
  fireEvent.keyDown(edit, { key: "End" });
  assert.equal(
    view.getByRole("tab", { name: "CSV import" }).getAttribute("aria-selected"),
    "true",
  );
  fireEvent.keyDown(view.getByRole("tab", { name: "CSV import" }), {
    key: "ArrowRight",
  });
  assert.ok(document.activeElement === lookBack);
  fireEvent.keyDown(lookBack, { key: "ArrowLeft" });
  assert.ok(document.activeElement === view.getByRole("tab", { name: "CSV import" }));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  assert.ok(document.activeElement === lookBack);
  fireEvent.click(edit);
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    "99977",
  );
  assert(view.getByRole("button", { name: "Discard record edits" }));
});

test("the Lab look-back header keeps the saved policy counts while exploring", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  await view.findByRole("tab", { name: "Look-back" });
  const header = () =>
    view.container.querySelector(".failure-heading")!.textContent;
  const before = header();
  fireEvent.click(view.getByRole("radio", { name: "Unknown timing" }));
  assert.equal(header(), before);
  assert.equal(
    app.calls.filter(
      (call) => !["labSnapshot", "onsetCandidates"].includes(call.name),
    ).length,
    0,
  );
});

test("the Lab look-back states when there is no failed calibration", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) =>
    ({
      ...(await request<PanelData>(name, payload)),
      failures: [],
      lookBacks: [],
    }) as T;
  const view = render(<App mode="lab" client={app.client} />);
  const panel = await view.findByRole("tabpanel", { name: "Look-back" });
  assert(
    within(panel).getByRole("heading", {
      name: "No failed calibration in this lab",
    }),
  );
  assert.equal(panel.querySelectorAll(".measurement-dot").length, 0);
  fireEvent.click(
    within(panel).getByRole("button", { name: "Open Record edit" }),
  );
  assert.equal(
    view
      .getByRole("tab", { name: "Record edit" })
      .getAttribute("aria-selected"),
    "true",
  );
});

test("the Lab look-back reports a failure it cannot compute and keeps Record edit available", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) =>
    ({
      ...(await request<PanelData>(name, payload)),
      lookBacks: [
        {
          failureId: SAMPLE_FAILURE_ID,
          error:
            "failure: invalid as-found, uncertainty, coverage factor or time",
        },
      ],
    }) as T;
  const view = render(<App mode="lab" client={app.client} />);
  const panel = await view.findByRole("tabpanel", { name: "Look-back" });
  assert.match(
    within(panel).getByRole("alert").textContent!,
    new RegExp(`${SAMPLE_FAILURE_ID}.*invalid as-found`),
  );
  assert.equal(panel.querySelectorAll(".measurement-dot").length, 0);
  fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
  assert(view.getByRole("button", { name: "Save changes" }));
});

test("several failed calibrations get a picker that switches the whole look-back", async () => {
  const app = fixture();
  const base = app.snapshot().report!;
  const other = structuredClone(base);
  other.failure.instrumentId = "BAL-01";
  other.policy = "linear";
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) =>
    ({
      ...(await request<PanelData>(name, payload)),
      lookBacks: [
        { failureId: SAMPLE_FAILURE_ID, report: base },
        { failureId: "CAL-BAL01-FAILED", report: other },
      ],
    }) as T;
  const view = render(<App mode="lab" client={app.client} />);
  const picker = (await view.findByLabelText(
    "Failed calibration",
  )) as HTMLSelectElement;
  assert.deepEqual(
    [...picker.options].map((option) => option.value),
    [SAMPLE_FAILURE_ID, "CAL-BAL01-FAILED"],
  );
  assert(view.getByRole("heading", { name: "Look-back: REF-100G" }));
  fireEvent.click(view.getByRole("radio", { name: "Unknown timing" }));
  fireEvent.change(picker, { target: { value: "CAL-BAL01-FAILED" } });
  assert(view.getByRole("heading", { name: "Look-back: BAL-01" }));
  assert.ok(view.queryByRole("heading", { name: "Look-back: REF-100G" }) === null);
  assert(
    (
      view.getByRole("radio", {
        name: "Gradual Saved policy",
      }) as HTMLInputElement
    ).checked,
  );
  assert.match(
    view.container.querySelector(".failure-heading")!.textContent!,
    /Saved policy, Gradual:/,
  );
});

test("a single failed calibration shows no picker", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  assert.ok(view.queryByLabelText("Failed calibration") === null);
});

test("tree counts all affected descendants once and every timeline dot can select its result", () => {
  const data = fixture().snapshot();
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const chain = view.getByRole("region", { name: "Traceability chain" });
  assert.match(chain.textContent!, /REF-100G57 measurements/);
  assert.match(chain.textContent!, /DOSE-0112 measurements/);
  assert.equal(
    view.container.querySelectorAll(".measurement-dot").length,
    data.report!.results.length,
  );
  fireEvent.click(view.getByRole("button", { name: /^DOSE01-03,/ }));
  assert(view.getByRole("heading", { name: "DOSE01-03" }));
});

test("empty state contains no fictitious chain, timeline or containment action", () => {
  const data = fixture().snapshot();
  const view = render(
    <Panel
      data={{ ...data, report: null, reports: null }}
      openIssue={() => {}}
    />,
  );
  assert(
    view.getByRole("heading", { name: "No failed calibration on this item" }),
  );
  assert.equal(view.container.querySelectorAll(".measurement-dot").length, 0);
  assert.ok(view.queryByRole("button", { name: /^Hold lot / }) === null);
});

test("stored evidence shows the confirmer count and complete citation, also without a current failure", () => {
  const data = fixture().snapshot();
  const hash = "a".repeat(64);
  const confirmers = Array.from(
    { length: 101 },
    (_, i) => `fictional-c-${String(i).padStart(3, "0")}`,
  );
  const view = render(
    <Panel
      data={{
        ...data,
        report: null,
        reports: null,
        evidence: [
          {
            hash,
            computed: `Computed evidence; disposition by a qualified person.\nlook-back ${hash}`,
            inputs: [
              {
                headline: "Remote",
                evidence: `Space Instructions satisfied\nhttps://example.invalid/procedure-v2\nlook-back ${hash}`,
              },
            ],
            confirmers,
          },
        ],
      }}
      openIssue={() => {}}
    />,
  );
  assert(
    view.getByRole("heading", { name: "No failed calibration on this item" }),
  );
  const section = within(view.getByRole("region", { name: "Stored evidence" }));
  assert.ok(section.getByText("Confirmed by 101 Jira users"));
  assert.ok(section.getByText(/https:\/\/example\.invalid\/procedure-v2/));
  assert.ok(section.getByText(/Computed evidence; disposition/));
  assert.ok(section.getAllByText(new RegExp(hash)).length >= 1);
  assert.ok(section.queryByText(/shortened/) === null);
  assert.ok(section.queryByText(/Atlassian account/) === null);
  for (const id of confirmers) assert.ok(section.queryByText(id) === null, `raw confirmer id ${id} is hidden`);
});

test("stored evidence counts a single confirmer as one Jira user without its raw id", () => {
  const data = fixture().snapshot();
  const hash = "b".repeat(64);
  const view = render(
    <Panel
      data={{
        ...data,
        report: null,
        reports: null,
        evidence: [{ hash, inputs: [], confirmers: ["712020:single-confirmer"] }],
      }}
      openIssue={() => {}}
    />,
  );
  const section = within(view.getByRole("region", { name: "Stored evidence" }));
  assert.ok(section.getByText("Confirmed by 1 Jira user"));
  assert.ok(section.queryByText(/712020:single-confirmer/) === null);
});

test("a shortened stored input is marked and its complete text loads on request", async () => {
  const data = fixture().snapshot();
  const hash = "a".repeat(64);
  const receipt = "c".repeat(64);
  const full = {
    headline: "Remote",
    evidence: `${"x".repeat(9_000)}
look-back ${hash}`,
  };
  const requests: (string | undefined)[][] = [];
  let fail = true;
  const view = render(
    <Panel
      data={{
        ...data,
        report: null,
        reports: null,
        evidence: [
          {
            hash,
            inputs: [
              {
                headline: "Remote",
                evidence: "x".repeat(4_000),
                shortened: { receipt, characters: full.evidence.length },
              },
              {
                headline: "Whole",
                evidence: `Complete input
look-back ${hash}`,
              },
            ],
            confirmers: [],
          },
        ],
      }}
      openIssue={() => {}}
      loadEvidence={async (...args) => {
        requests.push(args);
        if (fail)
          throw new Error("Jira permission denied. Check access and retry.");
        return full;
      }}
    />,
  );
  const section = within(view.getByRole("region", { name: "Stored evidence" }));
  assert(section.getByText(/Long evidence is shortened here/));
  assert(
    section.getByText(
      "Shortened for the panel: showing 4,000 of 9,075 characters.",
    ),
  );
  assert.equal(
    section.getAllByRole("button", { name: "Show complete evidence" }).length,
    1,
  );
  fireEvent.click(
    section.getByRole("button", { name: "Show complete evidence" }),
  );
  await waitFor(() => assert(section.getByRole("alert")));
  assert.match(section.getByRole("alert").textContent!, /permission denied/);
  fail = false;
  fireEvent.click(
    section.getByRole("button", { name: "Show complete evidence" }),
  );
  await waitFor(() =>
    assert(
      [...view.container.querySelectorAll(".evidence-text")].some(
        (node) => node.textContent === full.evidence,
      ),
    ),
  );
  assert.ok(section.queryByText(/Shortened for the panel/) === null);
  assert.ok(section.queryByRole("alert") === null);
  assert.deepEqual(requests, [
    [hash, receipt],
    [hash, receipt],
  ]);
  assert(section.getByText(/Complete input/));
});

test("without a loader the shortened input keeps its notice and a disabled button", () => {
  const data = fixture().snapshot();
  const hash = "a".repeat(64);
  const view = render(
    <Panel
      data={{
        ...data,
        report: null,
        reports: null,
        evidence: [
          {
            hash,
            inputs: [
              {
                headline: "",
                evidence: "",
                shortened: { receipt: "c".repeat(64), characters: 300_000 },
              },
            ],
            confirmers: [],
          },
        ],
      }}
      openIssue={() => {}}
    />,
  );
  assert(
    view.getByText("Shortened for the panel: showing 0 of 300,000 characters."),
  );
  assert(
    view
      .getByRole("button", { name: "Show complete evidence" })
      .hasAttribute("disabled"),
  );
});

test("each shortened text loads once, independently, with code-point counts and a headline note", async () => {
  const data = fixture().snapshot();
  const hash = "a".repeat(64);
  const pending = new Map<string, (value: FullEvidence) => void>();
  const requests: (string | undefined)[] = [];
  const view = render(
    <Panel
      data={{
        ...data,
        report: null,
        reports: null,
        evidence: [
          {
            hash,
            computed: "Computed",
            computedShortened: { characters: 12 },
            inputs: [
              {
                headline: "Emoji",
                evidence: "😀😀",
                shortened: { receipt: "c".repeat(64), characters: 5 },
              },
              {
                headline: "HHHH",
                evidence: "",
                shortened: {
                  receipt: "d".repeat(64),
                  characters: 4,
                  headlineCharacters: 300_000,
                },
              },
            ],
            confirmers: [],
          },
        ],
      }}
      openIssue={() => {}}
      loadEvidence={(_hash, receipt) => {
        requests.push(receipt);
        return new Promise((resolve) =>
          pending.set(receipt ?? "computed", resolve),
        );
      }}
    />,
  );
  assert(
    view.getByText("Shortened for the panel: showing 8 of 12 characters."),
  );
  assert(view.getByText("Shortened for the panel: showing 2 of 5 characters."));
  assert(
    view.getByText(
      "Shortened for the panel: showing 4 of 300,000 headline characters and 0 of 4 evidence characters.",
    ),
  );
  const buttons = () =>
    view.getAllByRole("button", { name: "Show complete evidence" });
  fireEvent.click(buttons()[1]);
  fireEvent.click(buttons()[2]);
  assert.deepEqual(
    buttons().map((button) => button.hasAttribute("disabled")),
    [false, true, true],
  );
  await act(async () =>
    pending.get("d".repeat(64))!({
      headline: "H".repeat(10),
      evidence: "tail",
    }),
  );
  assert.equal(buttons().length, 2);
  assert.deepEqual(
    buttons().map((button) => button.hasAttribute("disabled")),
    [false, true],
  );
  fireEvent.click(buttons()[1]);
  assert.deepEqual(requests, ["c".repeat(64), "d".repeat(64)]);
  fireEvent.click(buttons()[0]);
  await act(async () =>
    pending.get("computed")!({ computed: "Computed text" }),
  );
  await act(async () =>
    pending.get("c".repeat(64))!({ headline: "Emoji", evidence: "😀😀😀😀😀" }),
  );
  assert.equal(
    view.queryAllByRole("button", { name: "Show complete evidence" }).length,
    0,
  );
  assert(view.getByText("Computed text"));
  assert(view.getByText("😀😀😀😀😀"));
  assert.deepEqual(requests, ["c".repeat(64), "d".repeat(64), undefined]);
});

test("the Lab status after Import 2 measurements states the unchanged totals and the decision change", async () => {
  const app = fixture("mass-v3");
  const view = await act(async () =>
    render(<App mode="lab" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: {
      value: [
        "id,instrumentId,at,value,lot",
        "GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100015,GP-26Q2",
        "GP-BAL01-20,BAL-01,2026-10-22T09:00:00.000Z,100034,GP-26Q4",
      ].join("\n"),
    },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Import 2 measurements" }),
  );
  const status = await waitFor(() => {
    const text = view.container.querySelector("p.status")!.textContent!;
    assert.match(text, /^Saved\. Verdict totals are unchanged/);
    return text;
  });
  assert.equal(
    status,
    "Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.",
  );
  assert.ok(view.getByRole("button", { name: "Return to failed calibration" }));
});

test("the Lab recovers an acknowledged import with a read and retains honest status while it is unavailable", async () => {
  const app = fixture("mass-v3");
  const before = app.snapshot();
  let staleRead = false;
  app.client.notify = () => new Promise<void>(() => {});
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot" && staleRead) return before as T;
    const value = await request<T>(name, payload);
    if (name === "saveMeasurements") {
      app.flags.failRead = true;
      return { measurementSave: "reconciling" } as T;
    }
    return value;
  };
  const view = await act(async () =>
    render(<App mode="lab" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  fireEvent.click(view.getByRole("button", { name: "Load corrected export" }));
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  const submit = await view.findByRole("button", { name: "Import 2 measurements" });
  submit.focus();
  fireEvent.click(submit);
  assert(await view.findByText(/Measurements saved, still reconciling/));
  assert(await view.findByText(/Jira permission denied/));
  assert.ok(view.queryByRole("button", { name: "Return to failed calibration" }) === null);
  assert((submit as HTMLButtonElement).disabled);
  const resume = view.getByRole("button", { name: "Check saved measurements" });
  await waitFor(() => assert(document.activeElement === resume));
  app.flags.failRead = false;
  staleRead = true;
  await act(async () => fireEvent.click(resume));
  assert(await view.findByText(/refreshed lab has not caught up/));
  await waitFor(() => assert(document.activeElement === resume));
  assert(!view.queryByRole("button", { name: "Return to failed calibration" }));
  assert((submit as HTMLButtonElement).disabled);
  staleRead = false;
  await act(async () => fireEvent.click(resume));
  const continuation = await view.findByRole("button", { name: "Return to failed calibration" });
  await waitFor(() => assert(document.activeElement === continuation));
  assert.equal(app.calls.filter(({ name }) => name === "saveMeasurements").length, 1);
});

test("a lost reply after commit reconciles by reading the Lab and never repeats the import", async () => {
  const app = fixture("mass-v3");
  app.client.notify = () => new Promise<void>(() => {});
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const result = await request<T>(name, payload);
    if (name === "saveMeasurements") {
      app.flags.failRead = true;
      throw new MeasurementSaveOutcomeUnknown(new Error("Forge bridge disconnected"));
    }
    return result;
  };
  const view = await act(async () =>
    render(<App mode="lab" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  fireEvent.click(view.getByRole("button", { name: "Load corrected export" }));
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  fireEvent.click(await view.findByRole("button", { name: "Import 2 measurements" }));
  assert(await view.findByText(/Measurement save could not be confirmed/));
  assert(await view.findByText(/Jira permission denied/));
  app.flags.failRead = false;
  fireEvent.click(view.getByRole("button", { name: "Check saved measurements" }));
  assert(await view.findByText(/The current lab contains the imported readings/));
  assert(view.getByRole("button", { name: "Return to failed calibration" }));
  assert.equal(app.calls.filter(({ name }) => name === "saveMeasurements").length, 1);
});

for (const acknowledged of [true, false]) {
  test(`the Lab can adopt current readings after ${acknowledged ? "exact restoration" : "an unknown save outcome"}`, async () => {
    const app = fixture("mass-v3");
    const before = app.snapshot();
    const request = app.client.request.bind(app.client);
    let restored = false;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "labSnapshot" && restored) return before as T;
      if (name === "saveMeasurements") {
        await request<T>(name, payload);
        assert.notEqual(app.snapshot().revision, before.revision);
        restored = true;
        if (acknowledged) return { measurementSave: "reconciling" } as T;
        throw new MeasurementSaveOutcomeUnknown(new Error("Forge bridge disconnected"));
      }
      return request<T>(name, payload);
    };
    const view = await act(async () =>
      render(<App mode="lab" client={app.client} />),
    );
    fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
    fireEvent.click(view.getByRole("button", { name: "Load corrected export" }));
    fireEvent.click(view.getByRole("button", { name: "Preview import" }));
    const submit = await view.findByRole("button", { name: "Import 2 measurements" });
    fireEvent.click(submit);
    const adopt = await view.findByRole("button", { name: "Use current readings" });
    assert((submit as HTMLButtonElement).disabled);
    fireEvent.click(adopt);
    assert(await view.findByText(/Review the current evidence before making another edit/));
    assert(!view.queryByRole("button", { name: "Check saved measurements" }));
    assert(!view.queryByRole("button", { name: "Return to failed calibration" }));
    assert(view.getByRole("tab", { name: "Record edit" }));
    assert.equal(app.calls.filter(({ name }) => name === "saveMeasurements").length, 1);
  });
}

test("the current investigation and full-text reads are available before additional evidence pages", async () => {
  const app = fixture();
  const hash = "a".repeat(64);
  const receipt = "c".repeat(64);
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ): Promise<T> => {
    if (name === "panelSnapshot" && payload?.evidenceCursor) {
      app.calls.push({ name, payload });
      return {
        evidence: [{
          hash,
          inputs: [{ headline: "Later handoff", evidence: "Verified on the next page" }],
          confirmers: ["confirmed-reader"],
        }],
      } as T;
    }
    if (name === "storedEvidence") {
      app.calls.push({ name, payload });
      return (
        payload?.receipt
          ? { headline: "Remote", evidence: "Complete remote evidence" }
          : { computed: "Complete computed evidence" }
      ) as T;
    }
    const value = await request<T>(name, payload);
    return (
      name === "panelSnapshot"
        ? {
            ...value,
            evidenceCursor: `8.${"d".repeat(64)}`,
            evidence: [
              {
                hash,
                computed: "Comp",
                computedShortened: { characters: 26 },
                inputs: [
                  {
                    headline: "Remote",
                    evidence: "Comp",
                    shortened: { receipt, characters: 24 },
                  },
                ],
                confirmers: [],
              },
            ],
          }
        : value
    ) as T;
  };
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const [computed, input] = await view.findAllByRole("button", {
    name: "Show complete evidence",
  });
  assert.equal(app.calls.some((call) => call.payload?.evidenceCursor), false);
  assert.ok(view.queryByText("Verified on the next page") === null);
  fireEvent.click(computed);
  assert(await view.findByText("Complete computed evidence"));
  assert.deepEqual(app.calls.filter((call) => call.name === "storedEvidence"), [
    { name: "storedEvidence", payload: { hash } },
  ]);
  fireEvent.click(input);
  assert(await view.findByText("Complete remote evidence"));
  assert.deepEqual(app.calls.filter((call) => call.name === "storedEvidence"), [
    { name: "storedEvidence", payload: { hash } },
    { name: "storedEvidence", payload: { hash, receipt } },
  ]);
  fireEvent.click(view.getByRole("button", { name: "Load more evidence" }));
  assert(await view.findByText("Verified on the next page"));
  assert(view.getByText("Complete computed evidence"));
  assert.deepEqual(app.calls.filter((call) => call.name === "panelSnapshot" && call.payload), [
    { name: "panelSnapshot", payload: { evidenceCursor: `8.${"d".repeat(64)}` } },
  ]);
});

test("history failure stays with stored evidence and an older retry cannot replace a refreshed snapshot", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const hash = app.snapshot().report!.hash;
  app.evidence.push({ hash, computed: "Current calculation", inputs: [], confirmers: [] });
  let pageReads = 0;
  let finish: ((value: unknown) => void) | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot" && payload?.evidenceCursor) {
      if (++pageReads === 1) throw new Error("Stored evidence is temporarily unavailable.");
      return await new Promise<unknown>((resolve) => { finish = resolve; }) as T;
    }
    const value = await request<T>(name, payload);
    if (name === "panelSnapshot" && pageReads < 2)
      return { ...value, evidenceCursor: `8.${"d".repeat(64)}` } as T;
    return value;
  };
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "Load more evidence" }));
  const history = within(view.getByRole("region", { name: "Stored evidence" }));
  assert.match((await history.findByRole("alert")).textContent!, /temporarily unavailable/);
  assert(view.getByRole("heading", { name: "Look-back: REF-100G" }));
  assert.equal(view.getByRole("region", { name: "Look-back content" }).getAttribute("aria-busy"), "false");
  fireEvent.click(history.getByRole("button", { name: "Retry stored evidence" }));
  await waitFor(() => assert(finish));
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await waitFor(() => assert(!view.queryByRole("button", { name: /stored evidence/i })));
  await act(async () => finish!({
    evidence: [{ hash, inputs: [{ headline: "Old input", evidence: "Outdated page" }], confirmers: [] }],
  }));
  assert(!view.queryByText("Outdated page"));
});

test("stored evidence can check a full filtered page without promising more visible entries", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const first = `0.${app.snapshot().revision}`;
  const later = `8.${"d".repeat(64)}`;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot" && payload?.evidenceCursor) {
      app.calls.push({ name, payload });
      return { evidence: [], evidenceCursor: payload.evidenceCursor === first ? later : undefined } as T;
    }
    const value = await request<T>(name, payload);
    return name === "panelSnapshot" ? { ...value, evidenceCursor: first, evidence: [] } as T : value;
  };
  const view = render(<App mode="panel" client={app.client} />);
  const history = within(await view.findByRole("region", { name: "Stored evidence" }));
  assert(!history.queryByText(/More stored evidence is available/));
  fireEvent.click(history.getByRole("button", { name: "Load stored evidence" }));
  assert(await history.findByText("No visible stored evidence found."));
  assert.deepEqual(app.calls.filter(({ payload }) => payload?.evidenceCursor).map(({ payload }) => payload!.evidenceCursor), [
    first, later,
  ]);
});

test("the impact record waits for all verified evidence when opened before history", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const hash = app.snapshot().report!.hash;
  app.evidence.push({ hash, computed: "Current calculation", inputs: [], confirmers: [] });
  let finish: ((value: unknown) => void) | undefined;
  let pageReads = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot" && payload?.evidenceCursor) {
      pageReads++;
      return await new Promise<unknown>((resolve) => { finish = resolve; }) as T;
    }
    const value = await request<T>(name, payload);
    return name === "panelSnapshot"
      ? { ...value, evidenceCursor: `8.${"d".repeat(64)}` } as T
      : value;
  };
  const view = render(<App mode="panel" client={app.client} />);
  const summary = await view.findByText("Show the record");
  assert.equal(finish, undefined);
  const disclosure = summary.closest("details")!;
  await act(async () => {
    disclosure.open = true;
    fireEvent(disclosure, new dom.window.Event("toggle"));
  });
  await waitFor(() => assert(finish));
  assert(!view.queryByText("Record evidence hash (SHA-256)"));
  await act(async () => finish!({
    evidence: [{ hash, inputs: [{ headline: "Later receipt", evidence: "Evidence on the second page" }], confirmers: [] }],
  }));
  assert(await view.findByText("Evidence on the second page"));
  assert(view.getByText("Record evidence hash (SHA-256)"));
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await waitFor(() => assert.equal(pageReads, 2));
  assert(!view.queryByText("Evidence on the second page"));
  assert(!view.queryByText("Record evidence hash (SHA-256)"));
  await act(async () => finish!({ evidence: [] }));
  assert(await view.findByText("Record evidence hash (SHA-256)"));
  assert(!view.queryByText("Evidence on the second page"));
});

test("containment controls fail closed without an action handler", () => {
  const view = render(
    <Panel data={fixture().snapshot()} openIssue={() => {}} />,
  );
  for (const action of [/^Hold lot /, /^Draft notice for lot /])
    for (const button of view.getAllByRole("button", { name: action }))
      assert(button.hasAttribute("disabled"));
  assert(view.getByText(/Notices are drafts for a human to send/));
});

test("Hold, second-person approval and draft navigation use the saved policy evidence", async () => {
  const app = fixture();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  fireEvent.click(view.getByRole("radio", { name: "Gradual" }));
  const lot = view.getByRole("rowheader", { name: "2292" }).closest("tr")!;
  const initialRevision = app.snapshot().revision;
  fireEvent.click(within(lot).getByRole("button", { name: "Hold lot 2292" }));
  await waitFor(() =>
    assert.match(lot.textContent!, /awaiting second-person approval/),
  );
  assert(
    within(lot)
      .getByRole("button", { name: "Approve release for lot 2292" })
      .hasAttribute("disabled"),
  );
  app.flags.secondPerson = true;
  await act(async () => app.externalChange());
  fireEvent.click(within(lot).getByRole("button", { name: "Approve release for lot 2292" }));
  await waitFor(() =>
    assert.match(lot.textContent!, /second-person approval recorded/),
  );
  fireEvent.click(within(lot).getByRole("button", { name: "Draft notice for lot 2292" }));
  fireEvent.click(
    await within(lot).findByRole("button", { name: "Open draft LAB-99" }),
  );
  for (const action of ["holdLot", "signRelease", "draftNotice"])
    assert.deepEqual(app.calls.find((call) => call.name === action)!.payload, {
      lotId: "2292",
      hash: app.snapshot().report!.hash,
      revision: action === "holdLot" ? initialRevision : app.snapshot().revision,
    });
  assert.deepEqual(app.calls.filter(({ name }) => name === "openIssue"), [
    { name: "openIssue", payload: { key: "LAB-99" } },
  ]);
});

test("the panel withdraws the selected obsolete draft and exports both evidence revisions", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  const original = { calibrationIssueId: "10011", hash: "a".repeat(64), revision: "b".repeat(64) };
  const draft = { issueId: "10099", issueKey: "LAB-99" };
  let withdrawn = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "withdrawNotice") {
      app.calls.push({ name, payload });
      withdrawn = true;
      return {} as T;
    }
    const result = await request<T>(name, payload);
    if (name === "panelSnapshot") {
      const panel = result as PanelData;
      const q2 = panel.containment!.holds.find(({ lotId }) => lotId === "GP-26Q2")!;
      if (!withdrawn) q2.obsoleteNotice = { ...draft, mayWithdraw: true };
      else q2.withdrawals = [{
        ...draft, customer: "Fictional Customer B", original,
        superseding: { calibrationIssueId: "10011", hash: panel.report!.hash, revision: panel.revision },
      }];
    }
    return result;
  };
  const view = render(<App mode="panel" client={app.client} />);
  const button = await view.findByRole("button", { name: "Withdraw draft LAB-99" });
  assert(view.getByRole("button", { name: "Open obsolete draft LAB-99" }));
  fireEvent.click(button);
  assert(await view.findByText("Customer notice withdrawn. The Jira draft and its edits are preserved."));
  const shown = app.snapshot();
  assert.deepEqual(app.calls.filter(({ name }) => name === "withdrawNotice"), [{
    name: "withdrawNotice",
    payload: { lotId: "GP-26Q2", noticeIssueId: "10099", hash: shown.report!.hash, revision: shown.revision },
  }]);
  assert(view.getByRole("button", { name: "Open withdrawn draft LAB-99" }));
  fireEvent.click(view.getByText("Show the record", { exact: true }));
  const withdrawal = await view.findByRole("heading", { name: "Withdrawn customer drafts" });
  const text = withdrawal.parentElement!.textContent!;
  assert.match(text, /Fictional Customer B.*GP-26Q2.*LAB-99/);
  assert(text.includes(original.revision));
  assert(text.includes(shown.revision));
  const before = impactRecord(shown.report!, "mg", shown.containment!.holds, []);
  const q2 = shown.containment!.holds.find(({ lotId }) => lotId === "GP-26Q2")!;
  q2.withdrawals = [{
    ...draft, customer: "Fictional Customer B", original,
    superseding: { calibrationIssueId: "10011", hash: shown.report!.hash, revision: shown.revision },
  }];
  const after = impactRecord(shown.report!, "mg", shown.containment!.holds, []);
  assert(!canonical(before).includes(original.revision));
  assert(canonical(after).includes(original.revision));
  assert(canonical(after).includes(shown.revision));
});

test("the panel explicitly resumes a withdrawal against the displayed earlier revision", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  const resumeRevision = "d".repeat(64);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "withdrawNotice") {
      app.calls.push({ name, payload });
      return {} as T;
    }
    const result = await request<T>(name, payload);
    if (name === "panelSnapshot") {
      const panel = result as PanelData;
      const draft = { issueId: "10099", issueKey: "LAB-99", mayWithdraw: false, resumeRevision };
      panel.containment!.holds.find(({ lotId }) => lotId === "GP-26Q2")!.obsoleteNotice = draft;
    }
    return result;
  };
  const view = render(<App mode="panel" client={app.client} />);
  const resume = await view.findByRole("button", { name: /Resume withdrawal.*LAB-99/ });
  assert(view.getByText(resumeRevision));
  assert(!view.queryByRole("button", { name: "Withdraw draft LAB-99" }));
  fireEvent.click(resume);
  await waitFor(() => assert.deepEqual(app.calls.find(({ name }) => name === "withdrawNotice")?.payload, {
    lotId: "GP-26Q2", noticeIssueId: "10099", hash: app.snapshot().report!.hash,
    revision: app.snapshot().revision, resumeRevision,
  }));
});

test("the panel guides manual review of an obsolete draft without verified shipment evidence", () => {
  const data = fixture("mass-v3").snapshot();
  const q2 = data.containment!.holds.find(({ lotId }) => lotId === "GP-26Q2")!;
  const draft = {
    issueId: "10099",
    issueKey: "LAB-99",
    mayWithdraw: false,
    withdrawalReason: "The draft's original flagged shipment association could not be verified. Open the draft and reconcile it manually in Jira.",
  };
  q2.obsoleteNotice = draft;
  const view = render(<Panel data={data} openIssue={() => {}} />);
  assert(view.getByRole("button", { name: "Open obsolete draft LAB-99" }));
  assert(view.getByText(draft.withdrawalReason));
  assert(!view.queryByRole("button", { name: "Withdraw draft LAB-99" }));
});

test("the timeline previews July on corrected mass evidence and Clear preview makes no write", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  const july = {
    issueKey: "LAB-77", date: "2026-07-14T09:00:00.000Z",
    summary: "An adhesive asset label was applied to REF-100G.",
    dateSource: "asfound-event", source: "jira-link",
  };
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "onsetCandidates") return { onsetCandidates: [july], checkProposals: [] } as T;
    if (name === "whatIf") {
      app.calls.push({ name, payload });
      const data = app.snapshot();
      const { revision, ...options } = payload ?? {};
      assert.equal(revision, data.revision);
      const calibration = data.lab.calibrations.find(({ id }) => id === SAMPLES["mass-v3"].failureId)!;
      const report = reportForCalibration(data.lab, calibration, data.settings.policy, parseWhatIf(options));
      return { saved: false, ranking: [], report } as T;
    }
    return request<T>(name, payload);
  };
  const before = app.snapshot();
  await app.client.request("saveMeasurements", {
    revision: before.revision,
    rows: parseMeasurementCsv(correctedExport(before.lab)!, before.records.map(({ record }) => record)),
  });
  app.calls.length = 0;
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "Pin onset to LAB-77" }));
  const clear = await view.findByRole("button", { name: "Clear preview" });
  assert.match(view.container.textContent!, /Applied onset: 2026-07-14T09:00:00.000Z/);
  assert.match(view.container.textContent!, /Requiring review: 16 to 11/);
  fireEvent.click(clear);
  assert(!view.queryByRole("button", { name: "Clear preview" }));
  assert.doesNotMatch(view.container.textContent!, /Applied onset: 2026-07-14T09:00:00.000Z/);
  assert.doesNotMatch(view.container.textContent!, /Requiring review: 16 to 11/);
  assert.deepEqual(app.calls.filter(({ name }) => name === "whatIf"), [{
    name: "whatIf", payload: { revision: app.snapshot().revision, pinnedOnset: july.date },
  }]);
  assert(!app.calls.some(({ name }) => ["saveMeasurements", "proposeOnset", "approveOnset"].includes(name)));
});

test("a rejected hold reports the failure beside the focused lot and Refresh never repeats the write", async () => {
  const app = fixture("mass-v3");
  app.flags.failContainment = true;
  const view = render(<App mode="panel" client={app.client} />);
  const link = await view.findByRole("link", { name: "Review containment" });
  const destination = document.getElementById((link as HTMLAnchorElement).hash.slice(1))!;
  destination.focus();
  const hold = view.getByRole("button", { name: "Hold lot GP-26Q4" });
  const lot = within(hold.closest("tr")!);
  hold.focus();
  fireEvent.click(hold);
  const alert = await lot.findByRole("alert");
  assert.match(alert.textContent!, /evidence changed/);
  assert.match(alert.textContent!, /Try Hold again if needed/);
  assert.ok(document.activeElement === alert.closest(".problem"), "Focus moves to the failure beside the lot");
  assert.equal(hold.getAttribute("aria-disabled"), "true");
  assert.ok(view.queryByText(/Held ·/) === null);
  const refresh = lot.getByRole("button", { name: "Refresh Look-back" });
  refresh.focus();
  app.flags.failContainment = false;
  await act(async () => fireEvent.click(refresh));
  assert.ok(document.activeElement === destination);
  assert.ok(lot.queryByRole("alert") === null);
  assert.equal(hold.getAttribute("aria-disabled"), "false");
  assert.equal(app.calls.filter((call) => call.name === "panelSnapshot").length, 2);
  assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1);
  assert.ok(view.queryByText(/Held ·/) === null);
  fireEvent.click(hold);
  await lot.findByText("Held · awaiting second-person approval");
  assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 2);
});

for (const trigger of ["realtime invalidation", "stale action rejection"])
  test(`an approved draft stays hidden after ${trigger} until a fresh snapshot succeeds`, async () => {
    const app = fixture();
    const request = app.client.request.bind(app.client);
    let revised = false;
    app.client.request = async <T,>(
      name: string,
      payload?: Record<string, unknown>,
    ) => {
      const value = await request<T>(name, payload);
      if (name !== "panelSnapshot" || !revised) return value;
      const panel = value as PanelData;
      panel.containment!.holds = panel.containment!.holds.map((hold) => ({
        lotId: hold.lotId,
        held: hold.held,
        approved: false,
        maySign: false,
      }));
      return panel as T;
    };
    const initial = app.snapshot();
    const input = {
      lotId: "2292",
      hash: initial.report!.hash,
      revision: initial.revision,
    };
    await request("holdLot", input);
    await request("draftNotice", input);
    app.flags.secondPerson = true;
    const view = render(<App mode="panel" client={app.client} />);
    fireEvent.click(await view.findByRole("button", { name: /^Approve release for lot / }));
    assert(await view.findByText(/Second-person approval recorded. The lot remains held/));
    const lot = view.getByRole("rowheader", { name: "2292" }).closest("tr")!;
    assert(within(lot).getByRole("button", { name: "Open draft LAB-99" }));
    assert(within(lot).getByText(/Held · second-person approval recorded/));

    revised = true;
    app.flags.failRead = true;
    if (trigger === "realtime invalidation") {
      await act(async () => app.externalChange());
      assert.match((await view.findByRole("alert")).textContent!, /Jira permission denied/);
    } else {
      app.flags.failContainment = true;
      fireEvent.click(within(lot).getByRole("button", { name: "Draft notice for lot 2292" }));
      assert.match((await view.findByRole("alert")).textContent!, /evidence changed/);
      assert(!view.queryByRole("button", { name: "Open draft LAB-99" }), "The rejected action left the old draft visible");
      fireEvent.click(within(lot).getByRole("button", { name: "Refresh Look-back" }));
      await waitFor(() => assert.match(view.getByRole("alert").textContent!, /Jira permission denied/));
    }
    assert(!view.queryByRole("button", { name: "Open draft LAB-99" }), "The failed snapshot left the old draft visible");
    assert(!view.queryAllByText(/second-person approval recorded/i).length);
    assert(!view.queryAllByText(/No hold placed/).length);
    assert(within(lot).getByRole("button", { name: "Draft notice for lot 2292" }).hasAttribute("disabled"));

    app.flags.failRead = false;
    fireEvent.click(trigger === "realtime invalidation" ? view.getByRole("button", { name: "Retry" }) : within(lot).getByRole("button", { name: "Refresh Look-back" }));
    assert(await within(lot).findByText(/awaiting second-person approval/));
    assert.ok(view.queryByRole("button", { name: "Open draft LAB-99" }) === null);
    assert.ok(view.queryByRole("alert") === null);
    assert(!within(lot).getByRole("button", { name: "Draft notice for lot 2292" }).hasAttribute("disabled"));
  });

test("an action snapshot overtaken by invalidation cannot revive the old approval", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const initial = app.snapshot();
  const input = { lotId: "2292", hash: initial.report!.hash, revision: initial.revision };
  await request("holdLot", input);
  await request("draftNotice", input);
  let pause = false;
  let finish: (() => void) | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const value = await request<T>(name, payload);
    if (pause && name === "panelSnapshot") {
      pause = false;
      await new Promise<void>((resolve) => { finish = resolve; });
    }
    return value;
  };
  app.flags.secondPerson = true;
  const view = render(<App mode="panel" client={app.client} />);
  const approve = await view.findByRole("button", { name: /^Approve release for lot / });
  pause = true;
  fireEvent.click(approve);
  await waitFor(() => assert(finish));
  app.flags.failRead = true;
  await act(async () => app.externalChange());
  await act(async () => finish!());
  assert.match((await view.findByRole("alert")).textContent!, /Jira permission denied/);
  assert(!view.queryByRole("button", { name: "Open draft LAB-99" }));
  assert(!view.queryAllByText(/second-person approval recorded/i).length);
});

for (const hasReport of [true, false])
  test(`the panel recovers a historical notice ${hasReport ? "for an excluded lot" : "without a current report"}`, async () => {
    const app = fixture();
    const request = app.client.request.bind(app.client);
    const lotId = "2292";
    let recoverable = true;
    app.flags.empty = !hasReport;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      const value = await request<T>(name, payload);
      if (name === "recoverNotice") {
        recoverable = false;
        return { lotId } as T;
      }
      if (name !== "panelSnapshot") return value;
      const panel = value as PanelData;
      if (panel.report)
        panel.report.lots = panel.report.lots.filter((lot) => lot.lot !== lotId);
      return {
        ...panel,
        containment: { ...panel.containment, historicalNoticeLots: recoverable ? [lotId] : [] },
      } as T;
    };
    const view = render(<App mode="panel" client={app.client} />);
    const history = await view.findByRole("region", { name: "Historical notices" });
    fireEvent.click(within(history).getByRole("button", { name: `Resume notice for ${lotId}` }));
    assert(await view.findByText(/Historical notice completed/));
    assert.deepEqual(app.calls.filter(({ name }) => name === "recoverNotice"), [
      { name: "recoverNotice", payload: { lotId, revision: app.snapshot().revision } },
    ]);
    assert(!app.calls.some(({ name }) => name === "draftNotice"));
    assert(!view.queryByRole("region", { name: "Historical notices" }));
    assert(!view.queryByRole("button", { name: /Open draft/ }));
  });

test("Lab retains an explicit calibration expiry in the saved record", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  await view.findByLabelText("Recorded value");
  fireEvent.click(view.getByRole("button", { name: "Calibrations" }));
  fireEvent.change(
    view.getByLabelText("Calibration valid until (ISO, optional)"),
    { target: { value: "2027-01-01T00:00:00.000Z" } },
  );
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    assert.match(view.getByRole("status").textContent!, /Saved/),
  );
  const saved = app.calls.find((call) => call.name === "saveRecord")!.payload!
    .record as LabRecord;
  assert.equal(saved.kind, "calibration");
  assert(
    saved.kind === "calibration" &&
      saved.data.validUntil === "2027-01-01T00:00:00.000Z",
  );
});

test("loading state stays neutral until its resolver reply arrives", async () => {
  const app = fixture();
  let finish: ((value: PanelSnapshot) => void) | undefined;
  const client = {
    ...app.client,
    request: <T,>() =>
      new Promise<T>((resolve) => {
        finish = (value) => resolve(value as T);
      }),
  };
  const view = render(<App mode="panel" client={client} />);
  assert.match(view.getByRole("status").textContent!, /Reading the calibration, lots and approvals/);
  assert.ok(view.queryByText("No failed calibration on this item") === null);
  await act(async () => finish!(app.snapshot()));
  assert(view.getByRole("heading", { name: "Look-back: REF-100G" }));
});

test("the panel retries the setup lease reason automatically with bounded backoff and then loads", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let busy = 2;
  let reads = 0;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "panelSnapshot") {
      reads += 1;
      if (busy > 0) {
        busy -= 1;
        throw new Error("Lab setup or another operation is running; retry shortly.");
      }
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 8; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 8; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  try {
    await flush();
    assert.equal(reads, 1);
    assert.ok(
      document.activeElement === document.body,
      "an automatic lease retry does not move focus on its own",
    );
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    assert.ok(view.queryByRole("alert") === null);
    assert.ok(view.queryByRole("button", { name: "Retry" }) === null);
    assert.equal(
      view.getByRole("region", { name: "Look-back content" }).getAttribute("aria-busy"),
      "true",
    );
    await advance(1999);
    assert.equal(reads, 1, "the first retry waits two seconds");
    await advance(1);
    assert.equal(reads, 2);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    assert.ok(view.queryByRole("alert") === null);
    await advance(3999);
    assert.equal(reads, 2, "the second retry waits four seconds");
    await advance(1);
    assert.equal(reads, 3);
    assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    assert.ok(view.queryByRole("alert") === null);
    assert.doesNotMatch(view.getByRole("status").textContent!, /Updating evidence/);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("the panel stops after four setup lease attempts and offers a manual Retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let busy = 4;
  let reads = 0;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "panelSnapshot") {
      reads += 1;
      if (busy > 0) {
        busy -= 1;
        throw new Error("Lab setup or another operation is running; retry shortly.");
      }
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 8; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 8; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  try {
    await flush();
    assert.equal(reads, 1);
    await advance(2000);
    assert.equal(reads, 2);
    await advance(4000);
    assert.equal(reads, 3);
    await advance(8000);
    assert.equal(reads, 4);
    const alert = view.getByRole("alert");
    assert.match(
      alert.textContent!,
      /Lab setup or another operation is running; retry shortly\./,
    );
    const retry = within(alert).getByRole("button", { name: "Retry" });
    assert.ok(view.queryByText("Updating evidence…") === null);
    await advance(20000);
    assert.equal(reads, 4, "no further retry follows the fourth attempt");
    fireEvent.click(retry);
    await flush();
    assert.equal(reads, 5, "manual Retry starts a fresh attempt");
    assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    assert.ok(view.queryByRole("alert") === null);
    assert.ok(
      document.activeElement === view.getByRole("status"),
      "focus recovers to the status region after a manual Retry",
    );
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a hold whose post-write read hits the setup lease reports success after the automatic retry without a stale warning", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let leaseReads = 0;
  let failNext = false;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "holdLot") {
      const value = await request<T>(name, payload);
      failNext = true;
      return value;
    }
    if (name === "panelSnapshot" && failNext) {
      failNext = false;
      leaseReads += 1;
      throw new Error("Lab setup or another operation is running; retry shortly.");
    }
    return request<T>(name, payload);
  };
  const proto = dom.window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (options?: unknown) => void;
  };
  const originalScroll = proto.scrollIntoView;
  const scrolled: { node: Element; options?: unknown }[] = [];
  proto.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ node: this, options });
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  try {
    await flush();
    const row = view.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Hold lot GP-26Q4" }));
    await flush();
    assert.equal(leaseReads, 1, "the post-write read hit the setup lease once");
    assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1);
    assert.equal(view.getByRole("status").textContent, "Updating evidence…");
    assert.doesNotMatch(view.container.textContent!, /could not be read/);
    assert.ok(view.queryByRole("alert") === null);
    await act(async () => {
      t.mock.timers.tick(2000);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
    assert.equal(
      view.getByRole("status").textContent,
      "Lot held. Release needs second-person approval.",
    );
    assert.doesNotMatch(view.container.textContent!, /could not be read/);
    assert.ok(view.queryByRole("alert") === null);
    assert.equal(app.calls.filter((call) => call.name === "holdLot").length, 1, "the write is never repeated");
    assert.match(
      row.querySelector<HTMLTableCellElement>('td[data-label="Disposition"]')!.textContent!,
      /Held · awaiting second-person approval/,
    );
    assert.ok(
      scrolled.some(
        ({ node, options }) =>
          node === row &&
          (options as { block?: string } | undefined)?.block === "nearest",
      ),
      "the acted row is kept in view after the retry lands",
    );
  } finally {
    view.unmount();
    if (originalScroll) proto.scrollIntoView = originalScroll;
    else delete proto.scrollIntoView;
    t.mock.timers.reset();
  }
});

test("a Lab load that hits the setup lease shows the alert at once and is not retried automatically", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "labSnapshot") {
      reads += 1;
      throw new Error("Lab setup or another operation is running; retry shortly.");
    }
    return request<T>(name, payload);
  };
  const view = render(<App mode="lab" client={app.client} />);
  try {
    await act(async () => {
      for (let index = 0; index < 16; index++) await Promise.resolve();
    });
    assert.match(
      view.getByRole("alert").textContent!,
      /Lab setup or another operation is running; retry shortly\./,
    );
    assert.equal(reads, 1);
    assert.ok(view.queryByText("Updating evidence…") === null);
    await act(async () => {
      t.mock.timers.tick(20000);
      for (let index = 0; index < 16; index++) await Promise.resolve();
    });
    assert.equal(reads, 1, "Lab loads never retry the setup lease automatically");
    assert.match(
      view.getByRole("alert").textContent!,
      /Lab setup or another operation is running; retry shortly\./,
    );
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("unmounting the panel during the setup lease wait clears the pending retry timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    if (name === "panelSnapshot") {
      reads += 1;
      throw new Error("Lab setup or another operation is running; retry shortly.");
    }
    return request<T>(name, payload);
  };
  type TimerHandle = ReturnType<typeof setTimeout>;
  const mockSetTimeout = globalThis.setTimeout as (handler: () => void, delay?: number) => TimerHandle;
  const mockClearTimeout = globalThis.clearTimeout as (handle?: TimerHandle) => void;
  const armed = new Map<TimerHandle, number | undefined>();
  globalThis.setTimeout = ((handler: () => void, delay?: number) => {
    const handle = mockSetTimeout(() => {
      armed.delete(handle);
      handler();
    }, delay);
    armed.set(handle, delay);
    return handle;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((handle?: TimerHandle) => {
    if (handle !== undefined) armed.delete(handle);
    mockClearTimeout(handle);
  }) as unknown as typeof clearTimeout;
  const view = render(<App mode="panel" client={app.client} />);
  try {
    await act(async () => {
      for (let index = 0; index < 16; index++) await Promise.resolve();
    });
    assert.equal(reads, 1);
    assert.deepEqual([...armed.values()], [8000, 2000], "the slow-load and lease retry timers are waiting");
    view.unmount();
    assert.deepEqual([...armed.values()], [], "unmount clears the pending retry timer");
    await act(async () => {
      t.mock.timers.tick(20000);
      for (let index = 0; index < 16; index++) await Promise.resolve();
    });
    assert.equal(reads, 1, "no retry runs after unmount");
  } finally {
    globalThis.setTimeout = mockSetTimeout as unknown as typeof setTimeout;
    globalThis.clearTimeout = mockClearTimeout as unknown as typeof clearTimeout;
    t.mock.timers.reset();
  }
});

test("a panel load error other than the setup lease reason is shown at once and not retried", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  app.flags.failRead = true;
  const view = render(<App mode="panel" client={app.client} />);
  try {
    await act(async () => {
      for (let index = 0; index < 8; index++) await Promise.resolve();
    });
    assert.match(view.getByRole("alert").textContent!, /Jira permission denied/);
    assert.ok(view.queryByText("Updating evidence…") === null);
    assert.equal(view.getByRole("status").textContent, "");
    assert.equal(app.calls.filter((call) => call.name === "panelSnapshot").length, 1);
    await act(async () => {
      t.mock.timers.tick(20000);
      for (let index = 0; index < 8; index++) await Promise.resolve();
    });
    assert.equal(app.calls.filter((call) => call.name === "panelSnapshot").length, 1);
    assert.ok(view.queryByText("Updating evidence…") === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

const STORAGE_FIRST =
  "Preparing lab storage for first use: 0 of 22 steps are ready. Retry continues setup.";
const STORAGE_NEXT =
  "Preparing lab storage for first use: 8 of 22 steps are ready. Retry continues setup.";

for (const mode of ["lab", "panel"] as const)
  test(`a cold ${mode} load counts down, honours retryAfterSeconds and loads by itself after storage prepares`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = fixture("mass-v3");
    const request = app.client.request.bind(app.client);
    const snapshotName = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    let reads = 0;
    let prepares = 0;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === snapshotName) {
        reads += 1;
        if (reads === 1) throw new StoragePendingError(STORAGE_FIRST, 2);
        if (reads === 2) throw new StoragePendingError(STORAGE_NEXT);
      }
      if (name === "prepareStorage") {
        prepares += 1;
        if (prepares === 1)
          throw new StoragePendingError(
            `${STORAGE_NEXT} Forge SQL DDL cooldown active (2 s).`,
            2,
          );
        return {} as T;
      }
      return request<T>(name, payload);
    };
    const flush = async () => {
      await act(async () => {
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const advance = async (ms: number) => {
      await act(async () => {
        t.mock.timers.tick(ms);
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const view = render(<App mode={mode} client={app.client} />);
    const status = () =>
      view.container.querySelector(".notebook-feedback p.status")!.textContent;
    try {
      await flush();
      assert.equal(reads, 1);
      assert.equal(status(), `${STORAGE_FIRST} Retrying in 2 s…`);
      assert.equal(view.getByRole("status").textContent, status());
      assert.ok(view.queryByRole("alert") === null);
      assert.ok(view.queryByRole("button", { name: "Retry" }) === null);
      await advance(1000);
      assert.equal(status(), `${STORAGE_FIRST} Retrying in 1 s…`);
      assert.equal(prepares, 0);
      await advance(1000);
      assert.equal(prepares, 1);
      assert.equal(reads, 1, "a cooldown reply is waited out before the next read");
      assert.equal(
        status(),
        `${STORAGE_NEXT} Forge SQL DDL cooldown active (2 s). Retrying in 2 s…`,
      );
      await advance(1000);
      assert.equal(
        status(),
        `${STORAGE_NEXT} Forge SQL DDL cooldown active (2 s). Retrying in 1 s…`,
      );
      await advance(1000);
      assert.equal(prepares, 2);
      assert.equal(reads, 2);
      assert.equal(status(), STORAGE_NEXT);
      await advance(2999);
      assert.equal(prepares, 2, "a reply without retryAfterSeconds waits three seconds");
      assert.equal(reads, 2);
      assert.equal(status(), STORAGE_NEXT);
      await advance(1);
      assert.equal(prepares, 3);
      assert.equal(reads, 3);
      assert.ok(view.queryByRole("alert") === null);
      assert.doesNotMatch(status(), /Preparing lab storage/);
      if (mode === "lab") assert.ok(view.getByRole("tab", { name: "Look-back" }));
      else assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    } finally {
      view.unmount();
      t.mock.timers.reset();
    }
  });

for (const mode of ["lab", "panel"] as const)
  test(`a ${mode} storage wait that does not advance three times stops with one Retry button and no further calls`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = fixture("mass-v3");
    const request = app.client.request.bind(app.client);
    const snapshotName = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    const stalled =
      "Preparing lab storage for first use: 7 of 22 steps are ready. Retry continues setup.";
    let reads = 0;
    let prepares = 0;
    let ready = false;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === snapshotName) {
        reads += 1;
        if (!ready) throw new StoragePendingError(stalled);
      }
      if (name === "prepareStorage") {
        prepares += 1;
        if (!ready) throw new StoragePendingError(stalled);
        return {} as T;
      }
      return request<T>(name, payload);
    };
    const flush = async () => {
      await act(async () => {
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const advance = async (ms: number) => {
      await act(async () => {
        t.mock.timers.tick(ms);
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const view = render(<App mode={mode} client={app.client} />);
    const status = () =>
      view.container.querySelector(".notebook-feedback p.status")!.textContent;
    try {
      await flush();
      assert.equal(reads, 1);
      assert.equal(status(), stalled);
      assert.equal(prepares, 0);
      await advance(3000);
      assert.equal(prepares, 1);
      assert.equal(status(), stalled);
      assert.ok(view.queryByRole("alert") === null);
      await advance(3000);
      assert.equal(prepares, 2);
      await advance(3000);
      assert.equal(prepares, 3);
      const alert = view.getByRole("alert");
      assert.equal(alert.textContent, `${stalled}Retry`);
      assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
      assert.equal(view.getAllByRole("button", { name: "Retry" }).length, 1);
      assert.equal(status(), "");
      assert.ok(view.queryByText(/Retrying in/) === null);
      await advance(20000);
      assert.equal(prepares, 3, "no further prepare call follows the stop");
      assert.equal(reads, 1, "no further read follows the stop");
      ready = true;
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await flush();
      assert.equal(reads, 2);
      assert.ok(view.queryByRole("alert") === null);
      if (mode === "lab") assert.ok(view.getByRole("tab", { name: "Look-back" }));
      else assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
      assert.ok(
        document.activeElement ===
          view.container.querySelector(".notebook-feedback p.status"),
        "focus recovers to the status region after a manual Retry",
      );
    } finally {
      view.unmount();
      t.mock.timers.reset();
    }
  });

test("a panel storage wait stops after the shared cooldown cap of ten repeats", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot")
      throw new StoragePendingError(STORAGE_FIRST, 1);
    if (name === "prepareStorage") {
      prepares += 1;
      throw new StoragePendingError(
        `Preparing lab storage for first use: ${prepares} of 22 steps are ready. Retry continues setup. Forge SQL DDL cooldown active (1 s).`,
        1,
      );
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  try {
    await flush();
    assert.equal(prepares, 0);
    for (let call = 1; call <= 10; call++) {
      await advance(1000);
      assert.equal(prepares, call);
      if (call < 10) assert.ok(view.queryByRole("alert") === null);
    }
    assert.match(
      view.getByRole("alert").textContent!,
      /10 of 22 steps are ready\..*Forge SQL DDL cooldown active \(1 s\)\./,
    );
    await advance(60000);
    assert.equal(prepares, 10, "no cooldown waits continue past the shared cap");
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("Lab opened before setup shows the shared setup message instead of the unavailable text", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") throw new Error(SETUP_REQUIRED);
    return request<T>(name, payload);
  };
  const view = render(<App mode="lab" client={app.client} />);
  const alert = await view.findByRole("alert");
  assert.equal(
    SETUP_REQUIRED,
    "Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure.",
  );
  assert.ok(alert.textContent!.startsWith(SETUP_REQUIRED));
  assert.ok(view.queryByText(/The requested evidence is unavailable/) === null);
});

for (const mode of ["lab", "panel"] as const)
  test(`a ${mode} load stops at the unchanged cap when prepareStorage succeeds but the read stays pending`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = fixture("mass-v3");
    const request = app.client.request.bind(app.client);
    const snapshotName = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    let reads = 0;
    let prepares = 0;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === snapshotName) {
        reads += 1;
        throw new StoragePendingError(STORAGE_FIRST);
      }
      if (name === "prepareStorage") {
        prepares += 1;
        return {} as T;
      }
      return request<T>(name, payload);
    };
    const flush = async () => {
      await act(async () => {
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const advance = async (ms: number) => {
      await act(async () => {
        t.mock.timers.tick(ms);
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const view = render(<App mode={mode} client={app.client} />);
    const status = () =>
      view.container.querySelector(".notebook-feedback p.status")!.textContent;
    try {
      await flush();
      assert.equal(reads, 1);
      assert.equal(prepares, 0);
      assert.equal(status(), STORAGE_FIRST);
      for (let cycle = 1; cycle <= 3; cycle++) {
        await advance(3000);
        assert.equal(prepares, cycle);
        assert.equal(reads, 1 + cycle);
        if (cycle < 3) {
          assert.ok(view.queryByRole("alert") === null);
          assert.equal(status(), STORAGE_FIRST);
        }
      }
      const alert = view.getByRole("alert");
      assert.equal(alert.textContent, `${STORAGE_FIRST}Retry`);
      assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
      assert.equal(view.getAllByRole("button", { name: "Retry" }).length, 1);
      assert.equal(status(), "");
      await advance(60000);
      assert.equal(prepares, 3, "no prepareStorage call follows the stop");
      assert.equal(reads, 4, "no read follows the stop");
    } finally {
      view.unmount();
      t.mock.timers.reset();
    }
  });

for (const mode of ["lab", "panel"] as const)
  test(`a ${mode} load stops at the cooldown cap when prepareStorage succeeds but the read stays in cooldown`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const app = fixture("mass-v3");
    const request = app.client.request.bind(app.client);
    const snapshotName = mode === "panel" ? "panelSnapshot" : "labSnapshot";
    const waiting = `${STORAGE_FIRST} Forge SQL DDL cooldown active (1 s).`;
    let reads = 0;
    let prepares = 0;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === snapshotName) {
        reads += 1;
        throw new StoragePendingError(waiting, 1);
      }
      if (name === "prepareStorage") {
        prepares += 1;
        return {} as T;
      }
      return request<T>(name, payload);
    };
    const flush = async () => {
      await act(async () => {
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const advance = async (ms: number) => {
      await act(async () => {
        t.mock.timers.tick(ms);
        for (let index = 0; index < 32; index++) await Promise.resolve();
      });
    };
    const view = render(<App mode={mode} client={app.client} />);
    const status = () =>
      view.container.querySelector(".notebook-feedback p.status")!.textContent;
    try {
      await flush();
      assert.equal(reads, 1);
      assert.equal(prepares, 0);
      assert.equal(status(), `${waiting} Retrying in 1 s…`);
      for (let cycle = 1; cycle <= 10; cycle++) {
        await advance(1000);
        assert.equal(prepares, cycle);
        assert.equal(reads, 1 + cycle);
        if (cycle < 10) {
          assert.ok(view.queryByRole("alert") === null);
          assert.equal(status(), `${waiting} Retrying in 1 s…`);
        }
      }
      const alert = view.getByRole("alert");
      assert.equal(alert.textContent, `${waiting}Retry`);
      assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
      assert.equal(view.getAllByRole("button", { name: "Retry" }).length, 1);
      assert.equal(status(), "");
      await advance(60000);
      assert.equal(prepares, 10, "no prepareStorage call follows the cooldown stop");
      assert.equal(reads, 11, "no read follows the cooldown stop");
    } finally {
      view.unmount();
      t.mock.timers.reset();
    }
  });

test("a panel busy retry after storage recovery keeps its own lease retry budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot") {
      reads += 1;
      if (reads <= 3 || reads === 5)
        throw new Error("Lab setup or another operation is running; retry shortly.");
      if (reads === 4) throw new StoragePendingError(STORAGE_FIRST);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.ok(view.queryByRole("alert") === null);
    await advance(2000);
    assert.equal(reads, 2);
    await advance(4000);
    assert.equal(reads, 3);
    await advance(8000);
    assert.equal(reads, 4);
    assert.equal(prepares, 0);
    assert.equal(status(), STORAGE_FIRST);
    await advance(3000);
    assert.equal(prepares, 1);
    assert.equal(reads, 5);
    assert.ok(
      view.queryByRole("alert") === null,
      "a busy reply after storage recovery retries instead of stopping",
    );
    assert.equal(status(), "Updating evidence…");
    await advance(1999);
    assert.equal(reads, 5);
    await advance(1);
    assert.equal(reads, 6);
    assert.ok(view.getByRole("heading", { name: "Look-back: REF-100G" }));
    assert.ok(view.queryByRole("alert") === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a panel busy retry counts pending replies toward the unchanged cap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot") {
      reads += 1;
      if (reads % 2 === 1) throw new StoragePendingError(STORAGE_FIRST);
      throw new Error("Lab setup or another operation is running; retry shortly.");
    }
    if (name === "prepareStorage") {
      prepares += 1;
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(prepares, 0);
    assert.equal(status(), STORAGE_FIRST);
    await advance(3000);
    assert.equal(prepares, 1);
    assert.equal(reads, 2, "the busy reply waits for the two second lease retry");
    assert.ok(view.queryByRole("alert") === null);
    await advance(2000);
    assert.equal(reads, 3, "the busy retry is answered with another pending reply");
    assert.ok(
      view.queryByRole("alert") === null,
      "the pending reply is counted in the same recovery, not restarted",
    );
    await advance(3000);
    assert.equal(prepares, 2);
    assert.equal(reads, 4);
    await advance(2000);
    assert.equal(reads, 5);
    assert.ok(view.queryByRole("alert") === null);
    await advance(3000);
    assert.equal(prepares, 3);
    assert.equal(reads, 6);
    await advance(2000);
    assert.equal(reads, 7);
    const alert = view.getByRole("alert");
    assert.equal(alert.textContent, `${STORAGE_FIRST}Retry`);
    assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(view.getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(status(), "");
    await advance(60000);
    assert.equal(prepares, 3, "no prepareStorage call follows the stop");
    assert.equal(reads, 7, "no read follows the stop");
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a panel pending reply followed by three busy replies repeating stops at the unchanged cap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "panelSnapshot") {
      reads += 1;
      if ((reads - 1) % 4 === 0) throw new StoragePendingError(STORAGE_FIRST);
      throw new Error("Lab setup or another operation is running; retry shortly.");
    }
    if (name === "prepareStorage") {
      prepares += 1;
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="panel" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(prepares, 0);
    assert.equal(status(), STORAGE_FIRST);
    await advance(3000);
    assert.equal(prepares, 1);
    assert.equal(reads, 2);
    await advance(2000);
    assert.equal(reads, 3);
    await advance(4000);
    assert.equal(reads, 4);
    await advance(8000);
    assert.equal(reads, 5, "a pending reply follows the three busy retries");
    assert.ok(view.queryByRole("alert") === null);
    assert.equal(status(), STORAGE_FIRST);
    await advance(3000);
    assert.equal(prepares, 2);
    assert.equal(reads, 6);
    await advance(2000);
    assert.equal(reads, 7);
    await advance(4000);
    assert.equal(reads, 8);
    await advance(8000);
    assert.equal(reads, 9);
    assert.ok(
      view.queryByRole("alert") === null,
      "the second pending reply is still counted toward the cap",
    );
    await advance(3000);
    assert.equal(prepares, 3);
    assert.equal(reads, 10);
    await advance(2000);
    assert.equal(reads, 11);
    await advance(4000);
    assert.equal(reads, 12);
    await advance(8000);
    assert.equal(reads, 13);
    const alert = view.getByRole("alert");
    assert.equal(alert.textContent, `${STORAGE_FIRST}Retry`);
    assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(view.getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(status(), "");
    await advance(60000);
    assert.equal(prepares, 3, "no prepareStorage call follows the stop");
    assert.equal(reads, 13, "no read follows the stop");
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a Lab load keeps the setup wording while the post-setup read is still pending", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  let releaseRead: (() => void) | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      if (reads === 1) throw new StoragePendingError(STORAGE_FIRST);
      if (reads === 2)
        await new Promise<void>((resolve) => {
          releaseRead = resolve;
        });
    }
    if (name === "prepareStorage") {
      prepares += 1;
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(status(), STORAGE_FIRST);
    await advance(3000);
    assert.equal(prepares, 1);
    assert.equal(reads, 2);
    assert.ok(releaseRead, "the post-setup read started");
    assert.equal(status(), STORAGE_FIRST);
    assert.ok(view.queryByText("Updating evidence…") === null);
    assert.equal(view.getByRole("status").textContent, STORAGE_FIRST);
    releaseRead!();
    await flush();
    assert.ok(view.getByRole("tab", { name: "Look-back" }));
    assert.ok(view.queryByRole("alert") === null);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("unmounting during a cold storage countdown stops before prepareStorage", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      throw new StoragePendingError(STORAGE_FIRST, 5);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(prepares, 0);
    assert.equal(status(), `${STORAGE_FIRST} Retrying in 5 s…`);
    await advance(1000);
    assert.equal(status(), `${STORAGE_FIRST} Retrying in 4 s…`);
    await advance(1000);
    assert.equal(status(), `${STORAGE_FIRST} Retrying in 3 s…`);
    assert.equal(prepares, 0);
    view.unmount();
    await flush();
    assert.equal(prepares, 0, "no prepareStorage call starts after unmount");
    assert.equal(reads, 1, "no read starts after unmount");
    await advance(30000);
    assert.equal(prepares, 0);
    assert.equal(reads, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("a realtime refresh during a plain storage wait stops the old recovery loop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      if (reads === 1) throw new StoragePendingError(STORAGE_NEXT);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(prepares, 0);
    assert.equal(status(), STORAGE_NEXT);
    await advance(2500);
    assert.equal(prepares, 0, "the plain wait has not reached prepareStorage yet");
    await act(async () => {
      app.watchers.forEach((onChange) => onChange());
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
    assert.equal(reads, 2);
    assert.equal(prepares, 0, "the refreshed read replaces the waiting loop");
    assert.ok(view.getByRole("tab", { name: "Look-back" }));
    assert.ok(view.queryByRole("alert") === null);
    await advance(30000);
    assert.equal(reads, 2);
    assert.equal(prepares, 0);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("unmounting while prepareStorage is in flight stops the post-setup read", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  let releasePrepare: (() => void) | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      if (reads === 1) throw new StoragePendingError(STORAGE_FIRST);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      await new Promise<void>((resolve) => {
        releasePrepare = resolve;
      });
      return {} as T;
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  try {
    await flush();
    assert.equal(reads, 1);
    await advance(3000);
    assert.equal(prepares, 1);
    assert.ok(releasePrepare, "prepareStorage started");
    view.unmount();
    await flush();
    releasePrepare!();
    await flush();
    assert.equal(prepares, 1);
    assert.equal(reads, 1, "no post-setup read starts after unmount");
    await advance(60000);
    assert.equal(reads, 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("a non-storage error from prepareStorage stops the loop with that message and one Retry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      throw new StoragePendingError(STORAGE_FIRST);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      throw new Error("Jira permission denied");
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    await advance(3000);
    assert.equal(prepares, 1);
    const alert = view.getByRole("alert");
    assert.equal(alert.textContent, "Jira permission deniedRetry");
    assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(view.getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(status(), "");
    assert.ok(view.queryByText("Updating evidence…") === null);
    await advance(60000);
    assert.equal(prepares, 1, "no further prepareStorage call follows the stop");
    assert.equal(reads, 1, "no read follows the stop");
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("a cooldown reply and plain replies with the same setup progress count as one stalled sequence", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  const cooldown = `${STORAGE_NEXT} Forge SQL DDL cooldown active (2 s).`;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      throw new StoragePendingError(STORAGE_NEXT);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      if (prepares === 1) throw new StoragePendingError(cooldown, 2);
      throw new StoragePendingError(STORAGE_NEXT);
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    assert.equal(status(), STORAGE_NEXT);
    await advance(3000);
    assert.equal(prepares, 1);
    assert.ok(view.queryByRole("alert") === null);
    assert.equal(status(), `${cooldown} Retrying in 2 s…`);
    await advance(1000);
    assert.equal(status(), `${cooldown} Retrying in 1 s…`);
    await advance(1000);
    assert.equal(prepares, 2);
    assert.ok(view.queryByRole("alert") === null);
    assert.equal(status(), STORAGE_NEXT);
    await advance(3000);
    assert.equal(prepares, 3);
    assert.ok(view.queryByRole("alert") === null);
    await advance(3000);
    assert.equal(prepares, 4);
    const alert = view.getByRole("alert");
    assert.equal(alert.textContent, `${STORAGE_NEXT}Retry`);
    assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(status(), "");
    await advance(60000);
    assert.equal(prepares, 4, "the cooldown suffix does not reset the progress comparison");
    assert.equal(reads, 1);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("the unchanged count restarts after the setup progress advances", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let reads = 0;
  let prepares = 0;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "labSnapshot") {
      reads += 1;
      throw new StoragePendingError(STORAGE_FIRST);
    }
    if (name === "prepareStorage") {
      prepares += 1;
      throw new StoragePendingError(prepares <= 2 ? STORAGE_FIRST : STORAGE_NEXT);
    }
    return request<T>(name, payload);
  };
  const flush = async () => {
    await act(async () => {
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const advance = async (ms: number) => {
    await act(async () => {
      t.mock.timers.tick(ms);
      for (let index = 0; index < 32; index++) await Promise.resolve();
    });
  };
  const view = render(<App mode="lab" client={app.client} />);
  const status = () =>
    view.container.querySelector(".notebook-feedback p.status")!.textContent;
  try {
    await flush();
    assert.equal(reads, 1);
    for (const expected of [1, 2, 3, 4, 5]) {
      await advance(3000);
      assert.equal(prepares, expected);
      assert.ok(
        view.queryByRole("alert") === null,
        `no stop after prepareStorage call ${expected}`,
      );
      assert.equal(status(), expected <= 2 ? STORAGE_FIRST : STORAGE_NEXT);
    }
    await advance(3000);
    assert.equal(prepares, 6);
    const alert = view.getByRole("alert");
    assert.equal(alert.textContent, `${STORAGE_NEXT}Retry`);
    assert.equal(within(alert).getAllByRole("button", { name: "Retry" }).length, 1);
    assert.equal(status(), "");
    await advance(60000);
    assert.equal(prepares, 6);
    assert.equal(reads, 1);
  } finally {
    view.unmount();
    t.mock.timers.reset();
  }
});

test("resolver error has a working retry and never masquerades as an empty result", async () => {
  const app = fixture();
  app.flags.failRead = true;
  const view = render(<App mode="panel" client={app.client} />);
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /Jira permission denied/,
  );
  assert.ok(view.queryByText("No failed calibration on this item") === null);
  app.flags.failRead = false;
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  assert.ok(view.queryByRole("alert") === null);
});

test("editing a measurement sends its current revision and retains its release evidence", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  const input = await view.findByLabelText("Recorded value");
  const original = app.snapshot().lab.measurements[0];
  fireEvent.change(input, { target: { value: "99970" } });
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    assert.match(view.getByRole("status").textContent!, /Saved/),
  );
  const save = app.calls.find((call) => call.name === "saveMeasurements")!;
  assert.equal(save.payload?.revision, "1".padStart(64, "0"));
  assert.deepEqual(save.payload?.rows, [{ ...original, value: 99970 }]);
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    "99970",
  );
});

test("a missing Record edit value names the visible field", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  const input = await view.findByLabelText("Recorded value");
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.submit(input.closest("form")!);
  await waitFor(() =>
    assert.ok(
      view.getAllByRole("alert").some((alert) =>
        alert.textContent === "Enter a value for Recorded value.",
      ),
    ),
  );
  assert.equal(app.calls.some((call) => call.name === "saveMeasurements"), false);
});

test("a Record edit that changes no look-back points to the Look-back tab without a correction sentence", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const result = await request<T>(name, payload);
    if (name !== "labSnapshot" && name !== "saveMeasurements") return result;
    const view = result as unknown as {
      failures: unknown[];
      lookBacks: unknown[];
      report: unknown;
      reports: unknown;
    };
    return {
      ...view,
      failures: [],
      lookBacks: [],
      report: null,
      reports: null,
    } as T;
  };
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  const input = await view.findByLabelText("Recorded value");
  fireEvent.change(input, { target: { value: "99970" } });
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  const status = view.container.querySelector("p.status")!;
  await waitFor(() =>
    assert.equal(
      status.textContent,
      "Saved. Open the Look-back tab to see the updated evidence.",
    ),
  );
  assert.doesNotMatch(status.textContent!, /Return to the failed calibration/);
  assert.ok(view.queryByRole("button", { name: "Return to failed calibration" }) === null);
});

test("a calibration edit refreshes another mounted panel through invalidation and the real engine", async () => {
  const app = fixture();
  const editor = render(<App mode="lab" client={app.client} />);
  const panel = render(<App mode="panel" client={app.client} />);
  const edit = within(editor.container);
  const inspect = within(panel.container);
  await edit.findByLabelText("Recorded value");
  await inspect.findByRole("heading", { name: "Look-back: REF-100G" });
  const row = app
    .snapshot()
    .report!.results.find((entry) => entry.models.step.verdict === "fails")!;
  assert.equal(
    inspect
      .getByRole("button", { name: new RegExp(`^${row.measurementId},`) })
      .getAttribute("data-verdict"),
    "fails",
  );
  fireEvent.click(edit.getByRole("tab", { name: "Record edit" }));
  fireEvent.click(edit.getByRole("button", { name: "Calibrations" }));
  fireEvent.change(edit.getByLabelText("Record"), {
    target: { value: SAMPLE_FAILURE_ID },
  });
  fireEvent.change(edit.getByLabelText("As-found", { exact: true }), {
    target: { value: "0" },
  });
  fireEvent.click(edit.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    assert.equal(
      inspect
        .getByRole("button", { name: new RegExp(`^${row.measurementId},`) })
        .getAttribute("data-verdict"),
      "conforms",
    ),
  );
  assert.equal(
    (edit.getByLabelText("Record") as HTMLSelectElement).value,
    SAMPLE_FAILURE_ID,
  );
});

test("dirty fields survive a realtime update and a stale save is rejected without replacing the input", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  fireEvent.change(await view.findByLabelText("Recorded value"), {
    target: { value: "99971" },
  });
  await act(async () => app.externalChange());
  assert.match(view.getByRole("status").textContent!, /edits are preserved/);
  assert.equal(
    app.calls.filter((call) => call.name === "labSnapshot").length,
    1,
  );
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  assert.match((await view.findByRole("alert")).textContent!, /lab changed/);
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    "99971",
  );
  fireEvent.click(
    view.getByRole("button", { name: "Discard edits and refresh" }),
  );
  await waitFor(() =>
    assert.equal(
      (view.getByLabelText("Recorded value") as HTMLInputElement).value,
      String(app.snapshot().lab.measurements[0].value),
    ),
  );
});

for (const interval of ["save response", "publication"]) {
  test(`updates received while awaiting ${interval} are refreshed after saving`, async () => {
    const app = fixture();
    const request = app.client.request.bind(app.client);
    let finish: (() => void) | undefined;
    app.client.request = async <T,>(
      name: string,
      payload?: Record<string, unknown>,
    ) => {
      const response = await request<T>(name, payload);
      if (name === "saveMeasurements" && interval === "save response")
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      return response;
    };
    app.client.notify = async () => {
      if (interval === "publication")
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
    };
    const view = render(<App mode="lab" client={app.client} />);
    fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
    fireEvent.change(await view.findByLabelText("Recorded value"), {
      target: { value: "99971" },
    });
    fireEvent.click(view.getByRole("button", { name: "Save changes" }));
    await waitFor(() => assert(finish));
    await act(async () => {
      const current = app.snapshot();
      await request("saveMeasurements", {
        revision: current.revision,
        rows: [{ ...current.lab.measurements[0], value: 99972 }],
      });
      app.externalChange();
      app.externalChange();
    });
    assert.equal(
      app.calls.filter((call) => call.name === "labSnapshot").length,
      1,
    );
    assert.equal(
      (view.getByLabelText("Recorded value") as HTMLInputElement).value,
      "99971",
    );
    await act(async () => finish!());
    await waitFor(() =>
      assert.equal(
        (view.getByLabelText("Recorded value") as HTMLInputElement).value,
        "99972",
      ),
    );
    assert.equal(
      app.calls.filter((call) => call.name === "labSnapshot").length,
      2,
    );
    assert.equal(
      view.getByRole("region", { name: "Lab content" }).getAttribute("aria-busy"),
      "false",
    );
  });
}

test("an update during a failed save warns without replacing the unsaved draft", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  let fail: (() => void) | undefined;
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "saveMeasurements"
      ? new Promise<T>((_resolve, reject) => {
          fail = () =>
            reject(new Error("The lab changed. Reload before saving."));
        })
      : request<T>(name, payload);
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  fireEvent.change(await view.findByLabelText("Recorded value"), {
    target: { value: "99971" },
  });
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await act(async () => app.externalChange());
  await act(async () => fail!());
  assert.match((await view.findByRole("alert")).textContent!, /lab changed/);
  assert.match(view.getByRole("status").textContent!, /edits are preserved/);
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    "99971",
  );
  assert.equal(
    app.calls.filter((call) => call.name === "labSnapshot").length,
    1,
  );
});

test("failed publication leaves the current editor value available for retry", async () => {
  const app = fixture();
  app.flags.failSave = true;
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  fireEvent.change(await view.findByLabelText("Recorded value"), {
    target: { value: "99972" },
  });
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /Lab save interrupted/,
  );
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    "99972",
  );
  app.flags.failSave = false;
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    assert.match(view.getByRole("status").textContent!, /Saved/),
  );
});

test("CSV preview never writes and import uses the original revision and inherited release fields", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  await view.findByLabelText("CSV contents");
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: {
      value:
        "id,instrumentId,at,value,lot\nIMPORT-1,BAL-01,2026-09-01T10:00:00Z,100001,2289",
    },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  await view.findByRole("heading", {
    name: "Saved evidence vs Proposed evidence",
  });
  assert(view.getByRole("heading", { name: "1 measurements ready to import" }));
  assert.equal(
    app.calls.filter((call) => call.name.startsWith("save")).length,
    0,
  );
  assert.equal(
    app.calls.find((call) => call.name === "previewAmendment")!.payload!
      .revision,
    app.snapshot().revision,
  );
  fireEvent.click(view.getByRole("button", { name: "Import 1 measurements" }));
  await waitFor(() =>
    assert.match(view.getByRole("status").textContent!, /Saved/),
  );
  const imported = (
    app.calls.find((call) => call.name === "saveMeasurements")!.payload!
      .rows as Measurement[]
  )[0];
  assert.equal(imported.id, "IMPORT-1");
  assert.equal(imported.U, 0.2);
  assert.deepEqual(imported.decisionRule, { kind: "guarded", guardBand: 0.2 });
  assert.ok(view.queryByRole("heading", { name: "1 measurements ready to import" }) === null);
});

test("invalid CSV displays its row error and cannot import a partial batch", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  const input = await view.findByLabelText("CSV contents");
  fireEvent.change(input, {
    target: {
      value:
        "id,instrumentId,at,value,lot\nIMPORT-1,BAL-01,2026-09-01T10:00:00Z,NaN,2289",
    },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview import" }));
  assert.match(view.getByRole("alert").textContent!, /Row 2/);
  assert.ok(view.queryByRole("button", { name: /^Import \d/ }) === null);
  assert.equal(
    app.calls.filter((call) => call.name.startsWith("save")).length,
    0,
  );
});

test("unavailable realtime keeps a successful save and provides the manual refresh path", async () => {
  const app = fixture();
  app.flags.failNotify = true;
  app.flags.failWatch = true;
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  fireEvent.change(await view.findByLabelText("Recorded value"), {
    target: { value: "99973" },
  });
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await view.findByText(/Live updates are unavailable; refresh other panels/);
  assert.equal(app.snapshot().lab.measurements[0].value, 99973);
  assert(view.getByRole("button", { name: "Refresh" }));
});

test("unmount removes the realtime subscription", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  assert.equal(app.watchers.size, 1);
  view.unmount();
  assert.equal(app.watchers.size, 0);
});

test("record edits and CSV drafts cannot silently discard each other", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "Record edit" }));
  fireEvent.change(await view.findByLabelText("Recorded value"), {
    target: { value: "99975" },
  });
  assert(view.getByLabelText("CSV contents").closest("fieldset")!.disabled);
  assert(
    view.getByRole("button", { name: "Calibrations" }).hasAttribute("disabled"),
  );
  fireEvent.click(view.getByRole("button", { name: "Discard record edits" }));
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    String(app.snapshot().lab.measurements[0].value),
  );
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  fireEvent.change(view.getByLabelText("CSV contents"), {
    target: { value: "draft" },
  });
  assert(view.getByLabelText("Recorded value").closest("fieldset")!.disabled);
  fireEvent.click(view.getByRole("button", { name: "Discard CSV" }));
  assert.equal(
    view.getByLabelText("Recorded value").closest("fieldset")!.disabled,
    false,
  );
});

test("the Lab identifies a legacy guard band and explicitly repairs its lot specification", async () => {
  const app = fixture();
  const data = app.snapshot();
  const mapped = data.records.find((entry) => entry.record.kind === "lot")!;
  if (mapped.record.kind !== "lot") throw new Error("fixture lot missing");
  const lot = mapped.record.data;
  Object.assign(lot.specifications[0], {
    lower: 0.1,
    upper: 0.4,
    decisionRule: { kind: "guarded", guardBand: 0.15000000000000002 },
  });
  lot.specifications.push({ ...lot.specifications[0], instrumentId: "BAL-RECOVERY" });
  lot.instrumentIds.push("BAL-RECOVERY");
  const repairs = [lot.specifications[0], lot.specifications.at(-1)!].map((specification) => ({
    lotId: lot.id,
    instrumentId: specification.instrumentId,
  }));
  const saved: LabRecord[] = [];
  const props = {
    busy: false,
    epoch: 0,
    onDirty() {},
    openIssue() {},
    async saveMeasurements() {},
    async saveRecord(record: LabRecord) { saved.push(record); },
  };
  const view = render(<Lab {...props} data={{ ...data, guardBandRepairs: repairs, lookBacks: [{ failureId: SAMPLE_FAILURE_ID, error: "The agreed guard band exceeds half the recorded limits." }] }} />);
  assert.ok(view.getAllByRole("alert").some((alert) =>
    alert.textContent!.includes(lot.id) && alert.textContent!.includes(repairs[0].instrumentId),
  ));
  assert.equal(view.getAllByRole("button", { name: `Repair lot ${lot.id}` }).length, 1);
  fireEvent.click(view.getByRole("button", { name: `Repair lot ${lot.id}` }));
  assert.deepEqual(within(view.getByLabelText("Record")).getAllByRole("option").map((option) => option.textContent), [lot.id]);
  const band = view.getByLabelText(`Guard band for ${repairs[0].instrumentId}`) as HTMLInputElement;
  assert.equal(band.value, "0.15000000000000002");
  assert.ok(document.activeElement === band);
  view.getByRole("tab", { name: "Look-back" }).focus();
  fireEvent.click(view.getByRole("tab", { name: "Look-back" }));
  fireEvent.click(view.getByRole("button", { name: `Repair lot ${lot.id}` }));
  assert.ok(document.activeElement === band);
  assert.match(view.getByRole("tabpanel", { name: "Record edit" }).textContent!, /matching measurement.*renewed review/i);
  fireEvent.change(band, { target: { value: "0.15" } });
  fireEvent.change(view.getByLabelText("Guard band for BAL-RECOVERY"), { target: { value: "0.15" } });
  fireEvent.click(view.getByRole("button", { name: "Save guard band" }));
  await waitFor(() => assert.equal(saved.length, 1));
  const expected = structuredClone(mapped.record);
  expected.data.specifications[0].decisionRule = { kind: "guarded", guardBand: 0.15 };
  expected.data.specifications.at(-1)!.decisionRule = { kind: "guarded", guardBand: 0.15 };
  assert.deepEqual(saved[0], expected);
  view.rerender(<Lab {...props} data={{ ...data, lookBacks: [] }} />);
  assert.ok(view.queryByRole("button", { name: "Save guard band" }) === null);
  assert.ok(view.getByLabelText("Recorded value"));
});

test("a pending fallback mirror can be selected and resumed after a fresh Lab load", async () => {
  const app = fixture();
  const original = app.client.request.bind(app.client);
  app.client.request = async <T,>(
    name: string,
    payload?: Record<string, unknown>,
  ) => {
    const snapshot = await original<PanelSnapshot>(name, payload);
    if (name === "labSnapshot") {
      snapshot.settings.recordsMode = "forge-storage";
      const entry = snapshot.records.find(
        (row) => row.record.data.id === "CAL-BAL01-JUN",
      )!;
      entry.ready = false;
      entry.issueId = undefined;
      entry.issueKey = undefined;
      if (entry.record.kind === "calibration")
        entry.record.data.result = "fail";
      Object.assign(snapshot, { lookBacks: [] });
    }
    return snapshot as T;
  };
  const view = render(<App mode="lab" client={app.client} />);
  assert.match(
    (await view.findByRole("tabpanel", { name: "Look-back" })).textContent!,
    /Finish saving the pending record to see its look-back/,
  );
  fireEvent.click(view.getByRole("button", { name: "Finish CAL-BAL01-JUN" }));
  assert.equal(
    view
      .getByRole("tab", { name: "Record edit" })
      .getAttribute("aria-selected"),
    "true",
  );
  assert.equal(
    (view.getByLabelText("Record") as HTMLSelectElement).value,
    "CAL-BAL01-JUN",
  );
  assert.equal(
    (view.getByLabelText("Result") as HTMLSelectElement).value,
    "fail",
  );
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    assert.match(view.getByRole("status").textContent!, /Saved/),
  );
});

test("file reading protects the record draft until the CSV contents arrive", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  await view.findByLabelText("CSV file");
  let finish: ((text: string) => void) | undefined;
  const file = new dom.window.File([""], "measurements.csv", {
    type: "text/csv",
  });
  Object.defineProperty(file, "text", {
    value: () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  });
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  assert(view.getByLabelText("Recorded value").closest("fieldset")!.disabled);
  assert(view.getByLabelText("CSV contents").closest("fieldset")!.disabled);
  await act(async () =>
    finish!(
      "id,instrumentId,at,value,lot\nIMPORT-2,BAL-01,2026-09-01T10:00:00Z,100001,2289",
    ),
  );
  assert.equal(
    view.getByLabelText("CSV contents").closest("fieldset")!.disabled,
    false,
  );
  assert(view.getByLabelText("Recorded value").closest("fieldset")!.disabled);
  fireEvent.click(view.getByRole("button", { name: "Discard CSV" }));
  assert.equal(
    view.getByLabelText("Recorded value").closest("fieldset")!.disabled,
    false,
  );
});

test("a discarded file read cannot revive an old CSV after refresh", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  await view.findByLabelText("CSV file");
  let finish: ((text: string) => void) | undefined;
  const file = new dom.window.File([""], "measurements.csv", {
    type: "text/csv",
  });
  Object.defineProperty(file, "text", {
    value: () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  });
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  fireEvent.click(
    view.getByRole("button", { name: /Refresh|Discard edits and refresh/ }),
  );
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "labSnapshot").length,
      2,
    ),
  );
  await waitFor(() =>
    assert.equal(
      view.getByRole("region", { name: "Lab content" }).getAttribute("aria-busy"),
      "false",
    ),
  );
  await act(async () => finish!("abandoned file contents"));
  assert.equal(
    (view.getByLabelText("CSV contents") as HTMLTextAreaElement).value,
    "",
  );
  assert.equal(
    view.getByLabelText("Recorded value").closest("fieldset")!.disabled,
    false,
  );
});

test("a file read error releases both editors and offers a readable failure", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  await view.findByLabelText("CSV file");
  const file = new dom.window.File([""], "measurements.csv", {
    type: "text/csv",
  });
  Object.defineProperty(file, "text", {
    value: async () => {
      throw new Error("Local file unavailable");
    },
  });
  fireEvent.change(view.getByLabelText("CSV file"), {
    target: { files: [file] },
  });
  assert.match(
    (await view.findByRole("alert")).textContent!,
    /CSV file could not be read/,
  );
  assert.equal(
    view.getByLabelText("Recorded value").closest("fieldset")!.disabled,
    false,
  );
  assert.equal(
    view.getByLabelText("CSV contents").closest("fieldset")!.disabled,
    false,
  );
});


// ---- Gate status, the reason Approve is disabled, and true wording ----

function gatePanel(
  hold: Partial<NonNullable<PanelData["containment"]>["holds"][number]>,
  lotId = "2292",
) {
  const app = fixture();
  const data = app.snapshot();
  data.containment = {
    holds: data.containment!.holds.map((entry) =>
      entry.lotId === lotId
        ? { lotId, held: false, approved: false, maySign: false, ...hold }
        : entry,
    ),
  };
  const view = render(
    <Panel data={data} openIssue={() => {}} onContainment={() => {}} />,
  );
  const row = view.getByRole("rowheader", { name: lotId }).closest("tr")!;
  return { view, row, data };
}

test("the panel names the gate status of a flagged lot with no hold", () => {
  const { row, view } = gatePanel({ gate: "no-hold" });
  assert(view.getByText(/Workflow protection is unverified/i));
  assert.match(row.textContent!, /hold and a different person's approval/i);
  assert.match(row.textContent!, /no hold/i);
  assert.ok(within(row).queryByRole("button", { name: /^Approve release for lot / }) === null);
});

test("the panel says a lot that is not flagged needs no hold", () => {
  const { row } = gatePanel({ gate: "clear" });
  assert.match(row.textContent!, /not flagged/i);
  assert.doesNotMatch(row.textContent!, /release refused/i);
});

test("a disabled Approve names its reason and points to it", () => {
  const reason = "You placed this hold, so a different person must approve it.";
  const { row } = gatePanel({
    held: true,
    gate: "awaiting-approval",
    maySign: false,
    reason,
  });
  const approve = within(row).getByRole("button", { name: /^Approve release for lot / });
  assert(approve.hasAttribute("disabled"));
  assert(within(row).getByText(reason));
  const describedBy = approve.getAttribute("aria-describedby");
  assert(describedBy);
  assert.equal(document.getElementById(describedBy!)?.textContent, reason);
  assert.match(row.textContent!, /a different person must approve the hold/i);
});

test("an enabled Approve shows no reason", () => {
  const { row } = gatePanel({ held: true, gate: "awaiting-approval", maySign: true });
  const approve = within(row).getByRole("button", { name: /^Approve release for lot / });
  assert(!approve.hasAttribute("disabled"));
  assert.equal(approve.getAttribute("aria-describedby"), null);
});

test("a stale hold shows the evidence-changed reason and the repair state", () => {
  const stale = gatePanel(
    {
      held: true,
      gate: "stale",
      reason: "The evidence changed after this hold was placed.",
    },
    "2292",
  );
  assert.match(stale.row.textContent!, /older evidence/i);
  assert(within(stale.row).getByText(/evidence changed after this hold/));
  cleanup();
  const repair = gatePanel({ held: true, gate: "repair", reason: "Repair the hold." });
  assert.match(repair.row.textContent!, /repair the hold before release/i);
});

test("the fictional technician is named as fictional and the approval is not called a quality decision", () => {
  const { row, view } = gatePanel({
    held: true,
    gate: "awaiting-approval",
    maySign: true,
    fictionalHolder: true,
  });
  assert.match(row.textContent!, /fictional sample technician/i);
  assert.match(row.textContent!, /not a real person/i);
  assert.match(row.textContent!, /not a real quality decision/i);
  assert.doesNotMatch(row.textContent!, /technician (approved|signed|reviewed)/i);
  assert.match(view.container.textContent!, /different person approves it/i);
  cleanup();
  const person = gatePanel({ held: true, gate: "awaiting-approval", maySign: true });
  assert.doesNotMatch(person.row.textContent!, /fictional/i);
});

test("an approved lot says the approval covers this evidence only", () => {
  const { row } = gatePanel({ held: true, approved: true, gate: "approved" });
  assert.match(row.textContent!, /approval applies to this evidence only/i);
  assert.match(row.textContent!, /second-person approval recorded/);
});

test("a stale or repair hold does not say it awaits approval, and a stale fixture hold does not promise solo approval", () => {
  const stale = gatePanel({
    held: true,
    gate: "stale",
    fictionalHolder: true,
    reason: "The evidence changed after this hold was placed.",
  });
  assert.doesNotMatch(stale.row.textContent!, /awaiting second-person approval/i);
  assert.match(stale.row.textContent!, /older evidence/i);
  assert.doesNotMatch(stale.row.textContent!, /that is you/i);
  assert.match(stale.row.textContent!, /fictional sample technician/i);
  cleanup();
  const repair = gatePanel({ held: true, gate: "repair", reason: "Repair the hold." });
  assert.doesNotMatch(repair.row.textContent!, /awaiting second-person approval/i);
  assert.match(repair.row.textContent!, /repair/i);
  cleanup();
  const approved = gatePanel({
    held: true,
    approved: true,
    gate: "approved",
    fictionalHolder: true,
  });
  assert.doesNotMatch(approved.row.textContent!, /that is you/i);
  assert.match(approved.row.textContent!, /not a real quality decision/i);
});

// ---- A saved onset says "saved", otherwise the pin stays a preview ----

function onsetData(saved?: { proposedBy: string; approvedBy: string }) {
  const data = fixture().snapshot();
  const failure = data.report!.failure;
  const index = data.lab.calibrations.findIndex(
    (entry) =>
      entry.instrumentId === failure.instrumentId && entry.at === failure.at,
  );
  assert.notEqual(index, -1, "the failed calibration is in the lab");
  if (saved)
    data.lab.calibrations[index] = {
      ...data.lab.calibrations[index],
      savedOnset: {
        date: "2026-07-14T09:00:00.000Z",
        issueId: "40001",
        issueKey: "LAB-EVT1",
        ...saved,
      },
    } as OnsetCalibration;
  return data;
}

const PROPOSAL = {
  generation: "11111111-1111-4111-8111-111111111111",
  date: "2026-07-14T09:00:00.000Z",
  issueKey: "LAB-EVT1",
  summary: "Fixed-asset audit: an adhesive label was applied.",
  fictionalProposer: true,
  proposedByYou: false,
  maySign: true,
  effect: {
    reviewBefore: 16,
    reviewAfter: 11,
    customersBefore: ["Fictional Customer B", "Fictional Customer C"],
    customersAfter: ["Fictional Customer C"],
    heldBefore: ["GP-26Q4"],
    heldAfter: ["GP-26Q4"],
  },
};

function onsetApprovalFixture() {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  const control = {
    approved: false,
    saved: true,
    pending: 0,
    interrupted: false,
    mayResume: true,
    previous: undefined as OnsetCalibration["savedOnset"],
    replacement: undefined as OnsetCalibration["savedOnset"],
  };
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "approveOnset") {
      app.calls.push({ name, payload });
      if (control.pending-- > 0) return { pending: true } as T;
      control.approved = true;
      return {} as T;
    }
    const value = await request<T>(name, payload);
    if (name === "panelSnapshot") {
      const data = value as PanelData;
      if (!control.approved)
        data.containment!.onset = control.interrupted
          ? {
              pending: true,
              proposal: control.mayResume ? PROPOSAL : {
                ...PROPOSAL,
                maySign: false,
                reason: "The person who approved this onset must finish applying it.",
              },
            }
          : { proposal: PROPOSAL };
      const newOnset = control.approved || control.interrupted;
      if (newOnset ? control.saved : control.previous) {
        const failure = data.lab.calibrations.find((row) => row.id === SAMPLES["mass-v3"].failureId)! as OnsetCalibration;
        failure.savedOnset = (newOnset ? control.replacement : control.previous) ?? {
          date: PROPOSAL.date, issueKey: PROPOSAL.issueKey, issueId: "40001",
          proposedBy: "asfound-fixture-technician", approvedBy: "fictional-approver",
        };
        data.report = reportForCalibration(data.lab, failure, data.settings.policy);
        if (newOnset) data.revision = "2".repeat(64);
      }
    }
    return value;
  };
  return { app, control };
}

test("onset approval cancels queued exports and blocks new exports through delayed notification", async () => {
  const { app } = onsetApprovalFixture();
  let finishNotify: (() => void) | undefined;
  let finishEvidence: ((value: FullEvidence) => void) | undefined;
  let printed = 0;
  let attached = 0;
  app.evidence.push({ hash: "a".repeat(64), computed: "short", computedShortened: { characters: 40 }, inputs: [], confirmers: [] });
  const request = app.client.request.bind(app.client);
  app.client.request = <T,>(name: string, payload?: Record<string, unknown>) =>
    name === "storedEvidence"
      ? new Promise<T>((resolve) => { finishEvidence = (value) => resolve(value as T); })
      : request<T>(name, payload);
  app.client.notify = () => new Promise<void>((resolve) => { finishNotify = resolve; });
  app.client.attachRecord = async () => { attached++; };
  const originalPrint = window.print;
  window.print = () => { printed++; };
  try {
    const view = render(<App mode="panel" client={app.client} />);
    const approve = await view.findByRole("button", { name: "Approve onset" });
    fireEvent.click(view.getByRole("button", { name: "Print" }));
    await waitFor(() => assert(finishEvidence));
    fireEvent.click(approve);
    await waitFor(() => assert(finishNotify));
    for (const name of ["Print", "Download", "Attach record"])
      assert(view.getByRole("button", { name }).hasAttribute("disabled"), name);
    await act(async () => finishEvidence!({ computed: "complete prior evidence" }));
    assert.equal(printed, 0);
    assert.equal(attached, 0);
    await act(async () => finishNotify!());
    await waitFor(() => assert(!view.getByRole("button", { name: "Print" }).hasAttribute("disabled")));
    assert.equal(printed, 0, "the queued obsolete export must stay cancelled");
  } finally {
    window.print = originalPrint;
  }
});

for (const failure of ["missing saved onset", "failed notification and reload"])
  test(`onset approval never announces success after ${failure}`, async () => {
    const { app, control } = onsetApprovalFixture();
    if (failure === "missing saved onset") control.saved = false;
    else app.client.notify = async () => { app.flags.failRead = true; throw new Error("Notify failed."); };
    const view = render(<App mode="panel" client={app.client} />);
    fireEvent.click(await view.findByRole("button", { name: "Approve onset" }));
    await view.findByRole("alert");
    assert.doesNotMatch(view.container.textContent!, /Onset saved\.|Saved\. Live updates/);
    assert(view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
    control.saved = false;
    app.flags.failRead = false;
    await act(async () => fireEvent.click(view.getByRole("button", { name: "Retry" })));
    assert.match(view.getByRole("alert").textContent!, /has not confirmed the approved onset/);
    assert(view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
    control.saved = true;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => assert(!view.getByRole("button", { name: "Print" }).hasAttribute("disabled")));
    assert.equal(app.calls.filter((call) => call.name === "approveOnset").length, 1);
  });

test("onset approval resumes pending stages before confirming the refreshed saved onset", async () => {
  const { app, control } = onsetApprovalFixture();
  control.pending = 2;
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "Approve onset" }));
  await waitFor(() => assert.match(view.container.textContent!, /Onset saved\. Holds/));
  const calls = app.calls.filter((call) => call.name === "approveOnset");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => call.payload), Array(3).fill({ generation: PROPOSAL.generation, revision: app.snapshot().revision }));
});

test("a live refresh confirms an onset after the approval reread failed", async () => {
  const { app } = onsetApprovalFixture();
  app.client.notify = async () => { app.flags.failRead = true; };
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "Approve onset" }));
  await view.findByRole("alert");
  assert(view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
  app.flags.failRead = false;
  await act(async () => app.externalChange());
  await waitFor(() => assert(!view.getByRole("button", { name: "Print" }).hasAttribute("disabled")));
});

for (const readoptsPrior of [false, true])
  test(`an explicit refresh reconciles a superseding approved onset ${readoptsPrior ? "readopting the prior source" : "from a different source on the same date"}`, async () => {
    const { app, control } = onsetApprovalFixture();
    control.replacement = {
      date: PROPOSAL.date,
      issueKey: "LAB-EVT2",
      issueId: "40002",
      proposedBy: "another-proposer",
      approvedBy: "another-approver",
    };
    if (readoptsPrior) control.previous = control.replacement;
    const view = render(<App mode="panel" client={app.client} />);
    const approve = await view.findByRole("button", { name: "Approve onset" });
    await act(async () => fireEvent.click(approve));
    const initialWarning = view.getByRole("alert").textContent!;
    const print = () => view.getByRole("button", { name: "Print" });
    const hold = () => view.getByRole("button", { name: "Hold lot GP-26Q4" });
    assert.match(view.container.querySelector(".saved-onset")!.textContent!, /LAB-EVT2/);
    assert(print().hasAttribute("disabled"));
    assert.equal(hold().getAttribute("aria-disabled"), "true");
    assert.doesNotMatch(view.container.textContent!, /Onset saved\. Holds/);

    await act(async () => fireEvent.click(view.getByRole("button", { name: "Refresh" })));
    assert.equal(print().hasAttribute("disabled"), false, "the fresh approval must unblock exports");
    assert.equal(hold().getAttribute("aria-disabled"), "false");
    assert.match(initialWarning, /The active onset changed/);
    assert(!view.queryByRole("alert"));
    assert.equal(app.calls.filter(({ name }) => name === "approveOnset").length, 1);
    assert.equal(app.calls.filter(({ name }) => name === "panelSnapshot").length, 3);
  });

test("a fresh unchanged look-back restores exports after approval is refused", async () => {
  const { app } = onsetApprovalFixture();
  const request = app.client.request.bind(app.client);
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "approveOnset") throw new Error("Approval was refused.");
    return request<T>(name, payload);
  };
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "Approve onset" }));
  await view.findByText("Approval was refused.");
  assert(view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => assert(!view.getByRole("button", { name: "Print" }).hasAttribute("disabled")));
  assert.doesNotMatch(view.container.textContent!, /Onset saved\./);
});

test("the original approver can resume a saved onset from the reopened panel", async () => {
  const { app, control } = onsetApprovalFixture();
  control.interrupted = true;
  control.pending = 1;
  const view = render(<App mode="panel" client={app.client} />);
  const resume = await view.findByRole("button", { name: "Resume onset approval" });
  assert.match(view.container.querySelector(".saved-onset")!.textContent!, /Onset saved: 2026-07-14T09:00:00.000Z, from LAB-EVT1/);
  assert(view.getByText(/Updating the sample hold is still pending/));
  assert(!view.queryByText(/It is not saved: nothing on this page uses it/));
  assert(!view.queryByText(/If approved, results needing review/));
  assert(view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
  fireEvent.click(resume);
  await waitFor(() => assert(!view.getByRole("button", { name: "Print" }).hasAttribute("disabled")));
  assert(!view.queryByRole("button", { name: "Resume onset approval" }));
  assert.deepEqual(
    app.calls.filter((call) => call.name === "approveOnset").map(({ payload }) => payload),
    Array(2).fill({ generation: PROPOSAL.generation, revision: "2".repeat(64) }),
  );
});

test("a different reviewer can see the saved onset but cannot resume approval", async () => {
  const { app, control } = onsetApprovalFixture();
  control.interrupted = true;
  control.mayResume = false;
  const view = render(<App mode="panel" client={app.client} />);
  const resume = await view.findByRole("button", { name: "Resume onset approval" });
  assert(resume.hasAttribute("disabled"));
  assert(view.getByText("The person who approved this onset must finish applying it."));
  fireEvent.click(resume);
  assert.equal(app.calls.some((call) => call.name === "approveOnset"), false);
});

test("without a saved onset the panel keeps its preview wording and never says saved onset", () => {
  const view = render(<Panel data={onsetData()} openIssue={() => {}} />);
  assert.doesNotMatch(view.container.textContent!, /Onset saved/);
  assert.match(
    view.container.textContent!,
    /Exploring is not saved; the counts above, holds and notices use the saved policy\./,
  );
});

test("a saved onset says saved, names its source ticket, proposer and approver, and the wording follows it", () => {
  const view = render(
    <Panel
      data={onsetData({
        proposedBy: "asfound-fixture-technician",
        approvedBy: "fictional-approver",
      })}
      openIssue={() => {}}
    />,
  );
  const line = view.getByRole("status", { name: "" });
  assert.match(line.textContent!, /Onset saved: 2026-07-14T09:00:00.000Z, from LAB-EVT1/);
  assert.match(line.textContent!, /fictional sample technician \(a fixture, not a real person\)/);
  assert.match(line.textContent!, /approved by a different Jira user/);
  assert.doesNotMatch(line.textContent!, /fictional-approver|Atlassian account/);
  assert.match(view.container.textContent!, /use the saved policy and the saved onset/);
});

test("a saved onset shows real proposer and approver accounts as Jira users without raw ids", () => {
  const view = render(
    <Panel
      data={onsetData({
        proposedBy: "712020:11111111-2222-3333-4444-555555555555",
        approvedBy: "712020:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      })}
      openIssue={() => {}}
    />,
  );
  const line = view.getByRole("status", { name: "" }).textContent!;
  assert.match(line, /Proposed by a Jira user; approved by a different Jira user\./);
  assert.doesNotMatch(line, /712020|Atlassian account|Proposed by a different Jira user/);
});

test("a saved onset preserves its evidence when both actor attributions are erased", () => {
  const view = render(
    <Panel
      data={onsetData({
        proposedBy: "asfound-erased-holder",
        approvedBy: "asfound-erased-holder",
      })}
      openIssue={() => {}}
    />,
  );
  const line = view.getByRole("status", { name: "" }).textContent!;
  assert.match(line, /Onset saved: 2026-07-14T09:00:00.000Z, from LAB-EVT1/);
  assert.match(line, /Proposed by Erased account; approved by Erased account/);
  assert.doesNotMatch(line, /asfound-erased-holder/);
});

test("a proposal says it is not saved, shows its effect, and a different person can approve it", () => {
  const data = onsetData();
  data.containment = { holds: data.containment!.holds, onset: { proposal: PROPOSAL } };
  const calls: unknown[] = [];
  const view = render(
    <Panel
      data={data}
      openIssue={() => {}}
      onContainment={() => {}}
      onOnset={(action, input) => calls.push([action, input])}
    />,
  );
  const block = view.getByRole("region", { name: "Proposed onset" });
  assert.match(block.textContent!, /Proposed onset: 2026-07-14T09:00:00.000Z, from LAB-EVT1/);
  assert.match(block.textContent!, /not saved/);
  assert.match(block.textContent!, /from 16 to 11/);
  assert.match(block.textContent!, /Fictional Customer B, Fictional Customer C to Fictional Customer C/);
  assert.doesNotMatch(view.container.textContent!, /Onset saved/);
  fireEvent.click(within(block).getByRole("button", { name: "Approve onset" }));
  assert.deepEqual(calls, [["approveOnset", { generation: PROPOSAL.generation }]]);
});

test("the proposer sees Approve onset disabled with the reason attached", () => {
  const data = onsetData();
  const reason = "You proposed this onset, so a different person must approve it.";
  data.containment = {
    holds: data.containment!.holds,
    onset: { proposal: { ...PROPOSAL, fictionalProposer: false, maySign: false, reason } },
  };
  const view = render(
    <Panel data={data} openIssue={() => {}} onContainment={() => {}} onOnset={() => {}} />,
  );
  const approve = view.getByRole("button", { name: "Approve onset" });
  assert(approve.hasAttribute("disabled"));
  assert.equal(document.getElementById(approve.getAttribute("aria-describedby")!)?.textContent, reason);
});

test("approval and saved onset labels distinguish exact UTC instants on the same day without a timeline", () => {
  for (const timestamp of ["2026-08-31T00:00:00.000Z", "2026-08-31T23:59:59.000Z"]) {
    const data = onsetData({ proposedBy: "proposer", approvedBy: "approver" });
    const calibration = data.lab.calibrations.find((entry) => (entry as OnsetCalibration).savedOnset) as OnsetCalibration;
    calibration.savedOnset!.date = timestamp;
    data.containment!.onset = { proposal: { ...PROPOSAL, date: timestamp } };
    const view = render(<Panel data={data} openIssue={() => {}} onOnset={() => {}} />);
    for (const line of [view.getByRole("status", { name: "" }), view.getByRole("region", { name: "Proposed onset" })])
      assert(line.textContent!.includes(timestamp));
    cleanup();
  }
});

test("the identical pending onset is hidden from Propose while changed evidence remains available", async () => {
  for (const changed of [false, true]) {
    const app = fixture();
    const request = app.client.request.bind(app.client);
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "onsetCandidates")
        return { onsetCandidates: [{ issueKey: PROPOSAL.issueKey, date: PROPOSAL.date, summary: changed ? "Corrected audit" : PROPOSAL.summary, dateSource: "asfound-event", source: "jira-link" }], checkProposals: [] } as T;
      const value = await request<T>(name, payload);
      if (name === "panelSnapshot") (value as PanelData).containment!.onset = { proposal: PROPOSAL };
      return value;
    };
    const view = render(<App mode="panel" client={app.client} />);
    await view.findByRole("heading", { name: "Look-back: REF-100G" });
    await waitFor(() => assert.match(view.container.textContent!, /Linked onset candidates/));
    assert.equal(view.queryByRole("button", { name: "Propose LAB-EVT1 as the saved onset" }) !== null, changed);
    cleanup();
  }
});
const ONSET_RATIONALE = "The dated audit records a label added to the standard.";

function sendOnsetProposal(view: ReturnType<typeof render>) {
  fireEvent.change(view.getByLabelText("Reason for the onset change"), { target: { value: ONSET_RATIONALE } });
  fireEvent.click(view.getByRole("button", { name: "Send onset proposal" }));
}

test("the second coincident calibration can restore its own saved onset", async () => {
  const app = fixture("mass-v3");
  app.client.attachRecord = async () => {};
  const request = app.client.request.bind(app.client);
  let proposal: (typeof PROPOSAL & { restore: true; rationale: string }) | undefined;
  let restored = false;
  let generation: string | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "proposeOnset") {
      app.calls.push({ name, payload });
      proposal = { ...PROPOSAL, restore: true, rationale: ONSET_RATIONALE, fictionalProposer: false };
      return { proposal } as T;
    }
    if (name === "approveOnset") {
      app.calls.push({ name, payload });
      restored = true;
      return {} as T;
    }
    const value = await request<T>(name, payload);
    if (name === "panelSnapshot") {
      const data = value as PanelData;
      const failure = data.lab.calibrations.find((row) => row.id === SAMPLES["mass-v3"].failureId)! as OnsetCalibration;
      const current = data.failures[0];
      Object.assign(data, { calibrationId: current.id });
      data.lab.calibrations.unshift({
        ...failure, id: "CAL-COINCIDENT", onsetRevision: PROPOSAL.generation,
      } as OnsetCalibration);
      data.failures.unshift({ id: "CAL-COINCIDENT", issueId: "29999" });
      if (restored) {
        if (generation) failure.onsetRevision = generation;
      } else {
        failure.savedOnset = {
          date: PROPOSAL.date, issueKey: PROPOSAL.issueKey, issueId: "40001",
          proposedBy: "fictional-proposer", approvedBy: "fictional-approver",
        };
        data.report = reportForCalibration(data.lab, failure, data.settings.policy);
      }
      data.revision = (restored ? "2" : "1").repeat(64);
      data.containment!.onset = proposal && !restored ? { proposal } : undefined;
    }
    return value;
  };
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "Propose restoration" }));
  sendOnsetProposal(view);
  const approve = await view.findByRole("button", { name: "Approve restoration" });
  assert.deepEqual(app.calls.find(({ name }) => name === "proposeOnset")?.payload, {
    rationale: ONSET_RATIONALE, restore: true, revision: "1".repeat(64),
  });
  assert(view.getByText(`Reason: ${ONSET_RATIONALE}`));
  fireEvent.click(approve);
  assert.match((await view.findByRole("alert")).textContent!, /has not confirmed/);
  for (const name of ["Print", "Download", "Attach record"])
    assert(view.getByRole("button", { name }).hasAttribute("disabled"), name);
  assert(!view.queryByText(/Unpinned assessment restored/));
  generation = "22222222-2222-4222-8222-222222222222";
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Retry" })));
  assert.match(view.getByRole("alert").textContent!, /has not confirmed/);
  assert(view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
  assert(!view.queryByText(/Unpinned assessment restored/));
  generation = PROPOSAL.generation;
  await act(async () => fireEvent.click(view.getByRole("button", { name: "Retry" })));
  assert(!view.queryByRole("alert"));
  assert(!view.getByRole("button", { name: "Print" }).hasAttribute("disabled"));
  assert(!view.container.querySelector(".saved-onset"));
});

test("proposing an onset sends the displayed revision and reloads as the human proposer", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const candidate = {
    issueKey: "LAB-EVT1",
    date: "2026-07-14T09:00:00.000Z",
    dateSource: "asfound-event",
    summary: "Fixed-asset audit: an adhesive label was applied.",
    source: "jira-link",
    fingerprint: "a".repeat(64),
  };
  let proposal: typeof PROPOSAL | undefined;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "onsetCandidates")
      return { onsetCandidates: [candidate], checkProposals: [] } as T;
    if (name === "proposeOnset") {
      app.calls.push({ name, payload: structuredClone(payload) });
      proposal = {
        ...PROPOSAL,
        fictionalProposer: false,
        proposedByYou: true,
        maySign: false,
      };
      return { proposal } as T;
    }
    const value = await request<T>(name, payload);
    if (name === "panelSnapshot" && proposal)
      (value as PanelData).containment!.onset = { proposal };
    return value;
  };
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  const revision = app.snapshot().revision;
  fireEvent.click(
    await view.findByRole("button", { name: "Propose LAB-EVT1 as the saved onset" }),
  );
  sendOnsetProposal(view);
  const proposed = () => view.container.querySelector("section.onset-proposal");
  await waitFor(() => assert.ok(proposed() !== null, "the proposal is shown"));
  assert.deepEqual(app.calls.find((call) => call.name === "proposeOnset")!.payload, {
    issueKey: "LAB-EVT1",
    fingerprint: candidate.fingerprint,
    rationale: ONSET_RATIONALE,
    revision,
  });
  await waitFor(() =>
    assert.match(view.container.textContent!, /Onset proposed\. It applies only after a different person approves it/),
  );
  const approve = within(proposed() as HTMLElement).getByRole("button", { name: "Approve onset" });
  assert(approve.hasAttribute("disabled"));
  assert.match(proposed()!.textContent!, /Proposed by you/);
  fireEvent.click(approve);
  assert.equal(app.calls.some((call) => call.name === "approveOnset"), false);
});

test("the Look-back panel explains when the onset needs QA group re-approval", () => {
  const data = { ...onsetData(), onsetNeedsReapproval: true as const };
  const view = render(<Panel data={data} openIssue={() => {}} onOnset={() => {}} />);
  assert.equal(view.getAllByText("Onset needs re-approval under the current approval rules.").length, 1);
});

test("the saved and proposed onset times display their original offset across midnight UTC", () => {
  const data = onsetData();
  const at = "2026-07-14T00:15:00.000+02:00";
  const cal = data.lab.calibrations.find(({ id }) => id === data.calibrationId)! as OnsetCalibration;
  cal.savedOnset = { issueKey: PROPOSAL.issueKey, issueId: "40001", date: at, proposedBy: "A", approvedBy: "B" };
  data.containment!.onset = { proposal: { ...PROPOSAL, date: at } };
  const view = render(<Panel data={data} openIssue={() => {}} onOnset={() => {}} />);
  const times = [...view.container.querySelectorAll("time")].filter((time) => time.dateTime === at);
  assert.deepEqual(times.map((time) => time.textContent), [at, at]);
});

for (const [mismatch, response, reloaded, pending] of [
  ["missing resolver proposal", {}, PROPOSAL],
  ["missing refreshed proposal", { proposal: PROPOSAL }, undefined],
  ["different generation", { proposal: PROPOSAL }, { ...PROPOSAL, generation: "22222222-2222-4222-8222-222222222222" }],
  ["different ticket", { proposal: PROPOSAL }, { ...PROPOSAL, issueKey: "LAB-EVT2" }],
  ["different date", { proposal: PROPOSAL }, { ...PROPOSAL, date: "2026-07-15T09:00:00.000Z" }],
  ["proposal already under approval", { proposal: PROPOSAL }, PROPOSAL, true],
] as const)
  test(`proposing an onset requires confirmation after a successful reload with a ${mismatch}`, async () => {
    const app = fixture();
    const request = app.client.request.bind(app.client);
    const candidate = {
      issueKey: PROPOSAL.issueKey,
      date: PROPOSAL.date,
      summary: PROPOSAL.summary,
      dateSource: "asfound-event",
      source: "jira-link",
    };
    let submitted = false;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "onsetCandidates")
        return { onsetCandidates: [candidate], checkProposals: [] } as T;
      if (name === "proposeOnset") {
        submitted = true;
        return response as T;
      }
      const value = await request<T>(name, payload);
      if (name === "panelSnapshot" && submitted && reloaded)
        (value as PanelData).containment!.onset = { proposal: reloaded, pending };
      return value;
    };
    const view = render(<App mode="panel" client={app.client} />);
    const propose = await view.findByRole("button", { name: "Propose LAB-EVT1 as the saved onset" });
    fireEvent.click(propose);
    await act(async () => sendOnsetProposal(view));
    assert.doesNotMatch(view.container.textContent!, /Onset proposed\. It applies only/);
    assert.match(view.getByRole("alert").textContent!, /The onset proposal could not be confirmed/);
    assert.equal(app.calls.filter(({ name }) => name === "panelSnapshot").length, 2);
  });

test("a proposal names who proposed it: you, another person or the fictional technician, with its summary closed by a full stop", () => {
  const show = (proposal: Record<string, unknown>) => {
    const data = onsetData();
    data.containment = {
      holds: data.containment!.holds,
      onset: { proposal: { ...PROPOSAL, ...proposal } as typeof PROPOSAL },
    };
    const view = render(
      <Panel data={data} openIssue={() => {}} onContainment={() => {}} onOnset={() => {}} />,
    );
    const text = view.getByRole("region", { name: "Proposed onset" }).textContent!;
    cleanup();
    return text;
  };
  const own = show({
    fictionalProposer: false,
    proposedByYou: true,
    maySign: false,
    summary: "Label applied",
    reason: "You proposed this onset, so a different person must approve it.",
  });
  assert.match(own, /Label applied\. Proposed by you\./);
  assert.doesNotMatch(own, /another person\./);
  assert.match(show({ fictionalProposer: false, proposedByYou: false }), /Proposed by another person\./);
  assert.match(show({ summary: "Ends with a stop." }), /Ends with a stop\. Proposed by/);
});

test("a saved ticket whose date changed can be proposed again, and the same ticket and date cannot", async () => {
  for (const changed of [false, true]) {
    const app = fixture();
    const request = app.client.request.bind(app.client);
    const candidate = {
      issueKey: "LAB-EVT1",
      date: changed ? "2026-07-15T09:00:00.000Z" : "2026-07-14T09:00:00.000Z",
      dateSource: "asfound-event",
      summary: "Fixed-asset audit: an adhesive label was applied.",
      source: "jira-link",
    };
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "onsetCandidates")
        return { onsetCandidates: [candidate], checkProposals: [] } as T;
      const value = await request<T>(name, payload);
      if (name === "panelSnapshot") {
        const data = value as PanelData;
        const failure = data.report!.failure;
        const index = data.lab.calibrations.findIndex(
          (entry) => entry.instrumentId === failure.instrumentId && entry.at === failure.at,
        );
        data.lab.calibrations[index] = {
          ...data.lab.calibrations[index],
          savedOnset: {
            date: "2026-07-14T09:00:00.000Z",
            issueId: "40001",
            issueKey: "LAB-EVT1",
            proposedBy: "fictional-proposer",
            approvedBy: "fictional-approver",
          },
        } as OnsetCalibration;
      }
      return value;
    };
    const view = render(<App mode="panel" client={app.client} />);
    await view.findByRole("heading", { name: "Look-back: REF-100G" });
    await waitFor(() => assert.match(view.container.textContent!, /Linked onset candidates/));
    const propose = view.queryByRole("button", { name: "Propose LAB-EVT1 as the saved onset" });
    assert.equal(propose !== null, changed);
    if (!changed) assert.match(view.container.textContent!, /Saved onset\./);
    cleanup();
  }
});

test("a failed reload after an onset change shows the error and no success message", async () => {
  const app = fixture();
  const request = app.client.request.bind(app.client);
  const candidate = {
    issueKey: "LAB-EVT1",
    date: "2026-07-14T09:00:00.000Z",
    dateSource: "asfound-event",
    summary: "Fixed-asset audit: an adhesive label was applied.",
    source: "jira-link",
  };
  let proposed = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    if (name === "onsetCandidates")
      return { onsetCandidates: [candidate], checkProposals: [] } as T;
    if (name === "proposeOnset") {
      proposed = true;
      return {} as T;
    }
    if (name === "panelSnapshot" && proposed) throw new Error("Reload failed.");
    return request<T>(name, payload);
  };
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G" });
  fireEvent.click(await view.findByRole("button", { name: "Propose LAB-EVT1 as the saved onset" }));
  sendOnsetProposal(view);
  await waitFor(() => assert.match(view.container.textContent!, /Reload failed\./));
  assert.doesNotMatch(view.container.textContent!, /Onset proposed\./);
});

// ---- Review fixes (Neon) ----

test("the consequence headline counts only unshipped flagged results for a partly shipped lot", () => {
  const report = fixture("mass-v3").snapshot().report!;
  const row = report.results.find((entry) => entry.lot === "GP-26Q4" && needsReview(entry))!;
  const results = report.results.map((entry) =>
    entry === row ? { ...entry, shipped: true } : entry,
  );
  assert.match(
    consequence({ ...report, results }),
    /Not shipped: lot GP-26Q4, 6 results\./,
  );
});

for (const [gate, text] of [
  ["stale", "Held · older evidence, a new hold is needed"],
  ["repair", "Held · hold needs repair"],
] as const)
  test(`the impact record states a ${gate} hold as the gate does`, async () => {
    const data = fixture("mass-v3").snapshot();
    data.containment!.holds = data.containment!.holds.map((hold) =>
      hold.lotId === "GP-26Q4" ? { ...hold, held: true, gate } : hold,
    );
    const view = render(<Panel data={data} openIssue={() => {}} />);
    const record = within(await view.findByRole("region", { name: "Impact assessment record" }));
    const details = record.getByText("Show the record").closest("details")!;
    details.open = true;
    fireEvent(details, new dom.window.Event("toggle"));
    await record.findByText("Record evidence hash (SHA-256)");
    const cell = within(record.getByRole("rowheader", { name: "GP-26Q4" }).closest("tr")!)
      .getByRole("cell", { name: /Held ·/ });
    assert.equal(cell.textContent, text);
  });

test("a stale or repair hold changes the record's canonical data; ordinary holds keep it", () => {
  const report = fixture("mass-v3").snapshot().report!;
  const make = (gate?: "stale" | "repair" | "awaiting-approval") =>
    canonical(
      impactRecord(
        report,
        "g",
        [{ lotId: "L", held: true, approved: false, maySign: false, ...(gate ? { gate } : {}) }],
        [],
      ),
    );
  assert.notEqual(make("stale"), make());
  assert.notEqual(make("repair"), make("stale"));
  assert.equal(make("awaiting-approval"), make());
});

for (const scenario of ["with a current report", "without a current report"])
  test(`a rejected historical notice resume reports its failure and Refresh recovers ${scenario}`, async () => {
    const app = fixture("mass-v3");
    app.flags.empty = scenario.startsWith("without");
    const request = app.client.request.bind(app.client);
    let reject = true;
    app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
      if (name === "recoverNotice" && reject)
        throw new Error("The notice could not be resumed.");
      const value = await request<T>(name, payload);
      if (name === "panelSnapshot")
        (value as PanelData).containment!.historicalNoticeLots = ["GP-OLD"];
      return value;
    };
    const view = render(<App mode="panel" client={app.client} />);
    const resume = await view.findByRole("button", { name: "Resume notice for GP-OLD" });
    resume.focus();
    fireEvent.click(resume);
    const alert = await view.findByRole("alert");
    assert.match(alert.textContent!, /could not be resumed/);
    assert.ok(document.activeElement === alert.closest(".problem"), "Focus moves to the failure");
    reject = false;
    const refresh = within(alert.closest(".problem") as HTMLElement).getByRole("button", {
      name: "Refresh Look-back",
    });
    await act(async () => fireEvent.click(refresh));
    assert.ok(view.queryByRole("alert") === null);
    assert(await view.findByRole("button", { name: "Resume notice for GP-OLD" }));
  });

for (const recovery of ["Refresh Look-back", "Refresh"])
  test(`${recovery} after a post-write read failure clears the warning and the failure takes focus`, async () => {
    const app = fixture("mass-v3");
    const view = render(<App mode="panel" client={app.client} />);
    const hold = await view.findByRole("button", { name: "Hold lot GP-26Q4" });
    hold.focus();
    app.flags.failRead = true;
    await act(async () => fireEvent.click(hold));
    await waitFor(() =>
      assert.match(view.getByRole("status").textContent!, /could not be read/),
    );
    const problem = view.container.querySelector<HTMLElement>(".problem")!;
    assert.ok(document.activeElement === problem, "Focus moves to the failure");
    app.flags.failRead = false;
    await act(async () =>
      fireEvent.click(
        recovery === "Refresh"
          ? within(view.getByRole("navigation", { name: "Investigation" })).getByRole("button", { name: "Refresh" })
          : within(problem).getByRole("button", { name: "Refresh Look-back" }),
      ),
    );
    await waitFor(() => assert.doesNotMatch(view.getByRole("status").textContent!, /could not be read/));
    assert.ok(view.queryByRole("alert") === null);
  });

test("an invalidation that overtakes the post-write read never shows the read failure", async () => {
  const app = fixture("mass-v3");
  const request = app.client.request.bind(app.client);
  let overtake = false;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const value = await request<T>(name, payload);
    if (name === "panelSnapshot" && overtake) {
      overtake = false;
      app.externalChange();
    }
    return value;
  };
  const view = render(<App mode="panel" client={app.client} />);
  const hold = await view.findByRole("button", { name: "Hold lot GP-26Q4" });
  const seen: string[] = [];
  const watcher = new dom.window.MutationObserver(() => seen.push(document.body.textContent ?? ""));
  watcher.observe(document.body, { subtree: true, childList: true, characterData: true });
  overtake = true;
  await act(async () => fireEvent.click(hold));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  watcher.disconnect();
  assert.ok(seen.length > 0);
  assert.equal(seen.some((text) => /could not be read/.test(text)), false);
});

test("loading the corrected export twice leaves later typing in the CSV contents", async () => {
  const app = fixture("mass-v3");
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  const load = view.getByRole("button", { name: "Load corrected export" });
  fireEvent.click(load);
  fireEvent.click(load);
  const contents = view.getByLabelText("CSV contents") as HTMLTextAreaElement;
  contents.focus();
  fireEvent.change(contents, { target: { value: `${contents.value}\n` } });
  assert.ok(document.activeElement === contents);
});

const EXCHANGE_TEXT = /exchange/i;
const CENSUS_TEXT = /census/i;

const MASS_V3_ON_THERMAL = [
  ["mass-v3", /mass-v3/i],
  ["GP-26Q4", /GP-26Q4/],
  ["14 July", /14 July/i],
  ["Test yourself", /Test yourself/i],
  ["Load corrected export", /Load corrected export/i],
  ["corrected export", /corrected export/i],
  ["exchange", EXCHANGE_TEXT],
  ["census", CENSUS_TEXT],
  ["walkthrough", /walkthrough/i],
  ["guided", /guided/i],
] as const;

for (const mode of ["panel", "lab"] as const)
  test(`a thermal ${mode} snapshot shows no mass-v3 or GP-26Q4 text`, async () => {
    const app = fixture("thermal");
    assert.equal(app.snapshot().report!.failure.instrumentId, "REF-PRT");
    const view = await act(async () =>
      render(<App mode={mode} client={app.client} />),
    );
    if (mode === "panel")
      await view.findByRole("heading", { name: "Look-back: REF-PRT" });
    else await view.findByRole("tab", { name: "Look-back" });
    const check = (label: string) => {
      const text = document.body.textContent ?? "";
      assert.match(text, /REF-PRT/, `${label} shows the thermal failed instrument`);
      assert.match(text, /ST-2608/, `${label} shows the thermal lots`);
      for (const [name, pattern] of MASS_V3_ON_THERMAL) {
        const found = pattern.exec(text);
        assert.equal(
          found,
          null,
          `${label} shows ${name} near "${found ? text.slice(Math.max(0, found.index - 40), found.index + 60) : ""}"`,
        );
      }
      assert.equal(view.getAllByText("Sterilisation temperature chain (fictional)").length, 1, label);
    };
    check(mode);
    if (mode === "lab") {
      for (const tab of ["Record edit", "CSV import"]) {
        fireEvent.click(view.getByRole("tab", { name: tab }));
        assert.ok(view.getByRole("tabpanel", { name: tab }));
        check(`lab ${tab}`);
      }
    }
  });

test("the mass-v3 lab renders exchange and census text without the thermal label", async () => {
  const app = fixture("mass-v3");
  const view = render(<App mode="lab" client={app.client} />);
  fireEvent.click(await view.findByRole("tab", { name: "CSV import" }));
  const exchange = await view.findByRole("heading", { name: "Preview a reading exchange" });
  const atlas = view.getByRole("heading", { name: "How often do totals hide the wrong decision?" })
    .closest("details")!;
  atlas.open = true;
  const census = await view.findByText(/Census of the original fictional mass-v3 sample/);
  assert.match(exchange.textContent ?? "", EXCHANGE_TEXT);
  assert.match(census.textContent ?? "", CENSUS_TEXT);
  assert.ok(view.queryByText("Sterilisation temperature chain (fictional)") === null);
});

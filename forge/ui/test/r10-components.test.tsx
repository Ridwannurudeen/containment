import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  rankChecks,
  type InterimCheck,
  type LookBackReport,
  type Model,
} from "../../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, SAMPLES, SAMPLE_V3_EVENTS } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import {
  parseWhatIf,
  type AcceptedCheck,
  type WhatIfInput,
} from "../../src/records.ts";
import {
  sampleRecords,
  type CheckProposalView,
  type LabView,
  type OnsetCandidate,
} from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import {
  CHILD_WORK_ITEMS,
  LINKED_WORK_ITEMS,
  PARENT_WORK_ITEMS,
  type TeamworkGraph,
} from "../src/graph.ts";
import { number, type PanelData } from "../src/Panel.tsx";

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

type Preview = {
  saved: false;
  report: LookBackReport;
  ranking: ReturnType<typeof rankChecks>;
};

function fixture(corrected = false) {
  const sample = SAMPLES["mass-v3"];
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const failure = records.find(
    (entry) => entry.record.data.id === sample.failureId,
  )!;
  const instrument = records.find(
    (entry) => entry.record.data.id === "BAL-01",
  )!;
  const candidates: OnsetCandidate[] = SAMPLE_V3_EVENTS.filter(
    (event) => event.linkedTo === undefined,
  ).map((event, index) => ({
    issueKey: `LAB-${90 + index}`,
    date: event.at,
    dateSource: "asfound-event",
    summary: event.summary,
    source: "jira-link",
  }));
  const tag = candidates[1];
  const proposal: CheckProposalView = {
    issueId: instrument.issueId,
    issueKey: instrument.issueKey,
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
  let version = 1;
  const accepted: AcceptedCheck[] = [];
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const watchers = new Set<() => void>();
  const flags = {
    failPreview: false,
    failAccept: false,
    failContext: false,
    hideProposal: false,
  };
  const pendingContexts: (() => void)[] = [];
  let delayContext = false;
  let pendingPreview: (() => void) | undefined;
  let delayPreview = false;
  function snapshot(): PanelData & LabView {
    const lab = sample.lab();
    if (corrected) {
      const corrections = new Map(MASS_V3_CORRECTIONS);
      lab.measurements = lab.measurements.map((row) => ({
        ...row,
        value: corrections.get(row.id) ?? row.value,
      }));
    }
    lab.instruments = records.flatMap(({ record }) =>
      record.kind === "instrument" ? [record.data] : [],
    );
    lab.calibrations = records.flatMap(({ record }) =>
      record.kind === "calibration" ? [record.data] : [],
    );
    lab.checks = [...(lab.checks ?? []), ...accepted];
    const calibration = lab.calibrations.find(
      (entry) => entry.id === sample.failureId,
    )!;
    const reports = Object.fromEntries(
      (["step", "linear", "bounded"] as Model[]).map((model) => [
        model,
        reportForCalibration(lab, calibration, model),
      ]),
    ) as Record<Model, LookBackReport>;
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
      failures: records.flatMap((entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "fail"
          ? [
              {
                id: entry.record.data.id,
                issueId: entry.issueId,
                issueKey: entry.issueKey,
              },
            ]
          : [],
      ),
      report: reports.step,
      reports,
      lookBacks: records.flatMap((entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.result === "fail"
          ? [
              {
                failureId: entry.record.data.id,
                report: reportForCalibration(lab, entry.record.data, "step"),
              },
            ]
          : [],
      ),
      lots: records.flatMap(({ record, issueId, issueKey }) =>
        record.kind === "lot"
          ? [{ id: record.data.id, issueId, issueKey }]
          : [],
      ),
      evidence: [],
      containment: {
        holds: records.flatMap(({ record }) =>
          record.kind === "lot"
            ? [
                {
                  lotId: record.data.id,
                  held: false,
                  approved: false,
                  maySign: false,
                },
              ]
            : [],
        ),
      },
    });
  }
  function preview(input: WhatIfInput): Preview {
    const saved = snapshot();
    const original = saved.lab.calibrations.find(
      (entry) => entry.id === sample.failureId,
    )!;
    const calibration = {
      ...original,
      ...(input.error === undefined ? {} : { asFound: input.error }),
    };
    const lab = {
      ...saved.lab,
      calibrations: saved.lab.calibrations.map((entry) =>
        entry.id === original.id ? calibration : entry,
      ),
    };
    const baseline = reportForCalibration(lab, calibration, "step", input);
    const ranking = input.check
      ? rankChecks(
          {
            ...lab,
            calibrations: lab.calibrations.filter(
              (entry) => entry.id !== calibration.id,
            ),
          },
          baseline.failure,
          [input.check],
          "step",
          calibration,
          input,
        )
      : [];
    return {
      saved: false,
      report: input.check
        ? reportForCalibration(
            { ...lab, checks: [...(lab.checks ?? []), input.check] },
            calibration,
            "step",
            input,
          )
        : baseline,
      ranking,
    };
  }
  const client: Client = {
    async request<T>(
      name: string,
      payload?: Record<string, unknown>,
    ): Promise<T> {
      calls.push({ name, payload: structuredClone(payload) });
      if (name === "onsetCandidates") {
        if (flags.failContext)
          throw new Error("Linked context permission denied");
        const context = structuredClone({
          onsetCandidates: candidates,
          checkProposals: flags.hideProposal ? [] : [proposal],
        });
        if (delayContext)
          return await new Promise<T>((resolve) => {
            pendingContexts.push(() => resolve(context as T));
          });
        return context as T;
      }
      if (name === "whatIf") {
        if (flags.failPreview) throw new Error("Preview permission denied");
        const input = { ...payload };
        delete input.issueId;
        delete input.revision;
        const value = preview(parseWhatIf(input));
        if (delayPreview)
          return (await new Promise<Preview>((resolve) => {
            pendingPreview = () => resolve(value);
          })) as T;
        return value as T;
      }
      if (name === "acceptCheckProposal") {
        if (flags.failAccept) throw new Error("Edit denied on proposal");
        const check: AcceptedCheck = {
          id: `check-${proposal.hash}`,
          ...proposal.proposal,
          ...(payload?.checkStability === "since-calibration"
            ? {
                assessment: {
                  calibrationId: sample.failureId,
                  checkStability: "since-calibration" as const,
                },
              }
            : {}),
        };
        accepted.push(check);
        proposal.accepted = true;
        version++;
        return {
          report: snapshot().report,
          revision: snapshot().revision,
        } as T;
      }
      if (name.endsWith("Snapshot")) return snapshot() as T;
      throw new Error(`Unexpected UI mutation: ${name}`);
    },
    async watch(onChange) {
      watchers.add(onChange);
      return async () => {
        watchers.delete(onChange);
      };
    },
    async notify() {
      calls.push({ name: "notify" });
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
    snapshot,
    preview,
    tag,
    proposal,
    failure,
    flags,
    deferPreview() {
      delayPreview = true;
    },
    finishPreview() {
      assert(pendingPreview);
      pendingPreview();
    },
    refreshSource() {
      version++;
      watchers.forEach((change) => change());
    },
    changeReferenceUnit() {
      const instrument = records.find(
        (entry) =>
          entry.record.kind === "instrument" &&
          entry.record.data.id === sample.failure.instrumentId,
      )!;
      assert.equal(instrument.record.kind, "instrument");
      instrument.record.data.unit = "g";
      version++;
      watchers.forEach((change) => change());
    },
    deferContext() {
      delayContext = true;
    },
    finishContext(index: number) {
      assert(pendingContexts[index]);
      pendingContexts[index]();
    },
    renameContext(summary: string) {
      tag.summary = summary;
    },
    saveStability() {
      accepted.push({
        id: "saved-independent-check",
        ...proposal.proposal,
        assessment: {
          calibrationId: sample.failureId,
          checkStability: "since-calibration",
        },
      });
    },
    addCoincidentFailure() {
      const duplicate = structuredClone(failure);
      duplicate.record.data.id = "COINCIDENT-FAILURE";
      duplicate.issueId = "99990";
      duplicate.issueKey = "LAB-999";
      records.unshift(duplicate);
    },
  };
}

test("the corrected October readings explain the July result and compare exact review sets", async () => {
  const app = fixture(true);
  const saved = app.snapshot();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }));
  const comparison = await view.findByRole("region", { name: "Calibration chains and arithmetic" });
  const first = within(comparison).getByRole("group", { name: /GP-BAL03-08/ });
  const second = within(comparison).getByRole("group", { name: /GP-BAL01-20/ });
  assert.match(first.textContent!, /31 Aug 2026.*100142\.0496.*now fails/s);
  assert.match(second.textContent!, /8 Jun 2026.*100114\.0272.*100034\.050017.*still conforms/s);
  fireEvent.change(within(second).getByLabelText("Second reading"), { target: { value: "GP-BAL01-19" } });
  assert(within(comparison).getByRole("group", { name: /GP-BAL01-19/ }));
  fireEvent.click(within(comparison).getByRole("button", { name: "Compare hypotheses" }));
  assert(await view.findByText(/14 Jul and 3 Aug flag the same 11 measurement IDs/));
  assert.equal(app.calls.filter(({ name }) => name === "whatIf").length, 2);
  fireEvent.click(view.getByRole("button", { name: "Clear preview" }));
  assert(!view.queryByRole("region", { name: "Calibration chains and arithmetic" }));
  assert.deepEqual(app.snapshot(), saved);
  assert(app.calls.every(({ name }) => ["panelSnapshot", "onsetCandidates", "whatIf"].includes(name)));
});

test("equal review counts with different IDs remain distinct and a cleared comparison stays cleared", async () => {
  const app = fixture(true);
  const request = app.client.request.bind(app.client);
  let substitute = true;
  app.client.request = async <T,>(name: string, payload?: Record<string, unknown>) => {
    const value = await request<T>(name, payload);
    if (substitute && name === "whatIf" && payload?.pinnedOnset === "2026-08-03T09:00:00.000Z") {
      const report = (value as Preview).report;
      report.results.find((row) => row.measurementId === "GP-BAL03-08")!.overall = "still conforms";
      report.results.find((row) => row.measurementId === "GP-BAL01-20")!.overall = "now fails";
    }
    return value;
  };
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }));
  const compare = await view.findByRole("button", { name: "Compare hypotheses" });
  fireEvent.click(compare);
  assert(await view.findByText(/14 Jul flags 11 and 3 Aug flags 11. They flag different measurement IDs/));
  substitute = false;
  app.deferPreview();
  fireEvent.click(compare);
  fireEvent.click(view.getByRole("button", { name: "Clear preview" }));
  await act(async () => app.finishPreview());
  assert(!view.queryByRole("region", { name: "Calibration chains and arithmetic" }));
});

test("R10 candidate pin changes real v3 evidence while saved counts and decisions stay saved", async () => {
  const app = fixture();
  const saved = app.snapshot();
  const expected = app.preview({ pinnedOnset: app.tag.date }).report;
  const changed = expected.results.find(
    (row) =>
      row.overall === "still conforms" &&
      saved.report!.results.find(
        (before) => before.measurementId === row.measurementId,
      )?.overall !== "still conforms",
  )!;
  assert(changed, "the v3 asset-tag event must settle a formerly flagged row");
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  const pin = view.getByRole("button", {
    name: `Pin onset to ${app.tag.issueKey}`,
  });
  const header = view.container.querySelector(".failure-heading")!.textContent;
  const lots = view.container.querySelector(".lots-table")!.textContent;
  const original = structuredClone(saved);
  await act(async () => {
    fireEvent.click(pin);
  });
  assert.equal(
    view
      .getByRole("button", { name: new RegExp(`^${changed.measurementId},`) })
      .getAttribute("data-verdict"),
    changed.models.step.verdict,
  );
  assert.equal(
    view.container.querySelector(".failure-heading")!.textContent,
    header,
  );
  assert.equal(view.container.querySelector(".lots-table")!.textContent, lots);
  assert.deepEqual(app.snapshot(), original);
  assert(
    app.calls.every((call) =>
      ["panelSnapshot", "onsetCandidates", "whatIf"].includes(call.name),
    ),
  );
  fireEvent.click(
    view.getByRole("button", { name: `Open context ${app.tag.issueKey}` }),
  );
  assert.deepEqual(app.calls.at(-1), {
    name: "openIssue",
    payload: { key: app.tag.issueKey },
  });
  assert.deepEqual(app.calls.find((call) => call.name === "whatIf")!.payload, {
    revision: saved.revision,
    pinnedOnset: app.tag.date,
  });
});

test("R10 complete hypothetical check and explicit stability reach the engine without proposal source", async () => {
  const app = fixture();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("button", { name: "What-if" }));
  const drawer = within(
    view.getByRole("region", { name: "What-if — not saved" }),
  );
  fireEvent.change(drawer.getByLabelText("As-found error"), {
    target: { value: "60" },
  });
  fireEvent.change(
    drawer.getByLabelText("Pinned onset (ISO timestamp, optional)"),
    { target: { value: app.tag.date } },
  );
  fireEvent.click(drawer.getByLabelText("Preview a check"));
  const fields: [string, string][] = [
    ["Instrument", "BAL-01"],
    ["Reference", "REF-B"],
    ["Check timestamp (ISO)", "2026-11-18T10:00:00.000Z"],
    ["Check error", "0.2"],
    ["Check U", "0.1"],
    ["Coverage factor k", "2"],
    ["Lower check limit", "-1"],
    ["Upper check limit", "1"],
    ["Comparison point (optional)", "100000"],
  ];
  for (const [label, value] of fields)
    fireEvent.change(drawer.getByLabelText(label), { target: { value } });
  const stability = drawer.getByRole("checkbox", {
    name: /Assume the checked instrument was stable since calibration/,
  }) as HTMLInputElement;
  assert.equal(stability.checked, false);
  fireEvent.click(stability);
  fireEvent.click(drawer.getByRole("button", { name: "Preview" }));
  await view.findByRole("heading", { name: "What each check would settle" });
  const payload = app.calls.find((call) => call.name === "whatIf")!.payload!;
  assert.equal("issueId" in payload, false);
  assert.equal(payload.error, 60);
  assert.equal(payload.pinnedOnset, app.tag.date);
  assert.equal(payload.checkStability, "since-calibration");
  const check = payload.check as InterimCheck;
  assert(check.id);
  const { id, ...reading } = check;
  assert.deepEqual(reading, {
    instrumentId: "BAL-01",
    referenceId: "REF-B",
    at: fields[2][1],
    value: 0.2,
    U: 0.1,
    k: 2,
    lower: -1,
    upper: 1,
    point: 100000,
  });
  assert(!("source" in check));
  const ranking = app.preview(
    parseWhatIf({
      error: payload.error,
      pinnedOnset: payload.pinnedOnset,
      check,
      checkStability: payload.checkStability,
    }),
  ).ranking[0];
  const table = await view.findByRole("table", {
    name: "Previously indeterminate rows, counted separately for each assessment",
  });
  for (const [label, counts] of [
    ["Overall", ranking.overall],
    ["Step change", ranking.models.step],
    ["Gradual", ranking.models.linear],
    ["Unknown timing", ranking.models.bounded],
  ] as const) {
    const row = within(table)
      .getByRole("rowheader", { name: label })
      .closest("tr")!;
    assert.deepEqual(
      within(row)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
      [String(counts.conforms), String(counts.fails), String(counts.remaining)],
    );
  }
  assert(
    app.calls.every(
      (call) =>
        !["acceptCheckProposal", "saveRecord", "saveMeasurements"].includes(
          call.name,
        ),
    ),
  );
});

test("R10 what-if names the visible field when a required numeric value is missing", async () => {
  const app = fixture();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  fireEvent.click(await view.findByRole("button", { name: "What-if" }));
  const drawer = within(
    view.getByRole("region", { name: "What-if — not saved" }),
  );
  fireEvent.click(drawer.getByLabelText("Preview a check"));
  const form = drawer.getByRole("button", { name: "Preview" }).closest("form")!;
  fireEvent.submit(form);
  assert.equal(
    drawer.getByRole("alert").textContent,
    "Enter a value for Check error.",
  );
  assert.equal(app.calls.some((call) => call.name === "whatIf"), false);
});

test("R10 proposal preview is conditional and acceptance saves only its current reading", async () => {
  const app = fixture();
  const saved = app.snapshot();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  fireEvent.click(
    await view.findByRole("button", {
      name: `Preview check ${app.proposal.issueKey}`,
    }),
  );
  await view.findByRole("heading", { name: "What each check would settle" });
  const payload = app.calls.find((call) => call.name === "whatIf")!.payload!;
  assert.equal(payload.checkStability, undefined);
  const { source, ...reading } = app.proposal.proposal;
  assert(source);
  const { id, ...sent } = payload.check as InterimCheck;
  assert(id);
  assert.deepEqual(sent, reading);
  fireEvent.click(
    view.getByRole("button", { name: `Accept check ${app.proposal.issueKey}` }),
  );
  await waitFor(() =>
    assert.equal(
      app.snapshot().lab.checks?.length,
      saved.lab.checks!.length + 1,
    ),
  );
  assert.deepEqual(
    app.calls.find((call) => call.name === "acceptCheckProposal")!.payload,
    {
      instrumentIssueId: app.proposal.issueId,
      revision: saved.revision,
      proposalHash: app.proposal.hash,
    },
  );
  assert.equal(
    app.snapshot().report!.failure.asFound,
    saved.report!.failure.asFound,
  );
  assert.equal(app.snapshot().report!.pinnedOnset, undefined);
  await waitFor(() => assert(app.calls.some((call) => call.name === "notify")));
  assert(app.calls.filter((call) => call.name === "panelSnapshot").length >= 2);
});

test("R10 failed acceptance reports permission denial without saving the reading", async () => {
  const app = fixture();
  app.flags.failAccept = true;
  const before = app.snapshot();
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(
    await view.findByRole("button", {
      name: `Accept check ${app.proposal.issueKey}`,
    }),
  );
  await view.findByText("Edit denied on proposal");
  assert.deepEqual(app.snapshot(), before);
  assert(!app.calls.some((call) => call.name === "notify"));
});

test("R10 accepting explicit stability excludes the hypothetical onset from saved assessment", async () => {
  const app = fixture();
  const saved = app.snapshot();
  const view = await act(async () =>
    render(<App mode="panel" client={app.client} />),
  );
  fireEvent.click(
    await view.findByRole("button", {
      name: `Pin onset to ${app.tag.issueKey}`,
    }),
  );
  await view.findByRole("button", {
    name: `Open pinned context ${app.tag.issueKey}`,
  });
  const assumption = view.getByRole("checkbox", {
    name: "Assume stability since calibration when accepting a check",
  }) as HTMLInputElement;
  assert.equal(assumption.checked, false);
  fireEvent.click(assumption);
  fireEvent.click(
    view.getByRole("button", { name: `Accept check ${app.proposal.issueKey}` }),
  );
  await waitFor(() => assert(app.calls.some((call) => call.name === "notify")));
  assert.deepEqual(
    app.calls.find((call) => call.name === "acceptCheckProposal")!.payload,
    {
      instrumentIssueId: app.proposal.issueId,
      revision: saved.revision,
      proposalHash: app.proposal.hash,
      checkStability: "since-calibration",
    },
  );
  const stored = app.snapshot().lab.checks!.at(-1) as AcceptedCheck;
  assert.deepEqual(stored.assessment, {
    calibrationId: SAMPLES["mass-v3"].failureId,
    checkStability: "since-calibration",
  });
  assert.equal(app.snapshot().report!.pinnedOnset, undefined);
  assert.equal(
    app.snapshot().report!.failure.asFound,
    saved.report!.failure.asFound,
  );
});

test("R10 stale read-only preview cannot replace evidence after a source refresh", async () => {
  const app = fixture();
  app.deferPreview();
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(
    await view.findByRole("button", {
      name: `Pin onset to ${app.tag.issueKey}`,
    }),
  );
  await waitFor(() => assert(app.calls.some((call) => call.name === "whatIf")));
  await act(async () => app.refreshSource());
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "panelSnapshot").length,
      2,
    ),
  );
  await act(async () => app.finishPreview());
  assert.ok(view.queryByRole("button", {
      name: `Open pinned context ${app.tag.issueKey}`,
    }) === null);
  const row = app
    .snapshot()
    .report!.results.find((entry) => entry.models.step.verdict === "fails")!;
  assert.equal(
    view
      .getByRole("button", { name: new RegExp(`^${row.measurementId},`) })
      .getAttribute("data-verdict"),
    "fails",
  );
});

test("R10 preview failure is readable and a later successful preview clears the denial", async () => {
  const app = fixture();
  app.flags.failPreview = true;
  const view = render(<App mode="panel" client={app.client} />);
  const pin = await view.findByRole("button", {
    name: `Pin onset to ${app.tag.issueKey}`,
  });
  fireEvent.click(pin);
  await view.findByText("Preview permission denied");
  app.flags.failPreview = false;
  fireEvent.click(pin);
  await view.findByRole("button", {
    name: `Open pinned context ${app.tag.issueKey}`,
  });
  assert.ok(view.queryByText("Preview permission denied") === null);
});

test("R10 control chart preserves measured check value, uncertainty, limits and missing reference", async () => {
  const app = fixture();
  const check = app.snapshot().lab.checks![0];
  const view = render(<App mode="panel" client={app.client} />);
  const label = await view.findByText(check.id);
  const row = label.closest("tr")!;
  assert(row, "the control chart must expose exact tabular readings");
  const cells = within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
  for (const value of [
    check.value,
    check.U,
    check.k ?? 2,
    check.lower,
    check.upper,
    check.point!,
  ])
    assert(
      cells.some((cell) => cell?.includes(number(value))),
      `missing check fact ${value}`,
    );
  assert.match(row.textContent!, /not recorded/i);
  assert.notEqual(check.value, 0);
});

test("R10 Lab drafts disable acceptance while read-only investigation remains available", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={app.client} />);
  await view.findByRole("button", {
    name: `Accept check ${app.proposal.issueKey}`,
  });
  fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
  fireEvent.change(view.getByLabelText("Recorded value"), {
    target: { value: "99995" },
  });
  fireEvent.click(view.getByRole("tab", { name: "Look-back" }));
  assert(
    view
      .getByRole("button", { name: `Accept check ${app.proposal.issueKey}` })
      .hasAttribute("disabled"),
  );
  assert(
    !view
      .getByRole("button", { name: `Pin onset to ${app.tag.issueKey}` })
      .hasAttribute("disabled"),
  );
  assert(!app.calls.some((call) => call.name === "acceptCheckProposal"));
});

test("R10 what-if is keyboard-dismissable and input edits discard old preview evidence", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={app.client} />);
  const trigger = await view.findByRole("button", { name: "What-if" });
  fireEvent.click(trigger);
  const drawer = view.getByRole("region", { name: "What-if — not saved" });
  assert.ok(document.activeElement === drawer);
  fireEvent.change(within(drawer).getByLabelText("As-found error"), {
    target: { value: "0" },
  });
  fireEvent.click(within(drawer).getByRole("button", { name: "Preview" }));
  await view.findByRole("heading", { name: "Preview — not saved" });
  fireEvent.change(within(drawer).getByLabelText("As-found error"), {
    target: { value: "20" },
  });
  assert.ok(view.queryByRole("heading", { name: "Preview — not saved" }) === null);
  fireEvent.keyDown(drawer, { key: "Escape" });
  assert.ok(view.queryByRole("region", { name: "What-if — not saved" }) === null);
  assert.ok(document.activeElement === trigger);
  assert.equal(app.calls.filter((call) => call.name === "whatIf").length, 1);
  assert(!app.calls.some((call) => call.name === "acceptCheckProposal"));
});

test("R10 a saved backward-stability assessment remains explicit and cannot be unchecked in preview", async () => {
  const app = fixture();
  app.saveStability();
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "What-if" }));
  const drawer = within(
    view.getByRole("region", { name: "What-if — not saved" }),
  );
  const stability = drawer.getByRole("checkbox", {
    name: /Assume the checked instrument was stable since calibration/,
  }) as HTMLInputElement;
  assert.equal(stability.checked, true);
  assert.equal(stability.disabled, true);
  assert(
    view.getByText(
      /The saved assessment assumes check stability since calibration/,
    ),
  );
  fireEvent.click(drawer.getByRole("button", { name: "Preview" }));
  await view.findByRole("heading", { name: "Preview — not saved" });
  assert.deepEqual(app.calls.find((call) => call.name === "whatIf")!.payload, {
    revision: app.snapshot().revision,
    checkStability: "since-calibration",
  });
});

test("R10 linked-context denial has a retry that restores candidates without changing saved evidence", async () => {
  const app = fixture();
  app.flags.failContext = true;
  const saved = app.snapshot();
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByText("Linked context permission denied");
  app.flags.failContext = false;
  fireEvent.click(view.getByRole("button", { name: "Retry context" }));
  await view.findByRole("button", { name: `Pin onset to ${app.tag.issueKey}` });
  assert.ok(view.queryByText("Linked context permission denied") === null);
  assert.deepEqual(app.snapshot(), saved);
  assert.equal(
    app.calls.filter((call) => call.name === "onsetCandidates").length,
    2,
  );
});

test("R10 late context from an older lab revision cannot overwrite its current linked evidence", async () => {
  const app = fixture();
  app.deferContext();
  const obsolete = app.tag.summary;
  const current = "Fictional current linked maintenance context";
  const view = render(<App mode="panel" client={app.client} />);
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "onsetCandidates").length,
      1,
    ),
  );
  app.renameContext(current);
  await act(async () => app.refreshSource());
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "onsetCandidates").length,
      2,
    ),
  );
  await act(async () => app.finishContext(1));
  assert(view.getByText(new RegExp(current)));
  await act(async () => app.finishContext(0));
  assert(view.getByText(new RegExp(current)));
  assert.ok(view.queryByText(new RegExp(obsolete)) === null);
});

test("R10 retrying linked context during a preview cannot leave preview controls permanently busy", async () => {
  const app = fixture();
  app.flags.failContext = true;
  app.deferPreview();
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByText("Linked context permission denied");
  fireEvent.click(view.getByRole("button", { name: "What-if" }));
  fireEvent.change(view.getByLabelText("As-found error"), {
    target: { value: "0" },
  });
  const preview = view.getByRole("button", {
    name: "Preview",
  }) as HTMLButtonElement;
  fireEvent.click(preview);
  await waitFor(() => assert(app.calls.some((call) => call.name === "whatIf")));
  app.flags.failContext = false;
  fireEvent.click(view.getByRole("button", { name: "Retry context" }));
  await view.findByRole("button", { name: `Pin onset to ${app.tag.issueKey}` });
  await act(async () => app.finishPreview());
  assert.equal(Boolean(view.queryByText(/Computing preview/)), false);
  assert.equal(preview.disabled, false);
});

for (const stable of [false, true])
  test(`R10 changing proposal stability from ${stable ? "assumed" : "unassumed"} clears its previous preview and settlement counts`, async () => {
    const app = fixture();
    const view = render(<App mode="panel" client={app.client} />);
    const assumption = await view.findByRole("checkbox", {
      name: "Assume stability since calibration when accepting a check",
    });
    if (stable) fireEvent.click(assumption);
    fireEvent.click(
      view.getByRole("button", {
        name: `Preview check ${app.proposal.issueKey}`,
      }),
    );
    await view.findByRole("table", {
      name: "Previously indeterminate rows, counted separately for each assessment",
    });
    const payload = app.calls.find((call) => call.name === "whatIf")!.payload!;
    assert.equal(
      payload.checkStability,
      stable ? "since-calibration" : undefined,
    );
    fireEvent.click(assumption);
    assert.equal(
      Boolean(view.queryByRole("heading", { name: "Preview — not saved" })),
      false,
    );
    assert.equal(
      Boolean(
        view.queryByRole("table", {
          name: "Previously indeterminate rows, counted separately for each assessment",
        }),
      ),
      false,
    );
    assert(!app.calls.some((call) => call.name === "acceptCheckProposal"));
  });

test("R10 a separately read proposal for an absent instrument requires refresh and cannot act or guess a unit", async () => {
  const app = fixture();
  app.proposal.proposal.instrumentId = "NEW-FICTIONAL-INSTRUMENT";
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByText(/Refresh.*proposal/i);
  const preview = view.getByRole("button", {
    name: `Preview check ${app.proposal.issueKey}`,
  }) as HTMLButtonElement;
  const accept = view.getByRole("button", {
    name: `Accept check ${app.proposal.issueKey}`,
  }) as HTMLButtonElement;
  assert.equal(preview.disabled, true);
  assert.equal(accept.disabled, true);
  const proposal = preview.closest("article")!;
  assert(proposal);
  assert.doesNotMatch(proposal.textContent!, /Resolved error/);
  fireEvent.click(preview);
  fireEvent.click(accept);
  assert(
    !app.calls.some((call) =>
      ["whatIf", "acceptCheckProposal"].includes(call.name),
    ),
  );
});

for (const mode of ["panel", "lab"] as const)
  test(`R10 ${mode} investigation identifies the current item safely when two failures share its instrument and timestamp`, async () => {
    const app = fixture();
    app.addCoincidentFailure();
    const saved = app.snapshot();
    assert.equal(saved.failures.length, 2);
    const view = await act(async () =>
      render(<App mode={mode} client={app.client} />),
    );
    if (mode === "lab") {
      fireEvent.change(await view.findByLabelText("Failed calibration"), {
        target: { value: SAMPLES["mass-v3"].failureId },
      });
    }
    fireEvent.click(
      await view.findByRole("button", {
        name: `Preview check ${app.proposal.issueKey}`,
      }),
    );
    await view.findByRole("table", {
      name: "Previously indeterminate rows, counted separately for each assessment",
    });
    fireEvent.click(
      view.getByRole("button", {
        name: `Accept check ${app.proposal.issueKey}`,
      }),
    );
    await waitFor(() =>
      assert(app.calls.some((call) => call.name === "notify")),
    );
    for (const name of ["onsetCandidates", "whatIf", "acceptCheckProposal"]) {
      const payload =
        app.calls.filter((call) => call.name === name).at(-1)!.payload ?? {};
      if (mode === "panel")
        assert.equal(
          "issueId" in payload,
          false,
          `${name} must defer item identity to trusted panel context`,
        );
      else
        assert.equal(
          payload.issueId,
          app.failure.issueId,
          `${name} must use the exact selected failure`,
        );
    }
  });

test("R10 applied preview inputs remain explicit when linked context and a proposal replace the drawer draft", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={app.client} />);
  fireEvent.click(await view.findByRole("button", { name: "What-if" }));
  const drawer = within(
    view.getByRole("region", { name: "What-if — not saved" }),
  );
  fireEvent.change(drawer.getByLabelText("As-found error"), {
    target: { value: "0" },
  });
  fireEvent.change(
    drawer.getByLabelText("Pinned onset (ISO timestamp, optional)"),
    { target: { value: "2026-05-12T09:00:00.000Z" } },
  );
  fireEvent.click(drawer.getByRole("button", { name: "Preview" }));
  await view.findByRole("heading", { name: "Preview — not saved" });
  fireEvent.click(
    await view.findByRole("button", {
      name: `Pin onset to ${app.tag.issueKey}`,
    }),
  );
  await view.findByRole("button", {
    name: `Open pinned context ${app.tag.issueKey}`,
  });
  const linkedSummary = view
    .getByRole("heading", { name: "Preview — not saved" })
    .closest("div")!;
  assert.match(
    linkedSummary.textContent!,
    new RegExp(
      `Applied as-found error:\\s*80\\s*mg\\. Applied onset: ${app.tag.date.replaceAll(".", "\\.")}`,
    ),
  );
  assert.match(linkedSummary.textContent!, /No additional check is applied/);
  assert.equal(
    (drawer.getByLabelText("As-found error") as HTMLInputElement).value,
    "0",
  );
  const savedChart = view.getByRole("region", {
    name: "Control chart",
  }).textContent;
  fireEvent.click(
    view.getByRole("button", {
      name: `Preview check ${app.proposal.issueKey}`,
    }),
  );
  await view.findByRole("table", {
    name: "Previously indeterminate rows, counted separately for each assessment",
  });
  const checkSummary = view
    .getByRole("heading", { name: "Preview — not saved" })
    .closest("div")!;
  assert.match(
    checkSummary.textContent!,
    /Applied as-found error:\s*80\s*mg\. Applied onset: Unpinned/,
  );
  assert.match(
    checkSummary.textContent!,
    /Applied check: BAL-01, reference REF-B, 2026-11-18T10:00:00.000Z; error 0.2 ± 0.1, k = 2; limits -1 to 1; comparison point 100,000. Units: mg/,
  );
  assert.equal(
    view.getByRole("region", { name: "Control chart" }).textContent,
    savedChart,
  );
  assert.equal(
    Boolean(
      view.queryByRole("rowheader", { name: `check-${app.proposal.hash}` }),
    ),
    false,
  );
  assert(!app.calls.some((call) => call.name === "acceptCheckProposal"));
});

test("R10-C dirty Lab preview sends its displayed revision and rejects changed reference units", async () => {
  const app = fixture();
  const displayed = app.snapshot();
  const previewRevisions: unknown[] = [];
  const client: Client = {
    ...app.client,
    async request<T>(
      name: string,
      payload?: Record<string, unknown>,
    ): Promise<T> {
      if (name === "whatIf") {
        previewRevisions.push(payload?.revision);
        if (payload?.revision !== app.snapshot().revision)
          throw new Error(
            "The lab changed or its revision is missing. Refresh before previewing.",
          );
      }
      return app.client.request<T>(name, payload);
    },
  };
  const view = await act(async () =>
    render(<App mode="lab" client={client} />),
  );
  await view.findByRole("button", { name: "What-if" });
  fireEvent.click(view.getByRole("tab", { name: "Record edit" }));
  fireEvent.change(view.getByLabelText("Recorded value"), {
    target: { value: "99995" },
  });
  await act(async () => app.changeReferenceUnit());
  assert.equal(
    app
      .snapshot()
      .lab.instruments.find(
        (entry) => entry.id === displayed.report!.failure.instrumentId,
      )!.unit,
    "g",
  );
  fireEvent.click(view.getByRole("tab", { name: "Look-back" }));
  fireEvent.click(view.getByRole("button", { name: "What-if" }));
  fireEvent.change(view.getByLabelText("As-found error"), {
    target: { value: "60" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview" }));
  await view.findByText(/Refresh before previewing/);
  assert.deepEqual(previewRevisions, [displayed.revision]);
  assert.ok(view.queryByRole("heading", { name: "Preview — not saved" }) === null);
  assert.equal(
    (view.getByLabelText("Recorded value") as HTMLInputElement).value,
    "99995",
  );
  fireEvent.click(
    view.getByRole("button", { name: "Discard edits and refresh" }),
  );
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "labSnapshot").length,
      2,
    ),
  );
  fireEvent.click(view.getByRole("button", { name: "What-if" }));
  fireEvent.change(view.getByLabelText("As-found error"), {
    target: { value: "60" },
  });
  fireEvent.click(view.getByRole("button", { name: "Preview" }));
  await view.findByText(/Applied as-found error:\s*60\s*g\./);
  assert.equal(
    app.calls.find((call) => call.name === "whatIf")!.payload!.revision,
    app.snapshot().revision,
  );
});

for (const mode of ["panel", "lab"] as const)
  for (const pending of [false, true])
    test(`R10-C ${mode} unchanged-revision refresh reloads linked context and clears ${pending ? "pending" : "completed"} preview`, async () => {
      const app = fixture();
      if (pending) app.deferPreview();
      const revision = app.snapshot().revision;
      const view = render(<App mode={mode} client={app.client} />);
      fireEvent.click(
        await view.findByRole("button", {
          name: `Preview check ${app.proposal.issueKey}`,
        }),
      );
      await waitFor(() =>
        assert(app.calls.some((call) => call.name === "whatIf")),
      );
      if (!pending)
        await view.findByRole("heading", { name: "Preview — not saved" });
      app.proposal.proposal.value = 9;
      app.renameContext("Fictional refreshed linked event");
      fireEvent.click(view.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        assert.equal(
          app.calls.filter((call) => call.name === "onsetCandidates").length,
          2,
        ),
      );
      await view.findByText(/Resolved error 9 ± 0.1/);
      assert(view.getByText(/Fictional refreshed linked event/));
      assert.equal(app.snapshot().revision, revision);
      if (pending) await act(async () => app.finishPreview());
      assert.ok(view.queryByRole("heading", { name: "Preview — not saved" }) === null);
      assert.equal(Boolean(view.queryByText(/Computing preview/)), false);
      assert.ok(view.queryByRole("table", {
          name: "Previously indeterminate rows, counted separately for each assessment",
        }) === null);
    });

test("R10-C unchanged-revision refresh discovers newly added proposals", async () => {
  const app = fixture();
  app.flags.hideProposal = true;
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByText(/No proposed checks on the lab instruments/);
  app.flags.hideProposal = false;
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await view.findByRole("button", {
    name: `Preview check ${app.proposal.issueKey}`,
  });
});

test("R10-C late context cannot replace a refreshed context with an unchanged revision", async () => {
  const app = fixture();
  app.deferContext();
  const view = render(<App mode="panel" client={app.client} />);
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "onsetCandidates").length,
      1,
    ),
  );
  const obsolete = app.tag.summary;
  app.renameContext("Fictional newest unchanged-revision event");
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    assert.equal(
      app.calls.filter((call) => call.name === "onsetCandidates").length,
      2,
    ),
  );
  await act(async () => app.finishContext(1));
  await view.findByText(/Fictional newest unchanged-revision event/);
  await act(async () => app.finishContext(0));
  assert.ok(view.queryByText(new RegExp(obsolete)) === null);
  assert(view.getByText(/Fictional newest unchanged-revision event/));
});

function graphPage(ids: string[], next?: string) {
  return {
    data: {
      jiraWorkItemHierarchy: {
        edges: ids.map((issueId) => ({ node: { issueId } })),
        pageInfo: { hasNextPage: next !== undefined, endCursor: next ?? null },
      },
    },
  };
}

function testGraph(handlers: {
  linked?: (id: string) => string[] | "error";
  parent?: (id: string) => string[] | "error";
  child?: (id: string) => string[];
}) {
  const queries: { query: string; variables: Record<string, unknown> }[] = [];
  const graph: TeamworkGraph = {
    async cloudId() {
      return "fictional-cloud";
    },
    async wait() {},
    async query(query, variables = {}) {
      queries.push({ query, variables });
      const id = String(variables.id).split(":issue/")[1];
      if (query === LINKED_WORK_ITEMS) {
        const values = handlers.linked?.(id) ?? [];
        return values === "error"
          ? { errors: [{ message: "Fictional second-hop error" }] }
          : graphPage(values);
      }
      if (query === PARENT_WORK_ITEMS) {
        const values = handlers.parent?.(id) ?? [];
        return values === "error"
          ? { errors: [{ message: "Fictional hierarchy error" }] }
          : graphPage(values);
      }
      if (query === CHILD_WORK_ITEMS)
        return graphPage(handlers.child?.(id) ?? []);
      throw new Error("Unexpected graph query");
    },
  };
  return { graph, queries };
}

function graphClient(
  app: ReturnType<typeof fixture>,
  graph: TeamworkGraph,
  extra?: OnsetCandidate | OnsetCandidate[],
  graphSkipped?: number,
): Client {
  return {
    ...app.client,
    graph,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (name !== "onsetCandidates" || !payload?.graphIssueIds)
        return app.client.request<T>(name, payload);
      app.calls.push({
        name: "graphContext",
        payload: structuredClone(payload),
      });
      const extras =
        extra === undefined ? [] : Array.isArray(extra) ? extra : [extra];
      if (!extras.length) throw new Error("Fictional merged context failure");
      const context = await app.client.request<{
        onsetCandidates: OnsetCandidate[];
      }>(name);
      return {
        ...context,
        onsetCandidates: [...context.onsetCandidates, ...extras],
        ...(graphSkipped === undefined ? {} : { graphSkipped }),
      } as T;
    },
  };
}

function standardIssueId(app: ReturnType<typeof fixture>) {
  const saved = app.snapshot();
  return saved.records.find(
    (entry) =>
      entry.record.kind === "instrument" &&
      entry.record.data.id === saved.report!.failure.instrumentId,
  )!.issueId!;
}

test("R12 graph-only candidates join the Jira links, are marked, and the graph is never called complete", async () => {
  const app = fixture();
  const standard = standardIssueId(app);
  const { graph, queries } = testGraph({
    linked: (id) => (id === standard ? ["30950"] : []),
  });
  const extra: OnsetCandidate = {
    issueKey: "LAB-950",
    date: app.tag.date,
    dateSource: "created",
    summary: "Fictional graph-only maintenance",
    source: "teamwork-graph",
    graphSource: "linked",
  };
  const client = graphClient(app, graph, extra);
  const view = render(<App mode="panel" client={client} />);
  await view.findByText(/Fictional graph-only maintenance/);
  assert(
    view.getByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }),
  );
  assert(
    view.getByText(
      "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.",
    ),
  );
  assert.equal(view.getAllByText(/· Direct Jira link/).length, 3);
  assert.equal(view.getAllByText(/· Teamwork Graph: linked/).length, 1);
  const onset = view
    .getByRole("heading", { name: "Linked onset candidates" })
    .closest(".onset-events");
  assert(onset);
  assert.match(
    onset.textContent!,
    /Teamwork Graph found 1 candidate that direct links did not\./,
  );
  assert.doesNotMatch(onset.textContent!, /complete|all linked/i);
  assert.deepEqual(queries[0], {
    query: LINKED_WORK_ITEMS,
    variables: {
      id: `ari:cloud:jira:fictional-cloud:issue/${standard}`,
    },
  });
  assert.ok(queries.some((call) => call.query === PARENT_WORK_ITEMS));
  assert.deepEqual(
    app.calls.find((call) => call.name === "graphContext")!.payload,
    {
      graphIssueIds: ["30950"],
      graphIssueSources: { "30950": "linked" },
    },
  );
});

test("R12 onset candidates label direct, linked, same-parent and two-link Graph sources", async () => {
  const app = fixture();
  const standard = standardIssueId(app);
  const { graph } = testGraph({
    linked: (id) => (id === standard ? ["30950"] : []),
  });
  const extras: OnsetCandidate[] = [
    {
      issueKey: "LAB-951",
      date: app.tag.date,
      dateSource: "created",
      summary: "Fictional linked graph clue",
      source: "teamwork-graph",
      graphSource: "linked",
    },
    {
      issueKey: "LAB-952",
      date: app.tag.date,
      dateSource: "created",
      summary: "Fictional same-parent graph clue",
      source: "teamwork-graph",
      graphSource: "same-parent",
    },
    {
      issueKey: "LAB-953",
      date: app.tag.date,
      dateSource: "created",
      summary: "Fictional two-links-away graph clue",
      source: "teamwork-graph",
      graphSource: "two-hops",
    },
  ];
  const view = render(
    <App mode="panel" client={graphClient(app, graph, extras)} />,
  );
  await view.findByText(/Fictional two-links-away graph clue/);
  assert.equal(view.getAllByText(/· Direct Jira link/).length, 3);
  assert.equal(view.getAllByText(/· Teamwork Graph: linked/).length, 1);
  assert.equal(view.getAllByText(/· Teamwork Graph: same parent/).length, 1);
  assert.equal(view.getAllByText(/· Teamwork Graph: two links away/).length, 1);
  assert(
    view.getByText(
      "Jira links read. Teamwork Graph found 3 candidates that direct links did not. It can omit items without saying so.",
    ),
  );
});

test("R12 a hierarchy GraphQL error still shows linked candidates and reports Graph hierarchy not available", async () => {
  const app = fixture();
  const standard = standardIssueId(app);
  const { graph } = testGraph({
    linked: (id) => (id === standard ? ["30950"] : []),
    parent: () => "error",
  });
  const extra: OnsetCandidate = {
    issueKey: "LAB-954",
    date: app.tag.date,
    dateSource: "created",
    summary: "Fictional linked clue despite hierarchy error",
    source: "teamwork-graph",
    graphSource: "linked",
  };
  const view = render(
    <App mode="panel" client={graphClient(app, graph, extra)} />,
  );
  await view.findByText(/Fictional linked clue despite hierarchy error/);
  await view.findByText("Graph hierarchy not available.");
  assert(
    view.getByText(
      "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.",
    ),
  );
  assert(
    view.getByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }),
  );
});

for (const failure of ["graph", "merged"] as const)
  test(`R12 a ${failure} failure keeps the Jira-link candidates and shows the matching fallback note`, async () => {
    const app = fixture();
    const standard = standardIssueId(app);
    const { graph } = testGraph({
      linked: (id) => (id === standard ? ["30950"] : []),
    });
    const client = graphClient(
      app,
      failure === "graph"
        ? {
            async cloudId() {
              return "fictional-cloud";
            },
            async wait() {},
            async query() {
              throw new Error("Fictional graph outage");
            },
          }
        : graph,
    );
    const view = render(<App mode="panel" client={client} />);
    await view.findByText(
      failure === "graph"
        ? "The investigation is complete using Jira links. Teamwork Graph adds hierarchy context when available."
        : "Teamwork Graph items could not be checked; Jira links only.",
    );
    assert(
      view.getByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }),
    );
    assert.doesNotMatch(
      view.container.textContent!,
      /Teamwork Graph unavailable; Jira links only\./,
    );
    assert.ok(view.queryByText(/Fictional merged context failure/) === null);
    assert.ok(view.queryByText(/· Teamwork Graph/) === null);
    assert.equal(
      app.calls.filter((call) => call.name === "graphContext").length,
      failure === "graph" ? 0 : 1,
    );
  });

test("R12 direct Jira links show and can be pinned while a graph query is waiting to be retried", async () => {
  const app = fixture();
  let resume = () => {};
  let attempts = 0;
  const client = graphClient(app, {
    async cloudId() {
      return "fictional-cloud";
    },
    async query() {
      attempts++;
      throw new Error("Fictional graph outage");
    },
    wait: () => new Promise((resolve) => { resume = resolve; }),
  });
  const view = render(<App mode="panel" client={client} />);
  const pin = await view.findByRole("button", { name: `Pin onset to ${app.tag.issueKey}` });
  assert.equal(attempts, 1, "the retry has not started");
  assert.equal(pin.hasAttribute("disabled"), false);
  assert.ok(view.queryByText(/Teamwork Graph/) === null, "nothing is claimed before the graph settles");
  resume();
  await waitFor(() => assert.equal(attempts, 2));
  view.unmount();
});

test("R12 without the graph capability the Jira links show alone and nothing mentions the graph", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={app.client} />);
  await view.findByRole("button", { name: `Pin onset to ${app.tag.issueKey}` });
  assert.ok(view.queryByText(/Teamwork Graph/) === null);
});

test("R12 an empty Graph success reports that consent may be missing and keeps direct-link candidates", async () => {
  const app = fixture();
  const { graph, queries } = testGraph({});
  const view = render(
    <App mode="panel" client={graphClient(app, graph)} />,
  );
  await view.findByText(
    "Teamwork Graph returned nothing, possibly because consent is missing. Direct Jira links still show.",
  );
  assert(
    view.getByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }),
  );
  assert.equal(view.getAllByText(/· Direct Jira link/).length, 3);
  assert.deepEqual(
    queries.map((call) => call.query),
    [LINKED_WORK_ITEMS, PARENT_WORK_ITEMS],
  );
  assert.equal(
    app.calls.filter((call) => call.name === "graphContext").length,
    0,
  );
});

test("R12 an empty Graph success without direct candidates does not claim direct links still show", async () => {
  const app = fixture();
  app.flags.failContext = true;
  const { graph } = testGraph({});
  const view = render(
    <App mode="panel" client={graphClient(app, graph)} />,
  );
  await view.findByText(
    "Teamwork Graph returned nothing, possibly because consent is missing. No direct Jira link candidates are shown.",
  );
  await view.findByText("Linked context permission denied");
  assert.ok(view.queryByText(/Direct Jira links still show/) === null);
  assert.ok(view.queryByText(/· Direct Jira link/) === null);
});

test("R12 a refused second-hop query keeps the Graph candidates and says some two-link items were not read", async () => {
  const app = fixture();
  const standard = standardIssueId(app);
  const { graph } = testGraph({
    linked: (id) => (id === standard ? ["30950"] : "error"),
  });
  const extra: OnsetCandidate = {
    issueKey: "LAB-950",
    date: app.tag.date,
    dateSource: "created",
    summary: "Fictional linked clue despite second-hop error",
    source: "teamwork-graph",
    graphSource: "linked",
  };
  const view = render(
    <App mode="panel" client={graphClient(app, graph, extra)} />,
  );
  await view.findByText(/Fictional linked clue despite second-hop error/);
  await view.findByText("Some Graph items two links away were not read.");
  assert(
    view.getByText(
      "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.",
    ),
  );
  assert.ok(view.queryByText("Graph hierarchy not available.") === null);
  assert.equal(view.getAllByText(/· Direct Jira link/).length, 3);
  assert.deepEqual(
    app.calls.find((call) => call.name === "graphContext")!.payload,
    {
      graphIssueIds: ["30950"],
      graphIssueSources: { "30950": "linked" },
    },
  );
});

test("R12 two onset markers on the same date are pressed one at a time", async () => {
  const app = fixture();
  const standard = standardIssueId(app);
  const { graph } = testGraph({
    linked: (id) => (id === standard ? ["30950"] : []),
  });
  const extra: OnsetCandidate = {
    issueKey: "LAB-950",
    date: app.tag.date,
    dateSource: "asfound-event",
    summary: "Fictional same-day graph clue",
    source: "teamwork-graph",
    graphSource: "two-hops",
  };
  const view = render(
    <App mode="panel" client={graphClient(app, graph, extra)} />,
  );
  await view.findByText(/Fictional same-day graph clue/);
  const pressed = () =>
    [app.tag.issueKey, "LAB-950"].map((key) =>
      view
        .getByRole("button", { name: `Pin onset to ${key}` })
        .getAttribute("aria-pressed"),
    );
  assert.deepEqual(pressed(), ["false", "false"]);
  await act(async () => {
    fireEvent.click(
      view.getByRole("button", { name: `Pin onset to ${app.tag.issueKey}` }),
    );
  });
  await waitFor(() => assert.deepEqual(pressed(), ["true", "false"]));
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Pin onset to LAB-950" }));
  });
  await waitFor(() => assert.deepEqual(pressed(), ["false", "true"]));
});

test("R12 the graph status reports graph items not checked after a linked result", async () => {
  const app = fixture();
  const standard = standardIssueId(app);
  const { graph } = testGraph({
    linked: (id) => (id === standard ? ["30950"] : []),
  });
  const client = graphClient(
    app,
    graph,
    {
      issueKey: "LAB-950",
      date: app.tag.date,
      dateSource: "created",
      summary: "Fictional graph-only maintenance",
      source: "teamwork-graph",
      graphSource: "linked",
    },
    2,
  );
  const view = render(<App mode="panel" client={client} />);
  await view.findByText(
    "Jira links read. Teamwork Graph found 1 candidate that direct links did not. 2 graph items not checked. It can omit items without saying so.",
  );
});

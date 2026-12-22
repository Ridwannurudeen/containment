import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Measurement } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { compareAmendment } from "../../src/amend.ts";
import { reportForCalibration } from "../../src/core.ts";
import { parseWhatIf } from "../../src/records.ts";
import {
  sampleRecords,
  type LabView,
  type OnsetCandidate,
} from "../../src/service.ts";
import { App } from "../src/App.tsx";
import type { Client } from "../src/client.ts";
import { ImpactRecord } from "../src/Impact.tsx";
import { impactRecord, recordDocument } from "../src/impact-record.ts";
import { Panel, type PanelData } from "../src/Panel.tsx";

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
const { act, cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const SAMPLE = SAMPLES["mass-v3"];
type Snapshot = PanelData & LabView;

function fixture() {
  const records = sampleRecords(SAMPLE).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const lab = SAMPLE.lab();
  lab.instruments = records.flatMap(({ record }) =>
    record.kind === "instrument" ? [record.data] : [],
  );
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  const failure = records.find(
    ({ record }) => record.data.id === SAMPLE.failureId,
  )!;
  const calibration = lab.calibrations.find(
    ({ id }) => id === SAMPLE.failureId,
  )!;
  const report = reportForCalibration(lab, calibration, "step");
  const data: Snapshot = {
    revision: "a".repeat(64),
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
    calibrationId: SAMPLE.failureId,
    failures: [
      {
        id: SAMPLE.failureId,
        issueId: failure.issueId,
        issueKey: failure.issueKey,
      },
    ],
    report,
    reports: null,
    lookBacks: [{ failureId: SAMPLE.failureId, report }],
    lots: records.flatMap(({ record, issueId, issueKey }) =>
      record.kind === "lot"
        ? [{ id: record.data.id, issueId, issueKey }]
        : [],
    ),
    containment: {
      holds: report.lots.map((lot) => ({
        lotId: lot.lot,
        held: report.held.includes(lot.lot),
        approved: false,
        maySign: false,
      })),
    },
    evidence: [],
  };
  return { data, lab, report, records };
}

function clientFor(
  data: Snapshot,
  options: { failWhatIf?: string; candidates?: OnsetCandidate[] } = {},
): Client {
  return {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (name === "panelSnapshot" || name === "labSnapshot")
        return structuredClone(data) as T;
      if (name === "onsetCandidates")
        return {
          onsetCandidates: options.candidates ?? [],
          checkProposals: [],
        } as T;
      if (name === "whatIf") {
        if (options.failWhatIf) throw new Error(options.failWhatIf);
        const input = { ...payload };
        delete input.revision;
        delete input.issueId;
        const calibration = data.lab.calibrations.find(
          ({ id }) => id === data.calibrationId,
        )!;
        const report = reportForCalibration(
          data.lab,
          calibration,
          data.settings.policy,
          parseWhatIf(input),
        );
        return { saved: false, ranking: [], report } as T;
      }
      if (name === "previewAmendment")
        return compareAmendment(
          data,
          payload?.rows as Measurement[],
          new Map(),
        ) as T;
      if (name === "listCases") return { cases: [] } as T;
      throw new Error(`unexpected request ${name}`);
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
}

function headingOutline(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")].map(
    (heading) => ({
      level: Number(heading.tagName[1]),
      text: (heading.textContent ?? "").replace(/\s+/g, " ").trim(),
    }),
  );
}

function assertHeadingOrder(root: ParentNode, view: string) {
  const outline = headingOutline(root);
  const shown = outline.map(({ level, text }) => `H${level} ${text}`).join(" > ");
  assert.ok(outline.length > 0, `${view}: headings present`);
  assert.equal(
    outline.filter(({ level }) => level === 1).length,
    1,
    `${view}: exactly one h1: ${shown}`,
  );
  assert.equal(outline[0].level, 1, `${view}: the first heading is the h1: ${shown}`);
  for (let index = 1; index < outline.length; index += 1) {
    assert.ok(
      outline[index].level <= outline[index - 1].level + 1,
      `${view}: no skipped heading level at ${outline[index].text}: ${shown}`,
    );
  }
}

function interactiveControls(root: ParentNode) {
  return [
    ...root.querySelectorAll<HTMLElement>(
      "button, input, select, textarea, a, summary",
    ),
  ];
}

function accessibleName(control: HTMLElement): string {
  const label = control.getAttribute("aria-label");
  if (label?.trim()) return label.trim();
  const labelledBy = control.getAttribute("aria-labelledby");
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => control.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ")
      .trim();
    if (text) return text;
  }
  if ("labels" in control) {
    const labels = (control as HTMLInputElement).labels;
    if (labels) {
      const text = [...labels]
        .map((entry) => {
          if (control.tagName !== "SELECT") return entry.textContent ?? "";
          const clone = entry.cloneNode(true) as HTMLElement;
          for (const select of clone.querySelectorAll("select")) select.remove();
          return clone.textContent ?? "";
        })
        .join(" ")
        .trim();
      if (text) return text;
    }
  }
  if (control.tagName === "SELECT") return "";
  return (control.textContent ?? "").trim();
}

function assertAccessibleNames(root: ParentNode, view: string) {
  const controls = interactiveControls(root);
  assert.ok(controls.length > 0, `${view}: interactive controls present`);
  for (const control of controls) {
    const name = accessibleName(control);
    assert.ok(
      name.length > 0,
      `${view}: ${control.outerHTML.slice(0, 120)} has an accessible name`,
    );
  }
}

const LIVE_SELECTOR = '[role="status"], [role="alert"], [aria-live]';

function assertNoNestedLiveRegions(root: ParentNode, view: string) {
  const regions = [...root.querySelectorAll<HTMLElement>(LIVE_SELECTOR)];
  for (const region of regions) {
    const ancestor = region.parentElement?.closest(LIVE_SELECTOR);
    assert.ok(
      ancestor === null,
      `${view}: live region is not nested inside another: ${region.outerHTML.slice(0, 120)}`,
    );
  }
}

test("issue panel and opened impact record have one h1, ordered headings and named controls", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={clientFor(app.data)} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  assertHeadingOrder(view.container, "issue panel");
  assertAccessibleNames(view.container, "issue panel");
  assertNoNestedLiveRegions(view.container, "issue panel");
  assert.ok(
    view.getByRole("region", { name: "Guided walkthrough" }).querySelector("h2") === null,
    "the walkthrough title is a label, not a heading",
  );

  const summary = view.getByText("Show the record");
  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  await view.findByRole("heading", {
    name: "Impact assessment record: REF-100G",
  });
  assertHeadingOrder(view.container, "issue panel with impact record open");
  assertAccessibleNames(view.container, "issue panel with impact record open");
  assertNoNestedLiveRegions(view.container, "issue panel with impact record open");
  const counts = view.getByRole("heading", { name: /^Counts under/ });
  const window = view.getByRole("heading", { name: "Look-back window" });
  const comparison = view.getByRole("heading", {
    name: "Blanket review vs evidence-directed review",
  });
  assert.equal(counts.tagName, "H3");
  assert.equal(
    window.tagName,
    counts.tagName,
    "the opened record sections are peer headings",
  );
  assert.equal(
    comparison.tagName,
    counts.tagName,
    "the review comparison is a peer of the record sections",
  );
});

test("App lot view has one h1, ordered headings and named controls", async () => {
  const app = fixture();
  const report = app.report;
  const q4 = app.data.lots.find(({ id }) => id === "GP-26Q4")!;
  const lotData: Snapshot = {
    ...app.data,
    report: null,
    reports: null,
    lotContext: {
      lotId: "GP-26Q4",
      held: true,
      approval: "awaiting",
      holdRenewalAvailable: true,
      fictionalHolder: false,
      status: "Held",
      revision: app.data.revision,
      releaseBlocked: true,
      changes: [],
      sources: [
        {
          issueId: q4.issueId ?? "10001",
          issueKey: q4.issueKey ?? "LAB-1",
          calibrationId: SAMPLE.failureId,
          heldSource: true,
          approvedSource: false,
          approval: "awaiting",
          hash: report.hash,
          maySign: false,
          signReason: "A different person must approve this hold.",
          readings: report.results.filter(
            (row) => row.lot === "GP-26Q4",
          ),
        },
      ],
    },
  };
  const view = render(<App mode="panel" client={clientFor(lotData)} />);
  await view.findByRole("heading", { name: "Lot GP-26Q4", level: 1 });
  assertHeadingOrder(view.container, "App lot view");
  assertAccessibleNames(view.container, "App lot view");
  assertNoNestedLiveRegions(view.container, "App lot view");
  const readiness = view.getByRole("region", {
    name: "Release readiness for lot GP-26Q4",
  });
  assert.equal(readiness.querySelector("h2")!.textContent, "Release readiness for lot GP-26Q4");
  assert.equal(view.container.querySelectorAll("h1").length, 1);
  const approve = view.getByRole("button", {
    name: `Approve release for ${SAMPLE.failureId} on lot GP-26Q4`,
  }) as HTMLButtonElement;
  assert.equal(approve.disabled, true);
  const reason = document.getElementById(approve.getAttribute("aria-describedby")!);
  assert.equal(reason?.textContent, "A different person must approve this hold.");
});

test("Lab has one h1, ordered headings, named controls and one live import status", async () => {
  const app = fixture();
  const view = render(<App mode="lab" client={clientFor(app.data)} />);
  await view.findByRole("heading", { name: "Lab", level: 1 });
  assertHeadingOrder(view.container, "Lab");
  assertAccessibleNames(view.container, "Lab");
  assertNoNestedLiveRegions(view.container, "Lab");

  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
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
  const ready = await view.findByRole("heading", {
    name: "2 measurements ready to import",
  });
  const live = ready.closest('[aria-live="polite"]');
  assert.ok(live !== null, "import readiness sits in the live region");
  assert.match(live!.textContent ?? "", /2 measurements ready to import/);
  assertNoNestedLiveRegions(view.container, "Lab import preview");
});

test("standalone and downloaded impact records have one h1 and ordered headings", async () => {
  const app = fixture();
  const view = render(
    <>
      <h1>Standalone impact record view</h1>
      <ImpactRecord
        report={app.report}
        lab={app.lab}
        holds={[]}
        evidence={[]}
      />
    </>,
  );
  await view.findByRole("heading", {
    name: "Impact assessment record",
    level: 2,
  });
  assertHeadingOrder(view.container, "impact record closed");
  assertAccessibleNames(view.container, "impact record closed");
  assertNoNestedLiveRegions(view.container, "impact record closed");

  const summary = view.getByText("Show the record");
  const details = summary.closest("details")!;
  details.open = true;
  fireEvent(details, new dom.window.Event("toggle"));
  await view.findByRole("heading", {
    name: "Impact assessment record: REF-100G",
  });
  assertHeadingOrder(view.container, "impact record open");
  assertAccessibleNames(view.container, "impact record open");

  const article = view.container.querySelector("article.impact-document");
  assert.ok(article, "the rendered record article is present");
  const unit = app.lab.instruments.find(
    ({ id }) => id === app.report.failure.instrumentId,
  )!.unit;
  const record = impactRecord(app.report, unit, [], []);
  const downloaded = new JSDOM(recordDocument(article.outerHTML, record))
    .window.document;
  assertHeadingOrder(downloaded.body, "downloaded impact record");
  const downloadedHeadings = headingOutline(downloaded.body);
  const canonical = downloadedHeadings.find(
    ({ text }) => text === "Canonical JSON",
  );
  assert.equal(
    canonical?.level,
    2,
    "Canonical JSON is a peer of the record sections",
  );
  assert.equal(
    downloadedHeadings.find(
      ({ text }) => text === "Blanket review vs evidence-directed review",
    )?.level,
    2,
    "the promoted review comparison is a peer of the record sections",
  );
});

test("WhatIf preview state keeps ordered headings, named controls and one live announcement", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={clientFor(app.data)} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  fireEvent.click(view.getByRole("button", { name: "What-if" }));
  const drawer = view.getByRole("region", { name: "What-if — not saved" });
  fireEvent.change(within(drawer).getByLabelText("As-found error"), {
    target: { value: "3.5" },
  });
  fireEvent.click(within(drawer).getByRole("button", { name: "Preview" }));
  const preview = await view.findByRole("heading", {
    name: "Preview — not saved",
  });
  const summary = preview.closest(".preview-summary") as HTMLElement;
  assert.ok(summary, "the preview summary is rendered");
  assert.equal(summary.getAttribute("aria-live"), null);
  assert.ok(
    summary.closest('[aria-live], [role="status"], [role="alert"]') === null,
    "the preview summary is not a second live announcement",
  );
  const label = view.container.querySelector(".preview-label");
  assert.equal(label?.getAttribute("aria-live"), "polite");
  assert.match(label?.textContent ?? "", /Requiring review:/);
  assertHeadingOrder(view.container, "issue panel with WhatIf preview");
  assertAccessibleNames(view.container, "issue panel with WhatIf preview");
  assertNoNestedLiveRegions(view.container, "issue panel with WhatIf preview");
});

test("Challenge error state keeps the alert alone and ordered headings", async () => {
  const app = fixture();
  const view = render(
    <App
      mode="panel"
      client={clientFor(app.data, {
        failWhatIf: "Preview unavailable for this test.",
      })}
    />,
  );
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const challenge = view.container.querySelector<HTMLElement>(
    "section.challenge",
  );
  assert.ok(challenge, "the challenge section is rendered");
  const disclosure = challenge.querySelector("details")!;
  fireEvent.click(disclosure.querySelector("summary")!);
  const card = challenge.querySelector<HTMLElement>(
    '[data-challenge="onset"]',
  )!;
  const cardView = within(card);
  fireEvent.click(cardView.getAllByRole("checkbox")[0]);
  fireEvent.click(cardView.getByRole("button", { name: /^Reveal answer/ }));
  const alert = await cardView.findByRole("alert");
  assert.equal(alert.textContent, "Preview unavailable for this test.");
  const result = card.querySelector(".challenge-result") as HTMLElement;
  assert.equal(result.getAttribute("aria-live"), null);
  assertNoNestedLiveRegions(view.container, "Challenge error state");
  assertHeadingOrder(view.container, "Challenge error state");
  assertAccessibleNames(view.container, "Challenge error state");
});

test("Configure admin page has one h1, ordered headings and named controls", () => {
  const html = readFileSync(
    new URL("../../../../static/index.html", import.meta.url),
    "utf8",
  );
  const page = new JSDOM(html).window.document;
  assertHeadingOrder(page.body, "Configure admin page");
  assertAccessibleNames(page.body, "Configure admin page");
  assertNoNestedLiveRegions(page.body, "Configure admin page");
});

test("stale-clear calibration rows keep only the clear action with its visible reason", () => {
  const app = fixture();
  const data = structuredClone(app.data);
  const report = data.report!;
  report.customers = report.customers.map((group) => ({
    ...group,
    lots: group.lots.filter((lot) => lot !== "GP-26Q2"),
  }));
  report.held = report.held.filter((lot) => lot !== "GP-26Q2");
  const hold = data.containment!.holds.find(({ lotId }) => lotId === "GP-26Q2")!;
  Object.assign(hold, {
    held: true,
    approved: false,
    maySign: false,
    evidenceStale: true,
    gate: "stale",
    reason: "The evidence changed after this hold was placed.",
  });
  const view = render(
    <Panel data={data} openIssue={() => {}} onContainment={() => {}} />,
  );
  const row = view.container.querySelector<HTMLElement>(
    'tr[data-lot-id="GP-26Q2"]',
  )!;
  assert.match(row.textContent ?? "", /no longer flags the lot/);
  assert.ok(
    within(row).queryByRole("button", { name: /Approve release/ }) === null,
    "no retained disabled Approve release without a current-evidence reason",
  );
  assert.ok(
    within(row).getByRole("button", {
      name: "Open lot GP-26Q2 to clear its stale hold",
    }),
  );
  assertAccessibleNames(row, "stale-clear row");
});

test("timeline markers select on Enter and move with arrow keys like a click", async () => {
  const app = fixture();
  const candidates: OnsetCandidate[] = [
    {
      issueKey: "LAB-77",
      date: "2026-07-14T09:00:00.000Z",
      summary: "An adhesive asset label was applied to REF-100G.",
      dateSource: "asfound-event",
      source: "jira-link",
      fingerprint: "label",
    },
    {
      issueKey: "LAB-78",
      date: "2026-08-03T09:00:00.000Z",
      summary: "The guard plate was replaced.",
      dateSource: "asfound-event",
      source: "jira-link",
      fingerprint: "guard",
    },
  ];
  const view = render(
    <App mode="panel" client={clientFor(app.data, { candidates })} />,
  );
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const arithmetic = () =>
    view.container.querySelector("section.arithmetic h2")?.textContent;
  const dotTrack = [...view.container.querySelectorAll<HTMLElement>(".timeline-instrument")]
    .find((entry) => entry.querySelectorAll(".measurement-dot").length >= 3)!;
  assert.ok(dotTrack, "an instrument track with markers renders");
  const dots = [...dotTrack.querySelectorAll<HTMLButtonElement>(".measurement-dot")];
  assert.ok(dots.length >= 3, "the first instrument track has markers");
  const idOf = (dot: HTMLButtonElement) => dot.getAttribute("aria-label")!.split(",")[0];
  assert.equal(
    dots.filter((dot) => dot.tabIndex === 0).length,
    1,
    "the track exposes one tab stop",
  );

  fireEvent.click(dots[1]);
  assert.equal(arithmetic(), idOf(dots[1]));
  dots[0].focus();
  fireEvent.keyDown(dots[0], { key: "Enter" });
  assert.equal(arithmetic(), idOf(dots[0]), "Enter selects the same measurement as a click");
  assert.equal(dots[0].getAttribute("aria-pressed"), "true");

  fireEvent.keyDown(dots[0], { key: "ArrowRight" });
  assert.ok(document.activeElement === dots[1], "ArrowRight moves focus to the next marker");
  assert.equal(arithmetic(), idOf(dots[1]), "ArrowRight selects the next measurement");
  assert.equal(dots[1].getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    dots.map((dot) => dot.tabIndex).filter((value) => value === 0).length,
    1,
    "the tab stop follows the selection",
  );
  assert.equal(dots[1].tabIndex, 0);
  assert.equal(dots[0].tabIndex, -1);

  fireEvent.keyDown(dots[1], { key: "ArrowLeft" });
  assert.ok(document.activeElement === dots[0], "ArrowLeft moves focus to the previous marker");
  assert.equal(arithmetic(), idOf(dots[0]));
  fireEvent.keyDown(dots[0], { key: "ArrowLeft" });
  assert.ok(
    document.activeElement === dots[dots.length - 1],
    "ArrowLeft from the first marker wraps to the last",
  );
  assert.equal(arithmetic(), idOf(dots[dots.length - 1]));
  fireEvent.keyDown(dots[dots.length - 1], { key: "ArrowRight" });
  assert.ok(document.activeElement === dots[0], "ArrowRight wraps to the first marker");
  assert.equal(arithmetic(), idOf(dots[0]));

  const pinOne = await view.findByRole("button", { name: "Pin onset to LAB-77" });
  const pinTwo = view.getByRole("button", { name: "Pin onset to LAB-78" });
  assert.equal(pinOne.tabIndex, 0);
  assert.equal(pinTwo.tabIndex, -1);
  pinOne.focus();
  fireEvent.keyDown(pinOne, { key: "Enter" });
  await view.findByText(/Applied onset: 2026-07-14T09:00:00.000Z/);
  assert.equal(pinOne.getAttribute("aria-pressed"), "true");
  assert.equal(pinOne.tabIndex, 0);
  assert.equal(pinTwo.tabIndex, -1);
  fireEvent.keyDown(pinOne, { key: "ArrowRight" });
  assert.ok(document.activeElement === pinTwo, "ArrowRight moves focus to the next onset marker");
  await view.findByText(/Applied onset: 2026-08-03T09:00:00.000Z/);
  assert.equal(pinTwo.getAttribute("aria-pressed"), "true");
  assert.equal(pinTwo.tabIndex, 0);
});

test("Alt+ArrowRight leaves timeline marker focus and selection unchanged", async () => {
  const app = fixture();
  const view = render(<App mode="panel" client={clientFor(app.data)} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const arithmetic = () =>
    view.container.querySelector("section.arithmetic h2")?.textContent;
  const dotTrack = [...view.container.querySelectorAll<HTMLElement>(".timeline-instrument")]
    .find((entry) => entry.querySelectorAll(".measurement-dot").length >= 3)!;
  const dots = [...dotTrack.querySelectorAll<HTMLButtonElement>(".measurement-dot")];
  fireEvent.click(dots[0]);
  dots[0].focus();
  const selected = arithmetic();
  fireEvent.keyDown(dots[0], { key: "ArrowRight", altKey: true });
  assert.ok(document.activeElement === dots[0], "Alt+ArrowRight keeps focus on the marker");
  assert.equal(arithmetic(), selected, "Alt+ArrowRight leaves the selection unchanged");
  assert.equal(dots[0].getAttribute("aria-pressed"), "true");
  assert.equal(dots[1].getAttribute("aria-pressed"), "false");
});

test("every shipped SVG is a named image or hidden behind a text equivalent", () => {
  const app = fixture();
  const view = render(<Panel data={app.data} openIssue={() => {}} />);
  const rendered = [...view.container.querySelectorAll("svg")];
  assert.ok(rendered.length > 0, "the control chart SVG renders");
  for (const svg of rendered) {
    const hidden = svg.getAttribute("aria-hidden") === "true";
    const name =
      svg.getAttribute("aria-label") ??
      svg.querySelector("title")?.textContent ??
      "";
    assert.ok(
      hidden || (svg.getAttribute("role") === "img" && name.trim().length > 0),
      `rendered SVG has role img and a name, or aria-hidden: ${svg.outerHTML.slice(0, 120)}`,
    );
  }
  const source = new URL("../../../../ui/src/", import.meta.url);
  const files = [
    ...readdirSync(source)
      .filter((name) => name.endsWith(".tsx"))
      .map((name) => new URL(name, source)),
    new URL("../../../../static/index.html", import.meta.url),
    new URL("../../../../ui/index.html", import.meta.url),
    new URL("../../../../ui/public/lookback.svg", import.meta.url),
  ];
  for (const file of files) {
    const markup = readFileSync(file, "utf8");
    for (const match of markup.matchAll(/<svg\b[^>]*>/g)) {
      const tag = match[0];
      const hidden = /\baria-hidden\s*=\s*["{]?\s*["']?true/.test(tag);
      const named =
        /\brole\s*=\s*["']img["']/.test(tag) &&
        /\baria-(?:label|labelledby)\s*=/.test(tag);
      assert.ok(
        hidden || named,
        `${String(file)}: SVG needs role img with a name, or aria-hidden: ${tag}`,
      );
    }
  }
});

type LabSource = NonNullable<Snapshot["lotContext"]>["sources"][number];

function actionClient(data: Snapshot): Client {
  return {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      const hold = data.containment?.holds.find(
        (entry) => entry.lotId === String(payload?.lotId ?? ""),
      );
      const source = data.lotContext?.sources.find(
        (entry) => entry.issueId === payload?.calibrationIssueId,
      );
      if (name === "panelSnapshot" || name === "labSnapshot")
        return structuredClone(data) as T;
      if (name === "onsetCandidates")
        return { onsetCandidates: [], checkProposals: [] } as T;
      if (name === "holdLot") {
        if (source && data.lotContext) {
          Object.assign(source, { heldSource: true, approval: "awaiting", maySign: true });
          data.lotContext.held = true;
        } else if (hold) {
          Object.assign(hold, { held: true, approved: false, gate: "awaiting-approval", maySign: true });
        }
      } else if (name === "signRelease") {
        if (source) {
          Object.assign(source, { approval: "current", approvedSource: true });
        } else if (hold) {
          Object.assign(hold, { approved: true, gate: "approved", maySign: false });
        }
      } else if (name === "draftNotice" && hold) {
        Object.assign(hold, {
          noticeIssueId: "99901",
          noticeIssueKey: "LAB-99",
          obsoleteNotice: { issueId: "99902", issueKey: "LAB-98", mayWithdraw: true },
        });
      } else if (name === "withdrawNotice" && hold) {
        (hold.withdrawals ??= []).push({
          issueId: String(payload?.noticeIssueId),
          issueKey: "LAB-98",
          customer: "Fictional Customer B",
          original: { calibrationIssueId: "c1", hash: "a".repeat(64), revision: "r1" },
          superseding: { calibrationIssueId: "c1", hash: "b".repeat(64), revision: "r2" },
        });
        delete hold.obsoleteNotice;
      } else if (name === "clearStaleHold" && source) {
        source.heldSource = false;
      }
      return {} as T;
    },
    async watch() {
      return async () => {};
    },
    async notify() {},
    async openIssue() {},
    async openLab() {},
  };
}

test("focus lands on the confirmation after Hold, Repair hold, Approve release, Draft notice and Withdraw draft", async () => {
  const app = fixture();
  const data = app.data;
  const hold = data.containment!.holds.find(({ lotId }) => lotId === "GP-26Q4")!;
  Object.assign(hold, { held: false, approved: false, maySign: false, gate: "no-hold" });
  const view = render(<App mode="panel" client={actionClient(data)} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const status = view.container.querySelector<HTMLElement>(".notebook-feedback .status")!;
  const row = () => view.container.querySelector<HTMLElement>('tr[data-lot-id="GP-26Q4"]')!;

  const holdButton = within(row()).getByRole("button", { name: "Hold lot GP-26Q4" });
  holdButton.focus();
  fireEvent.click(holdButton);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Lot held\. Release needs second-person approval\./);

  const repair = within(row()).getByRole("button", { name: "Repair hold on lot GP-26Q4" });
  repair.focus();
  fireEvent.click(repair);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Lot held\. Release needs second-person approval\./);
  assert.equal(repair.getAttribute("aria-disabled"), "false");

  const approve = await within(row()).findByRole("button", { name: "Approve release for lot GP-26Q4" });
  assert.equal((approve as HTMLButtonElement).disabled, false);
  approve.focus();
  fireEvent.click(approve);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Second-person approval recorded/);

  const draft = within(row()).getByRole("button", { name: "Draft notice for lot GP-26Q4" });
  draft.focus();
  fireEvent.click(draft);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Customer notice drafted for human review and sending\./);

  const withdraw = await within(row()).findByRole("button", { name: "Withdraw draft LAB-98" });
  withdraw.focus();
  fireEvent.click(withdraw);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Customer notice withdrawn\./);
});

test("focus lands on the confirmation after Hold, Repair hold and Approve release in the lot panel", async () => {
  const app = fixture();
  const data = app.data;
  const source: LabSource = {
    issueId: "20001",
    issueKey: "LAB-9",
    calibrationId: SAMPLE.failureId,
    heldSource: false,
    approvedSource: false,
    approval: "none",
    hash: app.report.hash,
    maySign: false,
    readings: [],
  };
  const lotContext: NonNullable<Snapshot["lotContext"]> = {
    lotId: "GP-26Q4",
    held: false,
    approval: "none",
    holdRenewalAvailable: true,
    fictionalHolder: false,
    status: "Held",
    revision: data.revision,
    releaseBlocked: true,
    changes: [],
    sources: [source],
  };
  const view = render(
    <App
      mode="panel"
      client={actionClient({ ...structuredClone(data), report: null, reports: null, lotContext })}
    />,
  );
  await view.findByRole("heading", { name: "Lot GP-26Q4", level: 1 });
  const status = view.container.querySelector<HTMLElement>(".notebook-feedback .status")!;

  const hold = view.getByRole("button", { name: `Hold for ${SAMPLE.failureId} on lot GP-26Q4` });
  hold.focus();
  fireEvent.click(hold);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Hold recorded for this source\./);

  source.approval = "stale";
  source.maySign = false;
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  const repair = await view.findByRole("button", { name: `Repair hold for ${SAMPLE.failureId} on lot GP-26Q4` });
  repair.focus();
  fireEvent.click(repair);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Hold recorded for this source\./);

  const approve = await view.findByRole("button", { name: `Approve release for ${SAMPLE.failureId} on lot GP-26Q4` });
  assert.equal((approve as HTMLButtonElement).disabled, false);
  approve.focus();
  fireEvent.click(approve);
  await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  assert.match(status.textContent!, /Second-person approval recorded for this source\./);
});

test("confirmation focus uses preventScroll so the acted row stays in view", async () => {
  const app = fixture();
  const data = app.data;
  const hold = data.containment!.holds.find(({ lotId }) => lotId === "GP-26Q4")!;
  Object.assign(hold, { held: false, approved: false, maySign: false, gate: "no-hold" });
  const view = render(<App mode="panel" client={actionClient(data)} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const status = view.container.querySelector<HTMLElement>(".notebook-feedback .status")!;
  const row = view.container.querySelector<HTMLElement>('tr[data-lot-id="GP-26Q4"]')!;
  const holdButton = within(row).getByRole("button", { name: "Hold lot GP-26Q4" });
  holdButton.focus();
  const calls: Array<{ target: Element; options?: FocusOptions }> = [];
  const original = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
    calls.push({ target: this, options });
    return original.call(this, options);
  };
  try {
    fireEvent.click(holdButton);
    await waitFor(() => assert.ok(document.activeElement === status, "focus lands on the confirmation status"));
  } finally {
    HTMLElement.prototype.focus = original;
  }
  const move = calls.find(({ target }) => target === status);
  assert.ok(move, "the confirmation status was focused through focus()");
  assert.equal(move.options?.preventScroll, true, "the confirmation focus does not scroll the page");
});

test("a confirmation leaves focus the user moved while the action was busy", async () => {
  const app = fixture();
  const data = app.data;
  const hold = data.containment!.holds.find(({ lotId }) => lotId === "GP-26Q4")!;
  Object.assign(hold, { held: false, approved: false, maySign: false, gate: "no-hold" });
  const base = actionClient(data);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const client: Client = {
    ...base,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (name === "holdLot") await pending;
      return base.request<T>(name, payload);
    },
  };
  const view = render(<App mode="panel" client={client} />);
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const status = view.container.querySelector<HTMLElement>(".notebook-feedback .status")!;
  const row = view.container.querySelector<HTMLElement>('tr[data-lot-id="GP-26Q4"]')!;
  const holdButton = within(row).getByRole("button", { name: "Hold lot GP-26Q4" });
  const picker = view.container.querySelector<HTMLSelectElement>(".measurement-picker select")!;
  holdButton.focus();
  fireEvent.click(holdButton);
  picker.focus();
  assert.ok(document.activeElement === picker, "the user moved focus to the inspection picker");
  await act(async () => {
    release();
    await pending;
  });
  await waitFor(() => assert.match(status.textContent!, /Lot held/));
  assert.ok(document.activeElement === picker, "focus the user moved during the action stays on the picker");
  assert.ok(document.activeElement !== status, "the settled confirmation does not take focus back");
});

test("a Hold clicked while rejected containment feedback shows does not steal focus after Refresh", async () => {
  const app = fixture();
  let holds = 0;
  let refreshes = 0;
  const host = (busy: boolean, shown: boolean) => (
    <div>
      <div className="notebook-feedback">
        <p className="status" tabIndex={-1}>Refreshing Look-back…</p>
      </div>
      <button type="button" onClick={() => { refreshes += 1; }}>Refresh Look-back</button>
      <Panel
        data={app.data}
        openIssue={() => {}}
        busy={busy}
        onContainment={() => { holds += 1; }}
        containmentFeedback={shown ? {
          lotId: "GP-26Q3",
          content: <p role="alert">The lot evidence changed. Refresh to check the lot. Try Hold again if needed.</p>,
        } : undefined}
      />
    </div>
  );
  const view = render(host(false, true));
  const status = view.container.querySelector<HTMLElement>(".notebook-feedback .status")!;
  const row = (lotId: string) =>
    view.container.querySelector<HTMLElement>(`tr[data-lot-id="${lotId}"]`)!;

  // A rejected action's feedback is shown; the Hold click is wrapped but the unresolved action guard ignores it.
  const second = within(row("GP-26Q1")).getByRole("button", { name: "Hold lot GP-26Q1" });
  second.focus();
  fireEvent.click(second);
  assert.equal(holds, 1, "the Hold click reached the wrapped action");
  assert.ok(within(row("GP-26Q3")).queryByRole("alert"), "the rejected action feedback remains");

  // The user refreshes from the feedback button; the refresh settles, clears the feedback and lands on its section.
  const refresh = view.getByRole("button", { name: "Refresh Look-back" });
  refresh.focus();
  fireEvent.click(refresh);
  assert.equal(refreshes, 1);
  view.rerender(host(true, true));
  view.rerender(host(false, false));
  assert.ok(document.activeElement !== status, "the stale Hold arm does not redirect focus to the status");
  assert.ok(document.activeElement === refresh, "Refresh keeps focus on its own control");
});

test("a blocked no-op click does not arm confirmation focus", () => {
  const app = fixture();
  let holds = 0;
  const host = (busy: boolean, shown: boolean) => (
    <div>
      <div className="notebook-feedback">
        <p className="status" tabIndex={-1}>Refreshing Look-back…</p>
      </div>
      <Panel
        data={app.data}
        openIssue={() => {}}
        busy={busy}
        onContainment={() => { holds += 1; }}
        containmentFeedback={shown ? {
          lotId: "GP-26Q3",
          content: <p role="alert">The lot evidence changed. Refresh to check the lot. Try Hold again if needed.</p>,
        } : undefined}
      />
    </div>
  );
  const view = render(host(false, true));
  const status = view.container.querySelector<HTMLElement>(".notebook-feedback .status")!;
  const row = view.container.querySelector<HTMLElement>('tr[data-lot-id="GP-26Q1"]')!;
  const hold = within(row).getByRole("button", { name: "Hold lot GP-26Q1" });
  assert.ok(document.activeElement === document.body, "the click leaves focus on body as Safari does");
  fireEvent.click(hold);
  assert.equal(holds, 1, "the Hold click reached the wrapped action");
  view.rerender(host(true, true));
  view.rerender(host(false, false));
  assert.ok(document.activeElement === document.body, "the no-op click does not arm focus on the status");
  assert.ok(document.activeElement !== status, "the confirmation status is not focused");
});

test("timeline marker tracks expose named groups", async () => {
  const app = fixture();
  const candidates: OnsetCandidate[] = [
    {
      issueKey: "LAB-77",
      date: "2026-07-14T09:00:00.000Z",
      summary: "An adhesive asset label was applied to REF-100G.",
      dateSource: "asfound-event",
      source: "jira-link",
      fingerprint: "label",
    },
  ];
  const view = render(
    <App mode="panel" client={clientFor(app.data, { candidates })} />,
  );
  await view.findByRole("heading", { name: "Look-back: REF-100G", level: 1 });
  const onset = await view.findByRole("group", { name: "Onset candidates" });
  assert.ok(
    within(onset).getByRole("button", { name: "Pin onset to LAB-77" }),
    "the onset group contains its candidate marker",
  );
  const instruments = [
    ...new Set(app.data.report!.exposures.map((entry) => entry.instrumentId)),
  ];
  assert.ok(instruments.length > 0, "the look-back has instrument tracks");
  for (const id of instruments) {
    const group = view.getByRole("group", { name: `${id} measurements` });
    assert.equal(
      group.querySelectorAll(".measurement-dot").length,
      app.data.report!.results.filter((row) => row.instrumentId === id).length,
      `${id} measurements group contains its measurement markers`,
    );
  }
});

test("verdict text meets 4.5:1 contrast on every fallback surface token in both themes", () => {
  const css = readFileSync(new URL("../../../../ui/src/styles.css", import.meta.url), "utf8");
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
    return [1, 3, 5].map((index) => parseInt(full.slice(index, index + 2), 16));
  };
  const luminance = (value: number[]) => {
    const [r, g, b] = value.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [high, low] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };
  for (const [palette, name] of [[light, "light"], [dark, "dark"]] as const) {
    for (const role of ["success", "warning", "danger", "info"]) {
      for (const background of ["surface", "sunken", "selected"]) {
        const measure = ratio(palette[role], palette[background]);
        assert.ok(
          measure >= 4.5,
          `${name} ${role} on ${background} contrast ${measure.toFixed(2)} is below 4.5:1`,
        );
      }
    }
    assert.ok(ratio(palette.focus, palette.surface) >= 3, `${name} focus ring contrast`);
  }
  for (const [cls, token] of [
    ["conforms", "success"],
    ["fails", "danger"],
    ["rejected", "danger"],
    ["indeterminate", "warning"],
    ["unchanged", "info"],
  ] as const) {
    assert.match(
      css,
      new RegExp(`\\.${cls}[^{]*\\{[^}]*color:\\s*var\\(--${token}\\)`),
      `.${cls} uses the ${token} token`,
    );
  }
});

test("reduced motion turns off transitions and animations for every element", () => {
  const css = readFileSync(new URL("../../../../ui/src/styles.css", import.meta.url), "utf8");
  const adminCss = readFileSync(new URL("../../../../static/admin.css", import.meta.url), "utf8");
  const block =
    css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.match(
    block,
    /\*[^{]*\{[^}]*transition:\s*none\s*!important/,
    "reduced motion resets transitions for every element",
  );
  assert.match(
    block,
    /\*[^{]*\{[^}]*animation:\s*none\s*!important/,
    "reduced motion resets animations for every element",
  );
  const motion = (source: string) =>
    [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((rule) =>
      /(?:^|[;\s])(?:transition|animation)[a-z-]*\s*:/.test(rule[2]),
    );
  const outside = motion(css).filter((rule) =>
    !/@media \(prefers-reduced-motion/.test(rule[1]),
  );
  assert.ok(outside.length > 0, "the app stylesheet has transitions to disable");
  assert.equal(motion(adminCss).length, 0, "the admin stylesheet adds no motion of its own");
});

test("every focus target, including programmatic status and error regions, has a visible focus ring", () => {
  const css = readFileSync(new URL("../../../../ui/src/styles.css", import.meta.url), "utf8");
  const adminCss = readFileSync(new URL("../../../../static/admin.css", import.meta.url), "utf8");
  assert.match(
    css,
    /button:focus-visible,[\s\S]*?\[tabindex="-1"\]:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus\)/,
    "the app gives keyboard and programmatic focus a visible outline",
  );
  assert.match(
    adminCss,
    /a:focus-visible,[\s\S]*?\[tabindex="-1"\]:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ds-border-focused, var\(--focus\)\)/,
    "Configure gives programmatic status and error focus a visible outline",
  );
});

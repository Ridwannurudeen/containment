import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import type { Measurement } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import {
  compareAmendment,
  type AmendmentComparison,
  type ComparisonRow,
} from "../../src/amend.ts";
import type { ContainmentRecord } from "../../src/containment.ts";
import type { MappedRecord } from "../../src/database.ts";
import {
  labView,
  sampleRecords,
  type LabSnapshot,
} from "../../src/service.ts";
import type { Client } from "../src/client.ts";
import { Lab } from "../src/Lab.tsx";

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
const { act, cleanup, fireEvent, render, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const CHALLENGE = "GP-BAL01-03";
const PRESETS = ["18", "14", "20"];

/** The mass-v3 notebook with a current second-person approval on GP-26Q4. */
function fixture() {
  const records: MappedRecord[] = sampleRecords(V3).map((record, index) => ({
    record,
    ready: true,
    issueId: String(20000 + index),
    issueKey: `LAB-${index + 1}`,
  }));
  const base = V3.lab();
  const snapshot: LabSnapshot = {
    revision: "a".repeat(64),
    settings: {
      projectId: "10000",
      issueTypeId: "10001",
      linkTypeId: "10002",
      policy: "step",
      writeBack: "system",
      recordsMode: "jira",
    },
    records,
    lab: {
      instruments: records.flatMap(({ record }) =>
        record.kind === "instrument" ? [record.data] : [],
      ),
      calibrations: records.flatMap(({ record }) =>
        record.kind === "calibration" ? [record.data] : [],
      ),
      measurements: base.measurements,
      checks: base.checks,
    },
    failures: [
      {
        id: V3.failureId,
        issueId: records.find((entry) => entry.record.data.id === V3.failureId)!
          .issueId!,
      },
    ],
  };
  const data = labView(snapshot);
  const assessment = data.lookBacks[0];
  assert(assessment && "report" in assessment);
  const { report } = assessment;
  const q4 = records.find(
    (entry) =>
      entry.record.kind === "lot" && entry.record.data.id === "GP-26Q4",
  )!.issueId!;
  const holds = new Map<string, ContainmentRecord>([
    [
      q4,
      {
        version: 1,
        lotId: "GP-26Q4",
        lotIssueId: q4,
        hold: {
          calibrationIssueId: snapshot.failures[0].issueId,
          hash: report.hash,
          revision: snapshot.revision,
          calculationSemanticsVersion: report.calculationSemanticsVersion,
          generation: "g1",
          by: "person-a",
          signer: "person-b",
          ready: true,
        },
      },
    ],
  ]);
  const calls: { name: string; payload?: Record<string, unknown> }[] = [];
  const saved: Measurement[][] = [];
  let writes = 0;
  const client = {
    async request<T>(name: string, payload?: Record<string, unknown>) {
      calls.push({ name, payload: structuredClone(payload) });
      if (name !== "previewAmendment") {
        writes++;
        throw new Error(`Unexpected ${name}`);
      }
      if (payload!.revision !== snapshot.revision)
        throw new Error(
          "The lab changed. Reload before previewing the amendment.",
        );
      if (payload?.exchange !== undefined)
        return compareAmendment(
          snapshot,
          payload.exchange,
          holds,
          undefined,
          "exchange",
        ) as T;
      return compareAmendment(snapshot, payload!.rows, holds) as T;
    },
  } as Client;
  const props = () => ({
    data,
    busy: false,
    epoch: 0,
    onDirty() {},
    async saveRecord() {},
    async saveMeasurements(rows: Measurement[]) {
      saved.push(rows);
    },
    openIssue() {},
    client,
  });
  return { snapshot, data, calls, saved, props, holds, writes: () => writes };
}

async function openChallenge(app: ReturnType<typeof fixture>) {
  const view = render(<Lab {...app.props()} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  return { view, challenge };
}

async function showOutcomes(app: ReturnType<typeof fixture>) {
  const opened = await openChallenge(app);
  fireEvent.click(
    opened.challenge.getByRole("button", {
      name: "Compare all three outcomes side by side",
    }),
  );
  const grid = await opened.challenge.findByRole("list", {
    name: "Exchange outcomes",
  });
  const articles = within(grid).getAllByRole("article");
  return { ...opened, grid, articles };
}

function rowsFor(comparison: AmendmentComparison): ComparisonRow[] {
  const failure = comparison.failures[0];
  assert(failure && "rows" in failure, "expected a computed consequence table");
  return failure.rows;
}

function rowFor(comparison: AmendmentComparison, label: string) {
  const row = rowsFor(comparison).find((entry) => entry.label === label);
  assert(row, `missing comparison row ${label}`);
  return row;
}

function proposedVerdict(comparison: AmendmentComparison) {
  const reading = comparison.exchanged!.find(
    (entry) => entry.id === CHALLENGE,
  )!;
  const result = reading.results.find(
    (entry) => entry.failureId === V3.failureId,
  )!;
  return result.proposed!.result.overall;
}

const statsOf = (article: HTMLElement) =>
  Object.fromEntries(
    [...article.querySelectorAll(".three-outcome-stat")].map((stat) => [
      stat.querySelector("dt")!.textContent,
      stat.querySelector("dd")!.textContent,
    ]),
  );

test("all three outcome columns render side by side with engine values", async () => {
  const app = fixture();
  const { challenge, grid, articles } = await showOutcomes(app);
  const region = within(
    challenge.getByRole("region", {
      name: "Three exchange outcomes side by side",
    }),
  );
  assert.equal(region.getAllByRole("article").length, 3);
  assert.ok(grid.classList.contains("three-outcome-grid"));
  assert.equal(articles.length, 3);

  const expected = PRESETS.map((suffix) =>
    compareAmendment(
      app.snapshot,
      [CHALLENGE, `GP-BAL01-${suffix}`],
      app.holds,
      undefined,
      "exchange",
    ),
  );
  const outcomes = expected.map(proposedVerdict);
  assert.deepEqual(outcomes, ["now fails", "indeterminate", "still conforms"]);
  const headings: Record<string, string> = {
    "now fails": "Fail",
    indeterminate: "Indeterminate",
    "still conforms": "Conform",
  };
  assert.deepEqual(
    articles.map(
      (article) =>
        within(article).getByRole("heading", { level: 3 }).textContent,
    ),
    outcomes.map((outcome) => headings[outcome]),
  );

  const labels = [
    "Still conforms",
    "Now fails",
    "Indeterminate",
    "Measurements needing review",
  ];
  articles.forEach((article, index) => {
    const comparison = expected[index];
    const text = article.textContent!;
    assert.ok(text.includes(`GP-BAL01-03 ↔ GP-BAL01-${PRESETS[index]}`));
    assert.ok(text.includes(`GP-BAL01-03 after exchange: ${outcomes[index]}`));
    const stats = statsOf(article);
    assert.deepEqual(
      stats,
      Object.fromEntries(
        labels.map((label) => [label, rowFor(comparison, label).proposed]),
      ),
    );
    assert.deepEqual(Object.values(stats), ["49", "8", "8", "16"]);
    const approval = rowFor(comparison, "Existing GP-26Q4 approval");
    assert.equal(approval.saved, "Current");
    assert.equal(approval.proposed, "Requires renewed review");
    assert.ok(
      text.includes(
        `Existing GP-26Q4 approval: ${approval.saved} → ${approval.proposed}`,
      ),
    );
    const customers = rowFor(comparison, "Shipped customers needing review");
    assert.equal(customers.changed, index === 2);
    for (const name of customers.proposed.split(", "))
      assert.ok(text.includes(name));
  });
});

test("the hero swap keeps identical 49/8/8 totals but a different customer consequence", async () => {
  const app = fixture();
  const { articles } = await showOutcomes(app);
  const totals = articles.map((article) =>
    [...article.querySelectorAll(".three-outcome-stat dd")].map(
      (value) => value.textContent,
    ),
  );
  for (const column of totals) assert.deepEqual(column, ["49", "8", "8", "16"]);
  assert.deepEqual(totals[0], totals[1]);
  assert.deepEqual(totals[1], totals[2]);

  const hero = compareAmendment(
    app.snapshot,
    [CHALLENGE, "GP-BAL01-20"],
    app.holds,
    undefined,
    "exchange",
  );
  const counts = ["Still conforms", "Now fails", "Indeterminate"].map(
    (label) => {
      const row = rowFor(hero, label);
      assert.equal(row.saved, row.proposed);
      return [row.saved, row.proposed];
    },
  );
  assert.deepEqual(counts, [
    ["49", "49"],
    ["8", "8"],
    ["8", "8"],
  ]);
  const heroRow = rowFor(hero, "Shipped customers needing review");
  assert.equal(heroRow.saved, "Fictional Customer B, Fictional Customer C");
  assert.equal(heroRow.proposed, "Fictional Customer C");

  const lines = articles.map(
    (article) =>
      article.querySelector(".three-outcome-customers-line")!.textContent,
  );
  assert.equal(lines[0], lines[1]);
  assert.notEqual(lines[2], lines[0]);
  assert.equal(
    lines[0],
    "No customer enters or leaves review. Fictional Customer B and Fictional Customer C stay in review.",
  );
  assert.equal(
    lines[2],
    "Fictional Customer B leaves review. Fictional Customer C stays in review.",
  );
  assert.equal(
    articles[2].querySelector(".three-outcome-customers-changed") !== null,
    true,
  );
  assert.ok(
    articles[0].querySelector(".three-outcome-customers-changed") === null,
  );
  assert.ok(
    articles[1].querySelector(".three-outcome-customers-changed") === null,
  );
  assert.equal(
    within(articles[2]).getByRole("heading", { level: 3 }).textContent,
    "Conform",
  );
  assert.equal(proposedVerdict(hero), "still conforms");
});

test("a customer name containing a comma stays one name in the exchange consequence", async () => {
  const app = fixture();
  const q2 = app.snapshot.records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q2",
  )!;
  assert.equal(q2.record.kind, "lot");
  if (q2.record.kind !== "lot") throw new Error("expected the GP-26Q2 lot record");
  q2.record.data.customer = "Fictional Customer B, Inc.";
  const { articles } = await showOutcomes(app);
  const lines = articles.map(
    (article) =>
      article.querySelector(".three-outcome-customers-line")!.textContent,
  );
  assert.equal(
    lines[0],
    "No customer enters or leaves review. Fictional Customer B, Inc. and Fictional Customer C stay in review.",
  );
  assert.equal(
    lines[2],
    "Fictional Customer B, Inc. leaves review. Fictional Customer C stays in review.",
  );
});

test("previewing all three outcomes sends only read-only preview requests", async () => {
  const app = fixture();
  const { challenge, articles } = await showOutcomes(app);
  assert.equal(articles.length, 3);
  assert.ok(challenge.queryByRole("button", { name: /import|apply|save/i }) === null);
  assert.equal(
    app.calls.some((call) => /import|save|hold|sign|draft|delete|create/i.test(call.name)),
    false,
  );
  assert.equal(app.writes(), 0);
  assert.equal(app.saved.length, 0);
  assert.equal(app.calls.length, 3);
  assert.deepEqual(
    app.calls.map((call) => call.payload),
    PRESETS.map((suffix) => ({
      revision: app.data.revision,
      exchange: [CHALLENGE, `GP-BAL01-${suffix}`],
    })),
  );
});

test("the three outcome grid applies the narrow layout class and stacks below the desktop breakpoint", async () => {
  const app = fixture();
  const { grid } = await showOutcomes(app);
  assert.ok(grid.classList.contains("three-outcome-grid"));
  assert.equal(grid.children.length, 3);
  for (const item of grid.children) {
    assert.ok(item.classList.contains("three-outcome-item"));
    assert.equal(item.querySelectorAll(".three-outcome-column").length, 1);
  }
  const css = readFileSync(
    new URL("../../../../ui/src/styles.css", import.meta.url),
    "utf8",
  );
  const base = css.match(/\.three-outcome-grid\s*\{([^}]*)\}/);
  assert(base, "missing base rule for .three-outcome-grid");
  assert.match(base[1], /display:\s*grid/);
  assert.match(
    base[1],
    /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
  );
  const stack = css.match(
    /@media\s*\(max-width:\s*(\d+)px\)\s*\{\s*\.three-outcome-grid\s*\{([^}]*)\}/,
  );
  assert(stack, "missing narrow layout rule for .three-outcome-grid");
  assert.ok(Number(stack[1]) >= 600 && Number(stack[1]) <= 900);
  assert.match(stack[2], /grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  const column = css.match(/\.three-outcome-column\s*\{([^}]*)\}/);
  assert(column, "missing rule for .three-outcome-column");
  assert.match(column[1], /min-width:\s*0/);
  assert.match(column[1], /overflow-wrap:\s*anywhere/);
});

test("a failed three outcome request shows an alert and no columns", async () => {
  const app = fixture();
  const opened = await openChallenge(app);
  opened.view.unmount();
  const props = app.props();
  props.client = {
    ...props.client,
    async request() {
      throw new Error("Preview unavailable");
    },
  };
  const view = render(<Lab {...props} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  fireEvent.click(
    challenge.getByRole("button", {
      name: "Compare all three outcomes side by side",
    }),
  );
  assert.match(
    (await challenge.findByRole("alert")).textContent!,
    /Preview unavailable/,
  );
  assert.equal(view.container.querySelectorAll(".three-outcome-column").length, 0);
});

test("an individual preview replaces the side-by-side view and a stale three outcome reply is ignored", async () => {
  const app = fixture();
  const props = app.props();
  const request = props.client.request.bind(props.client);
  let block = true;
  const pending: (() => void)[] = [];
  props.client = {
    ...props.client,
    async request<T>(name: string, payload?: Record<string, unknown>) {
      if (block) {
        await new Promise<void>((resolve) => pending.push(resolve));
        return request<T>(name, payload);
      }
      return request<T>(name, payload);
    },
  };
  const view = render(<Lab {...props} />);
  fireEvent.click(view.getByRole("tab", { name: "CSV import" }));
  const challenge = within(
    view.getByRole("region", { name: "Preview a reading exchange" }),
  );
  fireEvent.click(
    challenge.getByRole("button", {
      name: "Compare all three outcomes side by side",
    }),
  );
  assert.equal(pending.length, 3);
  assert.match(
    challenge.getByRole("status").textContent!,
    /Comparing all three outcomes/,
  );
  block = false;
  fireEvent.click(challenge.getByRole("button", { name: "Preview 03 ↔ 20" }));
  await challenge.findByRole("heading", {
    name: "Saved evidence vs Proposed evidence",
  });
  await act(async () => pending.forEach((resolve) => resolve()));
  assert.equal(view.container.querySelectorAll(".three-outcome-column").length, 0);
  assert.equal(
    challenge.getAllByRole("row", { name: /^Still conforms/ }).length,
    1,
  );
  assert.equal(app.calls.length, 4);
  assert.deepEqual(app.calls[3].payload, {
    revision: app.data.revision,
    exchange: [CHALLENGE, "GP-BAL01-20"],
  });
});

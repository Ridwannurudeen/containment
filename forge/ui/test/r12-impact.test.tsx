import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  canonical as engineCanonical,
  type LookBackReport,
} from "../../../shared/engine.ts";
import { DEFAULT_SAMPLE } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import {
  sampleRecords,
  SAMPLE_FAILURE_ID,
  type FullEvidence,
  type StoredEvidence,
} from "../../src/service.ts";
import { Panel, type PanelData } from "../src/Panel.tsx";
import {
  canonical,
  completeEvidence,
  impactRecord,
  recordHash,
  RECORD_FORMAT,
  type CompleteEvidence,
} from "../src/impact-record.ts";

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
const { cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const HASH = "a".repeat(64);
const RECEIPT = "b".repeat(64);
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function panelData(evidence: StoredEvidence[] = []): PanelData {
  const records = sampleRecords().map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const lab = DEFAULT_SAMPLE.lab();
  lab.instruments = records.flatMap(({ record }) =>
    record.kind === "instrument" ? [record.data] : [],
  );
  lab.calibrations = records.flatMap(({ record }) =>
    record.kind === "calibration" ? [record.data] : [],
  );
  const calibration = lab.calibrations.find(
    (row) => row.id === SAMPLE_FAILURE_ID,
  )!;
  const report = reportForCalibration(lab, calibration, "step");
  return {
    revision: "1".padStart(64, "0"),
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
    failures: [{ id: SAMPLE_FAILURE_ID, issueId: "10011", issueKey: "LAB-12" }],
    report,
    reports: null,
    lots: [],
    containment: {
      holds: report.lots.map((lot) => ({
        lotId: lot.lot,
        held: report.held.includes(lot.lot),
        approved: lot.lot === report.held[0],
        maySign: false,
      })),
    },
    evidence,
  };
}

const tiny = {
  report: { hash: HASH, assumptions: ["Onset: step"] },
  holds: [
    { lotId: "L-2", held: true, approved: false, maySign: true },
    { lotId: "L-1", held: true, approved: true, maySign: false },
  ],
  evidence: [
    {
      hash: HASH,
      computed: "Computed evidence",
      inputs: [
        { headline: "Remote B", evidence: "second" },
        { headline: "Remote A", evidence: "first" },
      ],
      confirmers: ["fictional-z", "fictional-a"],
    },
  ] satisfies CompleteEvidence[],
};
const tinyRecord = () =>
  impactRecord(
    structuredClone(tiny.report) as unknown as LookBackReport,
    structuredClone(tiny.holds),
    structuredClone(tiny.evidence),
  );

test("R12 impact canonical form matches the engine's byte for byte", () => {
  const report = panelData().report!;
  const value = { report, extra: { b: undefined, a: [1, "x", null] } };
  assert.equal(canonical(value), engineCanonical(value));
});

test("R12 impact record hash is SHA-256 of the canonical record, independent of storage order", async () => {
  const expected = `{"evidence":[{"computed":"Computed evidence","confirmers":["fictional-a","fictional-z"],"hash":"${HASH}","inputs":[{"evidence":"first","headline":"Remote A"},{"evidence":"second","headline":"Remote B"}]}],"format":"${RECORD_FORMAT}","holds":[{"approved":true,"held":true,"lotId":"L-1"},{"approved":false,"held":true,"lotId":"L-2"}],"report":{"assumptions":["Onset: step"],"hash":"${HASH}"}}`;
  const record = tinyRecord();
  assert.equal(canonical(record), expected);
  const hash = await recordHash(record);
  assert.equal(hash, sha256(expected));
  assert.equal(
    hash,
    "e26c82aa61f156424bd3eeb21b0447a7735b1c1e4ec520f4efe7f6e94ccaf800",
  );
  const shuffled = impactRecord(
    tiny.report as unknown as LookBackReport,
    structuredClone(tiny.holds).reverse(),
    [
      {
        ...structuredClone(tiny.evidence[0]),
        inputs: structuredClone(tiny.evidence[0].inputs).reverse(),
        confirmers: [...tiny.evidence[0].confirmers].reverse(),
      },
    ],
  );
  assert.equal(await recordHash(shuffled), hash);
  assert.equal(await recordHash(tinyRecord()), hash);
});

test("R12 impact record hash changes with one character of evidence, confirmer, report or hold", async () => {
  const base = await recordHash(tinyRecord());
  const variants = [
    () => {
      const record = tinyRecord();
      record.evidence[0].confirmers[0] += "x";
      return record;
    },
    () => {
      const record = tinyRecord();
      record.evidence[0].inputs[0].evidence += ".";
      return record;
    },
    () => {
      const record = tinyRecord();
      record.evidence[0].computed += " ";
      return record;
    },
    () => {
      const record = tinyRecord();
      record.report.assumptions[0] = "Onset: Step";
      return record;
    },
    () => {
      const record = tinyRecord();
      record.holds[0].approved = false;
      return record;
    },
  ];
  const hashes = new Set([base]);
  for (const variant of variants) hashes.add(await recordHash(variant()));
  assert.equal(hashes.size, variants.length + 1);
});

test("R12 impact record hashes only viewer-independent hold state", () => {
  const record = tinyRecord();
  assert.deepEqual(record.holds, [
    { lotId: "L-1", held: true, approved: true },
    { lotId: "L-2", held: true, approved: false },
  ]);
});

test("R12 impact complete evidence loads shortened texts in full and drops panel markers", async () => {
  const requests: [string, string | undefined][] = [];
  const stored: StoredEvidence[] = [
    {
      hash: HASH,
      computed: "Comp",
      computedShortened: { characters: 12 },
      inputs: [
        {
          headline: "Remote",
          evidence: "pre",
          shortened: { receipt: RECEIPT, characters: 8 },
        },
        { headline: "Whole", evidence: "whole" },
      ],
      confirmers: ["fictional-a"],
    },
  ];
  const complete = await completeEvidence(stored, async (hash, receipt) => {
    requests.push([hash, receipt]);
    return (
      receipt
        ? { headline: "Remote", evidence: "prefixed" }
        : { computed: "Computed all" }
    ) satisfies FullEvidence;
  });
  assert.deepEqual(requests, [
    [HASH, undefined],
    [HASH, RECEIPT],
  ]);
  assert.deepEqual(complete, [
    {
      hash: HASH,
      computed: "Computed all",
      inputs: [
        { headline: "Remote", evidence: "prefixed" },
        { headline: "Whole", evidence: "whole" },
      ],
      confirmers: ["fictional-a"],
    },
  ]);
  await assert.rejects(
    completeEvidence(stored, async () => {
      throw new Error("Network");
    }),
  );
  await assert.rejects(completeEvidence(stored));
});

const BANNED =
  /\b(signed|compliant|certified|validated|tamper-evident|immutable|recall|safe)\b/i;
/** The record's own wording: engine assumptions keep their metrology terms (a "signed" error). */
const ownText = (text: string, report: LookBackReport) =>
  report.assumptions.reduce((rest, line) => rest.split(line).join(""), text);

test("R12 impact record renders the look-back facts and its evidence hash", async () => {
  const stored: StoredEvidence[] = [
    {
      hash: HASH,
      computed: "Computed evidence; disposition by a qualified person.",
      inputs: [
        {
          headline: "Remote",
          evidence: "Procedure https://example.invalid/procedure-v2",
        },
      ],
      confirmers: ["fictional-confirmer"],
    },
  ];
  const data = panelData(stored);
  const report = data.report!;
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const region = view.getByRole("region", {
    name: "Impact assessment record",
  });
  const record = within(region);
  const expected = await recordHash(
    impactRecord(report, data.containment!.holds, [
      {
        hash: HASH,
        computed: stored[0].computed,
        inputs: stored[0].inputs,
        confirmers: stored[0].confirmers,
      },
    ]),
  );
  assert.equal(record.queryByText(report.hash), null, "closed until shown");
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(expected)));
  assert(record.getByText(/Record evidence hash \(SHA-256\)/));
  assert(record.getByText(report.hash));
  assert(record.getAllByText(new RegExp(report.failure.instrumentId)).length);
  assert(record.getAllByText(/Worst case \(step\)/).length >= 1);
  for (const lot of report.lots) assert(record.getAllByText(lot.lot).length);
  for (const group of report.customers)
    assert(record.getAllByText(group.customer).length);
  for (const assumption of report.assumptions)
    assert(record.getAllByText(assumption).length);
  if (report.held.length) {
    assert(record.getAllByText(/second-person approval recorded/).length);
  }
  assert(record.getByText("fictional-confirmer"));
  assert(
    record.getByText("Computed evidence; disposition by a qualified person", {
      exact: false,
      selector: "p",
    }),
  );
  assert.doesNotMatch(ownText(region.textContent!, report), BANNED);
});

test("R12 impact record shows no hash and offers no download when complete evidence fails to load", async () => {
  const data = panelData([
    {
      hash: HASH,
      computed: "Comp",
      computedShortened: { characters: 12 },
      inputs: [],
      confirmers: [],
    },
  ]);
  const view = render(
    <Panel
      data={data}
      openIssue={() => {}}
      loadEvidence={async () => {
        throw new Error("Unavailable");
      }}
    />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  await waitFor(() => assert(record.getByText(/could not be loaded/)));
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(/Impact assessment record: /)));
  assert.equal(record.queryByText(/Record evidence hash/), null);
  assert.equal(
    (record.getByRole("button", { name: "Download" }) as HTMLButtonElement)
      .disabled,
    true,
  );
});

test("R12 impact record prints with the record open", async () => {
  const data = panelData();
  let printed = 0;
  dom.window.print = () => {
    printed += 1;
  };
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const region = view.getByRole("region", {
    name: "Impact assessment record",
  });
  fireEvent.click(within(region).getByRole("button", { name: "Print" }));
  await waitFor(() => assert.equal(printed, 1));
  assert.equal(region.querySelector("details")!.open, true);
});

test("R12 impact record download is one self-contained document with no egress", async () => {
  const data = panelData([
    {
      hash: HASH,
      computed: "Computed",
      inputs: [
        {
          headline: "Remote",
          evidence: "Procedure https://example.invalid/procedure-v2",
        },
      ],
      confirmers: [],
    },
  ]);
  const blobs: Blob[] = [];
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return "blob:fictional";
  };
  URL.revokeObjectURL = () => {};
  try {
    const view = render(<Panel data={data} openIssue={() => {}} />);
    const record = within(
      view.getByRole("region", { name: "Impact assessment record" }),
    );
    const download = record.getByRole("button", { name: "Download" });
    await waitFor(() =>
      assert.equal((download as HTMLButtonElement).disabled, false),
    );
    fireEvent.click(download);
    await waitFor(() => assert.equal(blobs.length, 1));
  } finally {
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
  assert.equal(blobs[0].type, "text/html;charset=utf-8");
  const html = await blobs[0].text();
  const document = new JSDOM(html).window.document;
  assert.equal(
    document.querySelectorAll(
      "script, link, img, iframe, object, embed, video, audio, source, picture, base, form",
    ).length,
    0,
  );
  for (const element of document.querySelectorAll("*"))
    for (const name of ["src", "href", "srcset", "action", "poster", "style"])
      assert.equal(element.hasAttribute(name), false, `${name} attribute`);
  const css = [...document.querySelectorAll("style")]
    .map((style) => style.textContent)
    .join("\n");
  assert.doesNotMatch(css, /url\(|@import|@font-face|https?:/i);
  assert.match(html, /Record evidence hash \(SHA-256\)/);
  assert(document.body.textContent!.includes("example.invalid/procedure-v2"));
  assert.doesNotMatch(
    ownText(document.body.textContent!, data.report!),
    BANNED,
  );
});

test("R12 impact sources load nothing from outside the app", async () => {
  for (const file of ["ui/src/impact-record.ts", "ui/src/Impact.tsx"])
    assert.doesNotMatch(
      await readFile(file, "utf8"),
      /https?:\/\/|fetch\(|XMLHttpRequest|import\(/,
    );
});

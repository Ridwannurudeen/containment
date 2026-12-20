import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import { flushSync } from "react-dom";
import {
  canonical as engineCanonical,
  type LookBackReport,
} from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { reportForCalibration } from "../../src/core.ts";
import { createLabResolver } from "../../src/index.ts";
import { Jira } from "../../src/jira.ts";
import type { SiteSettings } from "../../src/records.ts";
import {
  LabService,
  sampleRecords,
  type FullEvidence,
  type StoredEvidence,
} from "../../src/service.ts";
import { Panel, type PanelData } from "../src/Panel.tsx";
import {
  ALREADY_ATTACHED,
  ATTACH_DENIED,
  ATTACH_FAILED,
  ATTACHMENTS_UNLISTED,
  attachRecord,
  MAX_RECORD_BYTES,
  canonical,
  completeEvidence,
  impactRecord,
  recordHash,
  RECORD_FORMAT,
  type CompleteEvidence,
} from "../src/impact-record.ts";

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
  ResizeObserver: { value: TestResizeObserver, configurable: true },
});
const { act, cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const HASH = "a".repeat(64);
const RECEIPT = "b".repeat(64);
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function panelData(evidence: StoredEvidence[] = []): PanelData {
  const records = sampleRecords(SAMPLES["mass-v2"]).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const lab = SAMPLES["mass-v2"].lab();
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
    "mg",
    structuredClone(tiny.holds),
    structuredClone(tiny.evidence),
  );

test("R12 impact canonical form matches the engine's byte for byte", () => {
  const report = panelData().report!;
  const value = { report, extra: { b: undefined, a: [1, "x", null] } };
  assert.equal(canonical(value), engineCanonical(value));
});

test("R12 impact record hash is SHA-256 of the canonical record, independent of storage order", async () => {
  const expected = `{"evidence":[{"computed":"Computed evidence","confirmers":["fictional-a","fictional-z"],"hash":"${HASH}","inputs":[{"evidence":"first","headline":"Remote A"},{"evidence":"second","headline":"Remote B"}]}],"format":"${RECORD_FORMAT}","holds":[{"approved":true,"held":true,"lotId":"L-1"},{"approved":false,"held":true,"lotId":"L-2"}],"report":{"assumptions":["Onset: step"],"hash":"${HASH}"},"unit":"mg"}`;
  const record = tinyRecord();
  assert.equal(canonical(record), expected);
  const hash = await recordHash(record);
  assert.equal(hash, sha256(expected));
  assert.equal(
    hash,
    "1a9b2952ffbb3e04fc2f43b1c0e2ccb1acbdf51856687829c958f12d9a4309de",
  );
  const shuffled = impactRecord(
    tiny.report as unknown as LookBackReport,
    "mg",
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
    () => {
      const record = tinyRecord();
      record.unit = "g";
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
    impactRecord(report, "mg", data.containment!.holds, [
      {
        hash: HASH,
        computed: stored[0].computed,
        inputs: stored[0].inputs,
        confirmers: stored[0].confirmers,
      },
    ]),
  );
  assert.ok(record.queryByText(report.hash) === null, "closed until shown");
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(expected)));
  assert(record.getByText(/Record evidence hash \(SHA-256\)/));
  assert(record.getByText(report.hash));
  assert(record.getAllByText(new RegExp(report.failure.instrumentId)).length);
  assert(record.getAllByText(/Step change \(step\)/).length >= 1);
  for (const lot of report.lots) assert(record.getAllByText(lot.lot).length);
  for (const group of report.customers)
    assert(record.getAllByText(group.customer).length);
  for (const assumption of report.assumptions)
    assert(record.getAllByText(assumption).length);
  if (report.held.length) {
    assert(record.getAllByText(/second-person approval recorded/).length);
  }
  assert(record.getByText("Atlassian account ID: fictional-confirmer", {
    selector: "details div.hash",
  }));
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
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(/could not be loaded/)));
  assert(record.getByText(/could not be loaded/).closest("article"));
  assert.ok(record.queryByText(/Record evidence hash/) === null);
  assert.equal(
    (record.getByRole("button", { name: "Download" }) as HTMLButtonElement)
      .disabled,
    true,
  );
});

test("R12 impact record loads complete evidence only on request", async () => {
  let loads = 0;
  const view = render(
    <Panel
      data={panelData([
        {
          hash: HASH,
          computed: "Comp",
          computedShortened: { characters: 12 },
          inputs: [],
          confirmers: [],
        },
      ])}
      openIssue={() => {}}
      loadEvidence={async () => {
        loads += 1;
        return { computed: "Computed all" };
      }}
    />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(loads, 0);
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(/Record evidence hash/)));
  assert.equal(loads, 1);
});

test("R12 impact record prints only after the evidence hash settles", async () => {
  let printed = 0;
  let finish!: (value: FullEvidence) => void;
  dom.window.print = () => {
    printed += 1;
  };
  const view = render(
    <Panel
      data={panelData([
        {
          hash: HASH,
          computed: "Comp",
          computedShortened: { characters: 12 },
          inputs: [],
          confirmers: [],
        },
      ])}
      openIssue={() => {}}
      loadEvidence={() => new Promise((resolve) => (finish = resolve))}
    />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  fireEvent.click(record.getByRole("button", { name: "Print" }));
  await waitFor(() => assert(record.getByText(/Computing the record/)));
  assert.equal(printed, 0);
  finish({ computed: "Computed all" });
  await waitFor(() => assert.equal(printed, 1));
  assert(record.getByText(/Record evidence hash/));
  assert(record.getByText("Computed all"));
});

test("R12 impact record states when no hold has been placed", async () => {
  const data = panelData();
  data.containment = {
    holds: data.containment!.holds.map((hold) => ({
      ...hold,
      held: false,
      approved: false,
    })),
  };
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() =>
    assert(record.getByText("Lots with a flagged measurement not shipped")),
  );
  assert(record.getAllByText(/No hold placed/).length);
  assert(
    record.queryByText(
      /second-person approval recorded|awaiting second-person approval/,
    ) === null,
  );
  assert(record.queryByText(/Not held/) === null);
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
  assert.equal(
    document
      .querySelector('meta[http-equiv="Content-Security-Policy"]')
      ?.getAttribute("content"),
    "default-src 'none'; style-src 'unsafe-inline'",
  );
  assert(document.body.textContent!.includes("not timestamped"));
  assert.doesNotMatch(
    ownText(document.body.textContent!, data.report!),
    BANNED,
  );
});

/** Downloads the record; `change` commits in the same render as the click. */
async function downloaded(
  view: ReturnType<typeof render>,
  change?: () => void,
) {
  const blobs: Blob[] = [];
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return "blob:fictional";
  };
  URL.revokeObjectURL = () => {};
  try {
    const button = within(
      view.getByRole("region", { name: "Impact assessment record" }),
    ).getByRole("button", { name: "Download" });
    act(() =>
      flushSync(() => {
        change?.();
        fireEvent.click(button);
      }),
    );
    await waitFor(() => assert.equal(blobs.length, 1));
  } finally {
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
  return new JSDOM(await blobs[0].text()).window.document;
}

/** Verifies a downloaded record from the file alone, as a recipient would. */
function verifyDocument(document: Document) {
  const text = document.querySelector("pre.canonical")!.textContent!;
  const shown = [...document.querySelectorAll("dt")].find(
    (term) => term.textContent === "Record evidence hash (SHA-256)",
  )!.nextElementSibling!.textContent;
  assert.match(
    document.body.textContent!,
    /SHA-256 of the UTF-8 text of the canonical JSON/,
  );
  assert.equal(sha256(text), shown);
  return JSON.parse(text) as {
    unit: string;
    report: LookBackReport;
    holds: { lotId: string; held: boolean; approved: boolean }[];
  };
}

test("R12 impact downloaded record carries its canonical JSON and verifies from the file alone", async () => {
  const data = panelData([
    {
      hash: HASH,
      computed: "Computed </pre><script>x</script> & more",
      inputs: [],
      confirmers: ["fictional-a"],
    },
  ]);
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const document = await downloaded(view);
  const parsed = verifyDocument(document);
  assert.equal(parsed.report.hash, data.report!.hash);
  assert.equal(document.querySelectorAll("script").length, 0);
  const unit = data.lab.instruments.find(
    (item) => item.id === data.report!.failure.instrumentId,
  )!.unit;
  assert.equal(parsed.unit, unit);
});

test("impact discloses the fictional technician in the visible and hashed downloaded record", async () => {
  const data = panelData();
  const hold = data.containment!.holds.find(({ approved }) => approved)!;
  hold.fictionalHolder = true;
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const document = await downloaded(view);
  const parsed = verifyDocument(document);
  assert.deepEqual(parsed.holds.find(({ lotId }) => lotId === hold.lotId), {
    lotId: hold.lotId,
    held: true,
    approved: true,
    fictionalHolder: true,
  });
  const visible = view.getByRole("region", { name: "Impact assessment record" });
  const containmentCell = 'td[data-label="Containment"]';
  for (const scope of [visible, document]) {
    const cell = [...scope.querySelectorAll(containmentCell)].find(
      (entry) => entry.closest("tr")?.querySelector("th")?.textContent === hold.lotId,
    );
    assert.match(cell?.textContent ?? "", /fictional sample technician.*sample approval recorded/i);
  }
  const ordinary = { ...hold, fictionalHolder: false };
  const { fictionalHolder, ...legacy } = ordinary;
  const withoutFixture = impactRecord(data.report!, parsed.unit, [ordinary], []);
  assert.equal(
    canonical(withoutFixture),
    canonical(impactRecord(data.report!, parsed.unit, [legacy], [])),
  );
  assert.notEqual(
    await recordHash(withoutFixture),
    await recordHash(impactRecord(data.report!, parsed.unit, [hold], [])),
  );
});

test("R12 impact record shows the unit it hashed, not a later live value", async () => {
  const data = panelData();
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(/Record evidence hash/)));
  const changed = structuredClone(data);
  const instrument = changed.lab.instruments.find(
    (item) => item.id === data.report!.failure.instrumentId,
  )!;
  const before = instrument.unit;
  instrument.unit = "fictional-unit";
  view.rerender(<Panel data={changed} openIssue={() => {}} />);
  await waitFor(() =>
    assert(record.getByText(/fictional-unit/, { selector: "dd" })),
  );
  const parsed = verifyDocument(await downloaded(view));
  assert.equal(parsed.unit, "fictional-unit");
  assert.notEqual(before, "fictional-unit");
});

test("R12 impact download right after a data change matches its own hash", async () => {
  const data = panelData();
  const view = render(<Panel data={data} openIssue={() => {}} />);
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  fireEvent.click(record.getByText("Show the record"));
  await waitFor(() => assert(record.getByText(/Record evidence hash/)));
  const changed = structuredClone(data);
  changed.containment!.holds = changed.containment!.holds.map((hold) => ({
    ...hold,
    approved: false,
  }));
  const parsed = verifyDocument(
    await downloaded(view, () =>
      view.rerender(<Panel data={changed} openIssue={() => {}} />),
    ),
  );
  assert(parsed.holds.length > 0);
  assert(
    parsed.holds.every((hold) => !hold.approved),
    "the file reflects the changed approval state",
  );
});

test("R12 impact sources allow only the local bridge import for Jira name lookup", async () => {
  const outbound = /https?:\/\/|fetch\(|XMLHttpRequest|import\(/;
  assert.doesNotMatch(await readFile("ui/src/impact-record.ts", "utf8"), outbound);
  const impact = await readFile("ui/src/Impact.tsx", "utf8");
  assert.doesNotMatch(impact.replace('import("@forge/bridge")', ""), outbound);
});

type Call = {
  path: string;
  init?: { method?: string; body?: FormData; headers?: Record<string, string> };
};
function jira(
  permissions: Record<string, boolean>,
  status = 200,
  existing: string[] = [],
  listed = true,
  upload?: unknown,
) {
  const calls: Call[] = [];
  const request = async (path: string, init?: Call["init"]) => {
    calls.push({ path, init });
    if (path.startsWith("/rest/api/3/mypermissions"))
      return new Response(
        JSON.stringify({
          permissions: Object.fromEntries(
            Object.entries(permissions).map(([key, havePermission]) => [
              key,
              { key, havePermission },
            ]),
          ),
        }),
        { status: 200 },
      );
    if (path.endsWith("?fields=attachment"))
      return new Response(
        JSON.stringify({
          fields: listed
            ? { attachment: existing.map((filename) => ({ filename })) }
            : {},
        }),
        { status: 200 },
      );
    const file = init?.body?.get("file") as File | undefined;
    return new Response(JSON.stringify(upload ?? [{ id: "10", filename: file?.name }]), { status });
  };
  return { calls, request };
}
const recordFile = () =>
  new File(["<!doctype html>"], "impact-record.html", {
    type: "text/html",
  });

test("R12 impact attach is refused without Create attachments and never posts", async () => {
  const { calls, request } = jira({
    BROWSE_PROJECTS: true,
    CREATE_ATTACHMENTS: false,
  });
  await assert.rejects(attachRecord(request, "10011", recordFile()), {
    message: ATTACH_DENIED,
  });
  assert.deepEqual(
    calls.map((call) => call.path),
    [
      "/rest/api/3/mypermissions?issueId=10011&permissions=BROWSE_PROJECTS,CREATE_ATTACHMENTS",
    ],
  );
});

test("R12 impact attach reports a 403 from Jira as a permission refusal", async () => {
  const { calls, request } = jira(
    { BROWSE_PROJECTS: true, CREATE_ATTACHMENTS: true },
    403,
  );
  await assert.rejects(attachRecord(request, "10011", recordFile()), {
    message: ATTACH_DENIED,
  });
  assert.equal(calls.length, 3);
});

test("R12 impact attach posts one file field to the panel's work item", async () => {
  const { calls, request } = jira({
    BROWSE_PROJECTS: true,
    CREATE_ATTACHMENTS: true,
  });
  await attachRecord(request, "10011", recordFile());
  assert.equal(calls[1].path, "/rest/api/3/issue/10011?fields=attachment");
  const post = calls[2];
  assert.equal(post.path, "/rest/api/3/issue/10011/attachments");
  assert.equal(post.init?.method, "POST");
  assert.equal(post.init?.headers?.["X-Atlassian-Token"], "no-check");
  const files = post.init!.body!.getAll("file");
  assert.equal(files.length, 1);
  assert.equal((files[0] as File).name, "impact-record.html");
  assert.deepEqual([...post.init!.body!.keys()], ["file"]);
});

test("R12 impact attach never posts a record already attached under the same name", async () => {
  const { calls, request } = jira(
    { BROWSE_PROJECTS: true, CREATE_ATTACHMENTS: true },
    200,
    ["other.html", "impact-record.html"],
  );
  await assert.rejects(attachRecord(request, "10011", recordFile()), {
    message: ALREADY_ATTACHED,
  });
  assert(calls.every((call) => call.init?.method !== "POST"));
});

test("R12 impact attach refuses when the item's attachments cannot be listed", async () => {
  const { calls, request } = jira(
    { BROWSE_PROJECTS: true, CREATE_ATTACHMENTS: true },
    200,
    [],
    false,
  );
  await assert.rejects(attachRecord(request, "10011", recordFile()), {
    message: ATTACHMENTS_UNLISTED,
  });
  assert(calls.every((call) => call.init?.method !== "POST"));
});

test("R12 impact attach refuses an oversized record before any request", async () => {
  const { calls, request } = jira({
    BROWSE_PROJECTS: true,
    CREATE_ATTACHMENTS: true,
  });
  const big = new File(
    ["x".repeat(MAX_RECORD_BYTES + 1)],
    "impact-record.html",
    { type: "text/html" },
  );
  await assert.rejects(attachRecord(request, "10011", big), /too large/);
  assert.equal(calls.length, 0);
});

test("R12 impact attach rejects an unusable work item id before any request", async () => {
  const { calls, request } = jira({});
  await assert.rejects(attachRecord(request, "10011/../1", recordFile()));
  assert.equal(calls.length, 0);
});

test("R12 impact attach refusal in the panel keeps print and download", async () => {
  let attached = 0;
  const view = render(
    <Panel
      data={panelData()}
      openIssue={() => {}}
      attachRecord={async (file) => {
        attached += 1;
        assert.equal(file.type, "text/html;charset=utf-8");
        throw new Error(ATTACH_DENIED);
      }}
    />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  const attach = record.getByRole("button", {
    name: "Attach to this work item",
  }) as HTMLButtonElement;
  await waitFor(() => assert.equal(attach.disabled, false));
  fireEvent.click(attach);
  await waitFor(() => assert(record.getByText(ATTACH_DENIED)));
  assert.equal(attached, 1);
  assert.equal(
    (record.getByRole("button", { name: "Download" }) as HTMLButtonElement)
      .disabled,
    false,
  );
  assert.equal(
    (record.getByRole("button", { name: "Print" }) as HTMLButtonElement)
      .disabled,
    false,
  );
});

test("R12 impact attach success is reported only after Jira accepts it", async () => {
  let finish!: () => void;
  const view = render(
    <Panel
      data={panelData()}
      openIssue={() => {}}
      attachRecord={() => new Promise<void>((resolve) => (finish = resolve))}
    />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  const attach = record.getByRole("button", {
    name: "Attach to this work item",
  }) as HTMLButtonElement;
  await waitFor(() => assert.equal(attach.disabled, false));
  fireEvent.click(attach);
  await waitFor(() => assert.equal(attach.disabled, true));
  assert.ok(record.queryByText(/Attached to this work item/) === null);
  finish();
  await waitFor(() => assert(record.getByText(/Attached to this work item/)));
  assert.equal(attach.disabled, true, "no second post of the same record");
});

test("RC-04 Impact confirms only an upload naming the submitted file", async (t) => {
  const sample = SAMPLES["mass-v3"];
  const settings: SiteSettings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "none",
    recordsMode: "forge-storage",
  };
  const records = sampleRecords(sample).map((record, index) => ({
    record,
    issueId: String(10000 + index),
    issueKey: `LAB-${index + 1}`,
    ready: true,
  }));
  const failure = records.find(({ record }) => record.data.id === sample.failureId)!;
  const db = {
    async getSettings() { return settings; },
    async listRecords() { return records; },
    async isResetting() { return false; },
    async lotCustomerConflicts() { return new Map(); },
    async listMeasurements() { return sample.lab().measurements; },
    async listChecks() { return sample.lab().checks ?? []; },
    async listEvidenceConfirmers() { return []; },
    async getRun() { return undefined; },
  };
  const user = new Jira(async (path, { method }) => {
    assert.equal(method, "GET");
    const item = records.find(({ issueId }) => path.startsWith(`/rest/api/3/issue/${issueId}?`));
    const body = item ? {
      id: item.issueId,
      key: item.issueKey,
      fields: { project: { id: settings.projectId }, status: { name: "Open" }, labels: [], issuelinks: [] },
    } : path.startsWith("/rest/api/3/mypermissions?") ? {
      permissions: { BROWSE_PROJECTS: { havePermission: true } },
    } : path === `/rest/api/3/issue/${failure.issueId}/properties` ? { keys: [] }
      : assert.fail(`Unexpected Jira read: ${path}`);
    return new Response(JSON.stringify(body));
  });
  const service = new LabService(db as unknown as ConstructorParameters<typeof LabService>[0], user, sample);
  const resolver = createLabResolver({
    db,
    readDb: db,
    service,
    readService: service,
    user,
    appContext: () => ({}),
    containment: { async snapshot() { return { holds: [], notices: [] }; } },
  } as unknown as Parameters<typeof createLabResolver>[0]);
  const panel = <T,>(payload?: { evidenceCursor: string }) => resolver({
    call: { functionKey: "panelSnapshot", payload },
    context: { cloudId: "impact-test", accountId: "reviewer", extension: { issue: { id: failure.issueId } } },
  }, { principal: { accountId: "reviewer" } }) as Promise<{ ok: boolean; value: T; error?: string }>;
  const snapshot = await panel<PanelData>();
  assert.equal(snapshot.ok, true, snapshot.error);
  assert.ok(snapshot.value.evidenceCursor);
  const cursor = snapshot.value.evidenceCursor;

  for (const [label, upload] of [
    ["empty response", []],
    ["another filename", [{ id: "11", filename: "other.html" }]],
    ["matching filename", undefined],
  ] as const) {
    await t.test(label, async () => {
      const { calls, request } = jira({ BROWSE_PROJECTS: true, CREATE_ATTACHMENTS: true }, 200, [], true, upload);
      let pageReads = 0;
      const view = render(<Panel
        data={snapshot.value}
        openIssue={() => {}}
        evidenceHistory={{
          controls: null,
          async loadAll() {
            pageReads++;
            const page = await panel<{ evidence: StoredEvidence[] }>({ evidenceCursor: cursor });
            assert.equal(page.ok, true, page.error);
            assert.deepEqual(page.value.evidence, []);
            return page.value.evidence;
          },
        }}
        attachRecord={(file) => attachRecord(request, failure.issueId, file)}
      />);
      const record = within(view.getByRole("region", { name: "Impact assessment record" }));
      fireEvent.click(record.getByRole("button", { name: "Attach to this work item" }));
      if (upload === undefined) {
        await record.findByText(/Attached to this work item as an HTML file\./);
      } else {
        await record.findByText(ATTACH_FAILED);
          assert.ok(!record.queryByText(/Attached to this work item/));
      }
      assert.equal(pageReads, 1);
      assert.deepEqual(calls.map(({ path, init }) => [path, init?.method]), [
        [`/rest/api/3/mypermissions?issueId=${failure.issueId}&permissions=BROWSE_PROJECTS,CREATE_ATTACHMENTS`, undefined],
        [`/rest/api/3/issue/${failure.issueId}?fields=attachment`, undefined],
        [`/rest/api/3/issue/${failure.issueId}/attachments`, "POST"],
      ]);
    });
  }
});

test("R12 impact attachment hashes the refusal receipt and both withdrawal identities without caller-only detail", async () => {
  const computed = "Caller-only computed evidence";
  const input = { headline: "Restricted Jira context", evidence: "Context https://fictional.invalid/browse/PRIVATE-28" };
  const confirmer = "fictional-restricted-confirmer";
  const data = panelData([{ hash: HASH, computed, inputs: [input], confirmers: [confirmer] }]);
  const pinnedOnset = "2026-07-14T09:00:00.123Z";
  const failure = data.lab.calibrations.find((row) => row.id === SAMPLE_FAILURE_ID)!;
  data.report = reportForCalibration(data.lab, failure, "step", { pinnedOnset });
  const protection = {
    coverageId: HASH,
    releaseStatus: "Done",
    transitionId: "51",
    transition: "Release lot",
    status: "Held",
    checkedAt: "2026-12-14T10:30:00.000Z",
  };
  data.protection = protection;
  const original = { calibrationIssueId: "10011", hash: HASH, revision: RECEIPT };
  const superseding = {
    calibrationIssueId: "10011", hash: data.report!.hash, revision: data.revision,
  };
  const draft = { issueId: "987654321098", issueKey: "RESTRICTED-513", customer: "Draft-only customer" };
  data.containment!.holds[0].withdrawals = [{ ...draft, original, superseding }];
  const files: File[] = [];
  const view = render(
    <Panel data={data} openIssue={() => {}} attachRecord={async (file) => { files.push(file); }} />,
  );
  const record = within(view.getByRole("region", { name: "Impact assessment record" }));
  fireEvent.click(record.getByRole("button", { name: "Attach to this work item" }));
  await waitFor(() => assert.equal(files.length, 1));
  assert(await record.findByText(new RegExp(draft.issueKey)));
  const file = await files[0].text();
  const callerOnly = [pinnedOnset, computed, input.headline, input.evidence, confirmer, ...Object.values(draft)];
  for (const field of callerOnly) assert(!file.includes(field), field);
  const document = new JSDOM(file).window.document;
  const parsed = verifyDocument(document);
  assert.equal(parsed.report.hash, superseding.hash);
  assert.deepEqual(parsed.report.counts, data.report.counts);
  assert(!("pinnedOnset" in parsed.report));
  assert.deepEqual(Reflect.get(parsed, "evidence"), []);
  assert.deepEqual(Reflect.get(parsed, "protection"), protection);
  assert.deepEqual(Reflect.get(parsed, "withdrawals"), [{ original, superseding }]);
  const sharedHash = sha256(document.querySelector("pre.canonical")!.textContent!);
  assert(files[0].name.endsWith(`-${sharedHash}.html`));
  const success = await record.findByText(/Attached to this work item/);
  assert.match(success.textContent!, /The shared file omits stored evidence, saved onset details and draft details/);
  assert.equal(success.querySelector(".hash")?.textContent, sharedHash);
  const localHashLabel = record.getByText("Record evidence hash (SHA-256)");
  assert.notEqual(localHashLabel.nextElementSibling!.textContent, sharedHash);
  const body = document.querySelector("article")!.textContent!;
  for (const { hash, revision } of [original, superseding]) {
    assert(body.includes(hash));
    assert(body.includes(revision));
  }
  const localDocument = await downloaded(view);
  assert.equal(verifyDocument(localDocument).report.pinnedOnset, pinnedOnset);
  for (const field of callerOnly)
    assert(localDocument.body.textContent!.includes(field), field);
});

test("R12 impact attachment omits caller-only evidence when there are no withdrawals", async () => {
  const confirmer = "fictional-restricted-confirmer";
  const data = panelData([{ hash: HASH, inputs: [], confirmers: [confirmer] }]);
  const files: File[] = [];
  const view = render(
    <Panel data={data} openIssue={() => {}} attachRecord={async (file) => { files.push(file); }} />,
  );
  const record = within(view.getByRole("region", { name: "Impact assessment record" }));
  fireEvent.click(record.getByRole("button", { name: "Attach to this work item" }));
  await waitFor(() => assert.equal(files.length, 1));
  const html = await files[0].text();
  assert(!html.includes(confirmer));
  assert.deepEqual(Reflect.get(verifyDocument(new JSDOM(html).window.document), "evidence"), []);
});

test("R12 impact shares no instrument check source while the local download retains it", async () => {
  const data = panelData();
  const source = "Restricted instrument check investigation note";
  Object.assign(data.lab.checks![0], { source });
  const failure = data.lab.calibrations.find((row) => row.id === SAMPLE_FAILURE_ID)!;
  data.report = reportForCalibration(data.lab, failure, "step");
  assert(canonical(data.report.controlCharts).includes(source));
  const files: File[] = [];
  const view = render(
    <Panel data={data} openIssue={() => {}} attachRecord={async (file) => { files.push(file); }} />,
  );
  fireEvent.click(within(view.getByRole("region", { name: "Impact assessment record" }))
    .getByRole("button", { name: "Attach to this work item" }));
  await waitFor(() => assert.equal(files.length, 1));
  const shared = await files[0].text();
  assert(!shared.includes(source));
  const sharedDocument = new JSDOM(shared).window.document;
  assert(!canonical(verifyDocument(sharedDocument)).includes(source));
  const localDocument = await downloaded(view);
  assert(canonical(verifyDocument(localDocument)).includes(source));
});

test("R12 impact attach is offered again once the record changes", async () => {
  const data = panelData();
  const attachRecord = async () => {};
  const view = render(
    <Panel data={data} openIssue={() => {}} attachRecord={attachRecord} />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  const attach = () =>
    record.getByRole("button", {
      name: "Attach to this work item",
    }) as HTMLButtonElement;
  fireEvent.click(attach());
  await waitFor(() => assert(record.getByText(/Attached to this work item/)));
  assert.equal(attach().disabled, true);
  const changed = structuredClone(data);
  changed.containment!.holds = changed.containment!.holds.map((hold) => ({
    ...hold,
    approved: false,
  }));
  view.rerender(
    <Panel data={changed} openIssue={() => {}} attachRecord={attachRecord} />,
  );
  await waitFor(() => assert.equal(attach().disabled, false));
  assert(record.queryByText(/Attached to this work item/) === null);
});

test("R12 impact attach call passes the offline permission check metadata", async () => {
  const snapshot = JSON.parse(
    await readFile("scripts/jira-openapi.json", "utf8"),
  );
  const manifest = await readFile("manifest.yml", "utf8");
  const declared = (scope: string) =>
    new RegExp(`^\\s+- ${scope}$`, "m").test(manifest);
  const current = (operation: {
    "x-atlassian-oauth2-scopes": { scopes: string[]; state: string }[];
  }) =>
    operation["x-atlassian-oauth2-scopes"]
      .filter((entry) => entry.state === "Current")
      .flatMap((entry) => entry.scopes);
  const post =
    snapshot.paths["/rest/api/3/issue/{issueIdOrKey}/attachments"].post;
  assert.equal(post.operationId, "addAttachment");
  assert.deepEqual(current(post), ["write:jira-work"]);
  assert(declared("write:jira-work"));
  const permissions = snapshot.paths["/rest/api/3/mypermissions"].get;
  assert.deepEqual(current(permissions), ["read:jira-work"]);
  assert(declared("read:jira-work"));
  assert(
    snapshot.provenance.additionalPaths.some(
      (entry: { path: string; sourceSha256: string }) =>
        entry.path === "/rest/api/3/issue/{issueIdOrKey}/attachments" &&
        /^[a-f0-9]{64}$/.test(entry.sourceSha256),
    ),
  );
  const source = await readFile("ui/src/impact-record.ts", "utf8");
  assert.match(
    source,
    /requestJira\(\s*`\/rest\/api\/3\/issue\/\$\{issueId\}\/attachments`,\s*\{\s*method: "POST"/,
  );
});


test("R12 impact attach hides raw rejection text behind the fixed record failure", async () => {
  const view = render(
    <Panel
      data={panelData()}
      openIssue={() => {}}
      attachRecord={async () => {
        throw new Error("RAW_ATTACH_SECRET password=hunter2 at /var/task/attach.js");
      }}
    />,
  );
  const record = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  const attach = record.getByRole("button", {
    name: "Attach to this work item",
  }) as HTMLButtonElement;
  await waitFor(() => assert.equal(attach.disabled, false));
  fireEvent.click(attach);
  await waitFor(() => assert(record.getByText(ATTACH_FAILED)));
  assert.doesNotMatch(
    view.container.textContent!,
    /RAW_ATTACH_SECRET|hunter2|var\/task|reading '/,
  );
  assert.equal(
    (record.getByRole("button", { name: "Download" }) as HTMLButtonElement).disabled,
    false,
  );
});

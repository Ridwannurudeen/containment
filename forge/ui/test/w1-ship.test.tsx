import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";
import {
  lookBack,
  NO_CUSTOMER as ENGINE_NO_CUSTOMER,
  type Lab,
  type LookBackReport,
  type MeasurementResult,
} from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import { ImpactRecord } from "../src/Impact.tsx";
import {
  impactRecord,
  lotShipments,
  NO_CUSTOMER,
  RECORD_FORMAT,
  recordHash,
} from "../src/impact-record.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://fictional.invalid",
});
Object.defineProperties(globalThis, {
  window: { value: dom.window, configurable: true },
  document: { value: dom.window.document, configurable: true },
  navigator: { value: dom.window.navigator, configurable: true },
  HTMLElement: { value: dom.window.HTMLElement, configurable: true },
});
const { cleanup, fireEvent, render, waitFor, within } =
  await import("@testing-library/react");
afterEach(cleanup);

const V3 = SAMPLES["mass-v3"];
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function v3Report(edit?: (lab: Lab) => void) {
  const lab = V3.lab();
  edit?.(lab);
  return { lab, report: lookBack(lab, V3.failure, "step") };
}

/** Renders the record for mass-v3 and returns the cells of one lot's row. */
async function lotRow(lot: string, edit?: (lab: Lab) => void) {
  const { lab, report } = v3Report(edit);
  const view = render(
    <ImpactRecord report={report} lab={lab} holds={[]} evidence={[]} />,
  );
  const region = within(
    view.getByRole("region", { name: "Impact assessment record" }),
  );
  fireEvent.click(region.getByText("Show the record"));
  const header = await waitFor(() =>
    region.getByRole("rowheader", { name: lot }),
  );
  const row = header.closest("tr")!;
  const headings = [...row.closest("table")!.querySelectorAll("thead th")].map(
    (cell) => cell.textContent,
  );
  const cells = [...row.children].map((cell) => cell.textContent);
  return Object.fromEntries(headings.map((name, i) => [name, cells[i]]));
}

test("W1 ship: the record's customer-not-recorded wording is the engine's", () => {
  assert.equal(NO_CUSTOMER, ENGINE_NO_CUSTOMER);
});

test("W1 ship: the corrected record has a new format, so its hash and file name differ from a pre-fix record", () => {
  assert.equal(RECORD_FORMAT, "asfound-impact-record/2");
});

test("W1 ship: lotShipments counts every result and lists shipped customers only", () => {
  const result = (shipped: boolean, customer?: string) =>
    ({ lot: "L-1", shipped, customer }) as MeasurementResult;
  const report = {
    results: [
      result(true, "Z"),
      result(true),
      result(true, "A"),
      result(false, "Q"),
    ],
  } as LookBackReport;
  assert.deepEqual(lotShipments(report).get("L-1"), {
    measurements: 4,
    shipped: 3,
    customers: ["A", NO_CUSTOMER, "Z"],
  });
});

test("W1 ship: shipment truth comes from every result, not the review list", () => {
  const { report } = v3Report();
  assert.equal(
    report.customers.some((group) => group.lots.includes("GP-26Q1")),
    false,
    "Q1 conforms, so it is on no review list",
  );
  assert.deepEqual(lotShipments(report).get("GP-26Q1"), {
    measurements: 3,
    shipped: 3,
    customers: ["Fictional Customer A"],
  });
  assert.deepEqual(lotShipments(report).get("GP-26Q4")?.shipped, 0);
  assert.deepEqual(lotShipments(report).get("GP-26Q4")?.customers, []);
});

test("W1 ship: a shipped lot that still conforms shows its customer", async () => {
  const row = await lotRow("GP-26Q1");
  assert.equal(row["Customer (shipped)"], "Fictional Customer A");
  assert.equal(row["Shipment"], "Shipped");
  assert.equal(row["Review"], "No flagged measurement");
});

test("W1 ship: a shipped lot with a flagged result shows its customer and customer review", async () => {
  const row = await lotRow("GP-26Q2");
  assert.equal(row["Customer (shipped)"], "Fictional Customer B");
  assert.equal(row["Shipment"], "Shipped");
  assert.equal(row["Review"], "Flagged measurement shipped: customer review");
});

test("W1 ship: an unshipped lot never reads as shipped to its intended customer", async () => {
  const row = await lotRow("GP-26Q4");
  assert.equal(row["Customer (shipped)"], "None");
  assert.equal(row["Shipment"], "Not recorded as shipped");
  assert.equal(row["Review"], "Flagged measurement not shipped");
});

test("W1 ship: a shipped lot without a customer says the customer is not recorded", async () => {
  const row = await lotRow("GP-26Q1", (lab) => {
    for (const m of lab.measurements)
      if (m.lot === "GP-26Q1") delete m.customer;
  });
  assert.equal(row["Customer (shipped)"], NO_CUSTOMER);
  assert.equal(row["Shipment"], "Shipped");
});

test("W1 ship: a partly shipped lot says how many measurements shipped", async () => {
  const { report } = v3Report();
  const first = report.results.find((r) => r.lot === "GP-26Q1")!;
  const row = await lotRow("GP-26Q1", (lab) => {
    lab.measurements.find((m) => m.id === first.measurementId)!.shipped = false;
  });
  assert.equal(row["Customer (shipped)"], "Fictional Customer A");
  assert.equal(row["Shipment"], "2 of 3 measurements shipped");
  assert.equal(row["Review"], "No flagged measurement");
});

test("W1 ship: the record hash covers each result's shipment and customer", async () => {
  const { report } = v3Report();
  const base = await recordHash(impactRecord(report, "mg", [], []));
  const moved = structuredClone(report);
  moved.results.find((r) => r.lot === "GP-26Q1")!.customer =
    "Fictional Customer B";
  assert.notEqual(await recordHash(impactRecord(moved, "mg", [], [])), base);
  const unshipped = structuredClone(report);
  unshipped.results.find((r) => r.lot === "GP-26Q1")!.shipped = false;
  assert.notEqual(
    await recordHash(impactRecord(unshipped, "mg", [], [])),
    base,
  );
});

test("W1 ship: downloaded and attached records carry the corrected shipment and verify", async () => {
  const { lab, report } = v3Report();
  const files: File[] = [];
  const original = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob: Blob) => {
    files.push(blob as File);
    return "blob:fictional";
  };
  URL.revokeObjectURL = () => {};
  try {
    const view = render(
      <ImpactRecord
        report={report}
        lab={lab}
        holds={[]}
        evidence={[]}
        attach={async (file) => {
          files.push(file);
        }}
      />,
    );
    const region = within(
      view.getByRole("region", { name: "Impact assessment record" }),
    );
    fireEvent.click(region.getByRole("button", { name: "Download" }));
    await waitFor(() => assert.equal(files.length, 1));
    fireEvent.click(
      region.getByRole("button", { name: "Attach to this work item" }),
    );
    await waitFor(() => assert.equal(files.length, 2));
  } finally {
    URL.createObjectURL = original;
    URL.revokeObjectURL = revoke;
  }
  for (const file of files) {
    const document = new JSDOM(await file.text()).window.document;
    const cells = (lot: string) =>
      [
        ...[...document.querySelectorAll("tbody tr")].find(
          (tr) => tr.querySelector("th")?.textContent === lot,
        )!.children,
      ].map((cell) => cell.textContent);
    assert.deepEqual(cells("GP-26Q1").slice(1, 3), [
      "Fictional Customer A",
      "Shipped",
    ]);
    assert.deepEqual(cells("GP-26Q4").slice(1, 3), [
      "None",
      "Not recorded as shipped",
    ]);
    const text = document.querySelector("pre.canonical")!.textContent!;
    const shown = [...document.querySelectorAll("dt")].find(
      (term) => term.textContent === "Record evidence hash (SHA-256)",
    )!.nextElementSibling!.textContent;
    assert.equal(sha256(text), shown);
    const parsed = JSON.parse(text) as { report: typeof report };
    assert(
      parsed.report.results.some(
        (r) =>
          r.lot === "GP-26Q1" &&
          r.shipped &&
          r.customer === "Fictional Customer A",
      ),
    );
  }
});

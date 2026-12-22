import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { flagged, type LookBackReport } from "../../shared/engine.ts";
import { DEFAULT_SAMPLE_ID, SAMPLES } from "../../shared/sample-lab.ts";
import { convert } from "../../shared/units.ts";
import { evaluateImportedCase, parseCase, type CaseDocument } from "../src/case-import.ts";
import { reportForCalibration } from "../src/core.ts";
import { CASE_MAX_BYTES } from "../src/records.ts";
import { sampleRecords } from "../src/service.ts";
import { RELEASE_ESCALATION } from "../ui/src/escalation.ts";

const ROOT = new URL("../../../../", import.meta.url);
const read = (relative: string) => readFileSync(new URL(relative, ROOT), "utf8");
const doc = read("docs/validation/industries.md");

const SAMPLE_IDS = ["mass-v3", "thermal"] as const;
const CASE_FILES = [
  "pressure.json",
  "pressure-reversal.json",
  "torque.json",
  "compound.json",
] as const;
type CaseFile = (typeof CASE_FILES)[number];

const MAIN_HEADER = [
  "Sample or case",
  "Quantity and unit dimension",
  "Failed instrument",
  "Regulated setting it illustrates (illustration only)",
  "Measurements in scope",
  "Results needing review",
  "Lots and shipped customers affected",
  "Gate",
  "Reproduce in the app",
];
const SAMPLE_GATE =
  "Release gate: native lot gate (`Containment release gate` on configured lot release transitions; second-person hold approval)";
const CASE_GATE =
  "Review closure: imported-case Jira review (no lot hold or release authority)";
const ACKNOWLEDGEMENT =
  "I acknowledge this saved evidence and its summary being shared in Jira for human review.";
const ILLUSTRATIONS: Record<string, string> = {
  "mass-v3": "Pharmaceutical gravimetric dosing balance",
  thermal: "Pharmaceutical moist-heat sterilisation hold phase",
  "pressure.json": "Aerospace and medical-device seal pressure testing",
  "pressure-reversal.json":
    "Aerospace and medical-device seal pressure testing (customer review)",
  "torque.json": "Automotive torque-tool verification",
  "compound.json": "Valve actuator pressure and torque verification",
};

interface Table {
  header: string[];
  rows: string[][];
}

function section(heading: string): string {
  const marker = `\n## ${heading}\n`;
  const start = doc.indexOf(marker);
  assert.notEqual(start, -1, `docs/validation/industries.md has no "## ${heading}"`);
  const rest = doc.slice(start + marker.length);
  const next = rest.indexOf("\n## ");
  return next === -1 ? rest : rest.slice(0, next);
}

function tableIn(block: string): Table {
  const lines = block.split("\n").filter((line) => line.startsWith("|"));
  assert.ok(lines.length >= 2, "a markdown table with a header and delimiter");
  const cells = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
  const header = cells(lines[0]);
  assert.match(lines[1], /^\|(?:\s*:?-+:?\s*\|)+\s*$/);
  const rows = lines.slice(2).map(cells);
  for (const row of rows) assert.equal(row.length, header.length);
  return { header, rows };
}

interface Dimension {
  name: string;
  relativeTo: string;
  units: string[];
}

function keysOf(block: string): string[] {
  const keys: string[] = [];
  for (const match of block.matchAll(/(?:"([^"]+)"|([^\s:,{}]+))\s*:/g))
    keys.push(match[1] ?? match[2]);
  return keys;
}

/** Reads the two unit tables directly from shared/units.ts. */
function parseUnitDimensions(source: string): Dimension[] {
  const massBlock = /const MASS[^=]*=\s*\{([\s\S]*?)\}/.exec(source);
  const massComment = /Mass units relative to (\S+?)\./.exec(source);
  assert.ok(massBlock && massComment, "MASS table and its relative unit");
  const dimensions: Dimension[] = [
    { name: "Mass", relativeTo: massComment[1], units: keysOf(massBlock[1]) },
  ];
  const linearBlock = /const LINEAR[^=]*=\s*\[([\s\S]*?)\n\];/.exec(source);
  assert.ok(linearBlock, "LINEAR table");
  const entry = /\/\/\s*([A-Za-z]+),\s*relative to ([^.\n]+)\.\s*\n\s*\{([\s\S]*?)\}/g;
  for (const match of linearBlock[1].matchAll(entry))
    dimensions.push({
      name: match[1],
      relativeTo: match[2],
      units: keysOf(match[3]),
    });
  return dimensions;
}

function flaggedLotEntries(report: LookBackReport) {
  const entries = new Map<
    string,
    { count: number; customer: string; shipped: boolean }
  >();
  for (const row of report.results.filter(flagged)) {
    const current = entries.get(row.lot) ?? {
      count: 0,
      customer: row.customer ?? "customer not recorded",
      shipped: row.shipped,
    };
    current.count += 1;
    entries.set(row.lot, current);
  }
  return [...entries.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([lot, entry]) => ({ lot, ...entry }));
}

function failurePart(
  instrumentId: string,
  kind: string,
  asFound: number,
  unit: string,
): string {
  return `\`${instrumentId}\` (${kind}; as-found ${asFound} ${unit})`;
}

function reviewText(count: number, report: LookBackReport): string {
  return `flagged ${count} (still conforms ${report.counts["still conforms"]}, now fails ${report.counts["now fails"]}, indeterminate ${report.counts.indeterminate})`;
}

function singleLotsText(report: LookBackReport): string {
  const lots =
    flaggedLotEntries(report)
      .map(
        ({ lot, count, customer, shipped }) =>
          `${lot} ${count} (${customer}, ${shipped ? "shipped" : "not shipped"})`,
      )
      .join(", ") || "none";
  const customers =
    report.customers.map(({ customer }) => customer).join(", ") || "none";
  return `Flagged lots: ${lots}; shipped customers: ${customers}; unshipped flagged lots: ${report.held.join(", ") || "none"}`;
}

function multiLotsText(
  document: CaseDocument,
  failures: readonly { chain: string; report: LookBackReport }[],
): string {
  const lotInfo = new Map(
    document.lots.map((lot) => [
      lot.id,
      { customer: lot.customer, shipped: lot.shipped },
    ]),
  );
  const countsByFailure = failures.map(({ chain, report }) => {
    const counts = new Map<string, number>();
    for (const row of report.results.filter(flagged))
      counts.set(row.lot, (counts.get(row.lot) ?? 0) + 1);
    return { chain, counts };
  });
  const affected = new Map<string, string[]>();
  for (const lot of [...lotInfo.keys()].sort()) {
    const parts = countsByFailure.flatMap(({ chain, counts }) => {
      const count = counts.get(lot) ?? 0;
      return count > 0 ? [`${count} ${chain}`] : [];
    });
    if (parts.length > 0) affected.set(lot, parts);
  }
  const affectedText =
    [...affected.entries()]
      .map(([lot, parts]) => {
        const info = lotInfo.get(lot)!;
        return `${lot} ${parts.join(" + ")} (${info.customer}, ${info.shipped ? "shipped" : "not shipped"})`;
      })
      .join(", ") || "none";
  const unaffected =
    [...lotInfo.keys()]
      .filter((lot) => !affected.has(lot))
      .sort()
      .join(", ") || "none";
  const customers =
    [...new Set(failures.flatMap(({ report }) => report.customers.map(({ customer }) => customer)))]
      .sort()
      .join(", ") || "none";
  const held =
    [...new Set(failures.flatMap(({ report }) => report.held))].sort().join(", ") ||
    "none";
  return `Flagged lots: ${affectedText}; unaffected lots: ${unaffected}; shipped customers: ${customers}; unshipped flagged lots: ${held}`;
}

function sampleRow(id: (typeof SAMPLE_IDS)[number]): string[] {
  const sample = SAMPLES[id];
  const lab = sample.lab();
  const record = sampleRecords(sample).find(
    (entry) => entry.kind === "calibration" && entry.data.id === sample.failureId,
  );
  assert.ok(record?.kind === "calibration");
  const report = reportForCalibration(lab, record.data, "step");
  const instrument = lab.instruments.find(
    ({ id: instrumentId }) => instrumentId === sample.failure.instrumentId,
  );
  assert.ok(instrument);
  const picker = `${sample.name}${id === DEFAULT_SAMPLE_ID ? " (recommended)" : ""}`;
  const dimension =
    instrument.unit === "°C"
      ? "Temperature (°C; affine, same-label links only)"
      : `Mass (${instrument.unit})`;
  return [
    `\`${id}\` sample`,
    dimension,
    failurePart(
      report.failure.instrumentId,
      instrument.kind,
      report.failure.asFound,
      instrument.unit,
    ),
    ILLUSTRATIONS[id],
    `${report.results.length} of ${lab.measurements.length}`,
    reviewText(report.results.filter(flagged).length, report),
    singleLotsText(report),
    SAMPLE_GATE,
    `Configure > Save settings > Sample: ${picker} > Create sample lab > Open failed calibration <KEY> > Look-back panel (Look-back: ${report.failure.instrumentId})`,
  ];
}

function caseRow(
  name: CaseFile,
  unitDimensions: readonly Dimension[],
): string[] {
  const relative = `forge/test/fixtures/cases/${name}`;
  const document = parseCase(read(relative));
  const evaluated = evaluateImportedCase(document, "step");
  const failures = evaluated.failedCalibrationIds.map((id) => {
    const calibration = document.calibrations.find((entry) => entry.id === id);
    assert.ok(calibration, id);
    const report = evaluated.reports.get(id);
    assert.ok(report, id);
    const dimension = unitDimensions.find(({ units }) =>
      units.includes(calibration.unit),
    );
    assert.ok(dimension, calibration.unit);
    return {
      id,
      calibration,
      report,
      unit: calibration.unit,
      chain: dimension.name.toLowerCase(),
    };
  });
  assert.ok(failures.length > 0);
  const single = failures.length === 1;
  const flaggedIds = new Set(
    failures.flatMap(({ report }) =>
      report.results.filter(flagged).map(({ measurementId }) => measurementId),
    ),
  );
  const inScopeIds = new Set(
    failures.flatMap(({ report }) =>
      report.results.map(({ measurementId }) => measurementId),
    ),
  );
  const unitLabels = [...new Set(failures.map(({ unit }) => unit))].map((unit) => {
    if (unit === "°C") return "Temperature (°C; affine, same-label links only)";
    const dimension = unitDimensions.find(({ units }) => units.includes(unit));
    assert.ok(dimension, unit);
    return `${dimension.name} (${unit})`;
  });
  const dimensionText =
    unitLabels.length === 1
      ? unitLabels[0]
      : `${unitLabels[0]} and ${unitLabels
          .slice(1)
          .map((label) => `${label[0].toLowerCase()}${label.slice(1)}`)
          .join(" and ")}`;
  const failedText = failures
    .map(({ report, unit }) => {
      const instrument = document.instruments.find(
        ({ id }) => id === report.failure.instrumentId,
      );
      assert.ok(instrument);
      return failurePart(
        report.failure.instrumentId,
        instrument.kind,
        report.failure.asFound,
        unit,
      );
    })
    .join(" and ");
  const inScope = single
    ? `${failures[0].report.results.length} of ${document.measurements.length}`
    : `${inScopeIds.size} distinct of ${document.measurements.length}: ${failures
        .map(({ report, chain }) => `${report.results.length} ${chain}`)
        .join(" + ")}`;
  const review = single
    ? reviewText(flaggedIds.size, failures[0].report)
    : `flagged ${flaggedIds.size} distinct: ${failures
        .map(
          ({ report, chain }) =>
            `${chain} ${report.results.filter(flagged).length} (still conforms ${report.counts["still conforms"]}, now fails ${report.counts["now fails"]}, indeterminate ${report.counts.indeterminate})`,
        )
        .join("; ")}`;
  const lots = single
    ? singleLotsText(failures[0].report)
    : multiLotsText(
        document,
        failures.map(({ chain, report }) => ({ chain, report })),
      );
  let reproduce: string;
  switch (name) {
    case "pressure.json":
      reproduce = `Lab > Import case > Load pressure example > Import ${document.title} > Create Jira review`;
      break;
    case "pressure-reversal.json":
      reproduce = `Lab > Import case > Load pressure reversal example > Preview 001 ↔ 003 exchange (read-only preview) > Import ${document.title} > Create Jira review`;
      break;
    case "torque.json":
      reproduce = `Lab > Import case > Load torque example > Import ${document.title} > Create Jira review`;
      break;
    case "compound.json":
      reproduce = `Lab > Import case > Case file (choose ${relative} from a repository checkout) > Preview case > Import ${document.title} > Case failed calibration: ${failures
        .map(({ id }) => id)
        .join(" or ")} > Create Jira review`;
      break;
  }
  return [
    `\`${relative}\``,
    dimensionText,
    failedText,
    ILLUSTRATIONS[name],
    inScope,
    review,
    lots,
    CASE_GATE,
    reproduce,
  ];
}

test("the generated industries document starts with its title and scope notes", () => {
  assert.match(doc, /^# One engine, several measurement domains\n/);
  assert.doesNotMatch(doc, /[\u2013\u2014]/);
  assert.ok(doc.includes("node scripts/industries-table.mjs --write"));
  assert.ok(doc.includes("node scripts/industries-table.mjs --check"));
  assert.ok(doc.includes(ACKNOWLEDGEMENT));
});

test("every main-table row matches an independent engine recomputation", () => {
  const unitDimensions = parseUnitDimensions(read("shared/units.ts"));
  const main = tableIn(section("Samples and case fixtures"));
  assert.deepEqual(main.header, MAIN_HEADER);
  const expected = [
    ...SAMPLE_IDS.map(sampleRow),
    ...CASE_FILES.map((name) => caseRow(name, unitDimensions)),
  ];
  assert.equal(main.rows.length, expected.length);
  assert.deepEqual(main.rows, expected);
});

test("the pressure-reversal exchange note recomputes from the engine", () => {
  const relative = "forge/test/fixtures/cases/pressure-reversal.json";
  const raw = JSON.parse(read(relative)) as {
    measurements: { id: string; value: number }[];
  };
  const first = raw.measurements[0];
  const third = raw.measurements[2];
  const swapped = structuredClone(raw);
  swapped.measurements[0].value = third.value;
  swapped.measurements[2].value = first.value;
  const before = evaluateImportedCase(parseCase(read(relative)), "step");
  const after = evaluateImportedCase(
    parseCase(JSON.stringify(swapped)),
    "step",
  );
  const beforeReport = before.reports.get(before.failedCalibrationIds[0]);
  const afterReport = after.reports.get(after.failedCalibrationIds[0]);
  assert.ok(beforeReport && afterReport);
  const beforeCustomers = beforeReport.customers
    .map(({ customer }) => customer)
    .join(", ");
  const afterCustomers = afterReport.customers
    .map(({ customer }) => customer)
    .join(", ");
  assert.notEqual(beforeCustomers, afterCustomers);
  const afterFlagged = afterReport.results.filter(flagged);
  assert.ok(
    afterFlagged.some(({ measurementId }) => measurementId === third.id),
  );
  assert.ok(
    !afterFlagged.some(({ measurementId }) => measurementId === first.id),
  );
  const sentence =
    `On the unsaved \`pressure-reversal.json\` example preview, before Import, **Preview 001 ↔ 003 exchange** swaps ${first.id} and ${third.id} without saving: ` +
    `the flagged count stays ${afterFlagged.length} (still conforms ${afterReport.counts["still conforms"]}, now fails ${afterReport.counts["now fails"]}, indeterminate ${afterReport.counts.indeterminate}), ` +
    `and the shipped customer requiring review moves from ${beforeCustomers} to ${afterCustomers}. ` +
    "**Import** saves the original readings.";
  assert.ok(doc.includes(sentence), "pressure-reversal exchange note drifted");
});

test("the supported unit dimension table matches shared/units.ts and convert", () => {
  const dimensions = parseUnitDimensions(read("shared/units.ts"));
  assert.deepEqual(
    dimensions.map(({ name }) => name),
    [
      "Mass",
      "Pressure",
      "Torque",
      "Length",
      "Force",
      "Voltage",
      "Current",
      "Resistance",
    ],
  );
  const table = tableIn(section("Supported unit dimensions"));
  assert.deepEqual(table.header, ["Dimension", "Units (source order)"]);
  assert.deepEqual(
    table.rows.map(([dimension]) => dimension),
    dimensions.map(({ name, relativeTo }) => `${name} (relative to ${relativeTo})`),
  );
  table.rows.forEach(([, list], index) => {
    const dimension = dimensions[index];
    assert.equal(list, dimension.units.join(", "));
    for (const unit of dimension.units) {
      assert.equal(convert(1, unit, unit), 1);
      const factor = convert(1, unit, dimension.units[0]);
      assert.ok(
        typeof factor === "number" && Number.isFinite(factor) && factor > 0,
        `${dimension.name} ${unit} converts to its base unit`,
      );
      const back = convert(factor, dimension.units[0], unit);
      assert.ok(
        typeof back === "number" && Math.abs(back - 1) < 1e-9,
        `${dimension.name} ${unit} round-trips`,
      );
    }
    for (const other of dimensions.slice(index + 1))
      assert.equal(
        convert(1, dimension.units[0], other.units[0]),
        undefined,
        `${dimension.name} does not convert to ${other.name}`,
      );
  });
  assert.equal(convert(1, "°C", "K"), undefined);
  const totalUnits = dimensions.reduce((sum, { units }) => sum + units.length, 0);
  assert.ok(
    doc.includes(
      `${dimensions.length} convertible dimensions and ${totalUnits} convertible unit labels`,
    ),
    "unit totals line drifted",
  );
  assert.match(section("Supported unit dimensions"), /affine temperature labels/);
});

test("the Scope by design section answers the three limits from the repository", () => {
  const scope = section("Scope by design");
  for (const heading of [
    "**No LIMS feed.**",
    "**Notices stop at drafts.**",
    "**No recall after release.**",
  ])
    assert.ok(scope.includes(heading), heading);
  assert.ok(scope.includes("Import case"));
  assert.ok(scope.includes("Amend case measurements"));
  assert.ok(scope.includes("5-column CSV"));
  const csvHeader = /export const CSV_HEADER = "([^"]+)";/.exec(
    read("forge/ui/src/csv.ts"),
  )?.[1];
  assert.ok(csvHeader && scope.includes(csvHeader), "CSV header");
  assert.ok(scope.includes("bench-bridge"));
  assert.match(scope, /fake port \(`bench-bridge\/serial\.test\.ts`\)/);
  assert.match(scope, /`COM1` to `COM255`/);
  assert.match(scope, /physical hardware/);
  assert.ok(scope.includes("asfound-notice-withdrawn"));
  assert.ok(scope.includes("No regulatory citation is claimed"));
  assert.ok(scope.includes(RELEASE_ESCALATION), "shared escalation wording");
  assert.ok(read("forge/src/actions.ts").includes(RELEASE_ESCALATION));
  assert.ok(scope.includes("sweepReleasedLots"));
  const sweepLimit = /export const RELEASE_SWEEP_LIMIT = (\d+);/.exec(read("forge/src/release-sweep.ts"))?.[1];
  assert.equal(sweepLimit, "5", "the sweep limit behind \"up to five lots\"");
  assert.ok(scope.includes("up to five lots in a release status per run"));
  assert.ok(scope.includes("it does not move a lot back"));
  assert.ok(scope.includes("reconcileReleases"));
  assert.ok(scope.includes(`${CASE_MAX_BYTES / 1024} KiB`));
  const maxFailures = /const MAX_FAILURES = (\d+);/.exec(read("forge/src/case-import.ts"))?.[1];
  assert.ok(maxFailures && scope.includes(`up to ${maxFailures} failed calibrations`));
  assert.match(
    read("forge/manifest.yml"),
    /key: asfound-calibration-reconcile\n\s+function: lab-reconcile\n\s+interval: fiveMinute/,
  );
  assert.ok(scope.includes(`${csvHeader.split(",").length}-column CSV`));
  assert.doesNotMatch(
    doc,
    /\b(?:FDA|ISO(?:\/IEC)?|IATF|21 CFR|ILAC|HIPAA|GDPR|GMP|CFR)\b/i,
    "The document must not cite a regulation",
  );
});

test("control labels in the reproduction column exist in the UI source", () => {
  const caseImport = read("forge/ui/src/CaseImport.tsx");
  for (const label of [
    "Import case",
    "Load pressure example",
    "Load pressure reversal example",
    "Load torque example",
    "Case file",
    "Case JSON",
    "Preview case",
    "Import {preview.title}",
    "Case failed calibration",
    "Amend case measurements",
    "Preview measurement amendment",
    "Create Jira review",
    "Preview 001 ↔ 003 exchange",
    ACKNOWLEDGEMENT,
  ])
    assert.ok(caseImport.includes(label), `CaseImport.tsx has ${label}`);
  const html = read("forge/static/index.html");
  for (const label of [
    ">Sample<",
    "Save settings",
    "Create sample lab",
    "Open investigation",
    "Open failed calibration",
  ])
    assert.ok(html.includes(label), `index.html has ${label}`);
  const admin = read("forge/static/admin.ts");
  for (const label of [
    "`${entry.name} (recommended)`",
    "Open failed calibration ${state.failure.key}",
  ])
    assert.ok(admin.includes(label), `admin.ts has ${label}`);
  const panel = read("forge/ui/src/Panel.tsx");
  assert.ok(panel.includes("Look-back: {report.failure.instrumentId}"));
  assert.ok(panel.includes("Withdraw draft"));
  const manifest = read("forge/manifest.yml");
  assert.match(manifest, /^\s+title: Lab$/m);
  assert.match(manifest, /^\s+title: Look-back$/m);
});

test("the document matches scripts/industries-table.mjs byte for byte", () => {
  const generator = fileURLToPath(
    new URL("../../../../scripts/industries-table.mjs", import.meta.url),
  );
  const output = execFileSync(process.execPath, [generator, "--check"], {
    encoding: "utf8",
  });
  assert.match(output, /^Verified docs\/validation\/industries\.md/);
});

#!/usr/bin/env node
// Generates docs/validation/industries.md from the shipped samples, the case
// fixtures and the engine. Usage:
//   node scripts/industries-table.mjs --write
//   node scripts/industries-table.mjs --check
import { readFileSync, writeFileSync } from "node:fs";
import { flagged } from "../shared/engine.ts";
import { DEFAULT_SAMPLE_ID, SAMPLES } from "../shared/sample-lab.ts";
import { reportForCalibration } from "../forge/src/core.ts";

const DOC_PATH = new URL("../docs/validation/industries.md", import.meta.url);
const POLICY = "step";
const SAMPLE_IDS = ["mass-v3", "thermal"];
const CASE_FILES = [
  "pressure.json",
  "pressure-reversal.json",
  "torque.json",
  "compound.json",
];
const ACKNOWLEDGEMENT =
  "I acknowledge this saved evidence and its summary being shared in Jira for human review.";
const SAMPLE_GATE =
  "Release gate: native lot gate (`Containment release gate` on configured lot release transitions; second-person hold approval)";
const CASE_GATE =
  "Review closure: imported-case Jira review (no lot hold or release authority)";
const ILLUSTRATIONS = {
  "mass-v3": "Pharmaceutical gravimetric dosing balance",
  thermal: "Pharmaceutical moist-heat sterilisation hold phase",
  "pressure.json": "Aerospace and medical-device seal pressure testing",
  "pressure-reversal.json":
    "Aerospace and medical-device seal pressure testing (customer review)",
  "torque.json": "Automotive torque-tool verification",
  "compound.json": "Valve actuator pressure and torque verification",
};

const readRepo = (relative) =>
  readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

function keysOf(block) {
  const keys = [];
  for (const match of block.matchAll(/(?:"([^"]+)"|([^\s:,{}]+))\s*:/g))
    keys.push(match[1] ?? match[2]);
  return keys;
}

/** Reads the two unit tables directly from shared/units.ts. */
function parseUnitDimensions(source) {
  const massBlock = /const MASS[^=]*=\s*\{([\s\S]*?)\}/.exec(source);
  const massComment = /Mass units relative to (\S+?)\./.exec(source);
  if (!massBlock || !massComment) throw new Error("MASS table not found");
  const dimensions = [
    { name: "Mass", relativeTo: massComment[1], units: keysOf(massBlock[1]) },
  ];
  const linearBlock = /const LINEAR[^=]*=\s*\[([\s\S]*?)\n\];/.exec(source);
  if (!linearBlock) throw new Error("LINEAR table not found");
  const entry = /\/\/\s*([A-Za-z]+),\s*relative to ([^.\n]+)\.\s*\n\s*\{([\s\S]*?)\}/g;
  for (const match of linearBlock[1].matchAll(entry))
    dimensions.push({
      name: match[1],
      relativeTo: match[2],
      units: keysOf(match[3]),
    });
  return dimensions;
}

function dimensionLabel(unit, dimensions) {
  if (unit === "°C") return "Temperature (°C; affine, same-label links only)";
  const dimension = dimensions.find(({ units }) => units.includes(unit));
  if (!dimension) throw new Error(`Unknown unit ${unit}`);
  return `${dimension.name} (${unit})`;
}

function dimensionText(units, dimensions) {
  const labels = [...new Set(units)].map((unit) => dimensionLabel(unit, dimensions));
  return labels.length === 1
    ? labels[0]
    : `${labels[0]} and ${labels
        .slice(1)
        .map((label) => `${label[0].toLowerCase()}${label.slice(1)}`)
        .join(" and ")}`;
}

function chainOf(unit, dimensions) {
  const dimension = dimensions.find(({ units }) => units.includes(unit));
  if (!dimension) throw new Error(`Unknown unit ${unit}`);
  return dimension.name.toLowerCase();
}

function flaggedLotEntries(report) {
  const entries = new Map();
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

function failurePart(instrumentId, kind, asFound, unit) {
  return `\`${instrumentId}\` (${kind}; as-found ${asFound} ${unit})`;
}

function reviewText(count, report) {
  return `flagged ${count} (still conforms ${report.counts["still conforms"]}, now fails ${report.counts["now fails"]}, indeterminate ${report.counts.indeterminate})`;
}

function singleLotsText(report) {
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

function multiLotsText(document, failures) {
  const lotInfo = new Map(
    document.lots.map((lot) => [
      lot.id,
      { customer: lot.customer, shipped: lot.shipped },
    ]),
  );
  const countsByFailure = failures.map(({ chain, report }) => {
    const counts = new Map();
    for (const row of report.results.filter(flagged))
      counts.set(row.lot, (counts.get(row.lot) ?? 0) + 1);
    return { chain, counts };
  });
  const affected = new Map();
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
        const info = lotInfo.get(lot);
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

function sampleRow(id, dimensions) {
  const sample = SAMPLES[id];
  const lab = sample.lab();
  const calibration = {
    id: sample.failureId,
    instrumentId: sample.failure.instrumentId,
    at: sample.failure.at,
    asFound: sample.failure.asFound,
    asFoundU: sample.failure.asFoundU,
    k: sample.failure.k,
    link: sample.failureLink,
    result: "fail",
    adjusted: false,
  };
  const report = reportForCalibration(lab, calibration, POLICY);
  const instrument = lab.instruments.find(
    ({ id: instrumentId }) => instrumentId === sample.failure.instrumentId,
  );
  if (!instrument) throw new Error(`Unknown instrument for ${id}`);
  const picker = `${sample.name}${id === DEFAULT_SAMPLE_ID ? " (recommended)" : ""}`;
  return [
    `\`${id}\` sample`,
    dimensionText([instrument.unit], dimensions),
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

/**
 * Mirrors evaluate() in forge/src/case-import.ts: map the case document to the
 * engine's Lab and run one look-back per failed calibration.
 */
function evaluateCase(document, policy = POLICY) {
  const calibrations = document.calibrations.map(({ unit: _unit, ...calibration }) => calibration);
  const lots = document.lots.map((lot) => ({
    ...lot,
    instrumentIds: lot.specifications.map(({ instrumentId }) => instrumentId),
    specifications: lot.specifications.map(({ unit: _unit, ...specification }) => specification),
  }));
  const byLot = new Map(lots.map((lot) => [lot.id, lot]));
  const lab = {
    instruments: document.instruments,
    calibrations,
    measurements: document.measurements.map(({ unit: _unit, ...row }) => {
      const lot = byLot.get(row.lot);
      if (!lot) throw new Error(`Unknown lot ${row.lot}`);
      const { instrumentId, ...specification } = lot.specifications.find(
        (spec) => spec.instrumentId === row.instrumentId,
      );
      return {
        ...row,
        instrumentId,
        ...specification,
        customer: lot.customer,
        shipped: lot.shipped,
      };
    }),
  };
  const unitById = new Map(
    document.calibrations.map(({ id, unit }) => [id, unit]),
  );
  return calibrations
    .filter((calibration) => calibration.result === "fail")
    .map((calibration) => ({
      calibration,
      unit: unitById.get(calibration.id),
      report: reportForCalibration(lab, calibration, policy, {}, {
        dateSource: "Imported case calibration",
      }),
    }));
}

function caseRow(name, dimensions) {
  const relative = `forge/test/fixtures/cases/${name}`;
  const document = JSON.parse(readRepo(relative));
  const failures = evaluateCase(document).map(({ calibration, report, unit }) => ({
    id: calibration.id,
    calibration,
    report,
    unit,
    chain: chainOf(unit, dimensions),
  }));
  if (failures.length === 0) throw new Error(`No failed calibration in ${name}`);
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
  const failedText = failures
    .map(({ report, unit }) => {
      const instrument = document.instruments.find(
        ({ id }) => id === report.failure.instrumentId,
      );
      if (!instrument) throw new Error(`Unknown instrument ${report.failure.instrumentId}`);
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
  let reproduce;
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
    default:
      throw new Error(`No reproduction steps for ${name}`);
  }
  return [
    `\`${relative}\``,
    dimensionText(failures.map(({ unit }) => unit), dimensions),
    failedText,
    ILLUSTRATIONS[name],
    inScope,
    review,
    lots,
    CASE_GATE,
    reproduce,
  ];
}

function pressureReversalSentence() {
  const relative = "forge/test/fixtures/cases/pressure-reversal.json";
  const raw = JSON.parse(readRepo(relative));
  const first = raw.measurements[0];
  const third = raw.measurements[2];
  const swapped = structuredClone(raw);
  swapped.measurements[0].value = third.value;
  swapped.measurements[2].value = first.value;
  const before = evaluateCase(raw)[0].report;
  const after = evaluateCase(swapped)[0].report;
  const afterFlagged = after.results.filter(flagged);
  const beforeCustomers = before.customers.map(({ customer }) => customer).join(", ");
  const afterCustomers = after.customers.map(({ customer }) => customer).join(", ");
  return (
    `On the unsaved \`pressure-reversal.json\` example preview, before Import, **Preview 001 ↔ 003 exchange** swaps ${first.id} and ${third.id} without saving: ` +
    `the flagged count stays ${afterFlagged.length} (still conforms ${after.counts["still conforms"]}, now fails ${after.counts["now fails"]}, indeterminate ${after.counts.indeterminate}), ` +
    `and the shipped customer requiring review moves from ${beforeCustomers} to ${afterCustomers}. ` +
    "**Import** saves the original readings."
  );
}

function line(cells) {
  return `| ${cells.join(" | ")} |`;
}

function mainTable(dimensions) {
  const header = [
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
  return [
    line(header),
    `| ${header.map(() => "---").join(" | ")} |`,
    ...SAMPLE_IDS.map((id) => line(sampleRow(id, dimensions))),
    ...CASE_FILES.map((name) => line(caseRow(name, dimensions))),
  ].join("\n");
}

function unitsTable(dimensions) {
  return [
    "| Dimension | Units (source order) |",
    "| --- | --- |",
    ...dimensions.map(
      ({ name, relativeTo, units }) =>
        `| ${name} (relative to ${relativeTo}) | ${units.join(", ")} |`,
    ),
  ].join("\n");
}

function expectedMarkdown() {
  const dimensions = parseUnitDimensions(readRepo("shared/units.ts"));
  const totalUnits = dimensions.reduce((sum, { units }) => sum + units.length, 0);
  return [
    "# One engine, several measurement domains",
    "",
    "Generated by `node scripts/industries-table.mjs --write` from the shipped samples, the case fixtures and the engine. Verify with `node scripts/industries-table.mjs --check`. Do not edit this file by hand.",
    "",
    "The same engine (`shared/engine.ts`) runs the Step change (`step`) policy on the fictional samples in `shared/sample-lab.ts` and the imported case fixtures in `forge/test/fixtures/cases/`. Every number in the table below is computed by the engine from those sources. Samples and cases are fictional. The regulated settings are illustrations only and say nothing about regulatory status, approval or real customers.",
    "",
    "## Samples and case fixtures",
    "",
    mainTable(dimensions),
    "",
    `In **Reproduce in the app**, \`>\` separates controls in order. For an imported case, tick \`${ACKNOWLEDGEMENT}\` before **Create Jira review**. Sample controls \`Save settings\`, \`Sample\`, \`Create sample lab\` and \`Open failed calibration <KEY>\` are on the Configure page; \`Look-back\` is the panel on the failed calibration; imported-case controls are on the Lab page (\`Import case\`, the example buttons, \`Case file\`, \`Case JSON\`, \`Preview case\`, \`Import <title>\`, \`Case failed calibration\`, \`Amend case measurements\`, \`Preview measurement amendment\`). \`mass-v2\` remains selectable in Configure for sites created with the earlier default and is not listed here.`,
    "",
    pressureReversalSentence(),
    "",
    "## Supported unit dimensions",
    "",
    `Generated from the unit tables in \`shared/units.ts\`. The source defines ${dimensions.length} convertible dimensions and ${totalUnits} convertible unit labels. [docs/case-format.md](../case-format.md) documents the same lists.`,
    "",
    unitsTable(dimensions),
    "",
    "Equal unit labels also compare across a reference link without conversion. Units of different dimensions, unknown units and affine temperature labels (`°C`, `K`, `°F`) are not converted; a temperature chain such as the thermal sample keeps one label (`°C`) on every link.",
    "",
    "## Scope by design",
    "",
    "These three limits are answered from what this repository contains.",
    "",
    "**No LIMS feed.** Containment does not connect directly to a laboratory information management system. A laboratory system's export can enter after it is reshaped to one of two documented text formats. On the Lab page, **Import case** reads a version 1 case JSON document (up to 256 KiB and up to 16 failed calibrations per case) containing instruments, calibrations, lots, measurements and dated evidence; it previews the recomputed look-backs and saves only when a person chooses **Import**. On a saved case, **Amend case measurements** reads a 5-column CSV with header `id,instrumentId,at,value,lot`, previews the recomputed outcomes and saves a new case revision. The schema, size limits and amendment rules are in [docs/case-format.md](../case-format.md). Separately, [bench-bridge](../../bench-bridge/USAGE.md) is an optional local tool for direct serial balance capture over a local serial port (`COM1` to `COM255` on Windows; `/dev/ttyUSB<n>`, `/dev/ttyACM<n>` or `/dev/ttyS<n>` on Linux), using MT-SICS stable replies or generic stable `ST,` lines; its serial tests drive the transport over a fake port (`bench-bridge/serial.test.ts`), and the usage note states it has not been exercised on physical hardware. Serial mode is opt-in and the bridge makes no network calls.",
    "",
    "**Notices stop at drafts.** Customer notice drafts are Jira work items that Containment creates for human review; the app never sends a notice to a customer. Because a draft is an ordinary Jira item, an authorized person can edit it, and those edits stay in Jira. When a draft no longer matches the evidence, **Withdraw draft** adds the `asfound-notice-withdrawn` label and keeps the draft, its text and its edits. Newly generated draft text names the lot and shows a fixed placeholder where the customer name is held in protected Forge SQL; drafts created by earlier versions may name the customer, and the app does not rewrite them. An authorized person decides whether to contact the customer and what to say; Containment prepares drafts only. Regulatory citation for retaining drafts on withdrawal or for human sign-off is owner to verify.",
    "",
    "**No recall after release.** The app cannot recall, reverse or undo a shipped lot, and nothing here claims that it can. What exists is post-release escalation. When a lot's observed Jira status is a configured release status and either flagged readings remain on stale or unapproved evidence, or the lot's Jira hold marker no longer matches its recorded hold, Containment shows the shared sentence: \"This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.\" That sentence is defined in `forge/ui/src/escalation.ts`, repeated verbatim in `forge/src/actions.ts` for the agent action, and surfaced in the lot panel, release blockers, decision summary and the `escalate-release-review` agent action (see also O1 in [docs/release/demo-script.md](../release/demo-script.md)). It asks people to check whether the lot shipped and reassess, rather than claiming a recall. The scheduled background path is a five-minute reconciler (`asfound-calibration-reconcile` in `forge/manifest.yml`, `reconcile` in `forge/src/index.ts`), which runs `containment.reconcileReleases` and `service.reconcile` for queued release-guard and lab work; \"Known limits\" in [README.md](../../README.md) states that it retries queued work only and that a lost event can leave no row to reconcile. A released-lot reconciler sweep is pending merge of lane sweep and is not in this checkout. Live capture of the post-release escalation on the judged build is an open live-proof item (O1 and L14 in [docs/release/demo-script.md](../release/demo-script.md)).",
    "",
  ].join("\n");
}

const mode = process.argv[2] ?? "--check";
if (mode === "--write") {
  const contents = expectedMarkdown();
  writeFileSync(DOC_PATH, contents, "utf8");
  console.log("Wrote docs/validation/industries.md");
} else if (mode === "--check") {
  const expected = expectedMarkdown();
  const actual = readFileSync(DOC_PATH, "utf8");
  if (actual !== expected) {
    console.error("docs/validation/industries.md differs from scripts/industries-table.mjs; run node scripts/industries-table.mjs --write");
    process.exit(1);
  }
  console.log("Verified docs/validation/industries.md");
} else {
  console.error("Usage: node scripts/industries-table.mjs [--check|--write]");
  process.exit(2);
}

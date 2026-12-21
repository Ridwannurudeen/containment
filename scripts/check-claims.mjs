#!/usr/bin/env node
// Offline value checker for the judge-facing release documents.
// It compares documented numbers with fixtures and code read at run time,
// checks UI labels and UI strings against exact literals in the UI source,
// verifies docs/release/key-claims.md against named tests and receipts, and
// compares guarded prose sections with an exact approved sentence allow-list.
// Prose outside the guarded sections is not checked for behaviour claims.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flagged, lookBack } from "../shared/engine.ts";
import { MASS_V3_CORRECTIONS, MASS_V3_JULY_ONSET, SAMPLES } from "../shared/sample-lab.ts";
import { exchangeCensus } from "../docs/validation/reference/calculate.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");

export const SOURCE_DOCS = [
  { label: "docs/release/devpost-draft.md", path: "docs/release/devpost-draft.md" },
  { label: "docs/release/judge-guide-final.md", path: "docs/release/judge-guide-final.md" },
  { label: "docs/release/judge-guide.md", path: "docs/release/judge-guide.md" },
  { label: "docs/release/bonus-writeups.md", path: "docs/release/bonus-writeups.md" },
  { label: "docs/release/readme-proposed-changes.md", path: "docs/release/readme-proposed-changes.md" },
  { label: "docs/release/judge-guide-final-owner-checklist.md", path: "docs/release/judge-guide-final-owner-checklist.md" },
  { label: "film-kit/copy.json", path: "../film-kit/copy.json", json: true, optional: true },
];

// Mirrors the record count built by forge/src/service.ts sampleRecords without
// importing product code that uses TypeScript parameter properties.
function derivedSampleRecordCount(sample) {
  const lab = sample.lab();
  const failureCalibrationAlreadyListed = lab.calibrations.some(({ id }) => id === sample.failureId);
  return lab.instruments.length + lab.calibrations.length +
    (failureCalibrationAlreadyListed ? 0 : 1) +
    new Set(lab.measurements.map(({ lot }) => lot)).size;
}

export const KEY_CLAIMS_PATH = "docs/release/key-claims.md";
export const LIVE_RECEIPTS_PATH = "docs/validation/live-receipts.md";
export const LEDGER_PATH = "docs/release/claims-evidence.md";

const SKIP_DIRECTORIES = new Set(["node_modules", "dist", ".git", "build", "lookback", "generated"]);
const BINARY_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|xlsx|mp4|mov|zip|woff2?|ttf)$/i;

const normalizeSpace = (value) => value.replace(/\s+/g, " ").trim();
const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function makeReader(options = {}) {
  const root = options.root ?? repositoryRoot;
  const overlays = options.overlays ?? new Map();
  const missing = options.missing ?? new Set();
  return {
    root,
    overlays,
    missing,
    exists(relative) {
      if (missing.has(relative)) return false;
      if (overlays.has(relative)) return true;
      return existsSync(path.resolve(root, relative));
    },
    read(relative) {
      if (missing.has(relative)) throw new Error(`Missing test overlay file: ${relative}`);
      if (overlays.has(relative)) return overlays.get(relative);
      return readFileSync(path.resolve(root, relative), "utf8");
    },
    readOrNull(relative) {
      return this.exists(relative) ? this.read(relative) : null;
    },
  };
}

function collectFiles(reader, roots, { extensions = /\.(?:ts|tsx|html|css|yml|json|mjs|md)$/i } = {}) {
  const files = [];
  const visit = (relative) => {
    if (relative === "forge/static/build" || relative === "forge/static/lookback" ||
        relative === "forge/src/generated" || relative === "forge/ui/src/generated") return;
    const full = path.join(reader.root, relative);
    const onDisk = existsSync(full);
    const overlayPrefix = `${relative}/`;
    const hasOverlayChildren = [...reader.overlays.keys()].some((key) => key === relative || key.startsWith(overlayPrefix));
    if (!onDisk && !hasOverlayChildren) return;
    const isDirectory = onDisk && statSync(full).isDirectory();
    if (isDirectory) {
      for (const entry of readdirSync(full, { withFileTypes: true })) {
        if (SKIP_DIRECTORIES.has(entry.name) || reader.missing.has(path.posix.join(relative, entry.name))) continue;
        visit(path.posix.join(relative, entry.name));
      }
    } else if (onDisk || reader.overlays.has(relative)) {
      if (!BINARY_EXTENSIONS.test(relative) && extensions.test(relative)) files.push(relative);
    }
  };
  for (const root of roots) {
    const full = path.join(reader.root, root);
    if (existsSync(full) && statSync(full).isFile()) {
      if (!reader.missing.has(root)) files.push(root);
    } else {
      visit(root);
    }
  }
  return [...new Set(files)].sort();
}

function makeSourceIndex(reader, roots) {
  const unique = collectFiles(reader, roots);
  const entries = unique.map((file) => {
    const raw = reader.read(file);
    return {
      file,
      raw,
      normalized: normalizeSpace(raw),
      lines: raw.split(/\r?\n/).map((text) => normalizeSpace(text)),
    };
  });
  return {
    files: unique,
    entries,
    text: entries.map((entry) => entry.normalized).join("\n"),
    findLiteral(needle) {
      const target = normalizeSpace(needle);
      if (!target) return null;
      for (const entry of entries) {
        if (entry.normalized.includes(target)) return entry.file;
      }
      return null;
    },
  };
}

export function deriveFixtureFacts(reader = makeReader()) {
  const sample = SAMPLES["mass-v3"];
  const lab = sample.lab();
  const failure = sample.failure;
  const calibration = {
    id: sample.failureId,
    instrumentId: failure.instrumentId,
    at: failure.at,
    asFound: failure.asFound,
    asFoundU: failure.asFoundU,
    k: failure.k,
    link: sample.failureLink,
    result: "fail",
    adjusted: false,
  };
  const runReport = (input, options = {}) => {
    const result = lookBack(
      input,
      {
        instrumentId: failure.instrumentId,
        at: failure.at,
        asFound: failure.asFound,
        asFoundU: failure.asFoundU,
        k: failure.k,
        dateSource: "fictional calibration certificate",
      },
      "step",
      calibration,
      options,
    );
    const review = result.results.filter(flagged);
    return { result, review };
  };
  const shape = ({ result, review }) => ({
    measurements: result.results.length + (result.results.length > 0 ? (sample.lab().measurements.length - result.results.length) : 0),
    inScope: result.results.length,
    counts: result.counts,
    requireReview: review.length,
    lots: Object.fromEntries(result.lots.map((lot) => [
      lot.lot,
      review.filter((row) => row.lot === lot.lot).length,
    ])),
    customers: result.customers.map((entry) => entry.customer),
    rows: result.results,
    reviewRows: review,
  });
  const baselineRun = runReport(lab);
  const baseline = shape(baselineRun);
  baseline.measurements = lab.measurements.length;
  const correctedLab = structuredClone(lab);
  for (const [id, value] of MASS_V3_CORRECTIONS) {
    const row = correctedLab.measurements.find((entry) => entry.id === id);
    if (row) row.value = value;
  }
  const correctedRun = runReport(correctedLab);
  const corrected = shape(correctedRun);
  corrected.measurements = correctedLab.measurements.length;
  const julyRun = runReport(lab, { pinnedOnset: MASS_V3_JULY_ONSET });
  const julyPreview = shape(julyRun);
  julyPreview.measurements = lab.measurements.length;

  const thermalLab = SAMPLES.thermal.lab();
  const thermalFailure = SAMPLES.thermal.failure;
  const thermalCalibration = {
    id: SAMPLES.thermal.failureId,
    instrumentId: thermalFailure.instrumentId,
    at: thermalFailure.at,
    asFound: thermalFailure.asFound,
    asFoundU: thermalFailure.asFoundU,
    k: thermalFailure.k,
    link: SAMPLES.thermal.failureLink,
    result: "fail",
    adjusted: false,
  };
  const thermalLookBack = (options = {}) => lookBack(
    thermalLab,
    {
      instrumentId: thermalFailure.instrumentId,
      at: thermalFailure.at,
      asFound: thermalFailure.asFound,
      asFoundU: thermalFailure.asFoundU,
      k: thermalFailure.k,
      dateSource: "fictional in-house comparison at 121 °C",
    },
    "step",
    thermalCalibration,
    options,
  );
  const thermalReport = thermalLookBack();
  const thermalReview = thermalReport.results.filter(flagged);
  const thermalPinned = thermalLookBack({ pinnedOnset: "2026-09-02T09:00:00.000Z" });
  const thermalFlaggedByLot = {};
  for (const row of thermalReview) thermalFlaggedByLot[row.lot] = (thermalFlaggedByLot[row.lot] ?? 0) + 1;

  const census = JSON.parse(reader.read("forge/ui/src/swap-census.json")).pairs;
  const categories = {};
  for (const pair of census) categories[pair.category] = (categories[pair.category] ?? 0) + 1;
  const designatedIds = MASS_V3_CORRECTIONS.map(([id]) => id).sort();
  const designatedSolo = census.filter((pair) => {
    const ids = [pair.left, pair.right].sort();
    return ids.length === designatedIds.length && ids.every((id, index) => id === designatedIds[index]);
  }).length;
  const balanceByLot = {};
  for (const row of lab.measurements) {
    if (row.instrumentId !== "BAL-01" || !["GP-26Q2", "GP-26Q3", "GP-26Q4"].includes(row.lot)) continue;
    balanceByLot[row.lot] = (balanceByLot[row.lot] ?? 0) + 1;
  }

  const scopeOf = (report) => {
    const rows = report.rows;
    const reviewRows = report.reviewRows;
    const unique = (list) => [...new Set(list)];
    return {
      blanket: {
        measurements: rows.length,
        lots: unique(rows.map((row) => row.lot)).length,
        shippedCustomers: unique(rows.filter((row) => row.shipped).map((row) => row.customer)).length,
      },
      evidenceDirected: {
        measurements: reviewRows.length,
        lots: unique(reviewRows.map((row) => row.lot)).length,
        shippedCustomers: unique(reviewRows.filter((row) => row.shipped).map((row) => row.customer)).length,
      },
    };
  };

  return {
    sample: {
      measurements: baseline.measurements,
      inScope: baseline.inScope,
      stillConform: baseline.counts["still conforms"],
      nowFail: baseline.counts["now fails"],
      indeterminate: baseline.counts.indeterminate,
      requireReview: baseline.requireReview,
      lotReview: baseline.lots,
      customers: baseline.customers,
      asFound: failure.asFound,
      shippedCustomerCount: new Set(baseline.rows.filter((row) => row.shipped).map((row) => row.customer)).size,
      reviewScope: scopeOf(baseline),
      instruments: lab.instruments.length,
      calibrations: lab.calibrations.length,
    },
    corrected: {
      measurements: corrected.measurements,
      inScope: corrected.inScope,
      stillConform: corrected.counts["still conforms"],
      nowFail: corrected.counts["now fails"],
      indeterminate: corrected.counts.indeterminate,
      requireReview: corrected.requireReview,
      lotReview: corrected.lots,
      customers: corrected.customers,
      reviewScope: scopeOf(corrected),
    },
    julyPreview: {
      stillConform: julyPreview.counts["still conforms"],
      nowFail: julyPreview.counts["now fails"],
      indeterminate: julyPreview.counts.indeterminate,
      requireReview: julyPreview.requireReview,
      customers: julyPreview.customers,
      lotReview: julyPreview.lots,
    },
    thermal: {
      records: derivedSampleRecordCount(SAMPLES.thermal),
      instruments: thermalLab.instruments.length,
      calibrations: thermalLab.calibrations.length + 1,
      lots: new Set(thermalLab.measurements.map((row) => row.lot)).size,
      iceChecks: thermalLab.checks.length,
      events: SAMPLES.thermal.events.length,
      measurements: thermalLab.measurements.length,
      inScope: thermalReport.results.length,
      stillConform: thermalReport.counts["still conforms"],
      nowFail: thermalReport.counts["now fails"],
      indeterminate: thermalReport.counts.indeterminate,
      requireReview: thermalReview.length,
      flagged: thermalReview.map((row) => row.measurementId),
      flaggedByLot: thermalFlaggedByLot,
      asFound: thermalFailure.asFound,
      customers: thermalReport.customers.map((entry) => entry.customer),
      pinnedReview: thermalPinned.results.filter(flagged).length,
      pinnedStillConform: thermalPinned.counts["still conforms"],
      pinnedNowFail: thermalPinned.counts["now fails"],
      pinnedIndeterminate: thermalPinned.counts.indeterminate,
    },
    census: {
      exchanges: census.length,
      flaggedChanged: census.filter((pair) => pair.reviewChanged).length,
      customersChanged: census.filter((pair) => pair.customersChanged).length,
      categories,
      differentFlaggedIdsSameCustomers: categories["Different flagged IDs, same customers"],
      differentShippedCustomers: categories["Different shipped customers"],
      sum: categories["Different flagged IDs, same customers"] + categories["Different shipped customers"],
      designatedSolo,
      balanceReadings: new Set(census.flatMap((pair) => [pair.left, pair.right])).size,
      balanceByLot,
    },
  };
}

function parseOne(text, pattern, name) {
  const match = text.match(pattern);
  if (!match) throw new Error(`Could not derive ${name} from source`);
  return match;
}

export function deriveRuntimeFacts(reader = makeReader(), facts = deriveFixtureFacts(reader)) {
  const read = (relative) => reader.read(relative);
  const recoverySource = read("forge/test/recovery-fuzz.test.ts");
  const sequenceCount = Number(parseOne(recoverySource, /const SEQUENCE_COUNT = (\d+);/, "SEQUENCE_COUNT")[1]);
  const directedVariants = Number(parseOne(recoverySource, /const DIRECTED_VARIANTS = (\d+);/, "DIRECTED_VARIANTS")[1]);

  const errorSource = read("forge/test/error-surface.test.ts");
  const countsBlock = parseOne(errorSource, /assert\.deepEqual\(w\.counts\(\), \{([\s\S]*?)\}\);/, "panelSnapshot counts")[1];
  const countOf = (key) => Number(parseOne(countsBlock, new RegExp(`${key}: (\\d+),`), key)[1]);
  const errorSurface = {
    sql: countOf("sql"),
    ddl: countOf("ddl"),
    jira: countOf("jira"),
    appJira: countOf("appJira"),
    userJira: countOf("userJira"),
    mapped: Number(parseOne(errorSource, /assert\.equal\(mappedIds\.size, (\d+)\);/, "mappedIds.size")[1]),
    issueReads: Number(parseOne(errorSource, /assert\.equal\(issueReads\.length, (\d+)\);/, "issueReads.length")[1]),
    firstWaveStarted: Number(parseOne(errorSource, /assert\.equal\(started\.length, (\d+), "the first pooled wave/, "first wave started")[1]),
    secondWaveStarted: Number(parseOne(errorSource, /assert\.equal\(started\.length, (\d+), "the second pooled wave/, "second wave started")[1]),
    firstWaveSize: Number(parseOne(errorSource, /assert\.equal\(new Set\(firstWave\)\.size, (\d+)\);/, "first wave size")[1]),
    secondWaveSize: Number(parseOne(errorSource, /assert\.equal\(new Set\(secondWave\)\.size, (\d+)\);/, "second wave size")[1]),
  };

  const rovoSource = read("forge/test/rovo-eval.test.ts");
  const start = rovoSource.indexOf("const QUESTIONS: JudgeQuestion[] = [");
  const end = rovoSource.indexOf("\n];\n", start);
  if (start < 0 || end < 0) throw new Error("Could not derive Rovo question count");
  const rovoQuestions = rovoSource.slice(start, end).match(/\bid: "Q\d{2}"/g)?.length ?? 0;

  const appSource = read("forge/ui/src/App.tsx");
  const retryDelaysMs = parseOne(appSource, /const PANEL_RETRY_DELAYS = \[([^\]]+)\] as const;/, "PANEL_RETRY_DELAYS")[1]
    .split(",").map((entry) => Number(entry.trim()));
  const retryLimit = Number(parseOne(appSource, /retryAttempt\.current < (\d+)/, "retryAttempt limit")[1]);
  const slowBlock = parseOne(appSource, /slowTimer\.current = setTimeout\([\s\S]*?\),/, "slow timer")[0];
  const slowMs = Number(parseOne(slowBlock, /\n\s*(\d+),\n/, "slow timer delay")[1]);
  const slowMessage = parseOne(slowBlock, /"(Still loading\.[^"]+)"/, "slow load sentence")[1];
  const slowUpTo = Number(parseOne(slowMessage, /up to (\d+) seconds/, "slow load seconds")[1]);
  const retries = {
    slowMs,
    slowSeconds: slowMs / 1000,
    slowUpTo,
    errorAttempts: retryLimit + 1,
    errorDelays: retryDelaysMs.slice(0, retryLimit).map((ms) => ms / 1000),
    busyAttempts: retryDelaysMs.length + 1,
    busyDelays: retryDelaysMs.map((ms) => ms / 1000),
  };

  const adminSource = read("forge/static/admin.ts");
  const adminWaits = {
    cooldownWaits: Number(parseOne(adminSource, /if \(\+\+cooldownWaits > (\d+)\)/, "cooldown waits")[1]),
    unchangedTries: Number(parseOne(adminSource, /if \(unchanged === (\d+)\)/, "unchanged tries")[1]),
    graphTimeoutSeconds: Number(parseOne(adminSource, /did not answer within (\d+) seconds/, "graph timeout")[1]),
  };

  const graphSource = read("forge/ui/src/graph.ts");
  const graphCap = Number(parseOne(graphSource, /export const GRAPH_ITEMS = (\d+);/, "GRAPH_ITEMS")[1]);

  const workflowSource = read("forge/src/workflow.ts");
  const statusListCap = Number(parseOne(workflowSource, /ordered\.slice\(0, (\d+)\)/, "status list cap")[1]);

  const indexHtml = read("forge/static/index.html");
  const statusLinesCap = Number(parseOne(indexHtml, /One status per line, up to (\d+)\./, "status lines cap")[1]);

  const manifest = read("forge/manifest.yml");
  const reconcileInterval = parseOne(manifest, /key: asfound-calibration-reconcile[\s\S]*?interval: (\w+)/, "reconcile interval")[1];
  const reconcilerMinutes = reconcileInterval === "hour"
    ? 60
    : Number(WORD_VALUES.get(reconcileInterval.replace(/Minute$/i, "").toLowerCase()));
  const actionCount = (manifest.match(/actionVerb: GET/g) ?? []).length;
  const mcpBlock = parseOne(manifest, /rovo:mcp:[\s\S]*?tools:\n((?:\s+- \w+\n)+)/, "MCP tools")[1];
  const toolCount = (mcpBlock.match(/- \w+/g) ?? []).length;

  const serviceTest = read("forge/test/service.test.ts");
  const graphClueCount = Number(parseOne(serviceTest, /assert\.equal\(graphOnly\.length, (\d+)\);/, "graphOnly.length")[1]);
  const serviceSource = read("forge/src/service.ts");
  const singularCount = Number(parseOne(serviceSource, /ambiguous\.length === (\d+) \? "work item" : "work items"/, "service.ts singular count")[1]);

  const exportLines = read("docs/validation/original-export.csv").split(/\r?\n/).filter((line) => line.length > 0);
  const correctedLines = read("docs/validation/corrected-export.csv").split(/\r?\n/).filter((line) => line.length > 0);
  const byId = (lines) => {
    const result = {};
    lines.forEach((line, index) => {
      const [id] = line.split(",");
      result[id] = { line: index + 1, value: Number(line.split(",")[3]) };
    });
    return result;
  };
  const originalById = byId(exportLines);
  const correctedById = byId(correctedLines);
  const exportFacts = {
    dataRows: exportLines.length - 1,
    rows: exportLines.length - 1,
    extractionDataRows: MASS_V3_CORRECTIONS.length,
    extractionLineCount: MASS_V3_CORRECTIONS.length + 1,
    line03: originalById["GP-BAL01-03"]?.line,
    line17: originalById["GP-BAL01-17"]?.line,
    line20: originalById["GP-BAL01-20"]?.line,
    original03: originalById["GP-BAL01-03"]?.value,
    original17: originalById["GP-BAL01-17"]?.value,
    original20: originalById["GP-BAL01-20"]?.value,
    corrected03: correctedById["GP-BAL01-03"]?.value,
    corrected17: correctedById["GP-BAL01-17"]?.value,
    corrected20: correctedById["GP-BAL01-20"]?.value,
  };

  const caseFormatSource = read("forge/test/case-format.test.ts");
  const pressure = {
    nowFail: Number(parseOne(caseFormatSource, /assert\.equal\(preview\.lookBacks\[0\]\.counts\["now fails"\], (\d+)\)/, "pressure now fails")[1]),
    stillConform: Number(parseOne(caseFormatSource, /assert\.equal\(preview\.lookBacks\[0\]\.counts\["still conforms"\], (\d+)\)/, "pressure still conforms")[1]),
  };
  const comparisonDoc = read("docs/validation/comparison.md");
  const comparison = {
    rowScenarioDifferences: facts.sample.inScope * 3,
    recordedDifferences: Number(parseOne(comparisonDoc, /(\d+) row-scenario differences in all/, "comparison diff count")[1]),
    maxDifference: Number(parseOne(comparisonDoc, /largest absolute difference is \*\*([0-9.]+) mg\*\*/, "comparison max")[1]),
  };

  const receipts = parseReceipts(read(LIVE_RECEIPTS_PATH));
  const guidedSteps = (indexHtml.match(/class="rail-state"/g) ?? []).length;
  const checklistSource = read("docs/release/checklist.md");
  const checklistAudit = Number(parseOne(checklistSource, /## Final (\d+)-point release audit/, "checklist audit points")[1]);
  const manifestTruth = read("docs/release/manifest-truth.md");
  const manifestCliVersion = parseOne(manifestTruth, /installed Forge CLI (\d+\.\d+\.\d+)/, "manifest CLI version")[1];
  const manifestSchemaVersion = parseOne(manifestTruth, /uses schema (\d+\.\d+\.\d+)/, "manifest schema version")[1];

  const referencePairs = exchangeCensus();
  const referenceAcceptedPairs = referencePairs.filter((pair) =>
    pair.customersChanged &&
    pair.removedCustomers.includes("Fictional Customer B") &&
    pair.addedCustomers.length === 0).length;
  const referenceDesignatedSolo = referencePairs.filter((pair) =>
    [pair.left, pair.right].sort().join("|") === MASS_V3_CORRECTIONS.map(([id]) => id).sort().join("|")).length;
  const lifecycleExchanges = facts.census.exchanges;
  const lifecycleAccepted = referenceAcceptedPairs;
  const lifecycleRefused = lifecycleExchanges - referenceAcceptedPairs;
  const lifecycle = {
    exchanges: lifecycleExchanges,
    runs: lifecycleExchanges * 2,
    stale: lifecycleExchanges,
    accepted: lifecycleAccepted,
    refused: lifecycleRefused,
    acceptedRuns: lifecycleAccepted * 2,
    refusedRuns: lifecycleRefused * 2,
    holders: lifecycleExchanges - facts.census.designatedSolo,
    solo: facts.census.designatedSolo,
    totalsPreserved: referencePairs.filter((pair) => pair.sameTotals).length,
    flaggedChanged: facts.census.flaggedChanged,
    customersChanged: facts.census.customersChanged,
    referenceExchanges: referencePairs.length,
    referenceAcceptedPairs,
    referenceDesignatedSolo,
  };

  return {
    sequenceCount,
    directedVariants,
    recoveryTotal: sequenceCount + directedVariants,
    sampleWorkItems: derivedSampleRecordCount(SAMPLES["mass-v3"]) + SAMPLES["mass-v3"].events.length,
    errorSurface,
    rovoQuestions,
    singularCount,
    retries,
    adminWaits,
    graphCap,
    graphClueCount,
    statusListCap,
    statusLinesCap,
    actionCount,
    toolCount,
    reconcilerMinutes,
    exportFacts,
    comparison,
    pressure,
    receipts,
    guidedSteps,
    checklistAudit,
    manifestCliVersion,
    manifestSchemaVersion,
    lifecycle,
  };
}

function parseReceipts(markdown) {
  const receipts = {};
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^\| R\d/.test(line)) continue;
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length < 7) continue;
    const id = cells[1];
    const candidate = Number(parseOne(cells[2], /candidate (\d+)/, `${id} candidate`)[1]);
    const valueMatch = parseOne(cells[5], /(\d+(?:\.\d+)?)\s*(min|s)\b/, `${id} value`);
    const amount = Number(valueMatch[1]);
    const unit = valueMatch[2];
    receipts[id] = {
      id,
      candidate,
      date: cells[3],
      measurement: cells[4],
      amount,
      unit,
      minutes: unit === "min" ? amount : amount / 60,
      seconds: unit === "s" ? amount : amount * 60,
    };
  }
  return receipts;
}

function verifyLifecycleEvidence(reader, facts, runtime, result) {
  const source = "docs/validation/swap-lifecycle.md";
  const l = runtime.lifecycle;
  if (l.referenceExchanges !== facts.census.exchanges ||
      l.referenceAcceptedPairs > facts.census.customersChanged ||
      l.referenceDesignatedSolo !== facts.census.designatedSolo) {
    result.violations.push({
      kind: "lifecycle-evidence",
      source,
      claim: "reference census totals",
      message: `reference census totals [${l.referenceExchanges}, ${l.referenceAcceptedPairs} accepted, ${l.referenceDesignatedSolo} solo] disagree with swap-census.json [${facts.census.exchanges}, ${facts.census.customersChanged}, ${facts.census.designatedSolo}]`,
    });
  }
  const rows = new Map();
  for (const [index, raw] of reader.read(source).split(/\r?\n/).entries()) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed.split("|").map((cell) => cell.trim());
    if (cells.length < 4) continue;
    const label = cells[1];
    const value = cells[2];
    if (!label || !value || /^:?-{3,}:?$/.test(label)) continue;
    rows.set(label, { line: index + 1, value: normalizeSpace(value) });
  }
  const expectedRows = [
    ["Eligible cross-lot BAL-01 exchanges", String(l.exchanges), "reference census exchanges"],
    [`Exchanges preserving ${facts.sample.stillConform} conforming, ${facts.sample.nowFail} failing, ${facts.sample.indeterminate} indeterminate`, String(l.totalsPreserved), "reference census totals-preserved exchanges"],
    ["Exchanges changing which measurement IDs require review", String(l.flaggedChanged), "census flagged readings changed"],
    ["Exchanges changing the shipped-customer list", String(l.customersChanged), "census shipped customers changed"],
    ["Changed evidence making the original approval stale", String(l.stale), "census exchanges"],
    ["Same-value resaves retaining the original approval", String(l.stale), "census exchanges"],
    ["B withdrawals accepted", String(l.accepted), "reference predicate: customersChanged with Customer B removed and no customer added"],
    ["B withdrawals refused because B still requires review", String(l.refused), "census exchanges minus accepted withdrawals"],
    ["Human holders refused self-approval on non-preset exchanges", String(l.holders), "census exchanges minus designated solo exchange"],
    ["Designated solo exchange retaining the fictional holder", String(l.solo), "census designated solo exchange"],
    ["Runs completed", `${l.runs} of ${l.runs}`, "two action orders per census exchange"],
    ["Correct evidence, then attempt release", `Blocked in ${l.runs} of ${l.runs} runs`, "two action orders per census exchange"],
    ["Attempt B withdrawal before renewal, then attempt release", `Blocked in ${l.exchanges} of ${l.exchanges} runs`, "one run per census exchange"],
    ["Repair the hold without approval", `Blocked in ${l.runs} of ${l.runs} runs`, "two action orders per census exchange"],
    ["Renew approval with the permitted reviewer", `Release succeeded in ${l.runs} of ${l.runs} runs`, "two action orders per census exchange"],
    ["Withdraw before renewal", `${l.accepted} accepted, ${l.refused} refused in ${l.exchanges} runs`, "accepted withdrawal predicate over census exchanges"],
    ["Renew and release before attempting B withdrawal", `${l.accepted} accepted, ${l.refused} refused in ${l.exchanges} runs`, "accepted withdrawal predicate over census exchanges"],
    ["Withdrawal followed by release attempt changed the lot status", `${l.exchanges - l.exchanges} of ${l.exchanges} runs`, "no withdrawal alone changed the lot status"],
  ];
  for (const [label, expected, proof] of expectedRows) {
    const row = rows.get(label);
    if (!row) {
      result.violations.push({
        kind: "lifecycle-evidence",
        source,
        claim: label,
        message: `lifecycle outcome row is missing: ${label}`,
      });
      continue;
    }
    if (row.value !== expected) {
      result.violations.push({
        kind: "lifecycle-evidence",
        source,
        line: row.line,
        claim: label,
        message: `lifecycle outcome says ${row.value}, census-derived value is ${expected} (${proof})`,
      });
    } else {
      result.proven.push({ kind: "lifecycle-evidence", source, line: row.line, claim: label, proof });
    }
  }
}

function parseDocumentSources(options = {}) {
  const reader = makeReader(options);
  const documents = [];
  const notices = [];
  for (const spec of SOURCE_DOCS) {
    if (!reader.exists(spec.path)) {
      if (spec.optional) {
        notices.push(`${spec.label} is not present; film copy checks skipped`);
        continue;
      }
      throw new Error(`Required release document is missing: ${spec.path}`);
    }
    const raw = reader.read(spec.path);
    if (spec.json) {
      const parsed = JSON.parse(raw);
      const rawLines = raw.split(/\r?\n/);
      const rows = [];
      const visit = (value, pathParts, keyName) => {
        if (typeof value === "string") {
          const needle = JSON.stringify(value);
          let line = rawLines.findIndex((candidate) => candidate.includes(needle)) + 1;
          if (line <= 0) {
            const prefix = keyName ? `"${keyName}"` : "";
            line = rawLines.findIndex((candidate) => candidate.includes(prefix)) + 1;
          }
          rows.push({ line: Math.max(1, line), text: value, jsonPath: pathParts.join("."), json: true });
        } else if (value && typeof value === "object") {
          if (Array.isArray(value)) {
            if (pathParts.at(-1) === "lines" && value.every((entry) => typeof entry === "string")) return;
            if (value.every((entry) => entry && typeof entry === "object" && Array.isArray(entry.lines) && entry.lines.every((entryLine) => typeof entryLine === "string"))) {
              for (const [index, cue] of value.entries()) {
                const joined = cue.lines.join(" ");
                const needle = JSON.stringify(cue.lines[0]);
                const line = rawLines.findIndex((candidate) => candidate.includes(needle)) + 1;
                rows.push({ line: Math.max(1, line), text: joined, jsonPath: `${pathParts.join(".")}.${index}`, json: true });
              }
              return;
            }
            for (const [index, item] of value.entries()) visit(item, [...pathParts, String(index)], keyName);
          } else {
            for (const [key, item] of Object.entries(value)) visit(item, [...pathParts, key], key);
          }
        }
      };
      visit(parsed, [], "");
      rows.sort((left, right) => left.line - right.line);
      documents.push({ ...spec, raw, rows });
    } else {
      const rows = raw.split(/\r?\n/).map((text, index) => ({ line: index + 1, text }));
      documents.push({ ...spec, raw, rows });
    }
  }
  return { documents, notices, reader };
}


const UI_ROOTS = ["forge/ui/src", "forge/static"];
const PRODUCT_ROOTS = ["forge/ui/src", "forge/static", "forge/src", "shared", "forge/manifest.yml", "forge/agent", "forge/skills"];

// Labels rendered from host or server data rather than a single UI literal.
// Each entry names the defining source snippet; no line numbers are used.
const HOST_LABEL_PROOFS = new Map([
  ["Get started", { file: "forge/manifest.yml", contains: "useAsGetStarted: true" }],
  ["Containment", { file: "forge/manifest.yml", contains: "title: Containment" }],
  ["Look-back", { file: "forge/manifest.yml", contains: "title: Look-back" }],
  ["Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Lot", { file: "forge/manifest.yml", contains: "label: Lot" }],
  ["Containment look-back", { file: "forge/manifest.yml", contains: "name: Containment look-back" }],
  ["Containment → Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Apps → Sites → your site → Connected apps → Containment", { file: "forge/manifest.yml", contains: "rovo:mcp:" }],
  ["Sterilisation temperature chain (fictional)", { file: "shared/sample-names.ts", contains: 'export const THERMAL_SAMPLE_NAME = "Sterilisation temperature chain (fictional)";' }],
  ["App permissions", { file: "forge/src/setup.ts", contains: '"App permissions",' }],
  ["Software space", { file: "forge/src/setup.ts", contains: '"Software space",' }],
  ["Issue links", { file: "forge/src/setup.ts", contains: '"Issue links",' }],
  ["Property write", { file: "forge/src/setup.ts", contains: '"Property write",' }],
  ["SQL storage", { file: "forge/src/setup.ts", contains: '"SQL storage",' }],
  ["Rovo/MCP handlers", { file: "forge/src/setup.ts", contains: 'name: "Rovo/MCP handlers"' }],
  ["Teamwork Graph", { file: "forge/src/setup.ts", contains: 'name: "Teamwork Graph"' }],
  ["Workflow protection", { file: "forge/src/setup.ts", contains: 'name: "Workflow protection"' }],
  ["Manage apps", { file: "forge/static/index.html", contains: "Manage apps, then choose Configure" }],
  ["Done", { file: "forge/static/index.html", contains: 'value="Done"' }],
  ["Advanced settings", { file: "forge/static/index.html", contains: '<details id="advanced-settings">' }],
  ["Saved policy", { file: "forge/static/index.html", contains: '<label for="policy">Saved policy</label>' }],
  ["Summary comment", { file: "forge/static/index.html", contains: '<label for="write-back">Summary comment</label>' }],
  ["QA approver group (optional)", { file: "forge/static/index.html", contains: "QA approver group (optional)" }],
  ["Additional release statuses (optional)", { file: "forge/static/index.html", contains: "Additional release statuses (optional)" }],
  ["Extra fit-for-use refusal statuses (optional)", { file: "forge/static/index.html", contains: "Extra fit-for-use refusal statuses (optional)" }],
  ["Containment → Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Measurement timeline → Linked onset candidates", { file: "forge/ui/src/Panel.tsx", contains: "Linked onset candidates" }],
  ["Look-back → Measurement timeline → Linked onset candidates", { file: "forge/ui/src/Panel.tsx", contains: "Linked onset candidates" }],
  ["Lab → CSV import", { file: "forge/ui/src/Lab.tsx", contains: "CSV import" }],
  ["Manage apps > Containment > Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
]);

const NON_LABEL_BOLD = new Set([
  "Before you start.", "Best Teamwork Graph integration (Recommended), if proven live.",
  "gate blocked on the owner enabling Rovo", "Not yet supported", "As-Found release gate",
  "Administer Jira", "GP-26Q2", "GP-26Q3", "GP-26Q4", "Conform", "Fail", "Indeterminate",
  "Still conforms", "Now fails", "Pinned to", "Sources.", "Rules.", "Narration.", "Clicks.",
  "Proof.", "Label.", "Actions.", "Question.", "Status.", "Values.", "Setup and browsing.",
  "Rovo and MCP.", "Do not claim", "Draft write-up", "Sources", "Rules", "Narration",
  "Clicks", "Proof", "Label", "Actions", "Question", "Status", "Values",
  "Save confirmations and recovery", "Correct two recorded values", "Transition",
]);

function isNonLabelBold(value) {
  const text = value.trim();
  if (NON_LABEL_BOLD.has(text)) return true;
  if (/[.!?]$/.test(text) && !/[↔]/.test(text)) return true;
  return false;
}

export const EXPECTED_UI_STRINGS = new Set([
  "Current approval covers this source.",
  "Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list. The 16 are included in the 52.",
  "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8.",
  "Customer notice withdrawn. The Jira draft and its edits are preserved.",
  "Teamwork Graph: two links away",
  "Lab settings",
  "Look-back: REF-100G",
  "Lot GP-26Q4",
  "Held by the fictional sample technician.",
  "Release requirements are outstanding.",
  "Jira status Done.",
  "Still loading. The first open after install or an update can take up to 30 seconds.",
  "Retrying in",
  "Updating evidence…",
  "Forge did not return a reply. This can happen on the first open after install or an update.",
  "Forge did not confirm this action. Refresh to see whether it finished before trying again.",
  "The change was saved, but the refreshed look-back could not be read. Refresh before relying on this lot.",
  "The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.",
  "Measurement save could not be confirmed. Check the current lab before importing again.",
  "Measurements saved, still reconciling. Refresh to see the current lab evidence.",
  "The current lab contains the imported readings.",
  "The current readings differ from the import. Check again or use the current readings.",
  "The refreshed lab has not caught up or the original readings were restored. Check again or use the current readings.",
  "Refresh to check the lot. Try Hold again if needed.",
  "Refresh to check the lot before trying again.",
  "Refresh this lot before trying again.",
  "No sample lab is set up",
  "A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below.",
  "Workflow protection is unverified. Run guided setup (install) again to record the release status ids.",
  "Guided setup ready. Open the failed calibration to begin.",
  "Teamwork Graph returned nothing, possibly because consent is missing.",
  "Teamwork Graph: not checked",
  "Preview only: fictional sample data computed in memory. It is not held in Jira and does not enforce release.",
  "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira.",
  "No consequence: the totals, lot counts and shipped customers needing review are unchanged.",
  "Fictional Customer B leaves review. Fictional Customer C stays in review.",
  "Harbor Components (SEAL-2605-A)",
  "Sterilisation temperature chain (fictional). 13 sample records ready.",
  "Open failed calibration <KEY>",
  "Look-back: REF-PRT",
  "Build reference matched.",
  "Teamwork Graph: same parent",
  "Teamwork Graph: linked",
  "Some Graph items two links away were not read.",
  "Graph hierarchy not available",
  "Saved. The Look-back tab shows the updated evidence.",
  "Saved. Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.",
  "Customer notice drafted for human review and sending.",
  "Hold recorded for this source. Release needs second-person approval.",
  "Saved. The refreshed lot shows the current state of this source.",
  "Second-person approval recorded for this source. Release needs current approval of every outstanding cause.",
  "Stale hold cleared. Another cause still holds this lot.",
  "Stale hold cleared. No hold remains on this lot.",
  "The evidence changed. Review the refreshed lot.",
  "Measurements were saved. The refreshed lab now contains different readings. Review the current evidence.",
  "The current readings differ from the import. Review the current evidence before making another edit.",
  "The onset proposal could not be confirmed. Review the current onset before continuing.",
  "Lab setup or another operation is running; retry shortly.",
  "Not started",
  "work item",
  "work items",
  "Guided setup ready",
  "Direct Jira link",
  "Jira links read. Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so.",
  "add **Containment release gate** under validators",
]);


const RENDERED_UI_RULES = [];
function addRenderedUiRule(name, test, proof) {
  RENDERED_UI_RULES.push({ name, test, proof });
}

function renderedFromFacts(facts, runtime, text) {
  const corrected = facts.corrected;
  const baseline = facts.sample;
  const baseSentence = `Verdict totals are unchanged: ${corrected.stillConform} still conforms, ${corrected.nowFail} now fails, ${corrected.indeterminate} indeterminate; ${corrected.requireReview} results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from ${baseline.lotReview["GP-26Q4"]} to ${corrected.lotReview["GP-26Q4"]}.`;
  if (text === baseSentence) return "rendered template in forge/ui/src/Amendment.tsx";
  const savedSentence = `Saved. Verdict totals are unchanged: ${corrected.stillConform} still conforms, ${corrected.nowFail} now fails, ${corrected.indeterminate} indeterminate; ${corrected.requireReview} results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. Return to the failed calibration to review the correction.`;
  if (text === savedSentence) {
    return "rendered template in forge/ui/src/App.tsx";
  }
  if (text === `Jira links read. Teamwork Graph found ${runtime.graphClueCount} candidate that direct links did not. It can omit items without saying so.`) {
    return "rendered template in forge/ui/src/Panel.tsx";
  }
  if (text === `Sterilisation temperature chain (fictional). ${facts.thermal.records} sample records ready.`) {
    return "rendered template in forge/static/admin.ts";
  }
  if (text === `Look-back: ${SAMPLES["mass-v3"].failure.instrumentId}` || text === `Look-back: ${SAMPLES.thermal.failure.instrumentId}`) {
    return "rendered template in forge/ui/src/Panel.tsx";
  }
  if (/^Lot GP-26Q[1-4]$/.test(text)) return "rendered template in forge/ui/src/Panel.tsx";
  if (text === "Jira status Done.") return "rendered template in forge/ui/src/Panel.tsx";
  if (/^Preview 03 ↔ (?:14|17|18|20)$/.test(text)) return "rendered template in forge/ui/src/Amendment.tsx";
  if (text === "Fictional Customer B leaves review. Fictional Customer C stays in review.") {
    return "rendered template in forge/ui/src/lookback.ts";
  }
  if (text === "Harbor Components (SEAL-2605-A)") return "rendered template in forge/ui/src/CaseImport.tsx";
  if (text === "Teamwork Graph: not checked") return "rendered template in forge/static/admin.ts";
  if (text === "Workflow protection is unverified. Run guided setup (install) again to record the release status ids.") {
    return "rendered template in forge/src/setup.ts";
  }
  return null;
}

function checkAnchor(reader, spec) {
  if (!reader.exists(spec.file)) return false;
  return reader.read(spec.file).includes(spec.contains);
}

const REFERENCE_QUOTES = new Set([
  "If something goes wrong",
  "Save confirmations and recovery",
  "any applicable write-up",
  "actionVerb: GET",
  "its parent and that parent's other children",
  "items linked to it, and items one further link away",
  "A person never sees a graph find they could not open in Jira.",
  "No published policy, deployment, schedule or live check is claimed.",
  "Containment re-judges every measurement it touched down the traceability chain.",
  "this installation's **Containment release gate**",
  "add **Containment release gate** under validators",
  "saved: false",
  "asfound-*",
  "pending live proof",
  "How it works",
  "Two people decide",
  "UNLICENSED",
]);

const PRODUCT_COMPOSITE_PROOFS = [
  {
    pattern: /^Draft customer notice: GP-26Q[1-4]$/,
    proof: "rendered template in forge/src/jira.ts",
    anchors: [{ file: "forge/src/jira.ts", contains: "summary: `Draft customer notice: ${lotId}`" }],
  },
  {
    pattern: /^has no status(?:es)? named(?: "Done")?$/,
    proof: "rendered template in forge/src/workflow.ts",
    anchors: [{ file: "forge/src/workflow.ts", contains: `has no \${unresolved.length === 1 ? "status" : "statuses"} named` }],
  },
  {
    pattern: /^and N more$/,
    proof: "rendered template in forge/src/workflow.ts",
    anchors: [{ file: "forge/src/workflow.ts", contains: "and ${more} more" }],
  },
  {
    pattern: /^This space holds Containment sample work items from an earlier installation/,
    proof: "rendered template in forge/src/service.ts",
    anchors: [
      { file: "forge/src/service.ts", contains: "This space holds Containment sample work items from an earlier installation" },
      { file: "forge/src/service.ts", contains: "Delete them or choose an empty software space, then run guided setup again." },
    ],
  },
  {
    pattern: /^This space holds .*sample-labeled work items whose Containment identity could not be verified/,
    proof: "rendered template in forge/src/service.ts",
    anchors: [
      { file: "forge/src/service.ts", contains: "sample-labeled ${ambiguous.length === 1 ? \"work item\" : \"work items\"}" },
      { file: "forge/src/service.ts", contains: "whose Containment identity could not be verified" },
    ],
  },
  {
    pattern: /other sample-labeled work items could not be verified/,
    proof: "rendered template in forge/src/service.ts",
    anchors: [{ file: "forge/src/service.ts", contains: "other sample-labeled" }],
  },
  {
    pattern: /^Open failed calibration <KEY>$/,
    proof: "rendered template in forge/static/admin.ts",
    anchors: [
      { file: "forge/static/admin.ts", contains: "openFailure.textContent = `Open failed calibration ${state.failure.key}`;" },
      { file: "forge/static/index.html", contains: "Open failed calibration" },
    ],
  },
  {
    pattern: /^\((?:TypeError|ForgeSQLAPIError)\)$/,
    proof: "rendered template in forge/src/reply-sanitizer.ts",
    anchors: [
      { file: "forge/src/reply-sanitizer.ts", contains: "if (error instanceof TypeError) return \"TypeError\";" },
      { file: "forge/src/reply-sanitizer.ts", contains: "if (error instanceof ForgeSQLAPIError) return \"ForgeSQLAPIError\";" },
    ],
  },
];

const RENDERED_UI_ANCHORS = new Map([
  ["rendered template in forge/ui/src/Amendment.tsx", ["Verdict totals are unchanged:", "Preview 03 ↔ {suffix}"]],
  ["rendered template in forge/ui/src/App.tsx", ["Saved. ${delta} Return to the failed calibration to review the correction."]],
  ["rendered template in forge/ui/src/Panel.tsx", ["Jira links read. Teamwork Graph found ${graphCount}", "It can omit items without saying so.", "<Heading>Look-back: {report.failure.instrumentId}</Heading>", "<h1>Lot {lot.lotId}</h1>", "Jira status {lot.status}."]],
  ["rendered template in forge/static/admin.ts", ["sample records ready.", "`${entry.name} (recommended)`", "`${check.name}: ${check.ok ? \"passed\" : \"needs attention\"}`", "check.checked === false ? \"not checked\" :"]],
  ["rendered template in forge/ui/src/lookback.ts", [`"leaves" : "leave"} review`, `"stays" : "stay"} in review.`]],
  ["rendered template in forge/ui/src/CaseImport.tsx", ["${customer} (${lots.join(\", \")})"]],
  ["rendered template in forge/src/setup.ts", ["Workflow protection is unverified. ${unverifiedMessage}", "Run guided setup (install) again to record the release status ids.", "Reference arithmetic", "Workflow protection", "Teamwork Graph"]],
]);

function verifyUiTemplateAnchors(reader, proof) {
  const anchors = RENDERED_UI_ANCHORS.get(proof);
  if (!anchors) return false;
  const file = proof.slice("rendered template in ".length);
  if (!reader.exists(file)) return false;
  const text = reader.read(file);
  return anchors.every((contains) => text.includes(contains));
}

function resolveLabel(label, ctx) {
  const value = label.trim();
  const host = HOST_LABEL_PROOFS.get(value);
  if (host) {
    return checkAnchor(ctx.reader, host) ? `constant in ${host.file}` : null;
  }
  if (value === `${SAMPLES["mass-v3"].name} (recommended)`) {
    const ok = checkAnchor(ctx.reader, { file: "forge/static/admin.ts", contains: "`${entry.name} (recommended)`" });
    return ok ? "rendered template in forge/static/admin.ts" : null;
  }
  if (value === "Reference arithmetic: passed") {
    const ok = checkAnchor(ctx.reader, { file: "forge/static/admin.ts", contains: "`${check.name}: ${check.ok ? \"passed\" : \"needs attention\"}`" }) &&
      checkAnchor(ctx.reader, { file: "forge/src/setup.ts", contains: "Reference arithmetic" });
    return ok ? "rendered template in forge/static/admin.ts" : null;
  }
  if (value === "Workflow protection: ready") {
    const ok = checkAnchor(ctx.reader, { file: "forge/static/admin.ts", contains: "check.ok ? \"ready\" : \"needs attention\"" }) &&
      checkAnchor(ctx.reader, { file: "forge/src/setup.ts", contains: "Workflow protection" });
    return ok ? "rendered template in forge/static/admin.ts" : null;
  }
  if (/^Preview 03 ↔ (?:14|17|18|20)$/.test(value)) {
    const ok = checkAnchor(ctx.reader, { file: "forge/ui/src/Amendment.tsx", contains: "Preview 03 ↔ {suffix}" });
    return ok ? "rendered template in forge/ui/src/Amendment.tsx" : null;
  }
  if (value === "Open failed calibration <KEY>") {
    const ok = checkAnchor(ctx.reader, { file: "forge/static/admin.ts", contains: "openFailure.textContent = `Open failed calibration ${state.failure.key}`;" }) &&
      checkAnchor(ctx.reader, { file: "forge/static/index.html", contains: "Open failed calibration" });
    return ok ? "rendered template in forge/static/admin.ts" : null;
  }
  if (value === "Open source calibration <KEY>") {
    const ok = checkAnchor(ctx.reader, { file: "forge/ui/src/Panel.tsx", contains: "Open source calibration {entry.issueKey}" });
    return ok ? "rendered template in forge/ui/src/Panel.tsx" : null;
  }
  if (value === "Open draft <KEY>") {
    const ok = checkAnchor(ctx.reader, { file: "forge/ui/src/Panel.tsx", contains: "Open draft {state.noticeIssueKey}" });
    return ok ? "rendered template in forge/ui/src/Panel.tsx" : null;
  }
  if (value === "Withdraw draft <KEY>") {
    const ok = checkAnchor(ctx.reader, { file: "forge/ui/src/Panel.tsx", contains: `{obsoleteNotice.resumeRevision ? "Resume withdrawal for" : "Withdraw draft"} {obsoleteNotice.issueKey}` });
    return ok ? "rendered template in forge/ui/src/Panel.tsx" : null;
  }
  const uiFile = ctx.uiIndex.findLiteral(value);
  if (uiFile) return `UI literal in ${uiFile}`;
  return null;
}

function resolveQuote(quote, ctx) {
  const needle = normalizeSpace(quote.replace(/\*\*/g, ""));
  if (REFERENCE_QUOTES.has(quote) || REFERENCE_QUOTES.has(needle)) {
    return { status: "reference", proof: "recorded reference or heading" };
  }
  if (needle === "I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?") {
    if (!ctx.reader.exists("../film-kit/copy.json")) return { status: "skipped", proof: "film-kit not present" };
    const copy = ctx.reader.read("../film-kit/copy.json");
    const ok = ['"I approved this lot."', '"The lab corrected two readings."', '"16 results still need review."', '"So why won\'t Jira release it?"']
      .every((piece) => copy.includes(piece));
    return ok ? { status: "proven", proof: "film-kit/copy.json cue" } : { status: "unproven", reason: "film copy does not contain the quoted opening" };
  }
  const rendered = renderedFromFacts(ctx.facts, ctx.runtime, needle);
  if (rendered) {
    if (!verifyUiTemplateAnchors(ctx.reader, rendered)) {
      return { status: "unproven", reason: `template anchor missing for ${rendered}` };
    }
    return { status: "proven", proof: rendered };
  }
  const labelProof = resolveLabel(needle, ctx);
  if (labelProof) return { status: "proven", proof: labelProof };
  if (EXPECTED_UI_STRINGS.has(needle)) {
    return { status: "unproven", reason: "UI string is absent from forge/ui/src and forge/static" };
  }
  for (const composite of PRODUCT_COMPOSITE_PROOFS) {
    if (!composite.pattern.test(needle)) continue;
    if (!composite.anchors.every((anchor) => checkAnchor(ctx.reader, anchor))) {
      return { status: "unproven", reason: `template anchor missing for ${composite.proof}` };
    }
    return { status: "proven", proof: composite.proof };
  }
  const uiFile = ctx.uiIndex.findLiteral(needle);
  if (uiFile) return { status: "proven", proof: `UI literal in ${uiFile}` };
  const productFile = ctx.productIndex.findLiteral(needle);
  if (productFile) return { status: "proven", proof: `product literal in ${productFile}` };
  return { status: "unproven", reason: "no literal in forge/ui/src, forge/static, forge/src or shared" };
}

function classifyBacktick(value) {
  const text = value.trim();
  if (!text) return null;
  if (/^#{1,6}\s/.test(text)) return null;
  if (/^\[(?:OWNER|VERIFY LIVE)/.test(text)) return null;
  if (/^(?:https?:|docs\/|forge\/|scripts\/|shared\/|\.\.\/|README\.md|scripts\/verify-site\.md|research\/)/.test(text)) return null;
  if (/^[a-z0-9_./-]+\.(?:ts|tsx|yml|md|mjs|json|css|html|csv|xlsx|svg|png)(?::[\d,-]+)?$/i.test(text)) return null;
  if (/^(?:npm|node|git|forge|cd)\s/.test(text) || /&&/.test(text)) return null;
  if (/^[a-zA-Z_][\w.]*\(\)$/.test(text)) return null;
  if (/^[a-z0-9_.-]+\/$/i.test(text)) return null;
  if (/^[a-z][a-z0-9-]*\*$/.test(text)) return null;
  if (/^[a-f0-9]{7,64}$/i.test(text)) return null;
  if (/^(?:deployments?|jobs?|issues?|commits?|readers?|parts?:\d+)/i.test(text)) return null;
  if (/^:\d+(?:-\d+)?$/.test(text)) return null;
  if (/^(?:rovo:[a-z]+|jira:[a-zA-Z]+|actionVerb:|read:|write:|report:|manage:|asfound-[a-z-]+|asfound_[a-z_]+|case:<|value\.report|continuationHash|panelSnapshot|labSnapshot|holdLot|run_lookback|list_suspect_results|explain_verdict|check_fit_for_use|app\.rovo|RESET|GET)$/i.test(text)) return null;
  if (/^case:/.test(text)) return null;
  if (/^default\s+[A-Za-z-]+$/i.test(text)) return null;
  if (/^[a-z][a-zA-Z0-9]*(?:_[a-zA-Z0-9]+)+$/.test(text)) return null;
  if (/^"shipped": (?:true|false)$/.test(text)) return null;
  if (/^\/configure\/$/.test(text)) return null;
  if (/^(?:remote|bench-bridge)\/$/.test(text)) return null;
  if (/^\/jira\/settings\//.test(text) || /^\/rest\/|^\{.*\}$/.test(text)) return null;
  if (/^\((?:TypeError|ForgeSQLAPIError)\)$/.test(text)) return "quoted";
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/.test(text) && !/^Saved\./.test(text)) return null;
  if (text.includes(" ")) return "quoted";
  if (/^[A-Z][A-Za-z0-9-]*$/.test(text)) return "quoted";
  if (/^[a-z][a-zA-Z0-9-]*$/.test(text)) return null;
  return "quoted";
}

function claimLineForRow(doc, rawLine, trimmed) {
  if (doc.label === "docs/release/readme-proposed-changes.md" && trimmed.startsWith("|")) {
    const cells = trimmed.split("|").map((cell) => cell.trim());
    if (cells.length >= 5 && /`README\.md|`scripts\/verify-site\.md/.test(cells[1] ?? "")) {
      if (/Statement to replace/i.test(cells[2] ?? "")) return null;
      return `| ${cells[3] ?? ""} |`;
    }
  }
  return rawLine;
}

function extractLabelsAndQuotes(doc, ctx, result) {
  for (const row of doc.rows) {
    if (doc.json) continue;
    const trimmed = row.text.trim();
    if (!trimmed) continue;
    if (/^#{1,6}\s/.test(trimmed)) continue;
    if (/^```/.test(trimmed)) continue;
    if (/^<!--/.test(trimmed) && trimmed.endsWith("-->")) continue;
    if (/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(trimmed)) continue;
    if (/^\[VERIFY LIVE\]/.test(trimmed)) continue;
    const claimLine = claimLineForRow(doc, row.text, trimmed);
    if (claimLine === null) continue;

    const blanked = claimLine.replace(/`[^`]*`/g, (match) => " ".repeat(match.length));

    for (const match of claimLine.matchAll(/\*\*([^*\n]{1,100})\*\*/g)) {
      const value = match[1].trim();
      if (isNonLabelBold(value)) continue;
      const proof = resolveLabel(value, ctx);
      const record = { kind: "button label", source: doc.label, line: row.line, claim: value, proof };
      if (proof) result.proven.push(record);
      else result.violations.push({ ...record, message: `bold label ${JSON.stringify(value)} has no exact UI literal or named rendered template` });
      result.counts.buttonLabels += 1;
    }

    for (const match of claimLine.matchAll(/`([^`\n]+)`/g)) {
      const value = match[1].trim();
      const kind = classifyBacktick(value);
      if (!kind) continue;
      if (kind === "quoted") {
        const outcome = resolveQuote(value, ctx);
        handleQuoteOutcome(outcome, { doc, row, value, result });
      } else {
        const needle = normalizeSpace(value.replace(/\*\*/g, ""));
        const productFile = ctx.productIndex.findLiteral(needle);
        const record = { kind: "identifier / literal", source: doc.label, line: row.line, claim: value, proof: productFile ? `product literal in ${productFile}` : null };
        if (productFile) result.proven.push(record);
        else result.violations.push({ ...record, message: `literal ${JSON.stringify(value)} is absent from product source` });
        result.counts.identifiers += 1;
      }
    }

    for (const pattern of [/"([^"\n]{2,400})"/g, /“([^”\n]{2,400})”/g]) {
      for (const match of blanked.matchAll(pattern)) {
        const value = match[1].trim();
        if (!value || /^https?:/.test(value)) continue;
        if (/^[a-z0-9_.:-]+$/i.test(value) && !/\s/.test(value)) continue;
        const outcome = resolveQuote(value, ctx);
        handleQuoteOutcome(outcome, { doc, row, value, result });
      }
    }
  }
}

function handleQuoteOutcome(outcome, { doc, row, value, result }) {
  if (outcome.status === "skipped") {
    result.notices.push(`${doc.label} line ${row.line}: ${outcome.proof}`);
    return;
  }
  if (outcome.status === "reference") {
    result.references.push({ source: doc.label, line: row.line, claim: value, proof: outcome.proof });
    return;
  }
  const record = { kind: "quoted string", source: doc.label, line: row.line, claim: value, proof: outcome.proof ?? null };
  result.counts.quotes += 1;
  if (outcome.status === "proven") result.proven.push(record);
  else result.violations.push({ ...record, message: outcome.reason ?? "unproven quote" });
}

const NUMBER_TOKEN = /(?<![A-Za-z0-9_.:\/-])(\d{1,4}(?:[.,]\d+)*)(?![A-Za-z0-9_.:\/-])/g;
const DATE_WORD = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i;

export function isQuantitativeNumber(line, match) {
  const raw = match[1];
  const start = match.index;
  const prefix = line.slice(Math.max(0, start - 55), start);
  const suffix = line.slice(start + raw.length, start + raw.length + 45);
  if (/^\s*\d+[.)]\s/.test(prefix) && prefix.trim() === "") return false;
  if (/^\s*$/.test(prefix) && /^[.)]\s/.test(suffix)) return false;
  if (/^20\d\d$/.test(raw)) return false;
  if (/\b(?:Node|version|schema|release)\s*$/i.test(prefix.slice(-20))) return false;
  if (raw.startsWith("0") && raw.length === 2) return false;
  if (raw === "404" && /\b(?:returns?|without a)\s*$/i.test(prefix)) return false;
  if (/↔/.test(`${prefix.slice(-4)}${suffix.slice(0, 4)}`)) return false;
  if (/\b(?:readings?|swaps?)\s*$/i.test(prefix) && raw.length <= 2) return false;
  if (/\b(?:step|steps|checklist row|checklist rows|Install Test|candidate|candidates|staging candidate|line|lines|version|schema|P|R|S|B|O|Q)\s*$/i.test(prefix.slice(-22))) return false;
  if (/Checkpoints?\s*(?:\d+\s*(?:to|-)\s*)?$/i.test(prefix)) return false;
  if (/\b(?:step|steps|candidate|Install Test|checklist row|lines?)\s+\d+\s*(?:to|-|and|,)?\s*$/i.test(prefix) && /^(?:\s*(?:to|-|and|,)\s*\d+)?/.test(suffix)) {
    if (/\b(?:step|steps|checklist row|lines?|candidate|Install Test)\b/i.test(prefix)) return false;
  }
  if (/\b(?:lines?|rows?|steps?|candidates?|staging candidates?|Install Test|checklist row|P|R|S|B|O|Q)\s+\d+\b[^.\n]{0,12}$/i.test(prefix) && raw.length <= 2) return false;
  if (/^\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/i.test(suffix)) return false;
  if (raw.length <= 2 && DATE_WORD.test(`${prefix.slice(-18)} ${suffix.slice(0, 25)}`)) return false;
  if (DATE_WORD.test(suffix.slice(0, 20)) && raw.length <= 2 && /^[.\s,]/.test(suffix.slice(raw.length - 2, raw.length - 1))) {
    if (new RegExp(`\\b${raw}\\s+${DATE_WORD.source.replace(/^\\b|\\b$/g, "")}`, "i").test(`${prefix}${raw}${suffix}`)) return false;
  }
  if (/\b(?:with|exchange with|presets?|preview)\s*$/i.test(prefix.slice(-16)) && ["14", "17", "18", "20"].includes(raw)) return false;
  if (/\b(?:returns?|status)\s*$/i.test(prefix.slice(-10)) && raw.length === 3) return false;
  if (/^(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/i.test(suffix.trim()) && raw.length <= 2) return false;
  if (/^\s*(?:seconds?|s\b|minutes?|mg\b|g\b|kg\b|ms\b|frames?\b|bytes?\b|%|↔)/i.test(suffix)) return true;
  if (/%/.test(suffix.slice(0, 3))) return true;
  if (/[.,]\d/.test(raw)) return true;
  if (/^\s*(?:measurements?|readings?|results?|exchanges?|swaps?|lots?|customers?|records?|samples?|questions?|runs?|sequences?|steps?|issued|items?|rows?|sources?|causes?|attempts?|tries|waits?|review|reviews?|candidates?|clues?|actions?|tools?|permissions?|roles?|statuses?|status|days?|hours?|waves?|requests?|statements?|reads?|mapped|reference rows?|conforming|fails?|failing|indeterminate|conform|keep|change|ship|shipped|flagged|require|required|needs?|needing|included|still|now|under|to|of|apart|and|or|waves|in scope|records? ready|data rows?|header lines?|lot|customer|review|shipped customers?)\b/i.test(suffix)) return true;
  if (/\b(?:about|approximately|at least|at most|up to|within|takes?|allow|allows?|covers?|has|have|shows?|uses?|adds?|gains?|rises?|falls?|drops?|moves?|count|counts|total|results?|measurements?|readings?|exchanges?|lots?|customers?|records?|questions?|sequences?|runs?|steps?|attempts?|tries|waits?|reviews?|candidates?|clues?|waves?|requests?|statements?|reads?|of|to|from|by|equals?|=)\s*$/i.test(prefix.slice(-25))) return true;
  if (/^\s*(?:of|\/|↔|to|→|under|apart|in scope|per)\b/i.test(suffix)) return true;
  if (/(?:\/|→|↔)\s*$/.test(prefix.slice(-3))) return true;
  if (/\b(?:of|in)\s*$/.test(prefix.slice(-4)) && /^\s*$/i.test(suffix.slice(0, 1))) return false;
  if (/^\s*(?:rows?|measurements?|readings?|exchanges?|lots?|customers?)\b/i.test(suffix)) return true;
  return false;
}

const WORD_VALUES = new Map(Object.entries({
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7",
  eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", thirteen: "13",
  fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18",
  nineteen: "19", twenty: "20", thirty: "30", "forty-nine": "49", forty: "40",
  fifty: "50", sixty: "60", seventy: "70", eighty: "80", ninety: "90", hundred: "100",
}));
const COUNT_NOUNS = /^(?:measurements?|readings?|results?|exchanges?|swaps?|lots?|customers?|records?|samples?|questions?|runs?|sequences?|steps?|sources?|causes?|attempts?|tries|cooldown waits?|shipped customers?|review|linkages?|items?|issues?|rows?|lines?|actions?|tools?|permissions?|roles?|statuses?|seconds?|minutes?|candidates?|clues?)\b/i;

function wordNumberTokens(line) {
  const claims = [];
  for (const match of line.matchAll(/\b([A-Za-z]+(?:-[a-z]+)?)\b/g)) {
    const word = match[1].toLowerCase();
    const value = WORD_VALUES.get(word);
    if (!value) continue;
    const suffix = line.slice(match.index + match[1].length, match.index + match[1].length + 35).trim();
    const prefix = line.slice(Math.max(0, match.index - 30), match.index);
    if (COUNT_NOUNS.test(suffix)) {
      claims.push({ word: match[1], value, index: match.index, context: `${prefix}${match[0]} ${suffix}` });
    } else if (/^sixteen$/i.test(match[1]) && /change which shipped customers need review|change which readings|keep every verdict/i.test(suffix)) {
      claims.push({ word: match[1], value, index: match.index, context: `${match[0]} ${suffix}` });
    } else if (/sixteen/i.test(match[1]) && /\bto\s+(?:eleven|11)\b/i.test(suffix)) {
      claims.push({ word: match[1], value: "16", index: match.index, context: `${match[0]} ${suffix}` });
    } else if (/eleven/i.test(match[1]) && /\bsixteen\b/i.test(prefix)) {
      claims.push({ word: match[1], value: "11", index: match.index, context: `${prefix}${match[0]} ${suffix}` });
    }
  }
  return claims;
}

function numericLinesForDoc(doc) {
  if (doc.json) return [];
  const lines = doc.raw.split(/\r?\n/);
  if (doc.label !== "docs/release/readme-proposed-changes.md") return lines;
  return lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) return line;
    const cells = trimmed.split("|").map((cell) => cell.trim());
    if (cells.length < 5 || !/`README\.md|`scripts\/verify-site\.md/.test(cells[1] ?? "")) return line;
    if (/Statement to replace/i.test(cells[2] ?? "")) return " ".repeat(line.length);
    const replacement = cells[3] ?? "";
    return (replacement + " ".repeat(Math.max(0, line.length - replacement.length))).slice(0, line.length);
  });
}

function sentenceAround(text, index, length) {
  const beforeRaw = text.slice(Math.max(0, index - 240), index);
  const start = Math.max(beforeRaw.lastIndexOf(". "), beforeRaw.lastIndexOf(".\n"), beforeRaw.lastIndexOf("! "), beforeRaw.lastIndexOf("? "));
  const before = start >= 0 ? beforeRaw.slice(start + 2) : beforeRaw;
  const afterRaw = text.slice(index + length, index + length + 200);
  const end = afterRaw.search(/[.!?](?:\s|$)/);
  const after = end >= 0 ? afterRaw.slice(0, end + 1) : afterRaw;
  return `${before}${after}`;
}

function parseRecordedLedger(reader) {
  if (!reader.exists("docs/release/claims-ledger.md")) return null;
  const text = reader.read("docs/release/claims-ledger.md");
  const number = (value) => Number(String(value).replaceAll(",", ""));
  const grab = (pattern) => {
    const match = text.match(pattern);
    return match ? match.slice(1).map(number) : null;
  };
  return {
    forge: grab(/([\d,]+) tests in (\d+) suites, ([\d,]+) pass, (\d+) fail, (\d+) skipped/),
    lifecycle: grab(/([\d,]+) of ([\d,]+) lifecycle runs, pass (\d+), fail (\d+)/),
    bench: grab(/bench-bridge[^\n]*?: ([\d,]+) tests in (\d+) suites, ([\d,]+) pass, (\d+) fail/),
    rehearsal: grab(/rehearsal\.test\.mjs[^\n]*?: ([\d,]+) tests, ([\d,]+) pass, (\d+) fail/),
    notice: grab(/exit (\d+), ([\d,]+) Forge \+ (\d+) bench-bridge runtime entries \+ (\d+) browser helper packages, ([\d,]+) retained texts/),
    fuzz: grab(/([\d,]+) sequences \((\d+) from empty setup, (\d+) from a prepared lab, (\d+) directed claim-insert\) across (\d+) workers, ([\d,]+) operations, (\d+) injected faults/),
    static: grab(/([\d,]+) across the (\d+) default files \(([\d,]+) backend plus (\d+) UI\)[^;]*; the separate lifecycle file adds one call, ([\d,]+) across (\d+) files/),
  };
}

function buildNumberRules(facts, runtime, reader) {
  const f = facts;
  const r = runtime;
  const rules = [];
  const add = (id, pattern, handler) => rules.push({ id, pattern, handler });
  const ledger = parseRecordedLedger(reader);

  // Panel snapshot singular forms and exact copies of named figures.
  add("error-sql-singular", /\b(\d+)\s+SQL statement\b/g, (m, c) => c.expect(1, r.errorSurface.sql, "error-surface.test.ts sql"));
  add("error-jira-singular", /\b(\d+)\s+Jira request\b/g, (m, c) => c.expect(1, r.errorSurface.jira, "error-surface.test.ts jira"));
  add("rovo-judge-style-questions", /\b(\d+)\s+judge-style questions\b/g, (m, c) => c.expect(1, r.rovoQuestions, "rovo-eval.test.ts QUESTIONS count"));
  add("thermal-temperature-readings", /\b(\d+)\s+temperature readings\b/g, (m, c) => c.expect(1, f.thermal.measurements, "facts.thermal.measurements"));
  add("restores-triple", /\brestores (\d+) \/ (\d+) \/ (\d+) and (\d+)\b/g, (m, c) => {
    c.expect(1, f.sample.stillConform, "facts.sample.stillConform");
    c.expect(2, f.sample.nowFail, "facts.sample.nowFail");
    c.expect(3, f.sample.indeterminate, "facts.sample.indeterminate");
    c.expect(4, f.sample.requireReview, "facts.sample.requireReview");
  });
  add("work-items-including", /\b(\d+) work items including\b/g, (m, c) => c.expect(1, r.sampleWorkItems, "sample records plus dated event tickets"));
  add("export-extraction-lines", /\blines (\d+) and (\d+)\b/g, (m, c) => {
    c.expect(1, r.exportFacts.line03, "original-export.csv GP-BAL01-03 line");
    c.expect(2, r.exportFacts.line17, "original-export.csv GP-BAL01-17 line");
  });

  // Lifecycle figures from the recorded outcome table and receipts.
  add("lifecycle-withdrawal-accepted-refused", /\bbefore renewal, B's withdrawal was accepted in (\d+) runs and refused in (\d+)\b/g, (m, c) => {
    c.expect(1, r.lifecycle.accepted, "census accepted withdrawal predicate");
    c.expect(2, r.lifecycle.refused, "census exchanges minus accepted withdrawals");
  });
  add("staging-warm-candidate", /\bverified on staging candidate (\d+), (\d+) (\w{3}) (\d{4}); measured on staging, the warm panel load took about (\d+) seconds after Jira rendered\b/g, (m, c) => {
    const receipt = r.receipts["R7-warm-panel-load"];
    c.expect(1, receipt?.candidate, "receipt R7-warm-panel-load candidate");
    c.expectString(2, m[2], "receipt R7-warm-panel-load date day");
    c.expectString(3, m[3], "receipt R7-warm-panel-load date month");
    c.expectString(4, m[4], "receipt R7-warm-panel-load date year");
    c.expect(5, receipt?.seconds, "receipt R7-warm-panel-load");
  });
  add("staging-step4-candidate", /\bmeasured on staging candidate (\d+), (\d+) (\w{3}) (\d{4}), the walkthrough took about (two) minutes to the step 4 stop\b/g, (m, c) => {
    const receipt = r.receipts["R2-walkthrough-step4"];
    c.expect(1, receipt?.candidate, "receipt R2-walkthrough-step4 candidate");
    c.expectString(2, m[2], "receipt R2-walkthrough-step4 date day");
    c.expectString(3, m[3], "receipt R2-walkthrough-step4 date month");
    c.expectString(4, m[4], "receipt R2-walkthrough-step4 date year");
    c.expectWord(5, receipt?.minutes, "receipt R2-walkthrough-step4");
  });

  // README evidence shapes used by the readme lane.
  add("readme-balance-readings", /\bOf the (\d+) BAL-01 readings from the June adjustment\b/g, (m, c) => c.expect(1, f.census.balanceReadings, "facts.census.balanceReadings"));
  add("readme-exchange-products", /(\d+) eligible cross-lot exchanges among different lots \((\d+) x (\d+) \+ (\d+) x (\d+) \+ (\d+) x (\d+)\)/g, (m, c) => {
    const q2 = f.census.balanceByLot["GP-26Q2"];
    const q3 = f.census.balanceByLot["GP-26Q3"];
    const q4 = f.census.balanceByLot["GP-26Q4"];
    c.expect(1, f.census.exchanges, "facts.census.exchanges");
    c.expect(2, q2, "BAL-01 readings in GP-26Q2");
    c.expect(3, q3, "BAL-01 readings in GP-26Q3");
    c.expect(4, q2, "BAL-01 readings in GP-26Q2");
    c.expect(5, q4, "BAL-01 readings in GP-26Q4");
    c.expect(6, q3, "BAL-01 readings in GP-26Q3");
    c.expect(7, q4, "BAL-01 readings in GP-26Q4");
  });
  add("readme-category-same-verdicts", /\b(\d+) exchanges keep the same individual verdicts\b/g, (m, c) => c.expect(1, f.census.categories["Same individual verdicts"], "facts.census.categories"));
  add("readme-category-same-flags", /\b(\d+) keep the same flagged IDs with different verdicts\b/g, (m, c) => c.expect(1, f.census.categories["Same flagged IDs, different verdicts"], "facts.census.categories"));
  add("readme-category-same-customers", /\b(\d+) change which flagged IDs require review while shipped customers stay the same\b/g, (m, c) => c.expect(1, f.census.differentFlaggedIdsSameCustomers, "facts.census.differentFlaggedIdsSameCustomers"));
  add("readme-review-total", /\bIn total, (\d+) exchanges \((\d+) \+ (\d+)\) change which measurements require review\b/g, (m, c) => {
    c.expect(1, f.census.flaggedChanged, "facts.census.flaggedChanged");
    c.expect(2, f.census.differentFlaggedIdsSameCustomers, "facts.census.differentFlaggedIdsSameCustomers");
    c.expect(3, f.census.differentShippedCustomers, "facts.census.differentShippedCustomers");
  });
  add("readme-all-exchanges-keep", /\ball (\d+) keep the totals\b/g, (m, c) => c.expect(1, f.census.exchanges, "facts.census.exchanges"));
  add("readme-lifecycle-runs-sentence", /exchange: (\d+) runs\./g, (m, c) => c.expect(1, r.lifecycle.runs, "census exchanges times two action orders"));
  add("readme-lifecycle-completed", /\b(\d+) of (\d+) runs completed\b/g, (m, c) => {
    c.expect(1, r.lifecycle.runs, "census exchanges times two action orders");
    c.expect(2, r.lifecycle.runs, "census exchanges times two action orders");
  });
  add("readme-lifecycle-stale-blocked", /\brefused in (\d+) of (\d+) runs while the original approval was stale\b/g, (m, c) => {
    c.expect(1, r.lifecycle.runs, "census exchanges times two action orders");
    c.expect(2, r.lifecycle.runs, "census exchanges times two action orders");
  });
  add("readme-lifecycle-hold-blocked", /\band in (\d+) of (\d+) after the hold was repaired without approval\b/g, (m, c) => {
    c.expect(1, r.lifecycle.runs, "census exchanges times two action orders");
    c.expect(2, r.lifecycle.runs, "census exchanges times two action orders");
  });
  add("readme-lifecycle-renewed", /\bsucceeded in (\d+) of (\d+) runs after a second person renewed approval\b/g, (m, c) => {
    c.expect(1, r.lifecycle.runs, "census exchanges times two action orders");
    c.expect(2, r.lifecycle.runs, "census exchanges times two action orders");
  });
  add("readme-lifecycle-order-withdrawals", /\baccepted in (\d+) of (\d+) runs and refused in (\d+) of (\d+) runs in each action order\b/g, (m, c) => {
    c.expect(1, r.lifecycle.accepted, "census accepted withdrawal predicate");
    c.expect(2, r.lifecycle.exchanges, "facts.census.exchanges");
    c.expect(3, r.lifecycle.refused, "census exchanges minus accepted withdrawals");
    c.expect(4, r.lifecycle.exchanges, "facts.census.exchanges");
  });
  add("readme-lifecycle-totals", /\b(\d+) accepted and (\d+) refused across the (\d+) runs\b/g, (m, c) => {
    c.expect(1, r.lifecycle.acceptedRuns, "accepted withdrawals across both action orders");
    c.expect(2, r.lifecycle.refusedRuns, "refused withdrawals across both action orders");
    c.expect(3, r.lifecycle.runs, "census exchanges times two action orders");
  });
  add("readme-lifecycle-solo-runs", /\((\d+) of the (\d+) exchange pairs, (\d+) of the (\d+) lifecycle runs\)/g, (m, c) => {
    c.expect(1, r.lifecycle.solo, "facts.census.designatedSolo");
    c.expect(2, r.lifecycle.exchanges, "facts.census.exchanges");
    c.expect(3, r.lifecycle.solo * 2, "solo exchange runs across both action orders");
    c.expect(4, r.lifecycle.runs, "census exchanges times two action orders");
  });
  add("readme-other-exchange-pairs", /\bother (\d+) exchange pairs\b/g, (m, c) => c.expect(1, r.lifecycle.holders, "facts.census.exchanges - designatedSolo"));
  add("readme-declared-holder-exchanges", /refused \(([\d,]+) exchanges\); the one designated solo exchange/g, (m, c) => c.expect(1, r.lifecycle.holders, "facts.census.exchanges - designatedSolo"));
  add("word-one-designated-solo", /\b(one) designated solo exchange\b/gi, (m, c) => c.expectWord(1, r.lifecycle.solo, "facts.census.designatedSolo"));
  add("readme-lifecycle-table", /(\d+) of (\d+) lifecycle runs; pass (\d+), fail (\d+)/g, (m, c) => {
    c.expect(1, r.lifecycle.runs, "census exchanges times two action orders");
    c.expect(2, r.lifecycle.runs, "census exchanges times two action orders");
    if (ledger?.lifecycle) {
      c.expect(3, ledger.lifecycle[2], "recorded claims ledger lifecycle pass count");
      c.expect(4, ledger.lifecycle[3], "recorded claims ledger lifecycle fail count");
    } else {
      c.expect(3, 1, "one lifecycle test");
      c.expect(4, 0, "no failed lifecycle tests");
    }
  });
  add("readme-recovery-sequences", /\bexecuted (\d+) sequences: (\d+) randomized recovery sequences plus (\d+) directed claim-insert variants\b/g, (m, c) => {
    c.expect(1, r.recoveryTotal, "SEQUENCE_COUNT plus DIRECTED_VARIANTS");
    c.expect(2, r.sequenceCount, "SEQUENCE_COUNT");
    c.expect(3, r.directedVariants, "DIRECTED_VARIANTS");
  });
  add("readme-recovery-shape", /\b\((\d+) from empty setup, (\d+) from a prepared lab, (\d+) directed\)\b/g, (m, c) => {
    if (!ledger?.fuzz) { for (let group = 1; group <= 3; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.fuzz[1], "recorded claims ledger empty-setup sequences");
    c.expect(2, ledger.fuzz[2], "recorded claims ledger prepared-lab sequences");
    c.expect(3, ledger.fuzz[3], "recorded claims ledger directed sequences");
  });
  add("readme-recovery-run", /\bacross (\d+) workers, with ([\d,]+) operations and (\d+) injected faults\b/g, (m, c) => {
    if (!ledger?.fuzz) { for (let group = 1; group <= 3; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.fuzz[4], "recorded claims ledger recovery workers");
    c.expect(2, ledger.fuzz[5], "recorded claims ledger recovery operations");
    c.expect(3, ledger.fuzz[6], "recorded claims ledger recovery injected faults");
  });
  add("readme-forge-test-counts", /\b([\d,]+) tests in (\d+) suites; ([\d,]+) pass, (\d+) fail, (\d+) skipped\b/g, (m, c) => {
    if (!ledger?.forge) { for (let group = 1; group <= 5; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.forge[0], "recorded claims ledger forge tests");
    c.expect(2, ledger.forge[1], "recorded claims ledger forge suites");
    c.expect(3, ledger.forge[2], "recorded claims ledger forge pass");
    c.expect(4, ledger.forge[3], "recorded claims ledger forge fail");
    c.expect(5, ledger.forge[4], "recorded claims ledger forge skipped");
  });
  add("readme-rehearsal-test-counts", /\b([\d,]+) tests; ([\d,]+) pass, (\d+) fail\b/g, (m, c) => {
    if (!ledger?.rehearsal) { for (let group = 1; group <= 3; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.rehearsal[0], "recorded claims ledger rehearsal tests");
    c.expect(2, ledger.rehearsal[1], "recorded claims ledger rehearsal pass");
    c.expect(3, ledger.rehearsal[2], "recorded claims ledger rehearsal fail");
  });
  add("readme-bench-test-counts", /\b([\d,]+) tests in (\d+) suites; ([\d,]+) pass, (\d+) fail\b/g, (m, c) => {
    if (!ledger?.bench) { for (let group = 1; group <= 4; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.bench[0], "recorded claims ledger bench tests");
    c.expect(2, ledger.bench[1], "recorded claims ledger bench suites");
    c.expect(3, ledger.bench[2], "recorded claims ledger bench pass");
    c.expect(4, ledger.bench[3], "recorded claims ledger bench fail");
  });
  add("readme-notice-counts", /\bexit (\d+); (\d+) Forge \+ (\d+) bench-bridge runtime entries \+ (\d+) browser helper packages; (\d+) retained texts\b/g, (m, c) => {
    if (!ledger?.notice) { for (let group = 1; group <= 5; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.notice[0], "recorded claims ledger notice exit");
    c.expect(2, ledger.notice[1], "recorded claims ledger notice Forge entries");
    c.expect(3, ledger.notice[2], "recorded claims ledger notice bench entries");
    c.expect(4, ledger.notice[3], "recorded claims ledger notice browser helper packages");
    c.expect(5, ledger.notice[4], "recorded claims ledger notice retained texts");
  });
  add("readme-static-test-counts", /\b([\d,]+) across the (\d+) default files \(([\d,]+) backend plus (\d+) UI calls\); the separate lifecycle file adds one call, ([\d,]+) across (\d+) files\b/g, (m, c) => {
    if (!ledger?.static) { for (let group = 1; group <= 6; group += 1) c.violation("recorded test-count ledger is missing"); return; }
    c.expect(1, ledger.static[0], "recorded claims ledger static test calls");
    c.expect(2, ledger.static[1], "recorded claims ledger default files");
    c.expect(3, ledger.static[2], "recorded claims ledger backend calls");
    c.expect(4, ledger.static[3], "recorded claims ledger UI calls");
    c.expect(5, ledger.static[4], "recorded claims ledger static calls with lifecycle");
    c.expect(6, ledger.static[5], "recorded claims ledger files with lifecycle");
  });
  add("readme-earlier-receipt", /\b([\d,]+) passing Forge tests\b/g, (m, c) => {
    const checklist = reader.exists("docs/release/checklist.md") ? reader.read("docs/release/checklist.md") : "";
    const recorded = checklist.match(/forge `npm test` (\d+) pass/);
    c.expect(1, recorded ? Number(recorded[1]) : undefined, "recorded reference: docs/release/checklist.md historical pass count", { reference: true });
  });

  add("hero-figures", /Hero figures unchanged: (\d+), (\d+), (\d+) \/ (\d+) \/ (\d+), (\d+)/g, (m, c) => {
    c.expect(1, f.sample.measurements, "facts.sample.measurements");
    c.expect(2, f.sample.inScope, "facts.sample.inScope");
    c.expect(3, f.sample.stillConform, "facts.sample.stillConform");
    c.expect(4, f.sample.nowFail, "facts.sample.nowFail");
    c.expect(5, f.sample.indeterminate, "facts.sample.indeterminate");
    c.expect(6, f.sample.requireReview, "facts.sample.requireReview");
  });

  // UI import button and CSV extraction lines.
  add("import-measurements", /\bImport (\d+) measurements\b/g, (m, c) => c.expect(1, MASS_V3_CORRECTIONS.length, "MASS_V3_CORRECTIONS.length"));
  add("measurements-ready-import", /\b(\d+) measurements ready to import\b/g, (m, c) => c.expect(1, MASS_V3_CORRECTIONS.length, "MASS_V3_CORRECTIONS.length"));
  add("csv-data-rows", /\b(\d+) data rows\b/g, (m, c) => c.expect(1, r.exportFacts.extractionDataRows, "original-export.csv extraction rows"));
  add("csv-three-lines", /\b(three) lines\b/gi, (m, c) => c.expectWord(1, r.exportFacts.extractionLineCount, "original-export.csv extraction lines"));

  // Per-lot review changes.
  add("q2-review-change", /\bGP-26Q2[^.\n]{0,25}?(\d+) to (\d+)\b/g, (m, c) => {
    c.expect(1, f.sample.lotReview["GP-26Q2"], "facts.sample.lotReview.GP-26Q2");
    c.expect(2, f.corrected.lotReview["GP-26Q2"], "facts.corrected.lotReview.GP-26Q2");
  });
  add("q4-review-change", /\bGP-26Q4[^.\n]{0,25}?(\d+) to (\d+)\b/g, (m, c) => {
    c.expect(1, f.sample.lotReview["GP-26Q4"], "facts.sample.lotReview.GP-26Q4");
    c.expect(2, f.corrected.lotReview["GP-26Q4"], "facts.corrected.lotReview.GP-26Q4");
  });
  add("q4-gains-failure", /\bGP-26Q4 gains a failure \((\d+) to (\d+) results needing review\)/g, (m, c) => {
    c.expect(1, f.sample.lotReview["GP-26Q4"], "facts.sample.lotReview.GP-26Q4");
    c.expect(2, f.corrected.lotReview["GP-26Q4"], "facts.corrected.lotReview.GP-26Q4");
  });
  add("q4-gains-goes", /\bGP-26Q4 gains a failure and goes from (\d+) to (\d+) results needing review\b/g, (m, c) => {
    c.expect(1, f.sample.lotReview["GP-26Q4"], "facts.sample.lotReview.GP-26Q4");
    c.expect(2, f.corrected.lotReview["GP-26Q4"], "facts.corrected.lotReview.GP-26Q4");
  });
  add("q2-review-count", /\breview count goes from (\d+) to (\d+)\b/g, (m, c) => {
    c.expect(1, f.sample.lotReview["GP-26Q2"], "facts.sample.lotReview.GP-26Q2");
    c.expect(2, f.corrected.lotReview["GP-26Q2"], "facts.corrected.lotReview.GP-26Q2");
  });
  add("q2-drops", /\*\*GP-26Q2\*\* drops from (\d+) result requiring review to (\d+)/g, (m, c) => {
    c.expect(1, f.sample.lotReview["GP-26Q2"], "facts.sample.lotReview.GP-26Q2");
    c.expect(2, f.corrected.lotReview["GP-26Q2"], "facts.corrected.lotReview.GP-26Q2");
  });
  add("q3-still", /\*\*GP-26Q3\*\*[^.\n]{0,40}?(\d+) results requiring review\b/g, (m, c) => c.expect(1, f.corrected.lotReview["GP-26Q3"], "facts.corrected.lotReview.GP-26Q3"));

  // Thermal per-lot flagged counts and records.
  add("thermal-lot-counts", /\b(ST-2608|ST-2609|ST-2610) has (\d+)\b/g, (m, c) => c.expect(2, f.thermal.flaggedByLot[m[1]], `facts.thermal.flaggedByLot.${m[1]}`));
  add("thermal-records", /(?<!Test )(\d+)\s+records\b/g, (m, c) => c.expect(1, f.thermal.records, "facts.thermal.records"));
  add("thermal-records-13", /\b(\d+)\s+sample records ready\b/g, (m, c) => c.expect(1, f.thermal.records, "facts.thermal.records"));
  add("thermal-pinned-conform", /\b(\d+)\s+readings\s+conform\b/g, (m, c) => c.expect(1, f.thermal.pinnedStillConform, "facts.thermal.pinnedStillConform"));
  add("thermal-readings", /(?<![A-Za-z0-9-])(\d+)\s+readings\b/g, (m, c) => {
    const around = c.text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 50);
    if (/June adjustment|exchange census/i.test(around)) {
      c.expect(1, f.census.balanceReadings, "facts.census.balanceReadings");
    } else {
      c.expect(1, f.thermal.measurements, "facts.thermal.measurements");
    }
  });

  // Live staging receipts.
  add("live-warm", /\babout (\d+) seconds after Jira rendered\b/g, (m, c) => c.expect(1, r.receipts["R7-warm-panel-load"]?.seconds, "receipt R7-warm-panel-load"));
  add("live-minutes", /\b(two) minutes\b/gi, (m, c) => {
    const around = c.text.slice(Math.max(0, m.index - 120), m.index + m[0].length + 80);
    const id = /step 4/i.test(around) ? "R2-walkthrough-step4" : "R1-first-open-retry";
    c.expectWord(1, r.receipts[id]?.minutes, `receipt ${id}`);
  });

  // Retry, timer and timeout values.
  add("slow-up-to", /\bup to (\d+) seconds\b/g, (m, c) => c.expect(1, r.retries.slowUpTo, "App.tsx slow-load sentence"));
  add("slow-after", /\b(?:after|at|before) (\d+) seconds\b/g, (m, c) => c.expect(1, r.retries.slowSeconds, "App.tsx slow timer"));
  add("slow-hyphen", /\b(\d+)-second slow-load\b/g, (m, c) => c.expect(1, r.retries.slowSeconds, "App.tsx slow timer"));
  add("error-delays", /\bat (\d+) and (\d+) seconds\b/g, (m, c) => {
    c.expect(1, r.retries.errorDelays[0], "PANEL_RETRY_DELAYS error delay 1");
    c.expect(2, r.retries.errorDelays[1], "PANEL_RETRY_DELAYS error delay 2");
  });
  add("busy-delays", /\bat (\d+), (\d+) and (\d+) seconds\b/g, (m, c) => {
    c.expect(1, r.retries.busyDelays[0], "PANEL_RETRY_DELAYS busy delay 1");
    c.expect(2, r.retries.busyDelays[1], "PANEL_RETRY_DELAYS busy delay 2");
    c.expect(3, r.retries.busyDelays[2], "PANEL_RETRY_DELAYS busy delay 3");
  });
  add("graph-timeout", /\b(\d+) s timeout\b/g, (m, c) => c.expect(1, r.adminWaits.graphTimeoutSeconds, "forge/static/admin.ts graph timeout"));
  add("status-lines-cap", /\bper line, up to (\d+)\b/g, (m, c) => c.expect(1, r.statusLinesCap, "forge/static/index.html status line cap"));

  // Lifecycle and recovery values.
  add("lifecycle-runs", /\b(\d+) runs? across both orders\b/g, (m, c) => c.expect(1, r.lifecycle.runs, "census exchanges times two action orders"));
  add("lifecycle-holders", /\b(\d+) human holders\b/g, (m, c) => c.expect(1, r.lifecycle.holders, "facts.census.exchanges - designatedSolo"));
  add("lifecycle-subsequent", /\ball (\d+) subsequent release attempts\b/g, (m, c) => c.expect(1, r.lifecycle.exchanges, "facts.census.exchanges"));
  add("lifecycle-solo", /\b(\d+) designated solo exchange\b/g, (m, c) => c.expect(1, r.lifecycle.solo, "facts.census.designatedSolo"));
  add("recovery-sequences", /\b(\d+) randomized (?:local )?(?:recovery )?sequences\b/g, (m, c) => {
    if (c.isCovered(1)) return;
    c.expect(1, r.sequenceCount, "SEQUENCE_COUNT");
  });

  // Census families.
  add("census-of", /\b(?:Of|of|All|all|those|Those)\s+(\d+)\s+exchanges?\b/g, (m, c) => c.expect(1, f.census.exchanges, "facts.census.exchanges"));
  add("census-exchanges-verb", /\b(\d+)\s+exchanges?\s+(?:preserve|keep|made)\s+(?:every\s+verdict|the\s+verdict\s+totals|the\s+totals|the\s+original\s+approval\s+stale)\b/g, (m, c) => c.expect(1, f.census.exchanges, "facts.census.exchanges"));
  add("census-hyphen", /\b(\d+)-exchange\b/g, (m, c) => c.expect(1, f.census.exchanges, "facts.census.exchanges"));
  add("census-cross-lot", /\ball (\d+)\s+cross-lot exchanges\b/g, (m, c) => c.expect(1, f.census.exchanges, "facts.census.exchanges"));
  add("census-of-those", /\bOf those (\d+),/g, (m, c) => c.expect(1, f.census.exchanges, "facts.census.exchanges"));
  add("census-keep-verdict", /\b(\d+)\s+keep\s+every\s+(?:individual\s+)?verdict\b/g, (m, c) => c.expect(1, f.census.categories["Same individual verdicts"], "facts.census.categories"));
  add("census-change-flagged", /\b(\d+)\s+change\s+which\s+readings?\s+are\s+flagged\b/g, (m, c) => {
    const around = c.text.slice(m.index, m.index + 110);
    const expected = /but keep the same shipped customers/i.test(around)
      ? f.census.differentFlaggedIdsSameCustomers
      : f.census.flaggedChanged;
    c.expect(1, expected, /but keep the same shipped customers/i.test(around) ? "facts.census.differentFlaggedIdsSameCustomers" : "facts.census.flaggedChanged");
  });
  add("census-change-flagged-short", /\b(\d+)\s+change\s+flagged\s+readings\b/g, (m, c) => c.expect(1, f.census.flaggedChanged, "facts.census.flaggedChanged"));
  add("census-change-shipped", /\b(\d+)\s+change\s+(?:which\s+shipped\s+customers(?:\s+need\s+review)?|the\s+shipped\s+customer\s+list)\b/g, (m, c) => c.expect(1, f.census.customersChanged, "facts.census.customersChanged"));
  add("census-change-verdicts", /\b(\d+)\s+change\s+verdicts\s+with\s+the\s+same\s+flagged\s+identities\b/g, (m, c) => c.expect(1, f.census.categories["Same flagged IDs, different verdicts"], "facts.census.categories"));
  add("census-included", /\b(\d+)\s+(?:are\s+)?included\s+in\s+the\s+(\d+)\b/g, (m, c) => {
    c.expect(1, f.census.customersChanged, "facts.census.customersChanged");
    c.expect(2, f.census.flaggedChanged, "facts.census.flaggedChanged");
  });
  add("census-that-change", /\b(\d+)\s+that\s+change\s+which\s+readings?\s+are\s+flagged\b/g, (m, c) => c.expect(1, f.census.flaggedChanged, "facts.census.flaggedChanged"));
  add("census-balance-readings", /(?<![A-Za-z0-9-])(\d+)\s+readings from the June adjustment\b/g, (m, c) => c.expect(1, f.census.balanceReadings, "facts.census.balanceReadings"));

  // Baseline, corrected and preview families.
  add("figures-measurements", /\b(\d+)\s+measurements\b/g, (m, c) => {
    const before = c.text.slice(Math.max(0, m.index - 25), m.index);
    const after = c.text.slice(m.index, m.index + 55);
    if (/\*{0,2}Import\s*$|ready to import/i.test(before) || /^\d+\s+measurements\s+(?:\*{0,2}ready|ready to import)/i.test(after)) return;
    const expected = /^\d+\s+measurements\s+in scope\b/i.test(after) ? f.sample.inScope : f.sample.measurements;
    c.expect(1, expected, /^\d+\s+measurements\s+in scope\b/i.test(after) ? "facts.sample.inScope" : "facts.sample.measurements");
  });
  add("figures-in-scope", /\b(\d+)\s+in scope\b/g, (m, c) => c.expect(1, f.sample.inScope, "facts.sample.inScope"));
  add("figures-in-scope-readings", /\b(\d+)\s+in-scope (?:BAL-01 )?readings\b/g, (m, c) => c.expect(1, f.sample.reviewScope.blanket.measurements, "facts.sample.reviewScope.blanket.measurements"));
  add("figures-reference-rows", /\b(\d+)\s+of\s+(\d+)\s+(?:engine\s+|matching\s+)?reference rows\b/g, (m, c) => {
    c.expect(1, f.sample.measurements, "facts.sample.measurements");
    c.expect(2, f.sample.measurements, "facts.sample.measurements");
  });
  add("figures-conform", /\b(\d+)\s+(?:still\s+)?conform(?:s|ing)?\b/g, (m, c) => {
    const after = c.text.slice(m.index, m.index + 70);
    const thermal = /4\s+(?:failing|now fail).*?(?:7\s+indeterminate|none indeterminate)/is.test(after);
    const expected = thermal ? (/none indeterminate/i.test(after) ? f.thermal.stillConform : f.julyPreview.stillConform) : f.sample.stillConform;
    const proof = thermal ? (/none indeterminate/i.test(after) ? "facts.thermal.stillConform" : "facts.julyPreview.stillConform") : "facts.sample.stillConform";
    c.expect(1, expected, proof);
  });
  add("figures-fail", /\b(\d+)\s+(?:now\s+)?fail(?:s|ing)?\b/g, (m, c) => {
    if (c.isCovered(1)) return;
    const after = c.text.slice(m.index, m.index + 70);
    const before = c.text.slice(Math.max(0, m.index - 35), m.index);
    if (/pass[, ]+\s*$/i.test(before) || /^\s*(?:fail,\s*\d+\s+skipped|tests? in)/i.test(after)) { c.cover(1); return; }
    let expected = f.sample.nowFail;
    let proof = "facts.sample.nowFail";
    if (/none indeterminate/i.test(after)) { expected = f.thermal.nowFail; proof = "facts.thermal.nowFail"; }
    else if (/(?:54\s+conform|7\s+indeterminate)/i.test(after) || /54\s+conforming[^.]*$/i.test(before)) { expected = f.julyPreview.nowFail; proof = "facts.julyPreview.nowFail"; }
    c.expect(1, expected, proof);
  });
  add("figures-indeterminate", /\b(\d+)\s+indeterminate\b/g, (m, c) => {
    const around = c.text.slice(Math.max(0, m.index - 35), m.index + 55);
    const july = /54\s+conform|4\s+(?:failing|now fail)/i.test(around);
    c.expect(1, july ? f.julyPreview.indeterminate : f.sample.indeterminate, july ? "facts.julyPreview.indeterminate" : "facts.sample.indeterminate");
  });
  add("figures-require-review-that", /\b(\d+)\s+(?:results?|readings?)\s+that\s+(?:need|require)\s+review\b/g, (m, c) => c.expect(1, f.sample.requireReview, "facts.sample.requireReview"));
  add("figures-require-review", /\b(\d+)\s+(?:results?\s+|measurements?\s+|readings?\s+)?(?:still\s+)?(?:need(?:s|ing)?|requir(?:e|es|ing))\s+review\b/gi, (m, c) => {
    const beforeRaw = c.text.slice(Math.max(0, m.index - 160), m.index);
    const sentenceStart = Math.max(beforeRaw.lastIndexOf(". "), beforeRaw.lastIndexOf(".\n"), beforeRaw.lastIndexOf("? "), beforeRaw.lastIndexOf("! "));
    const before = sentenceStart >= 0 ? beforeRaw.slice(sentenceStart + 2) : beforeRaw;
    const afterRaw = c.text.slice(m.index, m.index + m[0].length + 120);
    const sentenceEnd = afterRaw.search(/[.!?]\s/);
    const after = sentenceEnd >= 0 ? afterRaw.slice(0, sentenceEnd + 1) : afterRaw;
    const around = before + after;
    let expected = f.sample.requireReview;
    let proof = "facts.sample.requireReview";
    if (/21\s+still\s+conform|4\s+now\s+fail|REF-PRT|thermal/i.test(around)) { expected = f.thermal.requireReview; proof = "facts.thermal.requireReview"; }
    else if (/14\s+July|July|54\s+conform|4\s+failing|7\s+indeterminate/i.test(around)) { expected = f.julyPreview.requireReview; proof = "facts.julyPreview.requireReview"; }
    c.expect(1, expected, proof);
  });
  add("figures-results-across", /\b(\d+)\s+results across (?:three|two) lots\b/g, (m, c) => c.expect(1, f.sample.requireReview, "facts.sample.requireReview"));
  add("figures-triple", /\b(\d+)\s*\/\s*(\d+)\s*\/\s*(\d+)\b/g, (m, c) => {
    const around = c.text.slice(Math.max(0, m.index - 90), m.index + m[0].length + 90);
    if (/Old sample values|README\.md:70-72/.test(around)) { c.cover(1); c.cover(2); c.cover(3); return; }
    if (c.isCovered(1) && c.isCovered(2) && c.isCovered(3)) return;
    let expected;
    let proof;
    if (/\b(?:totals?\s+stay|keeps?\s+(?:the\s+)?totals?|restores|baseline|corrected\s+export|needing\s+review|\d+\s+measurements?)\b/i.test(around)) {
      expected = [f.sample.stillConform, f.sample.nowFail, f.sample.indeterminate];
      proof = "facts.sample counts";
    } else if (/\b(?:previews?|july)\b/i.test(around)) {
      expected = [f.julyPreview.stillConform, f.julyPreview.nowFail, f.julyPreview.indeterminate];
      proof = "facts.julyPreview counts";
    } else if (/\b(?:census|cross-lot)\b/i.test(around)) {
      expected = [f.census.exchanges, f.census.flaggedChanged, f.census.customersChanged];
      proof = "facts.census totals";
    } else {
      c.violation("slash triple has no named computed triple context");
      c.cover(1); c.cover(2); c.cover(3);
      return;
    }
    c.expect(1, expected[0], proof);
    c.expect(2, expected[1], proof);
    c.expect(3, expected[2], proof);
  });

  // Scope and word counts tied to fixture values.
  add("scope-blanket-lots", /\b(four) lots\b/gi, (m, c) => c.expectWord(1, f.sample.reviewScope.blanket.lots, "facts.sample.reviewScope.blanket.lots"));
  add("scope-evidence-lots", /\b(three) lots\b/gi, (m, c) => {
    const around = sentenceAround(c.text, m.index, m[0].length);
    if (/blanket|65 in-scope/i.test(around)) c.expectWord(1, f.sample.reviewScope.blanket.lots, "facts.sample.reviewScope.blanket.lots");
    else c.expectWord(1, f.sample.reviewScope.evidenceDirected.lots, "facts.sample.reviewScope.evidenceDirected.lots");
  });
  add("scope-corrected-lots", /\b(two) lots\b/gi, (m, c) => {
    const around = sentenceAround(c.text, m.index, m[0].length);
    const corrected = /After correction|now across|corrected export/i.test(around);
    const blanket = /blanket|65 in-scope/i.test(around);
    if (corrected) c.expectWord(1, f.corrected.reviewScope.evidenceDirected.lots, "facts.corrected.reviewScope.evidenceDirected.lots");
    else if (blanket) c.expectWord(1, f.sample.reviewScope.blanket.lots, "facts.sample.reviewScope.blanket.lots");
    else c.expectWord(1, f.sample.reviewScope.evidenceDirected.lots, "facts.sample.reviewScope.evidenceDirected.lots");
  });
  add("scope-blanket-customers", /\b(three) shipped customers\b/gi, (m, c) => c.expectWord(1, f.sample.reviewScope.blanket.shippedCustomers, "facts.sample.reviewScope.blanket.shippedCustomers"));
  add("scope-evidence-customers", /\b(two) shipped customers\b/gi, (m, c) => {
    const around = sentenceAround(c.text, m.index, m[0].length);
    const corrected = /After correction|now across|corrected export/i.test(around);
    const blanket = /blanket|65 in-scope|four lots/i.test(around);
    if (corrected) c.expectWord(1, f.corrected.reviewScope.evidenceDirected.shippedCustomers, "facts.corrected.reviewScope.evidenceDirected.shippedCustomers");
    else if (blanket) c.expectWord(1, f.sample.reviewScope.blanket.shippedCustomers, "facts.sample.reviewScope.blanket.shippedCustomers");
    else c.expectWord(1, f.sample.reviewScope.evidenceDirected.shippedCustomers, "facts.sample.reviewScope.evidenceDirected.shippedCustomers");
  });
  add("scope-corrected-customers", /\b(one) shipped customer\b/gi, (m, c) => c.expectWord(1, f.corrected.reviewScope.evidenceDirected.shippedCustomers, "facts.corrected.reviewScope.evidenceDirected.shippedCustomers"));
  add("word-two-readings", /\b(two) readings\b/gi, (m, c) => c.expectWord(1, MASS_V3_CORRECTIONS.length, "MASS_V3_CORRECTIONS.length"));
  add("word-two-rows", /\b(two) rows\b/gi, (m, c) => c.expectWord(1, r.exportFacts.extractionDataRows, "original-export.csv extraction rows"));
  add("word-four-steps", /\b(four) steps\b/gi, (m, c) => c.expectWord(1, r.guidedSteps, "forge/static/index.html rail-state count"));
  add("word-four-actions", /\b(four) actions\b/gi, (m, c) => c.expectWord(1, r.actionCount, "forge/manifest.yml action count"));
  add("word-four-tools", /\b(four) (?:GET )?tools\b/gi, (m, c) => c.expectWord(1, r.toolCount, "forge/manifest.yml MCP tool count"));
  add("word-three-tries", /\b(three) tries\b/gi, (m, c) => c.expectWord(1, r.adminWaits.unchangedTries, "forge/static/admin.ts unchanged === 3"));
  add("word-ten-waits", /\b(ten) cooldown waits\b/gi, (m, c) => c.expectWord(1, r.adminWaits.cooldownWaits, "forge/static/admin.ts cooldownWaits > 10"));
  add("word-three-attempts", /\b(three) attempts\b/gi, (m, c) => c.expectWord(1, r.retries.errorAttempts, "PANEL_RETRY_DELAYS error attempts"));
  add("word-four-attempts", /\b(four) attempts\b/gi, (m, c) => c.expectWord(1, r.retries.busyAttempts, "PANEL_RETRY_DELAYS busy attempts"));
  add("word-five-lots", /\b(five) lots\b/gi, (m, c) => c.expectWord(1, f.thermal.lots, "facts.thermal.lots"));
  add("word-three-instruments", /\b(three) instruments\b/gi, (m, c) => c.expectWord(1, f.thermal.instruments, "facts.thermal.instruments"));
  add("word-five-calibrations", /\b(five) calibrations\b/gi, (m, c) => c.expectWord(1, f.thermal.calibrations, "facts.thermal.calibrations"));
  add("word-five-minutes", /\b(five) minutes\b/gi, (m, c) => c.expectWord(1, r.reconcilerMinutes, "forge/manifest.yml reconcile trigger interval"));
  add("word-five-minute-reconciler", /\b(five)-minute reconciler\b/gi, (m, c) => c.expectWord(1, r.reconcilerMinutes, "forge/manifest.yml reconcile trigger interval"));
  add("word-two-checks", /\b(two) ice-point checks\b/gi, (m, c) => c.expectWord(1, f.thermal.iceChecks, "facts.thermal.iceChecks"));
  add("word-two-events", /\b(two) dated events\b/gi, (m, c) => c.expectWord(1, f.thermal.events, "facts.thermal.events"));
  add("word-one-failure", /\b(one) failure\b/gi, (m, c) => c.expectWord(1, f.corrected.lotReview["GP-26Q4"] - f.sample.lotReview["GP-26Q4"], "corrected GP-26Q4 review delta"));
  add("word-sixteen-review", /\b(Sixteen|sixteen)\s+(?:results?\s+)?(?:still\s+)?(?:need(?:s|ing)?|require|requiring)\s+review\b/g, (m, c) => c.expectWord(1, f.sample.requireReview, "facts.sample.requireReview"));
  add("word-sixteen-to-eleven", /\bsixteen\s+to\s+eleven\b/gi, (m, c) => {
    c.expectWord(1, f.sample.requireReview, "facts.sample.requireReview");
    c.expectWord(2, f.julyPreview.requireReview, "facts.julyPreview.requireReview");
  });
  add("word-sixteen-change-shipped", /\b(sixteen)\s+change which shipped customers need review\b/gi, (m, c) => c.expectWord(1, f.census.customersChanged, "facts.census.customersChanged"));
  add("word-at-most-eight", /\bat most (eight)\b/gi, (m, c) => c.expectWord(1, r.statusListCap, "forge/src/workflow.ts ordered.slice(0, 8)"));

  // Error-surface and panel snapshot values.
  add("error-sql", /\b(\d+)\s+SQL statements\b/g, (m, c) => c.expect(1, r.errorSurface.sql, "error-surface.test.ts sql"));
  add("error-jira", /\b(\d+)\s+Jira requests\b/g, (m, c) => c.expect(1, r.errorSurface.jira, "error-surface.test.ts jira"));
  add("error-app", /\b(\d+)\s+as the app\b/g, (m, c) => c.expect(1, r.errorSurface.appJira, "error-surface.test.ts appJira"));
  add("error-user", /\b(\d+)\s+as the user\b/g, (m, c) => c.expect(1, r.errorSurface.userJira, "error-surface.test.ts userJira"));
  add("error-mapped", /\b(\d+)\s+mapped authorization issue reads\b/g, (m, c) => c.expect(1, r.errorSurface.mapped, "error-surface.test.ts mappedIds"));
  add("error-waves", /\bthen (\d+) in waves of (\d+) and (\d+)\b/g, (m, c) => {
    c.expect(1, r.errorSurface.mapped - 1, "error-surface.test.ts mappedIds minus panel issue");
    c.expect(2, r.errorSurface.firstWaveSize, "error-surface.test.ts firstWave");
    c.expect(3, r.errorSurface.secondWaveSize, "error-surface.test.ts secondWave");
  });
  add("error-issue-reads", /\b(\d+)\s+panel issue reads\b/g, (m, c) => c.expect(1, r.errorSurface.issueReads, "error-surface.test.ts issueReads"));

  // Mass fixture values.
  add("mass-as-found", /\b(\d+)\s+mg high\b/g, (m, c) => c.expect(1, f.sample.asFound, "SAMPLES mass-v3 failure.asFound"));
  add("corrected-03", /\bGP-BAL01-03 becomes (\d+) mg\b/g, (m, c) => c.expect(1, r.exportFacts.corrected03, "corrected-export.csv GP-BAL01-03"));
  add("corrected-20", /\bGP-BAL01-20 becomes (\d+) mg\b/g, (m, c) => c.expect(1, r.exportFacts.corrected20, "corrected-export.csv GP-BAL01-20"));
  add("alternate-03", /\bGP-BAL01-03 carries (\d+) mg\b/g, (m, c) => c.expect(1, r.exportFacts.original17, "original-export.csv GP-BAL01-17 value"));
  add("alternate-17", /\bGP-BAL01-17 carries (\d+) mg\b/g, (m, c) => c.expect(1, r.exportFacts.original03, "original-export.csv GP-BAL01-03 value"));
  add("export-rows", /\b(\d+)-row export\b/g, (m, c) => c.expect(1, r.exportFacts.rows, "original-export.csv row count"));
  add("comparison-195", /\b(\d+)\s+row-scenario differences\b/g, (m, c) => {
    if (r.comparison.recordedDifferences !== r.comparison.rowScenarioDifferences) {
      c.violation("comparison.md recorded differences disagree with the fixture scope count");
    }
    c.expect(1, r.comparison.rowScenarioDifferences, "facts.sample.inScope * 3");
  });
  add("comparison-max", /\bmaximum absolute difference of ([0-9.]+) mg\b/g, (m, c) => c.expect(1, r.comparison.maxDifference, "comparison.md recorded maximum difference"));

  // Preview, pressure fixture and remaining word/number phrases.
  add("preview-falls", /\breview falls from (\d+) to (\d+)\b/g, (m, c) => {
    c.expect(1, f.sample.requireReview, "facts.sample.requireReview");
    c.expect(2, f.julyPreview.requireReview, "facts.julyPreview.requireReview");
  });
  add("preview-same-numbers", /\b(?:same |the same |previews? |takes? the review count from |count from )(\d+) to (\d+)(?: preview)?\b/g, (m, c) => {
    c.expect(1, f.sample.requireReview, "facts.sample.requireReview");
    c.expect(2, f.julyPreview.requireReview, "facts.julyPreview.requireReview");
  });
  add("preview-from-to", /\bfrom (\d+) to (\d+) preview\b/g, (m, c) => {
    c.expect(1, f.sample.requireReview, "facts.sample.requireReview");
    c.expect(2, f.julyPreview.requireReview, "facts.julyPreview.requireReview");
  });
  add("pressure-now-fails", /\b(\d+) under \*\*Now fails\*\*/g, (m, c) => c.expect(1, r.pressure.nowFail, "forge/test/case-format.test.ts pressure now fails"));
  add("pressure-still-conforms", /\b(\d+) under \*\*Still conforms\*\*/g, (m, c) => c.expect(1, r.pressure.stillConform, "forge/test/case-format.test.ts pressure still conforms"));
  add("census-change-need-review", /\b(\d+) change which readings? need review\b/g, (m, c) => c.expect(1, f.census.flaggedChanged, "facts.census.flaggedChanged"));
  add("slow-for-seconds", /\bfor (\d+) seconds\b/g, (m, c) => c.expect(1, r.retries.slowSeconds, "App.tsx slow timer"));
  add("slow-over-s", /\b(?:over|before) (\d+) s\b/g, (m, c) => c.expect(1, r.retries.slowSeconds, "App.tsx slow timer"));
  add("slow-second-timer-mark", /\b(\d+)-second (?:timer|mark)\b/g, (m, c) => c.expect(1, r.retries.slowSeconds, "App.tsx slow timer"));
  add("count-of-one", /\bcount of (\d+)\b/g, (m, c) => c.expect(1, r.singularCount, "forge/src/service.ts singular ternary"));
  add("word-one-shipped", /\b(one) shipped customer\b/gi, (m, c) => c.expectWord(1, f.corrected.reviewScope.evidenceDirected.shippedCustomers, "facts.corrected.reviewScope.evidenceDirected.shippedCustomers"));

  add("graph-candidate-one", /\b(\d+)\s+candidate(?: that direct links did not)?\b/g, (m, c) => c.expect(1, r.graphClueCount, "forge/test/service.test.ts graphOnly.length"));
  add("word-one-candidate", /\b(one) candidate\b/gi, (m, c) => c.expectWord(1, r.graphClueCount, "forge/test/service.test.ts graphOnly.length"));
  add("word-one-clue", /\b(one) clue\b/gi, (m, c) => c.expectWord(1, r.graphClueCount, "forge/test/service.test.ts graphOnly.length"));
  add("total-stays-eleven", /\btotal stays (\d+)\b/g, (m, c) => c.expect(1, f.julyPreview.requireReview, "facts.julyPreview.requireReview"));
  add("word-one-q4-result", /\bGP-26Q4 gains (one) result requiring review\b/gi, (m, c) => c.expectWord(1, f.corrected.lotReview["GP-26Q4"] - f.sample.lotReview["GP-26Q4"], "corrected GP-26Q4 review delta"));
  add("word-one-q2-baseline", /\bwhich has (one) result requiring review at baseline\b/gi, (m, c) => c.expectWord(1, f.sample.lotReview["GP-26Q2"], "facts.sample.lotReview.GP-26Q2"));
  add("preview-any-to-preview", /\b(\d+) to (\d+) preview\b/g, (m, c) => {
    c.expect(1, f.sample.requireReview, "facts.sample.requireReview");
    c.expect(2, f.julyPreview.requireReview, "facts.julyPreview.requireReview");
  });

  // Rovo, Graph and reference-only planning figures.
  add("rovo-questions", /\b(\d+) questions\b/g, (m, c) => c.expect(1, r.rovoQuestions, "rovo-eval.test.ts QUESTIONS count"));
  add("graph-cap", /\b(\d+)-(?:id|item) cap\b/g, (m, c) => c.expect(1, r.graphCap, "GRAPH_ITEMS"));
  add("checklist-audit", /\b(\d+)-point audit\b/g, (m, c) => c.expect(1, r.checklistAudit, "recorded reference: checklist.md audit heading", { reference: true }));
  add("manifest-cli", /\b(\d+\.\d+\.\d+)\b/g, (m, c) => {
    const value = m[1];
    if (value === r.manifestCliVersion || value === r.manifestSchemaVersion) {
      c.expect(1, value, value === r.manifestCliVersion ? "recorded reference: manifest-truth.md CLI version" : "recorded reference: manifest-truth.md schema version", { reference: true });
    } else {
      c.violation(`version ${value} is not the recorded CLI or schema version`);
    }
  });

  return rules;
}

function runNumberRules(docs, facts, runtime, reader, result) {
  const rules = buildNumberRules(facts, runtime, reader);
  const covered = new Set();
  const provenByKey = new Map();
  let totalTokens = 0;

  const processDoc = (doc) => {
    if (doc.json) return;
    const lines = numericLinesForDoc(doc);
    const text = lines.join("\n");
    const lineStarts = [];
    let offset = 0;
    for (const line of lines) { lineStarts.push(offset); offset += line.length + 1; }
    const lineForIndex = (index) => {
      let lo = 0, hi = lineStarts.length - 1, line = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (lineStarts[mid] <= index) { line = mid; lo = mid + 1; } else hi = mid - 1;
      }
      return line + 1;
    };
    for (const rule of rules) {
      const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`;
      const regex = new RegExp(rule.pattern.source, flags.includes("d") ? flags : `${flags}d`);
      for (const match of text.matchAll(regex)) {
        const ctx = {
          text,
          source: doc.label,
          match,
          violation(message) {
            result.violations.push({ kind: "number/rule", source: doc.label, line: lineForIndex(match.index), claim: match[0].slice(0, 160), message });
          },
          cover(group) {
            const indices = match.indices?.[group];
            if (!indices) return false;
            const key = `${doc.label}:${indices[0]}`;
            covered.add(key);
            return true;
          },
          isCovered(group) {
            const indices = match.indices?.[group];
            if (!indices) return true;
            return covered.has(`${doc.label}:${indices[0]}`);
          },
          expect(group, expected, proof, options = {}) {
            const indices = match.indices?.[group];
            if (!indices) return;
            const key = `${doc.label}:${indices[0]}`;
            if (covered.has(key)) return;
            covered.add(key);
            const raw = match[group];
            const value = Number(String(raw).replaceAll(",", ""));
            totalTokens += 1;
            const record = { kind: "number/count", source: doc.label, line: lineForIndex(indices[0]), claim: raw, proof };
            const isText = typeof expected === "string";
            if (expected === undefined || expected === null || (isText ? expected.length === 0 : !Number.isFinite(expected))) {
              result.violations.push({ ...record, message: `no runtime value available for proof ${proof}` });
              return;
            }
            if (isText ? raw !== expected : value !== expected) {
              result.violations.push({ ...record, message: `document says ${raw}, runtime value is ${expected} (${proof})` });
              return;
            }
            const dedupeKey = `${doc.label}:${indices[0]}:${raw}`;
            if (!provenByKey.has(dedupeKey)) {
              provenByKey.set(dedupeKey, record);
              if (options.reference) result.references.push(record);
              else result.proven.push(record);
            }
          },
          expectWord(group, expected, proof, options = {}) {
            const indices = match.indices?.[group];
            if (!indices) return;
            const key = `${doc.label}:${indices[0]}`;
            if (covered.has(key)) return;
            covered.add(key);
            const raw = match[group];
            const wordValue = WORD_VALUES.get(raw.toLowerCase()) ?? (raw.toLowerCase() === "one" ? "1" : undefined);
            const value = Number(wordValue);
            totalTokens += 1;
            const record = { kind: "number/count", source: doc.label, line: lineForIndex(indices[0]), claim: raw, proof };
            if (expected === undefined || expected === null || !Number.isFinite(expected)) {
              result.violations.push({ ...record, message: `no runtime value available for proof ${proof}` });
              return;
            }
            if (value !== expected) {
              result.violations.push({ ...record, message: `document word ${raw} means ${value}, runtime value is ${expected} (${proof})` });
              return;
            }
            const dedupeKey = `${doc.label}:${indices[0]}:${raw}`;
            if (!provenByKey.has(dedupeKey)) {
              provenByKey.set(dedupeKey, record);
              if (options.reference) result.references.push(record);
              else result.proven.push(record);
            }
          },
          expectString(group, expected, proof, options = {}) {
            const indices = match.indices?.[group];
            if (!indices) return;
            const key = `${doc.label}:${indices[0]}`;
            if (covered.has(key)) return;
            covered.add(key);
            const raw = match[group];
            totalTokens += 1;
            const record = { kind: "number/count", source: doc.label, line: lineForIndex(indices[0]), claim: raw, proof };
            if (expected === undefined || expected === null || expected.length === 0) {
              result.violations.push({ ...record, message: `no runtime value available for proof ${proof}` });
              return;
            }
            if (raw !== expected) {
              result.violations.push({ ...record, message: `document says ${raw}, runtime value is ${expected} (${proof})` });
              return;
            }
            const dedupeKey = `${doc.label}:${indices[0]}:${raw}`;
            if (!provenByKey.has(dedupeKey)) {
              provenByKey.set(dedupeKey, record);
              if (options.reference) result.references.push(record);
              else result.proven.push(record);
            }
          },
        };
        rule.handler(match, ctx);
      }
    }

    for (const [lineIndex, line] of lines.entries()) {
      const lineStart = lineStarts[lineIndex];
      for (const match of line.matchAll(NUMBER_TOKEN)) {
        if (!isQuantitativeNumber(line, match)) continue;
        const key = `${doc.label}:${lineStart + match.index}`;
        if (covered.has(key)) continue;
        result.violations.push({
          kind: "number/count",
          source: doc.label,
          line: lineIndex + 1,
          claim: match[1],
          message: `number ${match[1]} has no value comparison rule`,
        });
      }
      for (const token of wordNumberTokens(line)) {
        const key = `${doc.label}:${lineStart + token.index}`;
        if (covered.has(key)) continue;
        result.violations.push({
          kind: "number/count",
          source: doc.label,
          line: lineIndex + 1,
          claim: token.word,
          message: `word number ${token.word} has no value comparison rule`,
        });
      }
    }
  };
  for (const doc of docs) processDoc(doc);
  result.counts.numbers = provenByKey.size;
  result.counts.numberTokens = totalTokens;
}

function collectTestTitles(reader) {
  const files = collectFiles(reader, ["forge/test", "forge/ui/test"], { extensions: /\.test\.tsx?$/i });
  const titles = new Map();
  const disabled = new Map();
  for (const file of files) {
    const text = reader.read(file);
    const pattern = /\btest(?:\.(skip|todo|only))?\(\s*(?:"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`)\s*(?:,\s*(\{[^{}]*\}))?/g;
    for (const match of text.matchAll(pattern)) {
      const title = match[2] ?? match[3] ?? match[4];
      const modifier = match[1];
      const options = match[5] ?? "";
      const skipped = Boolean(modifier) || /\b(?:skip|todo|only)\s*:\s*true\b/.test(options);
      if (skipped) {
        if (!disabled.has(title)) disabled.set(title, file);
        continue;
      }
      if (!titles.has(title)) titles.set(title, file);
    }
  }
  return { titles, disabled };
}

function extractClaimNumbers(text) {
  const tokens = [];
  for (const match of text.matchAll(NUMBER_TOKEN)) {
    const raw = match[1];
    const before = text.slice(Math.max(0, match.index - 20), match.index);
    const after = text.slice(match.index + raw.length, match.index + raw.length + 20);
    if (/^20\d\d$/.test(raw)) continue;
    if (/(?:candidate|step)\s+$/i.test(before)) continue;
    if (/^\s*(?:July|June|May|April|March|February|January|August|September|October|November|December|Dec|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov)\b/i.test(after)) continue;
    if (/[↔]/.test(before.slice(-2) + after.slice(0, 2))) continue;
    if (/^\s*(?:st|nd|rd|th)\b/i.test(after)) continue;
    tokens.push({ index: match.index, value: Number(raw.replaceAll(",", "")), raw });
  }
  for (const token of wordNumberTokens(text)) {
    tokens.push({ index: token.index, value: Number(token.value), raw: token.word });
  }
  tokens.sort((left, right) => left.index - right.index);
  return tokens;
}

function keyClaimExpectedNumbers(key, facts, runtime) {
  const f = facts;
  const r = runtime;
  switch (key) {
    case "baseline":
      return [f.sample.measurements, f.sample.inScope, f.sample.stillConform, f.sample.nowFail, f.sample.indeterminate, f.sample.requireReview];
    case "correction":
      return [
        f.corrected.stillConform, f.corrected.nowFail, f.corrected.indeterminate, f.corrected.requireReview,
        f.sample.lotReview["GP-26Q2"], f.corrected.lotReview["GP-26Q2"],
        f.sample.lotReview["GP-26Q4"], f.corrected.lotReview["GP-26Q4"],
      ];
    case "july-preview":
      return [f.sample.requireReview, f.julyPreview.requireReview, f.julyPreview.stillConform, f.julyPreview.nowFail, f.julyPreview.indeterminate];
    case "census-totals":
      return [f.census.exchanges, f.census.categories["Same individual verdicts"], f.census.flaggedChanged, f.census.customersChanged];
    case "census-categories":
      return [f.census.flaggedChanged, f.census.differentFlaggedIdsSameCustomers, f.census.differentShippedCustomers, f.census.categories["Same flagged IDs, different verdicts"]];
    case "lifecycle":
      return [r.lifecycle.runs, r.lifecycle.runs, r.lifecycle.exchanges, r.lifecycle.acceptedRuns, r.lifecycle.refusedRuns, r.lifecycle.holders, r.lifecycle.solo];
    case "recovery":
      return [r.sequenceCount];
    case "thermal":
      return [
        f.thermal.measurements, f.thermal.stillConform, f.thermal.nowFail, f.thermal.requireReview,
        f.thermal.flaggedByLot["ST-2608"], f.thermal.flaggedByLot["ST-2609"], f.thermal.flaggedByLot["ST-2610"],
      ];
    case "thermal-pinned":
      return [f.thermal.pinnedStillConform];
    case "release-gate":
    case "second-person":
    case "fixture-hold":
    case "qa-group":
    case "reinstall":
    case "walkthrough":
    case "draft-notice":
      return [];
    case "panel-snapshot":
      return [r.errorSurface.sql, r.errorSurface.jira, r.errorSurface.appJira, r.errorSurface.userJira, r.errorSurface.mapped, r.errorSurface.issueReads];
    case "slow-load":
      return [r.retries.slowSeconds, r.retries.slowUpTo];
    case "retries":
      return [r.retries.errorAttempts, r.retries.errorDelays[0], r.retries.errorDelays[1]];
    case "graph-clue":
      return [r.graphClueCount];
    case "rovo-tools":
      return [r.actionCount, r.toolCount];
    case "rovo-questions":
      return [r.rovoQuestions];
    case "live-warm-load":
      return [r.receipts["R7-warm-panel-load"]?.seconds];
    case "live-first-open":
      return [r.receipts["R1-first-open-retry"]?.minutes];
    case "live-step4":
      return [r.receipts["R2-walkthrough-step4"]?.minutes];
    default:
      return null;
  }
}

const KEY_CLAIM_SPECS = new Map(Object.entries({
  baseline: {
    claim: "The mass-v3 sample has 71 measurements: 65 in scope, 49 conforming, 8 failing, 8 indeterminate and 16 needing review.",
    proof: "test: every figure in the table is recomputed from the engine",
  },
  correction: {
    claim: "The canonical correction swaps GP-BAL01-03 and GP-BAL01-20, keeps totals at 49 / 8 / 8 with 16 needing review, and moves GP-26Q2 from 1 to 0 and GP-26Q4 from 7 to 8, with shipped customers B and C becoming C.",
    proof: "test: every figure in the table is recomputed from the engine",
  },
  "july-preview": {
    claim: "The 14 July preview lowers review from 16 to 11, with 54 conforming, 4 failing and 7 indeterminate.",
    proof: "test: 14 July preview and saved onset both lower review from 16 to 11",
  },
  "census-totals": {
    claim: "Of 151 cross-lot BAL-01 exchanges, 97 keep every verdict, 52 change flagged readings and 16 change shipped customers.",
    proof: "test: the swap atlas totals are 151 cross-lot in-scope BAL-01 exchanges, 52 flagged-reading changes and 16 shipped-customer changes",
  },
  "census-categories": {
    claim: "The 52 split into 36 that change flagged readings while keeping the same shipped customers and 16 that change the shipped customer list; 2 change verdicts with the same flagged identities.",
    proof: "test: the swap atlas totals are 151 cross-lot in-scope BAL-01 exchanges, 52 flagged-reading changes and 16 shipped-customer changes",
  },
  lifecycle: {
    claim: "The swap lifecycle matrix completed 302 of 302 runs across all 151 exchanges; 32 withdrawals of Customer B's notice were accepted and 270 were refused; 150 human holders were refused self-approval and 1 designated solo exchange retained the fictional holder.",
    proof: "test: swap lifecycle: every eligible cross-lot BAL-01 exchange keeps the totals, stales the approval and separates withdrawal from release",
  },
  recovery: {
    claim: "Recovery fuzzing ran 300 randomized local sequences.",
    proof: "test: seeded interruption and recovery sequences keep release safety invariants",
  },
  thermal: {
    claim: "The thermal Look-back has 25 readings: 21 still conform, 4 now fail, none are indeterminate and 4 require review, with 2 in ST-2608, 1 in ST-2609 and 1 in ST-2610.",
    proof: "test: the thermal reference pins the computed counts and flagged readings",
  },
  "thermal-pinned": {
    claim: "With the 2 September deviation pinned, all 25 thermal readings conform and none need review.",
    proof: "test: the thermal reference pins the computed counts and flagged readings",
  },
  "release-gate": {
    claim: "The workflow validator refuses release while approval covers older evidence, and stale evidence invalidates approval.",
    proof: "test: the validator ignores erased markers, and stale evidence invalidates approval",
  },
  "second-person": {
    claim: "A person cannot approve their own hold; a real hold needs a different person.",
    proof: "test: a person still cannot approve their own hold, and the gate says why",
  },
  "fixture-hold": {
    claim: "A solo judge can approve the fictional technician's hold and release follows.",
    proof: "test: fixture hold: a solo judge approves the fictional technician's hold and release follows",
  },
  "qa-group": {
    claim: "With a QA approver group set, only a group member can approve release from the lot panel.",
    proof: "test: with a QA approver group set, only a group member can approve release from the lot panel",
  },
  reinstall: {
    claim: "On a cold reinstall, Done is refused when the item retains the hold property and allowed for the unheld twin.",
    proof: "test: cold reinstall refuses a retained hold property on Done and allows the unheld twin",
  },
  walkthrough: {
    claim: "The full walkthrough keeps every feature on one evidence identity from setup to clearing the July preview.",
    proof: "test: the full walkthrough keeps every feature on one evidence identity from setup to clearing the July preview",
  },
  "panel-snapshot": {
    claim: "A cold production panelSnapshot uses 56 SQL statements and 30 Jira requests: 15 as the app, 15 as the user, 11 mapped authorization reads and 14 panel issue reads.",
    proof: "test: one cold production-configured panelSnapshot stays pinned to 56 SQL and 30 Jira calls",
  },
  "slow-load": {
    claim: "After 8 seconds with no data, the slow-load status line reads the fixed on-screen message telling the user the first open after install or an update can take up to 30 seconds.",
    proof: "test: the slow-load line appears after 8 s with no data and disappears when data arrives",
  },
  retries: {
    claim: "A panel first open whose invoke rejects every time shows the fixed read sentence after three attempts, at 2 and 4 seconds.",
    proof: "test: a panel first open whose invoke rejects every time shows the fixed read sentence after three attempts",
  },
  "graph-clue": {
    claim: "Teamwork Graph finds exactly 1 dated two-hop clue that direct links do not.",
    proof: "test: R12 mass-v3 sample has exactly one dated two-hop clue that only Teamwork Graph finds",
  },
  "rovo-tools": {
    claim: "The native agent has 4 actions and MCP exposes the same 4 GET tools.",
    proof: "test: the native agent and MCP server share four GET tools and keep the app identity",
  },
  "rovo-questions": {
    claim: "The Rovo evaluation holds 34 judge questions.",
    proof: "test: decision summary, review scope and Rovo evaluation facts match the merged source",
  },
  "draft-notice": {
    claim: "A drafted customer notice carries the fixed human-review header and says the customer identity is held in protected Forge SQL for review in Look-back.",
    proof: "test: the third line keeps the redacted identity contract in every draft and no customer name appears",
  },
  "live-warm-load": {
    claim: "Measured on staging candidate 7, 19 Dec 2026, the warm panel load took about 5 seconds after Jira rendered.",
    proof: "receipt: R7-warm-panel-load",
  },
  "live-first-open": {
    claim: "Measured on staging candidate 1, 19 Dec 2026, first open needed several Retries over about 2 minutes.",
    proof: "receipt: R1-first-open-retry",
  },
  "live-step4": {
    claim: "Measured on staging candidate 2, 19 Dec 2026, an older build failed at the step 4 stop after about 2 minutes.",
    proof: "receipt: R2-walkthrough-step4",
  },
}));

function verifyKeyClaims(reader, facts, runtime, result) {
  if (!reader.exists(KEY_CLAIMS_PATH)) {
    result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, message: "key claims table is missing" });
    return;
  }
  const text = reader.read(KEY_CLAIMS_PATH);
  const { titles, disabled } = collectTestTitles(reader);
  const rows = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("|")) continue;
    if (/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(trimmed)) continue;
    const cells = trimmed.split("|").map((cell) => cell.trim());
    if (cells.length < 5) continue;
    const [, key, claim, proof] = cells;
    if (key === "Key" && claim === "Key claim") continue;
    rows.push({ line: index + 1, key, claim, proof });
  }
  if (rows.length < 18 || rows.length > 30) {
    result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, message: `expected about 20 rows, found ${rows.length}` });
  }
  const seenKeys = new Set();
  for (const row of rows) {
    if (seenKeys.has(row.key)) result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: "duplicate key" });
    seenKeys.add(row.key);
    result.counts.keyClaims += 1;
    const spec = KEY_CLAIM_SPECS.get(row.key);
    if (!spec) {
      result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: "unknown key id" });
      continue;
    }
    if (row.claim !== spec.claim) {
      result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: "claim wording does not match the approved wording for this key" });
    }
    if (row.proof !== spec.proof) {
      result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: `proof does not match the approved proof for this key: ${spec.proof}` });
    }
    const proofMatch = /^(test|receipt):\s*(.+)$/.exec(row.proof);
    if (!proofMatch) {
      result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: "proof must name a test title or a receipt id" });
      continue;
    }
    const [, proofKind, proofName] = proofMatch;
    if (proofKind === "test") {
      if (disabled.has(proofName)) {
        result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: `named test is skipped or disabled: ${proofName}` });
      } else if (!titles.has(proofName)) {
        result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: `named test title not found: ${proofName}` });
      } else {
        result.counts.tests += 1;
      }
    } else {
      const receipt = runtime.receipts[proofName];
      if (!receipt) {
        result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: `receipt id not found: ${proofName}` });
      } else {
        result.counts.receipts += 1;
        if (!/^Measured on staging\b/.test(row.claim)) {
          result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: "staging receipt claim must start with Measured on staging" });
        }
        if (!row.claim.includes(`candidate ${receipt.candidate}`)) {
          result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: `staging receipt claim does not name candidate ${receipt.candidate}` });
        }
      }
    }
    const expected = keyClaimExpectedNumbers(row.key, facts, runtime);
    if (expected === null) {
      result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, line: row.line, claim: row.key, message: "no runtime numeric check is defined for this key" });
      continue;
    }
    const tokens = extractClaimNumbers(row.claim);
    const values = tokens.map((token) => token.value);
    if (values.length !== expected.length || values.some((value, index) => value !== expected[index])) {
      result.violations.push({
        kind: "key-claims",
        source: KEY_CLAIMS_PATH,
        line: row.line,
        claim: row.key,
        message: `claim numbers [${values.join(", ")}] do not match runtime values [${expected.join(", ")}]`,
      });
    }
  }
  for (const key of KEY_CLAIM_SPECS.keys()) {
    if (!seenKeys.has(key)) {
      result.violations.push({ kind: "key-claims", source: KEY_CLAIMS_PATH, claim: key, message: `required key claim is missing: ${key}` });
    }
  }
}

function verifyFilmCopy(reader, facts, runtime, result) {
  if (!reader.exists("../film-kit/copy.json")) return;
  const copy = JSON.parse(reader.read("../film-kit/copy.json"));
  const cues = copy.srt.cues.map((cue) => cue.lines.join(" "));
  const values = new Map([
    ["two", 2], ["four", 4], ["eight", 8], ["eleven", 11], ["sixteen", 16],
    ["forty-nine", 49], ["fifty-two", 52], ["sixty-five", 65],
  ]);
  const wordPattern = ["two", "four", "eight", "eleven", "sixteen", "forty-nine", "fifty-two", "sixty-five"]
    .sort((left, right) => right.length - left.length).join("|");
  const boundary = String.fromCharCode(92) + "b";
  const parseWordsOnly = (text) => [...text.matchAll(new RegExp(`${boundary}(?:${wordPattern})${boundary}`, "gi"))]
    .map((match) => values.get(match[0].toLowerCase()));
  const parseNumbers = (text) => [...text.matchAll(new RegExp(boundary + "(?:[0-9]+|" + wordPattern + ")" + boundary, "gi"))]
    .map((match) => (/^\d+$/.test(match[0]) ? Number(match[0]) : values.get(match[0].toLowerCase())));
  const checks = [];
  const heroIndex = cues.findIndex((cue) => /measurements are in scope/i.test(cue));
  if (heroIndex >= 0) checks.push({
    name: "film hero measurement cue",
    actual: parseWordsOnly([cues[heroIndex], cues[heroIndex + 1]].join(" ")),
    expected: [facts.sample.inScope, facts.sample.stillConform, facts.sample.nowFail, facts.sample.indeterminate],
  });
  const totals = cues.find((cue) => /Same totals:/i.test(cue));
  if (totals) checks.push({ name: "film same totals cue", actual: parseWordsOnly(totals), expected: [facts.sample.stillConform, facts.sample.nowFail, facts.sample.indeterminate] });
  const preview = cues.find((cue) => /review drops from/i.test(cue));
  if (preview) checks.push({ name: "film July preview cue", actual: parseWordsOnly(preview), expected: [facts.sample.requireReview, facts.julyPreview.requireReview] });
  const census = cues.find((cue) => /change which shipped customers need review/i.test(cue));
  if (census) checks.push({ name: "film census cue", actual: parseNumbers(census), expected: [facts.census.customersChanged, facts.census.exchanges] });
  for (const check of checks) {
    const ok = check.actual.length === check.expected.length && check.actual.every((value, index) => value === check.expected[index]);
    if (!ok) {
      result.violations.push({
        kind: "film-copy",
        source: "film-kit/copy.json",
        claim: check.name,
        message: `film cue values [${check.actual.join(", ")}] do not match fixtures [${check.expected.join(", ")}]`,
      });
    } else {
      result.proven.push({ kind: "film-copy", source: "film-kit/copy.json", claim: check.name, proof: "facts fixture speech numbers" });
    }
  }
}

const REQUIRED_DISCLAIMERS = [
  {
    doc: "docs/release/devpost-draft.md",
    sentence: "The fictional example makes no claim of measured time or cost savings and is not a regulatory certification.",
    proof: "required disclaimer in devpost-draft.md",
  },
];

const GUARD_SENTENCES_PATH = "scripts/claim-guard-sentences.json";
const GUARDED_SECTIONS = [
  {
    doc: "docs/release/devpost-draft.md",
    name: "Containment opening",
    start: "# Containment",
    end: "## What happens when the evidence changes",
  },
  {
    doc: "docs/release/devpost-draft.md",
    name: "What happens when the evidence changes",
    start: "## What happens when the evidence changes",
    end: "## A judge can choose the correction",
  },
  {
    doc: "docs/release/devpost-draft.md",
    name: "Evidence and submission status",
    start: "### Evidence and submission status",
    end: null,
  },
  {
    doc: "docs/release/judge-guide.md",
    name: "If you see X, do Y",
    start: "## If you see X, do Y",
    end: "## Live-check map for the appendix",
  },
  {
    doc: "docs/release/readme-proposed-changes.md",
    name: "Optional integrations",
    start: "## Optional integrations",
    end: null,
    occurrence: 1,
    optional: true,
  },
];

function splitSentences(text) {
  const normalized = normalizeSpace(text);
  const sentences = [];
  const pattern = /[.!?](?:["”')\]*`])?\s+(?=[A-Z0-9"“'(*`\[\u2014-])/g;
  let start = 0;
  let match;
  while ((match = pattern.exec(normalized))) {
    const boundary = match.index + match[0].trimEnd().length;
    const sentence = normalized.slice(start, boundary).trim();
    if (sentence) sentences.push(sentence);
    start = pattern.lastIndex;
  }
  const tail = normalized.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

function extractGuardedSectionSentences(raw, startHeading, endHeading, occurrence = 0) {
  const lines = raw.split(/\r?\n/);
  const matches = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() === startHeading) matches.push(index);
  }
  const startIndex = matches[occurrence] ?? -1;
  if (startIndex < 0) return null;
  let endIndex = lines.length;
  if (endHeading) {
    for (let index = startIndex + 1; index < lines.length; index += 1) {
      if (lines[index].trim() === endHeading) { endIndex = index; break; }
    }
  } else {
    for (let index = startIndex + 1; index < lines.length; index += 1) {
      if (/^##\s/.test(lines[index].trim())) { endIndex = index; break; }
    }
  }
  const body = lines
    .slice(startIndex + 1, endIndex)
    .filter((line) => !/^#{1,6}\s/.test(line.trim()))
    .join(" ");
  return splitSentences(body);
}

function verifyGuards(documents, reader, result) {
  for (const rule of REQUIRED_DISCLAIMERS) {
    const doc = documents.find((entry) => entry.label === rule.doc);
    if (!doc) continue;
    if (!doc.raw.includes(rule.sentence)) {
      result.violations.push({ kind: "required-sentence", source: rule.doc, claim: rule.sentence, message: `required sentence is missing: ${rule.proof}` });
    }
  }
  const allowLists = JSON.parse(reader.read(GUARD_SENTENCES_PATH));
  for (const section of GUARDED_SECTIONS) {
    const doc = documents.find((entry) => entry.label === section.doc);
    if (!doc) continue;
    const actual = extractGuardedSectionSentences(doc.raw, section.start, section.end, section.occurrence ?? 0);
    if (actual === null) {
      if (section.optional) {
        result.notices.push(`${section.doc}: guarded section "${section.name}" is absent; sentence allow-list skipped`);
        continue;
      }
      result.violations.push({
        kind: "unsupported-claim",
        source: section.doc,
        claim: section.name,
        message: `guarded section is missing: ${section.name}`,
      });
      continue;
    }
    const allowed = allowLists[section.name] ?? [];
    const allowedSet = new Set(allowed);
    const actualSet = new Set(actual);
    for (const sentence of actual) {
      if (allowedSet.has(sentence)) continue;
      const probe = sentence.slice(0, 48);
      const line = doc.rows.find((row) => normalizeSpace(row.text).includes(probe))?.line ?? 1;
      result.violations.push({
        kind: "unsupported-claim",
        source: section.doc,
        line,
        claim: sentence.slice(0, 160),
        message: `sentence is not on the exact approved allow-list for guarded section "${section.name}"`,
      });
    }
    for (const sentence of allowed) {
      if (actualSet.has(sentence)) continue;
      result.violations.push({
        kind: "unsupported-claim",
        source: section.doc,
        claim: sentence.slice(0, 160),
        message: `approved sentence is missing from guarded section "${section.name}"`,
      });
    }
    const sameSet = actual.length === allowed.length && actual.every((sentence, index) => sentence === allowed[index]);
    if (sameSet) {
      result.proven.push({ kind: "unsupported-claim", source: section.doc, claim: section.name, proof: "exact approved sentence allow-list" });
    } else if (actual.length === allowed.length && actualSet.size === allowedSet.size &&
               [...actualSet].every((sentence) => allowedSet.has(sentence))) {
      result.violations.push({
        kind: "unsupported-claim",
        source: section.doc,
        claim: section.name,
        message: `guarded section "${section.name}" sentence order differs from the approved allow-list`,
      });
    }
  }
}

export function findUiEvidence(label, options = {}) {
  const reader = makeReader(options);
  const uiIndex = makeSourceIndex(reader, UI_ROOTS);
  const facts = deriveFixtureFacts(reader);
  const runtime = deriveRuntimeFacts(reader, facts);
  const value = normalizeSpace(label.replace(/\*\*/g, ""));
  const rendered = renderedFromFacts(facts, runtime, value);
  if (rendered && verifyUiTemplateAnchors(reader, rendered)) return [rendered];
  const proof = resolveLabel(label, { reader, uiIndex });
  return proof ? [proof] : [];
}

export function verifyAll(options = {}) {
  const { documents, notices, reader } = parseDocumentSources(options);
  const facts = deriveFixtureFacts(reader);
  const runtime = deriveRuntimeFacts(reader, facts);
  const uiIndex = makeSourceIndex(reader, UI_ROOTS);
  const productIndex = makeSourceIndex(reader, PRODUCT_ROOTS);
  const result = {
    violations: [],
    proven: [],
    references: [],
    notices: [...notices],
    counts: { numbers: 0, numberTokens: 0, buttonLabels: 0, quotes: 0, identifiers: 0, keyClaims: 0, tests: 0, receipts: 0 },
    facts,
    runtime,
  };
  const ctx = { reader, uiIndex, productIndex, facts, runtime };
  const proceduralDocs = documents.filter((doc) => !doc.json);
  for (const doc of proceduralDocs) extractLabelsAndQuotes(doc, ctx, result);
  runNumberRules(proceduralDocs, facts, runtime, reader, result);
  verifyLifecycleEvidence(reader, facts, runtime, result);
  verifyKeyClaims(reader, facts, runtime, result);
  verifyFilmCopy(reader, facts, runtime, result);
  verifyGuards(documents, reader, result);
  result.ok = result.violations.length === 0;
  return result;
}

function pathToFileURLSafe(value) {
  if (!value) return "";
  return new URL(`file:///${path.resolve(value).replaceAll("\\", "/")}`).href;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: node scripts/check-claims.mjs [--json]");
    console.log("Compares release document numbers with runtime fixtures, checks UI labels and strings against exact literals, and verifies docs/release/key-claims.md. Guarded prose sections must match an exact sentence allow-list; prose outside those sections is not checked for behaviour claims. This checker never writes files.");
    return 0;
  }
  if (argv.includes("--write")) {
    console.error("--write was removed. The checker compares values at run time and never regenerates claims.");
    return 2;
  }
  let result;
  try {
    result = verifyAll();
  } catch (error) {
    console.error(`Claims check could not run: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  if (argv.includes("--json")) {
    console.log(JSON.stringify({
      ok: result.ok,
      counts: result.counts,
      violations: result.violations,
      notices: result.notices,
      references: result.references.length,
    }, null, 2));
  } else {
    for (const violation of result.violations) {
      console.log(`${violation.source}${violation.line ? `:${violation.line}` : ""}: ${violation.kind}: ${violation.claim ?? ""} ${violation.message}`);
    }
    for (const notice of result.notices) console.log(`NOTICE: ${notice}`);
    console.log(`Claims checked: numbers ${result.counts.numbers}/${result.counts.numberTokens}, labels ${result.counts.buttonLabels}, quotes ${result.counts.quotes}, identifiers ${result.counts.identifiers}, key claims ${result.counts.keyClaims} (${result.counts.tests} test titles, ${result.counts.receipts} receipts); violations: ${result.violations.length}.`);
  }
  return result.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURLSafe(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}

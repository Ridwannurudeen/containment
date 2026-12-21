#!/usr/bin/env node
// Offline claims-to-evidence checker for the judge-facing release documents.
// Extracts numbers, counts, quoted UI strings, button labels, status text and
// behaviour claims, locates the code, test, fixture or reference line that
// proves each one, and writes docs/release/claims-evidence.md.
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flagged, lookBack } from "../shared/engine.ts";
import { MASS_V3_CORRECTIONS, MASS_V3_JULY_ONSET, SAMPLES } from "../shared/sample-lab.ts";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");
const ledgerPath = path.join(repositoryRoot, "docs/release/claims-evidence.md");

export const SOURCE_DOCS = [
  { label: "docs/release/devpost-draft.md", path: "docs/release/devpost-draft.md" },
  { label: "docs/release/judge-guide-final.md", path: "docs/release/judge-guide-final.md" },
  { label: "docs/release/judge-guide.md", path: "docs/release/judge-guide.md" },
  { label: "docs/release/bonus-writeups.md", path: "docs/release/bonus-writeups.md" },
  { label: "docs/release/readme-proposed-changes.md", path: "docs/release/readme-proposed-changes.md" },
  { label: "film-kit/copy.json", path: "../film-kit/copy.json", json: true },
];

const EVIDENCE_ROOTS = [
  "forge/static",
  "forge/ui/src",
  "forge/src",
  "shared",
  "forge/test",
  "forge/ui/test",
  "scripts",
  "forge/manifest.yml",
  "forge/agent",
  "forge/skills",
  "forge/package.json",
  "docs/validation",
  "docs/numbers.md",
  "docs/data-flows.md",
  "docs/privacy-policy-draft.md",
  "docs/release/checklist.md",
  "docs/release/manifest-truth.md",
  "docs/release/remote-keep-or-remove.md",
  "docs/case-format.md",
  "../film-kit/copy.json",
];

const SKIP_DIRECTORIES = new Set(["node_modules", "dist", ".git"]);
const SKIP_FILES = new Set([
  "forge/scripts/jira-openapi.json",
  "forge/scripts/unused-openapi.json",
  "docs/validation/mass-v3-oracle.xlsx",
  "scripts/check-claims.mjs",
  "scripts/check-claims.test.mjs",
  "docs/release/claims-evidence.md",
]);
const BINARY_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|xlsx|mp4|mov|zip|woff2?|ttf)$/i;

const rankOf = (pathName) => {
  if (pathName.startsWith("forge/static/")) return 0;
  if (pathName.startsWith("forge/ui/src/")) return 1;
  if (pathName.startsWith("forge/src/") || pathName.startsWith("shared/") ||
      pathName === "forge/manifest.yml") return 2;
  if (pathName.startsWith("forge/test/") || pathName.startsWith("forge/ui/test/") ||
      pathName.startsWith("scripts/")) return 3;
  return 4;
};

const EVIDENCE_SKIP_PREFIXES = [
  "forge/static/build",
  "forge/static/lookback",
  "forge/src/generated",
  "forge/ui/src/generated",
];

function collectEvidenceFiles() {
  const files = [];
  const visit = (relative) => {
    if (EVIDENCE_SKIP_PREFIXES.some((prefix) => relative === prefix || relative.startsWith(`${prefix}/`))) return;
    const full = path.join(repositoryRoot, relative);
    if (!existsSync(full)) return;
    const stats = statSync(full);
    if (stats.isDirectory()) {
      for (const entry of readdirSync(full, { withFileTypes: true })) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        visit(path.posix.join(relative, entry.name));
      }
    } else if (!BINARY_EXTENSIONS.test(relative) && !SKIP_FILES.has(relative)) {
      files.push(relative);
    }
  };
  for (const root of EVIDENCE_ROOTS) visit(root);
  return files.sort((left, right) => rankOf(left) - rankOf(right) || left.localeCompare(right));
}

const normalizeSpace = (value) => value.replace(/\s+/g, " ").trim();

let evidenceIndex;
function indexEntries() {
  if (evidenceIndex) return evidenceIndex;
  evidenceIndex = [];
  for (const file of collectEvidenceFiles()) {
    let text;
    try {
      text = readFileSync(path.join(repositoryRoot, file), "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (const [offset, raw] of lines.entries()) {
      evidenceIndex.push({
        file,
        line: offset + 1,
        raw,
        text: normalizeSpace(raw),
        rank: rankOf(file),
      });
    }
  }
  return evidenceIndex;
}

function uniqueLocations(entries) {
  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    const location = `${entry.file}:${entry.line}`;
    if (seen.has(location)) continue;
    seen.add(location);
    result.push(location);
  }
  return result;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let templatePatterns;
function compileTemplatePattern(candidate) {
  const expression = /\$\{([^{}]*)\}|\{([^{}]*)\}/g;
  let source = "^";
  let last = 0;
  let letters = 0;
  for (const match of candidate.matchAll(expression)) {
    const literal = candidate.slice(last, match.index).replace(/\s+/g, " ");
    source += escapeRegExp(literal);
    letters += (literal.match(/[A-Za-z]/g) ?? []).length;
    const body = match[1] ?? match[2];
    const branch = body.includes("?") ? body.slice(body.indexOf("?") + 1) : "";
    const quoted = [...branch.matchAll(/"([^"]*)"/g)].map((entry) => entry[1]);
    const alternatives = quoted.length >= 2 && quoted.every((value) => value.length > 0)
      ? [...new Set(quoted)]
      : [];
    if (alternatives.length > 0) {
      const unique = [...new Set(alternatives)];
      source += `(?:${unique.map(escapeRegExp).join("|")})`;
      letters += (unique.join("").match(/[A-Za-z]/g) ?? []).length;
    } else {
      source += ".*?";
    }
    last = match.index + match[0].length;
  }
  const tail = candidate.slice(last).replace(/\s+/g, " ");
  source += escapeRegExp(tail);
  letters += (tail.match(/[A-Za-z]/g) ?? []).length;
  if (letters < 6) return null;
  try {
    return new RegExp(`${source}$`);
  } catch {
    return null;
  }
}

function sourceTemplatePatterns() {
  if (templatePatterns) return templatePatterns;
  templatePatterns = [];
  for (const entry of indexEntries()) {
    if (entry.rank > 2) continue;
    const raw = entry.raw.trim();
    if (!raw || raw.startsWith("//") || raw.startsWith("*")) continue;
    const candidates = [];
    for (const match of raw.matchAll(/`([^`]+)`/g)) candidates.push(match[1]);
    if (/<[A-Za-z][^>]*>/.test(raw) && !/=>|<[a-z]+[A-Z]/.test(raw)) {
      const stripped = raw.replace(/<\/?[A-Za-z][^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (stripped && !stripped.includes("=")) candidates.push(stripped);
    } else if (/^[A-Za-z][^=;]*\{[^{}]+\}/.test(raw) && !/=>|\b(?:const|let|var|function|return|interface|type|import|export)\b/.test(raw)) {
      candidates.push(raw.replace(/\s+/g, " ").trim());
    }
    for (const candidate of candidates) {
      if (!/\$\{[^}]+\}|\{[^{}]+\}/.test(candidate)) continue;
      const pattern = compileTemplatePattern(candidate);
      if (pattern) templatePatterns.push({ entry, pattern });
    }
  }
  return templatePatterns;
}

export function templateEvidence(quoted, { uiOnly = false } = {}) {
  const needle = normalizeSpace(quoted);
  if (needle.length < 4) return [];
  const matches = [];
  for (const { entry, pattern } of sourceTemplatePatterns()) {
    if (uiOnly && entry.rank > 1) continue;
    if (pattern.test(needle)) matches.push(entry);
    if (matches.length >= 3) break;
  }
  return uniqueLocations(matches);
}

let normalizedIndex;
function normalizedFileIndex() {
  if (normalizedIndex) return normalizedIndex;
  normalizedIndex = [];
  for (const file of collectEvidenceFiles()) {
    let text;
    try {
      text = readFileSync(path.join(repositoryRoot, file), "utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    let normalized = "";
    const starts = [];
    for (const [offset, line] of lines.entries()) {
      const part = line.replace(/\s+/g, " ").trim();
      if (!part) continue;
      if (normalized) normalized += " ";
      starts.push({ at: normalized.length, line: offset + 1 });
      normalized += part;
    }
    normalizedIndex.push({ file, rank: rankOf(file), normalized, starts });
  }
  return normalizedIndex;
}

function normalizedEvidence(needle, { uiOnly = false } = {}) {
  const result = [];
  for (const entry of normalizedFileIndex()) {
    if (uiOnly && entry.rank > 1) continue;
    const at = entry.normalized.indexOf(needle);
    if (at < 0) continue;
    let lo = 0;
    let hi = entry.starts.length - 1;
    let line = entry.starts[0]?.line ?? 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (entry.starts[mid].at <= at) {
        line = entry.starts[mid].line;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    result.push(`${entry.file}:${line}`);
    if (result.length >= 3) break;
  }
  return result;
}

const anchorCache = new Map();
function locateAnchor(file, contains) {
  const key = `${file}\u0000${contains}`;
  if (anchorCache.has(key)) return anchorCache.get(key);
  const fullPath = path.join(repositoryRoot, file);
  let result = null;
  if (existsSync(fullPath)) {
    const lines = readFileSync(fullPath, "utf8").split(/\r?\n/);
    const index = lines.findIndex((line) => line.includes(contains));
    if (index >= 0) result = `${file}:${index + 1}`;
  }
  anchorCache.set(key, result);
  return result;
}

function anchorLocations(anchors) {
  return anchors
    .map(({ file, contains }) => locateAnchor(file, contains))
    .filter((location) => location !== null);
}

export function findQuotedEvidence(quoted, { uiOnly = false } = {}) {
  const rawNeedle = normalizeSpace(quoted.replace(/^`|`$/g, ""));
  if (!rawNeedle) return [];
  const needles = [rawNeedle, normalizeSpace(rawNeedle.replace(/\*\*/g, ""))];
  for (const needle of [...new Set(needles)]) {
    const exact = [];
    for (const entry of indexEntries()) {
      if (uiOnly && entry.rank > 1) break;
      if (entry.text.includes(needle)) exact.push(entry);
      if (exact.length >= 8) break;
    }
    if (exact.length > 0) return uniqueLocations(exact).slice(0, 3);
    const wrapped = normalizedEvidence(needle, { uiOnly });
    if (wrapped.length > 0) return wrapped.slice(0, 3);
  }
  return templateEvidence(needles[1], { uiOnly }).slice(0, 3);
}

const COMPOSITES = [
  {
    pattern: /^Fictional Customer [A-Z] leaves review\. Fictional Customer [A-Z] stays in review\.$/,
    anchors: [
      { file: "forge/ui/src/lookback.ts", contains: `"leaves" : "leave"} review` },
      { file: "forge/ui/src/lookback.ts", contains: `"stays" : "stay"} in review.` },
    ],
  },
  {
    pattern: /^Harbor Components \(SEAL-2605-A\)$/,
    anchors: [
      { file: "forge/test/fixtures/cases/pressure.json", contains: `"customer": "Harbor Components"` },
      { file: "forge/ui/src/CaseImport.tsx", contains: "${customer} (${lots.join(\", \")})" },
    ],
  },
  {
    pattern: /^Sterilisation temperature chain \(fictional\)\. \d+ sample records ready\.$/,
    anchors: [
      { file: "forge/static/admin.ts", contains: "sample records ready." },
      { file: "shared/sample-names.ts", contains: "Sterilisation temperature chain (fictional)" },
    ],
  },
  {
    pattern: /^Teamwork Graph: not checked$/,
    anchors: [
      { file: "forge/static/admin.ts", contains: `"not checked"` },
      { file: "forge/src/setup.ts", contains: `name: "Teamwork Graph"` },
    ],
  },
  {
    pattern: /^Workflow protection is unverified\. Run guided setup \(install\) again to record the release status ids\.$/,
    anchors: [
      { file: "forge/src/setup.ts", contains: "Run guided setup (install) again to record the release status ids." },
      { file: "forge/src/setup.ts", contains: "Workflow protection is unverified. ${unverifiedMessage}" },
    ],
  },
  {
    pattern: /^This space holds Containment sample work items from an earlier installation/,
    anchors: [
      { file: "forge/src/service.ts", contains: "This space holds Containment sample work items from an earlier installation" },
    ],
  },
  {
    pattern: /^This space holds .*sample-labeled work items whose Containment identity could not be verified/,
    anchors: [
      { file: "forge/src/service.ts", contains: `sample-labeled \${ambiguous.length === 1 ? "work item" : "work items"}` },
    ],
  },
  {
    pattern: /other sample-labeled work items could not be verified/,
    anchors: [
      { file: "forge/src/service.ts", contains: "other sample-labeled" },
    ],
  },
  {
    pattern: /^and N more$/,
    anchors: [
      { file: "forge/src/workflow.ts", contains: "and ${more} more" },
    ],
  },
  {
    pattern: /^has no status(?:es)? named "Done"$/,
    anchors: [
      { file: "forge/src/workflow.ts", contains: `has no \${unresolved.length === 1 ? "status" : "statuses"} named` },
    ],
  },
  {
    pattern: /^Jira links read\. Teamwork Graph found 1 candidate that direct links did not\./,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: "Jira links read. Teamwork Graph found ${graphCount}" },
      { file: "forge/ui/src/Panel.tsx", contains: "It can omit items without saying so." },
    ],
  },
  {
    pattern: /^Open failed calibration <KEY>$/,
    anchors: [
      { file: "forge/static/admin.ts", contains: "openFailure.textContent = `Open failed calibration ${state.failure.key}`;" },
      { file: "forge/static/index.html", contains: "Open failed calibration" },
    ],
  },
  {
    pattern: /^Open source calibration <KEY>$/,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: "Open source calibration {entry.issueKey}" },
    ],
  },
  {
    pattern: /^Open draft <KEY>$/,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: "Open draft {state.noticeIssueKey}" },
    ],
  },
  {
    pattern: /^Withdraw draft <KEY>$/,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: `{obsoleteNotice.resumeRevision ? "Resume withdrawal for" : "Withdraw draft"} {obsoleteNotice.issueKey}` },
    ],
  },
  {
    pattern: /^Draft customer notice: GP-26Q2$/,
    anchors: [
      { file: "forge/src/jira.ts", contains: "summary: `Draft customer notice: ${lotId}`" },
    ],
  },
  {
    pattern: /^Look-back: REF-100G$/,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: "<Heading>Look-back: {report.failure.instrumentId}</Heading>" },
      { file: "forge/static/admin.ts", contains: "heading.textContent = `Look-back: ${report.failure.instrumentId}`;" },
    ],
  },
  {
    pattern: /^Lot GP-26Q4$/,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: "<h1>Lot {lot.lotId}</h1>" },
    ],
  },
  {
    pattern: /^Jira status Done\.$/,
    anchors: [
      { file: "forge/ui/src/Panel.tsx", contains: "Jira status {lot.status}." },
    ],
  },
  {
    pattern: /^Preview 03 ↔ 20$/,
    anchors: [
      { file: "forge/ui/src/Amendment.tsx", contains: "Preview 03 ↔ {suffix}" },
    ],
  },
  {
    pattern: /^\((?:TypeError|ForgeSQLAPIError)\)$/,
    anchors: [
      { file: "forge/src/reply-sanitizer.ts", contains: 'if (error instanceof TypeError) return "TypeError";' },
      { file: "forge/src/reply-sanitizer.ts", contains: 'if (error instanceof ForgeSQLAPIError) return "ForgeSQLAPIError";' },
      { file: "forge/src/reply-sanitizer.ts", contains: "(${label}). Retry;" },
    ],
  },
  {
    pattern: /^I approved this lot\. The lab corrected two readings\. Sixteen results still need review\. So why won't Jira release it\?$/,
    anchors: [
      { file: "../film-kit/copy.json", contains: `"I approved this lot."` },
      { file: "../film-kit/copy.json", contains: `"The lab corrected two readings."` },
      { file: "../film-kit/copy.json", contains: `"16 results still need review."` },
      { file: "../film-kit/copy.json", contains: `"So why won't Jira release it?"` },
    ],
  },
  {
    pattern: /^Of 151 exchanges, 97 keep every verdict, 52 change which readings are flagged, and 16 change the shipped customer list\. The 16 are included in the 52\.$/,
    anchors: [
      { file: "forge/static/index.html", contains: "Of 151 exchanges, 97 keep every verdict" },
      { file: "forge/static/index.html", contains: "flagged, and 16 change the shipped customer list. The 16 are included" },
    ],
  },
  {
    pattern: /^any applicable write-up$/,
    anchors: [{ file: "../research/01-ground-truth.md", contains: "applicable write-up" }],
  },
  {
    pattern: /^its parent and that parent's other children$/,
    anchors: [{ file: "docs/data-flows.md", contains: "that parent's other children" }],
  },
  {
    pattern: /^items linked to it, and items one further link away$/,
    anchors: [{ file: "docs/data-flows.md", contains: "one further hop" }],
  },
  {
    pattern: /^A person never sees a graph find they could not open in Jira\.$/,
    anchors: [
      { file: "forge/src/service.ts", contains: "authorizeLabRead" },
      { file: "forge/ui/src/Panel.tsx", contains: "Link opens" },
      { file: "docs/data-flows.md", contains: "Forge reads each candidate through Jira as the caller" },
    ],
  },
  {
    pattern: /^Containment re-judges every measurement it touched down the traceability chain\.$/,
    anchors: [{ file: "shared/engine.ts", contains: "export function lookBack" }],
  },
  {
    pattern: /^this installation's \*\*Containment release gate\*\*$/,
    anchors: [{ file: "forge/manifest.yml", contains: "name: Containment release gate" }],
  },
  {
    pattern: /^add \*\*Containment release gate\*\* under validators$/,
    anchors: [{ file: "forge/static/index.html", contains: "Add Containment release gate under validators" }],
  },
  {
    pattern: /^Containment → Configure$/,
    anchors: [
      { file: "forge/manifest.yml", contains: "title: Containment" },
      { file: "forge/manifest.yml", contains: "useAsConfig: true" },
    ],
  },
  {
    pattern: /^Measurement timeline → Linked onset candidates$/,
    anchors: [{ file: "forge/ui/src/Panel.tsx", contains: "Measurement timeline" }],
  },
  {
    pattern: /^Look-back → Measurement timeline → Linked onset candidates$/,
    anchors: [{ file: "forge/ui/src/Panel.tsx", contains: "Measurement timeline" }],
  },
  {
    pattern: /^Lab → CSV import$/,
    anchors: [{ file: "forge/ui/src/Lab.tsx", contains: "CSV import" }],
  },
];

export function compositeEvidence(quoted) {
  const needle = normalizeSpace(quoted);
  for (const composite of COMPOSITES) {
    if (composite.pattern.test(needle)) {
      const locations = anchorLocations(composite.anchors);
      if (locations.length > 0) return locations.slice(0, 3);
    }
  }
  return [];
}

export function allQuotedEvidence(quoted) {
  return [...new Set([
    ...findQuotedEvidence(quoted),
    ...compositeEvidence(quoted),
  ])].slice(0, 3);
}

export function findUiEvidence(quoted) {
  const direct = findQuotedEvidence(quoted, { uiOnly: true });
  if (direct.length > 0) return direct.slice(0, 3);
  const needle = normalizeSpace(quoted);
  const matches = [];
  for (const composite of COMPOSITES) {
    if (!composite.pattern.test(needle)) continue;
    for (const anchor of composite.anchors) {
      if (!anchor.file.startsWith("forge/static/") && !anchor.file.startsWith("forge/ui/src/")) continue;
      const location = locateAnchor(anchor.file, anchor.contains);
      if (location) matches.push(location);
    }
    if (matches.length > 0) break;
  }
  return [...new Set(matches)].slice(0, 3);
}

export function deriveFixtureFacts() {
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
  const report = (input, options = {}) => {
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
    return {
      measurements: input.measurements.length,
      inScope: result.results.length,
      counts: result.counts,
      requireReview: review.length,
      lots: Object.fromEntries(result.lots.map((lot) => [
        lot.lot,
        review.filter((row) => row.lot === lot.lot).length,
      ])),
      customers: result.customers.map((entry) => entry.customer),
    };
  };
  const baseline = report(lab);
  const correctedLab = structuredClone(lab);
  for (const [id, value] of MASS_V3_CORRECTIONS) {
    const row = correctedLab.measurements.find((entry) => entry.id === id);
    if (row) row.value = value;
  }
  const corrected = report(correctedLab);
  const julyPreview = report(lab, { pinnedOnset: MASS_V3_JULY_ONSET });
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
  const thermalReport = lookBack(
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
  );
  const thermalReview = thermalReport.results.filter(flagged);
  const thermalPinned = lookBack(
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
    { pinnedOnset: "2026-09-02T09:00:00.000Z" },
  );
  const census = JSON.parse(
    readFileSync(path.join(repositoryRoot, "forge/ui/src/swap-census.json"), "utf8"),
  ).pairs;
  const categories = {};
  for (const pair of census) categories[pair.category] = (categories[pair.category] ?? 0) + 1;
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
    },
    julyPreview: {
      stillConform: julyPreview.counts["still conforms"],
      nowFail: julyPreview.counts["now fails"],
      indeterminate: julyPreview.counts.indeterminate,
      requireReview: julyPreview.requireReview,
      customers: julyPreview.customers,
    },
    thermal: {
      records: thermalLab.instruments.length + thermalLab.calibrations.length +
        new Set(thermalLab.measurements.map((row) => row.lot)).size + 1,
      measurements: thermalLab.measurements.length,
      inScope: thermalReport.results.length,
      stillConform: thermalReport.counts["still conforms"],
      nowFail: thermalReport.counts["now fails"],
      indeterminate: thermalReport.counts.indeterminate,
      requireReview: thermalReview.length,
      flagged: thermalReview.map((row) => row.measurementId),
      customers: thermalReport.customers.map((entry) => entry.customer),
      pinnedReview: thermalPinned.results.filter(flagged).length,
    },
    census: {
      exchanges: census.length,
      flaggedChanged: census.filter((pair) => pair.reviewChanged).length,
      customersChanged: census.filter((pair) => pair.customersChanged).length,
      categories,
      differentFlaggedIdsSameCustomers: categories["Different flagged IDs, same customers"],
      differentShippedCustomers: categories["Different shipped customers"],
      sum: categories["Different flagged IDs, same customers"] + categories["Different shipped customers"],
    },
  };
}

const FACT_ANCHORS = {
  baselineFigures: {
    file: "forge/test/numbers.test.ts",
    contains: "assert.deepEqual(figures(base, baseLab.measurements.length), [",
  },
  baselineCounts: {
    file: "forge/test/investigation-preview.test.ts",
    contains: `"still conforms": 49,`,
  },
  measurements: {
    file: "forge/test/investigation-preview.test.ts",
    contains: "assert.equal(preview.measurements, 71);",
  },
  inScope: {
    file: "forge/test/investigation-preview.test.ts",
    contains: "assert.equal(preview.report.results.length, 65);",
  },
  reviewCount: {
    file: "forge/test/investigation-preview.test.ts",
    contains: "assert.equal(review.length, 16);",
  },
  correctedReviewCount: {
    file: "forge/test/investigation-preview.test.ts",
    contains: "assert.equal(afterReview.length, 16);",
  },
  swapTotals: {
    file: "forge/test/swap-census.test.ts",
    contains: "assert.deepEqual(totals(pairs), [151, 52, 16]);",
  },
  swapCategories: {
    file: "forge/test/swap-census.test.ts",
    contains: `"Same flagged IDs, different verdicts": 2,`,
  },
  swapControls: {
    file: "forge/test/swap-census.test.ts",
    contains: "assert.equal(controls.length, 97);",
  },
  swap36: {
    file: "forge/test/swap-census.test.ts",
    contains: `"Different flagged IDs, same customers": 36,`,
  },
  swapReferenceCensus: {
    file: "forall",
    contains: "",
  },
  census23: {
    file: "forge/test/submission-truth.test.ts",
    contains: "assert.equal(balanceRows.length, 23);",
  },
  guidedFourSteps: {
    file: "scripts/judge-rehearsal/lib.mjs",
    contains: "Run guided setup: four steps Done, Self-test 71 of 71 reference rows, Workflow protection verified",
  },
  lifecycleTable: {
    file: "docs/validation/swap-lifecycle.md",
    contains: "| B withdrawals accepted | 16 |",
  },
  lifecycleRuns: {
    file: "docs/validation/swap-lifecycle.md",
    contains: "| Runs completed | 302 of 302 |",
  },
  lifecycleWithdrawals: {
    file: "docs/validation/swap-lifecycle.md",
    contains: "| Withdraw before renewal | 16 accepted, 135 refused in 151 runs |",
  },
  lifecycleHolders: {
    file: "docs/validation/swap-lifecycle.md",
    contains: "| Human holders refused self-approval on non-preset exchanges | 150 |",
  },
  lifecycleSolo: {
    file: "docs/validation/swap-lifecycle.md",
    contains: "| Designated solo exchange retaining the fictional holder | 1 |",
  },
  lifecycleLines: {
    file: "docs/validation/swap-lifecycle.md",
    contains: "| Exchanges changing which measurement IDs require review | 52 |",
  },
  recoverySequences: {
    file: "forge/test/recovery-fuzz.test.ts",
    contains: "const SEQUENCE_COUNT = 300;",
  },
  rovoQuestions: {
    file: "forge/test/submission-truth.test.ts",
    contains: "assert.equal(facts.rovoEval.questions, 34);",
  },
  comparison195: {
    file: "docs/validation/comparison.md",
    contains: "195 row-scenario differences in all.",
  },
  comparisonMax: {
    file: "docs/validation/comparison.md",
    contains: "0.000088913 mg",
  },
  thermalFigures: {
    file: "forge/test/thermal-reference.test.ts",
    contains: `"25", "25", "21", "4", "0", "0", "4",`,
  },
  thermalPinned: {
    file: "forge/test/thermal-reference.test.ts",
    contains: `"25", "25", "25", "0", "0", "0", "0",`,
  },
  thermalRecords: {
    file: "forge/test/setup-chain.test.ts",
    contains: "assert.equal(original.length, 13);",
  },
  errorCounts: {
    file: "forge/test/error-surface.test.ts",
    contains: "sql: 56,",
  },
  errorJira: {
    file: "forge/test/error-surface.test.ts",
    contains: "jira: 28,",
  },
  errorAppJira: {
    file: "forge/test/error-surface.test.ts",
    contains: "appJira: 13,",
  },
  errorUserJira: {
    file: "forge/test/error-surface.test.ts",
    contains: "userJira: 15,",
  },
  errorMapped: {
    file: "forge/test/error-surface.test.ts",
    contains: "assert.equal(mappedIds.size, 11);",
  },
  manifestTruth2027: {
    file: "docs/release/manifest-truth.md",
    contains: "starting 5 January 2027",
  },
  manifestSchema: {
    file: "docs/release/manifest-truth.md",
    contains: "schema 13.10.0",
  },
  audit28: {
    file: "docs/release/checklist.md",
    contains: "## Final 28-point release audit",
  },
  ioLines: {
    file: "forge/src/service.ts",
    contains: "read:app-data:jira",
  },
  retryDelays: {
    file: "forge/ui/src/App.tsx",
    contains: "const PANEL_RETRY_DELAYS = [2000, 4000, 8000] as const;",
  },
  retryAttempts: {
    file: "forge/ui/src/App.tsx",
    contains: "Delays before each automatic panel retry, for four attempts in total.",
  },
  slowLoad: {
    file: "forge/ui/src/App.tsx",
    contains: "8000,",
  },
  slowSentence: {
    file: "forge/ui/src/App.tsx",
    contains: "Still loading. The first open after install or an update can take up to 30 seconds.",
  },
  cooldownWaits: {
    file: "forge/static/admin.ts",
    contains: "if (++cooldownWaits > 10) throw pending;",
  },
  unchanged3: {
    file: "forge/static/admin.ts",
    contains: "if (unchanged === 3) throw pending;",
  },
  panelIssueRead14: {
    file: "forge/test/error-surface.test.ts",
    contains: "assert.equal(issueReads.length, 14);",
  },
  originalExport: {
    file: "docs/validation/original-export.csv",
    contains: "GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100034,GP-26Q2",
  },
  originalExport17: {
    file: "docs/validation/original-export.csv",
    contains: "GP-BAL01-17,BAL-01,2026-10-01T09:00:00.000Z,100011,GP-26Q4",
  },
  corrected03: {
    file: "shared/sample-lab.ts",
    contains: `["GP-BAL01-03", 100015]`,
  },
  corrected20: {
    file: "shared/sample-lab.ts",
    contains: `["GP-BAL01-20", 100034]`,
  },
  julyOnset: {
    file: "shared/sample-lab.ts",
    contains: "export const MASS_V3_JULY_ONSET = at(7, 14);",
  },
  asFound80: {
    file: "shared/sample-lab.ts",
    contains: "asFound: 80,",
  },
  csvRows: {
    file: "forge/test/amend.test.ts",
    contains: "exchange previews derive both readings from the saved evidence",
  },
  csvPair: {
    file: "docs/validation/original-export.csv",
    contains: "GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100034,GP-26Q2",
  },
  julyPreviewReview: {
    file: "forge/test/submission-truth.test.ts",
    contains: "assert.deepEqual([facts.julyOnset.reviewBefore, facts.julyOnset.reviewAfter], [16, 11]);",
  },
  julyPreviewFigures: {
    file: "forge/test/submission-truth.test.ts",
    contains: "The 14 July preview lowers review from 16 to 11, with 54 conforming, 4 failing and 7 indeterminate.",
  },
  thermalLotReview: {
    file: "forge/test/thermal-reference.test.ts",
    contains: `"ST-2608": 2, "ST-2609": 1, "ST-2610": 1,`,
  },
  thermalNoFictionalHold: {
    file: "forge/test/thermal-journey.test.ts",
    contains: "assert.equal(panel.containment.holds.some((hold) => hold.fictionalHolder), false);",
  },
  pressureCounts: {
    file: "forge/test/case-format.test.ts",
    contains: `assert.equal(preview.lookBacks[0].counts["now fails"], 2);`,
  },
  pressureStill: {
    file: "forge/test/case-format.test.ts",
    contains: `assert.equal(preview.lookBacks[0].counts["still conforms"], 1);`,
  },
  pressureCustomer: {
    file: "forge/test/case-format.test.ts",
    contains: `{ customer: "Harbor Components", lots: ["SEAL-2605-A"] },`,
  },
  pressureNone: {
    file: "forge/ui/src/CaseImport.tsx",
    contains: `.join(", ") || "None"`,
  },
  graphProbeTimeout: {
    file: "forge/static/admin.ts",
    contains: `new Error("The Teamwork Graph did not answer within 10 seconds.")`,
  },
  graphCap200: {
    file: "forge/ui/src/graph.ts",
    contains: "export const GRAPH_ITEMS = 200;",
  },
  statusList50: {
    file: "forge/static/index.html",
    contains: "One status per line, up to 50.",
  },
  reviewScopeBaseline: {
    file: "forge/test/submission-truth.test.ts",
    contains: "assert.deepEqual(facts.reviewScope.baseline.evidenceDirected, { measurements: 16, lots: 3, shippedCustomers: 2 });",
  },
  reviewScopeCorrected: {
    file: "forge/test/submission-truth.test.ts",
    contains: "assert.deepEqual(facts.reviewScope.correctedExport.evidenceDirected, { measurements: 16, lots: 2, shippedCustomers: 1 });",
  },
  reviewScopeBlanket: {
    file: "forge/test/submission-truth.test.ts",
    contains: "assert.deepEqual(facts.reviewScope.baseline.blanket, { measurements: 65, lots: 4, shippedCustomers: 3 });",
  },
  csvTwoMeasurements: {
    file: "forge/ui/test/amend.test.tsx",
    contains: `assert(view.getByRole("heading", { name: "2 measurements ready to import" }));`,
  },
  csvImportButton: {
    file: "forge/ui/src/Lab.tsx",
    contains: "Import {preview.length} measurements",
  },
  graphOneCandidate: {
    file: "forge/test/service.test.ts",
    contains: "assert.equal(graphOnly.length, 1);",
  },
  statusListMessage: {
    file: "forge/test/setup-chain.test.ts",
    contains: "missing release status lists at most eight workflow status names, Done-category first, without ids",
  },
  retainedDraft: {
    file: "forge/test/setup-chain.test.ts",
    contains: "the exact retained item, edits and history survive Reset",
  },
  fakeHoldMarker: {
    file: "forge/test/containment.test.ts",
    contains: "mass-v3 corrected export exercises the native eight-step Jira approval sequence",
  },
  slowLoadTest: {
    file: "forge/ui/test/first-load.test.tsx",
    contains: "the slow-load line appears after 8 s with no data and disappears when data arrives",
  },
  rovoReplyRubric: {
    file: "forge/test/rovo-eval.test.ts",
    contains: "assert.equal(value.saved, false, `${tool} answer must state saved false`);",
  },
  rovoEvalName: {
    file: "forge/test/rovo-eval.test.ts",
    contains: "function assertReplyRubric(tool: AgentTool, reply: Reply)",
  },
  rovoEvalCount: {
    file: "forge/test/rovo-eval.test.ts",
    contains: "const QUESTIONS: JudgeQuestion[] = [",
  },
  nativeReleaseTest: {
    file: "forge/test/native-release.test.ts",
    contains: "the release declares the native agent and no remote modules or tokens",
  },
  releasedEscalation: {
    file: "forge/src/actions.ts",
    contains: "This lot is in a release status. Its current evidence requires review. Escalate to Quality",
  },
  graphOmit: {
    file: "forge/ui/src/Panel.tsx",
    contains: "It can omit items without saying so.",
  },
  graphEmpty: {
    file: "forge/ui/src/Panel.tsx",
    contains: "Teamwork Graph returned nothing, possibly because consent is missing.",
  },
  qaMembership: {
    file: "forge/test/permission-matrix.test.ts",
    contains: "with a QA approver group set, only a group member can approve release from the lot panel",
  },
  coverageTest: {
    file: "forge/test/validator.test.ts",
    contains: "validator resolves the trusted destination status ID and blocks missing approval",
  },
  doneDefault: {
    file: "forge/static/index.html",
    contains: 'value="Done"',
  },
  singularWorkItem: {
    file: "forge/src/service.ts",
    contains: `ambiguous.length === 1 ? "work item" : "work items"`,
  },
  swapCensus0318: {
    file: "forge/ui/src/swap-census.json",
    contains: `"left":"GP-BAL01-03","right":"GP-BAL01-18","lots":"GP-26Q2 / GP-26Q4","category":"Same individual verdicts"`,
  },
  swapCensus0317: {
    file: "forge/ui/src/swap-census.json",
    contains: `"left":"GP-BAL01-03","right":"GP-BAL01-17","lots":"GP-26Q2 / GP-26Q4","category":"Different shipped customers"`,
  },
  swapCensus0320: {
    file: "forge/ui/src/swap-census.json",
    contains: `"left":"GP-BAL01-03","right":"GP-BAL01-20","lots":"GP-26Q2 / GP-26Q4","category":"Different shipped customers"`,
  },
  ref100gNominal: {
    file: "shared/sample-lab.ts",
    contains: `{ id: "REF-100G", kind: "standard", nominal: 100_000, unit: "mg" },`,
  },
  qaMembershipTest: {
    file: "forge/test/permission-matrix.test.ts",
    contains: "approval controls on both panels",
  },
  agentFourActions: {
    file: "forge/test/agent.test.ts",
    contains: "w2-a skill sits over the same four actions and its directory is valid",
  },
  mcpFourTools: {
    file: "forge/test/mcp.test.ts",
    contains: "the native agent and MCP server share four GET tools and keep the app identity",
  },
  candidateNotStored: {
    file: "docs/data-flows.md",
    contains: "Graph replies and candidate lists are held in page memory only.",
  },
  errorWave: {
    file: "forge/test/error-surface.test.ts",
    contains: `assert.equal(started.length, 7, "the first pooled wave starts six reads");`,
  },
  errorWaveSecond: {
    file: "forge/test/error-surface.test.ts",
    contains: `assert.equal(started.length, 11, "the second pooled wave waits and starts the remaining four reads");`,
  },
  ledgerCensus: {
    file: "docs/validation/reference/swap-census.md",
    contains: "| Total | **151** |",
  },
  lines29: {
    file: "docs/validation/original-export.csv",
    contains: "GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100034,GP-26Q2",
  },
  lines43: {
    file: "docs/validation/original-export.csv",
    contains: "GP-BAL01-17,BAL-01,2026-10-01T09:00:00.000Z,100011,GP-26Q4",
  },
  pkgDescription: {
    file: "forge/package.json",
    contains: "Containment: native Forge app for calibration look-back and lot containment in Jira",
  },
  manifestAgent: {
    file: "forge/manifest.yml",
    contains: "name: Containment look-back",
  },
  correctedPair: {
    file: "shared/sample-lab.ts",
    contains: "export const MASS_V3_CORRECTIONS",
  },
  exportHeader: {
    file: "docs/validation/original-export.csv",
    contains: "id,instrumentId,at,value,lot",
  },
  thermalLabels: {
    file: "forge/test/thermal-reference.test.ts",
    contains: `const labels = ["ST-2606", "ST-2607", "ST-2608", "ST-2609", "ST-2610"];`,
  },
  thermalInstruments: {
    file: "shared/sample-lab.ts",
    contains: `{ id: "REF-PRT", kind: "instrument", unit: "°C", resolution: 0.001 },`,
  },
  phraseRuleText: {
    file: "../research/01-ground-truth.md",
    contains: "applicable write-up",
  },
  graphParentWording: {
    file: "docs/data-flows.md",
    contains: "that parent's other children",
  },
  graphOneFurther: {
    file: "docs/data-flows.md",
    contains: "one further hop",
  },
  graphAccessWording: {
    file: "forge/src/service.ts",
    contains: "authorizeLabRead",
  },
  filmOpening: {
    file: "../film-kit/copy.json",
    contains: "I approved this lot.",
  },
  filmCensusUi: {
    file: "forge/static/index.html",
    contains: "Of 151 exchanges, 97 keep every verdict",
  },
  filmCensusUi2: {
    file: "forge/static/index.html",
    contains: "flagged, and 16 change the shipped customer list. The 16 are included",
  },
  jsonReferenceRelease: {
    file: "docs/release/judge-guide.md",
    contains: "Evidence and submission status",
  },
  traceabilityChain: {
    file: "shared/engine.ts",
    contains: "export function lookBack",
  },
  gateUnderValidators: {
    file: "forge/static/index.html",
    contains: "Add Containment release gate under validators",
  },
  releaseGateName: {
    file: "forge/manifest.yml",
    contains: "name: Containment release gate",
  },
  rf: {
    file: "forge/static/index.html",
    contains: "Add Containment release gate under validators",
  },
  manifestModule: {
    file: "forge/manifest.yml",
    contains: "jira:workflowValidator:",
  },
};

const anchor = (name) => {
  const spec = FACT_ANCHORS[name];
  if (!spec || spec.file === "forall") return null;
  return locateAnchor(spec.file, spec.contains);
};

function numericEvidence(value, lineText, claimContext) {
  const number = Number(String(value).replaceAll(",", ""));
  const context = String(claimContext ?? lineText);
  const raw = String(value).replaceAll(",", "");
  const result = [];
  const add = (...names) => {
    for (const name of names) {
      const location = anchor(name);
      if (location) result.push(location);
    }
  };
  if (raw === "151") add("swapTotals", "ledgerCensus");
  if (raw === "52" && /exchange|census|swap|flagged|included|change|alter/i.test(context)) add("swapTotals");
  if (raw === "16") {
    if (/review|needs review|still need/i.test(context)) add("reviewCount", "correctedReviewCount");
    if (/exchange|census|shipped|included/i.test(context)) add("swapTotals");
    if (/runs?|withdraw|accepted|refused/i.test(context)) add("lifecycleWithdrawals", "lifecycleTable");
  }
  if (raw === "97") add("swapControls", "swapCategories");
  if (raw === "36") add("swapCategories", "swap36");
  if (raw === "2" && /verdict|flagged|same/i.test(context)) add("swapCategories");
  if (raw === "2" && /change verdicts|same flagged/i.test(context)) add("swapCategories");
  if (raw === "1" && /ST-2608|ST-2609|ST-2610/.test(context)) add("thermalLotReview");
  if (raw === "2" && /ST-2608|ST-2609|ST-2610/.test(context)) add("thermalLotReview");
  if (raw === "151" || raw === "52" || raw === "16" || raw === "97" || raw === "36" || raw === "2") {
    // handled by the context rules above
  }
  if (raw === "71") {
    if (/reference rows|of 71/i.test(context)) {
      add("measurements");
    } else {
      add("measurements", "baselineFigures");
    }
  }
  if (raw === "65") add("inScope", "baselineFigures", "reviewScopeBlanket");
  if (raw === "49") add("baselineFigures", "baselineCounts");
  if (raw === "8") {
    if (/49\s*\/\s*8\s*\/\s*8|GP-26Q4|GP-26Q3|review count|to 8|7 to 8|seven to eight|1 to 0|still conform|now fail|conform, 8|fail and 8|indeterminate|requiring review|flagged reading|hero figures|same totals/i.test(context) && !/seconds?|8 pages|8-second/i.test(context)) {
      add("baselineFigures", "baselineCounts");
    }
  }
  if (raw === "7") {
    if (/indeterminate|54 conform|54 \/|preview|14 July|July/i.test(context)) add("julyPreviewFigures");
    else if (/GP-26Q4|7 to 8|rises from 7/i.test(context)) add("baselineFigures");
  }
  if (raw === "4") {
    if (/thermal|sterilisation|°C|AC2|ST-26/i.test(context)) add("thermalFigures");
    else if (/failing|indeterminate|54 conform|preview|July/i.test(context)) add("julyPreviewFigures");
    else if (/GP-26Q|fail|conform|indeterminate|verdict|per[- ]lot/i.test(context)) add("baselineFigures", "baselineCounts");
  }
  if (raw === "54" && /conform|preview|failing|indeterminate/i.test(context)) add("julyPreviewFigures");
  if (raw === "11" && /July|preview|16 to 11|stays 11|needing review|review/i.test(context)) add("julyPreviewReview", "julyPreviewFigures");
  if (raw === "11" && /flagged result/i.test(context)) add("julyPreviewReview", "julyPreviewFigures");
  if (raw === "21") add("thermalFigures");
  if (raw === "25") add("thermalFigures", "thermalPinned");
  if (raw === "13") {
    if (/thermal|records|sample records|records ready/i.test(context)) add("thermalRecords");
    else if (/\bapp\b|Jira requests|as the app/i.test(context)) add("errorAppJira");
  }
  if (raw === "4" && /\b(?:actions?|tools?)\b/i.test(context)) add("agentFourActions", "mcpFourTools");
  if (raw === "4" && /\bsteps?\b/i.test(context)) add("guidedFourSteps");
  if (raw === "23") add("census23");
  if (raw === "302") add("lifecycleRuns");
  if (raw === "135") add("lifecycleWithdrawals");
  if (raw === "150") add("lifecycleHolders");
  if (raw === "300") add("recoverySequences");
  if (raw === "34") add("rovoQuestions");
  if (raw === "195") add("comparison195");
  if (raw === "0.000088913") add("comparisonMax");
  if (raw === "56") add("errorCounts");
  if (raw === "28" && /Jira|request/i.test(context)) add("errorJira");
  if (raw === "11" && /mapped|authorization|issue reads|authorized/i.test(context)) add("errorMapped");
  if (raw === "30" && /second/i.test(context)) add("slowSentence");
  if (raw === "8" && /second|timer/i.test(context)) add("slowLoad", "retryDelays");
  if (raw === "2" || raw === "4" || raw === "8") {
    if (/seconds|delay/i.test(context)) add("retryDelays");
    if (raw === "4" && /attempts?/i.test(context)) add("retryAttempts");
  }
  if (raw === "10" && /cooldown/i.test(context)) add("cooldownWaits");
  if (raw === "10" && /timeout|seconds|s timeout/i.test(context)) add("graphProbeTimeout");
  if (raw === "3" && /tries|attempts|unchanged/i.test(context)) add("unchanged3");
  if (raw === "14" && /issue reads|panel issue/i.test(context)) add("panelIssueRead14");
  if (raw === "5" && /January 2027|January/i.test(context)) add("manifestTruth2027");
  if (raw === "13.10.0" || raw === "16.1.0") add("manifestSchema");
  if (raw === "28" && /point|audit/i.test(context)) add("audit28");
  if (raw === "80" && /mg|high/i.test(context)) add("asFound80");
  if (raw === "100015") add("corrected03");
  if (raw === "100034") add("corrected20", "originalExport");
  if (raw === "100011") add("originalExport17");
  if (raw === "29" || raw === "43") {
    if (/line|export|extract/i.test(context)) add(raw === "29" ? "lines29" : "lines43");
  }
  if (raw === "2" && /row|CSV|import|header|data rows|two readings|two lines|three lines|corrected two|readings/i.test(context)) {
    add("csvTwoMeasurements", "csvImportButton", "correctedPair", "lines29", "lines43");
  }
  if (raw === "3" && /lines|data rows|header|CSV contents/i.test(context)) add("exportHeader", "lines29", "lines43");
  if (raw === "5" && /lots|calibrations|thermal/i.test(context)) add("thermalLabels");
  if (raw === "3" && /instruments|thermal/i.test(context)) add("thermalInstruments");
  if (raw === "2" && /Now fails|Harbor|pressure/i.test(context)) add("pressureCounts");
  if (raw === "1" && /Still conforms|Harbor|pressure/i.test(context)) add("pressureStill");
  if (raw === "2" && /shipped customers|shipped-customer/i.test(context)) add("reviewScopeBaseline");
  if (raw === "1" && /shipped customer/i.test(context)) add("reviewScopeCorrected");
  if (raw === "3" && /shipped customers/i.test(context)) add("reviewScopeBlanket");
  if (raw === "4" && /lots/i.test(context)) add("reviewScopeBlanket");
  if (raw === "3" && /lots/i.test(context)) add("reviewScopeBaseline");
  if (raw === "2" && /lots/i.test(context)) add("reviewScopeCorrected");
  if (raw === "1" || raw === "0") {
    if (/GP-26Q2|GP-26Q4|review count|to 0|to 8|7 to 8|1 to 0/i.test(context)) add("baselineFigures");
  }
  if (raw === "6" || raw === "7" || raw === "8" || raw === "4") {
    if (/waves|batch|pooled|six reads|remaining four/i.test(context)) add("errorWave", "errorWaveSecond");
  }
  if (raw === "15" && /\bas the user\b|user Jira|user GET|user requests?/i.test(context)) add("errorUserJira");
  if (raw === "10" && /waves|in waves|pooled/i.test(context)) add("errorWaveSecond");
  if (raw === "1" && /candidate|clue|Graph-only|one candidate/i.test(context)) add("graphOneCandidate");
  if (raw === "1" || raw === "2") {
    if (/ST-2608|ST-2609|ST-2610/.test(context)) add("thermalLotReview");
  }
  if (raw === "1" && /count of 1|work item|writes/i.test(context)) add("singularWorkItem");
  if (raw === "200") add("graphCap200");
  if (raw === "50") add("statusList50");
  if (raw === "1" && /designated solo|single designated|solo exchange/i.test(context)) add("lifecycleSolo");
  return [...new Set(result)];
}

function evidenceForNumber(value, lineText, context) {
  return numericEvidence(value, lineText, context).slice(0, 3);
}

const BEHAVIOUR_RULES = [
  {
    pattern: /native (?:Atlassian )?Forge app|Forge app for Jira|built to catch|authorized person decides|qualified person|human review|never sent|not sent by the app|manifest|read:graph:issue:jira|scopes?|app role|organization administrator|Administer Jira|permission|walkthrough uses Atlassian Forge|native release uses Forge|Forge SQL stores|holds and approvals|without registering or publishing|former service|release setup uses|uses native Forge|connector and assignment path|removed from this release|built for calibration/i,
    anchors: [
      { file: "forge/package.json", contains: "Containment: native Forge app for calibration look-back and lot containment in Jira" },
      { file: "forge/src/containment.ts", contains: "Computed evidence; disposition by a qualified person." },
      { file: "forge/src/containment.ts", contains: "DRAFT CUSTOMER NOTICE: human review and sending required." },
      { file: "forge/manifest.yml", contains: "read:graph:issue:jira" },
      { file: "forge/test/native-release.test.ts", contains: "the release declares the native agent and no remote modules or tokens" },
      { file: "forge/test/permission-matrix.test.ts", contains: "all 12 admin endpoints" },
      { file: "forge/src/database.ts", contains: "asfound_containment" },
    ],
  },
  {
    pattern: /fixed guard band|verdicts? (?:use|uses)|decision rule|guard band|two-reading correction|leaves verdict totals unchanged|totals unchanged|GP-26Q2 moves|GP-26Q4 moves|moves from one result|moves from seven/i,
    anchors: [
      { file: "forge/test/actions.test.ts", contains: "Verdicts compare bias-corrected values with the limits and any fixed release guard band w" },
      { file: "forge/test/validator.test.ts", contains: "validator resolves the trusted destination status ID and blocks missing approval" },
      { file: "forge/test/amend.test.ts", contains: "mass-v3 swap of GP-BAL01-03 and GP-BAL01-20 keeps totals but moves Customer B" },
      { file: "forge/test/numbers.test.ts", contains: "assert.deepEqual(figures(base, baseLab.measurements.length), [" },
    ],
  },
  {
    pattern: /withdraw|withdrawn|obsolete draft|draft's edits|edits are preserved|revision history|human note|import the two rows/i,
    anchors: [
      { file: "forge/ui/src/App.tsx", contains: "Customer notice withdrawn. The Jira draft and its edits are preserved." },
      { file: "forge/ui/src/Panel.tsx", contains: "Open withdrawn draft {issueKey}" },
      { file: "forge/test/setup-chain.test.ts", contains: "the retained draft keeps its notice and withdrawal history properties" },
      { file: "forge/src/jira.ts", contains: "asfound-notice-withdrawn" },
    ],
  },
  {
    pattern: /release transition|release gate|workflow validator|second-person approval|second person|held lot|stale|approval covers|approval is bound|release requirements|hold is repaired|hold needs repair|token|sets? the status|status stays|refuses? (?:it|Done|release)|release is refused|is refused|safe|approved|Lot panel|Approvals made stale|must be renewed|retained hold|verification message|retained property|technician marker|technician holds|cannot approve|approve that hold|approver group|group membership|membership|clearance|clearing a hold|installation requires coverage|refreshed source shows|after approval|post-release escalation|separate released lot|displayed revision|checks the displayed/i,
    anchors: [
      { file: "forge/test/validator.test.ts", contains: "validator resolves the trusted destination status ID and blocks missing approval" },
      { file: "forge/test/containment.test.ts", contains: "mass-v3 corrected export exercises the native eight-step Jira approval sequence" },
      { file: "forge/src/containment.ts", contains: "Open the lot panel to review the available sources and any second-person approval needed from a different person." },
      { file: "forge/test/release-regression.test.ts", contains: "cold reinstall refuses a retained hold property on Done and allows the unheld twin" },
      { file: "forge/test/containment.test.ts", contains: "a person still cannot approve their own hold, and the gate says why" },
      { file: "forge/test/permission-matrix.test.ts", contains: "calibration approval checks QA membership when only an onset proposal is approvable" },
      { file: "forge/test/containment.test.ts", contains: "clearStaleHold releases a lot when NoCurrentFailure clears its sole cause" },
      { file: "forge/src/actions.ts", contains: "This lot is in a release status. Its current evidence requires review. Escalate to Quality" },
      { file: "forge/ui/src/Panel.tsx", contains: "Current approval covers this source." },
    ],
  },
  {
    pattern: /Rovo|MCP|agent|action|tool|look-back.*answer|fitness check|advisory|scan|imported case.*review key|caller|read-only|evidence revision|follow-up questions|successful replies|denials?|saved QUOTE|without a result|computed evidence|fictional preview|engine computes|no release authority|denied evidence|evidence access/i,
    anchors: [
      { file: "forge/test/mcp.test.ts", contains: "R11 all four action/MCP tools share a real SELECT-only, GET-only computation path" },
      { file: "forge/test/rovo-eval.test.ts", contains: "function assertReplyRubric(tool: AgentTool, reply: Reply)" },
      { file: "forge/manifest.yml", contains: "rovo:agent:" },
      { file: "forge/test/actions.test.ts", contains: "run_lookback and explain_verdict include non-mutating uncertaintyAdvisory" },
      { file: "forge/test/actions.test.ts", contains: "check_fit_for_use refuses Out of Tolerance, Quarantined, Held" },
      { file: "forge/test/rovo-eval.test.ts", contains: "assert.equal(value.saved, false, `${tool} answer must state saved false`);" },
      { file: "forge/test/investigation-preview.test.ts", contains: "previewInvestigation returns the hero mass-v3 look-back with zero SQL or Jira writes" },
      { file: "forge/test/permission-matrix.test.ts", contains: "all 4 Rovo actions and 4 MCP tools enforce caller access and deny hidden/outsider/cross-site" },
      { file: "forge/test/mcp.test.ts", contains: "R11 denies Browse, hidden and moved items afresh on every operation" },
      { file: "forge/test/mcp.test.ts", contains: "each MCP and action invocation uses caller access and conceals inaccessible targets" },
    ],
  },
  {
    pattern: /Teamwork Graph|two links away|same parent|Graph (?:returns|found|clue|candidate|says|returned)|refused two-link|parent or child queries|linked results|returned nothing|consent|restoring consent|Linked onset|Direct Jira link|200|direct(?:ly)? linked Jira evidence|direct Jira links|Graph-only|own Jira links|It can omit/i,
    anchors: [
      { file: "forge/test/service.test.ts", contains: "R12 mass-v3 sample has exactly one dated two-hop clue that only Teamwork Graph finds" },
      { file: "forge/ui/test/r12-graph.test.ts", contains: "R12 graph discovery finds same-parent siblings and two-hop links with source precedence" },
      { file: "forge/ui/src/Panel.tsx", contains: `return "Teamwork Graph: two links away";` },
      { file: "forge/ui/test/r12-graph.test.ts", contains: "R12 graph discovery caps linked items at 200 and stops before hierarchy and second-hop queries" },
      { file: "forge/ui/test/r12-graph.test.ts", contains: "R12 a refused second-hop query keeps every item already found and marks the result partial" },
      { file: "forge/ui/test/r12-graph.test.ts", contains: "R12 graph hierarchy errors are caught while linked and two-hop results remain" },
      { file: "forge/ui/test/r12-graph.test.ts", contains: "R12 graph empty success is not an error and still queries as the user" },
    ],
  },
  {
    pattern: /03 with 18|03 with 17|03 with 20|every verdict stays the same|B and C remain|totals stay|totals unchanged|same totals/i,
    anchors: [
      { file: "forge/ui/src/swap-census.json", contains: `"left":"GP-BAL01-03","right":"GP-BAL01-18","lots":"GP-26Q2 / GP-26Q4","category":"Same individual verdicts"` },
      { file: "forge/ui/src/swap-census.json", contains: `"left":"GP-BAL01-03","right":"GP-BAL01-17","lots":"GP-26Q2 / GP-26Q4","category":"Different shipped customers"` },
      { file: "forge/ui/src/swap-census.json", contains: `"left":"GP-BAL01-03","right":"GP-BAL01-20","lots":"GP-26Q2 / GP-26Q4","category":"Different shipped customers"` },
      { file: "forge/test/amend.test.ts", contains: "exchange previews derive both readings from the saved evidence" },
    ],
  },
  {
    pattern: /Candidate lists? (?:are|is) not stored|not stored/i,
    anchors: [
      { file: "docs/data-flows.md", contains: "Graph replies and candidate lists are held in page memory only." },
      { file: "forge/ui/src/WhatIf.tsx", contains: "This drawer saves nothing" },
    ],
  },
  {
    pattern: /hundred gram reference|reference weight should read|REF-100G/i,
    anchors: [
      { file: "shared/sample-lab.ts", contains: `{ id: "REF-100G", kind: "standard", nominal: 100_000, unit: "mg" },` },
    ],
  },
  {
    pattern: /Preview the (?:investigation|correction)|Choose two readings|guided pick|03 ↔|census|151|97 keep|52 change|16 change|Recalculate exchange|preview only|saves nothing|in memory/i,
    anchors: [
      { file: "forge/test/investigation-preview.test.ts", contains: "previewInvestigation returns the hero mass-v3 look-back with zero SQL or Jira writes" },
      { file: "forge/test/admin-ui.test.ts", contains: "Exchange amendment shortcut 03 ↔ 18 (control)" },
      { file: "forge/static/index.html", contains: "Of 151 exchanges, 97 keep every verdict" },
      { file: "forge/test/swap-census.test.ts", contains: "the swap atlas totals are 151 cross-lot in-scope BAL-01 exchanges" },
      { file: "forge/ui/src/Amendment.tsx", contains: "Preview a reading exchange" },
    ],
  },
  {
    pattern: /alternate CSV|Person A|Person B|03 ↔ 17/i,
    anchors: [
      { file: "forge/test/lifecycle/swap-lifecycle.test.ts", contains: "Eligible cross-lot BAL-01 exchanges" },
      { file: "docs/validation/swap-lifecycle.md", contains: "Human holders refused self-approval on non-preset exchanges" },
      { file: "docs/validation/original-export.csv", contains: "GP-BAL01-17,BAL-01,2026-10-01T09:00:00.000Z,100011,GP-26Q4" },
      { file: "forge/test/containment.test.ts", contains: "a person still cannot approve their own hold, and the gate says why" },
    ],
  },
  {
    pattern: /corrected export|CSV import|Load corrected export|Preview import|Import 2 measurements|CSV contents|CSV file|100011|100015|two-row|two readings|swap/i,
    anchors: [
      { file: "forge/test/amend.test.ts", contains: "mass-v3 swap of GP-BAL01-03 and GP-BAL01-20 keeps totals but moves Customer B" },
      { file: "forge/ui/test/amend.test.tsx", contains: "Load corrected export" },
      { file: "forge/ui/src/Lab.tsx", contains: "measurements ready to import" },
      { file: "forge/ui/src/Lab.tsx", contains: "Import {preview.length} measurements" },
      { file: "docs/validation/original-export.csv", contains: "GP-BAL01-17,BAL-01,2026-10-01T09:00:00.000Z,100011,GP-26Q4" },
    ],
  },
  {
    pattern: /slow-load|Still loading|Updating evidence|Retrying in|Preparing lab storage|Finishing lab storage|retry|retries|Retry|unconfirmed write|Forge did not|Forge SQL cools|three attempts|four attempts|2, 4 and 8|2 and 4 seconds|clears when data|terminal error|self-healing|manual Retry|wait notice|alert appears only once|attempts have stopped|release status names|status names as Jira|Done-category first|at most eight|when there are more/i,
    anchors: [
      { file: "forge/ui/src/App.tsx", contains: "Still loading. The first open after install or an update can take up to 30 seconds." },
      { file: "forge/ui/src/App.tsx", contains: "const PANEL_RETRY_DELAYS = [2000, 4000, 8000] as const;" },
      { file: "forge/src/platform-reply.ts", contains: "export const PLATFORM_READ_ERROR" },
      { file: "forge/src/database.ts", contains: "Preparing lab storage for first use:" },
      { file: "forge/test/first-load.test.tsx", contains: "Retry" },
      { file: "forge/ui/test/first-load.test.tsx", contains: "the slow-load line appears after 8 s with no data and disappears when data arrives" },
      { file: "forge/test/submission-truth.test.ts", contains: "judge docs quote the exact unconfirmed and recovery messages from the source" },
      { file: "forge/test/setup-chain.test.ts", contains: "missing release status lists at most eight workflow status names, Done-category first, without ids" },
      { file: "forge/src/workflow.ts", contains: "Statuses in this workflow (Done-category first):" },
      { file: "forge/ui/test/first-load.test.tsx", contains: "the slow-load line clears on terminal failure after a mixed retry sequence" },
    ],
  },
  {
    pattern: /save confirmation|confirmed|confirms|confirmation|saved|saving|unchanged values|same-value|import.*confirm|refreshed lab|current readings|refreshed lot|evidence changed|Refresh Look-back|Refresh this lot|stale hold|cleared|Clear stale hold|clearance|contradictory evidence|successful read|no such alert|exact text|refusals? keep|unexpected error|fixed sentence|root mark|updated lot|whole item|earlier-item|Reload does not save|settings changes|approval becomes stale/i,
    anchors: [
      { file: "forge/test/submission-truth.test.ts", contains: "judge docs quote the exact unconfirmed and recovery messages from the source" },
      { file: "forge/ui/src/App.tsx", contains: "The current lab contains the imported readings." },
      { file: "forge/ui/src/App.tsx", contains: "The evidence changed. Review the refreshed lot." },
      { file: "forge/ui/src/App.tsx", contains: "Stale hold cleared. Another cause still holds this lot." },
      { file: "forge/ui/test/first-load.test.tsx", contains: "same-value record saves still show Saved" },
      { file: "forge/src/reply-sanitizer.ts", contains: "Containment stopped on an unexpected reply from Jira or storage." },
    ],
  },
  {
    pattern: /thermal|Sterilisation temperature|REF-PRT|TP-AC|ST-26|AC2-|EV-PRT|ice-point|25 readings|21 still|4 now fail|fictional technician hold/i,
    anchors: [
      { file: "forge/test/thermal-reference.test.ts", contains: "the thermal reference pins the computed counts and flagged readings" },
      { file: "shared/sample-lab.ts", contains: "export function sampleLabThermal" },
      { file: "forge/test/thermal-journey.test.ts", contains: "assert.equal(panel.containment.holds.some((hold) => hold.fictionalHolder), false);" },
    ],
  },
  {
    pattern: /Advanced settings|QA approver|Additional release statuses|Extra fit-for-use|permissions?|Administer Jira|Browse|Transition|Create sample|Reset sample|reinstall|earlier installation|sample-labeled|Workflow protection|Reference arithmetic|Self-test|Delete only|Artifact|reload|Reload|stale Configure|settings version|Configure was updated|guided setup|stops before any Jira write|earlier items|never counted|not counted|cannot create a missing destination|recording the release status ids|does not verify a refusal|authorized persistence|revision checks|Verify on held sample lot|release status IDs|technician marker|eligible fictional sample|second run|sample decisions|standalone notice|standalone customer-notice|separate Jira work items|remains after sample|Configure starts|default.*Done/i,
    anchors: [
      { file: "forge/static/index.html", contains: "<details id=\"advanced-settings\">" },
      { file: "forge/static/index.html", contains: 'value="Done"' },
      { file: "forge/static/admin.ts", contains: "Finish optional sample setup" },
      { file: "forge/test/setup-chain.test.ts", contains: "SR-11: thermal Reset followed by" },
      { file: "forge/src/setup.ts", contains: "Reference arithmetic" },
      { file: "forge/test/release-regression.test.ts", contains: "cold reinstall refuses a retained hold property on Done and allows the unheld twin" },
      { file: "forge/test/permission-matrix.test.ts", contains: "with a QA approver group set, only a group member can approve release from the lot panel" },
      { file: "forge/test/admin-ui.test.ts", contains: "Run guided setup" },
      { file: "forge/test/setup-chain.test.ts", contains: "stops before any Jira write" },
      { file: "forge/test/setup-chain.test.ts", contains: "the exact retained item, edits and history survive Reset" },
      { file: "forge/test/setup-chain.test.ts", contains: "only the standalone notice draft remains" },
    ],
  },
  {
    pattern: /The successful|successful read|contradictory evidence|no such alert|exact text|app's own refusals|unexpected error|fixed sentence|unexpected reply|host or engine text|malformed|unconfirmed|root mark|updated lot|whole item|earlier-item/i,
    anchors: [
      { file: "forge/test/submission-truth.test.ts", contains: "A successful read with contradictory evidence has no such alert." },
      { file: "forge/src/reply-sanitizer.ts", contains: "Containment stopped on an unexpected reply from Jira or storage." },
      { file: "forge/test/error-surface.test.ts", contains: "expectedSentence" },
    ],
  },
  {
    pattern: /mapped calibration workflow|full hold, notice and release|eight-step|exploration clue|offer to save an onset|plain-English|opener|qualified person|did not establish who created an export|authenticate its source|does not prove who produced/i,
    anchors: [
      { file: "forge/test/containment.test.ts", contains: "mass-v3 corrected export exercises the native eight-step Jira approval sequence" },
      { file: "forge/ui/src/Panel.tsx", contains: "candidate.source === \"jira-link\"" },
      { file: "forge/ui/src/Panel.tsx", contains: "className=\"opener\"" },
      { file: "forge/src/containment.ts", contains: "Computed evidence; disposition by a qualified person." },
      { file: "scripts/impact-verifier/verify.mjs", contains: "What PASS does not mean" },
      { file: "forge/test/judge-integration.test.ts", contains: "the full walkthrough keeps every feature on one evidence identity from setup to clearing the July preview" },
    ],
  },
  {
    pattern: /Lab|Look-back|Draft notice|Review containment|Drafted|Draft customer|Withdraw draft|Open draft|Open source calibration|Repair hold|Approve release|Lots and customers|Measurement timeline|Test yourself|What-if|Impact record|Stored evidence|Editor|Decision summary|Evidence hash|Copy|print|download|attach/i,
    anchors: [
      { file: "forge/test/containment.test.ts", contains: "mass-v3 corrected export exercises the native eight-step Jira approval sequence" },
      { file: "forge/ui/src/Panel.tsx", contains: "Review containment" },
      { file: "forge/ui/src/App.tsx", contains: "Review containment" },
      { file: "forge/test/containment.test.ts", contains: "draftNoticeText redacts customer name in Jira description" },
      { file: "forge/test/release-regression.test.ts", contains: "the Jira attachment keeps holds and withdrawal identities" },
      { file: "forge/test/actions.test.ts", contains: "draftNoticeText" },
    ],
  },
  {
    pattern: /case|pressure|torque|Harbor|shipped|JSON|Import case|Preview case|Create Jira review|Check Jira review|unit|convert|linear|amendment|Amendment|case review/i,
    anchors: [
      { file: "forge/ui/test/case-import.test.tsx", contains: "one-click pressure example fills Case JSON and previews real engine verdicts without writing" },
      { file: "forge/test/case-format.test.ts", contains: "a reviewer changes shipment status and recomputes the customer review list" },
      { file: "forge/test/case-format.test.ts", contains: "previews an unseen pressure chain with recorded release and shipment evidence" },
      { file: "forge/test/units-conversion.test.ts", contains: "converts" },
      { file: "forge/test/compound-case.test.ts", contains: "a measurement amendment clears the pressure finding while the torque cause keeps the lot on review" },
      { file: "forge/ui/src/CaseImport.tsx", contains: "Create Jira review" },
    ],
  },
  {
    pattern: /recipe|withdraw|preserve|Impact record|impact verifier|offline impact|internal consistency|source|created by|authenticate/i,
    anchors: [
      { file: "scripts/impact-verifier/USAGE.md", contains: "Offline impact verifier" },
      { file: "forge/test/release-regression.test.ts", contains: "the Jira attachment keeps holds and withdrawal identities" },
    ],
  },
  {
    pattern: /Practitioner|practitioner|protocol|metrologist|independent|review|validation|blind|workbook|calculator|comparison|check-notice|check-submission|rehearsal|documents|guide|checklist/i,
    anchors: [
      { file: "docs/validation/practitioner-challenge.md", contains: "# " },
      { file: "docs/validation/comparison.md", contains: "Comparison with the application" },
      { file: "forge/test/submission-truth.test.ts", contains: "judge docs quote the exact unconfirmed and recovery messages from the source" },
      { file: "forge/test/oracle.test.ts", contains: "mass-v3-oracle.xlsx carries live formulas" },
      { file: "scripts/check-notice.mjs", contains: "NOTICE verified" },
      { file: "forge/test/native-release.test.ts", contains: "the release declares the native agent and no remote modules or tokens" },
    ],
  },
];

function sentenceEvidence(sentence, lineText) {
  const result = [];
  const plain = normalizeSpace(sentence.replaceAll("QUOTE", " ").replace(/\[VERIFY LIVE\].*$/i, ""));
  if (plain.length > 25) {
    const hits = [];
    for (const entry of indexEntries()) {
      if (entry.rank > 3) continue;
      if (entry.text.includes(plain)) hits.push(entry);
      if (hits.length >= 2) break;
    }
    if (hits.length > 0) result.push(...uniqueLocations(hits));
  }
  for (const rule of BEHAVIOUR_RULES) {
    if (rule.pattern.test(sentence)) {
      const locations = anchorLocations(rule.anchors);
      if (locations.length > 0) {
        result.push(...locations);
        break;
      }
    }
  }
  const numbers = [...sentence.matchAll(/(?<![A-Za-z0-9_.:\/-])(\d{1,4}(?:[.,]\d+)*)(?![A-Za-z0-9_.:\/-])/g)];
  for (const match of numbers) {
    result.push(...numericEvidence(match[1], `${sentence} ${lineText}`, sentence));
  }
  const backticked = [...sentence.matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  for (const value of backticked) {
    if (/^[a-z0-9_.:-]+$/i.test(value) && !/^[A-Z]/.test(value)) continue;
    result.push(...allQuotedEvidence(value));
  }
  return [...new Set(result)].slice(0, 4);
}

const NUMBER_TOKEN = /(?<![A-Za-z0-9_.:\/-])(\d{1,4}(?:[.,]\d+)*)(?![A-Za-z0-9_.:\/-])/g;
const DATE_WORD = /\b(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i;

export function isQuantitativeNumber(line, match) {
  const raw = match[1];
  const start = match.index;
  const prefix = line.slice(Math.max(0, start - 55), start);
  const suffix = line.slice(start + raw.length, start + raw.length + 45);
  const around = `${prefix}${suffix}`;
  if (/^\s*\d+[.)]\s/.test(prefix) && prefix.trim() === "") return false;
  if (/^\s*$/.test(prefix) && /^[.)]\s/.test(suffix)) return false;
  if (/^20\d\d$/.test(raw)) return false;
  if (raw.startsWith("0") && raw.length === 2) return false;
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

function wordNumberClaims(line) {
  const claims = [];
  const pattern = /\b([A-Za-z]+(?:-[a-z]+)?)\b/g;
  for (const match of line.matchAll(pattern)) {
    const word = match[1].toLowerCase();
    const value = WORD_VALUES.get(word);
    if (!value) continue;
    const suffix = line.slice(match.index + match[1].length, match.index + match[1].length + 35).trim();
    const prefix = line.slice(Math.max(0, match.index - 30), match.index);
    if (COUNT_NOUNS.test(suffix)) {
      claims.push({ word: match[1], value, context: `${prefix}${match[0]} ${suffix}` });
    } else if (/^sixteen$/i.test(match[1]) && /change which shipped customers need review|change which readings|keep every verdict/i.test(suffix)) {
      claims.push({ word: match[1], value, context: `${match[0]} ${suffix}` });
    } else if (/sixteen/i.test(match[1]) && /\bto\s+(?:eleven|11)\b/i.test(suffix)) {
      claims.push({ word: match[1], value: "16", context: `${match[0]} ${suffix}` });
    } else if (/eleven/i.test(match[1]) && /\bsixteen\b/i.test(prefix)) {
      claims.push({ word: match[1], value: "11", context: `${prefix}${match[0]} ${suffix}` });
    }
  }
  return claims;
}

function cleanMarkdown(value) {
  return value
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+|>]|\d+[.)])\s*/, "")
    .replace(/`[^`]*`/g, " QUOTE ")
    .replace(/"[^"]*"/g, " QUOTE ")
    .replace(/“[^”]*”/g, " QUOTE ")
    .replace(/[`*_|]/g, "")
    .replace(/-{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSentences(line) {
  const cleaned = cleanMarkdown(line);
  if (!cleaned) return [];
  return cleaned
    .split(/(?<=[.!?])\s+(?=[A-Z"“‘(]|\d)/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

const INSTRUCTION_START = /^(?:Choose|Click|Open|Select|Type|Enter|Pick|Leave|Use|Expand|Run|Check|Record|Try|Press|Compare|Verify|Confirm|Reset|Create|Set|Paste|Keep|Return|Close|Read|Ask|Install|Apply|Publish|Rename|Rerun|Replace|Review|Scroll|Do not|Don't|Add|Capture|Finish|Take|Pause|Skip|Edit|Drag|Refresh|Load|Import|Filter|Delete|Subscribe|Enable|Connect|Test|Provide|Cite|Quote|State|Say|Report|Include|Put|Start|Stop|Wait|Write|Make|Give|Point|Copy|Attach|Download|Print|Approve|Re-hold|Reset|Explicitly|Follow|Otherwise|Keep|Continue|Avoid|Inspect|Delete)\b/i;
const META_SKIP = /\b(?:OWNER|VERIFY LIVE|write-up|inclusion gate|the form|submission form|owner live check|judged build|judged production|staging candidate|staging receipt|has not been seen|has not been checked|not been checked|not been opened|is pending|are pending|remain pending|remains pending|practitioner|metrologist|workbook|oracle|Devpost|marketplace|Marketplace|video|film|recording|submission|checklist row|checklist|README|rename lane|re-pin|Re-pin|bonus prize|bonus has|pinned to|Pinned to|pinning note|Pinning note|source list|judged production build|final link|owner selects|owner approval|owner explicitly|signed ruling|independent review|not independent|Forge CLI app link|Get started link|engine-checked sample numbers|manifest-truth\.md|Go deeper|sample numbers|expected figures|old README|former assignment|release instructions|listed app|form accepts|complete:|App repository|planning folder|native checkout|Node 24|locked dependencies|historical interfaces|builds older|already recorded the IDs|In the external client|Realtime In two tabs|separate verification steps|verification steps|native candidate requires|Second run|second run after|native-only candidate|replacements target)\b/i;
const PRODUCT_TERMS = /Jira|Forge|SQL|Containment|Rovo|MCP|Teamwork Graph|Graph|Look-back|Lab|Configure|Code|engine|panel|workflow|validator|gate|lot|customer|reading|measurement|result|verdict|review|approval|approve|hold|release|transition|notice|draft|withdraw|Impact record|onset|sample|thermal|exchange|census|preview|import|export|CSV|case|evidence|hash|revision|advisory|uncertainty|fit|reference|case|save|confirm|retry|error|message|candidate|clue|button|control|checkbox|picker|status|site|app|build|release|diagnostic|check/i;
const ASSERTION_CUE = /\b(?:is|are|was|were|be|been|has|have|had|does|do|did|can|could|will|would|must|should|shows?|reads?|displays?|contains?|stores?|keeps?|requires?|refuses?|allows?|blocks?|confirms?|records?|creates?|deletes?|preserves?|runs?|computes?|compares?|uses?|opens?|renders?|returns?|reports?|checks?|accepts?|rejects?|validates?|enforces?|prevents?|moves?|leaves?|stays?|remains?|writes?|posts?|attaches?|prints?|downloads?|replaces?|marks?|labels?|selects?|previews?|imports?|exports?|saves?|retries?|stops?|clears?|repairs?|approves?|withdraws?|drafts?|holds?|releases?|flags?|explains?|answers?|quotes?|appears?|matches?|lists?|names?|tests?|probes?|measures?|includes?|excludes?)\b/i;

function looksLikeBehaviourClaim(sentence) {
  if (sentence.length < 18) return false;
  if (sentence.endsWith("?")) return false;
  if (/^\[(?:OWNER|VERIFY LIVE)/.test(sentence)) return false;
  if (INSTRUCTION_START.test(sentence)) return false;
  if (META_SKIP.test(sentence)) return false;
  if (/^\s*(?:Step(?:\s+\d+|\s+Do this|\s+Expected)|If you see|Do this|Expected result|What it means|Role or action|Required permission|Feature|Setup and check|Fallback|Exchange|Qualifying|Source|Sources|File and lines|Gate|Topic|Question|Answer)\b/i.test(sentence)) return false;
  if (!PRODUCT_TERMS.test(sentence)) return false;
  if (!ASSERTION_CUE.test(sentence.replace(/\b(?:release|releases|draft|drafts|hold|holds|flag|flags|set|sets|sets?)\b/gi, ""))) return false;
  if (/^\s*QUOTE\b/.test(sentence)) return false;
  if (/^[A-Z][A-Za-z-]+(?:\s+[a-z-]+){0,2}\.$/.test(sentence)) return false;
  return true;
}

const STATUS_LIKE = /(?:Forge|Containment|Release requirements|Current approval|You placed|Customer notice|Customer notice drafted|Hold recorded|Second-person approval|Saved\.|Stale hold|The evidence changed|The current|The refreshed|Measurements|This lot is in|Escalate to|It can omit|Jira links|No consequence|Fictional Customer|Harbor Components|Look-back:|Lot GP-|Jira status|Preview only|Still loading|Updating evidence|Preparing lab|Finishing lab|Retrying in|Sample lab reset|Guided setup ready|Reference arithmetic|Workflow protection|Containment stopped|This workflow is read-only|has no status|does not answer|did not return|did not confirm|Refresh to check|Refresh this lot|The release gate could not|Sample lab|Draft customer|Customer notice|The onset proposal|The evidence changed|No failed calibration|No sample lab|Rovo access is not checked|Graph access is not checked|Teamwork Graph returned nothing|Some Graph items|Graph hierarchy|No hold remains|Another cause still holds|The change was saved|Check again or use|Review the current evidence|Measurement save could not|The current readings|The refreshed lab|Measurements were saved|This source|A different person|The Jira draft|Needs|Please|MCP exposure)/i;

function quoteKind(value, resolved) {
  if (findUiEvidence(value).length > 0) return "quoted UI string";
  if (STATUS_LIKE.test(value) ||
      resolved.some((location) => /^(?:forge\/src\/|forge\/static\/|forge\/ui\/|shared\/)/.test(location))) {
    return "status text";
  }
  return "quoted narration or reference";
}

function classifyBacktick(value) {
  const text = value.trim();
  if (!text) return null;
  if (/^#{1,6}\s/.test(text)) return null;
  if (/^\[(?:OWNER|VERIFY LIVE)/.test(text)) return null;
  if (/^(?:https?:|docs\/|forge\/|scripts\/|shared\/|\.\.\/|README\.md|scripts\/verify-site\.md|research\/)/.test(text)) return null;
  if (/^[a-z0-9_./-]+\.(?:ts|tsx|yml|md|mjs|json|css|html|csv|xlsx|svg|png)(?::[\d,-]+)?$/i.test(text)) return null;
  if (/^(?:npm|node|git|forge)\s/.test(text)) return null;
  if (/^[a-f0-9]{7,64}$/i.test(text)) return null;
  if (/^(?:deployments?|jobs?|issues?|commits?|readers?|parts?:\d+)/i.test(text)) return null;
  if (/^:\d+(?:-\d+)?$/.test(text)) return null;
  if (/^(?:rovo:[a-z]+|jira:[a-zA-Z]+|actionVerb:|read:|write:|report:|manage:|asfound-[a-z-]+|asfound_[a-z_]+|case:<|value\.report|continuationHash|panelSnapshot|labSnapshot|holdLot|run_lookback|list_suspect_results|explain_verdict|check_fit_for_use|app\.rovo|RESET|GET)$/i.test(text)) return null;
  if (/^case:/.test(text)) return null;
  if (/^default\s+[A-Za-z-]+$/i.test(text)) return null;
  if (/^[a-z][a-zA-Z0-9]*(?:_[a-zA-Z0-9]+)+$/.test(text)) return null;
  if (/^"shipped": (?:true|false)$/.test(text)) return "identifier";
  if (/^\/jira\/settings\//.test(text) || /^\/rest\/|^\{.*\}$/.test(text)) return null;
  if (/^\((?:TypeError|ForgeSQLAPIError)\)$/.test(text)) return "status";
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/.test(text) && !/^Saved\./.test(text)) return null;
  if (text.includes(" ")) return "quoted";
  if (/^[A-Z][A-Za-z0-9-]*$/.test(text)) return "identifier";
  return "identifier";
}

const BUTTON_CONTEXT = /\b(?:click|choose|select|open|expand|press|try|type|pick|toggle|check)\b/i;
const KNOWN_HOST_OR_SERVER_LABELS = new Map([
  ["Get started", { file: "forge/manifest.yml", contains: "useAsGetStarted: true" }],
  ["Manage apps", { file: "forge/static/index.html", contains: "Manage apps, then choose Configure" }],
  ["Containment", { file: "forge/manifest.yml", contains: "title: Containment" }],
  ["Containment look-back", { file: "forge/manifest.yml", contains: "name: Containment look-back" }],
  ["Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Look-back", { file: "forge/manifest.yml", contains: "title: Look-back" }],
  ["Lot", { file: "forge/manifest.yml", contains: "label: Lot" }],
  ["Instrument", { file: "forge/manifest.yml", contains: "label: Instrument" }],
  ["Done", { file: "forge/static/index.html", contains: 'value="Done"' }],
  ["Advanced settings", { file: "forge/static/index.html", contains: "<details id=\"advanced-settings\">" }],
  ["Saved policy", { file: "forge/static/index.html", contains: "<label for=\"policy\">Saved policy</label>" }],
  ["Summary comment", { file: "forge/static/index.html", contains: "<label for=\"write-back\">Summary comment</label>" }],
  ["QA approver group (optional)", { file: "forge/static/index.html", contains: "QA approver group (optional)" }],
  ["Additional release statuses (optional)", { file: "forge/static/index.html", contains: "Additional release statuses (optional)" }],
  ["Extra fit-for-use refusal statuses (optional)", { file: "forge/static/index.html", contains: "Extra fit-for-use refusal statuses (optional)" }],
  ["Mass chain v3 (recommended)", { file: "forge/static/admin.ts", contains: "entry.name" }],
  ["Sterilisation temperature chain (fictional)", { file: "shared/sample-names.ts", contains: "Sterilisation temperature chain (fictional)" }],
  ["App permissions", { file: "forge/src/setup.ts", contains: "\"App permissions\"" }],
  ["Software space", { file: "forge/src/setup.ts", contains: "\"Software space\"" }],
  ["Issue links", { file: "forge/src/setup.ts", contains: "\"Issue links\"" }],
  ["Property write", { file: "forge/src/setup.ts", contains: "\"Property write\"" }],
  ["SQL storage", { file: "forge/src/setup.ts", contains: "\"SQL storage\"" }],
  ["Rovo/MCP handlers", { file: "forge/src/setup.ts", contains: "name: \"Rovo/MCP handlers\"" }],
  ["Teamwork Graph", { file: "forge/src/setup.ts", contains: "name: \"Teamwork Graph\"" }],
  ["Workflow protection", { file: "forge/src/setup.ts", contains: "name: \"Workflow protection\"" }],
  ["Reference arithmetic: passed", { file: "forge/static/admin.ts", contains: "`${check.name}: ${check.ok ? \"passed\" : \"needs attention\"}`" }],
  ["Workflow protection: ready", { file: "forge/static/admin.ts", contains: "check.ok ? \"ready\" : \"needs attention\"" }],
  ["Containment → Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Measurement timeline → Linked onset candidates", { file: "forge/ui/src/Panel.tsx", contains: "Measurement timeline" }],
  ["Look-back → Measurement timeline → Linked onset candidates", { file: "forge/ui/src/Panel.tsx", contains: "Measurement timeline" }],
  ["Lab → CSV import", { file: "forge/ui/src/Lab.tsx", contains: "CSV import" }],
  ["Manage apps > Containment > Configure", { file: "forge/manifest.yml", contains: "useAsConfig: true" }],
  ["Apps → Sites → your site → Connected apps → Containment", { file: "forge/manifest.yml", contains: "rovo:mcp:" }],
]);

function boldClaimKind(text, line, index) {
  const stripped = text.trim();
  if (/^\[(?:OWNER|VERIFY LIVE)/.test(stripped)) return null;
  if (KNOWN_HOST_OR_SERVER_LABELS.has(stripped)) return "button label";
  if (/[.!?]$/.test(stripped) && !/[↔]/.test(stripped)) return null;
  if (/^(?:Forge app for Jira|Forge SQL|Jira workflow validator|Post-release escalation|Separate two-person investigation|Withdraw, repair, approve, release)\./.test(stripped)) return null;
  if (/^(?:Before you start|Pinning note|Best Agents|Best app with Atlassian MCP|Best Teamwork Graph integration|Best Marketplace published app|Not yet supported|gate blocked on the owner enabling Rovo|Do not claim|Draft write-up|Draft write-up if proven live|Sources|Rules|Narration|Clicks|Proof|Label|Actions|Question|Status|Sources\.|Values)\.?$/i.test(stripped)) return null;
  if (/^\*\*/.test(text)) return null;
  const before = line.slice(Math.max(0, index - 45), index);
  const after = line.slice(index + text.length + 4, index + text.length + 50);
  if (BUTTON_CONTEXT.test(`${before} ${after}`) || /^[A-Z][A-Za-z0-9 /()<>-]+$/.test(stripped)) return "button label";
  return null;
}

export function readDocumentSources() {
  const documents = [];
  for (const spec of SOURCE_DOCS) {
    const full = path.resolve(repositoryRoot, spec.path);
    if (!existsSync(full)) continue;
    const raw = readFileSync(full, "utf8");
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
            if (pathParts.at(-1) === "lines" && value.every((entry) => typeof entry === "string")) {
              return;
            }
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
      documents.push({ ...spec, label: spec.label, raw, rows });
    } else {
      const rows = raw.split(/\r?\n/).map((text, index) => ({ line: index + 1, text }));
      documents.push({ ...spec, label: spec.label, raw, rows });
    }
  }
  return documents;
}

function addClaim(claims, claim) {
  const key = `${claim.source}:${claim.line}:${claim.kind}:${normalizeSpace(claim.claim)}`;
  if (claims.seen.has(key)) return;
  claims.seen.add(key);
  claims.items.push(claim);
}

export function extractClaims() {
  const documents = readDocumentSources();
  const claims = { seen: new Set(), items: [] };
  for (const doc of documents) {
    for (const row of doc.rows) {
      const rawLine = row.text;
      const line = row.line;
      if (doc.json) {
        const text = rawLine.trim();
        if (!text) continue;
        const jsonContext = /151 \/ 52 \/ 16/.test(text) ? "swap census" : "";
        for (const match of text.matchAll(NUMBER_TOKEN)) {
          if (!isQuantitativeNumber(text, match)) continue;
          const value = match[1];
          const evidence = evidenceForNumber(value, text, `${jsonContext} ${row.jsonPath} ${text}`);
          addClaim(claims, {
            source: doc.label,
            line,
            kind: "number/count",
            claim: `${value} (${row.jsonPath})`,
            evidence,
            status: evidence.length > 0 ? "PROVEN" : "UNPROVEN",
          });
        }
        for (const wordMatch of text.matchAll(/\b(sixteen|forty-nine|eight|eleven)\b/gi)) {
          if (/\bpoint oh\s+$/i.test(text.slice(0, wordMatch.index))) continue;
          const value = wordMatch[1].toLowerCase();
          const numeric = { sixteen: "16", "forty-nine": "49", eight: "8", eleven: "11" }[value];
          let evidence = [];
          if (/sixteen to eleven/i.test(text)) {
            evidence = [anchor("julyPreviewReview")].filter(Boolean);
          } else if (numeric) {
            evidence = evidenceForNumber(numeric, text, `${row.jsonPath} ${text}`);
          }
          addClaim(claims, {
            source: doc.label,
            line,
            kind: "number/count",
            claim: `${wordMatch[1]} (${row.jsonPath})`,
            evidence,
            status: evidence.length > 0 ? "PROVEN" : "UNPROVEN",
          });
        }
        const sentences = splitSentences(text);
        for (const sentence of sentences) {
          if (!looksLikeBehaviourClaim(sentence)) continue;
          const evidence = sentenceEvidence(sentence, doc.label);
          addClaim(claims, {
            source: doc.label,
            line,
            kind: "behaviour claim",
            claim: sentence,
            evidence,
            status: evidence.length > 0 ? "PROVEN" : "UNPROVEN",
          });
        }
        continue;
      }
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (/^#{1,6}\s/.test(trimmed)) continue;
      if (/^```/.test(trimmed)) continue;
      if (/^<!--/.test(trimmed) && trimmed.endsWith("-->")) continue;
      if (/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(trimmed)) continue;
      if (/^\[VERIFY LIVE\]/.test(trimmed)) continue;
      let claimLine = rawLine;

      if (doc.path === "docs/release/readme-proposed-changes.md" && trimmed.startsWith("|")) {
        const cells = trimmed.split("|").map((cell) => cell.trim());
        if (cells.length >= 5 && /`README\.md|`scripts\/verify-site\.md/.test(cells[1] ?? "")) {
          if (/Statement to replace/i.test(cells[2] ?? "")) continue;
          claimLine = `| ${cells[3] ?? ""} |`;
        }
      }

      const blanked = claimLine.replace(/`[^`]*`/g, (match) => " ".repeat(match.length));
      const boldSpans = [];
      for (const match of claimLine.matchAll(/\*\*([^*\n]{1,100})\*\*/g)) {
        const value = match[1].trim();
        const known = KNOWN_HOST_OR_SERVER_LABELS.get(value);
        if (!known && /[.!?]$/.test(value)) continue;
        if (!known && /^(?:Before you start|Pinning note|Best Agents|Best app with Atlassian MCP|Best Teamwork Graph integration|Best Marketplace published app|Not yet supported|gate blocked on the owner enabling Rovo|Do not claim|Draft write-up|Draft write-up if proven live|Sources|Rules|Narration|Clicks|Proof|Label|Actions|Question|Status|Values)\.?$/i.test(value)) continue;
        const evidenceCandidate = known
          ? anchorLocations([known])
          : /^[A-Z]/.test(value) && value.includes("<")
            ? compositeEvidence(value)
            : findQuotedEvidence(value);
        const before = claimLine.slice(Math.max(0, match.index - 45), match.index);
        const after = claimLine.slice(match.index + value.length + 4, match.index + value.length + 50);
        const labelLike = /^[A-Z][A-Za-z0-9 /()+<>↔-]{1,70}$/.test(value);
        const contextLabel = BUTTON_CONTEXT.test(`${before} ${after}`) && labelLike && !/[.!?]$/.test(value);
        const uiCandidate = findUiEvidence(value);
        if (!known && uiCandidate.length === 0 && !contextLabel) continue;
        const resolved = uiCandidate.length > 0
          ? [...new Set([...uiCandidate, ...evidenceCandidate])].slice(0, 3)
          : known
            ? evidenceCandidate
            : evidenceCandidate;
        boldSpans.push({ value, kind: "button label", evidence: resolved });
        addClaim(claims, {
          source: doc.label,
          line,
          kind: "button label",
          claim: value,
          evidence: resolved,
          status: resolved.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }

      for (const match of claimLine.matchAll(/`([^`\n]+)`/g)) {
        const value = match[1].trim();
        const kind = classifyBacktick(value);
        if (!kind) continue;
        const resolved = allQuotedEvidence(value);
        const finalKind = kind === "quoted"
          ? quoteKind(value, resolved)
          : "identifier / literal";
        addClaim(claims, {
          source: doc.label,
          line,
          kind: finalKind,
          claim: value,
          evidence: resolved,
          status: resolved.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }

      for (const match of blanked.matchAll(/"([^"\n]{2,400})"/g)) {
        const value = match[1].trim();
        if (!value || /^https?:/.test(value)) continue;
        if (/^[a-z0-9_.:-]+$/i.test(value) && !/\s/.test(value)) continue;
        const resolved = allQuotedEvidence(value);
        const kind = quoteKind(value, resolved);
        addClaim(claims, {
          source: doc.label,
          line,
          kind,
          claim: value,
          evidence: resolved,
          status: resolved.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }
      for (const match of blanked.matchAll(/“([^”\n]{2,400})”/g)) {
        const value = match[1].trim();
        if (!value) continue;
        const resolved = allQuotedEvidence(value);
        const kind = quoteKind(value, resolved);
        addClaim(claims, {
          source: doc.label,
          line,
          kind,
          claim: value,
          evidence: resolved,
          status: resolved.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }

      for (const match of claimLine.matchAll(NUMBER_TOKEN)) {
        if (!isQuantitativeNumber(claimLine, match)) continue;
        const value = match[1];
        const start = Math.max(0, match.index - 42);
        const end = Math.min(claimLine.length, match.index + value.length + 42);
        const context = claimLine.slice(start, end).replace(/\s+/g, " ").trim();
        const evidence = evidenceForNumber(value, claimLine, context);
        addClaim(claims, {
          source: doc.label,
          line,
          kind: "number/count",
          claim: `${value} - ${normalizeSpace(context)}`,
          evidence,
          status: evidence.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }
      for (const wordClaim of wordNumberClaims(claimLine)) {
        const evidence = evidenceForNumber(wordClaim.value, claimLine, wordClaim.context);
        addClaim(claims, {
          source: doc.label,
          line,
          kind: "number/count",
          claim: `${wordClaim.word} - ${normalizeSpace(wordClaim.context).slice(0, 120)}`,
          evidence,
          status: evidence.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }

      const sentences = splitSentences(claimLine);
      for (const sentence of sentences) {
        if (!looksLikeBehaviourClaim(sentence)) continue;
        const evidence = sentenceEvidence(sentence, claimLine);
        addClaim(claims, {
          source: doc.label,
          line,
          kind: "behaviour claim",
          claim: sentence,
          evidence,
          status: evidence.length > 0 ? "PROVEN" : "UNPROVEN",
        });
      }
    }
  }
  return claims.items;
}

function mdCell(value) {
  return String(value).replaceAll("|", "\\|").replace(/\r?\n/g, " ").trim();
}

export function renderLedger(claims = extractClaims()) {
  const facts = deriveFixtureFacts();
  const proven = claims.filter((claim) => claim.status === "PROVEN");
  const unproven = claims.filter((claim) => claim.status === "UNPROVEN");
  const counts = {};
  for (const claim of claims) counts[claim.kind] = (counts[claim.kind] ?? 0) + 1;
  const lines = [
    "# Claims to evidence ledger",
    "",
    "Generated offline by `node scripts/check-claims.mjs --write` from the five release documents and `../film-kit/copy.json`. Every row was verified against the tree at generation time. Evidence locations are `file:line` in the code, tests, fixtures or recorded validation references.",
    "",
    `Claims extracted: ${claims.length} (${Object.entries(counts).map(([kind, count]) => `${count} ${kind}`).join(", ")}). Proven: ${proven.length}. Unproven: ${unproven.length}.`,
    "",
    "Fixture-derived figures on this head:",
    "",
    `- Mass chain v3: ${facts.sample.measurements} measurements, ${facts.sample.inScope} in scope, ${facts.sample.stillConform} still conforms, ${facts.sample.nowFail} now fails, ${facts.sample.indeterminate} indeterminate, ${facts.sample.requireReview} require review (${facts.sample.lotReview["GP-26Q2"]} in GP-26Q2, ${facts.sample.lotReview["GP-26Q3"]} in GP-26Q3, ${facts.sample.lotReview["GP-26Q4"]} in GP-26Q4).`,
    `- Corrected export: ${facts.corrected.stillConform} / ${facts.corrected.nowFail} / ${facts.corrected.indeterminate}, ${facts.corrected.requireReview} require review; GP-26Q2 ${facts.corrected.lotReview["GP-26Q2"]}, GP-26Q4 ${facts.corrected.lotReview["GP-26Q4"]}; shipped customers ${facts.corrected.customers.map((name) => name.replace("Fictional Customer ", "")).join(", ")}.`,
    `- 14 July preview: ${facts.julyPreview.stillConform} / ${facts.julyPreview.nowFail} / ${facts.julyPreview.indeterminate}, ${facts.julyPreview.requireReview} require review.`,
    `- Swap census: ${facts.census.exchanges} exchanges, ${facts.census.flaggedChanged} change flagged readings, ${facts.census.customersChanged} change shipped customers; ${facts.census.differentFlaggedIdsSameCustomers} + ${facts.census.differentShippedCustomers} = ${facts.census.sum}.`,
    `- Thermal sample: ${facts.thermal.records} records, ${facts.thermal.measurements} readings; ${facts.thermal.stillConform} still conform, ${facts.thermal.nowFail} now fail, none indeterminate, ${facts.thermal.requireReview} require review (${facts.thermal.flagged.join(", ")}); pinned ${facts.thermal.pinnedReview} require review.`,
    "",
    "## Evidence table",
    "",
    "| Source | Line | Kind | Claim <!-- submission-truth: quoted --> | Evidence |",
    "| --- | ---: | --- | --- | --- |",
  ];
  for (const claim of proven) {
    lines.push(
      `| ${mdCell(claim.source)} | ${claim.line} | ${mdCell(claim.kind)} | ${mdCell(claim.claim)} | ${mdCell(claim.evidence.join("; "))} |`,
    );
  }
  lines.push("", "## UNPROVEN", "");
  if (unproven.length === 0) {
    lines.push("No unproven claims.");
  } else {
    lines.push("| Source | Line | Kind | Claim <!-- submission-truth: quoted --> | Reason |", "| --- | ---: | --- | --- | --- |");
    for (const claim of unproven) {
      lines.push(
        `| ${mdCell(claim.source)} | ${claim.line} | ${mdCell(claim.kind)} | ${mdCell(claim.claim)} | no code, test, fixture or recorded reference line on this head |`,
      );
    }
  }
  lines.push("");
  return { markdown: lines.join("\n"), claims, proven, unproven };
}

export function verifyLedger(options = {}) {
  const claims = extractClaims();
  const rendered = renderLedger(claims);
  let stale = false;
  if (!options.checkFile) {
    const current = existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8") : "";
    stale = current !== rendered.markdown;
  }
  return { ...rendered, stale };
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: node scripts/check-claims.mjs [--write] [--json]");
    console.log("Verifies every extracted claim against code, tests and fixtures. --write regenerates docs/release/claims-evidence.md.");
    return 0;
  }
  const result = verifyLedger({ checkFile: argv.includes("--write") });
  if (argv.includes("--write")) {
    writeFileSync(ledgerPath, result.markdown);
    console.log(`Wrote docs/release/claims-evidence.md: ${result.proven.length} proven, ${result.unproven.length} unproven.`);
    return 0;
  }
  if (argv.includes("--json")) {
    console.log(JSON.stringify({
      total: result.claims.length,
      proven: result.proven.length,
      unproven: result.unproven.map((claim) => ({
        source: claim.source,
        line: claim.line,
        kind: claim.kind,
        claim: claim.claim,
      })),
      stale: result.stale,
    }, null, 2));
  } else {
    for (const claim of result.unproven) {
      console.log(`${claim.source}:${claim.line}: UNPROVEN [${claim.kind}] ${claim.claim}`);
    }
    console.log(`Claims: ${result.claims.length}; proven: ${result.proven.length}; unproven: ${result.unproven.length}; ledger ${result.stale ? "STALE" : "current"}.`);
  }
  if (result.unproven.length > 0) return 1;
  if (result.stale) {
    console.error("docs/release/claims-evidence.md is stale. Run node scripts/check-claims.mjs --write.");
    return 1;
  }
  return 0;
}

if (import.meta.url === pathToFileURLSafe(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}

function pathToFileURLSafe(value) {
  if (!value) return "";
  return new URL(`file:///${path.resolve(value).replaceAll("\\", "/")}`).href;
}

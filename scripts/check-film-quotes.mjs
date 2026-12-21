#!/usr/bin/env node
// Offline quote, pin, citation and live-marker guard for the Containment film documents.
// It checks every bold control label and quoted on-screen string in the four film
// documents against the candidate product source and the film-kit copy, using the
// same evidence approach as scripts/check-claims.mjs: exact normalized source
// literals, named rendered-template anchors, and a short explicit list of recorded
// film-only references (narration, slates and the physical balance reading).
// It also checks that the source pin in each film document matches the product
// source at HEAD, that file:line citations still point at the claimed lines, and
// that every [LIVE] marker maps to a live-proof requirements row or a receipt row.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deriveFixtureFacts, deriveRuntimeFacts, findUiEvidence } from "./check-claims.mjs";
import { MASS_V3_CORRECTIONS, SAMPLES } from "../shared/sample-lab.ts";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");

export const FILM_DOCS = [
  "docs/release/demo-script.md",
  "docs/release/shot-list.md",
  "docs/release/recording-sequence.md",
  "docs/release/judge-guide-final-owner-checklist.md",
];
const PIN_REQUIRED_DOCS = new Set([
  "docs/release/demo-script.md",
  "docs/release/shot-list.md",
  "docs/release/recording-sequence.md",
]);
export const COPY_PATH = "../film-kit/copy.json";
const LIVE_RECEIPT_PATHS = ["docs/release/live-receipts.md", "docs/validation/live-receipts.md"];
const PRODUCT_ROOTS = [
  "forge/ui/src",
  "forge/static/index.html",
  "forge/static/admin.ts",
  "forge/src",
  "shared",
  "forge/manifest.yml",
];
// Prompt and skill markdown is searched only for double-quoted strings, never
// for bold control labels or backticked on-screen strings.
const PROMPT_QUOTE_ROOTS = ["forge/agent", "forge/skills"];
const PRODUCT_DIFF_ROOTS = [
  "forge/ui/src",
  "forge/static/index.html",
  "forge/static/admin.ts",
  "forge/src",
  "shared",
  "forge/manifest.yml",
  "forge/agent",
  "forge/skills",
];
const SKIP_DIRECTORIES = new Set(["node_modules", "dist", ".git", "build", "generated", "assets"]);
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|html|css|yml|md)$/i;

const normalizeSpace = (value) => value.replace(/\s+/g, " ").trim();

function makeReader(root, overlays) {
  return {
    root,
    overlays: overlays ?? new Map(),
    exists(relativePath) {
      if (this.overlays.has(relativePath)) return true;
      return existsSync(path.resolve(root, relativePath));
    },
    read(relativePath) {
      if (this.overlays.has(relativePath)) return this.overlays.get(relativePath);
      return readFileSync(path.resolve(root, relativePath), "utf8");
    },
    readOrNull(relativePath) {
      return this.exists(relativePath) ? this.read(relativePath) : null;
    },
  };
}

function collectFiles(reader, roots) {
  const files = [];
  const visit = (relativePath) => {
    const full = path.join(reader.root, relativePath);
    const onDisk = existsSync(full);
    const prefix = `${relativePath}/`;
    const hasOverlayChildren = [...reader.overlays.keys()].some((key) => key.startsWith(prefix));
    if (!onDisk && !hasOverlayChildren) return;
    if (onDisk && statSync(full).isDirectory()) {
      for (const entry of readdirSync(full, { withFileTypes: true })) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        visit(path.posix.join(relativePath, entry.name));
      }
    } else if (!onDisk || SOURCE_EXTENSIONS.test(relativePath)) {
      files.push(relativePath);
    }
  };
  for (const root of roots) {
    const full = path.join(reader.root, root);
    if (existsSync(full) && statSync(full).isFile()) files.push(root);
    else visit(root);
  }
  return [...new Set(files)].sort();
}

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

function indexEntries(reader, roots) {
  return collectFiles(reader, roots).map((file) => {
    const raw = reader.read(file);
    const text = normalizeSpace(raw);
    return { file, text, decoded: file.endsWith(".html") ? normalizeSpace(decodeEntities(raw)) : text };
  });
}

function findInEntries(entries, needle) {
  const target = normalizeSpace(needle);
  if (!target) return null;
  for (const entry of entries) {
    if (entry.text.includes(target) || entry.decoded.includes(target)) return entry.file;
  }
  return null;
}

function buildProductIndex(reader) {
  const entries = indexEntries(reader, PRODUCT_ROOTS);
  const quoteEntries = indexEntries(reader, [...PRODUCT_ROOTS, ...PROMPT_QUOTE_ROOTS]);
  return {
    entries,
    findLiteral(needle) {
      return findInEntries(entries, needle);
    },
    findQuoteLiteral(needle) {
      return findInEntries(quoteEntries, needle);
    },
    contains(file, snippet) {
      if (!reader.exists(file)) return false;
      return reader.read(file).includes(snippet);
    },
  };
}

// Mirrors resolveCopy in film-kit/scripts/build-data.mjs.
function resolveFilmCopy(raw, facts) {
  const baseline = facts.scenarios.baseline;
  const corrected = facts.scenarios.correctedExport;
  const vars = {
    "baseline.stillConform": baseline.verdicts.stillConform,
    "baseline.nowFail": baseline.verdicts.nowFail,
    "baseline.indeterminate": baseline.verdicts.indeterminate,
    "baseline.requireReview": baseline.requireReview,
    "baseline.shippedCustomerLetters": baseline.shippedCustomers.join(" and "),
    "correctedExport.stillConform": corrected.verdicts.stillConform,
    "correctedExport.nowFail": corrected.verdicts.nowFail,
    "correctedExport.indeterminate": corrected.verdicts.indeterminate,
    "correctedExport.requireReview": corrected.requireReview,
    "correctedExport.shippedCustomerLetters": corrected.shippedCustomers.join(" and "),
    "sample.asFoundErrorMg": facts.sample.asFoundErrorMg,
    "sample.inScope": facts.sample.inScope,
    "brand.productName": raw.brand.productName,
  };
  const walk = (value) => {
    if (typeof value === "string") {
      return value.replace(/\{([A-Za-z0-9_.]+)\}/g, (_, key) => {
        if (!(key in vars)) throw new Error(`Unknown film copy placeholder: {${key}}`);
        return String(vars[key]);
      });
    }
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item)]));
    }
    return value;
  };
  return { brand: walk(raw.brand), cards: walk(raw.cards), lowerThirds: walk(raw.lowerThirds) };
}

function collectCopyStrings(raw, resolved) {
  const texts = [];
  const visit = (value) => {
    if (typeof value === "string") texts.push(normalizeSpace(value));
    else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(resolved.brand);
  visit(resolved.cards);
  visit(raw.editorialCaptions);
  visit(resolved.lowerThirds);
  visit(raw.srt.cues.map((cue) => cue.lines.join(" ")));
  visit(raw.srt.cues.map((cue) => cue.lines));
  return texts.filter((text) => text.length > 0);
}

// Film-only text that is recorded or displayed by a non-product source:
// competition rules, owner narration, capture slates, a human-typed note and the
// physical balance display. Every entry says where the words come from.
const REFERENCE_QUOTES = new Map([
  ["less than five (5) minutes", "Codegeist 2026 video rule, quoted in the rules table"],
  ["shows the Project functioning", "Codegeist 2026 video rule, quoted in the rules table"],
  ["any relevant bonus prize specifics", "Codegeist 2026 video rule, quoted in the rules table"],
  ["A second person approved this lot's release. Jira refused it anyway.", "retired opening line listed in the C2 change row"],
  ["I approved this lot. The lab corrected two readings. Sixteen results still need review. So why won't Jira release it?", "approved opening narration in the owner voiceover"],
  ["BEFORE APPROVAL", "slate written on the R5 capture before approval"],
  ["Please confirm the lot numbers before sending.", "human note typed into the draft description in R4"],
  ["100.080 g", "physical balance display reading in R1 and S06"],
  ["Preview exchanges.", "fallback F4 caption"],
  ["03 with 18 keeps B and C.", "fallback F4 caption"],
  ["03 with 14 also keeps B and C.", "fallback F4 caption"],
  ["03 with 20: B leaves review, C stays.", "fallback F4 caption"],
  ["Nothing saved.", "fallback F4 caption"],
  ["So why doesn't the approval count any more?", "fallback F1 narration sentence"],
  ["The totals didn't change: 49, 8, 8. So why doesn't the approval count any more?", "fallback F1 question card wording in the demo-script F1 row"],
  ["...Containment knows the evidence did, and asks for a new hold and approval.", "fallback F1 closing narration sentence in the demo-script F1 row"],
  ["Preview exchanges. 03 with 18 keeps B and C. 03 with 14 also keeps B and C. 03 with 20: B leaves review, C stays. Nothing saved.", "fallback F4 narration sentence [27] in the demo-script F4 row"],
  ["The video shows the agent answering on the judged build.", "Best Agents inclusion gate 6, quoted in docs/release/bonus-writeups.md:69"],
  ["block the release", "fragment of the S04 question card line in film-kit copy.json"],
  ["Jira blocks the release", "fragment of the B9 caption cue in film-kit copy.json"],
  ["Jira blocks the release, and the status stays put", "B9 caption cue in film-kit copy.json, quoted without its closing full stop in the F1 row"],
  ["This time, Jira lets the transition through", "B11 caption cue in film-kit copy.json, quoted without its closing full stop in the F1 row"],
  ["seven to eight", "spoken number phrase in the B8 caption cue in film-kit copy.json"],
  ["State 2: corrected evidence", "suffix of the S45 Rovo lower third in film-kit copy.json"],
  ["State 3: renewed approval", "suffix of the S46 Rovo lower third in film-kit copy.json"],
  ["Caught in Jira.", "first line of the closing caption cue in film-kit copy.json"],
]);

// Rendered-template proofs: a quoted string is produced by the named source
// template with values derived from the committed fixtures, and every anchor
// below must still exist in the candidate source.
function buildRenderedProofs({ facts, runtime, reader }) {
  const sample = facts.sample;
  const corrected = facts.corrected;
  const july = facts.julyPreview;
  const thermal = facts.thermal;
  const massFailureId = SAMPLES["mass-v3"].failureId;
  const thermalFailureId = SAMPLES["thermal"].failure.instrumentId;
  const massCustomers = sample.customers;
  const sampleLots = Object.entries(sample.lotReview).filter(([, count]) => count > 0);
  const listAnd = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
  const countsText = `${sample.stillConform} still conforms, ${sample.nowFail} now fails, ${sample.indeterminate} indeterminate`;
  const correctedCountsText = `${corrected.stillConform} still conforms, ${corrected.nowFail} now fails, ${corrected.indeterminate} indeterminate`;
  const amendmentVerdict = `Verdict totals are unchanged: ${correctedCountsText}; ${corrected.requireReview} results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from ${sample.lotReview["GP-26Q4"]} to ${corrected.lotReview["GP-26Q4"]}.`;
  const savedVerdict = `Saved. ${amendmentVerdict} Return to the failed calibration to review the correction.`;
  const changedCustomerLine = `${massCustomers[0]} leaves review. ${massCustomers[1]} stays in review.`;
  const stayedLine = `${listAnd(massCustomers)} stay in review.`;
  const baselineConsequence = `${sample.requireReview} results need review. Shipped to ${sample.customers.length > 1 ? sample.customers[0] : "Fictional Customer B"} (lot GP-26Q2), Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, ${sample.lotReview["GP-26Q4"]} results.`;
  const correctedConsequence = `${corrected.requireReview} results need review. Shipped to Fictional Customer C (lot GP-26Q3). Not shipped: lot GP-26Q4, ${corrected.lotReview["GP-26Q4"]} results.`;
  const decisionSummary = `${sample.requireReview} readings still need review. But Fictional Customer B leaves review, Fictional Customer C remains in review and GP-26Q4's approval no longer covers the corrected evidence.`;
  const graphLine = `Jira links read. Teamwork Graph found ${runtime.graphClueCount} candidate that direct links did not. It can omit items without saying so.`;
  const previewLine = `Requiring review: ${sample.requireReview} to ${july.requireReview}.`;
  const thermalReady = `Sterilisation temperature chain (fictional). ${thermal.records} sample records ready.`;
  const earlierInstall = "This space holds Containment sample work items from an earlier installation (3, for example GP-26Q1). Delete them or choose an empty software space, then run guided setup again.";

  // Native release refusals are the base sentence plus one fixed reason sentence
  // in NATIVE_RELEASE_REFUSAL_MESSAGES (forge/src/containment.ts). Read the
  // constants from that file so a wording change turns stale film quotes red.
  const containmentSource = reader.read("forge/src/containment.ts");
  const containmentString = (name) => {
    const match = containmentSource.match(new RegExp(`const ${name} =\\s*"([^"]*)"`));
    return match ? match[1] : null;
  };
  const refusalBase = containmentString("RELEASE_APPROVAL_REQUIRED");
  const refusalTails = [
    "AWAITING_APPROVAL_REFUSAL",
    "STALE_APPROVAL_REFUSAL",
    "HUMAN_HOLD_REQUIRED",
    "OTHER_SOURCE_REFUSAL",
    "HOLD_MARKER_REFUSAL",
    "SOURCE_CLEARED_REFUSAL",
  ].map(containmentString).filter(Boolean);
  const refusalMessages = refusalBase ? [refusalBase, ...refusalTails.map((tail) => `${refusalBase} ${tail}`)] : [];
  const refusalPattern = refusalMessages.length > 1 ? new RegExp(`^(?:${refusalMessages.map(escapeRegExp).join("|")})$`) : /$^/;

  const proof = (name, pattern, anchors, check) => ({ name, pattern, anchors, check });
  const exact = (value) => (text) => text === value;
  const proofList = [
    proof("jira lot work item summary", /^Lot: GP-26Q[1-4]$/, [
      ["forge/src/jira.ts", ": ${record.data.id}`"],
      ["forge/src/jira.ts", "\"Failed calibration\" : record.kind[0].toUpperCase() + record.kind.slice(1)"],
    ]),
    proof("jira failed calibration summary", new RegExp(`^Failed calibration: ${massFailureId}$`), [
      ["forge/src/jira.ts", "\"Failed calibration\" : record.kind[0].toUpperCase() + record.kind.slice(1)"],
    ], exact(`Failed calibration: ${massFailureId}`)),
    proof("jira draft notice summary", /^Draft customer notice: GP-26Q[1-4]$/, [
      ["forge/src/jira.ts", "summary: `Draft customer notice: ${lotId}`"],
    ]),
    proof("look-back heading", new RegExp(`^Look-back: (?:${SAMPLES["mass-v3"].failure.instrumentId}|${thermalFailureId})$`), [
      ["forge/ui/src/Panel.tsx", "<Heading>Look-back: {report.failure.instrumentId}</Heading>"],
    ]),
    proof("saved policy line", /^Saved policy, Step change:$/, [
      ["forge/ui/src/Panel.tsx", "Saved policy, {ONSETS[report.policy]}:"],
      ["forge/ui/src/lookback.ts", "step: \"Step change\""],
    ], exact("Saved policy, Step change:")),
    proof("verdict counts", new RegExp(`^(?:${sample.stillConform} still conforms|${sample.nowFail} now fails|${sample.indeterminate} indeterminate)$`), [
      ["forge/ui/src/Panel.tsx", "{report.counts[verdict]} {verdict}"],
      ["forge/ui/src/Panel.tsx", "\"still conforms\","],
      ["forge/ui/src/Panel.tsx", "\"now fails\","],
      ["forge/ui/src/Panel.tsx", "\"indeterminate\","],
    ]),
    proof("traceability node count", /^\d+ measurements$/, [
      ["forge/ui/src/Panel.tsx", "<span>{count} measurements</span>"],
    ]),
    proof("look-back header counts", new RegExp(`^${sample.measurements} measurements, ${sample.inScope} in scope\\.$`), [
      ["forge/ui/src/Panel.tsx", "{lab.measurements.length} measurements, {report.results.length} in scope."],
    ], exact(`${sample.measurements} measurements, ${sample.inScope} in scope.`)),
    proof("lot panel heading", /^Lot GP-26Q[1-4]$/, [
      ["forge/ui/src/Panel.tsx", "<h1>Lot {lot.lotId}</h1>"],
    ]),
    proof("lot jira status", /^Jira status [A-Za-z][A-Za-z -]*\.\.\.$|^Jira status [A-Za-z][A-Za-z -]*\.$/, [
      ["forge/ui/src/Panel.tsx", "Jira status {lot.status}."],
    ]),
    proof("import preview heading", new RegExp(`^${MASS_V3_CORRECTIONS.length} measurements ready to import$`), [
      ["forge/ui/src/Lab.tsx", "? `${preview.length} measurements ready to import`"],
    ], exact(`${MASS_V3_CORRECTIONS.length} measurements ready to import`)),
    proof("import button label", new RegExp(`^Import ${MASS_V3_CORRECTIONS.length} measurements$`), [
      ["forge/ui/src/Lab.tsx", "Import {preview.length} measurements"],
    ], exact(`Import ${MASS_V3_CORRECTIONS.length} measurements`)),
    proof("exchange ready line", /^Exchange ready: GP-BAL01-\d+ ↔ GP-BAL01-\d+\.$/, [
      ["forge/static/admin.ts", "feedback.textContent = `Exchange ready: ${exchange.join(\" ↔ \")}.`;"],
    ]),
    proof("configure preview verdict line", new RegExp(`^${escapeRegExp(amendmentVerdict)}$`), [
      ["forge/ui/src/Amendment.tsx", "? `Verdict totals are unchanged: ${counts}; ${review.proposed} ${review.proposed === \"1\" ? \"result needs\" : \"results need\"} review.`"],
      ["forge/ui/src/Amendment.tsx", "rises from ${row.saved} to ${row.proposed}."],
      ["forge/ui/src/lookback.ts", "\"leaves\" : \"leave\"} review"],
      ["forge/ui/src/lookback.ts", "\"stays\" : \"stay\"} in review."],
    ], exact(amendmentVerdict)),
    proof("configure verdict prefix", new RegExp(`^Verdict totals are unchanged: ${escapeRegExp(correctedCountsText)}$`), [
      ["forge/static/admin.ts", "`Verdict totals are unchanged: ${countsText(after)}`"],
      ["forge/ui/src/Amendment.tsx", "? `Verdict totals are unchanged: ${counts};"],
    ], exact(`Verdict totals are unchanged: ${correctedCountsText}`)),
    proof("saved import message", new RegExp(`^${escapeRegExp(savedVerdict)}$`), [
      ["forge/ui/src/App.tsx", "`Saved. ${delta} Return to the failed calibration to review the correction.`"],
      ["forge/ui/src/App.tsx", "`${report.counts[verdict]} ${verdict}`"],
      ["forge/ui/src/lookback.ts", "\"leaves\" : \"leave\"} review"],
      ["forge/ui/src/lookback.ts", "\"stays\" : \"stay\"} in review."],
    ], exact(savedVerdict)),
    proof("look-back consequence sentence", new RegExp(`^${escapeRegExp(baselineConsequence)}$|^${escapeRegExp(correctedConsequence)}$`), [
      ["forge/ui/src/lookback.ts", "`${review.length} ${review.length === 1 ? \"result needs\" : \"results need\"} review.`"],
      ["forge/ui/src/lookback.ts", "`Shipped to ${list(report.customers.map((group) => `${group.customer} (${lots(group.lots)})`))}.`"],
      ["forge/ui/src/lookback.ts", "`Not shipped: ${list("],
      ["forge/ui/src/lookback.ts", "`lot ${lot}, ${count} ${count === 1 ? \"result\" : \"results\"}`"],
    ], (text) => text === baselineConsequence || text === correctedConsequence),
    proof("decision summary headline", new RegExp(`^${escapeRegExp(decisionSummary)}$`), [
      ["forge/ui/src/DecisionDelta.tsx", "`${now} ${plural(now, \"reading still needs\", \"readings still need\")} review`"],
      ["forge/ui/src/DecisionDelta.tsx", "`${names(review.left)} ${verb(review.left, \"leaves\", \"leave\")} review`"],
      ["forge/ui/src/DecisionDelta.tsx", "`${names(review.stayed)} ${verb(review.stayed, \"remains\", \"remain\")} in review`"],
      ["forge/ui/src/DecisionDelta.tsx", "`${staleLots[0]}'s approval no longer covers the corrected evidence`"],
      ["forge/ui/src/DecisionDelta.tsx", "`${count}. But ${list(clauses)}.`"],
    ], exact(decisionSummary)),
    proof("customer review change line", new RegExp(`^${escapeRegExp(changedCustomerLine)}$|^${escapeRegExp(stayedLine)}$|^${escapeRegExp(stayedLine.replace(/\.$/, ""))}$`), [
      ["forge/ui/src/lookback.ts", "`${listNames(leaving)} ${leaving.length === 1 ? \"leaves\" : \"leave\"} review`"],
      ["forge/ui/src/lookback.ts", "`${listNames(staying)} ${staying.length === 1 ? \"stays\" : \"stay\"} in review.`"],
    ], (text) => text === changedCustomerLine || text === stayedLine || text === stayedLine.replace(/\.$/, "")),
    proof("teamwork graph status line", new RegExp(`^${escapeRegExp(graphLine)}$`), [
      ["forge/ui/src/Panel.tsx", "Jira links read. Teamwork Graph found ${graphCount}"],
      ["forge/ui/src/Panel.tsx", "It can omit items without saying so."],
    ], exact(graphLine)),
    proof("onset preview line", new RegExp(`^${escapeRegExp(previewLine)}$`), [
      ["forge/ui/src/Panel.tsx", "Requiring review: {report.results.filter(needsReview).length}"],
      ["forge/ui/src/Panel.tsx", "{\" to \"}{investigationState.preview.report.results.filter(needsReview).length}.{\" \"}"],
    ], exact(previewLine)),
    proof("confirmed by count", /^Confirmed by (?:\d+|N) Jira users$/, [
      ["forge/ui/src/Panel.tsx", "Confirmed by {entry.confirmers.length} Jira{\" \"}"],
    ]),
    proof("self-test passed rows", /^(?:Reference arithmetic: passed|Workflow protection: ready|\d+ of \d+ reference rows match\.)$/, [
      ["forge/static/admin.ts", "`${check.name}: ${check.ok ? \"passed\" : \"needs attention\"}`"],
      ["forge/static/admin.ts", "check.ok ? \"ready\" : \"needs attention\""],
      ["forge/src/setup.ts", "const name = \"Reference arithmetic\";"],
      ["forge/src/setup.ts", "`${matched} of ${total} reference rows match."],
    ], (text) => text === `${sample.measurements} of ${sample.measurements} reference rows match.` || /^(?:Reference arithmetic: passed|Workflow protection: ready)$/.test(text)),
    proof("guided setup ready steps", /^(?:Save settings|Create mass-v3 sample & fictional hold|Install release gate|Verify Jira refusal on held GP-26Q4|Not started|Done)$/, [
      ["forge/static/index.html", "Create mass-v3 sample &amp; fictional hold:"],
      ["forge/src/setup.ts", "Guided setup"],
    ]),
    proof("thermal sample record count", new RegExp(`^${escapeRegExp(thermalReady)}$`), [
      ["forge/static/admin.ts", "? `${state.sample.count} sample records ready.`"],
    ], exact(thermalReady)),
    proof("earlier installation alert", /^This space holds Containment sample work items from an earlier installation \(.+\)\. Delete them or choose an empty software space, then run guided setup again\.$/, [
      ["forge/src/service.ts", "This space holds Containment sample work items from an earlier installation"],
      ["forge/src/service.ts", "Delete them or choose an empty software space, then run guided setup again."],
    ]),
    proof("walkthrough rail header", /^Step N of 7: <step>\. Next action: <action>$/, [
      ["forge/ui/src/Walkthrough.tsx", "`Step ${progress.current.number} of 7: ${progress.current.label}. Next action: ${progress.current.action}`"],
    ]),
    proof("aria labels and rendered control names", /^(?:Open lot GP-26Q[1-4]|Draft notice for lot GP-26Q[1-4]|Open withdrawn draft <KEY>|Resume withdrawal for <KEY>|Withdraw draft <KEY>|Withdraw draft \{issueKey\}|Approve release for CAL-REF100G-NOV-FAILED on lot GP-26Q4|Repair hold for CAL-REF100G-NOV-FAILED on lot GP-26Q4)$/, [
      ["forge/ui/src/Panel.tsx", "aria-label={`Open lot ${lot.lot}`}"],
      ["forge/ui/src/Panel.tsx", "aria-label={`Draft notice for lot ${lotId}`}"],
      ["forge/ui/src/Panel.tsx", "Open withdrawn draft {issueKey}"],
      ["forge/ui/src/Panel.tsx", "{obsoleteNotice.resumeRevision ? \"Resume withdrawal for\" : \"Withdraw draft\"} {obsoleteNotice.issueKey}"],
      ["forge/ui/src/Panel.tsx", "aria-label={`${entry.heldSource ? \"Repair hold\" : \"Hold\"} for ${entry.calibrationId} on lot ${lot.lotId}`}"],
      ["forge/ui/src/Panel.tsx", "aria-label={`Approve release for ${entry.calibrationId} on lot ${lot.lotId}`}"],
    ]),
    proof("documented template controls", /^(?:Open draft <KEY>|Open failed calibration <KEY>|Open source calibration <KEY>|Preview 03 ↔ (?:14|17|18|20)|Confirmed by \(Atlassian account IDs\)|\(TypeError\)|Harbor Components \(SEAL-2605-A\))$/, [
      ["forge/ui/src/Panel.tsx", "Open draft {state.noticeIssueKey}"],
      ["forge/ui/src/Panel.tsx", "Open source calibration {entry.issueKey}"],
      ["forge/static/admin.ts", "openFailure.textContent = `Open failed calibration ${state.failure.key}`;"],
      ["forge/static/index.html", "Open failed calibration"],
      ["forge/ui/src/Amendment.tsx", "Preview 03 ↔ {suffix}"],
      ["forge/ui/src/Impact.tsx", "\"Confirmed by (Atlassian account IDs)\""],
      ["forge/src/reply-sanitizer.ts", "if (error instanceof TypeError) return \"TypeError\";"],
      ["forge/ui/src/CaseImport.tsx", "${customer} (${lots.join(\", \")})"],
    ]),
    proof("native release refusal", refusalPattern, [
      ["forge/src/containment.ts", "export const RELEASE_APPROVAL_REQUIRED ="],
      ["forge/src/containment.ts", "\"awaiting-approval\": RELEASE_APPROVAL_REQUIRED + \" \" + AWAITING_APPROVAL_REFUSAL,"],
      ["forge/src/containment.ts", "\"approval-stale\": RELEASE_APPROVAL_REQUIRED + \" \" + STALE_APPROVAL_REFUSAL,"],
      ["forge/src/containment.ts", "\"human-hold\": RELEASE_APPROVAL_REQUIRED + \" \" + HUMAN_HOLD_REQUIRED,"],
      ["forge/src/containment.ts", "\"other-source\": RELEASE_APPROVAL_REQUIRED + \" \" + OTHER_SOURCE_REFUSAL,"],
      ["forge/src/containment.ts", "\"hold-marker\": RELEASE_APPROVAL_REQUIRED + \" \" + HOLD_MARKER_REFUSAL,"],
      ["forge/src/containment.ts", "\"source-cleared\": RELEASE_APPROVAL_REQUIRED + \" \" + SOURCE_CLEARED_REFUSAL,"],
      ["forge/src/containment.ts", "\"unverifiable\": RELEASE_APPROVAL_REQUIRED,"],
    ], (text) => refusalMessages.includes(text)),
  ];
  return proofList;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function classifyBacktick(value) {
  const text = value.trim();
  if (!text) return null;
  if (/^#{1,6}\s/.test(text)) return null;
  if (/^\[(?:OWNER|VERIFY LIVE|LIVE)/.test(text)) return null;
  if (/^(?:https?:|docs\/|forge\/|scripts\/|shared\/|\.\.\/|README\.md|research\/)/.test(text)) return null;
  if (/^[a-z0-9_./-]+\.(?:ts|tsx|yml|md|mjs|json|css|html|csv|xlsx|svg|png)(?::[\d,\-]+)?$/i.test(text)) return null;
  if (/^(?:npm|node|git|forge|cd)\s/.test(text) || /&&/.test(text)) return null;
  if (/^[a-zA-Z_][\w.]*\(\)$/.test(text)) return null;
  if (/^[a-z0-9_.-]+\/$/i.test(text)) return null;
  if (/^[a-z][a-z0-9-]*\*$/.test(text)) return null;
  if (/^[a-f0-9]{7,64}$/i.test(text)) return null;
  if (/^#[0-9A-Fa-f]{3,8}$/.test(text)) return null;
  if (/^:\d+(?:-\d+)?$/.test(text)) return null;
  if (/^(?:rovo:[a-z]+|jira:[a-zA-Z]+|actionVerb:|read:|write:|report:|manage:|asfound-[a-z-]+|asfound_[a-z_]+|case:<|value\.report|panelSnapshot|labSnapshot|holdLot|run_lookback|list_suspect_results|explain_verdict|check_fit_for_use|app\.rovo|RESET|GET|\+faststart|\d+\/\d+|[RSBOPFL]\d+[a-z]?)$/i.test(text)) return null;
  if (/^case:/.test(text)) return null;
  if (/^default\s+[A-Za-z-]+$/i.test(text)) return null;
  if (/^[a-z][a-zA-Z0-9]*(?:_[a-zA-Z0-9]+)+$/.test(text)) return null;
  if (/^"shipped": (?:true|false)$/.test(text)) return null;
  if (/^\/configure\/$/.test(text)) return null;
  if (/^(?:cubic-bezier|linear|ease|steps)\(/.test(text)) return null;
  if (/^[A-Z0-9-]+,[A-Z0-9-]+,\d{4}-\d\d-\d\dT/.test(text)) return null;
  if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/.test(text) && !/^Saved\./.test(text)) return null;
  if (text.includes(" ")) return "quoted";
  if (/^[A-Z][A-Za-z0-9-]*$/.test(text)) return "quoted";
  if (/^[a-z][a-zA-Z0-9-]*$/.test(text)) return null;
  return "quoted";
}

function isNonLabelBold(value) {
  const text = value.trim();
  if (!text) return true;
  if (/\[LIVE\]/.test(text)) return true;
  if (text === "confirm on first take") return true;
  if (/[.!?]$/.test(text) && !/[↔]/.test(text)) return true;
  if (/:$/.test(text)) return true;
  if (/^\d[\d,.\s]*(?:s|minutes?|frames?|shots?)?(?:\s+at\s+most)?$/i.test(text)) return true;
  if (/^100\.080 g$/.test(text)) return true;
  if (/^[RSBOPFL]\d+[a-z]?$/.test(text)) return true;
  return false;
}

const SPEECH_LABEL_LINE = /^\s*[-*]?\s*\*\*(?:Narration|Voiceover|Fallback captions?|SRT|Audio cue|Caption rules?)[^*]*\*\*/i;
const NARRATION_SEGMENT = /\b(?:Narration(?: adds)?|Voiceover|Caption cue[^:"]*|SRT[^:"]*)\s*:?\s*"[^"\n]*"(?:\s*\[\d+\])?/gi;

function extractDocStrings(docLabel, text) {
  const items = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const trimmed = line.trim();
    if (!trimmed || /^#{1,6}\s/.test(trimmed)) return;
    for (const match of line.matchAll(/\*\*([^*\n]{1,160})\*\*/g)) {
      const value = match[1].trim();
      if (isNonLabelBold(value)) continue;
      items.push({ kind: "label", value, line: lineNumber, text: line });
    }
    const ticked = new Set();
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const value = match[1].trim();
      if (classifyBacktick(value) !== "quoted") continue;
      ticked.add(value);
      items.push({ kind: "tick", value, line: lineNumber, text: line });
    }
    if (SPEECH_LABEL_LINE.test(line)) return;
    const quotedLine = line.replace(NARRATION_SEGMENT, "");
    for (const match of quotedLine.matchAll(/"([^"\n]{2,400})"/g)) {
      const value = match[1].trim();
      if (!value || /^https?:/.test(value) || ticked.has(value)) continue;
      items.push({ kind: "double", value, line: lineNumber, text: line });
    }
  });
  return items;
}

function gitAt(root) {
  return (args) => {
    try {
      const stdout = execFileSync("git", ["-C", root, ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { ok: true, stdout };
    } catch (error) {
      return { ok: false, stdout: error.stdout?.toString?.() ?? "", stderr: error.stderr?.toString?.() ?? String(error) };
    }
  };
}

function checkPins(docLabel, raw, { git, result }) {
  const pinLines = raw.split(/\r?\n/).map((line, index) => ({ line, number: index + 1 })).filter(({ line }) => /checked against/i.test(line));
  if (pinLines.length === 0) {
    if (PIN_REQUIRED_DOCS.has(docLabel)) {
      result.violations.push({ kind: "pin", source: docLabel, claim: "source pin", message: "no source pin sentence (checked against <commit>) in this film document" });
    }
    return;
  }
  for (const { line, number } of pinLines) {
    const match = /(?:checked against|at)\s+`([0-9a-f]{7,40})`/.exec(line);
    if (!match) {
      result.violations.push({ kind: "pin", source: docLabel, line: number, claim: line.trim().slice(0, 80), message: "source pin sentence cites no commit hash" });
      continue;
    }
    const commit = match[1];
    result.counts.pins += 1;
    const resolved = git(["rev-parse", "--verify", `${commit}^{commit}`]);
    if (!resolved.ok) {
      result.violations.push({ kind: "pin", source: docLabel, line: number, claim: commit, message: `pinned commit ${commit} is not in this repository` });
      continue;
    }
    const ancestor = git(["merge-base", "--is-ancestor", commit, "HEAD"]);
    if (!ancestor.ok) {
      result.violations.push({ kind: "pin", source: docLabel, line: number, claim: commit, message: `pinned commit ${commit} is not an ancestor of HEAD` });
      continue;
    }
    const diff = git(["diff", "--name-only", commit, "HEAD", "--", ...PRODUCT_DIFF_ROOTS]);
    if (!diff.ok) {
      result.violations.push({ kind: "pin", source: docLabel, line: number, claim: commit, message: `could not compare product source at ${commit} with HEAD` });
      continue;
    }
    const changed = diff.stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
    if (changed.length > 0) {
      result.violations.push({ kind: "pin", source: docLabel, line: number, claim: commit, message: `product source differs from HEAD since ${commit} (${changed.length} file${changed.length === 1 ? "" : "s"}, first ${changed[0]}); re-pin to the candidate commit` });
      continue;
    }
    result.proven.push({ kind: "pin", source: docLabel, line: number, claim: commit, proof: "product source matches HEAD" });
  }
}

const CITATION_PATTERN = /((?:forge|docs|shared|scripts)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|mjs|html|json|csv|md|yml)):(\d+)(?:-(\d+))?(?:,(\d+))?/g;
const CHECKLIST_ROW_PATTERN = /(?:\(\s*rows?\s+([\d,\s and]+)\)|\brows?\s+([\d]+)|\bitems?\s+([\d,\s and]+))/gi;

function checklistRowsInLine(docLine) {
  const rows = new Set();
  for (const match of docLine.matchAll(CHECKLIST_ROW_PATTERN)) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    for (const number of raw.match(/\d+/g) ?? []) rows.add(Number(number));
  }
  return rows;
}

const GUIDE_LABEL_TARGETS = new Set([
  "docs/release/judge-guide.md",
  "docs/release/judge-guide-final.md",
]);

function checkCitations(docLabel, raw, { reader, result }) {
  const lines = raw.split(/\r?\n/);
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    for (const match of line.matchAll(CITATION_PATTERN)) {
      const file = match[1];
      const start = Number(match[2]);
      const end = match[3] ? Number(match[3]) : start;
      const extra = match[4] ? Number(match[4]) : undefined;
      const claim = match[0];
      result.counts.citations += 1;
      if (!reader.exists(file)) {
        result.violations.push({ kind: "citation", source: docLabel, line: lineNumber, claim, message: `cited file ${file} does not exist` });
        continue;
      }
      const targetLines = reader.read(file).split(/\r?\n/);
      if (start < 1 || end < start || end > targetLines.length || (extra !== undefined && (extra < 1 || extra > targetLines.length))) {
        result.violations.push({ kind: "citation", source: docLabel, line: lineNumber, claim, message: `cited line is outside ${file} (${targetLines.length} lines)` });
        continue;
      }
      const citedIndexes = [];
      for (let current = start; current <= end; current += 1) citedIndexes.push(current);
      if (extra !== undefined) citedIndexes.push(extra);
      let valid = true;
      for (const current of citedIndexes) {
        if (!targetLines[current - 1].trim()) {
          valid = false;
          result.violations.push({ kind: "citation", source: docLabel, line: lineNumber, claim, message: `${file}:${current} is a blank line` });
        }
      }
      if (!valid) continue;
      if (file.endsWith("docs/release/checklist.md")) {
        const rows = checklistRowsInLine(line);
        for (const row of rows) {
          const found = citedIndexes.some((current) => new RegExp(`^\\s*${row}\\.\\s`).test(targetLines[current - 1]));
          if (!found) {
            result.violations.push({ kind: "citation", source: docLabel, line: lineNumber, claim, message: `cited range does not contain checklist row ${row}` });
          }
        }
        if (rows.size > 0) continue;
      }
      const beforeCitation = line.slice(0, match.index);
      if (/pinned by\s*`?$/.test(beforeCitation) && /\.(?:test|spec)\.(?:ts|tsx|mjs)$/.test(file)) {
        const quotes = [...beforeCitation.matchAll(/"([^"\n]{20,400})"/g)].map((entry) => normalizeSpace(entry[1]));
        if (quotes.length > 0) {
          const windowStart = Math.max(1, start - 6);
          const windowEnd = Math.min(targetLines.length, end + 6);
          const windowText = normalizeSpace(targetLines.slice(windowStart - 1, windowEnd).join(" "));
          const probes = quotes.map((quote) => quote.slice(0, 48));
          if (!probes.some((probe) => windowText.includes(probe))) {
            result.violations.push({ kind: "citation", source: docLabel, line: lineNumber, claim, message: `cited test line ${file}:${match[2]} does not contain the pinned text ${JSON.stringify(probes[probes.length - 1])} within 6 lines` });
          }
        }
        continue;
      }
      if (GUIDE_LABEL_TARGETS.has(file)) {
        const labels = [...line.matchAll(/\*\*([^*\n]{3,80})\*\*/g)]
          .map((entry) => entry[1].trim())
          .filter((label) => !/[.!?:]$/.test(label) && !/\[LIVE\]/.test(label));
        if (labels.length > 0) {
          const citedText = normalizeSpace(citedIndexes.map((current) => targetLines[current - 1]).join(" "));
          if (!labels.some((label) => citedText.includes(label))) {
            result.violations.push({ kind: "citation", source: docLabel, line: lineNumber, claim, message: `cited lines ${file}:${match[2]} contain none of the control labels named on the citing line` });
          }
        }
      }
    }
  });
}

function checkLiveMarkers({ docs, reader, result }) {
  const demo = docs.get("docs/release/demo-script.md") ?? "";
  const rows = new Map();
  for (const line of demo.split(/\r?\n/)) {
    const match = /^\|\s*(L\d+)\s*\|/.exec(line.trim());
    if (match) rows.set(match[1], line);
  }
  const receiptIds = new Set();
  for (const relativePath of LIVE_RECEIPT_PATHS) {
    const text = reader.readOrNull(relativePath);
    if (text === null) continue;
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("|") || /^\|\s*-+/.test(trimmed) || /^\|\s*(?:ID|Item|Receipt|L\d+\s*\|?\s*(?:Item)?)\s*\|?$/i.test(trimmed) && /^---/.test(trimmed)) continue;
      for (const match of trimmed.matchAll(/\bL(\d+)\b/g)) receiptIds.add(`L${match[1]}`);
    }
  }
  for (const docLabel of FILM_DOCS) {
    const raw = docs.get(docLabel) ?? "";
    raw.split(/\r?\n/).forEach((line, index) => {
      const lineNumber = index + 1;
      const trimmedLine = line.trim();
      if (/Items marked \*\*\[LIVE\]\*\*/.test(line)) return;
      if (/^\|\s*L\d+\s*\|/.test(trimmedLine)) return;
      if (line.includes("[LIVE]")) {
        const ids = [...line.matchAll(/\bL(\d+)\b/g)].map((match) => `L${match[1]}`);
        const unique = [...new Set(ids)];
        if (unique.length === 0) {
          result.violations.push({ kind: "live-marker", source: docLabel, line: lineNumber, claim: trimmedLine.slice(0, 80), message: "[LIVE] marker names no live-proof item (for example L1)" });
        }
        for (const id of unique) {
          result.counts.liveMarkers += 1;
          if (!rows.has(id)) {
            result.violations.push({ kind: "live-marker", source: docLabel, line: lineNumber, claim: id, message: `[LIVE] marker ${id} has no live-proof requirements row in demo-script.md` });
          } else {
            result.proven.push({ kind: "live-marker", source: docLabel, line: lineNumber, claim: id, proof: "stays marked [LIVE] and maps to a live-proof requirements row" });
          }
        }
        return;
      }
      // A proof line that names live-proof items without the [LIVE] marker claims
      // they were captured; that is only accepted with a receipt row.
      if (/\*\*Proof\.\*\*/.test(line)) {
        for (const match of line.matchAll(/\bL(\d+)\b/g)) {
          const id = `L${match[1]}`;
          result.counts.liveMarkers += 1;
          if (receiptIds.has(id)) {
            result.proven.push({ kind: "live-marker", source: docLabel, line: lineNumber, claim: id, proof: "maps to a live receipt row" });
          } else {
            result.violations.push({ kind: "live-marker", source: docLabel, line: lineNumber, claim: id, message: `live-proof item ${id} is claimed on a Proof line without [LIVE] and has no live receipt row in ${LIVE_RECEIPT_PATHS.join(" or ")}` });
          }
        }
      }
    });
  }
}

const QA_REPORT_PATH = "../film-kit/qa/check-report.json";
const QA_LOG_PATH = "../film-kit/qa/check.log";

// The film-kit checker writes qa/check-report.json and its console output is
// kept in qa/check.log. Both must describe the copy.json cue list at this head.
function checkFilmQaOutput(reader, copyRaw, result) {
  const expectedCues = copyRaw.srt.cues.length;
  if (!reader.exists(QA_REPORT_PATH)) {
    result.notices.push(`${QA_REPORT_PATH} is not present; film-kit check output is not compared`);
    return;
  }
  let report;
  try {
    report = JSON.parse(reader.read(QA_REPORT_PATH));
  } catch (error) {
    result.violations.push({ kind: "film-qa", source: QA_REPORT_PATH, message: `film-kit check report is not valid JSON: ${error instanceof Error ? error.message : String(error)}` });
    return;
  }
  if (report.ok !== true || report.failed !== 0) {
    result.violations.push({ kind: "film-qa", source: QA_REPORT_PATH, claim: "ok", message: `film-kit check report is not green (ok=${report.ok}, failed=${report.failed})` });
  }
  if (report.srt?.cues !== expectedCues) {
    result.violations.push({ kind: "film-qa", source: QA_REPORT_PATH, claim: "srt.cues", message: `film-kit check report has ${report.srt?.cues} cues but copy.json has ${expectedCues}` });
  }
  if (Array.isArray(report.holds) && report.holds.some((hold) => hold.pass !== true)) {
    result.violations.push({ kind: "film-qa", source: QA_REPORT_PATH, claim: "holds", message: "film-kit check report has a failing reading hold" });
  }
  const log = reader.readOrNull(QA_LOG_PATH);
  if (log === null) {
    result.violations.push({ kind: "film-qa", source: QA_LOG_PATH, message: "film-kit qa/check.log is missing beside qa/check-report.json" });
    return;
  }
  if (!log.includes(`PASS: ${report.passed} checks.`)) {
    result.violations.push({ kind: "film-qa", source: QA_LOG_PATH, claim: "PASS line", message: `film-kit qa/check.log does not record PASS: ${report.passed} checks from qa/check-report.json; rerun node scripts/check.mjs in film-kit` });
  }
  if (!log.includes(`SRT: ${expectedCues} cues`)) {
    result.violations.push({ kind: "film-qa", source: QA_LOG_PATH, claim: "SRT line", message: `film-kit qa/check.log does not record SRT: ${expectedCues} cues from copy.json; rerun node scripts/check.mjs in film-kit` });
  }
}

export function verifyFilmQuotes(options = {}) {
  const root = options.root ?? repositoryRoot;
  const overlays = options.overlays ?? new Map();
  const reader = makeReader(root, overlays);
  const git = options.git ?? gitAt(root);
  const result = {
    ok: false,
    violations: [],
    proven: [],
    notices: [],
    counts: { labels: 0, quotes: 0, pins: 0, citations: 0, liveMarkers: 0, copyStrings: 0 },
  };

  const product = buildProductIndex(reader);
  const submissionFacts = JSON.parse(reader.read("scripts/submission-facts.json"));
  const facts = deriveFixtureFacts(reader);
  const runtime = deriveRuntimeFacts(reader, facts);
  const proofs = buildRenderedProofs({ facts, runtime, reader });

  let copyRaw = null;
  let copyStrings = [];
  if (reader.exists(COPY_PATH)) {
    const parsed = JSON.parse(reader.read(COPY_PATH));
    copyRaw = parsed;
    copyStrings = collectCopyStrings(parsed, resolveFilmCopy(parsed, submissionFacts));
  } else {
    result.notices.push(`${COPY_PATH} is not present; film copy checks are limited to product source`);
  }
  result.counts.copyStrings = copyStrings.length;

  const uiEvidenceCache = new Map();
  const uiEvidence = (label) => {
    if (!uiEvidenceCache.has(label)) {
      uiEvidenceCache.set(label, findUiEvidence(label, { root, overlays }));
    }
    return uiEvidenceCache.get(label);
  };
  const resolveLabel = (label) => {
    const literalFile = product.findLiteral(label);
    if (literalFile) return `product literal in ${literalFile}`;
    const copyHit = copyStrings.find((text) => text === normalizeSpace(label));
    if (copyHit) return "film-kit copy.json";
    const evidence = uiEvidence(label);
    if (evidence.length > 0) return evidence[0];
    return null;
  };
  const resolveQuote = (rawValue, kind) => {
    const value = normalizeSpace(rawValue.replace(/\*\*/g, ""));
    if (REFERENCE_QUOTES.has(value)) return { ok: true, proof: `recorded reference: ${REFERENCE_QUOTES.get(value)}` };
    const ellipsisPrefix = value.endsWith("...") ? value.replace(/\.\.\.$/, "").trim() : null;
    const candidates = ellipsisPrefix ? [value, ellipsisPrefix] : [value];
    const findQuoteLiteral = kind === "double" ? product.findQuoteLiteral : product.findLiteral;
    for (const candidate of candidates) {
      const copyHit = copyStrings.find((text) => text === candidate);
      if (copyHit) return { ok: true, proof: "film-kit copy.json" };
      const literalFile = findQuoteLiteral(candidate);
      if (literalFile) return { ok: true, proof: `product literal in ${literalFile}` };
    }
    for (const proof of proofs) {
      if (!proof.pattern.test(value)) continue;
      const missingAnchor = proof.anchors.find(([file, snippet]) => !product.contains(file, snippet));
      if (missingAnchor) return { ok: false, reason: `template anchor missing for ${proof.name} in ${missingAnchor[0]}` };
      if (proof.check && !proof.check(value)) return { ok: false, reason: `rendered value differs from fixtures for ${proof.name}` };
      return { ok: true, proof: `rendered template: ${proof.name}` };
    }
    const evidence = uiEvidence(value);
    if (evidence.length > 0) return { ok: true, proof: evidence[0] };
    return { ok: false, reason: "no product literal, rendered template or film copy matches" };
  };

  const docs = new Map();
  for (const docLabel of FILM_DOCS) {
    if (!reader.exists(docLabel)) {
      result.violations.push({ kind: "missing", source: docLabel, message: "film document is missing" });
      continue;
    }
    const raw = reader.read(docLabel);
    docs.set(docLabel, raw);
    for (const item of extractDocStrings(docLabel, raw)) {
      if (item.kind === "label") {
        result.counts.labels += 1;
        const proof = resolveLabel(item.value);
        if (proof) {
          result.proven.push({ kind: "label", source: docLabel, line: item.line, claim: item.value, proof });
        } else {
          result.violations.push({ kind: "label", source: docLabel, line: item.line, claim: item.value, message: "bold control label has no product literal, rendered template or film copy" });
        }
      } else {
        result.counts.quotes += 1;
        const outcome = resolveQuote(item.value, item.kind);
        if (outcome.ok) {
          result.proven.push({ kind: "quote", source: docLabel, line: item.line, claim: item.value, proof: outcome.proof });
        } else {
          result.violations.push({ kind: "quote", source: docLabel, line: item.line, claim: item.value, message: outcome.reason });
        }
      }
    }
    checkPins(docLabel, raw, { git, result });
    checkCitations(docLabel, raw, { reader, result });
  }
  checkLiveMarkers({ docs, reader, result });
  if (copyRaw) {
    const emptyCopyEntries = (value, trail) => {
      if (typeof value === "string") {
        if (!value.trim()) {
          result.violations.push({ kind: "film-copy", source: COPY_PATH, claim: trail, message: "film-kit copy entry is empty" });
        }
      } else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) emptyCopyEntries(item, trail ? `${trail}.${key}` : key);
      }
    };
    for (const section of ["cards", "editorialCaptions", "lowerThirds"]) emptyCopyEntries(copyRaw[section], section);
    checkFilmQaOutput(reader, copyRaw, result);
  }
  result.ok = result.violations.length === 0;
  return result;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: node scripts/check-film-quotes.mjs [--json]");
    console.log("Checks every bold control label and quoted on-screen string in docs/release/demo-script.md, shot-list.md, recording-sequence.md and judge-guide-final-owner-checklist.md against the candidate product source and film-kit/copy.json. Also checks the source pin in each film document against the product source at HEAD, file:line citations against the cited lines, and [LIVE] markers against the live-proof requirements table or a live-receipts.md row.");
    return 0;
  }
  const result = verifyFilmQuotes();
  if (argv.includes("--json")) {
    console.log(JSON.stringify({
      ok: result.ok,
      counts: result.counts,
      violations: result.violations,
      notices: result.notices,
    }, null, 2));
  } else {
    for (const violation of result.violations) {
      console.log(`${violation.source}${violation.line ? `:${violation.line}` : ""}: ${violation.kind}: ${violation.claim ?? ""} ${violation.message}`);
    }
    for (const notice of result.notices) console.log(`NOTICE: ${notice}`);
    console.log(`Film quotes checked: labels ${result.counts.labels}, quoted strings ${result.counts.quotes}, pins ${result.counts.pins}, citations ${result.counts.citations}, live markers ${result.counts.liveMarkers}, film copy strings ${result.counts.copyStrings}; violations: ${result.violations.length}.`);
  }
  return result.ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}

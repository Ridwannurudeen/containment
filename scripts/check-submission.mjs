#!/usr/bin/env node
// Offline submission-truth checker. It reads judge-facing markdown and the canonical
// facts in scripts/submission-facts.json, reports every contradiction as file:line,
// and never writes to any scanned file.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");

const USAGE = `Usage: node scripts/check-submission.mjs [options]

Scans judge-facing markdown for claims that contradict scripts/submission-facts.json.
This tool is offline, has no dependencies, and never modifies any file.

Options:
  --draft             Placeholders are warnings (default).
  --publish           Placeholders and draft-status markers are errors.
  --root <dir>        Repository root to scan (default: the checkout containing this script).
  --files <a,b,...>   Comma-separated explicit files relative to --root (may be repeated).
  --facts <file>      Facts JSON (default: scripts/submission-facts.json next to this script).
  --json              Print a machine-readable report instead of text lines.
  --help              Show this help.

Exit code is 1 when any finding has error severity, otherwise 0.`;

class UsageError extends Error {}

function parseArguments(argv) {
  const options = {
    mode: "draft",
    root: repositoryRoot,
    files: null,
    facts: path.join(scriptDirectory, "submission-facts.json"),
    json: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--draft" || argument === "--publish") {
      options.mode = argument.slice(2);
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument === "--root" || argument === "--files" || argument === "--facts") {
      const value = argv[++index];
      if (value === undefined) throw new UsageError(`${argument} needs a value`);
      if (argument === "--root") options.root = path.resolve(value);
      if (argument === "--facts") options.facts = path.resolve(value);
      if (argument === "--files") {
        options.files ??= [];
        options.files.push(
          ...value
            .split(",")
            .map((entry) => entry.trim())
            .filter(Boolean),
        );
      }
    } else {
      throw new UsageError(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Expand a pattern whose directory segments are literal and whose basename may contain '*'. */
function expandPattern(root, pattern) {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "");
  const directory = path.posix.dirname(normalized);
  const basename = path.posix.basename(normalized);
  const directoryPath = directory === "." ? root : path.join(root, directory);
  if (!existsSync(directoryPath) || !statSync(directoryPath).isDirectory()) return [];
  if (!basename.includes("*")) {
    const candidate = path.join(directoryPath, basename);
    return existsSync(candidate) && statSync(candidate).isFile() ? [normalized] : [];
  }
  const matcher = new RegExp(
    `^${basename.split("*").map(escapeRegExp).join("[^/]*")}$`,
    "i",
  );
  return readdirSync(directoryPath, { withFileTypes: true })
    .filter((entry) => entry.isFile() && matcher.test(entry.name))
    .map((entry) => (directory === "." ? entry.name : `${directory}/${entry.name}`));
}

function resolveFiles(root, facts, explicitFiles) {
  if (explicitFiles) {
    const missing = explicitFiles.filter((file) => {
      const fullPath = path.join(root, file);
      return !existsSync(fullPath) || !statSync(fullPath).isFile();
    });
    if (missing.length > 0) throw new UsageError(`Explicit file(s) not found under --root: ${missing.join(", ")}`);
    return [...new Set(explicitFiles.map((file) => file.replaceAll("\\", "/")))].sort();
  }
  const scan = facts.scan ?? {};
  const patterns = [...(scan.include ?? []), ...(scan.optional ?? [])];
  const excluded = new Set();
  for (const pattern of scan.exclude ?? []) {
    for (const file of expandPattern(root, pattern)) excluded.add(file);
  }
  const files = new Set();
  for (const pattern of patterns) {
    for (const file of expandPattern(root, pattern)) {
      if (!excluded.has(file)) files.add(file);
    }
  }
  return [...files].sort();
}

function buildRules(facts) {
  const scenarios = facts.scenarios;
  const baseline = scenarios.baseline;
  const corrected = scenarios.correctedExport;
  const julyPreview = scenarios.julyPreview;
  const julySaved = scenarios.julySaved;
  const amended = scenarios.savedAmendedExport;
  const verdictTuple = (entry) =>
    `${entry.verdicts.stillConform}/${entry.verdicts.nowFail}/${entry.verdicts.indeterminate}`;
  const allowedTriples = new Set(
    [baseline, corrected, julyPreview, julySaved, amended].map(verdictTuple),
  );
  const allowedReviewCounts = new Set([baseline.requireReview, julyPreview.requireReview, julySaved.requireReview, amended.requireReview]);
  for (const scenario of [baseline, corrected, julyPreview, julySaved, amended]) {
    for (const count of Object.values(scenario.reviewByLot)) allowedReviewCounts.add(count);
  }
  const canonicalHashes = new Set([
    ...Object.values(facts.evidenceHashes.savedLabVersion2),
    ...Object.values(facts.evidenceHashes.rawFixture).flatMap((entry) => [entry.earlier, entry.version2]),
  ]);
  const allowedSlashSets = new Set(
    [...allowedTriples].map((tuple) => tuple.split("/").map(Number).sort((a, b) => a - b).join(",")),
  );
  const staleTriples = new Set(["52/3/2", "42/4/11", "42/0/15", "57/0/0", "53/4/0", "53/4/1", "42/4/10"]);
  const allowedLotTransitions = new Map([
    ["GP-26Q1", new Set(["0:0"])],
    [
      "GP-26Q2",
      new Set([
        `${baseline.reviewByLot["GP-26Q2"]}:${corrected.reviewByLot["GP-26Q2"]}`,
        `${baseline.reviewByLot["GP-26Q2"]}:${julyPreview.reviewByLot["GP-26Q2"]}`,
      ]),
    ],
    [
      "GP-26Q3",
      new Set([
        `${baseline.reviewByLot["GP-26Q3"]}:${julyPreview.reviewByLot["GP-26Q3"]}`,
        `${julyPreview.reviewByLot["GP-26Q3"]}:${amended.reviewByLot["GP-26Q3"]}`,
      ]),
    ],
    [
      "GP-26Q4",
      new Set([
        `${baseline.reviewByLot["GP-26Q4"]}:${corrected.reviewByLot["GP-26Q4"]}`,
        `${baseline.reviewByLot["GP-26Q4"]}:${julyPreview.reviewByLot["GP-26Q4"]}`,
        `${julyPreview.reviewByLot["GP-26Q4"]}:${amended.reviewByLot["GP-26Q4"]}`,
      ]),
    ],
  ]);
  const expectedCorrections = new Map(
    Object.entries(facts.amendments.canonical.correctedMg).map(([id, value]) => [id, value]),
  );
  for (const [id, value] of Object.entries(facts.amendments.savedOnsetAmendment.correctedMg)) {
    expectedCorrections.set(id, value);
  }
  return {
    allowedTriples,
    allowedSlashSets,
    allowedReviewCounts,
    canonicalHashes,
    staleTriples,
    allowedLotTransitions,
    expectedCorrections,
    measurementCount: facts.sample.measurements,
    inScopeCount: facts.sample.inScope,
    reviewBefore: facts.julyOnset.reviewBefore,
    reviewAfter: facts.julyOnset.reviewAfter,
    customerLeaving: facts.julyOnset.customerLeavesReview,
    customerRemaining: facts.julyOnset.customerRemains,
  };
}

const PLACEHOLDER = /\[(?:OWNER:[^\]\n]*|VERIFY LIVE|TIME AFTER INSTALL TEST|(?:TODO|TBD|FIXME|PLACEHOLDER|INSERT)(?::[^\]\n]*)?)\]/g;
const DRAFT_STATUS = /\b(?:owner review draft|draft for owner review)\b/i;
const RETIRED = /\b(?:retired?|retires|retiring|former(?:ly)?|historical(?:ly)?|archived?|excluded|outside (?:the|this|judged)|not part of|no longer|removed|removes|removing|withdrawn|withdraw(?:s|al)?|prior[- ]version|earlier external|legacy|decommission\w*|not revived|native-only|remains outside|claimed (?:withdrawn|open)|superseded)\b/i;
const ABSENT_REMOTE = /\b(?:no|without|zero|never)\b[^.;\n]{0,45}\b(?:connector|external endpoint|remote host|remote transport|remote declaration|remote service|remote agent|A2A|VPS|system[\s-]tokens?)\b/i;
const NEGATED_PROOF = /\b(?:not|never|no longer|without|isn't|aren't|cannot be|can't be|un)\s*$/i;
const QUALIFIED_PROOF = /^\s*(?:only\s+)?(?:after|when|once|from|by|if)\b/i;

const RETIRED_PATTERNS = [
  [/\basfound\.gudman\.xyz\b/i, "retired remote host asfound.gudman.xyz"],
  [/\basfound-remote\b/i, "retired remote service asfound-remote"],
  [/\basfound-spike\b/i, "retired spike service asfound-spike"],
  [/\ba2a-json-rpc\b|\bA2A(?:\s+1\.0)?\b|@a2a-js/i, "retired A2A agent connector"],
  [/\brovo:agentConnector\b/i, "removed rovo:agentConnector module"],
  [/\b(?:agent\s+)?connector\b/i, "remote agent connector"],
  [/\bremote\s+(?:agent|service|server|infrastructure|origin|endpoint|transport|task|postback|database|receipt|declaration|calls?|update|chat)\b/i, "remote service path"],
  [/`?remote\/`?/, "archived remote/ service as the release path"],
  [/\bVPS\b/, "VPS deployment"],
  [/\bDB_FILE\b|\/etc\/asfound\.env\b|\basfound\.service\b|\/opt\/asfound\b|\b127\.0\.0\.1:8791\b|\bsystemctl\b|\bnginx\b|\bvhost\b/i, "VPS deployment instruction"],
  [/\bhealthz\b/i, "retired VPS health endpoint"],
  [/\bPOLICY_MODEL\b/, "retired POLICY_MODEL policy selector"],
  [/[Oo]ut of tolerance at release/, "retired verdict label"],
  [/\bTASK_STATE_[A-Z_]+\b/i, "removed A2A task state"],
  [/\b(?:GetTask|SubscribeToTask)\b/, "removed A2A long-task API"],
  [/\bsystem[\s-]token\b/i, "removed system-token flow"],
  [/\bFIT token\b|\binvokeRemote\b/i, "removed remote invoke transport"],
  [/\bnotebook[- ]trust\b|\bnotebook republication\b|\brepublication\b/i, "removed notebook registration/publication"],
  [/\bkeys? (?:are|is|remain) unchanged\b/i, "retired upgrade claim (keys unchanged)"],
  [/\b@mention\b/i, "retired @mention/assignment invocation"],
  [/\btrigger messages? carr(?:y|ies) only\b/i, "retired title-only trigger claim"],
  [/\b(?:deterministic|free-text)\s+parser\b/i, "retired deterministic parser claim"],
  [/\bstreams?\s+(?:one\s+)?progress line/i, "retired streamed-progress claim"],
  [/\bin-memory task\b|\btask state is held in memory\b|\brestart drops a paused task\b/i, "retired in-memory task state"],
  [/\breset lab\b/i, "retired chat reset command"],
  [/\backnowledges?\s+at\s+once\b|\bposts?\s+the\s+(?:summary and evidence|result)\s+on\s+the\s+(?:work item|issue)\b/i, "retired automatic posting claim"],
  [/\bSIM_TARGET\b|\bunsigned (?:host )?probes?\b|\bremote simulation\b/i, "retired remote simulation/unsigned probe check"],
];

const ENFORCEMENT_TERMS = /\b(?:enforc\w*|refus\w*|validator|release gate|workflow protection|release transition|blocked transition)\b/i;
const ENFORCEMENT_CONDITIONAL = /\b(?:if|when|once|unless|until|where|whether|can|could|may|might|should|would|will|expected to|designed to|intended to|subject to|attempt|try|verify|check|does not|doesn't|not|never|no longer|removed|withdrawn|retired|hypothetical|preview|sample|reports?|shown|appears)\b/i;
const COMPLIANCE_STANDARD = /\b(?:SOC ?2|ISO(?:\/IEC)? ?\d{4,5}|HIPAA|GDPR|CCPA|FedRAMP|PCI[- ]DSS|21 CFR Part 11|FDA(?:\s+QMSR)?|ILAC|UKCA)\b/i;
const COMPLIANCE_CLAIM = /\b(?:compliant|certified|approved|accredited|accreditation|registered|audited)\b/i;
const FIRST_PATTERNS = [
  /\b(?:world'?s|industry[- ]?first|market[- ]?first|nation'?s|first[- ]of[- ]its[- ]kind|first ever|first[- ]to[- ]market)\b/i,
  /\bfirst\s+(?:(?:AI|agentic|autonomous|native|Jira|calibration|open[- ]source)\s+){0,2}(?:agent|app|application|tool|product|platform|solution|assistant|release gate|look-?back)\b/i,
  /\b(?:first|only)\s+(?:native\s+)?(?:AI|agentic|autonomous)\b/i,
  /\bthe\s+only\s+(?:[a-z0-9-]+\s+){0,3}(?:app|agent|tool|product|platform|solution)\b/i,
];

function scanLine(line, rules, mode, add) {
  // Unresolved placeholders and draft status.
  PLACEHOLDER.lastIndex = 0;
  const placeholders = [...new Set(line.match(PLACEHOLDER) ?? [])];
  if (placeholders.length > 0) {
    add(
      "placeholder",
      mode === "publish" ? "error" : "warning",
      `unresolved placeholder: ${placeholders.join(", ")}`,
    );
  }
  if (DRAFT_STATUS.test(line)) {
    add(
      "draft-status",
      mode === "publish" ? "error" : "warning",
      "document still carries owner-review draft status",
    );
  }

  // Em dashes.
  const emDashes = (line.match(/\u2014/g) ?? []).length;
  if (emDashes > 0) {
    add("em-dash", "error", `em dash (U+2014) found${emDashes > 1 ? ` (${emDashes} occurrences)` : ""}; use plain punctuation`);
  }

  // Stale sample figures: verdict triples in words and in slash form.
  for (const match of line.matchAll(
    /\b(\d{1,3})\s*(?:still\s+|now\s+)?conform(?:s|ing|ity)?\b[^.;\n]{0,50}?\b(\d{1,3})\s*(?:now\s+|still\s+)?fail(?:s|ing|ed)?\b[^.;\n]{0,50}?\b(\d{1,3})\s*(?:are\s+|is\s+)?indeterminate\b/gi,
  )) {
    const tuple = `${match[1]}/${match[2]}/${match[3]}`;
    if (!rules.allowedTriples.has(tuple)) {
      add(
        "stale-figure",
        "error",
        `verdict totals ${tuple} contradict the canonical mass-v3 figures (${[...rules.allowedTriples].join(" and ")})`,
      );
    }
  }
  const slashContext = /conform|fail|indeterminate|verdict|mass-v3|mass v3|sample/i.test(line);
  for (const match of line.matchAll(/(?<![\w./-])(\d{1,3})\s*\/\s*(\d{1,3})\s*\/\s*(\d{1,3})(?![\w/-])/g)) {
    const tuple = `${match[1]}/${match[2]}/${match[3]}`;
    const sorted = [match[1], match[2], match[3]].map(Number).sort((a, b) => a - b).join(",");
    if (rules.allowedSlashSets.has(sorted)) continue;
    if (slashContext || rules.staleTriples.has(tuple)) {
      add(
        "stale-figure",
        "error",
        `verdict totals ${tuple} contradict the canonical mass-v3 figures (${[...rules.allowedTriples].join(" and ")})`,
      );
    }
  }

  // Stale sample counts elsewhere in prose and in the results table.
  const tableMeasurements = /^\|\s*(?:\*\*)?Measurements(?:\*\*)?\s*\|\s*(\d{1,3})\b/i.exec(line);
  if (tableMeasurements && Number(tableMeasurements[1]) !== rules.measurementCount) {
    add("stale-figure", "error", `table row Measurements reports ${tableMeasurements[1]}; the canonical value is ${rules.measurementCount}`);
  }
  const tableInScope = /^\|\s*(?:\*\*)?In scope(?:\*\*)?\s*\|\s*(\d{1,3})\b/i.exec(line);
  if (tableInScope && Number(tableInScope[1]) !== rules.inScopeCount) {
    add("stale-figure", "error", `table row In scope reports ${tableInScope[1]}; the canonical value is ${rules.inScopeCount}`);
  }
  for (const match of line.matchAll(/\b(\d{1,3})\s+(?:recorded\s+)?measurements\b/gi)) {
    const prefix = line.slice(Math.max(0, match.index - 16), match.index);
    if (/\b(?:import|swaps?|exchanges?|amends?|corrects?)\s*\**\s*$/i.test(prefix)) continue;
    if (Number(match[1]) !== rules.measurementCount) {
      add("stale-figure", "error", `${match[1]} measurements contradicts the ${rules.measurementCount} recorded mass-v3 measurements`);
    }
  }
  for (const match of line.matchAll(/\b(\d{1,3})\s+in\s+scope\b/gi)) {
    if (Number(match[1]) !== rules.inScopeCount) {
      add("stale-figure", "error", `${match[1]} in scope contradicts the ${rules.inScopeCount} in-scope mass-v3 measurements`);
    }
  }
  for (const match of line.matchAll(
    /\b(\d{1,3})\s+(?:(?:flagged\s+)?(?:results?|measurements?|readings?|rows?)\s+)?(?:requiring|needing|needs?|requires?|required\s+for|to)\s+review\b/gi,
  )) {
    if (!rules.allowedReviewCounts.has(Number(match[1]))) {
      add(
        "stale-figure",
        "error",
        `"${match[0].trim()}" contradicts the canonical review counts (${rules.reviewBefore} baseline, ${rules.reviewAfter} after the 14 July onset; per-lot 0 to 8)`,
      );
    }
  }
  for (const match of line.matchAll(/\breview\s+(?:count|total|list)?\s*(?:falls|drops|decreases|declines|goes|moves|changes)\s+from\s+(\d{1,3})\s+to\s+(\d{1,3})\b/gi)) {
    const from = Number(match[1]);
    const to = Number(match[2]);
    if ((from > 8 || to > 8) && (from !== rules.reviewBefore || to !== rules.reviewAfter)) {
      add(
        "stale-figure",
        "error",
        `review change ${from} to ${to} contradicts the ${rules.reviewBefore} to ${rules.reviewAfter} change from the 14 July onset`,
      );
    }
  }
  for (const match of line.matchAll(/\b(one|two|three|four|1|2|3|4)\s+shipped customers\b/gi)) {
    const word = match[1].toLowerCase();
    const count = word === "one" || word === "1" ? 1 : word === "two" || word === "2" ? 2 : word === "three" || word === "3" ? 3 : 4;
    if (count !== 2) {
      add("wrong-customer-change", "error", `"${match[0]}" contradicts the two shipped customers requiring review (B and C) in the baseline`);
    }
  }
  if (/\b(?:52|42|57)\s+(?:still\s+)?conform(?:s|ing)?\b/i.test(line) || /\b57\s+(?:persisted verdicts|dated measurement targets)\b/i.test(line) || /\b64-character hash\b/i.test(line)) {
    add("stale-figure", "error", "obsolete mass-v2 or earlier-checkpoint sample figure found");
  }
  if (/\b(?:Acme Medical|Nimbus Diagnostics)\b/.test(line) || /\b229[0-2]\b/.test(line)) {
    add("stale-figure", "error", "obsolete mass-v2 customer name or lot 2289-2292 found (mass-v3 uses Customers B and C and GP-26Q1 to GP-26Q4)");
  }

  // Evidence hashes.
  for (const match of line.matchAll(/\b[a-f0-9]{64}\b/g)) {
    if (!rules.canonicalHashes.has(match[0])) {
      add("stale-figure", "error", `hash ${match[0].slice(0, 12)}... is not one of the nine recorded mass-v3 evidence hashes`);
    }
  }

  // Correction values for the two documented exchanges.
  for (const match of line.matchAll(/\b(GP-(?:BAL01|BAL03)-\d{2})\s+(?:becomes|reads|is now|is corrected to|corrects to|changes to|moves to)\s+([\d,]+)(?:\s*mg)?\b/gi)) {
    const expected = rules.expectedCorrections.get(match[1]);
    if (expected === undefined) continue;
    const found = Number(match[2].replaceAll(",", ""));
    if (found !== expected) {
      add("stale-figure", "error", `${match[1]} corrects to ${expected} mg; found ${match[2]}`);
    }
  }
  // Wrong customer changes.
  if (
    new RegExp(
      `\\bCustomer\\s+${rules.customerRemaining}\\b[^.;\\n]{0,60}?\\b(?:leaves|is cleared|clears|drops off|comes off|exits|is removed|falls off|no longer (?:requires|needs|on|appears))\\b`,
      "i",
    ).test(line)
  ) {
    add("wrong-customer-change", "error", `Customer ${rules.customerRemaining} never leaves the review list; Customer ${rules.customerLeaving} leaves and Customer ${rules.customerRemaining} remains`);
  }
  const changeContext = /\b(?:swap|swaps|swapped|exchange|exchanged|correct|corrected|correction|amended|amendment|july|onset|preview|saved|after the|becomes)\b/i.test(line);
  if (changeContext) {
    if (
      new RegExp(
        `\\b(?:Customer\\s+)?${rules.customerLeaving}\\b[^.;\\n]{0,60}?\\b(?:remains|stays)\\b[^.;\\n]{0,40}?\\b(?:review|list|flagged|held|under review)\\b`,
        "i",
      ).test(line) ||
      new RegExp(
        `\\b(?:Customer\\s+)?${rules.customerLeaving}\\b[^.;\\n]{0,40}?\\b(?:still requires?|still needs?|continues? to require|is not cleared|isn't cleared|is not removed)\\b[^.;\\n]{0,30}?\\breview\\b`,
        "i",
      ).test(line) ||
      new RegExp(
        `\\b(?:only\\s+(?:Customer\\s+)?${rules.customerLeaving}|(?:Customer\\s+)?${rules.customerLeaving}\\s+alone)\\b[^.;\\n]{0,30}?\\b(?:remains?|stays?|review|requires?)\\b`,
        "i",
      ).test(line)
    ) {
      add("wrong-customer-change", "error", `Customer ${rules.customerLeaving} leaves the review list after the correction and the 14 July onset; Customer ${rules.customerRemaining} remains`);
    }
  }
  if (/\bCustomer\s+A\b/.test(line) && /\breview\b/i.test(line) && /\b(?:requires?|requiring|needing|needs?|on the|in the|joins?|remains?|stays?|flagged|leaves|cleared)\b/i.test(line)) {
    add("wrong-customer-change", "error", "Customer A is never on the shipped review list (only shipped lots for B and C have flagged results)");
  }
  if (/\b(?:shipped\s+)?customers?\s+(?:A\s+and\s+[BC]|[BC]\s+and\s+A|A,\s*[BC]|[BC],\s*A)\b/i.test(line)) {
    add("wrong-customer-change", "error", "shipped review customers are B and C before the correction; Customer A is not included");
  }

  // Wrong lot transitions and movement direction.
  for (const match of line.matchAll(/\b(?:GP-26)?(Q[1-4])\b([^.;\n]{0,80}?)(?:\bfrom\s+)?(\d{1,2})\s*(?:to|→|->)\s*(\d{1,2})\b/gi)) {
    const lot = `GP-26${match[1]}`;
    const allowed = rules.allowedLotTransitions.get(lot);
    if (!allowed) continue;
    const transition = `${Number(match[3])}:${Number(match[4])}`;
    if (!allowed.has(transition)) {
      add(
        "wrong-lot-change",
        "error",
        `${lot} change ${match[3]} to ${match[4]} contradicts the canonical lot transitions (Q2 1 to 0; Q4 7 to 8 under correction, 7 to 6 under the 14 July preview, 6 to 7 under the saved-onset amendment; Q3 8 to 5 under the preview, 5 to 4 under the amendment)`,
      );
    }
  }
  for (const match of line.matchAll(/\b(?:GP-26)?(Q[1-4])\b[^.;\n]{0,40}?\bgains? (?:a|one|an|another)\s+(?:failure|flagged|result|measurement)\b/gi)) {
    if (`GP-26${match[1]}` !== "GP-26Q4") {
      add(
        "wrong-lot-change",
        "error",
        `${`GP-26${match[1]}`} never gains a flagged result; only GP-26Q4 gains one under the correction and the saved-onset amendment`,
      );
    }
  }
  for (const match of line.matchAll(/\bmov(?:e|es|ed|ing)\b[^.;\n]{0,45}?\bfrom\s+(?:the\s+)?(?:held\s+)?(?:lot\s+)?(?:GP-26)?(Q[1-4])\s+(?:to|into)\s+(?:the\s+)?(?:held\s+)?(?:lot\s+)?(?:GP-26)?(Q[1-4])\b/gi)) {
    const from = `GP-26${match[1]}`;
    const to = `GP-26${match[2]}`;
    if (!((from === "GP-26Q2" && to === "GP-26Q4") || (from === "GP-26Q3" && to === "GP-26Q4"))) {
      add(
        "wrong-lot-change",
        "error",
        `flagged result movement ${from} to ${to} is reversed or wrong; canonical movements are Q2 to Q4 (correction) and Q3 to Q4 (saved-onset amendment)`,
      );
    }
  }

  // Obsolete remote-agent and VPS claims.
  if (!RETIRED.test(line) && !ABSENT_REMOTE.test(line)) {
    const labels = [];
    for (const [pattern, label] of RETIRED_PATTERNS) {
      if (pattern.test(line)) labels.push(label);
    }
    if (labels.length > 0) {
      add("retired-claim", "error", `obsolete remote-agent/VPS claim: ${labels.join("; ")}`);
    }
  }

  // Unsupported enforcement claims.
  if (ENFORCEMENT_TERMS.test(line) || /\b(?:blocks?|refuses|prevents|stops)\b[^.;\n]{0,30}\b(?:release|transition)\b/i.test(line)) {
    const enforcementReasons = [];
    const strongPatterns = [
      /\b(?:verified|proven|proves?|confirmed|validated|tested|demonstrated)\b[^.;\n]{0,80}?\b(?:live|in production|on (?:a |the )?(?:live|real|production) Jira|in (?:a |the )?(?:live|real|production) Jira|against (?:a |the )?(?:live|real|production) Jira)\b/i,
      /\b(?:live|in production|on (?:a |the )?(?:live|real|production) Jira|in (?:a |the )?(?:live|real|production) Jira)\b[^.;\n]{0,80}?\b(?:verified|proven|confirmed|validated|tested|demonstrated)\b/i,
      /\b(?:Jira|validator|release gate|workflow protection|enforcement|refusal)\b[^.;\n]{0,50}?\b(?:is|are|was|were|has been|have been)\s+(?:live[- ])?(?:verified|proven|confirmed|validated|tested|demonstrated)\b/i,
      /\b(?:live[- ]verified|production[- ]tested|live[- ]tested|field[- ]tested)\b/i,
      /\b(?:guarantee[sd]?|guaranteeing|unbypassable|impossible to (?:release|bypass)|cannot be bypassed|can't be bypassed|always (?:blocks|refuses|prevents)|fully? enforces?|never fails? to (?:block|refuse))\b/i,
    ];
    for (const pattern of strongPatterns) {
      const match = pattern.exec(line);
      if (!match) continue;
      const prefix = line.slice(Math.max(0, match.index - 25), match.index);
      const suffix = line.slice(match.index + match[0].length, match.index + match[0].length + 30);
      if (NEGATED_PROOF.test(prefix) || QUALIFIED_PROOF.test(suffix)) continue;
      enforcementReasons.push(match[0].replace(/\s+/g, " ").trim().slice(0, 100));
    }
    const active = /\b(?:Jira|the validator|the gate|the As-Found gate|the release gate|the As-Found validator)\s+(?:now\s+)?(?:refuses|blocks|prevents|stops|rejects|enforces)\b/i.exec(line);
    if (active && !line.includes("[VERIFY LIVE]") && !ENFORCEMENT_CONDITIONAL.test(line)) {
      enforcementReasons.push(active[0]);
    }
    if (/\b(?:release|transition)\s+(?:must|will always|is guaranteed to)\s+(?:block|refuse|fail)\b/i.test(line)) {
      enforcementReasons.push("asserted release refusal");
    }
    if (enforcementReasons.length > 0) {
      add(
        "enforcement-claim",
        "error",
        `claims Jira enforcement without the staging/live evidence the checklist keeps open: ${enforcementReasons.join("; ")}`,
      );
    }
  }

  // Compliance, certification and accreditation claims.
  const complianceReasons = [];
  for (const match of line.matchAll(new RegExp(`${COMPLIANCE_STANDARD.source}[^.\\n]{0,40}?${COMPLIANCE_CLAIM.source}`, "gi"))) {
    complianceReasons.push(match[0].replace(/\s+/g, " ").trim().slice(0, 100));
  }
  for (const match of line.matchAll(/\b(?:fully|100%|now|is|are|becomes?)\s+(?:compliant|certified|accredited)\b/gi)) {
    const prefix = line.slice(Math.max(0, match.index - 25), match.index);
    if (!NEGATED_PROOF.test(prefix)) complianceReasons.push(match[0]);
  }
  for (const match of line.matchAll(/\b(?:compliant|certified|accredited|certification|accreditation)\b/gi)) {
    const prefix = line.slice(Math.max(0, match.index - 40), match.index);
    if (/\b(?:not|no|never|without|unverified|isn't|aren't|non|anti|avoid|do not|don't)\b[^.;\n]{0,32}$/i.test(prefix)) continue;
    complianceReasons.push(match[0]);
  }
  for (const match of line.matchAll(/\b(?:ILAC[- ]approved|FDA[- ]approved|CE[- ]marked)\b/gi)) {
    complianceReasons.push(match[0]);
  }
  if (complianceReasons.length > 0) {
    add("compliance-claim", "error", `unsupported compliance or certification claim: ${[...new Set(complianceReasons)].join("; ")}`);
  }

  // "First" and "only" superiority claims.
  const firstReasons = [];
  for (const pattern of FIRST_PATTERNS) {
    const match = pattern.exec(line);
    if (match) firstReasons.push(match[0].replace(/\s+/g, " ").trim());
  }
  if (firstReasons.length > 0) {
    add("first-claim", "error", `unsupported first/only claim: ${[...new Set(firstReasons)].join("; ")}`);
  }
}

function run(argv) {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`${error.message}\n`);
      console.error(USAGE);
      return 2;
    }
    throw error;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  let facts;
  try {
    facts = JSON.parse(readFileSync(options.facts, "utf8"));
  } catch (error) {
    console.error(`Cannot read facts file ${options.facts}: ${error.message}`);
    return 2;
  }
  if (!existsSync(options.root) || !statSync(options.root).isDirectory()) {
    console.error(`--root is not a directory: ${options.root}`);
    return 2;
  }
  let files;
  try {
    files = resolveFiles(options.root, facts, options.files);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      return 2;
    }
    throw error;
  }
  const rules = buildRules(facts);
  const findings = [];
  const seen = new Set();
  for (const file of files) {
    const contents = readFileSync(path.join(options.root, file), "utf8");
    const lines = contents.split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const lineNumber = index + 1;
      const add = (rule, severity, message) => {
        const key = `${file}:${lineNumber}:${rule}:${message}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({ file, line: lineNumber, severity, rule, message });
        }
      };
      scanLine(line, rules, options.mode, add);
    }
  }
  const sorted = findings.sort((left, right) =>
    left.file.localeCompare(right.file) || left.line - right.line || left.rule.localeCompare(right.rule),
  );
  const errors = sorted.filter((finding) => finding.severity === "error").length;
  const warnings = sorted.length - errors;
  if (options.json) {
    console.log(JSON.stringify({ mode: options.mode, files, summary: { files: files.length, errors, warnings, findings: sorted.length }, findings: sorted }, null, 2));
  } else {
    for (const finding of sorted) {
      console.log(`${finding.file}:${finding.line}: ${finding.severity} [${finding.rule}] ${finding.message}`);
    }
    console.log(`Checked ${files.length} file(s) in ${options.mode} mode: ${errors} error(s), ${warnings} warning(s).`);
  }
  return errors > 0 ? 1 : 0;
}

process.exitCode = run(process.argv.slice(2));

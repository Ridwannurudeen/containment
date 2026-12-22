#!/usr/bin/env node
// Offline submission-truth checker. It reads judge-facing markdown and the canonical
// facts in scripts/submission-facts.json, reports every contradiction as file:line,
// and never writes to any scanned file.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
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

Refused paths: anything outside --root, under a remote/ directory, inside .git or
node_modules, and any .env* file. They are never read, whether named by --files,
--root or --facts or found by the default scan.

Quoted text: put <!-- submission-truth: quoted --> in a table header cell to mark that
column as quoted (statements the document cites but does not assert), or anywhere else
to mark its paragraph or table. A column headed "Qualifying text (rules)" is quoted
too. Quoted text is still checked for em dashes and placeholders; --json lists every
finding it suppressed.

Exit codes:
  0  no errors (warnings allowed)
  1  at least one finding has error severity
  2  usage error: unknown argument, missing or refused path, unreadable facts file,
     or no file to check (a run over zero files never passes)`;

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

const segmentsOf = (filePath) => filePath.split(/[\\/]+/).filter((segment) => segment && segment !== ".");

/** Why a path with these components (last one the file or ".") may never be read, or null. */
function deniedSegments(segments) {
  for (const segment of segments) {
    const name = segment.toLowerCase();
    if (name === ".git") return "inside .git";
    if (name === "node_modules") return "inside node_modules";
    if (name.startsWith(".env")) return "a .env file";
  }
  if (segments.slice(0, -1).some((segment) => segment.toLowerCase() === "remote")) return "under remote/";
  return null;
}

const outside = (relative) =>
  relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);

/** Refusal reason for `relative` under `root`, or null. The name is checked before any file system call, then the resolved target. */
function deniedUnderRoot(root, relative) {
  const lexical = path.relative(root, path.resolve(root, relative));
  if (outside(lexical)) return "outside --root";
  const named = deniedSegments(segmentsOf(lexical));
  if (named) return named;
  const fullPath = path.join(root, lexical);
  if (!existsSync(fullPath)) return null;
  const real = path.relative(realpathSync(root), realpathSync(fullPath));
  if (outside(real)) return "outside --root";
  return deniedSegments(segmentsOf(real));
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
  if (deniedSegments([...segmentsOf(directory), "."])) return [];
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
    const refused = [];
    for (const file of explicitFiles) {
      const reason = deniedUnderRoot(root, file);
      if (reason) refused.push(`${file} (${reason})`);
    }
    if (refused.length > 0) throw new UsageError(`Refused path(s), never read: ${refused.join(", ")}`);
    const missing = explicitFiles.filter((file) => {
      const fullPath = path.join(root, file);
      return !existsSync(fullPath) || !statSync(fullPath).isFile();
    });
    if (missing.length > 0) throw new UsageError(`Explicit file(s) not found under --root: ${missing.join(", ")}`);
    return [...new Set(explicitFiles.map((file) => path.relative(root, path.resolve(root, file)).replaceAll("\\", "/")))].sort();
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
      if (!excluded.has(file) && !deniedUnderRoot(root, file)) files.add(file);
    }
  }
  return [...files].sort();
}

function buildRules(facts, root) {
  const receipts = path.join(root, "docs/release/live-receipts.md");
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
    // The badge may be named only on a line that cites its recorded receipt.
    badgeReceipt: existsSync(receipts) && /^\| S19-atlassian-badge \|/m.test(readFileSync(receipts, "utf8")),
    allowedTriples,
    allowedSlashSets,
    allowedReviewCounts,
    canonicalHashes,
    staleTriples,
    allowedLotTransitions,
    expectedCorrections,
    measurementCount: facts.sample.measurements,
    inScopeCount: facts.sample.inScope,
    shippedCustomerCount: new Set(Object.values(facts.lots).filter((lot) => lot.shipped).map((lot) => lot.customer)).size,
    reviewBefore: facts.julyOnset.reviewBefore,
    reviewAfter: facts.julyOnset.reviewAfter,
    customerLeaving: facts.julyOnset.customerLeavesReview,
    customerRemaining: facts.julyOnset.customerRemains,
  };
}

const PLACEHOLDER = /\[(?:OWNER:[^\]\n]*|DEPENDS:[^\]\n]*|VERIFY LIVE|TIME AFTER INSTALL TEST|(?:TODO|TBD|FIXME|PLACEHOLDER|INSERT)(?::[^\]\n]*)?)\]|(?<!\w)\[(?:N|[a-wyz]|list|link to [^\]\n]*)\](?![(\[:])/g;
const DRAFT_STATUS = /\b(?:owner review draft|draft for owner review)\b/i;
const QUOTED_MARKER = /<!--\s*submission-truth:\s*quoted\s*-->/i;
const QUOTED_COLUMN = /^\s*\**\s*Qualifying text \(rules\)\s*\**\s*$/i;
const RETIRED = /\b(?:retired?|retires|retiring|former(?:ly)?|historical(?:ly)?|archived?|excluded|outside (?:the|this|judged)|not part of|no longer|removed|removes|removing|withdrawn|withdraw(?:s|al)?|prior[- ]version|earlier external|legacy|decommission\w*|not revived|native-only|remains outside|claimed (?:withdrawn|open)|superseded)\b/i;
const ABSENT_REMOTE = /\b(?:no|without|zero|never|rejects?|refuses|forbids?|prohibits?)\b[^.;\n]{0,45}\b(?:connector|external endpoint|remote host|remote transport|remote declaration|remote service|remote agent|A2A|VPS|system[\s-]tokens?)\b/i;
const NEGATED_PROOF = /\b(?:not|never|no longer|without|isn't|aren't|cannot be|can't be|un)\s*$/i;
const QUALIFIED_PROOF = /^\s*(?:only\s+)?(?:after|when|once|from|by|if)\b/i;
const NEGATION = /\b(?:not|no|never|neither|nor|without|unverified|isn't|aren't|doesn't|don't|avoid|non)\b/i;
/** Quoted strings (UI labels, code): a count inside one is not a sample claim. */
const QUOTED_TEXT = /"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g;

const RETIRED_PATTERNS = [
  [/\basfound\.[a-z0-9-]+\.xyz\b/gi, "retired remote host"],
  [/\basfound-remote\b/gi, "retired remote service asfound-remote"],
  [/\basfound-spike\b/gi, "retired spike service asfound-spike"],
  [/\ba2a-json-rpc\b|\bA2A(?:\s+1\.0)?\b|@a2a-js/gi, "retired A2A agent connector"],
  [/\brovo:agentConnector\b/gi, "removed rovo:agentConnector module"],
  [/\b(?:agentConnector|agent connector|A2A connector|remote connector)\b/gi, "remote agent connector"],
  [/\bremote\s+(?:agent|service|server|infrastructure|origin|endpoint|transport|task|postback|database|receipt|declaration|calls?|update|chat)\b/gi, "remote service path"],
  [/`?remote\/`?/g, "archived remote/ service as the release path"],
  [/\bcd remote\b|\bJSON-RPC\b|\bSSE\b/g, "retired remote test suite (JSON-RPC, SSE)"],
  [/\bVPS\b/g, "VPS deployment"],
  [/\bDB_FILE\b|\/etc\/asfound\.env\b|\basfound\.service\b|\/opt\/asfound\b|\b127\.0\.0\.1:8791\b|\bsystemctl\b|\bnginx\b|\bvhost\b|\bRestart=always\b/gi, "VPS deployment instruction"],
  [/\bhealthz\b/gi, "retired VPS health endpoint"],
  [/\bPOLICY_MODEL\b/g, "retired POLICY_MODEL policy selector"],
  [/\bALLOWED_APP_IDS\b/g, "retired remote allow-list ALLOWED_APP_IDS"],
  [/[Oo]ut of tolerance at release/g, "retired verdict label"],
  [/\bTASK_STATE_[A-Z_]+\b/gi, "removed A2A task state"],
  [/\b(?:GetTask|SubscribeToTask)\b/g, "removed A2A long-task API"],
  [/\bsystem[\s-]token\b/gi, "removed system-token flow"],
  [/\bFIT token\b|\binvokeRemote\b/gi, "removed remote invoke transport"],
  [/\bnotebook[- ]trust\b|\bnotebook republication\b|\brepublication\b/gi, "removed notebook registration/publication"],
  [/\bkeys? (?:are|is|remain) unchanged\b/gi, "retired upgrade claim (keys unchanged)"],
  [/(?<![\w@])@mention\b/gi, "retired @mention/assignment invocation"],
  [/\btrigger messages? carr(?:y|ies) only\b/gi, "retired title-only trigger claim"],
  [/\b(?:deterministic|free-text)\s+parser\b|\bparser\s+is\s+deterministic\b/gi, "retired deterministic parser claim"],
  [/"replace",\s*"add"|"(?:replace|add)" means\b|\breplays the stored result\b|\bthe reply (?:says so|names)\b/gi, "retired replace/add confirmation and replay conversation"],
  [/\bseeded with a sample lab on first use\b|\bfirst-use (?:sample )?seeding\b/gi, "retired automatic first-use sample seeding"],
  [/\bstreams?\s+(?:one\s+)?progress line/gi, "retired streamed-progress claim"],
  [/\bin-memory task\b|\btask state is held in memory\b|\brestart drops a paused task\b/gi, "retired in-memory task state"],
  [/\breset lab\b/gi, "retired chat reset command"],
  [/\backnowledges?\s+at\s+once\b|\bposts?\s+the\s+(?:summary and evidence|result)\s+on\s+the\s+(?:work item|issue)\b/gi, "retired automatic posting claim"],
  [/\bmiddleware\b[^.;\n]{0,60}\bpaused task\b|\bcontext middleware\b/gi, "retired context middleware for paused tasks"],
  [/\b100 export chunks\b|\b100-chunk\b/gi, "retired 100-chunk ready-export capacity check"],
  [/\bdefault\s+(?:release\s+(?:destination|status)\s+(?:is\s+)?)?\**`?Released\b/g, "retired default release destination Released (Configure starts at Done)"],
  [/\bSIM_TARGET\b|\bunsigned (?:host )?probes?\b|\bremote simulation\b|\bnpm run simulate\b|\bsigned FIT\b/gi, "retired remote simulation/unsigned probe check"],
  [/\bsystem-journal\b|\bTLS\/certificate renewal\b/gi, "retired remote proxy/TLS operations"],
  [/\bassign an ordinary task\b/gi, "retired assigned-task fitness check (use check_fit_for_use)"],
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

const SENTENCE_END = /[.!?;](?=\s|$)|\|/g;
/** Clauses end at colons too, but a table row stays one record: a feature cell and its "Removed" status cell belong together. */
const CLAUSE_END = /[.!?;:](?=\s|$)/g;

/** The span of `line` around `index`, bounded by `boundary` matches. */
function spanAt(line, index, boundary) {
  let start = 0;
  for (const match of line.matchAll(boundary)) {
    const end = match.index + match[0].length;
    if (end > index) return { start, text: line.slice(start, end) };
    start = end;
  }
  return { start, text: line.slice(start) };
}

/** True when the sentence holding `index` negates before it ("Not allowed: ...", "do not show ..."). */
function negatedInSentence(line, index) {
  const sentence = spanAt(line, index, SENTENCE_END);
  return NEGATION.test(sentence.text.slice(0, index - sentence.start));
}

/** Placeholders, draft status and em dashes: checked on every line, quoted or not. */
function scanHygiene(line, mode, add) {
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
  const emDashes = (line.match(/\u2014/g) ?? []).length;
  if (emDashes > 0) {
    add("em-dash", "error", `em dash (U+2014) found${emDashes > 1 ? ` (${emDashes} occurrences)` : ""}; use plain punctuation`);
  }
}

/** Sample figures, customers, lots and hashes, checked against the facts file. */
function scanSampleFigures(line, rules, add) {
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
  const slashContext = /conform|fail|indeterminate|verdict|totals?|look-back|mass-v3|mass v3|sample/i.test(line);
  // Exactly three numbers: a per-lot "0 / 1 / 8 / 7" breakdown is never cut into a triple.
  for (const match of line.matchAll(/(?<![\w./-])(?<!\/\s*)(\d{1,3})\s*\/\s*(\d{1,3})\s*\/\s*(\d{1,3})(?![\w/-])(?!\s*\/)/g)) {
    const tuple = `${match[1]}/${match[2]}/${match[3]}`;
    const values = [match[1], match[2], match[3]].map(Number);
    if (rules.allowedSlashSets.has([...values].sort((a, b) => a - b).join(","))) continue;
    // Verdict totals cover the whole sample; small per-lot breakdowns are not totals.
    const total = values.reduce((sum, value) => sum + value, 0);
    if (rules.staleTriples.has(tuple) || total === rules.inScopeCount || (slashContext && total >= 40)) {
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
  const unquoted = line.replace(QUOTED_TEXT, (text) => " ".repeat(text.length));
  for (const match of unquoted.matchAll(/\b(\d{1,3})\s+(?:recorded\s+)?measurements\b/gi)) {
    const count = Number(match[1]);
    // Below 10 is an import or swap size, never the sample; 65 is the in-scope count.
    if (count < 10 || count === rules.measurementCount || count === rules.inScopeCount) continue;
    const prefix = unquoted.slice(Math.max(0, match.index - 16), match.index);
    if (/\b(?:import|swaps?|exchanges?|amends?|corrects?)\s*\**\s*$/i.test(prefix)) continue;
    add("stale-figure", "error", `${match[1]} measurements contradicts the ${rules.measurementCount} recorded (${rules.inScopeCount} in scope) mass-v3 measurements`);
  }
  for (const match of line.matchAll(/\b(\d{1,3})\s+(?:SQL\s+)?measurement rows\b/gi)) {
    if (Number(match[1]) !== rules.measurementCount) {
      add("stale-figure", "error", `${match[1]} measurement rows contradicts the ${rules.measurementCount} recorded mass-v3 measurements`);
    }
  }
  for (const match of line.matchAll(/\b(\d{1,3})\s+in\s+scope\b/gi)) {
    if (Number(match[1]) !== rules.inScopeCount) {
      add("stale-figure", "error", `${match[1]} in scope contradicts the ${rules.inScopeCount} in-scope mass-v3 measurements`);
    }
  }
  for (const match of line.matchAll(
    /\b(\d{1,3})\s+(?:(?:flagged\s+)?(?:results?|measurements?|readings?|rows?)\s+)?(?:still\s+)?(?:requiring|needing|needs?|requires?|required\s+for|to)\s+review\b/gi,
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
  for (const match of line.matchAll(new RegExp(`(?<![\\d:.])${rules.reviewBefore}\\s*(?:to|→|->)\\s*(\\d{1,3})(?![\\d:])`, "g"))) {
    const to = Number(match[1]);
    if (to !== rules.reviewAfter && to !== rules.reviewBefore) {
      add(
        "stale-figure",
        "error",
        `review change ${rules.reviewBefore} to ${to} contradicts the ${rules.reviewBefore} to ${rules.reviewAfter} change from the 14 July onset`,
      );
    }
  }
  // One (after a correction or the July onset), two (baseline review) and three (every shipped lot) are all real.
  for (const match of line.matchAll(/\b(one|two|three|four|five|1|2|3|4|5)\s+shipped customers\b/gi)) {
    const count = ["one", "two", "three", "four", "five"].indexOf(match[1].toLowerCase()) + 1 || Number(match[1]);
    if (count > rules.shippedCustomerCount) {
      add("wrong-customer-change", "error", `"${match[0]}" contradicts the sample's ${rules.shippedCustomerCount} shipped customers (A, B and C; B and C need review in the baseline)`);
    }
  }
  if (/\b(?:52|42|57)\s+(?:still\s+)?conform(?:s|ing)?\b/i.test(line) || /\b57\s+(?:persisted verdicts|dated measurement targets)\b/i.test(line)) {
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
  if (
    new RegExp(
      `\\bCustomer\\s+${rules.customerLeaving}\\b(?:(?!\\bCustomer\\s+[A-Z]\\b|\\bleaves\\b)[^.;\\n]){0,40}?\\b(?:remains?|stays?|is still|still (?:on|in)|keeps? needing|does not leave|doesn't leave)\\b[^.;\\n]{0,40}?\\b(?:review|list)\\b`,
      "i",
    ).test(line)
  ) {
    add(
      "wrong-customer-change",
      "error",
      `Customer ${rules.customerLeaving} leaves the review list after the correction and the 14 July onset; Customer ${rules.customerRemaining} remains`,
    );
  }
  const changeContext = /\b(?:swap|swaps|swapped|exchange|exchanged|correct|corrected|correction|amended|amendment|july|onset|preview|saved|after the|becomes)\b/i.test(line);
  if (changeContext) {
    if (
      new RegExp(
        `\\b(?:Customer\\s+)?${rules.customerLeaving}\\b(?:(?!\\bCustomer\\s+[A-Z]\\b|\\bleaves\\b)[^.;\\n]){0,60}?\\b(?:remains?|stays?|is still|still (?:on|in)|keeps? needing|does not leave|doesn't leave)\\b[^.;\\n]{0,40}?\\b(?:review|list|flagged|held|under review)\\b`,
        "i",
      ).test(line) ||
      new RegExp(
        `\\b(?:Customer\\s+)?${rules.customerLeaving}\\b(?:(?!\\bCustomer\\s+[A-Z]\\b|\\bleaves\\b)[^.;\\n]){0,40}?\\b(?:still requires?|still needs?|continues? to require|is not cleared|isn't cleared|is not removed)\\b[^.;\\n]{0,30}?\\breview\\b`,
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
  // Case-sensitive letters: "Customer B and a second person" names no Customer A.
  if (/\b(?:[Ss]hipped\s+)?[Cc]ustomers?\s+(?:A\s+and\s+[BC]|[BC]\s+and\s+A|A,\s*[BC]|[BC],\s*A)\b/.test(line)) {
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

}

/**
 * Claims the line asserts. Sample figures are checked only when `sampleDocument` is set:
 * a document about another fixture (an imported case) cannot contradict the mass sample.
 */
function scanAssertions(line, rules, add, sampleDocument) {
  if (sampleDocument) scanSampleFigures(line, rules, add);

  // Obsolete remote-agent and VPS claims. A retirement or absence word exempts only its own clause.
  const retiredLabels = [];
  for (const [pattern, label] of RETIRED_PATTERNS) {
    for (const match of line.matchAll(pattern)) {
      const clause = spanAt(line, match.index, CLAUSE_END).text;
      if (RETIRED.test(clause) || ABSENT_REMOTE.test(clause)) continue;
      retiredLabels.push(label);
      break;
    }
  }
  if (retiredLabels.length > 0) {
    add("retired-claim", "error", `obsolete or retired claim: ${retiredLabels.join("; ")}`);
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
    const active = /\b(?:Jira|the validator|the gate|the release gate|the (?:As-Found|Containment) (?:gate|validator))\s+(?:(?:itself|now|also)\s+)?(?:refuses|blocks|prevents|stops|rejects|enforces)\b/i.exec(line);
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

  // Compliance, certification and accreditation claims, unless their sentence negates them first.
  const complianceReasons = [];
  const addCompliance = (match) => {
    if (!negatedInSentence(line, match.index)) complianceReasons.push(match[0].replace(/\s+/g, " ").trim().slice(0, 100));
  };
  for (const match of line.matchAll(new RegExp(`${COMPLIANCE_STANDARD.source}[^.\\n]{0,40}?${COMPLIANCE_CLAIM.source}`, "gi"))) {
    addCompliance(match);
  }
  for (const match of line.matchAll(/\b(?:fully|100%|now|is|are|becomes?)\s+(?:compliant|certified|accredited)\b/gi)) {
    addCompliance(match);
  }
  for (const match of line.matchAll(/\b(?:compliant|certified|accredited|certification|accreditation)\b/gi)) {
    addCompliance(match);
  }
  for (const match of line.matchAll(/\b(?:ILAC[- ]approved|FDA[- ]approved|CE[- ]marked)\b/gi)) {
    addCompliance(match);
  }
  if (complianceReasons.length > 0) {
    add("compliance-claim", "error", `unsupported compliance or certification claim: ${[...new Set(complianceReasons)].join("; ")}`);
  }

  // External egress, Runs on Atlassian, AI model/tool names and claimed security-framework compliance.
  const privacyReasons = [];
  const privacyPatterns = [
    /\b(?:external|third[- ]party|outbound)\s+(?:egress|APIs?|services?|servers?|analytics|endpoints?|calls?)\b|\bdata leaves Atlassian\b|\bsends?\b[^.;\n]{0,60}\b(?:external|third[- ]party|outside Atlassian)\b/gi,
    /\bRuns on Atlassian\b/gi,
    /\b(?:GPT[- ]?\d[\w.]*|ChatGPT|OpenAI|Claude|Anthropic|Gemini|DeepSeek|Codex|Llama|Mistral|Copilot)\b|\bLLMs?\b|\blarge language model\b/g,
    /\b(?:meets|satisfies|complies with|conforms to|in line with|aligned with)\s+(?:the\s+)?(?:SOC ?2|ISO(?:\/IEC)? ?\d{4,5}|HIPAA|GDPR|CCPA|FedRAMP|PCI[- ]DSS|21 CFR Part 11)\b/gi,
  ];
  for (const pattern of privacyPatterns) {
    for (const match of line.matchAll(pattern)) {
      if (/^Runs on Atlassian$/i.test(match[0]) && rules.badgeReceipt && line.includes("S19-atlassian-badge")) continue;
      const clause = spanAt(line, match.index, CLAUSE_END).text;
      if (negatedInSentence(line, match.index) || RETIRED.test(clause) || /\bearlier version\b/i.test(clause)) continue;
      privacyReasons.push(match[0].replace(/\s+/g, " ").trim().slice(0, 100));
    }
  }
  if (privacyReasons.length > 0) {
    add("privacy-claim", "error", `unsupported external-egress, Runs on Atlassian, AI-tool or framework claim: ${[...new Set(privacyReasons)].join("; ")}`);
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

const isTableRow = (line) => /^\s*\|/.test(line);
const isTableDelimiter = (line) => /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

/** Cells of a table row as [start, end) offsets between unescaped pipes. */
function cellSpans(line) {
  const pipes = [...line.matchAll(/(?<!\\)\|/g)].map((match) => match.index);
  const spans = [];
  for (let index = 0; index + 1 < pipes.length; index++) spans.push([pipes[index] + 1, pipes[index + 1]]);
  return spans;
}

/**
 * Per line: the text to check for asserted claims and, when some of it was quoted, why.
 * A marker in a table header cell (or a "Qualifying text"/"(rules)" header) quotes that
 * column; a marker anywhere else quotes its whole paragraph or table.
 */
function assertionText(lines) {
  const result = lines.map((line) => ({ text: line, reason: null }));
  let index = 0;
  while (index < lines.length) {
    if (!lines[index].trim()) {
      index++;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].trim()) end++;
    const headers = new Set();
    for (let row = index; row < end; row++) {
      if (!isTableRow(lines[row]) || row + 1 >= end || !isTableDelimiter(lines[row + 1])) continue;
      headers.add(row);
      const header = cellSpans(lines[row]).map(([start, stop]) => lines[row].slice(start, stop));
      const quoted = header
        .map((cell, column) => (QUOTED_MARKER.test(cell) || QUOTED_COLUMN.test(cell) ? column : -1))
        .filter((column) => column >= 0);
      if (quoted.length === 0) continue;
      const names = quoted.map((column) => header[column].replace(QUOTED_MARKER, "").replace(/\*/g, "").trim());
      for (let body = row + 2; body < end && isTableRow(lines[body]); body++) {
        const spans = cellSpans(lines[body]);
        let text = lines[body];
        for (const column of quoted) {
          const span = spans[column];
          if (span) text = text.slice(0, span[0]) + " ".repeat(span[1] - span[0]) + text.slice(span[1]);
        }
        result[body] = { text, reason: `quoted column "${names.join('", "')}"` };
      }
    }
    const blockMarked = lines
      .slice(index, end)
      .some((line, offset) => QUOTED_MARKER.test(line) && !headers.has(index + offset));
    if (blockMarked) {
      for (let row = index; row < end; row++) result[row] = { text: "", reason: "quoted block marker" };
    }
    index = end;
  }
  return result;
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
  const rootRefusal =
    deniedSegments([...segmentsOf(options.root), "."]) ??
    (existsSync(options.root) ? deniedSegments([...segmentsOf(realpathSync(options.root)), "."]) : null);
  if (rootRefusal) {
    console.error(`Refused --root, never read: ${options.root} (${rootRefusal})`);
    return 2;
  }
  if (!existsSync(options.root) || !statSync(options.root).isDirectory()) {
    console.error(`--root is not a directory: ${options.root}`);
    return 2;
  }
  const rootReal = realpathSync(options.root);
  const repositoryReal = realpathSync(repositoryRoot);
  const factsPath = options.facts;
  const factsReal = existsSync(factsPath) ? realpathSync(factsPath) : path.resolve(factsPath);
  const factsDenied =
    deniedSegments(segmentsOf(factsPath)) ??
    deniedSegments(segmentsOf(factsReal));
  if (
    factsDenied ||
    (outside(path.relative(rootReal, factsReal)) && outside(path.relative(repositoryReal, factsReal)))
  ) {
    console.error(`Refused --facts path, never read: ${factsPath}${factsDenied ? ` (${factsDenied})` : ""}`);
    return 2;
  }
  let facts;
  try {
    facts = JSON.parse(readFileSync(factsPath, "utf8"));
  } catch (error) {
    const reason = error instanceof SyntaxError ? "not valid JSON" : error.code ?? error.name;
    console.error(`Cannot read facts file ${factsPath}: ${reason}`);
    return 2;
  }
  if (
    facts === null ||
    typeof facts !== "object" ||
    !facts.scenarios ||
    !facts.sample ||
    !facts.amendments ||
    !facts.julyOnset ||
    !facts.evidenceHashes
  ) {
    console.error(`Cannot read facts file ${factsPath}: missing required sections (sample, scenarios, amendments, julyOnset, evidenceHashes)`);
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
  if (files.length === 0) {
    console.error(`No file to check under ${options.root}: a ${options.mode} run over zero files proves nothing. Check --root, --files and the scan list in the facts file.`);
    return 2;
  }
  const rules = buildRules(facts, options.root);
  const findings = [];
  const suppressed = [];
  for (const file of files) {
    const contents = readFileSync(path.join(options.root, file), "utf8");
    const lines = contents.split(/\r?\n/);
    const assertions = assertionText(lines);
    const sampleDocument = !(facts.scan?.otherCases ?? []).includes(file);
    const byKey = new Map();
    for (const [index, line] of lines.entries()) {
      const lineNumber = index + 1;
      const add = (rule, severity, message) => {
        const key = `${lineNumber}:${rule}`;
        const existing = byKey.get(key);
        if (!existing) {
          const finding = { file, line: lineNumber, severity, rule, message };
          byKey.set(key, finding);
          findings.push(finding);
        } else if (!existing.message.split("; ").includes(message)) {
          existing.message = `${existing.message}; ${message}`;
        }
      };
      scanHygiene(line, options.mode, add);
      const { text, reason } = assertions[index];
      scanAssertions(text, rules, add, sampleDocument);
      if (reason) {
        const quotedRules = new Set();
        scanAssertions(line, rules, (rule) => quotedRules.add(rule), sampleDocument);
        for (const rule of quotedRules) {
          if (!byKey.has(`${lineNumber}:${rule}`)) suppressed.push({ file, line: lineNumber, rule, reason });
        }
      }
    }
  }
  const sorted = findings.sort((left, right) =>
    left.file.localeCompare(right.file) || left.line - right.line || left.rule.localeCompare(right.rule),
  );
  const errors = sorted.filter((finding) => finding.severity === "error").length;
  const warnings = sorted.length - errors;
  if (options.json) {
    console.log(JSON.stringify({ mode: options.mode, files, summary: { files: files.length, errors, warnings, findings: sorted.length, suppressed: suppressed.length }, findings: sorted, suppressed }, null, 2));
  } else {
    for (const finding of sorted) {
      console.log(`${finding.file}:${finding.line}: ${finding.severity} [${finding.rule}] ${finding.message}`);
    }
    console.log(`Checked ${files.length} file(s) in ${options.mode} mode: ${errors} error(s), ${warnings} warning(s), ${suppressed.length} quoted finding(s) suppressed.`);
  }
  return errors > 0 ? 1 : 0;
}

process.exitCode = run(process.argv.slice(2));

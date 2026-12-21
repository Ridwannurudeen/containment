// Pure helpers for the judge rehearsal. No browser, filesystem or network imports.
// Everything here is exercised offline by rehearsal.test.mjs.

export const HASHES = Object.freeze({
  baseline: "054dcd29d3942b943cd35800f0279d401660c7f912d99b9e31b2516afb0e521f",
  july14Preview: "8660c075fa2dd9f738fd32fc09bc3417660786f9f5fde520caa7d02f92736856",
  correctedExport: "5598c9158a25d3f3f45492d7f3df1075fdf8dfa7cf74a07cd6d52ad2db10de72",
});

export const RELEASE_STATUS_DEFAULT = "Done";
export const JULY_14_ONSET = "2026-07-14T09:00:00.000Z";
export const CORRECTION_CSV_ROWS = Object.freeze([
  ["GP-BAL01-03", "100015"],
  ["GP-BAL01-20", "100034"],
]);

export const STEPS = Object.freeze([
  { step: 1, id: "open-configure", title: "Install and open Configure" },
  { step: 2, id: "preview", title: "Preview" },
  { step: 3, id: "guided-setup", title: "Run guided setup" },
  { step: 4, id: "open-look-back", title: "Open failed calibration" },
  { step: 5, id: "draft-notice", title: "Draft the notice" },
  { step: 6, id: "first-refusal", title: "See the first refusal" },
  { step: 7, id: "approve-original", title: "Approve the original evidence" },
  { step: 8, id: "import-correction", title: "Import the correction" },
  { step: 9, id: "stale-refusal-withdraw", title: "See the stale refusal and withdraw the draft" },
  { step: 10, id: "reapprove-release", title: "Re-hold, approve and release" },
]);

// ---------------------------------------------------------------------------
// Host masking

/** First label of a host or URL, masked. Never returns the rest of the host. */
export function maskHost(value) {
  const text = String(value ?? "").trim();
  if (!text) return "(no host)";
  let host = text;
  try {
    host = new URL(text.includes("://") ? text : `https://${text}`).hostname;
  } catch {
    host = text.split("/")[0].split(":")[0];
  }
  host = host.toLowerCase();
  const label = host.split(".")[0] ?? "";
  if (!label) return "(no host)";
  const visible = label.length <= 2 ? "" : label.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(4, label.length - visible.length))}`;
}

/** Removes every occurrence of the raw host from text, replacing it with the masked label. */
export function redactHost(text, host) {
  const raw = String(text ?? "");
  if (!host) return raw;
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return raw.replace(new RegExp(escaped, "gi"), maskHost(host));
}

/** Returns a copy of a JSON-like value with the raw host redacted from every string in it. */
export function redactDeep(value, host) {
  if (typeof value === "string") return redactHost(value, host);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, host));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, host)]));
  }
  return value;
}

/** Validates REHEARSAL_SITE and returns the parts the rehearsal needs. */
export function siteFromUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? ""));
  } catch {
    throw new Error("REHEARSAL_SITE must be a full http(s) URL such as https://your-test-site.example");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("REHEARSAL_SITE must use http or https.");
  }
  if (!url.hostname) throw new Error("REHEARSAL_SITE has no host.");
  return { origin: url.origin, host: url.hostname.toLowerCase(), maskedHost: maskHost(url.href) };
}

// ---------------------------------------------------------------------------
// Refusal classification

// The release gate's errorMessage (forge/src/containment.ts, RELEASE_APPROVAL_REQUIRED, returned by
// forge/src/index.ts). It is the generic unverifiable refusal, and each mapped reason is its own
// standalone sentence. Only a listed full form, as the whole line or after a short Jira prefix of up
// to 80 characters ending in ": " or ". " (for example "Error: "), counts as a validator refusal.
// The setup probe's form, the generic opening followed by " Verification reference <ref>.", is its
// own class, validator-setup-check, and never passes. The bare "Release requirements are outstanding."
// gate line (forge/ui/src/Panel.tsx), the approval comment (containment.ts), Rovo action summaries
// (forge/src/actions.ts) and the module name (forge/manifest.yml) are not refusals.
export const VALIDATOR_REFUSAL =
  "Release requirements are not verified for this lot. Check the lot panel, then use Hold, Repair hold or Approve release as shown.";
export const VALIDATOR_REFUSAL_REASONS = [
  "No current approval covers this lot. If the lot panel shows Hold or Repair hold, use it. Then a different person chooses Approve release.",
  "The recorded approval covers earlier evidence. Use Repair hold, then a different person approves, or Clear stale hold if the panel shows it.",
  "This evidence requires a human hold. In the lot panel, use Repair hold, then have a different person choose Approve release.",
  "Another source holds or flags this lot without current approval. Use the lot panel's Hold, Repair hold, Approve release or Clear stale hold.",
  "This lot still carries a Jira hold marker. Ask a Jira administrator to check and reconcile the marker before release.",
  "The held source has no current failure report. Review it in the lot panel and use Clear stale hold if it no longer flags this lot.",
];

// The gate's catch path (forge/src/index.ts:1411-1417): an internal error, timeout or permission failure
// inside the validator. It refuses the transition but is not an evidence-based refusal, so it never passes.
export const VALIDATOR_ERROR =
  "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.";

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A whole-line match may follow a short Jira prefix such as "Error: " (at most 80 characters ending in ": "
// or ". "). A longer lead-in, a quote or trailing text makes the line read as "other".
const SHORT_PREFIX = "(?:.{0,80}?[:.] )?";
export const VALIDATOR_REFUSAL_FORMS = [
  VALIDATOR_REFUSAL,
  ...VALIDATOR_REFUSAL_REASONS,
];
const VALIDATOR_REFUSAL_LINE = new RegExp(
  `^${SHORT_PREFIX}(?:${VALIDATOR_REFUSAL_FORMS.map(escapeRegExp).join("|")})$`,
);
// The setup probe's refusal (containment.ts) is the generic opening sentence plus " Verification
// reference <ref>.". It proves the setup probe ran, not the release gate, so it is its own class and never passes.
const VALIDATOR_SETUP_CHECK_LINE = new RegExp(`^${SHORT_PREFIX}Release requirements are not verified for this lot\\. Verification reference \\S+\\.$`);
const VALIDATOR_ERROR_LINE = new RegExp(`${escapeRegExp(VALIDATOR_ERROR)}$`);

const PERMISSION_PATTERNS = [
  /(?:do not|don't) have permission/i,
  /permission denied/i,
  /not permitted/i,
  /not authorized/i,
  /unauthori[sz]ed/i,
  /access denied/i,
  /forbidden/i,
  /(?<![-\w])403\b/,
  /(?:do not|don't) have access/i,
  /not allowed to (?:transition|edit|view|update|comment)/i,
  /you cannot (?:transition|edit|update)/i,
  /you can't (?:transition|edit|update)/i,
];

const TIMEOUT_PATTERNS = [
  /timed out/i,
  /timeout/i,
  /time limit exceeded/i,
  /took too long/i,
  /did not respond/i,
  /failed to respond/i,
  /network error/i,
  /net::err_/i,
  /err_timed_out/i,
  /err_connection/i,
  /gateway time-?out/i,
  /(?<![-\w])504\b/,
  /request (?:failed|aborted)/i,
];

/**
 * Classifies one visible line in this order: the gate's crash-path sentence, a permission error, a
 * timeout, the setup probe's refusal form, then the validator's exact evidence refusal. A line matching
 * an earlier class is that class, so it can never be read as a validator refusal. Returns one of
 * "validator-error", "permission", "timeout", "validator-setup-check", "validator", "other" or "none".
 */
export function classifyRefusal(message) {
  const text = String(message ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "none";
  if (VALIDATOR_ERROR_LINE.test(text)) return "validator-error";
  if (PERMISSION_PATTERNS.some((pattern) => pattern.test(text))) return "permission";
  if (TIMEOUT_PATTERNS.some((pattern) => pattern.test(text))) return "timeout";
  if (VALIDATOR_SETUP_CHECK_LINE.test(text)) return "validator-setup-check";
  if (VALIDATOR_REFUSAL_LINE.test(text)) return "validator";
  return "other";
}

// A validator refusal is only reported when nothing else is: any validator error, permission, timeout or
// setup-check line wins, so a refusal check can never pass while one of those is also on the page.
const REFUSAL_PRIORITY = ["validator-error", "permission", "timeout", "validator-setup-check", "validator"];

/** Finds the deciding refusal line in visible text and lists every refusal signal seen. */
export function extractRefusalMessage(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const signals = lines
    .map((line) => ({ classification: classifyRefusal(line), message: line }))
    .filter((signal) => REFUSAL_PRIORITY.includes(signal.classification));
  for (const kind of REFUSAL_PRIORITY) {
    const hit = signals.find((signal) => signal.classification === kind);
    if (hit) return { classification: kind, message: hit.message, signals };
  }
  return { classification: "none", message: "", signals };
}

export const sameStatus = (left, right) =>
  typeof left === "string" && typeof right === "string" && left.trim() !== "" && left.trim().toLowerCase() === right.trim().toLowerCase();

/** True only when both status reads are real, equal, and not the release status. */
export function statusUnchanged(before, after, releaseStatus) {
  return sameStatus(before, after) && !sameStatus(after, releaseStatus);
}

/**
 * Decides a release attempt from the new lines Jira showed and the status read after a reload.
 * The status decides first: a lot that reached the release status was released whatever else appeared.
 */
export function decideTransition({ newLines, statusAfter, releaseStatus, waitedSeconds }) {
  const found = extractRefusalMessage((newLines ?? []).join("\n"));
  if (sameStatus(statusAfter, releaseStatus)) {
    return { outcome: "released", classification: "none", message: null, signals: found.signals };
  }
  if (found.classification !== "none") {
    return { outcome: "refused", classification: found.classification, message: found.message, signals: found.signals };
  }
  const errorLines = (newLines ?? []).filter((line) => looksLikeErrorMessage(line));
  if (errorLines.length > 0) {
    return { outcome: "unobserved", classification: "other", message: errorLines.join(" | ").slice(0, 600), signals: [] };
  }
  return {
    outcome: "unobserved",
    classification: "none",
    message: `No refusal message or status change appeared within ${waitedSeconds} s.`,
    signals: [],
  };
}

/** A refusal check passes only for a validator refusal alone, with the Jira status proven unchanged. */
export function refusalCheckPasses(attempt, statusBefore, statusAfter, releaseStatus) {
  return (
    attempt?.outcome === "refused" &&
    attempt.classification === "validator" &&
    statusUnchanged(statusBefore, statusAfter, releaseStatus)
  );
}

/** Self-test passes only on the sample-ready branch (forge/static/admin.ts:998-1002) with 71 of 71 rows. */
export function selfTestPassed({ statusText, reference, problem }) {
  return (
    !problem &&
    Boolean(reference) &&
    reference.matched === 71 &&
    reference.total === 71 &&
    /^Investigation ready\./.test(String(statusText ?? "").trim())
  );
}

/** True when a visible line is useful evidence of an error (classified or plainly an error). */
export function looksLikeErrorMessage(line) {
  if (classifyRefusal(line) !== "other") return true;
  return /error|something went wrong|problem|failed|refused/i.test(String(line ?? ""));
}

// ---------------------------------------------------------------------------
// Parsers for visible page text

const VERDICT_KEYS = {
  "still conforms": "stillConforms",
  "now fails": "nowFails",
  indeterminate: "indeterminate",
  "not made worse": "notMadeWorse",
  "not accepted at release": "notAcceptedAtRelease",
};

/** Reads "49 still conforms 8 now fails 8 indeterminate" style text. */
export function parseVerdictCounts(text) {
  const out = {};
  const pattern = /(\d+)\s+(still conforms|now fails|indeterminate|not made worse|not accepted at release)/gi;
  let match;
  while ((match = pattern.exec(String(text ?? ""))) !== null) {
    const key = VERDICT_KEYS[match[2].toLowerCase()];
    if (key && out[key] === undefined) out[key] = Number(match[1]);
  }
  return out;
}

/** True only when all three saved-policy verdict counts parsed as numbers. */
export function hasVerdictCounts(verdicts) {
  return (
    Number.isFinite(verdicts?.stillConforms) &&
    Number.isFinite(verdicts?.nowFails) &&
    Number.isFinite(verdicts?.indeterminate)
  );
}

/** Reads the measurement total from the Look-back verdict line: "71 measurements, 65 in scope." */
export function parseMeasurementTotal(text) {
  const match = String(text ?? "").match(/(\d+)\s+measurements?\b/i);
  return match ? Number(match[1]) : null;
}

/** Reads the look-back consequence sentence. */
export function parseConsequence(text) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  const review = flat.match(/(\d+)\s+results?\s+needs?\s+review/i);
  const notShippedAt = flat.search(/Not shipped:?/i);
  const shippedSegment = notShippedAt >= 0 ? flat.slice(0, notShippedAt) : flat;
  const notShippedSegment = notShippedAt >= 0 ? flat.slice(notShippedAt).replace(/^Not shipped:?/i, "") : "";
  const shipped = [];
  const shippedMatch = shippedSegment.match(/Shipped to\s+(.+?)(?:\.\s*|\.?$)/i);
  if (shippedMatch) {
    const entry = /([^,()]+?)\s*\(lots? ([^)]+)\)/g;
    let match;
    while ((match = entry.exec(shippedMatch[1])) !== null) {
      const customer = match[1].trim().replace(/\.$/, "");
      const words = customer.split(/\s+/);
      shipped.push({
        customer,
        letter: words[words.length - 1],
        lots: match[2].split(/,\s*/).map((lot) => lot.trim()).filter(Boolean),
      });
    }
  }
  const unshipped = [];
  const lotEntry = /lot\s+([\w-]+),\s*(\d+)\s+results?/g;
  let lotMatch;
  while ((lotMatch = lotEntry.exec(notShippedSegment)) !== null) {
    unshipped.push({ lot: lotMatch[1], results: Number(lotMatch[2]) });
  }
  return {
    requireReview: review ? Number(review[1]) : null,
    shipped,
    shippedLetters: shipped.map((entry) => entry.letter),
    unshipped,
  };
}

/** Reads rows of the Lots and customers table as [lot, customer, measurements, verdict, disposition?]. */
export function parseLotsTable(rows) {
  return (rows ?? [])
    .map((cells) => ({
      lot: String(cells[0] ?? "").trim(),
      customer: String(cells[1] ?? "").trim(),
      measurements: Number(String(cells[2] ?? "").trim()),
      verdict: String(cells[3] ?? "").trim(),
      disposition: cells[4] === undefined ? null : String(cells[4]).trim(),
    }))
    .filter((row) => row.lot);
}

export function sumLotMeasurements(lots) {
  return (lots ?? []).reduce((sum, row) => sum + (Number.isFinite(row.measurements) ? row.measurements : 0), 0);
}

/** Reads "4 instruments, 9 calibrations, 71 measurements" from the Lab header. */
export function parseLabHeaderCounts(text) {
  const flat = String(text ?? "");
  const read = (pattern) => {
    const match = flat.match(pattern);
    return match ? Number(match[1]) : null;
  };
  return {
    instruments: read(/(\d+)\s+instruments?/i),
    calibrations: read(/(\d+)\s+calibrations?/i),
    measurements: read(/(\d+)\s+measurements?/i),
  };
}

/** Reads "71 of 71 reference rows match" from Self-test. */
export function parseReferenceRows(text) {
  const match = String(text ?? "").match(/(\d+)\s+of\s+(\d+)\s+reference rows match/i);
  return match ? { matched: Number(match[1]), total: Number(match[2]) } : null;
}

export function parseSetupRail(states) {
  return (states ?? []).map((state) => String(state ?? "").trim());
}

/** Reads the 64-character look-back evidence hash from an "Evidence hash: ..." line. */
export function parseEvidenceHash(text) {
  const match = String(text ?? "").match(/evidence hash:\s*([0-9a-f]{64})/i);
  return match ? match[1].toLowerCase() : null;
}

/** Reads "Preview evidence hash: ..." from the What-if preview summary. */
export function parsePreviewHash(text) {
  const match = String(text ?? "").match(/preview evidence hash:\s*([0-9a-f]{64})/i);
  return match ? match[1].toLowerCase() : null;
}

/** Reads the Jira status from the lot panel consequence line ("Jira status To Do. Hold recorded."). */
export function parseJiraStatus(text) {
  const match = String(text ?? "").match(/Jira status\s+(.+?)\.(?:\s|$)/);
  return match ? match[1].trim() : null;
}

/** Reads "Requiring review: 16 to 11." from the look-back preview label. */
export function parsePreviewLabel(text) {
  const match = String(text ?? "").match(/Requiring review:\s*(\d+)\s+to\s+(\d+)/i);
  return match ? { before: Number(match[1]), after: Number(match[2]) } : null;
}

/** Reads the verdict counts printed on the What-if preview summary line. */
export function parsePreviewCounts(text) {
  return parseVerdictCounts(text);
}

/** Reads the withdrawal facts from the rendered Impact assessment record text. */
export function parseImpactWithdrawals(text) {
  const lines = String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const start = lines.findIndex((line) => line === "Withdrawn customer drafts");
  if (start < 0) return [];
  const pairs = new Map([
    ["Original Lab revision", "originalRevision"],
    ["Original look-back hash", "originalHash"],
    ["Superseding Lab revision", "supersedingRevision"],
    ["Superseding look-back hash", "supersedingHash"],
  ]);
  const entries = [];
  let current = null;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line === "Assumptions" || line === "Stored evidence" || line === "Impact assessment record" || line.startsWith("Impact assessment record:")) break;
    const heading = line.match(/^(.+?) \u00b7 (GP-[\w-]+) \u00b7 ([\w-]+)$/);
    if (heading) {
      current = { customerLine: line, customer: heading[1], lotId: heading[2], issueKey: heading[3] };
      entries.push(current);
      continue;
    }
    const field = pairs.get(line);
    if (field && current && lines[index + 1] !== undefined) {
      current[field] = lines[index + 1];
      index++;
    }
  }
  return entries;
}

/** Splits "Fictional Customer B, Fictional Customer C" into letters ["B", "C"]. */
export function customerLetters(list) {
  if (list === null || list === undefined) return [];
  const text = Array.isArray(list) ? list.join(", ") : String(list);
  if (!text.trim() || /^none$/i.test(text.trim())) return [];
  return text
    .split(/,\s*/)
    .map((name) => name.trim().split(/\s+/).pop())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Expectation checks built from parsed observations

const sameList = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);
const isHash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
const previewMatches = (table, label, before, after) => {
  const row = table[label];
  return Boolean(row) && row.before === before && row.after === after;
};
const previewText = (summary) => (Array.isArray(summary) ? summary.join("\n") : String(summary ?? ""));

/** Drops the trailing "(changed)" or "(unchanged)" marker from a preview comparison row label. */
export function normalizePreviewLabel(label) {
  return String(label ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ \((?:changed|unchanged)\)$/, "");
}

/** Reads [label, before, after] rows from the Configure preview comparison table. */
export function parsePreviewComparison(rows) {
  const table = {};
  for (const cells of rows ?? []) {
    const [label, before, after] = cells.map((cell) => String(cell ?? "").trim());
    const key = normalizePreviewLabel(label);
    if (key) table[key] = { label, before, after, changed: /\s\(changed\)$/.test(label) };
  }
  return table;
}

/** Reads both evidence hashes shown inside the correction preview's Evidence and assumptions disclosure. */
export function parsePreviewExchangeHashes(text) {
  const raw = String(text ?? "");
  const before = raw.match(/Evidence hash before the exchange:\s*([0-9a-f]{64})/i);
  const after = raw.match(/Evidence hash after the exchange:\s*([0-9a-f]{64})/i);
  return { before: before ? before[1].toLowerCase() : null, after: after ? after[1].toLowerCase() : null };
}

/** Checks Configure's in-memory Preview the investigation result (guide Quickstart step 2). */
export function checkInvestigationPreview({ notice, heading, figures, consequenceText, evidenceHash }) {
  const counts = parseVerdictCounts(figures);
  const consequence = parseConsequence(consequenceText);
  const observed = {
    notice: String(notice ?? ""),
    heading: String(heading ?? ""),
    figures: String(figures ?? ""),
    counts,
    consequence,
    evidenceHash: evidenceHash ?? null,
  };
  const noticePass =
    observed.notice.includes("Preview only: fictional sample data computed in memory. It is not held in Jira and does not enforce release.");
  const figuresPass =
    observed.heading === "Look-back: REF-100G" &&
    observed.figures.includes("71 measurements") &&
    observed.figures.includes("65 in scope") &&
    observed.figures.includes("16 requiring review") &&
    counts.stillConforms === 49 &&
    counts.nowFails === 8 &&
    counts.indeterminate === 8;
  const consequencePass =
    consequence.requireReview === 16 &&
    sameList(consequence.shippedLetters, ["B", "C"]) &&
    consequence.unshipped.length === 1 &&
    consequence.unshipped[0].lot === "GP-26Q4" &&
    consequence.unshipped[0].results === 7;
  return {
    pass: noticePass && figuresPass && consequencePass && evidenceHash === HASHES.baseline,
    expected:
      "Preview the investigation runs in memory: 71 measurements, 65 in scope, 49 still conform, 8 now fail, 8 indeterminate, 16 needing review, the baseline evidence hash, and the fictional preview notice",
    observed,
  };
}

const CORRECTION_NOTICE_TEXT =
  "Preview only: fictional sample data computed in memory. The correction is applied in memory only; nothing is saved, held or released in Jira.";

/** Reads the canonical 03 to 20 correction comparison table, summary and both evidence hashes. */
function canonicalCorrectionFacts({ rows, summary, evidenceText }) {
  const table = parsePreviewComparison(rows);
  const hashes = parsePreviewExchangeHashes(evidenceText);
  const text = previewText(summary);
  const totals =
    previewMatches(table, "Still conforms", "49", "49") &&
    previewMatches(table, "Now fails", "8", "8") &&
    previewMatches(table, "Indeterminate", "8", "8") &&
    previewMatches(table, "In scope", "65", "65") &&
    previewMatches(table, "Requiring review", "16", "16");
  const customers = previewMatches(
    table,
    "Shipped customers needing review",
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer C",
  );
  const lots =
    previewMatches(table, "GP-26Q2 now fails", "1", "0") &&
    previewMatches(table, "GP-26Q2 requiring review (shipped)", "1", "0") &&
    previewMatches(table, "GP-26Q4 now fails", "2", "3") &&
    previewMatches(table, "GP-26Q4 requiring review (unshipped)", "7", "8");
  const summaryPass =
    text.includes("Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review.") &&
    text.includes("Fictional Customer B leaves review. Fictional Customer C stays in review.") &&
    text.includes("GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0.") &&
    text.includes("GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8.");
  const hashPass = hashes.before === HASHES.baseline && hashes.after === HASHES.correctedExport;
  return { table, hashes, text, totals, customers, lots, summaryPass, hashPass };
}

/** Checks Configure's in-memory Preview the correction result against the canonical 03 to 20 exchange. */
export function checkCorrectionPreviewPanel({ notice, rows, summary, evidenceText }) {
  const facts = canonicalCorrectionFacts({ rows, summary, evidenceText });
  const noticePass = String(notice ?? "").includes(CORRECTION_NOTICE_TEXT);
  return {
    pass: noticePass && facts.totals && facts.customers && facts.lots && facts.summaryPass && facts.hashPass,
    expected:
      "Preview the correction shows 49/8/8 unchanged, 16 needing review, shipped customers B and C to C, GP-26Q2 1 to 0, GP-26Q4 7 to 8, baseline then corrected-export hash, and the in-memory correction notice",
    observed: {
      noticePass,
      totals: facts.totals,
      customers: facts.customers,
      lots: facts.lots,
      summaryPass: facts.summaryPass,
      hashPass: facts.hashPass,
      hashes: facts.hashes,
      summary: facts.text,
    },
  };
}

function customTableChecks(table, text) {
  const totals =
    previewMatches(table, "Still conforms", "49", "49") &&
    previewMatches(table, "Now fails", "8", "8") &&
    previewMatches(table, "Indeterminate", "8", "8") &&
    previewMatches(table, "In scope", "65", "65") &&
    previewMatches(table, "Requiring review", "16", "16");
  return { totals, text };
}

/**
 * Checks the flag-gated custom correction preview: the control 03 to 18 keeps every customer and
 * count, 03 to 17 removes Customer B from review, and Use default example restores 03 to 20.
 */
export function checkCustomCorrectionPreview({ control, changed, restored }) {
  const controlTable = parsePreviewComparison(control?.rows);
  const controlText = previewText(control?.summary);
  const controlBase = customTableChecks(controlTable, controlText);
  const controlCustomers = previewMatches(
    controlTable,
    "Shipped customers needing review",
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer B, Fictional Customer C",
  );
  const controlLots =
    previewMatches(controlTable, "GP-26Q2 now fails", "1", "1") &&
    previewMatches(controlTable, "GP-26Q2 requiring review (shipped)", "1", "1") &&
    previewMatches(controlTable, "GP-26Q4 now fails", "2", "2") &&
    previewMatches(controlTable, "GP-26Q4 requiring review (unshipped)", "7", "7");
  const controlSummary =
    controlText.includes("Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review.") &&
    controlText.includes("No customer enters or leaves review. Fictional Customer B and Fictional Customer C stay in review.") &&
    controlText.includes("Lot failure and review counts are unchanged.");
  const controlHashes = parsePreviewExchangeHashes(control?.evidenceText);
  const controlHashPass =
    controlHashes.before === HASHES.baseline && isHash(controlHashes.after) && controlHashes.after !== controlHashes.before;

  const changedTable = parsePreviewComparison(changed?.rows);
  const changedText = previewText(changed?.summary);
  const changedBase = customTableChecks(changedTable, changedText);
  const changedCustomers = previewMatches(
    changedTable,
    "Shipped customers needing review",
    "Fictional Customer B, Fictional Customer C",
    "Fictional Customer C",
  );
  const changedLots =
    previewMatches(changedTable, "GP-26Q2 now fails", "1", "0") &&
    previewMatches(changedTable, "GP-26Q2 requiring review (shipped)", "1", "0") &&
    previewMatches(changedTable, "GP-26Q4 now fails", "2", "3") &&
    previewMatches(changedTable, "GP-26Q4 requiring review (unshipped)", "7", "8");
  const changedSummary =
    changedText.includes("Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review.") &&
    changedText.includes("Fictional Customer B leaves review. Fictional Customer C stays in review.") &&
    changedText.includes("GP-26Q2 loses a failure: now fails 1 → 0, requiring review 1 → 0.") &&
    changedText.includes("GP-26Q4 gains a failure: now fails 2 → 3, requiring review 7 → 8.");
  const changedHashes = parsePreviewExchangeHashes(changed?.evidenceText);
  const changedHashPass =
    changedHashes.before === HASHES.baseline && isHash(changedHashes.after) && changedHashes.after !== changedHashes.before;

  const restoredFacts = canonicalCorrectionFacts({
    rows: restored?.rows,
    summary: restored?.summary,
    evidenceText: restored?.evidenceText,
  });
  const restoredOk =
    String(restored?.caption ?? "").includes("GP-BAL01-03 ↔ GP-BAL01-20") &&
    String(restored?.feedback ?? "").includes("Default example restored.") &&
    restoredFacts.totals &&
    restoredFacts.customers &&
    restoredFacts.lots &&
    restoredFacts.summaryPass &&
    restoredFacts.hashPass;

  const controlPass =
    String(control?.caption ?? "").includes("GP-BAL01-03 ↔ GP-BAL01-18") &&
    controlBase.totals && controlCustomers && controlLots && controlSummary && controlHashPass;
  const changedPass =
    String(changed?.caption ?? "").includes("GP-BAL01-03 ↔ GP-BAL01-17") &&
    changedBase.totals && changedCustomers && changedLots && changedSummary && changedHashPass;
  return {
    pass: controlPass && changedPass && restoredOk,
    expected:
      "Choose two readings recalculates 03 to 18 (all counts and both customers unchanged), then 03 to 17 (Customer B leaves review, GP-26Q2 1 to 0, GP-26Q4 7 to 8), and Use default example restores 03 to 20",
    observed: {
      controlPass,
      changedPass,
      restoredOk,
      control: { customers: controlCustomers, lots: controlLots, summary: controlSummary, hashes: controlHashes },
      changed: { customers: changedCustomers, lots: changedLots, summary: changedSummary, hashes: changedHashes },
      restored: {
        caption: restored?.caption ?? "",
        feedback: restored?.feedback ?? "",
        totals: restoredFacts.totals,
        customers: restoredFacts.customers,
        lots: restoredFacts.lots,
        summaryPass: restoredFacts.summaryPass,
        hashPass: restoredFacts.hashPass,
        hashes: restoredFacts.hashes,
      },
    },
  };
}

/** Checks the initial (saved baseline) look-back panel. */
export function checkBaselinePanel({ verdicts, consequence, lots, evidenceHash, measurements }) {
  const inScope = sumLotMeasurements(lots);
  const totalsPass =
    measurements === 71 &&
    verdicts.stillConforms === 49 &&
    verdicts.nowFails === 8 &&
    verdicts.indeterminate === 8 &&
    consequence.requireReview === 16 &&
    inScope === 65;
  const lotQ2 = lots.find((row) => row.lot === "GP-26Q2");
  const customersPass =
    sameList(consequence.shippedLetters, ["B", "C"]) &&
    consequence.unshipped.length === 1 &&
    consequence.unshipped[0].lot === "GP-26Q4" &&
    consequence.unshipped[0].results === 7 &&
    Boolean(lotQ2) &&
    lotQ2.measurements > 0;
  return [
    {
      id: "baseline_totals",
      pass: totalsPass,
      expected: "71 measurements, 65 in scope, 49 still conform, 8 now fail, 8 indeterminate, 16 needing review (all read from the Look-back verdict line in step 4)",
      observed: { measurements, verdicts, requireReview: consequence.requireReview, inScope },
    },
    {
      id: "baseline_customers",
      pass: customersPass,
      expected: "Shipped customers B and C; GP-26Q4 unshipped with 7 needing review; GP-26Q2 stays in the investigation",
      observed: { shipped: consequence.shipped, unshipped: consequence.unshipped, lotQ2: lotQ2 ?? null },
    },
    {
      id: "baseline_hash",
      pass: evidenceHash === HASHES.baseline,
      expected: HASHES.baseline,
      observed: evidenceHash,
    },
  ];
}

/** Checks the saved look-back after the two-reading correction. */
export function checkCorrectedPanel({ verdicts, consequence, lots, evidenceHash }) {
  const inScope = sumLotMeasurements(lots);
  const totalsPass =
    verdicts.stillConforms === 49 &&
    verdicts.nowFails === 8 &&
    verdicts.indeterminate === 8 &&
    consequence.requireReview === 16 &&
    inScope === 65;
  const lotQ2 = lots.find((row) => row.lot === "GP-26Q2");
  const lotQ3 = lots.find((row) => row.lot === "GP-26Q3");
  const customersPass =
    sameList(consequence.shippedLetters, ["C"]) &&
    consequence.unshipped.length === 1 &&
    consequence.unshipped[0].lot === "GP-26Q4" &&
    consequence.unshipped[0].results === 8 &&
    Boolean(lotQ2) &&
    lotQ2.measurements > 0 &&
    Boolean(lotQ3) &&
    lotQ3.measurements > 0;
  return [
    {
      id: "correction_saved_totals",
      pass: totalsPass,
      expected: "Totals stay 49 still conform, 8 now fail, 8 indeterminate; 65 in scope; 16 needing review",
      observed: { verdicts, requireReview: consequence.requireReview, inScope },
    },
    {
      id: "correction_saved_customers",
      pass: customersPass,
      expected: "Shipped review list is Customer C only (B left review); GP-26Q2 stays in the investigation; GP-26Q4 has 8 needing review",
      observed: { shipped: consequence.shipped, unshipped: consequence.unshipped, lots: lots.map(({ lot, measurements }) => ({ lot, measurements })) },
    },
    {
      id: "correction_saved_hash",
      pass: evidenceHash === HASHES.correctedExport,
      expected: HASHES.correctedExport,
      observed: evidenceHash,
    },
  ];
}

/** Checks the saved-versus-proposed preview table for the corrected export. */
export function checkCorrectionPreview(table) {
  const row = (label) => table[label] ?? null;
  const value = (label, side) => (row(label) ? row(label)[side] : null);
  const numeric = (label, saved, proposed) => value(label, "saved") === String(saved) && value(label, "proposed") === String(proposed);
  const totals = {
    stillConforms: numeric("Still conforms", 49, 49),
    nowFails: numeric("Now fails", 8, 8),
    indeterminate: numeric("Indeterminate", 8, 8),
    needingReview: numeric("Measurements needing review", 16, 16),
  };
  const savedCustomers = customerLetters(value("Shipped customers needing review", "saved"));
  const proposedCustomers = customerLetters(value("Shipped customers needing review", "proposed"));
  const customers =
    sameList(savedCustomers, ["B", "C"]) &&
    sameList(proposedCustomers, ["C"]) &&
    savedCustomers.includes("B") &&
    !proposedCustomers.includes("B") &&
    proposedCustomers.includes("C");
  const q2 = numeric("GP-26Q2 flagged (shipped)", 1, 0);
  const q4 = numeric("GP-26Q4 flagged (unshipped)", 7, 8);
  const pass = Object.values(totals).every(Boolean) && customers && q2 && q4;
  return {
    pass,
    expected: "Preview keeps 49/8/8 with 16 needing review; shipped customers B, C become C; GP-26Q2 flagged 1 to 0; GP-26Q4 flagged 7 to 8",
    observed: {
      totals,
      shippedCustomers: { saved: savedCustomers, proposed: proposedCustomers },
      gp26q2Flagged: { saved: value("GP-26Q2 flagged (shipped)", "saved"), proposed: value("GP-26Q2 flagged (shipped)", "proposed") },
      gp26q4Flagged: { saved: value("GP-26Q4 flagged (unshipped)", "saved"), proposed: value("GP-26Q4 flagged (unshipped)", "proposed") },
    },
  };
}

/** True only when the 14 July asset-tag marker preview shows review 16 to 11 with 54 conforming, 4 failing and 7 indeterminate. */
export function july14PreviewPass({ isAssetTag, label, counts }) {
  return (
    isAssetTag === true &&
    label?.before === 16 &&
    label?.after === 11 &&
    counts?.stillConforms === 54 &&
    counts?.nowFails === 4 &&
    counts?.indeterminate === 7
  );
}

// ---------------------------------------------------------------------------
// Timing marks

/** Computes link to verdict and link to first refusal from wall-clock timestamps. */
export function timingMarks(timing) {
  const start = Number.isFinite(timing?.linkOpenedAt) ? timing.linkOpenedAt : null;
  const firstVerdictAt = Number.isFinite(timing?.firstVerdictAt) ? timing.firstVerdictAt : null;
  const firstRefusalAt = Number.isFinite(timing?.firstRefusalAt) ? timing.firstRefusalAt : null;
  const elapsed = (mark) => (start !== null && mark !== null && mark >= start ? mark - start : null);
  return {
    linkOpenedAt: start,
    firstVerdictAt,
    firstRefusalAt,
    linkToVerdictMs: elapsed(firstVerdictAt),
    linkToFirstRefusalMs: elapsed(firstRefusalAt),
  };
}

/** Formats a timing mark for logs and notes: "12.3 s" or "n/a". */
export function formatMilliseconds(ms) {
  return typeof ms === "number" && Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : "n/a";
}

// ---------------------------------------------------------------------------
// Expectations, summary building and rendering

export const EXPECTATIONS = Object.freeze([
  {
    id: "configure_open",
    step: 1,
    description: "Install and open Configure: the page headed Lab settings loads with no problem and fields enabled",
    checks: ["configure_open"],
  },
  {
    id: "guide_previews",
    step: 2,
    description: "Preview the investigation shows 71 measurements, 65 in scope, 49/8/8 and 16 needing review in memory; Preview the correction shows totals unchanged, B leaves review, C stays, GP-26Q2 1 to 0 and GP-26Q4 7 to 8",
    checks: ["preview_investigation", "preview_correction"],
  },
  {
    id: "custom_correction_preview",
    step: 2,
    description: "Choose two readings recalculates 03 to 18 and 03 to 17 in memory; Use default example restores 03 to 20",
    checks: ["custom_correction_preview"],
    requiresFlag: "customPreview",
  },
  {
    id: "setup_ready",
    step: 3,
    description: "Run guided setup: four steps Done, Self-test 71 of 71 reference rows, Workflow protection verified",
    checks: ["setup_rail", "self_test", "workflow_protection"],
  },
  {
    id: "baseline_look_back",
    step: 4,
    description: "Open failed calibration and Look-back: 71 measurements, 65 in scope, 49/8/8, 16 needing review, shipped B and C, 7 unshipped on GP-26Q4, baseline evidence hash",
    checks: ["baseline_totals", "baseline_customers", "baseline_hash"],
  },
  {
    id: "draft_notice",
    step: 5,
    description: "Customer B's draft notice names GP-26Q2, says the customer name is held in protected Forge SQL, does not name Customer B, and is left unsent",
    checks: ["draft_notice"],
  },
  {
    id: "initial_release_refused",
    step: 6,
    description: "First release attempt: validator refusal alone and Jira status unchanged",
    checks: ["initial_release_refused", "first_refusal_status_unchanged"],
  },
  {
    id: "original_approval",
    step: 7,
    description: "Original evidence approved by a second person and left unreleased; Jira status unchanged",
    checks: ["original_approval"],
  },
  {
    id: "two_reading_correction",
    step: 8,
    description: "Swap GP-BAL01-03 and GP-BAL01-20 keeps 49/8/8 and 16 needing review; Customer B leaves review, C stays; GP-26Q2 1 to 0, GP-26Q4 7 to 8",
    checks: ["baseline_measurements", "correction_csv_loaded", "correction_preview", "correction_saved_totals", "correction_saved_customers", "correction_saved_hash"],
  },
  {
    id: "stale_release_refused",
    step: 9,
    description: "Stale release attempt: validator refusal alone and Jira status unchanged",
    checks: ["stale_release_refused", "stale_refusal_status_unchanged"],
  },
  {
    id: "draft_withdrawn",
    step: 9,
    description: "Customer B's draft withdrawn; work item keeps its text; Impact record shows both revisions and look-back hashes",
    checks: ["draft_withdrawn", "impact_record"],
  },
  {
    id: "post_withdrawal_refused",
    step: 9,
    description: "After withdrawal the release is refused again by the validator alone and Jira status stays unchanged",
    checks: ["post_withdrawal_release_refused", "post_withdrawal_status_unchanged"],
  },
  {
    id: "renewed_approval",
    step: 10,
    description: "Repair hold and second-person approval recorded for the corrected evidence; Jira status unchanged and unreleased",
    checks: ["renewed_approval", "renewed_approval_status_unchanged"],
  },
  {
    id: "release_succeeds",
    step: 10,
    description: "Jira release transition succeeds and the lot status becomes the release status",
    checks: ["release_succeeds"],
  },
  {
    id: "preview_july_14",
    step: 10,
    description: "Optional judge test: 14 July preview shows 54/4/7 with review 16 to 11; Clear preview restores 16; withdrawn draft and Done remain recorded",
    checks: ["preview_july_14", "clear_preview"],
    requiresFlag: "july14Preview",
  },
]);

export function stepStatus(step) {
  if (!step || step.error) return "FAIL";
  const required = (step.checks ?? []).filter((check) => check.required !== false);
  if (required.length === 0) return "FAIL";
  return required.every((check) => check.pass === true) ? "PASS" : "FAIL";
}

/** Returns only the expectations enabled for this run (the custom preview and July 14 exercise sit behind flags). */
export function activeExpectations({ customPreview = false, july14Preview = false } = {}) {
  return EXPECTATIONS.filter(
    (expectation) =>
      !expectation.requiresFlag ||
      (expectation.requiresFlag === "customPreview" && customPreview) ||
      (expectation.requiresFlag === "july14Preview" && july14Preview),
  );
}

/** Compares recorded step checks against the expected outcomes. */
export function compareExpectations(steps, options = {}) {
  const byId = new Map();
  for (const step of steps ?? []) {
    for (const check of step.checks ?? []) {
      if (check && check.id) byId.set(check.id, { ...check, step: step.step });
    }
  }
  return activeExpectations(options).map((expectation) => {
    const parts = expectation.checks.map((id) => {
      const check = byId.get(id) ?? null;
      return { id, pass: check ? check.pass === true : false, observed: check ? (check.observed ?? null) : "not recorded" };
    });
    return {
      id: expectation.id,
      step: expectation.step,
      description: expectation.description,
      pass: parts.every((part) => part.pass === true),
      parts,
    };
  });
}

/** Builds the serialisable summary written to summary.json. Never given a raw host. */
export function buildSummary({
  candidateCommit,
  startedAt,
  finishedAt,
  siteMasked,
  releaseStatus,
  steps,
  fatalError = null,
  playwright = null,
  timing = null,
  customPreview = false,
  july14Preview = false,
}) {
  const given = new Map((steps ?? []).map((step) => [Number(step.step), step]));
  const padded = STEPS.map((meta) => {
    const recorded = given.get(meta.step);
    const base = recorded ? { ...meta, ...recorded } : {
      ...meta,
      elapsedMs: null,
      screenshot: null,
      screenshots: [],
      counts: null,
      jiraStatus: null,
      evidenceHash: null,
      revision: null,
      refusal: null,
      checks: [],
      notes: [],
      refusals: [],
      error: "Step not run.",
    };
    return { ...base, checks: base.checks ?? [], refusals: base.refusals ?? [], status: stepStatus(base) };
  });
  const expectations = compareExpectations(padded, { customPreview, july14Preview });
  const refusals = padded.flatMap((step) => (step.refusals ?? []).map((refusal) => ({ step: step.step, ...refusal })));
  const passed =
    !fatalError &&
    padded.every((step) => step.status === "PASS") &&
    expectations.every((expectation) => expectation.pass === true);
  return {
    schema: "asfound-judge-rehearsal/1",
    candidateCommit: candidateCommit ?? null,
    startedAt: startedAt ?? null,
    finishedAt: finishedAt ?? null,
    elapsedMs: startedAt && finishedAt ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)) : null,
    siteMasked: siteMasked ?? null,
    releaseStatus: releaseStatus ?? null,
    playwright: playwright ?? null,
    timing: timing ? timingMarks(timing) : null,
    customPreview: Boolean(customPreview),
    july14Preview: Boolean(july14Preview),
    outcome: passed ? "PASS" : "FAIL",
    steps: padded,
    expectations,
    refusals,
    fatalError: fatalError ?? null,
  };
}

const cell = (value) => {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
};

const seconds = (ms) => (ms === null || ms === undefined ? "n/a" : `${(ms / 1000).toFixed(1)} s`);

export function formatCounts(counts) {
  if (!counts) return "";
  const parts = [];
  if (counts.verdicts) {
    const { stillConforms, nowFails, indeterminate } = counts.verdicts;
    if (stillConforms !== undefined || nowFails !== undefined || indeterminate !== undefined) {
      parts.push(`${stillConforms ?? "?"}/${nowFails ?? "?"}/${indeterminate ?? "?"}`);
    }
  }
  if (counts.inScope !== undefined && counts.inScope !== null) parts.push(`in scope ${counts.inScope}`);
  if (counts.requireReview !== undefined && counts.requireReview !== null) parts.push(`review ${counts.requireReview}`);
  if (counts.shippedCustomers) parts.push(`shipped ${counts.shippedCustomers.join(", ") || "none"}`);
  if (counts.unshipped) parts.push(`unshipped ${counts.unshipped.map((entry) => `${entry.lot}:${entry.results}`).join(", ")}`);
  if (counts.referenceRows) parts.push(`reference ${counts.referenceRows.matched}/${counts.referenceRows.total}`);
  if (counts.preview) parts.push(`preview review ${counts.preview.before} to ${counts.preview.after}`);
  if (parts.length === 0) return cell(counts);
  return parts.join("; ");
}

/** Renders summary.md from the object buildSummary returned. */
export function renderSummaryMarkdown(summary) {
  const lines = [];
  lines.push("# Containment judge rehearsal summary");
  lines.push("");
  lines.push(`Outcome: **${summary.outcome}**`);
  lines.push("");
  lines.push(`- Candidate commit: \`${summary.candidateCommit ?? "unknown"}\``);
  lines.push(`- Site host (masked): \`${summary.siteMasked ?? "unknown"}\``);
  lines.push(`- Release status: ${summary.releaseStatus ?? "unknown"}`);
  lines.push(`- Started: ${summary.startedAt ?? "unknown"}`);
  lines.push(`- Finished: ${summary.finishedAt ?? "unknown"}`);
  lines.push(`- Elapsed: ${seconds(summary.elapsedMs)}`);
  if (summary.timing) {
    lines.push(`- Link to verdict: ${formatMilliseconds(summary.timing.linkToVerdictMs)}`);
    lines.push(`- Link to first refusal: ${formatMilliseconds(summary.timing.linkToFirstRefusalMs)}`);
  }
  if (summary.customPreview) lines.push("- Custom correction preview: enabled");
  if (summary.july14Preview) lines.push("- Optional July 14 preview: enabled");
  if (summary.playwright) lines.push(`- Browser library: ${summary.playwright}`);
  if (summary.fatalError) {
    lines.push("");
    lines.push(`Fatal error: ${cell(summary.fatalError)}`);
  }
  lines.push("");
  lines.push("## Steps");
  lines.push("");
  lines.push("| Step | Title | Result | Elapsed | Jira status | Evidence hash | Counts | Screenshot |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const step of summary.steps) {
    lines.push(
      `| ${step.step} | ${cell(step.title)} | **${step.status}** | ${seconds(step.elapsedMs)} | ${cell(step.jiraStatus)} | ${cell(step.evidenceHash)} | ${cell(formatCounts(step.counts))} | ${cell(step.screenshot ?? "")} |`,
    );
  }
  lines.push("");
  lines.push("## Expected outcomes");
  lines.push("");
  lines.push("| Expected outcome | Step | Result | Observed |");
  lines.push("| --- | --- | --- | --- |");
  for (const expectation of summary.expectations) {
    const observed = expectation.parts.map((part) => `${part.id}: ${part.pass ? "PASS" : "FAIL"} ${typeof part.observed === "string" ? part.observed : JSON.stringify(part.observed)}`).join("; ");
    lines.push(`| ${cell(expectation.description)} | ${expectation.step} | **${expectation.pass ? "PASS" : "FAIL"}** | ${cell(observed)} |`);
  }
  lines.push("");
  lines.push("## Refusals observed");
  lines.push("");
  if (summary.refusals.length === 0) {
    lines.push("None recorded.");
  } else {
    for (const refusal of summary.refusals) {
      lines.push(`- Step ${refusal.step}: **${refusal.classification}** - ${cell(refusal.message)} (outcome: ${refusal.outcome}, status after: ${refusal.statusAfter ?? "unknown"})`);
    }
  }
  lines.push("");
  lines.push("## Step details");
  for (const step of summary.steps) {
    lines.push("");
    lines.push(`### Step ${step.step}: ${step.title} - ${step.status} (${seconds(step.elapsedMs)})`);
    if (step.error) lines.push(`- Error: ${cell(step.error)}`);
    if (step.screenshot) lines.push(`- Screenshot: ${step.screenshot}${(step.screenshots ?? []).length > 1 ? ` (also ${step.screenshots.slice(1).join(", ")})` : ""}`);
    if (step.jiraStatus !== null && step.jiraStatus !== undefined) {
      lines.push(`- Jira release status: ${step.jiraStatus}${step.jiraStatusObserved === false ? " (last observed earlier)" : ""}`);
    }
    if (step.evidenceHash) lines.push(`- Evidence hash: \`${step.evidenceHash}\``);
    if (step.revision) lines.push(`- Revision: ${typeof step.revision === "string" ? step.revision : "`" + JSON.stringify(step.revision) + "`"}`);
    if (step.counts) lines.push(`- Counts: \`${cell(step.counts)}\``);
    if (step.refusal) lines.push(`- Refusal: ${step.refusal.classification} - ${cell(step.refusal.message)}`);
    for (const check of step.checks ?? []) {
      lines.push(`- [${check.pass ? "PASS" : "FAIL"}] ${check.id}${check.required === false ? " (optional)" : ""}: expected ${cell(check.expected)}; observed ${cell(check.observed)}`);
    }
    for (const note of step.notes ?? []) lines.push(`- Note: ${cell(note)}`);
  }
  lines.push("");
  return lines.join("\n");
}

#!/usr/bin/env node
// Offline verifier for Containment impact assessment records (HTML downloads).
// Reads the file as text only: nothing in it is executed, rendered or fetched.
// Uses Node built-ins only, so a judge needs nothing but Node.js.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SUPPORTED_FORMAT = "asfound-impact-record/2";
const OPEN = '<pre class="canonical">';
const END = "</pre></body></html>";
const STATED =
  /<dt>Record evidence hash \(SHA-256\)<\/dt><dd class="hash">([^<]*)<\/dd>/g;
const HEX64 = /^[0-9a-f]{64}$/;
const ENTITY = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };

/**
 * JSON with keys sorted by UTF-16 code units and undefined members dropped,
 * written independently to match `canonical` in the app byte for byte.
 */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const sha256 = (text) =>
  createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

/**
 * The canonical JSON text embedded at the end of the record, or a reason it
 * cannot be read unambiguously. The export writes it once, as the last element
 * before `</body></html>`, escaping only `&`, `<` and `>`.
 */
export function extractPayload(html) {
  if (!/^<!doctype html>/i.test(html))
    return { problem: "The file does not start with <!doctype html>, so it is not an impact record download." };
  if (/<script\b/i.test(html))
    return { problem: "The file contains a script element. Impact record downloads never do." };
  const blocks = canonicalTags(html);
  const exact = html.split(OPEN).length - 1;
  if (blocks.length === 0)
    return { problem: "No canonical JSON block (<pre class=\"canonical\">) was found." };
  if (blocks.length > 1 || exact > 1)
    return { problem: `Found ${blocks.length} canonical JSON blocks; a record has exactly one, so the file is ambiguous.` };
  if (exact !== 1)
    return { problem: `The canonical JSON block is written as ${blocks[0]}, not as the export writes it (${OPEN}).` };
  const start = html.indexOf(OPEN) + OPEN.length;
  const close = html.indexOf("</pre>", start);
  if (close < 0)
    return { problem: "The canonical JSON block is not closed; the file looks truncated." };
  if (html.slice(close).trimEnd() !== END)
    return { problem: "Content follows the canonical JSON block. In a record it is the last element of the document." };
  const raw = html.slice(start, close);
  if (/[<>]/.test(raw) || /&(?!(?:amp|lt|gt);)/.test(raw))
    return { problem: "The canonical JSON block contains markup or an escape the export never writes." };
  return { text: raw.replace(/&(?:amp|lt|gt);/g, (entity) => ENTITY[entity]), offset: start - OPEN.length };
}

/**
 * Every `<pre ...>` tag that mentions `canonical`, in one linear pass: a tag
 * runs from `<pre` (not followed by a word character) to the next `>`.
 */
function canonicalTags(html) {
  const opener = /<pre(?!\w)/gi;
  const tags = [];
  let end = -1;
  for (let match = opener.exec(html); match; match = opener.exec(html)) {
    if (end < match.index) end = html.indexOf(">", match.index);
    if (end < 0) break;
    const tag = html.slice(match.index, end + 1);
    if (/\bcanonical\b/i.test(tag)) tags.push(tag);
    opener.lastIndex = end + 1;
  }
  return tags;
}

const isString = (value) => typeof value === "string";
const isBool = (value) => typeof value === "boolean";
const isObject = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isStringList = (value) => Array.isArray(value) && value.every(isString);

const FIELDS = ["format", "report", "unit", "holds", "evidence", "protection", "withdrawals"];

/** Top-level fields this verifier does not know. */
export const unknownFields = (record) =>
  Object.keys(record).filter((key) => !FIELDS.includes(key));

/** Problems with the record's shape for the supported format; empty when none. */
export function shapeProblems(record) {
  const problems = [];
  const need = (ok, field) => {
    if (!ok) problems.push(field);
  };
  need(isString(record.unit), "unit");
  const report = record.report;
  need(isObject(report), "report");
  if (isObject(report)) {
    need(isString(report.hash), "report.hash");
    need(isString(report.policy), "report.policy");
    need(isStringList(report.assumptions), "report.assumptions");
    need(isObject(report.failure) && isString(report.failure.instrumentId) && isString(report.failure.at), "report.failure");
    need(isObject(report.counts) && Object.values(report.counts).every(Number.isInteger), "report.counts");
    need(
      Array.isArray(report.results) &&
        report.results.every((r) =>
          isObject(r) && isString(r.measurementId) && isString(r.lot) && isString(r.overall) && isBool(r.shipped) && isBool(r.madeWorse) &&
          (r.customer === undefined || isString(r.customer))),
      "report.results",
    );
    need(
      Array.isArray(report.lots) &&
        report.lots.every((lot) => isObject(lot) && isString(lot.lot) && isString(lot.verdict) && Number.isInteger(lot.measurements)),
      "report.lots",
    );
    need(
      Array.isArray(report.customers) &&
        report.customers.every((group) => isObject(group) && isString(group.customer) && isStringList(group.lots)),
      "report.customers",
    );
    need(isStringList(report.held), "report.held");
  }
  need(
    Array.isArray(record.holds) &&
      record.holds.every((hold) =>
        isObject(hold) && isString(hold.lotId) && isBool(hold.held) && isBool(hold.approved) &&
        (hold.fictionalHolder === undefined || hold.fictionalHolder === true) &&
        (hold.gate === undefined || hold.gate === "stale" || hold.gate === "repair")),
    "holds",
  );
  need(
    Array.isArray(record.evidence) &&
      record.evidence.every((entry) =>
        isObject(entry) && isString(entry.hash) && (entry.computed === undefined || isString(entry.computed)) &&
        Array.isArray(entry.inputs) && entry.inputs.every((input) => isObject(input) && isString(input.headline) && isString(input.evidence)) &&
        isStringList(entry.confirmers)),
    "evidence",
  );
  need(record.protection === undefined || isObject(record.protection), "protection");
  const identity = (value) =>
    isObject(value) && isString(value.calibrationIssueId) && isString(value.hash) && isString(value.revision);
  need(
    record.withdrawals === undefined ||
      (Array.isArray(record.withdrawals) &&
        record.withdrawals.every((entry) =>
          isObject(entry) && identity(entry.original) && identity(entry.superseding) &&
          ["lotId", "issueId", "issueKey", "customer"].every((key) => entry[key] === undefined || isString(entry[key])))),
    "withdrawals",
  );
  return problems;
}

/**
 * Every check on one record file. `lines` are ready to print; `record` is the
 * parsed canonical JSON when it could be read.
 */
export function verifyRecord(html, fileName) {
  const lines = [];
  let passed = true;
  const pass = (text) => lines.push(`PASS  ${text}`);
  const fail = (text) => {
    passed = false;
    lines.push(`FAIL  ${text}`);
  };
  const info = (text) => lines.push(`INFO  ${text}`);
  const done = (record) => ({ passed, lines, record });

  if (html.startsWith("\uFEFF")) {
    html = html.slice(1);
    info("The file starts with a byte order mark, which was ignored. The hash covers only the canonical JSON, which it does not touch.");
  }
  const payload = extractPayload(html);
  if (payload.problem) {
    fail(payload.problem);
    return done();
  }
  pass("Found exactly one canonical JSON block, at the end of the document.");
  let record;
  try {
    record = JSON.parse(payload.text);
  } catch (problem) {
    fail(`The canonical JSON does not parse: ${problem.message}`);
    return done();
  }
  if (!isObject(record)) {
    fail("The canonical JSON is not an object.");
    return done();
  }
  pass("The canonical JSON parses.");
  let rewritten;
  try {
    rewritten = canonical(record);
  } catch (problem) {
    fail(`The canonical JSON could not be checked (${problem.message}). App records are never nested this deeply.`);
    return done();
  }
  if (rewritten === payload.text)
    pass("The JSON is in the app's canonical form (sorted keys, no added whitespace, no repeated keys).");
  else
    fail("The JSON is not in the app's canonical form: re-writing it with sorted keys and no added whitespace gives different text.");

  const stated = [...html.slice(0, payload.offset).matchAll(STATED)].map((match) => match[1]);
  const recomputed = sha256(payload.text);
  if (stated.length !== 1)
    fail(`Found ${stated.length} stated record evidence hashes; a record states exactly one.`);
  else if (!HEX64.test(stated[0]))
    fail("The stated record evidence hash is not 64 lowercase hexadecimal characters.");
  else if (stated[0] !== recomputed)
    fail(`The SHA-256 of the canonical JSON is ${recomputed}, but the file states ${stated[0]}. The content does not match its hash.`);
  else pass(`The SHA-256 of the canonical JSON matches the stated record evidence hash ${recomputed}.`);

  const named = /-([0-9a-f]{64})\.html$/.exec(fileName ?? "");
  if (!named) info("The file name carries no record hash (it may have been renamed), so it was not compared.");
  else if (named[1] !== recomputed)
    fail(`The file name carries hash ${named[1]}, which is not the SHA-256 of the canonical JSON.`);
  else pass("The hash in the file name matches.");

  if (record.format === SUPPORTED_FORMAT) pass(`Record format ${SUPPORTED_FORMAT} is supported.`);
  else {
    fail(`Record format ${JSON.stringify(record.format)} is not supported; this verifier reads ${SUPPORTED_FORMAT}.`);
    return done(record);
  }
  const unknown = unknownFields(record);
  if (unknown.length)
    fail(`The record has fields this verifier does not know (${unknown.join(", ")}). The record format may be newer than this verifier: use an updated verifier to check it.`);
  const problems = shapeProblems(record);
  if (problems.length) fail(`Required fields are missing or malformed: ${problems.join(", ")}.`);
  else pass("All required fields are present and well formed.");
  if (passed)
    info(`This record lists ${record.evidence.length} stored evidence run${record.evidence.length === 1 ? "" : "s"}. A copy shared as a Jira attachment always lists none.`);
  return done(record);
}

/** Results needing review: the same rule as the app's correction view. */
const needsReview = (result) =>
  result.overall === "now fails" ||
  result.overall === "indeterminate" ||
  (result.overall === "not accepted at release" && result.madeWorse);

function lotStatus(report, lot) {
  const review = report.results.filter((r) => r.lot === lot && needsReview(r)).length;
  const customers = report.customers
    .filter((group) => group.lots.includes(lot))
    .map((group) => group.customer);
  const status = [
    ...(customers.length ? [`customer review (${customers.join(", ")})`] : []),
    ...(report.held.includes(lot) ? ["not shipped"] : []),
  ];
  return status.length ? `${review} needing review, ${status.join(", ")}` : "no result needing review";
}

const names = (list) => (list.length ? list.join(", ") : "none");

/** What changed from record A to record B, read from their canonical JSON only. */
export function compareRecords(a, b) {
  const lines = [];
  const ra = a.report;
  const rb = b.report;
  const sameFailure =
    ra.failure.instrumentId === rb.failure.instrumentId && ra.failure.at === rb.failure.at;
  lines.push(
    sameFailure
      ? `Both records are about the failure of ${ra.failure.instrumentId} found ${ra.failure.at}.`
      : `WARNING  The records are about different failures: ${ra.failure.instrumentId} found ${ra.failure.at} in A, and ${rb.failure.instrumentId} found ${rb.failure.at} in B.`,
    "A record carries no lab or site identity, so two labs with the same instrument id and failure time cannot be told apart.",
  );
  const settings = [
    ["onset model (policy)", ra.policy, rb.policy],
    ["calculation semantics version", ra.calculationSemanticsVersion, rb.calculationSemanticsVersion],
    ["pinned onset", ra.pinnedOnset ?? "none", rb.pinnedOnset ?? "none"],
    ["unit", a.unit, b.unit],
  ];
  for (const [name, x, y] of settings)
    if (canonical(x) !== canonical(y))
      lines.push(`WARNING  The ${name} differs: ${x} in A, ${y} in B. Changes below may come from this setting, not from corrected data.`);
  const identities = (record) =>
    record.withdrawals?.length ? record.withdrawals.some((entry) => entry.issueKey !== undefined) : undefined;
  if (identities(a) !== undefined && identities(b) !== undefined && identities(a) !== identities(b))
    lines.push("WARNING  One record names its withdrawn notices and the other gives only their evidence identities: this looks like a full download compared with a copy shared as a Jira attachment.");
  lines.push(
    ra.hash === rb.hash
      ? `Look-back evidence hash is the same in both: ${ra.hash}`
      : `Look-back evidence hash changed: ${ra.hash} in A, ${rb.hash} in B.`,
  );

  const verdicts = [...new Set([...Object.keys(ra.counts), ...Object.keys(rb.counts)])];
  const reviewA = ra.results.filter(needsReview).length;
  const reviewB = rb.results.filter(needsReview).length;
  const countsEqual = verdicts.every((v) => (ra.counts[v] ?? 0) === (rb.counts[v] ?? 0));
  lines.push("", "Totals");
  for (const verdict of verdicts) {
    const x = ra.counts[verdict] ?? 0;
    const y = rb.counts[verdict] ?? 0;
    lines.push(`  ${verdict}: ${x} in A, ${y} in B${x === y ? " (same)" : ""}`);
  }
  lines.push(`  results needing review: ${reviewA} in A, ${reviewB} in B${reviewA === reviewB ? " (same)" : ""}`);
  lines.push(
    countsEqual && reviewA === reviewB
      ? "  Totals are unchanged. Any change is in which results, lots and customers are affected."
      : "  Totals changed.",
  );
  if (!sameFailure) {
    lines.push("", "The per-result, lot, customer, hold and notice comparison is not shown, because the records are about different failures.");
    return lines;
  }

  const byId = (report) => new Map(report.results.map((r) => [r.measurementId, r]));
  const resultsA = byId(ra);
  const resultsB = byId(rb);
  const describe = (r) => `${r.overall}, ${needsReview(r) ? "needs review" : "no review"}`;
  const resultChanges = [];
  for (const id of [...new Set([...resultsA.keys(), ...resultsB.keys()])].sort()) {
    const x = resultsA.get(id);
    const y = resultsB.get(id);
    if (!x) resultChanges.push(`  ${id} (lot ${y.lot}): only in B (${describe(y)})`);
    else if (!y) resultChanges.push(`  ${id} (lot ${x.lot}): only in A (${describe(x)})`);
    else if (x.overall !== y.overall || needsReview(x) !== needsReview(y) || x.lot !== y.lot)
      resultChanges.push(`  ${id} (lot ${y.lot}): ${describe(x)} in A; ${describe(y)} in B`);
  }
  lines.push("", "Results that changed");
  lines.push(...(resultChanges.length ? resultChanges : ["  none"]));

  const lotsA = new Map(ra.lots.map((lot) => [lot.lot, lot]));
  const lotsB = new Map(rb.lots.map((lot) => [lot.lot, lot]));
  const lotChanges = [];
  let sameLots = 0;
  for (const lot of [...new Set([...lotsA.keys(), ...lotsB.keys()])].sort()) {
    const x = lotsA.get(lot);
    const y = lotsB.get(lot);
    const before = x ? `${x.verdict}, ${lotStatus(ra, lot)}` : "not in A";
    const after = y ? `${y.verdict}, ${lotStatus(rb, lot)}` : "not in B";
    if (before === after) sameLots++;
    else lotChanges.push(`  ${lot}: ${before} in A; ${after} in B`);
  }
  lines.push("", "Lot decisions that changed");
  lines.push(...(lotChanges.length ? lotChanges : ["  none"]));
  if (sameLots) lines.push(`  ${sameLots} other lot${sameLots === 1 ? "" : "s"} unchanged.`);

  const customersA = ra.customers.map((group) => group.customer);
  const customersB = rb.customers.map((group) => group.customer);
  lines.push("", "Customers in review");
  lines.push(`  left review: ${names(customersA.filter((c) => !customersB.includes(c)))}`);
  lines.push(`  entered review: ${names(customersB.filter((c) => !customersA.includes(c)))}`);
  lines.push(`  stayed in review: ${names(customersA.filter((c) => customersB.includes(c)))}`);

  const holdsA = new Map(a.holds.map((hold) => [hold.lotId, hold]));
  const holdsB = new Map(b.holds.map((hold) => [hold.lotId, hold]));
  const stale = [];
  const otherHolds = [];
  for (const lotId of [...new Set([...holdsA.keys(), ...holdsB.keys()])].sort()) {
    const before = holdsA.get(lotId);
    const hold = holdsB.get(lotId);
    if (!hold) otherHolds.push(`  ${lotId}: only in A (${holdText(before)})`);
    else if (!before) otherHolds.push(`  ${lotId}: only in B (${holdText(hold)})`);
    else if (before.approved && !hold.approved && hold.gate === "stale")
      stale.push(`  ${lotId}: approved in A. In B the approval covers older evidence, so the release gate does not accept it.`);
    else if (before.held !== hold.held || before.approved !== hold.approved || before.gate !== hold.gate)
      otherHolds.push(`  ${lotId}: ${holdText(before)} in A; ${holdText(hold)} in B`);
  }
  lines.push("", "Approvals that went stale");
  lines.push(...(stale.length ? stale : ["  none"]));
  if (otherHolds.length) lines.push("", "Other hold changes", ...otherHolds);

  // The shared copy keeps only the evidence identities, so match on those.
  const identity = ({ original, superseding }) => canonical({ original, superseding });
  const known = new Set((a.withdrawals ?? []).map(identity));
  const withdrawn = (b.withdrawals ?? []).filter((entry) => !known.has(identity(entry)));
  lines.push("", "Notices withdrawn (in B, not in A)");
  if (!withdrawn.length) lines.push("  none");
  for (const entry of withdrawn) {
    const notice = [
      entry.issueKey ? `Notice ${entry.issueKey}` : "A notice",
      entry.customer ? ` for ${entry.customer}` : "",
      entry.lotId ? ` on ${entry.lotId}` : "",
    ].join("");
    lines.push(`  ${notice} was withdrawn.`);
    lines.push(`    original: look-back hash ${entry.original.hash}, revision ${entry.original.revision}${entry.original.hash === ra.hash ? " (the look-back of A)" : ""}`);
    lines.push(`    superseded by: look-back hash ${entry.superseding.hash}, revision ${entry.superseding.revision}${entry.superseding.hash === rb.hash ? " (the look-back of B)" : ""}`);
  }
  return lines;
}

function holdText(hold) {
  if (!hold.held) return "not held";
  return [
    "held",
    hold.approved ? "approved" : "not approved",
    ...(hold.gate ? [`gate ${hold.gate}`] : []),
  ].join(", ");
}

export const MEANS = [
  "What PASS means: the canonical JSON in this file is internally consistent. Its SHA-256 equals the record evidence hash written in the file, and it has the shape of a Containment impact record. Every finding above is read from that JSON.",
  "What PASS does not mean: it does not prove who produced the file or when. Anyone who edits the JSON can also recompute and replace the written hash, and the file would still pass. To rely on a record, obtain its record evidence hash through a channel you trust (for example, read it in the app yourself) and compare it with the hash this verifier prints on the SHA-256 line, not with the hash shown on the page or in the file name. The page markup, including its tables, is not checked here; do not open a downloaded file in a browser until you trust its source.",
];

/** Runs the command line; returns the text to print and the exit code. */
export function run(args, read = (path) => readFileSync(path)) {
  if (args.length < 1 || args.length > 2)
    return {
      code: 2,
      output: "Usage: node verify.mjs <impact-record.html> [<second-impact-record.html>]",
    };
  const out = [];
  const results = args.map((path, index) => {
    const label = args.length === 2 ? (index === 0 ? "A" : "B") : "";
    out.push(`Record ${label ? `${label}: ` : ""}${basename(path)}`);
    let bytes;
    try {
      bytes = read(path);
    } catch (problem) {
      out.push(`FAIL  The file could not be read: ${problem.message}`, "");
      return { passed: false };
    }
    let html;
    try {
      html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      out.push("FAIL  The file is not valid UTF-8 text, so its bytes are not what the app writes.", "Result: FAIL", "");
      return { passed: false };
    }
    const result = verifyRecord(html, basename(path));
    out.push(...result.lines);
    out.push(`Result: ${result.passed ? "PASS" : "FAIL"}`, "");
    return result;
  });
  const passed = results.every((result) => result.passed);
  if (results.length === 2) {
    out.push("Comparison of A to B");
    if (passed) {
      out.push("Both records passed the checks above. The comparison reads only their canonical JSON.", "");
      out.push(...compareRecords(results[0].record, results[1].record), "");
    } else out.push("Skipped: compare only records that both pass.", "");
  }
  out.push(...MEANS);
  return { code: passed ? 0 : 1, output: out.join("\n") };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { code, output } = run(process.argv.slice(2));
  console.log(output);
  process.exitCode = code;
}

#!/usr/bin/env node
// Re-pin docs/release/claims-ledger.md citations through git diff hunks from the
// commit recorded in the ledger header ("Pins verified at commit `<sha>`.").
// Usage: node scripts/repin-ledger.mjs [--check] [--root <dir>]
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const args = process.argv.slice(2);
let checkOnly = false;
let root = process.cwd();
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--check") checkOnly = true;
  else if (arg === "--root") {
    const value = args[index + 1];
    if (value === undefined) {
      console.error("repin-ledger: --root needs a directory");
      process.exit(2);
    }
    root = value;
    index += 1;
  } else if (arg === "--help" || arg === "-h") {
    console.log("Usage: node scripts/repin-ledger.mjs [--check] [--root <dir>]");
    process.exit(0);
  } else {
    console.error(`repin-ledger: unknown argument ${arg}`);
    process.exit(2);
  }
}
root = path.resolve(root);
const LEDGER = "docs/release/claims-ledger.md";
const PINS = "docs/release/claims-ledger.pins.json";
const ledgerPath = path.join(root, LEDGER);
const pinsPath = path.join(root, PINS);
if (!existsSync(ledgerPath)) {
  console.error(`repin-ledger: ledger not found at ${ledgerPath}`);
  process.exit(2);
}

const git = (...gitArgs) =>
  execFileSync("git", ["-C", root, ...gitArgs], { encoding: "utf8", maxBuffer: 1 << 28 });

const named =
  /^(.+?), ([-A-Za-z0-9_./\\:]+\.(?:ts|tsx|mjs|js|json|md|yml|html|log|txt)):(\d+(?:-\d+)?(?:,\s*\d+(?:-\d+)?)*)$/;
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const pinPattern = /^Pins verified at commit `([0-9a-f]{7,40})`\.$/m;
const reviewPattern =
  /<!-- repin-review:start target=([0-9a-f]{7,40}) -->\r?\n([\s\S]*?)<!-- repin-review:end -->/;
const reviewHeading =
  "Pins needing review (fix each citation by hand, delete its line, then run node scripts/repin-ledger.mjs):";

const ledger = readFileSync(ledgerPath, "utf8");
const pinMatch = pinPattern.exec(ledger);
if (!pinMatch) {
  console.error("repin-ledger: ledger header needs a line: Pins verified at commit `<sha>`.");
  process.exit(2);
}
const base = pinMatch[1];
try {
  git("rev-parse", "--verify", `${base}^{commit}`);
} catch {
  console.error(`repin-ledger: pinned commit ${base} is not a commit in this repository`);
  process.exit(2);
}

const fileText = new Map();
const newLines = (file) => {
  if (!fileText.has(file)) {
    const full = path.join(root, file);
    if (!existsSync(full)) {
      console.error(`repin-ledger: cited file missing: ${file}`);
      process.exit(1);
    }
    fileText.set(file, readFileSync(full, "utf8").split(/\r?\n/));
  }
  return fileText.get(file);
};

const hunksCache = new Map();
const hunks = (file, ignoreWhitespace) => {
  const key = `${file}|${ignoreWhitespace ? "w" : "plain"}`;
  if (!hunksCache.has(key)) {
    let diff = "";
    try {
      diff = git(
        "diff",
        "--no-color",
        ...(ignoreWhitespace ? ["-w"] : []),
        "-U0",
        base,
        "--",
        file,
      );
    } catch (error) {
      console.error(`repin-ledger: git diff failed for ${file}: ${error.message}`);
      process.exit(1);
    }
    hunksCache.set(
      key,
      [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((match) => ({
        os: Number(match[1]),
        oc: match[2] === undefined ? 1 : Number(match[2]),
        ns: Number(match[3]),
        nc: match[4] === undefined ? 1 : Number(match[4]),
      })),
    );
  }
  return hunksCache.get(key);
};

const mapLine = (file, line, ignoreWhitespace) => {
  let delta = 0;
  for (const hunk of hunks(file, ignoreWhitespace)) {
    const oldEnd = hunk.oc === 0 ? hunk.os : hunk.os + hunk.oc - 1;
    if (hunk.oc === 0) {
      if (hunk.os < line) delta += hunk.nc;
      continue;
    }
    if (line < hunk.os) break;
    if (line <= oldEnd) return null;
    delta += hunk.nc - hunk.oc;
  }
  return line + delta;
};

const canonicalRanges = (ranges) =>
  ranges
    .split(",")
    .map((part) => part.trim())
    .join(",");
const pinKey = (name, file, ranges) => `${name}|${file}|${canonicalRanges(ranges)}`;
const pinDigest = (lines, ranges) =>
  createHash("sha256")
    .update(
      ranges
        .split(",")
        .map((part) => {
          const [first, last] = part.trim().split("-").map(Number);
          return lines.slice(first - 1, last ?? first).join("\n");
        })
        .join("\u0000"),
    )
    .digest("hex");

const reviewBullets = (reviewMatch) =>
  reviewMatch === null
    ? []
    : reviewMatch[2]
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("- "))
        .map((line) => line.slice(2));

const readPinsFile = () => {
  if (!existsSync(pinsPath)) return null;
  try {
    return JSON.parse(readFileSync(pinsPath, "utf8"));
  } catch (error) {
    console.error(`repin-ledger: cannot read ${PINS}: ${error.message}`);
    process.exit(2);
  }
};

const buildPins = (ledgerText, pinValue) => {
  const hashes = {};
  for (const line of ledgerText.split(/\r?\n/)) {
    for (const span of line.matchAll(/`([^`\n]+)`/g)) {
      const match = named.exec(span[1]);
      if (!match) continue;
      const [, name, file, ranges] = match;
      hashes[pinKey(name, file, ranges)] = pinDigest(newLines(file), ranges);
    }
  }
  const sorted = {};
  for (const key of Object.keys(hashes).sort()) sorted[key] = hashes[key];
  return `${JSON.stringify({ pin: pinValue, hashes: sorted }, null, 2)}\n`;
};

const writePinsFile = (pinValue, ledgerText = readFileSync(ledgerPath, "utf8")) => {
  const content = buildPins(ledgerText, pinValue);
  if (!existsSync(pinsPath) || readFileSync(pinsPath, "utf8") !== content) {
    writeFileSync(pinsPath, content);
  }
};

const stats = {
  citations: 0,
  hunkMapped: 0,
  nameFallback: 0,
  shifted: 0,
  review: 0,
  missing: 0,
};

if (checkOnly) {
  let outside = 0;
  let absent = 0;
  let drifted = 0;
  let unpinned = 0;
  let headerDrift = 0;
  const reviewMatch = reviewPattern.exec(ledger);
  const bullets = reviewBullets(reviewMatch);
  const pins = readPinsFile();
  const hashes = pins && typeof pins.hashes === "object" && pins.hashes !== null ? pins.hashes : null;
  if (hashes && pins.pin !== base) {
    headerDrift += 1;
    console.log(
      `DRIFT the pin hash file records commit ${pins.pin} but the ledger header records ${base}; run node scripts/repin-ledger.mjs`,
    );
  }
  for (const [index, line] of ledger.split(/\r?\n/).entries()) {
    for (const span of line.matchAll(/`([^`\n]+)`/g)) {
      const match = named.exec(span[1]);
      if (!match) continue;
      const [, name, file, ranges] = match;
      stats.citations += 1;
      const lines = newLines(file);
      const pattern = new RegExp(`(?<![A-Za-z0-9_])${escape(name)}(?![A-Za-z0-9_])`);
      const nameLines = lines.flatMap((text, at) => (pattern.test(text) ? [at + 1] : []));
      if (nameLines.length === 0) {
        absent += 1;
        console.log(`MISSING ledger line ${index + 1}: ${JSON.stringify(name)} absent from ${file}`);
        continue;
      }
      const cited = ranges.split(",").flatMap((part) => {
        const [first, last] = part.trim().split("-").map(Number);
        return Array.from({ length: (last ?? first) - first + 1 }, (_, offset) => first + offset);
      });
      if (!cited.some((at) => nameLines.includes(at))) {
        outside += 1;
        console.log(
          `OUTSIDE ledger line ${index + 1}: ${JSON.stringify(name)} at ${file}:${ranges} (name at lines ${nameLines.slice(0, 8).join(", ")})`,
        );
      }
      if (hashes) {
        const key = pinKey(name, file, ranges);
        if (hashes[key] === undefined) {
          unpinned += 1;
          console.log(
            `UNPINNED ledger line ${index + 1}: ${JSON.stringify(name)} at ${file}:${ranges}; commit, then run node scripts/repin-ledger.mjs`,
          );
        } else if (hashes[key] !== pinDigest(lines, ranges)) {
          drifted += 1;
          console.log(
            `DRIFT ledger line ${index + 1}: pinned text drifted for ${JSON.stringify(name)} at ${file}:${ranges}; commit, then run node scripts/repin-ledger.mjs`,
          );
        }
      }
    }
  }
  if (!hashes) {
    unpinned = stats.citations;
    console.log(`UNPINNED the pin hash file ${PINS} is missing; run node scripts/repin-ledger.mjs`);
  }
  if (reviewMatch) {
    console.log(
      `REVIEW ${bullets.length} pin(s) need review from an earlier run; hand-check them, then run node scripts/repin-ledger.mjs`,
    );
  }
  if (reviewMatch || outside > 0 || absent > 0 || drifted > 0 || unpinned > 0 || headerDrift > 0) {
    console.log(
      `repin-ledger check: ${stats.citations} citations, ${outside} outside cited ranges, ${absent} missing, ${drifted} drifted, ${unpinned} unpinned${reviewMatch ? `, ${bullets.length} needing review` : ""}. Run: node scripts/repin-ledger.mjs`,
    );
    process.exit(1);
  }
  console.log(
    `repin-ledger check: ${stats.citations} citations, all names inside cited ranges and all pinned texts match`,
  );
  process.exit(0);
}

const gitDir = path.resolve(root, git("rev-parse", "--git-dir").trim());
if (existsSync(path.join(gitDir, "MERGE_HEAD"))) {
  console.error(
    "repin-ledger: an unfinished merge (MERGE_HEAD) is in progress; commit first, then run node scripts/repin-ledger.mjs",
  );
  process.exit(2);
}
const dirty = git("status", "--porcelain", "--untracked-files=no")
  .split(/\r?\n/)
  .filter(Boolean)
  .flatMap((line) => line.slice(3).trim().split(" -> "))
  .filter((file) => file !== LEDGER && file !== PINS);
if (dirty.length > 0) {
  console.error(
    `repin-ledger: working tree has uncommitted changes in ${dirty.join(", ")}; commit first, then run node scripts/repin-ledger.mjs`,
  );
  process.exit(2);
}

const head = git("rev-parse", "--short", "HEAD").trim();
const existingReview = reviewPattern.exec(ledger);
if (existingReview) {
  const pendingTarget = existingReview[1];
  const movedSincePending = git("diff", "--name-only", `${pendingTarget}..HEAD`)
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((file) => file !== LEDGER && file !== PINS);
  if (movedSincePending.length > 0) {
    console.error(
      `repin-ledger: pins need review at ${pendingTarget} but tracked files changed since then (${movedSincePending.join(", ")}); return to ${pendingTarget} or resolve the review before moving on`,
    );
    process.exit(2);
  }
  const bullets = reviewBullets(existingReview);
  if (bullets.length > 0) {
    for (const bullet of bullets) console.log(`REVIEW ${bullet}`);
    console.log(
      `repin-ledger: ${bullets.length} pin(s) need review; hand-check them against the code, fix each citation in the ledger, delete its line from the review list, then run node scripts/repin-ledger.mjs`,
    );
    process.exit(1);
  }
  const cleaned = ledger
    .replace(/(?:\r?\n)?<!-- repin-review:start[\s\S]*?<!-- repin-review:end -->/, "")
    .replace(pinPattern, `Pins verified at commit \`${head}\`.`);
  writeFileSync(ledgerPath, cleaned);
  writePinsFile(head, cleaned);
  console.log(
    `repin-ledger: review cleared; pin ${base} -> ${head}; ${Object.keys(readPinsFile().hashes).length} pinned citations hashed`,
  );
  process.exit(0);
}

const reviewEntries = [];
let changed = false;
const pinnedBefore = readPinsFile();
const pinnedHashes =
  pinnedBefore &&
  pinnedBefore.pin === base &&
  pinnedBefore.hashes &&
  typeof pinnedBefore.hashes === "object"
    ? pinnedBefore.hashes
    : null;
const pinnedKeys = pinnedHashes ? new Set(Object.keys(pinnedHashes)) : null;
const result = ledger.replace(/`([^`\n]+)`/g, (whole, token) => {
  const match = named.exec(token);
  if (!match) return whole;
  const [, name, file, ranges] = match;
  stats.citations += 1;
  const lines = newLines(file);
  const pattern = new RegExp(`(?<![A-Za-z0-9_])${escape(name)}(?![A-Za-z0-9_])`);
  const nameLines = lines.flatMap((text, at) => (pattern.test(text) ? [at + 1] : []));
  const parts = ranges.split(",").map((part) => part.trim().split("-").map(Number));
  const has = (first, last) => nameLines.some((at) => at >= first && at <= (last ?? first));
  const originalKey = pinKey(name, file, ranges);

  if (nameLines.length === 0) {
    stats.missing += 1;
    console.log(`MISSING ${file}:${ranges} ${JSON.stringify(name)} (name not found in file)`);
    return whole;
  }

  if (pinnedKeys && !pinnedKeys.has(originalKey)) {
    if (!parts.some(([first, last]) => has(first, last ?? first))) {
      stats.review += 1;
      const entry = `${file}:${ranges} ${JSON.stringify(name)} (not pinned at ${base}; written against HEAD; check by hand)`;
      reviewEntries.push(entry);
      console.log(`REVIEW ${entry}`);
    } else stats.hunkMapped += 1;
    return whole;
  }

  let flagged = false;
  let mapped = parts.map(([first, last]) => {
    const newFirst = mapLine(file, first, false);
    const newLast = last === undefined ? undefined : mapLine(file, last, false);
    if (newFirst !== null && (last === undefined || newLast !== null)) {
      return [newFirst, newLast];
    }
    const whiteFirst = mapLine(file, first, true);
    const whiteLast = last === undefined ? undefined : mapLine(file, last, true);
    if (whiteFirst !== null && (last === undefined || whiteLast !== null)) {
      return [whiteFirst, whiteLast];
    }
    return null;
  });

  if (mapped.some((part) => part === null)) {
    flagged = true;
    mapped.forEach((part, index) => {
      if (part !== null) return;
      const [first, last] = parts[index];
      const label = last === undefined ? `${first}` : `${first}-${last}`;
      stats.review += 1;
      const entry = `${file}:${label} ${JSON.stringify(name)} (cited line was edited; check by hand)`;
      reviewEntries.push(entry);
      console.log(`REVIEW ${entry}`);
    });
    mapped = mapped.map((part, index) => part ?? parts[index]);
  } else if (mapped.some(([first, last]) => has(first, last ?? first))) {
    stats.hunkMapped += 1;
  } else {
    const [firstStart] = parts[0];
    const nearest = nameLines.reduce((best, at) =>
      Math.abs(at - firstStart) < Math.abs(best - firstStart) ? at : best,
    );
    const delta = nearest - firstStart;
    mapped = parts.map(([first, last]) => [first + delta, last === undefined ? undefined : last + delta]);
    stats.nameFallback += 1;
  }
  const separator = /,\s/.test(ranges) ? ", " : ",";
  const original = ranges.split(",").map((part) => part.trim()).join(separator);
  const nextRanges = mapped
    .map(([first, last]) => (last === undefined ? `${first}` : `${first}-${last}`))
    .join(separator);
  if (nextRanges !== original) {
    changed = true;
    stats.shifted += 1;
  }
  const oldDigest = pinnedHashes ? pinnedHashes[originalKey] : undefined;
  if (oldDigest !== undefined && !flagged && pinDigest(lines, nextRanges) !== oldDigest) {
    stats.review += 1;
    const entry = `${file}:${nextRanges} ${JSON.stringify(name)} (pinned text changed; check by hand)`;
    reviewEntries.push(entry);
    console.log(`REVIEW ${entry}`);
  }
  return "`" + `${name}, ${file}:` + nextRanges + "`";
});

if (stats.missing > 0) {
  console.log(
    `repin-ledger: ${stats.citations} citations, ${stats.hunkMapped} hunk-mapped, ${stats.nameFallback} name-mapped, ${stats.shifted} shifted, ${stats.review} review, ${stats.missing} missing; pin ${base} unchanged (missing names)`,
  );
  process.exit(1);
}

if (stats.review > 0) {
  const block = [
    `<!-- repin-review:start target=${head} -->`,
    reviewHeading,
    ...reviewEntries.map((entry) => `- ${entry}`),
    "<!-- repin-review:end -->",
  ].join("\n");
  const output = result.replace(pinPattern, (line) => `${line}\n${block}`);
  if (output !== ledger) writeFileSync(ledgerPath, output);
  console.log(
    `repin-ledger: ${stats.citations} citations, ${stats.hunkMapped} hunk-mapped, ${stats.nameFallback} name-mapped, ${stats.shifted} shifted, ${stats.review} review, ${stats.missing} missing; pin ${base} unchanged (${stats.review} review part(s) pending at ${head})`,
  );
  process.exit(1);
}

const target = head;
const basePinsContent = buildPins(result, base);
const pinsChanged =
  pinnedBefore === null || readFileSync(pinsPath, "utf8") !== basePinsContent;
const changedNow = changed || pinsChanged;
const finalPin = changedNow ? target : base;
const output = changedNow ? result.replace(pinPattern, `Pins verified at commit \`${target}\`.`) : result;
if (output !== ledger) writeFileSync(ledgerPath, output);
writePinsFile(finalPin, output);
console.log(
  `repin-ledger: ${stats.citations} citations, ${stats.hunkMapped} hunk-mapped, ${stats.nameFallback} name-mapped, ${stats.shifted} shifted, ${stats.review} review, ${stats.missing} missing; pin ${base} -> ${finalPin}`,
);

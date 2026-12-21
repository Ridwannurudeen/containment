#!/usr/bin/env node
// Re-pin docs/release/claims-ledger.md citations through git diff hunks from the
// commit recorded in the ledger header ("Pins verified at commit `<sha>`.").
// Usage: node scripts/repin-ledger.mjs [--check] [--root <dir>]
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
const ledgerPath = path.join(root, "docs/release/claims-ledger.md");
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
const hunks = (file) => {
  if (!hunksCache.has(file)) {
    let diff = "";
    try {
      diff = git("diff", "--no-color", "-U0", base, "--", file);
    } catch (error) {
      console.error(`repin-ledger: git diff failed for ${file}: ${error.message}`);
      process.exit(1);
    }
    hunksCache.set(
      file,
      [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((match) => ({
        os: Number(match[1]),
        oc: match[2] === undefined ? 1 : Number(match[2]),
        ns: Number(match[3]),
        nc: match[4] === undefined ? 1 : Number(match[4]),
      })),
    );
  }
  return hunksCache.get(file);
};

const mapLine = (file, line) => {
  let delta = 0;
  for (const hunk of hunks(file)) {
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
    }
  }
  if (outside > 0 || absent > 0) {
    console.log(
      `repin-ledger check: ${stats.citations} citations, ${outside} outside cited ranges, ${absent} missing. Run: node scripts/repin-ledger.mjs`,
    );
    process.exit(1);
  }
  console.log(`repin-ledger check: ${stats.citations} citations, all names inside cited ranges`);
  process.exit(0);
}

let changed = false;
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

  if (nameLines.length === 0) {
    stats.missing += 1;
    console.log(`MISSING ${file}:${ranges} ${JSON.stringify(name)} (name not found in file)`);
    return whole;
  }

  let mapped = parts.map(([first, last]) => {
    const newFirst = mapLine(file, first);
    const newLast = last === undefined ? undefined : mapLine(file, last);
    if (newFirst === null || newLast === null) {
      stats.review += 1;
      const label = last === undefined ? `${first}` : `${first}-${last}`;
      console.log(`REVIEW ${file}:${label} ${JSON.stringify(name)} (cited line was edited; check by hand)`);
      return null;
    }
    return [newFirst, newLast];
  });

  const anyMappedHoldsName = mapped.some((part) => part && has(part[0], part[1]));
  if (anyMappedHoldsName) {
    stats.hunkMapped += 1;
  } else {
    const [firstStart] = parts[0];
    const nearest = nameLines.reduce((best, at) =>
      Math.abs(at - firstStart) < Math.abs(best - firstStart) ? at : best,
    );
    const delta = nearest - firstStart;
    mapped = mapped.map((part, index) =>
      part ?? [parts[index][0] + delta, parts[index][1] === undefined ? undefined : parts[index][1] + delta],
    );
    mapped[0] = [
      parts[0][0] + delta,
      parts[0][1] === undefined ? undefined : parts[0][1] + delta,
    ];
    stats.nameFallback += 1;
  }
  mapped = mapped.map((part, index) => part ?? parts[index]);
  const separator = /,\s/.test(ranges) ? ", " : ",";
  const original = ranges.split(",").map((part) => part.trim()).join(separator);
  const nextRanges = mapped
    .map(([first, last]) => (last === undefined ? `${first}` : `${first}-${last}`))
    .join(separator);
  if (nextRanges !== original) {
    changed = true;
    stats.shifted += 1;
  }
  return "`" + `${name}, ${file}:` + nextRanges + "`";
});

const target = git("rev-parse", "--short", "HEAD").trim();
let output = result;
if (changed || stats.review > 0 || stats.missing > 0) {
  output = result.replace(pinPattern, `Pins verified at commit \`${target}\`.`);
}
if (output !== ledger) writeFileSync(ledgerPath, output);

console.log(
  `repin-ledger: ${stats.citations} citations, ${stats.hunkMapped} hunk-mapped, ${stats.nameFallback} name-mapped, ${stats.shifted} shifted, ${stats.review} review, ${stats.missing} missing; pin ${base} -> ${target}`,
);
if (stats.missing > 0) process.exit(1);

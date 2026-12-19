import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const forgeDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

// Measured 2026-12-19 after `npm run build` on branch w3-cold-open (Node 24.22.3,
// zlib gzip level 9). Initial assets: lookback index JS 127409 + CSS 5414,
// admin.js 44886 + admin.css 1934.
const BASELINE_INITIAL_GZIP_BYTES = 179_643;
const BUDGET_PERCENT = 1.05;
const DEFAULT_BUDGET_BYTES = Math.ceil(
  BASELINE_INITIAL_GZIP_BYTES * BUDGET_PERCENT,
);

let budgetBytes = DEFAULT_BUDGET_BYTES;
const budgetFlag = process.argv.indexOf("--budget");
if (budgetFlag >= 0) {
  const value = Number(process.argv[budgetFlag + 1]);
  if (!Number.isSafeInteger(value) || value < 1) {
    console.error("Usage: node scripts/check-ui-budget.mjs [--budget <bytes>]");
    process.exit(2);
  }
  budgetBytes = value;
}

const apps = [
  {
    name: "lookback",
    indexHtml: path.join(forgeDirectory, "static/lookback/index.html"),
    assetsDirectory: path.join(forgeDirectory, "static/lookback/assets"),
  },
  {
    name: "admin",
    indexHtml: path.join(forgeDirectory, "static/build/index.html"),
    assetsDirectory: path.join(forgeDirectory, "static/build"),
  },
];
const assetExtensions = new Set([".js", ".mjs", ".cjs", ".css"]);

function walk(directory) {
  if (!existsSync(directory)) return [];
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function indexReferences(htmlFile) {
  const html = readFileSync(htmlFile, "utf8");
  const references = [];
  for (const match of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const tag = match[0];
    const attribute = /\b(?:src|href)\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!attribute) continue;
    const reference = attribute[1].split(/[?#]/)[0];
    if (/^(?:[a-z]+:)?\/\//i.test(reference) || reference.startsWith("data:"))
      continue;
    const resolved = path.resolve(path.dirname(htmlFile), reference);
    if (assetExtensions.has(path.extname(resolved).toLowerCase()))
      references.push(resolved);
  }
  return references;
}

function measure(file) {
  const content = readFileSync(file);
  return {
    file,
    relative: path
      .relative(forgeDirectory, file)
      .split(path.sep)
      .join("/"),
    raw: content.length,
    gzip: gzipSync(content, { level: 9 }).length,
    text: path.extname(file) === ".css" ? "" : content.toString("utf8"),
  };
}

let missingBuild = false;
const appResults = [];
for (const app of apps) {
  if (!existsSync(app.indexHtml) || !existsSync(app.assetsDirectory)) {
    console.error(
      `Missing built output for ${app.name}: run "npm run build" in forge first.`,
    );
    missingBuild = true;
    continue;
  }
  const initialFiles = new Set(indexReferences(app.indexHtml));
  const assets = walk(app.assetsDirectory)
    .filter((file) => assetExtensions.has(path.extname(file).toLowerCase()))
    .sort()
    .map(measure);
  const initial = assets.filter((asset) => initialFiles.has(asset.file));
  const deferred = assets.filter((asset) => !initialFiles.has(asset.file));
  const initialCode = initial.map((asset) => asset.text).join("\n");
  for (const asset of deferred) {
    if (!initialCode.includes(path.basename(asset.file))) {
      console.error(
        `Asset ${asset.relative} is neither referenced by index.html nor dynamically imported by an initial chunk.`,
      );
      missingBuild = true;
    }
  }
  for (const reference of initialFiles) {
    if (!assets.some((asset) => asset.file === reference)) {
      console.error(
        `index.html for ${app.name} references a missing asset: ${path.relative(forgeDirectory, reference)}`,
      );
      missingBuild = true;
    }
  }
  appResults.push({ ...app, initial, deferred });
}
if (missingBuild) process.exit(1);

const totals = { initialRaw: 0, initialGzip: 0, deferredRaw: 0, deferredGzip: 0 };
function reportGroup(label, assets) {
  console.log(`${label}:`);
  for (const asset of assets)
    console.log(
      `  ${String(asset.gzip).padStart(7)} gzip ${String(asset.raw).padStart(7)} raw  ${asset.relative}`,
    );
  if (assets.length === 0) console.log("  (none)");
}

for (const app of appResults) {
  reportGroup(`${app.name} initial`, app.initial);
  reportGroup(`${app.name} deferred`, app.deferred);
  const initialRaw = app.initial.reduce((sum, asset) => sum + asset.raw, 0);
  const initialGzip = app.initial.reduce((sum, asset) => sum + asset.gzip, 0);
  const deferredRaw = app.deferred.reduce((sum, asset) => sum + asset.raw, 0);
  const deferredGzip = app.deferred.reduce((sum, asset) => sum + asset.gzip, 0);
  console.log(
    `${app.name} totals: initial ${initialRaw} raw / ${initialGzip} gzip bytes; deferred ${deferredRaw} raw / ${deferredGzip} gzip bytes`,
  );
  totals.initialRaw += initialRaw;
  totals.initialGzip += initialGzip;
  totals.deferredRaw += deferredRaw;
  totals.deferredGzip += deferredGzip;
}

console.log(
  `Initial totals: ${totals.initialRaw} raw / ${totals.initialGzip} gzip bytes; deferred ${totals.deferredRaw} raw / ${totals.deferredGzip} gzip bytes`,
);
console.log(
  `Initial gzip total: ${totals.initialGzip} bytes (baseline ${BASELINE_INITIAL_GZIP_BYTES} bytes on 2026-12-19); Budget: ${budgetBytes} bytes`,
);
if (totals.initialGzip > budgetBytes) {
  console.error(
    `FAIL: initial gzip total ${totals.initialGzip} bytes exceeds budget ${budgetBytes} bytes by ${totals.initialGzip - budgetBytes} bytes.`,
  );
  process.exit(1);
}
console.log(
  `PASS: initial gzip total is ${budgetBytes - totals.initialGzip} bytes under budget.`,
);

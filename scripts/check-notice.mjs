import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const directory = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const normalize = (text) =>
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
const read = async (name) => readFile(path.join(directory, name), "utf8");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const allowedLicenses = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "MIT",
  "Python-2.0",
  "SEE LICENSE IN LICENSE.txt",
]);

const missingLicenseFiles = new Map([
  ["@atlaskit/adf-schema-generator@4.0.4", "metadata"],
  ["@atlaskit/platform-feature-flags@0.3.0", "metadata"],
  ["@atlaskit/platform-feature-flags@2.2.2", "metadata"],
  ["@statsig/client-core@3.30.2", "statsig"],
  ["boolbase@1.0.0", "metadata"],
  ["css-color-names@0.0.4", "metadata"],
  ["headers-utils@3.0.2", "metadata"],
  ["iframe-resizer@4.4.5", "iframe"],
]);
const embeddedBuildHelpers = new Set([
  "node_modules/esbuild",
  "node_modules/rolldown",
  "node_modules/vite",
]);

async function licenseFiles(folder, prefix = "") {
  const found = [];
  for (const entry of await readdir(path.join(directory, folder), {
    withFileTypes: true,
  })) {
    if (entry.name === "node_modules") continue;
    const relative = prefix + entry.name;
    if (entry.isDirectory())
      found.push(
        ...(await licenseFiles(`${folder}/${entry.name}`, `${relative}/`)),
      );
    else if (/licen[sc]e|notice|copying|copyright/i.test(entry.name))
      found.push(relative);
  }
  return found.sort();
}

const mit = normalize(await read("remote/node_modules/accepts/LICENSE"));
const isc = normalize(await read("remote/node_modules/once/LICENSE"));
const apache = normalize(await read("remote/node_modules/@a2a-js/sdk/LICENSE"));
const terms = {
  MIT: mit.slice(mit.indexOf("Permission is hereby granted")),
  ISC: isc.slice(isc.indexOf("Permission to use")),
  "Apache-2.0": apache,
};
const notices = new Map();
function addNotice(text, source) {
  const content = normalize(text);
  assert(content.length > 0, `Empty notice: ${source}`);
  const hash = sha256(content);
  let notice = notices.get(hash);
  if (!notice) {
    notice = {
      id: `T${String(notices.size + 1).padStart(3, "0")}`,
      content,
      sources: [],
    };
    notices.set(hash, notice);
  }
  notice.sources.push(source);
  return notice.id;
}

const inventory = [];
const locks = [];
const counts = {};
let embeddedCount = 0;
let missingCount = 0;
let contractualCount = 0;
for (const root of ["remote", "forge", "bench-bridge"]) {
  const lockText = await read(`${root}/package-lock.json`);
  const lock = JSON.parse(lockText);
  assert.equal(lock.lockfileVersion, 3);
  locks.push(`${root}/package-lock.json sha256 ${sha256(lockText)}`);
  counts[root] = 0;
  const manifest = JSON.parse(await read(`${root}/package.json`));
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
  for (const [location, entry] of Object.entries(lock.packages).sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  )) {
    const embedded = root === "forge" && embeddedBuildHelpers.has(location);
    if (!location || (entry.dev && !embedded)) continue;
    assert(!entry.link, `Review linked runtime dependency: ${location}`);
    const folder = `${root}/${location}`;
    const installed = JSON.parse(await read(`${folder}/package.json`));
    const name = location.split("node_modules/").at(-1);
    assert.equal(installed.name, name, `Installed name mismatch: ${folder}`);
    assert.equal(
      installed.version,
      entry.version,
      `Installed version mismatch: ${folder}`,
    );
    assert.equal(
      installed.license,
      entry.license,
      `Installed licence mismatch: ${folder}`,
    );
    assert(
      allowedLicenses.has(entry.license),
      `Review runtime licence: ${name}: ${entry.license}`,
    );
    if (entry.license === "SEE LICENSE IN LICENSE.txt") contractualCount++;
    const key = `${name}@${entry.version}`;
    const references = [];
    const files = await licenseFiles(folder);
    for (const file of files)
      references.push(
        addNotice(await read(`${folder}/${file}`), `${folder}/${file}`),
      );
    if (!files.length) {
      missingCount++;
      const supplement = missingLicenseFiles.get(key);
      assert(supplement, `Review missing licence text for ${key}`);
      if (supplement === "statsig") {
        references.push(
          addNotice(
            await read("forge/node_modules/@statsig/js-client/LICENSE"),
            `${key}: shared monorepo ISC text; forge/node_modules/@statsig/js-client/LICENSE; independently matched against client-core's npm gitHead 45d4ad73f29c7ee37a3f664c40c37c5551301d8b at https://raw.githubusercontent.com/statsig-io/js-client-monorepo/45d4ad73f29c7ee37a3f664c40c37c5551301d8b/LICENSE`,
          ),
        );
      } else {
        assert(
          terms[entry.license],
          `Review missing standard licence terms: ${key}`,
        );
        const author = installed.author ?? installed.authors;
        assert(author, `Missing published author: ${key}`);
        let attribution = `Published author metadata: ${typeof author === "string" ? author : JSON.stringify(author)}.`;
        if (supplement === "iframe") {
          const source = await read(`${folder}/js/iframeResizer.min.js`);
          const header = /^\/\*[\s\S]*?\*\//.exec(source)?.[0];
          assert(header?.includes("Copyright: (c) 2024 David J. Bradshaw"));
          assert(header.includes("License: MIT"));
          attribution += `\nRetained shipped header:\n${header}`;
        }
        references.push(
          addNotice(
            `${key}\nDeclared licence: ${entry.license}.\n${attribution}\nNo separate licence file was included in this package archive. No copyright year or additional upstream notice is inferred. The standard declared licence terms follow.\n\n${terms[entry.license]}`,
            `${folder}/package.json${supplement === "iframe" ? `; ${folder}/js/iframeResizer.min.js (header)` : ""}`,
          ),
        );
      }
    }
    inventory.push(
      `${embedded ? "browser build helper" : root} | ${key} | ${entry.license} | ${folder} | ${references.join(", ")}`,
    );
    if (embedded) embeddedCount++;
    else counts[root]++;
  }
}
const fullApache = addNotice(
  apache,
  "Full Apache-2.0 terms, also applying where an Atlaskit archive supplies only its short-form notice or metadata; remote/node_modules/@a2a-js/sdk/LICENSE",
);
const content = [
  "AS-FOUND THIRD-PARTY NOTICES",
  "",
  "Generated from the checked-in lockfiles and installed package archives by scripts/check-notice.mjs --write.",
  "Verify without network access: node scripts/check-notice.mjs",
  "",
  `Scope: every non-development package entry in remote/package-lock.json (${counts.remote}), forge/package-lock.json (${counts.forge}) and the optional local bench-bridge/package-lock.json (${counts["bench-bridge"]}); ${counts.remote + counts.forge + counts["bench-bridge"]} runtime installation entries, including nested versions and browser-bundled dependencies. ${embeddedCount} additional build packages are included for their browser-injected polyfill/runtime helper code: Vite, Rolldown and esbuild. Total inventory entries: ${inventory.length}.`,
  "This is a conservative production dependency inventory: a package remains listed even if a particular bundle tree-shakes its code. Other development-only build/test tools, the system Node.js/SQLite distribution and Atlassian-hosted platform/runtime components are outside this npm inventory and retain their own supplied licences.",
  "This file does not license As-Found itself; the remote, Forge and bench-bridge package manifests declare UNLICENSED.",
  "",
  `MIT, ISC, BSD, Blue Oak, Apache and Python licence grants/disclaimers are retained below. No listed SPDX licence imposes a non-commercial-use restriction. The ${contractualCount} Forge SDK packages marked SEE LICENSE IN LICENSE.txt instead retain Atlassian's supplied permission notice and link to the Atlassian Developer Terms; those are contractual terms, not an open-source licence or a blanket permission for unrelated redistribution.`,
  `${missingCount} published package archives omit a separate licence file. Their exact declared licence and published author are retained, with the standard declared grant/disclaimer; iframe-resizer's shipped copyright header is also retained. Statsig's shared ISC notice was matched against its exact published source commit. No missing year or unpublished copyright notice has been invented.`,
  `Full Apache-2.0 licence: ${fullApache}. All supplied LICENSE/LICENCE, NOTICE, COPYING and COPYRIGHT files are retained, including Undici's nested fetch licence. Text-identical notices share one reference; all originating package paths remain listed.`,
  "Carry this NOTICE with distributed browser/backend artifacts because the admin build removes inline legal comments. Package updates require regenerating and rechecking this file. No upstream dependency source was modified for this checkpoint.",
  "",
  ...locks,
  "",
  "RUNTIME INVENTORY",
  "component | package@version | declared licence | installed archive path | retained text",
  ...inventory,
  "",
  "RETAINED LICENCE AND NOTICE TEXTS",
  ...[...notices.values()].flatMap((notice) => [
    "",
    `===== ${notice.id} =====`,
    ...notice.sources.map((source) => `Source: ${source}`),
    "",
    notice.content,
  ]),
  "",
].join("\n");
const args = process.argv.slice(2);
assert(
  args.length === 0 || (args.length === 1 && args[0] === "--write"),
  "Usage: node scripts/check-notice.mjs [--write]",
);
if (args[0] === "--write")
  await writeFile(path.join(directory, "NOTICE"), content);
else
  assert(
    normalize(await read("NOTICE")) === normalize(content),
    "NOTICE is stale or incomplete. Review dependency/licence changes, then run node scripts/check-notice.mjs --write.",
  );
console.log(
  `NOTICE verified: ${counts.remote} remote + ${counts.forge} Forge + ${counts["bench-bridge"]} bench-bridge runtime entries + ${embeddedCount} browser helper packages; ${notices.size} retained texts.`,
);

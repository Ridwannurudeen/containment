// Offline tests for the film quote, pin and live-marker guard.
// Run with: node --test scripts/check-film-quotes.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { verifyFilmQuotes } from "./check-film-quotes.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath) => readFileSync(path.resolve(repositoryRoot, relativePath), "utf8");

const DEMO = "docs/release/demo-script.md";
const SHOTS = "docs/release/shot-list.md";
const RECORDING = "docs/release/recording-sequence.md";
const CHECKLIST = "docs/release/judge-guide-final-owner-checklist.md";
const COPY = "../film-kit/copy.json";

function overlay(file, mutate) {
  const original = read(file);
  const changed = mutate(original);
  assert.notEqual(changed, original, `the overlay must change ${file}`);
  return new Map([[file, changed]]);
}

function onlyViolations(result, kind) {
  return result.violations.filter((violation) => violation.kind === kind);
}

test("film documents and film-kit copy pass the quote, pin, citation and live-marker guard at this head", () => {
  const result = verifyFilmQuotes();
  assert.deepEqual(
    result.violations,
    [],
    result.violations.map((violation) => `${violation.source}:${violation.line ?? ""} ${violation.kind}: ${violation.claim ?? ""} ${violation.message}`).join("\n"),
  );
  assert.equal(result.ok, true);
  assert.ok(result.counts.labels > 90, "bold control labels are checked");
  assert.ok(result.counts.quotes > 250, "quoted on-screen strings are checked");
  assert.ok(result.counts.pins >= 3, "each source-pin sentence is checked");
  assert.ok(result.counts.citations > 15, "file line citations are checked");
  assert.ok(result.counts.liveMarkers >= 7, "[LIVE] markers are mapped");
  assert.equal(result.counts.copyStrings > 40, true, "film-kit copy strings are indexed");
});

test("a stale bold control label is rejected", () => {
  const result = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace("**Approve release**", "**Approve and ship**")) });
  assert.equal(result.ok, false);
  const labels = onlyViolations(result, "label");
  assert.equal(labels.length, 1);
  assert.equal(labels[0].claim, "Approve and ship");
  assert.match(labels[0].message, /bold control label/);
});

test("a stale backticked on-screen string is rejected", () => {
  const result = verifyFilmQuotes({ overlays: overlay(RECORDING, (text) => text.replace("`Withdraw draft <KEY>`", "`Withdraw notice <KEY>`")) });
  assert.equal(result.ok, false);
  const quotes = onlyViolations(result, "quote");
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].claim, "Withdraw notice <KEY>");
  assert.match(quotes[0].message, /no product literal, rendered template or film copy/);
});

test("a stale double-quoted on-screen string is rejected", () => {
  const result = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace('"Saved policy, Step change:"', '"Saved policy, Drift change:"')) });
  assert.equal(result.ok, false);
  const quotes = onlyViolations(result, "quote");
  assert.equal(quotes.length, 1);
  assert.equal(quotes[0].claim, "Saved policy, Drift change:");
});

test("a refusal reason wording change turns the film refusal quotes red", () => {
  const result = verifyFilmQuotes({
    overlays: overlay("forge/src/containment.ts", (text) => text.replace("The recorded approval covers earlier evidence.", "The recorded approval is out of date.")),
  });
  assert.equal(result.ok, false);
  const quotes = onlyViolations(result, "quote");
  assert.ok(quotes.some((violation) => violation.source === DEMO && violation.line === 68 && /The recorded approval covers earlier evidence\./.test(violation.claim)));
  assert.ok(quotes.some((violation) => violation.source === RECORDING && violation.line === 237 && /The recorded approval covers earlier evidence\./.test(violation.claim)));
});

test("a film-kit copy change turns every doc quote of the old copy red", () => {
  const copy = JSON.parse(read(COPY));
  copy.cards.S49.line2 = "52 change which readings need review.";
  const result = verifyFilmQuotes({ overlays: new Map([[COPY, `${JSON.stringify(copy, null, 2)}\n`]]) });
  assert.equal(result.ok, false);
  const quotes = onlyViolations(result, "quote");
  assert.ok(quotes.some((violation) => violation.claim === "52 change which readings are flagged."));
  assert.ok(quotes.some((violation) => violation.source === SHOTS));
});

test("a stale source pin is rejected and a pinned product-equivalent commit passes", () => {
  const stale = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace(/(checked against `)[0-9a-f]{7,40}(`)/, "$1beac0dd$2")) });
  assert.equal(stale.ok, false);
  const pins = onlyViolations(stale, "pin");
  assert.equal(pins.length, 1);
  assert.match(pins[0].message, /product source differs from HEAD/);

  const missing = verifyFilmQuotes({ overlays: overlay(RECORDING, (text) => text.replace(/^.*checked against.*$/m, "- **Source pins:** labels were checked by eye before recording.")) });
  assert.equal(missing.ok, false);
  assert.ok(onlyViolations(missing, "pin").some((violation) => /no source pin/.test(violation.message)));
});

test("a stale line citation and a stale document line reference are rejected", () => {
  const blank = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace("`docs/release/checklist.md:110` (row 25)", "`docs/release/checklist.md:100` (row 25)")) });
  assert.equal(blank.ok, false);
  assert.ok(onlyViolations(blank, "citation").some((violation) => /blank line|checklist row 25/.test(violation.message)));

  const wrongLine = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace("`forge/test/admin-ui.test.ts:3368`", "`forge/test/admin-ui.test.ts:2910`")) });
  assert.equal(wrongLine.ok, false);
  assert.ok(onlyViolations(wrongLine, "citation").some((violation) => /does not contain the pinned text/.test(violation.message)));

  const wrongGuide = verifyFilmQuotes({ overlays: overlay(SHOTS, (text) => text.replace("`docs/release/judge-guide.md:8`, `:100`", "`docs/release/judge-guide.md:85-86`")) });
  assert.equal(wrongGuide.ok, false);
  assert.ok(onlyViolations(wrongGuide, "citation").length >= 1);
});

test("[LIVE] markers must map to a live-proof row or a live receipt row", () => {
  const unknown = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace("**[LIVE]** L7 and", "**[LIVE]** L99 and")) });
  assert.equal(unknown.ok, false);
  assert.ok(onlyViolations(unknown, "live-marker").some((violation) => /no live-proof requirements row/.test(violation.message)));

  const dropped = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace("**[LIVE]** L7 and", "Confirmed live. L7 and")) });
  assert.equal(dropped.ok, false);
  assert.ok(onlyViolations(dropped, "live-marker").some((violation) => /has no live receipt row/.test(violation.message)));

  const receipt = "| Item | Candidate | Date | Tester | Observation |\n| --- | --- | --- | --- | --- |\n| L2 | candidate 18 | 21 Dec 2026 | owner | Approval refusal seen live |\n";
  const accepted = verifyFilmQuotes({
    overlays: new Map([
      ["docs/release/live-receipts.md", receipt],
      [DEMO, read(DEMO).replace("**[LIVE]** L2.", "Confirmed live. L2.")],
    ]),
  });
  assert.deepEqual(onlyViolations(accepted, "live-marker"), []);
});

test("an on-screen quote on a line that also mentions narration is still checked", () => {
  const demo = verifyFilmQuotes({
    overlays: overlay(DEMO, (text) => text.replace(/^\| O1 \|.*$/m, (row) => row.replace("check whether it shipped", "check if it shipped"))),
  });
  assert.equal(demo.ok, false);
  assert.ok(
    onlyViolations(demo, "quote").some((violation) => violation.source === DEMO && violation.line === 187 && /check if it shipped/.test(violation.claim)),
    demo.violations.map((violation) => `${violation.source}:${violation.line ?? ""} ${violation.claim}`).join("\n"),
  );
  const shots = verifyFilmQuotes({
    overlays: overlay(SHOTS, (text) => text.replace(/^\| O1a \|.*$/m, (row) => row.replace("check whether it shipped", "check if it shipped"))),
  });
  assert.equal(shots.ok, false);
  assert.ok(
    onlyViolations(shots, "quote").some((violation) => violation.source === SHOTS && violation.line === 285 && /check if it shipped/.test(violation.claim)),
    shots.violations.map((violation) => `${violation.source}:${violation.line ?? ""} ${violation.claim}`).join("\n"),
  );
  const narrationOnly = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace('"Held, with no approval, the transition is blocked."', '"Held, with no approval, the change is refused."')) });
  assert.deepEqual(onlyViolations(narrationOnly, "quote"), []);
});

test("a UI label rename is not kept green by the Rovo prompt or skills text", () => {
  const overlays = new Map();
  for (const file of ["forge/ui/src/Panel.tsx", "forge/ui/src/walkthrough-state.ts", "forge/static/index.html", "forge/src/actions.ts", "forge/src/containment.ts"]) {
    const original = read(file);
    assert.ok(original.includes("Approve release"), `${file} mentions Approve release`);
    overlays.set(file, original.replaceAll("Approve release", "Approve and release"));
  }
  const baseline = verifyFilmQuotes();
  const baselineLabels = baseline.proven.filter((entry) => entry.kind === "label" && entry.claim === "Approve release").length;
  assert.ok(baselineLabels >= 10, `the docs carry the Approve release control label (got ${baselineLabels})`);
  const renamed = verifyFilmQuotes({ overlays });
  assert.equal(renamed.ok, false);
  const labels = onlyViolations(renamed, "label").filter((violation) => violation.claim === "Approve release");
  assert.equal(labels.length, baselineLabels, "every bold Approve release label must fail when the UI and source rename it");
});

test("a panel wording rename turns every double-quoted quote of it red", () => {
  const escalation = "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.";
  const result = verifyFilmQuotes({
    overlays: overlay("forge/src/actions.ts", (text) => text.replaceAll("check whether it shipped", "confirm whether it shipped")),
  });
  assert.equal(result.ok, false);
  const quotes = onlyViolations(result, "quote").filter((violation) => violation.claim === escalation);
  for (const [source, line] of [[DEMO, 187], [DEMO, 229], [SHOTS, 118], [SHOTS, 285], [RECORDING, 341]]) {
    assert.ok(
      quotes.some((violation) => violation.source === source && violation.line === line),
      `expected a quote violation at ${source}:${line}; got ${result.violations.map((violation) => `${violation.source}:${violation.line ?? ""} ${violation.kind} ${violation.claim ?? ""}`).join("\n")}`,
    );
  }
  assert.equal(quotes.length, 5);
});

test("a caption cue on a narration line is checked", () => {
  const result = verifyFilmQuotes({
    overlays: overlay(DEMO, (text) => text.replace('The caption cue reads "16 results still need review."', 'The caption cue reads "16 results now need review."')),
  });
  assert.equal(result.ok, false);
  assert.ok(
    onlyViolations(result, "quote").some((violation) => violation.source === DEMO && violation.line === 71 && violation.claim === "16 results now need review."),
    result.violations.map((violation) => `${violation.source}:${violation.line ?? ""} ${violation.claim}`).join("\n"),
  );
});

test("a quoted string that is only a substring of film-kit copy is rejected", () => {
  const result = verifyFilmQuotes({ overlays: overlay(DEMO, (text) => text.replace('"16 of 151 exchanges change which shipped customers need review."', '"change which shipped customers need review. The 16 are included"')) });
  assert.equal(result.ok, false);
  assert.ok(onlyViolations(result, "quote").some((violation) => violation.source === DEMO && violation.claim === "change which shipped customers need review. The 16 are included"));
});

test("film-kit QA output carries no absolute local path", () => {
  const absoluteLocalPath = /(?<![A-Za-z])[A-Za-z]:[\\/]|\/Users\/|\/home\//;
  for (const sample of [
    "C:\\Users\\owner\\file.json",
    "{\"filename\":\"C:\\\\Users\\\\owner\\\\file.json\"}",
    "/Users/owner/file.json",
    "/home/owner/file.json",
  ]) {
    assert.equal(absoluteLocalPath.test(sample), true, `absolute path pattern catches ${sample}`);
  }
  for (const sample of ["https://example.test/path", "out/cards/S04-question.mp4"]) {
    assert.equal(absoluteLocalPath.test(sample), false, `absolute path pattern ignores ${sample}`);
  }
  const filmKitRoot = path.resolve(repositoryRoot, "..", "film-kit");
  const files = [
    path.join(filmKitRoot, "qa", "check-report.json"),
    path.join(filmKitRoot, "qa", "render-all.log"),
    ...readdirSync(path.join(filmKitRoot, "qa", "ffprobe")).map((entry) => path.join(filmKitRoot, "qa", "ffprobe", entry)),
    ...readdirSync(path.join(filmKitRoot, "gallery", "qa", "ffprobe")).map((entry) => path.join(filmKitRoot, "gallery", "qa", "ffprobe", entry)),
  ];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    assert.equal(absoluteLocalPath.test(text), false, `absolute local path in ${path.relative(filmKitRoot, file)}`);
  }
});

test("stale film-kit check output is rejected", () => {
  const staleLog = "SRT: 64 cues across 14 beats, last frame 6899, peak 2.308 words/s.\n\nPASS: 1525 checks. Outputs, alpha, copy/facts match, holds, SRT and README are consistent.\n";
  const result = verifyFilmQuotes({ overlays: new Map([["../film-kit/qa/check.log", staleLog]]) });
  assert.equal(result.ok, false);
  const qa = onlyViolations(result, "film-qa");
  assert.ok(qa.some((violation) => /does not record PASS: 1472 checks|does not record SRT: 62 cues/.test(violation.message) || /cues/.test(violation.message)));
  assert.ok(qa.some((violation) => /PASS/.test(violation.message)));
});

test("the command exits 1 and lists violations on stale input, and exits 0 on the checked tree", () => {
  const script = fileURLToPath(new URL("./check-film-quotes.mjs", import.meta.url));
  const clean = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /Film quotes checked:/);
  const stale = verifyFilmQuotes({ overlays: overlay(CHECKLIST, (text) => text.replace("**Open source calibration <KEY>**", "**Open source calibration <ID>**")) });
  assert.equal(stale.ok, false);
  assert.ok(onlyViolations(stale, "label").some((violation) => violation.source === CHECKLIST));
});

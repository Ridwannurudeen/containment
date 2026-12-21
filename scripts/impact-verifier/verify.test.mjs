// Tests the offline verifier against real impact record files, made by the
// app's own compiled record builder and its Download and Attach paths.
// Needs the forge build output: run `npm test` (or `npx tsc`) in forge first.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonical, run, sha256, SUPPORTED_FORMAT, verifyRecord } from "./verify.mjs";

const VERIFY = fileURLToPath(new URL("./verify.mjs", import.meta.url));
const forge = new URL("../../forge/", import.meta.url);
const dist = new URL("dist/", forge);
const require = createRequire(new URL("package.json", forge));
const load = (spec) => import(pathToFileURL(require.resolve(spec)).href);

let app;
let dir;
let original;
let corrected;
let shared;
let withEvidence;
const HOSTILE = {
  hash: "a".repeat(64),
  computed: "Computed </pre><script>x</script> & more &amp;lt; \u00b1 \u{1F600}",
  inputs: [{ headline: "Remote <b>", evidence: "</pre></body></html> &gt;" }],
  confirmers: ["fictional-z", "fictional-a"],
};

/** Renders the app's impact record and returns the file its Download (or Attach) produces. */
async function exported({ report, lab, holds, evidence = [], attach = false }) {
  const files = [];
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  URL.createObjectURL = (file) => {
    files.push(file);
    return "blob:fictional";
  };
  URL.revokeObjectURL = () => {};
  try {
    const view = app.render(
      app.React.createElement(app.ImpactRecord, {
        report,
        lab,
        holds,
        evidence,
        ...(attach ? { attach: async (file) => files.push(file) } : {}),
      }),
    );
    app.fireEvent.click(
      view.getByRole("button", { name: attach ? "Attach to this work item" : "Download" }),
    );
    await app.waitFor(() => assert.equal(files.length, 1));
  } finally {
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
    app.cleanup();
  }
  const { name } = files[0];
  assert.match(name, /^impact-record-REF-100G-[0-9a-f]{64}\.html$/);
  return { name, html: await files[0].text() };
}

before(async () => {
  assert.ok(
    existsSync(new URL("forge/ui/src/Impact.js", dist)),
    "The forge build output is missing. Run `npm test` (or `npx tsc`) in forge first.",
  );
  const { JSDOM, VirtualConsole } = await load("jsdom");
  // jsdom does not implement the download link's navigation; keep its notice quiet.
  const quiet = new VirtualConsole();
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://fictional.invalid",
    virtualConsole: quiet,
  });
  class TestResizeObserver {
    constructor(callback) {
      this.callback = callback;
    }
    observe() {
      this.callback([{ contentRect: { width: 600 } }], this);
    }
    unobserve() {}
    disconnect() {}
  }
  Object.defineProperties(globalThis, {
    window: { value: dom.window, configurable: true },
    document: { value: dom.window.document, configurable: true },
    navigator: { value: dom.window.navigator, configurable: true },
    HTMLElement: { value: dom.window.HTMLElement, configurable: true },
    FormData: { value: dom.window.FormData, configurable: true },
    ResizeObserver: { value: TestResizeObserver, configurable: true },
  });
  const React = await load("react");
  const { render, fireEvent, waitFor, cleanup } = await load("@testing-library/react");
  const { ImpactRecord } = await import(new URL("forge/ui/src/Impact.js", dist));
  const record = await import(new URL("forge/ui/src/impact-record.js", dist));
  const engine = await import(new URL("shared/engine.js", dist));
  const { SAMPLES, MASS_V3_CORRECTIONS } = await import(new URL("shared/sample-lab.js", dist));
  const { reportForCalibration } = await import(new URL("forge/src/core.js", dist));
  const { sampleRecords } = await import(new URL("forge/src/service.js", dist));
  app = { React, render, fireEvent, waitFor, cleanup, ImpactRecord, record, engine };

  // The fictional mass-v3 lab as Create seeds it, then the hero correction:
  // the recorded values of GP-BAL01-03 and GP-BAL01-20 exchanged.
  const V3 = SAMPLES["mass-v3"];
  const seeded = () => {
    const lab = V3.lab();
    const records = sampleRecords(V3);
    lab.instruments = records.flatMap(({ kind, data }) => (kind === "instrument" ? [data] : []));
    lab.calibrations = records.flatMap(({ kind, data }) => (kind === "calibration" ? [data] : []));
    return lab;
  };
  const reportOf = (lab) =>
    reportForCalibration(lab, lab.calibrations.find((entry) => entry.id === V3.failureId), "step");
  const labBefore = seeded();
  const labAfter = seeded();
  for (const [id, value] of MASS_V3_CORRECTIONS)
    labAfter.measurements.find((row) => row.id === id).value = value;
  const reportBefore = reportOf(labBefore);
  const reportAfter = reportOf(labAfter);
  assert.notEqual(
    labBefore.measurements.find((row) => row.id === "GP-BAL01-03").value,
    labAfter.measurements.find((row) => row.id === "GP-BAL01-03").value,
  );

  // Containment views as the hero walkthrough leaves them (the shapes
  // ContainmentService returns): GP-26Q4 held by the fictional technician and
  // approved; after the correction that approval is stale and the draft notice
  // for Customer B on GP-26Q2 is withdrawn.
  const revisionBefore = "1".padStart(64, "0");
  const revisionAfter = "2".padStart(64, "0");
  const holdsBefore = reportBefore.lots.map(({ lot }) => ({
    lotId: lot,
    held: lot === "GP-26Q4",
    approved: lot === "GP-26Q4",
    maySign: false,
    ...(lot === "GP-26Q4" ? { gate: "approved", fictionalHolder: true } : {}),
  }));
  const holdsAfter = reportAfter.lots.map(({ lot }) => ({
    lotId: lot,
    held: lot === "GP-26Q4",
    approved: false,
    maySign: false,
    ...(lot === "GP-26Q4" ? { gate: "stale", fictionalHolder: true } : {}),
    ...(lot === "GP-26Q2"
      ? {
          withdrawals: [
            {
              issueId: "20099",
              issueKey: "LAB-99",
              customer: "Fictional Customer B",
              original: { calibrationIssueId: "20011", hash: reportBefore.hash, revision: revisionBefore },
              superseding: { calibrationIssueId: "20011", hash: reportAfter.hash, revision: revisionAfter },
            },
          ],
        }
      : {}),
  }));

  original = await exported({ report: reportBefore, lab: labBefore, holds: holdsBefore });
  corrected = await exported({ report: reportAfter, lab: labAfter, holds: holdsAfter });
  shared = await exported({ report: reportAfter, lab: labAfter, holds: holdsAfter, attach: true });
  withEvidence = await exported({ report: reportBefore, lab: labBefore, holds: holdsBefore, evidence: [HOSTILE] });
  // The hash the app itself computes (WebCrypto over its own canonical text).
  app.expected = {
    original: await record.recordHash(record.impactRecord(reportBefore, "mg", holdsBefore, [])),
    withEvidence: await record.recordHash(record.impactRecord(reportBefore, "mg", holdsBefore, [HOSTILE])),
    corrected: await record.recordHash(record.impactRecord(reportAfter, "mg", holdsAfter, [])),
  };
  dir = mkdtempSync(join(tmpdir(), "impact-verifier-"));
  for (const [file, folder] of [[original, "original"], [corrected, "corrected"], [shared, "shared"], [withEvidence, "evidence"]]) {
    mkdirSync(join(dir, folder));
    file.path = join(dir, folder, file.name);
    writeFileSync(file.path, file.html, "utf8");
  }
});

after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Runs the verifier as a judge would: a separate Node process on files. */
function cli(...paths) {
  const result = spawnSync(process.execPath, [VERIFY, ...paths], { encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** A copy of a real export with its canonical JSON text replaced, escaped as the app escapes. */
function withPayload(html, change, { rehash = false } = {}) {
  const open = '<pre class="canonical">';
  const start = html.indexOf(open) + open.length;
  const close = html.lastIndexOf("</pre>");
  const text = html.slice(start, close).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  const next = change(text);
  const escaped = next.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  let out = html.slice(0, start) + escaped + html.slice(close);
  if (rehash) out = out.replace(sha256(text), sha256(next));
  return { html: out, hash: sha256(next) };
}

/** A copy of a real export whose record is edited and rehashed, so it still passes on its own. */
const edited = (html, change) =>
  withPayload(html, (text) => {
    const record = JSON.parse(text);
    change(record);
    return canonical(record);
  }, { rehash: true }).html;

function save(name, html) {
  const path = join(dir, name);
  writeFileSync(path, html, "utf8");
  return path;
}

const lines = (out, prefix) => out.split("\n").filter((line) => line.startsWith(prefix));

test("the verifier's canonical form is the app's, byte for byte", () => {
  const record = JSON.parse(
    withPayload(corrected.html, (text) => text).html.match(/<pre class="canonical">([^<]*)<\/pre>/)[1]
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
  );
  const tricky = {
    z: 1, Z: 2, a: [3, { "é": "x", e: "</pre>&amp;<script>", "10": null, "9": true }],
    "\u{1F600}": "  \u0007 \"", "": -0, b: undefined, c: [undefined, 1e21, 0.1 + 0.2],
  };
  for (const value of [record, tricky, null, "s", 5, []]) {
    assert.equal(canonical(value), app.record.canonical(value));
    assert.equal(canonical(value), app.engine.canonical(value));
  }
});

test("authentic downloads pass, and the recomputed hash is the one the app computes", () => {
  for (const [file, expected] of [
    [original, app.expected.original],
    [corrected, app.expected.corrected],
  ]) {
    const { code, out } = cli(file.path);
    assert.equal(code, 0, out);
    assert.equal(lines(out, "FAIL").length, 0, out);
    assert.match(out, /Result: PASS/);
    assert.ok(file.name.includes(expected), "the app names the file by its hash");
    assert.ok(out.includes(`matches the stated record evidence hash ${expected}`), out);
    assert.match(out, /The hash in the file name matches\./);
    assert.match(out, new RegExp(`Record format ${SUPPORTED_FORMAT} is supported`));
  }
});

test("a download whose stored evidence holds markup and escapes passes and decodes exactly", () => {
  assert.ok(withEvidence.html.includes("&amp;amp;lt;"), "the export escaped the evidence text");
  const { code, out } = cli(withEvidence.path);
  assert.equal(code, 0, out);
  assert.ok(out.includes(`matches the stated record evidence hash ${app.expected.withEvidence}`), out);
  assert.match(out, /lists 1 stored evidence run\./);
});

test("the copy attached to Jira passes and is reported as listing no stored evidence", () => {
  const { code, out } = cli(shared.path);
  assert.equal(code, 0, out);
  assert.match(out, /lists 0 stored evidence runs\. A copy shared as a Jira attachment always lists none\./);
  assert.ok(!shared.name.includes(app.expected.corrected), "the shared copy has its own hash");
});

test("PASS wording separates internal consistency from who produced the file", () => {
  const { out } = cli(original.path);
  assert.match(out, /internally consistent/);
  assert.match(out, /does not prove who produced the file or when/);
  assert.match(out, /recompute and replace the written hash/);
  assert.doesNotMatch(out, /[\u2013\u2014]/, "no dashes");
  assert.doesNotMatch(out, /\b(authentic|tamper-proof|certified|signed|guarantee[sd]?)\b/i);
});

test("altered JSON fails: the content no longer matches its hash", () => {
  const altered = withPayload(original.html, (text) =>
    text.replace('"customer":"Fictional Customer B"', '"customer":"Fictional Customer X"'),
  );
  assert.ok(altered.html !== original.html, "the payload was altered");
  const { code, out } = cli(save("altered.html", altered.html));
  assert.equal(code, 1);
  assert.match(out, /FAIL  The SHA-256 of the canonical JSON is [0-9a-f]{64}, but the file states/);
  assert.match(out, /Result: FAIL/);
});

test("a mismatched stated hash fails, and so does a file name that carries another hash", () => {
  const stated = original.html.replace(app.expected.original, "0".repeat(64));
  const first = cli(save("stated.html", stated));
  assert.equal(first.code, 1);
  assert.match(first.out, /but the file states 0{64}/);
  const renamed = cli(save(`impact-record-REF-100G-${"1".repeat(64)}.html`, original.html));
  assert.equal(renamed.code, 1);
  assert.match(renamed.out, /The file name carries hash 1{64}/);
  const plain = cli(save("renamed-by-judge.html", original.html));
  assert.equal(plain.code, 0, plain.out);
  assert.match(plain.out, /INFO  The file name carries no record hash/);
});

test("rewriting the JSON and its hash together still passes, as the wording warns", () => {
  const forged = withPayload(
    original.html,
    (text) => text.replace('"customer":"Fictional Customer B"', '"customer":"Fictional Customer X"'),
    { rehash: true },
  );
  const { code, out } = cli(save("rewritten.html", forged.html));
  assert.equal(code, 0, out);
  assert.match(out, /does not prove who produced the file/);
});

test("malformed, ambiguous or foreign documents fail", () => {
  const html = original.html;
  const open = '<pre class="canonical">';
  const payload = html.slice(html.indexOf(open), html.lastIndexOf("</pre>") + 6);
  const cases = {
    truncated: [html.slice(0, Math.floor(html.length * 0.9)), /not closed; the file looks truncated/],
    "missing payload": [html.replace(payload, ""), /No canonical JSON block/],
    "two payloads": [html.replace("<h2>Canonical JSON</h2>", `${payload}<h2>Canonical JSON</h2>`), /Found 2 canonical JSON blocks/],
    "other container form": [html.replace(open, "<pre class='canonical'>"), /not as the export writes it/],
    "script element": [html.replace("</head>", "<script>alert(1)</script></head>"), /contains a script element/],
    "content after payload": [html.replace("</pre></body></html>", "</pre><p>x</p></body></html>"), /Content follows the canonical JSON block/],
    "raw markup in payload": [html.replace(`${open}{"evidence"`, `${open}{"<b>":1,"evidence"`), /markup or an escape the export never writes/],
    "not html": [JSON.stringify({ format: SUPPORTED_FORMAT }), /does not start with <!doctype html>/],
    "two stated hashes": [
      html.replace(
        "<dt>Record evidence hash (SHA-256)</dt>",
        `<dt>Record evidence hash (SHA-256)</dt><dd class="hash">${app.expected.original}</dd><dt>Record evidence hash (SHA-256)</dt>`,
      ),
      /Found 2 stated record evidence hashes/,
    ],
  };
  for (const [name, [text, expected]] of Object.entries(cases)) {
    assert.ok(text !== html, `${name} changes the file`);
    const { code, out } = cli(save(`${name.replace(/ /g, "-")}.html`, text));
    assert.equal(code, 1, `${name}: ${out}`);
    assert.match(out, expected, name);
  }
});

test("JSON that is not in canonical form fails even when its hash matches", () => {
  const cases = {
    "added whitespace": [(text) => JSON.stringify(JSON.parse(text), null, 1), /not in the app's canonical form/],
    "repeated key": [(text) => text.replace('{"evidence"', '{"unit":"g","evidence"'), /not in the app's canonical form/],
    "unsorted keys": [(text) => text.replace(/^\{("evidence":\[\]),("format":"[^"]*")/, "{$2,$1"), /not in the app's canonical form/],
    "not json": [(text) => text.slice(0, -1), /does not parse/],
    "older format": [(text) => text.replace(`"format":"${SUPPORTED_FORMAT}"`, '"format":"asfound-impact-record/1"'), /is not supported/],
    "missing unit": [(text) => text.replace(/,"unit":"mg"\}$/, "}"), /Required fields are missing or malformed: unit/],
    "bad hold": [(text) => text.replace('"approved":true', '"approved":"yes"'), /Required fields are missing or malformed: holds/],
    "extra field": [(text) => text.replace(/^\{/, '{"comment":"x",'), /fields this verifier does not know \(comment\)\. The record format may be newer than this verifier/],
  };
  for (const [name, [change, expected]] of Object.entries(cases)) {
    const changed = withPayload(original.html, change, { rehash: true });
    assert.ok(changed.html !== original.html, `${name} changes the file`);
    const { code, out } = cli(save(`${name.replace(/ /g, "-")}.html`, changed.html));
    assert.equal(code, 1, `${name}: ${out}`);
    assert.match(out, expected, name);
  }
});

test("original against corrected: totals unchanged, Customer B leaves review, approval stale, notice withdrawn", () => {
  const { code, out } = cli(original.path, corrected.path);
  assert.equal(code, 0, out);
  assert.match(out, /Both records passed the checks above/);
  assert.match(out, /Look-back evidence hash changed/);
  assert.match(out, /still conforms: 49 in A, 49 in B \(same\)/);
  assert.match(out, /now fails: 8 in A, 8 in B \(same\)/);
  assert.match(out, /indeterminate: 8 in A, 8 in B \(same\)/);
  assert.match(out, /results needing review: 16 in A, 16 in B \(same\)/);
  assert.match(out, /Totals are unchanged\./);
  assert.match(out, /GP-BAL01-03 \(lot GP-26Q2\): now fails, needs review in A; still conforms, no review in B/);
  assert.match(out, /GP-BAL01-20 \(lot GP-26Q4\): still conforms, no review in A; now fails, needs review in B/);
  assert.match(out, /GP-26Q2: now fails, 1 needing review, customer review \(Fictional Customer B\) in A; still conforms, no result needing review in B/);
  assert.match(out, /GP-26Q4: now fails, 7 needing review, not shipped in A; now fails, 8 needing review, not shipped in B/);
  assert.match(out, /left review: Fictional Customer B\n/);
  assert.match(out, /entered review: none\n/);
  assert.match(out, /stayed in review: Fictional Customer C\n/);
  assert.match(out, /GP-26Q4: approved in A\. In B the approval covers older evidence/);
  assert.match(out, /Notice LAB-99 for Fictional Customer B on GP-26Q2 was withdrawn\./);
  assert.match(out, /original: look-back hash [0-9a-f]{64}, revision 0{63}1 \(the look-back of A\)/);
  assert.match(out, /superseded by: look-back hash [0-9a-f]{64}, revision 0{63}2 \(the look-back of B\)/);
  assert.doesNotMatch(out, /[\u2013\u2014]/);
});

test("the shared copy compares too, naming the withdrawal by its evidence identities only", () => {
  const { code, out } = cli(original.path, shared.path);
  assert.equal(code, 0, out);
  assert.match(out, /left review: Fictional Customer B\n/);
  assert.match(out, /A notice was withdrawn\./);
  assert.doesNotMatch(out, /LAB-99/);
});

test("comparison is skipped when either record fails", () => {
  const altered = withPayload(corrected.html, (text) => text.replace('"unit":"mg"', '"unit":"g"'));
  const { code, out } = cli(original.path, save("bad-corrected.html", altered.html));
  assert.equal(code, 1);
  assert.match(out, /Skipped: compare only records that both pass\./);
  assert.doesNotMatch(out, /left review/);
});

test("usage errors and unreadable files are reported plainly", () => {
  assert.equal(run([]).code, 2);
  assert.equal(run(["a", "b", "c"]).code, 2);
  const missing = cli(join(dir, "no-such-file.html"));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /FAIL  The file could not be read/);
});

test("hostile input with many <pre openers and no > is scanned in linear time", () => {
  for (const unit of ["<pre ", "<pre canonical "]) {
    const html = `<!doctype html>${unit.repeat(Math.ceil(2_000_000 / unit.length))}`;
    const started = performance.now();
    const result = verifyRecord(html, "hostile.html");
    const took = performance.now() - started;
    assert.equal(result.passed, false);
    assert.ok(took < 2000, `${unit.trim()}: ${took} ms`);
  }
});

test("a full download against the shared copy of the same state reports no withdrawal", () => {
  for (const [a, b] of [[corrected, shared], [shared, corrected]]) {
    const { code, out } = cli(a.path, b.path);
    assert.equal(code, 0, out);
    assert.match(out, /Notices withdrawn \(in B, not in A\)\n  none/);
    assert.match(out, /looks like a full download compared with a copy shared as a Jira attachment/);
    assert.match(out, /Totals are unchanged/);
  }
});

test("a changed onset model is named, and different failures stop the per-item comparison", () => {
  const linear = edited(corrected.html, (record) => {
    record.report.policy = "linear";
  });
  const policy = cli(original.path, save("policy-linear.html", linear));
  assert.equal(policy.code, 0, policy.out);
  assert.match(policy.out, /WARNING  The onset model \(policy\) differs: step in A, linear in B\. Changes below may come from this setting/);
  assert.match(policy.out, /carries no lab or site identity/);

  const other = edited(corrected.html, (record) => {
    record.report.failure.instrumentId = "REF-OTHER";
  });
  const failure = cli(original.path, save("other-failure.html", other));
  assert.equal(failure.code, 0, failure.out);
  assert.match(failure.out, /WARNING  The records are about different failures: REF-100G found .* in A, and REF-OTHER found .* in B\./);
  assert.match(failure.out, /comparison is not shown, because the records are about different failures/);
  assert.doesNotMatch(failure.out, /Results that changed|left review|Approvals that went stale/);
});

test("a lot both in customer review and not shipped keeps both statuses, and one-sided holds are reported", () => {
  const changed = edited(original.html, (record) => {
    record.report.held.push("GP-26Q3");
    record.holds = record.holds.filter(({ lotId }) => lotId !== "GP-26Q4");
  });
  const { code, out } = cli(original.path, save("held-q3.html", changed));
  assert.equal(code, 0, out);
  assert.match(out, /GP-26Q3: now fails, \d+ needing review, customer review \(Fictional Customer C\) in A; now fails, \d+ needing review, customer review \(Fictional Customer C\), not shipped in B/);
  assert.match(out, /Other hold changes\n  GP-26Q4: only in A \(held, approved\)/);
});

test("PASS wording says which hash to compare and that the markup is not checked", () => {
  const { out } = cli(original.path);
  assert.match(out, /compare it with the hash this verifier prints on the SHA-256 line, not with the hash shown on the page or in the file name/);
  assert.match(out, /do not open a downloaded file in a browser until you trust its source/);
});

test("deeply nested JSON gives a FAIL line, not a crash", () => {
  const depth = 100_000;
  const deep = withPayload(original.html, () => `{"a":${"[".repeat(depth)}${"]".repeat(depth)}}`, { rehash: true });
  const { code, out } = cli(save("deep.html", deep.html));
  assert.equal(code, 1, out);
  assert.match(out, /FAIL  The canonical JSON could not be checked \(Maximum call stack size exceeded\)/);
  assert.match(out, /What PASS means/);
  assert.doesNotMatch(out, /at .*verify\.mjs/, "no stack trace");
});

test("a byte order mark is noted and ignored; invalid UTF-8 fails", () => {
  const bom = cli(save("bom.html", `\uFEFF${original.html}`));
  assert.equal(bom.code, 0, bom.out);
  assert.match(bom.out, /INFO  The file starts with a byte order mark, which was ignored/);
  const bytes = Buffer.from(original.html, "utf8");
  const at = bytes.indexOf("Fictional Customer B");
  const broken = Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at)]);
  const path = join(dir, "invalid-utf8.html");
  writeFileSync(path, broken);
  const invalid = cli(path);
  assert.equal(invalid.code, 1, invalid.out);
  assert.match(invalid.out, /FAIL  The file is not valid UTF-8 text/);
});

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { adfText, getIssue } from "../src/jira.js";
import { parseFailure } from "../src/request.js";
import { sampleLab } from "../../shared/sample-lab.ts";

const { instruments } = sampleLab();

describe("failure request parsing", () => {
  test("reads the work item wording", () => {
    const result = parseFailure(
      "REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.instrumentId, "REF-100G");
    assert.equal(result.request.asFound, 0.8);
    assert.equal(result.request.asFoundU, 0.1);
  });

  test("accepts +/-, a negative sign, lower case and grams", () => {
    const result = parseFailure(
      "ref-100g fails its check. As found −0.0008 g +/- 0.0001 g",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.ok(Math.abs(result.request.asFound - -0.8) < 1e-9);
    assert.ok(Math.abs(result.request.asFoundU - 0.1) < 1e-9);
  });

  test("the uncertainty takes the value's unit when it has none", () => {
    const result = parseFailure(
      "BAL-01 failed, as-found 0.001 g ± 0.0002",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.ok(Math.abs(result.request.asFoundU - 0.2) < 1e-9);
  });

  test("a lab instrument wins over other hyphenated words before the failure", () => {
    const result = parseFailure(
      "Containment look-back check of BAL-01 failed, as-found 0.10 mg ± 0.05 mg",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.instrumentId, "BAL-01");
  });

  test("an instrument that is not in the lab is reported", () => {
    assert.deepEqual(
      parseFailure(
        "GAUGE-9 failed calibration, as-found 1 mg ± 0.1 mg",
        instruments,
      ),
      { kind: "unknown-instrument", instrumentId: "GAUGE-9" },
    );
  });

  test("a unit that cannot convert is reported", () => {
    assert.deepEqual(
      parseFailure("REF-100G failed, as-found 1 mm ± 0.1 mm", instruments),
      { kind: "bad-unit", unit: "mm", instrumentUnit: "mg" },
    );
  });

  test("ordinary work items do not match", () => {
    assert.deepEqual(parseFailure("Marketing", instruments), { kind: "none" });
    assert.deepEqual(
      parseFailure(
        "BAL-01 passed calibration, as-found 0.1 mg ± 0.1 mg",
        instruments,
      ),
      {
        kind: "unreadable",
        line: "BAL-01 passed calibration, as-found 0.1 mg ± 0.1 mg",
      },
    );
  });

  test("ADF descriptions flatten to one line per paragraph", () => {
    const text = adfText({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Line one" }] },
        { type: "paragraph", content: [{ type: "text", text: "Line two" }] },
      ],
    });
    assert.equal(text, "Line one\nLine two\n");
  });

  test("ordinary work items with on followed by a number do not match", () => {
    assert.deepEqual(parseFailure("Deploy on 3 servers", instruments), {
      kind: "none",
    });
  });

  test("reports a failure clause without an instrument as unreadable", () => {
    const line = "failed calibration, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(line, instruments), {
      kind: "unreadable",
      line,
    });
  });

  test("reports a percentage uncertainty as unreadable", () => {
    const line = "REF-100G failed calibration, as-found +0.80 mg ± 10 %";
    assert.deepEqual(parseFailure(line, instruments), {
      kind: "unreadable",
      line,
    });
  });

  for (const notation of [
    "+0.0008 ± 0.0001 g",
    "(+0.0008 ± 0.0001) g",
    "+800 ± 100 µg",
    "+800 ± 100 μg",
    "+800 ± 100 ug",
  ]) {
    test(`inherits the unit in ${notation}`, () => {
      const line = `REF-100G failed calibration, as-found ${notation}`;
      const result = parseFailure(line, instruments);
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.asFound, 0.8);
      assert.equal(result.request.asFoundU, 0.1);
      assert.equal(result.request.quoted, line);
    });
  }

  for (const sign of ["-", "‐", "‑", "‒", "–", "−", "﹣", "－"]) {
    test(`reads ${sign} as a minus sign`, () => {
      const result = parseFailure(
        `REF-100G failed, as-found ${sign} 0.80 mg ± 0.10 mg`,
        instruments,
      );
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.asFound, -0.8);
    });
  }

  for (const dash of ["—", "―"]) {
    test(`keeps ${dash} as punctuation`, () => {
      const result = parseFailure(
        `REF-100G failed, as-found ${dash} 0.80 mg ± 0.10 mg`,
        instruments,
      );
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.asFound, 0.8);
    });
  }

  for (const wording of [
    "light by 0.80 mg ± 0.10 mg",
    "reads low by 0.80 mg ± 0.10 mg",
    "correction +0.80 mg ± 0.10 mg",
    "0.80 mg ± 0.10 mg (lighter than nominal)",
    "0.80 mg ± 0.10 mg underweight",
    "0.80 mg ± 0.10 mg minus",
  ]) {
    test(`asks about the sign in ${wording}`, () => {
      const quoted = `REF-100G failed calibration, as-found ${wording}`;
      assert.deepEqual(parseFailure(`  ${quoted}  `, instruments), {
        kind: "ambiguous-sign",
        quoted,
      });
    });
  }

  test("a signed value permits ordinary direction words after the clause", () => {
    const quoted =
      "High priority: REF-100G failed, as-found +0.80 mg ± 0.10 mg, over tolerance; under review";
    const result = parseFailure(quoted, instruments);
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.quoted, quoted);
    assert.equal(result.request.asFound, 0.8);
  });

  for (const [notation, unit] of [
    ["1 ± 0.1 mm", "mm"],
    ["+0.80 ± 0.10 ml", "ml"],
    ["+0.80 mg ± 0.10 ppm", "ppm"],
    ["1 constructor ± 0.1 constructor", "constructor"],
    ["+0.80 mg ± 0.10 at k=2", "at"],
  ]) {
    test(`reports the unsupported unit in ${notation}`, () => {
      assert.deepEqual(
        parseFailure(`REF-100G failed, as-found ${notation}`, instruments),
        { kind: "bad-unit", unit, instrumentUnit: "mg" },
      );
    });
  }

  test("unknown instruments and bad units are resolved before the sign", () => {
    assert.deepEqual(
      parseFailure(
        "GAUGE-9 failed, as-found light by 1 mg ± 0.1 mg",
        instruments,
      ),
      { kind: "unknown-instrument", instrumentId: "GAUGE-9" },
    );
    assert.deepEqual(
      parseFailure(
        "REF-100G failed, as-found light by 1 mm ± 0.1 mm",
        instruments,
      ),
      { kind: "bad-unit", unit: "mm", instrumentUnit: "mg" },
    );
  });

  for (const description of [
    "Found during the annual check.",
    "kg scale was not used.",
  ]) {
    test(`a unit-less uncertainty does not consume the description ${description}`, () => {
      const quoted = "REF-100G failed calibration, as-found +0.80 mg ± 0.10";
      const result = parseFailure(`${quoted}\n${description}`, instruments);
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.asFoundU, 0.1);
      assert.equal(result.request.quoted, quoted);
    });
  }

  for (const coverage of ["k = 2", "(k = 2)"]) {
    test(`a unit-less uncertainty permits ${coverage}`, () => {
      const result = parseFailure(
        `REF-100G failed, as-found +0.80 mg ± 0.10 ${coverage}`,
        instruments,
      );
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.asFoundU, 0.1);
    });
  }

  test("asks which of two instruments failed", () => {
    assert.deepEqual(
      parseFailure(
        "During the BAL-01 daily check, REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg",
        instruments,
      ),
      { kind: "ambiguous-instrument", ids: ["BAL-01", "REF-100G"] },
    );
  });

  test("instrument ids after as-found do not make the subject ambiguous", () => {
    const result = parseFailure(
      "REF-100G failed, as-found +0.80 mg ± 0.10 mg; BAL-01 unaffected",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.instrumentId, "REF-100G");
  });

  test("repeated mentions of one instrument are unambiguous", () => {
    const result = parseFailure(
      "REF-100G check: REF-100G failed, as-found +0.80 mg ± 0.10 mg",
      instruments,
    );
    assert.equal(result.kind, "failure");
  });

  for (const prefix of [
    "Failed calibration: REF-100G,",
    "Calibration failure REF-100G,",
  ]) {
    test(`reads the layout ${prefix}`, () => {
      const result = parseFailure(
        `${prefix} as-found +0.80 mg ± 0.10 mg`,
        instruments,
      );
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.instrumentId, "REF-100G");
      assert.equal(result.request.asFound, 0.8);
    });
  }

  test("joins the summary to a later as-found description line", () => {
    const result = parseFailure(
      "REF-100G failed calibration\nAnnual check.\nAs-found +0.80 mg ± 0.10 mg (k = 2)",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.asFound, 0.8);
    assert.equal(
      result.request.quoted,
      "REF-100G failed calibration As-found +0.80 mg ± 0.10 mg (k = 2)",
    );
  });

  test("joins an instrument-only summary to a complete description clause", () => {
    const line = "Failed calibration, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(`REF-100G\n${line}`, instruments), {
      kind: "failure",
      request: {
        instrumentId: "REF-100G",
        asFound: 0.8,
        asFoundU: 0.1,
        quoted: `REF-100G ${line}`,
      },
    });
  });

  test("reports the first description clause without an instrument if joining fails", () => {
    const line = "Failed calibration, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(
      parseFailure(
        `Failed calibration\n  ${line}  \nFailed again, as-found +0.20 mg ± 0.10 mg`,
        instruments,
      ),
      { kind: "unreadable", line },
    );
  });

  test("a clause without an instrument on line zero stays unreadable", () => {
    const line = "Failed calibration, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(`${line}\nREF-100G`, instruments), {
      kind: "unreadable",
      line,
    });
  });

  for (const descriptionLine of [100, 101]) {
    test(`bounds summary joining at description line ${descriptionLine}`, () => {
      const summary = "REF-100G failed calibration";
      const line = "As-found +0.80 mg ± 0.10 mg";
      const result = parseFailure(
        `${summary}\n${"Annual check.\n".repeat(descriptionLine - 1)}${line}`,
        instruments,
      );
      if (descriptionLine === 101) {
        assert.deepEqual(result, { kind: "unreadable", line: summary });
        return;
      }
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.instrumentId, "REF-100G");
      assert.equal(result.request.quoted, `${summary} ${line}`);
    });
  }

  test("tries complete lines before joining summary and description", () => {
    const result = parseFailure(
      "REF-100G failed calibration\nBAL-01 failed, as-found +0.20 mg ± 0.10 mg",
      instruments,
    );
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.instrumentId, "BAL-01");
  });

  test("ignores on followed by a number in an unrelated summary", () => {
    const quoted = "REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg";
    const result = parseFailure(
      `NCR raised on 2 balances\n${quoted}`,
      instruments,
    );
    assert.deepEqual(result, {
      kind: "failure",
      request: {
        instrumentId: "REF-100G",
        asFound: 0.8,
        asFoundU: 0.1,
        quoted,
      },
    });
  });

  test("accepts on followed by a batch count in a failure clause", () => {
    const quoted =
      "REF-100G failed calibration on 5 batches, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(quoted, instruments), {
      kind: "failure",
      request: {
        instrumentId: "REF-100G",
        asFound: 0.8,
        asFoundU: 0.1,
        quoted,
      },
    });
  });

  for (const wording of [
    "REF-100G failed calibration on 2026-09-01 at 100 g, as-found +0.80 mg ± 0.10 mg",
    "REF-100G failed calibration, as-found on 2026-09-01 at 100 g: +0.80 mg ± 0.10 mg",
    "REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg on 2026-09-01 at 100 g",
  ]) {
    test(`reads the date and load in ${wording}`, () => {
      const result = parseFailure(wording, instruments);
      assert.equal(result.kind, "failure");
      if (result.kind !== "failure") return;
      assert.equal(result.request.date, "2026-09-01T00:00:00.000Z");
      assert.equal(result.request.point, 100_000);
      assert.equal(result.request.quoted, wording);
    });
  }

  test("reports a load unit that cannot convert", () => {
    assert.deepEqual(
      parseFailure(
        "REF-100G failed at 100 mm, as-found +0.80 mg ± 0.10 mg",
        instruments,
      ),
      { kind: "bad-unit", unit: "mm", instrumentUnit: "mg" },
    );
  });

  test("reports an invalid written date as unreadable", () => {
    const line = "REF-100G failed on 2026-02-30, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(line, instruments), {
      kind: "unreadable",
      line,
    });
  });

  test("reports a non-ISO written date as unreadable", () => {
    const line =
      "REF-100G failed calibration on 01/09/2026, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(line, instruments), {
      kind: "unreadable",
      line,
    });
  });

  test("reports a dotted non-ISO written date as unreadable", () => {
    const line =
      "REF-100G failed calibration on 1.9.2026, as-found +0.80 mg ± 0.10 mg";
    assert.deepEqual(parseFailure(line, instruments), {
      kind: "unreadable",
      line,
    });
  });

  test("reports incomplete failure wording as unreadable", () => {
    const line = "REF-100G failed calibration";
    assert.deepEqual(parseFailure(`Annual check\n${line}`, instruments), {
      kind: "unreadable",
      line,
    });
  });

  test("keeps a legitimate long paragraph", () => {
    const result = parseFailure(
      `REF-100G failed ${"during the scheduled annual inspection, ".repeat(7)}as-found +0.80 mg ± 0.10 mg`,
      instruments,
    );
    assert.equal(result.kind, "failure");
  });

  test("bounds matching time on repeated failure wording", () => {
    const line = "failed as found ".repeat(2000);
    const start = performance.now();
    const result = parseFailure(line, instruments);
    const elapsed = performance.now() - start;
    assert.deepEqual(result, { kind: "unreadable", line: line.trim() });
    assert.ok(elapsed < 100, `Parsing took ${elapsed} ms`);
  });

  test("bounds matching time on a long summary with many description lines", () => {
    const text = `${"x".repeat(32_000)}${"\nShort line.".repeat(2000)}`;
    const start = performance.now();
    const result = parseFailure(text, instruments);
    const elapsed = performance.now() - start;
    assert.deepEqual(result, { kind: "none" });
    assert.ok(elapsed < 1000, `Parsing took ${elapsed} ms`);
  });

  test("bounds joining time on a 300-character summary and 30,000 clause-like lines", () => {
    const line = "x failed as-found x";
    const text = `${"x".repeat(300)}${`\n${line}`.repeat(30_000)}`;
    const start = performance.now();
    const result = parseFailure(text, instruments);
    const elapsed = performance.now() - start;
    assert.deepEqual(result, { kind: "unreadable", line });
    assert.ok(elapsed < 1000, `Parsing took ${elapsed} ms`);
  });

  test("ADF hardBreak preserves the summary and as-found lines", () => {
    const text = adfText({
      type: "paragraph",
      content: [
        { type: "text", text: "REF-100G failed calibration" },
        { type: "hardBreak" },
        { type: "text", text: "as-found +0.80 mg ± 0.10 mg" },
        { type: "hardBreak" },
        { type: "text", text: "Found during the annual check." },
      ],
    });
    assert.equal(
      text,
      "REF-100G failed calibration\nas-found +0.80 mg ± 0.10 mg\nFound during the annual check.\n",
    );
    const result = parseFailure(text, instruments);
    assert.equal(result.kind, "failure");
    if (result.kind !== "failure") return;
    assert.equal(result.request.asFound, 0.8);
  });

  test("getIssue requests and returns the work item's created date and software space", async () => {
    const created = "2026-09-01T12:34:56.000Z";
    let requestedUrl = "";
    const result = await getIssue(
      async (url) => {
        requestedUrl = String(url);
        return new Response(
          JSON.stringify({
            fields: {
              summary: "REF-100G failed calibration",
              description: "as-found +0.80 mg ± 0.10 mg",
              created,
              project: { id: "10" },
            },
          }),
        );
      },
      "https://jira.example/",
      "test-token",
      "CAL-7",
    );
    assert.equal(
      requestedUrl,
      "https://jira.example/rest/api/3/issue/CAL-7?fields=summary,description,created,status,project&properties=asfound",
    );
    assert.equal(result.ok, true);
    assert.equal(result.created, created);
    assert.equal(result.projectId, "10");
    assert.equal(result.summary, "REF-100G failed calibration");
    assert.equal(result.description, "as-found +0.80 mg ± 0.10 mg");
  });
});

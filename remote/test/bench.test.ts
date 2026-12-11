import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { convert } from "../../shared/units.ts";
import {
  benchSecretFrom,
  createBenchVerifier,
  parseWeightLine,
  signBenchReading,
  virtualReading,
  type BenchReading,
} from "../src/bench.js";

const SECRET = randomBytes(32).toString("hex");
const NOW = 1_800_000_000_000;
const AT = "2026-12-11T12:00:00.000Z";
const CHALLENGE = "6e959e2e-872a-4416-9a57-22cd62594768";
const BRIDGE = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts")
      ? "../../bench-bridge/"
      : "../../../../bench-bridge/",
    import.meta.url,
  ),
);

function signedBody(
  body: string,
  now = NOW,
  nonce = randomBytes(16).toString("hex"),
): string {
  const timestamp = Math.floor(now / 1000);
  const signature = createHmac("sha256", SECRET)
    .update(`AsFoundBench\n${timestamp}\n${nonce}\n${body}`)
    .digest("hex");
  return JSON.stringify({
    body,
    authorization: `AsFoundBench ${timestamp}:${nonce}:${signature}`,
  });
}

function execute(
  args: string[],
  input?: string,
  secret: string | null = SECRET,
) {
  const env = { ...process.env };
  delete env.BENCH_BRIDGE_SECRET;
  delete env.BENCH_BRIDGE_SERIAL;
  if (secret !== null) env.BENCH_BRIDGE_SECRET = secret;
  return spawnSync(process.execPath, [join(BRIDGE, "run.ts"), ...args], {
    env,
    input,
    encoding: "utf8",
    timeout: 5000,
  });
}

const FLAGS = ["--challenge", CHALLENGE, "--at", AT];

describe("bench stable weight parsers", () => {
  test("reads all fictional captures without implying acquired hardware data", () => {
    const fixture: {
      fictional: boolean;
      captures: {
        protocol: "mt-sics" | "generic";
        line: string;
        value: number;
        unit: string;
      }[];
    } = JSON.parse(readFileSync(join(BRIDGE, "captures.json"), "utf8"));
    assert.equal(fixture.fictional, true);
    assert.equal(fixture.captures.length, 8);
    for (const capture of fixture.captures) {
      assert.deepEqual(parseWeightLine(capture.protocol, capture.line), {
        value: capture.value,
        unit: capture.unit,
      });
    }
  });

  test("preserves weight units for shared conversion to the instrument's unit", () => {
    for (const [line, expected] of [
      ["ST, 100000 mg", 100000],
      ["ST, 100 g", 100000],
      ["ST, 0.1 kg", 100000],
      ["ST, 100000000 ug", 100000],
    ] as const) {
      const { value, unit } = parseWeightLine("generic", line);
      assert.equal(convert(value, unit, "mg"), expected);
    }
    assert.deepEqual(parseWeightLine("mt-sics", "S\tS\t- 0.10 mg\t"), {
      value: -0.1,
      unit: "mg",
    });
  });

  test("rejects unstable, overload, multiline, nonfinite and malformed input", () => {
    for (const protocol of ["mt-sics", "generic"] as const) {
      for (const line of [
        "",
        "S D 100 g",
        "S I",
        "S +",
        "S -",
        "US, +100 g",
        "OL, +100 g",
        "ST, +100 g\nST, +200 g",
        "S S 100 g\r\nS S 200 g",
        "ST, NaN mg",
        "ST, Infinity mg",
        "ST, 1e309 mg",
        "S S NaN mg",
        "S S Infinity mg",
        "S S 1e309 mg",
        "ST, --1 mg",
        "S S +-1 mg",
        "ST, .1 mg",
        "S S 1. mg",
        "ST, 1,000 mg",
        "ST, 10 mm",
        "S S 10 MG",
        "ST, 1mg",
        "S S 1 mg extra",
        "ST, 1 mg\n",
        "S S 1 mg\r",
        "ST, 1 mg\u0000",
        "ST, 1\u00a0mg",
        "ST, 1 mg" + " ".repeat(256),
        "S S " + "9".repeat(310) + " g",
      ]) {
        assert.throws(() => parseWeightLine(protocol, line), {
          message: "Invalid bench weight line",
        });
      }
    }
    assert.throws(() => parseWeightLine("generic", "S S 1 g"));
    assert.throws(() => parseWeightLine("mt-sics", "ST, 1 g"));
  });
});

describe("bench reading authentication", () => {
  test("allows an absent secret and validates supplied secrets in UTF-8 bytes", () => {
    assert.equal(benchSecretFrom({}), undefined);
    assert.equal(benchSecretFrom({ BENCH_BRIDGE_SECRET: SECRET }), SECRET);
    assert.equal(
      benchSecretFrom({ BENCH_BRIDGE_SECRET: "é".repeat(16) }),
      "é".repeat(16),
    );
    for (const secret of ["", "private-short-value", "x".repeat(31)]) {
      assert.throws(() => benchSecretFrom({ BENCH_BRIDGE_SECRET: secret }), {
        message: "BENCH_BRIDGE_SECRET must contain at least 32 UTF-8 bytes",
      });
    }
  });

  test("virtual output is deterministic and remains explicitly virtual when signed", () => {
    const reading = virtualReading(CHALLENGE, AT);
    assert.deepEqual(reading, {
      challenge: CHALLENGE,
      instrumentId: "BAL-01",
      referenceId: "REF-B",
      at: AT,
      protocol: "virtual",
      line: "ST, 100000.0 mg",
    });
    assert.deepEqual(virtualReading(CHALLENGE, AT), reading);
    const envelope = signBenchReading(reading, SECRET, NOW);
    assert.deepEqual(createBenchVerifier(SECRET, () => NOW)(envelope), reading);
    assert.throws(() => createBenchVerifier(undefined, () => NOW)(envelope), {
      message: "Invalid bench reading envelope",
    });
  });

  test("accepts authenticated physical protocols and preserves their exact lines", () => {
    for (const [protocol, line] of [
      ["mt-sics", "S S     +100.0001 g"],
      ["generic", "ST, +100000.1 mg"],
    ] as const) {
      const reading: BenchReading = {
        ...virtualReading(CHALLENGE, AT),
        protocol,
        line,
      };
      assert.deepEqual(
        createBenchVerifier(
          SECRET,
          () => NOW,
        )(signBenchReading(reading, SECRET, NOW)),
        reading,
      );
    }
  });

  test("binds every exact body byte, timestamp and nonce to the HMAC", () => {
    const envelope: { body: string; authorization: string } = JSON.parse(
      signBenchReading(virtualReading(CHALLENGE, AT), SECRET, NOW),
    );
    const [scheme, authorization] = envelope.authorization.split(" ");
    const [timestamp, nonce, signature] = authorization.split(":");
    for (const changed of [
      {
        ...envelope,
        body: envelope.body.replace(
          CHALLENGE,
          "11111111-2222-4333-8444-555555555555",
        ),
      },
      { ...envelope, body: ` ${envelope.body}` },
      {
        ...envelope,
        authorization: `${scheme} ${Number(timestamp) - 1}:${nonce}:${signature}`,
      },
      {
        ...envelope,
        authorization: `${scheme} ${timestamp}:${nonce === "0".repeat(32) ? "1".repeat(32) : "0".repeat(32)}:${signature}`,
      },
      {
        ...envelope,
        authorization: `${scheme} ${timestamp}:${nonce}:${"0".repeat(64)}`,
      },
    ]) {
      assert.throws(
        () => createBenchVerifier(SECRET, () => NOW)(JSON.stringify(changed)),
        {
          message: "Invalid bench reading envelope",
        },
      );
    }
    assert.throws(() =>
      createBenchVerifier(
        randomBytes(32).toString("hex"),
        () => NOW,
      )(JSON.stringify(envelope)),
    );
    const body = JSON.stringify(virtualReading(CHALLENGE, AT), null, 2);
    assert.deepEqual(
      createBenchVerifier(SECRET, () => NOW)(signedBody(body)),
      JSON.parse(body),
    );
  });

  test("enforces the inclusive 120-second window and five-second future limit", () => {
    const reading = virtualReading(CHALLENGE, AT);
    for (const offset of [-120000, 5000]) {
      assert.deepEqual(
        createBenchVerifier(
          SECRET,
          () => NOW,
        )(signBenchReading(reading, SECRET, NOW + offset)),
        reading,
      );
    }
    for (const offset of [-121000, 6000]) {
      assert.throws(() =>
        createBenchVerifier(
          SECRET,
          () => NOW,
        )(signBenchReading(reading, SECRET, NOW + offset)),
      );
    }
    assert.throws(() =>
      createBenchVerifier(
        SECRET,
        () => NaN,
      )(signBenchReading(reading, SECRET, NOW)),
    );
    for (const now of [NaN, Infinity, -1000]) {
      assert.throws(() => signBenchReading(reading, SECRET, now));
    }
  });

  test("rejects replay, refuses a full cache without evicting live nonces, and prunes expiry", () => {
    let now = NOW;
    const verify = createBenchVerifier(SECRET, () => now);
    const reading = virtualReading(CHALLENGE, AT);
    const first = signBenchReading(reading, SECRET, now);
    assert.deepEqual(verify(first), reading);
    assert.throws(() => verify(first));
    for (let i = 1; i < 2048; i++)
      verify(signBenchReading(reading, SECRET, now));
    assert.throws(() => verify(signBenchReading(reading, SECRET, now)));
    assert.throws(() => verify(first));
    now += 120000;
    assert.throws(() => verify(signBenchReading(reading, SECRET, now)));
    assert.throws(() => verify(first));
    now += 1000;
    assert.deepEqual(verify(signBenchReading(reading, SECRET, now)), reading);
  });

  test("requires exact bounded envelope and reading fields with valid dates and identifiers", () => {
    const reading = virtualReading(CHALLENGE, AT);
    const { referenceId: omitted, ...missingReference } = reading;
    assert.equal(omitted, "REF-B");
    for (const malformed of [
      null,
      [],
      "private input",
      123,
      missingReference,
      { ...reading, extra: "private-value" },
      { ...reading, challenge: "not-a-uuid" },
      { ...reading, challenge: CHALLENGE + "\n" },
      { ...reading, instrumentId: "" },
      { ...reading, instrumentId: "a".repeat(65) },
      { ...reading, referenceId: "REF B" },
      { ...reading, at: "2026-02-30T12:00:00.000Z" },
      { ...reading, at: "2026-12-11" },
      { ...reading, at: "2026-12-11T12:00:00+01:00" },
      { ...reading, at: "2026-12-11T12:00:00.000Z\n" },
      { ...reading, protocol: "serial" },
      { ...reading, line: "ST, 100000.1 mg" },
      { ...reading, referenceId: "REF-OTHER" },
      { ...reading, protocol: "generic", line: "US, 100 g" },
      { ...reading, protocol: "mt-sics", line: "S S 1e309 mg" },
      { ...reading, protocol: "generic", line: "ST, 1 mg\nST, 2 mg" },
      { ...reading, protocol: "generic", line: "x".repeat(257) },
    ]) {
      assert.throws(
        () =>
          createBenchVerifier(
            SECRET,
            () => NOW,
          )(signedBody(JSON.stringify(malformed))),
        {
          message: "Invalid bench reading envelope",
        },
      );
      assert.throws(() =>
        signBenchReading(malformed as BenchReading, SECRET, NOW),
      );
    }
    const signed = signBenchReading(reading, SECRET, NOW);
    const envelope: { body: string; authorization: string } =
      JSON.parse(signed);
    for (const malformed of [
      "not JSON: private-value",
      "x".repeat(4097),
      "null",
      "[]",
      "{}",
      JSON.stringify({ ...envelope, extra: "private-value" }),
      JSON.stringify({ ...envelope, body: reading }),
      JSON.stringify({ ...envelope, body: "x".repeat(2049) }),
      JSON.stringify({
        ...envelope,
        authorization: envelope.authorization + "\n",
      }),
      signedBody("not JSON: private-value"),
    ]) {
      assert.throws(() => createBenchVerifier(SECRET, () => NOW)(malformed), {
        message: "Invalid bench reading envelope",
      });
    }
    assert.doesNotThrow(() =>
      virtualReading(CHALLENGE, "2024-02-29T12:00:00Z"),
    );
    assert.throws(() => virtualReading(CHALLENGE, "2025-02-29T12:00:00Z"));
  });
});

describe("standalone local bench CLI", () => {
  test("defaults to signed virtual output and succeeds with a real process exit code", () => {
    const result = execute(FLAGS);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout.trim().split("\n").length, 1);
    assert.equal(result.stdout.includes(SECRET), false);
    assert.deepEqual(
      createBenchVerifier(SECRET)(result.stdout.trim()),
      virtualReading(CHALLENGE, AT),
    );
  });

  test("signs a captured argument or one stdin line with a terminal CRLF", () => {
    for (const [args, input, protocol, line] of [
      [
        [...FLAGS, "--protocol", "mt-sics", "--line", "S S     100.0000 g"],
        undefined,
        "mt-sics",
        "S S     100.0000 g",
      ],
      [
        [...FLAGS, "--protocol", "generic"],
        "ST, +100000.0 mg\r\n",
        "generic",
        "ST, +100000.0 mg",
      ],
    ] as const) {
      const result = execute([...args], input);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(createBenchVerifier(SECRET)(result.stdout.trim()), {
        ...virtualReading(CHALLENGE, AT),
        protocol,
        line,
      });
    }
  });

  test("exits nonzero on missing secrets or invalid flags without printing supplied values", () => {
    const absent = execute(FLAGS, undefined, null);
    assert.equal(absent.status, 1);
    assert.equal(absent.stdout, "");
    for (const [args, input, secret] of [
      [FLAGS, undefined, "private-short-value"],
      [[], undefined, SECRET],
      [[...FLAGS, "--unknown-private-value"], undefined, SECRET],
      [[...FLAGS, "unexpected-private-value"], undefined, SECRET],
      [[...FLAGS, "--protocol", "serial-private-value"], undefined, SECRET],
      [["--challenge", "private-value", "--at", AT], undefined, SECRET],
      [[...FLAGS, "--at", "2026-02-30T12:00:00.000Z"], undefined, SECRET],
      [[...FLAGS, "--line", "ST, 1 mg"], undefined, SECRET],
      [[...FLAGS, "--line", ""], undefined, SECRET],
      [[...FLAGS, "--challenge", CHALLENGE], undefined, SECRET],
      [[...FLAGS, "--protocol", "generic"], "ST, 1 mg\nST, 2 mg\n", SECRET],
      [[...FLAGS, "--protocol", "generic"], "x".repeat(259), SECRET],
      [
        [...FLAGS, "--protocol", "mt-sics", "--line", "S D 1 g"],
        undefined,
        SECRET,
      ],
      [
        [
          ...FLAGS,
          "--protocol",
          "generic",
          "--instrument-id",
          "private bad id",
          "--line",
          "ST, 1 g",
        ],
        undefined,
        SECRET,
      ],
    ] as const) {
      const result = execute([...args], input, secret);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^Invalid bench bridge input\./);
      assert.equal(result.stderr.includes("private"), false);
      assert.equal(result.stderr.includes(secret), false);
    }
  });
});

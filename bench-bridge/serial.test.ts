import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { duplexPair } from "node:stream";
import { afterEach, describe, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createBenchVerifier,
  parseWeightLine,
  signBenchReading,
  virtualReading,
} from "../remote/src/bench.ts";
import {
  openSerialPort,
  readStableLine,
  serialReading,
  serialSettings,
  type SerialPort,
} from "./serial.ts";

const SECRET = randomBytes(32).toString("hex");
const CHALLENGE = "6e959e2e-872a-4416-9a57-22cd62594768";
const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const RUN = fileURLToPath(new URL("./run.ts", import.meta.url));
const captures = (
  JSON.parse(
    readFileSync(new URL("./captures.json", import.meta.url), "utf8"),
  ) as {
    captures: {
      protocol: "mt-sics" | "generic";
      line: string;
      value: number;
      unit: string;
    }[];
  }
).captures;

function fakePort() {
  const [duplex, balance] = duplexPair();
  const received: string[] = [];
  const log: string[] = [];
  balance.on("data", (chunk: Buffer) => {
    received.push(chunk.toString("latin1"));
    log.push(`write ${chunk.toString("latin1")}`);
  });
  const port = Object.assign(duplex, {
    flush(callback: (error: Error | null) => void) {
      log.push("flush");
      setImmediate(() => callback(null));
    },
    close(callback: (error: Error | null) => void) {
      log.push("close");
      setImmediate(() => callback(null));
    },
  }) satisfies SerialPort;
  return { port, balance, received, log };
}

async function closedOnce(fake: ReturnType<typeof fakePort>): Promise<void> {
  await settle();
  assert.deepEqual(
    fake.log.filter((entry) => entry === "close"),
    ["close"],
  );
  await settle();
  assert.equal(fake.port.destroyed, true);
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

afterEach(() => mock.timers.reset());

describe("serial settings", () => {
  test("defaults to MT-SICS 9600 8N1 without flow control and a 5 s timeout", () => {
    assert.deepEqual(serialSettings({ port: "COM3" }, "win32"), {
      path: "COM3",
      baudRate: 9600,
      dataBits: 8,
      parity: "none",
      stopBits: 1,
      xon: false,
      xoff: false,
      timeoutMs: 5000,
    });
    assert.deepEqual(
      serialSettings(
        {
          port: "/dev/ttyUSB0",
          baud: "19200",
          dataBits: "7",
          parity: "even",
          stopBits: "2",
          handshake: "xon-xoff",
          timeoutMs: "250",
        },
        "linux",
      ),
      {
        path: "/dev/ttyUSB0",
        baudRate: 19200,
        dataBits: 7,
        parity: "even",
        stopBits: 2,
        xon: true,
        xoff: true,
        timeoutMs: 250,
      },
    );
    for (const port of ["/dev/ttyACM12", "/dev/ttyS0"])
      assert.equal(serialSettings({ port }, "linux").path, port);
    assert.equal(serialSettings({ port: "COM255" }, "win32").path, "COM255");
  });

  test("refuses ports outside the allowlist and unenumerated settings", () => {
    for (const [port, platform] of [
      [undefined, "win32"],
      ["COM0", "win32"],
      ["COM256", "win32"],
      ["COM03", "win32"],
      ["com3", "win32"],
      ["\\\\.\\COM3", "win32"],
      ["/dev/ttyUSB0", "win32"],
      ["COM3", "linux"],
      ["/dev/sda", "linux"],
      ["/dev/ttyUSB", "linux"],
      ["/dev/ttyUSB0/../sda", "linux"],
      ["/etc/passwd", "linux"],
      ["/dev/ttyUSB0", "darwin"],
    ] as const)
      assert.throws(() => serialSettings({ port }, platform), /serial/i);
    for (const extra of [
      { baud: "9601" },
      { baud: "9600.0" },
      { baud: "0x2580" },
      { dataBits: "6" },
      { parity: "mark" },
      { stopBits: "1.5" },
      { handshake: "rts-cts" },
      { timeoutMs: "99" },
      { timeoutMs: "60001" },
      { timeoutMs: "1e3" },
    ])
      assert.throws(
        () => serialSettings({ port: "COM3", ...extra }, "win32"),
        /serial/i,
      );
  });
});

describe(
  "serial stable-weight transport over a fake port",
  { timeout: 5000 },
  () => {
    test("requests S and parses every recorded MT-SICS capture", async () => {
      for (const capture of captures.filter((c) => c.protocol === "mt-sics")) {
        const { port, balance, received } = fakePort();
        const line = readStableLine(port, "mt-sics", 1000);
        await settle();
        assert.equal(received.join(""), "S\r\n");
        balance.write(`${capture.line}\r\n`);
        assert.equal(await line, capture.line);
        assert.deepEqual(parseWeightLine("mt-sics", await line), {
          value: capture.value,
          unit: capture.unit,
        });
        await settle();
        assert.equal(port.destroyed, true);
      }
    });

    test("listens without a request and parses every recorded generic capture", async () => {
      for (const capture of captures.filter((c) => c.protocol === "generic")) {
        const { port, balance, received } = fakePort();
        const line = readStableLine(port, "generic", 1000);
        await settle();
        balance.write(`US, 0.0 g\n${capture.line}\n`);
        assert.equal(await line, capture.line);
        assert.equal(received.join(""), "");
        await settle();
        assert.equal(port.destroyed, true);
      }
    });

    test("reassembles split lines and split CRLF, skipping leading blank lines", async () => {
      const { port, balance } = fakePort();
      const line = readStableLine(port, "mt-sics", 1000);
      await settle();
      for (const chunk of [
        "\r\n",
        "S S  ",
        "   100.0",
        "000 g\r",
        "\nS S 1 g\r\n",
      ]) {
        balance.write(chunk);
        await settle();
      }
      assert.equal(await line, "S S     100.0000 g");
    });

    test("takes the first of several lines in one chunk and skips unstable generic output", async () => {
      const mt = fakePort();
      const first = readStableLine(mt.port, "mt-sics", 1000);
      await settle();
      mt.balance.write("S S 1.0 g\r\nS S 2.0 g\r\n");
      assert.equal(await first, "S S 1.0 g");

      const generic = fakePort();
      const stable = readStableLine(generic.port, "generic", 1000);
      await settle();
      generic.balance.write("US, +99999.7 mg\r\nUS, +100000.3 mg\r\n");
      await settle();
      generic.balance.write("ST, +100000.0 mg\r\n");
      assert.equal(await stable, "ST, +100000.0 mg");
    });

    test("refuses unstable, overload, error and garbage replies without retrying", async () => {
      for (const [protocol, reply] of [
        ["mt-sics", "S I"],
        ["mt-sics", "S D     100.0000 g"],
        ["mt-sics", "S +"],
        ["mt-sics", "S -"],
        ["mt-sics", "ES"],
        ["mt-sics", "ET"],
        ["mt-sics", "EL"],
        ["mt-sics", "S S     1e2 g"],
        ["mt-sics", "S S     100.0000 lb"],
        ["mt-sics", "\u0000ÿ garbage"],
        ["generic", "OL, +999999 mg"],
        ["generic", "ST, +100000.0"],
        ["generic", "garbage"],
      ] as const) {
        const { port, balance, received } = fakePort();
        const line = readStableLine(port, protocol, 1000);
        await settle();
        balance.write(
          Buffer.from(
            `${protocol === "generic" ? "US, 0.0 g\r\n" : ""}${reply}\r\nS S 1.0 g\r\nST, 1.0 g\r\n`,
            "latin1",
          ),
        );
        await assert.rejects(line, /serial/i);
        await settle();
        assert.equal(received.join(""), protocol === "mt-sics" ? "S\r\n" : "");
        await settle();
        assert.equal(port.destroyed, true);
      }
    });

    test("refuses an over-long unterminated line", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const { port, balance } = fakePort();
      const line = readStableLine(port, "generic", 1000);
      await settle();
      balance.write("ST, " + "1".repeat(255));
      await assert.rejects(line, /serial/i);
      await settle();
      assert.equal(port.destroyed, true);
    });

    test("times out on silence and on endless unstable output", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const silent = fakePort();
      const quiet = readStableLine(silent.port, "mt-sics", 250);
      await settle();
      mock.timers.tick(249);
      await settle();
      assert.equal(silent.port.destroyed, false);
      mock.timers.tick(1);
      await assert.rejects(quiet, /serial/i);
      await settle();
      assert.equal(silent.port.destroyed, true);

      const drifting = fakePort();
      const unstable = readStableLine(drifting.port, "generic", 250);
      await settle();
      for (let i = 0; i < 5; i++) {
        drifting.balance.write("US, +100000.4 mg\r\n");
        await settle();
        mock.timers.tick(50);
      }
      await assert.rejects(unstable, /serial/i);
      await settle();
      assert.equal(drifting.port.destroyed, true);
    });

    test("refuses end, close and error disconnects and a partial line before them", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const ended = fakePort();
      const end = readStableLine(ended.port, "generic", 1000);
      await settle();
      ended.balance.end("ST, +100000.0 mg");
      await assert.rejects(end, /serial/i);

      const closed = fakePort();
      const close = readStableLine(closed.port, "mt-sics", 1000);
      await settle();
      closed.port.destroy();
      await assert.rejects(close, /serial/i);

      const failed = fakePort();
      const error = readStableLine(failed.port, "mt-sics", 1000);
      await settle();
      failed.port.destroy(new Error("private OS detail"));
      await assert.rejects(error, (e: Error) => {
        assert.match(e.message, /serial/i);
        assert.equal(e.message.includes("private"), false);
        return true;
      });
    });

    test("refuses a failed request write", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const { port } = fakePort();
      port._write = (_chunk, _encoding, callback) =>
        callback(new Error("private write failure"));
      await assert.rejects(readStableLine(port, "mt-sics", 1000), /serial/i);
      await settle();
      assert.equal(port.destroyed, true);
    });

    test("closes the OS port once after success, refusal, timeout and disconnect", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const success = fakePort();
      const ok = readStableLine(success.port, "mt-sics", 1000);
      await settle();
      success.balance.write("S S 1.0 g\r\n");
      assert.equal(await ok, "S S 1.0 g");
      await closedOnce(success);

      const refused = fakePort();
      const bad = readStableLine(refused.port, "mt-sics", 1000);
      await settle();
      refused.balance.write("S I\r\n");
      await assert.rejects(bad, /serial/i);
      await closedOnce(refused);

      const silent = fakePort();
      const quiet = readStableLine(silent.port, "mt-sics", 250);
      await settle();
      mock.timers.tick(250);
      await assert.rejects(quiet, /serial/i);
      await closedOnce(silent);

      const lost = fakePort();
      const gone = readStableLine(lost.port, "generic", 1000);
      await settle();
      lost.port.destroy(new Error("private OS detail"));
      await assert.rejects(gone, /serial/i);
      await closedOnce(lost);
    });

    test("flushes and discards stale input before the request", async () => {
      const mt = fakePort();
      mt.balance.write("S S    +999.0 g\r\nS S 5");
      await settle();
      const fresh = readStableLine(mt.port, "mt-sics", 1000);
      await settle();
      assert.deepEqual(mt.log.slice(0, 2), ["flush", "write S\r\n"]);
      mt.balance.write("S S     100.0000 g\r\n");
      assert.equal(await fresh, "S S     100.0000 g");

      const generic = fakePort();
      generic.balance.write("ST, +999.0 g\r\n");
      await settle();
      const stable = readStableLine(generic.port, "generic", 1000);
      await settle();
      generic.balance.write("ST, +998.0 g\r\nST, +100000.0 mg\r\n");
      assert.equal(await stable, "ST, +100000.0 mg");
      assert.equal(generic.log[0], "flush");
    });

    test("refuses a failed flush without sending the request", async () => {
      mock.timers.enable({ apis: ["setTimeout"] });
      const fake = fakePort();
      fake.port.flush = (callback) =>
        setImmediate(() => callback(new Error("private flush failure")));
      await assert.rejects(
        readStableLine(fake.port, "mt-sics", 1000),
        /serial/i,
      );
      await closedOnce(fake);
      assert.deepEqual(fake.received, []);
    });
  },
);

describe("serial readings are signed exactly like the virtual path", () => {
  test("stamps acquisition time and verifies through the unchanged remote verifier", async () => {
    const { port, balance } = fakePort();
    let clock = NOW;
    const reading = serialReading(
      async () => port,
      {
        challenge: CHALLENGE,
        instrumentId: "BAL-01",
        referenceId: "REF-B",
        protocol: "mt-sics",
        timeoutMs: 1000,
      },
      () => clock,
    );
    await settle();
    clock = NOW + 1234;
    balance.write("S S    +100000.1 mg\r\n");
    const expected = {
      challenge: CHALLENGE,
      instrumentId: "BAL-01",
      referenceId: "REF-B",
      at: "2026-12-11T12:00:01.234Z",
      protocol: "mt-sics",
      line: "S S    +100000.1 mg",
    };
    assert.deepEqual(await reading, expected);
    const envelope = signBenchReading(await reading, SECRET, NOW + 2000);
    assert.deepEqual(
      createBenchVerifier(SECRET, () => NOW + 3000)(envelope),
      expected,
    );
  });

  test("refuses invalid identifiers before opening the port", async () => {
    for (const ids of [
      { challenge: "not-a-uuid", instrumentId: "BAL-01", referenceId: "REF-B" },
      { challenge: CHALLENGE, instrumentId: "bad id", referenceId: "REF-B" },
      { challenge: CHALLENGE, instrumentId: "BAL-01", referenceId: "" },
    ]) {
      let opened = 0;
      await assert.rejects(
        serialReading(
          async () => {
            opened++;
            return fakePort().port;
          },
          { ...ids, protocol: "mt-sics", timeoutMs: 1000 },
        ),
        /serial/i,
      );
      assert.equal(opened, 0);
    }
  });
});

describe("serial opt-in on the bridge CLI", () => {
  const missing = process.platform === "win32" ? "COM254" : "/dev/ttyUSB254";

  function execute(args: string[], extraEnv: Record<string, string> = {}) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.BENCH_BRIDGE_SERIAL;
    Object.assign(env, extraEnv, { BENCH_BRIDGE_SECRET: SECRET });
    return spawnSync(process.execPath, [RUN, ...args], {
      env,
      encoding: "utf8",
      timeout: 20000,
    });
  }

  test("refuses serial combined with virtual, a line, a timestamp or bad settings", () => {
    const base = ["--challenge", CHALLENGE];
    for (const args of [
      [...base, "--serial", missing, "--protocol", "virtual"],
      [...base, "--serial", missing, "--line", "S S 1.0 g"],
      [...base, "--serial", missing, "--at", "2026-12-11T12:00:00.000Z"],
      [...base, "--serial", "/private/not-a-port"],
      [...base, "--serial", missing, "--baud", "9601"],
      [...base, "--baud", "9600"],
    ]) {
      const result = execute(args);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^Invalid bench bridge input\./);
      assert.equal(result.stderr.includes("private"), false);
    }
  });

  test("an empty BENCH_BRIDGE_SERIAL leaves the virtual default in place", () => {
    const AT = "2026-12-11T12:00:00.000Z";
    const result = execute(["--challenge", CHALLENGE, "--at", AT], {
      BENCH_BRIDGE_SERIAL: "",
    });
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(
      createBenchVerifier(SECRET)(result.stdout.trim()),
      virtualReading(CHALLENGE, AT),
    );
  });

  test("the installed driver reaches the OS and is refused for a missing port", async () => {
    await assert.rejects(
      openSerialPort(serialSettings({ port: missing })),
      (error: Error) => {
        assert.notEqual(
          (error as { code?: string }).code,
          "ERR_MODULE_NOT_FOUND",
        );
        assert.match(
          error.message,
          process.platform === "win32"
            ? /^Opening COM254: File not found$/
            : /No such file or directory, cannot open \/dev\/ttyUSB254/,
        );
        return true;
      },
    );
  });

  test("a missing port fails closed by flag or environment without echoing it", () => {
    for (const [args, env] of [
      [["--challenge", CHALLENGE, "--serial", missing], {}],
      [["--challenge", CHALLENGE], { BENCH_BRIDGE_SERIAL: missing }],
    ] as const) {
      const result = execute([...args], env);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /^Invalid bench bridge input\./);
      assert.equal(result.stderr.includes(missing), false);
    }
  });
});

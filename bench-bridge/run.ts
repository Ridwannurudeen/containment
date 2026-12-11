import { parseArgs } from "node:util";
import {
  benchSecretFrom,
  signBenchReading,
  virtualReading,
  type BenchReading,
} from "../remote/src/bench.ts";
import { openSerialPort, serialReading, serialSettings } from "./serial.ts";

async function stdinLine(): Promise<string> {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    if (typeof chunk !== "string") throw new Error("invalid input");
    input += chunk;
    if (Buffer.byteLength(input, "utf8") > 258)
      throw new Error("input too large");
  }
  return input.replace(/\r?\n$/, "");
}

try {
  const secret = benchSecretFrom(process.env);
  if (!secret) throw new Error("missing signing secret");
  const { values, tokens } = parseArgs({
    strict: true,
    allowPositionals: false,
    tokens: true,
    options: {
      challenge: { type: "string" },
      at: { type: "string" },
      protocol: { type: "string" },
      "instrument-id": { type: "string" },
      "reference-id": { type: "string" },
      line: { type: "string" },
      serial: { type: "string" },
      baud: { type: "string" },
      "data-bits": { type: "string" },
      parity: { type: "string" },
      "stop-bits": { type: "string" },
      handshake: { type: "string" },
      "timeout-ms": { type: "string" },
    },
  });
  const supplied = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") throw new Error("invalid flags");
    if (supplied.has(token.name)) throw new Error("duplicate flag");
    supplied.add(token.name);
  }
  const serial =
    values.serial ?? (process.env.BENCH_BRIDGE_SERIAL || undefined);
  const protocol = values.protocol ?? (serial ? "mt-sics" : "virtual");
  let reading: BenchReading;
  if (serial !== undefined) {
    if (
      !values.challenge ||
      values.at !== undefined ||
      values.line !== undefined ||
      (protocol !== "mt-sics" && protocol !== "generic")
    )
      throw new Error("invalid serial flags");
    const settings = serialSettings({
      port: serial,
      baud: values.baud,
      dataBits: values["data-bits"],
      parity: values.parity,
      stopBits: values["stop-bits"],
      handshake: values.handshake,
      timeoutMs: values["timeout-ms"],
    });
    reading = await serialReading(() => openSerialPort(settings), {
      challenge: values.challenge,
      instrumentId: values["instrument-id"] ?? "BAL-01",
      referenceId: values["reference-id"] ?? "REF-B",
      protocol,
      timeoutMs: settings.timeoutMs,
    });
  } else if (
    [
      "baud",
      "data-bits",
      "parity",
      "stop-bits",
      "handshake",
      "timeout-ms",
    ].some((name) => supplied.has(name)) ||
    !values.challenge ||
    !values.at
  ) {
    throw new Error("missing flags");
  } else if (protocol === "virtual") {
    if (
      values.line !== undefined ||
      values["instrument-id"] !== undefined ||
      values["reference-id"] !== undefined
    )
      throw new Error("virtual input is fixed");
    reading = virtualReading(values.challenge, values.at);
  } else if (protocol === "mt-sics" || protocol === "generic") {
    reading = {
      challenge: values.challenge,
      instrumentId: values["instrument-id"] ?? "BAL-01",
      referenceId: values["reference-id"] ?? "REF-B",
      at: values.at,
      protocol,
      line: values.line ?? (await stdinLine()),
    };
  } else {
    throw new Error("invalid protocol");
  }
  process.stdout.write(`${signBenchReading(reading, secret)}\n`);
} catch {
  process.stderr.write(
    "Invalid bench bridge input. Set BENCH_BRIDGE_SECRET (at least 32 UTF-8 bytes); use --challenge UUID --at UTC-ISO [--protocol virtual|mt-sics|generic] [--instrument-id ID --reference-id ID] [--line 'stable weight line']. Captured lines may be supplied on stdin. Serial: --challenge UUID --serial COMn|/dev/ttyUSBn (or BENCH_BRIDGE_SERIAL) [--protocol mt-sics|generic] [--baud N --data-bits 7|8 --parity none|even|odd --stop-bits 1|2 --handshake none|xon-xoff --timeout-ms N].\n",
  );
  process.exitCode = 1;
}

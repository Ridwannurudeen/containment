import { parseArgs } from "node:util";
import {
  benchSecretFrom,
  signBenchReading,
  virtualReading,
  type BenchReading,
} from "../remote/src/bench.ts";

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
      protocol: { type: "string", default: "virtual" },
      "instrument-id": { type: "string" },
      "reference-id": { type: "string" },
      line: { type: "string" },
    },
  });
  const supplied = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option") throw new Error("invalid flags");
    if (supplied.has(token.name)) throw new Error("duplicate flag");
    supplied.add(token.name);
  }
  if (!values.challenge || !values.at) throw new Error("missing flags");
  let reading: BenchReading;
  if (values.protocol === "virtual") {
    if (
      values.line !== undefined ||
      values["instrument-id"] !== undefined ||
      values["reference-id"] !== undefined
    )
      throw new Error("virtual input is fixed");
    reading = virtualReading(values.challenge, values.at);
  } else if (values.protocol === "mt-sics" || values.protocol === "generic") {
    reading = {
      challenge: values.challenge,
      instrumentId: values["instrument-id"] ?? "BAL-01",
      referenceId: values["reference-id"] ?? "REF-B",
      at: values.at,
      protocol: values.protocol,
      line: values.line ?? (await stdinLine()),
    };
  } else {
    throw new Error("invalid protocol");
  }
  process.stdout.write(`${signBenchReading(reading, secret)}\n`);
} catch {
  process.stderr.write(
    "Invalid bench bridge input. Set BENCH_BRIDGE_SECRET (at least 32 UTF-8 bytes); use --challenge UUID --at UTC-ISO [--protocol virtual|mt-sics|generic] [--instrument-id ID --reference-id ID] [--line 'stable weight line']. Captured lines may be supplied on stdin.\n",
  );
  process.exitCode = 1;
}

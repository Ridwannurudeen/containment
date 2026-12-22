import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface BenchReading {
  challenge: string;
  instrumentId: string;
  referenceId: string;
  at: string;
  protocol: "virtual" | "mt-sics" | "generic";
  line: string;
}

const MAX_AGE_SECONDS = 120;
const MAX_NONCES = 2048;
const MAX_LINE_BYTES = 256;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const VIRTUAL_LINE = "ST, 100000.0 mg";
const READING_KEYS = [
  "challenge",
  "instrumentId",
  "referenceId",
  "at",
  "protocol",
  "line",
];

export function parseWeightLine(
  protocol: "mt-sics" | "generic",
  line: string,
): { value: number; unit: string } {
  if (
    typeof line !== "string" ||
    Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES ||
    /[\r\n]/.test(line)
  )
    throw new Error("Invalid bench weight line");
  const pattern =
    protocol === "mt-sics"
      ? /^S[ \t]+S[ \t]+([+-]?[ \t]*\d+(?:\.\d+)?)[ \t]+(mg|g|kg|ug)[ \t]*$/
      : protocol === "generic"
        ? /^ST,[ \t]*([+-]?[ \t]*\d+(?:\.\d+)?)[ \t]+(mg|g|kg|ug)[ \t]*$/
        : undefined;
  const match = pattern?.exec(line);
  if (!match) throw new Error("Invalid bench weight line");
  const value = Number(match[1].replace(/[ \t]/g, ""));
  if (!Number.isFinite(value)) throw new Error("Invalid bench weight line");
  return { value, unit: match[2] };
}

function exactObject(
  input: unknown,
  keys: string[],
): input is Record<string, unknown> {
  return (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    Object.keys(input).length === keys.length &&
    Object.keys(input).every((key) => keys.includes(key))
  );
}

function readingFrom(input: unknown): BenchReading {
  if (
    !exactObject(input, READING_KEYS) ||
    typeof input.challenge !== "string" ||
    !UUID.test(input.challenge) ||
    typeof input.instrumentId !== "string" ||
    !ID.test(input.instrumentId) ||
    typeof input.referenceId !== "string" ||
    !ID.test(input.referenceId) ||
    typeof input.at !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input.at) ||
    !Number.isFinite(Date.parse(input.at)) ||
    new Date(input.at).toISOString() !==
      (input.at.length === 20 ? input.at.replace(/Z$/, ".000Z") : input.at) ||
    typeof input.line !== "string" ||
    (input.protocol !== "virtual" &&
      input.protocol !== "mt-sics" &&
      input.protocol !== "generic")
  )
    throw new Error("Invalid bench reading");
  if (input.protocol === "virtual") {
    if (
      input.instrumentId !== "BAL-01" ||
      input.referenceId !== "REF-B" ||
      input.line !== VIRTUAL_LINE
    )
      throw new Error("Invalid bench reading");
  } else {
    parseWeightLine(input.protocol, input.line);
  }
  return {
    challenge: input.challenge,
    instrumentId: input.instrumentId,
    referenceId: input.referenceId,
    at: input.at,
    protocol: input.protocol,
    line: input.line,
  };
}

export function virtualReading(challenge: string, at: string): BenchReading {
  return readingFrom({
    challenge,
    instrumentId: "BAL-01",
    referenceId: "REF-B",
    at,
    protocol: "virtual",
    line: VIRTUAL_LINE,
  });
}

export function benchSecretFrom(env: NodeJS.ProcessEnv): string | undefined {
  const secret = env.BENCH_BRIDGE_SECRET;
  if (secret !== undefined && Buffer.byteLength(secret, "utf8") < 32)
    throw new Error("BENCH_BRIDGE_SECRET must contain at least 32 UTF-8 bytes");
  return secret;
}

export function signBenchReading(
  reading: BenchReading,
  secret: string,
  now = Date.now(),
): string {
  benchSecretFrom({ BENCH_BRIDGE_SECRET: secret });
  const body = JSON.stringify(readingFrom(reading));
  const timestamp = Math.floor(now / 1000);
  if (
    !Number.isSafeInteger(timestamp) ||
    timestamp < 0 ||
    timestamp > 999999999999
  )
    throw new Error("Invalid bench signing time");
  const nonce = randomBytes(16).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(`AsFoundBench\n${timestamp}\n${nonce}\n${body}`)
    .digest("hex");
  return JSON.stringify({
    body,
    authorization: `AsFoundBench ${timestamp}:${nonce}:${signature}`,
  });
}

export function createBenchVerifier(
  secret: string | undefined,
  now: () => number = Date.now,
): (input: string) => BenchReading {
  benchSecretFrom({ BENCH_BRIDGE_SECRET: secret });
  const nonces = new Map<string, number>();
  return (input) => {
    try {
      if (
        !secret ||
        typeof input !== "string" ||
        Buffer.byteLength(input, "utf8") > 4096
      )
        throw new Error("invalid envelope");
      const envelope: unknown = JSON.parse(input);
      if (
        !exactObject(envelope, ["body", "authorization"]) ||
        typeof envelope.body !== "string" ||
        Buffer.byteLength(envelope.body, "utf8") > 2048 ||
        typeof envelope.authorization !== "string"
      )
        throw new Error("invalid envelope");
      const match =
        /^AsFoundBench (\d{1,12}):([a-f0-9]{32}):([a-f0-9]{64})$/.exec(
          envelope.authorization,
        );
      if (!match) throw new Error("invalid authorization");
      const [, timestamp, nonce, signature] = match;
      const seconds = Math.floor(now() / 1000);
      const issuedAt = Number(timestamp);
      if (
        !Number.isSafeInteger(seconds) ||
        seconds < 0 ||
        seconds - issuedAt > MAX_AGE_SECONDS ||
        issuedAt - seconds > 5
      )
        throw new Error("invalid signing time");
      const expected = createHmac("sha256", secret)
        .update(`AsFoundBench\n${timestamp}\n${nonce}\n${envelope.body}`)
        .digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
        throw new Error("invalid signature");
      const reading = readingFrom(JSON.parse(envelope.body));
      for (const [used, expires] of nonces) {
        if (expires < seconds) nonces.delete(used);
      }
      if (nonces.has(nonce) || nonces.size >= MAX_NONCES)
        throw new Error("invalid nonce");
      nonces.set(nonce, issuedAt + MAX_AGE_SECONDS);
      return reading;
    } catch {
      throw new Error("Invalid bench reading envelope");
    }
  };
}

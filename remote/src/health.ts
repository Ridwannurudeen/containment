import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { type Lab, lookBack } from "../../shared/engine.ts";

const MAX_AGE_SECONDS = 60;
const MAX_NONCES = 2048;

export function healthSecretFrom(env: NodeJS.ProcessEnv): string {
  const secret = env.HEALTH_CHECK_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("HEALTH_CHECK_SECRET must contain at least 32 UTF-8 bytes");
  }
  return secret;
}

export function healthAuthorization(secret: string, now = Date.now()): string {
  const timestamp = Math.floor(now / 1000);
  const nonce = randomBytes(16).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(`GET\n/healthz\n${timestamp}\n${nonce}`)
    .digest("hex");
  return `AsFoundHealth ${timestamp}:${nonce}:${signature}`;
}

export function createHealthVerifier(
  secret: string | undefined,
  now: () => number = Date.now,
): (
  authorization: string | undefined,
  method: string,
  path: string,
) => boolean {
  const nonces = new Map<string, number>();
  return (authorization, method, path) => {
    if (!secret || method !== "GET" || path !== "/healthz") return false;
    const match =
      /^AsFoundHealth (\d{1,12}):([a-f0-9]{32}):([a-f0-9]{64})$/.exec(
        authorization ?? "",
      );
    if (!match) return false;
    const [, timestamp, nonce, signature] = match;
    const seconds = Math.floor(now() / 1000);
    const issuedAt = Number(timestamp);
    if (seconds - issuedAt > MAX_AGE_SECONDS || issuedAt - seconds > 5)
      return false;
    const expected = createHmac("sha256", secret)
      .update(`${method}\n${path}\n${timestamp}\n${nonce}`)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return false;
    for (const [used, expires] of nonces) {
      if (expires < seconds) nonces.delete(used);
    }
    if (nonces.has(nonce) || nonces.size >= MAX_NONCES) return false;
    nonces.set(nonce, issuedAt + MAX_AGE_SECONDS);
    return true;
  };
}

export function engineSelfTest(run: typeof lookBack = lookBack): void {
  const lab: Lab = {
    instruments: [{ id: "HEALTH", kind: "instrument", unit: "mg" }],
    calibrations: [
      {
        id: "HEALTH-PASS",
        instrumentId: "HEALTH",
        at: "2026-01-01T00:00:00.000Z",
        link: "offset",
        result: "pass",
        asFound: 0,
        asFoundU: 0,
        asLeft: 0,
        asLeftU: 0,
      },
    ],
    measurements: [
      {
        id: "HEALTH-ROW",
        instrumentId: "HEALTH",
        at: "2026-01-02T00:00:00.000Z",
        value: 100,
        lower: 99,
        upper: 101,
        U: 0.2,
        k: 2,
        decisionRule: { kind: "guarded", guardBand: 0.2 },
        lot: "HEALTH-LOT",
      },
    ],
  };
  const report = run(
    lab,
    {
      instrumentId: "HEALTH",
      at: "2026-01-03T00:00:00.000Z",
      dateSource: "self-test",
      asFound: 2,
      asFoundU: 0.3,
      k: 2,
    },
    "step",
  );
  const row = report.results[0];
  // v-b = 100-2 = 98; U' = sqrt(0.2²+0.3²). Half-time linear bias is 1.
  if (
    report.results.length !== 1 ||
    report.counts["now fails"] !== 1 ||
    row?.models.step.corrected[0] !== 98 ||
    !(Math.abs(row.models.step.U[0] - Math.sqrt(0.13)) <= 1e-12) ||
    row.models.step.verdict !== "fails" ||
    row.models.linear.corrected[0] !== 99 ||
    row.models.linear.verdict !== "indeterminate" ||
    row.models.bounded.bias[0] !== 0 ||
    row.models.bounded.bias[1] !== 2 ||
    row.models.bounded.verdict !== "indeterminate"
  )
    throw new Error("engine self-test failed");
}

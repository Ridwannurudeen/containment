import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { healthAuthorization, healthSecretFrom } from "../remote/src/health.ts";

export async function probeMain(
  env: NodeJS.ProcessEnv,
  write: (line: string) => void = console.log,
  fetchImpl: typeof fetch = fetch,
): Promise<0 | 1> {
  let target: URL;
  let secret: string;
  try {
    secret = healthSecretFrom(env);
    target = new URL(env.PROBE_URL ?? "");
    const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(
      target.hostname,
    );
    if (
      (target.protocol !== "https:" &&
        !(target.protocol === "http:" && loopback)) ||
      target.username ||
      target.password ||
      target.pathname !== "/" ||
      target.search ||
      target.hash
    )
      throw new Error("invalid target");
  } catch {
    write(
      "FAIL probe configuration: set PROBE_URL to an HTTPS origin (HTTP loopback allowed) and HEALTH_CHECK_SECRET to at least 32 UTF-8 bytes",
    );
    return 1;
  }

  let healthy = false;
  let unauthorized = false;
  try {
    const response = await fetchImpl(new URL("/healthz", target), {
      headers: { authorization: healthAuthorization(secret) },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    healthy = response.status === 204;
    await response.body?.cancel();
  } catch {
    healthy = false;
  }
  write(`${healthy ? "PASS" : "FAIL"} signed health`);

  try {
    const response = await fetchImpl(new URL("/a2a/json-rpc", target), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "health-probe",
        method: "GetTask",
        params: { id: "00000000-0000-4000-8000-000000000000" },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    unauthorized = response.status === 401;
    await response.body?.cancel();
  } catch {
    unauthorized = false;
  }
  write(`${unauthorized ? "PASS" : "FAIL"} unsigned request rejected`);
  return healthy && unauthorized ? 0 : 1;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  process.exitCode = await probeMain(process.env);

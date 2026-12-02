import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { lookBack } from "../../shared/engine.ts";
import {
  createHealthVerifier,
  engineSelfTest,
  healthAuthorization,
  healthSecretFrom,
} from "../src/health.js";
import { probeMain } from "../../scripts/probe.ts";
import { createApp } from "../src/server.js";
import { LabStore } from "../src/store.js";
import { APP_ARI, makeKeys } from "./helpers.js";

const SECRET = randomBytes(32).toString("hex");
const NOW = 1_800_000_000_000;

async function healthApp(t: TestContext, store = new LabStore(":memory:")) {
  const keys = await makeKeys();
  const logs: unknown[] = [];
  const { app, close } = createApp({
    appAri: APP_ARI,
    keys: keys.jwks,
    log: (record) => logs.push(record),
    store,
    healthSecret: SECRET,
  });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await close();
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    logs,
  };
}

test("health signing key is required and rejects short keys without echoing input", () => {
  assert.equal(healthSecretFrom({ HEALTH_CHECK_SECRET: SECRET }), SECRET);
  for (const key of [undefined, "", "short-private-value"]) {
    assert.throws(() => healthSecretFrom({ HEALTH_CHECK_SECRET: key }), {
      message: "HEALTH_CHECK_SECRET must contain at least 32 UTF-8 bytes",
    });
  }
});

test("signed health authentication binds method/path, expires and rejects replay", () => {
  const verify = createHealthVerifier(SECRET, () => NOW);
  const signed = healthAuthorization(SECRET, NOW);
  assert.equal(verify(signed, "POST", "/healthz"), false);
  assert.equal(verify(signed, "GET", "/healthz?other=1"), false);
  assert.equal(verify(signed, "GET", "/healthz"), true);
  assert.equal(verify(signed, "GET", "/healthz"), false);
  for (const authorization of [
    undefined,
    "Bearer unsigned",
    healthAuthorization(randomBytes(32).toString("hex"), NOW),
    healthAuthorization(SECRET, NOW - 61_000),
    healthAuthorization(SECRET, NOW + 6_000),
    `${signed.slice(0, -1)}${signed.endsWith("0") ? "1" : "0"}`,
  ]) {
    assert.equal(verify(authorization, "GET", "/healthz"), false);
  }
  assert.equal(
    createHealthVerifier(undefined)(signed, "GET", "/healthz"),
    false,
  );
});

test("replay cache has a hard bound and releases expired nonces", () => {
  let now = NOW;
  const verify = createHealthVerifier(SECRET, () => now);
  for (let i = 0; i < 2048; i++) {
    assert.equal(
      verify(healthAuthorization(SECRET, now), "GET", "/healthz"),
      true,
    );
  }
  assert.equal(
    verify(healthAuthorization(SECRET, now), "GET", "/healthz"),
    false,
  );
  now += 61_000;
  assert.equal(
    verify(healthAuthorization(SECRET, now), "GET", "/healthz"),
    true,
  );
});

test("engine self-test verifies known correction, uncertainty and all onset models", () => {
  assert.doesNotThrow(() => engineSelfTest());
  for (const corrupt of [
    "correction",
    "uncertainty",
    "nan",
    "linear",
    "bounded",
    "count",
  ]) {
    assert.throws(
      () =>
        engineSelfTest((...args) => {
          const report = lookBack(...args);
          if (corrupt === "correction")
            report.results[0].models.step.corrected[0] = 100;
          if (corrupt === "uncertainty") report.results[0].models.step.U[0] = 0;
          if (corrupt === "nan") report.results[0].models.step.U[0] = NaN;
          if (corrupt === "linear")
            report.results[0].models.linear.verdict = "conforms";
          if (corrupt === "bounded")
            report.results[0].models.bounded.bias[1] = 0;
          if (corrupt === "count") report.counts["now fails"] = 0;
          return report;
        }),
      /engine self-test failed/,
    );
  }
});

test("DB health checks persistent task tables rather than the in-memory lab", (t) => {
  const directory = mkdtempSync(join(process.cwd(), ".health-test-"));
  const file = join(directory, "state.db");
  const store = new LabStore(file, { seedSample: false });
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true });
  });
  assert.doesNotThrow(() => store.checkHealth());
  const db = new DatabaseSync(file);
  db.exec("DROP TABLE continuations");
  db.close();
  assert.throws(() => store.checkHealth(), /continuations/);
});

test("health endpoint requires a signature, checks health and emits no request data", async (t) => {
  const { url, logs } = await healthApp(t);
  assert.equal((await fetch(`${url}/healthz`)).status, 401);
  const authorization = healthAuthorization(SECRET);
  const healthy = await fetch(`${url}/healthz`, { headers: { authorization } });
  assert.equal(healthy.status, 204);
  assert.equal(await healthy.text(), "");
  assert.equal(
    (await fetch(`${url}/healthz`, { headers: { authorization } })).status,
    401,
  );
  assert.deepEqual(logs, []);
});

test("health failure returns 503 without leaking SQLite or exception details", async (t) => {
  class UnavailableStore extends LabStore {
    override checkHealth(): void {
      throw new Error("private database path and account details");
    }
  }
  const { url } = await healthApp(t, new UnavailableStore(":memory:"));
  const response = await fetch(`${url}/healthz`, {
    headers: { authorization: healthAuthorization(SECRET) },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service unavailable" });
});

test("probe succeeds against signed health and unsigned RPC authentication", async (t) => {
  const { url } = await healthApp(t);
  const lines: string[] = [];
  const code = await probeMain(
    { PROBE_URL: url, HEALTH_CHECK_SECRET: SECRET },
    (line) => lines.push(line),
  );
  assert.equal(code, 0);
  assert.deepEqual(lines, [
    "PASS signed health",
    "PASS unsigned request rejected",
  ]);
});

test("probe fails on bad health or a permissive unsigned endpoint, testing both paths", async () => {
  for (const statuses of [
    [503, 401],
    [204, 200],
    [302, 401],
  ]) {
    const calls: { url: string; init?: RequestInit }[] = [];
    const code = await probeMain(
      {
        PROBE_URL: "https://health.example.invalid",
        HEALTH_CHECK_SECRET: SECRET,
      },
      () => {},
      async (input, init) => {
        calls.push({ url: String(input), init });
        return new Response(null, { status: statuses[calls.length - 1] });
      },
    );
    assert.equal(code, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].init?.redirect, "error");
    assert.equal(calls[1].init?.redirect, "error");
    assert.ok(calls[0].init?.signal);
    assert.equal(
      new Headers(calls[1].init?.headers).has("authorization"),
      false,
    );
    assert.match(calls[1].url, /\/a2a\/json-rpc$/);
  }
});

test("probe network failures do not skip the unsigned check or print request secrets", async () => {
  const lines: string[] = [];
  let calls = 0;
  const code = await probeMain(
    {
      PROBE_URL: "https://health.example.invalid",
      HEALTH_CHECK_SECRET: SECRET,
    },
    (line) => lines.push(line),
    async () => {
      calls++;
      throw new Error(`${SECRET} https://private-url.invalid/request`);
    },
  );
  assert.equal(code, 1);
  assert.equal(calls, 2);
  assert.deepEqual(lines, [
    "FAIL signed health",
    "FAIL unsigned request rejected",
  ]);
});

test("probe aborts an unanswered health request after five seconds and still tests authentication", async (t) => {
  const paths: string[] = [];
  const server = createServer((req, res) => {
    paths.push(req.url ?? "");
    if (req.url === "/a2a/json-rpc") {
      res.writeHead(401);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const started = Date.now();
  const lines: string[] = [];
  const code = await probeMain(
    {
      PROBE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      HEALTH_CHECK_SECRET: SECRET,
    },
    (line) => lines.push(line),
  );
  assert.equal(code, 1);
  assert.ok(Date.now() - started < 9000);
  assert.deepEqual(paths, ["/healthz", "/a2a/json-rpc"]);
  assert.deepEqual(lines, [
    "FAIL signed health",
    "PASS unsigned request rejected",
  ]);
});

test("probe rejects unsafe targets and missing configuration before sending", async () => {
  for (const target of [
    undefined,
    "not-a-url",
    "http://remote.invalid",
    "https://user:pass@example.invalid",
    "https://example.invalid/path",
    "https://example.invalid/?token=private",
    "https://example.invalid/#private",
  ]) {
    let calls = 0;
    const lines: string[] = [];
    const code = await probeMain(
      { PROBE_URL: target, HEALTH_CHECK_SECRET: SECRET },
      (line) => lines.push(line),
      async () => {
        calls++;
        return new Response(null, { status: 204 });
      },
    );
    assert.equal(code, 1);
    assert.equal(calls, 0);
    assert.deepEqual(lines, [
      "FAIL probe configuration: set PROBE_URL to an HTTPS origin (HTTP loopback allowed) and HEALTH_CHECK_SECRET to at least 32 UTF-8 bytes",
    ]);
  }
});

test("compiled probe process sets actual success and failure exit codes", async (t) => {
  const { url } = await healthApp(t);
  const script = fileURLToPath(
    new URL("../../scripts/probe.js", import.meta.url),
  );
  const execute = (secret: string, entry = script) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        [entry],
        {
          env: { PROBE_URL: url, HEALTH_CHECK_SECRET: secret },
          timeout: 15_000,
        },
        (error, stdout, stderr) =>
          resolve({
            code: typeof error?.code === "number" ? error.code : error ? -1 : 0,
            stdout,
            stderr,
          }),
      );
    });
  const success = await execute(SECRET);
  assert.equal(success.code, 0);
  assert.match(success.stdout, /PASS signed health/);
  const failure = await execute(randomBytes(32).toString("hex"));
  assert.equal(failure.code, 1);
  assert.match(failure.stdout, /FAIL signed health/);
  assert.match(failure.stdout, /PASS unsigned request rejected/);
  assert.equal(success.stderr + failure.stderr, "");
  const invalid = await execute("short");
  assert.equal(invalid.code, 1);
  assert.match(invalid.stdout, /FAIL probe configuration/);
  const source = fileURLToPath(
    new URL("../../../../scripts/probe.ts", import.meta.url),
  );
  const sourceSuccess = await execute(SECRET, source);
  assert.equal(sourceSuccess.code, 0);
  assert.match(sourceSuccess.stdout, /PASS signed health/);
});

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { decodeJwt, SignJWT } from "jose";
import type { FitClaims } from "../src/fit.js";
import {
  jsonLinesLogger,
  type LogRecord,
  logRuntimeDiagnostics,
} from "../src/log.js";
import { RPC_PATH } from "../src/server.js";
import {
  assignmentRequest,
  chatReply,
  FAILED_REF,
  type JsonRpcEnvelope,
  KID,
  startHarness,
} from "./helpers.js";

async function captureLogs(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "asfound-log-test-"));
  const file = join(dir, "events.jsonl");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(dir);
  });
  const stdout: string[] = [];
  t.mock.method(console, "log", (line: string) => stdout.push(line));
  const log = jsonLinesLogger(file);
  const harness = await startHarness({ log });
  t.after(harness.close);
  return {
    harness,
    log,
    records(privateValues: string[]): LogRecord[] {
      const saved = readFileSync(file, "utf8");
      assert.ok(saved === stdout.join("\n") + "\n", "file and stdout differ");
      for (const value of privateValues) {
        assert.ok(!saved.includes(value), "a private fixture value was logged");
      }
      return stdout.map((line) => JSON.parse(line) as LogRecord);
    },
  };
}

test("assignment and write-back logs retain correlation and timing without personal data", async (t) => {
  const commentId = "https://private-comment-id.invalid";
  const originalFetch = fetch;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).endsWith("/comment"))
        return new Response(
          JSON.stringify({
            id: commentId,
            author: {
              accountId: "private-author-id",
              displayName: "Private Author",
            },
          }),
          { status: 201 },
        );
      return originalFetch(input, init);
    },
  );
  const { harness, records } = await captureLogs(t);
  const claims = decodeJwt<FitClaims>(await harness.token());
  const siteUrl = "https://fixture-site.invalid";
  const sub = "fixture-fit-subject";
  const principal = "fixture-fit-principal";
  const token = await new SignJWT({
    ...claims,
    sub,
    principal,
    context: { ...claims.context, siteUrl },
  })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .sign(harness.keys.privateKey);
  const traceId = "c0ffee0123456789c0ffee0123456789";
  const headers = {
    authorization: `Bearer ${token}`,
    "x-b3-traceid": traceId,
    "x-forge-oauth-user": `user-${principal}`,
  };
  const request = assignmentRequest("SendMessage");
  const data = request.params.message.parts[1].data;
  assert.ok(data);
  data.userAccountId = "fixture-assigned-user";
  data.agentAccountId = "fixture-assigned-agent";
  data.issue.fields.summary = "Private fixture work item summary";
  const message = "Private fixture message for the agent";
  request.params.message.parts[0].text = message;
  const description = "Private fixture calibration detail";
  harness.jira.issues["CAL-7"] = { summary: FAILED_REF, description };
  const first = (await (
    await harness.rpc(request, headers)
  ).json()) as JsonRpcEnvelope;
  assert.equal(first.result?.task.status.state, "TASK_STATE_INPUT_REQUIRED");
  const done = (await (
    await harness.rpc(
      chatReply("SendMessage", first.result?.task.contextId, "yes"),
      headers,
    )
  ).json()) as JsonRpcEnvelope;
  assert.equal(done.result?.task.status.state, "TASK_STATE_COMPLETED");

  const entries = records([
    commentId,
    "private-author-id",
    "Private Author",
    data.userAccountId,
    data.agentAccountId,
    sub,
    principal,
    siteUrl,
    harness.jira.baseUrl,
    message,
    data.issue.fields.summary,
    description,
    token,
    "user-token-for-test",
    "system-token-for-test",
  ]);
  const invocation = entries.find((entry) => entry.event === "invocation");
  assert.ok(invocation);
  assert.equal(invocation.rpcId, request.id);
  assert.equal(invocation.traceId, traceId);
  assert.equal(invocation.fitIssuedAt, claims.iat);
  assert.equal(invocation.fitExpires, claims.exp);
  assert.ok(
    typeof invocation.ts === "string" &&
      Number.isFinite(Date.parse(invocation.ts)),
  );
  const writeback = entries.find((entry) => entry.event === "writeback");
  assert.ok(writeback);
  assert.equal(writeback.status, 201);
  assert.ok(!Object.hasOwn(writeback, "authorAccountId"));
  assert.ok(!Object.hasOwn(writeback, "authorDisplayName"));
});

test("rejected credentials do not put verifier details or forwarded addresses in logs", async (t) => {
  const { harness, records } = await captureLogs(t);
  const extension = "fixture-private-header-name";
  const token = await new SignJWT({})
    .setProtectedHeader({
      alg: "RS256",
      kid: KID,
      crit: [extension],
      [extension]: true,
    })
    .sign(harness.keys.privateKey, { crit: { [extension]: true } });
  const forwarded = "fixture-forwarder.invalid";
  const traceId = "c0ffee0123456789";
  const res = await harness.rpc(assignmentRequest("SendMessage"), {
    authorization: `Bearer ${token}`,
    "x-forwarded-for": forwarded,
    "x-b3-traceid": traceId,
  });
  assert.equal(res.status, 401);
  const entries = records([extension, forwarded, token]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].event, "auth.rejected");
  assert.equal(entries[0].traceId, traceId);
});

test("unstructured JSON-RPC metadata stays private and the response keeps the caller's id", async (t) => {
  const { harness, records } = await captureLogs(t);
  const id = "fixture private correlation label";
  const method = "fixture private method label";
  const issueKey = "fixture private item label";
  const invocationType = "fixture private invocation label";
  const traceId = "fixture private trace label";
  const request = {
    ...assignmentRequest("SendMessage", invocationType, issueKey),
    id,
    method,
  };
  const response = (await (
    await harness.rpc(request, { "x-b3-traceid": traceId })
  ).json()) as JsonRpcEnvelope;
  assert.equal(response.error?.code, -32601);
  assert.equal(response.id, id);
  const [entry] = records([id, method, issueKey, invocationType, traceId]);
  assert.equal(entry.event, "invocation");
  assert.ok(entry.rpcId, "a nonstandard request id remains correlatable");
});

test("SDK and HTTP parser diagnostics emit severity without echoed request text", async (t) => {
  const { harness, log, records } = await captureLogs(t);
  // Restores the real console methods after the diagnostics replace them.
  t.mock.method(console, "error", console.error);
  t.mock.method(console, "warn", console.warn);
  logRuntimeDiagnostics(log);
  const written: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  });
  const version = "fixture-private-version-label";
  const response = (await (
    await harness.rpc(assignmentRequest("SendMessage"), {
      "a2a-version": version,
    })
  ).json()) as JsonRpcEnvelope;
  assert.ok(response.error);
  const malformed = "fixture private malformed content";
  const parseResponse = await fetch(`${harness.url}${RPC_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await harness.token()}`,
      "content-type": "application/json",
    },
    body: malformed,
  });
  assert.equal(parseResponse.status, 400);
  await parseResponse.text();
  const reference = "fixture-private-reference";
  const request = chatReply(
    "SendMessage",
    undefined,
    "fixture background check",
  );
  const reply = (await (
    await harness.rpc({
      ...request,
      params: {
        message: { ...request.params.message, referenceTaskIds: [reference] },
      },
    })
  ).json()) as JsonRpcEnvelope;
  assert.ok(reply.result?.task);
  const streamId = "fixture private subscription id";
  const subscription = (await (
    await harness.rpc({
      jsonrpc: "2.0",
      id: streamId,
      method: "SubscribeToTask",
      params: { id: reply.result.task.id },
    })
  ).json()) as JsonRpcEnvelope;
  assert.equal(subscription.error?.code, -32004);

  assert.deepEqual(written, [], "raw SDK or parser output reached stderr");
  const entries = records([version, malformed, reference, streamId]);
  assert.ok(entries.some((entry) => entry.event === "runtime.error"));
  assert.ok(entries.some((entry) => entry.event === "runtime.warning"));
});

test("unexpected server errors return a generic body and log only the error class", async (t) => {
  const secret = "fixture private failure detail";
  const harness = await startHarness({
    log: (record) => {
      if (record.event === "invocation") throw new TypeError(secret);
    },
  });
  t.after(harness.close);
  const failed = await harness.rpc(assignmentRequest("SendMessage"));
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: "internal error" });
  const malformed = "fixture private malformed content";
  const rejected = await fetch(`${harness.url}${RPC_PATH}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await harness.token()}`,
      "content-type": "application/json",
    },
    body: malformed,
  });
  assert.equal(rejected.status, 400);
  assert.deepEqual(await rejected.json(), { error: "bad request" });
  const errors = harness.logs.filter((entry) => entry.event === "http.error");
  assert.deepEqual(
    errors.map(({ event, errorClass, status }) => ({
      event,
      errorClass,
      status,
    })),
    [
      { event: "http.error", errorClass: "TypeError", status: 500 },
      { event: "http.error", errorClass: "SyntaxError", status: 400 },
    ],
  );
  const logged = JSON.stringify(harness.logs);
  assert.ok(!logged.includes(secret), "the error message was logged");
  assert.ok(!logged.includes("fixture pr"), "request content was logged");
});

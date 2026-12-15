import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as jose from "jose";
import { AGENT_NAME } from "../src/brand.js";
import type { PolicyModel, WriteBackMode } from "../src/config.js";
import type { Logger, LogRecord } from "../src/log.js";
import { SAMPLE_FAILURE } from "../../shared/sample-lab.ts";
import { createApp, RPC_PATH } from "../src/server.js";
import { LabStore } from "../src/store.js";
import type { NotebookLoader } from "../src/notebook.js";

export const APP_ARI =
  "ari:cloud:ecosystem::app/11111111-2222-4333-8444-555555555555";
export const KID = "forge/invocation-token/local-test";

export interface TestKeys {
  privateKey: CryptoKey;
  jwks: jose.JWTVerifyGetKey;
}

export async function makeKeys(): Promise<TestKeys> {
  const { privateKey, publicKey } = await jose.generateKeyPair("RS256", {
    extractable: true,
  });
  const jwk = {
    ...(await jose.exportJWK(publicKey)),
    kid: KID,
    alg: "RS256",
    use: "sig",
  };
  return { privateKey, jwks: jose.createLocalJWKSet({ keys: [jwk] }) };
}

export interface FitOptions {
  moduleKey?: string;
  audience?: string;
  appId?: string;
  expiresIn?: string | number;
  issuedAt?: number;
  apiBaseUrl?: string;
  /** The account that invoked the agent; Forge signs it as `principal`. */
  principal?: string;
}

export const PRINCIPAL = "22222";

/** The Jira account behind a fake bearer token: `user-<id>` or the legacy test token. */
export function tokenAccount(authorization: string | null | undefined) {
  const token = String(authorization ?? "").replace(/^Bearer /, "");
  if (token.includes("system")) return { accountId: "asfound-app", accountType: "app" };
  if (token === "user-token-for-test") return { accountId: PRINCIPAL, accountType: "atlassian" };
  const named = /^user-([\w:.-]+)$/.exec(token);
  if (named) return { accountId: named[1], accountType: "atlassian" };
  return undefined;
}

/** Signs a token shaped like a Forge Invocation Token for an agentConnector endpoint call. */
export async function signFit(
  privateKey: CryptoKey,
  options: FitOptions = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new jose.SignJWT({
    app: {
      id: options.appId ?? APP_ARI,
      appVersion: "1.0.0",
      installationId:
        "ari:cloud:ecosystem::installation/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      apiBaseUrl:
        options.apiBaseUrl ??
        "https://api.atlassian.com/ex/jira/c0ffee00-0000-4000-8000-000000000000",
      environment: {
        type: "PRODUCTION",
        id: "ari:cloud:ecosystem::environment/test",
      },
      module: {
        type: "core:endpoint",
        key: options.moduleKey ?? "a2a-json-rpc",
      },
    },
    context: { cloudId: "c0ffee00-0000-4000-8000-000000000000" },
    principal: options.principal ?? PRINCIPAL,
  })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuer("forge/invocation-token")
    .setAudience(options.audience ?? APP_ARI)
    .setSubject("557058:judge-account")
    .setIssuedAt(options.issuedAt ?? now)
    .setNotBefore(options.issuedAt ?? now)
    .setExpirationTime(options.expiresIn ?? "25s")
    .setJti(crypto.randomUUID())
    .sign(privateKey);
}

export function unsignedToken(): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({
    iss: "forge/invocation-token",
    aud: APP_ARI,
    app: { id: APP_ARI },
    iat: now,
    exp: now + 25,
  })}.`;
}

export interface CapturedComment {
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export interface FakeIssue {
  summary: string;
  description?: string;
  /** Jira's created timestamp; defaults to CREATED. */
  created?: string;
  /** Answer the GET with this error status instead of the work item. */
  status?: number;
}

/** When the fake work items were created, in Jira's own timestamp format. */
export const CREATED = "2026-11-18T09:00:00.000+0000";

export interface FakeJira {
  baseUrl: string;
  comments: CapturedComment[];
  /** Work items the fake API serves on GET, by key. Tests may add more. */
  issues: Record<string, FakeIssue>;
  reads: string[];
  close: () => Promise<void>;
}

export const FAILED_REF = `${SAMPLE_FAILURE.instrumentId} failed calibration, as-found +${SAMPLE_FAILURE.asFound.toFixed(2)} mg ± ${SAMPLE_FAILURE.asFoundU.toFixed(2)} mg`;

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** Stands in for api.atlassian.com/ex/jira/{cloudId}: serves work items and records comment POSTs. */
export async function startFakeJira(): Promise<FakeJira> {
  const comments: CapturedComment[] = [];
  const reads: string[] = [];
  const issues: Record<string, FakeIssue> = {
    "CAL-7": {
      summary: FAILED_REF,
      description: "Found during the annual check.",
    },
    "CAL-8": {
      summary: "Marketing",
      description: "Nothing about calibration.",
    },
  };
  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    const issueRead = /^\/rest\/api\/3\/issue\/([^/?]+)\?fields=/.exec(
      req.url ?? "",
    );
    if (req.method === "GET" && issueRead) {
      const key = decodeURIComponent(issueRead[1]);
      reads.push(key);
      const issue = issues[key];
      const status = issue ? (issue.status ?? 200) : 404;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          status === 200 && issue
            ? {
                key,
                fields: {
                  summary: issue.summary,
                  created: issue.created ?? CREATED,
                  description: issue.description
                    ? {
                        type: "doc",
                        version: 1,
                        content: [
                          {
                            type: "paragraph",
                            content: [
                              { type: "text", text: issue.description },
                            ],
                          },
                        ],
                      }
                    : null,
                },
              }
            : {
                errorMessages: [
                  issue ? "You do not have permission" : "Issue does not exist",
                ],
              },
        ),
      );
      return;
    }
    if (req.method === "GET" && req.url === "/rest/api/3/myself") {
      const who = tokenAccount(req.headers.authorization);
      res.writeHead(who ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify(who ?? {}));
      return;
    }
    if (req.method === "GET" && /^\/rest\/api\/3\/mypermissions\?/.test(req.url ?? "")) {
      const names = new URL(req.url ?? "", "http://x").searchParams.get("permissions")?.split(",") ?? [];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ permissions: Object.fromEntries(names.map((name) => [name, { havePermission: true }])) }));
      return;
    }
    if (
      req.method === "POST" &&
      /\/rest\/api\/3\/issue\/[^/]+\/comment$/.test(req.url ?? "")
    ) {
      if (JSON.stringify(JSON.parse(body).body).length > 32767) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ errorMessages: ["too long"] }));
        return;
      }
      comments.push({
        path: req.url ?? "",
        authorization: req.headers.authorization,
        body: JSON.parse(body),
      });
      const token = req.headers.authorization ?? "";
      const displayName = token.includes("system")
        ? `${AGENT_NAME} (app)`
        : "Judge Account";
      res.writeHead(201, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: String(10000 + comments.length),
          author: { accountId: "x", displayName },
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ errorMessages: ["not found"] }));
  });
  const port = await listen(server);
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    comments,
    issues,
    reads,
    close: () => close(server),
  };
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );
}

function close(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

export interface Harness {
  url: string;
  logs: LogRecord[];
  keys: TestKeys;
  jira: FakeJira;
  token: () => Promise<string>;
  rpc: (
    body: object,
    headers?: Record<string, string>,
    principal?: string,
  ) => Promise<Response>;
  close: () => Promise<void>;
}

export interface HarnessOptions {
  keys?: TestKeys;
  dbFile?: string;
  fetchImpl?: typeof fetch;
  appAris?: string[];
  loadNotebook?: NotebookLoader | null;
  policy?: PolicyModel;
  writeBackMode?: WriteBackMode;
  benchSecret?: string;
  /** Also receives every log record, e.g. a JSON-lines file logger. */
  log?: Logger;
}

export async function pinNotebook(
  harness: Harness,
  target: string | null | { revision: string; anchorIssueId: string | null },
  moduleKey = "lab-resolver",
) {
  return fetch(`${harness.url}/notebook-trust`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${await signFit(harness.keys.privateKey, { moduleKey })}`,
    },
    body: JSON.stringify({
      projectId: "10",
      revision:
        target === null || typeof target === "string"
          ? target
          : target.revision,
      anchorIssueId:
        target === null || typeof target === "string"
          ? null
          : target.anchorIssueId,
    }),
  });
}

export async function startHarness(
  options: HarnessOptions = {},
): Promise<Harness> {
  const keys = options.keys ?? (await makeKeys());
  const jira = await startFakeJira();
  const logs: LogRecord[] = [];
  const { app, close: dispose } = createApp({
    appAri: APP_ARI,
    appAris: options.appAris,
    loadNotebook:
      options.loadNotebook === null
        ? undefined
        : (options.loadNotebook ?? (async () => undefined)),
    fetchImpl: options.fetchImpl,
    keys: keys.jwks,
    log: (record) => {
      logs.push(record);
      options.log?.(record);
    },
    store: new LabStore(options.dbFile ?? ":memory:"),
    policy: options.policy ?? "step",
    writeBackMode: options.writeBackMode ?? "system",
    benchSecret: options.benchSecret,
  });
  const server = createServer(app);
  const port = await listen(server);
  const url = `http://127.0.0.1:${port}`;
  const token = () => signFit(keys.privateKey, { apiBaseUrl: jira.baseUrl });
  return {
    url,
    logs,
    keys,
    jira,
    token,
    rpc: async (body, headers = {}, principal = PRINCIPAL) =>
      fetch(`${url}${RPC_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${await signFit(keys.privateKey, { apiBaseUrl: jira.baseUrl, principal })}`,
          "x-forge-oauth-user": "user-token-for-test",
          "x-forge-oauth-system": "system-token-for-test",
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    close: async () => {
      await close(server);
      await dispose();
      await jira.close();
    },
  };
}

/** Atlassian's documented ISSUE_ASSIGNMENT payload (remote-agents-in-jira, JSON RPC method reference). */
export function assignmentRequest(
  method: "SendMessage" | "SendStreamingMessage",
  invocationType = "ISSUE_ASSIGNMENT",
  key = "CAL-7",
) {
  return {
    jsonrpc: "2.0",
    id: crypto.randomUUID(),
    method,
    params: {
      message: {
        role: "ROLE_USER",
        parts: [
          {
            text: `You have been assigned to a work item "${key}". Analyze the details of the work item and get started.`,
          },
          {
            data: {
              userAccountId: "22222",
              agentAccountId: "11111",
              invocationType,
              issue: {
                id: "21930",
                fields: {
                  key,
                  summary: key,
                },
              },
            },
          },
        ],
        messageId: crypto.randomUUID(),
      },
    },
  };
}

/** A Rovo chat reply: one text part plus the contextId, no taskId (as in Atlassian's follow-up example). */
export function chatReply(
  method: "SendMessage" | "SendStreamingMessage",
  contextId: string | undefined,
  text: string,
) {
  return {
    jsonrpc: "2.0",
    id: crypto.randomUUID(),
    method,
    params: {
      message: {
        role: "ROLE_USER",
        parts: [{ text }],
        ...(contextId ? { contextId } : {}),
        messageId: crypto.randomUUID(),
      },
    },
  };
}

export interface JsonRpcEnvelope {
  jsonrpc: string;
  id: unknown;
  result?: Record<string, any>;
  error?: { code: number; message: string };
}

export function parseSse(raw: string): JsonRpcEnvelope[] {
  return raw
    .split(/\n\n/)
    .map((block) =>
      block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    )
    .filter((data) => data.length > 0)
    .map((data) => JSON.parse(data) as JsonRpcEnvelope);
}

/** Reads SSE events one by one so a test can stop part-way, as a dropped Jira connection would. */
export async function* sseEvents(
  response: Response,
): AsyncGenerator<JsonRpcEnvelope> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        yield* parseSse(`${block}\n\n`);
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function eventState(event: JsonRpcEnvelope): string | undefined {
  return (
    event.result?.task?.status?.state ??
    event.result?.statusUpdate?.status?.state
  );
}

export function eventText(event: JsonRpcEnvelope): string | undefined {
  const status =
    event.result?.task?.status ?? event.result?.statusUpdate?.status;
  return status?.message?.parts?.[0]?.text;
}

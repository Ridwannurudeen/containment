import { createHash } from "node:crypto";
import type { AgentCard } from "@a2a-js/sdk";
import {
  DefaultRequestHandler,
  defaultServerCallContextBuilder,
} from "@a2a-js/sdk/server";
import { agentCardHandler, jsonRpcHandler } from "@a2a-js/sdk/server/express";
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
} from "express";
import type * as jose from "jose";
import { AsFoundAgent } from "./agent.js";
import { AGENT_NAME } from "./brand.js";
import {
  type PolicyModel,
  PUBLIC_BASE_URL,
  type WriteBackMode,
} from "./config.js";
import { createFitVerifier, FitError, ForgeUser } from "./fit.js";
import type { Logger } from "./log.js";
import type { LabStore } from "./store.js";
import { DurableTaskStore, taskNamespace } from "./task-store.js";
import { readNotebook, type NotebookLoader } from "./notebook.js";

export const RPC_PATH = "/a2a/json-rpc";

export interface AppOptions {
  appAri: string;
  appAris?: string[];
  keys: jose.JWTVerifyGetKey;
  log: Logger;
  store: LabStore;
  policy?: PolicyModel;
  writeBackMode?: WriteBackMode;
  loadNotebook?: NotebookLoader;
  fetchImpl?: typeof fetch;
}

interface RpcBody {
  id?: unknown;
  method?: string;
  params?: {
    id?: string;
    message?: {
      contextId?: string;
      taskId?: string;
      parts?: Array<{
        data?: {
          invocationType?: string;
          issue?: { fields?: { key?: string } };
        };
      }>;
    };
  };
}

export const agentCard: AgentCard = {
  name: AGENT_NAME,
  description:
    "When a reference standard or instrument fails calibration, re-judges every measurement it touched down the traceability chain and reports what still conforms, now fails or is indeterminate, per lot and customer.",
  supportedInterfaces: [
    {
      url: `${PUBLIC_BASE_URL}${RPC_PATH}`,
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
      tenant: "",
    },
  ],
  provider: undefined,
  version: "0.1.0",
  capabilities: { streaming: true, pushNotifications: false, extensions: [] },
  securitySchemes: {},
  securityRequirements: [],
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/markdown"],
  skills: [
    {
      id: "look-back",
      name: "Calibration look-back",
      description:
        "Reads a failed-calibration work item, confirms it with the user, re-judges every affected measurement under ILAC G8 with stated drift-onset models, and posts the evidence on the work item.",
      tags: ["calibration", "metrology", "quality"],
      examples: [],
      inputModes: [],
      outputModes: [],
      securityRequirements: [],
    },
  ],
  signatures: [],
};

const RPC_METHODS = new Set([
  "SendMessage",
  "SendStreamingMessage",
  "GetTask",
  "ListTasks",
  "CancelTask",
  "SubscribeToTask",
  "GetExtendedAgentCard",
  "CreateTaskPushNotificationConfig",
  "GetTaskPushNotificationConfig",
  "ListTaskPushNotificationConfigs",
  "DeleteTaskPushNotificationConfig",
]);
const INVOCATION_TYPES = new Set([
  "CHAT",
  "ISSUE_ASSIGNMENT",
  "ISSUE_COMMENT_MENTION",
  "ISSUE_WORKFLOW_ASSIGNMENT",
  "ISSUE_MANUAL_TRIGGER",
  "AUTOMATION",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function requestId(id: unknown): string | number | undefined {
  if (typeof id === "number" && Number.isSafeInteger(id)) return id;
  if (typeof id !== "string") return undefined;
  // JSON-RPC allows arbitrary text as an id; keep those requests correlatable.
  return UUID.test(id)
    ? id
    : `sha256:${createHash("sha256").update(id).digest("hex")}`;
}

function traceId(req: Request): string | undefined {
  const id = req.header("x-b3-traceid");
  return id && /^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i.test(id) ? id : undefined;
}

function invocationRecord(req: Request, user: ForgeUser, body: RpcBody) {
  const message = body.params?.message;
  const data = Array.isArray(message?.parts)
    ? message.parts.find((part) => part?.data)?.data
    : undefined;
  const type = data?.invocationType ?? (message ? "CHAT" : undefined);
  const key = data?.issue?.fields?.key;
  const taskId = message?.taskId ?? body.params?.id;
  return {
    event: "invocation",
    method:
      body.method && RPC_METHODS.has(body.method) ? body.method : undefined,
    rpcId: requestId(body.id),
    invocationType: type && INVOCATION_TYPES.has(type) ? type : undefined,
    issueKey:
      typeof key === "string" && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key)
        ? key
        : undefined,
    taskId:
      typeof taskId === "string" && UUID.test(taskId) ? taskId : undefined,
    fitIssuedAt: user.fit.iat,
    fitExpires: user.fit.exp,
    hasUserToken: Boolean(user.userToken),
    hasSystemToken: Boolean(user.systemToken),
    traceId: traceId(req),
  };
}

export function createApp(options: AppOptions): {
  app: Express;
  agent: AsFoundAgent;
  close: () => Promise<void>;
} {
  const { log } = options;
  const verify = createFitVerifier(
    options.appAris ?? options.appAri,
    options.keys,
  );
  const taskStore = new DurableTaskStore(options.store.file, taskNamespace);
  const agent = new AsFoundAgent({
    taskStore,
    store: options.store,
    policy: options.policy ?? "step",
    log,
    writeBackMode: options.writeBackMode ?? "none",
    loadNotebook: options.loadNotebook ?? readNotebook,
    fetchImpl: options.fetchImpl ?? fetch,
  });
  const requestHandler = new DefaultRequestHandler(agentCard, taskStore, agent);
  const users = new WeakMap<Request, ForgeUser>();

  const app = express();
  app.disable("x-powered-by");
  app.get("/healthz", (_req, res) => {
    res.status(204).end();
  });
  app.use(
    "/.well-known/agent-card.json",
    agentCardHandler({ agentCardProvider: requestHandler }),
  );

  app.post(
    "/notebook-trust",
    async (req, res, next) => {
      try {
        const fit = await verify(req.header("authorization"));
        if (
          !fit.app?.module?.key ||
          !["lab-resolver", "lab-issue-updated", "lab-reconcile"].includes(
            fit.app.module.key,
          )
        ) {
          res.status(403).json({ error: "Forge notebook function required" });
          return;
        }
        users.set(req, new ForgeUser(fit, undefined, undefined));
        next();
      } catch (error) {
        if (!(error instanceof FitError)) throw error;
        res.status(401).json({ error: "invalid Forge Invocation Token" });
      }
    },
    express.json({ limit: "1kb" }),
    (req, res) => {
      const body: unknown = req.body;
      if (
        !body ||
        typeof body !== "object" ||
        !("projectId" in body) ||
        typeof body.projectId !== "string" ||
        !/^\d+$/.test(body.projectId) ||
        !("revision" in body) ||
        (body.revision !== null &&
          (typeof body.revision !== "string" ||
            !/^[a-f0-9]{64}$/.test(body.revision)))
      ) {
        res.status(400).json({ error: "invalid notebook revision" });
        return;
      }
      const user = users.get(req) as ForgeUser;
      taskStore.setNotebookRevision(
        taskNamespace({ user, tenant: user.fit.context?.cloudId }),
        body.projectId,
        body.revision,
      );
      res.status(204).end();
    },
  );

  app.use(
    RPC_PATH,
    async (req, res, next) => {
      try {
        const fit = await verify(req.header("authorization"));
        users.set(
          req,
          new ForgeUser(
            fit,
            req.header("x-forge-oauth-user"),
            req.header("x-forge-oauth-system"),
          ),
        );
        next();
      } catch (error) {
        if (!(error instanceof FitError)) throw error;
        log({
          event: "auth.rejected",
          hasAuthorization: Boolean(req.header("authorization")),
          traceId: traceId(req),
        });
        res.status(401).json({ error: "invalid Forge Invocation Token" });
      }
    },
    express.json({ limit: "1mb" }),
    async (req, res, next) => {
      const body = (req.body ?? {}) as RpcBody;
      const user = users.get(req) as ForgeUser;
      const ctx = defaultServerCallContextBuilder({
        user,
        tenant: user.fit.context?.cloudId,
        headers: {},
        extensions: undefined,
        requestedVersion: "1.0",
      });
      const message = body.params?.message;
      if (
        [message?.contextId, message?.taskId, body.params?.id].some(
          (id) =>
            id !== undefined && (typeof id !== "string" || !UUID.test(id)),
        )
      ) {
        res.status(400).json({ error: "task and context ids must be UUIDs" });
        return;
      }
      if (
        (body.method === "SendMessage" ||
          body.method === "SendStreamingMessage") &&
        message?.contextId &&
        !message.taskId
      ) {
        const mappedTaskId = agent.activeTaskForContext(message.contextId, ctx);
        if (mappedTaskId) message.taskId = mappedTaskId;
      }
      if (
        body.params?.id &&
        (body.method === "GetTask" || body.method === "SubscribeToTask")
      )
        await agent.recoverTask(body.params.id, ctx);
      log(invocationRecord(req, users.get(req) as ForgeUser, body));
      next();
    },
    jsonRpcHandler({
      requestHandler,
      userBuilder: async (req) => users.get(req) as ForgeUser,
      contextBuilder: (builderOptions) => {
        const user =
          builderOptions.user instanceof ForgeUser
            ? builderOptions.user
            : undefined;
        return defaultServerCallContextBuilder({
          ...builderOptions,
          requestedVersion: builderOptions.requestedVersion ?? "1.0",
          tenant: user?.fit.context?.cloudId,
        });
      },
    }),
  );
  // Express's own handler answers with the stack trace outside production.
  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status =
      error instanceof Error &&
      "status" in error &&
      typeof error.status === "number" &&
      error.status >= 400 &&
      error.status < 500
        ? error.status
        : 500;
    log({
      event: "http.error",
      errorClass:
        error instanceof Error ? error.constructor.name : typeof error,
      status,
    });
    res
      .status(status)
      .json({ error: status === 500 ? "internal error" : "bad request" });
  };
  app.use(onError);
  return {
    app,
    agent,
    close: async () => {
      await agent.close();
      taskStore.close();
      options.store.close();
    },
  };
}

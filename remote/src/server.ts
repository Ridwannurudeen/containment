import { createHash } from "node:crypto";
import { type AgentCard, TaskState } from "@a2a-js/sdk";
import {
  DefaultRequestHandler,
  DefaultExecutionEventBus,
  DefaultExecutionEventBusManager,
  type EventListener,
  type ExecutionEventBus,
  type ServerCallContext,
  defaultServerCallContextBuilder,
} from "@a2a-js/sdk/server";
import { agentCardHandler, jsonRpcHandler } from "@a2a-js/sdk/server/express";
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
} from "express";
import type * as jose from "jose";
import {
  NOTEBOOK_ONSETS_HEADER,
  parseNotebookOnsets,
  type NotebookSavedOnsets,
} from "../../forge/src/notebook.ts";
import { A2UI_EXTENSION } from "./a2ui.js";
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
import {
  type Continuation,
  DurableTaskStore,
  taskActor,
  taskNamespace,
} from "./task-store.js";
import {
  DEFAULT_RETENTION,
  trimLog,
  type RetentionPolicy,
} from "./retention.js";
import { readNotebook, type NotebookLoader } from "./notebook.js";
import { createHealthVerifier, engineSelfTest } from "./health.js";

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
  healthSecret?: string;
  benchSecret?: string;
  /** How long stored state and logs live; defaults to DEFAULT_RETENTION. */
  retention?: RetentionPolicy;
  /** The invocation log the sweep trims by age. */
  logFile?: string;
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
  capabilities: {
    streaming: true,
    pushNotifications: false,
    extensions: [
      {
        uri: A2UI_EXTENSION,
        description: "A2UI cards on questions; plain text otherwise",
        required: false,
        params: undefined,
      },
    ],
  },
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
const EMPTY_CONTEXT_HASH = createHash("sha256").update("").digest("hex");
const resumesWithoutContext = (descriptor: Continuation | undefined) =>
  descriptor?.phase === "running" &&
  (!descriptor.contextHash || descriptor.contextHash === EMPTY_CONTEXT_HASH);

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

/** Forge functions that may signal a notebook reset or an erase. */
const NOTEBOOK_FUNCTIONS = [
  "lab-resolver",
  "lab-ui-resolver",
  "lab-issue-updated",
  "lab-reconcile",
];

export function createApp(options: AppOptions): {
  app: Express;
  agent: AsFoundAgent;
  sweep: (now?: number) => { tasks: number; continuations: number; hashes: number; logLines: number };
  close: () => Promise<void>;
} {
  const { log } = options;
  const verify = createFitVerifier(
    options.appAris ?? options.appAri,
    options.keys,
  );
  const taskStore = new DurableTaskStore(options.store.file, taskNamespace);
  const retention = options.retention ?? DEFAULT_RETENTION;
  const sweep = (now = Date.now()) => {
    const purged = taskStore.purgeExpired(retention, now);
    const logLines = options.logFile
      ? trimLog(options.logFile, retention.logDays, now)
      : 0;
    return { ...purged, logLines };
  };
  sweep();
  const sweeper = setInterval(
    () => {
      try {
        sweep();
      } catch {
        log({ event: "retention.failed" });
      }
    },
    retention.sweepMinutes * 60_000,
  );
  sweeper.unref();
  const eventBuses = new DefaultExecutionEventBusManager(taskNamespace);
  const recoveryBus = (taskId: string, context: ServerCallContext) => {
    const existing = eventBuses.getByTaskId(taskId, context);
    const bus = eventBuses.createOrGetByTaskId(taskId, context);
    let state: TaskState | undefined;
    const observe: EventListener = (event) => {
      if (event.kind === "task") state = event.data.status?.state;
      if (event.kind === "statusUpdate") state = event.data.status?.state;
    };
    if (!existing) bus.on("event", observe);
    return {
      bus,
      settle: () => {
        if (existing) return;
        bus.off("event", observe);
        if (
          (state === undefined ||
            [
              TaskState.TASK_STATE_COMPLETED,
              TaskState.TASK_STATE_FAILED,
              TaskState.TASK_STATE_CANCELED,
              TaskState.TASK_STATE_REJECTED,
            ].includes(state)) &&
          eventBuses.getByTaskId(taskId, context) === bus
        ) {
          bus.finished();
          eventBuses.cleanupByTaskId(taskId, context);
        }
      },
    };
  };
  const agent = new AsFoundAgent({
    taskStore,
    store: options.store,
    policy: options.policy ?? "step",
    log,
    writeBackMode: options.writeBackMode ?? "none",
    loadNotebook: options.loadNotebook ?? readNotebook,
    fetchImpl: options.fetchImpl ?? fetch,
    benchSecret: options.benchSecret,
  });
  const recoveries = new Map<string, Promise<void>>();
  const recover = (
    taskId: string,
    context: ServerCallContext,
    bus: ExecutionEventBus,
  ) => {
    const key = `${taskNamespace(context)}:${taskId}`;
    const current = recoveries.get(key);
    if (current) return current;
    const recovery = agent.recoverTask(taskId, context, bus).finally(() => {
      if (recoveries.get(key) === recovery) recoveries.delete(key);
    });
    recoveries.set(key, recovery);
    return recovery;
  };
  const requestHandler = new DefaultRequestHandler(
    agentCard,
    taskStore,
    agent,
    eventBuses,
  );
  const resubscribe = requestHandler.resubscribe.bind(requestHandler);
  requestHandler.resubscribe = async function* (params, context) {
    const user = context.user instanceof ForgeUser ? context.user : undefined;
    if (!user?.userToken) {
      yield* resubscribe(params, context);
      return;
    }
    const descriptor = taskStore.loadContinuation(
      taskNamespace(context),
      params.id,
      taskActor(context),
    );
    if (
      !resumesWithoutContext(descriptor) &&
      !eventBuses.getByTaskId(params.id, context)
    ) {
      const stream = resubscribe(params, context);
      try {
        const first = await stream.next();
        if (first.done) return;
        await recover(params.id, context, new DefaultExecutionEventBus());
        yield {
          payload: {
            $case: "task",
            value: await requestHandler.getTask(params, context),
          },
        };
      } finally {
        await stream.return();
      }
      return;
    }
    const recovery = recoveryBus(params.id, context);
    let resumed: Promise<{ error: unknown } | undefined> | undefined;
    const stream = resubscribe(params, context);
    try {
      // The SDK attaches its queue before yielding the initial task snapshot.
      const first = await stream.next();
      if (first.done) return;
      resumed = recover(params.id, context, recovery.bus)
        .finally(recovery.settle)
        .then(
          () => undefined,
          (error: unknown) => ({ error }),
        );
      yield first.value;
      yield* stream;
    } finally {
      await stream.return();
      if (!resumed) recovery.settle();
      const failure = await resumed;
      if (failure) throw failure.error;
    }
  };
  const users = new WeakMap<Request, ForgeUser>();

  const app = express();
  app.disable("x-powered-by");
  const verifyHealth = createHealthVerifier(options.healthSecret);
  app.get("/healthz", (req, res) => {
    res.setHeader("cache-control", "no-store");
    if (
      !verifyHealth(req.header("authorization"), req.method, req.originalUrl)
    ) {
      res.status(401).json({ error: "invalid health signature" });
      return;
    }
    try {
      options.store.checkHealth();
      engineSelfTest();
      res.status(204).end();
    } catch {
      res.status(503).json({ error: "service unavailable" });
    }
  });
  app.use(
    "/.well-known/agent-card.json",
    agentCardHandler({ agentCardProvider: requestHandler }),
  );

  app.post(
    "/evidence-receipts",
    async (req, res, next) => {
      try {
        const fit = await verify(req.header("authorization"));
        if (
          !fit.app?.module?.key ||
          ![
            "lab-resolver",
            "lab-ui-resolver",
            "lab-issue-updated",
            "lab-reconcile",
          ].includes(fit.app.module.key)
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
        Array.isArray(body) ||
        Object.keys(body).join(",") !== "issueId" ||
        !("issueId" in body) ||
        typeof body.issueId !== "string" ||
        !/^\d{1,20}$/.test(body.issueId)
      ) {
        res.status(400).json({ error: "invalid evidence issue id" });
        return;
      }
      const user = users.get(req) as ForgeUser;
      res.json({
        receipts: taskStore.listHashes(
          taskNamespace({ user, tenant: user.fit.context?.cloudId }),
          `evidence-receipts:${body.issueId}`,
        ),
      });
    },
  );

  app.post(
    "/notebook-trust",
    async (req, res, next) => {
      try {
        const fit = await verify(req.header("authorization"));
        if (
          !fit.app?.module?.key ||
          ![
            "lab-resolver",
            "lab-ui-resolver",
            "lab-issue-updated",
            "lab-reconcile",
          ].includes(fit.app.module.key)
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
    express.json({ limit: "1mb" }),
    (req, res) => {
      const body: unknown = req.body;
      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        !("projectId" in body) ||
        typeof body.projectId !== "string" ||
        !/^\d+$/.test(body.projectId) ||
        !("revision" in body) ||
        (body.revision !== null &&
          (typeof body.revision !== "string" ||
            !/^[a-f0-9]{64}$/.test(body.revision))) ||
        !("anchorIssueId" in body) ||
        (body.anchorIssueId !== null &&
          (typeof body.anchorIssueId !== "string" ||
            !/^\d{1,20}$/.test(body.anchorIssueId)))
      ) {
        res.status(400).json({ error: "invalid notebook revision" });
        return;
      }
      const sequence = "sequence" in body ? body.sequence : undefined;
      if (
        sequence !== undefined &&
        (typeof sequence !== "number" ||
          !Number.isSafeInteger(sequence) ||
          sequence < 1)
      ) {
        res.status(400).json({ error: "invalid notebook registration sequence" });
        return;
      }
      let savedOnsets: NotebookSavedOnsets | undefined;
      if ("savedOnsets" in body) {
        try {
          savedOnsets = parseNotebookOnsets(body.savedOnsets);
        } catch {
          res.status(400).json({ error: "invalid notebook saved onsets" });
          return;
        }
        if (body.revision === null && savedOnsets.length) {
          res.status(400).json({ error: "invalid notebook saved onsets" });
          return;
        }
      }
      const user = users.get(req) as ForgeUser;
      const namespace = taskNamespace({
        user,
        tenant: user.fit.context?.cloudId,
      });
      const accepted = taskStore.setNotebookRevision(
        namespace,
        body.projectId,
        body.revision,
        body.anchorIssueId,
        savedOnsets,
        sequence,
      );
      if (!accepted) {
        res.status(409).json({ error: "stale notebook registration" });
        return;
      }
      // A null revision is the reset signal: running tasks drop their cached notebook too.
      if (body.revision === null) agent.purgeInstallation(namespace);
      if (savedOnsets?.length) res.set(NOTEBOOK_ONSETS_HEADER, "2");
      res.status(204).end();
    },
  );

  app.post(
    "/data-deletion",
    async (req, res, next) => {
      try {
        const fit = await verify(req.header("authorization"));
        if (!fit.app?.module?.key || !NOTEBOOK_FUNCTIONS.includes(fit.app.module.key)) {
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
        Array.isArray(body) ||
        Object.keys(body).join(",") !== "scope" ||
        !("scope" in body) ||
        body.scope !== "installation"
      ) {
        res.status(400).json({ error: "invalid deletion scope" });
        return;
      }
      const user = users.get(req) as ForgeUser;
      const namespace = taskNamespace({
        user,
        tenant: user.fit.context?.cloudId,
      });
      agent.purgeInstallation(namespace);
      const purged = taskStore.purgeNamespace(namespace);
      if (user.fit.context?.cloudId)
        options.store.eraseLab(user.fit.context.cloudId);
      log({ event: "data.deleted", ...purged });
      res.json({ deleted: purged });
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
            req.header("x-forge-oauth-user") || undefined,
            req.header("x-forge-oauth-system") || undefined,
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
      if (typeof user.fit.principal !== "string" || !user.fit.principal.trim()) {
        log({ event: "auth.rejected", reason: "no-principal", traceId: traceId(req) });
        res.status(403).json({ error: "invoking user required" });
        return;
      }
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
      if (body.params?.id && body.method === "GetTask" && user.userToken) {
        const descriptor = taskStore.loadContinuation(
          taskNamespace(ctx),
          body.params.id,
          taskActor(ctx),
        );
        if (resumesWithoutContext(descriptor)) {
          const recovery = recoveryBus(body.params.id, ctx);
          try {
            await recover(body.params.id, ctx, recovery.bus);
          } finally {
            recovery.settle();
          }
        } else
          await recover(body.params.id, ctx, new DefaultExecutionEventBus());
      }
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
    sweep,
    close: async () => {
      clearInterval(sweeper);
      await agent.close();
      taskStore.close();
      options.store.close();
    },
  };
}

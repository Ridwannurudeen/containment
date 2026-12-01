import type { AgentCard } from "@a2a-js/sdk";
import {
  DefaultRequestHandler,
  defaultServerCallContextBuilder,
  InMemoryTaskStore,
} from "@a2a-js/sdk/server";
import { agentCardHandler, jsonRpcHandler } from "@a2a-js/sdk/server/express";
import express, { type Express, type Request } from "express";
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

export const RPC_PATH = "/a2a/json-rpc";

export interface AppOptions {
  appAri: string;
  keys: jose.JWTVerifyGetKey;
  log: Logger;
  store: LabStore;
  policy: PolicyModel;
  writeBackMode: WriteBackMode;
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
      parts?: Array<{ text?: string; data?: Record<string, unknown> }>;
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

function invocationRecord(
  req: Request,
  user: ForgeUser,
  body: RpcBody,
  mappedTaskId: string | undefined,
) {
  const message = body.params?.message;
  const data = message?.parts?.find((part) => part.data)?.data as
    | {
        invocationType?: string;
        userAccountId?: string;
        agentAccountId?: string;
        issue?: { id?: string; fields?: { key?: string } };
        comment?: { id?: string };
      }
    | undefined;
  const text = message?.parts?.find(
    (part) => typeof part.text === "string",
  )?.text;
  return {
    event: "invocation",
    method: body.method,
    rpcId: body.id,
    a2aVersionHeader: req.header("a2a-version") ?? null,
    invocationType: data?.invocationType ?? (message ? "CHAT" : undefined),
    userAccountId: data?.userAccountId,
    agentAccountId: data?.agentAccountId,
    issueKey: data?.issue?.fields?.key,
    issueId: data?.issue?.id,
    commentId: data?.comment?.id,
    contextId: message?.contextId,
    messageTaskId: message?.taskId,
    mappedTaskId,
    paramsTaskId: body.params?.id,
    textPreview: text?.slice(0, 160),
    fitSub: user.fit.sub,
    fitPrincipal: user.fit.principal,
    fitIssuedAt: user.fit.iat,
    fitExpires: user.fit.exp,
    envType: user.fit.app?.environment?.type,
    appVersion: user.fit.app?.appVersion,
    moduleKey: user.fit.app?.module?.key,
    cloudId: user.fit.context?.cloudId,
    siteUrl: user.fit.context?.siteUrl,
    installationId: user.fit.app?.installationId,
    apiBaseUrl: user.fit.app?.apiBaseUrl,
    hasUserToken: Boolean(user.userToken),
    hasSystemToken: Boolean(user.systemToken),
    traceId: req.header("x-b3-traceid"),
  };
}

export function createApp(options: AppOptions): {
  app: Express;
  agent: AsFoundAgent;
} {
  const { log } = options;
  const verify = createFitVerifier(options.appAri, options.keys);
  const taskStore = new InMemoryTaskStore();
  const agent = new AsFoundAgent({
    taskStore,
    store: options.store,
    policy: options.policy,
    log,
    writeBackMode: options.writeBackMode,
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
          reason: error.message,
          hasAuthorization: Boolean(req.header("authorization")),
          remoteAddress:
            req.header("x-forwarded-for") ?? req.socket.remoteAddress,
          traceId: req.header("x-b3-traceid"),
        });
        res.status(401).json({ error: "invalid Forge Invocation Token" });
      }
    },
    express.json({ limit: "1mb" }),
    (req, _res, next) => {
      const body = (req.body ?? {}) as RpcBody;
      const message = body.params?.message;
      let mappedTaskId: string | undefined;
      if (
        (body.method === "SendMessage" ||
          body.method === "SendStreamingMessage") &&
        message?.contextId &&
        !message.taskId
      ) {
        mappedTaskId = agent.activeTaskForContext(message.contextId);
        if (mappedTaskId) message.taskId = mappedTaskId;
      }
      log(
        invocationRecord(req, users.get(req) as ForgeUser, body, mappedTaskId),
      );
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
  return { app, agent };
}

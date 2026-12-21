import { APP_ERROR_CODE, appError } from "./app-error.ts";
import type { AgentTool, createAgentActions } from "./actions.ts";
import type { JiraTransport } from "./jira.ts";
import { evidenceError, readAppContext, sanitizeReply, trustedSite, type InstallationContext } from "./read-auth.ts";

export function readOnlyJira(request: JiraTransport): JiraTransport {
  return (path, options) => {
    if (options.method !== "GET") throw appError(APP_ERROR_CODE, "Agent tools are read-only.");
    return request(path, options);
  };
}

export function createAgentHandler(
  tool: AgentTool,
  actions: ReturnType<typeof createAgentActions>,
  appContext: () => InstallationContext,
) {
  return async (payload: unknown, context: unknown) => {
    try {
      if (!context || typeof context !== "object")
        throw appError(APP_ERROR_CODE, "The invoking Jira user could not be verified.");
      const runtime = context as {
        principal?: { accountId?: unknown };
        installContext?: unknown;
      };
      if (
        typeof runtime.principal?.accountId !== "string" ||
        !runtime.principal.accountId.trim()
      )
        throw appError(APP_ERROR_CODE, "The invoking Jira user could not be verified.");
      if (
        typeof runtime.installContext !== "string" ||
        !/^ari:cloud:jira::site\/[A-Za-z0-9-]+$/.test(runtime.installContext)
      )
        throw appError(APP_ERROR_CODE, "Agent tools require a verified Jira installation.");
      const site = trustedSite(runtime, readAppContext(appContext));
      if (payload == null && tool === "list_open_investigations") payload = {};
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        throw appError(APP_ERROR_CODE, "Invalid tool inputs.");
      const input = { ...payload } as Record<string, unknown>;
      delete input.context;
      delete input.orgId;
      const value = await actions(tool, input, site);
      const encoded = JSON.stringify(value, (_key, entry: unknown) => {
        if (typeof entry === "number" && !Number.isFinite(entry))
          throw appError(APP_ERROR_CODE,
            "The recorded metrology produces non-finite evidence.",
          );
        return entry;
      });
      if (Buffer.byteLength(encoded, "utf8") > 4_500_000)
        throw appError(APP_ERROR_CODE,
          "This evidence exceeds the tool response limit. Use the Look-back panel.",
        );
      return { ok: true, value: sanitizeReply(value) };
    } catch (error: unknown) {
      const publicError = evidenceError(error);
      return {
        ok: false,
        error:
          publicError instanceof Error
            ? publicError.message
            : "The tool could not verify current evidence.",
      };
    }
  };
}

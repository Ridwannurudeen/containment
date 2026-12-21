import { ForgeSQLAPIError } from "@forge/sql";
import {
  ExternalEndpointNotAllowedError,
  FetchError,
  HttpError,
  InvalidWorkspaceRequestedError,
  NeedsAuthenticationError,
  NotAllowedError,
  ProductEndpointNotAllowedError,
  ProxyRequestError,
  RequestProductNotAllowedError,
} from "@forge/api";
import {
  APP_ERROR_CODE,
  ERROR_CODES,
  isDeliberateAppError,
  markDeliberate,
  TransportFailureError,
} from "./app-error.ts";
import { CalibrationError } from "../../shared/engine.ts";
import { JiraError } from "./jira.ts";

const FIXED_PLATFORM_LABELS: Readonly<Record<string, string>> = {
  FUNCTION_ERR: "FUNCTION_ERR",
  REQUEST_EGRESS_ALLOWLIST_ERR: "REQUEST_EGRESS_ALLOWLIST_ERR",
  FUNCTION_FETCH_ERR: "FUNCTION_FETCH_ERR",
  NEEDS_AUTHENTICATION_ERR: "NEEDS_AUTHENTICATION_ERR",
  INVALID_REMOTE_ERR: "INVALID_REMOTE_ERR",
  INVALID_CONTAINER_SERVICE_ERR: "INVALID_CONTAINER_SERVICE_ERR",
  PROXY_ERR: "PROXY_ERR",
  SEND_EMAIL_ERR: "SEND_EMAIL_ERR",
  API_NOT_READY_ERR: "API_NOT_READY_ERR",
};

/** A fixed public label for a recognised engine, SQL or SDK error. Never a provider name. */
export function diagnosticLabel(error: Error): string | undefined {
  if (error instanceof TypeError) return "TypeError";
  if (error instanceof SyntaxError) return "SyntaxError";
  if (error instanceof RangeError) return "RangeError";
  if (error instanceof ReferenceError) return "ReferenceError";
  if (error instanceof EvalError) return "EvalError";
  if (error instanceof URIError) return "URIError";
  if (error instanceof AggregateError) return "AggregateError";
  if (error instanceof DOMException) return "DOMException";
  if (error instanceof ForgeSQLAPIError) return "ForgeSQLAPIError";
  if (error.name === "ForgeSQLError") return "ForgeSQLError";
  if (error instanceof FetchError) return "FetchError";
  if (error instanceof ProxyRequestError) return "ProxyRequestError";
  if (error instanceof ExternalEndpointNotAllowedError)
    return "ExternalEndpointNotAllowedError";
  if (error instanceof ProductEndpointNotAllowedError)
    return "ProductEndpointNotAllowedError";
  if (error instanceof RequestProductNotAllowedError)
    return "RequestProductNotAllowedError";
  if (error instanceof InvalidWorkspaceRequestedError)
    return "InvalidWorkspaceRequestedError";
  if (error instanceof NeedsAuthenticationError) return "NeedsAuthenticationError";
  if (error instanceof NotAllowedError) return "NotAllowedError";
  const name = error.name;
  if (Object.hasOwn(FIXED_PLATFORM_LABELS, name)) return FIXED_PLATFORM_LABELS[name];
  if (error instanceof HttpError) return "HttpError";
  return undefined;
}

export const FIXED_REPLY_SENTENCE =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";

export class UnexpectedReplyError extends Error {
  readonly code = ERROR_CODES.unexpected;
  constructor(label?: string) {
    super(
      label
        ? `Containment stopped on an unexpected reply from Jira or storage (${label}). Retry; if it repeats, open Configure and run Self-test.`
        : FIXED_REPLY_SENTENCE,
    );
    this.name = "UnexpectedReplyError";
  }
}

export class EvidenceUnavailable extends Error {
  constructor(cause?: unknown, step?: string) {
    super(`The requested evidence is unavailable${step ? ` (${step})` : ""}.`, { cause });
    markDeliberate(this, ERROR_CODES.evidence);
  }
}

/**
 * Converts any thrown value at its catch point into an explicit public error.
 * Deliberate app and engine refusals keep their code and message; everything
 * else becomes the fixed sentence with a fixed diagnostic label only.
 */
export function publicError(error: unknown): unknown {
  if (error instanceof TransportFailureError) return new UnexpectedReplyError();
  if (error instanceof UnexpectedReplyError) return error;
  if (error instanceof JiraError)
    return error.status === 429
      ? error
      : new EvidenceUnavailable(undefined, error.step && `${error.step}, Jira HTTP ${error.status}`);
  if (isDeliberateAppError(error)) return error;
  if (error instanceof CalibrationError)
    return markDeliberate(error, ERROR_CODES.engine);
  if (error instanceof Error)
    return new UnexpectedReplyError(diagnosticLabel(error));
  return error;
}

export { APP_ERROR_CODE };

/** Converts any raw error objects still embedded in a reply; strings are already public. */
export function sanitizeReply<T>(reply: T): T {
  if (Array.isArray(reply)) {
    for (const entry of reply) sanitizeReply(entry);
    return reply;
  }
  if (!reply || typeof reply !== "object") return reply;
  const record = reply as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const entry = record[key];
    if (key === "error" && entry instanceof Error) {
      const converted = publicError(entry);
      record[key] = converted instanceof Error ? converted.message : FIXED_REPLY_SENTENCE;
    } else if (entry && typeof entry === "object" && !(entry instanceof Error)) {
      sanitizeReply(entry);
    }
  }
  return reply;
}

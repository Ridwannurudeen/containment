export const ERROR_CODES = {
  app: "asfound.app.refusal",
  engine: "asfound.engine.refusal",
  evidence: "asfound.evidence.unavailable",
  unexpected: "asfound.unexpected.reply",
  transport: "asfound.transport.failure",
} as const;

export const APP_ERROR_CODE = ERROR_CODES.app;

const PLATFORM_FAILURE_NAMES: Readonly<Record<string, true>> = {
  FUNCTION_ERR: true,
  REQUEST_EGRESS_ALLOWLIST_ERR: true,
  FUNCTION_FETCH_ERR: true,
  NEEDS_AUTHENTICATION_ERR: true,
  INVALID_REMOTE_ERR: true,
  INVALID_CONTAINER_SERVICE_ERR: true,
  PROXY_ERR: true,
  SEND_EMAIL_ERR: true,
  API_NOT_READY_ERR: true,
};

function recognizedPlatformFailure(error: Error): boolean {
  return error.name === "ForgeSQLError" || Object.hasOwn(PLATFORM_FAILURE_NAMES, error.name);
}

const deliberate = new WeakSet<Error>();

/** Brands a deliberate app error with its explicit public code. */
export function markDeliberate<T extends Error>(
  error: T,
  code: string = APP_ERROR_CODE,
): T {
  Object.defineProperty(error, "code", {
    value: code,
    enumerable: true,
    configurable: true,
    writable: true,
  });
  deliberate.add(error);
  return error;
}

/** Runs a synchronous calculation with no transport or caller callbacks. */
export function engineCalculation<Args extends unknown[], Result>(
  calculate: (...args: Args) => Result,
  ...args: Args
): Result {
  try {
    return calculate(...args);
  } catch (error: unknown) {
    // The engine's plain Errors are domain refusals. Built-in exceptions and
    // coded runtime errors still go through the public error mapper.
    if (error instanceof Error && Object.getPrototypeOf(error) === Error.prototype && !("code" in error))
      throw markDeliberate(error, ERROR_CODES.engine);
    throw error;
  }
}

/** Creates an app-authored error with a deliberate, user-facing message and code. */
export function appError(code: typeof APP_ERROR_CODE, message: string, options?: ErrorOptions): Error;
/** Without an explicit app code the error is not a trusted public refusal. */
export function appError(message: string, options?: ErrorOptions): Error;
export function appError(
  code: string,
  messageOrOptions?: string | ErrorOptions,
  options?: ErrorOptions,
): Error {
  if (code === APP_ERROR_CODE && typeof messageOrOptions === "string")
    return markDeliberate(new Error(messageOrOptions, options), code);
  if (typeof messageOrOptions === "string")
    return new Error(messageOrOptions, options);
  if (messageOrOptions && typeof messageOrOptions === "object")
    return new Error(code, messageOrOptions);
  return new Error(code);
}

export function isDeliberateAppError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof Error &&
    deliberate.has(error) &&
    typeof (error as { code?: unknown }).code === "string"
  );
}

/** A platform transport failure whose original text must not reach a reply. */
export class TransportFailureError extends Error {
  readonly code = ERROR_CODES.transport;
  constructor() {
    super("Platform transport failed.");
    this.name = "TransportFailureError";
  }
}

/** Keeps deliberate and recognised platform errors; hides unknown transport failures. */
export function transportFailure(error: unknown): unknown {
  if (isDeliberateAppError(error)) return error;
  if (error instanceof TransportFailureError) return error;
  if (error instanceof Error && recognizedPlatformFailure(error)) return error;
  return new TransportFailureError();
}

/** Reads a platform response body, normalizing transport failures. */
export async function responseText(response: { text(): Promise<string> }): Promise<string> {
  try {
    return await response.text();
  } catch (error: unknown) {
    throw transportFailure(error);
  }
}

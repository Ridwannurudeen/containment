const deliberate = new WeakSet<Error>();

/** Marks an app-authored Error so the reply sanitizer may pass its message through. */
export function markDeliberate<T extends Error>(error: T): T {
  deliberate.add(error);
  return error;
}

/** Creates an app-authored Error with a deliberate, user-facing message. */
export function appError(message: string, options?: ErrorOptions): Error {
  return markDeliberate(new Error(message, options));
}

export function isDeliberateAppError(error: unknown): boolean {
  return error instanceof Error && deliberate.has(error);
}

/** A platform transport failure whose original text must not reach a reply. */
export class TransportFailureError extends Error {
  constructor() {
    super("Platform transport failed.");
    this.name = "TransportFailureError";
  }
}

/** Keeps classified SDK errors; hides plain transport failures behind a marker. */
export function transportFailure(error: unknown): unknown {
  if (error instanceof Error) {
    if (isDeliberateAppError(error)) return error;
    if (error.constructor !== Error || error.name !== "Error") return error;
  }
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

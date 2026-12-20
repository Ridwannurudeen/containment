import { markDeliberate } from "./app-error.ts";
/**
 * Tolerant readers for Jira response shapes. Valid payloads pass unchanged;
 * a wrong shape fails with the field path instead of an anonymous parse error.
 */
export type JsonObject = Record<string, unknown>;
export type ShapeFailure = (path: string, problem: string) => Error;

export function describeShape(value: unknown): string {
  if (value === undefined) return "was missing";
  if (value === null) return "was null";
  if (Array.isArray(value)) return "was an array";
  if (typeof value === "string")
    return value.length === 0 ? "was empty" : "was a string";
  if (typeof value === "number")
    return Number.isFinite(value) ? "was a number" : "was a non-finite number";
  if (typeof value === "boolean") return "was a boolean";
  if (typeof value === "object") return "was an object";
  return `was a ${typeof value}`;
}

export class ShapeReader {
  constructor(private readonly failure: ShapeFailure) {}

  fail(path: string, problem: string): never {
    throw this.failure(path, problem);
  }

  object(value: unknown, path: string): JsonObject {
    if (value === null || typeof value !== "object" || Array.isArray(value))
      this.fail(path, describeShape(value));
    return value as JsonObject;
  }

  optionalObject(value: unknown, path: string): JsonObject | undefined {
    if (value === undefined || value === null) return undefined;
    return this.object(value, path);
  }

  array(value: unknown, path: string): unknown[] {
    if (!Array.isArray(value)) this.fail(path, describeShape(value));
    return value;
  }

  optionalArray(value: unknown, path: string): unknown[] {
    if (value === undefined || value === null) return [];
    return this.array(value, path);
  }

  objects(value: unknown, path: string): JsonObject[] {
    return this.array(value, path).map((entry, index) =>
      this.object(entry, `${path}[${index}]`),
    );
  }

  optionalObjects(value: unknown, path: string): JsonObject[] {
    return this.optionalArray(value, path).map((entry, index) =>
      this.object(entry, `${path}[${index}]`),
    );
  }

  text(value: unknown, path: string): string {
    if (typeof value !== "string") this.fail(path, describeShape(value));
    if (value.length === 0) this.fail(path, "was empty");
    return value;
  }

  optionalText(value: unknown, path: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    return this.text(value, path);
  }

  /** A string as Jira sent it (an empty string is valid) or null, returned unchanged. */
  textOrNull(value: unknown, path: string): string | null {
    if (value === null) return null;
    if (typeof value !== "string") this.fail(path, describeShape(value));
    return value;
  }

  /** A Jira id: a non-empty string or a positive whole number, returned as a string. */
  identifier(value: unknown, path: string): string {
    if (typeof value === "string") {
      if (value.length === 0) this.fail(path, "was empty");
      return value;
    }
    if (typeof value === "number") {
      if (Number.isSafeInteger(value) && value > 0) return String(value);
      this.fail(path, "was a number that is not a positive whole number");
    }
    this.fail(path, describeShape(value));
  }

  optionalIdentifier(value: unknown, path: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    return this.identifier(value, path);
  }

  boolean(value: unknown, path: string): boolean {
    if (typeof value !== "boolean") this.fail(path, describeShape(value));
    return value;
  }

  optionalBoolean(value: unknown, path: string): boolean | undefined {
    if (value === undefined || value === null) return undefined;
    return this.boolean(value, path);
  }

  nonNegativeInteger(value: unknown, path: string): number {
    if (!Number.isSafeInteger(value) || Number(value) < 0)
      this.fail(path, "was not a non-negative whole number");
    return Number(value);
  }
}

/** A fixed, value-free message for a release validator invocation shape Jira sent wrongly. */
export class ReleaseValidatorPayloadError extends Error {
  constructor(message: string) {
    super(message);
    markDeliberate(this);
  }
}

function payloadField(value: unknown, path: string): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new ReleaseValidatorPayloadError(
      `Invalid workflow invocation: ${path} ${describeShape(value)}.`,
    );
  return value as JsonObject;
}

function payloadIdentifier(value: unknown, path: string): string {
  if (typeof value === "string") {
    if (/^\d{1,32}$/.test(value)) return value;
    throw new ReleaseValidatorPayloadError(
      `Invalid workflow invocation: ${path} was not a numeric string of up to 32 digits.`,
    );
  }
  if (typeof value === "number") {
    if (Number.isSafeInteger(value) && value > 0) return String(value);
    throw new ReleaseValidatorPayloadError(
      `Invalid workflow invocation: ${path} was not a positive whole number.`,
    );
  }
  throw new ReleaseValidatorPayloadError(
    `Invalid workflow invocation: ${path} ${describeShape(value)}.`,
  );
}

/** Reads the release validator invocation: issue id and destination status id. */
export function releaseValidatorIds(input: JsonObject): {
  issueId: string;
  targetId: string;
} {
  const issue = payloadField(input.issue, "issue");
  const transition = payloadField(input.transition, "transition");
  const destination = payloadField(transition.to, "transition.to");
  return {
    issueId: payloadIdentifier(issue.id, "issue.id"),
    targetId: payloadIdentifier(destination.id, "transition.to.id"),
  };
}

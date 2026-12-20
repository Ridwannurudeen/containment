import type { Check } from "./reply-shapes.ts";

export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const string = (value: unknown): value is string => typeof value === "string";
export const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export const PLATFORM_READ_ERROR =
  "Forge did not return a reply. This can happen on the first open after install or an update.";
export const PLATFORM_WRITE_ERROR =
  "Forge did not confirm this action. Refresh to see whether it finished before trying again.";

export class PlatformReplyError extends Error {
  name = "PlatformReplyError";
}

export type Payload = Record<string, unknown> | undefined;
export type Decoder<T = unknown> = (value: unknown, payload: Payload) => value is T;
export type Contract = Record<string, Decoder>;
export type ReplyValue<D> = D extends Decoder<infer T> ? T : never;
type Reply<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; pending?: "storage"; retryAfterSeconds?: number };

export function replyError(name: string, payload: Payload) {
  const read = /Snapshot$|^(?:bootstrap|projectDetails|preflightWorkflow|selfTest|storedEvidence|whatIf|onsetCandidates|preview|listCases|openCase)/.test(name) ||
    (name === "legacyLotCustomer" && payload?.use === undefined && payload?.version === undefined);
  return new PlatformReplyError(read ? PLATFORM_READ_ERROR : PLATFORM_WRITE_ERROR);
}

export function decodeReply<C extends Contract, K extends keyof C & string>(
  contract: C,
  name: K,
  response: unknown,
  payload: Payload,
): Reply<ReplyValue<C[K]>>;
export function decodeReply(
  contract: Contract, name: string, response: unknown, payload: Payload,
): Reply<unknown> {
  const body = object(response) && Object.hasOwn(response, "body") ? response.body : response;
  if (object(body)) {
    if (body.ok === true && Object.hasOwn(contract, name) &&
      contract[name](body.value, payload))
      return { ok: true, value: body.value };
    if (body.ok === false && string(body.error)) {
      if (body.pending === undefined) return { ok: false, error: body.error };
      if (body.pending === "storage" &&
        (body.retryAfterSeconds === undefined ||
          (number(body.retryAfterSeconds) && body.retryAfterSeconds >= 0)))
        return { ok: false, error: body.error, pending: body.pending, retryAfterSeconds: body.retryAfterSeconds };
    }
  }
  throw replyError(name, payload);
}

/** Match a receipt to the identity the caller sent. */
export function lotReceipt<T extends { lotId: string }>(check: Check<T>): Decoder<T> {
  return (value, payload): value is T =>
    check(value) && (payload?.lotId === undefined || value.lotId === payload.lotId);
}

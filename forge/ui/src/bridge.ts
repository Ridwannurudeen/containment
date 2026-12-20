import {
  invoke,
  requestJira,
  requestTeamworkGraph,
  router,
  view,
} from "@forge/bridge";
import { Jira, realtime } from "@forge/bridge/realtime";
import {
  MeasurementSaveOutcomeUnknown,
  StoragePendingError,
  type Client,
} from "./client.ts";
import { ATTACH_FAILED, attachRecord } from "./impact-record.ts";
import { PLATFORM_READ_ERROR, PLATFORM_WRITE_ERROR, PlatformReplyError, validReply } from "./platform-reply.ts";

type Reply<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: string;
      pending?: "storage";
      retryAfterSeconds?: number;
    };
const CHANNEL = "asfound-notebook";
const options = { contextOverrides: [Jira.Project] };
const MEASUREMENT_REPLY_TIMEOUT_MS = 30_000;
const READ_REQUEST = /Snapshot$|^(?:stored|whatIf|onset|preview|list|openC)/;

const fixed = (message: string) => () => {
  throw new PlatformReplyError(message);
};

export const client: Client = {
  async request<T>(
    name: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const request = invoke<Reply<T>>(name, payload);
    const save = name === "saveMeasurements";
    let reply: Reply<T> & { ok?: unknown; error?: unknown; value?: T };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await (save
        ? Promise.race([
            request,
            new Promise<never>((_resolve, reject) => {
              timeout = setTimeout(
                () => reject(new Error("Forge did not return a measurement reply in time.")),
                MEASUREMENT_REPLY_TIMEOUT_MS,
              );
            }),
          ])
        : request);
      const envelope = response as { body?: unknown } | null | undefined;
      const body = (envelope?.body ?? envelope) as typeof reply | null | undefined;
      if (
        !body ||
        (body.ok === true
          ? !("value" in body) ||
            !validReply(name, (body as { value: unknown }).value, payload)
          : body.ok !== false || typeof body.error !== "string")
      )
        throw 0;
      reply = body;
    } catch (cause: unknown) {
      throw save
        ? new MeasurementSaveOutcomeUnknown(cause)
        : new PlatformReplyError(
            READ_REQUEST.test(name) ? PLATFORM_READ_ERROR : PLATFORM_WRITE_ERROR,
          );
    } finally {
      clearTimeout(timeout);
    }
    if (!reply.ok) {
      if (reply.pending === "storage")
        throw new StoragePendingError(reply.error, reply.retryAfterSeconds);
      throw new Error(reply.error);
    }
    return reply.value;
  },
  async watch(onChange, onError) {
    const subscription = await realtime.subscribe(
      CHANNEL,
      (_payload, error) => {
        if (error) onError();
        else onChange();
      },
      options,
    );
    return () => subscription.unsubscribe();
  },
  async notify() {
    const result = await realtime.publish(CHANNEL, { changed: true }, options);
    if (result.errors?.length) throw new Error("Live updates are unavailable.");
  },
  openIssue: (issueKey) =>
    router.open({ target: "issue", issueKey }).catch(fixed(PLATFORM_WRITE_ERROR)),
  openLab: () =>
    router.navigate({ target: "module", moduleKey: "asfound-lab" }).catch(fixed(PLATFORM_WRITE_ERROR)),
  graph: {
    async cloudId() {
      const context = await view.getContext().catch(fixed(PLATFORM_READ_ERROR));
      const cloudId =
        context && typeof context === "object"
          ? (context as { cloudId?: unknown }).cloudId
          : undefined;
      if (typeof cloudId !== "string" || !cloudId)
        throw new Error("The site id is unavailable.");
      return cloudId;
    },
    query: requestTeamworkGraph,
  },
  async attachRecord(file) {
    const context = await view.getContext().catch(fixed(ATTACH_FAILED));
    const extension =
      context && typeof context === "object"
        ? (context as { extension?: unknown }).extension
        : undefined;
    const issue =
      extension && typeof extension === "object"
        ? (extension as { issue?: unknown }).issue
        : undefined;
    const issueId =
      issue && typeof issue === "object"
        ? (issue as { id?: unknown }).id
        : undefined;
    if (issueId === undefined)
      throw new Error("This view has no work item to attach the record to.");
    if (typeof issueId !== "string" && typeof issueId !== "number")
      throw new Error("The work item could not be identified.");
    await attachRecord(requestJira, String(issueId), file);
  },
};

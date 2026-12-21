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
import {
  decodeReply, replyError, PLATFORM_READ_ERROR, PLATFORM_WRITE_ERROR,
  PlatformReplyError, type Contract,
} from "./platform-reply.ts";

const CHANNEL = "asfound-notebook";
const options = { contextOverrides: [Jira.Project] };
const MEASUREMENT_REPLY_TIMEOUT_MS = 30_000;

const fixed = (message: string) => () => {
  throw new PlatformReplyError(message);
};

export const client: Client = {
  async request<T>(
    name: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const save = name === "saveMeasurements";
    let reply: ReturnType<typeof decodeReply>;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = Promise.all([invoke<unknown>(name, payload), import("./lab-replies.ts")]);
      const [response, { labReplies }] = await (save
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
      const contract: Contract = labReplies;
      reply = decodeReply(contract, name, response, payload);
    } catch (cause: unknown) {
      throw save
        ? new MeasurementSaveOutcomeUnknown(cause)
        : replyError(name, payload);
    } finally {
      clearTimeout(timeout);
    }
    if (!reply.ok) {
      if (reply.pending === "storage")
        throw new StoragePendingError(reply.error, reply.retryAfterSeconds);
      throw new Error(reply.error);
    }
    return reply.value as T;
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
  async openLab() {
    const context = await view.getContext().catch(fixed(PLATFORM_READ_ERROR));
    const projectKey =
      context && typeof context === "object"
        ? (context as { extension?: { project?: { key?: unknown } } }).extension?.project?.key
        : undefined;
    if (typeof projectKey !== "string" || !projectKey)
      throw new Error("The Lab page could not be opened: this view has no Jira space.");
    await router
      .navigate({ target: "module", moduleKey: "asfound-lab", projectKey })
      .catch(fixed(PLATFORM_WRITE_ERROR));
  },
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

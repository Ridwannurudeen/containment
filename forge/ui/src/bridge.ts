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
import { attachRecord } from "./impact-record.ts";
import { PLATFORM_READ_ERROR, PLATFORM_WRITE_ERROR, PlatformReplyError } from "./platform-reply.ts";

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

export const client: Client = {
  async request<T>(
    name: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const request = invoke<Reply<T>>(name, payload);
    let response: Awaited<typeof request>;
    if (name === "saveMeasurements") {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        response = await Promise.race([
          request,
          new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(
              () => reject(new Error("Forge did not return a measurement reply in time.")),
              MEASUREMENT_REPLY_TIMEOUT_MS,
            );
          }),
        ]);
      } catch (cause: unknown) {
        throw new MeasurementSaveOutcomeUnknown(cause);
      } finally {
        clearTimeout(timeout);
      }
    } else {
      response = await request.catch(() => {
        throw new PlatformReplyError(
          READ_REQUEST.test(name) ? PLATFORM_READ_ERROR : PLATFORM_WRITE_ERROR,
        );
      });
    }
    const reply = "body" in response ? response.body : response;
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
  openIssue: (issueKey) => router.open({ target: "issue", issueKey }),
  openLab: () =>
    router.navigate({ target: "module", moduleKey: "asfound-lab" }),
  graph: {
    async cloudId() {
      const { cloudId } = await view.getContext();
      if (!cloudId) throw new Error("The site id is unavailable.");
      return cloudId;
    },
    query: requestTeamworkGraph,
  },
  async attachRecord(file) {
    const { extension } = await view.getContext();
    if (extension.issue?.id === undefined)
      throw new Error("This view has no work item to attach the record to.");
    await attachRecord(requestJira, String(extension.issue.id), file);
  },
};

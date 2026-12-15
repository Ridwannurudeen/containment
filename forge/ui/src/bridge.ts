import {
  invoke,
  requestJira,
  requestTeamworkGraph,
  router,
  view,
} from "@forge/bridge";
import { Jira, realtime } from "@forge/bridge/realtime";
import type { Client } from "./client.ts";
import { attachRecord } from "./impact-record.ts";

type Reply<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };
const CHANNEL = "asfound-notebook";
const options = { contextOverrides: [Jira.Project] };

export const client: Client = {
  async request<T>(
    name: string,
    payload?: Record<string, unknown>,
  ): Promise<T> {
    const response = await invoke<Reply<T>>(name, payload);
    const reply = "body" in response ? response.body : response;
    if (!reply.ok) throw new Error(reply.error);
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

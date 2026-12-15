import { createHash } from "node:crypto";
import { canonical } from "../../shared/engine.ts";
import { tokenAccount } from "./helpers.js";
import { SAMPLES } from "../../shared/sample-lab.ts";
import type { JiraIssue } from "../../forge/src/jira.ts";
import { sampleRecords } from "../../forge/src/service.ts";
import type { SiteSettings } from "../../forge/src/records.ts";
import {
  notebookExport,
  type NotebookSavedOnsets,
} from "../../forge/src/notebook.ts";

/**
 * True when every Jira read went out as the person and the app token only wrote,
 * looked up its own comments, or asked who the app is.
 */
export function readsOnlyAsPerson(
  requests: { path: string; token: string | null; method?: string }[],
  person = "Bearer user-token-for-test",
): boolean {
  return requests.every((request) => {
    if (request.path === "/rest/api/3/myself") return true;
    const method = request.method ?? "GET";
    const write =
      request.path.endsWith("/comment") ||
      (method !== "GET" && !request.path.endsWith("/search/jql"));
    return write
      ? Boolean(request.token?.startsWith("Bearer system-token"))
      : request.token === person;
  });
}

export function notebookFixture(
  policy: SiteSettings["policy"] = "step",
  sampleId: "mass-v2" | "mass-v3" = "mass-v2",
) {
  const settings: SiteSettings = {
    projectId: "10",
    issueTypeId: "11",
    linkTypeId: "12",
    policy,
    writeBack: "system",
    recordsMode: "jira",
  };
  const sample = SAMPLES[sampleId];
  const lab = sample.lab();
  const records = sampleRecords(sample).map((record, i) => ({
    record,
    issueId: String(100 + i),
    issueKey: `LAB-${100 + i}`,
    ready: true,
  }));
  const failure = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.result === "fail",
  )!;
  const properties = new Map<string, unknown>();
  const comments: unknown[] = [];
  let lastCommentId = 0;
  const requests: { path: string; token: string | null; method?: string }[] = [];
  /** Accounts that cannot see the project: Jira answers 404 for every work item. */
  const hiddenFrom = new Set<string>();
  /** Permissions an account lacks, as `${accountId}:${PERMISSION}`. */
  const lacking = new Set<string>();
  /** "accountId:issueIdOrKey" pairs for hiding individual work items. */
  const hiddenIssues = new Set<string>();
  const linkedIssues = new Map<string, JiraIssue>();
  const issues = new Map(
    records.map((entry) => {
      const record = entry.record;
      const targets =
        record.kind === "calibration"
          ? [
              record.data.instrumentId,
              ...(record.data.standardId ? [record.data.standardId] : []),
            ]
          : record.kind === "lot"
            ? record.data.instrumentIds
            : [];
      return [
        entry.issueId,
        {
          id: entry.issueId,
          key: entry.issueKey,
          fields: {
            summary: "",
            description: null,
            project: { id: settings.projectId },
            status: {
              name:
                record.kind === "calibration" && record.data.result === "fail"
                  ? "Failed"
                  : "To Do",
            },
            labels: ["asfound-sample-v1"],
            issuelinks: targets.map((target) => ({
              type: { id: settings.linkTypeId },
              outwardIssue: {
                id: records.find(
                  (parent) =>
                    parent.record.kind === "instrument" &&
                    parent.record.data.id === target,
                )!.issueId,
              },
            })),
          },
          properties: { asfound: record },
        },
      ];
    }),
  );
  function publish(savedOnsets?: NotebookSavedOnsets) {
    if (savedOnsets) {
      const published = notebookExport({
        settings,
        records,
        measurements: lab.measurements,
        checks: lab.checks ?? [],
        savedOnsets,
      });
      published.chunks.forEach((chunk, i) =>
        properties.set(published.index.chunks[i], chunk),
      );
      properties.set("asfound-notebook", published.index);
      return published.index.revision;
    }
    const serialized = canonical({
      settings,
      records,
      measurements: lab.measurements,
      checks: lab.checks ?? [],
    });
    const revision = createHash("sha256").update(serialized).digest("hex");
    const key = `asfound-notebook-${revision}-0`;
    properties.set(key, { version: 1, revision, index: 0, data: serialized });
    properties.set("asfound-notebook", {
      version: 1,
      ready: true,
      revision,
      chunks: [key],
    });
    return revision;
  }
  const anchorIssueId = records
    .filter((entry) => entry.record.kind === "calibration")
    .map((entry) => entry.issueId)
    .sort((a, b) => Number(a) - Number(b))[0]!;
  let revision = publish();
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    requests.push({
      path,
      token: new Headers(init?.headers).get("authorization"),
      method: init?.method ?? "GET",
    });
    const who = tokenAccount(new Headers(init?.headers).get("authorization"));
    if (path === "/rest/api/3/myself")
      return who
        ? Response.json(who)
        : Response.json({ accountId: "asfound-app", accountType: "app" });
    if (path === "/rest/api/3/mypermissions") {
      const names =
        new URL(String(input)).searchParams.get("permissions")?.split(",") ??
        [];
      return Response.json({
        permissions: Object.fromEntries(
          names.map((name) => [
            name,
            { havePermission: !lacking.has(`${who?.accountId}:${name}`) },
          ]),
        ),
      });
    }
    // Real Jira answers a search the caller cannot see with 200 and no issues.
    if (
      who &&
      /\/issue\/[^/]+$/.test(path) &&
      hiddenIssues.has(`${who.accountId}:${path.split("/").pop()}`)
    )
      return new Response("", { status: 404 });
    if (who && hiddenFrom.has(who.accountId) && path === "/rest/api/3/search/jql")
      return Response.json({ issues: [], isLast: true });
    if (who && hiddenFrom.has(who.accountId))
      return Response.json(
        { errorMessages: ["Issue does not exist or you do not have permission to see it."] },
        { status: 404 },
      );
    if (path === "/rest/api/3/search/jql")
      return Response.json({ issues: [...issues.values()], isLast: true });
    const match =
      /^\/rest\/api\/3\/issue\/([^/]+)(?:\/properties\/([^/]+)|\/(comment)(?:\/([^/]+))?)?$/.exec(
        path,
      );
    if (!match) return new Response("", { status: 404 });
    const issue =
      issues.get(match[1]) ??
      linkedIssues.get(match[1]) ??
      [...issues.values(), ...linkedIssues.values()].find((entry) => entry.key === match[1]);
    if (!issue) return new Response("", { status: 404 });
    if (match[2] && init?.method === "PUT") {
      properties.set(match[2], JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }
    if (match[2])
      return properties.has(match[2])
        ? Response.json({ value: properties.get(match[2]) })
        : new Response("", { status: 404 });
    if (match[3]) {
      const withId = (value: unknown) => {
        const entry = value as { id?: string };
        entry.id ??= String(++lastCommentId);
        return entry as { id: string };
      };
      if (init?.method === "PUT") {
        const entry = comments.find((value) => withId(value).id === match[4]);
        if (!entry) return new Response("", { status: 404 });
        (entry as { body?: unknown }).body = (
          JSON.parse(String(init.body)) as { body: unknown }
        ).body;
        return new Response(null, { status: 204 });
      }
      if (init?.method === "DELETE") {
        const at = comments.findIndex((value) => withId(value).id === match[4]);
        if (at < 0) return new Response("", { status: 404 });
        comments.splice(at, 1);
        return new Response(null, { status: 204 });
      }
      if (init?.method === "POST") {
        const body = withId(JSON.parse(String(init.body)));
        comments.push(body);
        return Response.json(
          {
            id: body.id,
            author: {
              accountId: "asfound-app",
              displayName: "App",
              accountType: "app",
            },
          },
          { status: 201 },
        );
      }
      return Response.json({
        comments: comments.map((value) => ({
          ...(value as object),
          id: withId(value).id,
          author: (value as { author?: unknown }).author ?? {
            accountId: "asfound-app",
            accountType: "app",
          },
        })),
        total: comments.length,
      });
    }
    const requested =
      new URL(String(input)).searchParams.get("properties")?.split(",") ?? [];
    return Response.json({
      ...issue,
      properties: {
        ...issue.properties,
        ...Object.fromEntries(
          requested
            .filter((key) => properties.has(key))
            .map((key) => [key, properties.get(key)]),
        ),
      },
    });
  };
  return {
    settings,
    lab,
    records,
    failure,
    issues,
    linkedIssues,
    properties,
    comments,
    requests,
    hiddenFrom,
    lacking,
    hiddenIssues,
    fetchImpl,
    anchorIssueId,
    get revision() {
      return revision;
    },
    publish(savedOnsets?: NotebookSavedOnsets) {
      revision = publish(savedOnsets);
      return revision;
    },
  };
}

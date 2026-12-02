import api, {
  assumeTrustedRoute,
  getAppContext,
  invokeRemote,
  type AppContext,
} from "@forge/api";
import { makeResolver, type Request } from "@forge/resolver";
import { sampleLab } from "../../shared/sample-lab.ts";
import { Database } from "./database.ts";
import { Jira } from "./jira.ts";
import type { SiteSettings } from "./records.ts";
import {
  eventIssueId,
  LabService,
  sampleRecords,
  SAMPLE_FAILURE_ID,
} from "./service.ts";

type Context = Record<string, unknown>;
type InstallationContext = Pick<AppContext, "installation">;

export function trustedSite(
  context: unknown,
  runtime: InstallationContext,
): string {
  const trusted =
    context !== null && typeof context === "object" ? (context as Context) : {};
  const supplied = trusted.cloudId;
  const installationSite =
    typeof trusted.installContext === "string"
      ? /^ari:cloud:jira::site\/([A-Za-z0-9-]+)$/.exec(
          trusted.installContext,
        )?.[1]
      : undefined;
  const installed = [
    ...new Set(
      runtime.installation?.contexts.flatMap((entry) =>
        entry.cloudId ? [entry.cloudId] : [],
      ) ?? [],
    ),
  ];
  const site =
    typeof supplied === "string"
      ? supplied
      : (installationSite ??
        (installed.length === 1 ? installed[0] : undefined));
  if (
    !site ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/.test(site) ||
    (installationSite && installationSite !== site) ||
    (installed.length > 0 && !installed.includes(site))
  ) {
    throw new Error(
      "The Jira installation context could not be verified. Reload the page and retry.",
    );
  }
  return site;
}

interface AdminDependencies {
  db: Pick<
    Database,
    "getSettings" | "listRecords" | "listMeasurements" | "listChecks"
  >;
  jira: Pick<Jira, "projects" | "project" | "linkTypes">;
  user: Pick<Jira, "requireAdmin">;
  service: Pick<
    LabService,
    "configure" | "createSample" | "resetSample" | "run"
  >;
  appContext(): InstallationContext;
  recordsMode: SiteSettings["recordsMode"];
}

function payloadObject(value: unknown): Context {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid request.");
  return value as Context;
}

export function createAdminResolver(dependencies: AdminDependencies) {
  const handlers: Record<
    string,
    (request: Request<unknown>) => Promise<unknown>
  > = {};
  function define(
    name: string,
    operation: (site: string, payload: unknown) => Promise<unknown>,
  ) {
    handlers[name] = async ({ context, payload }) => {
      try {
        await dependencies.user.requireAdmin();
        const site = trustedSite(context, dependencies.appContext());
        return { ok: true, value: await operation(site, payload) };
      } catch (error: unknown) {
        return {
          ok: false,
          error:
            error instanceof Error
              ? error.message
              : "The operation failed. Retry the action.",
        };
      }
    };
  }

  define("bootstrap", async (site) => {
    const [settings, projects, linkTypes, records, measurements, checks] =
      await Promise.all([
        dependencies.db.getSettings(site),
        dependencies.jira.projects(),
        dependencies.jira.linkTypes(),
        dependencies.db.listRecords(site),
        dependencies.db.listMeasurements(site),
        dependencies.db.listChecks(site),
      ]);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === SAMPLE_FAILURE_ID &&
        entry.ready,
    );
    const expected = sampleLab();
    const ready =
      sampleRecords().every((record) =>
        records.some(
          (entry) =>
            entry.ready &&
            entry.record.kind === record.kind &&
            entry.record.data.id === record.data.id,
        ),
      ) &&
      expected.measurements.every((row) =>
        measurements.some((stored) => stored.id === row.id),
      ) &&
      (expected.checks ?? []).every((row) =>
        checks.some((stored) => stored.id === row.id),
      );
    return {
      settings: settings ?? null,
      projects,
      linkTypes,
      recordsMode: dependencies.recordsMode,
      sample: { count: records.length, ready },
      failure: failure?.issueId
        ? { id: failure.issueId, key: failure.issueKey }
        : null,
    };
  });
  define("projectDetails", async (_site, input) => {
    const payload = payloadObject(input);
    if (
      typeof payload.projectId !== "string" ||
      !/^\d+$/.test(payload.projectId)
    )
      throw new Error("Choose a software space.");
    const project = await dependencies.jira.project(payload.projectId);
    if (project.projectTypeKey !== "software")
      throw new Error("Choose a software space.");
    return {
      issueTypes: (project.issueTypes ?? []).filter((entry) => !entry.subtask),
    };
  });
  define("saveSettings", async (site, input) => {
    const payload = payloadObject(input);
    await dependencies.service.configure(
      site,
      { ...payload, recordsMode: dependencies.recordsMode },
      dependencies.recordsMode,
    );
    return { message: "Settings saved." };
  });
  define("createSample", (site) => dependencies.service.createSample(site));
  define("resetSample", async (site, input) => {
    if (payloadObject(input).confirmation !== "RESET")
      throw new Error("Type RESET to confirm sample deletion.");
    return dependencies.service.resetSample(site);
  });
  define("runLookBack", async (site) => {
    const records = await dependencies.db.listRecords(site);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" &&
        entry.record.data.id === SAMPLE_FAILURE_ID &&
        entry.ready,
    );
    if (!failure?.issueId)
      throw new Error("Create the sample lab before running its look-back.");
    const report = await dependencies.service.run(site, failure.issueId);
    if (!report)
      throw new Error(
        "The sample calibration is not ready for look-back. Finish creating the sample and retry.",
      );
    return { counts: report.counts, policy: report.policy, hash: report.hash };
  });
  return makeResolver(handlers);
}

const db = new Database();
const jira = new Jira((path, options) =>
  api.asApp().requestJira(assumeTrustedRoute(path), options),
);
const user = new Jira((path, options) =>
  api.asUser().requestJira(assumeTrustedRoute(path), options),
);
const service = new LabService(db, jira, async (...[, projectId, revision]) => {
  const message =
    "The notebook transport could not be verified. Retry the action.";
  const response = await invokeRemote("asfound-remote", {
    path: "/notebook-trust",
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, revision }),
  }).catch(() => {
    throw new Error(message);
  });
  if (!response.ok) throw new Error(message);
});

export const handler = createAdminResolver({
  db,
  jira,
  user,
  service,
  appContext: getAppContext,
  recordsMode:
    process.env.ASFOUND_RECORDS === "forge-storage" ? "forge-storage" : "jira",
});

export async function issueUpdated(
  event: unknown,
  context: unknown,
): Promise<void> {
  const issueId = eventIssueId(event);
  if (!issueId) return;
  await service.run(trustedSite(context, getAppContext()), issueId);
}

export async function reconcile(
  _event: unknown,
  context: unknown,
): Promise<{ statusCode: number }> {
  await service.reconcile(trustedSite(context, getAppContext()));
  return { statusCode: 204 };
}

import type { AppContext } from "@forge/api";
import type { Database } from "./database.ts";
import { JiraError, type Jira, type JiraIssue } from "./jira.ts";
import type { SiteSettings } from "./records.ts";
import type { LabSnapshot } from "./service.ts";

export type InstallationContext = Pick<AppContext, "installation">;

export class EvidenceUnavailable extends Error {
  constructor() {
    super("The requested evidence is unavailable.");
  }
}

export function evidenceError(error: unknown): unknown {
  return error instanceof JiraError && error.status !== 429
    ? new EvidenceUnavailable()
    : error;
}

export async function requireEvidenceBrowse(
  user: Pick<Jira, "requirePermission">,
  projectId: string,
) {
  try {
    await user.requirePermission(projectId, "BROWSE_PROJECTS");
  } catch (error: unknown) {
    if (error instanceof JiraError && error.status === 429) throw error;
    throw new EvidenceUnavailable();
  }
}

export async function readEvidenceIssue(
  user: Pick<Jira, "issue">,
  projectId: string,
  id: string,
): Promise<JiraIssue> {
  try {
    const issue = await user.issue(id);
    if (issue.id === id && issue.fields.project.id === projectId) return issue;
  } catch (error: unknown) {
    if (error instanceof JiraError && error.status === 429) throw error;
    throw new EvidenceUnavailable();
  }
  throw new EvidenceUnavailable();
}

export function trustedSite(
  context: unknown,
  runtime: InstallationContext,
): string {
  const trusted =
    context !== null && typeof context === "object"
      ? (context as Record<string, unknown>)
      : {};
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
  )
    throw new Error(
      "The Jira installation context could not be verified. Reload the page and retry.",
    );
  return site;
}

export async function authorizeLabRead(
  database: Pick<Database, "listRecords">,
  user: Pick<Jira, "issue" | "requirePermission">,
  site: string,
  settings: Pick<SiteSettings, "projectId">,
  issueId?: string,
  calibration = false,
  resetItemRetired?: (id: string) => Promise<boolean>,
) {
  const issues = new Map<string, JiraIssue>();
  const read = async (id: string) => {
    const issue = await readEvidenceIssue(user, settings.projectId, id);
    issues.set(id, issue);
    return issue;
  };
  await requireEvidenceBrowse(user, settings.projectId);
  if (issueId) await read(issueId);
  let records = await database.listRecords(site);
  if (
    issueId &&
    !records.some(
      (entry) =>
        entry.issueId === issueId &&
        (!calibration || entry.record.kind === "calibration"),
    )
  )
    throw new EvidenceUnavailable();
  await Promise.all(
    [
      ...new Set(
        records.flatMap((entry) => (entry.issueId ? [entry.issueId] : [])),
      ),
    ]
      .filter((id) => id !== issueId)
      .map(async (id) => {
        try {
          await read(id);
        } catch (error: unknown) {
          if (!(error instanceof EvidenceUnavailable) || !(await resetItemRetired?.(id)))
            throw error;
        }
      }),
  );
  if (resetItemRetired)
    records = records.filter((entry) => !entry.issueId || issues.has(entry.issueId));
  const verifyRecords = async (value: typeof records) => {
    await Promise.all(
      [...new Set(value.flatMap((entry) => entry.issueId ? [entry.issueId] : []))]
        .filter((id) => !issues.has(id))
        .map(read),
    );
  };
  return {
    records,
    issues,
    readIssue: read,
    verifyRecords,
    async verifySnapshot(value: LabSnapshot) {
      if (value.settings.projectId !== settings.projectId)
        throw new EvidenceUnavailable();
      await verifyRecords(value.records);
    },
  };
}

import type { AppContext } from "@forge/api";
import type { Database } from "./database.ts";
import type { Jira, JiraIssue } from "./jira.ts";
import type { SiteSettings } from "./records.ts";
import type { LabSnapshot } from "./service.ts";

export type InstallationContext = Pick<AppContext, "installation">;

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
  settings: SiteSettings,
  issueId?: string,
  calibration = false,
) {
  const issues = new Map<string, JiraIssue>();
  const read = async (id: string, message: string) => {
    const issue = await user.issue(id);
    if (issue.id !== id || issue.fields.project.id !== settings.projectId)
      throw new Error(message);
    issues.set(id, issue);
  };
  if (issueId)
    await read(issueId, "Open the lab in its configured software space.");
  await user.requirePermission(settings.projectId, "BROWSE_PROJECTS");
  const records = await database.listRecords(site);
  if (
    calibration &&
    !records.some(
      (entry) =>
        entry.issueId === issueId && entry.record.kind === "calibration",
    )
  )
    throw new Error("Choose a mapped failed Calibration from this lab.");
  await Promise.all(
    [
      ...new Set(
        records.flatMap((entry) => (entry.issueId ? [entry.issueId] : [])),
      ),
    ]
      .filter((id) => id !== issueId)
      .map((id) =>
        read(id, "A lab item is outside the configured software space."),
      ),
  );
  return {
    records,
    issues,
    async verifySnapshot(value: LabSnapshot, refresh = false) {
      if (value.settings.projectId !== settings.projectId)
        throw new Error(
          "The configured software space changed. Reload the page.",
        );
      await Promise.all(
        [
          ...new Set(
            value.records.flatMap((entry) =>
              entry.issueId ? [entry.issueId] : [],
            ),
          ),
        ]
          .filter((id) => refresh || !issues.has(id))
          .map((id) =>
            read(id, "A lab item is outside the configured software space."),
          ),
      );
    },
  };
}

import { randomUUID } from "node:crypto";
import type { Database, MappedRecord } from "./database.ts";
import { JiraError, SAMPLE_LABEL, type Jira, type JiraIssue } from "./jira.ts";
import { parseRecord, type LabRecord, type SiteSettings } from "./records.ts";
import { sampleOf, sampleRecords } from "./service.ts";

export interface SetupCheck {
  name: string;
  ok: boolean;
  message: string;
}

export interface SetupResult {
  ok: boolean;
  checks: SetupCheck[];
}

type Notebook = Pick<
  Database,
  | "probeStorage"
  | "acquireLease"
  | "releaseLease"
  | "getSettings"
  | "isResetting"
  | "listRecords"
>;
type App = Pick<
  Jira,
  "project" | "requirePermission" | "linkTypes" | "issue" | "probeProperty"
>;
class SetupError extends Error {}

const identity = (record: LabRecord) => `${record.kind}:${record.data.id}`;
const checkNames = [
  "App permissions",
  "Software space",
  "Issue links",
  "Property write",
  "SQL storage",
] as const;
type CheckName = (typeof checkNames)[number];

export class SetupSelfTest {
  constructor(
    private readonly db: Notebook,
    private readonly jira: App,
  ) {}

  async run(site: string): Promise<SetupResult> {
    const checks: SetupCheck[] = checkNames.map((name) => ({
      name,
      ok: false,
      message:
        "Save the software space settings, then run the self-test again.",
    }));
    const result = () => ({ ok: checks.every((check) => check.ok), checks });
    const set = (name: CheckName, ok: boolean, message: string) => {
      Object.assign(checks.find((check) => check.name === name)!, {
        ok,
        message,
      });
    };
    const check = async (
      name: CheckName,
      fallback: string,
      operation: () => Promise<string>,
    ) => {
      try {
        set(name, true, await operation());
      } catch (error: unknown) {
        set(
          name,
          false,
          error instanceof SetupError
            ? error.message
            : error instanceof JiraError && [401, 403].includes(error.status)
              ? `Jira returned ${error.status}. Ask a Jira administrator to upgrade this app installation and re-consent to its requested permissions, then grant the app role access to the configured software space and retry.`
              : fallback,
        );
      }
    };
    await check(
      "SQL storage",
      "Forge SQL write, read or cleanup failed. Ask the installer to check that this environment's SQL database is provisioned and its schema migrations succeeded, then retry.",
      async () => {
        await this.db.probeStorage(site);
        return "Forge SQL wrote and read an isolated diagnostic row, then verified its removal.";
      },
    );
    const owner = randomUUID();
    let locked = false;
    try {
      locked = await this.db.acquireLease(site, "sample", owner, 300);
      if (!locked) {
        for (const name of checkNames.filter((name) => name !== "SQL storage"))
          set(
            name,
            false,
            "Another lab operation is running. Wait for it to finish, then run the self-test again.",
          );
        return result();
      }
      let settings: SiteSettings | undefined;
      try {
        settings = await this.db.getSettings(site);
        if (await this.db.isResetting(site)) {
          for (const name of checkNames.filter(
            (name) => name !== "SQL storage",
          ))
            set(
              name,
              false,
              "Finish Reset sample lab, create the sample again, then run the self-test.",
            );
          return result();
        }
      } catch {
        set(
          "SQL storage",
          false,
          "Forge SQL could not read the lab settings. Ask the installer to verify this environment's SQL database and migrations, then retry.",
        );
        for (const name of checkNames.filter((name) => name !== "SQL storage"))
          set(
            name,
            false,
            "This check needs the saved settings from Forge SQL. Resolve the SQL storage failure, then run the self-test again.",
          );
        return result();
      }
      if (!settings) return result();
      const configured = settings;
      await check(
        "App permissions",
        "The app could not check its software-space capabilities. Restore Jira API access and run the self-test again.",
        async () => {
          const permissions = [
            ["BROWSE_PROJECTS", "Browse spaces"],
            ["CREATE_ISSUES", "Create work items"],
            ["EDIT_ISSUES", "Edit work items"],
            ["LINK_ISSUES", "Link work items"],
            ["ADD_COMMENTS", "Add comments"],
            ["TRANSITION_ISSUES", "Transition work items"],
          ] as const;
          for (const [permission, label] of permissions) {
            try {
              await this.jira.requirePermission(
                configured.projectId,
                permission,
              );
            } catch (error: unknown) {
              if (error instanceof JiraError) throw error;
              throw new SetupError(
                `Grant the app role ${label} permission in the configured software space, then retry.`,
              );
            }
          }
          return "The app can browse, create, edit, link, comment and transition in this software space. These capability probes do not inspect OAuth grants.";
        },
      );
      await check(
        "Software space",
        "The configured space or its work-item types could not be read. Restore app access, choose a software space and save its existing work-item type.",
        async () => {
          const project = await this.jira.project(configured.projectId);
          if (
            project.id !== configured.projectId ||
            project.projectTypeKey !== "software"
          )
            throw new SetupError(
              "Choose a software space and save settings. Service-management spaces do not support the assignment journey.",
            );
          if (
            !project.issueTypes?.some(
              (type) => type.id === configured.issueTypeId && !type.subtask,
            )
          )
            throw new SetupError(
              "Choose an existing non-subtask work-item type in the selected software space and save settings.",
            );
          return "The configured space is software and its existing work-item type is available.";
        },
      );
      let mappings: Promise<MappedRecord[]> | undefined;
      const readMappings = () =>
        (mappings ??= this.db.listRecords(site).then((records) => {
          const expected = sampleRecords(sampleOf(records));
          if (
            records.some(
              (entry) =>
                !entry.ready ||
                !expected.some(
                  (record) => identity(record) === identity(entry.record),
                ),
            ) ||
            expected.some(
              (record) =>
                !records.some(
                  (entry) => identity(entry.record) === identity(record),
                ),
            )
          )
            throw new SetupError(
              "Finish Create sample lab before testing links or property writes. Repair any unexpected sample mapping before retrying.",
            );
          return records;
        }));
      const issues = new Map<string, Promise<JiraIssue>>();
      const readIssue = (
        entry: MappedRecord,
        fresh = false,
      ): Promise<JiraIssue> => {
        if (!entry.issueId)
          throw new SetupError(
            "A sample record has no Jira work item. Finish Create sample lab or repair its mapping, then retry.",
          );
        if (fresh || !issues.has(entry.issueId))
          issues.set(
            entry.issueId,
            this.jira.issue(entry.issueId).then((issue) => {
              let record: LabRecord;
              try {
                record = parseRecord(issue.properties?.asfound);
              } catch {
                throw new SetupError(
                  "A sample work item's asfound property is invalid. Repair the sample mapping and property before retrying.",
                );
              }
              if (
                issue.id !== entry.issueId ||
                issue.fields.project.id !== configured.projectId ||
                !issue.fields.labels.includes(SAMPLE_LABEL) ||
                identity(record) !== identity(entry.record)
              )
                throw new SetupError(
                  "A mapped sample work item's space, label or record identity changed. Repair its mapping before testing; no diagnostic property was written to that item.",
                );
              return issue;
            }),
          );
        return issues.get(entry.issueId)!;
      };
      await check(
        "Issue links",
        "Sample links could not be read. Restore app Browse spaces access and repair the configured link type and sample mappings, then retry.",
        async () => {
          if (
            !(await this.jira.linkTypes()).some(
              (type) => type.id === configured.linkTypeId,
            )
          )
            throw new SetupError(
              "Choose an existing work-item link type and save settings, then recreate or repair the sample links.",
            );
          const records = await readMappings();
          for (const entry of records) {
            const issue = entry.issueId ? await readIssue(entry) : undefined;
            if (
              !issue &&
              (configured.recordsMode === "jira" ||
                entry.record.kind === "lot" ||
                (entry.record.kind === "calibration" &&
                  entry.record.data.result === "fail"))
            )
              throw new SetupError(
                "A sample record has no Jira work item. Finish Create sample lab or repair its mapping, then retry.",
              );
            const record =
              configured.recordsMode === "jira"
                ? parseRecord(issue!.properties?.asfound)
                : entry.record;
            const targets =
              record.kind === "calibration"
                ? [
                    record.data.instrumentId,
                    ...(record.data.standardId ? [record.data.standardId] : []),
                  ]
                : record.kind === "lot"
                  ? record.data.instrumentIds
                  : [];
            for (const target of targets) {
              const parent = records.find(
                (item) =>
                  item.record.kind === "instrument" &&
                  item.record.data.id === target,
              );
              if (
                !parent ||
                (configured.recordsMode === "jira" &&
                  !issue!.fields.issuelinks.some(
                    (link) =>
                      link.type.id === configured.linkTypeId &&
                      link.outwardIssue?.id === parent.issueId,
                  ))
              )
                throw new SetupError(
                  `Repair the configured outward link from ${record.data.id} to instrument ${target}, then retry. In Forge-storage mode, repair the stored instrument reference.`,
                );
            }
          }
          return configured.recordsMode === "jira"
            ? "The sample's actual outward calibration and lot links reach their mapped instruments using the configured link type."
            : "Forge-storage mode: all stored calibration and lot references reach ready instruments; mirrored Jira item identities are valid. Instrument graph links are stored in SQL rather than mirrored to Jira.";
        },
      );
      await check(
        "Property write",
        "Diagnostic property write, read or cleanup failed. Restore app Edit work items access, then rerun the self-test to clear the asfound-self-test challenge on the sample failure item. The authoritative asfound record was not changed.",
        async () => {
          if (!checks.find((entry) => entry.name === "Software space")!.ok)
            throw new SetupError(
              "Fix the Software space check before testing property writes. No diagnostic property was written.",
            );
          const records = await readMappings();
          const sample = records.find(
            (entry) =>
              entry.record.kind === "calibration" &&
              entry.record.data.id === sampleOf(records).failureId,
          )!;
          if (!(await this.db.acquireLease(site, "sample", owner, 300)))
            throw new SetupError(
              "The lab operation lock expired. Wait for the current operation to finish, then run the self-test again.",
            );
          const issue = await readIssue(sample, true);
          await this.jira.probeProperty(issue.id, owner);
          return "A separate diagnostic property was written, read back and cleared to a data-free receipt on the verified sample failure item. The authoritative record was not changed.";
        },
      );
    } catch {
      set(
        "SQL storage",
        false,
        "Forge SQL could not acquire the setup lock. Ask the installer to verify SQL provisioning and schema migrations, then retry.",
      );
      for (const name of checkNames.filter((name) => name !== "SQL storage"))
        set(
          name,
          false,
          "This check needs the lab operation lock. Resolve the SQL storage failure, then run the self-test again.",
        );
    } finally {
      if (locked) {
        try {
          await this.db.releaseLease(site, "sample", owner);
        } catch {
          set(
            "SQL storage",
            false,
            "The setup lock could not be removed from Forge SQL. Restore SQL access, wait five minutes for the lock to expire, then retry.",
          );
        }
      }
    }
    return result();
  }
}

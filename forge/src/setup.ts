import { randomUUID } from "node:crypto";
import type { Database, MappedRecord } from "./database.ts";
import { JiraError, SAMPLE_LABEL, type Jira, type JiraIssue } from "./jira.ts";
import { parseRecord, type LabRecord, type SiteSettings } from "./records.ts";
import {
  referenceAgreement,
  type ReferenceAgreement,
} from "./reference-check.ts";
import { sampleOf, sampleRecords } from "./service.ts";
import type { WorkflowSetupResult } from "./workflow.ts";
import type { WorkflowProtection } from "./containment.ts";

export interface SetupCheck {
  name: string;
  ok: boolean;
  message: string;
  checked?: boolean;
}

export interface SetupResult {
  ok: boolean;
  checks: SetupCheck[];
  /** This build's engine against the frozen mass-v3 reference workbook. */
  reference: SetupCheck;
  optional: SetupCheck[];
  agentSync: "pending" | "ready" | "unverified";
}

interface AgentCheck {
  check: SetupCheck;
  status: SetupResult["agentSync"];
}

type Notebook = Pick<
  Database,
  | "probeStorage"
  | "acquireLease"
  | "releaseLease"
  | "getSettings"
  | "isResetting"
  | "listRecords"
  | "pendingNotebookSync"
  | "isSampleCreating"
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
    private readonly inspectGate?: (
      settings: SiteSettings,
    ) => Promise<WorkflowSetupResult>,
    private readonly agreement: () => ReferenceAgreement = referenceAgreement,
    private readonly readProtection?: (
      site: string, settings: SiteSettings, records: MappedRecord[],
    ) => Promise<WorkflowProtection | undefined>,
  ) {}

  /** Recomputes the fictional reference workbook; needs no site access. */
  private reference(): SetupCheck {
    const name = "Reference arithmetic";
    try {
      const { matched, total, mismatches } = this.agreement();
      const ok = total > 0 && matched === total && mismatches.length === 0;
      return {
        name,
        ok,
        message: ok
          ? `${matched} of ${total} reference rows match. This build's engine recomputed the fictional mass-v3 sample and reproduced every row of the frozen reference workbook in docs/validation: scope, saved Step verdict, Step-corrected value and Bounded range.`
          : `${matched} of ${total} reference rows match. Rows that differ: ${mismatches.slice(0, 5).join(", ")}${mismatches.length > 5 ? ` and ${mismatches.length - 5} more` : ""}. Do not rely on this build's verdicts; reinstall the released version and run Self-test again.`,
      };
    } catch {
      return {
        name,
        ok: false,
        message:
          "The reference workbook could not be recomputed. Do not rely on this build's verdicts; reinstall the released version and run Self-test again.",
      };
    }
  }

  async run(site: string): Promise<SetupResult> {
    const reference = this.reference();
    const checks: SetupCheck[] = checkNames.map((name) => ({
      name,
      ok: false,
      message:
        "Save the software space settings, then run the self-test again.",
    }));
    const optional: SetupCheck[] = [
      {
        name: "Remote agent",
        ok: false,
        message:
          "Save settings and finish sample creation to check the stored agent registration. Native Forge investigation remains available.",
      },
      {
        name: "Workflow protection",
        ok: false,
        message:
          "Workflow protection is unverified. Save settings and check the configured release transitions. Investigation can run independently.",
      },
      {
        name: "Teamwork Graph",
        ok: false,
        checked: false,
        message:
          "Graph access is not checked here. Availability depends on user consent and authorized graph access. Directly linked Jira evidence remains available.",
      },
      {
        name: "MCP",
        ok: false,
        checked: false,
        message:
          "MCP exposure is not checked here. A site administrator can enable the app's tools in Connected apps. Panel and Lab remain available.",
      },
    ];
    const result = (
      agentSync: SetupResult["agentSync"] = "unverified",
    ): SetupResult => ({
      ok: reference.ok && checks.every((check) => check.ok),
      checks,
      reference,
      optional,
      agentSync,
    });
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
    let settings: SiteSettings | undefined;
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
          for (let offset = 0; offset < permissions.length; offset += 3) {
            const batch = permissions.slice(offset, offset + 3);
            const results = await Promise.allSettled(
              batch.map(async ([permission, label]) => {
                try {
                  await this.jira.requirePermission(configured.projectId, permission);
                } catch (error: unknown) {
                  if (error instanceof JiraError) throw error;
                  throw new SetupError(
                    `Grant the app role ${label} permission in the configured software space, then retry.`,
                  );
                }
              }),
            );
            const failed = results.find((result) => result.status === "rejected");
            if (failed) throw failed.reason;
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
          const mirrored = records.filter((entry) => entry.issueId);
          // Settle all reads in each batch before checking links or releasing the lease.
          for (let offset = 0; offset < mirrored.length; offset += 4)
            await Promise.allSettled(
              mirrored.slice(offset, offset + 4).map((entry) => readIssue(entry)),
            );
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
    if (!settings) return result();
    const configured = settings;
    const probe = async <T>(
      fallback: T,
      operation: () => Promise<T>,
    ): Promise<T> => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          operation().catch(() => fallback),
          new Promise<T>((resolve) => {
            timeout = setTimeout(() => resolve(fallback), 1000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
    };
    const inspectGate = this.inspectGate;
    const [remote, gate] = await Promise.all([
      probe<AgentCheck>(
        {
          check: {
            name: "Remote agent",
            ok: false,
            message:
              "Agent registration was not confirmed. Retry this check after restoring SQL access. Native Forge investigation remains available.",
          },
          status: "unverified",
        },
        async () => {
          const [creating, registrations, pending] = await Promise.all([
            this.db.isSampleCreating(site),
            this.db.pendingNotebookSync(site, true),
            this.db.pendingNotebookSync(site),
          ]);
          const registration = registrations.find(
            (entry) => entry.projectId === configured.projectId,
          );
          const syncing = creating || pending.length > 0;
          const ok = Boolean(registration?.revision && !syncing);
          return {
            check: {
              name: "Remote agent",
              ok,
              message: creating
                ? "Sample creation is in progress. Resume it before synchronizing the agent. Native Forge investigation remains available."
                : ok
                  ? "The current project's notebook registration was acknowledged. Live agent availability and Rovo assignment access are not checked here."
                  : syncing
                    ? "Agent synchronization is pending. Native Forge investigation remains available while the stored revision is reconciled."
                    : "The current project's completed notebook is not registered. Finish sample creation and retry synchronization. Native Forge investigation remains available.",
            },
            status: syncing ? "pending" : "ready",
          };
        },
      ),
      probe(
        {
          name: "Workflow protection",
          ok: false,
          message:
            "Workflow protection is unverified. Retry this check or inspect every release transition in the workflow editor.",
        },
        async () => {
          if (!inspectGate) return optional[1];
          const inspected = await inspectGate(configured);
          const receipt = inspected.installed && inspected.coverage && this.readProtection
            ? await this.readProtection(site, configured, await this.db.listRecords(site))
            : undefined;
          const verified = receipt && inspected.coverage?.id === receipt.coverageId &&
            inspected.coverage.transitions.some(({ id }) => id === receipt.transitionId);
          return {
            name: "Workflow protection",
            ok: Boolean(verified),
            message: receipt && verified
              ? `Workflow protection verified in Jira on ${receipt.checkedAt}. The validator refused "${receipt.transition}" and the fictional lot stayed "${receipt.status}". Coverage checked on all ${inspected.transitionCount} configured release transitions.`
              : `Workflow protection is unverified. ${inspected.message}`,
          };
        },
      ),
    ]);
    optional[0] = remote.check;
    optional[1] = gate;
    return result(remote.status);
  }
}

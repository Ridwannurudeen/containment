import type { ContainmentRecord, ContainmentService } from "./containment.ts";
import type { Database } from "./database.ts";
import { JiraError, type Jira, type JiraIssue } from "./jira.ts";
import { isReleaseStatus, type SiteSettings } from "./records.ts";

/**
 * At most this many tracked lots are examined per five-minute reconcile run.
 * A Forge invocation ends within 25 s (see WRITE_LEASE_SECONDS in service.ts)
 * and the reconciler stops starting new calibration work after 12 s
 * (RECONCILE_BUDGET_MS), leaving about 13 s; five tracked lots with their
 * Jira reads and guard recovery fit in that window. The stored cursor
 * resumes at the next lot, so a site with many lots never exceeds the limit.
 */
export const RELEASE_SWEEP_LIMIT = 5;

/** Same reconcile budget as RECONCILE_BUDGET_MS in service.ts: no new work after 12 s. */
const RELEASE_SWEEP_BUDGET_MS = 12_000;

export type ReleaseSweepStore = Pick<
  Database,
  | "getSettings"
  | "getContainment"
  | "listReleaseSweepIds"
  | "getReleaseSweepCursor"
  | "putReleaseSweepCursor"
>;

export type ReleaseSweepContainment = Pick<
  ContainmentService,
  "queueReleaseGuard" | "revertRelease" | "releaseEntryLegitimate"
>;

export type ReleaseSweepJira = Pick<Jira, "issue" | "previousStatusChange">;

/**
 * A containment row for a lot work item is tracked even without a hold row:
 * a flagged lot whose hold was never recorded (or was cleared) still reaches
 * the guard, which decides from the current evidence and marker.
 */
function tracked(
  state: ContainmentRecord | undefined,
  id: string,
): boolean {
  return !!state && state.lotIssueId === id;
}

function rateLimited(error: unknown): boolean {
  return error instanceof JiraError && error.status === 429;
}

/**
 * Reconciles tracked lots left in a configured release status without their
 * issue-updated event. Each lot is re-checked by the same guard recovery as
 * the event path: the guard's own validator decision leaves an approved lot
 * untouched and otherwise moves it back to its previous status, or labels it
 * `asfound-release-unapproved` with a comment. The sweep acts only on
 * releases that bypassed or raced the gate: a lot whose verified release
 * covers the current evidence, or whose entry predates the current evidence
 * revision, is left in its release status for post-release escalation. The
 * sweep never takes a write for a lot it cannot read or verify beyond what
 * the event path takes.
 */
export async function sweepReleasedLots(dependencies: {
  db: ReleaseSweepStore;
  jira: ReleaseSweepJira;
  containment: ReleaseSweepContainment;
  site: string;
  labPath: (projectKey: string) => string;
  started?: number;
}): Promise<void> {
  const { db, jira, containment, site, labPath } = dependencies;
  const started = dependencies.started ?? Date.now();
  if (Date.now() - started > RELEASE_SWEEP_BUDGET_MS) return;
  const settings: SiteSettings | undefined = await db.getSettings(site);
  if (!settings) return;
  const after = await db.getReleaseSweepCursor(site);
  const ids = await db.listReleaseSweepIds(site, after, RELEASE_SWEEP_LIMIT);
  if (!ids.length) {
    if (after !== "") await db.putReleaseSweepCursor(site, "");
    return;
  }
  let lastCompleted = after;
  let completedPage = true;
  const failures: unknown[] = [];
  for (const id of ids) {
    if (Date.now() - started > RELEASE_SWEEP_BUDGET_MS) {
      completedPage = false;
      break;
    }
    try {
      const state = await db.getContainment(site, id);
      if (tracked(state, id)) {
        const issue: JiraIssue = await jira.issue(id);
        if (
          issue.id === id &&
          issue.fields.project.id === settings.projectId &&
          isReleaseStatus(
            settings,
            issue.fields.status.name,
            issue.fields.status.id,
          )
        ) {
          const entry = await jira.previousStatusChange(id);
          const from = entry?.from ?? "";
          if (
            !(await containment.releaseEntryLegitimate(site, id, entry?.at)) &&
            (await containment.queueReleaseGuard(site, id, { from }))
          )
            await containment.revertRelease(site, id, { from }, labPath);
        }
      }
      lastCompleted = id;
    } catch (error: unknown) {
      if (rateLimited(error)) {
        completedPage = false;
        failures.push(error);
        break;
      }
      failures.push(error);
      lastCompleted = id;
    }
  }
  const nextCursor =
    completedPage && ids.length < RELEASE_SWEEP_LIMIT ? "" : lastCompleted;
  if (nextCursor !== after) await db.putReleaseSweepCursor(site, nextCursor);
  if (failures.length) throw failures[0];
}

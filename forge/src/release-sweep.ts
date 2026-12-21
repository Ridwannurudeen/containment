import type { Database, ReleaseSweepState } from "./database.ts";
import { JiraError, type Jira, type JiraIssue } from "./jira.ts";
import { evidenceRevisionKey } from "./onset-key.ts";
import { isReleaseStatus, type SiteSettings } from "./records.ts";

/**
 * At most this many candidate lots are examined per five-minute reconcile
 * run. A candidate is any tracked or mapped lot not yet flagged and not yet
 * confirmed for its current release entry.
 */
export const RELEASE_SWEEP_LIMIT = 5;

/** The sweep stops starting new lot checks after this own slice (8 s). */
export const RELEASE_SWEEP_BUDGET_MS = 8_000;

/** Lot ids listed per scan page; skipped decisions do not count as examined lots. */
const RELEASE_SWEEP_SCAN_LIMIT = 100;

/**
 * Stated clock and commit skew allowance. A verifiedRelease whose enteredAt
 * was stored by the issue-update guard matches only that exact Jira changelog
 * entry time. A validator record without enteredAt matches when its own
 * recorded time is within this window of the entry and its hold generation is
 * still the current one. A revision mark or correction whose pre-write time
 * is within this window of the verified time and the entry is treated as raced
 * with the transition (the tie rule).
 */
export const RELEASE_ENTRY_SKEW_MS = 120_000;

/** A lot whose Jira entry time cannot be read is keyed by this sentinel in the sweep state. */
const UNKNOWN_ENTRY = -1;

/** Confirmed and flagged release entries are rechecked at most this often, never every pass. */
export const CONFIRMED_RECHECK_MS = 60 * 60 * 1000;

/**
 * The label and comment that raise one visible, reversible review flag for a
 * release Containment could not confirm was checked. This is not the guard's
 * unapproved label and never states that the release was wrong.
 */
export const RELEASE_REVIEW_LABEL = "asfound-release-review";

export function releaseReviewComment(issueKey: string, statusName: string): string {
  return `Lot ${issueKey} is in the release status ${statusName}, but Containment could not confirm that this release was checked. A person should review this release and its approval. The lot was not moved and its status was not changed. Label ${RELEASE_REVIEW_LABEL} added for review; remove it after review.`;
}

export type ReleaseSweepStore = Pick<
  Database,
  | "getSettings"
  | "getContainment"
  | "listReleaseSweepIds"
  | "getReleaseSweepRecord"
  | "putVerifiedSinceOnce"
  | "putReleaseSweepState"
  | "listCorrectionRows"
>;

export type ReleaseSweepJira = Pick<
  Jira,
  "issue" | "previousStatusChange" | "findComment" | "comment" | "addLabel"
>;

function rateLimited(error: unknown): boolean {
  return error instanceof JiraError && error.status === 429;
}

/**
 * Reconciles mapped and tracked lots left in a configured release status
 * without an issue-updated event. The sweep only detects: it never writes a
 * status transition and never moves a lot back. When it finds a release it
 * cannot confirm was checked by Containment, it raises one visible,
 * reversible review flag (label RELEASE_REVIEW_LABEL plus one comment) and
 * leaves the decision to a person.
 *
 * An entry before asfound-verified-since is not flagged automatically when
 * Jira's changelog gives its entry time. An entry at or after it is confirmed
 * only by a verifiedRelease record the issue-update guard bound to that exact
 * entry time, or by a validator record within RELEASE_ENTRY_SKEW_MS that
 * matches the current hold generation; otherwise it is flagged for review. An
 * entry time that cannot be read is flagged once for review. A read error, SQL
 * error or other throw skips that lot for this run without any Jira write, and
 * the failure is rethrown after the run's state is saved. Flagged and confirmed lots are not
 * re-read every pass: entries are rechecked hourly at most. A real status
 * change into a release status, or a recheck that finds the lot out of
 * release, clears the lot's decision.
 */
export async function sweepReleasedLots(dependencies: {
  db: ReleaseSweepStore;
  jira: ReleaseSweepJira;
  site: string;
  now?: () => number;
  started?: number;
}): Promise<void> {
  const { db, jira, site } = dependencies;
  const now = dependencies.now ?? Date.now;
  const current = now();
  const deadline = Math.min(
    current + RELEASE_SWEEP_BUDGET_MS,
    (dependencies.started ?? current) + 20_000,
  );
  if (deadline - current < 2_000) return;
  const record = await db.getReleaseSweepRecord(site);
  let verifiedSince = record.verifiedSince;
  let settings: SiteSettings | undefined;
  if (verifiedSince === undefined) {
    settings = await db.getSettings(site);
    if (!settings) return;
    verifiedSince = await db.putVerifiedSinceOnce(
      site,
      new Date(now()).toISOString(),
    );
  }
  const verifiedSinceMs = Number.isFinite(Date.parse(verifiedSince))
    ? Date.parse(verifiedSince)
    : now();
  const state: ReleaseSweepState = record.state;
  const initialCursor = state.cursor;
  let decisionsChanged = false;
  let examined = 0;
  let stop = false;
  const failures: unknown[] = [];

  const raiseReviewFlag = async (
    issue: JiraIssue,
    enteredAt: number,
  ): Promise<void> => {
    const id = issue.id;
    const text = releaseReviewComment(
      issue.key || id,
      issue.fields.status.name,
    );
    if (!(await jira.findComment(id, text))) await jira.comment(id, text);
    if (!issue.fields.labels.includes(RELEASE_REVIEW_LABEL))
      await jira.addLabel(id, RELEASE_REVIEW_LABEL);
    state.flagged[id] = { enteredAt, decidedAt: now() };
    delete state.confirmed[id];
    decisionsChanged = true;
  };

  const examineLot = async (id: string): Promise<void> => {
    // A lot deleted in Jira has nothing left to review.
    const issue = await jira.issue(id).catch((error: unknown) => {
      if (error instanceof JiraError && error.status === 404) return undefined;
      throw error;
    });
    if (!issue || issue.id !== id || issue.fields.project.id !== settings!.projectId)
      return;
    if (
      !isReleaseStatus(
        settings!,
        issue.fields.status.name,
        issue.fields.status.id,
      )
    ) {
      // Out of release: drop the old decision so it cannot hide a later entry.
      if (state.confirmed[id] || state.flagged[id]) {
        delete state.confirmed[id];
        delete state.flagged[id];
        decisionsChanged = true;
      }
      return;
    }
    const entry = await jira.previousStatusChange(id);
    const enteredAt = entry?.at;
    if (typeof enteredAt !== "number" || !Number.isFinite(enteredAt)) {
      if (state.flagged[id]?.enteredAt === UNKNOWN_ENTRY) {
        state.flagged[id] = { enteredAt: UNKNOWN_ENTRY, decidedAt: now() };
        decisionsChanged = true;
        return;
      }
      await raiseReviewFlag(issue, UNKNOWN_ENTRY);
      return;
    }
    if (state.confirmed[id]?.enteredAt === enteredAt) {
      state.confirmed[id] = { enteredAt, decidedAt: now() };
      decisionsChanged = true;
      return;
    }
    if (state.flagged[id]?.enteredAt === enteredAt) {
      state.flagged[id] = { enteredAt, decidedAt: now() };
      decisionsChanged = true;
      return;
    }
    if (enteredAt < verifiedSinceMs) {
      state.confirmed[id] = { enteredAt, decidedAt: now() };
      delete state.flagged[id];
      decisionsChanged = true;
      return;
    }
    const lotState = await db.getContainment(site, id);
    const candidate = lotState?.verifiedRelease;
    const recordedAt = candidate ? Date.parse(candidate.at) : NaN;
    const entryBound =
      typeof candidate?.enteredAt === "number" &&
      Number.isFinite(candidate.enteredAt);
    const preliminary =
      !!candidate &&
      Number.isFinite(recordedAt) &&
      (entryBound
        ? candidate!.enteredAt === enteredAt
        : candidate!.generation === (lotState?.hold?.generation ?? "") &&
          Math.abs(recordedAt - enteredAt) <= RELEASE_ENTRY_SKEW_MS);
    if (preliminary) {
      let bound = true;
      if (!entryBound) {
        const markRow = await db.getContainment(site, evidenceRevisionKey());
        const revisions =
          markRow?.evidenceRevisions?.length
            ? markRow.evidenceRevisions
            : markRow?.evidenceRevision
              ? [markRow.evidenceRevision]
              : [];
        const from = recordedAt - RELEASE_ENTRY_SKEW_MS;
        const to = enteredAt + RELEASE_ENTRY_SKEW_MS;
        let start = 0;
        for (let i = revisions.length - 1; i >= 0; i--)
          if (
            revisions[i]?.revision === candidate!.revision &&
            Date.parse(revisions[i]!.at) <= recordedAt
          ) {
            start = i + 1;
            break;
          }
        for (const mark of revisions.slice(start)) {
          if (
            !mark ||
            typeof mark.revision !== "string" ||
            typeof mark.at !== "string" ||
            mark.revision === candidate!.revision
          )
            continue;
          const at = Date.parse(mark.at);
          if (Number.isFinite(at) && at >= from && at <= to) {
            bound = false;
            break;
          }
        }
        if (bound) {
          const corrections = await db.listCorrectionRows(site);
          for (const correction of corrections) {
            if (
              correction.beforeRevision !== candidate!.revision ||
              correction.afterRevision === candidate!.revision
            )
              continue;
            const at = Date.parse(correction.recordedAt);
            if (Number.isFinite(at) && at >= from && at <= to) {
              bound = false;
              break;
            }
          }
        }
      }
      if (bound) {
        state.confirmed[id] = { enteredAt, decidedAt: now() };
        delete state.flagged[id];
        decisionsChanged = true;
        return;
      }
    }
    await raiseReviewFlag(issue, enteredAt);
  };

  try {
    outer: while (examined < RELEASE_SWEEP_LIMIT && !stop) {
      if (now() >= deadline) break;
      const ids = await db.listReleaseSweepIds(
        site,
        state.cursor,
        RELEASE_SWEEP_SCAN_LIMIT,
      );
      if (!ids.length) {
        state.cursor = "";
        break;
      }
      let consumedAll = true;
      for (const id of ids) {
        if (now() >= deadline) {
          stop = true;
          consumedAll = false;
          break outer;
        }
        const confirmed = state.confirmed[id];
        const flagged = state.flagged[id];
        if (
          (confirmed && now() - confirmed.decidedAt < CONFIRMED_RECHECK_MS) ||
          (flagged && now() - flagged.decidedAt < CONFIRMED_RECHECK_MS)
        ) {
          state.cursor = id;
          continue;
        }
        examined++;
        if (!settings) {
          settings = await db.getSettings(site);
          if (!settings) return;
        }
        try {
          await examineLot(id);
        } catch (error: unknown) {
          if (rateLimited(error)) {
            failures.push(error);
            consumedAll = false;
            stop = true;
            break outer;
          }
          failures.push(error);
        }
        state.cursor = id;
        if (examined >= RELEASE_SWEEP_LIMIT) {
          if (
            ids.indexOf(id) === ids.length - 1 &&
            ids.length < RELEASE_SWEEP_SCAN_LIMIT
          ) {
            state.cursor = "";
          } else {
            consumedAll = false;
          }
          break;
        }
      }
      if (consumedAll && ids.length < RELEASE_SWEEP_SCAN_LIMIT) {
        state.cursor = "";
        break;
      }
      if (!consumedAll && !stop) break;
    }
  } finally {
    if (decisionsChanged || state.cursor !== initialCursor)
      await db.putReleaseSweepState(site, state);
  }
  if (failures.length) throw failures[0];
}

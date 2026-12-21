import { createHash } from "node:crypto";

const ONSET_PREFIX = "asfound-onset:";

/**
 * Onset state lives in the containment table under this key, so it needs no
 * schema change and a sample reset removes it with every other decision. The
 * row key is a 128-character column, so a long calibration id is hashed to
 * fit. Kept out of records.ts, which the browser bundle imports.
 */
export const onsetKey = (calibrationId: string) =>
  ONSET_PREFIX.length + calibrationId.length <= 128
    ? `${ONSET_PREFIX}${calibrationId}`
    : `${ONSET_PREFIX}sha256-${createHash("sha256").update(calibrationId).digest("hex")}`;

const CORRECTION_PREFIX = "asfound-correction:";

/**
 * Saved correction records live in the containment table under this key, next
 * to onset state, so they need no schema change and a sample reset removes
 * them with every other decision. Long calibration ids are hashed to fit the
 * 128-character column.
 */
export const correctionKey = (calibrationId: string) =>
  CORRECTION_PREFIX.length + calibrationId.length <= 128
    ? `${CORRECTION_PREFIX}${calibrationId}`
    : `${CORRECTION_PREFIX}sha256-${createHash("sha256").update(calibrationId).digest("hex")}`;

const CORRECTION_OUTBOX_KEY = "asfound-staged-corrections";

/**
 * Staged correction records wait on one outbox containment row until their
 * save is confirmed, so a failed correction write or an interrupted save can
 * never lose the record and the correction row is written only on confirm.
 */
export const correctionOutboxKey = () => CORRECTION_OUTBOX_KEY;

const EVIDENCE_REVISION_KEY = "asfound-evidence-revision";

/**
 * One containment row records a bounded history of evidence revisions and the
 * time each was written (stamped before the write). The release sweep compares
 * those times with Jira's changelog time for a transition into a release
 * status, so it needs no schema change and a sample reset removes it with
 * every other decision.
 */
export const evidenceRevisionKey = () => EVIDENCE_REVISION_KEY;

const VERIFIED_SINCE_KEY = "asfound-verified-since";

/**
 * One containment row records the first run time of this build. A release
 * whose entry is at or after this time needs a verifiedRelease record that
 * matches that entry; an earlier entry is not flagged automatically when
 * Jira's changelog gives its entry time.
 */
export const verifiedSinceKey = () => VERIFIED_SINCE_KEY;

const RELEASE_SWEEP_KEY = "asfound-release-sweep";

/** One containment row holds the release sweep cursor, confirmed set and flagged set. */
export const releaseSweepKey = () => RELEASE_SWEEP_KEY;

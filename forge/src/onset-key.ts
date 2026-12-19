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

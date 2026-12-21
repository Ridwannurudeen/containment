import assert from "node:assert/strict";
import { test } from "node:test";
import type { LookBackReport } from "../../../shared/engine.ts";
import { RELEASE_ESCALATION, reportFlagsLot, reviewGuidance } from "../src/escalation.ts";

test("the council escalation wording is exact", () => {
  assert.equal(
    RELEASE_ESCALATION,
    "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold.",
  );
  assert.doesNotMatch(RELEASE_ESCALATION, /[\u2013\u2014]/);
});

test("review guidance is exhaustive over released, flagged, evidence, signature and approval facts", () => {
  const holdStale = "The hold covers older evidence.";
  const approvalStale = "Approval is stale on the current evidence.";
  const expected: Record<string, { escalate: boolean; renew: boolean; clear: boolean; stale?: string }> = {
    "held/unflagged/current/unsigned/unapproved": { escalate: false, renew: false, clear: false },
    "held/unflagged/current/unsigned/approved": { escalate: false, renew: false, clear: false },
    "held/unflagged/current/signed/unapproved": { escalate: false, renew: false, clear: false },
    "held/unflagged/current/signed/approved": { escalate: false, renew: false, clear: false },
    "held/unflagged/stale/unsigned/unapproved": { escalate: false, renew: false, clear: true, stale: holdStale },
    "held/unflagged/stale/unsigned/approved": { escalate: false, renew: false, clear: true, stale: holdStale },
    "held/unflagged/stale/signed/unapproved": { escalate: false, renew: false, clear: true, stale: approvalStale },
    "held/unflagged/stale/signed/approved": { escalate: false, renew: false, clear: true, stale: approvalStale },
    "held/flagged/current/unsigned/unapproved": { escalate: false, renew: false, clear: false },
    "held/flagged/current/unsigned/approved": { escalate: false, renew: false, clear: false },
    "held/flagged/current/signed/unapproved": { escalate: false, renew: false, clear: false },
    "held/flagged/current/signed/approved": { escalate: false, renew: false, clear: false },
    "held/flagged/stale/unsigned/unapproved": { escalate: false, renew: true, clear: false, stale: holdStale },
    "held/flagged/stale/unsigned/approved": { escalate: false, renew: true, clear: false, stale: holdStale },
    "held/flagged/stale/signed/unapproved": { escalate: false, renew: true, clear: false, stale: approvalStale },
    "held/flagged/stale/signed/approved": { escalate: false, renew: true, clear: false, stale: approvalStale },
    "released/unflagged/current/unsigned/unapproved": { escalate: false, renew: false, clear: false },
    "released/unflagged/current/unsigned/approved": { escalate: false, renew: false, clear: false },
    "released/unflagged/current/signed/unapproved": { escalate: false, renew: false, clear: false },
    "released/unflagged/current/signed/approved": { escalate: false, renew: false, clear: false },
    "released/unflagged/stale/unsigned/unapproved": { escalate: false, renew: false, clear: true, stale: holdStale },
    "released/unflagged/stale/unsigned/approved": { escalate: false, renew: false, clear: true, stale: holdStale },
    "released/unflagged/stale/signed/unapproved": { escalate: false, renew: false, clear: true, stale: approvalStale },
    "released/unflagged/stale/signed/approved": { escalate: false, renew: false, clear: true, stale: approvalStale },
    "released/flagged/current/unsigned/unapproved": { escalate: true, renew: false, clear: false },
    "released/flagged/current/unsigned/approved": { escalate: false, renew: false, clear: false },
    "released/flagged/current/signed/unapproved": { escalate: true, renew: false, clear: false },
    "released/flagged/current/signed/approved": { escalate: false, renew: false, clear: false },
    "released/flagged/stale/unsigned/unapproved": { escalate: true, renew: false, clear: false, stale: holdStale },
    "released/flagged/stale/unsigned/approved": { escalate: true, renew: false, clear: false, stale: holdStale },
    "released/flagged/stale/signed/unapproved": { escalate: true, renew: false, clear: false, stale: approvalStale },
    "released/flagged/stale/signed/approved": { escalate: true, renew: false, clear: false, stale: approvalStale },
  };
  let cases = 0;
  for (const released of [false, true])
    for (const flagged of [false, true])
      for (const evidence of ["current", "stale"] as const)
        for (const signed of [false, true])
          for (const approved of [false, true]) {
            const key = `${released ? "released" : "held"}/${flagged ? "flagged" : "unflagged"}/${evidence}/${signed ? "signed" : "unsigned"}/${approved ? "approved" : "unapproved"}`;
            const label = JSON.stringify({ released, flagged, evidence, signed, approved });
            const result = reviewGuidance({ released, flagged, evidence, signed, approved });
            assert.deepEqual(result, expected[key], `${key} ${label}`);
            assert.equal(result.escalate, released && flagged && (evidence === "stale" || !approved), label);
            assert.equal(result.renew, !released && flagged && evidence === "stale", label);
            assert.equal(result.clear, !flagged && evidence === "stale", label);
            assert.ok(
              [result.escalate, result.renew, result.clear].filter(Boolean).length <= 1,
              `${label}: escalation, renewal and clearance are exclusive`,
            );
            if (evidence === "stale") {
              assert.equal(result.stale, signed ? approvalStale : holdStale, label);
              assert.equal(result.stale!.includes("Approval"), signed, label);
            } else {
              assert.equal(result.stale, undefined, label);
            }
            cases += 1;
          }
  assert.equal(cases, 32);
});

test("a released primary hold marker mismatch escalates and suppresses stale clearance", () => {
  const base = { released: true, evidence: "current", signed: true, approved: true } as const;
  assert.equal(reviewGuidance({ ...base, flagged: false }).escalate, false);
  assert.equal(reviewGuidance({ ...base, flagged: false, markerMismatch: true }).escalate, true);
  assert.equal(reviewGuidance({ ...base, flagged: true, markerMismatch: true }).escalate, true);
  const staleUnflagged = reviewGuidance({ ...base, flagged: false, evidence: "stale", markerMismatch: true });
  assert.equal(staleUnflagged.escalate, true);
  assert.equal(staleUnflagged.clear, false);
  const openUnflagged = reviewGuidance({ ...base, released: false, flagged: false, evidence: "stale", markerMismatch: true });
  assert.equal(openUnflagged.escalate, false);
  assert.equal(openUnflagged.clear, true);
});

test("reportFlagsLot reads held lots and shipped customer lots only", () => {
  const report = {
    held: ["LOT-HELD"],
    customers: [{ customer: "Fictional Customer B", lots: ["LOT-SHIPPED"] }],
  } as Pick<LookBackReport, "held" | "customers">;
  assert.equal(reportFlagsLot(report, "LOT-HELD"), true);
  assert.equal(reportFlagsLot(report, "LOT-SHIPPED"), true);
  assert.equal(reportFlagsLot(report, "LOT-CLEAR"), false);
});

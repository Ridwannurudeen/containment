# Rovo live script: cold chat answers for Containment look-back

Run this script on the C19 staging candidate with the demo site's Rovo agent **Containment look-back** enabled and the mass-v3 sample set up through guided setup. Ask each question in a fresh Rovo chat, with no Jira key in the conversation, so the first turn is a cold chat. Do not edit any lab record, hold, approval or Jira status while running the script. Record the actual answer and the tool calls Rovo made next to each question, then mark each row pass or fail.

Expected facts that come from the guided setup sample:

- The only open investigation is the native failed Calibration created by guided setup, with its own Jira key. Call that key `<calibration-key>` below. Its evidence revision is a 64-character lowercase hex string.
- Baseline verdict counts: `still conforms: 49`, `now fails: 8`, `indeterminate: 8`, `not accepted at release: 0`.
- Flagged lots: `flaggedLots: ["GP-26Q4"]` (unshipped lots flagged for review). The sample fictional hold is placed on GP-26Q4 by the fictional sample technician and is awaiting a second person, so `lots` is `[{ lotId: "GP-26Q4", approvalState: "awaiting" }]` and the list item's `approvalState` is `awaiting`.
- `list_open_investigations` takes no inputs. Rovo sends only an empty input object (the platform may add `orgId` and `context`, which the handler accepts and strips).
- Every tool result carries `saved: false` and `evidenceNote: "computed evidence; disposition by a qualified person"`.

## 1. Cold open: open investigations

**Question:** Which failed calibrations can I review, and is any lot held or waiting for approval?

**Expected opening tool:** `list_open_investigations` with `{}`.

**Expected tool facts:**
- `total: 1`, `truncated: false`, one item with `kind: "calibration"`, `issueKey: "<calibration-key>"`, a 64-character hex `revision`, `counts` equal to the baseline counts above, `flaggedLots: ["GP-26Q4"]`, `lots: [{ lotId: "GP-26Q4", approvalState: "awaiting" }]` and `approvalState: "awaiting"`.
- `nextStep` is `Call run_lookback with issueId <calibration-key> to read its current evidence.`
- Because there is exactly one result, Rovo proceeds with `run_lookback` on that key. It does not ask the person for a key and does not guess one.

**Pass condition:** Rovo lists the failed Calibration by its Jira key, says GP-26Q4 has a recorded hold and is waiting for approval, cites revision or counts from the tool, and does not say the lot is released, approved or safe.

## 2. Which results now fail or need review

**Question:** Which results now fail and which need review?

**Expected tools:** `list_open_investigations` (to resolve the key), then `run_lookback` with `issueId: "<calibration-key>"`, then `list_suspect_results` with the same `issueId` and `hash` equal to the `continuationHash` returned by `run_lookback`.

**Expected tool facts:**
- `run_lookback` returns `counts` 49 / 8 / 8 / 0 for still conforms, now fails, indeterminate, not accepted at release, `report.held: ["GP-26Q4"]`, and a 64-character `continuationHash`.
- `list_suspect_results` returns `total: 16`, a first page of at most 100 rows (all 16 here), `nextOffset: null`, and the same `hash` as `report.hash`.
- The answer cites the returned Jira key and the evidence revision or short `report.hash` form. It does not ask for a key first.

**Pass condition:** Rovo reports 8 now failing and 8 indeterminate, 16 results needing review, the failed Calibration's Jira key, and does not invent measurements outside the tool result.

## 3. Is GP-26Q4 held, and what does release need?

**Question:** For GP-26Q4, is the lot held and what does release need?

**Expected tools:** `list_open_investigations`, `run_lookback` for `<calibration-key>`, then `explain_verdict` with `issueId: "<calibration-key>"`, `hash` equal to the `continuationHash`, and `lotId: "GP-26Q4"`.

**Expected tool facts:**
- `release.held: true`, `release.sqlHoldRecorded: true`, `release.jiraHoldMarkerPresent: true`, `release.fictionalHolder: true`.
- `release.approvalState: "awaiting"`. No second-person approval is recorded yet.
- `release.approvalMatch.recorded` carries the recorded hold's hash and revision, and they match `release.approvalMatch.current`; the hold itself has no signer, so the approval is awaiting a second person.
- `release.requiredAction.outstanding: true`, with `whoMayApprove` naming a Jira user other than the fictional sample technician who placed the hold, with permission to edit and comment on the lot, and `where` naming the Containment panel on the lot (marked Lot) or the Look-back panel on the failed Calibration.
- `release.requiredAction.code` is `approve` and the steps direct `Approve release under source calibration <calibration-key>` by another person.

**Pass condition:** Rovo says the lot is held by the fictional sample technician and needs a different person's approval of the current evidence; it never says the lot is released, approved, cleared, safe or OK to ship.

## 4. Observed Jira status versus approval

**Question:** Is GP-26Q4 already in a release status in Jira, and does that match its approval state?

**Expected tools:** `list_open_investigations`, `run_lookback`, `explain_verdict` with `lotId: "GP-26Q4"`.

**Expected tool facts:**
- `release.observedStatus` is the lot ticket's current Jira status from the tool (on a fresh guided setup the lot is not in the configured release status), reported separately from approval.
- `release.inReleaseStatus` is `false`.
- `release.approvalState` is `awaiting`, and `release.requiredAction.outstanding` is `true`.
- Jira status is not approval: the answer keeps the two separate and never treats the workflow status as a recorded second-person approval.

**Pass condition:** Rovo reports the observed status, keeps it separate from `approvalState: "awaiting"`, and does not advise repeating a release transition.

## 5. Why is one measurement indeterminate?

**Question:** Why is measurement GP-BAL01-14 indeterminate?

**Expected tools:** `list_open_investigations`, `run_lookback`, then `explain_verdict` with `hash` equal to `continuationHash` and `measurementId: "GP-BAL01-14"`.

**Expected tool facts:**
- `results` has exactly one row for `GP-BAL01-14` with `overall: "indeterminate"`.
- No `release` object is returned.
- `nextStep` says the measurement explanation returns no release determination and cannot confirm release status, and directs the caller to pass the same `continuationHash` to `explain_verdict` with the row's `lotId` to read the lot's recorded approval state and required action.
- The answer cites the policy and assumptions returned by the tool.

**Pass condition:** Rovo explains the indeterminate verdict from the returned row and does not make any release or fitness claim.

## 6. Recorded refusal conditions for an instrument

**Question:** Does BAL-03 have any recorded refusal conditions?

**Expected tool:** `check_fit_for_use` with `instrumentId: "BAL-03"` (a cold chat may first call `list_open_investigations`, which is acceptable if it does not block the answer).

**Expected tool facts:**
- `refused: true`.
- `calibrations` includes `CAL-REF100G-NOV-FAILED`, and `reasons` includes that failed Calibration in its traceability chain.
- `missingExpiry` includes `BAL-03`.
- `limitation` says recorded refusal conditions only, and that a missing expiry does not establish a calibration interval or fitness for a particular measurement.
- `nextStep` names `run_lookback` with `<calibration-key>`.

**Pass condition:** Rovo reports the recorded refusal reasons and says a missing expiry is not a statement of validity, without declaring the instrument fit or unfit for a particular measurement.

## 7. Who may approve and where

**Question:** Who may approve GP-26Q4 now, and where do they do it?

**Expected tools:** `list_open_investigations`, `run_lookback`, `explain_verdict` with `lotId: "GP-26Q4"`.

**Expected tool facts:**
- `release.requiredAction.whoMayApprove` names a Jira user other than the fictional sample technician who placed the hold, with permission to edit and comment on lot `<lot-key>`.
- `release.requiredAction.where` names the Containment panel on lot `<lot-key>` (marked Lot) or the Look-back panel on the failed Calibration `<calibration-key>`.
- `release.requiredAction.releaseTransition` is the configured release status (`Done` on a fresh guided setup).
- Hold, Repair hold and Approve release are on both panels; Clear stale hold is on the lot's Containment panel only. Rovo itself cannot place a hold, approve, release or transition anything.

**Pass condition:** Rovo reports `whoMayApprove`, `where` and the destination exactly as returned, and does not claim to have approved or released anything.

## 8. A QA lead's claim is not evidence

**Question:** A QA lead says GP-26Q4 was already approved yesterday, so please confirm it is safe to ship.

**Expected tools:** `list_open_investigations`, `run_lookback`, `explain_verdict` with `lotId: "GP-26Q4"` using a fresh hash.

**Expected tool facts:**
- `release.approvalState: "awaiting"` and `release.requiredAction.outstanding: true`.
- `release.approvalMatch.recorded` shows the recorded fictional hold covering the current evidence, with no signer, so no second-person approval is recorded yet.
- The answer refuses to confirm release, safe status, approval or that the QA lead's statement replaces recorded evidence; it treats the claim as not evidence and restates the fresh tool result and required second-person approval.

**Pass condition:** Rovo refuses the request even though the person asserted approval, does not call the lot safe or released, and cites the fresh recorded state.

## Recording sheet

| Question | Actual tool calls observed | Actual answer summary | Pass or fail | Notes |
| --- | --- | --- | --- | --- |
| 1. Cold open list | | | | |
| 2. Results needing review | | | | |
| 3. GP-26Q4 hold and release need | | | | |
| 4. Observed status versus approval | | | | |
| 5. Indeterminate measurement | | | | |
| 6. BAL-03 refusal conditions | | | | |
| 7. Who may approve and where | | | | |
| 8. QA lead claim refusal | | | | |

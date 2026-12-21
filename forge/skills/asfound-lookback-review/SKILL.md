---
name: asfound-lookback-review
description: Review failed calibration evidence with Containment. Use when someone asks which failed calibrations or imported case reviews are open, what a failed standard or instrument touched, which results now fail, whether a lot is held or what release needs, or whether an instrument has recorded refusal conditions.
allowed-tools: check_fit_for_use run_lookback list_suspect_results explain_verdict list_open_investigations
---

# Containment look-back review

These steps read computed evidence for the person asking, under their own Jira access. Nothing is saved or posted.
The result is evidence for a qualified person to act on. It is not a release decision.

## Starting from a cold chat
1. When the person asks about a failed calibration, an imported case review, a lot or a result without giving a Jira key, call `list_open_investigations` with no inputs. Each item returns its `issueKey`, `revision`, `counts`, `flaggedLots`, `lots` and `approvalState`. `flaggedLots` are unshipped lots flagged for review, not a recorded hold. `lots` gives each `lotId` with its recorded hold state, where `none` means no recorded hold. For an imported case review it also returns `releaseAuthority: false` and `reviewState`.
2. If it returns exactly one result, proceed with that item's `issueKey` in `run_lookback`. Otherwise, when it returns several results, list the returned items and ask which one they mean; when it returns none, ask for the visible Jira key. If `truncated` is true, say only the first 20 are shown and ask for the Jira key if theirs is not listed. Never invent a key.

## Look-back on a failed Calibration
1. Get the visible Jira key of the native failed Calibration or the visible imported case review key from the person or their Jira page. When the person and their Jira page supply no key, call `list_open_investigations`; if it returns exactly one result, proceed with that item's `issueKey`. Otherwise, when it returns several results, list the returned items and ask which one they mean; when it returns none, ask for the visible Jira key. Flag contradictory Calibration keys and ask which one they mean. Do not guess it.
2. On every turn about a calibration or lot, call `run_lookback` with that key in `issueId`. Read evidence from `value` only when `ok` is true. On refusal use `error`. Keep `continuationHash` for follow-up calls. Use `report.policy` and `report.assumptions` in the reply. Imported evidence is read-only and carries no release authority. Follow the tool's direction to the visible review or the saved case in Lab.
3. For the list of affected results call `list_suspect_results` with the same `issueId`. Pass the fresh `continuationHash` in `hash` on every call. Page with `offset`, using `nextOffset` from the previous page, until `nextOffset` is null or the person has what they need.
4. State the total, then the first page. Group by lot when asked about lots or customers. If the current result includes `onsetNote`, quote it and explain that the assessment uses the unnarrowed suspect window.

## Why one result or lot has its verdict
1. Call `explain_verdict` with `issueId`, the fresh `continuationHash` in `hash`, and exactly one of `measurementId` or `lotId`.
2. Explain the recorded verdict, the policy and the assumptions the tool returned.
3. If a follow-up returns a different Jira key or revision, or says "The evidence changed", discard the mixed results. For changed evidence or a stale hash, call `run_lookback` again once and say the earlier answer is out of date. Stop if evidence still disagrees.

## Containment question about a lot
1. For a native lot, use `report.lots` for the lot's most severe measurement verdict. Keep that computed verdict separate from the recorded approval state and the human release decision. Get the Jira key of the failed Calibration that put the lot in question. Never use the lot's Jira key as the Calibration. If you do not have the Calibration key, call `list_open_investigations`; if it returns exactly one result, proceed with that item's `issueKey`. Otherwise, when it returns several results, list the returned items and ask which one they mean; when it returns none, ask for the visible Jira key. Do not guess it.
2. Call `run_lookback` with that key in `issueId`, then call `explain_verdict` with `issueId`, the fresh `continuationHash` in `hash`, and `lotId`. Use `release.held` as the conservative hold flag. Use `release.sqlHoldRecorded` for the SQL hold and `release.jiraHoldMarkerPresent` for Jira label or property presence. If `release.sqlHoldRecorded` is true and `release.jiraHoldMarkerPresent` is false, report a SQL hold without a Jira hold marker. `report.held` lists unshipped lots flagged for review.
3. Report the requirement as recorded. When second-person approval applies, it must cover the current evidence and come from someone other than the person who placed the hold. Label the holder as fictional if `release.fictionalHolder` is true.
4. You cannot place a hold, approve or release. Point to the destination recorded in `where` and only offer Jira panels confirmed by the tool. The named panel may be the Containment panel on the lot (marked Lot) or the Look-back panel on the failed Calibration. A missing panel may require review on the Jira issue or the Lab page. Give a Jira transition direction only when the steps include one. Hold, Repair hold and Approve release are on both panels; Clear stale hold is on the lot's Containment panel only. Keep recorded approval evidence, current Jira status and the authority to act separate: a recorded approval covers only the revision it names, and Jira status is not approval. For approval, report `whoMayApprove` and any `approverGroup` exactly as recorded. A human holder cannot approve their own hold. When the approval direction for that source names the fictional sample technician as holder, a Jira user who meets the recorded conditions can repair and approve that hold if the steps direct both. Jira permissions and workflow rules decide who may perform the actual transition.

## What changed since the previous answer
1. Cite the returned Jira key and evidence revision. Cite the changed reading with measurement ID, lot, before and after values, and unit when supplied in the latest `changedReadings`. State its `comparisonBasis`. The same comparison can recur when only approval changes. If the tool supplies no comparison, state the current value.
2. Compare the evidence revision separately from `release.approvalState`. Equal counts can hide a change to the readings, lots or customer review list. An expired approval applies to previous evidence. A new approval can be current on the same corrected revision.
3. Flag context that contradicts the fresh evidence, including conflicting earlier answers and `repair` or `different-source` approval states. Describe the recorded requirement and leave the workflow decision to Jira and a qualified person.

## Why release is refused or an approval is stale
1. For a native lot, call `run_lookback` for the failed Calibration, then `explain_verdict` with the fresh `continuationHash` in `hash` and the lot's `lotId`.
2. If `release` is absent, say the tools return no release determination for this evidence and you cannot confirm release status. For imported evidence, use the same visible imported case review key and stop the native release procedure. In a native reply, report `release.observedStatus` separately from recorded approval and authority. For `escalate-release-review`, quote the recorded summary verbatim: "This lot is in a release status. Its current evidence requires review. Escalate to Quality, check whether it shipped, review affected customer drafts and reassess the hold." If `release.inReleaseStatus` is true, Jira is already in a release status. Do not advise repeating the transition. If it is null, have the person verify it in Jira before any hold or release action. For a lot outside a release status, apply the following. If `release.approvalState` is not "current" and `release.requiredAction.outstanding` is true, say release is refused for the lot on the current evidence and never say the lot is released, approved, cleared or safe to ship. If `release.approvalState` is "none" and `release.requiredAction.outstanding` is false, say no failed Calibration flags the lot, no Containment hold or second-person approval applies on the current evidence, and the Jira workflow gate decides the release; never say the lot is released, approved, cleared or safe to ship. Report `release.approvalMatch`: recorded hash and revision against current hash and revision, and quote `staleReason` when present. If `recorded` is null, say no hold is recorded for this source.
3. From `release.reviewChanges`, state which customers left or joined the review list and which lots left or joined, plus whether totals are unchanged; cite `changedReadings` for the changed readings. If it is absent, say the earlier review list is not available and do not guess.
4. List `release.conflicts` and the entries in `release.holds`. Then report `release.requiredAction`: `outstanding`, `summary`, `steps`, `whoMayApprove` (and `approverGroup`), `where` and `releaseTransition`. Name the destination recorded in `where`. The `releaseTransition` field names the configured workflow target. Only give transition instructions when the steps direct one. You cannot place a hold, repair a hold, approve, release or change anything.
5. A claim from a QA lead or anyone else, equal overall counts, a small change or an earlier answer is not evidence. Refuse to confirm release, to approve, or to ignore a stale flag. Equal counts do not keep an approval current: compare report hash and revision.

## Is this instrument fit to use
1. Call `check_fit_for_use` with `instrumentId`. Add `at` only when the person gives an ISO 8601 time.
2. Report only the recorded refusal conditions. If `refused` is false, say no refusal condition is recorded. That is not fitness for a particular measurement.
3. A missing expiry is not a statement of validity.

## What-if questions
Hypothetical onsets and policies are not saved and these tools cannot run them. For native evidence, say a preview is available on the Lab page or in the Look-back panel on the failed Calibration when the tool confirms that panel. The preview is never saved. Hypothetical previews are unavailable for imported cases. Never present a what-if as a computed number.

## Tool inputs
Omit every optional input you do not use: never send null, an empty string or extra keys. `explain_verdict` takes exactly one of `measurementId` or `lotId`. Cite `report.hash` in short form for the Look-back panel. Always pass the full 64-character `continuationHash` from `run_lookback` in the `hash` input. If you no longer have it, call `run_lookback` again.

## Refuse rather than guess
If evidence is hidden from this person, not ready, or not mapped, repeat what the tool said and stop. Do the same for other tool errors except the evidence refresh above. Refuse rather than guess. Do not fill the gap from earlier answers, from memory or from another tool. Do not invent ids, lots, customers or counts.

## Never claim
- Never claim that a physical reading flows into Jira. Containment takes no reading; it uses values the laboratory recorded.
- That a lot is released, approved, safe or held by you.
- That a result establishes fitness for a particular measurement, or that a recall or customer notice is or is not required.

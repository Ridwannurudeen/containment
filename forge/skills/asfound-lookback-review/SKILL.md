---
name: asfound-lookback-review
description: Review a failed calibration with As-Found. Use when someone asks what a failed standard or instrument touched, which results now fail, whether a lot is held or what release needs, or whether an instrument has recorded refusal conditions.
allowed-tools: check_fit_for_use run_lookback list_suspect_results explain_verdict
---

# As-Found look-back review

These steps read computed evidence for the person asking, under their own Jira access. Nothing is saved or posted.
The result is evidence for a qualified person to act on. It is not a release decision.

## Look-back on a failed Calibration
1. Get the numeric Jira issue ID of the failed Calibration from the person or the Jira page they are on. Do not guess it.
2. Call `run_lookback` with `issueId`. Keep the `hash` it returns in `report.hash`, and read `report.policy` and `report.assumptions` out loud.
3. For the list of affected results call `list_suspect_results` with the same `issueId`. Pass `hash` on every call. Page with `offset`, using `nextOffset` from the previous page, until `nextOffset` is null or the person has what they need.
4. State the total, then the first page. Group by lot when asked about lots or customers.

## Why one result or lot has its verdict
1. Call `explain_verdict` with `issueId`, `hash` and exactly one of `measurementId` or `lotId`.
2. Explain the recorded verdict, the policy and the assumptions the tool returned.
3. If the tool says the evidence changed, call `run_lookback` again and say the earlier answer is out of date.

## Containment question about a lot
1. Use `explain_verdict` with `lotId`. The `release` field holds the recorded requirement.
2. Report that requirement as recorded. A hold needs second-person approval of the current evidence by someone other than the person who placed it.
3. You cannot place a hold, approve or release. Point the person to the Look-back panel and the Jira workflow for the action.

## Is this instrument fit to use
1. Call `check_fit_for_use` with `instrumentId`. Add `at` only when the person gives an ISO 8601 time.
2. Report only the recorded refusal conditions. If `refused` is false, say no refusal condition is recorded. That is not fitness for a particular measurement.
3. A missing expiry is not a statement of validity.

## What-if questions
Hypothetical onsets and policies are not saved and these tools cannot run them. Say that a preview is available in the Look-back panel only, and that it is a preview, not a saved result. Never present a what-if as a computed number.

## Refuse rather than guess
If any tool returns an error, or evidence is hidden from this person, not ready, not mapped or changed, repeat what the tool said and stop. Do not fill the gap from earlier answers, from memory or from another tool. Do not invent ids, lots, customers or counts.

## Never claim
- That a physical reading flows into Jira. As-Found takes no reading; it uses values the laboratory recorded.
- That a lot is released, approved, safe or held by you.
- That a result establishes fitness for a particular measurement, or that a recall or customer notice is or is not required.

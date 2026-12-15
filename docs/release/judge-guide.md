# Judge guide (draft for owner review)

Run the fictional sample walkthrough in an isolated Jira space. The expected figures come from the engine-checked [sample numbers](../numbers.md).

## Before you start

- Use the private installation link from the project owner on an isolated Jira software space.
- Installer role: an organization administrator while the build declares `read:graph:issue:jira` (see [manifest-truth.md](manifest-truth.md)). If the owner drops that scope, a Jira site administrator is enough. Configuration needs **Administer Jira**.
- One judge can complete the walkthrough. The fictional technician places and renews the GP-26Q4 sample hold. The judge makes both approval decisions. Use two distinct authorized people for a hold placed by a real user.
- Privacy policy and terms: [OWNER: public URLs].

## Correct Customer B's decision

1. **Configure.** Explicitly pick the space and types, keep the **Step change** policy, choose **Post as the app** and the real release status (normally **Done**), then click **Save settings**. Choose **Mass chain v3 (recommended)**, click **Create sample lab**, then run **Self-test** and check that 71 of 71 engine reference rows match. Click **Install release gate**, then **Verify on held sample lot** before approving the lot. Workflow protection is verified only after the check records this installation's validator refusal, unchanged lot status and current coverage of the configured release transitions. Follow the workflow guidance if installation or verification remains incomplete.
2. **Draft Customer B's notice.** Use **Open failed calibration** and open its **Look-back** panel. Step shows 71 measurements, 65 in scope, with 49 conforming, 8 failing and 8 indeterminate. There are 16 results needing review and two shipped customers on the review list, B and C. Choose **Review containment**, then **Draft notice** on GP-26Q2. Open the Jira draft and leave it unsent. If you edit it, those edits will still be there after withdrawal.
3. **Approve the original hold.** GP-26Q4 appears beside the draft as held by the fictional sample technician. Try the release transition in Jira and see the refusal. Back in **Look-back**, choose **Approve release** on GP-26Q4 as the second person. Leave the lot unreleased for the next step.
4. **Correct two values.** Use **Edit lab** → **CSV import** → **Load corrected export** → **Preview import**. GP-BAL01-03 becomes 100015 mg and GP-BAL01-20 becomes 100034 mg. The preview keeps the totals at 49 conforming, 8 failing and 8 indeterminate. Choose **Import 2 measurements**, then **Return to failed calibration**. GP-26Q2 stays in the investigation and its shipped measurements remain visible. Its review count goes from 1 to 0, so B leaves the customer review list and C remains. GP-26Q4 gains a failure and goes from 7 to 8 results needing review. The total requiring review remains 16.
5. **Verify the refusal and withdraw the draft.** Try the same release transition on GP-26Q4. Jira refuses it and the lot's status stays put. The approval covers the earlier evidence revision. Open B's obsolete draft from GP-26Q2, then choose **Withdraw draft** in Look-back. The Jira work item keeps its text and gains the `asfound-notice-withdrawn` label. **Impact record** shows both Lab revisions and look-back hashes. Print and download include the authorized draft details. The shared Jira attachment records each withdrawal's original and superseding evidence identities.
6. **Re-hold, approve and release.** Choose **Repair hold** on GP-26Q4. The fictional technician holds the corrected sample lot again. Choose **Approve release**, then complete the actual Jira release transition. The As-Found gate permits it on the renewed evidence, subject to Jira's other workflow rules.
7. **Preview 14 July.** In **Linked onset candidates** on the measurement timeline, choose the numbered marker for the 14 July asset-tag ticket (`2026-07-14T09:00:00.000Z`). Under that hypothesis, review falls from 16 to 11, with 54 conforming, 4 failing and 7 indeterminate. Select **Clear preview**. The saved assessment returns to view with 16 needing review, and the release and withdrawal remain recorded.

## Optional

Check the native Rovo agent, external text agent, MCP tools, Teamwork Graph and Impact separately on the release candidate. See the [proposed extended guide](readme-proposed-changes.md) for setup. The bench check is not ready to demonstrate end to end: the remote and Forge use different proposal markers (see `docs/release/checklist.md`), so use the local What-if input instead. The core flow above needs none of these.

The separate saved-onset exercise uses **Approve onset** on the fictional technician's 14 July proposal. After approval, the loader offers GP-BAL03-03 and GP-BAL03-06. Use a fresh sample for that exercise. The [sample numbers](../numbers.md) list both saved-onset outcomes.

## What the app sends out

The walkthrough uses Atlassian Forge, Jira and the external service at `asfound.gudman.xyz`. Notebook registration and scheduled reconciliation use `/notebook-trust` even when no agent session runs. When an onset is approved in the separate exercise, those requests carry the saved date, source ticket ID and key, and proposer and approver account identifiers. The service retains these private fields in SQLite for the current installation, project and notebook revision. An accepted replacement, an acknowledged Reset or an installation purge removes the prior private payload. When saved look-backs write evidence to Jira, evidence-receipt lookups (`/evidence-receipts`) carry the signed context and the work item ID. The service also stores linkable identifiers, raw Jira anchor IDs and hashes and keeps operational logs. Full lab records are read from Jira when needed. Details are in [data-flows.md](../data-flows.md).

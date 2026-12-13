# Judge guide (draft for owner review)

Short path through As-Found for a judge. The full, step-by-step text is the proposed `scripts/verify-site.md` in [readme-proposed-changes.md](readme-proposed-changes.md). Numbers come from [docs/numbers.md](../numbers.md). Confirm every label against the production build before sharing.

## Before you start

- Use the private installation link from the project owner on an isolated Jira software space.
- Installer role: an organization administrator while the build declares `read:graph:issue:jira` (see [manifest-truth.md](manifest-truth.md)). If the owner drops that scope, a Jira site administrator is enough. Configuration needs **Administer Jira**.
- Two people make the approval step real. One tester can still see the hold and the refusal.
- Privacy policy and terms: [OWNER: public URLs].

## Five-minute path

1. **Configure.** Pick the space and types, keep the **Step change** policy, choose **Post as the app** and the real release status (normally **Done**), then click **Save settings**. Choose **Mass chain v3 (recommended)**, click **Create sample lab**, then run **Self-test**. Click **Install release gate** and check that **As-Found release gate** is on the release transition.
2. **Look-back.** Run the sample look-back and open the failed calibration. Expect 71 measurements, 65 in scope: 49 still conform, 8 now fail, 8 indeterminate, 16 needing review. Shipped customers B and C are listed. Under **Measurement timeline → Linked onset candidates**, preview the 14 July asset-tag onset (`2026-07-14T09:00:00.000Z`). Needing review drops from 16 to 11 and customer B clears. The saved result does not change.
3. **Hold.** Hold lot GP-26Q4 as person A. Try the release transition in Jira. Jira refuses it with As-Found's second-person message, and person A cannot approve their own hold. Person B then records approval, and the lot stays unreleased. With one tester, no approval exists yet. Continue to step 4 and leave the hold pending.
4. **Correct two values.** Import the two-row CSV from the guide. Preview first. Totals stay the same, customer B leaves the shipped list, C remains, and GP-26Q4 goes from 7 to 8 review results. With two testers, the approval from step 3 is now stale and the transition is refused again.
5. **Renew.** Repair the hold, have person B approve the current evidence, and the transition succeeds. With one tester this step cannot complete, and the pending hold is the expected end state.

## Optional

Rovo agent, MCP tools, Teamwork Graph and the Impact record each work or fall back as listed in the full guide. The bench check is not ready to demonstrate end to end: the remote and Forge use different proposal markers (see `docs/release/checklist.md`), so use the local What-if input instead. The core flow above needs none of these.

## What the app sends out

Steps 1 to 5 stay in Atlassian Forge and Jira, except calls to the external service at `asfound.gudman.xyz`: notebook registration and reconciliation (`/notebook-trust`) and, when saved look-backs write evidence to Jira, evidence-receipt lookups (`/evidence-receipts`) carrying the signed context and the work item ID. The service stores linkable identifiers, raw Jira anchor IDs and hashes in SQLite and keeps operational logs. It does not store full lab records. Details: [data-flows.md](../data-flows.md).

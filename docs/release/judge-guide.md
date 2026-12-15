# Judge guide (draft for owner review)

Short path through As-Found for a judge. The full, step-by-step text is the proposed `scripts/verify-site.md` in [readme-proposed-changes.md](readme-proposed-changes.md). Numbers come from [docs/numbers.md](../numbers.md). Confirm every label against the production build before sharing.

## Before you start

- Use the private installation link from the project owner on an isolated Jira software space.
- Installer role: an organization administrator while the build declares `read:graph:issue:jira` (see [manifest-truth.md](manifest-truth.md)). If the owner drops that scope, a Jira site administrator is enough. Configuration needs **Administer Jira**.
- The fictional sample technician proposes the onset and holds GP-26Q4. One tester can approve both as the second person. After the amendment, renewing the hold needs a different person to approve it.
- Privacy policy and terms: [OWNER: public URLs].

## Five-minute path

1. **Configure.** Pick the space and types, keep the **Step change** policy, choose **Post as the app** and the real release status (normally **Done**), then click **Save settings**. Choose **Mass chain v3 (recommended)**, click **Create sample lab**, then run **Self-test**. Click **Install release gate** and check that **As-Found release gate** is on the release transition.
2. **Save the onset.** Run the sample look-back and open the failed calibration. Expect 71 measurements with 65 in scope, of which 49 still conform, 8 now fail and 8 are indeterminate. Shipped customers B and C are listed among 16 results needing review. The fictional sample technician has proposed the linked 14 July asset-tag ticket (`2026-07-14T09:00:00.000Z`). Choose **Approve onset** as the second person. The saved assessment now uses that date, review falls from 16 to 11 and customer B clears. Expect 54 still conforming, 4 failing and 7 indeterminate results. The panel names the saved ticket and approver.
3. **Approve the held lot.** Use **Review containment**. GP-26Q4 is held by the fictional sample technician, and its hold follows the saved onset. First try the release transition in Jira and see the refusal. Choose **Approve release** as the second person. Leave the lot unreleased so the amendment can show another refusal.
4. **Correct two values.** Use **Edit lab**, open **CSV import**, then choose **Load corrected export** and **Preview import**. The saved-onset export exchanges GP-BAL03-03 and GP-BAL03-06, as documented under **Saved-onset amendment** in `docs/numbers.md`. Choose **Import 2 measurements**, then **Return to failed calibration**. Totals stay at 54 conforming, 4 failing and 7 indeterminate. GP-26Q3 goes from 5 to 4 review results and GP-26Q4 from 6 to 7. Customer C remains the shipped customer needing review. The earlier approval is stale and the release transition is refused again.
5. **Renew and keep the record.** Use **Repair hold**, then have a different person approve the current evidence. Jira permits release after that approval. Working alone, the refused release is the expected end. Use **Impact record** to print, download or attach the saved assessment and its current containment state.

## Optional

Rovo agent, MCP tools, Teamwork Graph and the Impact record each work or fall back as listed in the full guide. The bench check is not ready to demonstrate end to end: the remote and Forge use different proposal markers (see `docs/release/checklist.md`), so use the local What-if input instead. The core flow above needs none of these.

## What the app sends out

Steps 1 to 5 use Atlassian Forge and Jira and the external service at `asfound.gudman.xyz`. Notebook registration and scheduled reconciliation send the saved onset date, source ticket ID and key, and proposer and approver account identifiers to `/notebook-trust`, even when no agent session runs. The service retains these private fields in SQLite for the current installation, project and notebook revision. An accepted replacement, an acknowledged Reset or an installation purge removes the prior private payload. When saved look-backs write evidence to Jira, evidence-receipt lookups (`/evidence-receipts`) carry the signed context and the work item ID. The service also stores linkable identifiers, raw Jira anchor IDs and hashes and keeps operational logs. Full lab records are read from Jira when needed. Details are in [data-flows.md](../data-flows.md).

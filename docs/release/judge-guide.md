# Judge guide (draft for owner review)

Short path through As-Found for a judge. The full, step-by-step text is the proposed `scripts/verify-site.md` in [readme-proposed-changes.md](readme-proposed-changes.md). Numbers come from [docs/numbers.md](../numbers.md). Confirm every label against the production build before sharing.

## Before you start

- Use the private installation link from the project owner on an isolated Jira software space.
- Installer role: an organization administrator while the build declares `read:graph:issue:jira` (see [manifest-truth.md](manifest-truth.md)). If the owner drops that scope, a Jira site administrator is enough. Configuration needs **Administer Jira**.
- One authorized tester can complete the fictional v3 walkthrough. Use two distinct authorized people for a hold placed by a real user.
- Privacy policy and terms: [OWNER: public URLs].

## Five-minute path

1. **Configure.** Pick the space and types, keep the **Step change** policy, choose **Post as the app** and the real release status (normally **Done**), then click **Save settings**. Choose **Mass chain v3 (recommended)** and click **Create sample lab**. Run **Self-test** and check that 71 of 71 engine reference rows match. Click **Install release gate** and check that **As-Found release gate** is on the release transition.
2. **Look-back.** Run the sample look-back and open the failed calibration. Expect 71 measurements, 65 in scope: 49 still conform, 8 now fail, 8 indeterminate, 16 needing review. Shipped customers B and C are listed. Under **Measurement timeline → Linked onset candidates**, preview the 14 July asset-tag onset (`2026-07-14T09:00:00.000Z`). Needing review drops from 16 to 11 and customer B clears. The saved result does not change.
3. **Approve the held lot.** Create holds GP-26Q4 under a fictional sample technician. Try the release transition in Jira and confirm the As-Found refusal. Approve release in Look-back as the authorized second person and leave the lot unreleased.
4. **Correct two values.** Use **Load corrected export** or the two-row CSV in the full guide. Preview before importing. Totals stay the same, B leaves the shipped list, C remains, and GP-26Q4 goes from seven to eight review results. Retry the Jira transition and verify refusal because approval covers older evidence.
5. **Renew.** Use **Repair hold** on the exact corrected sample, approve current evidence and verify As-Found permits the Jira transition. Other Jira rules still apply. Rehearse the separate genuine hold with one person placing it and a different authorized person approving it.

## Optional

Check the native Rovo agent, external text agent, MCP tools, Teamwork Graph and Impact separately on the release candidate. The virtual bench reading is preview-only. Use the local What-if input for the demonstration while the recorded check proposal handoff remains open in the [release checklist](checklist.md).

## What the app sends out

Steps 1 to 5 stay in Atlassian Forge and Jira, except calls to the external service at `asfound.gudman.xyz`: notebook registration and reconciliation (`/notebook-trust`) and, when saved look-backs write evidence to Jira, evidence-receipt lookups (`/evidence-receipts`) carrying the signed context and the work item ID. The service stores linkable identifiers, raw Jira anchor IDs and hashes in SQLite and keeps operational logs. It does not store full lab records. Details: [data-flows.md](../data-flows.md).

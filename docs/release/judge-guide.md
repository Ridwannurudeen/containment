# Judge guide (draft for owner review)

Short path through As-Found for a judge. The full, step-by-step text is the proposed `scripts/verify-site.md` in [readme-proposed-changes.md](readme-proposed-changes.md). Numbers come from [docs/numbers.md](../numbers.md). Confirm every label against the production build before sharing.

## Before you start

- Use the private installation link from the project owner on an isolated Jira software space.
- Installer role: an organization administrator while the build declares `read:graph:issue:jira` (see [manifest-truth.md](manifest-truth.md)). If the owner drops that scope, a Jira site administrator is enough. Configuration needs **Administer Jira**.
- Two people make the approval step real. One tester can still see the hold and the refusal.
- Privacy policy and terms: [OWNER: public URLs].

## Five-minute path

1. **Configure.** Pick the space and types, keep the **Step change** policy, choose **Mass chain v3 (recommended)**, click **Create sample lab**, then run **Self-test**.
2. **Look-back.** Run the sample look-back and open the failed calibration. Expect 71 measurements, 65 in scope: 49 still conform, 8 now fail, 8 indeterminate, 16 needing review. Shipped customers B and C are listed.
3. **Hold.** Hold lot GP-26Q4 as person A. Try the release transition in Jira. Jira refuses it with As-Found's second-person message. Person A cannot approve their own hold.
4. **Correct two values.** Import the two-row CSV from the guide. Preview first. Totals stay the same, customer B leaves the shipped list, C remains, and GP-26Q4 goes from 7 to 8 review results. An earlier approval is now stale and the transition is refused again.
5. **Renew.** Repair the hold, have person B approve, and the transition succeeds.

## Optional

Rovo agent, MCP tools, Teamwork Graph, the bench check and the Impact record each work or fall back as listed in the full guide. The core flow above needs none of them.

## What the app sends out

Everything in steps 1 to 5 stays in Atlassian Forge and Jira, except notebook registration with the external service at `asfound.gudman.xyz`, which stores identifiers and hashes but no lab records. Details: [data-flows.md](../data-flows.md).

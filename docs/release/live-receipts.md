# Live receipts on the judged build

These receipts record what was observed in the browser on the demo Jira Cloud site on 21 Dec 2026 by the orchestrator. The judged build is production candidate 18, main `49bbf3f`, app version 4.1.0. No site name, site ID or account ID is recorded here.

A judged-build claim that something was seen live on the judged build must name one of the `L` receipt ids and match a row below that carries candidate, commit, version, environment, date and tester. Items without a judged-build row stay under Pending live proof in `README.md`.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L1-guided-setup | guided-setup | candidate 18 | 49bbf3f | 4.1.0 | production | 21 Dec 2026 | orchestrator | On a fresh space, guided setup reached four of four steps Done in about two minutes, including "Verify Jira refusal on held GP-26Q4: Done". Jira refused "Done" and the lot stayed "To Do". | about two minutes |
| L2-self-test | self-test | candidate 18 | 49bbf3f | 4.1.0 | production | 21 Dec 2026 | orchestrator | Self-test passed six of six: Reference arithmetic (71 of 71 rows), App permissions, Software space, Issue links, Property write and SQL storage. | six of six passed |
| L3-look-back | look-back | candidate 18 | 49bbf3f | 4.1.0 | production | 21 Dec 2026 | orchestrator | Look-back on the failed calibration showed "16 results need review", Fictional Customers B and C, and GP-26Q4 not shipped with 7 results. | 16 results need review |
| L4-edit-lab | edit-lab | candidate 18 | 49bbf3f | 4.1.0 | production | 21 Dec 2026 | orchestrator | Edit lab opened the production Lab page. | not timed |
| L5-rovo-answer | rovo-answer | candidate 18 | 49bbf3f | 4.1.0 | production | 21 Dec 2026 | orchestrator | The Containment look-back Rovo agent answered from production data: GP-26Q4 now fails, held, approval awaiting. | not timed |
| L6-first-open | first-open | candidate 18 | 49bbf3f | 4.1.0 | production | 21 Dec 2026 | orchestrator | First open of the Look-back took about 35 s live (before the coldopen lane). | 35 s |

## Staging observations (candidates 16 and 17, same app code path)

These rows were observed on staging candidates 16 and 17, the same app code path. They are staging observations, not judged-build receipts. Commit and version were not recorded for them here.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1-approval-story | staging-approval-story | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | orchestrator | Full second-person approval story on the fictional sample: Approve release, after which the lot reads "Held · second-person approval recorded" and a Jira comment is posted. | not timed |
| S2-corrected-import | staging-corrected-import | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | orchestrator | Corrected CSV import (Load corrected export, Preview, Import 2 measurements). Preview totals 49/8/8 unchanged; Customer B leaves review; GP-26Q2 flagged 1 to 0; GP-26Q4 7 to 8; the existing approval shows "Requires renewed review". | not timed |
| S3-stale-refusal | staging-stale-refusal | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | orchestrator | Jira Done on the stale-approved lot was reverted to To Do (refused). | not timed |
| S4-repair-approve-release | staging-repair-approve-release | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | orchestrator | Repair hold, then Approve release, then Done: the status stuck after reload. | not timed |
| S5-one-jira-user | staging-one-jira-user | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | orchestrator | One Jira user was enough on the sample data. | not applicable |

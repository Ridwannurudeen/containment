# Live receipts on the judged build

These receipts record what was observed in the browser on two Jira Cloud test sites on 22 Dec 2026. The judged build is production candidate 20, main `c38db63`, app version 4.3.0. No site name, site ID or account ID is recorded here.

A judged-build claim that something was seen live on the judged build must name one of the `L` receipt ids and match a row below that carries candidate, commit, version, environment, date and tester. Items without a judged-build row stay under Pending live proof in `README.md`.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L1-guided-setup | guided-setup | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | After a sample reset, guided setup reached four of four steps Done in about two minutes, including "Verify Jira refusal on held GP-26Q4: Done". Jira refused "Done" and the lot stayed "To Do". | 2 min |
| L2-self-test | self-test | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | Self-test passed six of six: Reference arithmetic (71 of 71 rows), App permissions, Software space, Issue links, Property write and SQL storage. | six of six passed |
| L3-look-back | look-back | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | Look-back on the failed calibration showed "16 results need review", Fictional Customers B and C, and GP-26Q4 not shipped with 7 results. | 16 results need review |
| L4-edit-lab | edit-lab | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | Edit lab opened the production Lab page. | not timed |
| L5-rovo-answer | rovo-answer | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | The Containment look-back Rovo agent was asked which failed calibrations can be reviewed, without being given a Jira key. It answered from production data: one failed calibration, 49 still conform, 8 now fail, 8 indeterminate, and GP-26Q4 is held and waiting for approval. | not timed |
| L6-first-open | first-open | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | First open of the Look-back took about 14 s live, from choosing Look-back under View app actions to the evidence on screen. | 14 s |
| L7-teamwork-graph | teamwork-graph | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project team, browser session | The Look-back read "Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so." The candidate, a 14 July maintenance follow-up in the fictional sample, was labelled "Teamwork Graph: two links away". A direct Jira link gives the same date. | not timed |

## Staging observations (candidates 16 and 17, same app code path)

These rows were observed on staging candidates 16 and 17, the same app code path. They are staging observations, not judged-build receipts. Commit and version were not recorded for them here.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1-approval-story | staging-approval-story | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project team, browser session | Full second-person approval story on the fictional sample: Approve release, after which the lot reads "Held · second-person approval recorded" and a Jira comment is posted. | not timed |
| S2-corrected-import | staging-corrected-import | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project team, browser session | Corrected CSV import (Load corrected export, Preview, Import 2 measurements). Preview totals 49/8/8 unchanged; Customer B leaves review; GP-26Q2 flagged 1 to 0; GP-26Q4 7 to 8; the existing approval shows "Requires renewed review". | not timed |
| S3-stale-refusal | staging-stale-refusal | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project team, browser session | Jira Done on the stale-approved lot was reverted to To Do (refused). | not timed |
| S4-repair-approve-release | staging-repair-approve-release | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project team, browser session | Repair hold, then Approve release, then Done: the status stuck after reload. | not timed |
| S5-one-jira-user | staging-one-jira-user | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project team, browser session | One Jira user was enough on the sample data. | not applicable |

## Observations before the judged-build date

These rows were observed on production on 21 Dec 2026, before the judged-build receipts above. Candidate 20 is the same build as the judged build. They are not judged-build receipts.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S6-link-install | link-install | candidate 19 | edac5a7 | 4.2.0 | production | 21 Dec 2026 | project team, browser session | The app was installed from the distribution link on a new Jira site. Get Started, in the Containment row menu on the Connected apps page, opened Lab settings. A software space was created from Configure, and guided setup reached four of four steps Done. | about 1 min to install |
| S7-stale-story | stale-story | candidate 20 | c38db63 | 4.3.0 | production | 21 Dec 2026 | project team, browser session | With one Jira user and the fictional technician hold: Approve release, then Import 2 measurements. Preview totals 49/8/8 were unchanged, GP-26Q2 went from 1 to 0 and GP-26Q4 from 7 to 8. Jira refused Done because the recorded approval covers earlier evidence, and the lot stayed To Do. After Repair hold and Approve release, Done was accepted. | not timed |

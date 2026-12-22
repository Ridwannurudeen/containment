# Live receipts

These receipts record what was observed on Jira Cloud test sites, each with the app version it was seen on. The judged build is app version 4.6.0, commit `0046e49`, production candidate 23. Production candidates are numbered in the order they were deployed. Times are West Africa Time. No site name, site ID or account ID is recorded here.

A claim that something was seen live on the judged build must name one of the `L` receipt ids and match a row below that carries candidate, commit, version, environment, date and tester. An observation on an earlier version is not proof on the judged build. Items without a judged-build row stay under Pending live proof in `README.md`.

## Judged build, version 4.6.0

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| L2-self-test | self-test | candidate 23 | 0046e49 | 4.6.0 | production | 22 Dec 2026 | project test, browser session | At 14:06, Self-test passed six of six. | six of six passed |
| L3-look-back | look-back | candidate 23 | 0046e49 | 4.6.0 | production | 22 Dec 2026 | project test, browser session | At 14:04, Look-back on the failed calibration showed 16 results need review: 49 still conform, 8 now fail, 8 indeterminate. The held lot GP-26Q4 showed Waiting for approval. | 16 results need review |
| L5-rovo-answer | rovo-answer | candidate 23 | 0046e49 | 4.6.0 | production | 22 Dec 2026 | project test, browser session | At 14:12, the Containment look-back Rovo agent was asked "Which failed Calibrations can I review, and is any lot held or waiting for approval?" It answered with one failed calibration, 49 still conforms, 8 now fails, 8 indeterminate, awaiting second-person approval. | not timed |
| L7-teamwork-graph | teamwork-graph | candidate 23 | 0046e49 | 4.6.0 | production | 22 Dec 2026 | project test, browser session | At 14:04, Teamwork Graph found 1 candidate that direct links did not. | not timed |
| L8-mcp-read | mcp-read | candidate 23 | 0046e49 | 4.6.0 | production | 22 Dec 2026 | project test, MCP Inspector and browser | At 14:10, MCP Inspector, an outside test client, read the evidence through Atlassian MCP: 49 / 8 / 8 and approval state `awaiting`. | not timed |
| L9-mcp-refusal | mcp-refusal | candidate 23 | 0046e49 | 4.6.0 | production | 22 Dec 2026 | project test, MCP Inspector and browser | At 14:10, the same client called Atlassian's `transitionJiraIssue` tool to move the held lot to Done. Jira refused: TRANSITION_FAILED, 400, "No current approval covers this lot". The status stayed To Do. | not timed |

MCP Inspector is a test client. These rows do not show an agent acting on its own.

## Earlier production versions

These rows keep the version they were observed on. They are not judged-build receipts.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S8-new-site-install | new-site-install | candidate 22 | c233db2 | 4.5.0 | production | 22 Dec 2026 | project test, browser session | On a brand new Jira site, a different Atlassian account installed the app from the distribution link in under a minute. | under 1 min |
| S9-guided-setup | guided-setup | candidate 22 | c233db2 | 4.5.0 | production | 22 Dec 2026 | project test, browser session | On that site, guided setup reached four of four steps Done in about two minutes. Jira refused Done on the held lot and the status stayed To Do. | 2 min |
| S10-new-site-first-open | first-open | candidate 22 | c233db2 | 4.5.0 | production | 22 Dec 2026 | project test, browser session | On that site, opening the Look-back for the first time, it was still loading at 15 s and was on screen by 33 s. It showed 16 results need review and 49 / 8 / 8. | 15 to 33 s |
| S11-setup-after-reset | guided-setup | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | After a sample reset, guided setup reached four of four steps Done in about two minutes, including "Verify Jira refusal on held GP-26Q4: Done". Jira refused "Done" and the lot stayed "To Do". | 2 min |
| S12-self-test | self-test | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | Self-test passed six of six: Reference arithmetic (71 of 71 rows), App permissions, Software space, Issue links, Property write and SQL storage. | six of six passed |
| S13-look-back | look-back | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | Look-back on the failed calibration showed "16 results need review", Fictional Customers B and C, and GP-26Q4 not shipped with 7 results. | 16 results need review |
| S14-edit-lab | edit-lab | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | Edit lab opened the production Lab page. | not timed |
| S15-rovo-answer | rovo-answer | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | The Containment look-back Rovo agent was asked which failed calibrations can be reviewed, without being given a Jira key. It answered from production data: one failed calibration, 49 still conform, 8 now fail, 8 indeterminate, and GP-26Q4 is held and waiting for approval. | not timed |
| S16-first-open | first-open | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | First open of the Look-back took about 14 s live, from choosing Look-back under View app actions to the evidence on screen. | 14 s |
| S17-teamwork-graph | teamwork-graph | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | The Look-back read "Teamwork Graph found 1 candidate that direct links did not. It can omit items without saying so." The candidate, a 14 July maintenance follow-up in the fictional sample, was labelled "Teamwork Graph: two links away". A direct Jira link gives the same date. | not timed |
| S18-mcp-refusal | mcp-refusal | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, MCP Inspector and browser | At 12:02 and 12:05, on two sites, MCP Inspector called Atlassian's `transitionJiraIssue` tool to move a held lot to Done. Jira refused both times (TRANSITION_FAILED, 400) and the status stayed To Do. | not timed |
| S19-atlassian-badge | atlassian-badge | candidate 20 | c38db63 | 4.3.0 | production | 22 Dec 2026 | project test, browser session | The app's page in Atlassian Administration showed the "Runs on Atlassian" badge. | not timed |
| S7-stale-story | stale-story | candidate 20 | c38db63 | 4.3.0 | production | 21 Dec 2026 | project test, browser session | With one Jira user and the fictional technician hold: Approve release, then Import 2 measurements. Preview totals 49/8/8 were unchanged, GP-26Q2 went from 1 to 0 and GP-26Q4 from 7 to 8. Jira refused Done because the recorded approval covers earlier evidence, and the lot stayed To Do. After Repair hold and Approve release, Done was accepted. | not timed |
| S6-link-install | link-install | candidate 19 | edac5a7 | 4.2.0 | production | 21 Dec 2026 | project test, browser session | The app was installed from the distribution link on a new Jira site. Get Started, in the Containment row menu on the Connected apps page, opened Lab settings. A software space was created from Configure, and guided setup reached four of four steps Done. | about 1 min to install |

## Staging observations (candidates 16 and 17)

These rows were observed on staging. They are not judged-build receipts. Commit and version were not recorded for them here.

| Receipt | Item | Candidate | Commit | Version | Environment | Date | Tester | Observed result | Measurement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1-approval-story | staging-approval-story | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project test, browser session | Full second-person approval story on the fictional sample: Approve release, after which the lot reads "Held · second-person approval recorded" and a Jira comment is posted. | not timed |
| S2-corrected-import | staging-corrected-import | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project test, browser session | Corrected CSV import (Load corrected export, Preview, Import 2 measurements). Preview totals 49/8/8 unchanged; Customer B leaves review; GP-26Q2 flagged 1 to 0; GP-26Q4 7 to 8; the existing approval shows "Requires renewed review". | not timed |
| S3-stale-refusal | staging-stale-refusal | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project test, browser session | Jira Done on the stale-approved lot was reverted to To Do (refused). | not timed |
| S4-repair-approve-release | staging-repair-approve-release | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project test, browser session | Repair hold, then Approve release, then Done: the status stuck after reload. | not timed |
| S5-one-jira-user | staging-one-jira-user | candidate 16 and 17 | not recorded | not recorded | staging | 21 Dec 2026 | project test, browser session | One Jira user was enough on the sample data. | not applicable |

# Live receipts measured on staging

These dated receipts record measurements taken on staging deployments. They are staging observations, not proof on the judged build.

| Receipt | Staging candidate | Date | Measurement | Value |
| --- | --- | --- | --- | ---: |
| R1-first-open-retry | candidate 1 | 19 Dec 2026 | First open on the Lab tab needed several clicks of Retry over about 2 min because of the Forge SQL DDL limit. | 2 min |
| R2-walkthrough-step4 | candidate 2 | 19 Dec 2026 | The walkthrough took about 2 min to the step 4 stop on an older build, which failed at step 4 before the refusal was fixed. | 2 min |
| R7-warm-panel-load | candidate 7 | 19 Dec 2026 | Warm reload: Jira page rendered in about 12 s and the Look-back panel was in by about 17 s. The panel itself took about 5 s once Jira was up, so the 25 s figure was a cold start. | 5 s |

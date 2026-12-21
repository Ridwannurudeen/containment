# Key claims and their proof

Curated judge-facing claims. Each row names the test that proves it, or a dated staging receipt measured on staging. Run `node scripts/check-claims.mjs` to verify the table against the fixtures, test titles and receipts at run time.

| Key | Key claim | Proof |
| --- | --- | --- |
| baseline | The mass-v3 sample has 71 measurements: 65 in scope, 49 conforming, 8 failing, 8 indeterminate and 16 needing review. | test: every figure in the table is recomputed from the engine |
| correction | The canonical correction swaps GP-BAL01-03 and GP-BAL01-20, keeps totals at 49 / 8 / 8 with 16 needing review, and moves GP-26Q2 from 1 to 0 and GP-26Q4 from 7 to 8, with shipped customers B and C becoming C. | test: the corrected export swaps the recorded values of GP-BAL01-03 and GP-BAL01-20 only |
| july-preview | The 14 July preview lowers review from 16 to 11, with 54 conforming, 4 failing and 7 indeterminate. | test: 14 July preview and saved onset both lower review from 16 to 11 |
| census-totals | Of 151 cross-lot BAL-01 exchanges, 97 keep every verdict, 52 change flagged readings and 16 change shipped customers. | test: the swap atlas totals are 151 cross-lot in-scope BAL-01 exchanges, 52 flagged-reading changes and 16 shipped-customer changes |
| census-categories | The 52 split into 36 that change flagged readings while keeping the same shipped customers and 16 that change the shipped customer list; 2 change verdicts with the same flagged identities. | test: the swap atlas census matches the reference script pair for pair |
| lifecycle | The swap lifecycle matrix completed 302 of 302 runs across all 151 exchanges; 16 withdrawals were accepted and 135 were refused; 150 human holders were refused self-approval and 1 designated solo exchange retained the fictional holder. | test: swap lifecycle: every eligible cross-lot BAL-01 exchange keeps the totals, stales the approval and separates withdrawal from release |
| recovery | Recovery fuzzing ran 300 randomized local sequences. | test: seeded interruption and recovery sequences keep release safety invariants |
| thermal | The thermal sample has 13 records and 25 readings: 21 still conform, 4 now fail, none are indeterminate and 4 require review, with 2 in ST-2608, 1 in ST-2609 and 1 in ST-2610. | test: the thermal reference pins the computed counts and flagged readings |
| thermal-pinned | With the 2 September deviation pinned, all 25 thermal readings conform and none need review. | test: the thermal reference pins the computed counts and flagged readings |
| release-gate | The workflow validator refuses release while approval covers older evidence, and stale evidence invalidates approval. | test: the validator ignores erased markers, and stale evidence invalidates approval |
| second-person | A person cannot approve their own hold; a real hold needs a different person. | test: a person still cannot approve their own hold, and the gate says why |
| fixture-hold | A solo judge can approve the fictional technician's hold and release follows. | test: fixture hold: a solo judge approves the fictional technician's hold and release follows |
| qa-group | With a QA approver group set, only a group member can approve release from the lot panel. | test: with a QA approver group set, only a group member can approve release from the lot panel |
| reinstall | On a cold reinstall, Done is refused when the item retains the hold property and allowed for the unheld twin. | test: cold reinstall refuses a retained hold property on Done and allows the unheld twin |
| walkthrough | The full walkthrough keeps every feature on one evidence identity from setup to clearing the July preview. | test: the full walkthrough keeps every feature on one evidence identity from setup to clearing the July preview |
| panel-snapshot | A cold production panelSnapshot uses 56 SQL statements and 28 Jira requests: 13 as the app, 15 as the user, 11 mapped authorization reads, and 14 panel issue reads; waves start with 6 then 4 after the panel issue. | test: one cold production-configured panelSnapshot stays pinned to 56 SQL and 28 Jira calls |
| slow-load | The slow-load line appears after 8 seconds with no data; the first open can take up to 30 seconds. | test: the slow-load line appears after 8 s with no data and disappears when data arrives |
| retries | A rejected snapshot retries up to three attempts at 2 and 4 seconds; a busy look-back reply retries at 2, 4 and 8 seconds for four attempts in total. | test: a panel first open whose invoke rejects every time shows the fixed read sentence after three attempts |
| graph-clue | Teamwork Graph finds exactly 1 dated two-hop clue that direct links do not, and linked items cap at 200 items. | test: R12 mass-v3 sample has exactly one dated two-hop clue that only Teamwork Graph finds |
| rovo-tools | The native agent has 4 actions and MCP exposes the same 4 GET tools. | test: the native agent and MCP server share four GET tools and keep the app identity |
| rovo-questions | The Rovo evaluation holds 34 judge questions. | test: rovo eval: at least 20 judge questions cover every required hero topic |
| draft-notice | A drafted customer notice carries the fixed human-review header and holds the customer identity in protected SQL. | test: the third line keeps the redacted identity contract in every draft and no customer name appears |
| live-warm-load | Measured on staging candidate 7, 19 Dec 2026, the warm panel load took about 5 seconds after Jira rendered. | receipt: R7-warm-panel-load |
| live-first-open | Measured on staging candidate 1, 19 Dec 2026, first open needed several Retries over about 2 minutes. | receipt: R1-first-open-retry |
| live-step4 | Measured on staging candidate 2, 19 Dec 2026, the walkthrough took about 2 minutes to the step 4 stop. | receipt: R2-walkthrough-step4 |

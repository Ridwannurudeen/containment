# Evidence

What backs the claims in the [README](../../README.md): live observations, the exchange census, the lifecycle runs and the test counts. All results below are offline evidence from the named sources, except the dated live receipts. Judged-build receipts are recorded in [live-receipts.md](live-receipts.md), and [claims-ledger.md](claims-ledger.md) maps each claim to its source line.

## Seen live on staging

On 19 Dec 2026 (staging candidate 3) the live Jira validator refused the stale approval, released after renewed approval, and Teamwork Graph returned 1 onset candidate that direct links did not. These staging receipts are recorded in `docs/release/judge-guide.md` under "Staging evidence (19 and 20 Dec 2026)". On 21 Dec 2026 (candidates 16 and 17, `S1` to `S5` in `docs/release/live-receipts.md`), approval, swap import, stale-approval revert, repair, renewal and Done stuck after reload were observed. A staging receipt is not proof on the judged build. Production app version 4.3.0 ran the same sequence live on 21 Dec 2026 (`S7-stale-story`), with one Jira account and the sample's fictional technician. On 22 Dec 2026 the judged build, app version 4.6.0, refused the stale approval in Jira and through Atlassian MCP, stopped the person who repaired the hold from approving it, and released the lot after a second Jira account approved (`L12` to `L18` in `docs/release/live-receipts.md`). Both accounts belong to the developer, so this proves the two-account rule, not a review by an independent person.

## Fictional mass-v3 sample

| Scenario | Still conform | Now fail | Indeterminate | Require review | Shipped customers requiring review |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 49 | 8 | 8 | 16 | B, C |
| Corrected export | 49 | 8 | 8 | 16 | C |

The corrected export leaves the verdict totals unchanged: 49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review. Fictional Customer B leaves review and Fictional Customer C stays in review. GP-26Q2 goes from 1 to 0, and GP-26Q4 goes from 7 to 8.

## Exchange census

Of the 23 BAL-01 readings from the June adjustment, there are 151 eligible cross-lot exchanges among different lots (3 x 13 + 3 x 7 + 13 x 7). Every exchange preserves the verdict totals. The census ([swap-census.md](../validation/reference/swap-census.md), generated from the independent calculator) classifies them as follows:

| Consequence | Exchanges |
| --- | ---: |
| Same individual verdicts | 97 |
| Same flagged IDs, different verdicts | 2 |
| Different flagged IDs, same customers | 36 |
| Different shipped customers | 16 |
| Total | 151 |

97 exchanges keep the same individual verdicts. 2 keep the same flagged IDs with different verdicts. 36 change which flagged IDs require review while shipped customers stay the same. Sixteen change which shipped customers need review. In total, 52 exchanges (36 + 16) change which measurements require review, and all 151 keep the totals of 49 / 8 / 8.

## 302 lifecycle runs

`forge/test/lifecycle/swap-lifecycle.test.ts` (`npm run test:lifecycle` in `forge/`) drives the compiled resolvers, the workflow validator, in-memory SQL and the simulated Jira transport through both action orders for every eligible exchange: 302 runs. In the recorded run, 302 of 302 runs completed. The guarded transition was refused in 302 of 302 runs while the original approval was stale and in 302 of 302 after the hold was repaired without approval. Release succeeded in 302 of 302 runs after a second person renewed approval. Withdrawal of Customer B's notice was accepted in 16 of 151 runs and refused in 135 of 151 runs in each action order, or 32 accepted and 270 refused across the 302 runs. On non-preset exchanges the repaired hold becomes a human hold and the same person's approval is refused (150 exchanges); the one designated solo exchange keeps the fictional fixture holder. Each run saves the correction before attempting the guarded transition, so these are scenario results for that order and not proof for a correction saved while a transition is in flight. This is an offline simulation over one fictional cohort; it is not a live Jira result. See [swap-lifecycle.md](../validation/swap-lifecycle.md).

## Recovery fuzz

`forge/test/recovery-fuzz.test.ts` exercises interrupted writes and recovery. The recorded run executed 305 sequences: 300 randomized recovery sequences plus 5 directed claim-insert variants (38 from empty setup, 262 from a prepared lab, 5 directed), across 4 workers, with 2,248 operations and 505 injected faults.

## Test counts and dates

| Check | Result | Date and source |
| --- | --- | --- |
| `forge`: `npm test` | 3,005 tests in 29 suites; 3,005 pass, 0 fail, 0 skipped | Measured on 22 December 2026 with `cd forge && npm run build && npm test`; `docs/release/claims-ledger.md` |
| `forge`: `npm run test:lifecycle` | 302 of 302 lifecycle runs; pass 1, fail 0 | Measured on 22 December 2026 with `cd forge && npm run test:lifecycle`; `docs/release/claims-ledger.md` |
| `node --test scripts/judge-rehearsal/rehearsal.test.mjs` | 56 tests; 56 pass, 0 fail | Measured on 22 December 2026 with `node --test scripts/judge-rehearsal/rehearsal.test.mjs`; `docs/release/claims-ledger.md` |
| `bench-bridge`: `npm test` | 20 tests in 4 suites; 20 pass, 0 fail | Measured on 22 December 2026 with `cd bench-bridge && npm test`; `docs/release/claims-ledger.md` |
| `node scripts/check-notice.mjs` | exit 0; 143 Forge + 9 bench-bridge runtime entries + 3 browser helper packages; 84 retained texts | Measured on 22 December 2026 with `node scripts/check-notice.mjs`; `docs/release/claims-ledger.md` |
| `node scripts/check-claims.mjs` | 0 violations | Checks every number, label and quote in the release documents against the source |
| `node scripts/check-submission.mjs` | 0 errors | Checks the submission documents in draft mode |
| `node scripts/repin-ledger.mjs --check` | exit 0 | Checks that every claims ledger citation still points at the quoted source |

Parameterized suites expand the static test declarations to the runtime counts above.

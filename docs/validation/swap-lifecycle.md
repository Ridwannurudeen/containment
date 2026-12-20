# BAL-01 swap lifecycle matrix

A deterministic offline test persists the full swap lifecycle for every eligible cross-lot BAL-01 exchange in the fictional mass-v3 sample. It drives the compiled application resolvers, the workflow release validator, in-memory SQL and the simulated Jira transport from [setup-world.ts](../../forge/test/setup-world.ts), following the harness patterns in [setup-chain.test.ts](../../forge/test/setup-chain.test.ts) and [swap-census.test.ts](../../forge/test/swap-census.test.ts).

The test is committed in [swap-lifecycle.test.ts](../../forge/test/lifecycle/swap-lifecycle.test.ts) with its per-run worker in [swap-lifecycle-run.ts](../../forge/test/lifecycle/swap-lifecycle-run.ts). It enumerates the eligible pairs from the independent reference calculator, `docs/validation/reference/generate.mjs --census`, checks each run's totals, sorted flagged measurement ID list and shipped-customer list against the reference expectations, and prints the two outcome tables below.

## Run it

```sh
cd forge
npm run test:lifecycle
```

The script compiles the backend and tests, then runs only the lifecycle test. The test lives in `forge/test/lifecycle/` so the default `npm test` glob does not include it; it uses worker threads and runs outside the default gate. The default gate still typechecks it through `tsc`.

## Method

Each eligible pair gets two fresh simulated investigations, one for each action order, for 302 runs in total. Every run:

1. Creates the fictional mass-v3 sample in a new in-memory world and installs the guarded Done transition.
2. Drafts Customer B's notice on GP-26Q2 and records the original second-person approval on GP-26Q4.
3. Resaves the two readings with their current values and checks that this same-value resave leaves the revision, hash, hold generation and original approval in place.
4. Exchanges the two recorded BAL-01 values while keeping their IDs, timestamps and lots, then checks the totals, checks that the sorted flagged measurement ID list equals the reference census `report.flagged` list and changes exactly when the reference `reviewChanged` flag is set, and checks the shipped-customer list against the reference `removedCustomers`, `addedCustomers` and `customersChanged`.
5. Attempts the guarded transition on GP-26Q4 and records the refusal response and the unchanged simulated Jira status.
6. Repairs the hold. On non-preset exchanges the hold becomes a human hold and the same person's approval attempt is refused; on the designated solo exchange the fictional fixture holder stays in place.
7. Attempts release again before renewal and checks that the hold alone does not permit release.
8. Renews the approval with the permitted reviewer, then attempts release again.
9. In the withdraw-first order, attempts withdrawal before renewal and then attempts release again. In the renew-first order, attempts withdrawal after the successful release. A withdrawal must be accepted exactly when the reference says Customer B leaves the review list, and refused with `This draft's shipment still needs review on the current evidence.` otherwise.
10. Checks that the saved evidence hash and revision are unchanged at the end.

## Outcome table printed by the test

```text
| Experiment | Observed outcome |
|---|---:|
| Eligible cross-lot BAL-01 exchanges | 151 |
| Exchanges preserving 49 conforming, 8 failing, 8 indeterminate | 151 |
| Exchanges changing which measurement IDs require review | 52 |
| Exchanges changing the shipped-customer list | 16 |
| Changed evidence making the original approval stale | 151 |
| Same-value resaves retaining the original approval | 151 |
| B withdrawals accepted | 16 |
| B withdrawals refused because B still requires review | 135 |
| Human holders refused self-approval on non-preset exchanges | 150 |
| Designated solo exchange retaining the fictional holder | 1 |
```

```text
| Sequence | Result |
|---|---:|
| Runs completed | 302 of 302 |
| Correct evidence, then attempt release | Blocked in 302 of 302 runs |
| Attempt B withdrawal before renewal, then attempt release | Blocked in 151 of 151 runs |
| Repair the hold without approval | Blocked in 302 of 302 runs |
| Renew approval with the permitted reviewer | Release succeeded in 302 of 302 runs |
| Withdraw before renewal | 16 accepted, 135 refused in 151 runs |
| Renew and release before attempting B withdrawal | 16 accepted, 135 refused in 151 runs |
| Withdrawal followed by release attempt changed the lot status | 0 of 151 runs |
```

## Scope and limits

This is an offline simulation over one fictional cohort. It shows how the application's resolvers, validator and simulated Jira transport behave on that cohort; it does not establish behavior of a live Jira site, real permissions, network responses, human review decisions or any industry error rate. The test changes no product code, manifest or scope.

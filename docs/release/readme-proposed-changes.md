# Proposed README for Containment

This file is the proposed replacement `README.md` for the owner to apply. `README.md` and `scripts/verify-site.md` are owner-maintained and were not edited. Paste the Markdown block below as the complete `README.md`. Every product claim comes from `docs/release/claims-ledger.md`; items that still need a receipt on the judged build are marked "pending live proof". Internal `asfound-*` identifiers stay unchanged, and bracketed fields are owner placeholders.

````markdown
# Containment

Containment is a native Forge app for Jira for calibration and quality leads. When a reference standard or instrument fails calibration, Containment re-judges every measurement the failure touched down the traceability chain. It shows which results still conform, now fail or are indeterminate, and which lots and customers need review. It calculates with the saved onset policy, recorded decision rules and uncertainty. Qualified people decide disposition.

## The problem: a corrected calibration after a lot was approved

A laboratory can approve a held lot and later find that two recorded readings were exchanged. Correcting them changes the evidence identity even when the verdict totals do not move.

In the fictional mass-v3 sample (71 measurements, 65 in scope, saved Step policy), the baseline is 49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review for Fictional Customers B and C. The corrected export swaps two recorded values (`GP-BAL01-03` and `GP-BAL01-20`). The totals stay 49 / 8 / 8 and 16 results still require review, but:

- Fictional Customer B leaves the review list, and Fictional Customer C stays in review.
- Lot GP-26Q2 goes from 1 to 0 results requiring review, and held lot GP-26Q4 goes from 7 to 8.
- The second-person approval recorded for GP-26Q4 covered the earlier evidence, so it no longer covers the correction.
- The unsent Customer B notice draft is obsolete; it can be withdrawn, and Jira keeps the draft text, human edits and history.

Because approval no longer covers the evidence on screen, the Jira workflow validator blocks the release on a guarded transition. After a second person repairs the hold and approves the corrected evidence, the same transition succeeds. These figures come from `docs/numbers.md` and are recomputed by `forge/test/numbers.test.ts`.

## How it works

Containment runs natively on Forge and Jira. The manifest (`forge/manifest.yml`) declares the Look-back and lot panels, the Lab project page, the admin Configure page, Forge SQL, native Rovo and MCP modules, triggers and the release validator.

- **Look-back and Lab.** On a failed Calibration, the **Look-back** panel shows the look-back counts, affected lots and customers, and actions for customer notice drafts. The project page **Lab** shows the underlying records and lets an authorized user review or correct them, including CSV import of a two-row corrected export. On a lot, expand the **Containment** panel marked **Lot** for **Hold**, **Repair hold**, **Approve release** and **Clear stale hold** per source as applicable. Only the failed Calibration has a Look-back panel.
- **Forge SQL.** Forge SQL stores settings, records, measurements, evidence, holds, approvals and correction records. Approval is tied to the evidence hash and revision, so a correction that changes evidence makes an earlier approval stale.
- **Jira workflow validator.** The **Containment release gate** (`asfound-release-gate`) is installed on transitions into each configured release status. When a flagged lot lacks a current second-person approval, the validator blocks the release and the lot keeps its status. Offline tests in `forge/test/validator.test.ts` and `forge/test/containment.test.ts` cover this path; the actual transition refusal and release on the judged Jira build are pending live proof.
- **Two people decide.** An authorized person holds a lot or repairs a hold, and a different authorized person approves release of the current evidence. In the fictional sample the hold is attributed to the fictional sample technician, so one reviewer can rehearse the whole sequence. One person cannot approve their own hold.
- **Customer notice drafts.** Containment prepares customer notice drafts in Jira for people to review and send. A draft names the lot, not the customer; customer names stay in protected Forge SQL. Withdrawing an obsolete draft keeps the Jira draft and its edits. An authorized person decides on customer contact; the app prepares drafts only.
- **Optional native Rovo and Atlassian MCP.** The native Rovo agent **Containment look-back** and the Atlassian MCP server expose four read-only `GET` tools: `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict`. They read evidence the asking person can access in Jira and save and post nothing. Live Rovo answers and MCP enablement on the judged build are pending live proof.
- **Optional Teamwork Graph.** With a ready sample in Jira records mode, the app can ask Teamwork Graph for dated onset candidates the user can access and re-reads every candidate under that person's Jira access. Direct Jira links remain the fallback. A live Graph candidate and consent are pending live proof.

## Judge quickstart

The quickstart for judges and reviewers is [docs/release/judge-guide-final.md](docs/release/judge-guide-final.md). It walks through the fictional mass-v3 sample in an isolated Jira software space, from installation and guided setup to the stale-approval refusal, draft withdrawal, hold repair, renewed approval and release. Installation, the Get started route and the judged-build walkthrough are pending live proof; the walkthrough duration in the guide is an estimate. The broader site guide is [scripts/verify-site.md](scripts/verify-site.md).

## Evidence

All results below are offline evidence from the named sources. Live receipts on the judged build are tracked in `docs/release/checklist.md`.

### Fictional mass-v3 sample

| Scenario | Still conform | Now fail | Indeterminate | Require review | Shipped customers requiring review |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 49 | 8 | 8 | 16 | B, C |
| Corrected export | 49 | 8 | 8 | 16 | C |

The corrected export leaves the verdict totals unchanged: 49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review. Customer B leaves review and Customer C stays in review. GP-26Q2 goes from 1 to 0, and GP-26Q4 goes from 7 to 8.

### Exchange census

Of the 23 BAL-01 readings from the June adjustment, there are 151 eligible cross-lot exchanges among different lots (3 x 13 + 3 x 7 + 13 x 7). Every exchange preserves the verdict totals. The census ([docs/validation/reference/swap-census.md](docs/validation/reference/swap-census.md), generated from the independent calculator) classifies them as follows:

| Consequence | Exchanges |
| --- | ---: |
| Same individual verdicts | 97 |
| Same flagged IDs, different verdicts | 2 |
| Different flagged IDs, same customers | 36 |
| Different shipped customers | 16 |
| Total | 151 |

97 exchanges keep the same individual verdicts. 2 keep the same flagged IDs with different verdicts. 36 change which flagged IDs require review while shipped customers stay the same. 16 change which shipped customers require review. In total, 52 exchanges (36 + 16) change which measurements require review, and all 151 keep the totals of 49 / 8 / 8.

### 302 lifecycle runs

`forge/test/lifecycle/swap-lifecycle.test.ts` (`npm run test:lifecycle` in `forge/`) drives the compiled resolvers, the workflow validator, in-memory SQL and the simulated Jira transport through both action orders for every eligible exchange: 302 runs. In the recorded run (20 December 2026 at commit `0cb23f1`), 302 of 302 runs completed. The guarded transition was refused in 302 of 302 runs while the original approval was stale and in 302 of 302 after the hold was repaired without approval. Release succeeded in 302 of 302 runs after a second person renewed approval. Customer B's notice withdrawal was accepted in 16 of 151 runs and refused in 135 of 151 runs. This is an offline simulation over one fictional cohort; it is not a live Jira result. See [docs/validation/swap-lifecycle.md](docs/validation/swap-lifecycle.md).

### Recovery fuzz

`forge/test/recovery-fuzz.test.ts` exercises interrupted writes and recovery. The recorded run on 20 December 2026 at commit `0cb23f1` executed 305 sequences: 300 randomized recovery sequences plus 5 directed claim-insert variants (38 from empty setup, 262 from a prepared lab, 5 directed), across 4 workers, with 2,244 operations and 510 injected faults.

### Test counts and dates

| Check | Result | Date and source |
| --- | --- | --- |
| `forge`: `npm test` | 2,354 tests in 26 suites; 2,354 pass, 0 fail, 0 skipped; 79.4 s | 20 December 2026 at commit `0cb23f1`; `docs/release/claims-ledger.md` |
| `forge`: `npm run test:lifecycle` | 302 of 302 lifecycle runs; pass 1, fail 0 | 20 December 2026 at commit `0cb23f1`; `docs/release/claims-ledger.md` |
| `node --test scripts/judge-rehearsal/rehearsal.test.mjs` | 36 tests; 36 pass, 0 fail | 20 December 2026 at commit `0cb23f1`; `docs/release/claims-ledger.md` |
| `bench-bridge`: `npm test` | 20 tests; 20 pass, 0 fail | 20 December 2026 life-matrix gate log; not rerun by the docs evidence lane; `docs/release/claims-ledger.md` |
| `node scripts/check-notice.mjs` | exit 0; 143 Forge + 9 bench-bridge runtime entries + 3 browser helper packages; 84 retained texts | 20 December 2026 at commit `0cb23f1`; `docs/release/claims-ledger.md` |

The static `test()` and `it()` call count under `forge/test` and `forge/ui/test` is 1,756 across 79 files; parameterized suites expand to the runtime count above. The release checklist records an earlier receipt of 1,441 passing Forge tests dated 17 December 2026 at lane head `039d27b`; that is a historical count, not the current one.

## Permissions and scopes

From `forge/manifest.yml`.

### Manifest scopes

| Scope | Use |
| --- | --- |
| `read:app-data:jira`, `write:app-data:jira` | Forge SQL coordination and app properties |
| `read:jira-work` | Read Jira work items and related work data |
| `read:jira-user` | Read Jira user context |
| `write:jira-work` | Write app-owned work items, properties, labels, comments, links and transitions, and create notice drafts |
| `read:workflow:jira` | Read Jira workflow configuration |
| `read:project:jira` | Read Jira project context |
| `write:workflow:jira` | Install the release gate validator in Jira workflows |
| `read:graph:issue:jira` | Read Teamwork Graph issue links for optional onset candidates; declared while Graph ships |
| `report:personal-data` | Report Atlassian accounts for the hourly privacy worker |

The manifest also sets the content style `unsafe-inline`.

### Modules declared

- `rovo:agent` (key `asfound-agent`, name **Containment look-back**)
- `rovo:skill` (key `asfound-lookback-review`)
- `rovo:mcp` (key `asfound-tools`, name **Containment**) exposing the four tools
- four `action` modules, all with `actionVerb: GET`: `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict`
- `jira:workflowValidator` (key `asfound-release-gate`, name **Containment release gate**)
- `jira:issuePanel` (key `asfound-lookback`, title **Look-back**)
- `jira:issueContext` (keys `asfound-instrument-context` labeled **Instrument** and `asfound-lot-context` labeled **Lot**, both named **Containment**)
- `jira:projectPage` (key `asfound-lab`, title **Lab**)
- `jira:adminPage` (key `asfound-lab-settings`, title **Containment**, used as Configure and Get started)
- SQL module `lab-notebook` (MySQL engine)
- triggers: `asfound-calibration-updated` (issue updated), `asfound-calibration-reconcile` (every five minutes) and `asfound-privacy-report` (hourly)

### Jira permissions for people

| Role | Jira permissions |
| --- | --- |
| Installation | An organization administrator installs and consents while `read:graph:issue:jira` is declared |
| Configure, workflow setup and guided setup | **Administer Jira**, Browse in the selected space, access to all mapped sample items, Transition on **GP-26Q4** |
| App role | Browse, Create, Edit, Link, Add comments, Transition in the space |
| Judge or reviewer | Browse, access to mapped items and drafts, Create in the space, Edit in the space and on both lots and the new draft, Add comments on both lots and the draft, Link on GP-26Q2 and its draft, Transition on **GP-26Q4** |
| Hold and approve | Edit and Add comments on the lot, Transition on **GP-26Q4**; two distinct people for a real hold, while the fictional technician marker lets one person rehearse the sample |
| CSV import | Edit in the space and on **GP-26Q2** and **GP-26Q4** |
| Draft notice | Create in the space plus Browse, Edit, Add comments and Link on the selected lot and the new draft |

Live installation, consent and grants on the judged build are pending live proof.

## Privacy, terms and support

- Privacy policy: [OWNER: public HTTPS policy URL]
- End-user terms: [OWNER: public HTTPS terms URL]
- Support: [OWNER: support URL or email]

Draft policy and terms text is kept in `docs/privacy-policy-draft.md` and `docs/terms-draft.md`; those drafts are not publication-ready and carry owner fields.

## Repository layout

| Path | Contents |
| --- | --- |
| `forge/` | Native Forge app: `forge/manifest.yml`, backend source in `forge/src/`, Custom UI in `forge/ui/`, static admin page in `forge/static/`, Rovo prompt in `forge/agent/`, skill in `forge/skills/asfound-lookback-review/`, and tests in `forge/test/` and `forge/ui/test/`. |
| `shared/` | Deterministic engine (`shared/engine.ts`), sample labs and fixtures. |
| `bench-bridge/` | Optional local serial reader and signing tool. |
| `scripts/` | Offline checks (`check-notice.mjs`, `check-submission.mjs`), judge rehearsal (`judge-rehearsal/`), impact verifier (`impact-verifier/`) and submission facts. |
| `docs/` | Sample numbers (`docs/numbers.md`), validation evidence (`docs/validation/`), and release and judge documents (`docs/release/`). |
| `remote/` | Archived historical source, excluded from the judged release and its gates. |
| `NOTICE` | Third-party licence and notice texts. |

## Verify a checkout

Use Node 24 and the locked dependencies; `forge/` also expects the globally installed Forge CLI.

```bash
cd forge
npm run build
npm run check:manifest
npm run check:ui-budget
npm test
npm run test:lifecycle
cd ../bench-bridge
npm test
cd ..
node scripts/check-notice.mjs
node --test scripts/judge-rehearsal/rehearsal.test.mjs
node scripts/check-submission.mjs
```

`npm run test:lifecycle` runs the 302-run matrix and sits outside the default `forge` test glob. The archived `remote/` package is excluded from the native release gates. `docs/release/checklist.md` records the open live checks, and `docs/release/claims-ledger.md` maps release copy to its evidence. Until `README.md` and `scripts/verify-site.md` are replaced, `node scripts/check-submission.mjs` reports errors in those two files only.

## Pending live proof

The following are open until recorded on the judged build and are not claimed as live results here:

- Installation from the distribution link, fresh and populated upgrade, and the Get started link route.
- Actual Jira transition refusal while approval is stale, the lot status remaining unchanged, and release succeeding after renewed approval.
- Cold first-open timing and the phone layout.
- Native Rovo agent live answers; Atlassian MCP enablement, authorized invocation and restricted-user refusal; and the `app.rovo` schema check with a CLI that accepts the field.
- A live Teamwork Graph onset candidate and consent while `read:graph:issue:jira` ships.
- The independent metrologist ruling on the guard band and uncertainty convention, and practitioner sessions (none has been run).
- The walkthrough duration in `docs/release/judge-guide-final.md` (an estimate).

## License

`forge/package.json` and `bench-bridge/package.json` declare `UNLICENSED`. Third-party dependency notices for distributed artifacts are retained in [NOTICE](NOTICE) and verified offline with `node scripts/check-notice.mjs`.
````

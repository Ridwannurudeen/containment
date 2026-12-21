# Proposed README for Containment

This file is the proposed replacement `README.md` for the owner to apply. `README.md` and `scripts/verify-site.md` are owner-maintained and were not edited. Paste the Markdown block below as the complete `README.md`. Every product claim comes from `docs/release/claims-ledger.md`; items that still need a receipt on the judged build are marked "pending live proof". Internal `asfound-*` identifiers stay unchanged, and bracketed fields are owner placeholders.

Owner note (not part of the README): the release-protection statements below are qualified, and the final SQL owner check is installed from the merged `w3-lease-race` work. Offline tests cover the scripted orders (the correction saved before the guarded transition, and one pre-approval refusal) and, in the simulator, the fence and the guard when a Lab edit saves a correction after the final SQL read or after the validator reply. A correction saved after the final SQL read, including while its reply is in flight, or after the validator replies can still let the lot enter Done; the guard then attempts to return it to its previous non-release status or flags it as described under "How it works". Judged Jira behavior remains pending live proof. Until `README.md` and `scripts/verify-site.md` are replaced, `node scripts/check-submission.mjs` reports errors in those two files only.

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

In the offline rehearsal, saving the correction before starting the guarded transition caused the validator to block the release. The simulated transition succeeded after renewed approval. Repairing the hold and renewing approval follow the rules under "Two people decide": a real human hold needs two distinct authorized people. These figures come from `docs/numbers.md` and are recomputed by `forge/test/numbers.test.ts`. The offline rehearsal covers the correction-first order only: a correction saved while a transition is in progress can still let the lot enter Done, as described under "How it works".

## How it works

Containment runs natively on Forge and Jira. The manifest (`forge/manifest.yml`) declares the Look-back and lot panels, the Lab project page, the admin Configure page, Forge SQL, native Rovo and MCP modules, triggers and the release validator.

- **Look-back and Lab.** Open **Look-back** on the failed Calibration for the report: the look-back counts, affected lots and customers, and actions for customer notice drafts. The project page **Lab** shows the underlying records and lets an authorized user review or correct them, including CSV import of a two-row corrected export. On a lot, expand the **Containment** panel marked **Lot** for **Hold**, **Repair hold**, **Approve release** and **Clear stale hold** per source as applicable.
- **Forge SQL.** Forge SQL stores settings, records, measurements, evidence, holds, approvals and correction records. Approval is tied to the evidence hash and revision, so a correction that changes evidence makes an earlier approval stale.
- **Jira workflow validator.** The **Containment release gate** (`asfound-release-gate`) is installed during workflow setup on transitions into each configured release status. Protection depends on that workflow setup and attachment to the transition. On a configured release transition that runs the validator, Containment checks current second-person approval under the Lab lease, expires that lease in SQL while keeping its owner, and confirms that the same owner is still recorded as the final SQL check before the transition proceeds. If a later Lab operation acquires that lease before that final SQL check, the check fails and Containment refuses the transition. A correction can still be saved after the final SQL read, including while its reply is in flight, or after the validator replies; in that window a concurrent correction can still let the lot enter Done. When Jira delivers the issue update event and the committed release status is visible, the guard attempts to return the lot to its previous non-release status (the offline simulator shows Held), settles the pending row and refuses a repeat release on the stale approval. If it cannot verify approval or move the lot back, it can flag the lot with `asfound-release-unapproved` and leave a Jira comment. That recovery needs a recognized event and a visible committed release status; the five-minute reconciler retries queued work only, and a lost event can leave no row to reconcile. Offline tests in `forge/test/validator.test.ts`, `forge/test/containment.test.ts` and `forge/test/judge-integration.test.ts` cover the scripted refusal paths, the final SQL owner check and the simulator guard recovery; the actual transition refusal and release, the guard recovery and the reconciler on the judged Jira build are pending live proof.
- **Two people decide.** An authorized person holds a lot or repairs a hold, and a different authorized person approves release of the current evidence. A real human hold needs two distinct authorized people; one person cannot approve their own hold. In the fictional sample the hold is attributed to the fictional sample technician, so on the designated solo exchange (1 of the 151 exchange pairs, 2 of the 302 lifecycle runs) one reviewer can rehearse the whole sequence. On the other 150 exchange pairs the repaired hold becomes a human hold and the same person's approval is refused.
- **Customer notice drafts.** Containment prepares customer notice drafts in Jira for people to review and send. Newly generated Jira notice text names the lot and shows a fixed placeholder where the customer name is held in protected Forge SQL; drafts created by earlier versions may name the customer and the app does not rewrite them. Withdrawing an obsolete draft keeps the Jira draft and its edits. An authorized person decides on customer contact; the app prepares drafts only.
- **Optional native Rovo and Atlassian MCP.** The native Rovo agent **Containment look-back** and the Atlassian MCP server expose four read-only `GET` tools: `check_fit_for_use`, `run_lookback`, `list_suspect_results` and `explain_verdict`. They read evidence the asking person can access in Jira and save and post nothing. Live Rovo answers and MCP enablement on the judged build are pending live proof.
- **Optional Teamwork Graph.** With a ready sample in Jira records mode, the app can ask Teamwork Graph for dated onset candidates the user can access and re-reads every candidate under that person's Jira access. Direct Jira links remain the fallback. A live Graph candidate and consent are pending live proof.

## Judge quickstart

The quickstart for judges and reviewers is [docs/release/judge-guide-final.md](docs/release/judge-guide-final.md). It walks through the fictional mass-v3 sample in an isolated Jira software space, from installation and guided setup to the scripted stale-approval refusal, draft withdrawal, hold repair, renewed approval and release. Create a fresh blank team-managed software project first. On a fresh install leave the Advanced settings defaults (under **Advanced settings**): **Saved policy** **Step change**, **Summary comment** **Post as the app**, **QA approver group (optional)** and **Additional release statuses (optional)** blank. Install as an organization administrator while `read:graph:issue:jira` is declared. The person running setup needs **Administer Jira**, Browse in the selected space, access to all mapped sample items and Transition on GP-26Q4 for the chosen release transition. If the release gate is missing from a transition, a Jira administrator adds **Containment release gate** with **Manual workflow setup**. Publish the workflow, then rerun **Run guided setup** to record the release status IDs and verify the held sample lot. Then run **Self-test**. If the IDs are already recorded, run **Verify on held sample lot** instead. Installation, the Get started route and the judged-build walkthrough are pending live proof; the walkthrough duration in the guide is an estimate.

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

97 exchanges keep the same individual verdicts. 2 keep the same flagged IDs with different verdicts. 36 change which flagged IDs require review while shipped customers stay the same. Sixteen change which shipped customers need review. In total, 52 exchanges (36 + 16) change which measurements require review, and all 151 keep the totals of 49 / 8 / 8.

### 302 lifecycle runs

`forge/test/lifecycle/swap-lifecycle.test.ts` (`npm run test:lifecycle` in `forge/`) drives the compiled resolvers, the workflow validator, in-memory SQL and the simulated Jira transport through both action orders for every eligible exchange: 302 runs. In the recorded run (20 December 2026 at commit `0cb23f1`), 302 of 302 runs completed. The guarded transition was refused in 302 of 302 runs while the original approval was stale and in 302 of 302 after the hold was repaired without approval. Release succeeded in 302 of 302 runs after a second person renewed approval. Withdrawal of Customer B's notice was accepted in 16 of 151 runs and refused in 135 of 151 runs in each action order, or 32 accepted and 270 refused across the 302 runs. On non-preset exchanges the repaired hold becomes a human hold and the same person's approval is refused (150 exchanges); the one designated solo exchange keeps the fictional fixture holder. Each run saves the correction before attempting the guarded transition, so these are scenario results for that order and not proof for a correction saved while a transition is in flight. This is an offline simulation over one fictional cohort; it is not a live Jira result. See `docs/validation/swap-lifecycle.md`.

### Recovery fuzz

`forge/test/recovery-fuzz.test.ts` exercises interrupted writes and recovery. The recorded run on 20 December 2026 at commit `0cb23f1` executed 305 sequences: 300 randomized recovery sequences plus 5 directed claim-insert variants (38 from empty setup, 262 from a prepared lab, 5 directed), across 4 workers, with 2,244 operations and 510 injected faults.

### Test counts and dates

| Check | Result | Date and source |
| --- | --- | --- |
| `forge`: `npm test` | 2,560 tests in 28 suites; 2,560 pass, 0 fail, 0 skipped | Measured on 21 December 2026 on this head with `cd forge && npm test` after `npm run build`; re-measure at final apply; `docs/release/claims-ledger.md` |
| `forge`: `npm run test:lifecycle` | 302 of 302 lifecycle runs; pass 1, fail 0 | Measured on 21 December 2026 on this head with `cd forge && npm run test:lifecycle`; re-measure at final apply; `docs/release/claims-ledger.md` |
| `node --test scripts/judge-rehearsal/rehearsal.test.mjs` | 55 tests; 55 pass, 0 fail | Measured on 21 December 2026 on this head with `node --test scripts/judge-rehearsal/rehearsal.test.mjs`; re-measure at final apply; `docs/release/claims-ledger.md` |
| `bench-bridge`: `npm test` | 20 tests in 4 suites; 20 pass, 0 fail | Measured on 21 December 2026 on this head with `cd bench-bridge && npm test`; re-measure at final apply; `docs/release/claims-ledger.md` |
| `node scripts/check-notice.mjs` | exit 0; 143 Forge + 9 bench-bridge runtime entries + 3 browser helper packages; 84 retained texts | Measured on 21 December 2026 on this head with `node scripts/check-notice.mjs`; re-measure at final apply; `docs/release/claims-ledger.md` |

Counted on 20 December 2026 at commit `0cb23f1`, the static `test()` and `it()` call count under `forge/test` and `forge/ui/test` is 1,748 across the 79 default files (1,244 backend plus 504 UI calls); the separate lifecycle file adds one call, 1,749 across 80 files. Parameterized suites expand to the runtime counts above. The release checklist records an earlier receipt of 1,441 passing Forge tests dated 17 December 2026 at lane head `039d27b`; that is a historical count, not the current one.

## Permissions and scopes

From `forge/manifest.yml`.

### Manifest scopes

| Scope | Use |
| --- | --- |
| `read:app-data:jira`, `write:app-data:jira` | Forge SQL coordination and app properties |
| `read:jira-work` | Read Jira work items and related work data |
| `read:jira-user` | Read Jira user context |
| `write:jira-work` | Write app-owned work items, properties, labels, comments, links and transitions, and create notice drafts |
| `write:project:jira` | Create the optional fresh team-managed software space from Configure (**Create a fresh software space**); runs as the Jira administrator running setup |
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
- `jira:issueContext` (keys `asfound-instrument-context` and `asfound-lot-context`, both titled and labeled **Containment**; **Instrument** and **Lot** are status lozenges)
- `jira:projectPage` (key `asfound-lab`, title **Lab**)
- `jira:adminPage` (key `asfound-lab-settings`, title **Containment**, Configure and Get started)
- SQL module `lab-notebook` (MySQL engine)
- triggers: `asfound-calibration-updated` (issue updated), `asfound-calibration-reconcile` (every five minutes) and `asfound-privacy-report` (hourly)

### Jira permissions for people

| Role or action | Jira permissions |
| --- | --- |
| Install and consent | An organization administrator installs and consents while `read:graph:issue:jira` is declared |
| Configure and guided setup | The person running setup needs **Administer Jira**, Browse in the selected space, access to all mapped sample items and Transition on GP-26Q4 for the chosen release transition. The app role needs Browse, Create, Edit, Link, Add comments and Transition in the space. |
| Browse and review | Browse in the space and access to all mapped work items and any drafts shown in the panel |
| Full walkthrough route | In addition to Browse and review: Create in the space, Edit in the space and on both lots and the new draft, Add comments on both lots and the draft, Link on GP-26Q2 and its draft, and Transition on **GP-26Q4** to move the lot |
| Hold and approve GP-26Q4 | Edit and Add comments on **GP-26Q4**. **Approve release** records the second-person approval in Containment; **Transition** in Jira moves the lot. A real human hold needs two distinct authorized people; in the fictional sample walkthrough the fictional technician holds GP-26Q4, so one judge approves under that marker. |
| Import the correction | Edit in the software space and on both mapped lot work items, **GP-26Q2** and **GP-26Q4** |
| Draft a notice | Create in the software space plus Browse, Edit, Add comments and Link on the selected lot and the new draft |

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

`npm run test:lifecycle` runs the 302-run matrix and sits outside the default `forge` test glob. The archived `remote/` package is excluded from the native release gates. `docs/release/checklist.md` records the open live checks, and `docs/release/claims-ledger.md` maps release copy to its evidence.

## Pending live proof

The following are open until recorded on the judged build and are not claimed as live results here:

- Installation from the distribution link, fresh and populated upgrade, workflow setup, validator attachment, and the Get started link route.
- Creating a fresh software space from Configure on the judged build.
- Actual Jira transition refusal while approval is stale for the scripted correction-first order, the lot status remaining unchanged, and release succeeding after renewed approval; and live confirmation of the guard returning a lot to its previous non-release status (Held in the simulator), settling the pending row and refusing a repeat release, or flagging it with `asfound-release-unapproved` and a comment when a correction lands during or after a guarded release transition, and of the five-minute reconciler retrying queued guard work.
- Cold first-open timing and the phone layout.
- Native Rovo agent live answers; Atlassian MCP enablement, authorized invocation and restricted-user refusal; and the `app.rovo` schema check with a CLI that accepts the field.
- A live Teamwork Graph onset candidate and consent while `read:graph:issue:jira` ships.
- The independent metrologist ruling on the guard band and uncertainty convention, and practitioner sessions (none has been run).
- The walkthrough duration in `docs/release/judge-guide-final.md` (an estimate).

## License

`forge/package.json` and `bench-bridge/package.json` declare `UNLICENSED`. Third-party dependency notices for distributed artifacts are retained in [NOTICE](NOTICE) and verified offline with `node scripts/check-notice.mjs`.
````

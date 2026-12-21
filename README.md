# Containment

When a reference standard or instrument fails calibration, Containment finds every affected result, product lot and shipped customer, lets an authorized person hold the lot, and its Jira release gate is designed to refuse release until a different authorized person approves the current evidence (on 22 Dec 2026, on production candidate 20, Jira refused Done on held lot GP-26Q4 during guided setup, seen live on the judged build, receipt `L1-guided-setup`). In the fictional mass-v3 sample, 65 in-scope results narrow to 16 needing review across 2 shipped customers.

## Why the exchanged readings matter

A laboratory can approve a held lot and later find that two recorded readings were exchanged. Correcting them changes the evidence identity even when the verdict totals do not move.

In the fictional mass-v3 sample (71 measurements, 65 in scope, saved Step policy), the baseline is 49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review for Fictional Customers B and C. The corrected export swaps two recorded values (`GP-BAL01-03` and `GP-BAL01-20`). The totals stay 49 / 8 / 8 and 16 results still require review, but:

- Fictional Customer B leaves the review list, and Fictional Customer C stays in review.
- Lot GP-26Q2 goes from 1 to 0 results requiring review, and held lot GP-26Q4 goes from 7 to 8.
- The second-person approval recorded for GP-26Q4 covered the earlier evidence, so it no longer covers the correction.
- The unsent Customer B notice draft is obsolete; it can be withdrawn, and Jira keeps the draft text, human edits and history.

Repairing the hold and renewing approval follow the rules under "Two people decide": a real human hold needs two distinct authorized people. These figures come from `docs/numbers.md` and are recomputed by `forge/test/numbers.test.ts`. The offline rehearsal covers the correction-first order only; the limits for a correction saved during a transition are under "Known limits".

## How it works

Containment runs natively on Forge and Jira. The manifest (`forge/manifest.yml`) declares the Look-back and lot panels, the Lab project page, the admin Configure page, Forge SQL, native Rovo and MCP modules, triggers and the release validator.

- **Look-back and Lab.** Open **Look-back** on the failed Calibration for the report: the look-back counts, affected lots and customers, and actions for customer notice drafts. The project page **Lab** shows the underlying records and lets an authorized user review or correct them, including CSV import of a two-row corrected export. On a lot, expand the **Containment** panel marked **Lot** for **Hold**, **Repair hold**, **Approve release** and **Clear stale hold** per source as applicable.
- **Forge SQL.** Forge SQL stores settings, records, measurements, evidence, holds, approvals and correction records. Approval is tied to the evidence hash and revision, so a correction that changes evidence makes an earlier approval stale.
- **Jira workflow validator.** The **Containment release gate** (`asfound-release-gate`) is installed during workflow setup on transitions into each configured release status. On every configured release transition, the validator is designed to refuse a release whose approval does not cover the current evidence. Each evidence refusal is a short sentence that opens with the specific reason and names the next action with the lot panel label, such as Repair hold or Approve release. If a correction lands while a transition is in flight, the guard is designed to return the lot to its previous status (Held in the simulator) and refuse a repeat release; if approval is unverified or the move back fails, it labels the lot `asfound-release-unapproved` and comments (see Known limits). Offline tests in `forge/test/validator.test.ts`, `forge/test/containment.test.ts`, `forge/test/judge-integration.test.ts` and `forge/test/release-sweep.test.ts` cover the scripted refusal paths, the final SQL owner check, the simulator guard recovery and the scheduled release sweep; the sweep only flags unconfirmed releases for human review and does not move a lot back. On the judged build, Jira refused Done on held GP-26Q4 during guided setup and the lot stayed To Do (seen live on the judged build, receipt `L1-guided-setup`); the stale-approval refusal and release after renewed approval, the guard recovery, the scheduled release sweep and the reconciler on the judged Jira build are pending live proof.
- **Two people decide.** An authorized person holds a lot or repairs a hold, and a different authorized person approves release of the current evidence. A real human hold needs two distinct authorized people; one person cannot approve their own hold. In the fictional sample the hold is attributed to the fictional sample technician, so on the designated solo exchange (1 of the 151 exchange pairs, 2 of the 302 lifecycle runs) one reviewer can rehearse the whole sequence. On the other 150 exchange pairs the repaired hold becomes a human hold and the same person's approval is refused.
- **Customer notice drafts.** Containment prepares customer notice drafts in Jira for people to review and send. Newly generated Jira notice text names the lot and shows a fixed placeholder where the customer name is held in protected Forge SQL; drafts created by earlier versions may name the customer and the app does not rewrite them. Withdrawing an obsolete draft keeps the Jira draft and its edits. An authorized person decides on customer contact; the app prepares drafts only.
- **Optional native Rovo and Atlassian MCP.** The native Rovo agent **Containment look-back** and the Atlassian MCP server expose five read-only `GET` tools: `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict` and `list_open_investigations`. They read evidence the asking person can access in Jira and save and post nothing. On the judged build, the Containment look-back Rovo agent answered from production data that GP-26Q4 is held and waiting for approval (seen live on the judged build, receipt `L5-rovo-answer`); MCP enablement and restricted-user refusal on the judged build are pending live proof.
- **Optional Teamwork Graph.** With a ready sample in Jira records mode, the app can ask Teamwork Graph for dated onset candidates the user can access and re-reads every candidate under that person's Jira access. Direct Jira links remain the fallback. Teamwork Graph returned one onset candidate that direct links did not, labelled `Teamwork Graph: two links away` (seen live on the judged build, receipt `L7-teamwork-graph`).

## Judge quickstart

1. You are an organization admin (or a site admin who can install apps and grant consent) on a test Jira site.
2. Create a blank team-managed software project.
3. Install from the installation link provided in the Devpost testing instructions, and leave every default as it is.

The judge guide ([docs/release/judge-guide-final.md](docs/release/judge-guide-final.md)) walks through the fictional mass-v3 sample in an isolated Jira software space in 10 steps, from installation and guided setup to the scripted stale-approval refusal, draft withdrawal, hold repair, renewed approval and release. The permission matrix, workflow constraints and full prerequisites are in the guide's Go deeper section and under [Permissions and scopes](#permissions-and-scopes) below. On the judged build, guided setup reached four of four steps Done after a sample reset, Self-test passed six of six, and the Look-back, Edit lab and a Rovo answer were observed (seen live on the judged build, receipts `L1-guided-setup`, `L2-self-test`, `L3-look-back`, `L4-edit-lab`, `L5-rovo-answer`). Installation from the distribution link, a populated upgrade, the Get started route and the full judged-build walkthrough are pending live proof; the walkthrough duration in the guide is an estimate.

## Evidence

All results below are offline evidence from the named sources, except the dated staging and judged-build receipt blocks. Judged-build receipts are recorded in [docs/release/live-receipts.md](docs/release/live-receipts.md).

### Seen live on staging

On 19 Dec 2026 (staging candidate 3) the live Jira validator refused the stale approval, released after renewed approval, and Teamwork Graph returned 1 onset candidate that direct links did not. These staging receipts are recorded in `docs/release/judge-guide.md` under "Staging evidence (19 and 20 Dec 2026)". On 21 Dec 2026 (candidates 16 and 17, `S1` to `S5` in `docs/release/live-receipts.md`), approval, swap import, stale-approval revert, repair, renewal and Done stuck after reload were observed. Re-verification on the judged build is pending. A staging receipt is not proof on the judged build.

### Live receipts on the judged build

The production candidate 20 build (main `c38db63`, app version 4.3.0) was observed in the browser on two Jira Cloud test sites on 22 Dec 2026. Each item is recorded in [docs/release/live-receipts.md](docs/release/live-receipts.md):

- Seen live on the judged build (receipt `L1-guided-setup`): after a sample reset, guided setup reached four of four steps Done in about two minutes, including the check that Jira refused Done on held GP-26Q4 while the lot stayed To Do.
- Seen live on the judged build (receipt `L2-self-test`): Self-test passed six of six.
- Seen live on the judged build (receipt `L3-look-back`): the Look-back on the failed calibration showed 16 results need review, with Fictional Customers B and C.
- Seen live on the judged build (receipt `L4-edit-lab`): Edit lab opened the production Lab page.
- Seen live on the judged build (receipt `L5-rovo-answer`): the Containment look-back Rovo agent answered from production data that GP-26Q4 is held and waiting for approval.
- Seen live on the judged build (receipt `L6-first-open`): the first open of the Look-back took about 14 seconds live.
- Seen live on the judged build (receipt `L7-teamwork-graph`): Teamwork Graph returned one onset candidate that direct links did not.

### Fictional mass-v3 sample

| Scenario | Still conform | Now fail | Indeterminate | Require review | Shipped customers requiring review |
| --- | ---: | ---: | ---: | ---: | --- |
| Baseline | 49 | 8 | 8 | 16 | B, C |
| Corrected export | 49 | 8 | 8 | 16 | C |

The corrected export leaves the verdict totals unchanged: 49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review. Fictional Customer B leaves review and Fictional Customer C stays in review. GP-26Q2 goes from 1 to 0, and GP-26Q4 goes from 7 to 8.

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

`forge/test/lifecycle/swap-lifecycle.test.ts` (`npm run test:lifecycle` in `forge/`) drives the compiled resolvers, the workflow validator, in-memory SQL and the simulated Jira transport through both action orders for every eligible exchange: 302 runs. In the recorded run, 302 of 302 runs completed. The guarded transition was refused in 302 of 302 runs while the original approval was stale and in 302 of 302 after the hold was repaired without approval. Release succeeded in 302 of 302 runs after a second person renewed approval. Withdrawal of Customer B's notice was accepted in 16 of 151 runs and refused in 135 of 151 runs in each action order, or 32 accepted and 270 refused across the 302 runs. On non-preset exchanges the repaired hold becomes a human hold and the same person's approval is refused (150 exchanges); the one designated solo exchange keeps the fictional fixture holder. Each run saves the correction before attempting the guarded transition, so these are scenario results for that order and not proof for a correction saved while a transition is in flight. This is an offline simulation over one fictional cohort; it is not a live Jira result. See [docs/validation/swap-lifecycle.md](docs/validation/swap-lifecycle.md).

### Recovery fuzz

`forge/test/recovery-fuzz.test.ts` exercises interrupted writes and recovery. The recorded run executed 305 sequences: 300 randomized recovery sequences plus 5 directed claim-insert variants (38 from empty setup, 262 from a prepared lab, 5 directed), across 4 workers, with 2,248 operations and 510 injected faults.

### Test counts and dates

| Check | Result | Date and source |
| --- | --- | --- |
| `forge`: `npm test` | 2,986 tests in 29 suites; 2,986 pass, 0 fail, 0 skipped | Measured on 21 December 2026 with `cd forge && npm run build && npm test`; `docs/release/claims-ledger.md` |
| `forge`: `npm run test:lifecycle` | 302 of 302 lifecycle runs; pass 1, fail 0 | Measured on 21 December 2026 with `cd forge && npm run test:lifecycle`; `docs/release/claims-ledger.md` |
| `node --test scripts/judge-rehearsal/rehearsal.test.mjs` | 56 tests; 56 pass, 0 fail | Measured on 21 December 2026 with `node --test scripts/judge-rehearsal/rehearsal.test.mjs`; `docs/release/claims-ledger.md` |
| `bench-bridge`: `npm test` | 20 tests in 4 suites; 20 pass, 0 fail | Measured on 21 December 2026 with `cd bench-bridge && npm test`; `docs/release/claims-ledger.md` |
| `node scripts/check-notice.mjs` | exit 0; 143 Forge + 9 bench-bridge runtime entries + 3 browser helper packages; 84 retained texts | Measured on 21 December 2026 with `node scripts/check-notice.mjs`; `docs/release/claims-ledger.md` |
| `node scripts/check-claims.mjs` | 0 violations | Checks every number, label and quote in the release documents against the source |
| `node scripts/check-submission.mjs` | 0 errors | Checks the submission documents in draft mode |
| `node scripts/repin-ledger.mjs --check` | exit 0 | Checks that every claims ledger citation still points at the quoted source |

Parameterized suites expand the static test declarations to the runtime counts above. `forge` runs 29 suites on the judging path.

## Permissions and scopes

From `forge/manifest.yml`.

### Manifest scopes

| Scope | Use |
| --- | --- |
| `read:app-data:jira`, `write:app-data:jira` | Forge SQL coordination and app properties |
| `read:jira-work` | Read Jira work items and related work data |
| `read:jira-user` | Read Jira user context |
| `write:jira-work` | Write app-owned work items, properties, labels, comments, links and transitions, and create notice drafts |
| `write:project:jira` | Create the optional fresh team-managed software space from Configure (**Create Jira space**); runs as the Jira administrator running setup |
| `read:workflow:jira` | Read Jira workflow configuration |
| `read:project:jira` | Read Jira project context |
| `write:workflow:jira` | Install the release gate validator in Jira workflows |
| `read:graph:issue:jira` | Read Teamwork Graph issue links for optional onset candidates; declared while Graph ships |
| `report:personal-data` | Report Atlassian accounts for the hourly privacy worker |

The manifest also sets the content style `unsafe-inline`, used for inline styles only (React style props in Custom UI); scripts stay under the default Forge CSP.

### Modules declared

- `rovo:agent` (key `asfound-agent`, name **Containment look-back**)
- `rovo:skill` (key `asfound-lookback-review`)
- `rovo:mcp` (key `asfound-tools`, name **Containment**) exposing the five tools
- five `action` modules, all with `actionVerb: GET`: `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict` and `list_open_investigations`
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

A fresh judge installation from the distribution link, with its consent and grants, is pending live proof.

## Privacy, terms and support

- Privacy policy: https://ridwannurudeen.github.io/containment-legal/privacy
- End-user terms: https://ridwannurudeen.github.io/containment-legal/terms
- Support: https://ridwannurudeen.github.io/containment-legal/

Draft policy and terms text is kept in `docs/privacy-policy-draft.md` and `docs/terms-draft.md`; those drafts are not publication-ready and carry owner fields.

## Repository layout

| Path | Contents |
| --- | --- |
| `forge/` | Native Forge app: `forge/manifest.yml`, backend source in `forge/src/`, Custom UI in `forge/ui/`, static admin page in `forge/static/`, Rovo prompt in `forge/agent/`, skill in `forge/skills/asfound-lookback-review/`, and tests in `forge/test/` and `forge/ui/test/`. |
| `shared/` | Deterministic engine (`shared/engine.ts`), sample labs and fixtures. |
| `bench-bridge/` | Optional local serial reader and signing tool. |
| `scripts/` | Offline checks (`check-notice.mjs`, `check-submission.mjs`, `check-claims.mjs`, `repin-ledger.mjs`), judge rehearsal (`judge-rehearsal/`), impact verifier (`impact-verifier/`) and submission facts. |
| `docs/` | Sample numbers (`docs/numbers.md`), validation evidence (`docs/validation/`, including `industries.md`, `nasa-case.md` and `impact-measure.md`), and release and judge documents (`docs/release/`). |
| `remote/` | Archived historical source, excluded from the judged release and its gates. |
| `NOTICE` | Third-party licence and notice texts. |

## Verify a checkout

Use Node 24, the Forge CLI 16.1.0 and the locked dependencies.

```bash
npm install -g @forge/cli@16.1.0
cd forge
npm ci
npm run build
npm run check:manifest
npm run check:ui-budget
npm test
npm run test:lifecycle
cd ../bench-bridge
npm ci
npm test
cd ..
node scripts/check-notice.mjs
node --test scripts/judge-rehearsal/rehearsal.test.mjs
node scripts/check-submission.mjs
```

`npm install -g @forge/cli@16.1.0` is a one-time global install; the build loads its bundler and linter libraries offline and never logs in. `npm test` rebuilds `dist` itself and must follow `npm run build`. `npm run test:lifecycle` runs the 302-run matrix and sits outside the default `forge` test glob. The archived `remote/` package is excluded from the native release gates. `docs/release/checklist.md` records the open live checks, and `docs/release/claims-ledger.md` maps release copy to its evidence.

## Pending live proof

The following are open until recorded on the judged build and are not claimed as live results here:

- Installation from the distribution link, fresh and populated upgrade, and the Get started link route. Creating a fresh software space from Configure on the judged build. Link install, Get started and space creation were observed on production candidate 19 (`S6-link-install`).
- Validator refusal of a stale approval and release after renewal on the judged build (on staging, Jira Done on the stale-approved lot reverted to To Do, refused, on candidates 16 and 17, 21 Dec 2026, and the validator refused on candidate 3, 19 Dec 2026, with the full sequence also observed on production candidate 20 late on 21 Dec 2026, `S7-stale-story`).
- Guard recovery, the scheduled release sweep and the five-minute reconciler.
- A two-account run of the second-person rule.
- The Teamwork Graph fallback on a site where consent is missing.
- A cold first-open re-measure on the final production build, and the phone layout.
- Other Rovo agent questions on the judged build, including the post-release escalation answer; Atlassian MCP enablement, authorized invocation and restricted-user refusal; and the `app.rovo` schema check with a CLI that accepts the field.
- The independent metrologist ruling on the guard band and uncertainty convention, and practitioner sessions (none has been run).
- The full judged-build walkthrough, including Draft notice and Withdraw draft, and its duration in `docs/release/judge-guide-final.md` (an estimate).

## Known limits

- Jira Cloud offers no two-phase commit between the validator's final SQL read and the status change, so a correction saved after that read, including while the validator reply is in flight or after it replies, can still let the lot enter Done. The scheduled sweep narrows the window after the fact without closing it.
- Guard recovery needs a recognized Jira issue-update event and a visible committed release status; a lost event leaves no guard row to reconcile, though the scheduled sweep still examines mapped or tracked lots in a release status. The issue-update guard acts on delivery and, when approval is not current or a correction raced the transition, moves the lot back to its previous status or labels it `asfound-release-unapproved` and comments when it is unable to verify approval or move the lot back. The five-minute scheduled reconcile also sweeps up to 5 mapped or tracked lots (lots with a Containment row in Forge SQL, plus mapped lot records with none) whose current Jira status is a configured release status. The sweep only detects: when it is unable to confirm that Containment checked a release, it raises one visible, reversible review flag for human review (label `asfound-release-review` plus one comment saying a person should review it) and does not revert or move the lot back. An entry before the first-run `asfound-verified-since` mark is not flagged automatically when Jira's changelog gives its entry time. An entry at or after that mark is confirmed only by a `verifiedRelease` record bound to that exact transition by the issue-update guard, or, for a validator record without that binding, within a stated 120 s skew and matching the current hold generation; a stale record does not cover a later entry. Confirmed and flagged entries are rechecked at most hourly; a changed entry time is examined again, and a real status change into a release status, or a recheck that finds the lot out of release, clears the lot's cached decision. A lost event that let a raced or bypassed release through is flagged for review within about N/5 five-minute runs, where N is the number of mapped or tracked lots (each run examines up to five) (offline tests; live behaviour pending on the judged build).
- Limits of the sweep. When Jira's changelog does not establish the entry time, the sweep raises the review flag instead of moving the lot. When the expanded changelog is truncated, the sweep omits the entry time and raises the review flag; Jira changelog ordering and truncation remain pending live proof. While the entry time stays unreadable, a lot is flagged once; a later release whose event is also lost can go unflagged. Any evidence save on the site within one save's duration plus the 120 s allowance of a release whose issue-update event was lost is treated as raced and flagged for review. If the issue-update event is lost and the lot's hold is renewed or cleared before the sweep first reaches it, a checked release can be flagged for review. Revision marks are stamped before save, correction, onset approval and onset reversal writes; sample creation marks the revision after its writes; settings saves, customer-conflict writes and lost-create recovery are not marked, and a failed secondary mark write is logged without failing the save. A bypass entry within 120 s of an older stored `verifiedRelease` on the same lot could therefore still be mistaken for that checked release.
- Results are offline evidence, dated staging receipts and the judged-build live receipts in [docs/release/live-receipts.md](docs/release/live-receipts.md); items without a judged-build receipt remain pending live proof.

## License

The source code is MIT licensed, see [LICENSE](LICENSE). Third-party dependency notices for distributed artifacts are retained in [NOTICE](NOTICE) and verified offline with `node scripts/check-notice.mjs`.

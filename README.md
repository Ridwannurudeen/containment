# Containment

When a lab's reference weight or instrument fails calibration, Containment finds the readings, product lots and shipped customers that depended on it. Jira then refuses to release a held lot until a second person approves the current evidence. If the evidence changes, the approval no longer counts.

Containment is a Forge app for labs and regulated manufacturers that manage product release in Jira. All sample data here is fictional.

## Why the totals are not enough

A lab's 100 g reference weight fails calibration. Every balance adjusted against it is now in doubt, and so are the lots weighed on those balances. Some have already shipped.

In the fictional mass-v3 sample, 65 of 71 measurements are in scope and 16 results need review. One unshipped lot, `GP-26Q4`, is on hold, and a second person approves it. (These figures assume the weight shifted right after its last good check. A saved, approved date for the fault changes them.) Then someone corrects two readings that were swapped (`GP-BAL01-03` and `GP-BAL01-20`).

| | Before | After |
| --- | --- | --- |
| Conform / fail / indeterminate | 49 / 8 / 8 | 49 / 8 / 8 |
| Results needing review | 16 | 16 |
| Shipped customers needing review | B and C | C only |
| Results needing review in `GP-26Q4` | 7 | 8 |
| Approval on `GP-26Q4` | Current | Out of date |

The totals have not moved: 49 still conform, 8 now fail and 8 indeterminate, with 16 results requiring review. But Fictional Customer B leaves review and Fictional Customer C stays in review. GP-26Q2 goes from 1 to 0, and GP-26Q4 goes from 7 to 8. The approval covered the earlier evidence, so it no longer counts, and Containment is designed to refuse the move to **Done** until the hold is repaired and approved again.

We then tried every swap between lots among the 23 readings taken on one balance after it was adjusted against the failed weight. There are 151, and all 151 keep the totals of 49 / 8 / 8, but 52 exchanges (36 + 16) change which measurements require review and 16 change which shipped customers need review. [See every swap](docs/validation/swap-experiment.md).

## What it does

- **Traces the impact.** **Look-back** on the failed calibration shows the affected readings, lots and customers.
- **Holds and approves.** An authorized person holds a lot, and a different one approves it. In the sample a fictional technician holds the lot, so one judge can finish alone.
- **Corrects readings safely.** A CSV import previews what will change before anything is saved.
- **Prepares customer notices.** Drafts stay in Jira for a person to review and send, and can be withdrawn if a correction clears the customer.
- **Keeps the record.** Print, download or attach an impact record.

A second sample covers sterilisation temperatures, and [example cases](docs/validation/industries.md) cover pressure and torque.

## Try it (judge quickstart)

You need to be an organization admin on a test Jira site with a blank team-managed software project. Use the installation link provided in the Devpost testing instructions.

1. Open Jira Settings (the gear) > Marketplace apps > Take me there. In the three-dot menu on the **Containment** row, choose **Configure**.
2. Choose a **Software space**, **Work-item type** and **Work-item link type**, then **Run guided setup**.
3. Choose **Open failed calibration**. On a new site the panel starts hidden: click the **View app actions** icon under the title and choose **Look-back**.
4. Open lot `GP-26Q4` and try **Done**: Jira refuses. In the lot's **Containment** panel choose **Approve release**, but do not move the lot yet.
5. Choose **Open source calibration**, then **Edit lab** > **CSV import** > **Load corrected export** > **Preview import** > **Import 2 measurements**. Import this exact file. If you save any other change, the repaired hold becomes yours and a second Jira account must approve it.
6. Go back to `GP-26Q4` and try **Done** again: Jira refuses the old approval. Choose **Repair hold**, then **Approve release**, then move it to **Done**.

**Preview the investigation** and **Preview the correction** on the Configure page show the same story before setup, without writing to Jira. The [judge guide](docs/release/judge-guide-final.md) has the full walkthrough and a troubleshooting table; the [detailed reference](docs/release/judge-guide.md) explains each step.

## How it works

Everything runs on Forge and Jira. There is no server of our own, and the manifest declares no external egress.

- **Forge SQL** stores the readings, holds and approvals. The evidence has a SHA-256 hash, and an approval counts only while that hash and the lab's revision still match.
- **The release gate** is a `jira:workflowValidator` that guided setup adds to the transitions into your release status. Each refusal gives the reason and the next step.
- **Custom UI** panels sit on the calibration, instrument and lot work items, with a **Lab** project page and a **Configure** admin page.
- **Rovo and MCP.** The Rovo agent **Containment look-back** and the Atlassian MCP module share five read-only `GET` tools: `check_fit_for_use`, `run_lookback`, `list_suspect_results`, `explain_verdict` and `list_open_investigations`. They save and post nothing. To connect your own agent, see [SKILL.md](SKILL.md).
- **Teamwork Graph** helps date when the standard went wrong. It looks for dated work up to two links away and re-reads each result with the person's own Jira access. Direct Jira links are the fallback.

Only `forge/` and `shared/` are deployed. The [data flows](docs/data-flows.md) page lists everything the app reads, stores and sends.

## Evidence

### Live receipts on the judged build

Production candidate 20 (main `c38db63`, app version 4.3.0), observed on two Jira Cloud test sites on 22 Dec 2026. Each item is a row in [live-receipts.md](docs/release/live-receipts.md):

- Guided setup finished all four steps in about two minutes after a sample reset, and Jira refused Done on held GP-26Q4 (seen live on the judged build, receipt `L1-guided-setup`).
- Self-test passed six of six (seen live on the judged build, receipt `L2-self-test`).
- Look-back showed 16 results need review, with Fictional Customers B and C (seen live on the judged build, receipt `L3-look-back`).
- Edit lab opened the production Lab page (seen live on the judged build, receipt `L4-edit-lab`).
- The Rovo agent answered from production data that GP-26Q4 is held and waiting for approval (seen live on the judged build, receipt `L5-rovo-answer`).
- The first open of the Look-back took about 14 seconds live (seen live on the judged build, receipt `L6-first-open`).
- Teamwork Graph returned one onset candidate that direct links did not (seen live on the judged build, receipt `L7-teamwork-graph`).

**The same build, on 21 December, ran the whole correction story live.** We approved the lot and imported the corrected readings. Jira refused the outdated approval, and after a repaired hold and a new approval it accepted **Done**. This used one Jira account and the sample's fictional technician (`S7-stale-story`).

### Tested offline

- 2,986 tests in 29 suites pass for the Forge app.
- 302 of 302 runs completed in a simulation of every swap in both action orders. The guarded transition was refused in 302 of 302 runs while the original approval was stale. This is an offline simulation; it is not a live Jira result.
- 305 sequences of interrupted writes and recovery, seeded and repeatable.

[Evidence in full](docs/release/evidence.md) has the census, the lifecycle results, the test counts with dates and the earlier staging receipts. The [claims ledger](docs/release/claims-ledger.md) maps each claim to its source line.

## Pending live proof

The following are open until recorded on the judged build and are not claimed as live results here:

- Installation from the distribution link, a populated upgrade and the Get started route. Creating a fresh software space from Configure on the judged build. Link install, Get started and space creation were observed on production candidate 19 (`S6-link-install`).
- A receipt dated 22 Dec 2026 for what the same build did live on 21 Dec 2026 (`S7-stale-story`, above): the stale approval refusal and the release after renewal.
- Guard recovery, the scheduled release sweep and the five-minute reconciler.
- A two-account run of the second-person rule.
- The Teamwork Graph fallback on a site where consent is missing.
- The phone layout, and a cold first-open re-measure on the final production build.
- Other Rovo agent questions, Atlassian MCP enablement and use, and restricted-user refusal.
- The full walkthrough in one run on the judged build, including Draft notice and Withdraw draft.
- Not done yet: a review of the method by an independent metrologist, and practitioner sessions.

## Known limits

- Jira cannot lock the evidence and the status change together. A correction saved between the gate's last check and the status change can still let the lot enter Done. A five-minute scheduled sweep is built to flag such lots for human review; it narrows the gap without closing it and does not move a lot back. [Full behavior and limits](docs/release/release-gate-limits.md).
- Approvals expire on any saved change to the lab's evidence, including a reading for another lot. The panel lists what changed, but someone must approve again.
- There is no direct link to lab information systems. Data comes in by CSV or JSON.
- Guided setup needs an editable workflow used only by that space.
- Imported cases get a Jira review, not the lot release gate.
- The reference calculator and spreadsheet oracle were written by the builders, so agreement with the engine shows internal consistency, not independent validation. No independent review is claimed, and there have been no customer pilots.

## Permissions, privacy and support

[Permissions and scopes](docs/release/permissions.md) lists each scope with its reason and the Jira permissions each person needs. [Manifest and platform notes](docs/release/manifest-truth.md) covers settings and upgrades.

- Privacy policy: https://ridwannurudeen.github.io/containment-legal/privacy
- End-user terms: https://ridwannurudeen.github.io/containment-legal/terms
- Support: https://ridwannurudeen.github.io/containment-legal/

## Repository layout

| Path | Contents |
| --- | --- |
| `forge/` | The Forge app: manifest, backend (`forge/src/`), Custom UI (`forge/ui/`), admin page (`forge/static/`), Rovo prompt and skill, and tests |
| `shared/` | The look-back engine and the sample labs |
| `docs/` | [Sample numbers](docs/numbers.md), [validation evidence](docs/validation/README.md) and the judge documents in `docs/release/` |
| `scripts/` | Offline checks, the judge rehearsal and the impact record verifier |
| `bench-bridge/` | Optional local tool that captures and signs a balance reading over a serial port; not part of the Forge app |

## Verify a checkout

Use Node 24, the Forge CLI 16.1.0 and the locked dependencies. The build uses the CLI's bundler offline and never logs in.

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
node scripts/check-claims.mjs
```

## License

MIT, see [LICENSE](LICENSE). Third-party notices are in [NOTICE](NOTICE).

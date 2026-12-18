# As-Found release checklist

For the release integrator and owner. Attach evidence to the exact candidate commit and Forge environment/version. Record each result with the tester, date, and receipt or sanitized evidence. Keep unfinished items open. The 28-point audit below follows §4.4 of the release plan.

## Freeze and rehearse in staging

- [ ] Integrate the source lanes and independently review the merged diff. Recheck [data flows](../data-flows.md), [policy](../privacy-policy-draft.md), [terms](../terms-draft.md), [manifest status](manifest-truth.md) and [fixture numbers](../numbers.md) against the release build.
- [ ] Under the wave gate lock, run the release gate groups serially and save results: `npm run build`, `npm run check:manifest`, then `npm test` at default concurrency in `forge/`; `npm test` in `bench-bridge/`; and `node scripts/check-notice.mjs`, `node docs/validation/reference/generate.mjs --check`, `node docs/validation/reference/generate.mjs --check-census`, `node docs/validation/reference/generate-oracle.mjs --check`, and `node docs/validation/reference/generate-graphics.mjs --check` from the root. `remote/` is excluded from the release gates (archived under the native-only K3 decision; `remote/test/r8-writer.test.ts` targets the removed Forge Notebook and receipt interfaces and is not revived). Check distributed artifacts carry applicable notices, including browser bundles where legal comments are stripped.
- [x] **Spreadsheet oracle (offline asset).** [mass-v3-oracle.xlsx](../validation/mass-v3-oracle.xlsx) and [generate-oracle.mjs](../validation/reference/generate-oracle.mjs) exist with live formulas across all four 71-row scenarios and Practitioner Pack; verified locally via `node docs/validation/reference/generate-oracle.mjs --check` and `forge/test/oracle.test.ts`. Evidence: artifact commit `b62b396`; offline checks re-run 2026-12-17 on lane head `039d27b` (code identical to `851e6cd`) (forge `npm test` 1441 pass); tester: author-run offline check. Release-candidate re-run pending.
- [x] **Hero graphics and 151-swap census (offline assets).** [hero-ledger.svg](../validation/hero-ledger.svg), [hero-ledger-1080.svg](../validation/hero-ledger-1080.svg), [swap-census.svg](../validation/swap-census.svg), [swap-census-1080.svg](../validation/swap-census-1080.svg), [hero-ledger-census.json](../validation/hero-ledger-census.json), and [generate-graphics.mjs](../validation/reference/generate-graphics.mjs) exist and match the engine figures; verified locally via `node docs/validation/reference/generate-graphics.mjs --check` and `forge/test/hero-graphics.test.ts`. Evidence: artifact commit `499043c`; offline checks re-run 2026-12-17 on lane head `039d27b` (code identical to `851e6cd`) (forge `npm test` 1441 pass); tester: author-run offline check. Release-candidate re-run pending.
- [x] **Multi-domain linear unit conversion (offline engine and schema).** `shared/units.ts` and [case-format.md](../case-format.md) convert linear mass, pressure, torque, length, force, and electrical calibration links, with mass conversions bit-identical to the original mg table so the `mass-v3` version 2 hashes hold; verified locally via `forge/test/units-conversion.test.ts` and `forge/test/engine.test.ts`. Evidence: artifact commit `4f2ea52`; offline checks re-run 2026-12-17 on lane head `039d27b` (code identical to `851e6cd`) (forge `npm test` 1441 pass); tester: author-run offline check. Release-candidate re-run pending.
- [ ] Import a non-mass linear-unit case (pressure or torque fixture) through live Jira `CaseImport` and record the review issue and verdicts.
- [x] **Native OSS notice check (offline asset).** `scripts/check-notice.mjs` and `NOTICE` reconcile the native release inventory (`forge` and `bench-bridge`, excluding archived `remote/`); verified locally via `node scripts/check-notice.mjs` and `forge/test/native-release.test.ts`. Evidence: artifact commit `cb86e13`; offline checks re-run 2026-12-17 on lane head `039d27b` (code identical to `851e6cd`) (forge `npm test` 1441 pass); tester: author-run offline check. Release-candidate re-run pending.
- [ ] Run `node scripts/check-manifest-schema.mjs` from `forge/` with an upstream Forge CLI that supports `app.rovo`. Require a passing result and retain the reported CLI and schema versions and exact `manifest.yml` SHA-256. `npm run check:manifest` verifies generated artifacts, local Jira scopes, handler wiring and native-only runtime. It skips direct schema validation. [Manifest schema status](manifest-truth.md)
- [ ] Owner runs cloud `forge lint` after the build with the supported CLI and correct app context. Record errors, warnings and approval rules and resolve them before deployment.
- [ ] Prove the manifest and generated runtime have no connector, external endpoint, remote host, app-token scope or remote transport call. Verify fresh and major-upgrade consent prompts. While `read:graph:issue:jira` ships, use an organization administrator for installation and renewed Graph consent. Verify **Administer Jira** separately for configuration. Verify app-property scope grants and cold SQL claim list, create and prune. Record consent for `report:personal-data` and prove account reporting, response handling, erasure and retry with populated synthetic records. [Forge app versions and consent](https://developer.atlassian.com/platform/forge/versions/) · [Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/)
- [ ] Verify ordinary-user and restricted-user access across panel, native Rovo and MCP. Check every mapped evidence item under the invoking user, including restricted linked data and changed access. Confirm the four native actions make no writes and refuse denied evidence. Apply the [native-only decision](remote-keep-or-remove.md). Resolve the [Graph decision](graph-keep-or-drop.md) from staged evidence.
- [ ] Before external access, verify minimal Jira property projections and protected Forge SQL configuration and actor records. On populated upgrades, verify reconciliation of notebook indexes, old and interrupted chunks, assessment roll-ups, containment actors and evidence handoffs. Deny unauthorized SQL-backed reads. Prove cleanup retries preserve authoritative records and release safety. Check issue properties and app properties separately. [Jira entity property guidance](https://developer.atlassian.com/cloud/jira/platform/jira-entity-properties/)
- [ ] Test approved processor locations, logging and backup schedules, retention/restore, tenant deletion, and personal-data reporting and response handling with synthetic records. Publish accessible policy and terms; verify demonstrable user agreement before access, with separate records of site administrator scope consent. Test the support and security incident contact path, including the applicable Atlassian 48-hour reporting requirement. [Atlassian Developer Terms §§9.2–9.7](https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/)
- [ ] Verify the release security contact and native application's applicable cloud controls. Retire former remote infrastructure and retained records under a separately authorized historical-data plan. Record actual deletion, log and backup outcomes without secrets. [Security requirements for cloud apps](https://developer.atlassian.com/platform/marketplace/security-requirements/)
- [ ] Exercise the candidate in approved staging with contributors. For an independent external preproduction rehearsal, use the separate rehearsal app ID in its production environment with sharing enabled. Verify the final judged production link after authorized release with a non-contributor organization administrator while the Graph scope ships, and verify that the Jira administrator can complete setup. [Forge distribution and sharing](https://developer.atlassian.com/platform/forge/distribute-your-apps/)

## G0–G4 and recovery evidence

| Gate | Evidence to retain |
| --- | --- |
| G0 · initial platform viability | Fresh authorized installation, SQL and property writes, genuine validator on the intended transition, two distinct user identities. |
| G1 · native independence | Fresh install/create, calculation, save, hold and blocked transition use Forge and Jira. Verify zero remote runtime calls, the same engine hash and no duplicate write-back across retry. Measure actual save timing in staging. |
| G2 · independent journey | A non-contributor uses the written instructions and no developer access. Time link-to-first-verdict and link-to-actual-refusal separately against the plan's 90-second target; record real results and points of confusion. |
| G3 · metrology and independent input | Signed, scoped review of the actual v3 methods and user-facing claims, including uncertainty, onset, stability, amendment, negative control, and independent reference answers prepared before running the app. Exercise the unseen lab import and trace output to source evidence. Prepared reference and protocol files: [mass-v3-oracle.xlsx](../validation/mass-v3-oracle.xlsx), [metrologist-brief.md](../validation/metrologist-brief.md), and [practitioner-challenge.md](../validation/practitioner-challenge.md); signed metrologist verdict, practitioner runs, and live unseen-case import remain open. |
| G4 · MCP | Enable tools in Connected apps, connect an authorized external client using its OAuth flow, and get a live verdict and explanation from As-Found. Use `transitionJiraIssue` from Atlassian's separate Jira MCP server on the mapped **GP-26Q4** lot after Hold and before second-person approval. Use an account authorized for the transition and capture the As-Found refusal and unchanged Jira status history. A later revert is recovery after the transition. A tool or permission error leaves enforcement unproven. Test denied evidence access. Gate the bonus and public tool instructions on the observed result. [Supported Atlassian tools](https://developer.atlassian.com/cloud/rovo-mcp/guides/supported-tools/) |

- [ ] Run ten independently observed rehearsals covering fresh, populated and interrupted setups, including optional Rovo, Graph, MCP and Realtime unavailability. Exercise 300 or more randomized interruption/recovery sequences locally. Record zero unresolved failures for the final candidate. Keep timing and infrastructure results internal.
- [ ] Use a fresh installation with an empty lab for the untouched v3 numbers. On a populated upgrade, verify Self-test and compare the existing sample identity, settings, Jira mappings, measurements and evidence before and after the upgrade, without Reset or reseeding.
- [ ] Exercise native setup and save without external infrastructure, recovery without duplication, delayed SQL, reload during Create, stale evidence, unavailable evidence during release, shared/read-only workflow, missing second approver, disabled Graph/MCP/Realtime, unavailable Rovo and Jira outage. Verify honest progress, manual refresh, direct linked evidence, native investigation and the documented validator limitation. Verify print/download separately from optional Jira attachment. Keep the independent film and sanitized evidence package accessible.
- [ ] Keep the What-if check explicitly hypothetical. Remove external-task bench acquisition, agent-generated recorded proposals and physical acquisition claims from the film and judge guide. If demonstrating the separate Forge acceptance of an existing structured proposal, prove its origin, permission checks, digest and revision refusal independently.

## Production and Marketplace

- [ ] Owner approves the exact tested source and Forge artifact IDs, production Forge ID, environment, support readiness and recovery plan. Confirm rollback or forward repair for code and persisted data before promoting. Record versions, scope prompt, staging and production smoke receipts and the sanitized independent link rehearsal. Use the owner-applied [judge instructions](readme-proposed-changes.md) for the final link.
- [ ] Use the separately identified Marketplace twin where approved. Verify Developer Space publication and billing, partner identity and due diligence, publisher name, authorized support contact, production Forge ID and native Rovo/MCP declarations. Verify twin functionality matches the submitted build, including the same test data, behavior and optional-feature limits. Confirm licensing, pricing, Jira Cloud compatibility and live listing fields. [List a Forge app](https://developer.atlassian.com/platform/marketplace/listing-forge-apps/) · [Create an app listing](https://developer.atlassian.com/platform/marketplace/creating-a-marketplace-listing/)
- [ ] Fill listing name, summary and description, categories, icon/screenshots, version and release notes, configuration/testing instructions, support and documentation links, privacy policy and end-user terms links. Complete Privacy & Security, including actual egress, storage regions, personal data, subprocessors, retention, support and security responses. Verify everything anonymously wherever the listing/links should be public. [Marketplace Privacy & Security tab](https://developer.atlassian.com/platform/marketplace/security-privacy-tab/)
- [ ] Disclose actual Forge/Jira processing, authorized external MCP clients, exports and prior-version retained data. Confirm recipients and countries, retention, security contact, support, data role, DPA and transfer mechanisms. Complete former-service deletion separately. Report only proven residency and migration capabilities. [Marketplace Privacy & Security questions](https://developer.atlassian.com/platform/marketplace/security-privacy-tab/)
- [ ] Keep the judge build link-shared and unlicensed. Atlassian bars link-sharing for an app with manifest licensing or a pending Marketplace submission, so use the separate Marketplace identity for the listing. Submit the Marketplace listing only with explicit owner approval, and retain the actual review ticket or listing for the bonus. Verify the video, description, instructions, links and bonus evidence against the exact release before seeking separate approval to submit to Codegeist. Preserve the final submission receipt. [Forge app distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/)
- [ ] Freeze judged functionality and the installation link at the submission deadline. Keep the judged Forge application and public materials accessible throughout judging. For a required change after the deadline, use the rules' applicable exception and seek organizer direction before changing submitted material. [Codegeist rules](https://codegeist2026.devpost.com/rules)

## Final 28-point release audit

### Eligibility

1. [ ] **Entrant eligibility.** Recheck final rules and evidence for the actual entrant and jurisdiction, including the sponsor and administrator exclusions and any preferential support received.
2. [ ] **Team and ownership rights.** Confirm roles and right to submit and license contributions.
3. [ ] **Competition-period provenance.** Preserve dated evidence for eligible Forge development.
4. [ ] **Correct category.** Confirm the main category and actual qualifying bonuses against the final rules.

### Distribution

5. [ ] **Correct Forge ID.** Compare candidate manifest, console and install target.
6. [ ] **Production candidate.** Record the staged and then promoted exact commit, Forge artifact and installed version.
7. [ ] **External sharing.** Confirm the judge ID and products allow the intended external Jira install.
8. [ ] **Working private link.** Verify as a non-contributor organization administrator while the Graph scope ships. Verify Jira administration for configuration separately.

### Installation

9. [ ] **Fresh install.** Witness installation through the real configuration and sample workflow.
10. [ ] **SQL readiness.** Verify cold readiness, Self-test and recovery after interruption.
11. [ ] **Sample resume.** Interrupt and resume creation without duplicated mapped issues or events.
12. [ ] **Correct permissions.** Confirm the candidate's installer and configuration roles, fresh grant, major-upgrade consent including newly added Graph access, appropriate denial and user parity.

### Investigation

13. [ ] **V3 counts.** Verify 71 measurements, 65 in scope and saved 49 conform / 8 fail / 8 indeterminate, with 16 requiring review.
14. [ ] **Amendment.** Verify the two-row comparison, revision-checked save and unchanged totals with changed customer and lot consequences.
15. [ ] **Independent case.** Verify unseen data import and independent expected results or keep the claim open.
16. [ ] **Shipment accuracy.** Verify shipped customers B and C become C alone, Q2 review 1→0 and unshipped Q4 review 7→8.

### Enforcement

17. [ ] **Real refusal.** Attempt the actual configured Jira transition while Q4 is held without approval.
18. [ ] **Self-approval refusal.** Verify holder cannot approve their own hold, and transition stays blocked.
19. [ ] **Stale approval refusal.** Record valid approval, leave the lot unreleased, save the amendment, then verify blocked transition until current evidence is approved.
20. [ ] **Current authorized transition.** Renew the hold against current evidence, have another authorized person approve, then verify actual Jira transition succeeds.

### Compliance

21. [ ] **Policy and terms.** Verify conspicuous final URLs, accurate processing disclosures, support and real versioned agreement.
22. [ ] **Data lifecycle.** Verify locations and declarations, access, retention, backups, sample Reset, uninstall, deletion and reporting procedures against actual environments and account roles.
23. [ ] **OSS notices.** Reconcile exact runtime and bundled dependencies and shipped notices, check licences and carrying of legal texts (`scripts/check-notice.mjs` and `NOTICE` already cover native `forge` + `bench-bridge` and pass locally; confirm on final frozen artifact).
24. [ ] **Rights and AI-use inventory.** Secure rights for code, data, third-party material, footage, music and likenesses. Review the owner's private tool/use inventory against current rules and the form. The 1 December local rules summary and 12 December review (row “AI disclosure”) do not establish a Codegeist requirement for `AI_USAGE.md`. This lane leaves any disclosure to the owner.

### Submission

25. [ ] **Public English film.** Verify the public YouTube link, short duration under five minutes and true live product behavior in the English demonstration.
26. [ ] **Exact instructions.** Verify the English submission, including the feature description, selected bonus writeups, install and configuration instructions, fixture, approval sequence, optional integrations and fallbacks with the final candidate.
27. [ ] **Verified bonus evidence.** Include only bonuses with demonstrated eligibility and the required evidence or actual review link.
28. [ ] **Final owner approval and receipt.** Capture explicit approval of the staged submission, then preserve the confirmation receipt after submission.

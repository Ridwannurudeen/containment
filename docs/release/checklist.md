# As-Found release checklist

For the release integrator and owner. Attach evidence to the exact candidate commit and Forge environment/version. Record each result with the tester, date, and receipt or sanitized evidence. Keep unfinished items open. The 28-point audit below follows §4.4 of the release plan.

## Freeze and rehearse in staging

- [ ] Integrate the source lanes and independently review the merged diff. Recheck [data flows](../data-flows.md), [policy](../privacy-policy-draft.md), [terms](../terms-draft.md), [manifest status](manifest-truth.md) and [fixture numbers](../numbers.md) against the release build.
- [ ] Under the wave gate lock, run these serially and save results: in `forge/`, `npm run build`, `npm run check:manifest`, then `npm test` at default concurrency; in `remote/`, `npm test`; in `bench-bridge/`, `npm test`; from repo root, `node scripts/check-notice.mjs`. Check distributed artifacts carry applicable notices, including browser bundles where legal comments are stripped.
- [ ] Owner runs cloud `forge lint` after the build with the supported CLI and correct app context. Record errors, warnings and approval rules and resolve them before deployment. `check:manifest` covers offline schema, generated artifacts and local scope validation, with cloud checks recorded separately.
- [ ] Validate the declared remote operations, storage classification and Rovo metadata with a CLI supporting `app.rovo`. Verify the exact candidate's fresh installation and major upgrade roles and consent prompts. While it declares `read:graph:issue:jira`, use an organization administrator for installation even if Graph is skipped. Exercise renewed consent with an organization administrator when the upgrade adds Graph. Verify **Administer Jira** separately for configuration and workflow setup. For `read:app-data:jira` and `write:app-data:jira`, verify the grant and cold SQL claim property list, create and prune on both paths. Record consent for `report:personal-data` and require separate implementation evidence for reporting and response handling. [Forge app versions and consent](https://developer.atlassian.com/platform/forge/versions/) · [Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/)
- [ ] Verify ordinary-user and restricted-user access across panel, MCP and initial/resumed agent requests. Check every mapped evidence item under the applicable user access, including restricted linked data and changed access while waiting. For the external connector, verify a permitted user, a denied user and a system-token-only invocation. Verify resume under the same signed principal. Resolve the [remote](remote-keep-or-remove.md) and [Graph](graph-keep-or-drop.md) decisions from the staged evidence. [Remote agent authorization](https://developer.atlassian.com/platform/forge/remote-agents-in-jira/#authorization---tenancy-considerations)
- [ ] Before external access, resolve personal data and configuration in Jira properties. The notebook export includes settings. The app retains real hold and approval account IDs and can write supplied context and confirmer information in the handoff. Verify minimal property projections, move unsuitable fields to authorized storage and verify cleanup of superseded chunks and partial handoffs on upgraded installs. Check issue properties and app properties separately. [Jira entity property guidance](https://developer.atlassian.com/cloud/jira/platform/jira-entity-properties/)
- [ ] Test approved processor locations, logging and backup schedules, retention/restore, tenant deletion, and personal-data reporting and response handling with synthetic records. Publish accessible policy and terms; verify demonstrable user agreement before access, with separate records of site administrator scope consent. Test the support and security incident contact path, including the applicable Atlassian 48-hour reporting requirement. [Atlassian Developer Terms §§9.2–9.7](https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/)
- [ ] Verify applicable cloud security requirements against the actual remote serving and storage environment, including at-rest disk encryption for end-user data and the required TLS configuration. Record the evidence without customer records, approval tokens or secrets. [Security requirements for cloud apps](https://developer.atlassian.com/platform/marketplace/security-requirements/)
- [ ] Confirm the developer security contact receives Atlassian notifications. Scans of remote hosts start 14 December 2026. Verify and track readiness for the 22 February 2027 transport requirements, including hybrid key exchange and accepted server certificate and chain. [Forge changelog](https://developer.atlassian.com/platform/forge/changelog/)
- [ ] Exercise the candidate in approved staging with contributors. For an independent external preproduction rehearsal, use the separate rehearsal app ID in its production environment with sharing enabled. Verify the final judged production link after authorized release with a non-contributor organization administrator while the Graph scope ships, and verify that the Jira administrator can complete setup. [Forge distribution and sharing](https://developer.atlassian.com/platform/forge/distribute-your-apps/)

## G0–G4 and recovery evidence

| Gate | Evidence to retain |
| --- | --- |
| G0 · initial platform viability | Fresh authorized installation, SQL and property writes, genuine validator on the intended transition, two distinct user identities. |
| G1 · VPS unavailable | Fresh install/create, native calculation, save, hold and blocked transition with remote unavailable. Verify Save under ten seconds, visible pending registration, recovery within five minutes and same engine hash with zero duplicate write-back. Use isolation approved for testing. |
| G2 · independent journey | A non-contributor uses the written instructions and no developer access. Time link-to-first-verdict and link-to-actual-refusal separately against the plan's 90-second target; record real results and points of confusion. |
| G3 · metrology and independent input | Signed, scoped review of the actual v3 methods and user-facing claims, including uncertainty, onset, stability, amendment, negative control, and independent reference answers prepared before running the app. Exercise the unseen lab import and trace output to source evidence. |
| G4 · MCP | Enable tools in Connected apps, connect an authorized external client using its OAuth flow, and get a live verdict and explanation from As-Found. Use `transitionJiraIssue` from Atlassian's separate Jira MCP server on the mapped **GP-26Q4** lot after Hold and before second-person approval. Use an account authorized for the transition and capture the As-Found refusal and unchanged Jira status history. A later revert is recovery after the transition. A tool or permission error leaves enforcement unproven. Test denied evidence access. Gate the bonus and public tool instructions on the observed result. [Supported Atlassian tools](https://developer.atlassian.com/cloud/rovo-mcp/guides/supported-tools/) |

- [ ] Run ten independently observed rehearsals covering fresh, populated and interrupted setups, and at least two authorized remote outage rehearsals. Exercise 300 or more randomized interruption/recovery sequences locally. Record zero unresolved failures for the final candidate. Keep timing and infrastructure results internal.
- [ ] Use a fresh installation with an empty lab for the untouched v3 numbers. On a populated upgrade, verify Self-test and compare the existing sample identity, settings, Jira mappings, measurements and evidence before and after the upgrade, without Reset or reseeding.
- [ ] Exercise loss of remote before setup and during save, recovery without duplication, delayed SQL, reload during Create, stale evidence, unavailable evidence during release, shared/read-only workflow, missing second approver, disabled Graph/MCP/Realtime, unavailable Rovo and Jira outage. Verify honest progress, manual refresh, direct linked evidence, native Forge investigation and the documented validator limitation. Verify print/download separately from optional Jira attachment. Keep the independent film and sanitized evidence package accessible.
- [ ] Treat the virtual reading as preview-only. Verify a signed recorded bench proposal on a clean Instrument before describing acceptance. The remote adds `asfound-check-proposed` and Forge requires `asfound-check-proposal`. Have the source owners align the handoff and prove the same remote-written property and label drive preview and acceptance in Forge. State the actual source of a reading in evidence. See `receiveBench` in `remote/src/agent.ts` and `forge/src/jira.ts:76`.

## Production and Marketplace

- [ ] Owner approves the exact tested source and remote artifact IDs, production Forge ID, environment, support readiness and recovery plan. Confirm rollback or forward repair for code and persisted data before promoting. Record versions, scope prompt, successful staging and production smoke receipts and the sanitized independent link rehearsal. Use the owner-applied [judge instructions](readme-proposed-changes.md) for the final link.
- [ ] Use the separately identified Marketplace twin where approved. Verify Developer Space publication and billing, partner identity and due diligence, publisher name, authorized support contact, production Forge ID and remote allow-list. Verify twin functionality matches the submitted build, including the same test data, reported behavior and optional-feature limits. Confirm licensing, pricing, Jira Cloud compatibility and live listing fields. [List a Forge app](https://developer.atlassian.com/platform/marketplace/listing-forge-apps/) · [Create an app listing](https://developer.atlassian.com/platform/marketplace/creating-a-marketplace-listing/)
- [ ] Fill listing name, summary and description, categories, icon/screenshots, version and release notes, configuration/testing instructions, support and documentation links, privacy policy and end-user terms links. Complete Privacy & Security, including actual egress, storage regions, personal data, subprocessors, retention, support and security responses. Verify everything anonymously wherever the listing/links should be public. [Marketplace Privacy & Security tab](https://developer.atlassian.com/platform/marketplace/security-privacy-tab/)
- [ ] For the current remote, disclose off-Atlassian processing, persistent operational identifiers and logs, and post-uninstall retention. List verified subprocessors with countries and purposes. Confirm the operator's minimum and maximum retention periods, at-rest protection, security contact/policy, data role, DPA and transfer mechanisms as applicable. Report only proven residency and migration capabilities. [Marketplace Privacy & Security questions](https://developer.atlassian.com/platform/marketplace/security-privacy-tab/)
- [ ] Keep the judge build link-shared and unlicensed. Atlassian bars link-sharing for an app with manifest licensing or a pending Marketplace submission, so use the separate Marketplace identity for the listing. Submit the Marketplace listing only with explicit owner approval, and retain the actual review ticket or listing for the bonus. Verify the video, description, instructions, links and bonus evidence against the exact release before seeking separate approval to submit to Codegeist. Preserve the final submission receipt. [Forge app distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/)
- [ ] Freeze judged functionality and the installation link at the submission deadline. Keep the remote and public materials accessible throughout judging. For a required change after the deadline, use the rules' applicable exception and seek organizer direction before changing submitted material. [Codegeist rules](https://codegeist2026.devpost.com/rules)

## Final 28-point release audit

### Eligibility

1. [ ] **Entrant eligibility.** Recheck final rules and evidence for the actual entrant and jurisdiction, including the sponsor and administrator exclusions and any preferential support received.
2. [ ] **Team and ownership rights.** Confirm roles and right to submit and license contributions.
3. [ ] **Competition-period provenance.** Preserve dated evidence for eligible Forge development.
4. [ ] **Correct category.** Confirm the main category and actual qualifying bonuses against the final rules.

### Distribution

5. [ ] **Correct Forge ID.** Compare candidate manifest, console, remote configuration and install target.
6. [ ] **Production candidate.** Record the staged and then promoted exact commit, remote artifact and Forge version.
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
23. [ ] **OSS notices.** Reconcile exact runtime and bundled dependencies and shipped notices, check licences and carrying of legal texts.
24. [ ] **Rights and AI-use inventory.** Secure rights for code, data, third-party material, footage, music and likenesses. Review the owner's private tool/use inventory against current rules and the form. The 1 December local rules summary and 12 December review (row “AI disclosure”) do not establish a Codegeist requirement for `AI_USAGE.md`. This lane leaves any disclosure to the owner.

### Submission

25. [ ] **Public English film.** Verify the public YouTube link, short duration under five minutes and true live product behavior in the English demonstration.
26. [ ] **Exact instructions.** Verify the English submission, including the feature description, selected bonus writeups, install and configuration instructions, fixture, approval sequence, optional integrations and fallbacks with the final candidate.
27. [ ] **Verified bonus evidence.** Include only bonuses with demonstrated eligibility and the required evidence or actual review link.
28. [ ] **Final owner approval and receipt.** Capture explicit approval of the staged submission, then preserve the confirmation receipt after submission.

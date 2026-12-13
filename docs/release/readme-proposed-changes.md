# Owner-applied README and site guide replacements

Both proposed replacements target `b88400d`. Paste the indicated block as the complete file. Replace bracketed owner fields before sharing and recheck UI labels, permissions, optional features and numerical results against the final production candidate. The README and site guide are owner-maintained files.

## Replace the entire `README.md`

Replace from `# As-Found` through the final bullet under `## Platform facts this relies on (verified on 18 Nov 2026)` with:

````markdown
# As-Found

When a reference standard or instrument fails calibration, As-Found follows the recorded calibration chain to re-evaluate affected measurements. It shows which still conform, now fail or are indeterminate, and which lots and customers need review. The calculation uses the saved onset policy, recorded decision rules and uncertainty. Qualified people decide disposition.

As-Found is a Forge app for Jira. Use the Look-back panel to investigate a failed Calibration and Lab to review or correct the underlying records. An authorized user can hold a lot and a different authorized person can approve release against the current evidence. Where installed on the intended Jira transition, the release validator checks that approval. Customer notice drafts stay in Jira for people to review and send.

## Try the fictional sample

Use the [site verification guide](scripts/verify-site.md) with the private installation link from the project owner. Start with a fresh installation and an isolated Jira software space. Create **Mass chain v3 (recommended)** and use the saved **Step change** policy. The fixture has 71 measurements, 65 in scope. The saved result is 49 still conform, 8 now fail and 8 indeterminate. Sixteen require review, including shipped results for customers B and C.

The guide supplies a two-row correction. It keeps the totals and moves the review consequence: customer B leaves the shipped review list, customer C remains, and unshipped lot GP-26Q4 gains one result requiring review. An approval on the earlier evidence must be renewed. See [fixture figures and correction](docs/numbers.md).

## Optional integrations

- The Rovo agent can process a supported Jira assignment and return evidence. Availability depends on Rovo, the configured space and the external agent service. Agent processing and permitted write-back are described in the privacy policy.
- Atlassian MCP exposes four read-only tools to authorized clients after site enablement. Teamwork Graph adds optional onset candidates to linked Jira evidence. Candidate dates are assumptions for exploration.
- What-if previews leave saved evidence unchanged. The optional bench flow can produce a fictional reading in Rovo or use the local bridge to prepare a signed reading. Its result is a proposal for human review, subject to the installed integration's readiness.
- The Impact record can be printed, downloaded as HTML or attached to the Calibration with the appropriate Jira permissions.

## Components and verification

`forge/` contains the Jira app, Custom UI, Forge SQL integration and workflow validator. `shared/` contains the deterministic engine and fixtures. `remote/` contains the Node 24 A2A service. Using Rovo is optional. Forge still contacts the service for notebook registration and reconciliation as part of normal setup, saves and Reset. The service uses SQLite for task recovery metadata, trusted notebook references and evidence deduplication, and logs operational events. Full working notebook data and conversation text are processed in memory. `bench-bridge/` contains the optional local serial reader and signing tool.

To verify a checkout, use Node 24, the locked dependencies and the supported globally installed Forge CLI. Run `npm run build`, `npm run check:manifest` and `npm test` in `forge/`, then `npm test` in `remote/` and `bench-bridge/`, and `node scripts/check-notice.mjs` at the root. Cloud lint, administrator consent and real Jira transitions are checked in the [site verification guide](scripts/verify-site.md).

[Privacy policy]([OWNER: public HTTPS policy URL]) · [End-user terms]([OWNER: public HTTPS terms URL]) · [Support]([OWNER: support URL]) · [Third-party notices](NOTICE)
````

## Replace the entire `scripts/verify-site.md`

Replace from `# Checkpoints 3–7: site verification` through the final sentence `No published policy, deployment, schedule or live check is claimed.` with:

````markdown
# Verify As-Found in Jira

Use the private production installation link supplied for this rehearsal. Have an Atlassian organization administrator install the app on the target Jira site while the build declares the Teamwork Graph scope `read:graph:issue:jira`. This applies even if you skip Graph. A Jira administrator with the **Administer Jira** global permission handles **Configure** and workflow setup. The same person can do both if they have both roles. [Teamwork Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/)

Review the [privacy policy]([OWNER: public HTTPS policy URL]) and agree to the [end-user terms]([OWNER: public HTTPS terms URL]) through [OWNER: proven agreement path]. The installer separately grants the app permissions. When upgrading an earlier install, arrange renewed consent for any newly requested permissions, including Graph when it is added. Have the organization administrator available for the Graph consent and confirm the role and prompt on the exact build. [Forge app versions and consent](https://developer.atlassian.com/platform/forge/versions/)

## Jira permissions for the rehearsal

- **Setup and browsing.** Choose an isolated Jira software space, an existing non-subtask work-item type with no additional required create fields, an existing link type and an existing release destination. The app role needs Browse, Create, Edit, Link, Add comments and Transition in the space. Both testers need Browse in the space and access to all mapped work items and any drafts shown in the panel.
- **Hold and approval.** The holder and the second person need Edit and Add comments on **GP-26Q4**. Anyone moving the Jira work item needs Transition permission, including the holder if there is an available Hold or Held transition. Use two distinct users for the full approval rehearsal.
- **CSV import.** The importer needs Edit in the software space and on both mapped lot work items, **GP-26Q2** and **GP-26Q4**.
- **Draft notice.** The drafter needs Create in the software space plus Browse access, Edit, Add comments and Link on the selected lot and the new draft. Check that the permission scheme and work-item security grant this access on creation. If Jira creates the draft but the app cannot finish linking it, restore access before retrying.

## Upgrade a populated installation

Before upgrading, capture the existing sample or notebook identity, settings, Jira mappings, measurements and evidence. After the approved upgrade, run **Self-test**, open the existing lab and verify those details against the baseline. Keep the existing lab intact. Avoid Reset or reseeding during the upgrade check. Create resumes the existing sample and preserves stored readings, including amendments. Use a separate fresh installation and isolated Jira space for the v3 numerical rehearsal below.

## Set up the lab and run the saved assessment

Use an empty As-Found installation and the fictional sample. If you already started this fresh v3 setup, resume that same creation operation.

1. In Manage apps, open **As-Found → Configure**. Select the disposable software space and the existing work-item and link types. Keep **Step change** as the saved policy. Select **Post as the app** for the evidence comment. Use the real target status for release, normally **Done** in a fresh space. Click **Save settings**.
2. Select **Mass chain v3 (recommended)** and click **Create sample lab**. Let setup finish. If interrupted, reopen Configure and use **Create sample lab** to resume. Verify that only one sample is created. If core readiness is pending, follow the displayed repair/retry message.
3. Run **Self-test**. Check **App permissions**, **Software space**, **Issue links**, **Property write** and **SQL storage**. Resolve any core failures. Optional feature readiness is reported separately from the native investigation.
4. Click **Run sample look-back** and **Open failed calibration**, then open **Look-back**. Verify the REF-100G failure and saved 49 still conform, 8 now fail, 8 indeterminate. The sample has 71 measurements, 65 in scope and 16 requiring review. The shipped review list contains customers B and C. Under **Measurement timeline → Linked onset candidates**, select the July 14 asset-tag candidate to explore a hypothetical fault onset. If needed, enter `2026-07-14T09:00:00.000Z` in What-if. The preview leaves the saved result and approvals in place. Compare it with [the fixture numbers](../docs/numbers.md).

## Verify the actual release transition

1. In Configure, use **Install release gate** as a Jira administrator and verify **As-Found release gate** on every transition to your selected release status. If prompted to set it up manually, add the validator in the workflow editor to each such transition and publish the workflow after checking its associations. The app cannot create a missing destination or safely configure a shared workflow automatically. Use an exclusive workflow in the disposable space. A post-transition revert is separate from validator enforcement and can fail if a return transition is unavailable.
2. As person A, in Look-back hold **GP-26Q4**. Open its mapped lot work item in Jira and try the configured release transition. Check for the As-Found second-person approval refusal. Verify A cannot use **Approve release** on their own hold.
3. If testing MCP enforcement, connect an authorized client to Atlassian's Jira MCP server. While Q4 is held and before anyone approves release, call `transitionJiraIssue` for the mapped lot work item and the configured release transition. Verify the same As-Found refusal and unchanged Jira status history. A move followed by a revert is post-transition recovery. A tool or permission error leaves enforcement unproven. [Atlassian Jira MCP tools](https://developer.atlassian.com/cloud/rovo-mcp/guides/supported-tools/)
4. With a second authorized person B, record approval in Look-back. Leave the lot held until the amendment is saved and approval is renewed. With only one tester, continue the import and keep the lot pending.

## Correct two recorded values

Save this text as a UTF-8 CSV and select it in **Lab → CSV import**, under **Import measurements**. Choose **Preview import** before saving.

```csv
id,instrumentId,at,value,lot
GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100015,GP-26Q2
GP-BAL01-20,BAL-01,2026-10-22T09:00:00.000Z,100034,GP-26Q4
```

1. Check that the proposed swap retains the row identities, times and lots. Saved and proposed totals are each 49 still conform, 8 now fail, 8 indeterminate and 16 requiring review. GP-26Q2 moves from one result to zero; GP-26Q4 moves from seven to eight. B leaves the shipped review list and C remains. The preview leaves the saved record and hold unchanged.
2. Select **Import 2 measurements**, refresh the failed Calibration and run the saved look-back again if needed. Verify the updated customer list and attempt the same Jira transition. With two testers, confirm the prior approval is stale and Jira refuses the release. Use **Repair hold** to bind the hold to the current evidence, obtain fresh approval from a different authorized person, and verify the actual transition now succeeds. In the single-user path leave the hold pending.
3. If testing customer notices, use the panel to create a draft for shipped lot **GP-26Q3** (customer C) and follow its Jira link. Verify the customer, lot, evidence link and look-back hash. Drafts are separate Jira work items and can remain after sample Reset.

## Optional integrations

| Feature | Setup and check | Fallback |
| --- | --- | --- |
| Rovo agent | Use an assignment-capable Jira software space and available Rovo access. When the current notebook is registered, assign the sample failed Calibration to As-Found. Confirm its supported interaction and current evidence; verify the write-back setting and any read-only instructions. | Native Look-back and Lab. |
| Virtual bench | On a fresh fictional baseline, send **As-found check BAL-01** in Rovo and reply **virtual** when asked. Inspect the simulated source. For the Jira proposal, enable **Post as the app** and use instructions that permit write-back. Once the remote-to-Forge proposal handoff is verified for this release, refresh the panel and use **Proposed checks → Preview check**. An authorized user can then use **Accept check**. | Use the local What-if input when the proposal is unavailable. |
| MCP | In Atlassian Administration, an administrator opens **Apps → Sites → your site → Connected apps → As-Found** and turns on the desired tools. In the external client, add `https://mcp.atlassian.com/forge/<appId>` using the UUID portion of the installed Forge app ID. Select your site in the OAuth consent flow. Pass the Calibration `issueId` to `run_lookback` as a string of digits. Call `explain_verdict` with that `issueId`, `hash` set to the returned `value.report.hash` and `lotId` set to `GP-26Q4`. Verify the live result and visibility. The separate Jira MCP enforcement check is in the [release transition sequence](#verify-the-actual-release-transition). | Look-back and Lab. |
| Teamwork Graph | With applicable consent and user access, open the failed Calibration's **Look-back → Measurement timeline → Linked onset candidates**. Verify any Graph candidates are labeled, then check their dates and source work items. | Direct linked Jira evidence. |
| Realtime | In two tabs, save a permitted edit and check the other tab can refresh to current data. | Use the visible manual Refresh. |
| Impact record | Print, download HTML and attach separately. Attaching requires permission to create attachments on the Calibration. Review the file for context and confirmer information before sharing. | Printer/PDF or HTML download. |

## Release maintainer checks

Use approved staging and production environments and record candidate commit, installed version, times and sanitized pass/refusal evidence. Follow the [release checklist](../docs/release/checklist.md) for cloud lint, consent, non-contributor installation, outage, permission, recovery and release checks. Keep credentials, account IDs, tenant URLs and real work-item text out of evidence artifacts.

- Run fresh and resumed setup with restricted permissions and slow SQL. Verify no duplicate records after interrupted creation, stale editor revisions fail, and the sample Reset keeps unrelated Jira items and standalone drafts. Reset only the disposable sample using the confirmation shown by Configure. Check the [data-flow inventory](../docs/data-flows.md) for residual data.
- Validate the remote's allowed Forge IDs and runtime module context and prove authorized access on resumed tasks. Recheck communications and write-back with the remote unavailable and then restored. Recovered tasks may re-read Jira and request context again. Verify persistent metadata and diagnostic logs against the policy, including issue keys and anchor IDs. Use the [signed health probe](probe.md) for service and authentication checks. Use staged maintenance for upgrades and recovery instead of clearing the state database to verify a new version.
- Confirm local gates and cloud results separately. Confirm core behavior without Rovo, external MCP, Graph, Realtime or the VPS, with the actual validator where the claim requires it. Record optional features only after testing their separate prerequisites. The [release checklist](../docs/release/checklist.md) records the fallback for a shared workflow or missing second person and the criteria for final distribution.
````

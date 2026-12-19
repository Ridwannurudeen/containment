# Owner-applied README and site guide replacements

These replacements target the K3 native-only candidate. Paste the indicated block as the complete file. Replace bracketed owner fields before sharing and recheck UI labels, permissions, optional features and numerical results against the final production candidate. The README and site guide are owner-maintained files.

## Statements requiring the owner's replacement

The line numbers below refer to the unchanged files in the K3 base. They identify current false release statements and obsolete release instructions, including pre-existing sample discrepancies. The replacement blocks below supply the native path.

| File and lines | Statement to replace <!-- submission-truth: quoted --> | Native replacement |
| --- | --- | --- |
| `README.md:5,7–8` | Assignment, @mention and workflow invocation with automatic posting, the connector/endpoint/remote declaration and remote service as a release component. | Native Rovo supplies four read-only actions. |
| `README.md:13–42` | A2A task-state acknowledgment, system-token request reads, deterministic free-text parser, confirmation/replace/add conversation, streamed progress and remote postback/replay. | Native tools operate on saved authorized records and return evidence. |
| `README.md:43,45` | Chat Reset and automatic first-use sample seeding. | An administrator explicitly configures and creates a sample, and Reset uses its confirmation flow. |
| `README.md:58,61` | “Out of tolerance at release” as the current label and `POLICY_MODEL` as the saved-policy selector. | Use current engine/UI verdict wording and the configured saved policy. |
| `README.md:70–72` | Old sample values, 52/3/2 totals, customer names and lot 2292. | The recommended v3 baseline is 49/8/8 with shipped B and C and unshipped GP-26Q4. |
| `README.md:74–93` | VPS deployment as release setup, live host assumptions, in-memory task lifecycle, remote `DB_FILE` authority and fresh-database migration advice. | Release setup uses native Forge and Jira. Former-service records need separate retention handling. |
| `README.md:97` | “Keys are unchanged” and “only the agent's name and description change.” | K3 removes connector modules and token scopes, changes persistence projections and adds privacy lifecycle behavior. A tested upgrade is required. |
| `README.md:102–105` | Remote simulation and unsigned host probes as the release verification path. | Use Forge build, the local manifest checks, Forge and bench tests, and NOTICE for native checkout verification. The release checklist tracks upstream schema and staging proof. |
| `README.md:110–114` | Connector invocation types, title-only trigger payload, GetTask/SubscribeToTask long-task behavior, remote token auth blocks and context middleware as current platform dependencies. | They belong to historical remote source. |
| `scripts/verify-site.md:3,6–9,13,31–32` | Earlier installation scope assumptions, mass-v2/thermal counts, full record/result Jira properties and release handshakes. | Use the exact native candidate's roles and minimized properties, v3 numbers and configured policy. |
| `scripts/verify-site.md:17–25` | Entire remote-door/restart checkpoint, notebook trust registration, system-token postback, remote contextual confirmation, streaming recovery, remote database inspection and allow-list rehearsal. | Replace with native Rovo's four read-only tool checks and denied-user coverage. |
| `scripts/verify-site.md:29,33,37,39` | No scope change, remote allow-list, authenticated notebook republication, FIT validation and 100-chunk ready-export capacity as native save prerequisites. | Native saves use authorized persistence and revision checks. |
| `scripts/verify-site.md:43,45,47` | Default `Released`, a manual first hold on lot 2292, and assigned-task fitness, bench and remote comment behavior. | Configure starts at `Done`. The mass-v3 sample starts with the disclosed fictional hold on GP-26Q4. Use `check_fit_for_use` for recorded refusal reasons and the panel for human actions. Audit comments and actor-free containment markers have separate verification steps. |
| `scripts/verify-site.md:53–55` | Installation instructions specify only a Jira administrator. | Include the organization administrator for Graph consent while its scope ships. Configure still requires Jira administrator permission. |
| `scripts/verify-site.md:68–79` | Remote signed health checks, systemd restart and remote TLS operations as release acceptance. | The native candidate requires Forge/Jira readiness, authorization and workflow proofs. Historical service retirement is separately authorized. |
| `scripts/verify-site.md:80–84` | Remote infrastructure disclosure as the current processing model. | Publish the native policy with actual Atlassian locations, authorized client/export recipients and historical-data duties. |

The former assignment/streaming/context-confirmation and bench paths have no native tool parity. Their release claims are withdrawn in these replacements. The native engine, investigation, human containment, saved comments and workflow paths provide the supported demonstration. Actual Rovo invocation, installation, permission parity, workflow and privacy API execution remain staging checks.

## Rename the product to Containment in the owner-applied files

`README.md` and `scripts/verify-site.md` are owner-applied and were not edited by the rename lane. Apply these rows, then use the replacement blocks below, which already carry the Containment name. Internal keys, file names, URLs and the `asfound` property stay as they are.

| File and lines | Statement to replace <!-- submission-truth: quoted --> | Replacement |
| --- | --- | --- |
| `README.md:1` | Heading `# As-Found` | `# Containment` |
| `README.md:3` | "As-Found re-judges every measurement it touched down the traceability chain." | "Containment re-judges every measurement it touched down the traceability chain." |
| `README.md:7` | Connector display name "As-Found" (key `asfound-balance`) | "Containment" (keep the key `asfound-balance`, endpoint and URL unchanged) |
| `scripts/verify-site.md:43` | "this installation's **As-Found release gate**" | "this installation's **Containment release gate**" |
| `scripts/verify-site.md:44` | "add **As-Found release gate** under validators" | "add **Containment release gate** under validators" |

## Replace the entire `README.md`

Replace from the README title through the final bullet under `## Platform facts this relies on (verified on 18 Nov 2026)` with:

````markdown
# Containment

When a reference standard or instrument fails calibration, Containment follows the recorded calibration chain to re-evaluate affected measurements. It shows which still conform, now fail or are indeterminate, and which lots and customers need review. The calculation uses the saved onset policy, recorded decision rules and uncertainty. Qualified people decide disposition.

Containment is a Forge app for Jira. Use the Look-back panel to investigate a failed Calibration and Lab to review or correct the underlying records. Lab opens with a plain-English explanation and a glossary of its terms. Calibration and lot panels also explain what needs review. Their read-only uncertainty advisory changes no verdict. Lab can also import a version 1 laboratory case JSON file and shows the recalculated result before anything is saved. Reference links in a case convert between linear units of one dimension: mass, pressure, torque, length, force, voltage, current and resistance. An authorized user can hold a lot and a different authorized person can approve release against the current evidence. The lot panel offers Hold, Repair hold, Approve release and Clear stale hold per source as applicable. Clearing a hold whose source no longer flags the lot needs no second person, but refuses while another flagging cause lacks current approval; it does not move Jira status. The validator checks current evidence on the Jira transitions where it is installed, including flagged lots without a current approval. Installation requires coverage of every configured release status. Actual Jira refusal and release remain live checks. [VERIFY LIVE] Create and withdraw customer notice drafts from the failed Calibration's panel; drafts stay in Jira for people to review and send. A draft names the lot but not the customer; the customer name stays in protected Forge SQL and shows in Look-back.

Configure exposes additional release statuses, an optional QA approver group and extra fit-for-use refusal statuses. Settings changes make outstanding release approvals stale. The QA group is checked on release approvals from both the Calibration and lot panels, and on onset approvals. Group membership is not re-checked after approval. For confirmed non-members, the panels disable otherwise available approval buttons and show the reason. If the panel lookup fails, the server still checks membership when approval is attempted. A saved onset whose approval group differs from the current setting stops narrowing the suspect window until the onset is proposed again and a different person approves it under the current rules (a member of the current QA group when one is set). See [approval limits](docs/release/manifest-truth.md#release-settings-and-approval-limits).

## Try the fictional sample

Use the [site verification guide](scripts/verify-site.md) with the private installation link from the project owner. Start with a fresh installation and an isolated Jira software space. Create **Mass chain v3 (recommended)** and use the saved **Step change** policy. On the Configure page, **Run guided setup** saves the settings, creates this sample with its fictional hold, installs the release gate and verifies Jira's refusal in one run. It stops at the first step that needs attention. [VERIFY LIVE] The fixture has 71 measurements, 65 in scope. The saved result is 49 still conform, 8 now fail and 8 indeterminate. Sixteen require review, including shipped results for customers B and C.

The guide supplies a two-row correction. It keeps the totals and moves the review consequence: customer B leaves the shipped review list, customer C remains, and unshipped lot GP-26Q4 gains one result requiring review. An approval on the earlier evidence must be renewed. See [fixture figures and correction](docs/numbers.md).

## Optional integrations

- The native Forge Rovo agent answers look-back, suspect-result, lot-verdict and recorded fitness-refusal questions from the evidence the asking person can access. Its four actions are read-only. Look-back, suspect-result and verdict questions also read an imported case through its Jira review key, created with **Create Jira review** in the case panel. The case panel displays the key after creation or confirmation; imported-case queries carry no release authority. Look-back and verdict answers carry a read-only uncertainty advisory when the combined uncertainty U′ exceeds the guard band or the test uncertainty ratio is below 4:1. The fitness check applies the configured extra refusal statuses as well as built-in refusals and marks any Jira status it does not recognize for manual review. [VERIFY LIVE] Use the Forge interface for saving, holds, approvals and notice drafts.
- Atlassian MCP exposes four read-only tools to authorized clients after site enablement. Self-test's **Rovo/MCP handlers** row tests only the app's own handler, not Rovo chat or Connected apps. [VERIFY LIVE]
- Teamwork Graph adds optional onset candidates to linked Jira evidence. With a ready sample in Jira records mode, Self-test probes Graph in the browser as the current user; an empty answer leaves Graph unconfirmed. Availability depends on the Preview feature, consent and graph access. Candidate dates are assumptions for exploration. [VERIFY LIVE]
- What-if and hypothetical check inputs preview results and leave saved evidence unchanged. Physical acquisition and an agent-generated recorded proposal are outside this release's demonstrated path.
- The Impact record can be printed, downloaded as HTML or attached to the Calibration with the appropriate Jira permissions.

## Components and verification

`forge/` contains the Jira app, Custom UI, Forge SQL, native Rovo agent and actions, MCP tools and workflow validator. `shared/` contains the deterministic engine and fixtures. `remote/` retains historical A2A source outside the judged release. `bench-bridge/` retains the local serial reader and signing tool. The native release uses Forge and Jira without registering or publishing a notebook to the former service.

To verify a native checkout, use Node 24, the locked dependencies and the globally installed Forge CLI. Run `npm run build`, `npm run check:manifest` and `npm test` in `forge/`, `npm test` in `bench-bridge/`, and `node scripts/check-notice.mjs` at the root. The [release checklist](docs/release/checklist.md) records direct schema validation, cloud lint, administrator consent and real Jira transitions.

The archived `remote/` suite is excluded from the native release gates. Its historical interfaces are not part of this release; see the [native-only decision](docs/release/remote-keep-or-remove.md).

[Privacy policy]([OWNER: public HTTPS policy URL]) · [End-user terms]([OWNER: public HTTPS terms URL]) · [Support]([OWNER: support URL]) · [Third-party notices](NOTICE)
````

## Replace the entire `scripts/verify-site.md`

Replace from `# Checkpoints 3–7: site verification` through the final sentence `No published policy, deployment, schedule or live check is claimed.` with:

````markdown
# Verify Containment in Jira

Use the private production installation link supplied for this rehearsal. Have an Atlassian organization administrator install the app on the target Jira site while the build declares the Teamwork Graph scope `read:graph:issue:jira`. This applies even if you skip Graph. A Jira administrator with the **Administer Jira** global permission handles **Configure** and workflow setup. The same person can do both if they have both roles. [Teamwork Graph installation requirements](https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/)

Review the [privacy policy]([OWNER: public HTTPS policy URL]) and agree to the [end-user terms]([OWNER: public HTTPS terms URL]) through [OWNER: proven agreement path]. The installer separately grants the app permissions. When upgrading an earlier install, arrange renewed consent for any newly requested permissions, including Graph when it is added. Have the organization administrator available for the Graph consent and confirm the role and prompt on the exact build. [Forge app versions and consent](https://developer.atlassian.com/platform/forge/versions/)

## Jira permissions for the rehearsal

- **Setup and browsing.** Choose an isolated Jira software space, an existing non-subtask work-item type with no additional required create fields, an existing link type and an existing release destination. The app role needs Browse, Create, Edit, Link, Add comments and Transition in the space. Both testers need Browse in the space and access to all mapped work items and any drafts shown in the panel.
- **Hold and approval.** The holder and the second person need Edit and Add comments on **GP-26Q4**. Anyone moving the Jira work item needs Transition permission, including the holder if there is an available Hold or Held transition. The eligible fictional sample uses a technician marker, so one authorized tester can rehearse the sequence. Leave **QA approver group (optional)** blank for this sample. If a group is set, release approvals from both the Calibration and lot panels, and onset approvals, check its Jira group name (case and surrounding spaces ignored), not its ID; a misspelled name refuses every approval. Group membership is not re-checked after approval. For confirmed non-members, the panels disable otherwise available approval buttons and show the reason. If the panel lookup fails, the server still checks membership when approval is attempted. Use two distinct users for a real human hold and review the [approval limits](../docs/release/manifest-truth.md#release-settings-and-approval-limits).
- **CSV import.** The importer needs Edit in the software space and on both mapped lot work items, **GP-26Q2** and **GP-26Q4**.
- **Draft notice.** The drafter needs Create in the software space plus Browse access, Edit, Add comments and Link on the selected lot and the new draft. Check that the permission scheme and work-item security grant this access on creation. If Jira creates the draft but the app cannot finish linking it, restore access before retrying.

## Upgrade a populated installation

Before upgrading, capture the existing sample or notebook identity, settings, Jira mappings, measurements and evidence. After the approved upgrade, run **Self-test**, open the existing lab and verify those details against the baseline. Keep the existing lab intact. Avoid Reset or reseeding during the upgrade check. Create resumes the existing sample and preserves stored readings, including amendments. Use a separate fresh installation and isolated Jira space for the v3 numerical rehearsal below.

Verify legacy property cleanup and resolve any saved Jira-mode lot customer conflicts before opening current reports or drafting notices. In Configure's **Lot customer conflicts**, the Jira administrator chooses **Review customer**, compares **Jira value**, **SQL value** and any **Earlier Jira value**, then chooses **Keep Jira value** or **Keep SQL value**. Review alone saves nothing. The choice also requires Browse and Edit on the mapped lot and rejects a changed conflict version; reload and review again rather than resubmitting an old choice. Follow the [populated upgrade procedure](../docs/release/manifest-truth.md#privacy-and-upgrade).

## Set up the lab and run the saved assessment

Use an empty Containment installation and the fictional sample. If you already started this fresh v3 setup, resume that same creation operation.

1. In Manage apps, open **Containment → Configure**. Select the disposable software space and the existing work-item and link types. Keep **Step change** as the saved policy. Select **Post as the app** for the evidence comment. Use the real target status for release, normally **Done** in a fresh space. Leave the optional settings blank for the main sample. For a separate settings rehearsal, **Additional release statuses (optional)** takes one existing status per line, up to 50; reinstall the gate after changing them. **Extra fit-for-use refusal statuses (optional)** takes one status per line, up to 50, and changes the fitness check, not the release gate. Settings changes make outstanding release approvals stale until a fresh hold is approved. Click **Save settings**. If either Save or Run guided setup reports "Settings changed in another tab. Reload before saving.", choose **Reload**, review the current settings and reapply the intended edit. Reload does not save the draft or resume the walkthrough.
2. Select **Mass chain v3 (recommended)** and click **Create sample lab**. Let setup finish. Create pauses once the evidence is ready; choose **Finish optional sample setup** to have the fictional technician hold **GP-26Q4**. Alternatively, after choosing the fields in step 1, click **Run guided setup**. It saves settings, creates the sample with its fictional hold, installs the release gate and verifies Jira's refusal on **GP-26Q4**, showing each step as Not started, In progress, Done or Stopped. It stops at the first step that needs attention, and on a shared, read-only or unresolved workflow it stops at the install with the app's workflow guidance without running the verification. Allow [TIME AFTER INSTALL TEST]. If interrupted, reopen Configure and use **Create sample lab** to resume. Verify that only one sample is created. If core readiness is pending, follow the displayed repair/retry message. [VERIFY LIVE]
3. Run **Self-test**. Check **App permissions**, **Software space**, **Issue links**, **Property write** and **SQL storage**, and check that 71 of 71 reference rows match. Resolve any core failures. Optional feature readiness is reported separately from the native investigation. **Rovo/MCP handlers** runs the app's own read-only `run_lookback` handler on the sample failure, not Rovo chat or MCP Connected apps. With a ready sample in Jira records mode, **Teamwork Graph** runs a browser probe as the current user. Linked results confirm only that caller's query; an empty answer is **not confirmed**, and an error or timeout needs attention. Neither proves tenant-wide access. Direct linked Jira evidence remains available. [VERIFY LIVE]
4. Click **Run sample look-back** and **Open failed calibration**, then open **Look-back**. Verify the REF-100G failure and saved 49 still conform, 8 now fail, 8 indeterminate. The sample has 71 measurements, 65 in scope and 16 requiring review. The shipped review list contains customers B and C. Under **Measurement timeline → Linked onset candidates**, select the July 14 asset-tag candidate to explore a hypothetical fault onset. If needed, enter `2026-07-14T09:00:00.000Z` in What-if. The preview leaves the saved result and approvals in place. Compare it with [the fixture numbers](../docs/numbers.md).

## Verify the actual release transition

1. In Configure, use **Install release gate** as a Jira administrator and verify **Containment release gate** on every transition to every configured release status, including additional statuses. If any listed status has no incoming transition, install and inspection refuse complete coverage and name the missing statuses; install changes nothing in that case. If prompted to set it up manually, add the validator in the workflow editor to each such transition and publish the workflow after checking its associations. The app cannot create a missing destination or safely configure a shared workflow automatically. Use an exclusive workflow in the disposable space. Run **Verify on held sample lot**, then Self-test: **Workflow protection** requires a recorded refusal on one transition, unchanged lot status and separately inspected current coverage of all configured release transitions. It does not attempt every transition. A post-transition revert is separate from validator enforcement and can fail if a return transition is unavailable. When the revert cannot verify approval or finds no return transition, it leaves the lot in place, adds the `asfound-release-unapproved` label and comments on the lot. [VERIFY LIVE]
2. After **Finish optional sample setup** or **Run guided setup**, **GP-26Q4** is held by the fictional technician. Open its mapped lot in Jira and try the release transition. Check for the Containment refusal. In a separate real hold rehearsal, check that the person who places a hold cannot approve it. [VERIFY LIVE]
3. If testing MCP enforcement, connect an authorized client to Atlassian's Jira MCP server. While Q4 is held and before anyone approves release, call `transitionJiraIssue` for the mapped lot work item and the configured release transition. Verify the same Containment refusal and unchanged Jira status history. A move followed by a revert is post-transition recovery. A tool or permission error leaves enforcement unproven. [Atlassian Jira MCP tools](https://developer.atlassian.com/cloud/rovo-mcp/guides/supported-tools/) [VERIFY LIVE]
4. As the authorized tester with no QA group configured, select **GP-26Q4** in the failed Calibration's **Look-back** lots table to open its Jira lot, then open that lot's **Look-back** panel and choose **Approve release** under the held source calibration. The failed Calibration's Look-back remains an alternative. Leave the lot unreleased until the amendment is saved and reviewed.

## Correct two recorded values

In **Lab → CSV import**, choose **Load corrected export** or use the two rows below as a UTF-8 CSV. Choose **Preview import** before saving.

```csv
id,instrumentId,at,value,lot
GP-BAL01-03,BAL-01,2026-06-25T09:00:00.000Z,100015,GP-26Q2
GP-BAL01-20,BAL-01,2026-10-22T09:00:00.000Z,100034,GP-26Q4
```

1. Check that the proposed swap retains the row identities, times and lots. Saved and proposed totals are each 49 still conform, 8 now fail, 8 indeterminate and 16 requiring review. GP-26Q2 moves from one result to zero; GP-26Q4 moves from seven to eight. B leaves the shipped review list and C remains. The preview leaves the saved record and hold unchanged.
2. Select **Import 2 measurements**, refresh the failed Calibration and run the saved look-back again if needed. Verify the updated customer list and attempt the same Jira transition. Confirm the prior approval is stale and Jira refuses release. Select **GP-26Q4** in the failed Calibration's **Look-back** lots table to open its Jira lot, then open that lot's **Look-back** panel, review its source evidence and use **Repair hold** under that source. The fictional technician holds the lot again. Choose **Approve release** there and verify that the Containment validator permits the transition. The failed Calibration remains an alternative route. On real evidence use separate people for the hold and approval. [VERIFY LIVE]
3. If testing customer notices, use the panel to create a draft for shipped lot **GP-26Q3** (customer C) and follow its Jira link. Verify the lot, evidence link and look-back hash. The draft's customer line names no customer: it says the name is held in protected Forge SQL for review in Look-back, where customer C is shown. Drafts are separate Jira work items and can remain after sample Reset.

For a separate multi-cause lot check, use **Hold**, **Repair hold** and **Approve release** per source in the lot panel. **Clear stale hold** is offered when the held source no longer flags the lot, not for Q4's still-flagged correction above. It checks the displayed revision, needs lot Edit and Add comments, refuses while any other flagging cause lacks current approval, and removes only that source's hold. No second person is required for clearance. Clear other stale holds separately; clearance never moves Jira status. The Calibration and lot panels show a plain-English opener and a read-only **Uncertainty advisory** when U′ exceeds the guard band or TUR is below 4:1; verdicts stay unchanged.

## Optional integrations

| Feature | Setup and check | Fallback |
| --- | --- | --- |
| Native Rovo | Ask the Forge agent about a permitted failed Calibration. Confirm its answer cites current, caller-visible evidence and makes no write. Self-test's handler row is not a chat check. [VERIFY LIVE] | Look-back and Lab. |
| Hypothetical check | Enter a hypothetical check in What-if and inspect the preview and its assumptions. Saved evidence stays unchanged. | Continue with the saved assessment. |
| MCP | In Atlassian Administration, an administrator opens **Apps → Sites → your site → Connected apps → Containment** and turns on the desired tools. In the external client, add `https://mcp.atlassian.com/forge/<appId>` using the UUID portion of the installed Forge app ID. Select your site in the OAuth consent flow. Pass the Calibration `issueId` to `run_lookback` as a string of digits. Call `explain_verdict` with that `issueId`, `hash` set to the returned `value.report.hash` and `lotId` set to `GP-26Q4`. For an imported case, use **Create Jira review** or **Check Jira review** to display its Jira review key in the case panel. Pass that key or `case:<caseId>:<calibrationId>` to `run_lookback`, then call `list_suspect_results` or `explain_verdict` with the same identifier and `hash` set to the returned `continuationHash`, adding a `lotId` from that case only for `explain_verdict`. `list_suspect_results` accepts `issueId`, an optional `hash` (required after the first page) and optional `offset`, not `lotId`. For `check_fit_for_use` on an imported case, pass `case:<caseId>:<instrumentId>` as the instrument. Verify the live result and visibility; the Self-test handler row does not check Connected apps. The separate Jira MCP enforcement check is in the [release transition sequence](#verify-the-actual-release-transition). [VERIFY LIVE] | Look-back and Lab. |
| Teamwork Graph | Run Self-test's browser probe with a ready sample in Jira records mode. An empty answer leaves access unconfirmed; Preview availability, consent and user access can differ. Open the failed Calibration's **Look-back → Measurement timeline → Linked onset candidates**. Verify any Graph candidates are labeled, then check their dates and source work items. [VERIFY LIVE] | Direct linked Jira evidence. |
| Realtime | In two tabs, save a permitted edit and check the other tab can refresh to current data. | Use the visible manual Refresh. |
| Impact record | Print, download HTML and attach separately. Attaching requires permission to create attachments on the Calibration. Review the file for context and confirmer information before sharing. | Printer/PDF or HTML download. |

## Release maintainer checks

Use approved staging and production environments and record candidate commit, installed version, times and sanitized pass/refusal evidence. Follow the [release checklist](../docs/release/checklist.md) for cloud lint, consent, non-contributor installation, outage, permission, recovery and release checks. Keep credentials, account IDs, tenant URLs and real work-item text out of evidence artifacts.

- Run fresh and resumed setup with restricted permissions and slow SQL. Verify no duplicate records after interrupted creation, stale editor revisions fail, and the sample Reset keeps unrelated Jira items and standalone drafts. Reset only the disposable sample using the confirmation shown by Configure. Check the [data-flow inventory](../docs/data-flows.md) for residual data.
- Verify zero remote runtime calls on fresh and populated native installations. Inspect minimal Jira properties and reconciliation of legacy notebook chunks, configuration and actor-bearing copies. Verify account reporting, erasure and cleanup retries with synthetic records before distribution.
- Confirm local gates and cloud results separately. Confirm core behavior with optional Rovo, external MCP, Graph and Realtime unavailable, with the actual validator where the claim requires it. Record optional features only after testing their separate prerequisites. The [release checklist](../docs/release/checklist.md) records the fallback for a shared workflow or missing second person and the criteria for final distribution.
````

# As-Found privacy policy

**Owner review draft.** Effective [OWNER: date]. The service operator is [OWNER: legal name and address]. Contact [OWNER: privacy contact] for data requests or [OWNER: support contact] for help. The operator is responsible for the privacy, security and integrity of the end-user data that the operator or As-Found processes.

## Information we use and why

As-Found uses Jira installation, space, work-item and user context to provide calibration look-back evidence. It processes settings and permissions, instruments and calibration chains, measurement values and timestamps, uncertainty and decision rules, lots, shipping status, customer identifiers or names, and context from relevant work items. It associates Atlassian account IDs with holds, approvals and historical confirmed evidence. These records support investigation, traceability, recovery, authorization and duplicate-write prevention. Customer notices are saved as Jira drafts for people to review and deliver.

This release uses Atlassian Forge and Jira, with optional native Rovo, Teamwork Graph and Atlassian MCP. Jira administrators control configuration and sample actions. The app stores protected configuration and actor state in Forge SQL. User-authorized Jira checks gate evidence access and mutations. App-authorized operations maintain the notebook, saved assessments and permitted evidence comments. The manifest includes permission to report personal data to Atlassian.

## What happens when you use a feature

- **Notebook and previews.** SQL holds settings, records, measurements, results and evidence. Mapped Jira work items support the investigation and workflow. Jira lot properties use a fixed customer marker, with the customer value retained in protected SQL. Assessment properties hold the evidence hash. The browser reads CSV text locally and sends parsed rows and the expected revision to Forge for comparison or saving. Amendment and What-if previews leave proposed evidence unsaved. Realtime sends a project-scoped change flag so browsers can reload authorized data.
- **Jira updates and comments.** Jira sends work-item update context to Forge, which checks whether it applies to the lab or a release check. Saved look-backs retain the calculated results and can post an app-owned summary according to the saved write-back mode. Comment recovery reads bodies, author IDs and visibility. Recovery preserves comments with restricted or unverified audiences and comments carrying links. Access to these comments follows the site's Jira permissions.
- **Linked evidence and Teamwork Graph.** The app reads relevant work-item titles, dates, descriptions, identifiers, links and app properties under the requesting user's Jira access before filtering. Optional Teamwork Graph queries linked items using work-item and site identifiers as the user. Forge checks Graph candidates against Jira access. Candidate lists are transient.
- **Holds, approval and notices.** SQL records initiating and approving account IDs, evidence identity and revision, and notice intent and text. Jira gets containment markers without holder or approver IDs, labels, links, permitted transitions, audit comments and notice drafts. Audit comments may mention people. The fictional sample technician uses an app marker. Release recovery can retain the issue/change identifier and prior status.
- **Native Rovo and MCP tools.** The native agent and skill use four read-only actions to check recorded refusal conditions, calculate a look-back, list suspect results and explain a measurement or lot. Inputs can contain calibration, instrument, lot or measurement identifiers. Replies can contain detailed results and customer/shipment evidence the user may access. Approved external MCP clients receive results under their own terms and retention rules. Native tools make no saved record or comment changes.
- **Hypothetical check and existing proposal.** A local What-if input supplies an exploratory check. Any separately supported structured Jira check proposal is reviewed and accepted through the Forge interface with permission, digest and revision checks. The native agent does not acquire a physical reading or generate a recorded bench proposal.
- **Impact record.** The browser combines results, lot and shipment information, hold state and authorized historical evidence, which can include context text and confirmer IDs. The downloaded HTML includes rendered evidence and underlying record data. Printing and downloading create copies at destinations you select. Optional attachment writes an HTML file to the Calibration as the current user under Jira's permissions.

## Where we store data and how long it remains

| Location | Data and lifecycle |
| --- | --- |
| Atlassian Forge SQL | Installation/site settings, sample and imported-case state, records, measurements, checks, current and historical assessments, evidence, account IDs, containment, posting and recovery records. General record expiry is absent. |
| Privacy account ledger | Tracked Atlassian account IDs, oldest retrieval time, next reporting time and pending account response state. Periodic reporting and account erasure are described below. |
| Jira | Mapped records, properties, links, comments, labels, workflow settings, notice drafts and attachments follow Jira's administrative lifecycle. SQL coordination uses boolean Jira app-property claims with hashed installation/time-slot keys. Later claims prune older keys. The self-test replaces its issue-property challenge with a fixed receipt after successful cleanup. |
| Sample labs and events | `mass-v3` is the recommended default and creates three fictional dated Jira work items for maintenance, asset tag and deviation. `mass-v2` remains selectable. Existing thermal sites retain their sample and its events. SQL holds setup progress and mappings. |
| Browser, clients and user copies | Page memory holds investigation state and unsaved inputs. Atlassian sessions and Rovo history, external MCP clients, clipboard, downloads, printers, attachments and sharing destinations have their own controls and retention. |

**Upgrade cleanup.** The native release reconciles former notebook exports, indexes and chunks and legacy evidence handoff copies on verified Jira items. Where a legacy Jira-mode lot has a different customer from the SQL record, the app keeps both values and the lot identity in protected SQL for authorized review before replacing the Jira field with a fixed marker. Current reports and notice drafts wait for the customer decision. The app reduces assessment properties to their hash and removes holder and approver IDs from containment properties. Reconciliation can require retries after interruption or permission failures. Verify completion and review residual properties before external distribution. Ordinary record and evidence access continues to require the caller's Jira permissions.

**Sample Reset.** An administrator can remove mapped sample work items and owned sample events. An interrupted Reset may require retry or verified manual cleanup. A completed Reset clears notebook records, measurements, checks, run results and regular containment, including imports and edits within the sample. Evidence text and confirmer IDs are removed for sample issues processed by deletion. If Jira cannot confirm deletion, protected SQL retains the original project and issue IDs so the app can retry privacy cleanup when access returns. Settings, some posting/release recovery records and standalone draft notices remain. Platform recovery copies, Jira history and user/client exports have their own lifecycles.

**Uninstall.** Atlassian soft-deletes Forge-hosted data and documents a 28-day retention window, with eligible recovery requests due within 21 days of uninstalling the original installation. Reinstalling starts a new installation and does not automatically restore earlier data. Jira work items, comments, workflow configuration, notices, attachments and user/client copies have separate lifecycles. Decide which records to export or remove before uninstalling. [Atlassian hosted storage lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/)

## Personal-data reporting and account erasure

The hourly scheduled worker inventories tracked Atlassian holders, signers and historical confirmers. It reports bounded batches using the oldest recorded retrieval time and persists the next reporting time from Atlassian's returned cycle period. Old account records without a known retrieval time receive a conservative historical timestamp. On an updated or closed account response, the app erases cached account references, invalidates affected approval and retains an unfinished non-personal hold requiring renewed authorization. Erasure scrubs visible app-owned Jira comment mentions and explicit account IDs from SQL confirmer and evidence-text rows. Interrupted work is retried. [Forge user privacy guidelines](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)

A person's name in a customer field or historical free text may have no matching Atlassian account identifier. Contact the operator to review those records, user-authored Jira content, history and copies held by other parties. Scheduled account handling cannot determine every person named in arbitrary text. [OWNER: verified request process, response timing, support identity verification and backup expiry]

## Recipients and storage countries

- **Atlassian** provides Jira, Forge SQL and functions, the browser bridge and Realtime, native Rovo, MCP and optional Teamwork Graph. [OWNER: actual Atlassian storage countries and applicable platform logging/retention for this release]
- **People and authorized clients** access Jira under your site's permissions, receive tool replies and obtain copies through export or sharing. [OWNER: confirm support tools, additional recipients, subprocessors and cross-border transfer information]
- **Prior-version service providers** may still retain data from earlier external-agent deployments. The native release removes calls to that service. Its former SQLite task identifiers, anchor references, digests, process state, logs and backups need a separately verified retirement and deletion process. [OWNER: applicable former provider names, countries, retained records, log/backup expiry and confirmed cleanup results]

## Access, correction and deletion requests

Contact [OWNER: privacy contact] with the Jira installation and the records or processing you want reviewed. Avoid credentials and unnecessary work-item content. The operator coordinates requests with your Jira administrator and applicable providers, including cases beyond the tracked Atlassian account lifecycle.

The operator will notify users and Atlassian of material changes to this policy. [OWNER: confirmed change-notice channel]

---

Before publication, confirm every bracketed fact against the deployed release. Verify scheduled reporting, account response handling, populated-upgrade property cleanup and residual data in staging. The [data-flow inventory](data-flows.md) records the implementation scope and the [release checklist](release/checklist.md) tracks agreement, support, privacy and live evidence.

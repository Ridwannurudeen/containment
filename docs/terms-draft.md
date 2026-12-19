# As-Found end-user terms

**Owner review draft.** Effective [OWNER: date]. The service provider is [OWNER: legal operator name and address]. Support is available at [OWNER: support contact and support policy URL]. The privacy policy is at [OWNER: public privacy policy URL].

## Using As-Found

As-Found is a Jira application for calibration investigations. It applies the selected calculation policy to recorded measurements, identifies results, lots and customers for review, and prepares investigation evidence. People with the appropriate Jira permissions can record holds, record second-person approval of current evidence, create Jira notice drafts and import case files for review. On transitions where it is installed, the release validator can refuse release of a lot flagged by the current saved assessment when current approval is missing. A separate post-transition check may attempt a revert, subject to the workflow transitions and permissions available.

Your organization is responsible for configuring the Jira space, permissions and release workflow, and for ensuring that users are authorized to enter, access and share its records. Use the fictional sample in a disposable space. Obtain any permissions needed for the measurements, customer names, work-item text, context, imported case files and other records you supply. Keep credentials and unsupported sensitive personal information out of those records. Follow the terms for Jira and any optional Rovo, Graph or MCP services you enable.

## Evidence and decisions

Results depend on the calibration chain, units, recorded values, uncertainties, shipment records and assumptions you provide. A change to underlying evidence can require renewed approval even if the totals stay the same. What-if and hypothetical check results describe exploratory scenarios. Saved reading corrections are a limited history (the newest 50 confirmed records per failed calibration) of what each edit changed and which approvals it made stale; they do not decide whether a change matters. Imported cases are records you supply, and their Jira review items carry no release or hold authority. A qualified person must review the source records and applicable procedures and decide whether to use equipment, release or recall a lot, or notify a customer. As-Found creates notice drafts in Jira for human review and delivery. The drafts do not name the customer; the customer name remains in protected Forge SQL.

## Your records and optional sharing

You retain your rights in your records. You authorize the operator to process them to provide, secure and support the service under the privacy policy. This release uses Atlassian Forge, Jira and optional native Rovo and Teamwork Graph services. Native Rovo and MCP actions read or compute caller-visible evidence and make no changes. Saving records, edits, imports, holds, approval and notice drafts uses the authorized Forge interface. Teamwork Graph queries run as the signed-in user and return only numeric candidate ids to the browser. Enable external MCP access only for clients your organization authorizes, and review their data handling before sending tool results to them. Downloaded or printed impact records can include customer names, confirmer account IDs and stored evidence; the shared Jira attachment omits stored evidence, confirmers and the private onset date. People who download, print, attach or share evidence are responsible for where those copies go and who can see them.

## Support and ending use

Contact support with the affected feature and a description of the problem. Use fictional examples or redact work-item content and identifiers unless a secure support channel has been agreed. Jira, Forge and optional Atlassian features can be unavailable. Verify that your organization can carry out its required quality procedures during interruption.

Your site administrator can stop use by disabling access or uninstalling the app. Before uninstalling, decide which evidence your organization needs to export or retain and which Jira artifacts it should remove. Uninstall, Sample Reset and account erasure requests have different effects, described in the privacy policy. Sample Reset removes the fictional sample's records, evidence, corrections and regular containment; it keeps settings, imported cases, case review items, standalone notice drafts, pending release guards and privacy ledger rows. Account erasure replaces stored account IDs in holds, approvals and correction records as described in the privacy policy and does not remove free-text names, user-authored Jira history or imported case content. The operator may suspend access when necessary to protect the service or comply with law. Statutory rights remain applicable.

## Owner decisions before publication

- Fill in the operator, effective date, support and privacy links. Confirm applicable law, jurisdiction, commercial terms if relevant, limitations, and the change and termination notice process before seeking agreement.
- Approve a versioned agreement path and verify it covers ordinary Jira users, administrators and in-scope optional entry points. Record the terms version and proof of agreement using an approved minimal record. Scope approvals, a displayed link and the listing alone do not establish end-user agreement. Verify renewal when the terms materially change. [Atlassian Developer Terms sections 9.2 to 9.5](https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/)

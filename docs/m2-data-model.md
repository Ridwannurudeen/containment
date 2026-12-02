# M2 data model: Jira lab notebook

Checkpoint 3, 2 December 2026. The checkpoint-2 arithmetic and fictional sample stay unchanged. No deployment or live Jira claim is made by this design.

## Records and links

An administrator chooses an existing **software** space and an existing non-subtask work-item type. No type, project or workflow is created. Each Instrument, Calibration and Lot is an ordinary item, with a versioned `asfound` entity property: `{version: 1, kind, sample: true, data}`. Domain ids stay stable independently of Jira ids. Validation rejects unknown versions/kinds, malformed numbers, dates and references. Calibration data retains as-found, expanded U, k, comparison load, link scale and adjustment/as-left observations. Measurement rows retain their original decision rule and guard band. Lot data contains its specification, customer, shipping state and instruments used. Interim checks remain separate observations.

Use an existing issue-link type chosen from the site's available types. Links run from Calibration to its Instrument and Standard instrument, and from Lot to each Instrument used. The property stores the intended references; reads verify those references against the links rather than guessing from titles. Jira is authoritative in normal mode. A dedicated sample label plus the initial property, sent in the create request, permits recovery after interrupted seeding. Never overwrite an existing edited sample on another Create click. Reset deletes only items whose validated property proves ownership by this sample.

## Forge SQL

Forge SQL is installation isolated. Every key also includes the trusted site id. Tables hold site settings (software space, existing item/link types, onset model and write-back mode), the sample record-to-issue mapping and fallback record JSON, measurements keyed by site/lot issue/domain row id, interim checks, look-back runs, and individual measurement verdicts keyed by site/calibration issue/run hash/row id. Runs retain the complete computed report; Calibration `asfound` properties get the hash, counts, lot/customer roll-ups and assumptions. SQL leases serialize seed/reset and look-back side effects; interrupted operations are recoverable. All values use bound parameters; migrations are named and repeatable. There are no foreign keys or assumed multi-statement transactions.

`ASFOUND_RECORDS=forge-storage` selects the documented fallback: full records stay in Forge SQL and only failed Calibrations and Lots are mirrored into Jira (customer notices belong to checkpoint 6). Measurement ownership uses the mirrored Lot issue. The selected storage mode is persisted with the sample so subsequent reads and resets agree. Credentials and personal author ids never enter these tables.

## Execution and sharing

Move the single engine, its exported types and units into `app/shared/`; share the fictional sample generator as well. Both backends import that source. Explicit `.ts` imports plus TypeScript's verified `rewriteRelativeImportExtensions` address the installed Forge bundler's inability to resolve the old internal `.js` import against TypeScript sources. Remote compiler output paths and its launch scripts/service command change together. Preserve SHA-256, canonicalization, arithmetic and report semantics. Parity tests compare the Forge entry against the actual remote store using identical ordered input under all three models.

`avi:jira:updated:issue` reloads the configured Calibration and runs when its current status is `Failed` or its property says `fail`. It does not depend on the agent or credits. Ignore unrelated spaces/items; never trust event payload data as the record. A scheduled reconciliation also reads mapped calibrations, because external property-only PUTs do not have a supported Forge event. An owned failure action can invoke the same service immediately. Duplicate events and retries reuse the run hash, stored verdicts and the one summary comment, whose marker allows recovery after a comment was posted but before SQL acknowledgement.

The remote agent continues to import the same engine. Its full Jira-read/durable-task replacement is checkpoint 4; checkpoint 3 must not claim that migration is finished. Assignment also generates the Jira issue update handled by the Forge door. The live checklist must verify the combined assignment path and distinguish the existing agent conversation from the Forge result.

## Admin surface and permissions

One Custom UI `jira:adminPage`, `useAsConfig: true`: software-space selection, existing type selection, onset model, write-back mode, Create sample lab and Reset sample lab. Reset requires an explicit confirmation in the page and a fresh server-side Jira `ADMINISTER` check, as do all admin calls. Use the existing `read:jira-work` and `write:jira-work` scopes. Add `storage:app` only if the installed SQL SDK/linter requires it. No configuration/project-management scopes. The SQL module itself requires an installation upgrade/re-consent, even without additional scopes.

The visual direction is Jira-native operation: one left-aligned form, restrained blue actions, labelled fields, wrapping results, no marketing shell, no external fonts and no decorative motion. Light/dark semantic colors, visible keyboard focus, pending/empty/error states and 320/375px reflow are required. No existing UI or animation is removed. This note and the owner's instruction authorize implementation without another design review pause.

## Verification and live boundary

Before each commit: remote tests, TypeScript and local simulation; Forge tests/build; shared parity; manifest YAML/schema and client-side lint. **forge lint deferred** by the owner: the logged-in CLI account is not a contributor. Never log in, change settings, inspect credentials or retry cloud lint. Mock Jira/SQL tests cover schema versions, retries, concurrent seeding, reset authorization, trigger filtering, per-site isolation and idempotent write-back. `scripts/verify-site.md` supplies the five-minute post-deploy check for real create/link/property/SQL/app-comment behavior and the fallback. No network request to a Jira site or the VPS is permitted in this run.

Verified references: [Forge SQL](https://developer.atlassian.com/platform/forge/storage-reference/sql/), [Jira events](https://developer.atlassian.com/platform/forge/events-reference/jira/), [unsupported property events](https://developer.atlassian.com/platform/adopting-forge-from-connect/connect-forge-equivalences/connect-forge-capabilities-notavailable/), [admin page](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-admin-page/). Exact new package versions and licences will be recorded from installed artifacts in the report.

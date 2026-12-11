# R12 item 2, lane C: impact assessment record

Scope: agreed plan section 3, R12 item 2: "Impact assessment record (C):
printable, evidence hash, no egress; attached to the Calibration item only if
that call passes the offline permission check [memory]." Section 6 lists the
attachment scope as a [memory] platform assumption to be settled in the lane's
design note. This note is committed before code. Optional item: it is proven on
a fresh site by Sun 13 Dec or removed in one revert (see "Removal").

## What the record is

A printable view of the panel's current look-back, built only from data the
panel already holds (`PanelData`) plus the complete stored evidence texts:

- the failure: instrument, date, as-found ± U, k and its date source;
- the saved onset model (plain name and engine name) and every assumption;
- overall counts under the saved model, the window (exposure from/to per
  instrument path) and the look-back evidence hash (`report.hash`);
- per-lot verdicts with measurement counts and the engine's onset statement;
- held lots and customers with their lots;
- second-person approval state per held lot (held, awaiting or recorded);
- the complete stored evidence: computed text, remote inputs and confirmers;
- the line "Computed evidence; disposition by a qualified person."

The record sits below the stored evidence on the Calibration item's panel, in
a closed "Show the record" disclosure; its markup is rendered only while open
(Print and Download open it first), so the panel's existing content is not
duplicated. The module helper is `impact-record.ts`, not `impact.ts`: on a
case-insensitive file system `impact.ts` and `Impact.tsx` compile to the same
`Impact.js`.

Wording follows plan section 5: "second-person approval", "evidence hash",
counts with their onset model. The record never says signed, compliant,
certified, validated, tamper-evident, immutable or recall.

## Evidence hash

`ui/src/impact-record.ts` builds one versioned object
`{format: "asfound-impact-record/1", report, holds, evidence}` and hashes its
canonical serialization with SHA-256 (Web Crypto `crypto.subtle.digest`, in
the browser and in Node 24 alike). The canonical form is the engine's: JSON
with sorted keys and undefined members dropped. `shared/engine.ts` cannot be
imported at runtime by the UI because it imports `node:crypto`, so `impact-record.ts`
carries the same function and a test proves it matches `canonical` from the
engine byte for byte.

- `report` is the saved-policy `LookBackReport` exactly as the panel received it.
- `holds` is the containment view per lot, sorted by lot id.
- `evidence` is every stored run, sorted by hash, with complete texts: a
  shortened computed text or input is first loaded in full through the
  existing `storedEvidence` resolver (`loadEvidence`). Inputs are sorted by
  canonical form and confirmers by id, so storage order never changes the hash.
  The panel-only `shortened` markers are not part of the hashed form.
- If any complete text fails to load, the record shows no hash and offers no
  download or attach; it never hashes a prefix.
- No timestamp, locale-formatted value or render state is hashed. The same
  stored evidence always gives the same hex; any one-character change gives a
  different one.

The record labels it "Record evidence hash (SHA-256)" and keeps the engine's
value as "Look-back evidence hash", so two different values never share a name.

## No egress

The record uses the app's own bundled CSS (system fonts, no `url()`), and the
download is one self-contained HTML document with inline styles and no
scripts, links, images or fonts. `window.print()` uses `@media print` rules that
show only the record. Nothing calls a network API except the optional attach
below, which goes to the host Jira through the Forge bridge. A test asserts
that the downloaded HTML and the record's source contain no `http:`/`https:`
URL, `<script`, `<link`, `<img`, `@import` or `url(`.

Forge Custom UI iframes carry `allow-downloads` ("Allows downloads to be
started via a user gesture") and `allow-modals`, applied by default
([Custom UI iframe](https://developer.atlassian.com/platform/forge/custom-ui/iframe/),
read 11 Dec 2026). The HTML standard blocks `print()` in a sandbox without
`allow-modals`, so print and download need no manifest change. Both are
owner fresh-site checks.

## Attach: primary sources and the offline permission check

From the official Jira OpenAPI document
(`https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json`,
retrieved 11 Dec 2026, SHA-256
`1b096ebdfd17fffde4a81546906c45d7809ce621ad8b74ea874dc38b615eccf7`),
operation `addAttachment`, `POST /rest/api/3/issue/{issueIdOrKey}/attachments`:

- current OAuth 2.0 scope `write:jira-work` (beta granular:
  `read:user:jira`, `write:attachment:jira`, `read:attachment:jira`,
  `read:avatar:jira`). The manifest already has `write:jira-work`: **no new scope**;
- "Browse Projects and Create attachments project permission for the project
  that the issue is in", plus issue-level security where configured;
- multipart field `file`; header `X-Atlassian-Token: no-check`;
- 403 "the user does not have the necessary permission"; 404 not found or not
  visible; 413 size, count or per-issue limits.

Forge bridge `requestJira` (installed `@forge/bridge` 7.4.0,
`out/fetch/fetch.js`) sends a `FormData` body as multipart, carrying the
field named exactly `file`, and sets `X-Atlassian-Token: no-check` when absent.
Atlassian's
[bridge requestJira page](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestJira/)
says front-end calls "always run with the permissions of the current user" and
fail with 403 when the user lacks the operation's Jira permissions, even with
correct scopes.

**Offline permission check.** `npm run check:manifest` runs Forge's own
permission linter against `scripts/jira-openapi.json` with no network access.
The linter visits every `requestJira(...)` call in `ui/src`, but it silently
skips a path that is absent from the snapshot, so today an attach call would
pass unchecked. The attach commit therefore adds `addAttachment`'s official
`operationId`, `security` and `x-atlassian-oauth2-scopes` to the snapshot
(with provenance), and the design is proven by a negative run: with the
snapshot's scope for that path changed to one the manifest lacks, the
offline check must fail on the attach line. A test also asserts that the
snapshot names `write:jira-work` for the call and that the manifest declares it.

**Runtime.** Attach runs as the user: first `GET /rest/api/3/mypermissions`
for `BROWSE_PROJECTS` and `CREATE_ATTACHMENTS` on the panel's issue (already in
the snapshot, `read:jira-work`), then the POST. A missing permission, a 403 or
any other failure leaves print and download in place with a plain message;
nothing retries. The issue id comes only from the trusted Forge context
(`view.getContext()`), never from page data. Only after a 2xx is
"Attached to this work item" shown. Attach is a separate commit; if a fresh
site disproves it, that commit alone is reverted and print/download remain.

## Files

- New: `forge/ui/src/impact-record.ts`, `forge/ui/src/Impact.tsx`,
  `forge/ui/test/r12-impact.test.tsx`.
- Hooks: one render line and one prop in `forge/ui/src/Panel.tsx`; a print and
  record block in `forge/ui/src/styles.css`. Attach commit only: an optional
  `attachRecord` member in `client.ts`, its implementation in `bridge.ts`, one
  prop in `App.tsx`, and the snapshot entry in `forge/scripts/jira-openapi.json`.
- No manifest, scope, dependency, backend, engine or remote change.

## Tests first

Failing before code: hash determinism (same evidence in any order gives one
pinned hex, recomputed independently with `node:crypto`), sensitivity (one
character in a confirmer, an input or the report changes it), parity of the
local canonical form with the engine's, shortened evidence loaded in full
before hashing and no hash after a failed load, the rendered record's contents
and banned words, no egress in the download and sources, and the attach paths:
permission denied (missing `CREATE_ATTACHMENTS`, and a 403) keeps print and
download with a message, success posts one `file` field to the panel's issue.

## Review fixes (R12-2)

- **Unit in the hashed data.** The record is `{format, report, unit,
holds, evidence}`; the article renders only from the hashed record, never
  from live panel props, so every shown figure is covered by the hash.
- **Verifiable from the file alone.** The downloaded or attached HTML ends
  with the canonical JSON in an escaped `<pre class="canonical">` and the
  recipe: the record evidence hash is the SHA-256 of the UTF-8 text of that
  JSON, exactly as shown. A test recomputes it from the file.
- **State at a moment.** The hash covers the look-back, containment and
  second-person approval state and the stored evidence as they were when the
  record was made; the record says so and is not timestamped. Recording an
  approval later gives a new record and a new hash.
- **No stale file.** Print, download and attach wait until the hash was made
  from the current panel inputs; the file is built only from that record.
- **Downloaded document CSP.** `<meta http-equiv="Content-Security-Policy"
content="default-src 'none'; style-src 'unsafe-inline'">`.
- **No duplicate attach.** The file name carries the full record evidence
  hash. Before the POST, attach reads `GET /rest/api/3/issue/{id}?fields=attachment`
  (already in the snapshot, `read:jira-work`; `Attachment.filename` in the
  official OpenAPI) and refuses when a file of that name exists. The button
  stays disabled after a success.
- **Size bound.** Attach refuses a file over 10 MiB (`MAX_RECORD_BYTES`, our
  bound) before any request; Jira's own limit may be lower and its 413 gets a
  plain message.

## Removal

Revert the R12-impact commits in reverse order (attach first). Together they
only add the files above and the listed hook lines, so the revert leaves the
panel as it was at `23e6eaa`. `docs/r-report.md` records the exact commits.

**forge lint deferred.** No cloud lint, login, deploy, push, live test, VPS or
Marketplace action.

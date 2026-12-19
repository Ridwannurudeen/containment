# Judge rehearsal script

`rehearse.mjs` drives the seven steps of [the judge guide](../../docs/release/judge-guide.md) in a headed Chrome window. It is meant for the owner to run during Install Test 1 against their own authorized test Jira site, using the fictional `mass-v3` sample in an isolated disposable space.

The script was built and unit tested offline. It was not run against any Jira, Confluence or Atlassian host while it was written.

## What it does and does not do

- It opens a real, headed browser using an already signed-in browser profile. It never types credentials anywhere.
- If a login page appears, it stops and tells you to sign in manually in the open window. It waits up to `REHEARSAL_LOGIN_WAIT_SECONDS` (default 240) for you to finish, then exits with a clear error.
- It only navigates on the host in `REHEARSAL_SITE`. Any other host stops the run.
- It never logs a URL host in full. Logs and summaries show only the first label of the host, masked (for example `ac*******`). The raw host is redacted from error text too.
- It reads visible text only. It does not call Jira or Atlassian APIs itself and sends nothing anywhere.

## What it changes in Jira

The script performs the same writes the judge guide asks a judge to make, on the fictional sample only:

1. **Configure**: picks the space and work-item type, keeps the **Step change** policy, sets **Post as the app** and the release status (default **Done**), runs **Check release workflow**, **Prepare hero walkthrough** (saves settings, creates the sample with the fictional technician hold on GP-26Q4, installs the release gate, verifies Jira's refusal), then **Self-test**.
2. **Draft Customer B's notice**: opens the failed calibration's Look-back, clicks **Review containment** and **Draft notice** on GP-26Q2, opens the draft Jira work item to check its text, leaves it unsent. It also exercises the optional **Test yourself** disclosure if present.
3. **Approve the original hold**: opens GP-26Q4 in Jira, attempts the release transition (expects a refusal), then chooses **Approve release** under the held source calibration. The lot stays unreleased.
4. **Correct two values**: **Edit lab** -> **CSV import** -> **Load corrected export** -> **Preview import** -> **Import 2 measurements** -> **Return to failed calibration**.
5. **Verify the refusal and withdraw the draft**: attempts the release transition again on the stale approval (expects a refusal), opens the obsolete draft, chooses **Withdraw draft**, reopens the withdrawn draft, and opens the Impact record.
6. **Re-hold, approve and release**: chooses **Repair hold**, then **Approve release**, then completes the real Jira release transition so GP-26Q4 moves to the release status.
7. **Preview 14 July**: clicks the 14 July asset-tag marker in **Linked onset candidates**, reads the preview counts (Requiring review 16 to 11; 54 still conform, 4 now fail, 7 indeterminate) and fails the step if any figure differs, chooses **Clear preview**, and checks the withdrawn draft and the released status are still recorded.

It does not send the notice, reset or delete the sample, change workflows, or touch any other work items. After a run the sample is left corrected, the draft withdrawn and GP-26Q4 released. Use a fresh install or **Reset sample lab** before running it again.

## Prerequisites

- Node.js 24 (the same version the rest of the repository uses).
- Google Chrome installed. The script defaults to `REHEARSAL_CHANNEL=chrome` and uses your installed Chrome through Playwright's channel option.
- A Playwright library. At this candidate commit `playwright` and `playwright-core` are not in `forge/node_modules` or `bench-bridge/node_modules`, so install `playwright-core` locally. From the repository root:

  ```powershell
  cd scripts\judge-rehearsal
  npm install --no-save playwright-core
  ```

  npm installs into the folder of the nearest `package.json`, which is `scripts/package.json`, so the package lands in `scripts/node_modules` (gitignored by the root `node_modules/` rule). `--no-save` leaves `scripts/package.json` unchanged. `rehearse.mjs` still finds it, because Node looks up `scripts/judge-rehearsal/node_modules` and then `scripts/node_modules`.

- `npx playwright-core install chromium` (run in `scripts\judge-rehearsal` after the install above) is an owner step only if you set `REHEARSAL_CHANNEL=chromium` (Playwright's bundled browser) instead of using installed Chrome. Use `playwright-core` here, not `playwright`: `playwright-core` has no `playwright` command, so `npx playwright` would download a separate package whose browser build may not match. The script does not run it for you.
- A dedicated browser profile directory that is signed in to your test site. Do not point the script at your everyday Chrome profile while Chrome is open; use a separate folder:

  ```powershell
  $env:REHEARSAL_PROFILE_DIR = "$env:USERPROFILE\asfound-rehearsal-profile"
  New-Item -ItemType Directory -Force $env:REHEARSAL_PROFILE_DIR | Out-Null
  & "C:\Program Files\Google\Chrome\Application\chrome.exe" "--user-data-dir=$env:REHEARSAL_PROFILE_DIR" "https://your-test-site.example"
  ```

  Sign in to your test site in that window, check the As-Found app is installed on a disposable isolated space, then close every Chrome window that uses that profile folder before running the rehearsal.

## Environment variables

| Variable | Required | Meaning |
| --- | --- | --- |
| `REHEARSAL_PROFILE_DIR` | yes | Path to the signed-in browser profile directory. Must exist. |
| `REHEARSAL_SITE` | yes | Site URL, for example `https://your-test-site.example`. Only its origin and host are used; the full host is never logged. |
| `REHEARSAL_CONFIGURE_URL` | yes (or `routes.configurePath` in `selectors.mjs`) | Full URL of the As-Found Configure page on that site. Open Jira Settings > Apps > Manage apps > As-Found > Configure and copy the address bar URL. Must be on the same host as `REHEARSAL_SITE`. |
| `REHEARSAL_PROJECT` | when the site lists more than one software space | Space key or name fragment to pick in Configure, for example `LAB` or `Quality`. |
| `REHEARSAL_ISSUE_TYPE` | no | Work-item type name fragment. Left unset, the page keeps its preferred choice (normally Task). |
| `REHEARSAL_RELEASE_STATUS` | no | Release status to use. Default `Done`. |
| `REHEARSAL_CHANNEL` | no | `chrome` (default, installed Chrome) or `chromium` (bundled Playwright browser after `npx playwright-core install chromium`). |
| `REHEARSAL_ACTION_TIMEOUT_MS` | no | Per-control timeout. Default 20000. |
| `REHEARSAL_LOAD_TIMEOUT_MS` | no | Page and panel load timeout. Default 45000. |
| `REHEARSAL_CONFIGURE_TIMEOUT_MS` | no | Configure page load timeout. Default 120000. |
| `REHEARSAL_PREPARE_TIMEOUT_MS` | no | **Prepare hero walkthrough** timeout. Default 240000. |
| `REHEARSAL_SELFTEST_TIMEOUT_MS` | no | **Self-test** timeout. Default 120000. |
| `REHEARSAL_TRANSITION_TIMEOUT_MS` | no | Release transition observation timeout. Default 20000. |
| `REHEARSAL_LOGIN_WAIT_SECONDS` | no | How long to wait for manual sign-in if a login page appears. Default 240. |

## Owner run steps (PowerShell)

From the repository root:

```powershell
cd scripts\judge-rehearsal

# Once, if playwright-core is not already available:
npm install --no-save playwright-core

$env:REHEARSAL_PROFILE_DIR   = "$env:USERPROFILE\asfound-rehearsal-profile"
$env:REHEARSAL_SITE         = "https://your-test-site.example"
$env:REHEARSAL_CONFIGURE_URL = "https://your-test-site.example/<path to the As-Found Configure page>"
$env:REHEARSAL_PROJECT      = "LAB"

node rehearse.mjs
```

From the repository root the last line is `node scripts/judge-rehearsal/rehearse.mjs`. `node rehearse.mjs --help` prints the variable list.

Exit codes: `0` when the summary outcome is PASS (all seven steps and all expected outcomes PASS, no fatal error); `1` otherwise; `2` configuration or usage problem (nothing was opened).

## Output

Each run writes to `scripts/judge-rehearsal/out/<timestamp>/` (gitignored):

- `summary.md`: start here. Overall PASS or FAIL, a table with PASS/FAIL per step (elapsed time, Jira status, evidence hash, counts, screenshot), the expected-outcomes table, every refusal observed, and per-step check details.
- `summary.json`: the same data, machine readable, including the candidate commit (`git rev-parse HEAD`).
- `run.log`: scrubbed log lines (masked host only).
- `NN-*.png`: screenshots taken at each step, for example `01-configure-ready.png`, `02-draft.png` (the draft work item tab), `03-refusal-initial.png` (taken before the lot page is reloaded, so a Jira refusal flag is still on screen), `04-preview.png`, `05-withdrawn-draft.png`, `05-impact-record.png`, `06-release-attempt.png`, `07-preview-july14.png`.

### Privacy: review `out/` before sharing it

The `out/` folder can identify you and your site. Review it before you share it, attach it to anything or copy it off this machine.

- Screenshots are full-page captures of Jira and cannot be redacted by the script. They can show your avatar and display name, the site name, space names, work-item keys, reporter and assignee fields. Crop or blur them before sharing. The error screenshot is skipped when the tab shows a login page or has left the site host, because it could show your account email.
- `summary.json`, `summary.md` and `run.log` can contain space names (the Configure choices note and the `REHEARSAL_PROJECT` mismatch error list every space), panel text, work-item keys and Jira page lines.
- The raw site host is removed from every string in `summary.json` and `summary.md` (refusal messages and every check's observed values included) and from every `run.log` line, and replaced with the masked label. Other identifying text is not removed.
- The sample customer names are fictional, from the app's sample lab.

Per step the script records elapsed time, the visible counts (71 measurements, 65 in scope, 49 conform / 8 fail / 8 indeterminate, 16 needing review, the per-lot changes and the 14 July 54 / 4 / 7 preview), the Jira release status read from the lot panel's own "Jira status ..." line, and the evidence hash and revision shown. When a status is not visible in that step the summary shows the last status observed earlier and marks it as such.

### Refusal classification

During a release attempt the script reads only Jira's own page text: every frame is read in one in-page call that returns nothing for the app's own frames (the notebook, its loading shell and the Configure page) and for frames on another host. Only lines that were not on the page before the click count. Each new line is classified in this order, and a line matching an earlier class is that class:

- `validator-error`: "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval." (`forge/src/index.ts:1411-1417`). The gate hit an internal error, timeout or permission failure. Jira did refuse, but not on the evidence, so it never passes a refusal check.
- `permission`: Jira permission wording, for example "You do not have permission...", "403 Forbidden", "Access denied".
- `timeout`: timeout or network wording, for example "timed out", "Gateway Timeout", `net::ERR_...`.
- `validator-setup-check`: the gate sentence followed by " Verification reference <ref>." (`forge/src/containment.ts:274-275`). This form comes from the Prepare hero walkthrough setup probe on the sample lot, not from proof of the release gate, so it never passes a refusal check.
- `validator`: the full release gate errorMessage, "Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person." (`forge/src/containment.ts:69-70`, returned by `forge/src/index.ts:1409`), as the whole line or after a short Jira prefix of up to 80 characters followed by ": " or ". " (for example "Error: "). Trailing text, a longer quoted lead-in or a sentence that follows one of the earlier classes on the same line is not a validator refusal. The bare "Release requirements are outstanding." line in the lot panel (`forge/ui/src/Panel.tsx:1503`), the "Second-person approval recorded for lot ..." comment (`forge/src/containment.ts:1781-1785`), Rovo's "Release is refused for lot ..." summaries and the "As-Found release gate" module name are not refusals.
- `other` or `none`: not a recognised refusal; the step FAILs and the observed text is saved in the summary.

A `validator-error`, permission, timeout or `validator-setup-check` line outranks a validator line, whether it is on its own line or on the same line, so a refusal check never passes while one of them is also on the page. After the first refusal signal appears, the script waits about 1.5 s and reads the page once more before taking its screenshot and reloading, so a second flag that renders a moment later is collected too. Every signal seen is listed in the check's `signals`. The script always reloads the lot page and reads the Jira status before deciding: a lot that reached the release status counts as released, and a refusal check passes only when both status reads are real, equal and not the release status.

## Adjusting selectors

All selectors live in `selectors.mjs`; each app entry has a comment naming the source file and line it came from. The bottom `jira` group is Jira's own page chrome, which is not part of this repository. If the first run cannot find a Jira control, the error names the group to edit:

- `selectors.jira.statusButton`: the control that opens the status/transition menu on the lot issue. **Verify live at Install Test 1.**
- `selectors.jira.currentStatusButton(status)`: fallback openers named by the current status read from the lot panel: an exact name, then any button whose name starts with the status. **Verify live at Install Test 1.**
- `selectors.jira.transitionTarget(status)`: the menu entry for the release status.
- `selectors.jira.confirmTransition(status)`: the confirm button, searched only inside the transition dialog Jira opens (`selectors.jira.dialog`).
- `selectors.jira.revealCalibrationPanel`: used only if the Look-back panel does not appear on the failed calibration issue by itself.
- `selectors.jira.revealLotContext`: used only if the Lot panel does not appear on the lot issue by itself (the As-Found context lozenge).

After changing a selector, re-run against a fresh sample or after Reset sample lab.

## Optional checks and warnings

- `test_yourself_optional` (step 2): opens **Test yourself**, picks the first option in each card, reveals the three engine answers and chooses **Reset challenge**. A miss here is a warning, not a step failure.
- `withdrawn_label` (step 5): looks for `asfound-notice-withdrawn` in the withdrawn draft's visible issue page text. If Jira hides labels in your issue view, the check reports a warning; confirm the label manually. Withdrawal itself is still verified by the panel moving from **Open obsolete draft** to **Open withdrawn draft** and the text being kept.

## Offline unit test

The pure parts (summary building, refusal classification, transition decisions, host masking and redaction, expectation comparison, text parsers) have an offline test that needs no browser. Run it from the repository root, using the file form (on Node 24 the directory form `node --test scripts/judge-rehearsal/` fails with MODULE_NOT_FOUND):

```powershell
node --test scripts/judge-rehearsal/rehearsal.test.mjs
```

## Known limits

- This lane ran only offline. The Jira chrome selectors (status opener and its current-status fallback, transition target, dialog and confirm button), panel reveal controls, the layout of Jira's refusal flag around the validator message, the new-tab draft screenshots and the app-frame detection are unverified live. The summary records exactly what was seen so the owner can adjust `selectors.mjs` and re-run.
- The script drives the main walkthrough only. Optional integrations (Rovo, MCP, Teamwork Graph) and the separate saved-onset exercise are not driven.
- The script expects a fresh, ready installation where **Prepare hero walkthrough** creates the sample. If a sample already exists, use **Reset sample lab** or a fresh install first.

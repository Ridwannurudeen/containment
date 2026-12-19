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
7. **Preview 14 July**: clicks the 14 July asset-tag marker in **Linked onset candidates**, reads the preview counts, chooses **Clear preview**, and checks the withdrawn draft and the released status are still recorded.

It does not send the notice, reset or delete the sample, change workflows, or touch any other work items. After a run the sample is left corrected, the draft withdrawn and GP-26Q4 released. Use a fresh install or **Reset sample lab** before running it again.

## Prerequisites

- Node.js 24 (the same version the rest of the repository uses).
- Google Chrome installed. The script defaults to `REHEARSAL_CHANNEL=chrome` and uses your installed Chrome through Playwright's channel option.
- A Playwright library. At this candidate commit `playwright` and `playwright-core` are not in `forge/node_modules` or `bench-bridge/node_modules`, so install `playwright-core` locally (it is gitignored):

  ```powershell
  cd C:\Users\gudma\OneDrive\Desktop\GITHUB-FILES\codegeist-2026\app-w3-judge-rehearsal\scripts\judge-rehearsal
  npm install --no-save playwright-core
  ```

- `npx playwright install chromium` is an owner step only if you set `REHEARSAL_CHANNEL=chromium` (Playwright's bundled browser) instead of using installed Chrome. The script does not run it for you.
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
| `REHEARSAL_CHANNEL` | no | `chrome` (default, installed Chrome) or `chromium` (bundled Playwright browser after `npx playwright install chromium`). |
| `REHEARSAL_ACTION_TIMEOUT_MS` | no | Per-control timeout. Default 20000. |
| `REHEARSAL_LOAD_TIMEOUT_MS` | no | Page and panel load timeout. Default 45000. |
| `REHEARSAL_CONFIGURE_TIMEOUT_MS` | no | Configure page load timeout. Default 120000. |
| `REHEARSAL_PREPARE_TIMEOUT_MS` | no | **Prepare hero walkthrough** timeout. Default 240000. |
| `REHEARSAL_SELFTEST_TIMEOUT_MS` | no | **Self-test** timeout. Default 120000. |
| `REHEARSAL_TRANSITION_TIMEOUT_MS` | no | Release transition observation timeout. Default 20000. |
| `REHEARSAL_LOGIN_WAIT_SECONDS` | no | How long to wait for manual sign-in if a login page appears. Default 240. |

## Owner run steps (PowerShell)

```powershell
cd C:\Users\gudma\OneDrive\Desktop\GITHUB-FILES\codegeist-2026\app-w3-judge-rehearsal\scripts\judge-rehearsal

# Once, if playwright-core is not already available:
npm install --no-save playwright-core

$env:REHEARSAL_PROFILE_DIR   = "$env:USERPROFILE\asfound-rehearsal-profile"
$env:REHEARSAL_SITE         = "https://your-test-site.example"
$env:REHEARSAL_CONFIGURE_URL = "https://your-test-site.example/<path to the As-Found Configure page>"
$env:REHEARSAL_PROJECT      = "LAB"

node rehearse.mjs
```

From the repository root the last line is `node scripts/judge-rehearsal/rehearse.mjs`. `node rehearse.mjs --help` prints the variable list.

Exit codes: `0` all seven steps and all expected outcomes PASS; `1` a step failed or errored; `2` configuration or usage problem (nothing was opened).

## Output

Each run writes to `scripts/judge-rehearsal/out/<timestamp>/` (gitignored):

- `summary.md`: start here. Overall PASS or FAIL, a table with PASS/FAIL per step (elapsed time, Jira status, evidence hash, counts, screenshot), the expected-outcomes table, every refusal observed, and per-step check details.
- `summary.json`: the same data, machine readable, including the candidate commit (`git rev-parse HEAD`).
- `run.log`: scrubbed log lines (masked host only).
- `NN-*.png`: screenshots taken at each step, for example `01-configure-ready.png`, `03-refusal-initial.png`, `04-preview.png`, `05-impact-record.png`, `07-preview-july14.png`.

Per step the script records elapsed time, the visible counts (71 measurements, 65 in scope, 49 conform / 8 fail / 8 indeterminate, 16 needing review, the per-lot changes and the 14 July 54 / 4 / 7 preview), the Jira release status read from the lot panel's own "Jira status ..." line, and the evidence hash and revision shown. When a status is not visible in that step the summary shows the last status observed earlier and marks it as such.

### Refusal classification

Every refusal message seen on the Jira page during a release attempt is classified by its visible text:

- `validator`: the As-Found release gate refused. Recognised by the app's own refusal wording from `forge/src/containment.ts` and `forge/src/actions.ts`, for example "Release requirements are outstanding...", "Release is refused for lot...", "The release gate could not verify current evidence...".
- `permission`: Jira permission wording, for example "You do not have permission...", "403 Forbidden", "Access denied". A permission error does not pass a refusal check.
- `timeout`: timeout or network wording, for example "timed out", "Gateway Timeout", `net::ERR_...`. A timeout does not pass a refusal check.
- `other` or `none`: not a recognised refusal; the step FAILs and the observed text is saved in the summary.

## Adjusting selectors

All selectors live in `selectors.mjs`; each app entry has a comment naming the source file and line it came from. The bottom `jira` group is Jira's own page chrome, which is not part of this repository. If the first run cannot find a Jira control, the error names the group to edit:

- `selectors.jira.statusButton`: the control that opens the status/transition menu on the lot issue. The script also appends the current status text (read from the lot panel) as a button candidate.
- `selectors.jira.transitionTarget(status)`: the menu entry for the release status.
- `selectors.jira.confirmTransition(status)`: the confirm button if Jira opens a transition dialog.
- `selectors.jira.revealCalibrationPanel`: used only if the Look-back panel does not appear on the failed calibration issue by itself.
- `selectors.jira.revealLotContext`: used only if the Lot panel does not appear on the lot issue by itself (the As-Found context lozenge).

After changing a selector, re-run against a fresh sample or after Reset sample lab.

## Optional checks and warnings

- `test_yourself_optional` (step 2): opens **Test yourself**, picks the first option in each card, reveals the three engine answers and chooses **Reset challenge**. A miss here is a warning, not a step failure.
- `withdrawn_label` (step 5): looks for `asfound-notice-withdrawn` in the withdrawn draft's visible issue page text. If Jira hides labels in your issue view, the check reports a warning; confirm the label manually. Withdrawal itself is still verified by the panel moving from **Open obsolete draft** to **Open withdrawn draft** and the text being kept.

## Offline unit test

The pure parts (summary building, refusal classification, host masking, expectation comparison, text parsers) have an offline test that needs no browser:

```powershell
node --test scripts/judge-rehearsal/rehearsal.test.mjs
```

## Known limits

- This lane ran only offline. The Jira chrome selectors, panel reveal controls and the app's real site behaviour at Install Test 1 are unverified live. The summary records exactly what was seen so the owner can adjust `selectors.mjs` and re-run.
- The script drives the main walkthrough only. Optional integrations (Rovo, MCP, Teamwork Graph) and the separate saved-onset exercise are not driven.
- The script expects a fresh, ready installation where **Prepare hero walkthrough** creates the sample. If a sample already exists, use **Reset sample lab** or a fresh install first.

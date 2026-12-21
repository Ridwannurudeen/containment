# Judge rehearsal script

`rehearse.mjs` drives the ten Quickstart steps of [the judge guide](../../docs/release/judge-guide-final.md) in a headed Chrome window. It is meant for the owner to run against their own authorized test Jira site, using the fictional `mass-v3` sample in an isolated disposable space.

The script was built and unit tested offline. It was not run against any Jira, Confluence or Atlassian host while it was written.

## What it does and does not do

- It opens a real, headed browser using an already signed-in browser profile. It never types credentials anywhere.
- If a login page appears, it stops and tells you to sign in manually in the open window. It waits up to `REHEARSAL_LOGIN_WAIT_SECONDS` (default 240) for you to finish, then exits with a clear error.
- It only navigates on the host in `REHEARSAL_SITE`. Any other host stops the run.
- It never logs a URL host in full. Logs and summaries show only the first label of the host, masked (for example `ac*******`). The raw host is redacted from error text too.
- It reads visible text only. It does not call Jira or Atlassian APIs itself and sends nothing anywhere.
- It records two timing marks in `summary.json` and `summary.md`: link to verdict (from opening the Configure page to the first Look-back verdict counts) and link to first refusal (from that same start to the first genuine release refusal).

## What it changes in Jira

The script performs the same writes the judge guide asks a judge to make, on the fictional sample only:

1. **Install and open Configure**: opens `REHEARSAL_CONFIGURE_URL` and checks the page headed `Lab settings` is ready with no problem.
2. **Preview**: clicks **Preview the investigation** and **Preview the correction** before any setup, checking both run in memory with the fictional notice and baseline and corrected evidence hashes. With `REHEARSAL_CUSTOM_PREVIEW=1` on a build that offers it, it also opens **Choose two readings**, recalculates `GP-BAL01-03` with `GP-BAL01-18` (counts and both customers unchanged) and with `GP-BAL01-17` (Customer B leaves review), then clicks **Use canonical example** to restore `03` with `20` and revalidates the restored table, summary and both canonical hashes.
3. **Run guided setup**: picks the space and work-item type, leaves the Advanced settings defaults (under **Advanced settings**): **Saved policy** **Step change**, **Summary comment** **Post as the app**, and the release status (default **Done**), runs **Check release workflow**, **Run guided setup** (waits for four **Done** steps and `Guided setup ready...`), then **Self-test** (71 of 71 reference rows and **Workflow protection**).
4. **Open failed calibration**: clicks **Open failed calibration**, opens the `Look-back: REF-100G` panel, reads the 71 measurements, baseline verdict counts, consequence, lots table and evidence hash, and records the link to verdict timing mark from the first valid visible verdict.
5. **Draft the notice**: clicks **Review containment**, **Draft notice** on GP-26Q2, opens the draft Jira work item to check its text, leaves it unsent and returns. It also exercises the optional **Test yourself** disclosure if present.
6. **See the first refusal**: selects GP-26Q4 in the lots table, opens its lot panel and checks for the fictional technician hold, attempts the release transition (expects a validator refusal and an unchanged Jira status), records the first refusal timing mark, and reloads the lot panel to confirm the status.
7. **Approve the original evidence**: chooses **Approve release** under the held source calibration, records the second-person approval and checks the lot stays unreleased with Jira status unchanged.
8. **Import the correction**: chooses **Open source calibration**, **Edit lab** -> **CSV import** -> **Load corrected export** -> **Preview import** -> **Import 2 measurements** -> **Return to failed calibration**. Checks the Lab header has 71 measurements, the preview counts and customers, and the saved corrected totals, customers and hash.
9. **See the stale refusal and withdraw the draft**: opens the lot again and checks the stale refusal and unchanged Jira status, returns to the failed calibration, opens the obsolete draft, chooses **Withdraw draft**, reopens the withdrawn draft, then opens the **Impact record** and checks both revisions and look-back hashes. It then opens the lot again and attempts the release a second time: after withdrawal the validator still refuses and the Jira status stays unchanged.
10. **Re-hold, approve and release**: chooses **Repair hold**, then **Approve release**, confirms the renewed approval left the Jira status unchanged and unreleased, and then completes the real Jira release transition until the lot shows `Jira status Done.` With `REHEARSAL_JULY14_PREVIEW=1` it also runs the Go deeper optional judge test 3: opens the 14 July **Direct Jira link** marker in **Linked onset candidates**, checks the `Requiring review: 16 to 11` preview with 54 still conform, 4 now fail and 7 indeterminate, chooses **Clear preview**, and confirms the withdrawn draft and the completed release remain recorded. The Quickstart result does not depend on this optional exercise, which is skipped by default.

It does not send the notice, reset or delete the sample, change workflows, or touch any other work items. After a run the sample is left corrected, the draft withdrawn and the lot released. Use a fresh install or **Reset sample lab** before running it again.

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

  Sign in to your test site in that window, check Containment is installed on a disposable isolated space, then close every Chrome window that uses that profile folder before running the rehearsal.

## Environment variables

| Variable | Required | Meaning |
| --- | --- | --- |
| `REHEARSAL_PROFILE_DIR` | yes | Path to the signed-in browser profile directory. Must exist. |
| `REHEARSAL_SITE` | yes | Site URL, for example `https://your-test-site.example`. Only its origin and host are used; the full host is never logged. |
| `REHEARSAL_CONFIGURE_URL` | yes (or `routes.configurePath` in `selectors.mjs`) | Full URL of the Containment Configure page on that site. Open Jira Settings > Apps > Manage apps > Containment > Configure and copy the address bar URL. Must be on the same host as `REHEARSAL_SITE`. |
| `REHEARSAL_PROJECT` | when the site lists more than one software space | Space key or name fragment to pick in Configure, for example `LAB` or `Quality`. |
| `REHEARSAL_ISSUE_TYPE` | no | Work-item type name fragment. Left unset, the page keeps its preferred choice (normally Task). |
| `REHEARSAL_RELEASE_STATUS` | no | Release status to use. Default `Done`. |
| `REHEARSAL_CHANNEL` | no | `chrome` (default, installed Chrome) or `chromium` (bundled Playwright browser after `npx playwright-core install chromium`). |
| `REHEARSAL_CUSTOM_PREVIEW` | no | Set to `1` to open **Choose two readings** inside the **Preview the correction** result and recalculate the control and customer-changing exchanges. Default off, because the lane building that control is still merging it; the step fails clearly if the flag is on and the build has no such control. |
| `REHEARSAL_JULY14_PREVIEW` | no | Set to `1` to run the optional Go deeper 14 July preview exercise after the release. Default off, so a missing 14 July marker never fails the ten-step Quickstart. |
| `REHEARSAL_ACTION_TIMEOUT_MS` | no | Per-control timeout. Default 20000. |
| `REHEARSAL_LOAD_TIMEOUT_MS` | no | Page and panel load timeout. Default 45000. |
| `REHEARSAL_CONFIGURE_TIMEOUT_MS` | no | Configure page load timeout. Default 120000. |
| `REHEARSAL_PREPARE_TIMEOUT_MS` | no | **Run guided setup** timeout. Default 240000. |
| `REHEARSAL_SELFTEST_TIMEOUT_MS` | no | **Self-test** timeout. Default 120000. |
| `REHEARSAL_TRANSITION_TIMEOUT_MS` | no | Release transition observation timeout. Default 20000. |
| `REHEARSAL_LOGIN_WAIT_SECONDS` | no | How long to wait for manual sign-in if a login page appears. Default 240. |

## Owner run steps (PowerShell)

From the repository root:

```powershell
cd scripts\judge-rehearsal

# Once, after approving the playwright-core install:
npm install --no-save playwright-core

$env:REHEARSAL_PROFILE_DIR   = "$env:USERPROFILE\asfound-rehearsal-profile"
$env:REHEARSAL_SITE         = "https://your-test-site.example"
$env:REHEARSAL_CONFIGURE_URL = "https://your-test-site.example/<path to the Containment Configure page>"
$env:REHEARSAL_PROJECT      = "LAB"
# Optional, on a build that includes Choose two readings:
# $env:REHEARSAL_CUSTOM_PREVIEW = "1"
# Optional, to also run the Go deeper 14 July preview exercise:
# $env:REHEARSAL_JULY14_PREVIEW = "1"

node rehearse.mjs
```

From the repository root the last line is `node scripts/judge-rehearsal/rehearse.mjs`. `node rehearse.mjs --help` prints the variable list.

Exit codes: `0` when the summary outcome is PASS (all ten steps and all active expected outcomes PASS, no fatal error); `1` otherwise; `2` configuration or usage problem (nothing was opened).

## Output

Each run writes to `scripts/judge-rehearsal/out/<timestamp>/` (gitignored):

- `summary.md`: start here. Overall PASS or FAIL, start and finish times, elapsed time, **Link to verdict** and **Link to first refusal** timing marks, a table with PASS/FAIL per step (elapsed time, Jira status, evidence hash, counts, screenshot), the expected-outcomes table, every refusal observed, and per-step check details.
- `summary.json`: the same data, machine readable, including the candidate commit (`git rev-parse HEAD`), `timing` (`linkToVerdictMs`, `linkToFirstRefusalMs` and their raw timestamps), `customPreview` and `july14Preview`.
- `run.log`: scrubbed log lines (masked host only), including the two timing marks as they are recorded.
- `NN-*.png`: screenshots taken at each step, prefixed with the step number. Examples: `01-configure-open.png`, `02-preview-investigation.png`, `02-preview-correction.png`, `02-preview-custom-correction.png` (flag on), `03-configure-ready.png`, `04-lookback.png`, `05-draft.png`, `06-refusal-initial.png`, `06-first-refusal.png`, `07-approved.png`, `08-preview.png`, `08-corrected-lookback.png`, `09-withdrawn-draft.png`, `09-impact-record.png`, `09-refusal-after-withdrawal.png`, `10-renewed-approval.png`, `10-released.png`, `10-preview-july14.png`.

### Privacy: review `out/` before sharing it

The `out/` folder can identify you and your site. Review it before you share it, attach it to anything or copy it off this machine.

- Screenshots are full-page captures of Jira and cannot be redacted by the script. They can show your avatar and display name, the site name, space names, work-item keys, reporter and assignee fields. Crop or blur them before sharing. The error screenshot is skipped when the tab shows a login page or has left the site host, because it could show your account email.
- `summary.json`, `summary.md` and `run.log` can contain space names (the Configure choices note and the `REHEARSAL_PROJECT` mismatch error list every space), panel text, work-item keys and Jira page lines.
- The raw site host is removed from every string in `summary.json` and `summary.md` (refusal messages and every check's observed values included) and from every `run.log` line, and replaced with the masked label. Other identifying text is not removed.
- The sample customer names are fictional, from the app's sample lab.

Per step the script records elapsed time, the visible counts (71 measurements from the Look-back verdict line in step 4 and the Lab header in step 8, 65 in scope, 49 conform / 8 fail / 8 indeterminate, 16 needing review, the per-lot changes and, when enabled, the 14 July 54 / 4 / 7 preview), the Jira release status read from the lot panel's own "Jira status ..." line, and the evidence hash and revision shown. When a status is not visible in that step the summary shows the last status observed earlier and marks it as such.

### Refusal classification

During a release attempt the script reads only Jira's own page text: every frame is read in one in-page call that returns nothing for the app's own frames (the notebook, its loading shell and the Configure page) and for frames on another host. Only lines that were not on the page before the click count. Each new line is classified in this order, and a line matching an earlier class is that class:

- `validator-error`: "The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval." (`forge/src/index.ts:1411-1417`). The gate hit an internal error, timeout or permission failure. Jira did refuse, but not on the evidence, so it never passes a refusal check.
- `permission`: Jira permission wording, for example "You do not have permission...", "403 Forbidden", "Access denied".
- `timeout`: timeout or network wording, for example "timed out", "Gateway Timeout", `net::ERR_...`.
- `validator-setup-check`: the generic refusal "Release requirements are not verified for this lot. Check the lot panel, then use Hold, Repair hold or Approve release as shown." followed by " Verification reference <ref>." (`forge/src/containment.ts`). This form comes from the Run guided setup probe on the sample lot, not from proof of the release gate, so it never passes a refusal check.
- `validator`: one of the seven fixed release gate errorMessages in `NATIVE_RELEASE_REFUSAL_MESSAGES` (`forge/src/containment.ts`, returned by `forge/src/index.ts`), each at most 140 characters: the generic "Release requirements are not verified for this lot. Check the lot panel, then use Hold, Repair hold or Approve release as shown.", or the specific reason for the current state (no approval covers the current hold yet, the recorded approval covers earlier evidence, a human hold must be repaired, another source still flags the lot without a current approved hold, the lot still carries a Jira hold marker, or the held source has no current failure report). Each names the next action with the exact lot panel label. It counts as the whole line or after a short Jira prefix of up to 80 characters followed by ": " or ". " (for example "Error: "). Trailing text, a longer quoted lead-in or a sentence that follows one of the earlier classes on the same line is not a validator refusal. The bare "Release requirements are outstanding." line in the lot panel (`forge/ui/src/Panel.tsx`), the "Second-person approval recorded for lot ..." comment (`forge/src/containment.ts`), Rovo's "Release is refused for lot ..." summaries and the "Containment release gate" module name are not refusals.
- `other` or `none`: not a recognised refusal; the step FAILs and the observed text is saved in the summary.

A `validator-error`, permission, timeout or `validator-setup-check` line outranks a validator line, whether it is on its own line or on the same line, so a refusal check never passes while one of them is also on the page. After the first refusal signal appears, the script waits about 1.5 s and reads the page once more before taking its screenshot and reloading, so a second flag that renders a moment later is collected too. Every signal seen is listed in the check's `signals`. The script always reloads the lot page and reads the Jira status before deciding: a lot that reached the release status counts as released, and a refusal check passes only when both status reads are real, equal and not the release status. Each refusal check also records an explicit unchanged-status check (first refusal, stale refusal, and the refusal after withdrawal).

## Adjusting selectors

All selectors live in `selectors.mjs`; each app entry has a comment naming the source file and line it came from. The bottom `jira` group is Jira's own page chrome, which is not part of this repository. If the first run cannot find a Jira control, the error names the group to edit:

- `selectors.jira.statusButton`: the control that opens the status/transition menu on the lot issue. **Verify live at Install Test 2.**
- `selectors.jira.currentStatusButton(status)`: fallback openers named by the current status read from the lot panel: an exact name, then any button whose name starts with the status. **Verify live at Install Test 2.**
- `selectors.jira.transitionTarget(status)`: the menu entry for the release status.
- `selectors.jira.confirmTransition(status)`: the confirm button, searched only inside the transition dialog Jira opens (`selectors.jira.dialog`).
- `selectors.jira.revealCalibrationPanel`: used only if the Look-back panel does not appear on the failed calibration issue by itself.
- `selectors.jira.revealLotContext`: used only if the Lot panel does not appear on the lot issue by itself (the Containment context lozenge).
- `selectors.preview`: the Preview buttons, the preview result read-only hooks, and the flagged feature-lane **Choose two readings** controls inside `details.preview-exchange`.

After changing a selector, re-run against a fresh sample or after Reset sample lab.

## Optional checks and warnings

- `test_yourself_optional` (step 5): opens **Test yourself**, picks the first option in each card, reveals the three engine answers and chooses **Reset challenge**. A miss here is a warning, not a step failure.
- `withdrawn_label` (step 9): looks for `asfound-notice-withdrawn` in the withdrawn draft's visible issue page text. If Jira hides labels in your issue view, the check reports a warning; confirm the label manually. Withdrawal itself is still verified by the panel moving from **Open obsolete draft** to **Open withdrawn draft** and the text being kept.
- `custom_correction_preview` (step 2): only runs with `REHEARSAL_CUSTOM_PREVIEW=1`. When enabled it is a required check and its expectation joins the expected-outcomes table; when disabled it is skipped and not compared.
- `preview_july_14` and `clear_preview` (step 10): only run with `REHEARSAL_JULY14_PREVIEW=1`. When enabled they are required checks and their expectation joins the expected-outcomes table; when disabled the exercise is skipped and a missing 14 July marker cannot fail the Quickstart.

## Offline unit test

The pure parts (summary building, refusal classification, transition decisions, host masking and redaction, preview comparison and custom-preview checks, timing marks, expectation comparison, text parsers) and all ten step bodies against an offline stub UI (ordered events, raw DOM text arrays, status observations, withdrawal key guard, fake-clock timing and optional exercise gating) have an offline test that needs no browser. Run it from the repository root, using the file form (on Node 24 the directory form `node --test scripts/judge-rehearsal/` fails with MODULE_NOT_FOUND):

```powershell
node --test scripts/judge-rehearsal/rehearsal.test.mjs
```

## Known limits

- This lane ran only offline. The Jira chrome selectors (status opener and its current-status fallback, transition target, dialog and confirm button), panel reveal controls, the layout of Jira's refusal flag around the validator message, the new-tab draft screenshots and the app-frame detection are unverified live. The summary records exactly what was seen so the owner can adjust `selectors.mjs` and re-run.
- The **Choose two readings** selectors target lane feat-pick's control (`details.preview-exchange` with **First reading**, **Second reading**, **Recalculate exchange** and **Use canonical example**). That lane had not merged into the base used here, so the flag defaults off and the custom-preview run is unverified until the owner enables it on the merged build.
- The script drives the main walkthrough and, when `REHEARSAL_JULY14_PREVIEW=1` is set, the 14 July optional judge test. Optional integrations (Rovo, MCP, Teamwork Graph) and the other optional tests are not driven.
- The script expects a fresh, ready installation where **Run guided setup** creates the sample. If a sample already exists, use **Reset sample lab** or a fresh install first.

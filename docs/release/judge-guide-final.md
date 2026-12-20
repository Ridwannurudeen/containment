# Containment judge guide

Run the fictional sample walkthrough in an isolated Jira space, about 15 minutes in all. The expected figures come from the engine-checked sample numbers in `docs/numbers.md`.

## Quickstart

1. Install Containment from the private link as the site's organization administrator.
2. Open **Manage apps** > **Containment** > **Configure**. If the list shows a different app name, open the path below: `/jira/settings/apps/configure/<appId>/<envId>`. The **Configure** entry may still show the registered app name until the owner renames the app in the developer console. Choose the isolated space, existing work-item and link types, **Step change**, **Post as the app** and release status **Done**, then click **Run guided setup** and follow the seven steps below.

| Step | Do this | Expected result |
| --- | --- | --- |
| 1. Configure and look-back | **Run guided setup**, then **Open failed calibration** and open **Look-back** | Four setup steps Done; 71 measurements, 65 in scope, 49 conforming, 8 failing, 8 indeterminate, 16 needing review |
| 2. Draft Customer B's notice | **Review containment**, then **Draft notice** on GP-26Q2 | Draft created for GP-26Q2; leave it unsent |
| 3. Approve the original hold | Open lot **GP-26Q4** > **Look-back**; before approval the release transition is refused. Choose **Approve release** as the second person and leave the lot unreleased | Before approval: refused; after approval "Current approval covers this source." |
| 4. Correct two values | **Edit lab** > **CSV import** > **Load corrected export** > **Preview import** > **Import 2 measurements** | Totals stay 49 / 8 / 8 with 16 needing review; GP-26Q2 1 to 0 and GP-26Q4 7 to 8; Customer B leaves review, Customer C stays. After **Preview import** the verdict line reads "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." |
| 5. Verify the refusal and withdraw the draft | Try the release transition on GP-26Q4; choose **Withdraw draft** on GP-26Q2 | Refused: "Release requirements are outstanding."; label `asfound-notice-withdrawn`; Impact record keeps both revisions |
| 6. Re-hold, approve and release | Lot **Look-back** > **Repair hold** > **Approve release**, then the Jira release transition | "Current approval covers this source."; the lot moves to the release status |
| 7. Preview 14 July | **Measurement timeline** > **Linked onset candidates** > the 14 July **Direct Jira link** marker > **Clear preview** | 54 conforming, 4 failing, 7 indeterminate, 11 needing review; **Clear preview** returns 49 / 8 / 8 and 16 |

## If you see X, do Y

| If you see | What it means | Do this |
| --- | --- | --- |
| `Preparing lab storage for first use:` followed by `steps are ready. Retry continues setup.`, or `Finishing lab storage setup. Retry continues setup.` | Forge SQL is preparing on first open and is rate limited. | Wait; no click is needed. The Lab page and the Look-back panel continue setup by themselves and show `Retrying in` with a countdown while Forge SQL cools down. A manual **Retry** appears only if setup stalls (three tries without progress or more than ten cooldown waits) or another error occurs. Do not reinstall. |
| `Updating evidence…` | The Look-back panel is waiting for a held setup or look-back lease and retries by itself, up to four attempts at 2, 4 and 8 seconds. | Wait for the panel to load; no click is needed. If all four attempts fail, click **Retry**. |
| `This workflow is read-only.` or `is shared with another space or Jira could not confirm exclusive use` | Guided setup stops at the first step, **Save settings**, shows `Stopped:` followed by the message there, and saves nothing; a read-only or definitely shared workflow is refused before any save. | A Jira administrator copies the workflow for this space only and associates the copy with the configured work-item type, then runs guided setup again. |
| `: Jira could not confirm exclusive use` (after the workflow name, without `is shared with another space`) or `did not report whether it is editable` | Guided setup saves settings and creates the sample, then stops at **Install release gate**. | Check the workflow in Jira, or use **Manual workflow setup** to add **Containment release gate** under validators on every transition into each configured release status, then click **Verify on held sample lot**. |
| `has no status named "Done"` (or `has no statuses named`) followed by `Statuses in this workflow (Done-category first):` and a list of status names | The release status chosen in Configure is not a status of this workflow. Guided setup stops at the first step, **Save settings**, shows `Stopped:` followed by the message, and saves nothing. The message lists the workflow's status names as Jira returns them, Done-category first, at most eight, names only, with `and N more` when there are more. Nothing was changed. | Choose a release status in Configure whose name appears in that list so it matches the workflow exactly, or add the status in the Jira workflow editor, then click **Check release workflow** or **Run guided setup** again. |
| `No sample lab is set up` | Configure has saved settings, but the space has no sample lab yet, for example after **Reset sample lab**, or after **Save settings** without **Create sample lab**. | A Jira admin opens Apps > Manage apps > Containment > Configure and chooses **Run guided setup**. To use your own records, open Import case below. |
| No Rovo entry point on the site | Rovo is optional and not enabled on this site. **Self-test**'s **Rovo/MCP handlers** row tests only the app's own read-only handler, not Rovo chat. | Skip the optional Rovo check: Look-back, Lab, Impact record and the release gate work without it. The optional Rovo agent row says `Rovo access is not checked here. The investigation opens in Lab with Jira access.` |
| `Teamwork Graph returned nothing, possibly because consent is missing.` or an empty **Teamwork Graph** Self-test row | Teamwork Graph consent or access is missing; an empty answer is not proof of access. | Ask the organization administrator to grant Teamwork Graph consent, or continue with direct Jira links: the **Direct Jira link** marker still gives the same preview. |
| The Forge CLI `Check it out` link returns 404 | The CLI link lacks `/configure/`. | Open **Manage apps** > **Containment** > **Configure**, or if the list shows a different app name, open the path below: `/jira/settings/apps/configure/<appId>/<envId>`. |
| `Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure.` | The app has no saved settings yet. | A Jira administrator opens **Configure** (path `/jira/settings/apps/configure/<appId>/<envId>`) and clicks **Run guided setup**. |

## Markers dropped from the working copy

The working copy in `judge-guide.md` keeps its live-check markers and staging receipts. This judge copy drops them. Each dropped item maps to a checklist row in `checklist.md` for the owner to tick at Install Test 2.

| Where in the working copy | Dropped item | Checklist row |
| --- | --- | --- |
| Quickstart intro | VERIFY LIVE marker and re-check note | 26 |
| Quickstart step 2 | VERIFY LIVE marker on the Configure path | 8 |
| Staging evidence section | Whole section, including its VERIFY LIVE marker and the staging receipts for candidates 3 to 9 | 6 |
| Troubleshooting row: Preparing lab storage | VERIFY LIVE marker and the staging candidate 1 note on first-open time and manual Retry | 10 |
| Troubleshooting row: Updating evidence | VERIFY LIVE marker and the staging candidate 5 note | 26 |
| Troubleshooting row: read-only or shared workflow | Checklist row reference | 17 |
| Troubleshooting row: exclusive use | Checklist row reference | 17 |
| Troubleshooting row: missing release status | Checklist row reference | 17 |
| Troubleshooting row: No sample lab is set up | Checklist row reference | 9 |
| Troubleshooting row: No Rovo entry point | VERIFY LIVE marker and the staging candidate 4 note | 27 |
| Troubleshooting row: Teamwork Graph returned nothing | VERIFY LIVE marker | 27 |
| Troubleshooting row: Forge CLI Check it out link | VERIFY LIVE marker on the Configure path and the staging observation note on the 404 | 8 |
| Troubleshooting row: Containment is not set up yet | VERIFY LIVE marker and checklist row references | 8, 9 |

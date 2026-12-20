# Owner checklist (not for judges)

The judge copy `judge-guide-final.md` drops the live-check markers and staging receipts kept in the working copy `judge-guide.md`. Each dropped item maps to a checklist row in `checklist.md` for the owner to tick at Install Test 2.

## Markers dropped from the working copy

| Where in the working copy | Dropped item | Checklist row |
| --- | --- | --- |
| Quickstart intro | VERIFY LIVE marker and re-check note | 26 |
| Quickstart step 2 | VERIFY LIVE marker on the Configure path and the developer-console rename note | 8 |
| Staging evidence section | Whole section, including its VERIFY LIVE marker and the staging receipts for candidates 3 to 9 | 6 |
| Troubleshooting row: Preparing lab storage | VERIFY LIVE marker and the staging candidate 1 note on first-open time and manual Retry | 10 |
| Troubleshooting row: Updating evidence | VERIFY LIVE marker and the staging candidate 5 note | 26 |
| Troubleshooting row: read-only or shared workflow | Checklist row reference | 17 |
| Troubleshooting row: exclusive use | Checklist row reference | 17 |
| Troubleshooting row: missing release status | Checklist row reference | 17 |
| Troubleshooting row: No sample lab is set up | VERIFY LIVE marker on the Configure path and checklist row reference | 8, 9 |
| Troubleshooting row: Workflow protection is unverified | VERIFY LIVE marker on re-running guided setup to store release status IDs | 17 |
| Troubleshooting row: No Rovo entry point | VERIFY LIVE marker and the staging candidate 4 note | 27 |
| Troubleshooting row: Teamwork Graph returned nothing | VERIFY LIVE marker | 27 |
| Troubleshooting row: Forge CLI app link | VERIFY LIVE marker on the Configure path and the staging observation note on the 404 | 8 |
| Troubleshooting row: Containment is not set up yet | VERIFY LIVE marker and checklist row references | 8, 9 |

## Install Test 2

- [ ] **Live-only. Cold first open.** On a fresh installation, time from opening the failed calibration's **Look-back** to usable content. Record the build, elapsed time and any storage preparation separately. Keep the corresponding timing and any available request counts from the Forge logs.
- [ ] **Live-only. Reinstall.** With explicit owner approval, uninstall and reinstall on the disposable staging site. Confirm Jira kept the Containment validator on the same disposable workflow transition, and confirm this installation has fresh app storage and no saved settings. Before opening Configure, Lab or any panel, and before saving settings, create two synthetic items on that workflow and give both the same labels, with no `asfound-held` label on either. Give only the held twin a retained `asfound-containment` property, and verify the unheld item has no `asfound-containment` property. If the retained validator, fresh app storage, absent saved settings, matching labels or that property difference cannot be confirmed, record the comparison as inconclusive. Try **Done** on both. Expect the unheld item to move and the held twin to stay put with `Release requirements are outstanding. Open the lot panel to review the available sources and any second-person approval needed from a different person.` A generic refusal reads `The release gate could not verify current evidence. Retry after checking lab setup, permissions and the second-person approval.` Record a generic refusal without assigning a cause unless a failed item read is confirmed. Record the messages and Jira status history. Then observe first-use storage preparation and check the app user's displayed name on a sample Jira comment and in the Reporter field.
- [ ] **Live-only. U1 and U2.** Click **Hold** or **Repair hold** in the lots table. Check that the acted-on row stays in view (U1) and the table keeps its layout through the update (U2).
- [ ] **Live-only. U6(a).** Use a fresh hero run. Complete the Jira release transition and check that the failed calibration walkthrough advances to step 7.
- [ ] **Live-only. 375 px.** In Chrome DevTools device mode at 375 CSS pixels, open **Configure**, Lab and **Look-back**. Check for horizontal page scrolling and confirm the walkthrough controls and lot actions remain usable.
- [ ] **Live-only. Existing install.** Keep the existing mass-v3 sample intact. Check that GP-26Q4 has a current, unapproved hold from the fictional technician. If needed, use **Repair hold** before setup verification. Click **Run guided setup** again to store the release status IDs and check that all four steps reach **Done**. Run **Self-test** and check **Workflow protection: ready** and 71 of 71 matching reference rows. Try the release transition on the held sample lot and confirm the refusal. Change only the approver group with **Save settings**, then retry and confirm the refusal again.

**GBI-3.** After a site stores release status IDs, never deploy a build older than `ec4b273` to it. Earlier builds reject settings containing those IDs.

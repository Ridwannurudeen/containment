# Scope and limits

What has been seen live, what is still open and where the app stops. The judged build is app version 4.6.0. Every observation, with its version, is in the [live receipts](live-receipts.md).

## Pending live proof

The following are open until recorded on the judged build and are not claimed as live results here:

- Guided setup on the judged build, last observed on app version 4.5.0 (`S9-guided-setup`).
- Installation from the distribution link, a populated upgrade and the Get started route. Creating a fresh software space from Configure on the judged build.
- A timed first open.
- The full guided walkthrough in one run, Withdraw draft, and printing, downloading or attaching the impact record.
- Guard recovery, the scheduled release sweep and the five-minute reconciler.
- A workflow shared with another space, where guided setup is designed to stop.
- The Teamwork Graph fallback on a site where consent is missing.
- The phone layout, other Rovo agent questions, and restricted-user refusal.
- Not done yet: a release approved by an independent person, a review of the method by an independent metrologist, and practitioner sessions.

## Known limits

- Jira cannot lock the evidence and the status change together. A correction saved between the gate's last check and the status change can still let the lot enter Done. A five-minute scheduled sweep is built to flag such lots for human review; it narrows the gap without closing it and does not move a lot back. [Full behavior and limits](release-gate-limits.md).
- Approvals expire on any saved change to the lab's evidence, including a reading for another lot. The panel lists what changed, but someone must approve again.
- There is no direct link to lab information systems. Data comes in by CSV or JSON.
- Guided setup needs an editable workflow used only by that space.
- Imported cases get a Jira review, not the lot release gate.
- When corrected evidence no longer flags a lot, one person can clear its hold.
- The review list does not prove that everything else is unaffected.
- The reference calculator and spreadsheet oracle are my own work too, so agreement with the engine shows internal consistency, not independent validation. No independent review is claimed, and there have been no customer pilots.

## Reading the evidence

- **Both Jira accounts in the two-account release belong to me, the developer.** This proves the two-account rule, not a review by an independent person.
- **The live runs span several versions.** The new-site install and guided setup ran on app version 4.5.0. The one-account route then ran on that site on app version 4.6.0.
- **MCP Inspector is a test client.** Those rows do not show an agent acting on its own.
- **The 302 runs are an offline simulation over one fictional sample; it is not a live Jira result.** The swap census is offline too.
- **The sample figures assume the weight shifted right after its last good check.** A saved, approved date for the fault changes them.

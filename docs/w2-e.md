# Containment and notice supersession

- `containment.ts` will compare the calibration, look-back hash and Lab revision at approval and release. Refusals will identify the reviewed and current evidence. The gate binds approval to evidence identity and does not judge materiality.
- Containment requests will carry the displayed Lab revision from `App.tsx` through `index.ts`. The resolver will require that revision and will reject a mixed-revision panel response. The Jira validator adapter will forward the stale-evidence reason.
- `containment.ts` will expose a ready notice only on its originating evidence. A subsequent authorized draft action will recover interrupted creates and links before creating the current draft. An out-of-scope lot can have its historical draft recovered.
- A replacement will retain its predecessor in the stored create intent, link to it in Jira and mark it superseded. The original issue description and comments stay intact. The predecessor contributes to the replacement's create identity, including when a later edit restores earlier evidence.
- `workflow.ts` will normalize destination names the same way as the release check.
- Containment tests will use the actual Lab service, Jira adapter and validator with simulated storage, Jira and remote failures for the mass-v3 approval sequence and zero-consequence swap. Focused regressions will cover same-hash stale requests, retry, and historical notice visibility.

## Review follow-up

- `App.tsx` will clear containment state during refresh, invalidation and rejected writes. Only a fresh response can restore approval and draft controls. `Panel.tsx` will wait for verified containment before rendering the impact record.
- `containment.ts` and `index.ts` will offer revision-bound recovery for interrupted historical notices when a mapped lot is absent from the source report. The panel will use the existing button treatment in a separate historical-notice section. Recovery will preserve the original evidence and use the existing Jira authorization and write safeguards.
- `containment.ts` will distinguish a successful read with no failed calibration from an unreadable Lab. The validator will still refuse release and will identify the reviewed evidence and the current Lab revision when known.
- Tests will cover stale mounted controls, historical recovery, release after a corrected passing calibration, distinct resolver hash and revision arguments, and unchanged lot verdicts and held lots in the zero-consequence control.

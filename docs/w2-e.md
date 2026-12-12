# Containment and notice supersession

- `containment.ts` will compare the calibration, look-back hash and Lab revision at approval and release. Refusals will identify the reviewed and current evidence. The gate binds approval to evidence identity and does not judge materiality.
- Containment requests will carry the displayed Lab revision from `App.tsx` through `index.ts`. The resolver will require that revision and will reject a mixed-revision panel response. The Jira validator adapter will forward the stale-evidence reason.
- `containment.ts` will expose a ready notice only on its originating evidence. A subsequent authorized draft action will recover interrupted creates and links before creating the current draft. An out-of-scope lot can have its historical draft recovered.
- A replacement will retain its predecessor in the stored create intent, link to it in Jira and mark it superseded. The original issue description and comments stay intact. The predecessor contributes to the replacement's create identity, including when a later edit restores earlier evidence.
- `workflow.ts` will normalize destination names the same way as the release check.
- Containment tests will use the actual Lab service, Jira adapter and validator with simulated storage, Jira and remote failures for the mass-v3 approval sequence and zero-consequence swap. Focused regressions will cover same-hash stale requests, retry, and historical notice visibility.

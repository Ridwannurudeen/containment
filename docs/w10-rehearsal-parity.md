# Rehearsal parity

Source pin: `a6dde562610d75b4076886ceb1502383fc1c0d32` after merging `codex/m2-m3`.

The offline rehearsal test covers 47 app selectors, the manifest titles used by the Jira panel openers, and 35 distinct app and fixture text regexes across 47 runner uses. It reads the app's source and uses the installed Forge TypeScript parser to inventory regex literals in `rehearse.mjs`. For dynamic labels, it checks the static wording at the source and tests the matcher with a sample value. The regex cases include each alternative and the source of composed labels such as the workflow readiness row.

Selected source matches from `rg -n`:

| Source | Match |
| --- | --- |
| `forge/ui/src/Panel.tsx:1268` | `Open lot ${lot.lot}` |
| `forge/ui/src/Panel.tsx:1794` | `Repair hold on` / `Hold`, then ` lot ${lotId}` |
| `forge/ui/src/Panel.tsx:1805,1817` | `Draft notice for lot ${lotId}` / `Approve release for lot ${lotId}` |
| `forge/ui/src/Panel.tsx:1483,1567` | `Second-person approval is current` / `Current approval covers this source.` |
| `forge/ui/src/Lab.tsx:939` | `Load corrected export` |
| `forge/ui/src/App.tsx:107-108` | Both corrected-import messages start with `Saved.` |
| `forge/src/setup.ts:315` and `forge/static/admin.ts:991` | `Workflow protection` plus `: ready` on success |

The scratch mutation renamed only the rendered `Load corrected export` button, leaving the same phrase in the comment at `Lab.tsx:182`. The test failed at `lab.loadCorrectedExportButton` and passed after byte-for-byte restoration.

The Configure wait recognizes cooldown countdowns from `forge/static/admin.ts:508` and both storage progress messages from `forge/src/database.ts:473-477`. The regression test renders the source templates and checks that the runner keeps polling through those states until the fields enable. Jira chrome and browser behavior require live verification.

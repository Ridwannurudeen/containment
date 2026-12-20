# w9-hero-preview-copy Design Note

## Problem
- Step 4 is the hero action. After **Preview import** on the corrected export, the totals read 49 / 8 / 8 and 16 needing review on both sides, but the only sentence is "This correction changes the consequences marked above." (`forge/ui/src/Amendment.tsx`, the `failure.consequence` branch). The judge sees equal numbers and no words for the insight until after the import. `docs/w7-first-three-minutes-audit.md` Fix 3 and `codex-runs/w2/REPORT-first3b.md` record the gap: first3b skipped fixes 3 and 7 because `Lab.tsx` and `Amendment.tsx` were locked.
- An empty Lab still says "Use Import case for your laboratory records, or create a fictional sample lab in configuration." (`forge/ui/src/Lab.tsx`), and the page header still says "To begin with fictional data, create the sample in Lab settings. Use Record edit to mark an existing calibration failed." (`forge/ui/src/App.tsx`). "Record edit" has nothing to edit in an empty lab, "configuration" is a fourth name for Lab settings, and the Import case section sits above the empty card while its copy should be one path.

## Changes
1. **Unchanged verdict totals in words (`forge/ui/src/Amendment.tsx`).** A new `unchangedTotals(rows, customers)` helper reads the failure comparison rows already rendered:
   - If any verdict row (Still conforms, Now fails, Indeterminate, Not made worse, Not accepted at release) differs between saved and proposed, it returns `undefined`, so the existing sentence "This correction changes the consequences marked above." stays exactly as today.
   - Otherwise it builds the same phrase as `App.tsx` `correctionDelta` and the Configure preview: `Verdict totals are unchanged: <positive counts in OUTCOME_ORDER>; <N> results need review.` (or `; results needing review X -> Y.` when the review count differs). The arrow is the existing Unicode arrow already used in `App.tsx` and `admin.ts`.
   - It appends `reviewChange(failure.customers).line` from `lookback.ts`, so the customer sentence is the merged one used on the other surfaces.
   - It appends one clause for each flagged lot row that rises, for example `GP-26Q4 rises from 7 to 8.`, read from the `${lot} flagged (shipped|unshipped)` rows.
   - The sentence renders in the existing `amend-verdict` paragraph and therefore appears in the corrected-export preview, the exchange preview and the swap explorer previews. The zero-consequence and individual-row-only branches keep their current sentences.
2. **One empty Lab sentence and path (`forge/ui/src/Lab.tsx`, `forge/ui/src/App.tsx`).** `Lab.tsx` exports `EMPTY_LAB_GUIDANCE` with the spec copy: "A Jira admin opens Apps > Manage apps > Containment > Configure and chooses Run guided setup. To use your own records, open Import case below." The empty Lab card keeps its heading "No sample lab is set up" and renders that guidance as its one paragraph. `App.tsx` renders "No sample lab is set up. " plus the same guidance in the page header when `data.lab.instruments.length === 0`, so the header no longer points to Record edit for an empty lab. A non-empty lab with no failed calibration keeps the Record edit sentence. `Lab.tsx` drops "in configuration", and "Lab settings" stays the page name used in the header and admin. The Import case section moves below the sample notebook in `Lab.tsx` so "open Import case below" is true on screen.

## Acceptance Tests
- `forge/ui/test/amend.test.tsx`: the hero corrected-export preview pins the exact sentence: "Verdict totals are unchanged: 49 still conforms, 8 now fails, 8 indeterminate; 16 results need review. Fictional Customer B leaves review. Fictional Customer C stays in review. GP-26Q4 rises from 7 to 8." The exchange preview pins the same sentence. A single-row correction that flips one result keeps "This correction changes the consequences marked above." and shows no unchanged-totals sentence.
- `forge/ui/test/case-import.test.tsx`: the empty Lab card pins the one-path copy, the absence of "configuration" and Record edit wording, and the Import case section below the lab. The full App header pins "No sample lab is set up. " followed by the same guidance.
- Mutation checks restore each touched source file byte for byte after proving each new test fails without its behaviour.

## Risks
- Copy only in the UI; no engine, manifest, scope, verdict, release or refusal change. `forge/ui/src/lookback.ts` is reused read-only.
- UI gzip growth is capped at 600 B for this lane and reported in the commit message.
- The Configure page and the correction import status already emit "Verdict totals are unchanged: ..." and the `reviewChange` line verbatim, so the three surfaces agree.

# w9-final-sync design note

Lane `final-sync`, branch `w3-final-sync`, worktree `app-w3-final-sync`, base `ce1163a` (merged `codex/m2-m3` head at lane start). Local only. This note is committed before any doc or test change.

## Goal

One pass after the last code merge so every judge-facing line matches the build being judged. The sync covers the five drift items proven at `aa4a728` plus the merged copy from lanes 1 and 3, the gallery files from lane 2, and a refreshed owner handout.

## Scope

Changed files:

- `docs/release/judge-guide.md`: working copy with markers, synced with the status-list message, the step-4 sentence, staging candidates 3 to 9, the built step-4 wording and the empty Lab path.
- `docs/release/judge-guide-final.md`: new marker-free judge copy of the quickstart and the "If you see X, do Y" table, with a side table mapping every dropped marker to its checklist row.
- `docs/release/devpost-draft.md`: re-pinned to the final head, gallery files in the thumbnail row, synced copy.
- `docs/release/bonus-writeups.md`: re-pinned to the final head, every cited line re-checked.
- `docs/release/demo-script.md`: D9 facts corrected, refusal citation re-pinned, step-4 wording quoted in B6 and B7, all citations re-pinned.
- `docs/release/shot-list.md`: step-4 wording quoted, all citations re-pinned.
- `docs/release/readme-proposed-changes.md`: refreshed for the owner.
- `scripts/submission-facts.json`: citation line pins refreshed; step-4 sentence and new copy facts added for the truth checks.
- `forge/test/submission-truth.test.ts`: pins for the new final guide, the step-4 wording and the refreshed facts.
- `docs/w9-final-sync.md`: this note with the label grep log.

Untouched: `README.md`, `scripts/verify-site.md`, `forge/src`, `forge/ui`, `forge/static`, `shared`, `forge/manifest.yml`, `docs/numbers.md`, the marked draft's working role.

## Drift table

| # | Drift at `aa4a728` | Resolution |
| --- | --- | --- |
| 1 | `demo-script.md` D9 said the panel never shows 71. `Panel.tsx` renders `{n} measurements, {n} in scope.` | D9 facts corrected to the rendered line and current source line; narration choice left to the owner as decision 5. |
| 2 | `demo-script.md` refusal citation pointed at `forge/src/index.ts:1490`. | Re-cited to the line that returns the refusal in the merged source. |
| 3 | `devpost-draft.md`, `bonus-writeups.md`, `demo-script.md` and `shot-list.md` pinned to `ae8a7a1`. | Every pin moved to the lane head `ce1163a`; every citation line re-checked against that tree. |
| 4 | Judge quickstart carried `[VERIFY LIVE]` and staging-receipt notes. | `judge-guide-final.md` gives judges a marker-free quickstart and troubleshooting table; each dropped marker is listed in a side table with its checklist row. The marked draft stays as the working copy. |
| 5 | Copy from lanes 1, 3 and 5 not synced. | Lane 1 status-list message, lane 3 step-4 sentence and empty Lab path, lane 2 gallery files, and staging candidates 3 to 9 are synced. Thermal is not merged and is not described. |

## Rules

- No em or en dashes, no AI attribution, no private identifiers (install links, ARIs, cloudIds, site names, account ids, emails, personal domain).
- No `codex-runs/` paths in judge-facing docs.
- The gate-by-id lane is in review and is not described.
- Labels named in docs are grepped against the merged source; the log is appended below after the edits.

## Acceptance plan

- Repin script checks every cited file and line in the five docs and in `scripts/submission-facts.json`.
- Label grep log lists each UI label quoted in the five docs and the source line that holds it.
- `node scripts/check-submission.mjs`: errors only in `README.md` and `scripts/verify-site.md`.
- `forge/test/submission-truth.test.ts` green, including new pins for `judge-guide-final.md`.
- `judge-guide-final.md` has no bracket markers and its quickstart fits one screen.
- A scratch copy of the repository with the README and site-guide blocks applied passes `check-submission` with exit 0.
- Gates under the lane lock: forge build, manifest, UI budget, forge tests; bench-bridge tests; notice check; submission check.

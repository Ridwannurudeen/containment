# R0: checkpoint 6 review fixes

Scope: section 7 item 1 of the agreed plan and both findings in
`../codex-runs/cp6-review.md`. Design notes `r0-a.md` and `r0-d.md` were committed
before code in `e814298`. Implementation commit subject: `Checkpoint 6: review fixes`.

## Changes

- P1: the remote historical-exposure scan includes a calibration whose Jira
  status is Failed while its property says pass. Restoring the parent alone
  leaves an unrecalibrated child's refusal intact; restoring the child clears it.
  Existing report arithmetic and traceability windows are preserved.
- P2: Forge SQL retains the unfinished notice's original deterministic text,
  label, calibration, hash and revision. Retry recovers and validates that draft
  before replacing its intent with current evidence. Search-index delays never
  cause another create; interrupted links remain idempotent. Every unfinished
  retry checks original text, identity and current permissions. Completed drafts
  preserve subsequent human edits.
- Recovery also works when edited measurement dates remove a still-mapped lot
  from the current report. Current evidence/hash, lot identity and permissions
  remain required. Hold still rejects that unaffected lot, and a new notice
  requires affected rows in the current report.

## Failing-first evidence

The new tests ran against committed production sources through a TypeScript
compiler-host overlay. Only ignored emitted JavaScript changed temporarily; it
was restored byte-for-byte in `finally`, preserving the partial tracked fixes.

- Remote: **22 passed / 1 failed**. The unrecalibrated child incorrectly returned
  `No refusal condition found in the current records for BAL-01.` The restoration
  control passed. Restoring the working-tree implementation gives **23/23**.
- Forge containment: **13 passed / 4 failed**. Lost-create recovery rejected with
  `Recover the notice create with an unknown outcome before changing the evidence.`
  Lost-link recovery created a replacement; altered unfinished text was not
  consistently rejected after edits. The partial fix gives **17/17**.
- Two additional date-removal regressions first failed against the partial fix
  with `Choose a mapped lot from the current engine evidence.` The completed fix
  gives **19/19**, including stale-hash, denied-link, unaffected-hold and fresh-draft
  refusal assertions. No existing test or assertion was removed or weakened.

## Final local gates

Node **24.22.3**, installed TypeScript **5.9.3**. Both projects compiled before
four concurrent Node test shards, using `--test-shard=1/2` and `2/2` with every
existing test-file glob, including Custom UI and SQL-backed engine parity.

| Gate | Result |
|---|---|
| Remote shards | 208 + 118 = **326 passed** |
| Forge/UI shards | 176 + 130 = **306 passed** |
| Failed / cancelled / skipped / todo tests | **0 / 0 / 0 / 0** |
| Remote `npm run simulate`, forced local mode | **13 checks passed** |
| Both TypeScript checks | Passed |
| Forge `npm run build` | Actual NodeBundler **7.3.0**, Vite production and admin builds passed |
| Shared-source/generated-backend hashes | Passed |
| SQL-backed Forge/remote parity | Step, linear and bounded passed in the full suite |
| `npm run check:manifest` | YAML/schema, **16** client-side linters, **35** permission operations, **0** outbound requests |
| `node scripts/check-notice.mjs` | **67** remote + **142** Forge + **3** browser helpers; **124** retained texts |
| Prettier **3.8.3** and `git diff --check` | Passed |
| Independent lane reviews | Passed; notice review also checked two separate recovery probes |

Build, simulation, notice and formatting gates also ran concurrently. Simulation
used fictional local APIs with `SIM_TARGET` removed and an isolated ignored log;
that log was deleted afterward. Pre-existing untracked verification folders were
left untouched. Protected tracked documents have no diff. No dependency, scope,
manifest, engine, UI or workflow changes were made.

## Unverified and follow-up

**forge lint deferred** by the owner's instruction. No cloud lint, login,
deployment, push, live test, tenant/VPS request or Marketplace action occurred.
Cloud/runtime behavior remains owner-only verification.

The exceptional unaffected-lot recovery is available through the existing
resolver/service; the UI still lists only current report lots
(`forge/ui/src/Panel.tsx`). Missing/unreadable source evidence, or a source no
longer producing a failed-calibration report, remains fail-closed. No UI or
source-repair behavior is added by R0.

Two pre-existing boundaries remain outside these fixes: the engine intentionally
keeps a property-pass row's reset boundary even when its workflow says Failed
(`forge/test/core.test.ts`); returning to an older completed notice after another
evidence revision may require repairing its subsequently edited text because
only the latest notice completion state is retained. Neither behavior was
changed. The owner should include original notice text retained in Forge SQL
when finalising the privacy draft; the remote persistence whitelist is unchanged.

R0 ends here. R8 and later work has not started.

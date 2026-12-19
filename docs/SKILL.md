---
name: asfound-lookback
description: Explain a Containment look-back using authorized engine evidence and check structured numerical claims against that output before presenting them.
---

# Containment look-back evidence

Use the current notebook's computed report to explain a failed calibration's
impact on past measurements. Preserve this wording:

> computed evidence; disposition by a qualified person

## Obtain the evidence

Discover the available tools and read their actual schemas before calling them.
The R11 lane A integration contract names read-only `check_fit_for_use`,
`run_lookback`, `list_suspect_results` and `explain_verdict` actions. This document
does not install those actions or prove that an MCP endpoint is available.
Do not invent tool arguments. If a tool is absent, report that limitation.

Obtain the relevant report through a trusted caller with fresh read authorization
for the configured project and target records. Action/MCP calls cannot rely on
`context.extension`; their backend must use the shared read-auth boundary required
by the agreed plan. Do not substitute an arbitrary pasted report or a user-supplied
project/site identity for authorized notebook output. If the available tools do
not expose the necessary engine fields, numerical verification is unavailable.

The existing pure API is
`lookBack(lab, failure, policy?, calibration?, options?)` in `shared/engine.ts`.
The default policy is `step`; use the notebook's saved policy explicitly.
`calibration` is the original observation removed from the supplied lab before
the call. The options support `pinnedOnset` and `checkStability: "since-calibration"`.
`rankChecks(lab, failure, checks, policy?, calibration?, options?)` returns
conditional outcomes for separate complete hypothetical check readings. It saves
nothing and does not predict an unknown reading.

Keep the report hash, policy, failure/date provenance, assumptions, original
release rule, units and traceability paths with the explanation. Distinguish
saved evidence from a hypothetical result marked **not saved**. A pin is an
assumption about onset, not a discovered root cause. A projected check requires
its stated reference and stability assumptions. Until the owner's G3 technical
review establishes otherwise, describe these as **screening guidance**.

## Check numerical claims

The local helper is
`verifyFigures(report: LookBackReport, draft: unknown)` in
`shared/verify-figures.ts`. It has no transport, storage or authorization side
effects. The caller must already hold trusted engine output. It neither
authenticates that report nor recomputes its hash; hash equality binds a check
only to the supplied report.

Supply exactly `{hash, policy, figures}`. Hash and policy must match that report.
Each element of `figures` has a finite numeric `value` and one selector below.
All listed keys are required; additional keys are rejected except the explicit
optional `decimals` described below.

| `kind`          | Other selector keys                              | Meaning                                                |
| --------------- | ------------------------------------------------ | ------------------------------------------------------ |
| `overall-count` | `verdict`                                        | `report.counts[verdict]`, with the saved report policy |
| `model-count`   | `model`, `verdict`                               | Number of report rows with that model's verdict        |
| `total`         | `field`                                          | One of the report populations below                    |
| `measurement`   | `measurementId`, `field`, `unit`                 | One recorded scalar in a reported measurement row      |
| `model`         | `measurementId`, `model`, `field`, `end`, `unit` | One scalar endpoint of a model result range            |

- Overall verdicts are `still conforms`, `not made worse`,
  `not accepted at release`, `indeterminate` and `now fails`.
  Model verdicts are `conforms`, `fails` and `indeterminate`; models are
  `step`, `linear` and `bounded`. These are different populations. An overall
  `still conforms` count is not a selected-model `conforms` count.
- Total fields are `measurements` (report result rows), `lots` (all report lot
  summaries), `customers` (shipped flagged customer groups, including the
  "customer not recorded" group), `heldLots` (flagged unshipped lots) and
  `instruments` (distinct exposed instrument identities, including the root
  even when it has no measurement rows). Exposure windows can overlap: never
  sum their measurement counts or equate their entry count with instrument count.
- Measurement fields are `value`, `lower`, `upper`, `U`, `k` and `guardBand`.
  `guardBand` is available only for a guarded rule. `U` is the recorded expanded
  measurement uncertainty. `k` is dimensionless and requires `unit: "1"`.
  All other fields require the row's exact unit string.
- Model fields are `bias`, `corrected`, `interval` and `U`. `end: 0` selects
  the lower endpoint and `end: 1` the upper endpoint. `bias` is reporting error;
  the correction subtracts it. Model `U` is the range of expanded combined
  uncertainties, distinct from recorded measurement `U`. Each endpoint counts
  as one scalar. The unit must match the row exactly; no implicit conversion.
- By default, values must equal the raw engine number exactly. Dimensional
  measurement/model scalars may additionally carry integer `decimals` from
  0 through 12. Then `value` must equal
  `Number(expected.toFixed(decimals))` exactly. The claim must describe that
  same displayed precision. There is no epsilon or caller-selected tolerance.
  Counts and k cannot request rounding. The existing text evidence uses four
  decimals for values, bias and corrected values, and three for interval ends.
  Rounding is display-only: never recalculate verdicts from rounded numbers.

For example, this fictional regression sample checks the overall failure count,
one bias endpoint and one coverage-interval endpoint. It uses the existing
`sampleLab()` fixture; it is not an instruction to replace a site's notebook or
select the v3 candidate as its default.

```ts
import { lookBack } from "../shared/engine.ts";
import { sampleLab, SAMPLE_FAILURE } from "../shared/sample-lab.ts";
import { verifyFigures } from "../shared/verify-figures.ts";

const report = lookBack(sampleLab(), SAMPLE_FAILURE, "step");
const result = verifyFigures(report, {
  hash: report.hash,
  policy: "step",
  figures: [
    { kind: "overall-count", verdict: "now fails", value: 4 },
    {
      kind: "model",
      measurementId: "BAL01-B-02",
      model: "step",
      field: "bias",
      end: 0,
      unit: "mg",
      value: -80.048,
      decimals: 4,
    },
    {
      kind: "model",
      measurementId: "BAL01-B-02",
      model: "step",
      field: "interval",
      end: 0,
      unit: "mg",
      value: 100139.819,
      decimals: 3,
    },
  ],
});
// result.ok === true; result.checked === 3
// result.statement === "3 figures checked against engine output"
```

The result is `{ok, checked, issues, statement?}`. Issue indexes are zero-based;
`index: null` identifies an envelope/context/empty-list problem. Reasons are
`invalid draft`, `report mismatch`, `no figures`, `invalid figure`,
`duplicate figure` or `value mismatch`. Diagnostics do not echo draft content.
`checked` counts distinct successfully matched scalar selectors. Repeating a
selector with another value, unit or precision cannot increase it. Missing
entries, unknown identifiers/fields, wrong units, nonfinite numbers and extra
keys fail closed.

Only use the returned statement **N figures checked against engine output**
when `ok` is true and the nonempty claim list covers the supported numerical
assertions in the explanation. Never create that statement by hand. On any
failure, correct the draft and rerun the complete list; a positive partial
`checked` count does not authorize the statement. Reacquire the report after a
notebook revision and recheck after any edit to numbers, units, models or wording
that changes their meaning. Reusing the old report with its old hash cannot
detect a new notebook revision.

## Limits of this check

The helper compares structured numerical claims. It does not parse prose or
prove that every number in a draft was declared. It does not verify dates,
identities, verdict text, ranking counts, certificate facts, assumptions or
external citations. Failure-level physical quantities are outside this schema:
`Failure` has no unit field. Do not describe unchecked material as checked.
Copy identifiers, dates and verdicts directly from the authorized evidence and
review the final explanation for omitted or mislabelled claims.

Numerical agreement does not establish fit for use, metrological approval or a
release authorization. Keep human disposition and second-person approval in
their authorized workflow. Do not release lots, accept proposed checks, change
records, post comments, send notices or imply that a draft performed those
actions. The local helper and tests do not establish tool installation or G4
fresh-site MCP acceptance; publication and those live gates remain with the owner.

import type { LookBackReport } from "./engine.ts";

const MODELS = ["step", "linear", "bounded"] as const;
const VERDICTS = ["conforms", "fails", "indeterminate"] as const;
const OVERALLS = [
  "still conforms",
  "not made worse",
  "not accepted at release",
  "indeterminate",
  "now fails",
] as const;

export interface FigureVerification {
  ok: boolean;
  checked: number;
  issues: {
    index: number | null;
    reason:
      | "invalid draft"
      | "report mismatch"
      | "no figures"
      | "invalid figure"
      | "duplicate figure"
      | "value mismatch";
  }[];
  statement?: string;
}

function member<T extends string>(
  value: unknown,
  values: readonly T[],
): value is T {
  return typeof value === "string" && values.some((entry) => entry === value);
}

function objectWithKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Reflect.ownKeys(value).every(
      (key) =>
        typeof key === "string" &&
        (required.includes(key) || optional.includes(key)),
    )
  );
}

function resolveFigure(
  report: LookBackReport,
  figure: unknown,
):
  | {
      selector: string;
      expected: number;
      value: number;
    }
  | undefined {
  if (typeof figure !== "object" || figure === null || Array.isArray(figure))
    return;
  const claim = figure as Record<string, unknown>;
  if (typeof claim.value !== "number" || !Number.isFinite(claim.value)) return;
  let expected: number;
  let selector: (string | number)[];
  let dimensional = false;
  switch (claim.kind) {
    case "overall-count": {
      if (
        !objectWithKeys(claim, ["kind", "verdict", "value"]) ||
        !member(claim.verdict, OVERALLS)
      )
        return;
      expected = report.counts[claim.verdict];
      selector = [claim.kind, claim.verdict];
      break;
    }
    case "model-count": {
      if (
        !objectWithKeys(claim, ["kind", "model", "verdict", "value"]) ||
        !member(claim.model, MODELS) ||
        !member(claim.verdict, VERDICTS)
      )
        return;
      const { model, verdict } = claim;
      expected = report.results.filter(
        (row) => row.models[model].verdict === verdict,
      ).length;
      selector = [claim.kind, model, verdict];
      break;
    }
    case "total": {
      if (
        !objectWithKeys(claim, ["kind", "field", "value"]) ||
        !member(claim.field, [
          "measurements",
          "lots",
          "customers",
          "heldLots",
          "instruments",
        ])
      )
        return;
      expected = {
        measurements: report.results.length,
        lots: report.lots.length,
        customers: report.customers.length,
        heldLots: report.held.length,
        instruments: new Set(
          report.exposures.map((scope) => scope.instrumentId),
        ).size,
      }[claim.field];
      selector = [claim.kind, claim.field];
      break;
    }
    case "measurement": {
      if (
        !member(claim.field, [
          "value",
          "lower",
          "upper",
          "U",
          "k",
          "guardBand",
        ]) ||
        !objectWithKeys(
          claim,
          ["kind", "measurementId", "field", "unit", "value"],
          claim.field === "k" ? [] : ["decimals"],
        )
      )
        return;
      if (typeof claim.measurementId !== "string") return;
      const rows = report.results.filter(
        (row) => row.measurementId === claim.measurementId,
      );
      if (rows.length !== 1) return;
      const row = rows[0];
      if (claim.unit !== (claim.field === "k" ? "1" : row.unit)) return;
      if (claim.field === "guardBand") {
        if (row.decisionRule.kind !== "guarded") return;
        expected = row.decisionRule.guardBand;
      } else expected = row[claim.field];
      dimensional = claim.field !== "k";
      selector = [claim.kind, claim.measurementId, claim.field];
      break;
    }
    case "model": {
      if (
        !objectWithKeys(
          claim,
          ["kind", "measurementId", "model", "field", "end", "unit", "value"],
          ["decimals"],
        ) ||
        !member(claim.model, MODELS) ||
        !member(claim.field, ["bias", "corrected", "interval", "U"]) ||
        (claim.end !== 0 && claim.end !== 1) ||
        typeof claim.measurementId !== "string"
      )
        return;
      const rows = report.results.filter(
        (row) => row.measurementId === claim.measurementId,
      );
      if (rows.length !== 1 || claim.unit !== rows[0].unit) return;
      expected = rows[0].models[claim.model][claim.field][claim.end];
      dimensional = true;
      selector = [
        claim.kind,
        claim.measurementId,
        claim.model,
        claim.field,
        claim.end,
      ];
      break;
    }
    default:
      return;
  }
  if (!Number.isFinite(expected)) return;
  if (Object.hasOwn(claim, "decimals")) {
    const { decimals } = claim;
    if (
      !dimensional ||
      typeof decimals !== "number" ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 12
    )
      return;
    expected = Number(expected.toFixed(decimals));
  }
  return { selector: JSON.stringify(selector), expected, value: claim.value };
}

/** Checks structured scalar claims against trusted engine output; does not verify prose or authorize disposition. */
export function verifyFigures(
  report: LookBackReport,
  draft: unknown,
): FigureVerification {
  if (
    !objectWithKeys(draft, ["hash", "policy", "figures"]) ||
    typeof draft.hash !== "string" ||
    !/^[a-f0-9]{64}$/.test(draft.hash) ||
    !member(draft.policy, MODELS) ||
    !Array.isArray(draft.figures)
  )
    return {
      ok: false,
      checked: 0,
      issues: [{ index: null, reason: "invalid draft" }],
    };
  if (draft.hash !== report.hash || draft.policy !== report.policy)
    return {
      ok: false,
      checked: 0,
      issues: [{ index: null, reason: "report mismatch" }],
    };
  if (draft.figures.length === 0)
    return {
      ok: false,
      checked: 0,
      issues: [{ index: null, reason: "no figures" }],
    };

  const issues: FigureVerification["issues"] = [];
  const seen = new Set<string>();
  let checked = 0;
  for (let index = 0; index < draft.figures.length; index++) {
    const resolved = Object.hasOwn(draft.figures, index)
      ? resolveFigure(report, draft.figures[index])
      : undefined;
    if (!resolved) issues.push({ index, reason: "invalid figure" });
    else if (seen.has(resolved.selector))
      issues.push({ index, reason: "duplicate figure" });
    else {
      seen.add(resolved.selector);
      if (resolved.value !== resolved.expected)
        issues.push({ index, reason: "value mismatch" });
      else checked++;
    }
  }
  const ok = issues.length === 0;
  return {
    ok,
    checked,
    issues,
    ...(ok
      ? { statement: `${checked} figures checked against engine output` }
      : {}),
  };
}

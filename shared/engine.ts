import { createHash } from "node:crypto";
import { convert } from "./units.ts";

/**
 * Sign convention. Every error is handled internally as a reporting error
 * r = what the item says − the true value.
 * - Indicating instrument: asFound is E = indication − true value, so r = E.
 * - Material standard: asFound is the deviation d = actual − assigned value,
 *   so r = assigned − actual = −d. A standard that is heavy by d makes
 *   everything adjusted against it read low by d.
 * Only an item adjusted against a parent inherits its reporting error.
 * A verification retains the child's observation and the parent's uncertainty.
 *
 * Calibration rows delimit states; every as-found, pass or fail, is a
 * pre-adjustment observation. Interim checks observe without recalibrating.
 */
export type Link = "relative" | "offset";
export type Model = "step" | "linear" | "bounded";
export type Verdict = "conforms" | "fails" | "indeterminate";
export type Overall =
  | "still conforms"
  | "not made worse"
  | "not accepted at release"
  | "indeterminate"
  | "now fails";

export interface Instrument {
  id: string;
  kind: "standard" | "instrument";
  /** Assigned value of a standard, in the unit. */
  nominal?: number;
  unit: string;
  /** Smallest displayed increment in the instrument's unit. */
  resolution?: number;
}

export interface Calibration {
  id: string;
  instrumentId: string;
  at: string;
  /** Recorded expiry instant; absence does not imply a calibration interval. */
  validUntil?: string;
  /** The standard or instrument this item was calibrated against. */
  standardId?: string;
  /** relative: the parent's error carries as a fraction of the reading (span). offset: as an absolute error. */
  link: Link;
  /**
   * The value at which the comparison was made, in the parent's unit; defaults to the parent's nominal.
   * On a bare failure row it is the test load of the as-found, in the item's own unit.
   */
  point?: number;
  result: "pass" | "fail";
  asFound: number;
  /** Expanded uncertainty U of the as-found value. */
  asFoundU: number;
  /** Certificate coverage factor; defaults to 2. */
  k?: number;
  /** Defaults to true for legacy calibration links. Bare failures never adjust. */
  adjusted?: boolean;
  /** Recorded post-adjustment residual and expanded uncertainty, in the item's unit. */
  asLeft?: number;
  asLeftU?: number;
}

export type DecisionRule =
  | { kind: "simple" }
  | { kind: "guarded"; guardBand: number };

export interface Measurement {
  id: string;
  instrumentId: string;
  at: string;
  value: number;
  lower: number;
  upper: number;
  /** Expanded uncertainty of the measurement. Standard uncertainty is u = U/k. */
  U: number;
  k?: number;
  decisionRule: DecisionRule;
  lot: string;
  customer?: string;
  shipped?: boolean;
}

export interface InterimCheck {
  id: string;
  instrumentId: string;
  at: string;
  /** Observed error, with the same sign convention as a calibration as-found. */
  value: number;
  U: number;
  k?: number;
  lower: number;
  upper: number;
  /** Comparison load in the instrument's unit. */
  point?: number;
}

export interface Lab {
  instruments: Instrument[];
  calibrations: Calibration[];
  measurements: Measurement[];
  checks?: InterimCheck[];
}

export interface Failure {
  instrumentId: string;
  /** When the failing as-found was taken. */
  at: string;
  /** Where `at` came from: written in the request, the work item's creation, or the time of the request. */
  dateSource: string;
  asFound: number;
  asFoundU: number;
  k?: number;
  /** Test load of the as-found, in the item's unit. */
  point?: number;
}

/**
 * One possible reporting error, affine in the reading v: b = a + s·v,
 * with standard uncertainty u_b = sqrt(ua² + (us·v)²).
 */
interface End {
  a: number;
  s: number;
  ua: number;
  us: number;
}

export interface ModelResult {
  /** Reporting error at this reading, in the unit, as [low, high]. */
  bias: [number, number];
  /** Corrected value v − bias, as [low, high]. */
  corrected: [number, number];
  /** Coverage interval: corrected ± U′, U′ = k·sqrt((U_m/k_m)² + u_b²). */
  interval: [number, number];
  /** Range of expanded combined uncertainties at the possible bias ends. */
  U: [number, number];
  verdict: Verdict;
}

export interface MeasurementResult {
  measurementId: string;
  instrumentId: string;
  unit: string;
  paths: string[][];
  at: string;
  value: number;
  lower: number;
  upper: number;
  U: number;
  k: number;
  decisionRule: DecisionRule;
  lot: string;
  customer?: string;
  shipped: boolean;
  originallyConforming: boolean;
  /** The bounded interval reaches past both the limits and the original interval. */
  madeWorse: boolean;
  models: Record<Model, ModelResult>;
  overall: Overall;
}

export interface ExposureSummary {
  instrumentId: string;
  path: string[];
  from: string | null;
  to: string | null;
  note: string;
  measurements: number;
}

export interface LookBackReport {
  failure: Failure;
  policy: Model;
  assumptions: string[];
  exposures: ExposureSummary[];
  results: MeasurementResult[];
  counts: Record<Overall, number>;
  lots: { lot: string; verdict: Overall; measurements: number }[];
  customers: { customer: string; lots: string[] }[];
  /** Unshipped lots holding a flagged measurement. */
  held: string[];
  controlCharts: {
    instrumentId: string;
    unit: string;
    points: InterimCheck[];
  }[];
  hash: string;
}

export const NO_CUSTOMER = "customer not recorded";
const MODELS: Model[] = ["step", "linear", "bounded"];
const SEVERITY: Record<Overall, number> = {
  "still conforms": 0,
  "not made worse": 1,
  "not accepted at release": 2,
  indeterminate: 3,
  "now fails": 4,
};
const ZERO: End = { a: 0, s: 0, ua: 0, us: 0 };
const NEW_FAILURE = "this look-back";

const ms = (iso: string) => Date.parse(iso);

function instrumentFor(lab: Lab, id: string): Instrument {
  const found = lab.instruments.find((i) => i.id === id);
  if (!found) throw new Error(`unknown instrument ${id}`);
  return found;
}

const isReset = (c: Calibration) =>
  c.result === "pass" || c.standardId !== undefined;

function calibrationsOf(lab: Lab, id: string): Calibration[] {
  return lab.calibrations
    .filter((c) => c.instrumentId === id)
    .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
}

function unique(ends: End[]): End[] {
  const seen = new Map<string, End>();
  for (const e of ends) seen.set(`${e.a},${e.s},${e.ua},${e.us}`, e);
  return [...seen.values()];
}

function mix(e1: End, e2: End, f: number): End {
  return {
    a: (1 - f) * e1.a + f * e2.a,
    s: (1 - f) * e1.s + f * e2.s,
    ua: Math.hypot((1 - f) * e1.ua, f * e2.ua),
    us: Math.hypot((1 - f) * e1.us, f * e2.us),
  };
}

/** An item's reset interval: from a reset (null = none on record) to the next reset (null = none yet). */
interface Interval {
  start: Calibration | null;
  end: Calibration | null;
}

function intervalsOf(lab: Lab, id: string): Interval[] {
  const resets = calibrationsOf(lab, id).filter(isReset);
  const starts: (Calibration | null)[] = [null, ...resets];
  return starts.map((start, i) => ({ start, end: resets[i] ?? null }));
}

function lastResetBefore(lab: Lab, id: string, at: string): Calibration | null {
  return (
    calibrationsOf(lab, id)
      .filter((c) => isReset(c) && ms(c.at) < ms(at))
      .at(-1) ?? null
  );
}

/** As-founds recorded in an interval, including the one taken at the recalibration that ends it. */
function knotsIn(lab: Lab, id: string, interval: Interval): Calibration[] {
  return calibrationsOf(lab, id).filter(
    (c) =>
      (interval.start === null || ms(c.at) > ms(interval.start.at)) &&
      (interval.end === null || ms(c.at) <= ms(interval.end.at)),
  );
}

/**
 * Load at which an instrument's as-found applies, in its own unit, when its
 * error is a span error; undefined means a constant offset.
 */
function loadOf(
  lab: Lab,
  item: Instrument,
  reset: Calibration | null,
  written?: number,
): number | undefined {
  if (item.kind !== "instrument" || reset?.link !== "relative")
    return undefined;
  if (written !== undefined) return written;
  if (!reset.standardId) return reset.point;
  const parent = instrumentFor(lab, reset.standardId);
  const { point } = comparisonFor(lab, reset, parent, item);
  return point === undefined
    ? undefined
    : convert(point, parent.unit, item.unit);
}

function comparisonFor(
  lab: Lab,
  cal: Calibration,
  parent: Instrument,
  child: Instrument,
): { point: number | undefined; source: string } {
  if (cal.point !== undefined) return { point: cal.point, source: "explicit" };
  if (parent.kind === "standard")
    return {
      point: parent.nominal,
      source: `defaulted from ${parent.id} nominal`,
    };
  if (child.nominal !== undefined)
    return {
      point: convert(child.nominal, child.unit, parent.unit),
      source: `defaulted from ${child.id} nominal`,
    };
  return {
    point: loadOf(lab, parent, lastResetBefore(lab, parent.id, cal.at)),
    source: `defaulted from ${parent.id} calibration load`,
  };
}

/**
 * The item's error at a recorded as-found. An as-found taken at a failed
 * recalibration was measured against that parent, so the parent's own error
 * at that instant is added to it.
 */
function knotEnds(
  lab: Lab,
  item: Instrument,
  reset: Calibration | null,
  knot: Calibration,
  model: Model,
  expanding: Set<string>,
): End[] {
  const r = item.kind === "standard" ? -knot.asFound : knot.asFound;
  const reference = knot.standardId
    ? instrumentFor(lab, knot.standardId)
    : undefined;
  const comparisonPoint = reference
    ? comparisonFor(lab, knot, reference, item).point
    : knot.point;
  const load = loadOf(
    lab,
    item,
    reset,
    reference && comparisonPoint !== undefined
      ? convert(comparisonPoint, reference.unit, item.unit)
      : comparisonPoint,
  );
  const own: End = load
    ? { a: 0, s: r / load, ua: 0, us: knot.asFoundU / (knot.k ?? 2) / load }
    : { a: r, s: 0, ua: knot.asFoundU / (knot.k ?? 2), us: 0 };
  if (!reference) return [own];
  if (expanding.has(knot.id))
    throw new CalibrationError(
      `circular traceability through calibration ${knot.id}`,
    );
  // Both components describe the prior state at the same comparison load.
  return transfer(
    lab,
    stateAt(lab, reference.id, knot.at, model, new Set(expanding).add(knot.id)),
    {
      ...knot,
      link: item.kind === "instrument" ? (reset?.link ?? "offset") : "offset",
    },
    reference,
    item,
  ).map((p) => ({
    a: own.a + p.a,
    s: own.s + p.s,
    ua: Math.hypot(own.ua, p.ua),
    us: Math.hypot(own.us, p.us),
  }));
}

/** Carries a parent's error across one calibration link into the child. */
function transfer(
  lab: Lab,
  ends: End[],
  cal: Calibration,
  parent: Instrument,
  child: Instrument,
): End[] {
  if (cal.adjusted === false) ends = ends.map((e) => ({ ...e, a: 0, s: 0 }));
  const { point } = comparisonFor(lab, cal, parent, child);
  const needed = ends.some((e) =>
    cal.link === "relative" ? e.a !== 0 || e.ua !== 0 : e.s !== 0 || e.us !== 0,
  );
  if (needed && !point)
    throw new Error(
      `calibration ${cal.id} needs a point, or ${parent.id} a nominal, to carry its error over a ${cal.link} link`,
    );
  if (cal.link === "relative") {
    const p = point as number;
    return unique(
      ends.map((e) => ({
        a: 0,
        s: e.s + (e.a === 0 ? 0 : e.a / p),
        ua: 0,
        us: Math.hypot(e.us, e.ua === 0 ? 0 : e.ua / p),
      })),
    );
  }
  const c = convert(1, parent.unit, child.unit);
  if (c === undefined)
    throw new Error(
      `calibration ${cal.id} links ${parent.unit} to ${child.unit}, which do not convert`,
    );
  const p = point ?? 0;
  return unique(
    ends.map((e) => ({
      a: (e.a + e.s * p) * c,
      s: 0,
      ua: Math.hypot(e.ua, e.us * p) * c,
      us: 0,
    })),
  );
}

/** Every possible reporting error of an item at time t, under one onset model. */
function stateAt(
  lab: Lab,
  id: string,
  t: string,
  model: Model,
  expanding: Set<string> = new Set(),
): End[] {
  const item = instrumentFor(lab, id);
  const ends: End[] = [];
  for (const interval of intervalsOf(lab, id)) {
    if (interval.start && ms(t) < ms(interval.start.at)) continue;
    if (interval.end && ms(t) > ms(interval.end.at)) continue;
    ends.push(...intervalState(lab, item, interval, t, model, expanding));
  }
  return unique(ends);
}

function intervalState(
  lab: Lab,
  item: Instrument,
  interval: Interval,
  t: string,
  model: Model,
  expanding: Set<string>,
): End[] {
  const { start } = interval;
  const base = (m: Model): End[] => {
    if (!start) return [ZERO];
    const adjusted = start.adjusted !== false;
    return knotEnds(
      lab,
      item,
      start,
      adjusted && start.asLeft !== undefined
        ? { ...start, asFound: start.asLeft, asFoundU: start.asLeftU as number }
        : start,
      m,
      expanding,
    );
  };
  const knots: { at: string; ends: End[] }[] = [];
  const observations: Calibration[] = [
    ...knotsIn(lab, item.id, interval),
    ...(lab.checks ?? [])
      .filter(
        (c) =>
          c.instrumentId === item.id &&
          (!start || ms(c.at) >= ms(start.at)) &&
          (!interval.end || ms(c.at) <= ms(interval.end.at)),
      )
      .map((c) => ({
        id: `check:${c.id}`,
        instrumentId: c.instrumentId,
        at: c.at,
        link: start?.link ?? "offset",
        point: c.point,
        result: "pass" as const,
        asFound: c.value,
        asFoundU: c.U,
        k: c.k,
        adjusted: false,
      })),
  ].sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
  for (const c of observations) {
    const ends = knotEnds(lab, item, start, c, model, expanding);
    const last = knots.at(-1);
    if (last && ms(last.at) === ms(c.at)) last.ends.push(...ends);
    else knots.push({ at: c.at, ends });
  }
  const exact = knots.find((k) => ms(k.at) === ms(t));
  if (exact) return unique(exact.ends);
  if (!knots.length || (start && ms(t) === ms(start.at))) return base(model);
  const next = knots.findIndex((k) => ms(k.at) >= ms(t));
  const j = next === -1 ? knots.length - 1 : next;
  if (next === -1) return knots[j].ends;
  const prev =
    j === 0
      ? { at: start?.at ?? knots[j].at, ends: base(model) }
      : knots[j - 1];
  if (model === "bounded") return unique([...prev.ends, ...knots[j].ends]);
  if (model === "step" || (!start && j === 0)) return knots[j].ends;
  const f = (ms(t) - ms(prev.at)) / (ms(knots[j].at) - ms(prev.at));
  return unique(
    prev.ends.flatMap((e1) => knots[j].ends.map((e2) => mix(e1, e2, f))),
  );
}

interface Scope {
  instrumentId: string;
  path: string[];
  calibrationIds: string[];
  from: string | null;
  fromInclusive: boolean;
  to: string | null;
  note: string;
}

function inside(scope: Scope, at: string): boolean {
  const t = ms(at);
  if (scope.from !== null) {
    const from = ms(scope.from);
    if (scope.fromInclusive ? t < from : t <= from) return false;
  }
  return scope.to === null || t <= ms(scope.to);
}

function nextReset(
  lab: Lab,
  id: string,
  after: string,
): Calibration | undefined {
  return calibrationsOf(lab, id).find(
    (c) => isReset(c) && ms(c.at) > ms(after),
  );
}

/** Walks the traceability tree down from the failed item. */
function scopesFrom(
  lab: Lab,
  failure: Failure,
  observationId: string,
): Scope[] {
  const start = lastResetBefore(lab, failure.instrumentId, failure.at);
  const end =
    calibrationsOf(lab, failure.instrumentId).find(
      (c) => isReset(c) && ms(c.at) >= ms(failure.at),
    ) ?? null;
  const earlier = knotsIn(lab, failure.instrumentId, { start, end }).filter(
    (c) => c.id !== observationId,
  );
  const root: Scope = {
    instrumentId: failure.instrumentId,
    path: [failure.instrumentId],
    calibrationIds: [],
    from: start?.at ?? null,
    fromInclusive: false,
    to: end?.at ?? null,
    note: [
      start
        ? `failed calibration; window from the last calibration ${start.at} (${start.id})`
        : "failed calibration; no earlier calibration on record, so every earlier use is suspect",
      end
        ? `to the recalibration ${end.at}`
        : "still open (not recalibrated since)",
      ...earlier.map(
        (c) =>
          `another as-found recorded on ${c.at} (${Number(c.asFound.toFixed(6))}) is part of this window`,
      ),
    ].join("; "),
  };
  const all: Scope[] = [root];
  const queue: Scope[] = [root];
  while (queue.length) {
    const parentScope = queue.shift() as Scope;
    const children = lab.calibrations
      .filter(
        (c) =>
          c.standardId === parentScope.instrumentId &&
          inside(parentScope, c.at) &&
          !parentScope.calibrationIds.includes(c.id),
      )
      .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
    for (const cal of children) {
      const next = nextReset(lab, cal.instrumentId, cal.at);
      const scope: Scope = {
        instrumentId: cal.instrumentId,
        path: [...parentScope.path, cal.instrumentId],
        calibrationIds: [...parentScope.calibrationIds, cal.id],
        from: cal.at,
        fromInclusive: true,
        to: next?.at ?? null,
        note: `calibrated against ${parentScope.instrumentId} on ${cal.at} (${cal.link} link; adjusted: ${cal.adjusted ?? true}${cal.adjusted === undefined ? ", legacy default" : ""})${next ? `; recalibrated on ${next.at}` : "; not recalibrated since"}`,
      };
      all.push(scope);
      queue.push(scope);
    }
  }
  return all;
}

function judge(low: number, high: number, m: Measurement): Verdict {
  const band = m.decisionRule.kind === "guarded" ? m.decisionRule.guardBand : 0;
  if (low >= m.lower + band && high <= m.upper - band) return "conforms";
  if (low > m.upper + band || high < m.lower - band) return "fails";
  return "indeterminate";
}

function modelResult(m: Measurement, ends: End[]): ModelResult {
  const points = ends.map((e) => {
    const b = e.a + e.s * m.value;
    const U = (m.k ?? 2) * Math.hypot(m.U / (m.k ?? 2), e.ua, e.us * m.value);
    return { b, U, low: m.value - b - U, high: m.value - b + U };
  });
  const bLow = Math.min(...points.map((p) => p.b));
  const bHigh = Math.max(...points.map((p) => p.b));
  const interval: [number, number] = [
    Math.min(...points.map((p) => p.low)),
    Math.max(...points.map((p) => p.high)),
  ];
  return {
    bias: [bLow, bHigh],
    corrected: [m.value - bHigh, m.value - bLow],
    interval,
    U: [
      Math.min(...points.map((p) => p.U)),
      Math.max(...points.map((p) => p.U)),
    ],
    verdict: judge(m.value - bHigh, m.value - bLow, m),
  };
}

function rejudge(
  lab: Lab,
  m: Measurement,
  paths: string[][],
  policy: Model,
): MeasurementResult {
  const models = {} as Record<Model, ModelResult>;
  for (const model of MODELS)
    models[model] = modelResult(m, stateAt(lab, m.instrumentId, m.at, model));
  const accepted = judge(m.value, m.value, m) === "conforms";
  const band = m.decisionRule.kind === "guarded" ? m.decisionRule.guardBand : 0;
  const [low, high] = models.bounded.corrected;
  const madeWorse =
    low - band < Math.min(m.lower, m.value - band) ||
    high + band > Math.max(m.upper, m.value + band);
  const overall: Overall = !accepted
    ? "not accepted at release"
    : models.bounded.verdict === "conforms"
      ? "still conforms"
      : !madeWorse
        ? "not made worse"
        : models[policy].verdict === "fails"
          ? "now fails"
          : "indeterminate";
  return {
    measurementId: m.id,
    instrumentId: m.instrumentId,
    unit: instrumentFor(lab, m.instrumentId).unit,
    paths,
    at: m.at,
    value: m.value,
    lower: m.lower,
    upper: m.upper,
    U: m.U,
    k: m.k ?? 2,
    decisionRule: m.decisionRule,
    lot: m.lot,
    customer: m.customer,
    shipped: Boolean(m.shipped),
    originallyConforming: accepted,
    madeWorse,
    models,
    overall,
  };
}

/** A row someone must look at: the failure may have changed it. */
export function flagged(r: MeasurementResult): boolean {
  return (
    r.overall === "now fails" ||
    r.overall === "indeterminate" ||
    (r.overall === "not accepted at release" && r.madeWorse)
  );
}

/** JSON with sorted keys, so the hash does not depend on property order. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** How the failed item's as-found is applied to readings, in one sentence. */
export function loadLine(
  lab: Lab,
  failure: Failure,
  calibration?: Calibration,
): string {
  const item = instrumentFor(lab, failure.instrumentId);
  const reset = lastResetBefore(lab, item.id, failure.at);
  const load = loadOf(lab, item, reset, failure.point);
  const loadSource = calibration?.standardId
    ? `calibration ${calibration.id}, ${comparisonFor(lab, calibration, instrumentFor(lab, calibration.standardId), item).source}`
    : failure.point !== undefined
      ? "as written"
      : reset?.point !== undefined
        ? "the calibration point"
        : reset?.standardId
          ? comparisonFor(
              lab,
              reset,
              instrumentFor(lab, reset.standardId),
              item,
            ).source
          : "the calibration point";
  return item.kind === "standard"
    ? `${item.id} is a standard: its deviation is carried to each item calibrated against it at that calibration's point.`
    : load
      ? `${item.id}'s as-found is a span error taken at a load of ${load} ${item.unit} (${loadSource}) and scaled with each reading.`
      : `${item.id}'s as-found is applied as a constant offset at every reading.`;
}

function assumptionsFor(
  lab: Lab,
  failure: Failure,
  policy: Model,
  calibration?: Calibration,
): string[] {
  return [
    "Sign convention: for a standard the as-found is d = actual − assigned (heavy is +), so items adjusted against it read low by d; for an instrument it is E = indication − true value.",
    `The failure is dated ${failure.at} (${failure.dateSource}). The suspect window runs from the item's last calibration and stays open until it is recalibrated.`,
    loadLine(lab, failure, calibration),
    "The as-found was measured against a good reference.",
    "Every pass as-found remains a measured knot with its U. Adjusted links use the recorded as-left residual; if absent, the observed as-found is assumed to persist, not proven to bound the post-adjustment residual. No earlier calibration means an assumed zero baseline with no known uncertainty budget.",
    "step: each recorded as-found existed from just after the previous known state.",
    "linear: the error moved in a straight line between known states (the last calibration, then each recorded as-found).",
    "bounded: between adjacent observations the error lies in their envelope. At a check it is anchored to the observed value with its own U, never reset to zero. After the latest observation the observed state is assumed to persist.",
    "Relative (span) errors scale with the full reading.",
    "Only adjusted links inherit the parent's signed reporting error. A verify-only link retains the child's measured error and adds the parent's uncertainty; a parent U alone is not evidence of an unknown child's error. Legacy adjusted defaults to true. Calibration windows remain open through interim checks.",
    "Standard uncertainty u = U/k. Independent standard components combine as u_c = sqrt((U_m/k_m)² + u_b²); U′ = k_m·u_c. Coverage intervals are v − b ± U′. Correlation is not estimated; independence of observation components is an assumption. Coverage intervals are not guaranteed bounds.",
    "Decision rule per result: reuse the agreed rule at release and look-back. Simple acceptance has zero guard band; guarded uses a fixed absolute band w. Pass inside [lower+w, upper−w], fail beyond [lower−w, upper+w], otherwise indeterminate (ILAC G8:09/2019 conditional outcomes merged). Onset-model ambiguity can also produce indeterminate. Coverage U′ does not change the stored band.",
    "Legacy SQLite records without a decision-rule field are imported with M1's simple-acceptance assumption; historical agreement is unverified and must be checked against the release record.",
    `Overall: 'not accepted at release' if the recorded rule did not pass; 'still conforms' if bounded conforms; 'not made worse' if the bounded corrected range reaches no further past the decision limits than the original value; 'now fails' if the ${policy} model fails; otherwise 'indeterminate'.`,
    ...lab.calibrations
      .filter(isReset)
      .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id))
      .map((c) => {
        const item = instrumentFor(lab, c.instrumentId);
        let scale = "";
        if (c.standardId) {
          const parent = instrumentFor(lab, c.standardId);
          const { point, source } = comparisonFor(lab, c, parent, item);
          scale =
            point !== undefined
              ? `; comparison load ${point} ${parent.unit} (${source})`
              : "; comparison load not recorded";
        }
        return `${c.id}: as-found ${c.asFound} ± ${c.asFoundU} ${item.unit}, k=${c.k ?? 2}; adjusted: ${c.adjusted ?? true}${c.adjusted === undefined ? " (legacy default)" : ""}; ${c.adjusted === false ? "verify only" : c.asLeft !== undefined ? `as-left ${c.asLeft} ± ${c.asLeftU}` : "no recorded as-left, observed as-found assumed"}; ${c.link} link${scale}.`;
      }),
  ];
}

export class CalibrationError extends Error {}

export function validateCalibrations(lab: Lab): void {
  for (const calibration of lab.calibrations) {
    if (!lab.instruments.some((i) => i.id === calibration.instrumentId))
      throw new CalibrationError(
        `calibration ${calibration.id}: unknown instrument ${calibration.instrumentId}`,
      );
    const day = calibration.at.slice(0, 10);
    const dayTime = ms(`${day}T00:00:00.000Z`);
    if (
      !Number.isFinite(ms(calibration.at)) ||
      !Number.isFinite(dayTime) ||
      new Date(dayTime).toISOString().slice(0, 10) !== day
    )
      throw new CalibrationError(
        `calibration ${calibration.id}: invalid calibration time`,
      );
    if (calibration.standardId !== undefined) {
      if (!lab.instruments.some((i) => i.id === calibration.standardId))
        throw new CalibrationError(
          `calibration ${calibration.id}: unknown standard ${calibration.standardId}`,
        );
    }
    if (
      !Number.isFinite(calibration.asFound) ||
      !Number.isFinite(calibration.asFoundU) ||
      calibration.asFoundU < 0 ||
      !Number.isFinite(calibration.k ?? 2) ||
      (calibration.k ?? 2) <= 0 ||
      (calibration.adjusted !== undefined &&
        typeof calibration.adjusted !== "boolean") ||
      (calibration.point !== undefined &&
        (!Number.isFinite(calibration.point) || calibration.point <= 0)) ||
      (calibration.asLeft === undefined) !==
        (calibration.asLeftU === undefined) ||
      (calibration.asLeft !== undefined &&
        (!Number.isFinite(calibration.asLeft) ||
          !Number.isFinite(calibration.asLeftU) ||
          (calibration.asLeftU as number) < 0))
    )
      throw new CalibrationError(
        `calibration ${calibration.id}: invalid error, uncertainty, coverage factor or adjustment record`,
      );
  }
  for (const m of lab.measurements) {
    if (
      !lab.instruments.some((i) => i.id === m.instrumentId) ||
      ![m.value, m.lower, m.upper, m.U, m.k ?? 2].every(Number.isFinite) ||
      m.U < 0 ||
      (m.k ?? 2) <= 0 ||
      m.lower > m.upper ||
      !m.decisionRule ||
      (m.decisionRule.kind !== "simple" && m.decisionRule.kind !== "guarded") ||
      (m.decisionRule.kind === "guarded" &&
        (!Number.isFinite(m.decisionRule.guardBand) ||
          m.decisionRule.guardBand < 0 ||
          m.decisionRule.guardBand * 2 > m.upper - m.lower))
    )
      throw new CalibrationError(
        `measurement ${m.id}: invalid measurement or agreed decision rule`,
      );
  }
  for (const c of lab.checks ?? []) {
    if (
      !lab.instruments.some((i) => i.id === c.instrumentId) ||
      !Number.isFinite(ms(c.at)) ||
      ![c.value, c.U, c.k ?? 2, c.lower, c.upper].every(Number.isFinite) ||
      c.U < 0 ||
      (c.k ?? 2) <= 0 ||
      c.lower > c.upper ||
      (c.point !== undefined && (!Number.isFinite(c.point) || c.point <= 0))
    )
      throw new CalibrationError(`check ${c.id}: invalid interim check`);
  }
  const visiting = new Set<Calibration>();
  const done = new Set<Calibration>();
  const visit = (calibration: Calibration): void => {
    if (done.has(calibration)) return;
    if (calibration.standardId === undefined) return;
    if (
      visiting.has(calibration) ||
      calibration.standardId === calibration.instrumentId
    )
      throw new CalibrationError(
        `circular traceability through calibration ${calibration.id}`,
      );
    visiting.add(calibration);
    // The calibrations stateAt expands for the parent at this instant: the
    // start of each interval holding it and every as-found recorded in it.
    for (const interval of intervalsOf(lab, calibration.standardId)) {
      const { start, end } = interval;
      if (start && ms(calibration.at) < ms(start.at)) continue;
      if (end && ms(calibration.at) > ms(end.at)) continue;
      for (const parent of [
        ...(start ? [start] : []),
        ...knotsIn(lab, calibration.standardId, interval),
      ])
        visit(parent);
    }
    visiting.delete(calibration);
    done.add(calibration);
  };
  for (const calibration of lab.calibrations) visit(calibration);
}

export function lookBack(
  lab: Lab,
  failure: Failure,
  policy: Model = "step",
  /** Original observation, removed from lab before this call. */
  calibration?: Calibration,
): LookBackReport {
  validateCalibrations(
    calibration
      ? { ...lab, calibrations: [...lab.calibrations, calibration] }
      : lab,
  );
  const item = instrumentFor(lab, failure.instrumentId);
  if (calibration?.standardId) {
    const parent = instrumentFor(lab, calibration.standardId);
    const { point } = comparisonFor(lab, calibration, parent, item);
    const load =
      point === undefined ? undefined : convert(point, parent.unit, item.unit);
    if (point !== undefined && load === undefined)
      throw new CalibrationError(
        `calibration ${calibration.id} links ${parent.unit} to ${item.unit}, which do not convert`,
      );
    failure = { ...failure, point: load };
  }
  if (
    !Number.isFinite(ms(failure.at)) ||
    !Number.isFinite(failure.asFound) ||
    !Number.isFinite(failure.asFoundU) ||
    failure.asFoundU < 0 ||
    !Number.isFinite(failure.k ?? 2) ||
    (failure.k ?? 2) <= 0 ||
    (failure.point !== undefined &&
      (!Number.isFinite(failure.point) || failure.point <= 0))
  )
    throw new CalibrationError(
      "failure: invalid as-found, uncertainty, coverage factor or time",
    );
  const observation: Calibration = calibration
    ? {
        ...calibration,
        id: isReset(calibration) ? calibration.id : NEW_FAILURE,
      }
    : {
        id: NEW_FAILURE,
        instrumentId: item.id,
        at: failure.at,
        link: "relative",
        point: failure.point,
        result: "fail",
        asFound: failure.asFound,
        asFoundU: failure.asFoundU,
        k: failure.k,
        adjusted: false,
      };
  const withFailure: Lab = {
    ...lab,
    calibrations: [...lab.calibrations, observation],
  };
  const hits = new Map<string, { m: Measurement; paths: string[][] }>();
  const exposures: ExposureSummary[] = [];
  for (const scope of scopesFrom(withFailure, failure, observation.id)) {
    const found = lab.measurements.filter(
      (m) => m.instrumentId === scope.instrumentId && inside(scope, m.at),
    );
    for (const m of found) {
      const hit = hits.get(m.id) ?? { m, paths: [] };
      hit.paths.push(scope.path);
      hits.set(m.id, hit);
    }
    exposures.push({
      instrumentId: scope.instrumentId,
      path: scope.path,
      from: scope.from,
      to: scope.to,
      note: scope.note,
      measurements: found.length,
    });
  }
  const results = [...hits.values()]
    .sort((x, y) => ms(x.m.at) - ms(y.m.at) || x.m.id.localeCompare(y.m.id))
    .map(({ m, paths }) => rejudge(withFailure, m, paths, policy));

  const counts = Object.fromEntries(
    Object.keys(SEVERITY).map((k) => [k, 0]),
  ) as Record<Overall, number>;
  const lots = new Map<string, { verdict: Overall; measurements: number }>();
  const customers = new Map<string, Set<string>>();
  const held = new Set<string>();
  for (const r of results) {
    counts[r.overall]++;
    const lot = lots.get(r.lot) ?? {
      verdict: "still conforms",
      measurements: 0,
    };
    lot.measurements++;
    if (SEVERITY[r.overall] > SEVERITY[lot.verdict]) lot.verdict = r.overall;
    lots.set(r.lot, lot);
    if (!flagged(r)) continue;
    if (r.shipped) {
      const who = r.customer ?? NO_CUSTOMER;
      const set = customers.get(who) ?? new Set<string>();
      set.add(r.lot);
      customers.set(who, set);
    } else held.add(r.lot);
  }

  const body = {
    failure,
    policy,
    assumptions: assumptionsFor(withFailure, failure, policy, calibration),
    exposures,
    results,
    counts,
    lots: [...lots.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([lot, v]) => ({ lot, ...v })),
    customers: [...customers.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([customer, set]) => ({ customer, lots: [...set].sort() })),
    held: [...held].sort(),
    controlCharts: lab.instruments
      .filter((i) => (lab.checks ?? []).some((c) => c.instrumentId === i.id))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((i) => ({
        instrumentId: i.id,
        unit: i.unit,
        points: (lab.checks ?? [])
          .filter((c) => c.instrumentId === i.id)
          .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id)),
      })),
  };
  const hash = createHash("sha256")
    .update(canonical({ lab, input: body }))
    .digest("hex");
  return { ...body, hash };
}

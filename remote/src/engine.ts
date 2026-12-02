import { createHash } from "node:crypto";
import { convert } from "./units.js";

/**
 * Sign convention. Every error is handled internally as a reporting error
 * r = what the item says − the true value.
 * - Indicating instrument: asFound is E = indication − true value, so r = E.
 * - Material standard: asFound is the deviation d = actual − assigned value,
 *   so r = assigned − actual = −d. A standard that is heavy by d makes
 *   everything adjusted against it read low by d.
 * An item calibrated against a parent agrees with the parent's reading, so it
 * inherits the parent's reporting error, carried across the link.
 *
 * Calibration rows that are a pass, or that were made against a standard,
 * reset an item's error ("resets"). A bare failure row (result fail, no
 * standard) records an as-found without an adjustment ("knot").
 */
export type Link = "relative" | "offset";
export type Model = "step" | "linear" | "bounded";
export type Verdict = "conforms" | "fails" | "indeterminate";
export type Overall =
  | "still conforms"
  | "not made worse"
  | "out of tolerance at release"
  | "indeterminate"
  | "now fails";

export interface Instrument {
  id: string;
  kind: "standard" | "instrument";
  /** Assigned value of a standard, in the unit. */
  nominal?: number;
  unit: string;
}

export interface Calibration {
  id: string;
  instrumentId: string;
  at: string;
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
  /** Expanded uncertainty (k = 2) of the as-found value. */
  asFoundU: number;
}

export interface Measurement {
  id: string;
  instrumentId: string;
  at: string;
  value: number;
  lower: number;
  upper: number;
  /** Expanded uncertainty (k = 2) of the measurement. */
  u: number;
  lot: string;
  customer?: string;
  shipped?: boolean;
}

export interface Lab {
  instruments: Instrument[];
  calibrations: Calibration[];
  measurements: Measurement[];
}

export interface Failure {
  instrumentId: string;
  /** When the failing as-found was taken. */
  at: string;
  /** Where `at` came from: written in the request, the work item's creation, or the time of the request. */
  dateSource: string;
  asFound: number;
  asFoundU: number;
  /** Test load of the as-found, in the item's unit. */
  point?: number;
}

/**
 * One possible reporting error, affine in the reading v: b = a + k·v,
 * with expanded uncertainty (k = 2) U_b = sqrt(ua² + (uk·v)²).
 */
interface End {
  a: number;
  k: number;
  ua: number;
  uk: number;
}

export interface ModelResult {
  /** Reporting error at this reading, in the unit, as [low, high]. */
  bias: [number, number];
  /** Corrected value v − bias, as [low, high]. */
  corrected: [number, number];
  /** The judged interval: corrected values widened by U = sqrt(u² + U_b²) at each end. */
  interval: [number, number];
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
  u: number;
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
  hash: string;
}

export const NO_CUSTOMER = "customer not recorded";
const MODELS: Model[] = ["step", "linear", "bounded"];
const SEVERITY: Record<Overall, number> = {
  "still conforms": 0,
  "not made worse": 1,
  "out of tolerance at release": 2,
  indeterminate: 3,
  "now fails": 4,
};
const ZERO: End = { a: 0, k: 0, ua: 0, uk: 0 };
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
  for (const e of ends) seen.set(`${e.a},${e.k},${e.ua},${e.uk}`, e);
  return [...seen.values()];
}

function mix(e1: End, e2: End, f: number): End {
  return {
    a: (1 - f) * e1.a + f * e2.a,
    k: (1 - f) * e1.k + f * e2.k,
    ua: Math.hypot((1 - f) * e1.ua, f * e2.ua),
    uk: Math.hypot((1 - f) * e1.uk, f * e2.uk),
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
      c.result === "fail" &&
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
  const point =
    reset.point ?? (parent.kind === "standard" ? parent.nominal : undefined);
  return point === undefined
    ? undefined
    : convert(point, parent.unit, item.unit);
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
  const load = loadOf(
    lab,
    item,
    reset,
    knot.standardId ? loadOf(lab, item, knot) : knot.point,
  );
  const own: End = load
    ? { a: 0, k: r / load, ua: 0, uk: knot.asFoundU / load }
    : { a: r, k: 0, ua: knot.asFoundU, uk: 0 };
  if (!knot.standardId) return [own];
  if (expanding.has(knot.id))
    throw new CalibrationError(
      `circular traceability through calibration ${knot.id}`,
    );
  const parent = instrumentFor(lab, knot.standardId);
  return transfer(
    lab,
    stateAt(lab, parent.id, knot.at, model, new Set(expanding).add(knot.id)),
    knot,
    parent,
    item,
    lastResetBefore(lab, parent.id, knot.at),
  ).map((p) => ({
    a: own.a + p.a,
    k: own.k + p.k,
    ua: Math.hypot(own.ua, p.ua),
    uk: Math.hypot(own.uk, p.uk),
  }));
}

/** Carries a parent's error across one calibration link into the child. */
function transfer(
  lab: Lab,
  ends: End[],
  cal: Calibration,
  parent: Instrument,
  child: Instrument,
  parentReset: Calibration | null,
): End[] {
  const point =
    cal.point ??
    (parent.kind === "standard"
      ? parent.nominal
      : child.nominal !== undefined
        ? convert(child.nominal, child.unit, parent.unit)
        : loadOf(lab, parent, parentReset));
  const needed = ends.some((e) =>
    cal.link === "relative" ? e.a !== 0 || e.ua !== 0 : e.k !== 0 || e.uk !== 0,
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
        k: e.k + (e.a === 0 ? 0 : e.a / p),
        ua: 0,
        uk: Math.hypot(e.uk, e.ua === 0 ? 0 : e.ua / p),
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
      a: (e.a + e.k * p) * c,
      k: 0,
      ua: Math.hypot(e.ua, e.uk * p) * c,
      uk: 0,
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
    if (!start?.standardId) return [ZERO];
    if (expanding.has(start.id))
      throw new CalibrationError(
        `circular traceability through calibration ${start.id}`,
      );
    const parent = instrumentFor(lab, start.standardId);
    return transfer(
      lab,
      stateAt(lab, parent.id, start.at, m, new Set(expanding).add(start.id)),
      start,
      parent,
      item,
      lastResetBefore(lab, parent.id, start.at),
    );
  };
  const knots: { at: string; ends: End[] }[] = [];
  for (const c of knotsIn(lab, item.id, interval)) {
    const ends = knotEnds(lab, item, start, c, model, expanding);
    const last = knots.at(-1);
    if (last && ms(last.at) === ms(c.at)) last.ends.push(...ends);
    else knots.push({ at: c.at, ends });
  }
  if (!knots.length || (start && ms(t) === ms(start.at))) return base(model);
  const next = knots.findIndex((k) => ms(k.at) >= ms(t));
  const j = next === -1 ? knots.length - 1 : next;
  if (model === "bounded")
    return unique([
      ...base("bounded"),
      ...knots.slice(0, j + 1).flatMap((k) => k.ends),
    ]);
  if (model === "step" || next === -1 || !start) return knots[j].ends;
  const prev = j === 0 ? { at: start.at, ends: base("linear") } : knots[j - 1];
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
function scopesFrom(lab: Lab, failure: Failure): Scope[] {
  const start = lastResetBefore(lab, failure.instrumentId, failure.at);
  const end =
    calibrationsOf(lab, failure.instrumentId).find(
      (c) => isReset(c) && ms(c.at) >= ms(failure.at),
    ) ?? null;
  const earlier = knotsIn(lab, failure.instrumentId, { start, end }).filter(
    (c) => c.id !== NEW_FAILURE,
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
        note: `calibrated against ${parentScope.instrumentId} on ${cal.at} (${cal.link} link)${next ? `; recalibrated on ${next.at}` : "; not recalibrated since"}`,
      };
      all.push(scope);
      queue.push(scope);
    }
  }
  return all;
}

function judge(low: number, high: number, m: Measurement): Verdict {
  if (low >= m.lower && high <= m.upper) return "conforms";
  if (low > m.upper || high < m.lower) return "fails";
  return "indeterminate";
}

function modelResult(m: Measurement, ends: End[]): ModelResult {
  const points = ends.map((e) => {
    const b = e.a + e.k * m.value;
    const U = Math.sqrt(m.u ** 2 + e.ua ** 2 + (e.uk * m.value) ** 2);
    return { b, low: m.value - b - U, high: m.value - b + U };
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
    verdict: judge(interval[0], interval[1], m),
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
  const accepted = m.lower <= m.value && m.value <= m.upper;
  const [low, high] = models.bounded.interval;
  const madeWorse =
    low < Math.min(m.lower, m.value - m.u) ||
    high > Math.max(m.upper, m.value + m.u);
  const overall: Overall = !accepted
    ? "out of tolerance at release"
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
    u: m.u,
    lot: m.lot,
    customer: m.customer,
    shipped: Boolean(m.shipped),
    originallyConforming: judge(m.value - m.u, m.value + m.u, m) === "conforms",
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
    (r.overall === "out of tolerance at release" && r.madeWorse)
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
export function loadLine(lab: Lab, failure: Failure): string {
  const item = instrumentFor(lab, failure.instrumentId);
  const reset = lastResetBefore(lab, item.id, failure.at);
  const load = loadOf(lab, item, reset, failure.point);
  const loadSource =
    failure.point !== undefined
      ? "as written"
      : reset?.point !== undefined
        ? "the calibration point"
        : "the reference's nominal";
  return item.kind === "standard"
    ? `${item.id} is a standard: its deviation is carried to each item calibrated against it at that calibration's point.`
    : load
      ? `${item.id}'s as-found is a span error taken at a load of ${load} ${item.unit} (${loadSource}) and scaled with each reading.`
      : `${item.id}'s as-found is applied as a constant offset at every reading.`;
}

function assumptionsFor(lab: Lab, failure: Failure, policy: Model): string[] {
  return [
    "Sign convention: for a standard the as-found is d = actual − assigned (heavy is +), so items adjusted against it read low by d; for an instrument it is E = indication − true value.",
    `The failure is dated ${failure.at} (${failure.dateSource}). The suspect window runs from the item's last calibration and stays open until it is recalibrated.`,
    loadLine(lab, failure),
    "The as-found was measured against a good reference.",
    "As left: the error at the last calibration is the error inherited then (zero for a pass against no suspect parent).",
    "step: each recorded as-found existed from just after the previous known state.",
    "linear: the error moved in a straight line between known states (the last calibration, then each recorded as-found).",
    "bounded: the error was anywhere between the as-left state and each as-found recorded up to the first one taken at or after that reading.",
    "Relative (span) errors scale with the full reading.",
    "Items calibrated against a suspect item inherit its error at their calibration time and keep it until their next passing calibration or calibration against a standard.",
    "Each model's interval is v − b ± U with U = sqrt(u² + U_b²), k = 2, where U_b is the carried as-found uncertainty (scaled by the link and, for linear, by the onset fraction; zero at the as-left end).",
    "Decision rule: ILAC G8:09/2019 non-binary; 'indeterminate' merges its conditional pass and conditional fail.",
    "Release decision taken as simple acceptance (value within limits), since no release record is kept.",
    `Overall: 'out of tolerance at release' if the value was outside the limits; 'still conforms' if bounded conforms; 'not made worse' if the bounded interval reaches no further past the limits than the original one; 'now fails' if the ${policy} model fails; otherwise 'indeterminate'.`,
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
): LookBackReport {
  validateCalibrations(lab);
  const item = instrumentFor(lab, failure.instrumentId);
  const withFailure: Lab = {
    ...lab,
    calibrations: [
      ...lab.calibrations,
      {
        id: NEW_FAILURE,
        instrumentId: item.id,
        at: failure.at,
        link: "relative",
        point: failure.point,
        result: "fail",
        asFound: failure.asFound,
        asFoundU: failure.asFoundU,
      },
    ],
  };
  const hits = new Map<string, { m: Measurement; paths: string[][] }>();
  const exposures: ExposureSummary[] = [];
  for (const scope of scopesFrom(withFailure, failure)) {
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
    assumptions: assumptionsFor(withFailure, failure, policy),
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
  };
  const hash = createHash("sha256")
    .update(canonical({ lab, input: body }))
    .digest("hex");
  return { ...body, hash };
}

import { number, object, string } from "./platform-reply.ts";
export { number, object, string } from "./platform-reply.ts";

export type Check<T = unknown> = (value: unknown) => value is T;
export type Checked<C> = C extends Check<infer T> ? T : never;

export const boolean = (value: unknown): value is boolean => typeof value === "boolean";
export const nonblank = (value: unknown): value is string => string(value) && value.trim() !== "";
export const literal = <const T extends string | number | boolean | null>(...values: T[]): Check<T> =>
  (value): value is T => values.some((entry) => entry === value);
export const optional = <T>(check: Check<T>): Check<T | undefined> =>
  (value): value is T | undefined => value === undefined || check(value);
export const nullable = <T>(check: Check<T>): Check<T | null> =>
  (value): value is T | null => value === null || check(value);
export const array = <T>(check: Check<T>): Check<T[]> =>
  (value): value is T[] => Array.isArray(value) && value.every(check);
export const pair = <T>(check: Check<T>): Check<[T, T]> =>
  (value): value is [T, T] => Array.isArray(value) && value.length === 2 &&
    check(value[0]) && check(value[1]);
export const either = <A, B>(first: Check<A>, second: Check<B>): Check<A | B> =>
  (value): value is A | B => first(value) || second(value);
type Shape<S> = {
  [K in keyof S as undefined extends Checked<S[K]> ? never : K]: Checked<S[K]>;
} & {
  [K in keyof S as undefined extends Checked<S[K]> ? K : never]?: Checked<S[K]>;
};
export const shape = <S extends Record<string, Check>>(schema: S): Check<Shape<S>> => {
  const fields = Object.entries(schema);
  return (value): value is Shape<S> =>
    object(value) && fields.every(([key, check]) => check(value[key]));
};

export const empty = (value: unknown): value is Record<string, never> =>
  object(value) && Object.keys(value).length === 0;
export const strings = array(string);
export const optString = optional(string);
export const optBoolean = optional(boolean);
export const optNumber = optional(number);
export const model = literal("step", "linear", "bounded");
export const models = <T>(check: Check<T>) =>
  shape({ step: check, linear: check, bounded: check });
export const count = (value: unknown): value is number =>
  number(value) && Number.isSafeInteger(value) && value >= 0;
export const uuid = (value: unknown): value is string =>
  string(value) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
export const hash = (value: unknown): value is string =>
  string(value) && /^[a-f0-9]{64}$/.test(value);
export const idName = shape({ id: string, name: string });
export const issue = { issueId: string, issueKey: optString };
export const message = { message: string };
export const mode = literal("jira", "forge-storage");
export const settings = shape({
  projectId: string, issueTypeId: string, linkTypeId: string, policy: model,
  writeBack: literal("system", "none"), recordsMode: mode,
  releaseStatus: optString, approverGroup: optString,
  additionalReleaseStatuses: optional(strings), releaseStatusIds: optional(strings),
  refusalStatuses: optional(strings),
});

export const decisionRule = either(
  shape({ kind: literal("simple") }),
  shape({ kind: literal("guarded"), guardBand: number }),
);
export const instrument = shape({
  id: string, kind: literal("standard", "instrument"), unit: string,
  nominal: optNumber, resolution: optNumber,
});
const identity = { id: string, instrumentId: string, at: string };
const limits = { lower: number, upper: number, U: number };
const asFound = { asFound: number, asFoundU: number, k: optNumber, point: optNumber };
export const calibration = shape({
  ...identity, ...asFound, link: literal("offset", "relative"), result: literal("pass", "fail"),
  validUntil: optString, standardId: optString, adjusted: optBoolean,
  asLeft: optNumber, asLeftU: optNumber, onsetRevision: optString,
  savedOnset: optional(shape({
    ...issue, issueKey: string, date: string, proposedBy: string, approvedBy: string,
    rationale: optString, approverGroup: optString,
  })),
});
const measurement = shape({
  ...identity, ...limits, value: number, k: optNumber, decisionRule,
  lot: string, customer: optString, shipped: optBoolean,
});
export const observation = { instrumentId: string, at: string, value: number, ...limits, k: optNumber, point: optNumber };
export const check = shape({
  ...observation, id: string, referenceId: optString, source: optString,
  assessment: optional(shape({ calibrationId: string, checkStability: literal("since-calibration") })),
});
export const lot = shape({
  id: string, customer: string, shipped: boolean, instrumentIds: strings,
  specifications: array(shape({ instrumentId: string, ...limits, k: number, decisionRule })),
});
export const lab = shape({
  instruments: array(instrument), calibrations: array(calibration),
  measurements: array(measurement), checks: optional(array(check)),
});
const overall = literal("still conforms", "now fails", "indeterminate", "not made worse", "not accepted at release");
export const counts = shape({
  "still conforms": count, "now fails": count, indeterminate: count,
  "not made worse": count, "not accepted at release": count,
});
const range = pair(number);
const modelResult = shape({
  bias: range, corrected: range, interval: range, U: range,
  verdict: literal("conforms", "fails", "indeterminate"), arithmetic: optional(literal("approximate")),
});
export const measurementResult = shape({
  ...limits, measurementId: string, instrumentId: string, unit: string, paths: array(strings),
  at: string, value: number, k: number, decisionRule, lot: string, customer: optString,
  shipped: boolean, originallyConforming: boolean, madeWorse: boolean,
  models: models(modelResult), overall,
});
export const reportSummary = {
  counts, lots: array(shape({ lot: string, verdict: overall, measurements: count })),
  customers: array(shape({ customer: string, lots: strings })), held: strings,
};
export const report = shape({
  ...reportSummary, calculationSemanticsVersion: number,
  failure: shape({ ...asFound, instrumentId: string, at: string, dateSource: string }),
  policy: model, assumptions: strings, results: array(measurementResult),
  exposures: array(shape({
    instrumentId: string, path: strings, from: nullable(string), to: nullable(string),
    note: string, measurements: count, calibrationId: optString,
  })),
  controlCharts: array(shape({ instrumentId: string, unit: string, points: array(check) })),
  lotOnsets: optional(array(shape({ lot: string, unaffectedAfter: string, statement: string }))),
  pinnedOnset: optString, stableChecks: optional(strings),
  readingTraces: optional(array(shape({
    measurementId: string,
    models: models(array(shape({
      ...identity, standardId: optString, kind: literal("calibration", "check"),
    }))),
  }))),
  hash: nonblank,
});

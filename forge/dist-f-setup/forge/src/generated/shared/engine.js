import { createHash } from "node:crypto";
import { Decimal, guardBandFits } from "./decimal.js";
import { convert } from "./units.js";
export const NO_CUSTOMER = "customer not recorded";
export const CALCULATION_SEMANTICS_VERSION = 2;
const MODELS = ["step", "linear", "bounded"];
const SEVERITY = {
    "still conforms": 0,
    "not made worse": 1,
    "not accepted at release": 2,
    indeterminate: 3,
    "now fails": 4,
};
const ZERO_DECIMAL = Decimal.from(0);
const ONE_DECIMAL = Decimal.from(1);
const ZERO = { a: ZERO_DECIMAL, s: ZERO_DECIMAL, ua: 0, us: 0 };
const NEW_FAILURE = "this look-back";
const ms = (iso) => Date.parse(iso);
function instrumentFor(lab, id) {
    const found = lab.instruments.find((i) => i.id === id);
    if (!found)
        throw new Error(`unknown instrument ${id}`);
    return found;
}
const isReset = (c) => c.result === "pass" || c.standardId !== undefined;
function calibrationsOf(lab, id) {
    return lab.calibrations
        .filter((c) => c.instrumentId === id)
        .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
}
function unique(ends) {
    const seen = new Map();
    for (const e of ends)
        seen.set(`${e.a},${e.s},${e.ua},${e.us}`, e);
    return [...seen.values()];
}
function mix(e1, e2, fraction) {
    const remaining = ONE_DECIMAL.subtract(fraction);
    const f = fraction.toNumber();
    const left = remaining.toNumber();
    return {
        a: remaining.multiply(e1.a).add(fraction.multiply(e2.a)),
        s: remaining.multiply(e1.s).add(fraction.multiply(e2.s)),
        ua: Math.hypot(left * e1.ua, f * e2.ua),
        us: Math.hypot(left * e1.us, f * e2.us),
    };
}
function intervalsOf(lab, id) {
    const resets = calibrationsOf(lab, id).filter(isReset);
    const starts = [null, ...resets];
    return starts.map((start, i) => ({ start, end: resets[i] ?? null }));
}
function lastResetBefore(lab, id, at) {
    return (calibrationsOf(lab, id)
        .filter((c) => isReset(c) && ms(c.at) < ms(at))
        .at(-1) ?? null);
}
/** As-founds recorded in an interval, including the one taken at the recalibration that ends it. */
function knotsIn(lab, id, interval) {
    return calibrationsOf(lab, id).filter((c) => (interval.start === null || ms(c.at) > ms(interval.start.at)) &&
        (interval.end === null || ms(c.at) <= ms(interval.end.at)));
}
/** Includes later pre-adjustment knots used to infer the reference's earlier state. */
function stateDependsOn(lab, id, at, dependency, visited = new Set()) {
    if (id === dependency.instrumentId && inside(dependency, at))
        return true;
    for (const interval of intervalsOf(lab, id)) {
        if (interval.start && ms(at) < ms(interval.start.at))
            continue;
        if (interval.end && ms(at) > ms(interval.end.at))
            continue;
        for (const knot of [
            ...(interval.start ? [interval.start] : []),
            ...knotsIn(lab, id, interval),
        ]) {
            if (!knot.standardId || visited.has(knot))
                continue;
            visited.add(knot);
            if (stateDependsOn(lab, knot.standardId, knot.at, dependency, visited))
                return true;
        }
    }
    return false;
}
function convertLoad(value, from, to) {
    const factor = convert(1, from, to);
    return factor === undefined ? undefined : value.multiply(Decimal.from(factor));
}
/**
 * Load at which an instrument's as-found applies, in its own unit, when its
 * error is a span error; undefined means a constant offset.
 */
function loadOf(lab, item, reset, written) {
    if (item.kind !== "instrument" || reset?.link !== "relative")
        return undefined;
    if (written !== undefined)
        return written;
    if (!reset.standardId)
        return reset.point === undefined ? undefined : Decimal.from(reset.point);
    const parent = instrumentFor(lab, reset.standardId);
    const { point } = comparisonFor(lab, reset, parent, item);
    return point === undefined
        ? undefined
        : convertLoad(point, parent.unit, item.unit);
}
function comparisonFor(lab, cal, parent, child) {
    if (cal.point !== undefined)
        return { point: Decimal.from(cal.point), source: "explicit" };
    if (parent.kind === "standard")
        return {
            point: parent.nominal === undefined ? undefined : Decimal.from(parent.nominal),
            source: `defaulted from ${parent.id} nominal`,
        };
    if (child.nominal !== undefined)
        return {
            point: convertLoad(Decimal.from(child.nominal), child.unit, parent.unit),
            source: `defaulted from ${child.id} nominal`,
        };
    return {
        point: loadOf(lab, parent, lastResetBefore(lab, parent.id, cal.at)),
        source: `defaulted from ${parent.id} calibration load`,
    };
}
export function calibrationComparisonLoad(lab, calibration) {
    if (!calibration.standardId)
        return calibration.point;
    return comparisonFor(lab, calibration, instrumentFor(lab, calibration.standardId), instrumentFor(lab, calibration.instrumentId)).point?.toNumber();
}
/**
 * The item's error at a recorded as-found. An as-found taken at a failed
 * recalibration was measured against that parent, so the parent's own error
 * at that instant is added to it.
 */
function knotEnds(lab, item, reset, knot, model, expanding, evaluation) {
    const error = Decimal.from(item.kind === "standard" ? -knot.asFound : knot.asFound);
    const reference = knot.standardId
        ? instrumentFor(lab, knot.standardId)
        : undefined;
    const comparisonPoint = reference
        ? comparisonFor(lab, knot, reference, item).point
        : knot.point === undefined
            ? undefined
            : Decimal.from(knot.point);
    const load = loadOf(lab, item, reset, reference && comparisonPoint !== undefined
        ? convertLoad(comparisonPoint, reference.unit, item.unit)
        : comparisonPoint);
    const own = load && load.numerator !== 0n
        ? {
            a: ZERO_DECIMAL,
            s: error.divide(load),
            ua: 0,
            us: knot.asFoundU / (knot.k ?? 2) / load.toNumber(),
        }
        : { a: error, s: ZERO_DECIMAL, ua: knot.asFoundU / (knot.k ?? 2), us: 0 };
    if (!reference)
        return [own];
    if (expanding.has(knot.id))
        throw new CalibrationError(`circular traceability through calibration ${knot.id}`);
    // Both components describe the prior state at the same comparison load.
    return transfer(lab, stateAt(lab, reference.id, knot.at, model, new Set(expanding).add(knot.id), evaluation), {
        ...knot,
        link: item.kind === "instrument" ? (reset?.link ?? "offset") : "offset",
    }, reference, item).map((p) => ({
        a: own.a.add(p.a),
        s: own.s.add(p.s),
        ua: Math.hypot(own.ua, p.ua),
        us: Math.hypot(own.us, p.us),
    }));
}
/** Carries a parent's error across one calibration link into the child. */
function transfer(lab, ends, cal, parent, child) {
    if (cal.adjusted === false)
        ends = ends.map((e) => ({ ...e, a: ZERO_DECIMAL, s: ZERO_DECIMAL }));
    const { point } = comparisonFor(lab, cal, parent, child);
    const needed = ends.some((e) => cal.link === "relative"
        ? e.a.numerator !== 0n || e.ua !== 0
        : e.s.numerator !== 0n || e.us !== 0);
    if (needed && (!point || point.numerator === 0n))
        throw new Error(`calibration ${cal.id} needs a point, or ${parent.id} a nominal, to carry its error over a ${cal.link} link`);
    if (cal.link === "relative") {
        const load = point?.toNumber();
        return unique(ends.map((e) => ({
            a: ZERO_DECIMAL,
            s: e.a.numerator === 0n ? e.s : e.s.add(e.a.divide(point)),
            ua: 0,
            us: Math.hypot(e.us, e.ua === 0 ? 0 : e.ua / load),
        })));
    }
    const c = convert(1, parent.unit, child.unit);
    if (c === undefined)
        throw new Error(`calibration ${cal.id} links ${parent.unit} to ${child.unit}, which do not convert`);
    const p = point ?? ZERO_DECIMAL;
    const load = p.toNumber();
    const factor = Decimal.from(c);
    return unique(ends.map((e) => ({
        a: e.a.add(e.s.multiply(p)).multiply(factor),
        s: ZERO_DECIMAL,
        ua: Math.hypot(e.ua, e.us * load) * c,
        us: 0,
    })));
}
/** Every possible reporting error of an item at time t, under one onset model. */
function stateAt(lab, id, t, model, expanding = new Set(), evaluation) {
    evaluation?.consume?.(1);
    if (id === evaluation?.failure.instrumentId)
        evaluation.rootUses?.push(t);
    const item = instrumentFor(lab, id);
    const ends = [];
    for (const interval of intervalsOf(lab, id)) {
        if (interval.start && ms(t) < ms(interval.start.at))
            continue;
        if (interval.end && ms(t) > ms(interval.end.at))
            continue;
        ends.push(...intervalState(lab, item, interval, t, model, expanding, evaluation));
    }
    return unique(ends);
}
function intervalState(lab, item, interval, t, model, expanding, evaluation) {
    const { start } = interval;
    const base = (m) => {
        if (!start)
            return [ZERO];
        const adjusted = start.adjusted !== false;
        return knotEnds(lab, item, start, adjusted && start.asLeft !== undefined
            ? { ...start, asFound: start.asLeft, asFoundU: start.asLeftU }
            : start, m, expanding, evaluation);
    };
    let knots = [];
    const checkObservations = new Map();
    const observations = [
        ...knotsIn(lab, item.id, interval),
        ...(lab.checks ?? [])
            .filter((c) => c.instrumentId === item.id &&
            (!start || ms(c.at) >= ms(start.at)) &&
            (!interval.end || ms(c.at) <= ms(interval.end.at)))
            .map((c) => {
            const observation = {
                id: `check:${c.id}`,
                instrumentId: c.instrumentId,
                at: c.at,
                link: start?.link ?? "offset",
                point: c.point,
                result: "pass",
                asFound: c.value,
                asFoundU: c.U,
                k: c.k,
                adjusted: false,
            };
            checkObservations.set(observation, c);
            return observation;
        }),
    ].sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
    if (evaluation?.options.checkStability === "since-calibration" &&
        item.id !== evaluation.failure.instrumentId &&
        evaluation.scopes.some((scope) => scope.instrumentId === item.id && inside(scope, t)) &&
        start &&
        ms(t) > ms(start.at)) {
        const first = observations[0];
        const check = checkObservations.get(first);
        if (check &&
            ms(check.at) > ms(start.at) &&
            ms(t) < ms(check.at) &&
            check.referenceId !== undefined &&
            observations.filter((c) => ms(c.at) === ms(check.at)).length === 1) {
            if (evaluation.scopes.some((scope) => scope.instrumentId === check.referenceId) ||
                stateDependsOn(lab, check.referenceId, check.at, evaluation.scopes[0]))
                throw new CalibrationError(`check ${check.id}: stability requires an independent reference outside the suspect subtree`);
            evaluation.stableChecks.add(check.id);
            return knotEnds(lab, item, start, first, model, expanding, evaluation);
        }
    }
    for (const c of observations) {
        const ends = knotEnds(lab, item, start, c, model, expanding, evaluation);
        const last = knots.at(-1);
        if (last && ms(last.at) === ms(c.at))
            last.ends.push(...ends);
        else
            knots.push({ at: c.at, ends });
    }
    let pinnedBase;
    const pin = evaluation?.options.pinnedOnset;
    if (pin &&
        item.id === evaluation.failure.instrumentId &&
        (!start || ms(start.at) < ms(evaluation.failure.at)) &&
        (!interval.end || ms(interval.end.at) >= ms(evaluation.failure.at))) {
        const before = knots.filter((k) => ms(k.at) < ms(pin));
        if (ms(t) < ms(pin))
            knots = before;
        else {
            pinnedBase = { at: pin, ends: before.at(-1)?.ends ?? base(model) };
            knots = knots.filter((k) => ms(k.at) >= ms(pin));
        }
    }
    const exact = knots.find((k) => ms(k.at) === ms(t));
    if (exact)
        return unique(exact.ends);
    if (!knots.length || (start && ms(t) === ms(start.at)))
        return base(model);
    const next = knots.findIndex((k) => ms(k.at) >= ms(t));
    const j = next === -1 ? knots.length - 1 : next;
    if (next === -1)
        return knots[j].ends;
    const prev = j === 0
        ? (pinnedBase ?? { at: start?.at ?? knots[j].at, ends: base(model) })
        : knots[j - 1];
    if (model === "bounded")
        return unique([...prev.ends, ...knots[j].ends]);
    if (model === "step" || (!start && j === 0 && !pinnedBase))
        return knots[j].ends;
    const previousTime = Decimal.from(ms(prev.at));
    const fraction = Decimal.from(ms(t))
        .subtract(previousTime)
        .divide(Decimal.from(ms(knots[j].at)).subtract(previousTime));
    evaluation?.consume?.(prev.ends.length * knots[j].ends.length);
    return unique(prev.ends.flatMap((e1) => knots[j].ends.map((e2) => mix(e1, e2, fraction))));
}
function inside(scope, at) {
    const t = ms(at);
    if (scope.from !== null) {
        const from = ms(scope.from);
        if (scope.fromInclusive ? t < from : t <= from)
            return false;
    }
    return scope.to === null || t <= ms(scope.to);
}
function nextReset(lab, id, after) {
    return calibrationsOf(lab, id).find((c) => isReset(c) && ms(c.at) > ms(after));
}
/** Walks the traceability tree down from the failed item. */
function scopesFrom(lab, failure, observationId, consume) {
    const start = lastResetBefore(lab, failure.instrumentId, failure.at);
    const end = calibrationsOf(lab, failure.instrumentId).find((c) => isReset(c) && ms(c.at) >= ms(failure.at)) ?? null;
    const earlier = knotsIn(lab, failure.instrumentId, { start, end }).filter((c) => c.id !== observationId);
    const root = {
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
            ...earlier.map((c) => `another as-found recorded on ${c.at} (${Number(c.asFound.toFixed(6))}) is part of this window`),
        ].join("; "),
    };
    const all = [root];
    const queue = [root];
    while (queue.length) {
        const parentScope = queue.shift();
        const children = lab.calibrations
            .filter((c) => c.standardId === parentScope.instrumentId &&
            inside(parentScope, c.at) &&
            !parentScope.calibrationIds.includes(c.id))
            .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id));
        for (const cal of children) {
            consume?.(parentScope.path.length);
            const next = nextReset(lab, cal.instrumentId, cal.at);
            const scope = {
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
function decisionLimits(m) {
    const lower = Decimal.from(m.lower);
    const upper = Decimal.from(m.upper);
    const band = m.decisionRule.kind === "guarded"
        ? Decimal.from(m.decisionRule.guardBand)
        : ZERO_DECIMAL;
    return {
        innerLower: lower.add(band),
        innerUpper: upper.subtract(band),
        outerLower: lower.subtract(band),
        outerUpper: upper.add(band),
    };
}
function judge(low, high, limits) {
    if (low.compare(limits.innerLower) >= 0 && high.compare(limits.innerUpper) <= 0)
        return "conforms";
    if (low.compare(limits.outerUpper) > 0 || high.compare(limits.outerLower) < 0)
        return "fails";
    return "indeterminate";
}
function modelResult(m, value, ends, limits) {
    const k = m.k ?? 2;
    const points = ends.map((e) => {
        const bias = e.a.add(e.s.multiply(value));
        const corrected = value.subtract(bias);
        const U = k * Math.hypot(m.U / k, e.ua, e.us * m.value);
        const coverage = Number.isFinite(U) ? Decimal.from(U) : undefined;
        return {
            bias,
            U,
            low: coverage
                ? corrected.subtract(coverage).toNumber()
                : corrected.toNumber() - U,
            high: coverage
                ? corrected.add(coverage).toNumber()
                : corrected.toNumber() + U,
        };
    });
    let bLow = points[0].bias;
    let bHigh = bLow;
    for (const { bias } of points) {
        if (bias.compare(bLow) < 0)
            bLow = bias;
        if (bias.compare(bHigh) > 0)
            bHigh = bias;
    }
    const low = value.subtract(bHigh);
    const high = value.subtract(bLow);
    const bias = [bLow.toNumber(), bHigh.toNumber()];
    const roundedBias = !bias.every(Number.isFinite) ||
        Decimal.from(bias[0]).compare(bLow) !== 0 ||
        Decimal.from(bias[1]).compare(bHigh) !== 0;
    return {
        result: {
            bias,
            corrected: [low.toNumber(), high.toNumber()],
            interval: [
                Math.min(...points.map((point) => point.low)),
                Math.max(...points.map((point) => point.high)),
            ],
            U: [
                Math.min(...points.map((point) => point.U)),
                Math.max(...points.map((point) => point.U)),
            ],
            verdict: judge(low, high, limits),
            ...(roundedBias ? { arithmetic: "approximate" } : {}),
        },
        madeWorse: (bHigh.numerator > 0n && low.compare(limits.innerLower) < 0) ||
            (bLow.numerator < 0n && high.compare(limits.innerUpper) > 0),
    };
}
function rejudge(lab, m, paths, policy, evaluation) {
    const value = Decimal.from(m.value);
    const limits = decisionLimits(m);
    const models = {};
    let madeWorse = false;
    for (const model of MODELS) {
        const assessment = modelResult(m, value, stateAt(lab, m.instrumentId, m.at, model, new Set(), evaluation), limits);
        models[model] = assessment.result;
        if (model === "bounded")
            madeWorse = assessment.madeWorse;
    }
    const accepted = judge(value, value, limits) === "conforms";
    const overall = !accepted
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
export function flagged(r) {
    return (r.overall === "now fails" ||
        r.overall === "indeterminate" ||
        (r.overall === "not accepted at release" && r.madeWorse));
}
/** JSON with sorted keys, so the hash does not depend on property order. */
export function canonical(value) {
    if (Array.isArray(value))
        return `[${value.map(canonical).join(",")}]`;
    if (value && typeof value === "object") {
        const entries = Object.entries(value)
            .filter(([, v]) => v !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
    }
    return JSON.stringify(value);
}
/** How the failed item's as-found is applied to readings, in one sentence. */
export function loadLine(lab, failure, calibration) {
    const item = instrumentFor(lab, failure.instrumentId);
    const reset = lastResetBefore(lab, item.id, failure.at);
    const load = loadOf(lab, item, reset, failure.point === undefined ? undefined : Decimal.from(failure.point))?.toNumber();
    const loadSource = calibration?.standardId
        ? `calibration ${calibration.id}, ${comparisonFor(lab, calibration, instrumentFor(lab, calibration.standardId), item).source}`
        : failure.point !== undefined
            ? "as written"
            : reset?.point !== undefined
                ? "the calibration point"
                : reset?.standardId
                    ? comparisonFor(lab, reset, instrumentFor(lab, reset.standardId), item).source
                    : "the calibration point";
    return item.kind === "standard"
        ? `${item.id} is a standard: its deviation is carried to each item calibrated against it at that calibration's point.`
        : load
            ? `${item.id}'s as-found is a span error taken at a load of ${load} ${item.unit} (${loadSource}) and scaled with each reading.`
            : `${item.id}'s as-found is applied as a constant offset at every reading.`;
}
function assumptionsFor(lab, failure, policy, calibration, options = {}, stableChecks = []) {
    return [
        "Sign convention: for a standard the as-found is d = actual − assigned (heavy is +), so items adjusted against it read low by d; for an instrument it is E = indication − true value.",
        `The failure is dated ${failure.at} (${failure.dateSource}). The suspect window runs from the item's last calibration and stays open until it is recalibrated.`,
        loadLine(lab, failure, calibration),
        "The as-found was measured against a good reference.",
        "An independent check reference is assumed stable and unaffected by the fault; its identity alone does not establish this. Check values are resolved errors in the checked item's unit; their U already includes the reference correction uncertainty, which is not added again. Legacy checks have no recorded reference identity.",
        "Lot onset statements concern exposure to this fault only, not release disposition. A fault beginning strictly after every root use contributing to a lot's calculation cannot enter those paths; equality remains potentially affected. Later pre-adjustment observations may extend the date beyond the initial adjustment.",
        ...(options.pinnedOnset
            ? [
                `Onset pinned to ${options.pinnedOnset}: the last measured pre-pin state and its uncertainty are assumed to persist until this instant. From the pin, step uses the next observation, linear interpolates from that retained state, and bounded keeps their envelope. Actual observations remain evidence; this is screening guidance, not a root-cause finding.`,
            ]
            : []),
        ...(options.checkStability
            ? [
                `Check stability since calibration: unchanged offset/span coefficient, with no intervening adjustment, damage or drift, is assumed before an independent check within the same calibration interval and without an intervening observation. The observed error and full U are projected backward, never zeroed. Applied checks: ${stableChecks.join(", ") || "none"}. Screening guidance pending technical review.`,
            ]
            : []),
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
        ...(lab.checks ?? [])
            .filter((c) => c.referenceId !== undefined)
            .sort((a, b) => ms(a.at) - ms(b.at) || a.id.localeCompare(b.id))
            .map((c) => `${c.id}: reference ${c.referenceId}; resolved error and total U in ${instrumentFor(lab, c.instrumentId).unit}; reference stability and independence assumed.`),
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
                        ? `; comparison load ${point.toNumber()} ${parent.unit} (${source})`
                        : "; comparison load not recorded";
            }
            return `${c.id}: as-found ${c.asFound} ± ${c.asFoundU} ${item.unit}, k=${c.k ?? 2}; adjusted: ${c.adjusted ?? true}${c.adjusted === undefined ? " (legacy default)" : ""}; ${c.adjusted === false ? "verify only" : c.asLeft !== undefined ? `as-left ${c.asLeft} ± ${c.asLeftU}` : "no recorded as-left, observed as-found assumed"}; ${c.link} link${scale}.`;
        }),
    ];
}
export class CalibrationError extends Error {
}
export class PinnedOnsetError extends CalibrationError {
}
export function validateCalibrations(lab) {
    for (const calibration of lab.calibrations) {
        if (!lab.instruments.some((i) => i.id === calibration.instrumentId))
            throw new CalibrationError(`calibration ${calibration.id}: unknown instrument ${calibration.instrumentId}`);
        const day = calibration.at.slice(0, 10);
        const dayTime = ms(`${day}T00:00:00.000Z`);
        if (!Number.isFinite(ms(calibration.at)) ||
            !Number.isFinite(dayTime) ||
            new Date(dayTime).toISOString().slice(0, 10) !== day)
            throw new CalibrationError(`calibration ${calibration.id}: invalid calibration time`);
        if (calibration.standardId !== undefined) {
            if (!lab.instruments.some((i) => i.id === calibration.standardId))
                throw new CalibrationError(`calibration ${calibration.id}: unknown standard ${calibration.standardId}`);
        }
        if (!Number.isFinite(calibration.asFound) ||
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
                    calibration.asLeftU < 0)))
            throw new CalibrationError(`calibration ${calibration.id}: invalid error, uncertainty, coverage factor or adjustment record`);
    }
    for (const m of lab.measurements) {
        if (!lab.instruments.some((i) => i.id === m.instrumentId) ||
            ![m.value, m.lower, m.upper, m.U, m.k ?? 2].every(Number.isFinite) ||
            m.U < 0 ||
            (m.k ?? 2) <= 0 ||
            m.lower > m.upper ||
            !m.decisionRule ||
            (m.decisionRule.kind !== "simple" && m.decisionRule.kind !== "guarded") ||
            (m.decisionRule.kind === "guarded" &&
                (!Number.isFinite(m.decisionRule.guardBand) ||
                    m.decisionRule.guardBand < 0 ||
                    !guardBandFits(m.lower, m.upper, m.decisionRule.guardBand))))
            throw new CalibrationError(`measurement ${m.id}: invalid measurement or agreed decision rule`);
    }
    for (const c of lab.checks ?? []) {
        if (!lab.instruments.some((i) => i.id === c.instrumentId) ||
            !Number.isFinite(ms(c.at)) ||
            ![c.value, c.U, c.k ?? 2, c.lower, c.upper].every(Number.isFinite) ||
            c.U < 0 ||
            (c.k ?? 2) <= 0 ||
            c.lower > c.upper ||
            (c.point !== undefined && (!Number.isFinite(c.point) || c.point <= 0)))
            throw new CalibrationError(`check ${c.id}: invalid interim check`);
        if (c.referenceId !== undefined) {
            const reference = lab.instruments.find((i) => i.id === c.referenceId);
            if (!reference ||
                reference.id === c.instrumentId ||
                convert(1, reference.unit, instrumentFor(lab, c.instrumentId).unit) ===
                    undefined)
                throw new CalibrationError(`check ${c.id}: invalid independent reference`);
        }
    }
    const visiting = new Set();
    const done = new Set();
    const visit = (calibration) => {
        if (done.has(calibration))
            return;
        if (calibration.standardId === undefined)
            return;
        if (visiting.has(calibration) ||
            calibration.standardId === calibration.instrumentId)
            throw new CalibrationError(`circular traceability through calibration ${calibration.id}`);
        visiting.add(calibration);
        // The calibrations stateAt expands for the parent at this instant: the
        // start of each interval holding it and every as-found recorded in it.
        for (const interval of intervalsOf(lab, calibration.standardId)) {
            const { start, end } = interval;
            if (start && ms(calibration.at) < ms(start.at))
                continue;
            if (end && ms(calibration.at) > ms(end.at))
                continue;
            for (const parent of [
                ...(start ? [start] : []),
                ...knotsIn(lab, calibration.standardId, interval),
            ])
                visit(parent);
        }
        visiting.delete(calibration);
        done.add(calibration);
    };
    for (const calibration of lab.calibrations)
        visit(calibration);
}
export function lookBack(lab, failure, policy = "step", 
/** Original observation, removed from lab before this call. */
calibration, options = {}, consume) {
    validateCalibrations(calibration
        ? { ...lab, calibrations: [...lab.calibrations, calibration] }
        : lab);
    const item = instrumentFor(lab, failure.instrumentId);
    if (calibration?.standardId) {
        const parent = instrumentFor(lab, calibration.standardId);
        const { point } = comparisonFor(lab, calibration, parent, item);
        const load = point === undefined
            ? undefined
            : convertLoad(point, parent.unit, item.unit)?.toNumber();
        if (point !== undefined && load === undefined)
            throw new CalibrationError(`calibration ${calibration.id} links ${parent.unit} to ${item.unit}, which do not convert`);
        failure = { ...failure, point: load };
    }
    if (!Number.isFinite(ms(failure.at)) ||
        !Number.isFinite(failure.asFound) ||
        !Number.isFinite(failure.asFoundU) ||
        failure.asFoundU < 0 ||
        !Number.isFinite(failure.k ?? 2) ||
        (failure.k ?? 2) <= 0 ||
        (failure.point !== undefined &&
            (!Number.isFinite(failure.point) || failure.point <= 0)))
        throw new CalibrationError("failure: invalid as-found, uncertainty, coverage factor or time");
    const observation = calibration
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
    const withFailure = {
        ...lab,
        calibrations: [...lab.calibrations, observation],
    };
    if (options.pinnedOnset !== undefined) {
        const pin = ms(options.pinnedOnset);
        const day = options.pinnedOnset.slice(0, 10);
        const midnight = ms(`${day}T00:00:00.000Z`);
        const time = /^\d{4}-\d{2}-\d{2}T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(options.pinnedOnset);
        const reset = lastResetBefore(withFailure, item.id, failure.at);
        if (!Number.isFinite(pin) ||
            !Number.isFinite(midnight) ||
            new Date(midnight).toISOString().slice(0, 10) !== day ||
            !time ||
            Number(time[1]) > 23 ||
            Number(time[2]) > 59 ||
            Number(time[3]) > 59 ||
            (reset && pin <= ms(reset.at)) ||
            pin > ms(failure.at))
            throw new PinnedOnsetError("pinned onset: choose a timestamp inside the suspect window, no later than the failure");
    }
    const scopes = scopesFrom(withFailure, failure, observation.id, consume);
    const evaluation = {
        failure,
        scopes,
        options,
        stableChecks: new Set(),
        consume,
    };
    const hits = new Map();
    const exposures = [];
    for (const scope of scopes) {
        const found = lab.measurements.filter((m) => m.instrumentId === scope.instrumentId && inside(scope, m.at));
        for (const m of found) {
            consume?.(scope.path.length);
            const hit = hits.get(m.id) ?? { m, paths: [], rootUses: [] };
            hit.paths.push(scope.path);
            hit.rootUses.push(scope.calibrationIds.length
                ? withFailure.calibrations.find((c) => c.id === scope.calibrationIds[0]).at
                : m.at);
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
        .map(({ m, paths, rootUses }) => rejudge(withFailure, m, paths, policy, { ...evaluation, rootUses }));
    const counts = Object.fromEntries(Object.keys(SEVERITY).map((k) => [k, 0]));
    const lots = new Map();
    const customers = new Map();
    const held = new Set();
    for (const r of results) {
        counts[r.overall]++;
        const lot = lots.get(r.lot) ?? {
            verdict: "still conforms",
            measurements: 0,
            unaffectedAfter: r.at,
        };
        const cutoff = hits
            .get(r.measurementId)
            .rootUses.reduce((latest, at) => (ms(at) > ms(latest) ? at : latest));
        if (lot.measurements === 0 || ms(cutoff) > ms(lot.unaffectedAfter))
            lot.unaffectedAfter = cutoff;
        lot.measurements++;
        if (SEVERITY[r.overall] > SEVERITY[lot.verdict])
            lot.verdict = r.overall;
        lots.set(r.lot, lot);
        if (!flagged(r))
            continue;
        if (r.shipped) {
            const who = r.customer ?? NO_CUSTOMER;
            const set = customers.get(who) ?? new Set();
            set.add(r.lot);
            customers.set(who, set);
        }
        else
            held.add(r.lot);
    }
    const lotRows = [...lots.entries()].sort(([a], [b]) => a.localeCompare(b));
    const lotOnsets = lotRows.map(([lot, { unaffectedAfter }]) => ({
        lot,
        unaffectedAfter,
        statement: `unaffected if the fault began after ${unaffectedAfter}`,
    }));
    const body = {
        calculationSemanticsVersion: CALCULATION_SEMANTICS_VERSION,
        failure,
        policy,
        assumptions: [
            ...assumptionsFor(withFailure, failure, policy, calibration, options, [...evaluation.stableChecks].sort()),
            ...lotOnsets.map(({ lot, statement }) => `Lot ${lot}: ${statement}; exposure to this fault only, not a release disposition.`),
        ],
        ...(options.pinnedOnset !== undefined
            ? { pinnedOnset: options.pinnedOnset }
            : {}),
        ...(options.checkStability
            ? { stableChecks: [...evaluation.stableChecks].sort() }
            : {}),
        exposures,
        results,
        counts,
        lots: lotRows.map(([lot, { verdict, measurements }]) => ({
            lot,
            verdict,
            measurements,
        })),
        lotOnsets,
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
/** Conditional on each supplied reading and the stated onset/stability assumptions. Saves nothing. */
export function rankChecks(lab, failure, checks, policy = "step", calibration, options = {}) {
    const baseline = lookBack(lab, failure, policy, calibration, options);
    const ids = new Set((lab.checks ?? []).map((check) => check.id));
    for (const check of checks) {
        if (ids.has(check.id))
            throw new CalibrationError(`duplicate candidate check ${check.id}`);
        ids.add(check.id);
    }
    const rankings = checks.map((check) => {
        const report = lookBack({ ...lab, checks: [...(lab.checks ?? []), check] }, failure, policy, calibration, options);
        const overall = { conforms: 0, fails: 0, remaining: 0 };
        const reviewed = { conforms: 0, fails: 0, remaining: 0 };
        const models = Object.fromEntries(MODELS.map((model) => [model, { conforms: 0, fails: 0, remaining: 0 }]));
        const after = new Map(report.results.map((row) => [row.measurementId, row]));
        for (const row of baseline.results) {
            const result = after.get(row.measurementId);
            for (const counts of [
                ...(row.overall === "indeterminate" ? [overall] : []),
                ...(flagged(row) ? [reviewed] : []),
            ]) {
                if (result.overall === "still conforms")
                    counts.conforms++;
                else if (result.overall === "now fails")
                    counts.fails++;
                else
                    counts.remaining++;
            }
            for (const model of MODELS) {
                if (row.models[model].verdict !== "indeterminate")
                    continue;
                const verdict = result.models[model].verdict;
                if (verdict === "indeterminate")
                    models[model].remaining++;
                else
                    models[model][verdict]++;
            }
        }
        return {
            check: { ...check },
            overall,
            models,
            reviewed,
            checkStability: options.checkStability,
            stableChecks: report.stableChecks ?? [],
        };
    });
    return rankings.sort((a, b) => b.overall.conforms +
        b.overall.fails -
        (a.overall.conforms + a.overall.fails) ||
        MODELS.reduce((total, model) => total +
            b.models[model].conforms +
            b.models[model].fails -
            a.models[model].conforms -
            a.models[model].fails, 0) ||
        a.check.id.localeCompare(b.check.id));
}
//# sourceMappingURL=engine.js.map

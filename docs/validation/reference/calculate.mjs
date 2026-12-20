import {
  adjustments, amendment, failure, lots, measurements, observations, onset, onsetAmendment, standardNominals,
  thermal, thermalMeasurements,
} from "./sample.mjs";

const rootHistory = [
  ...observations[failure.instrument].map(([id, date, deviation, U]) => ({
    id, at: `${date}T09:00:00.000Z`, deviation, U, k: 2,
  })),
  failure,
];

function rootEndpoints(at, pin) {
  const previous = rootHistory.findLast((reading) => reading.at <= at);
  const next = rootHistory.find((reading) => reading.at > at);
  if (previous.at === at || (pin && at < pin && next.at >= pin)) {
    return [previous, previous];
  }
  return [previous, next];
}

function calibrationPath(instrument, at) {
  const adjustment = adjustments.findLast((entry) => entry.instrument === instrument && entry.at <= at);
  if (adjustment.standard in standardNominals) return [adjustment];
  return [adjustment, ...calibrationPath(adjustment.standard, adjustment.at)];
}

function propagate(path, load, reading) {
  const [adjustment, ...parentPath] = path;
  const parent = parentPath.length
    ? propagate(parentPath, adjustment.point, reading)
    : {
        bias: -reading.deviation * (adjustment.point / standardNominals[adjustment.standard]),
        u: reading.U / reading.k * (adjustment.point / standardNominals[adjustment.standard]),
      };
  const scale = load / adjustment.point;
  return {
    bias: parent.bias * scale,
    u: Math.hypot(parent.u * scale, adjustment.U / adjustment.k),
  };
}

function assess(row, pin) {
  const path = calibrationPath(row.instrument, row.at);
  const rootUse = path.at(-1);
  const calibrationIds = path.map(({ id }) => id);
  const inner = [row.lower + row.guard, row.upper - row.guard];
  const outer = [row.lower - row.guard, row.upper + row.guard];
  if (row.value < inner[0] || row.value > inner[1]) {
    throw new Error(`${row.id} falls outside the mass-v3 accepted-input domain`);
  }
  if (rootUse.standard !== failure.instrument) {
    return {
      ...row, calibrationIds, inScope: false, verdict: "out of scope",
      reason: "Adjusted against REF-B before the June REF-100G adjustment",
    };
  }

  const [earlier, step] = rootEndpoints(rootUse.at, pin);
  const stepState = propagate(path, row.value, step);
  const earlierCorrected = row.value - propagate(path, row.value, earlier).bias;
  const stepCorrected = row.value - stepState.bias;
  const boundedLow = Math.min(earlierCorrected, stepCorrected);
  const boundedHigh = Math.max(earlierCorrected, stepCorrected);
  const stepU = row.k * Math.hypot(row.U / row.k, stepState.u);
  // For a residual specified as a span observation, all the relative
  // load ratios telescope to measured load divided by source load.
  const stepSpanU = row.k * Math.hypot(
    row.U / row.k,
    (step.U / step.k) * (row.value / standardNominals[rootUse.standard]),
    ...path.map(({ U, k, point }) => (U / k) * (row.value / point)),
  );
  const evidence = {
    ...row, calibrationIds, inScope: true, rootUseAt: rootUse.at,
    earlierObservation: earlier.id, stepObservation: step.id,
    stepBias: stepState.bias, stepCorrected, stepU, stepSpanU, boundedLow, boundedHigh,
  };

  // All recorded readings were inside the inner band. For these rows the
  // packet's "not made worse" condition reduces to the same inner-band check.
  if (boundedLow >= inner[0] && boundedHigh <= inner[1]) {
    return { ...evidence, verdict: "conform", reason: "Bounded range inside the inner guard limits" };
  }
  if (stepCorrected < outer[0] || stepCorrected > outer[1]) {
    return { ...evidence, verdict: "fail", reason: "Step correction beyond an outer guard limit" };
  }
  return {
    ...evidence, verdict: "indeterminate",
    reason: "Bounded range outside the inner limits and Step within the outer limits",
  };
}

export function assessLab(input, pin) {
  const rows = input.map((row) => assess(row, pin));
  const counts = { conform: 0, fail: 0, indeterminate: 0, "out of scope": 0 };
  const byLot = Object.fromEntries(lots.map(({ lot }) => [lot, 0]));
  const flagged = [];
  const shipped = new Set();
  for (const row of rows) {
    counts[row.verdict]++;
    if (row.verdict === "fail" || row.verdict === "indeterminate") {
      flagged.push(row.id);
      byLot[row.lot]++;
      if (row.shipped) shipped.add(row.customer);
    }
  }
  return {
    rows, counts, byLot,
    flagged: flagged.sort(),
    shippedCustomers: [...shipped].sort(),
  };
}

export function swapValues(input, left, right) {
  const leftValue = input.find(({ id }) => id === left).value;
  const rightValue = input.find(({ id }) => id === right).value;
  return input.map((row) => {
    if (row.id === left) return { ...row, value: rightValue };
    if (row.id === right) return { ...row, value: leftValue };
    return row;
  });
}

export function scenarios() {
  return {
    baseline: assessLab(measurements),
    july: assessLab(measurements, onset.at),
    corrected: assessLab(swapValues(measurements, ...amendment)),
    // Both swaps preserve the saved-onset verdict totals. Only the post-July
    // BAL-03 pair moves a flagged result between lots.
    onsetAmended: assessLab(swapValues(measurements, ...onsetAmendment), onset.at),
    onsetFirstPair: assessLab(swapValues(measurements, ...amendment), onset.at),
  };
}

export function balanceSwaps() {
  const baseline = assessLab(measurements);
  const balanceRows = baseline.rows.filter(({ instrument }) => instrument === "BAL-01");
  return balanceRows.flatMap((left, index) => balanceRows.slice(index + 1).map((right) => {
    const swapped = assessLab(swapValues(measurements, left.id, right.id));
    return {
      left: left.id, right: right.id,
      lots: [left.lot, right.lot].sort().join(" / "),
      bothInScope: left.inScope && right.inScope,
      crossLot: left.lot !== right.lot,
      sameTotals: Object.keys(baseline.counts).every((key) => baseline.counts[key] === swapped.counts[key]),
      reviewChanged: baseline.flagged.join() !== swapped.flagged.join(),
      customersChanged: baseline.shippedCustomers.join() !== swapped.shippedCustomers.join(),
      removedCustomers: baseline.shippedCustomers.filter((customer) => !swapped.shippedCustomers.includes(customer)),
      addedCustomers: swapped.shippedCustomers.filter((customer) => !baseline.shippedCustomers.includes(customer)),
    };
  }));
}

export function exchangeCensus() {
  const baseline = assessLab(measurements);
  return balanceSwaps().filter(({ bothInScope, crossLot }) => bothInScope && crossLot).map((pair) => {
    const report = assessLab(swapValues(measurements, pair.left, pair.right));
    const verdictsChanged = report.rows.some((row, index) => row.verdict !== baseline.rows[index].verdict);
    const category = pair.customersChanged ? "Different shipped customers"
      : pair.reviewChanged ? "Different flagged IDs, same customers"
        : verdictsChanged ? "Same flagged IDs, different verdicts" : "Same individual verdicts";
    return {
      ...pair, verdictsChanged, category,
      removedFlagged: baseline.flagged.filter((id) => !report.flagged.includes(id)),
      addedFlagged: report.flagged.filter((id) => !baseline.flagged.includes(id)),
      report,
    };
  });
}

// Thermal sample: an offset chain in degrees Celsius. Unlike the mass-v3 relative
// links, an offset link carries the parent error unchanged and adds the child's
// as-left error and uncertainty. Ice-point checks on REF-PRT are observations
// bracketing each probe calibration and reading, with no load scaling.
const thermalHistory = [
  ...thermal.history.map(([id, date, deviation, U]) => ({
    id, at: `${date}T09:00:00.000Z`, bias: deviation, u: U / 2,
  })),
  ...(thermal.failure ? [{
    id: thermal.failure.id, at: thermal.failure.at,
    bias: thermal.failure.deviation, u: thermal.failure.U / thermal.failure.k,
  }] : []),
].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

function thermalRootState(when, pin) {
  let knots = thermalHistory;
  let pinnedBase;
  if (pin) {
    const before = knots.filter((knot) => knot.at < pin);
    if (when < pin) knots = before;
    else {
      pinnedBase = before.at(-1);
      knots = knots.filter((knot) => knot.at >= pin);
    }
  }
  const exact = knots.find((knot) => knot.at === when);
  if (exact) return { step: [exact], bounded: [exact] };
  const zero = { id: "zero", at: null, bias: 0, u: 0 };
  if (knots.length === 0) return { step: [zero], bounded: [zero] };
  const next = knots.findIndex((knot) => knot.at >= when);
  const j = next === -1 ? knots.length - 1 : next;
  const step = [knots[j]];
  if (next === -1) return { step, bounded: step };
  const previous = j === 0 ? (pinnedBase ?? zero) : knots[j - 1];
  return { step, bounded: [previous, knots[j]] };
}

function thermalProbeState(probe, pin) {
  const root = thermalRootState(probe.at, pin);
  const ownU = probe.asLeftU / probe.k;
  const carry = (end) => ({
    observation: end.id,
    bias: probe.asLeft + end.bias,
    u: Math.hypot(ownU, end.u),
  });
  return { step: carry(root.step[0]), bounded: root.bounded.map(carry) };
}

function judgeThermal(low, high, limits) {
  if (low >= limits.innerLow && high <= limits.innerHigh) return "conform";
  if (low > limits.outerHigh || high < limits.outerLow) return "fail";
  return "indeterminate";
}

function assessThermalRow(row, pin) {
  const probe = thermal.probes.findLast(
    (entry) => entry.instrument === row.instrument && entry.at <= row.at,
  );
  if (!probe) throw new Error(`${row.id} has no probe calibration before its reading`);
  const state = thermalProbeState(probe, pin);
  const stepCorrected = row.value - state.step.bias;
  const stepU = row.k * Math.hypot(row.U / row.k, state.step.u);
  const biases = state.bounded.map(({ bias }) => bias);
  const boundedLow = row.value - Math.max(...biases);
  const boundedHigh = row.value - Math.min(...biases);
  const limits = {
    innerLow: row.lower + row.guard,
    innerHigh: row.upper - row.guard,
    outerLow: row.lower - row.guard,
    outerHigh: row.upper + row.guard,
  };
  const stepVerdict = judgeThermal(stepCorrected, stepCorrected, limits);
  const boundedVerdict = judgeThermal(boundedLow, boundedHigh, limits);
  const accepted = judgeThermal(row.value, row.value, limits) === "conform";
  const lowBias = Math.min(...biases);
  const highBias = Math.max(...biases);
  const madeWorse =
    (highBias > 0 && boundedLow < limits.innerLow) ||
    (lowBias < 0 && boundedHigh > limits.innerHigh);
  const verdict = !accepted ? "not accepted at release"
    : boundedVerdict === "conform" ? "conform"
      : !madeWorse ? "not made worse"
        : stepVerdict === "fail" ? "fail" : "indeterminate";
  return {
    ...row,
    inScope: true,
    calibrationIds: [probe.id],
    rootObservations: [...new Set(state.bounded.map(({ observation }) => observation))],
    stepBias: state.step.bias,
    stepCorrected,
    stepU,
    boundedLow,
    boundedHigh,
    stepVerdict,
    boundedVerdict,
    verdict,
  };
}

export function assessThermal(input, pin) {
  const rows = input.map((row) => assessThermalRow(row, pin));
  const counts = {
    conform: 0, fail: 0, indeterminate: 0,
    "not made worse": 0, "not accepted at release": 0, "out of scope": 0,
  };
  const byLot = Object.fromEntries(thermal.lots.map(({ lot }) => [lot, 0]));
  const flagged = [];
  const shipped = new Set();
  for (const row of rows) {
    counts[row.verdict]++;
    if (["fail", "indeterminate", "not accepted at release"].includes(row.verdict)) {
      flagged.push(row.id);
      byLot[row.lot]++;
      if (row.shipped) shipped.add(row.customer);
    }
  }
  return { rows, counts, byLot, flagged: flagged.sort(), shippedCustomers: [...shipped].sort() };
}

export function thermalScenarios() {
  return {
    baseline: assessThermal(thermalMeasurements),
    deviationPinned: assessThermal(thermalMeasurements, thermal.deviation.at),
  };
}

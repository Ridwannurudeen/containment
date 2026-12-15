import {
  adjustments, amendment, failure, lots, measurements, observations, onset, onsetAmendment, standardNominals,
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

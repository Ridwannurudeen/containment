import { readFileSync, writeFileSync } from "node:fs";
import { exchangeCensus, scenarios } from "./calculate.mjs";
import { amendment, failure, lots } from "./sample.mjs";

const CATEGORY_ORDER = [
  "Same individual verdicts",
  "Same flagged IDs, different verdicts",
  "Different flagged IDs, same customers",
  "Different shipped customers",
];

const CATEGORY_LINES = {
  "Same individual verdicts": ["Same individual", "verdicts"],
  "Same flagged IDs, different verdicts": ["Same flagged IDs,", "different verdicts"],
  "Different flagged IDs, same customers": ["Different flagged IDs,", "same customers"],
  "Different shipped customers": ["Different shipped", "customers"],
};

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatMg(value) {
  return value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

function totalsString(counts) {
  return `${counts.conform} / ${counts.fail} / ${counts.indeterminate}`;
}

function shortCustomerList(customers) {
  return customers.map((customer) => customer.replace(/^Fictional Customer\s+/, "")).join(", ");
}

function formatCustomerDelta(removed, added) {
  if (removed.length > 0 && added.length === 0) {
    return `${removed.join(", ")} cleared`;
  }
  if (added.length > 0 && removed.length === 0) {
    return `${added.join(", ")} added`;
  }
  if (removed.length > 0 && added.length > 0) {
    return `-${removed.join(", ")} / +${added.join(", ")}`;
  }
  return "Customer review unchanged";
}

function summarizeReport(report, pairIds) {
  const [leftId, rightId] = pairIds;
  const left = report.rows.find((row) => row.id === leftId);
  const right = report.rows.find((row) => row.id === rightId);
  const inScope = report.rows.filter((row) => row.inScope).length;
  return {
    counts: { ...report.counts },
    inScope,
    total: report.rows.length,
    byLot: { ...report.byLot },
    shippedCustomers: [...report.shippedCustomers],
    unshippedFlaggedLots: lots
      .filter(({ lot, shipped }) => !shipped && report.byLot[lot] > 0)
      .map(({ lot }) => lot),
    exchangedReadings: {
      [leftId]: {
        value: left.value,
        stepCorrected: Number(formatMg(left.stepCorrected)),
        verdict: left.verdict,
        lot: left.lot,
      },
      [rightId]: {
        value: right.value,
        stepCorrected: Number(formatMg(right.stepCorrected)),
        verdict: right.verdict,
        lot: right.lot,
      },
    },
  };
}

function buildCensusData() {
  const { baseline, corrected } = scenarios();
  const pairs = exchangeCensus();

  const sameCustomerFlagChanged = pairs.filter(
    (pair) => pair.category === "Different flagged IDs, same customers",
  );
  if (sameCustomerFlagChanged.some((pair) => pair.customersChanged)) {
    throw new Error("Expected no customer change in 'Different flagged IDs, same customers'");
  }

  const customerChangingPairs = pairs.filter(
    (pair) => pair.category === "Different shipped customers",
  );
  if (customerChangingPairs.length === 0) {
    throw new Error("Expected at least one pair in 'Different shipped customers'");
  }
  const firstCustomerDelta = JSON.stringify({
    removed: customerChangingPairs[0].removedCustomers,
    added: customerChangingPairs[0].addedCustomers,
  });
  for (const pair of customerChangingPairs) {
    const delta = JSON.stringify({
      removed: pair.removedCustomers,
      added: pair.addedCustomers,
    });
    if (delta !== firstCustomerDelta) {
      throw new Error("Customer-changing census pairs do not share a uniform customer delta");
    }
  }
  const shippedCustomerChange = {
    removed: [...customerChangingPairs[0].removedCustomers],
    added: [...customerChangingPairs[0].addedCustomers],
  };

  const byCategory = CATEGORY_ORDER.map((category) => ({
    category,
    count: pairs.filter((pair) => pair.category === category).length,
  }));

  const lotPairings = [
    ["GP-26Q2 / GP-26Q3", "Q2 ↔ Q3"],
    ["GP-26Q2 / GP-26Q4", "Q2 ↔ Q4"],
    ["GP-26Q3 / GP-26Q4", "Q3 ↔ Q4"],
  ].map(([key, label]) => {
    const group = pairs.filter((pair) => pair.lots === key);
    return {
      pairing: label,
      eligible: group.length,
      totalsPreserved: group.filter((pair) => pair.sameTotals).length,
      flaggedIdsChanged: group.filter((pair) => pair.reviewChanged).length,
      shippedCustomersChanged: group.filter((pair) => pair.customersChanged).length,
    };
  });

  const baseSummary = summarizeReport(baseline, amendment);
  const corrSummary = summarizeReport(corrected, amendment);
  const total = pairs.length;
  const totalsPreserved = pairs.filter((pair) => pair.sameTotals).length;
  const flaggedIdsChanged = pairs.filter((pair) => pair.reviewChanged).length;
  const shippedCustomersChanged = pairs.filter((pair) => pair.customersChanged).length;

  return {
    failureId: failure.id,
    amendment: [...amendment],
    swapLabel: `${amendment[0]} ↔ ${amendment[1]}`,
    ledger: {
      baseline: baseSummary,
      corrected: corrSummary,
      deltas: {
        totalsChanged: Object.keys(baseSummary.counts).some(
          (key) => baseSummary.counts[key] !== corrSummary.counts[key],
        ),
        byLot: Object.fromEntries(
          lots.map(({ lot }) => [lot, corrSummary.byLot[lot] - baseSummary.byLot[lot]]),
        ),
        customersRemoved: baseSummary.shippedCustomers.filter(
          (customer) => !corrSummary.shippedCustomers.includes(customer),
        ),
        customersAdded: corrSummary.shippedCustomers.filter(
          (customer) => !baseSummary.shippedCustomers.includes(customer),
        ),
      },
    },
    census: {
      total,
      totalsPreserved,
      flaggedIdsChanged,
      shippedCustomersChanged,
      caption: `Swapping two readings under the same correction cannot move the totals; ${shippedCustomersChanged} of these ${total} swaps change which shipped customers need review`,
      shippedCustomerChange,
      byCategory,
      byLotPairing: lotPairings,
    },
  };
}

function verdictBadge(verdict, rightX, y, fontSize = 11) {
  const palette = verdict === "conform"
    ? { bg: "#DCFFF1", border: "#7EE2B8", text: "#1F845A", label: "CONFORM" }
    : verdict === "fail"
      ? { bg: "#FFECEB", border: "#FD9891", text: "#C9372C", label: "FAIL" }
      : { bg: "#FFF7D6", border: "#F5CD47", text: "#945200", label: "INDETERMINATE" };
  const large = fontSize >= 14;
  const w = verdict === "indeterminate" ? (large ? 148 : 132) : (large ? 104 : 96);
  const h = large ? 28 : 26;
  const x = rightX - w;
  const textY = y + (large ? 19 : 17);
  return [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${palette.bg}" stroke="${palette.border}" stroke-width="1"/>`,
    `<text x="${x + w / 2}" y="${textY}" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="${fontSize}" font-weight="700" fill="${palette.text}">${palette.label}</text>`,
  ].join("");
}

function renderHeroLedgerSvg(data) {
  const { baseline, corrected, deltas } = data.ledger;
  const [leftId, rightId] = data.amendment;
  const baseLeft = baseline.exchangedReadings[leftId];
  const baseRight = baseline.exchangedReadings[rightId];
  const corrLeft = corrected.exchangedReadings[leftId];
  const corrRight = corrected.exchangedReadings[rightId];

  const totalsStr = totalsString(baseline.counts);
  const q2Shift = `${baseline.byLot["GP-26Q2"]} → ${corrected.byLot["GP-26Q2"]}`;
  const q4Shift = `${baseline.byLot["GP-26Q4"]} → ${corrected.byLot["GP-26Q4"]}`;
  const baseCust = baseline.shippedCustomers.join(", ");
  const corrCust = corrected.shippedCustomers.join(", ");
  const footerDelta = formatCustomerDelta(deltas.customersRemoved, deltas.customersAdded);

  const lotRow = (lotName, beforeVal, afterVal, y, highlight) => {
    const delta = afterVal - beforeVal;
    const deltaText = delta === 0 ? "0" : delta > 0 ? `+${delta}` : `${delta}`;
    const pillBg = delta < 0 ? "#DCFFF1" : delta > 0 ? "#FFECEB" : "#F1F2F4";
    const pillText = delta < 0 ? "#1F845A" : delta > 0 ? "#C9372C" : "#626F86";
    return [
      `<rect x="64" y="${y}" width="1072" height="40" rx="8" fill="${highlight ? "#F7F8FA" : "#FFFFFF"}" stroke="#E6E8EC" stroke-width="1"/>`,
      `<text x="84" y="${y + 25}" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${escapeXml(lotName)}</text>`,
      `<text x="270" y="${y + 25}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" fill="#44546F">${escapeXml(lots.find((l) => l.lot === lotName).shipped ? "Shipped" : "Unshipped (held)")}</text>`,
      `<text x="580" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="700" fill="#172B4D">${beforeVal}</text>`,
      `<text x="820" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="700" fill="#172B4D">${afterVal}</text>`,
      `<rect x="985" y="${y + 7}" width="120" height="26" rx="13" fill="${pillBg}"/>`,
      `<text x="1045" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" font-weight="700" fill="${pillText}">${escapeXml(delta === 0 ? "unchanged (0)" : `${beforeVal} → ${afterVal} (${deltaText})`)}</text>`,
    ].join("");
  };

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 760" width="1200" height="760" role="img" aria-label="Before and After consequence ledger for ${escapeXml(data.swapLabel)}">`,
    `<rect width="1200" height="760" fill="#F4F5F7"/>`,
    `<rect x="28" y="24" width="1144" height="712" rx="16" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1.5"/>`,

    `<text x="64" y="64" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="13" font-weight="700" letter-spacing="1.2" fill="#0C66E4">CONTAINMENT · BEFORE / AFTER CONSEQUENCE LEDGER</text>`,
    `<text x="64" y="102" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="30" font-weight="800" fill="#172B4D">Totals stay ${escapeXml(totalsStr)} — customer notification changes</text>`,
    `<text x="64" y="130" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="15" fill="#44546F">Look-back ${escapeXml(data.failureId)} · Unpinned Step · Exchange ${escapeXml(data.swapLabel)} (${baseline.inScope} in scope, ${baseline.counts["out of scope"]} out of scope)</text>`,

    `<rect x="64" y="154" width="340" height="106" rx="12" fill="#F7F8FA" stroke="#DFE1E6" stroke-width="1"/>`,
    `<text x="84" y="180" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">VERDICT TOTALS (UNCHANGED)</text>`,
    `<text x="84" y="218" font-family="'Cascadia Mono', Consolas, monospace" font-size="30" font-weight="800" fill="#172B4D">${escapeXml(totalsStr)}</text>`,
    `<text x="84" y="244" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" fill="#44546F">${baseline.counts.conform} conform · ${baseline.counts.fail} fail · ${baseline.counts.indeterminate} indeterminate</text>`,

    `<rect x="430" y="154" width="340" height="106" rx="12" fill="#E9F2FF" stroke="#85B8FF" stroke-width="1"/>`,
    `<text x="450" y="180" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#0055CC">FLAGGED LOT SHIFT</text>`,
    `<text x="450" y="214" font-family="'Cascadia Mono', Consolas, monospace" font-size="22" font-weight="800" fill="#172B4D">GP-26Q2: ${escapeXml(q2Shift)}</text>`,
    `<text x="450" y="244" font-family="'Cascadia Mono', Consolas, monospace" font-size="22" font-weight="800" fill="#172B4D">GP-26Q4: ${escapeXml(q4Shift)}</text>`,

    `<rect x="796" y="154" width="340" height="106" rx="12" fill="#DCFFF1" stroke="#7EE2B8" stroke-width="1"/>`,
    `<text x="816" y="180" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#1F845A">SHIPPED CUSTOMERS REQUIRING REVIEW</text>`,
    `<text x="816" y="212" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" fill="#44546F">${escapeXml(baseCust)}</text>`,
    `<text x="816" y="242" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="18" font-weight="800" fill="#1F845A">→ ${escapeXml(corrCust)}</text>`,

    `<rect x="64" y="282" width="524" height="154" rx="12" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1"/>`,
    `<text x="84" y="310" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" font-weight="700" letter-spacing="0.8" fill="#626F86">BEFORE · SAVED STEP</text>`,
    `<text x="84" y="346" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(leftId)} (${escapeXml(baseLeft.lot)})</text>`,
    `<text x="84" y="368" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${baseLeft.value} mg → ${formatMg(baseLeft.stepCorrected)} mg</text>`,
    verdictBadge(baseLeft.verdict, 568, 344),
    `<text x="84" y="400" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(rightId)} (${escapeXml(baseRight.lot)})</text>`,
    `<text x="84" y="422" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${baseRight.value} mg → ${formatMg(baseRight.stepCorrected)} mg</text>`,
    verdictBadge(baseRight.verdict, 568, 398),

    `<rect x="612" y="282" width="524" height="154" rx="12" fill="#FFFFFF" stroke="#85B8FF" stroke-width="1.5"/>`,
    `<text x="632" y="310" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" font-weight="700" letter-spacing="0.8" fill="#0055CC">AFTER · ${escapeXml(data.swapLabel)}</text>`,
    `<text x="632" y="346" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(leftId)} (${escapeXml(corrLeft.lot)})</text>`,
    `<text x="632" y="368" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${corrLeft.value} mg → ${formatMg(corrLeft.stepCorrected)} mg</text>`,
    verdictBadge(corrLeft.verdict, 1116, 344),
    `<text x="632" y="400" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(rightId)} (${escapeXml(corrRight.lot)})</text>`,
    `<text x="632" y="422" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${corrRight.value} mg → ${formatMg(corrRight.stepCorrected)} mg</text>`,
    verdictBadge(corrRight.verdict, 1116, 398),

    `<text x="84" y="472" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">LOT</text>`,
    `<text x="270" y="472" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">STATUS</text>`,
    `<text x="580" y="472" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">BEFORE</text>`,
    `<text x="820" y="472" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">AFTER</text>`,
    `<text x="1045" y="472" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">CHANGE</text>`,

    lotRow("GP-26Q1", baseline.byLot["GP-26Q1"], corrected.byLot["GP-26Q1"], 486, false),
    lotRow("GP-26Q2", baseline.byLot["GP-26Q2"], corrected.byLot["GP-26Q2"], 534, true),
    lotRow("GP-26Q3", baseline.byLot["GP-26Q3"], corrected.byLot["GP-26Q3"], 582, false),
    lotRow("GP-26Q4", baseline.byLot["GP-26Q4"], corrected.byLot["GP-26Q4"], 630, true),

    `<text x="64" y="706" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" fill="#626F86">Generated from docs/validation/reference/calculate.mjs · Fictional mass-v3 dataset (${baseline.total} measurements)</text>`,
    `<text x="1136" y="706" text-anchor="end" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" font-weight="700" fill="#1F845A">${escapeXml(footerDelta)}</text>`,
    `</svg>`,
  ].join("\n");
}

function renderHeroLedgerSquareSvg(data) {
  const { baseline, corrected, deltas } = data.ledger;
  const [leftId, rightId] = data.amendment;
  const baseLeft = baseline.exchangedReadings[leftId];
  const baseRight = baseline.exchangedReadings[rightId];
  const corrLeft = corrected.exchangedReadings[leftId];
  const corrRight = corrected.exchangedReadings[rightId];

  const totalsStr = totalsString(baseline.counts);
  const q2Shift = `${baseline.byLot["GP-26Q2"]} → ${corrected.byLot["GP-26Q2"]}`;
  const q4Shift = `${baseline.byLot["GP-26Q4"]} → ${corrected.byLot["GP-26Q4"]}`;
  const baseCust = baseline.shippedCustomers.join(", ");
  const corrCust = corrected.shippedCustomers.join(", ");
  const footerDelta = formatCustomerDelta(deltas.customersRemoved, deltas.customersAdded);

  const lotRow = (lotName, beforeVal, afterVal, y, highlight) => {
    const delta = afterVal - beforeVal;
    const deltaText = delta === 0 ? "0" : delta > 0 ? `+${delta}` : `${delta}`;
    const pillBg = delta < 0 ? "#DCFFF1" : delta > 0 ? "#FFECEB" : "#F1F2F4";
    const pillText = delta < 0 ? "#1F845A" : delta > 0 ? "#C9372C" : "#626F86";
    return [
      `<rect x="56" y="${y}" width="968" height="46" rx="8" fill="${highlight ? "#F7F8FA" : "#FFFFFF"}" stroke="#E6E8EC" stroke-width="1"/>`,
      `<text x="76" y="${y + 29}" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="700" fill="#172B4D">${escapeXml(lotName)}</text>`,
      `<text x="230" y="${y + 29}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="15" fill="#44546F">${escapeXml(lots.find((l) => l.lot === lotName).shipped ? "Shipped" : "Unshipped (held)")}</text>`,
      `<text x="515" y="${y + 29}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="17" font-weight="700" fill="#172B4D">${beforeVal}</text>`,
      `<text x="700" y="${y + 29}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="17" font-weight="700" fill="#172B4D">${afterVal}</text>`,
      `<rect x="832" y="${y + 9}" width="168" height="28" rx="14" fill="${pillBg}"/>`,
      `<text x="916" y="${y + 28}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="${pillText}">${escapeXml(delta === 0 ? "unchanged (0)" : `${beforeVal} → ${afterVal} (${deltaText})`)}</text>`,
    ].join("");
  };

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1080" width="1080" height="1080" role="img" aria-label="Before and After consequence ledger (square 1080x1080) for ${escapeXml(data.swapLabel)}">`,
    `<rect width="1080" height="1080" fill="#F4F5F7"/>`,
    `<rect x="24" y="24" width="1032" height="1032" rx="16" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1.5"/>`,

    `<text x="56" y="64" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="14" font-weight="700" letter-spacing="1.2" fill="#0C66E4">CONTAINMENT · BEFORE / AFTER CONSEQUENCE LEDGER</text>`,
    `<text x="56" y="102" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="27" font-weight="800" fill="#172B4D">Totals stay ${escapeXml(totalsStr)} — customer notification changes</text>`,
    `<text x="56" y="132" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="15" fill="#44546F"><tspan x="56" y="132">Look-back ${escapeXml(data.failureId)} · Unpinned Step</tspan><tspan x="56" dy="22">Exchange ${escapeXml(data.swapLabel)} (${baseline.inScope} in scope, ${baseline.counts["out of scope"]} out of scope)</tspan></text>`,

    `<rect x="56" y="176" width="474" height="114" rx="12" fill="#F7F8FA" stroke="#DFE1E6" stroke-width="1"/>`,
    `<text x="76" y="206" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">VERDICT TOTALS (UNCHANGED)</text>`,
    `<text x="76" y="246" font-family="'Cascadia Mono', Consolas, monospace" font-size="32" font-weight="800" fill="#172B4D">${escapeXml(totalsStr)}</text>`,
    `<text x="76" y="274" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="15" fill="#44546F">${baseline.counts.conform} conform · ${baseline.counts.fail} fail · ${baseline.counts.indeterminate} indeterminate</text>`,

    `<rect x="550" y="176" width="474" height="114" rx="12" fill="#E9F2FF" stroke="#85B8FF" stroke-width="1"/>`,
    `<text x="570" y="206" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#0055CC">FLAGGED LOT SHIFT</text>`,
    `<text x="570" y="242" font-family="'Cascadia Mono', Consolas, monospace" font-size="22" font-weight="800" fill="#172B4D">GP-26Q2: ${escapeXml(q2Shift)}</text>`,
    `<text x="570" y="274" font-family="'Cascadia Mono', Consolas, monospace" font-size="22" font-weight="800" fill="#172B4D">GP-26Q4: ${escapeXml(q4Shift)}</text>`,

    `<rect x="56" y="306" width="968" height="106" rx="12" fill="#DCFFF1" stroke="#7EE2B8" stroke-width="1"/>`,
    `<text x="76" y="336" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#1F845A">SHIPPED CUSTOMERS REQUIRING REVIEW</text>`,
    `<text x="76" y="366" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="16" font-weight="700" fill="#44546F">${escapeXml(baseCust)}</text>`,
    `<text x="76" y="396" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="20" font-weight="800" fill="#1F845A">→ ${escapeXml(corrCust)}</text>`,

    `<rect x="56" y="428" width="474" height="190" rx="12" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1"/>`,
    `<text x="76" y="458" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">BEFORE · SAVED STEP</text>`,
    `<text x="76" y="498" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${escapeXml(leftId)} (${escapeXml(baseLeft.lot)})</text>`,
    `<text x="76" y="522" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" fill="#44546F">${baseLeft.value} mg → ${formatMg(baseLeft.stepCorrected)} mg</text>`,
    verdictBadge(baseLeft.verdict, 512, 494, 14),
    `<text x="76" y="564" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${escapeXml(rightId)} (${escapeXml(baseRight.lot)})</text>`,
    `<text x="76" y="588" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" fill="#44546F">${baseRight.value} mg → ${formatMg(baseRight.stepCorrected)} mg</text>`,
    verdictBadge(baseRight.verdict, 512, 560, 14),

    `<rect x="550" y="428" width="474" height="190" rx="12" fill="#FFFFFF" stroke="#85B8FF" stroke-width="1.5"/>`,
    `<text x="570" y="458" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#0055CC">AFTER · ${escapeXml(data.swapLabel)}</text>`,
    `<text x="570" y="498" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${escapeXml(leftId)} (${escapeXml(corrLeft.lot)})</text>`,
    `<text x="570" y="522" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" fill="#44546F">${corrLeft.value} mg → ${formatMg(corrLeft.stepCorrected)} mg</text>`,
    verdictBadge(corrLeft.verdict, 1006, 494, 14),
    `<text x="570" y="564" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${escapeXml(rightId)} (${escapeXml(corrRight.lot)})</text>`,
    `<text x="570" y="588" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" fill="#44546F">${corrRight.value} mg → ${formatMg(corrRight.stepCorrected)} mg</text>`,
    verdictBadge(corrRight.verdict, 1006, 560, 14),

    `<text x="76" y="660" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">LOT</text>`,
    `<text x="230" y="660" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">STATUS</text>`,
    `<text x="515" y="660" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">BEFORE</text>`,
    `<text x="700" y="660" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">AFTER</text>`,
    `<text x="916" y="660" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">CHANGE</text>`,

    lotRow("GP-26Q1", baseline.byLot["GP-26Q1"], corrected.byLot["GP-26Q1"], 676, false),
    lotRow("GP-26Q2", baseline.byLot["GP-26Q2"], corrected.byLot["GP-26Q2"], 734, true),
    lotRow("GP-26Q3", baseline.byLot["GP-26Q3"], corrected.byLot["GP-26Q3"], 792, false),
    lotRow("GP-26Q4", baseline.byLot["GP-26Q4"], corrected.byLot["GP-26Q4"], 850, true),

    `<text x="56" y="968" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" fill="#626F86">Generated from docs/validation/reference/calculate.mjs · Fictional mass-v3 dataset (${baseline.total} measurements)</text>`,
    `<text x="56" y="1006" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#1F845A">${escapeXml(footerDelta)}</text>`,
    `</svg>`,
  ].join("\n");
}

function cardSubtitleFor(idx, data) {
  if (idx === 0) return "Individual verdicts unchanged";
  if (idx === 1) return "Fail vs indeterminate shift";
  if (idx === 2) {
    return `Customer list stays ${shortCustomerList(data.ledger.baseline.shippedCustomers)}`;
  }
  const { removed, added } = data.census.shippedCustomerChange;
  return formatCustomerDelta(removed, added);
}

function renderSwapCensusSvg(data) {
  const { total, totalsPreserved, caption, byCategory, byLotPairing } = data.census;
  const [captionLine1, captionLine2] = caption.includes("; ")
    ? caption.split("; ").map((part, idx) => (idx === 0 ? `${part};` : part))
    : [caption, ""];
  const totalsStr = totalsString(data.ledger.baseline.counts);
  const barX = 64;
  const barY = 178;
  const barWidth = 1072;
  const barHeight = 52;

  const palette = [
    { fill: "#DDE2EA", text: "#172B4D", cardBg: "#F7F8FA", border: "#DFE1E6" },
    { fill: "#F5CD47", text: "#533F04", cardBg: "#FFF7D6", border: "#F5CD47" },
    { fill: "#579DFF", text: "#09326C", cardBg: "#E9F2FF", border: "#85B8FF" },
    { fill: "#1F845A", text: "#FFFFFF", cardBg: "#DCFFF1", border: "#7EE2B8" },
  ];

  let cursorX = barX;
  const segments = byCategory.map((item, idx) => {
    const isLast = idx === byCategory.length - 1;
    const width = isLast
      ? barX + barWidth - cursorX
      : Math.round((item.count / total) * barWidth);
    const x = cursorX;
    cursorX += width;
    return { ...item, x, width, style: palette[idx] };
  });

  const pairingRows = [
    ...byLotPairing,
    {
      pairing: "All cross-lot pairs",
      eligible: total,
      totalsPreserved,
      flaggedIdsChanged: data.census.flaggedIdsChanged,
      shippedCustomersChanged: data.census.shippedCustomersChanged,
    },
  ];

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 760" width="1200" height="760" role="img" aria-label="${total}-swap census breakdown">`,
    `<rect width="1200" height="760" fill="#F4F5F7"/>`,
    `<rect x="28" y="24" width="1144" height="712" rx="16" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1.5"/>`,

    `<text x="64" y="64" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="13" font-weight="700" letter-spacing="1.2" fill="#0C66E4">CONTAINMENT · BAL-01 CROSS-LOT SWAP CENSUS</text>`,
    `<text x="64" y="102" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="30" font-weight="800" fill="#172B4D">${total} cross-lot value exchanges preserve ${escapeXml(totalsStr)}</text>`,
    `<text x="64" y="130" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="15" fill="#44546F">${totalsPreserved} of ${total} in-scope BAL-01 pairs keep identical totals, while ${data.census.flaggedIdsChanged} alter flagged IDs and ${data.census.shippedCustomersChanged} change customer review</text>`,

    `<text x="64" y="166" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">CONSEQUENCE DISTRIBUTION ACROSS ${total} EXCHANGES</text>`,
    ...segments.map((seg) => [
      `<rect x="${seg.x}" y="${barY}" width="${seg.width}" height="${barHeight}" fill="${seg.style.fill}" stroke="#FFFFFF" stroke-width="2"/>`,
      seg.width >= 48
        ? `<text x="${seg.x + seg.width / 2}" y="${barY + 32}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="17" font-weight="800" fill="${seg.style.text}">${seg.count}</text>`
        : "",
    ].join("")),

    ...segments.map((seg, idx) => {
      const cardW = 256;
      const cardX = 64 + idx * 272;
      const pct = ((seg.count / total) * 100).toFixed(1);
      const [line1, line2] = CATEGORY_LINES[seg.category] ?? [seg.category, ""];
      const subtitle = cardSubtitleFor(idx, data);
      return [
        `<rect x="${cardX}" y="250" width="${cardW}" height="138" rx="12" fill="${seg.style.cardBg}" stroke="${seg.style.border}" stroke-width="1.2"/>`,
        `<text x="${cardX + 18}" y="290" font-family="'Cascadia Mono', Consolas, monospace" font-size="32" font-weight="800" fill="#172B4D">${seg.count}</text>`,
        `<text x="${cardX + cardW - 18}" y="286" text-anchor="end" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#44546F">${pct}%</text>`,
        `<text x="${cardX + 18}" y="318" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" fill="#172B4D"><tspan x="${cardX + 18}" y="318">${escapeXml(line1)}</tspan><tspan x="${cardX + 18}" dy="18">${escapeXml(line2)}</tspan></text>`,
        `<text x="${cardX + 18}" y="368" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" fill="#44546F">${escapeXml(subtitle)}</text>`,
      ].join("");
    }),

    `<text x="84" y="424" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">LOT PAIRING</text>`,
    `<text x="390" y="424" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">ELIGIBLE</text>`,
    `<text x="590" y="424" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">TOTALS PRESERVED</text>`,
    `<text x="815" y="424" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">FLAGGED IDS CHANGED</text>`,
    `<text x="1040" y="424" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">CUSTOMERS CHANGED</text>`,

    ...pairingRows.map((row, idx) => {
      const y = 438 + idx * 46;
      const isTotal = idx === pairingRows.length - 1;
      return [
        `<rect x="64" y="${y}" width="1072" height="38" rx="8" fill="${isTotal ? "#E9F2FF" : idx % 2 === 1 ? "#F7F8FA" : "#FFFFFF"}" stroke="${isTotal ? "#85B8FF" : "#E6E8EC"}" stroke-width="1"/>`,
        `<text x="84" y="${y + 24}" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="${isTotal ? "800" : "700"}" fill="#172B4D">${escapeXml(row.pairing)}</text>`,
        `<text x="390" y="${y + 24}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${row.eligible}</text>`,
        `<text x="590" y="${y + 24}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${row.totalsPreserved}</text>`,
        `<text x="815" y="${y + 24}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${row.flaggedIdsChanged}</text>`,
        `<text x="1040" y="${y + 24}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="800" fill="${row.shippedCustomersChanged > 0 ? "#1F845A" : "#44546F"}">${row.shippedCustomersChanged}</text>`,
      ].join("");
    }),

    `<rect x="64" y="624" width="1072" height="72" rx="12" fill="#172B4D"/>`,
    `<text x="600" y="651" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF"><tspan x="600" y="651">${escapeXml(captionLine1)}</tspan><tspan x="600" dy="26">${escapeXml(captionLine2)}</tspan></text>`,
    `<text x="64" y="714" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" fill="#626F86">Generated from docs/validation/reference/calculate.mjs · Fictional mass-v3 dataset (${data.ledger.baseline.total} measurements)</text>`,
    `</svg>`,
  ].join("\n");
}

function renderSwapCensusSquareSvg(data) {
  const { total, totalsPreserved, caption, byCategory, byLotPairing } = data.census;
  const totalsStr = totalsString(data.ledger.baseline.counts);
  const barX = 56;
  const barY = 204;
  const barWidth = 968;
  const barHeight = 54;

  const palette = [
    { fill: "#DDE2EA", text: "#172B4D", cardBg: "#F7F8FA", border: "#DFE1E6" },
    { fill: "#F5CD47", text: "#533F04", cardBg: "#FFF7D6", border: "#F5CD47" },
    { fill: "#579DFF", text: "#09326C", cardBg: "#E9F2FF", border: "#85B8FF" },
    { fill: "#1F845A", text: "#FFFFFF", cardBg: "#DCFFF1", border: "#7EE2B8" },
  ];

  let cursorX = barX;
  const segments = byCategory.map((item, idx) => {
    const isLast = idx === byCategory.length - 1;
    const width = isLast
      ? barX + barWidth - cursorX
      : Math.round((item.count / total) * barWidth);
    const x = cursorX;
    cursorX += width;
    return { ...item, x, width, style: palette[idx] };
  });

  const pairingRows = [
    ...byLotPairing,
    {
      pairing: "All cross-lot pairs",
      eligible: total,
      totalsPreserved,
      flaggedIdsChanged: data.census.flaggedIdsChanged,
      shippedCustomersChanged: data.census.shippedCustomersChanged,
    },
  ];

  const [captionLine1, captionLine2] = caption.includes("; ")
    ? caption.split("; ").map((part, idx) => (idx === 0 ? `${part};` : part))
    : [caption, ""];

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1080" width="1080" height="1080" role="img" aria-label="${total}-swap census breakdown (square 1080x1080)">`,
    `<rect width="1080" height="1080" fill="#F4F5F7"/>`,
    `<rect x="24" y="24" width="1032" height="1032" rx="16" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1.5"/>`,

    `<text x="56" y="64" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="14" font-weight="700" letter-spacing="1.2" fill="#0C66E4">CONTAINMENT · BAL-01 CROSS-LOT SWAP CENSUS</text>`,
    `<text x="56" y="102" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="27" font-weight="800" fill="#172B4D">${total} cross-lot value exchanges preserve ${escapeXml(totalsStr)}</text>`,
    `<text x="56" y="132" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="15" fill="#44546F"><tspan x="56" y="132">${totalsPreserved} of ${total} in-scope BAL-01 pairs keep identical totals,</tspan><tspan x="56" dy="22">while ${data.census.flaggedIdsChanged} alter flagged IDs and ${data.census.shippedCustomersChanged} change customer review</tspan></text>`,

    `<text x="56" y="190" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">CONSEQUENCE DISTRIBUTION ACROSS ${total} EXCHANGES</text>`,
    ...segments.map((seg) => [
      `<rect x="${seg.x}" y="${barY}" width="${seg.width}" height="${barHeight}" fill="${seg.style.fill}" stroke="#FFFFFF" stroke-width="2"/>`,
      seg.width >= 44
        ? `<text x="${seg.x + seg.width / 2}" y="${barY + 34}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="18" font-weight="800" fill="${seg.style.text}">${seg.count}</text>`
        : "",
    ].join("")),

    ...segments.map((seg, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cardW = 474;
      const cardH = 114;
      const cardX = 56 + col * 494;
      const cardY = 278 + row * 130;
      const pct = ((seg.count / total) * 100).toFixed(1);
      const subtitle = cardSubtitleFor(idx, data);
      return [
        `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="12" fill="${seg.style.cardBg}" stroke="${seg.style.border}" stroke-width="1.2"/>`,
        `<text x="${cardX + 20}" y="${cardY + 42}" font-family="'Cascadia Mono', Consolas, monospace" font-size="32" font-weight="800" fill="#172B4D">${seg.count}</text>`,
        `<text x="${cardX + cardW - 20}" y="${cardY + 38}" text-anchor="end" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#44546F">${pct}%</text>`,
        `<text x="${cardX + 20}" y="${cardY + 72}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="16" font-weight="700" fill="#172B4D">${escapeXml(seg.category)}</text>`,
        `<text x="${cardX + 20}" y="${cardY + 96}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" fill="#44546F">${escapeXml(subtitle)}</text>`,
      ].join("");
    }),

    `<text x="76" y="576" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">LOT PAIRING</text>`,
    `<text x="360" y="576" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86">ELIGIBLE</text>`,
    `<text x="530" y="558" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86"><tspan x="530" y="558">TOTALS</tspan><tspan x="530" dy="18">PRESERVED</tspan></text>`,
    `<text x="730" y="558" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86"><tspan x="730" y="558">FLAGGED IDS</tspan><tspan x="730" dy="18">CHANGED</tspan></text>`,
    `<text x="935" y="558" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" letter-spacing="0.6" fill="#626F86"><tspan x="935" y="558">CUSTOMERS</tspan><tspan x="935" dy="18">CHANGED</tspan></text>`,

    ...pairingRows.map((row, idx) => {
      const y = 594 + idx * 58;
      const isTotal = idx === pairingRows.length - 1;
      return [
        `<rect x="56" y="${y}" width="968" height="48" rx="8" fill="${isTotal ? "#E9F2FF" : idx % 2 === 1 ? "#F7F8FA" : "#FFFFFF"}" stroke="${isTotal ? "#85B8FF" : "#E6E8EC"}" stroke-width="1"/>`,
        `<text x="76" y="${y + 30}" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="${isTotal ? "800" : "700"}" fill="#172B4D">${escapeXml(row.pairing)}</text>`,
        `<text x="360" y="${y + 30}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="700" fill="#172B4D">${row.eligible}</text>`,
        `<text x="530" y="${y + 30}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="700" fill="#172B4D">${row.totalsPreserved}</text>`,
        `<text x="730" y="${y + 30}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="700" fill="#172B4D">${row.flaggedIdsChanged}</text>`,
        `<text x="935" y="${y + 30}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="16" font-weight="800" fill="${row.shippedCustomersChanged > 0 ? "#1F845A" : "#44546F"}">${row.shippedCustomersChanged}</text>`,
      ].join("");
    }),

    `<rect x="56" y="846" width="968" height="86" rx="12" fill="#172B4D"/>`,
    `<text x="540" y="882" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF"><tspan x="540" y="882">${escapeXml(captionLine1)}</tspan><tspan x="540" dy="26">${escapeXml(captionLine2)}</tspan></text>`,
    `<text x="56" y="996" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" fill="#626F86">Generated from docs/validation/reference/calculate.mjs · Fictional mass-v3 dataset (${data.ledger.baseline.total} measurements)</text>`,
    `</svg>`,
  ].join("\n");
}

const data = buildCensusData();
const artifacts = {
  "hero-ledger-census.json": `${JSON.stringify(data, null, 2)}\n`,
  "hero-ledger.svg": `${renderHeroLedgerSvg(data)}\n`,
  "hero-ledger-1080.svg": `${renderHeroLedgerSquareSvg(data)}\n`,
  "swap-census.svg": `${renderSwapCensusSvg(data)}\n`,
  "swap-census-1080.svg": `${renderSwapCensusSquareSvg(data)}\n`,
};

const [, , mode = "--check"] = process.argv;
switch (mode) {
  case "--json":
    console.log(artifacts["hero-ledger-census.json"].trimEnd());
    break;
  case "--write":
  case "--check":
    for (const [file, contents] of Object.entries(artifacts)) {
      const target = new URL(`../${file}`, import.meta.url);
      if (mode === "--write") {
        writeFileSync(target, contents, "utf8");
      } else if (readFileSync(target, "utf8") !== contents) {
        throw new Error(`${file} differs from the reference calculation`);
      }
    }
    console.log(`${mode === "--write" ? "Wrote" : "Verified"} ${Object.keys(artifacts).length} hero graphics artifacts`);
    break;
  default:
    throw new Error("Use --check, --write, or --json");
}

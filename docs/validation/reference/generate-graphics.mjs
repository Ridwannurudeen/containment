import { readFileSync, writeFileSync } from "node:fs";
import { exchangeCensus, scenarios } from "./calculate.mjs";
import { amendment, failure, lots } from "./sample.mjs";

const CATEGORY_ORDER = [
  "Same individual verdicts",
  "Same flagged IDs, different verdicts",
  "Different flagged IDs, same customers",
  "Different shipped customers",
];

const CENSUS_CAPTION = "Swaps cannot move totals; 16 of 151 change who must be told";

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
      total: pairs.length,
      totalsPreserved: pairs.filter((pair) => pair.sameTotals).length,
      flaggedIdsChanged: pairs.filter((pair) => pair.reviewChanged).length,
      shippedCustomersChanged: pairs.filter((pair) => pair.customersChanged).length,
      caption: CENSUS_CAPTION,
      byCategory,
      byLotPairing: lotPairings,
    },
  };
}

function renderHeroLedgerSvg(data) {
  const { baseline, corrected } = data.ledger;
  const [leftId, rightId] = data.amendment;
  const baseLeft = baseline.exchangedReadings[leftId];
  const baseRight = baseline.exchangedReadings[rightId];
  const corrLeft = corrected.exchangedReadings[leftId];
  const corrRight = corrected.exchangedReadings[rightId];

  const totalsStr = `${baseline.counts.conform} / ${baseline.counts.fail} / ${baseline.counts.indeterminate}`;
  const q2Shift = `${baseline.byLot["GP-26Q2"]} → ${corrected.byLot["GP-26Q2"]}`;
  const q4Shift = `${baseline.byLot["GP-26Q4"]} → ${corrected.byLot["GP-26Q4"]}`;
  const baseCust = baseline.shippedCustomers.join(", ");
  const corrCust = corrected.shippedCustomers.join(", ");

  const verdictBadge = (verdict, x, y) => {
    const palette = verdict === "conform"
      ? { bg: "#DCFFF1", border: "#7EE2B8", text: "#1F845A", label: "CONFORM" }
      : verdict === "fail"
        ? { bg: "#FFECEB", border: "#FD9891", text: "#C9372C", label: "FAIL" }
        : { bg: "#FFF7D6", border: "#F5CD47", text: "#945200", label: "INDETERMINATE" };
    const w = verdict === "indeterminate" ? 132 : 96;
    return [
      `<rect x="${x}" y="${y}" width="${w}" height="26" rx="13" fill="${palette.bg}" stroke="${palette.border}" stroke-width="1"/>`,
      `<text x="${x + w / 2}" y="${y + 17}" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="11" font-weight="700" fill="${palette.text}">${palette.label}</text>`,
    ].join("");
  };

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

    `<text x="64" y="64" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="13" font-weight="700" letter-spacing="1.2" fill="#0C66E4">AS-FOUND · BEFORE / AFTER CONSEQUENCE LEDGER</text>`,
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
    `<text x="816" y="212" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="15" font-weight="700" fill="#44546F">${escapeXml(baseCust)}</text>`,
    `<text x="816" y="242" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="18" font-weight="800" fill="#1F845A">→ ${escapeXml(corrCust)}</text>`,

    `<rect x="64" y="282" width="524" height="154" rx="12" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1"/>`,
    `<text x="84" y="310" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" font-weight="700" letter-spacing="0.8" fill="#626F86">BEFORE · SAVED STEP</text>`,
    `<text x="84" y="346" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(leftId)} (${escapeXml(baseLeft.lot)})</text>`,
    `<text x="84" y="368" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${baseLeft.value} mg → ${formatMg(baseLeft.stepCorrected)} mg</text>`,
    verdictBadge(baseLeft.verdict, 434, 344),
    `<text x="84" y="400" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(rightId)} (${escapeXml(baseRight.lot)})</text>`,
    `<text x="84" y="422" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${baseRight.value} mg → ${formatMg(baseRight.stepCorrected)} mg</text>`,
    verdictBadge(baseRight.verdict, 470, 398),

    `<rect x="612" y="282" width="524" height="154" rx="12" fill="#FFFFFF" stroke="#85B8FF" stroke-width="1.5"/>`,
    `<text x="632" y="310" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="13" font-weight="700" letter-spacing="0.8" fill="#0055CC">AFTER · ${escapeXml(data.swapLabel)}</text>`,
    `<text x="632" y="346" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(leftId)} (${escapeXml(corrLeft.lot)})</text>`,
    `<text x="632" y="368" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${corrLeft.value} mg → ${formatMg(corrLeft.stepCorrected)} mg</text>`,
    verdictBadge(corrLeft.verdict, 1018, 344),
    `<text x="632" y="400" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(rightId)} (${escapeXml(corrRight.lot)})</text>`,
    `<text x="632" y="422" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" fill="#44546F">${corrRight.value} mg → ${formatMg(corrRight.stepCorrected)} mg</text>`,
    verdictBadge(corrRight.verdict, 982, 398),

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
    `<text x="1136" y="706" text-anchor="end" font-family="'Cascadia Mono', Consolas, monospace" font-size="13" font-weight="700" fill="#1F845A">Fictional Customer B cleared</text>`,
    `</svg>`,
  ].join("\n");
}

function renderSwapCensusSvg(data) {
  const { total, totalsPreserved, caption, byCategory, byLotPairing } = data.census;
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
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 760" width="1200" height="760" role="img" aria-label="151-swap census breakdown">`,
    `<rect width="1200" height="760" fill="#F4F5F7"/>`,
    `<rect x="28" y="24" width="1144" height="712" rx="16" fill="#FFFFFF" stroke="#DFE1E6" stroke-width="1.5"/>`,

    `<text x="64" y="64" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="13" font-weight="700" letter-spacing="1.2" fill="#0C66E4">AS-FOUND · BAL-01 CROSS-LOT SWAP CENSUS</text>`,
    `<text x="64" y="102" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="30" font-weight="800" fill="#172B4D">${total} cross-lot value exchanges preserve 49 / 8 / 8</text>`,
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
      return [
        `<rect x="${cardX}" y="254" width="${cardW}" height="128" rx="12" fill="${seg.style.cardBg}" stroke="${seg.style.border}" stroke-width="1.2"/>`,
        `<text x="${cardX + 18}" y="294" font-family="'Cascadia Mono', Consolas, monospace" font-size="32" font-weight="800" fill="#172B4D">${seg.count}</text>`,
        `<text x="${cardX + cardW - 18}" y="290" text-anchor="end" font-family="'Cascadia Mono', Consolas, monospace" font-size="14" font-weight="700" fill="#44546F">${pct}%</text>`,
        `<text x="${cardX + 18}" y="326" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="14" font-weight="700" fill="#172B4D">${escapeXml(seg.category)}</text>`,
        `<text x="${cardX + 18}" y="352" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" fill="#44546F">${escapeXml(idx === 3 ? "Fictional Customer B cleared" : idx === 2 ? "Customer list stays B, C" : idx === 1 ? "Fail vs indeterminate shift" : "Individual verdicts unchanged")}</text>`,
      ].join("");
    }),

    `<text x="84" y="422" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">LOT PAIRING</text>`,
    `<text x="390" y="422" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">ELIGIBLE</text>`,
    `<text x="590" y="422" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">TOTALS PRESERVED</text>`,
    `<text x="815" y="422" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">FLAGGED IDS CHANGED</text>`,
    `<text x="1040" y="422" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="12" font-weight="700" letter-spacing="0.8" fill="#626F86">CUSTOMERS CHANGED</text>`,

    ...pairingRows.map((row, idx) => {
      const y = 436 + idx * 48;
      const isTotal = idx === pairingRows.length - 1;
      return [
        `<rect x="64" y="${y}" width="1072" height="40" rx="8" fill="${isTotal ? "#E9F2FF" : idx % 2 === 1 ? "#F7F8FA" : "#FFFFFF"}" stroke="${isTotal ? "#85B8FF" : "#E6E8EC"}" stroke-width="1"/>`,
        `<text x="84" y="${y + 25}" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="${isTotal ? "800" : "700"}" fill="#172B4D">${escapeXml(row.pairing)}</text>`,
        `<text x="390" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${row.eligible}</text>`,
        `<text x="590" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${row.totalsPreserved}</text>`,
        `<text x="815" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="700" fill="#172B4D">${row.flaggedIdsChanged}</text>`,
        `<text x="1040" y="${y + 25}" text-anchor="middle" font-family="'Cascadia Mono', Consolas, monospace" font-size="15" font-weight="800" fill="${row.shippedCustomersChanged > 0 ? "#1F845A" : "#44546F"}">${row.shippedCustomersChanged}</text>`,
      ].join("");
    }),

    `<rect x="64" y="646" width="1072" height="52" rx="10" fill="#172B4D"/>`,
    `<text x="600" y="678" text-anchor="middle" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" font-size="18" font-weight="700" fill="#FFFFFF">${escapeXml(caption)}</text>`,
    `</svg>`,
  ].join("\n");
}

const data = buildCensusData();
const artifacts = {
  "hero-ledger-census.json": `${JSON.stringify(data, null, 2)}\n`,
  "hero-ledger.svg": `${renderHeroLedgerSvg(data)}\n`,
  "swap-census.svg": `${renderSwapCensusSvg(data)}\n`,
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

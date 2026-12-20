import { JULY_14_ONSET } from "./lib.mjs";

export const samples = [
  {
    id: "mass-v3",
    instrument: "REF-100G",
    failure: "CAL-REF100G-NOV-FAILED",
    scope: "71 measurements, 65 in scope.",
    draftLot: "GP-26Q2",
    releaseLot: "GP-26Q4",
    before: { stillConforms: 49, nowFails: 8, indeterminate: 8, review: 16 },
    after: { stillConforms: 49, nowFails: 8, indeterminate: 8, review: 16 },
    customers: { before: ["B", "C"], after: ["C"] },
    july: {
      date: JULY_14_ONSET,
      summary: /Fixed-asset audit|asset label|asset tag/i,
      stillConforms: 54, nowFails: 4, indeterminate: 7, review: 11,
    },
  },
  {
    id: "thermal",
    instrument: "REF-PRT",
    failure: "CAL-PRT-OCT-FAILED",
    recordCount: 13,
    scope: "25 measurements, 25 in scope.",
    draftLot: "ST-2609",
    releaseLot: "ST-2610",
    before: { stillConforms: 21, nowFails: 4, indeterminate: 0, review: 4 },
    after: { stillConforms: 22, nowFails: 3, indeterminate: 0, review: 3 },
    customers: { before: ["A", "B"], after: ["A"] },
    csv: [
      "id,instrumentId,at,value,lot",
      "AC1-13,TP-AC1,2026-09-03T09:00:00.000Z,122.5,ST-2609",
      "AC2-05,TP-AC2,2026-09-10T09:00:00.000Z,122.5,ST-2609",
    ].join("\n"),
    july: {
      date: "2026-07-21T09:00:00.000Z",
      summary: /calibration bath fluid replaced/i,
      stillConforms: 22, nowFails: 3, indeterminate: 0, review: 3,
    },
    september: {
      date: "2026-09-02T09:00:00.000Z",
      summary: /slipped from its stand/i,
      stillConforms: 25, nowFails: 0, indeterminate: 0, review: 0,
    },
  },
];

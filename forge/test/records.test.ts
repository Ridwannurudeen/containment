import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { lookBack } from "../../shared/engine.ts";
import { sampleLab, SAMPLE_FAILURE } from "../../shared/sample-lab.ts";
import {
  type LabRecord,
  parseCheck,
  parseEvidence,
  parseMeasurement,
  parseRecord,
  parseSettings,
} from "../src/records.ts";

const lab = sampleLab();
const calibration = lab.calibrations.find(
  (row) => row.standardId !== undefined,
)!;
const record = {
  version: 1,
  kind: "calibration",
  sample: true,
  data: calibration,
};
const lot: LabRecord = {
  version: 1,
  kind: "lot",
  sample: true,
  data: {
    id: "2289",
    customer: "Fictional Customer A",
    shipped: true,
    instrumentIds: ["BAL-01"],
    specifications: [
      {
        instrumentId: "BAL-01",
        lower: 99_900,
        upper: 100_100,
        U: 0.2,
        k: 2,
        decisionRule: { kind: "guarded", guardBand: 0.2 },
      },
    ],
  },
};

describe("versioned sample properties", () => {
  test("round trips every sample instrument and calibration with explicit metrology fields", () => {
    for (const data of lab.instruments) {
      const property = { version: 1, kind: "instrument", sample: true, data };
      assert.deepEqual(
        parseRecord(property),
        JSON.parse(JSON.stringify(property)),
      );
    }
    for (const data of lab.calibrations) {
      const property = { ...record, data };
      assert.deepEqual(
        parseRecord(property),
        JSON.parse(JSON.stringify(property)),
      );
    }
    assert.deepEqual(parseRecord(lot), lot);
  });

  test("rejects unsupported version, unknown kind and unowned properties", () => {
    assert.throws(() => parseRecord({ ...record, version: 2 }), /version/);
    assert.throws(
      () => parseRecord({ ...record, kind: "measurement" }),
      /kind/,
    );
    assert.throws(
      () => parseRecord({ ...record, sample: false }),
      /sample lab/,
    );
    assert.throws(
      () => parseRecord({ ...record, sample: undefined }),
      /sample lab/,
    );
    assert.throws(
      () => parseRecord({ ...record, extra: true }),
      /Unknown field/,
    );
    assert.throws(
      () =>
        parseRecord({
          ...record,
          data: { ...calibration, secret: "not a field" },
        }),
      /Unknown field/,
    );
    for (const input of [null, [], "property", 1])
      assert.throws(() => parseRecord(input));
  });

  test("requires explicit coverage, adjustment and post-adjustment observations", () => {
    for (const field of [
      "k",
      "adjusted",
      "asLeft",
      "asLeftU",
      "asFound",
      "asFoundU",
    ]) {
      assert.throws(() =>
        parseRecord({
          ...record,
          data: { ...calibration, [field]: undefined },
        }),
      );
    }
    assert.throws(
      () =>
        parseRecord({
          ...record,
          data: { ...calibration, standardId: undefined },
        }),
      /standardId/,
    );
    const observed = {
      ...calibration,
      adjusted: false,
      asLeft: undefined,
      asLeftU: undefined,
    };
    const parsed = parseRecord({ ...record, data: observed });
    assert.equal(parsed.kind, "calibration");
    if (parsed.kind === "calibration")
      assert.equal(parsed.data.adjusted, false);
  });

  test("rejects non-finite quantities, negative uncertainty and non-positive coverage", () => {
    for (const asFound of [NaN, Infinity, -Infinity, "1", null]) {
      assert.throws(
        () => parseRecord({ ...record, data: { ...calibration, asFound } }),
        /asFound/,
      );
    }
    for (const [field, values] of [
      ["asFoundU", [-1, NaN]],
      ["asLeftU", [-1, Infinity]],
      ["k", [0, -2, Infinity]],
    ] as const) {
      for (const value of values)
        assert.throws(
          () =>
            parseRecord({
              ...record,
              data: { ...calibration, [field]: value },
            }),
          new RegExp(field),
        );
    }
  });

  test("rejects malformed, partial, missing-zone and impossible dates", () => {
    for (const at of [
      "2026-01-01",
      "2026-01-01T10:00:00",
      "2026-02-30T00:00:00.000Z",
      "2026-01-01T24:00:00Z",
      "yesterday",
    ]) {
      assert.throws(
        () => parseRecord({ ...record, data: { ...calibration, at } }),
        /at/,
      );
    }
    for (const at of [
      "2026-01-01T10:00:00Z",
      "2026-01-01T10:00:00.000+01:00",
    ]) {
      const parsed = parseRecord({ ...record, data: { ...calibration, at } });
      if (parsed.kind === "calibration") assert.equal(parsed.data.at, at);
    }
  });

  test("validates stable ids and rejects self-references and inconsistent lot references", () => {
    for (const id of ["", " id", "../../record", "a b", "a".repeat(129)]) {
      assert.throws(
        () => parseRecord({ ...record, data: { ...calibration, id } }),
        /id/,
      );
    }
    assert.throws(
      () =>
        parseRecord({
          ...record,
          data: { ...calibration, standardId: calibration.instrumentId },
        }),
      /own standard/,
    );
    assert.throws(
      () =>
        parseRecord({
          ...lot,
          data: { ...lot.data, instrumentIds: ["BAL-02"] },
        }),
      /outside the lot/,
    );
    assert.throws(
      () =>
        parseRecord({
          ...lot,
          data: { ...lot.data, instrumentIds: ["BAL-01", "BAL-01"] },
        }),
      /Duplicate/,
    );
    assert.throws(
      () => parseRecord({ ...lot, data: { ...lot.data, specifications: [] } }),
      /specification/,
    );
  });

  test("retains a computed summary without accepting unknown result values", () => {
    const { hash, policy, counts, lots, customers, assumptions } = lookBack(
      lab,
      SAMPLE_FAILURE,
      "bounded",
    );
    const lookBackSummary = {
      hash,
      policy,
      counts,
      lots,
      customers,
      assumptions,
    };
    assert.deepEqual(parseEvidence(lookBackSummary), lookBackSummary);
    for (const change of [
      { hash: "unverified" },
      { policy: "unknown" },
      { counts: { ...counts, "now fails": -1 } },
      { counts: { ...counts, "now fails": 0.5 } },
      { lots: [{ lot: "2289", verdict: "safe", measurements: 1 }] },
    ]) {
      assert.throws(() => parseEvidence({ ...lookBackSummary, ...change }));
    }
  });
});

describe("measurement and check boundaries", () => {
  test("round trips all sample measurements and checks", () => {
    for (const measurement of lab.measurements)
      assert.deepEqual(parseMeasurement(measurement), measurement);
    for (const check of lab.checks ?? [])
      assert.deepEqual(parseCheck(check), check);
  });

  test("keeps simple acceptance and the recorded guard band distinct", () => {
    const row = lab.measurements[0];
    assert.deepEqual(
      parseMeasurement({ ...row, decisionRule: { kind: "simple" } })
        .decisionRule,
      { kind: "simple" },
    );
    for (const decisionRule of [
      { kind: "guarded", guardBand: -0.1 },
      { kind: "guarded" },
      { kind: "simple", guardBand: 0 },
      { kind: "unknown" },
    ]) {
      assert.throws(() => parseMeasurement({ ...row, decisionRule }));
    }
  });

  test("rejects reversed bounds, missing uncertainty, partial dates and unknown fields", () => {
    const row = lab.measurements[0];
    for (const change of [
      { lower: row.upper },
      { U: -1 },
      { k: 0 },
      { at: "2026-01-01" },
      { instrumentId: "" },
      { extra: true },
    ]) {
      assert.throws(() => parseMeasurement({ ...row, ...change }));
    }
    const check = lab.checks![0];
    assert.throws(() => parseCheck({ ...check, U: undefined }), /U/);
    assert.throws(() => parseCheck({ ...check, upper: check.lower }), /lower/);
    assert.throws(() => parseCheck({ ...check, point: Infinity }), /point/);
  });
});

test("site settings validate choices and require persisted storage mode", () => {
  const settings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
  };
  assert.deepEqual(parseSettings(settings), settings);
  for (const change of [
    { recordsMode: undefined },
    { recordsMode: "remote" },
    { writeBack: "user" },
    { policy: "guess" },
    { projectId: "" },
    { unexpected: true },
  ]) {
    assert.throws(() => parseSettings({ ...settings, ...change }));
  }
});

test("calibration expiry is explicit, chronological and retained without inventing an interval", () => {
  const validUntil = "2027-01-01T00:00:00.000Z";
  const parsed = parseRecord({
    ...record,
    data: { ...calibration, validUntil },
  });
  assert.equal(parsed.kind, "calibration");
  assert.deepEqual(parsed.data, { ...calibration, validUntil });
  assert.equal(Object.hasOwn(parseRecord(record).data, "validUntil"), false);
  for (const invalid of [
    "tomorrow",
    "2027-02-30T00:00:00Z",
    calibration.at,
    "2020-01-01T00:00:00Z",
  ])
    assert.throws(() =>
      parseRecord({ ...record, data: { ...calibration, validUntil: invalid } }),
    );
});

test("release status is optional for existing settings and configurable without empty or oversized names", () => {
  const settings = {
    projectId: "10000",
    issueTypeId: "10001",
    linkTypeId: "10002",
    policy: "step",
    writeBack: "system",
    recordsMode: "jira",
  };
  assert.deepEqual(
    parseSettings({ ...settings, releaseStatus: "Approved for release" }),
    { ...settings, releaseStatus: "Approved for release" },
  );
  assert.equal(Object.hasOwn(parseSettings(settings), "releaseStatus"), false);
  for (const releaseStatus of ["", "   ", "x".repeat(256), 1])
    assert.throws(() => parseSettings({ ...settings, releaseStatus }));
});

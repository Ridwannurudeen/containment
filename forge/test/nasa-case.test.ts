import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import {
  evaluateImportedCase,
  parseCase,
  previewCase,
  type CasePreview,
  type CaseView,
} from "../src/case-import.ts";
import { flagged } from "../../shared/engine.ts";
import { convert } from "../../shared/units.ts";
import { createReviewWorld } from "./case-review-fixture.ts";

function fixtureJson() {
  return readFileSync(
    new URL(
      "../../../../forge/test/fixtures/cases/nasa-g3.json",
      import.meta.url,
    ),
    "utf8",
  );
}

/** NASA-HDBK-8739.19-4 Appendix G.3, Table G-2 (PDF page 188, printed page 168). */
const PUBLISHED = {
  uutLower: -10,
  uutUpper: 8,
  uutInToleranceAtTest: 95.0,
  uutBiasUncertainty: 4.4826,
  uutDeviationAtTest: 4.81,
  testProcessUncertainty: 2.33,
  testDate: "2007-04-15",
  elapsedDays: 370,
  mteBiasUncertaintyAtTest: 0.9239,
  mteTolerance: 2.5,
  mteInTolerance: 95.0,
  mteAsFound: -2.81,
  calibrationProcessUncertainty: 0.789,
  calibrationDate: "2008-04-19",
  estimatedMteBias: -2.0324,
  estimatedMteBiasUncertainty: 0.671,
  handbookCfarPercent: 10.1308,
} as const;

const FAILED_CALIBRATION = "G3-MTE-CAL-2008-04-19";
const MEASUREMENT = "G3-UUT-TEST-2007-04-15";
const LOT = "G3-END-ITEM-LOT";
const INSTRUMENT = "G3-MTE-DMM";
const CUSTOMER = "G3 end item population (illustrative label)";

describe("NASA-HDBK-8739.19-4 G.3 imported case", () => {
  test("voltage (mV) is a supported linear unit dimension, so G.3 is encoded in mV", () => {
    assert.equal(convert(1, "mV", "V"), 0.001);
    assert.equal(convert(1, "V", "mV"), 1000);
    assert.equal(convert(1, "mV", "kPa"), undefined);
    const document = parseCase(fixtureJson());
    assert.equal(document.instruments[0].unit, "mV");
  });

  test("the fixture parses and imports through the same resolver path as Import case", async () => {
    const json = fixtureJson();
    const document = parseCase(json);
    assert.equal(document.caseId, "nasa-hdbk-8739-19-4-g3");
    assert.equal(document.instruments.length, 1);
    assert.equal(document.instruments[0].id, INSTRUMENT);
    assert.equal(document.calibrations.length, 2);
    assert.equal(document.lots.length, 1);
    assert.equal(document.measurements.length, 1);
    assert.equal(document.evidence.length, 1);

    const world = await createReviewWorld();
    const preview = await world.invoke<CasePreview>("previewCase", { json });
    assert.equal(preview.source, "imported");
    assert.equal(preview.policy, "step");
    assert.equal(preview.digest, previewCase(document, "step").digest);
    assert.deepEqual(preview.counts, {
      instruments: 1,
      calibrations: 2,
      lots: 1,
      measurements: 1,
      evidence: 1,
    });
    assert.equal(preview.lookBacks.length, 1);
    assert.equal(preview.lookBacks[0].calibrationId, FAILED_CALIBRATION);

    const saved = await world.invoke<CaseView>("importCase", {
      json,
      digest: preview.digest,
    });
    assert.equal(saved.caseId, document.caseId);
    assert.equal(saved.calibrationId, FAILED_CALIBRATION);
    assert.ok(saved.revision.length > 0);
    assert.ok(saved.report);
    assert.equal(saved.report.failure.instrumentId, INSTRUMENT);
    assert.equal(saved.report.failure.asFound, PUBLISHED.mteAsFound);

    const reopened = await world.invoke<CaseView>("openCase", {
      caseId: document.caseId,
    });
    assert.equal(reopened.revision, saved.revision);
    assert.equal(reopened.report?.hash, saved.report?.hash);
  });

  test("the as-found -2.81 mV is outside the published tolerance and is the failed calibration that drives the look-back", () => {
    const document = parseCase(fixtureJson());
    const failed = document.calibrations.find(
      (row) => row.id === FAILED_CALIBRATION,
    );
    assert.ok(failed);
    assert.equal(failed.result, "fail");
    assert.equal(failed.asFound, PUBLISHED.mteAsFound);
    assert.equal(failed.unit, "mV");
    assert.ok(Math.abs(failed.asFound) > PUBLISHED.mteTolerance);
    assert.equal(failed.at, "2008-04-19T00:00:00.000Z");
    const prior = document.calibrations.find(
      (row) => row.id !== FAILED_CALIBRATION,
    );
    assert.ok(prior);
    assert.equal(prior.result, "pass");
    assert.ok(Date.parse(prior.at) < Date.parse("2007-04-15T00:00:00.000Z"));

    // The engine does not compare calibration as-founds with a tolerance:
    // the v1 format has no calibration tolerance field. It treats the row
    // recorded as "fail" as the failed calibration whose look-back runs from
    // the last pass calibration on record.
    const preview = previewCase(document, "step");
    assert.equal(preview.lookBacks.length, 1);
    assert.equal(preview.lookBacks[0].calibrationId, FAILED_CALIBRATION);
  });

  test("the end-item result measured with the failed DMM is in scope and flagged for review", () => {
    const document = parseCase(fixtureJson());
    const preview = previewCase(document, "step");
    const summary = preview.lookBacks[0];
    assert.deepEqual(summary.counts, {
      "still conforms": 0,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 1,
      "now fails": 0,
    });
    assert.deepEqual(summary.customers, [{ customer: CUSTOMER, lots: [LOT] }]);
    assert.deepEqual(summary.held, []);
    assert.deepEqual(summary.lots, [
      { lot: LOT, verdict: "indeterminate", measurements: 1 },
    ]);

    const report = evaluateImportedCase(document, "step").report;
    assert.ok(report);
    assert.equal(report.results.length, 1);
    const result = report.results[0];
    assert.equal(result.measurementId, MEASUREMENT);
    assert.equal(result.instrumentId, INSTRUMENT);
    assert.equal(result.value, PUBLISHED.uutDeviationAtTest);
    assert.equal(result.lower, PUBLISHED.uutLower);
    assert.equal(result.upper, PUBLISHED.uutUpper);
    assert.equal(result.U, PUBLISHED.testProcessUncertainty);
    assert.equal(result.overall, "indeterminate");
    assert.equal(result.originallyConforming, true);
    assert.equal(result.madeWorse, true);
    assert.equal(flagged(result), true);

    // Step policy: the recorded as-found -2.81 mV is applied as the bias.
    // Corrected value 4.81 - (-2.81) = 7.62 mV sits outside the inner band
    // [-7.67, 5.67] and inside the outer band [-12.33, 10.33], so the engine
    // says indeterminate.
    const step = result.models.step;
    assert.deepEqual(step.bias, [-2.81, -2.81]);
    assert.deepEqual(step.corrected, [7.62, 7.62]);
    assert.equal(step.verdict, "indeterminate");
    const combined = Math.hypot(
      PUBLISHED.testProcessUncertainty,
      PUBLISHED.calibrationProcessUncertainty,
    );
    assert.ok(Math.abs(step.U[0] - combined) < 1e-12);
    assert.ok(Math.abs(step.U[1] - combined) < 1e-12);
    assert.ok(Math.abs(step.interval[0] - (7.62 - combined)) < 1e-12);
    assert.ok(Math.abs(step.interval[1] - (7.62 + combined)) < 1e-12);
    assert.ok(step.interval[1] > PUBLISHED.uutUpper);

    // Unknown timing keeps both ends: the prior pass at 0 mV and the failure.
    assert.deepEqual(result.models.bounded.bias, [-2.81, 0]);
    assert.deepEqual(result.models.bounded.corrected, [4.81, 7.62]);
    assert.equal(result.models.bounded.verdict, "indeterminate");
    assert.equal(result.models.linear.verdict, "indeterminate");
  });

  test("with a simple decision rule the same reading still conforms and is not flagged", () => {
    const document = parseCase(fixtureJson());
    document.lots[0].specifications[0].decisionRule = { kind: "simple" };
    const report = evaluateImportedCase(document, "step").report;
    assert.ok(report);
    assert.equal(report.results.length, 1);
    const result = report.results[0];
    assert.deepEqual(result.models.step.corrected, [7.62, 7.62]);
    assert.equal(result.models.step.verdict, "conforms");
    assert.equal(result.overall, "still conforms");
    assert.equal(flagged(result), false);
    assert.deepEqual(report.counts, {
      "still conforms": 1,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 0,
      "now fails": 0,
    });
  });

  test("a stale review cannot be closed or released after a 2-row CSV amendment", async () => {
    const world = await createReviewWorld();
    const json = fixtureJson();
    const preview = await world.invoke<CasePreview>("previewCase", { json });
    const saved = await world.invoke<CaseView>("importCase", {
      json,
      digest: preview.digest,
    });
    const first = await world.createReview(saved);
    assert.equal(
      (await world.invoke<CaseView>("openCase", { caseId: saved.caseId }))
        .reviews?.[0].state,
      "current",
    );
    assert.equal((await world.validate(first.issueId, "Done")).allowed, true);
    assert.equal(
      (await world.validate(first.issueId, "Released")).allowed,
      true,
    );

    // Two CSV rows: a corrected reading for the existing end-item test and
    // one added reading. Both values are illustrative test inputs only.
    const existing = saved.measurements[0];
    const payload = {
      caseId: saved.caseId,
      revision: saved.revision,
      rows: [
        {
          id: existing.id,
          instrumentId: existing.instrumentId,
          at: existing.at,
          value: 4.9,
          lot: existing.lot,
        },
        {
          id: "G3-UUT-TEST-2007-04-20",
          instrumentId: existing.instrumentId,
          at: "2007-04-20T00:00:00Z",
          value: 5.2,
          lot: existing.lot,
        },
      ],
    };
    const reviewed = await world.invoke<CaseView>(
      "previewCaseAmendment",
      payload,
    );
    assert.equal(reviewed.comparison?.measurements.length, 2);
    const amended = await world.invoke<CaseView>("amendCaseMeasurements", {
      ...payload,
      digest: reviewed.digest,
    });
    assert.notEqual(amended.revision, saved.revision);
    assert.deepEqual(
      amended.reviews?.map((review) => review.state),
      ["stale"],
    );
    assert.ok(
      world.issues
        .get(first.issueId)!
        .fields.labels.includes("asfound-case-review-stale"),
    );

    const closed = await world.validate(first.issueId, "Done");
    assert.equal(closed.allowed, false);
    assert.equal(closed.context, "review-stale");
    assert.ok(closed.reason);
    const released = await world.validate(first.issueId, "Released");
    assert.equal(released.allowed, false);
    assert.equal(released.context, "review-stale");

    const current = await world.invoke<CaseView>("openCase", {
      caseId: saved.caseId,
    });
    assert.deepEqual(current.lookBacks[0].counts, {
      "still conforms": 0,
      "not made worse": 0,
      "not accepted at release": 0,
      indeterminate: 2,
      "now fails": 0,
    });

    // A current review for the amended evidence is accepted for closure.
    const replacement = await world.createReview(amended);
    assert.notEqual(replacement.issueId, first.issueId);
    assert.equal(
      (await world.validate(replacement.issueId, "Done")).allowed,
      true,
    );
    assert.equal(
      (await world.validate(first.issueId, "Done")).allowed,
      false,
    );
  });

  test("every published number in the fixture equals the transcription", () => {
    const document = parseCase(fixtureJson());
    const specification = document.lots[0].specifications[0];
    const measurement = document.measurements[0];
    const failed = document.calibrations.find(
      (row) => row.id === FAILED_CALIBRATION,
    )!;

    assert.equal(specification.lower, PUBLISHED.uutLower);
    assert.equal(specification.upper, PUBLISHED.uutUpper);
    assert.equal(specification.unit, "mV");
    assert.equal(specification.U, PUBLISHED.testProcessUncertainty);
    assert.equal(measurement.value, PUBLISHED.uutDeviationAtTest);
    assert.equal(measurement.unit, "mV");
    assert.equal(measurement.at, "2007-04-15T00:00:00.000Z");
    assert.equal(failed.asFound, PUBLISHED.mteAsFound);
    assert.equal(failed.asFoundU, PUBLISHED.calibrationProcessUncertainty);
    assert.equal(failed.at, "2008-04-19T00:00:00.000Z");

    assert.equal(measurement.at.slice(0, 10), PUBLISHED.testDate);
    assert.equal(failed.at.slice(0, 10), PUBLISHED.calibrationDate);

    const days =
      (Date.parse(failed.at) - Date.parse(measurement.at)) / 86_400_000;
    assert.equal(days, PUBLISHED.elapsedDays);

    // Published numbers with no v1 field are quoted verbatim in the case note.
    const note = document.evidence[0].summary;
    for (const value of [
      `${PUBLISHED.uutInToleranceAtTest.toFixed(2)}%`,
      `${PUBLISHED.uutBiasUncertainty} mV`,
      `${PUBLISHED.mteBiasUncertaintyAtTest} mV`,
      `plus or minus ${PUBLISHED.mteTolerance} mV`,
      `${PUBLISHED.mteInTolerance}% in tolerance`,
      `${PUBLISHED.estimatedMteBias} mV`,
      "0.6710 mV",
      `${PUBLISHED.handbookCfarPercent}%`,
    ]) {
      assert.ok(note.includes(value), `case note is missing ${value}`);
    }
    assert.match(note, /not computed by this engine/i);
    assert.match(note, /Illustrative values added for the v1 case format/i);
  });

  test("the case note marks every added value as illustrative and keeps it out of published fields", () => {
    const document = parseCase(fixtureJson());
    const note = document.evidence[0].summary;
    for (const added of [
      "all ids",
      "customer label",
      "shipped true",
      "prior pass calibration",
      "2006-04-19",
      "coverage factor k 1",
      "adjusted false",
      "guard band 2.33 mV",
      "this note row",
    ]) {
      assert.ok(note.includes(added), `case note is missing ${added}`);
    }
    assert.equal(document.calibrations[0].id, "G3-MTE-CAL-PRIOR");
    assert.equal(document.lots[0].customer, CUSTOMER);
    assert.equal(document.lots[0].shipped, true);
    assert.equal(document.lots[0].specifications[0].k, 1);
    assert.equal(document.lots[0].specifications[0].decisionRule.kind, "guarded");
  });
});

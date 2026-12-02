import assert from "node:assert/strict";
import { mkdtempSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test, type TestContext } from "node:test";
import { canonical, lookBack } from "../../shared/engine.ts";
import { SAMPLE_FAILURE, sampleLab } from "../../shared/sample-lab.ts";
import { LabStore } from "../src/store.js";

const FAILURE = {
  ...SAMPLE_FAILURE,
  dateSource: "work item created",
};

const COUNTS_STEP = {
  "still conforms": 42,
  "not made worse": 0,
  "not accepted at release": 0,
  indeterminate: 11,
  "now fails": 4,
};

function databaseFile(t: TestContext): string {
  const dir = mkdtempSync(join(process.cwd(), ".store-test-"));
  const file = join(dir, "lab.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(dir);
  });
  return file;
}

describe("lab store", () => {
  test("round-trips the sample lab evidence through a closed database", (t) => {
    const file = databaseFile(t);
    const first = new LabStore(file);
    const saved = first.labFor("site");
    first.close();
    const reopened = new LabStore(file);
    try {
      assert.deepEqual(reopened.labFor("site"), saved);
      const source = sampleLab();
      for (const instrument of source.instruments)
        assert.equal(
          saved.instruments.find((i) => i.id === instrument.id)?.resolution,
          instrument.resolution,
        );
      for (const calibration of source.calibrations) {
        const row = saved.calibrations.find((c) => c.id === calibration.id);
        assert.ok(row);
        assert.equal(row.adjusted, calibration.adjusted ?? true);
        assert.equal(row.k, calibration.k ?? 2);
        assert.equal(row.asLeft, calibration.asLeft);
        assert.equal(row.asLeftU, calibration.asLeftU);
      }
      for (const measurement of source.measurements) {
        const row = saved.measurements.find((m) => m.id === measurement.id);
        assert.ok(row);
        assert.equal(row.U, measurement.U);
        assert.equal(row.k, measurement.k ?? 2);
        assert.deepEqual(row.decisionRule, measurement.decisionRule);
      }
      assert.equal(
        canonical(saved.checks),
        canonical(
          (source.checks ?? [])
            .map((c) => ({ ...c, k: c.k ?? 2 }))
            .sort(
              (a, b) =>
                Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id),
            ),
        ),
      );
      assert.equal(
        lookBack(reopened.labFor("site"), FAILURE).hash,
        lookBack(saved, FAILURE).hash,
      );
    } finally {
      reopened.close();
    }
  });

  test("round-trips non-default rules, coverage, adjustments and checks", (t) => {
    const file = databaseFile(t);
    const seed = new LabStore(file);
    const lab = seed.labFor("site");
    seed.close();
    const db = new DatabaseSync(file);
    const calibrationId = lab.calibrations[0].id;
    const measurementId = lab.measurements[0].id;
    try {
      db.prepare(
        "UPDATE instruments SET resolution = ? WHERE cloud_id = ? AND id = ?",
      ).run(0.01, "site", lab.instruments[0].id);
      db.prepare(
        "UPDATE calibrations SET adjusted = ?, k = ?, as_left = ?, as_left_u = ? WHERE cloud_id = ? AND id = ?",
      ).run(0, 3, 0.04, 0.02, "site", calibrationId);
      db.prepare(
        "UPDATE measurements SET u = ?, k = ?, decision_rule = ? WHERE cloud_id = ? AND id = ?",
      ).run(
        0.06,
        3,
        JSON.stringify({ kind: "guarded", guardBand: 0.025 }),
        "site",
        measurementId,
      );
      db.prepare(
        "INSERT INTO checks (cloud_id, id, instrument_id, at, value, expanded_u, k, lower, upper, point) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        "site",
        "CHECK-ROUNDTRIP",
        "BAL-01",
        "2026-10-01T09:00:00.000Z",
        0.03,
        0.02,
        3,
        -0.05,
        0.05,
        100_000,
      );
    } finally {
      db.close();
    }
    const reopened = new LabStore(file);
    try {
      const saved = reopened.labFor("site");
      assert.equal(
        saved.instruments.find((i) => i.id === lab.instruments[0].id)
          ?.resolution,
        0.01,
      );
      const calibration = saved.calibrations.find(
        (c) => c.id === calibrationId,
      );
      assert.ok(calibration);
      assert.equal(calibration.adjusted, false);
      assert.equal(calibration.k, 3);
      assert.equal(calibration.asLeft, 0.04);
      assert.equal(calibration.asLeftU, 0.02);
      const measurement = saved.measurements.find(
        (m) => m.id === measurementId,
      );
      assert.ok(measurement);
      assert.equal(measurement.U, 0.06);
      assert.equal(measurement.k, 3);
      assert.deepEqual(measurement.decisionRule, {
        kind: "guarded",
        guardBand: 0.025,
      });
      assert.deepEqual(
        saved.checks?.find((c) => c.id === "CHECK-ROUNDTRIP"),
        {
          id: "CHECK-ROUNDTRIP",
          instrumentId: "BAL-01",
          at: "2026-10-01T09:00:00.000Z",
          value: 0.03,
          U: 0.02,
          k: 3,
          lower: -0.05,
          upper: 0.05,
          point: 100_000,
        },
      );
      const otherChecks = reopened.labFor("other-site").checks;
      assert.equal(
        otherChecks?.some((c) => c.id === "CHECK-ROUNDTRIP"),
        false,
      );
      reopened.resetLab("site");
      assert.equal(
        reopened.labFor("site").checks?.some((c) => c.id === "CHECK-ROUNDTRIP"),
        false,
      );
      assert.deepEqual(reopened.labFor("other-site").checks, otherChecks);
    } finally {
      reopened.close();
    }
  });

  test("preserves failure coverage and verify-only status after reopening", (t) => {
    const file = databaseFile(t);
    const store = new LabStore(file);
    const failure = { ...FAILURE, k: 3 };
    const first = store.recordFailure("site", "CAL-COVERAGE", failure, "step");
    store.close();
    const reopened = new LabStore(file);
    try {
      assert.deepEqual(reopened.recorded("site", "CAL-COVERAGE"), first.report);
      const row = reopened
        .labFor("site")
        .calibrations.find((c) => c.id === "FAIL-CAL-COVERAGE-1");
      assert.ok(row);
      assert.equal(row.adjusted, false);
      assert.equal(row.k, 3);
      assert.equal(row.asFoundU, failure.asFoundU);
      assert.equal(
        reopened.recordFailure("site", "CAL-COVERAGE", failure, "step")
          .replayed,
        true,
      );
    } finally {
      reopened.close();
    }
  });

  test("migrates an earlier lab without replacing its measurements or failures", (t) => {
    const file = databaseFile(t);
    const db = new DatabaseSync(file);
    try {
      db.exec(`
        CREATE TABLE labs (cloud_id TEXT PRIMARY KEY, seeded_at TEXT NOT NULL);
        CREATE TABLE instruments (
          cloud_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL,
          nominal REAL, unit TEXT NOT NULL, PRIMARY KEY (cloud_id, id)
        );
        CREATE TABLE calibrations (
          cloud_id TEXT NOT NULL, id TEXT NOT NULL, instrument_id TEXT NOT NULL,
          at TEXT NOT NULL, standard_id TEXT, link TEXT NOT NULL, point REAL,
          result TEXT NOT NULL, as_found REAL NOT NULL, as_found_u REAL NOT NULL,
          superseded_at TEXT, PRIMARY KEY (cloud_id, id)
        );
        CREATE TABLE measurements (
          cloud_id TEXT NOT NULL, id TEXT NOT NULL, instrument_id TEXT NOT NULL,
          at TEXT NOT NULL, value REAL NOT NULL, lower REAL NOT NULL, upper REAL NOT NULL,
          u REAL NOT NULL, lot TEXT NOT NULL, customer TEXT, shipped INTEGER NOT NULL,
          PRIMARY KEY (cloud_id, id)
        );
        INSERT INTO labs VALUES ('earlier-site', '2026-01-01T00:00:00.000Z');
        INSERT INTO instruments VALUES ('earlier-site', 'R', 'standard', 100000, 'mg');
        INSERT INTO calibrations VALUES ('earlier-site', 'PASS', 'R', '2026-01-01T00:00:00.000Z', NULL, 'offset', NULL, 'pass', 0.03, 0.1, NULL);
        INSERT INTO calibrations VALUES ('earlier-site', 'FAIL', 'R', '2026-02-01T00:00:00.000Z', NULL, 'offset', NULL, 'fail', 0.4, 0.1, NULL);
        INSERT INTO measurements VALUES ('earlier-site', 'OLD-M', 'R', '2026-01-10T00:00:00.000Z', 100000.2, 99999, 100001, 0.3, 'OLD-LOT', NULL, 0);
      `);
    } finally {
      db.close();
    }
    for (let open = 0; open < 2; open++) {
      const store = new LabStore(file);
      try {
        const lab = store.labFor("earlier-site");
        assert.deepEqual(
          lab.instruments.map((i) => i.id),
          ["R"],
        );
        assert.equal(lab.measurements.length, 1);
        assert.equal(lab.measurements[0].id, "OLD-M");
        assert.equal(lab.measurements[0].U, 0.3);
        assert.equal(lab.measurements[0].k, 2);
        assert.deepEqual(lab.measurements[0].decisionRule, { kind: "simple" });
        assert.equal(
          lab.calibrations.find((c) => c.id === "PASS")?.adjusted,
          true,
        );
        assert.equal(
          lab.calibrations.find((c) => c.id === "FAIL")?.adjusted,
          false,
        );
        assert.equal(
          lab.calibrations.find((c) => c.id === "FAIL")?.asFound,
          0.4,
        );
        assert.deepEqual(lab.checks, []);
      } finally {
        store.close();
      }
    }
  });

  test("seeds the sample lab on first use, separately for each site", () => {
    const store = new LabStore(":memory:");
    const a = store.labFor("site-a");
    const b = store.labFor("site-b");
    assert.equal(a.instruments.length, 5);
    assert.equal(a.measurements.length, b.measurements.length);
    store.recordFailure("site-a", "PLAT-10", FAILURE, "step");
    assert.equal(
      store.labFor("site-a").calibrations.filter((c) => c.result === "fail")
        .length,
      1,
    );
    assert.equal(
      store.labFor("site-b").calibrations.filter((c) => c.result === "fail")
        .length,
      0,
    );
    store.close();
  });

  test("the sample lab gives 42 still conform, 4 now fail, 11 indeterminate for REF-100G +80 mg", () => {
    const store = new LabStore(":memory:");
    const { report } = store.recordFailure("site", "PLAT-10", FAILURE, "step");
    assert.deepEqual(report.counts, COUNTS_STEP);
    assert.deepEqual(
      report.exposures.map((e) => e.instrumentId),
      ["REF-100G", "BAL-01", "BAL-02", "DOSE-01"],
    );
    assert.ok(
      report.results.every((r) => !r.measurementId.startsWith("BAL01-PRE")),
    );
    assert.deepEqual(report.held, ["2292"]);
    store.close();
  });

  test("running the same work item again replays the stored report", () => {
    const store = new LabStore(":memory:");
    const first = store.recordFailure("site", "PLAT-10", FAILURE, "step");
    const again = store.recordFailure("site", "PLAT-10", FAILURE, "step");
    assert.equal(first.replayed, false);
    assert.equal(again.replayed, true);
    assert.equal(again.report.hash, first.report.hash);
    store.close();
  });

  test("edited values supersede the earlier look-back, which stays on record", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "CAL-20", FAILURE, "step");
    const edited = store.recordFailure(
      "site",
      "CAL-20",
      { ...FAILURE, asFound: 8 },
      "step",
    );
    assert.equal(edited.replayed, false);
    assert.equal(edited.superseded?.failure.asFound, FAILURE.asFound);
    assert.equal(edited.report.counts["still conforms"], 57);
    const fails = store
      .labFor("site")
      .calibrations.filter((c) => c.result === "fail");
    assert.deepEqual(
      fails.map((c) => [c.id, c.asFound]),
      [["FAIL-CAL-20-2", 8]],
    );
    assert.equal(store.lookBackCount("site"), 1);
    store.close();
  });

  test("the same work item with a different policy or instrument is not replayed", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "CAL-7", FAILURE, "step");
    const linear = store.recordFailure("site", "CAL-7", FAILURE, "linear");
    assert.equal(linear.replayed, false);
    assert.equal(linear.report.policy, "linear");
    const other = store.recordFailure(
      "site",
      "CAL-7",
      { ...FAILURE, instrumentId: "BAL-02", asFound: 0.5 },
      "step",
    );
    assert.equal(other.replayed, false);
    assert.equal(other.report.failure.instrumentId, "BAL-02");
    store.close();
  });

  test("a downstream failure recorded first is named stale once the upstream failure arrives", () => {
    const store = new LabStore(":memory:");
    const balFailure = { ...FAILURE, instrumentId: "BAL-01", asFound: 0.5 };
    const downstream = store.recordFailure(
      "site",
      "PLAT-11",
      balFailure,
      "step",
    );
    const upstream = store.recordFailure("site", "PLAT-10", FAILURE, "step");
    assert.deepEqual(upstream.stale, ["PLAT-11"]);
    const again = store.recordFailure("site", "PLAT-11", balFailure, "step");
    assert.equal(again.replayed, false);
    assert.ok(
      again.report.counts.indeterminate >
        downstream.report.counts.indeterminate,
    );
    store.close();
  });

  test("a failure of the same item under another key is found open until the item is recalibrated", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "CAL-7", FAILURE, "step");
    assert.deepEqual(
      store.openFailures("site", "chat-1", FAILURE).map((o) => o.key),
      ["CAL-7"],
    );
    assert.deepEqual(store.openFailures("site", "CAL-7", FAILURE), []);
    assert.deepEqual(
      store.openFailures("site", "chat-1", {
        ...FAILURE,
        instrumentId: "BAL-01",
      }),
      [],
    );
    store.close();
  });

  test("replace answers as if the other failure was never recorded, and settles", () => {
    const later = { ...FAILURE, at: "2026-11-18T09:05:00.000Z" };
    for (const [first, second] of [
      [80, -80],
      [8, 80],
      [80, 200],
    ]) {
      const alone = new LabStore(":memory:");
      const expected = alone.recordFailure(
        "site",
        "chat-2",
        {
          ...later,
          asFound: second,
        },
        "step",
      ).report.counts;
      alone.close();

      const store = new LabStore(":memory:");
      store.recordFailure(
        "site",
        "CAL-7",
        { ...FAILURE, asFound: first },
        "step",
      );
      const replaced = store.recordFailure(
        "site",
        "chat-2",
        { ...later, asFound: second },
        "step",
        { replace: true },
      );
      assert.deepEqual(
        replaced.report.counts,
        expected,
        `${first} then ${second}`,
      );
      assert.deepEqual(
        replaced.replaced.map((o) => [o.key, o.failure.asFound]),
        [["CAL-7", first]],
      );
      assert.deepEqual(
        store
          .labFor("site")
          .calibrations.filter((c) => c.result === "fail")
          .map((c) => c.id),
        ["FAIL-chat-2-1"],
      );
      assert.equal(store.lookBackCount("site"), 1);
      const again = store.recordFailure(
        "site",
        "chat-2",
        { ...later, asFound: second },
        "step",
      );
      assert.equal(again.replayed, true);
      store.close();
    }
  });

  test("a work item replaced by another key gets a new version when run again", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "CAL-7", FAILURE, "step");
    store.recordFailure("site", "chat-2", FAILURE, "step", { replace: true });
    const back = store.recordFailure("site", "CAL-7", FAILURE, "step", {
      replace: true,
    });
    assert.deepEqual(
      back.replaced.map((o) => o.key),
      ["chat-2"],
    );
    assert.deepEqual(
      store
        .labFor("site")
        .calibrations.filter((c) => c.result === "fail")
        .map((c) => c.id),
      ["FAIL-CAL-7-2"],
    );
    store.close();
  });

  test("added as-founds at the same instant settle after one re-run, whatever the key order", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "CAL-7", FAILURE, "step");
    store.recordFailure("site", "CAL-21", { ...FAILURE, asFound: 8 }, "step");
    store.recordFailure("site", "CAL-7", FAILURE, "step");
    assert.equal(
      store.recordFailure("site", "CAL-7", FAILURE, "step").replayed,
      true,
    );
    assert.equal(
      store.recordFailure("site", "CAL-21", { ...FAILURE, asFound: 8 }, "step")
        .replayed,
      true,
    );
    store.close();
  });

  test("reset re-seeds the lab and forgets look-backs", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "PLAT-10", FAILURE, "step");
    store.resetLab("site");
    assert.equal(
      store.labFor("site").calibrations.filter((c) => c.result === "fail")
        .length,
      0,
    );
    assert.equal(
      store.recordFailure("site", "PLAT-10", FAILURE, "step").replayed,
      false,
    );
    store.close();
  });
  test("add and replace give different answers for the same pair", () => {
    const later = { ...FAILURE, at: "2026-11-18T09:05:00.000Z" };
    const run = (replace: boolean) => {
      const store = new LabStore(":memory:");
      store.recordFailure("site", "CAL-7", { ...FAILURE, asFound: 8 }, "step");
      const counts = store.recordFailure("site", "chat-2", later, "step", {
        replace,
      }).report.counts;
      store.close();
      return counts;
    };
    assert.equal(run(false)["still conforms"], 57);
    assert.deepEqual(run(true), COUNTS_STEP);
  });

  test("replacing back to an unchanged answer replays and only supersedes the other key", () => {
    const store = new LabStore(":memory:");
    const first = store.recordFailure("site", "CAL-7", FAILURE, "step");
    store.recordFailure("site", "CAL-21", { ...FAILURE, asFound: 8 }, "step");
    const back = store.recordFailure("site", "CAL-7", FAILURE, "step", {
      replace: true,
    });
    assert.equal(back.replayed, true);
    assert.equal(back.report.hash, first.report.hash);
    assert.deepEqual(
      back.replaced.map((o) => o.key),
      ["CAL-21"],
    );
    assert.equal(store.lookBackCount("site"), 1);
    store.close();
  });

  test("a re-recorded result with the hash already posted for the key is marked repeat", () => {
    const store = new LabStore(":memory:");
    const first = store.recordFailure("site", "CAL-7", FAILURE, "step");
    assert.equal(first.repeat, false);
    store.recordFailure("site", "chat-2", FAILURE, "step", { replace: true });
    const back = store.recordFailure("site", "CAL-7", FAILURE, "step", {
      replace: true,
    });
    assert.equal(back.replayed, false);
    assert.equal(back.repeat, true);
    assert.equal(back.report.hash, first.report.hash);
    store.close();
  });

  test("a failure in an earlier calibration interval is not open", () => {
    const store = new LabStore(":memory:");
    store.recordFailure(
      "site",
      "CAL-OLD",
      { ...FAILURE, at: "2026-04-01T00:00:00.000Z" },
      "step",
    );
    assert.deepEqual(store.openFailures("site", "CAL-7", FAILURE), []);
    assert.deepEqual(
      store
        .openFailures("site", "CAL-7", {
          ...FAILURE,
          at: "2026-04-20T00:00:00.000Z",
        })
        .map((o) => o.key),
      ["CAL-OLD"],
    );
    assert.deepEqual(
      store
        .openFailures("site", "CAL-7", {
          ...FAILURE,
          at: "2026-05-04T09:00:00.000Z",
        })
        .map((o) => o.key),
      ["CAL-OLD"],
      "a failure dated at the reset belongs to the interval it ends",
    );
    store.close();
  });

  test("other recorded failures that change the answer are named, others are not", () => {
    const store = new LabStore(":memory:");
    store.recordFailure(
      "site",
      "chat-1",
      { ...FAILURE, instrumentId: "BAL-01", asFound: 0.5 },
      "step",
    );
    store.recordFailure(
      "site",
      "chat-9",
      {
        ...FAILURE,
        instrumentId: "BAL-02",
        at: "2026-07-01T00:00:00.000Z",
        asFound: 0.01,
        asFoundU: 0.001,
      },
      "step",
    );
    const named = store.knownStates("site", "CAL-7", FAILURE, "step");
    assert.deepEqual(
      named.map((o) => o.key),
      ["chat-1"],
    );
    store.close();
  });
});

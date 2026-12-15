import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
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
  test("erasing a site removes its lab and look-backs from memory", (t) => {
    const store = new LabStore(databaseFile(t));
    try {
      store.recordFailure("site", "CAL-PRIVATE", FAILURE, "step");
      store.recordFailure("other", "CAL-OTHER", FAILURE, "step");
      assert.ok(store.lookBackCount("site") > 0);
      store.eraseLab("site");
      assert.equal(store.lookBackCount("site"), 0);
      assert.ok(store.lookBackCount("other") > 0);
    } finally {
      store.close();
    }
  });

  test("lab rows, reports and confirmers never reach the file database", (t) => {
    const file = databaseFile(t);
    const store = new LabStore(file);
    store.recordFailure("site", "CAL-PRIVATE", FAILURE, "step");
    store.close();
    const db = new DatabaseSync(file);
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all();
      assert.deepEqual(tables.map((row) => row.name).sort(), [
        "continuations",
        "lookback_hashes",
        "notebook_registrations",
        "tasks",
      ]);
      assert.deepEqual(db.prepare("SELECT * FROM notebook_registrations").all(), []);
    } finally {
      db.close();
    }
    const bytes = readFileSync(file).toString("utf8");
    for (const value of [
      "CAL-PRIVATE",
      "REF-100G",
      "measurements",
      "confirmed_by",
    ])
      assert.equal(bytes.includes(value), false, value);
    const reopened = new LabStore(file, { seedSample: false });
    try {
      assert.equal(reopened.recorded("site", "CAL-PRIVATE"), undefined);
      assert.throws(() => reopened.labFor("site"), /not loaded/);
    } finally {
      reopened.close();
    }
  });

  test("loads Jira snapshots in memory without seeding production labs", (t) => {
    const store = new LabStore(databaseFile(t), { seedSample: false });
    try {
      assert.throws(() => store.labFor("site"), /not loaded/);
      const lab = sampleLab();
      store.setLab("site", lab);
      const byId = (a: { id: string }, b: { id: string }) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      const byTime = (
        a: { at: string; id: string },
        b: { at: string; id: string },
      ) => (a.at < b.at ? -1 : a.at > b.at ? 1 : byId(a, b));
      lab.instruments.sort(byId);
      lab.calibrations.sort(byTime);
      lab.measurements.sort(byTime);
      lab.checks?.sort(byTime);
      assert.equal(canonical(store.labFor("site")), canonical(lab));
      assert.equal(
        lookBack(store.labFor("site"), FAILURE).hash,
        lookBack(lab, FAILURE).hash,
      );
      store.recordFailure("site", "CAL-1", FAILURE, "step");
      store.setLab("site", lab);
      assert.equal(store.recorded("site", "CAL-1"), undefined);
      assert.throws(() => store.labFor("other-site"), /not loaded/);
    } finally {
      store.close();
    }
  });

  test("Jira snapshot reload preserves non-default rules, coverage, adjustments and checks", (t) => {
    const path = databaseFile(t);
    const source = sampleLab();
    source.instruments[0].resolution = 0.01;
    Object.assign(source.calibrations[0], {
      adjusted: false,
      k: 3,
      asLeft: 0.04,
      asLeftU: 0.02,
    });
    Object.assign(source.measurements[0], {
      U: 0.06,
      k: 3,
      decisionRule: { kind: "guarded", guardBand: 0.025 },
    });
    source.checks = [
      ...(source.checks ?? []),
      {
        id: "CHECK-ROUNDTRIP",
        instrumentId: "BAL-01",
        at: "2026-10-01T09:00:00.000Z",
        value: 0.03,
        U: 0.02,
        k: 3,
        lower: -0.05,
        upper: 0.05,
        point: 100000,
      },
    ];
    for (let opened = 0; opened < 2; opened++) {
      const store = new LabStore(path, { seedSample: false });
      try {
        assert.throws(() => store.labFor("site"), /not loaded/);
        store.setLab("site", source);
        const saved = store.labFor("site");
        assert.equal(
          saved.instruments.find((row) => row.id === source.instruments[0].id)
            ?.resolution,
          0.01,
        );
        assert.deepEqual(
          saved.calibrations.find(
            (row) => row.id === source.calibrations[0].id,
          ),
          source.calibrations[0],
        );
        assert.deepEqual(
          saved.measurements.find(
            (row) => row.id === source.measurements[0].id,
          ),
          source.measurements[0],
        );
        assert.deepEqual(
          saved.checks?.find((row) => row.id === "CHECK-ROUNDTRIP"),
          source.checks.at(-1),
        );
        assert.throws(() => store.labFor("other-site"), /not loaded/);
      } finally {
        store.close();
      }
    }
  });

  test("failure coverage and verify-only status survive a fresh authoritative Jira snapshot", (t) => {
    const path = databaseFile(t);
    const store = new LabStore(path);
    const failure = { ...FAILURE, k: 3 };
    store.recordFailure("site", "CAL-1", failure, "step");
    const current = store.labFor("site");
    store.close();
    const reopened = new LabStore(path, { seedSample: false });
    try {
      assert.equal(reopened.recorded("site", "CAL-1"), undefined);
      reopened.setLab("site", current);
      const row = reopened
        .labFor("site")
        .calibrations.find((entry) => entry.id === "FAIL-CAL-1-1");
      assert.ok(row);
      assert.equal(row.adjusted, false);
      assert.equal(row.k, 3);
      assert.equal(row.asFoundU, failure.asFoundU);
    } finally {
      reopened.close();
    }
  });

  test("erases legacy disk lab tables and their deleted content", (t) => {
    const file = databaseFile(t);
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE measurements (customer TEXT); INSERT INTO measurements VALUES ('legacy-sensitive-sentinel'); CREATE TABLE lookbacks (report TEXT, confirmed_by TEXT); INSERT INTO lookbacks VALUES ('private-report-sentinel', 'private-account-sentinel');",
    );
    db.close();
    const store = new LabStore(file, { seedSample: false });
    store.close();
    const bytes = readFileSync(file).toString("utf8");
    for (const value of [
      "legacy-sensitive-sentinel",
      "private-report-sentinel",
      "private-account-sentinel",
    ])
      assert.equal(bytes.includes(value), false, value);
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

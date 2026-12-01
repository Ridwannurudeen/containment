import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { LabStore } from "../src/store.js";

const FAILURE = {
  instrumentId: "REF-100G",
  at: "2026-11-18T09:00:00.000Z",
  dateSource: "work item created",
  asFound: 0.8,
  asFoundU: 0.1,
};

const COUNTS_52_3_2 = {
  "still conforms": 52,
  "not made worse": 0,
  "out of tolerance at release": 0,
  indeterminate: 2,
  "now fails": 3,
};

describe("lab store", () => {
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

  test("the sample lab gives 52 still conform, 3 now fail, 2 indeterminate for REF-100G +0.80 mg", () => {
    const store = new LabStore(":memory:");
    const { report } = store.recordFailure("site", "PLAT-10", FAILURE, "step");
    assert.deepEqual(report.counts, COUNTS_52_3_2);
    assert.deepEqual(
      report.exposures.map((e) => e.instrumentId),
      ["REF-100G", "BAL-01", "BAL-02", "PIP-01"],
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
      { ...FAILURE, asFound: 0.08 },
      "step",
    );
    assert.equal(edited.replayed, false);
    assert.equal(edited.superseded?.failure.asFound, 0.8);
    assert.equal(edited.report.counts["still conforms"], 57);
    const fails = store
      .labFor("site")
      .calibrations.filter((c) => c.result === "fail");
    assert.deepEqual(
      fails.map((c) => [c.id, c.asFound]),
      [["FAIL-CAL-20-2", 0.08]],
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
      [0.8, -0.8],
      [0.08, 0.8],
      [0.8, 2.0],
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
    store.recordFailure(
      "site",
      "CAL-21",
      { ...FAILURE, asFound: 0.08 },
      "step",
    );
    store.recordFailure("site", "CAL-7", FAILURE, "step");
    assert.equal(
      store.recordFailure("site", "CAL-7", FAILURE, "step").replayed,
      true,
    );
    assert.equal(
      store.recordFailure(
        "site",
        "CAL-21",
        { ...FAILURE, asFound: 0.08 },
        "step",
      ).replayed,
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
      store.recordFailure("site", "CAL-7", { ...FAILURE, asFound: 0.08 }, "step");
      const counts = store.recordFailure("site", "chat-2", later, "step", {
        replace,
      }).report.counts;
      store.close();
      return counts;
    };
    assert.equal(run(false)["still conforms"], 57);
    assert.deepEqual(run(true), COUNTS_52_3_2);
  });

  test("replacing back to an unchanged answer replays and only supersedes the other key", () => {
    const store = new LabStore(":memory:");
    const first = store.recordFailure("site", "CAL-7", FAILURE, "step");
    store.recordFailure("site", "CAL-21", { ...FAILURE, asFound: 0.08 }, "step");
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
    store.recordFailure("site", "CAL-OLD", { ...FAILURE, at: "2026-04-01T00:00:00.000Z" }, "step");
    assert.deepEqual(store.openFailures("site", "CAL-7", FAILURE), []);
    assert.deepEqual(
      store
        .openFailures("site", "CAL-7", { ...FAILURE, at: "2026-04-20T00:00:00.000Z" })
        .map((o) => o.key),
      ["CAL-OLD"],
    );
    assert.deepEqual(
      store
        .openFailures("site", "CAL-7", { ...FAILURE, at: "2026-05-04T09:00:00.000Z" })
        .map((o) => o.key),
      ["CAL-OLD"],
      "a failure dated at the reset belongs to the interval it ends",
    );
    store.close();
  });

  test("other recorded failures that change the answer are named, others are not", () => {
    const store = new LabStore(":memory:");
    store.recordFailure("site", "chat-1", { ...FAILURE, instrumentId: "BAL-01", asFound: 0.5 }, "step");
    store.recordFailure("site", "chat-9", { ...FAILURE, instrumentId: "BAL-02", at: "2026-07-01T00:00:00.000Z", asFound: 0.01, asFoundU: 0.001 }, "step");
    const named = store.knownStates("site", "CAL-7", FAILURE, "step");
    assert.deepEqual(
      named.map((o) => o.key),
      ["chat-1"],
    );
    store.close();
  });
});

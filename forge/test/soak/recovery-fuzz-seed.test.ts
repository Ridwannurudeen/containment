import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_FUZZ_SEED,
  DIRECTED_BASE_OFFSET,
  DIRECTED_VARIANTS,
  isDirectedOffset,
  requestedOffsets,
  rngFor,
  SEQUENCE_COUNT,
} from "../recovery-fuzz-seed.ts";

const GOLDEN_DEFAULT_DRAWS = [
  0.15110666840337217,
  0.8631406838539988,
  0.24191296705976129,
  0.3077181640546769,
  0.760646064998582,
  0.0009593896102160215,
];

const GOLDEN_SEED_DRAWS = [
  0.2577907438389957,
  0.9707721115555614,
  0.7853280142880976,
  0.20616457983851433,
  0.30307188746519387,
  0.7470660470426083,
];

test("default fuzz seed and run count are unchanged", () => {
  assert.equal(DEFAULT_FUZZ_SEED, 0x52454300);
  const offsets = requestedOffsets({});
  assert.equal(offsets.length, SEQUENCE_COUNT + DIRECTED_VARIANTS);
  assert.deepEqual(
    offsets,
    [
      ...Array.from({ length: SEQUENCE_COUNT }, (_, index) => index),
      ...Array.from(
        { length: DIRECTED_VARIANTS },
        (_, index) => DIRECTED_BASE_OFFSET + index,
      ),
    ],
  );
  const seeds = offsets.map((offset) => DEFAULT_FUZZ_SEED + offset);
  assert.equal(seeds[0], DEFAULT_FUZZ_SEED);
  assert.deepEqual(
    seeds.slice(SEQUENCE_COUNT),
    Array.from(
      { length: DIRECTED_VARIANTS },
      (_, index) => DEFAULT_FUZZ_SEED + DIRECTED_BASE_OFFSET + index,
    ),
  );
  assert.deepEqual(
    requestedOffsets({
      FUZZ_SEED: String(DEFAULT_FUZZ_SEED),
      FUZZ_RUNS: String(SEQUENCE_COUNT + DIRECTED_VARIANTS),
    }),
    offsets,
  );
});

test("a given seed replays deterministically and keeps directed seeds mapped", () => {
  const seed = 123456789;
  const first = requestedOffsets({ FUZZ_SEED: String(seed), FUZZ_RUNS: "3" });
  const second = requestedOffsets({ FUZZ_SEED: String(seed), FUZZ_RUNS: "3" });
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.map((offset) => DEFAULT_FUZZ_SEED + offset),
    [seed, seed + 1, seed + 2],
  );
  const generatorA = rngFor(seed);
  const generatorB = rngFor(seed);
  const replayA = Array.from({ length: 6 }, () => generatorA());
  const replayB = Array.from({ length: 6 }, () => generatorB());
  assert.deepEqual(replayA, replayB);
  assert.deepEqual(replayA, GOLDEN_SEED_DRAWS);
  const defaultGenerator = rngFor(DEFAULT_FUZZ_SEED);
  assert.deepEqual(
    Array.from({ length: 6 }, () => defaultGenerator()),
    GOLDEN_DEFAULT_DRAWS,
  );
  const otherGenerator = rngFor(seed + 1);
  assert.notDeepEqual(
    Array.from({ length: 6 }, () => otherGenerator()),
    replayA,
  );

  const directed = requestedOffsets({
    FUZZ_SEED: String(DEFAULT_FUZZ_SEED + DIRECTED_BASE_OFFSET),
    FUZZ_RUNS: "1",
  });
  assert.deepEqual(directed, [DIRECTED_BASE_OFFSET]);
  assert.equal(isDirectedOffset(directed[0]), true);
});

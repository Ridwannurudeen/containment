// Seed selection for the recovery fuzz gauntlet.
//
// With no environment variables the gauntlet runs the original 300 seeded
// sequences followed by the 5 directed claim-insert sequences, starting at
// DEFAULT_FUZZ_SEED, so the normal test run is unchanged.
//
// FUZZ_SEED selects the first seed (unsigned 32-bit) and FUZZ_RUNS selects how
// many consecutive seeds to run. Each run is `seed + index`, matching the
// original `DEFAULT_FUZZ_SEED + offset` mapping, so a selected seed replays the
// same sequence it had in a default run.

export const DEFAULT_FUZZ_SEED = 0x52454300; // "REC"
export const SEQUENCE_COUNT = 300;
export const DIRECTED_BASE_OFFSET = SEQUENCE_COUNT;
export const DIRECTED_VARIANTS = 5;

export function rngFor(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function isDirectedOffset(offset: number): boolean {
  return (
    offset >= DIRECTED_BASE_OFFSET &&
    offset < DIRECTED_BASE_OFFSET + DIRECTED_VARIANTS
  );
}

function parseSeed(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff)
    throw new Error(
      `FUZZ_SEED must be an unsigned 32-bit integer, received ${JSON.stringify(raw)}`,
    );
  return value >>> 0;
}

function parseRuns(raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1)
    throw new Error(
      `FUZZ_RUNS must be a positive integer, received ${JSON.stringify(raw)}`,
    );
  return value;
}

export function requestedOffsets(
  env: NodeJS.ProcessEnv = process.env,
): number[] {
  const rawSeed = env.FUZZ_SEED;
  const rawRuns = env.FUZZ_RUNS;
  if (rawSeed !== undefined || rawRuns !== undefined) {
    const seed =
      rawSeed === undefined ? DEFAULT_FUZZ_SEED : parseSeed(rawSeed);
    const runs =
      rawRuns === undefined ? SEQUENCE_COUNT : parseRuns(rawRuns);
    return Array.from(
      { length: runs },
      (_, index) => ((seed + index) >>> 0) - DEFAULT_FUZZ_SEED,
    );
  }
  const only = env.RECOVERY_FUZZ_SEEDS?.split(",")
    .map((entry) => Number(entry))
    .filter((entry) => Number.isFinite(entry));
  if (only?.length) return only;
  const rawCount = env.RECOVERY_FUZZ_COUNT;
  const count = Number(rawCount ?? SEQUENCE_COUNT);
  const offsets = Array.from({ length: count }, (_, index) => index);
  if (rawCount === undefined)
    offsets.push(
      ...Array.from(
        { length: DIRECTED_VARIANTS },
        (_, index) => DIRECTED_BASE_OFFSET + index,
      ),
    );
  return offsets;
}

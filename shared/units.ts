/** Mass units relative to mg. */
const MASS: Record<string, number> = {
  µg: 0.001,
  μg: 0.001,
  ug: 0.001,
  mg: 1,
  g: 1000,
  kg: 1_000_000,
};

/**
 * Linear units of each other dimension relative to that dimension's smallest
 * unit. Every factor is an integer power of ten, so convert(1, from, to)
 * reaches the engine as the exact finite decimal the tables describe.
 * Cross-dimension, affine temperature and unknown units do not convert.
 */
const LINEAR: Record<string, number>[] = [
  // Pressure, relative to Pa.
  { Pa: 1, hPa: 100, kPa: 1000, MPa: 1_000_000, bar: 100_000, mbar: 100 },
  // Torque, relative to mN·m.
  {
    mNm: 1,
    "mN·m": 1,
    cNm: 10,
    "cN·m": 10,
    Nm: 1000,
    "N·m": 1000,
    kNm: 1_000_000,
    "kN·m": 1_000_000,
  },
  // Length, relative to µm.
  { µm: 1, μm: 1, um: 1, mm: 1000, cm: 10_000, m: 1_000_000 },
  // Force, relative to mN.
  { mN: 1, N: 1000, kN: 1_000_000 },
  // Voltage, relative to µV.
  { µV: 1, μV: 1, uV: 1, mV: 1000, V: 1_000_000, kV: 1_000_000_000 },
  // Current, relative to µA.
  { µA: 1, μA: 1, uA: 1, mA: 1000, A: 1_000_000 },
  // Resistance, relative to mΩ.
  {
    mΩ: 1,
    mOhm: 1,
    Ω: 1000,
    Ohm: 1000,
    kΩ: 1_000_000,
    kOhm: 1_000_000,
    MΩ: 1_000_000_000,
    MOhm: 1_000_000_000,
  },
];

export function convert(
  value: number,
  from: string,
  to: string,
): number | undefined {
  if (from === to) return value;
  if (Object.hasOwn(MASS, from) && Object.hasOwn(MASS, to))
    return (value * MASS[from]) / MASS[to];
  for (const units of LINEAR)
    if (Object.hasOwn(units, from) && Object.hasOwn(units, to))
      return (value * units[from]) / units[to];
  return undefined;
}

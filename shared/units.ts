/** Mass units relative to mg. Other units convert only to themselves. */
const MASS: Record<string, number> = {
  µg: 0.001,
  μg: 0.001,
  ug: 0.001,
  mg: 1,
  g: 1000,
  kg: 1_000_000,
};

export function convert(
  value: number,
  from: string,
  to: string,
): number | undefined {
  if (from === to) return value;
  if (!Object.hasOwn(MASS, from) || !Object.hasOwn(MASS, to)) return undefined;
  return (value * MASS[from]) / MASS[to];
}

type Terms = [number, ...number[]];

function term(value: number) {
  const [mantissa, exponent = "0"] = String(value).split("e");
  const [, fraction = ""] = mantissa.split(".");
  return {
    coefficient: BigInt(mantissa.replace(".", "")),
    exponent: Number(exponent) - fraction.length,
  };
}

type DecimalTerm = ReturnType<typeof term>;

function sumTerms(terms: DecimalTerm[]): DecimalTerm {
  const exponent = Math.min(...terms.map((term) => term.exponent));
  const coefficient = terms.reduce(
    (sum, term) =>
      sum + term.coefficient * 10n ** BigInt(term.exponent - exponent),
    0n,
  );
  return { coefficient, exponent };
}

/** Add the round-trip decimal representations before rounding for display. */
function exactSum(values: Terms) {
  if (!values.every(Number.isFinite))
    return values.reduce((sum, value) => sum + value, 0);
  return sumTerms(values.map(term));
}

export function decimalSum(...values: Terms): number {
  const sum = exactSum(values);
  return typeof sum === "number"
    ? sum
    : Number(`${sum.coefficient}e${sum.exponent}`);
}

function productTerm(a: DecimalTerm, b: DecimalTerm): DecimalTerm {
  return {
    coefficient: a.coefficient * b.coefficient,
    exponent: a.exponent + b.exponent,
  };
}

export function decimalProduct(left: number, right: number): number {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return left * right;
  const { coefficient, exponent } = productTerm(term(left), term(right));
  return Number(`${coefficient}e${exponent}`);
}

function terminatingQuotient(a: DecimalTerm, b: DecimalTerm): number | undefined {
  const numerator = b.coefficient < 0n ? -a.coefficient : a.coefficient;
  const denominator = b.coefficient < 0n ? -b.coefficient : b.coefficient;
  let factor = numerator < 0n ? -numerator : numerator;
  let remainder = denominator;
  while (remainder !== 0n) [factor, remainder] = [remainder, factor % remainder];

  let divisor = denominator / factor;
  let twos = 0;
  let fives = 0;
  while (divisor % 2n === 0n) {
    divisor /= 2n;
    twos++;
  }
  while (divisor % 5n === 0n) {
    divisor /= 5n;
    fives++;
  }
  if (divisor !== 1n) return undefined;

  const places = Math.max(twos, fives);
  const coefficient =
    (numerator / factor) *
    2n ** BigInt(places - twos) *
    5n ** BigInt(places - fives);
  return Number(`${coefficient}e${a.exponent - b.exponent - places}`);
}

/** Evaluate a terminating scaled ratio exactly before conversion to Number. */
export function terminatingDecimalQuotient(
  left: number,
  right: number,
  scale = 1,
): number | undefined {
  if (![left, right, scale].every(Number.isFinite) || right === 0) return undefined;
  if (left === 0 || scale === 0) return (left * scale) / right;
  return terminatingQuotient(productTerm(term(left), term(scale)), term(right));
}

export function terminatingDecimalInterpolation(
  start: number,
  end: number,
  elapsed: number,
  duration: number,
): number | undefined {
  if (![start, end, elapsed, duration].every(Number.isFinite) || duration === 0)
    return undefined;
  return terminatingQuotient(
    sumTerms([
      productTerm(term(start), term(duration - elapsed)),
      productTerm(term(end), term(elapsed)),
    ]),
    term(duration),
  );
}

export function decimalSumText(...values: Terms): string {
  const sum = exactSum(values);
  if (typeof sum === "number") return String(sum);
  if (sum.coefficient === 0n) return "0";

  const sign = sum.coefficient < 0n ? "-" : "";
  const raw = String(sum.coefficient).slice(sign.length);
  const point = raw.length + sum.exponent;
  const digits = raw.replace(/0+$/, "");
  if (point > 21 || point <= -6) {
    const fraction = digits.length > 1 ? `.${digits.slice(1)}` : "";
    return `${sign}${digits[0]}${fraction}e${point > 0 ? "+" : ""}${point - 1}`;
  }
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return sign + digits.padEnd(point, "0");
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/** Compare an additive expression to zero without rounding away a difference. */
export function decimalSign(...values: Terms): number {
  const sum = exactSum(values);
  if (typeof sum === "number") return Math.sign(sum);
  return sum.coefficient < 0n ? -1 : sum.coefficient > 0n ? 1 : 0;
}

export function guardBandFits(
  lower: number,
  upper: number,
  band: number,
): boolean {
  return decimalSign(lower, band, band, -upper) <= 0;
}

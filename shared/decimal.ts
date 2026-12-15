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

const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);

/** A ratio of integers, including recurring results from decimal inputs. */
export class Decimal {
  readonly numerator: bigint;
  readonly denominator: bigint;

  private constructor(numerator: bigint, denominator: bigint) {
    const sign = denominator < 0n ? -1n : 1n;
    let factor = numerator < 0n ? -numerator : numerator;
    let remainder = sign * denominator;
    while (remainder !== 0n)
      [factor, remainder] = [remainder, factor % remainder];
    this.numerator = (sign * numerator) / factor;
    this.denominator = (sign * denominator) / factor;
  }

  static from(value: number): Decimal {
    const { coefficient, exponent } = term(value);
    return exponent >= 0
      ? new Decimal(coefficient * 10n ** BigInt(exponent), 1n)
      : new Decimal(coefficient, 10n ** BigInt(-exponent));
  }

  add(other: Decimal): Decimal {
    if (this.numerator === 0n) return other;
    if (other.numerator === 0n) return this;
    return new Decimal(
      this.numerator * other.denominator + other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  subtract(other: Decimal): Decimal {
    if (other.numerator === 0n) return this;
    return new Decimal(
      this.numerator * other.denominator - other.numerator * this.denominator,
      this.denominator * other.denominator,
    );
  }

  multiply(other: Decimal): Decimal {
    if (this.numerator === 0n) return this;
    if (other.numerator === 0n) return other;
    return new Decimal(
      this.numerator * other.numerator,
      this.denominator * other.denominator,
    );
  }

  divide(other: Decimal): Decimal {
    return new Decimal(
      this.numerator * other.denominator,
      this.denominator * other.numerator,
    );
  }

  compare(other: Decimal): number {
    const difference =
      this.numerator * other.denominator - other.numerator * this.denominator;
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
  }

  toNumber(): number {
    const negative = this.numerator < 0n;
    const magnitude = negative ? -this.numerator : this.numerator;
    const denominator = this.denominator;
    if (magnitude <= MAX_SAFE_INTEGER && denominator <= MAX_SAFE_INTEGER)
      return Number(this.numerator) / Number(denominator);

    // Round the exact quotient once, to its nearest binary64 value.
    let exponent = magnitude.toString(2).length - denominator.toString(2).length;
    const below =
      exponent >= 0
        ? magnitude < (denominator << BigInt(exponent))
        : (magnitude << BigInt(-exponent)) < denominator;
    if (below) exponent--;
    const shift = Math.max(exponent - 52, -1074);
    const scaled = shift < 0 ? magnitude << BigInt(-shift) : magnitude;
    const divisor = shift > 0 ? denominator << BigInt(shift) : denominator;
    let rounded = scaled / divisor;
    const twiceRemainder = (scaled % divisor) * 2n;
    if (
      twiceRemainder > divisor ||
      (twiceRemainder === divisor && rounded % 2n !== 0n)
    )
      rounded++;
    const result = Number(rounded) * 2 ** shift;
    return negative ? -result : result;
  }

  toString(): string {
    return `${this.numerator}/${this.denominator}`;
  }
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
function decimalSign(...values: Terms): number {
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

import Decimal from 'decimal.js';

/**
 * Money is stored as NUMERIC(19,4) in Postgres and handled here as an exact decimal.
 * Never use JS `number` for monetary arithmetic.
 */
export type CurrencyCode = string; // ISO 4217, e.g. "LKR"

export const DEFAULT_CURRENCY: CurrencyCode = 'LKR';
export const STORAGE_SCALE = 4;

const D = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_EVEN });

/** Minor-unit digits per currency (ISO 4217). Defaults to 2. */
const MINOR_UNITS: Record<string, number> = { JPY: 0, KWD: 3, BHD: 3, OMR: 3 };
export const minorUnits = (c: CurrencyCode): number => MINOR_UNITS[c] ?? 2;

export class Money {
  private constructor(
    private readonly value: Decimal,
    readonly currency: CurrencyCode,
  ) {}

  static of(amount: Decimal.Value, currency: CurrencyCode = DEFAULT_CURRENCY): Money {
    const value = new D(amount);
    if (!value.isFinite()) throw new Error(`Invalid money amount: ${String(amount)}`);
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`Invalid currency code: ${currency}`);
    return new Money(value.toDecimalPlaces(STORAGE_SCALE), currency);
  }

  static zero(currency: CurrencyCode = DEFAULT_CURRENCY): Money {
    return Money.of(0, currency);
  }

  static sum(items: readonly Money[], currency: CurrencyCode = DEFAULT_CURRENCY): Money {
    return items.reduce((acc, m) => acc.plus(m), Money.zero(currency));
  }

  plus(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.value.plus(other.value), this.currency);
  }

  minus(other: Money): Money {
    this.assertSameCurrency(other);
    return Money.of(this.value.minus(other.value), this.currency);
  }

  /** Multiply by a rate (e.g. VAT 0.18) and round to the currency's minor units. */
  times(factor: Decimal.Value): Money {
    return Money.of(this.value.times(factor), this.currency).round();
  }

  /** Round to the currency's minor units using banker's rounding. */
  round(): Money {
    return Money.of(this.value.toDecimalPlaces(minorUnits(this.currency)), this.currency);
  }

  /**
   * Split into `parts` amounts that sum exactly to this amount
   * (remainder minor units go to the first parts). Useful for instalments.
   */
  allocate(parts: number): Money[] {
    if (!Number.isInteger(parts) || parts < 1) throw new Error('parts must be a positive integer');
    const scale = new D(10).pow(minorUnits(this.currency));
    const totalMinor = this.value.times(scale).toDecimalPlaces(0);
    const base = totalMinor.dividedToIntegerBy(parts);
    let remainder = totalMinor.minus(base.times(parts)).toNumber();
    const step = remainder >= 0 ? 1 : -1;
    return Array.from({ length: parts }, () => {
      let minor = base;
      if (remainder !== 0) {
        minor = minor.plus(step);
        remainder -= step;
      }
      return Money.of(minor.dividedBy(scale), this.currency);
    });
  }

  negate(): Money {
    return Money.of(this.value.negated(), this.currency);
  }

  isZero(): boolean {
    return this.value.isZero();
  }
  isNegative(): boolean {
    return this.value.isNegative() && !this.value.isZero();
  }
  isPositive(): boolean {
    return this.value.isPositive() && !this.value.isZero();
  }
  equals(other: Money): boolean {
    return this.currency === other.currency && this.value.equals(other.value);
  }
  compare(other: Money): -1 | 0 | 1 {
    this.assertSameCurrency(other);
    return this.value.comparedTo(other.value) as -1 | 0 | 1;
  }

  /** Exact string at storage scale, safe for NUMERIC(19,4) columns. */
  toStorageString(): string {
    return this.value.toFixed(STORAGE_SCALE);
  }

  toJSON(): { amount: string; currency: CurrencyCode } {
    return {
      amount: this.value.toFixed(minorUnits(this.currency)),
      currency: this.currency,
    };
  }

  /** Display formatting, e.g. "LKR 1,250,000.00" or lakh grouping "LKR 12,50,000.00". */
  format(opts: { locale?: string; grouping?: 'western' | 'lakh' } = {}): string {
    const locale = opts.grouping === 'lakh' ? 'en-IN' : (opts.locale ?? 'en-US');
    const digits = minorUnits(this.currency);
    const fixed = this.value.toFixed(digits);
    // Intl.NumberFormat accepts exact numeric strings (no float conversion) in Node 20+.
    const formatted = new Intl.NumberFormat(locale, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(fixed as unknown as number);
    return `${this.currency} ${formatted}`;
  }

  private assertSameCurrency(other: Money): void {
    if (other.currency !== this.currency) {
      throw new Error(`Currency mismatch: ${this.currency} vs ${other.currency}`);
    }
  }
}

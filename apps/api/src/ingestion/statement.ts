import { type BankMapping, DATE_FORMATS, type DateFormat, Money } from '@finsight/shared';
import { createHash } from 'node:crypto';

export interface ParsedRow {
  rowNo: number;
  date: string;
  description: string;
  reference: string | null;
  /** Signed decimal string: + money in, - money out. */
  amount: string;
  balance: string | null;
}

export interface ParseResult {
  rows: ParsedRow[];
  errors: Array<{ rowNo: number; message: string }>;
  /** Rows without a date or amount (titles, opening balance, totals) that were ignored. */
  ignored: number;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null; // e.g. 31/02
  return date.toISOString().slice(0, 10);
}

/** Parses a date in the given format; returns 'YYYY-MM-DD' or null. Ignores a trailing time. */
export function parseDate(value: string, format: DateFormat): string | null {
  const v = value
    .trim()
    .split(/[ T](?=\d{1,2}:\d{2})/)[0]!
    .trim();
  let m: RegExpMatchArray | null;
  switch (format) {
    case 'YYYY-MM-DD':
      m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(v);
      return m ? iso(+m[1]!, +m[2]!, +m[3]!) : null;
    case 'DD/MM/YYYY':
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
      return m ? iso(+m[3]!, +m[2]!, +m[1]!) : null;
    case 'MM/DD/YYYY':
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
      return m ? iso(+m[3]!, +m[1]!, +m[2]!) : null;
    case 'DD-MM-YYYY':
      m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(v);
      return m ? iso(+m[3]!, +m[2]!, +m[1]!) : null;
    case 'DD.MM.YYYY':
      m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(v);
      return m ? iso(+m[3]!, +m[2]!, +m[1]!) : null;
    case 'DD/MM/YY':
      m = /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/.exec(v);
      return m ? iso(2000 + +m[3]!, +m[2]!, +m[1]!) : null;
    case 'DD-MMM-YYYY':
    case 'DD MMM YYYY': {
      m = /^(\d{1,2})[- ]([A-Za-z]{3})[A-Za-z]*[- ,]+(\d{2,4})$/.exec(v);
      if (!m) return null;
      const month = MONTHS.indexOf(m[2]!.toUpperCase()) + 1;
      const year = m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!;
      return month ? iso(year, month, +m[1]!) : null;
    }
  }
}

/**
 * Parses bank amount notations: "1,234.56", "-1234.56", "(1,234.56)", "1,234.56 CR",
 * "1,234.56 DR", "LKR 1,234.56", "Rs. 1,234.56". Returns a signed decimal string or null.
 */
export function parseAmount(value: string): string | null {
  let v = value.trim().toUpperCase();
  if (!v || v === '-') return null;
  let sign = 1;
  if (/^\(.*\)$/.test(v)) {
    sign = -1;
    v = v.slice(1, -1);
  }
  if (/\bDR\.?$/.test(v)) {
    sign = -sign;
    v = v.replace(/\bDR\.?$/, '');
  } else if (/\bCR\.?$/.test(v)) {
    v = v.replace(/\bCR\.?$/, '');
  }
  v = v.replace(/LKR|RS\.?|\s|,/g, '');
  if (v.startsWith('-')) {
    sign = -sign;
    v = v.slice(1);
  } else if (v.startsWith('+')) {
    v = v.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(v)) return null;
  const money = Money.of(v).round();
  return (sign < 0 ? money.negate() : money).toStorageString();
}

const HEADER_PATTERNS = {
  date: /^(txn|tran|trans|transaction|posting|post|booking)?\.?\s*date$|^date$/i,
  valueDate: /value\s*date/i,
  description: /desc|narration|particular|details|remark|memo|transaction$/i,
  debit: /debit|withdraw|\bdr\b|money\s*out|paid\s*out|payments?$/i,
  credit: /credit|deposit|\bcr\b|money\s*in|paid\s*in|receipts?$/i,
  amount: /^(transaction\s*)?amount(\s*\(.*\))?$/i,
  balance: /balance/i,
  reference: /ref|cheque|chq|instrument|serial/i,
};

export interface DetectedMapping {
  mapping: BankMapping | null;
  headers: string[];
  headerRow: number;
  /** Why detection failed, when mapping is null. */
  problems: string[];
}

/**
 * Detects the header row and column roles of a bank statement CSV, and the
 * date format from the data. Dates that read both ways (e.g. 03/04/2026) are
 * taken as DD/MM, the Sri Lankan convention, unless a value proves MM/DD.
 */
export function detectMapping(table: string[][]): DetectedMapping {
  const problems: string[] = [];
  let headerRow = -1;
  for (let i = 0; i < Math.min(table.length, 20); i++) {
    const cells = table[i]!;
    const hasDate = cells.some(
      (c) => HEADER_PATTERNS.date.test(c) || HEADER_PATTERNS.valueDate.test(c),
    );
    const hasMoney = cells.some(
      (c) =>
        HEADER_PATTERNS.debit.test(c) ||
        HEADER_PATTERNS.credit.test(c) ||
        HEADER_PATTERNS.amount.test(c),
    );
    if (hasDate && hasMoney) {
      headerRow = i;
      break;
    }
  }
  if (headerRow < 0) {
    return {
      mapping: null,
      headers: table[0] ?? [],
      headerRow: 0,
      problems: ['No header row with a date and an amount column was found'],
    };
  }
  const headers = table[headerRow]!;
  const find = (re: RegExp, exclude: number[] = []) =>
    headers.findIndex((h, i) => !exclude.includes(i) && re.test(h));

  let dateColumn = find(HEADER_PATTERNS.date);
  if (dateColumn < 0) dateColumn = find(HEADER_PATTERNS.valueDate);
  const balanceColumn = find(HEADER_PATTERNS.balance);
  const amountColumn = find(HEADER_PATTERNS.amount, [balanceColumn]);
  const debitColumn = find(HEADER_PATTERNS.debit, [balanceColumn, amountColumn]);
  const creditColumn = find(HEADER_PATTERNS.credit, [balanceColumn, amountColumn, debitColumn]);
  const used = [dateColumn, balanceColumn, amountColumn, debitColumn, creditColumn];
  const descriptionColumn = find(HEADER_PATTERNS.description, used);
  const referenceColumn = find(HEADER_PATTERNS.reference, [...used, descriptionColumn]);

  if (descriptionColumn < 0) problems.push('No description/narration column found');
  if (amountColumn < 0 && debitColumn < 0 && creditColumn < 0)
    problems.push('No amount, debit or credit column found');

  const data = table.slice(headerRow + 1);
  const dateFormat = detectDateFormat(data.map((r) => r[dateColumn] ?? '').filter(Boolean));
  if (!dateFormat) problems.push('Could not recognise the date format');

  if (problems.length) return { mapping: null, headers, headerRow, problems };
  const useSplit = debitColumn >= 0 || creditColumn >= 0;
  return {
    headers,
    headerRow,
    problems,
    mapping: {
      headerRow,
      dateColumn,
      descriptionColumns: [descriptionColumn],
      ...(useSplit
        ? {
            ...(debitColumn >= 0 ? { debitColumn } : {}),
            ...(creditColumn >= 0 ? { creditColumn } : {}),
          }
        : { amountColumn }),
      ...(referenceColumn >= 0 ? { referenceColumn } : {}),
      ...(balanceColumn >= 0 ? { balanceColumn } : {}),
      dateFormat: dateFormat!,
      invertAmount: false,
    },
  };
}

export function detectDateFormat(values: string[]): DateFormat | null {
  const sample = values.filter((v) => /\d/.test(v)).slice(0, 200);
  if (!sample.length) return null;
  // Order matters: DD/MM before MM/DD (local convention for ambiguous dates).
  for (const f of DATE_FORMATS) {
    const ok = sample.filter((v) => parseDate(v, f) !== null).length;
    if (ok >= Math.max(1, Math.ceil(sample.length * 0.9))) return f;
  }
  return null;
}

/** Applies a mapping to the parsed table. */
export function applyMapping(table: string[][], mapping: BankMapping, maxRows = 5000): ParseResult {
  const rows: ParsedRow[] = [];
  const errors: ParseResult['errors'] = [];
  let ignored = 0;
  const data = table.slice(mapping.headerRow + 1);
  if (data.length > maxRows) {
    return {
      rows: [],
      errors: [{ rowNo: 0, message: `Too many rows (${data.length}); the limit is ${maxRows}` }],
      ignored: 0,
    };
  }

  data.forEach((cells, i) => {
    const rowNo = mapping.headerRow + i + 2; // 1-based line number in the file
    const rawDate = cells[mapping.dateColumn] ?? '';
    let amount: string | null;
    if (mapping.amountColumn !== undefined) {
      amount = parseAmount(cells[mapping.amountColumn] ?? '');
    } else {
      const debit =
        mapping.debitColumn !== undefined ? parseAmount(cells[mapping.debitColumn] ?? '') : null;
      const credit =
        mapping.creditColumn !== undefined ? parseAmount(cells[mapping.creditColumn] ?? '') : null;
      // Debit/credit columns hold magnitudes (some banks print debits as negatives): in = |credit| - |debit|.
      const abs = (v: string | null) => {
        const m = Money.of(v ?? '0');
        return m.isNegative() ? m.negate() : m;
      };
      amount =
        debit === null && credit === null ? null : abs(credit).minus(abs(debit)).toStorageString();
    }

    if (!rawDate.trim() || amount === null) {
      ignored++; // titles, "Opening balance", totals
      return;
    }
    const date = parseDate(rawDate, mapping.dateFormat);
    if (!date) {
      errors.push({
        rowNo,
        message: `Unrecognised date "${rawDate}" for format ${mapping.dateFormat}`,
      });
      return;
    }
    let signed = Money.of(amount);
    if (mapping.invertAmount) signed = signed.negate();
    if (signed.isZero()) {
      ignored++;
      return;
    }
    const description = mapping.descriptionColumns
      .map((c) => cells[c] ?? '')
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    rows.push({
      rowNo,
      date,
      description: description || '(no description)',
      reference:
        mapping.referenceColumn !== undefined ? cells[mapping.referenceColumn] || null : null,
      amount: signed.toStorageString(),
      balance:
        mapping.balanceColumn !== undefined
          ? parseAmount(cells[mapping.balanceColumn] ?? '')
          : null,
    });
  });
  return { rows, errors, ignored };
}

/** Upper case, punctuation to spaces, single spaces. */
export function normalizeDescription(description: string): string {
  return description
    .toUpperCase()
    .replace(/[^A-Z0-9&/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Words that describe the payment channel, not the merchant. */
const CHANNEL_WORDS = new Set([
  'POS',
  'PURCHASE',
  'PAYMENT',
  'PAYMENTS',
  'PMT',
  'TRANSFER',
  'TRF',
  'TFR',
  'SLIPS',
  'CEFT',
  'ONLINE',
  'IB',
  'NET',
  'BANKING',
  'DEBIT',
  'CREDIT',
  'CARD',
  'VISA',
  'MASTER',
  'MC',
  'ATM',
  'TO',
  'FROM',
  'FOR',
  'THE',
  'OF',
  'BY',
  'REF',
  'INV',
  'BILL',
  'FUND',
  'FUNDS',
  'DR',
  'CR',
  'LTD',
  'PVT',
  'PLC',
  '/',
  '&',
]);

/**
 * A stable key for "who is this", used to learn from history:
 * the first two meaningful words, ignoring channel words and anything with digits.
 */
export function merchantKey(description: string): string {
  const words = normalizeDescription(description)
    .split(' ')
    .filter((w) => w.length > 1 && !CHANNEL_WORDS.has(w) && !/\d/.test(w));
  return words.slice(0, 2).join(' ');
}

export function fingerprint(date: string, amount: string, description: string): string {
  return createHash('sha256')
    .update(`${date}|${Money.of(amount).toStorageString()}|${normalizeDescription(description)}`)
    .digest('hex');
}

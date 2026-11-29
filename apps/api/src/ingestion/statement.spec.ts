import { parseCsv } from './csv';
import { matchKeywordRule } from './keyword-rules';
import {
  applyMapping,
  detectDateFormat,
  detectMapping,
  fingerprint,
  merchantKey,
  normalizeDescription,
  parseAmount,
  parseDate,
} from './statement';

describe('CSV parsing', () => {
  it('handles quotes, escaped quotes, embedded newlines, CRLF and a BOM', () => {
    const rows = parseCsv(
      '﻿Date,Narration,Amount\r\n01/04/2026,"CEB, Kandy ""main""",-1500.00\r\n02/04/2026,"two\nlines",10\r\n',
    );
    expect(rows).toEqual([
      ['Date', 'Narration', 'Amount'],
      ['01/04/2026', 'CEB, Kandy "main"', '-1500.00'],
      ['02/04/2026', 'two\nlines', '10'],
    ]);
  });

  it('detects semicolon and tab delimiters', () => {
    expect(parseCsv('a;b;c\n1;2;3')[1]).toEqual(['1', '2', '3']);
    expect(parseCsv('a\tb\n1,5\t2')[1]).toEqual(['1,5', '2']);
  });
});

describe('amounts and dates', () => {
  it.each([
    ['1,234.56', '1234.5600'],
    ['-1234.5', '-1234.5000'],
    ['(1,234.56)', '-1234.5600'],
    ['1,234.56 CR', '1234.5600'],
    ['1,234.56 DR', '-1234.5600'],
    ['LKR 2,500.00', '2500.0000'],
    ['Rs. 99', '99.0000'],
    ['', null],
    ['-', null],
    ['abc', null],
  ])('parseAmount(%p) = %p', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it('parses the supported date formats and rejects impossible dates', () => {
    expect(parseDate('05/04/2026', 'DD/MM/YYYY')).toBe('2026-04-05');
    expect(parseDate('05-Apr-2026', 'DD-MMM-YYYY')).toBe('2026-04-05');
    expect(parseDate('05 April 2026', 'DD MMM YYYY')).toBe('2026-04-05');
    expect(parseDate('2026-04-05 14:22', 'YYYY-MM-DD')).toBe('2026-04-05');
    expect(parseDate('31/02/2026', 'DD/MM/YYYY')).toBeNull();
  });

  it('prefers DD/MM for ambiguous dates, but recognises MM/DD when proven', () => {
    expect(detectDateFormat(['03/04/2026', '04/04/2026'])).toBe('DD/MM/YYYY');
    expect(detectDateFormat(['04/13/2026', '04/14/2026'])).toBe('MM/DD/YYYY');
    expect(detectDateFormat(['13-Apr-2026'])).toBe('DD-MMM-YYYY');
  });
});

describe('mapping detection', () => {
  it('finds the header row below bank title lines and debit/credit columns', () => {
    const table = parseCsv(
      [
        'Commercial Bank of Ceylon PLC',
        'Account: 1000123456,Statement period 01/04/2026 - 30/06/2026',
        'Txn Date,Value Date,Description,Cheque No,Withdrawals,Deposits,Balance',
        '01/04/2026,01/04/2026,Opening Balance,,,,"150,000.00"',
        '02/04/2026,02/04/2026,CEB BILL PMT 0412345678,,"12,450.00",,"137,550.00"',
        '03/04/2026,03/04/2026,POS SETTLEMENT VISA,,,"45,200.00","182,750.00"',
      ].join('\n'),
    );
    const d = detectMapping(table);
    expect(d.mapping).toMatchObject({
      headerRow: 2,
      dateColumn: 0,
      descriptionColumns: [2],
      debitColumn: 4,
      creditColumn: 5,
      balanceColumn: 6,
      referenceColumn: 3,
      dateFormat: 'DD/MM/YYYY',
    });

    const parsed = applyMapping(table, d.mapping!);
    expect(parsed.ignored).toBe(1); // opening balance line
    expect(parsed.rows.map((r) => [r.date, r.amount])).toEqual([
      ['2026-04-02', '-12450.0000'],
      ['2026-04-03', '45200.0000'],
    ]);
  });

  it('handles a single signed amount column', () => {
    const table = parseCsv(
      'Date,Details,Amount (LKR),Balance\n2026-05-01,DIALOG FIBRE,-9990.00,1000\n',
    );
    const d = detectMapping(table);
    expect(d.mapping).toMatchObject({ amountColumn: 2, dateFormat: 'YYYY-MM-DD' });
    expect(applyMapping(table, d.mapping!).rows[0]).toMatchObject({
      amount: '-9990.0000',
      description: 'DIALOG FIBRE',
    });
  });

  it('explains why detection failed', () => {
    const d = detectMapping(parseCsv('foo,bar\n1,2'));
    expect(d.mapping).toBeNull();
    expect(d.problems[0]).toMatch(/header row/);
  });

  it('reports unparsable dates as row errors', () => {
    const table = parseCsv('Date,Narration,Amount\n2026-05-01,OK,10\nyesterday,BAD,5');
    const r = applyMapping(table, {
      headerRow: 0,
      dateColumn: 0,
      descriptionColumns: [1],
      amountColumn: 2,
      dateFormat: 'YYYY-MM-DD',
      invertAmount: false,
    });
    expect(r.rows).toHaveLength(1);
    expect(r.errors).toEqual([{ rowNo: 3, message: expect.stringMatching(/yesterday/) }]);
  });
});

describe('normalisation and keywords', () => {
  it('normalises descriptions and extracts a merchant key', () => {
    expect(normalizeDescription('  Pos Purchase - Keells Super, Nugegoda #4421 ')).toBe(
      'POS PURCHASE KEELLS SUPER NUGEGODA 4421',
    );
    expect(merchantKey('POS PURCHASE KEELLS SUPER NUGEGODA 4421')).toBe('KEELLS SUPER');
    expect(merchantKey('SLIPS TRF TO DIALOG AXIATA 0771234567')).toBe('DIALOG AXIATA');
  });

  it('fingerprints are stable across formatting differences', () => {
    expect(fingerprint('2026-04-02', '-12450', 'CEB bill  pmt')).toBe(
      fingerprint('2026-04-02', '-12450.00', 'CEB BILL PMT'),
    );
  });

  it('matches keywords on word boundaries and by direction', () => {
    expect(matchKeywordRule('CEB BILL PMT 0412345678', 'OUT')?.codes).toEqual(['6200']);
    expect(matchKeywordRule('SALT SUPPLIERS', 'OUT')).toBeNull(); // "SLT" must not match "SALT"
    expect(matchKeywordRule('POS SETTLEMENT VISA', 'IN')?.label).toMatch(/settlement/);
    expect(matchKeywordRule('INTEREST', 'IN')?.codes).toEqual(['4900']);
    expect(matchKeywordRule('LOAN INTEREST', 'OUT')?.codes).toEqual(['6610']);
  });
});

/**
 * A realistic 3-month bank statement (Commercial Bank style export) for the
 * import tests: title lines, an "Opening Balance" line, Withdrawals/Deposits
 * columns and a running Balance, so the test can prove that after the import
 * the bank account in the ledger equals the statement's closing balance.
 */
import { Money } from '@finsight/shared';

export type Line = [date: string, description: string, withdrawal: string, deposit: string];

export const OPENING_BALANCE = '500000.00';

export const APRIL: Line[] = [
  ['02/04/2026', 'SLIPS TRF SHOP RENT APRIL', '165000.00', ''], // already entered by hand -> duplicate
  ['03/04/2026', 'POS SETTLEMENT VISA/MC 00451', '', '48250.00'],
  ['05/04/2026', 'CEFT CR LOTUS HOTELS INV-000001', '', '85000.00'], // invoice by number
  ['07/04/2026', 'CDM CASH DEPOSIT KANDY', '', '120000.00'],
  ['08/04/2026', 'KEELLS SUPER NUGEGODA POS PURCHASE', '23450.75', ''],
  ['10/04/2026', 'CEB BILL PMT 0412345678', '41870.00', ''],
  ['12/04/2026', 'DIALOG FIBRE 0112345678', '9990.00', ''],
  ['14/04/2026', 'ABC MARKETING SOLUTIONS', '35000.00', ''], // unknown payee
  ['15/04/2026', 'NWSDB WATER BILL 1234', '4820.00', ''],
  ['17/04/2026', 'POS SETTLEMENT VISA/MC 00452', '', '51900.00'],
  ['20/04/2026', 'SLIPS CR COLOMBO EVENTS', '', '120000.00'], // invoice by name + amount
  ['22/04/2026', 'PICKME TRIP 88231', '1850.00', ''],
  ['24/04/2026', 'CEFT DR LANKA FRESH LFP-0425', '45000.00', ''], // bill by reference
  ['25/04/2026', 'SALARY TRANSFER BATCH APR', '386400.00', ''],
  ['28/04/2026', 'SMS ALERT CHARGE', '50.00', ''],
  ['29/04/2026', 'TRF TO K PERERA', '50000.00', ''], // unknown: owner drawings
  ['30/04/2026', 'POS SETTLEMENT VISA/MC 00453', '', '247300.00'],
];

export const MAY: Line[] = [
  ['02/05/2026', 'SLIPS TRF SHOP RENT MAY', '165000.00', ''],
  ['04/05/2026', 'POS SETTLEMENT VISA/MC 00454', '', '156800.00'],
  ['06/05/2026', 'CDM CASH DEPOSIT KANDY', '', '135000.00'],
  ['09/05/2026', 'KEELLS SUPER NUGEGODA POS PURCHASE', '28110.40', ''],
  ['10/05/2026', 'CEB BILL PMT 0412345678', '44120.00', ''],
  ['12/05/2026', 'DIALOG FIBRE 0112345678', '9990.00', ''],
  ['14/05/2026', 'ABC MARKETING SOLUTIONS', '35000.00', ''],
  ['15/05/2026', 'NWSDB WATER BILL 1234', '5110.00', ''],
  ['18/05/2026', 'POS SETTLEMENT VISA/MC 00455', '', '168400.00'],
  ['23/05/2026', 'PICKME TRIP 89102', '2300.00', ''],
  ['25/05/2026', 'SALARY TRANSFER BATCH MAY', '386400.00', ''],
  ['28/05/2026', 'SMS ALERT CHARGE', '50.00', ''],
  ['30/05/2026', 'POS SETTLEMENT VISA/MC 00456', '', '171250.00'],
];

export const JUNE: Line[] = [
  ['02/06/2026', 'SLIPS TRF SHOP RENT JUNE', '165000.00', ''],
  ['03/06/2026', 'POS SETTLEMENT VISA/MC 00457', '', '162300.00'],
  ['05/06/2026', 'CDM CASH DEPOSIT KANDY', '', '128500.00'],
  ['08/06/2026', 'KEELLS SUPER NUGEGODA POS PURCHASE', '25980.10', ''],
  ['10/06/2026', 'CEB BILL PMT 0412345678', '43260.00', ''],
  ['12/06/2026', 'DIALOG FIBRE 0112345678', '9990.00', ''],
  ['14/06/2026', 'ABC MARKETING SOLUTIONS', '35000.00', ''],
  ['15/06/2026', 'NWSDB WATER BILL 1234', '4960.00', ''],
  ['17/06/2026', 'POS SETTLEMENT VISA/MC 00458', '', '170900.00'],
  ['19/06/2026', 'PICKME TRIP 90001', '1200.00', ''],
  ['19/06/2026', 'PICKME TRIP 90001', '1200.00', ''], // same-day repeat: needs a human look
  ['25/06/2026', 'SALARY TRANSFER BATCH JUN', '386400.00', ''],
  ['28/06/2026', 'SMS ALERT CHARGE', '50.00', ''],
  ['30/06/2026', 'POS SETTLEMENT VISA/MC 00459', '', '182700.00'],
];

const q = (v: string) => (v.includes(',') ? `"${v}"` : v);

/** Renders lines as a bank CSV with a running balance; returns the CSV and the closing balance. */
export function statementCsv(
  lines: Line[],
  opening = OPENING_BALANCE,
  title = 'Statement period 01/04/2026 - 30/06/2026',
) {
  let balance = Money.of(opening);
  const fmt = (m: Money) => m.format().replace('LKR ', '');
  const out = [
    'Commercial Bank of Ceylon PLC',
    `Account No: 1000123456,${title}`,
    'Txn Date,Value Date,Description,Cheque No,Withdrawals,Deposits,Balance',
    `${lines[0]![0]},${lines[0]![0]},Opening Balance,,,,${q(fmt(balance))}`,
  ];
  for (const [date, desc, wd, dep] of lines) {
    balance = balance.minus(Money.of(wd || '0')).plus(Money.of(dep || '0'));
    out.push(
      [
        date,
        date,
        desc,
        '',
        q(wd ? fmt(Money.of(wd)) : ''),
        q(dep ? fmt(Money.of(dep)) : ''),
        q(fmt(balance)),
      ].join(','),
    );
  }
  return { csv: `${out.join('\r\n')}\r\n`, closing: balance.toJSON().amount };
}

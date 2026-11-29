import { Money } from '@finsight/shared';

/** Full amount with currency, e.g. "LKR 1,250,000.00". Exact (string based). */
export const formatMoney = (amount: string, currency = 'LKR') =>
  Money.of(amount, currency).format();

/** Amount without the currency code, for dense tables. */
export const formatAmount = (amount: string, currency = 'LKR') =>
  Money.of(amount, currency).format().replace(`${currency} `, '');

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** Display-only compact figure for tiles and axes: 845.2K, 1.3M. (Never used for arithmetic.) */
export const formatCompact = (amount: string | number) => compact.format(Number(amount));

export const formatCompactMoney = (amount: string, currency = 'LKR') =>
  `${currency} ${formatCompact(amount)}`;

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const longMonths = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** "2026-04" -> "Apr '26" */
export const shortMonth = (ym: string) =>
  `${months[Number(ym.slice(5, 7)) - 1]} '${ym.slice(2, 4)}`;
/** "2026-04" -> "April 2026" */
export const longMonth = (ym: string) =>
  `${longMonths[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** "2026-04-15" -> "15 Apr 2026" */
export const formatDate = (iso: string) =>
  `${Number(iso.slice(8, 10))} ${months[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export const isNegative = (amount: string) => amount.trim().startsWith('-');

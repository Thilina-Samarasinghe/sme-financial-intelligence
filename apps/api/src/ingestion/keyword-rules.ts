/**
 * Built-in classification for common Sri Lankan payees and bank narrations.
 * Used after the business's own rules and history, at a fixed confidence (0.8).
 * Targets are account codes from the chart-of-accounts templates; the first
 * code that exists in the business wins (e.g. 5010 food cost, else 5000 COGS).
 */
export interface KeywordRule {
  label: string;
  keywords: string[];
  direction: 'IN' | 'OUT' | 'ANY';
  codes: string[];
  /** Suggest the business's VAT code with it (shelf/card sales of a VAT-registered business). */
  vatOnSales?: boolean;
}

export const KEYWORD_RULES: KeywordRule[] = [
  // Money in
  {
    label: 'Card / QR sales settlement',
    direction: 'IN',
    codes: ['4000'],
    vatOnSales: true,
    keywords: [
      'POS SETTLEMENT',
      'CARD SETTLEMENT',
      'MERCHANT SETTLEMENT',
      'VISA SETTLEMENT',
      'MPOS',
      'PAYHERE',
      'LANKAQR',
      'LANKA QR',
      'FRIMI',
      'GENIE SETTLEMENT',
    ],
  },
  {
    label: 'Delivery platform payout',
    direction: 'IN',
    codes: ['4000'],
    vatOnSales: true,
    keywords: ['UBER EATS', 'PICKME FOOD', 'DARAZ'],
  },
  {
    label: 'Cash deposited from the till',
    direction: 'IN',
    codes: ['1000'],
    keywords: ['CASH DEPOSIT', 'CASH DEP', 'CDM DEPOSIT', 'CDM'],
  },
  {
    label: 'Interest earned',
    direction: 'IN',
    codes: ['4900'],
    keywords: ['INTEREST CREDIT', 'INTEREST'],
  },

  // Money out
  {
    label: 'Electricity (CEB / LECO)',
    direction: 'OUT',
    codes: ['6200'],
    keywords: ['CEB', 'CEYLON ELECTRICITY', 'LECO', 'ELECTRICITY'],
  },
  {
    label: 'Water (NWSDB)',
    direction: 'OUT',
    codes: ['6210'],
    keywords: ['NWSDB', 'WATER BOARD', 'NATIONAL WATER'],
  },
  {
    label: 'Telephone and internet',
    direction: 'OUT',
    codes: ['6220'],
    keywords: ['DIALOG', 'SLT', 'SLTMOBITEL', 'MOBITEL', 'HUTCH', 'AIRTEL', 'LANKA BELL'],
  },
  {
    label: 'Stock / groceries',
    direction: 'OUT',
    codes: ['5010', '5000'],
    keywords: ['KEELLS', 'CARGILLS', 'ARPICO', 'GLOMARK', 'SPAR', 'LAUGFS SUPER', 'FOOD CITY'],
  },
  {
    label: 'Transport and fuel',
    direction: 'OUT',
    codes: ['6300'],
    keywords: [
      'UBER',
      'PICKME',
      'CEYPETCO',
      'LANKA IOC',
      'LIOC',
      'FUEL',
      'FILLING STATION',
      'KANGAROO CABS',
    ],
  },
  {
    label: 'Salaries',
    direction: 'OUT',
    codes: ['6000'],
    keywords: ['SALARY', 'SALARIES', 'PAYROLL', 'WAGES'],
  },
  { label: 'EPF remittance', direction: 'OUT', codes: ['2200'], keywords: ['EPF'] },
  { label: 'ETF remittance', direction: 'OUT', codes: ['2210'], keywords: ['ETF'] },
  { label: 'Rent', direction: 'OUT', codes: ['6100'], keywords: ['RENT', 'SHOP RENT'] },
  {
    label: 'Bank charges',
    direction: 'OUT',
    codes: ['6600'],
    keywords: [
      'SERVICE CHARGE',
      'SERVICE CHG',
      'SMS ALERT',
      'BANK CHARGE',
      'COMMISSION',
      'STAMP DUTY',
      'SLIPS CHARGE',
      'CEFT CHARGE',
      'ANNUAL FEE',
      'DEBIT TAX',
    ],
  },
  {
    label: 'Interest paid',
    direction: 'OUT',
    codes: ['6610'],
    keywords: ['LOAN INTEREST', 'INTEREST'],
  },
  {
    label: 'VAT / tax payment (IRD)',
    direction: 'OUT',
    codes: ['2100'],
    keywords: ['IRD', 'INLAND REVENUE', 'VAT PAYMENT'],
  },
  {
    label: 'Advertising',
    direction: 'OUT',
    codes: ['6500'],
    keywords: ['FACEBOOK', 'FB ADS', 'META ADS', 'GOOGLE ADS', 'TIKTOK ADS', 'INSTAGRAM'],
  },
  {
    label: 'Cash withdrawn to the till',
    direction: 'OUT',
    codes: ['1000'],
    keywords: ['ATM WITHDRAWAL', 'ATM WDL', 'CASH WITHDRAWAL'],
  },
];

/** True if `keyword` occurs in `normalized` on word boundaries ("SLT" must not match "SALT"). */
export function containsWord(normalized: string, keyword: string): boolean {
  return ` ${normalized} `.includes(` ${keyword} `);
}

export function matchKeywordRule(normalized: string, direction: 'IN' | 'OUT'): KeywordRule | null {
  for (const rule of KEYWORD_RULES) {
    if (rule.direction !== 'ANY' && rule.direction !== direction) continue;
    if (rule.keywords.some((k) => containsWord(normalized, k))) return rule;
  }
  return null;
}

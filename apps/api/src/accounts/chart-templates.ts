import type { AccountType, BusinessType } from '@finsight/shared';

export interface AccountTemplate {
  code: string;
  name: string;
  type: AccountType;
  /** Stable key used by posting rules and reports, e.g. "BANK", "AR", "VAT_PAYABLE". */
  subtype?: string;
  /** System accounts are referenced by posting rules and cannot be deactivated. */
  system?: boolean;
  description?: string;
}

/**
 * Chart of accounts for Sri Lankan SMEs. Numbering:
 * 1xxx assets · 2xxx liabilities · 3xxx equity · 4xxx revenue · 5xxx cost of sales · 6xxx operating expenses.
 * Tax rates are NOT encoded here; they live in configurable tax codes (Phase 2).
 */
const BASE: AccountTemplate[] = [
  // Assets
  { code: '1000', name: 'Cash on Hand', type: 'ASSET', subtype: 'CASH', system: true },
  { code: '1010', name: 'Petty Cash', type: 'ASSET', subtype: 'CASH' },
  { code: '1100', name: 'Bank - Current Account', type: 'ASSET', subtype: 'BANK', system: true },
  { code: '1200', name: 'Accounts Receivable', type: 'ASSET', subtype: 'AR', system: true },
  { code: '1300', name: 'Inventory', type: 'ASSET', subtype: 'INVENTORY' },
  { code: '1400', name: 'Prepaid Expenses', type: 'ASSET', subtype: 'PREPAID' },
  {
    code: '1500',
    name: 'Input VAT Recoverable',
    type: 'ASSET',
    subtype: 'VAT_RECEIVABLE',
    system: true,
  },
  { code: '1700', name: 'Equipment and Furniture', type: 'ASSET', subtype: 'FIXED_ASSET' },
  {
    code: '1790',
    name: 'Accumulated Depreciation',
    type: 'ASSET',
    subtype: 'CONTRA_ASSET',
    description: 'Contra-asset: carries a credit balance',
  },

  // Liabilities
  { code: '2000', name: 'Accounts Payable', type: 'LIABILITY', subtype: 'AP', system: true },
  { code: '2100', name: 'VAT Payable', type: 'LIABILITY', subtype: 'VAT_PAYABLE', system: true },
  {
    code: '2110',
    name: 'SSCL Payable',
    type: 'LIABILITY',
    subtype: 'TAX_PAYABLE',
    description: 'Social Security Contribution Levy',
  },
  {
    code: '2200',
    name: 'EPF Payable',
    type: 'LIABILITY',
    subtype: 'PAYROLL_LIABILITY',
    description: 'Employees Provident Fund (employee + employer)',
  },
  {
    code: '2210',
    name: 'ETF Payable',
    type: 'LIABILITY',
    subtype: 'PAYROLL_LIABILITY',
    description: 'Employees Trust Fund',
  },
  { code: '2220', name: 'Salaries Payable', type: 'LIABILITY', subtype: 'PAYROLL_LIABILITY' },
  {
    code: '2230',
    name: 'APIT Payable',
    type: 'LIABILITY',
    subtype: 'TAX_PAYABLE',
    description: 'Advance Personal Income Tax withheld',
  },
  { code: '2300', name: 'Accrued Expenses', type: 'LIABILITY', subtype: 'ACCRUED' },
  { code: '2500', name: 'Bank Loan', type: 'LIABILITY', subtype: 'LOAN' },

  // Equity
  { code: '3000', name: "Owner's Capital", type: 'EQUITY', subtype: 'CAPITAL', system: true },
  { code: '3100', name: "Owner's Drawings", type: 'EQUITY', subtype: 'DRAWINGS' },
  {
    code: '3200',
    name: 'Retained Earnings',
    type: 'EQUITY',
    subtype: 'RETAINED_EARNINGS',
    system: true,
  },
  {
    code: '3900',
    name: 'Opening Balance Equity',
    type: 'EQUITY',
    subtype: 'OPENING_BALANCE',
    system: true,
  },

  // Revenue
  { code: '4000', name: 'Sales Revenue', type: 'REVENUE', subtype: 'SALES', system: true },
  { code: '4100', name: 'Service Revenue', type: 'REVENUE', subtype: 'SALES' },
  { code: '4800', name: 'Sales Discounts and Returns', type: 'REVENUE', subtype: 'CONTRA_REVENUE' },
  { code: '4900', name: 'Other Income', type: 'REVENUE', subtype: 'OTHER_INCOME' },

  // Cost of sales
  { code: '5000', name: 'Cost of Goods Sold', type: 'EXPENSE', subtype: 'COGS', system: true },

  // Operating expenses
  { code: '6000', name: 'Salaries and Wages', type: 'EXPENSE', subtype: 'PAYROLL' },
  { code: '6010', name: 'EPF Employer Contribution', type: 'EXPENSE', subtype: 'PAYROLL' },
  { code: '6020', name: 'ETF Contribution', type: 'EXPENSE', subtype: 'PAYROLL' },
  { code: '6100', name: 'Rent', type: 'EXPENSE', subtype: 'OCCUPANCY' },
  { code: '6200', name: 'Electricity', type: 'EXPENSE', subtype: 'UTILITIES' },
  { code: '6210', name: 'Water', type: 'EXPENSE', subtype: 'UTILITIES' },
  { code: '6220', name: 'Telephone and Internet', type: 'EXPENSE', subtype: 'UTILITIES' },
  { code: '6300', name: 'Transport and Fuel', type: 'EXPENSE', subtype: 'TRANSPORT' },
  { code: '6400', name: 'Repairs and Maintenance', type: 'EXPENSE', subtype: 'MAINTENANCE' },
  { code: '6500', name: 'Marketing and Advertising', type: 'EXPENSE', subtype: 'MARKETING' },
  { code: '6600', name: 'Bank Charges', type: 'EXPENSE', subtype: 'FINANCE' },
  { code: '6610', name: 'Interest Expense', type: 'EXPENSE', subtype: 'FINANCE' },
  { code: '6700', name: 'Office Supplies', type: 'EXPENSE', subtype: 'ADMIN' },
  { code: '6800', name: 'Professional Fees', type: 'EXPENSE', subtype: 'ADMIN' },
  { code: '6900', name: 'Depreciation', type: 'EXPENSE', subtype: 'DEPRECIATION' },
  { code: '6950', name: 'Licences and Fees', type: 'EXPENSE', subtype: 'ADMIN' },
  { code: '6990', name: 'Miscellaneous Expenses', type: 'EXPENSE', subtype: 'OTHER' },
];

const EXTRAS: Record<BusinessType, AccountTemplate[]> = {
  GENERAL: [],
  RETAIL: [
    { code: '6510', name: 'Packaging and Bags', type: 'EXPENSE', subtype: 'COGS_RELATED' },
    { code: '6620', name: 'Card Payment Fees', type: 'EXPENSE', subtype: 'FINANCE' },
    { code: '6420', name: 'Shrinkage and Spoilage', type: 'EXPENSE', subtype: 'INVENTORY_LOSS' },
  ],
  RESTAURANT: [
    { code: '5010', name: 'Food and Beverage Cost', type: 'EXPENSE', subtype: 'COGS' },
    { code: '6230', name: 'Cooking Gas', type: 'EXPENSE', subtype: 'UTILITIES' },
    { code: '6450', name: 'Kitchen Supplies', type: 'EXPENSE', subtype: 'OPERATIONS' },
    { code: '6620', name: 'Card Payment Fees', type: 'EXPENSE', subtype: 'FINANCE' },
    { code: '6630', name: 'Delivery Platform Commission', type: 'EXPENSE', subtype: 'FINANCE' },
  ],
  SERVICES: [
    { code: '1210', name: 'Unbilled Work in Progress', type: 'ASSET', subtype: 'WIP' },
    { code: '2400', name: 'Customer Advances', type: 'LIABILITY', subtype: 'DEFERRED_REVENUE' },
    { code: '6720', name: 'Software Subscriptions', type: 'EXPENSE', subtype: 'ADMIN' },
    { code: '6810', name: 'Subcontractor Fees', type: 'EXPENSE', subtype: 'COGS_RELATED' },
  ],
  DISTRIBUTION: [
    { code: '1310', name: 'Goods in Transit', type: 'ASSET', subtype: 'INVENTORY' },
    { code: '6310', name: 'Delivery and Freight', type: 'EXPENSE', subtype: 'TRANSPORT' },
    { code: '6320', name: 'Vehicle Maintenance', type: 'EXPENSE', subtype: 'TRANSPORT' },
    { code: '6560', name: 'Warehouse Costs', type: 'EXPENSE', subtype: 'OCCUPANCY' },
  ],
};

export function chartTemplateFor(type: BusinessType): AccountTemplate[] {
  return [...BASE, ...EXTRAS[type]].sort((a, b) => a.code.localeCompare(b.code));
}

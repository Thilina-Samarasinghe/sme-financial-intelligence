export type InvoiceStatus = 'DRAFT' | 'ISSUED' | 'PARTIALLY_PAID' | 'PAID' | 'VOID';

export interface Invoice {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  customer: { id: string; name: string };
  issueDate: string;
  dueDate: string;
  currency: string;
  subtotal: string;
  taxTotal: string;
  total: string;
  amountPaid: string;
  balanceDue: string;
  isOverdue: boolean;
  daysOverdue: number;
  notes: string | null;
  lines: Array<{
    lineNo: number;
    description: string;
    quantity: string;
    unitPrice: string;
    accountCode: string;
    accountName: string;
    taxCode: string | null;
    subtotal?: string;
    taxAmount?: string;
    total?: string;
  }>;
}

export interface Customer {
  id: string;
  name: string;
  paymentTermsDays: number;
  isActive?: boolean;
}

export interface TaxCode {
  id: string;
  code: string;
  name: string;
  rate: string;
  isActive: boolean;
}

/** Status text and tone; always a word, never colour alone. */
export function statusLabel(inv: Pick<Invoice, 'status' | 'isOverdue' | 'daysOverdue'>) {
  if (inv.isOverdue) return { text: `Overdue ${inv.daysOverdue} d`, tone: 'text-bad' };
  switch (inv.status) {
    case 'DRAFT':
      return { text: 'Draft', tone: 'text-ink-2' };
    case 'ISSUED':
      return { text: 'Issued', tone: 'text-ink' };
    case 'PARTIALLY_PAID':
      return { text: 'Part paid', tone: 'text-ink' };
    case 'PAID':
      return { text: 'Paid', tone: 'text-good' };
    case 'VOID':
      return { text: 'Void', tone: 'text-ink-2' };
  }
}

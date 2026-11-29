import { Money } from '@finsight/shared';
import type { Business } from '@prisma/client';
import PDFDocument from 'pdfkit';
import type { InvoiceView } from './invoice-view';

const fmt = (amount: string, currency: string) => Money.of(amount, currency).format();

/**
 * Renders an A4 invoice. Titled "TAX INVOICE" when the business is VAT
 * registered and the invoice carries tax (Sri Lankan VAT invoices must show
 * the supplier's VAT number). Built-in PDF fonts cover Latin text only.
 */
export function renderInvoicePdf(invoice: InvoiceView, business: Business): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      info: { Title: invoice.number ?? 'Draft invoice' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const c = invoice.currency;
    const isTaxInvoice = Boolean(business.vatNo) && Money.of(invoice.taxTotal, c).isPositive();
    const left = 50;
    const right = 545;

    // Header
    doc.fontSize(18).font('Helvetica-Bold').text(business.name, left, 50);
    doc.fontSize(9).font('Helvetica').fillColor('#555');
    if (business.registrationNo) doc.text(`Reg. No: ${business.registrationNo}`);
    if (business.vatNo) doc.text(`VAT No: ${business.vatNo}`);

    doc
      .fillColor('#000')
      .fontSize(16)
      .font('Helvetica-Bold')
      .text(isTaxInvoice ? 'TAX INVOICE' : 'INVOICE', 350, 50, {
        width: right - 350,
        align: 'right',
      });
    doc.fontSize(9).font('Helvetica');
    const meta: Array<[string, string]> = [
      ['Invoice no', invoice.number ?? 'DRAFT'],
      ['Issue date', invoice.issueDate],
      ['Due date', invoice.dueDate],
    ];
    let y = 75;
    for (const [k, v] of meta) {
      doc.text(`${k}: ${v}`, 350, y, { width: right - 350, align: 'right' });
      y += 13;
    }
    if (invoice.status === 'DRAFT' || invoice.status === 'VOID') {
      doc
        .fontSize(11)
        .fillColor('#c0392b')
        .font('Helvetica-Bold')
        .text(invoice.status, 350, y + 2, { width: right - 350, align: 'right' });
      doc.fillColor('#000').font('Helvetica').fontSize(9);
    }

    // Bill to
    y = 140;
    doc.font('Helvetica-Bold').text('Bill to', left, y);
    doc.font('Helvetica').text(invoice.customer.name, left, y + 13);
    let cy = y + 26;
    for (const line of [invoice.customer.address, invoice.customer.email, invoice.customer.phone]) {
      if (line) {
        doc.text(line, left, cy, { width: 250 });
        cy = doc.y;
      }
    }
    if (invoice.customer.taxNo) doc.text(`VAT/TIN: ${invoice.customer.taxNo}`, left, cy);

    // Lines table
    y = Math.max(doc.y, 210) + 15;
    const cols = { no: left, desc: left + 25, qty: 300, price: 345, tax: 425, amount: 470 };
    const header = (yy: number) => {
      doc
        .rect(left, yy - 4, right - left, 18)
        .fill('#f0f3f5')
        .fillColor('#000');
      doc.font('Helvetica-Bold').fontSize(9);
      doc
        .text('#', cols.no, yy)
        .text('Description', cols.desc, yy)
        .text('Qty', cols.qty, yy, { width: 40, align: 'right' });
      doc
        .text('Unit price', cols.price, yy, { width: 75, align: 'right' })
        .text('Tax', cols.tax, yy, { width: 40, align: 'right' });
      doc.text('Amount', cols.amount, yy, { width: right - cols.amount, align: 'right' });
      doc.font('Helvetica');
    };
    header(y);
    y += 22;
    for (const l of invoice.lines) {
      const h = Math.max(
        doc.heightOfString(l.description, { width: cols.qty - cols.desc - 10 }),
        12,
      );
      if (y + h > 740) {
        doc.addPage();
        y = 60;
        header(y);
        y += 22;
      }
      doc.text(String(l.lineNo), cols.no, y);
      doc.text(l.description, cols.desc, y, { width: cols.qty - cols.desc - 10 });
      doc.text(l.quantity, cols.qty, y, { width: 40, align: 'right' });
      doc.text(fmt(l.unitPrice, c).replace(`${c} `, ''), cols.price, y, {
        width: 75,
        align: 'right',
      });
      doc.text(l.taxCode ?? '-', cols.tax, y, { width: 40, align: 'right' });
      doc.text(fmt(l.subtotal, c).replace(`${c} `, ''), cols.amount, y, {
        width: right - cols.amount,
        align: 'right',
      });
      y += h + 6;
    }

    // Totals
    y += 6;
    doc.moveTo(330, y).lineTo(right, y).strokeColor('#ccc').stroke();
    y += 8;
    const totals: Array<[string, string, boolean?]> = [
      ['Subtotal', invoice.subtotal],
      ['Tax', invoice.taxTotal],
      ['Total', invoice.total, true],
      ['Paid', invoice.amountPaid],
      ['Balance due', invoice.balanceDue, true],
    ];
    for (const [label, value, bold] of totals) {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
      doc.text(label, 330, y, { width: 100 });
      doc.text(fmt(value, c), 430, y, { width: right - 430, align: 'right' });
      y += 15;
    }

    if (invoice.notes) {
      doc.font('Helvetica-Bold').text('Notes', left, y + 10);
      doc.font('Helvetica').text(invoice.notes, left, doc.y + 2, { width: right - left });
    }

    // Inside the bottom margin: text below it would make pdfkit start a new page.
    const footerY = doc.page.height - doc.page.margins.bottom - 12;
    doc
      .fontSize(8)
      .fillColor('#888')
      .text('Generated by FinSight SME', left, footerY, {
        width: right - left,
        align: 'center',
        lineBreak: false,
      });
    doc.end();
  });
}

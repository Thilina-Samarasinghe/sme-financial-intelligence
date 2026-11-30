import { Inject, Injectable, Logger } from '@nestjs/common';
import { addDays, Money } from '@finsight/shared';
import { todayIn } from '../common/format';
import { ENV, type Env } from '../config/env';
import { BusinessesService } from '../businesses/businesses.service';
import { ContactsService } from '../contacts/contacts.service';
import { PostingService, type PostingInput } from '../ledger/posting.service';
import { PaymentsService } from '../payments/payments.service';
import { BillsService } from '../purchases/bills.service';
import { PrismaService } from '../prisma/prisma.service';
import { RecurringService } from '../recurring/recurring.service';
import { InvoicesService } from '../sales/invoices.service';

export const DEMO_DAYS = 182;
export const DEMO_BUSINESS_NAME = 'Lanka Brew Cafe (your demo)';

/** mulberry32: a tiny deterministic RNG, so every visitor and every test sees the same story. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (x: number) => x.toFixed(2);
/** Round to cents first, so every split below adds up exactly (the ledger checks to the cent). */
const cents = (x: number) => Math.round(x * 100) / 100;
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday

/**
 * Seeds a private demo business with six months of a Colombo cafe's trading,
 * posted through the real services (so every rule and trigger applies):
 *
 * - daily cash and card sales (weekends busier) with card fees, weekly cash deposits;
 * - stock purchases every three days, rent, electricity, internet, payroll with EPF/ETF;
 * - a bank loan with monthly repayments;
 * - B2B catering invoices to three customers who pay on time, late and very late;
 * - monthly credit bills from the main supplier, the latest still open;
 * - a recurring rent template, so the forecast has scheduled outflows;
 * - planted surprises for the alert inbox: an electricity spike, rent paid twice,
 *   an emergency repair and a power-cut day with almost no sales.
 */
@Injectable()
export class DemoService {
  private readonly logger = new Logger(DemoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly businesses: BusinessesService,
    private readonly contacts: ContactsService,
    private readonly posting: PostingService,
    private readonly invoices: InvoicesService,
    private readonly bills: BillsService,
    private readonly payments: PaymentsService,
    private readonly recurring: RecurringService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async seed(
    userId: string,
    ip?: string,
  ): Promise<{ businessId: string; entries: number; ms: number }> {
    const started = Date.now();
    const business = await this.businesses.create(
      userId,
      {
        name: DEMO_BUSINESS_NAME,
        type: 'RESTAURANT',
        baseCurrency: 'LKR',
        fiscalYearStartMonth: 4,
        timezone: 'Asia/Colombo',
      },
      ip,
    );
    const businessId = business.id as string;
    await this.prisma.business.update({ where: { id: businessId }, data: { isDemo: true } });
    // Demo visitors have no real inbox.
    await this.prisma.businessMember.update({
      where: { businessId_userId: { businessId, userId } },
      data: { reportEmails: false },
    });

    const tz = 'Asia/Colombo';
    const today = todayIn(tz);
    const start = addDays(today, -DEMO_DAYS);
    const yesterday = addDays(today, -1);
    const accounts = await this.prisma.account.findMany({
      where: { businessId },
      select: { id: true, code: true },
    });
    const a = Object.fromEntries(accounts.map((x) => [x.code, x.id])) as Record<string, string>;
    const actor = { userId, businessId, ip };
    const ctx = { ...actor, currency: 'LKR', timezone: tz };
    const rand = rng(20261201);
    const noise = (spread: number) => 1 + (rand() * 2 - 1) * spread;

    // ---- Journal entries (one transaction: hundreds of postings, all-or-nothing) -------------
    const entries: PostingInput[] = [];
    const je = (date: string, memo: string, lines: Array<[string, number, 'Dr' | 'Cr']>) =>
      entries.push({
        date,
        memo,
        currency: 'LKR',
        lines: lines.map(([code, amount, side]) => ({
          accountId: a[code]!,
          ...(side === 'Dr' ? { debit: r2(amount) } : { credit: r2(amount) }),
        })),
      });

    je(start, 'Opening balances', [
      ['1100', 1_500_000, 'Dr'],
      ['1700', 2_500_000, 'Dr'],
      ['3000', 4_000_000, 'Cr'],
    ]);
    je(addDays(start, 2), 'Bank loan from Commercial Bank', [
      ['1100', 2_000_000, 'Dr'],
      ['2500', 2_000_000, 'Cr'],
    ]);

    const powerCut = addDays(today, -38);
    let cashOnHand = 0;
    let salesSincePurchase = 0;
    let month = -1;
    for (let d = addDays(start, 1); d <= yesterday; d = addDays(d, 1)) {
      const dow = weekday(d);
      const day = Number(d.slice(8, 10));
      const growth = 1 + 0.004 * Math.floor((Date.parse(d) - Date.parse(start)) / (30 * 864e5));
      let sales = 48_000 * (dow === 0 || dow === 6 ? 1.4 : 1) * growth * noise(0.12);
      if (d === powerCut) sales *= 0.1;
      sales = cents(sales);
      const card = cents(sales * 0.6);
      const fee = cents(card * 0.02);
      je(d, `Daily sales ${d}`, [
        ['1000', cents(sales - card), 'Dr'],
        ['1100', cents(card - fee), 'Dr'],
        ['6620', fee, 'Dr'],
        ['4000', sales, 'Cr'],
      ]);
      cashOnHand = cents(cashOnHand + sales - card);
      salesSincePurchase += sales;

      if (dow === 1 && cashOnHand > 20_000) {
        je(d, 'Cash deposited to bank', [
          ['1100', cents(cashOnHand - 20_000), 'Dr'],
          ['1000', cents(cashOnHand - 20_000), 'Cr'],
        ]);
        cashOnHand = 20_000;
      }
      if (Math.floor((Date.parse(d) - Date.parse(start)) / 864e5) % 3 === 0) {
        const supplier = ['Keells wholesale', 'Cargills supplier', 'Pettah wholesale'][
          Math.floor(rand() * 3)
        ];
        je(d, `Stock purchase - ${supplier}`, [
          ['5010', cents(salesSincePurchase * 0.22), 'Dr'],
          ['1100', cents(salesSincePurchase * 0.22), 'Cr'],
        ]);
        salesSincePurchase = 0;
      }

      if (day === 1) month++;
      const label = new Date(`${d}T00:00:00Z`).toLocaleString('en-GB', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      });
      if (day === 1) {
        je(d, `Shop rent ${label}`, [
          ['6100', 165_000, 'Dr'],
          ['1100', 165_000, 'Cr'],
        ]);
        if (month === 3)
          je(d, `Shop rent ${label}`, [
            ['6100', 165_000, 'Dr'],
            ['1100', 165_000, 'Cr'],
          ]); // paid twice
      }
      if (day === 5) {
        je(d, `Loan repayment ${label}`, [
          ['2500', 70_000, 'Dr'],
          ['6610', 22_000, 'Dr'],
          ['1100', 92_000, 'Cr'],
        ]);
      }
      if (day === 10) {
        const bill = cents(46_000 * noise(0.08) * (month === 4 ? 3.8 : 1)); // a faulty meter in month 5
        je(d, `CEB electricity bill ${label}`, [
          ['6200', bill, 'Dr'],
          ['1100', bill, 'Cr'],
        ]);
      }
      if (day === 15) {
        je(d, `Dialog fibre broadband ${label}`, [
          ['6220', 12_490, 'Dr'],
          ['1100', 12_490, 'Cr'],
        ]);
        if (month >= 1)
          je(d, 'EPF and ETF remittance', [
            ['2200', 87_400, 'Dr'],
            ['1100', 87_400, 'Cr'],
          ]);
      }
      if (day === 21 && month === 2) {
        je(d, 'Emergency equipment repair', [
          ['6400', 186_500, 'Dr'],
          ['1100', 186_500, 'Cr'],
        ]);
      }
      if (day === 25) {
        // Gross 380,000; employee EPF 8% withheld; employer EPF 12% + ETF 3%.
        je(d, `Payroll ${label}`, [
          ['6000', 380_000, 'Dr'],
          ['6010', 45_600, 'Dr'],
          ['6020', 11_400, 'Dr'],
          ['1100', 349_600, 'Cr'],
          ['2200', 87_400, 'Cr'],
        ]);
      }
    }

    await this.prisma.$transaction(
      async (tx) => {
        for (const e of entries) await this.posting.post(actor, e, tx);
      },
      { timeout: 120_000, maxWait: 30_000 },
    );

    // ---- Customers and invoices (catering contracts) ----------------------------------------
    const customers = [
      {
        name: 'Ceylon Tech Park - Office Catering',
        terms: 30,
        delay: 0,
        every: 14,
        lo: 55_000,
        hi: 90_000,
      },
      { name: 'Lotus Hotels Group', terms: 30, delay: 24, every: 21, lo: 90_000, hi: 150_000 },
      { name: 'Sunrise Language School', terms: 14, delay: 45, every: 28, lo: 15_000, hi: 30_000 },
    ];
    let docs = 0;
    for (const c of customers) {
      const cust = await this.contacts.create(actor, 'customer', {
        name: c.name,
        paymentTermsDays: c.terms,
      });
      for (
        let d = addDays(start, 6 + Math.floor(rand() * 7));
        d <= addDays(today, -2);
        d = addDays(d, c.every)
      ) {
        const price = c.lo + rand() * (c.hi - c.lo);
        const inv = await this.invoices.createDraft(ctx, {
          customerId: cust.id,
          issueDate: d,
          lines: [
            {
              description: `Catering ${d.slice(0, 7)}`,
              quantity: '1',
              unitPrice: r2(price),
              accountId: a['4000']!,
            },
          ],
        });
        await this.invoices.issue(ctx, inv.id);
        docs++;
        const paidOn = addDays(addDays(d, c.terms), c.delay + Math.floor(rand() * 7) - 3);
        if (paidOn <= yesterday) {
          const amount = Money.of(r2(price)).toJSON().amount;
          await this.payments.create(ctx, {
            direction: 'RECEIVED',
            date: paidOn < d ? d : paidOn,
            amount,
            accountId: a['1100']!,
            method: 'BANK_TRANSFER',
            customerId: cust.id,
            allocations: [{ invoiceId: inv.id, amount }],
          });
        }
      }
    }

    // ---- Supplier credit bills (monthly, 30 days) -------------------------------------------
    const supplier = await this.contacts.create(actor, 'supplier', {
      name: 'Lanka Fresh Produce Suppliers',
      paymentTermsDays: 30,
    });
    for (let m = 1; m <= 6; m++) {
      const billDate = addDays(start, m * 30);
      if (billDate > addDays(today, -2)) break;
      const total = r2(140_000 + rand() * 40_000);
      const bill = await this.bills.createDraft(ctx, {
        supplierId: supplier.id,
        reference: `LFP-${billDate.replace(/-/g, '')}`,
        billDate,
        lines: [
          {
            description: 'Fresh produce (monthly account)',
            quantity: '1',
            unitPrice: total,
            accountId: a['5010']!,
          },
        ],
      });
      await this.bills.approve(ctx, bill.id);
      docs++;
      const due = addDays(billDate, 30);
      if (due <= yesterday) {
        await this.payments.create(ctx, {
          direction: 'MADE',
          date: due,
          amount: total,
          accountId: a['1100']!,
          method: 'BANK_TRANSFER',
          supplierId: supplier.id,
          allocations: [{ billId: bill.id, amount: total }],
        });
      }
    }

    // ---- What happens next: rent as a recurring template ------------------------------------
    const nextFirst = `${addDays(`${today.slice(0, 7)}-01`, 32).slice(0, 7)}-01`;
    await this.recurring.create(ctx, {
      name: 'Shop rent',
      frequency: 'MONTHLY',
      interval: 1,
      dayOfMonth: 1,
      startDate: nextFirst,
      kind: 'EXPENSE',
      payload: {
        description: 'Shop rent',
        total: '165000.00',
        accountId: a['6100']!,
        paidFromAccountId: a['1100']!,
        method: 'BANK_TRANSFER',
      },
    });

    const ms = Date.now() - started;
    this.logger.log(
      `Demo business ${businessId} seeded: ${entries.length} entries, ${docs} documents in ${ms} ms`,
    );
    return { businessId, entries: entries.length + docs, ms };
  }
}

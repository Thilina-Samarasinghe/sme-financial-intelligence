import { Injectable, Logger } from '@nestjs/common';
import {
  addDays,
  type BankMapping,
  bankMappingSchema,
  type BulkDecisionInput,
  Money,
  type RowDecision,
  splitInclusive,
  type UpdateRowInput,
} from '@finsight/shared';
import { type BankImportRow, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { AppError } from '../common/app-error';
import { amount as fmt, fromDbDate, toDbDate } from '../common/format';
import type { ActorContext } from '../common/request-context';
import { assertSettlementAccount } from '../documents/document-lines';
import { PostingService } from '../ledger/posting.service';
import { PaymentsService } from '../payments/payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { ExpensesService } from '../purchases/expenses.service';
import { AUTO_APPLY, ClassifierService, type Suggestion } from './classifier.service';
import { parseCsv } from './csv';
import {
  applyMapping,
  detectMapping,
  fingerprint,
  merchantKey,
  normalizeDescription,
  type ParsedRow,
} from './statement';

type Tx = Prisma.TransactionClient;

export interface Ctx extends ActorContext {
  currency: string;
  timezone: string;
}

const MAX_BYTES = 2 * 1024 * 1024;
/** A bank line within this many days of an already-recorded ledger line with the same amount is flagged. */
const LEDGER_MATCH_DAYS = 3;
const SETTLEMENT = new Set(['CASH', 'BANK']);

interface RowPlan {
  parsed: ParsedRow;
  fingerprint: string;
  status: 'PENDING' | 'READY' | 'DUPLICATE';
  suggestion: Suggestion | null;
  duplicateReason: string | null;
  duplicateOfRowId: string | null;
  duplicateOfEntryId: string | null;
}

/**
 * Bank statement import: upload -> (auto) mapping -> staged rows with duplicate
 * flags and suggestions -> one review pass -> commit. Each committed row posts
 * through the normal services (journal entry, expense or payment) in its own
 * transaction together with its status change, so a failed row never leaves a
 * half-posted state and the commit can simply be retried.
 */
@Injectable()
export class BankImportsService {
  private readonly logger = new Logger(BankImportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly classifier: ClassifierService,
    private readonly posting: PostingService,
    private readonly expenses: ExpensesService,
    private readonly payments: PaymentsService,
    private readonly audit: AuditService,
  ) {}

  async upload(
    ctx: Ctx,
    bankAccountId: string,
    file: { originalname: string; buffer: Buffer; size: number },
  ) {
    if (!file?.buffer?.length)
      throw AppError.unprocessable('EMPTY_FILE', 'The uploaded file is empty');
    if (file.size > MAX_BYTES)
      throw AppError.unprocessable('FILE_TOO_LARGE', 'Statements are limited to 2 MB');
    await assertSettlementAccount(this.prisma, ctx.businessId, bankAccountId, 'bankAccountId');

    const text = file.buffer.toString('utf8');
    if (text.includes('\u0000'))
      throw AppError.unprocessable('NOT_CSV', 'This does not look like a CSV text file');
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    const existing = await this.prisma.bankImport.findUnique({
      where: {
        businessId_bankAccountId_fileHash: { businessId: ctx.businessId, bankAccountId, fileHash },
      },
      select: { id: true },
    });
    if (existing) {
      throw AppError.conflict(
        'DUPLICATE_IMPORT',
        'This exact file was already imported into this account',
        { importId: existing.id },
      );
    }

    const table = parseCsv(text);
    if (table.length < 2) throw AppError.unprocessable('EMPTY_FILE', 'The file has no data rows');
    const detected = detectMapping(table);

    const result = await this.prisma.$transaction(
      async (tx) => {
        const imp = await tx.bankImport.create({
          data: {
            businessId: ctx.businessId,
            bankAccountId,
            fileName: file.originalname.slice(0, 200),
            fileHash,
            csvText: text,
            headers: detected.headers,
            mapping: detected.mapping ?? Prisma.DbNull,
            status: detected.mapping ? 'STAGED' : 'NEEDS_MAPPING',
            createdById: ctx.userId,
          },
        });
        const report = detected.mapping
          ? await this.stage(tx, ctx, imp.id, bankAccountId, table, detected.mapping)
          : null;
        await this.audit.record(tx, {
          businessId: ctx.businessId,
          actorId: ctx.userId,
          action: 'bank_import.uploaded',
          entityType: 'bank_import',
          entityId: imp.id,
          after: {
            fileName: imp.fileName,
            rows: report?.rows ?? 0,
            mappingDetected: Boolean(detected.mapping),
          },
          ip: ctx.ip,
        });
        return { id: imp.id, report };
      },
      { timeout: 60_000 },
    );

    return {
      ...(await this.get(ctx.businessId, result.id)),
      report: result.report ?? { rows: 0, errors: [], ignored: 0, problems: detected.problems },
    };
  }

  /** Re-parses the original file with a new mapping. Only before anything was posted. */
  async remap(ctx: Ctx, importId: string, input: unknown) {
    const parsedMapping = bankMappingSchema.safeParse(input);
    if (!parsedMapping.success) {
      throw AppError.unprocessable(
        'INVALID_MAPPING',
        'Invalid column mapping',
        parsedMapping.error.issues,
      );
    }
    const imp = await this.load(ctx.businessId, importId);
    if (imp.status === 'COMPLETED')
      throw AppError.conflict('IMPORT_COMPLETED', 'This import is already completed');
    const posted = await this.prisma.bankImportRow.count({ where: { importId, status: 'POSTED' } });
    if (posted)
      throw AppError.conflict(
        'IMPORT_HAS_POSTED_ROWS',
        'Rows have already been posted; the mapping can no longer change',
      );

    const table = parseCsv(imp.csvText);
    const report = await this.prisma.$transaction(
      async (tx) => {
        await tx.bankImportRow.deleteMany({ where: { importId } });
        return this.stage(tx, ctx, importId, imp.bankAccountId, table, parsedMapping.data);
      },
      { timeout: 60_000 },
    );
    return { ...(await this.get(ctx.businessId, importId)), report };
  }

  private async stage(
    tx: Tx,
    ctx: Ctx,
    importId: string,
    bankAccountId: string,
    table: string[][],
    mapping: BankMapping,
  ) {
    const parsed = applyMapping(table, mapping);
    if (!parsed.rows.length) {
      throw AppError.unprocessable('NO_ROWS', 'No transactions could be read with this mapping', {
        errors: parsed.errors.slice(0, 20),
      });
    }
    const plans = await this.plan(tx, ctx, importId, bankAccountId, parsed.rows);
    await tx.bankImportRow.createMany({
      data: plans.map((p) => {
        const d =
          p.status === 'DUPLICATE'
            ? null
            : p.suggestion && p.suggestion.confidence >= AUTO_APPLY
              ? p.suggestion
              : null;
        return {
          businessId: ctx.businessId,
          importId,
          rowNo: p.parsed.rowNo,
          date: toDbDate(p.parsed.date),
          description: p.parsed.description.slice(0, 500),
          reference: p.parsed.reference?.slice(0, 100) ?? null,
          amount: p.parsed.amount,
          balance: p.parsed.balance,
          fingerprint: p.fingerprint,
          status: p.status,
          suggestion: (p.suggestion as unknown as Prisma.InputJsonValue) ?? Prisma.DbNull,
          ...decisionColumns(d),
          duplicateReason: p.duplicateReason,
          duplicateOfRowId: p.duplicateOfRowId,
          duplicateOfEntryId: p.duplicateOfEntryId,
        };
      }),
    });
    await tx.bankImport.update({
      where: { id: importId },
      data: { mapping, status: 'STAGED', rowCount: plans.length },
    });
    return {
      rows: plans.length,
      errors: parsed.errors.slice(0, 50),
      ignored: parsed.ignored,
      problems: [] as string[],
    };
  }

  /** Duplicate detection + classification for freshly parsed rows. */
  private async plan(
    tx: Tx,
    ctx: Ctx,
    importId: string,
    bankAccountId: string,
    rows: ParsedRow[],
  ): Promise<RowPlan[]> {
    const business = await tx.business.findUniqueOrThrow({
      where: { id: ctx.businessId },
      select: { id: true, vatNo: true },
    });
    const suggestions = await this.classifier.suggest(tx, business, rows);
    const fps = rows.map((r) => fingerprint(r.date, r.amount, r.description));

    // a) Already in an earlier import of the same account.
    const earlier = await tx.bankImportRow.findMany({
      where: {
        businessId: ctx.businessId,
        fingerprint: { in: [...new Set(fps)] },
        importId: { not: importId },
        status: { not: 'SKIPPED' },
        import: { bankAccountId },
      },
      select: { id: true, fingerprint: true, rowNo: true, import: { select: { fileName: true } } },
    });
    const earlierByFp = new Map<string, typeof earlier>();
    for (const e of earlier)
      earlierByFp.set(e.fingerprint, [...(earlierByFp.get(e.fingerprint) ?? []), e]);

    // c) Already recorded in the ledger (e.g. a payment entered by hand), +-3 days, same amount.
    const dates = rows.map((r) => r.date).sort();
    const ledger = await tx.$queryRaw<
      Array<{ entry_id: string; date: string; debit: string; credit: string; memo: string | null }>
    >`
      SELECT e.id AS entry_id, e.date::text AS date, l.debit::text AS debit, l.credit::text AS credit, e.memo
      FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE l.business_id = ${ctx.businessId}::uuid AND l.account_id = ${bankAccountId}::uuid
        AND e.status = 'POSTED' AND e.source_type <> 'BANK_IMPORT'
        AND e.date BETWEEN ${addDays(dates[0]!, -LEDGER_MATCH_DAYS)}::date AND ${addDays(dates[dates.length - 1]!, LEDGER_MATCH_DAYS)}::date`;
    // Entries already explained by earlier imports' duplicate flags are not reused.
    const claimed = new Set(
      (
        await tx.bankImportRow.findMany({
          where: {
            businessId: ctx.businessId,
            duplicateOfEntryId: { in: ledger.map((l) => l.entry_id) },
            importId: { not: importId },
          },
          select: { duplicateOfEntryId: true },
        })
      ).map((r) => r.duplicateOfEntryId),
    );
    const usedEntries = new Set<string>([...claimed].filter((x): x is string => Boolean(x)));
    const seenInFile = new Map<string, number>();
    const usedEarlier = new Set<string>();

    return rows.map((r, i): RowPlan => {
      const fp = fps[i]!;
      const plan: RowPlan = {
        parsed: r,
        fingerprint: fp,
        status: 'PENDING',
        suggestion: suggestions[i] ?? null,
        duplicateReason: null,
        duplicateOfRowId: null,
        duplicateOfEntryId: null,
      };

      const prior = (earlierByFp.get(fp) ?? []).find((e) => !usedEarlier.has(e.id));
      if (prior) {
        usedEarlier.add(prior.id);
        return {
          ...plan,
          status: 'DUPLICATE',
          duplicateReason: `Already imported from ${prior.import.fileName} (line ${prior.rowNo})`,
          duplicateOfRowId: prior.id,
        };
      }

      const amount = Money.of(r.amount);
      const match = ledger
        .filter((l) => !usedEntries.has(l.entry_id))
        .filter((l) =>
          amount.isPositive()
            ? Money.of(l.debit).equals(amount)
            : Money.of(l.credit).equals(amount.negate()),
        )
        .map((l) => ({ l, gap: Math.abs(Date.parse(l.date) - Date.parse(r.date)) / 86_400_000 }))
        .filter((x) => x.gap <= LEDGER_MATCH_DAYS)
        .sort((a, b) => a.gap - b.gap)[0];
      if (match) {
        usedEntries.add(match.l.entry_id);
        return {
          ...plan,
          status: 'DUPLICATE',
          duplicateReason: `Already recorded on ${match.l.date}${match.l.memo ? `: ${match.l.memo}` : ''}`,
          duplicateOfEntryId: match.l.entry_id,
        };
      }

      const repeats = seenInFile.get(fp) ?? 0;
      seenInFile.set(fp, repeats + 1);
      if (repeats > 0) {
        // Legitimate repeats exist (two identical purchases), so ask rather than exclude.
        return {
          ...plan,
          status: 'PENDING',
          duplicateReason: 'Same date, amount and description appear more than once in this file',
        };
      }
      const auto = plan.suggestion && plan.suggestion.confidence >= AUTO_APPLY;
      return { ...plan, status: auto ? 'READY' : 'PENDING' };
    });
  }

  // ---------------------------------------------------------------------------
  // Review
  // ---------------------------------------------------------------------------

  async decide(ctx: Ctx, importId: string, rowId: string, input: UpdateRowInput) {
    const imp = await this.load(ctx.businessId, importId);
    if (imp.status === 'COMPLETED')
      throw AppError.conflict('IMPORT_COMPLETED', 'This import is already completed');
    const row = await this.prisma.bankImportRow.findFirst({
      where: { id: rowId, importId, businessId: ctx.businessId },
    });
    if (!row) throw AppError.notFound('ROW_NOT_FOUND', 'Row not found');
    if (row.status === 'POSTED')
      throw AppError.conflict('ROW_POSTED', 'This row has already been posted');

    const alsoApplied = await this.prisma.$transaction(async (tx) => {
      const data = await this.decisionData(tx, ctx, imp.bankAccountId, row, input.decision);
      await tx.bankImportRow.update({ where: { id: row.id }, data });
      if (!(input.remember && input.decision.type === 'ACCOUNT')) return 0;
      await this.rememberRule(tx, ctx, row, input.decision.accountId, input.decision.taxCodeId);
      // Apply the same decision to the other undecided rows of this file from the same merchant,
      // so a correction is made once per merchant, not once per row.
      const key = merchantKey(row.description);
      if (!key) return 0;
      const sameDirection = row.amount.isPositive();
      const others = (
        await tx.bankImportRow.findMany({
          where: { importId, status: 'PENDING', id: { not: row.id } },
        })
      ).filter(
        (r) =>
          r.amount.isPositive() === sameDirection &&
          merchantKey(r.description) === key &&
          !r.duplicateReason,
      );
      for (const o of others) {
        await tx.bankImportRow.update({
          where: { id: o.id },
          data: await this.decisionData(tx, ctx, imp.bankAccountId, o, input.decision),
        });
      }
      return others.length;
    });
    return { ...(await this.rowView(ctx.businessId, rowId)), alsoApplied };
  }

  async bulk(ctx: Ctx, importId: string, input: BulkDecisionInput) {
    const imp = await this.load(ctx.businessId, importId);
    if (imp.status === 'COMPLETED')
      throw AppError.conflict('IMPORT_COMPLETED', 'This import is already completed');
    const rows = await this.prisma.bankImportRow.findMany({
      where: { id: { in: input.rowIds }, importId, businessId: ctx.businessId },
    });
    const errors: Array<{ rowId: string; code: string; message: string }> = [];
    let updated = 0;
    for (const row of rows) {
      if (row.status === 'POSTED') {
        errors.push({ rowId: row.id, code: 'ROW_POSTED', message: 'Already posted' });
        continue;
      }
      try {
        const data = await this.decisionData(
          this.prisma,
          ctx,
          imp.bankAccountId,
          row,
          input.decision,
        );
        await this.prisma.bankImportRow.update({ where: { id: row.id }, data });
        updated++;
      } catch (e) {
        if (e instanceof AppError) errors.push({ rowId: row.id, code: e.code, message: e.message });
        else throw e;
      }
    }
    const missing = input.rowIds.filter((id) => !rows.some((r) => r.id === id));
    for (const id of missing)
      errors.push({ rowId: id, code: 'ROW_NOT_FOUND', message: 'Row not found' });
    return { updated, errors };
  }

  private async decisionData(
    db: Tx | PrismaService,
    ctx: Ctx,
    bankAccountId: string,
    row: BankImportRow,
    d: RowDecision,
  ) {
    const clearDup = { duplicateReason: null, duplicateOfRowId: null, duplicateOfEntryId: null };
    if (d.type === 'SKIP') return { status: 'SKIPPED' as const, ...decisionColumns(null) };
    if (d.type === 'CLEAR')
      return { status: 'PENDING' as const, ...decisionColumns(null), ...clearDup };

    const incoming = row.amount.isPositive();
    if (d.type === 'ACCOUNT') {
      const account = await db.account.findFirst({
        where: { id: d.accountId, businessId: ctx.businessId },
      });
      if (!account || !account.isActive)
        throw AppError.unprocessable('INVALID_ACCOUNT', 'Account not found or inactive');
      if (account.id === bankAccountId)
        throw AppError.unprocessable(
          'INVALID_ACCOUNT',
          'Choose the other side of the transaction, not the bank account itself',
        );
      if (account.subtype === 'AR' || account.subtype === 'AP') {
        throw AppError.unprocessable(
          'USE_DOCUMENT_MATCH',
          'Match the row to an invoice or bill instead of posting to AR/AP directly',
        );
      }
      if (d.taxCodeId) {
        const tax = await db.taxCode.findFirst({
          where: { id: d.taxCodeId, businessId: ctx.businessId, isActive: true },
        });
        if (!tax)
          throw AppError.unprocessable('INVALID_TAX_CODE', 'Tax code not found or inactive');
      }
    } else if (d.type === 'INVOICE') {
      if (!incoming)
        throw AppError.unprocessable('DIRECTION_MISMATCH', 'Only money in can settle an invoice');
      const inv = await db.invoice.findFirst({
        where: { id: d.invoiceId, businessId: ctx.businessId },
      });
      if (!inv || !['ISSUED', 'PARTIALLY_PAID'].includes(inv.status))
        throw AppError.unprocessable('INVOICE_NOT_OPEN', 'Invoice not found or not open');
      const balance = Money.of(inv.total.toString()).minus(Money.of(inv.amountPaid.toString()));
      if (Money.of(row.amount.toString()).compare(balance) > 0) {
        throw AppError.unprocessable(
          'AMOUNT_EXCEEDS_BALANCE',
          `The row amount exceeds the invoice balance (${balance.toJSON().amount})`,
        );
      }
    } else {
      if (incoming)
        throw AppError.unprocessable('DIRECTION_MISMATCH', 'Only money out can pay a bill');
      const bill = await db.bill.findFirst({ where: { id: d.billId, businessId: ctx.businessId } });
      if (!bill || !['APPROVED', 'PARTIALLY_PAID'].includes(bill.status))
        throw AppError.unprocessable('BILL_NOT_OPEN', 'Bill not found or not open');
      const balance = Money.of(bill.total.toString()).minus(Money.of(bill.amountPaid.toString()));
      if (Money.of(row.amount.toString()).negate().compare(balance) > 0) {
        throw AppError.unprocessable(
          'AMOUNT_EXCEEDS_BALANCE',
          `The row amount exceeds the bill balance (${balance.toJSON().amount})`,
        );
      }
    }
    return { status: 'READY' as const, ...decisionColumns(d), ...clearDup };
  }

  private async rememberRule(
    tx: Tx,
    ctx: Ctx,
    row: BankImportRow,
    accountId: string,
    taxCodeId?: string,
  ) {
    const pattern =
      merchantKey(row.description) ||
      normalizeDescription(row.description).split(' ').slice(0, 3).join(' ');
    if (pattern.length < 2) return;
    const direction = row.amount.isPositive() ? 'IN' : 'OUT';
    await tx.classificationRule.upsert({
      where: {
        businessId_pattern_matchType_direction: {
          businessId: ctx.businessId,
          pattern,
          matchType: 'CONTAINS',
          direction,
        },
      },
      create: {
        businessId: ctx.businessId,
        pattern,
        matchType: 'CONTAINS',
        direction,
        accountId,
        taxCodeId: taxCodeId ?? null,
        createdById: ctx.userId,
      },
      update: { accountId, taxCodeId: taxCodeId ?? null, isActive: true },
    });
    await this.audit.record(tx, {
      businessId: ctx.businessId,
      actorId: ctx.userId,
      action: 'classification_rule.learned',
      entityType: 'classification_rule',
      after: { pattern, direction, accountId },
      ip: ctx.ip,
    });
  }

  // ---------------------------------------------------------------------------
  // Commit
  // ---------------------------------------------------------------------------

  async commit(ctx: Ctx, importId: string) {
    const imp = await this.load(ctx.businessId, importId);
    if (imp.status !== 'STAGED')
      throw AppError.conflict('IMPORT_NOT_STAGED', `Import is ${imp.status.toLowerCase()}`);
    const bank = await this.prisma.account.findUniqueOrThrow({ where: { id: imp.bankAccountId } });
    const ready = await this.prisma.bankImportRow.findMany({
      where: { importId, status: 'READY' },
      orderBy: [{ date: 'asc' }, { rowNo: 'asc' }],
    });

    let posted = 0;
    const failed: Array<{ rowId: string; rowNo: number; code: string; message: string }> = [];
    for (const row of ready) {
      try {
        await this.prisma.$transaction((tx) => this.postRow(tx, ctx, bank, row));
        posted++;
      } catch (e) {
        const code = e instanceof AppError ? e.code : 'POSTING_FAILED';
        const message = e instanceof AppError ? e.message : 'Posting failed';
        if (!(e instanceof AppError)) this.logger.error(e instanceof Error ? e.stack : e);
        failed.push({ rowId: row.id, rowNo: row.rowNo, code, message });
      }
    }

    const open = await this.prisma.bankImportRow.count({
      where: { importId, status: { in: ['PENDING', 'READY'] } },
    });
    if (open === 0) {
      await this.prisma.bankImport.update({
        where: { id: importId },
        data: { status: 'COMPLETED', completedAt: new Date() },
      });
    }
    await this.audit.record(this.prisma, {
      businessId: ctx.businessId,
      actorId: ctx.userId,
      action: 'bank_import.committed',
      entityType: 'bank_import',
      entityId: importId,
      after: { posted, failed: failed.length, remaining: open },
      ip: ctx.ip,
    });
    return {
      posted,
      failed,
      remaining: open,
      completed: open === 0,
      import: await this.get(ctx.businessId, importId),
    };
  }

  private async postRow(
    tx: Tx,
    ctx: Ctx,
    bank: { id: string; subtype: string | null },
    original: BankImportRow,
  ) {
    await tx.$queryRaw`SELECT id FROM bank_import_rows WHERE id = ${original.id}::uuid FOR UPDATE`;
    const row = await tx.bankImportRow.findUniqueOrThrow({ where: { id: original.id } });
    if (row.status !== 'READY') return;

    const date = fromDbDate(row.date);
    const amount = Money.of(row.amount.toString(), ctx.currency);
    const incoming = amount.isPositive();
    const magnitude = (incoming ? amount : amount.negate()).toJSON().amount;
    const method = bank.subtype === 'CASH' ? ('CASH' as const) : ('BANK_TRANSFER' as const);
    const reference = row.reference?.slice(0, 100);
    let result: { entityType: string; id: string; journalEntryId: string };

    if (row.decisionType === 'INVOICE' || row.decisionType === 'BILL') {
      const doc =
        row.decisionType === 'INVOICE'
          ? await tx.invoice.findUniqueOrThrow({
              where: { id: row.invoiceId! },
              select: { customerId: true },
            })
          : await tx.bill.findUniqueOrThrow({
              where: { id: row.billId! },
              select: { supplierId: true },
            });
      const p = await this.payments.createIn(tx, ctx, {
        direction: incoming ? 'RECEIVED' : 'MADE',
        date,
        amount: magnitude,
        accountId: bank.id,
        method,
        ...(reference ? { reference } : {}),
        ...('customerId' in doc ? { customerId: doc.customerId } : { supplierId: doc.supplierId }),
        allocations: [
          incoming
            ? { invoiceId: row.invoiceId!, amount: magnitude }
            : { billId: row.billId!, amount: magnitude },
        ],
      });
      result = { entityType: 'payment', ...p };
    } else {
      const account = await tx.account.findUniqueOrThrow({ where: { id: row.accountId! } });
      const isCost =
        account.type === 'EXPENSE' ||
        (account.type === 'ASSET' &&
          !SETTLEMENT.has(account.subtype ?? '') &&
          account.subtype !== 'VAT_RECEIVABLE');
      if (!incoming && isCost) {
        const e = await this.expenses.createIn(tx, ctx, {
          date,
          description: row.description.slice(0, 500).padEnd(2, '.'),
          total: magnitude,
          accountId: account.id,
          paidFromAccountId: bank.id,
          method,
          ...(row.taxCodeId ? { taxCodeId: row.taxCodeId } : {}),
          ...(reference ? { reference } : {}),
        });
        result = { entityType: 'expense', ...e };
      } else {
        const lines = await this.journalLines(
          tx,
          ctx,
          bank.id,
          account.id,
          row.taxCodeId,
          incoming,
          magnitude,
        );
        const entry = await this.posting.post(
          ctx,
          {
            date,
            memo: row.description.slice(0, 500),
            currency: ctx.currency,
            lines,
            sourceType: 'BANK_IMPORT',
            sourceId: row.id,
          },
          tx,
        );
        result = { entityType: 'journal_entry', id: entry.id, journalEntryId: entry.id };
      }
    }

    await tx.bankImportRow.update({
      where: { id: row.id },
      data: {
        status: 'POSTED',
        postedEntityType: result.entityType,
        postedEntityId: result.id,
        journalEntryId: result.journalEntryId,
      },
    });
    const suggestion = row.suggestion as unknown as Suggestion | null;
    if (suggestion?.ruleId && suggestion.accountId === row.accountId) {
      await tx.classificationRule.updateMany({
        where: { id: suggestion.ruleId },
        data: { hits: { increment: 1 } },
      });
    }
  }

  /** Bank <-> account entry; money in to revenue with a tax code splits out the output tax. */
  private async journalLines(
    tx: Tx,
    ctx: Ctx,
    bankId: string,
    accountId: string,
    taxCodeId: string | null,
    incoming: boolean,
    total: string,
  ) {
    if (!incoming) {
      return [
        { accountId, debit: total },
        { accountId: bankId, credit: total },
      ];
    }
    if (taxCodeId) {
      const tax = await tx.taxCode.findUniqueOrThrow({ where: { id: taxCodeId } });
      const split = splitInclusive(total, tax.rate.toString(), ctx.currency);
      return [
        { accountId: bankId, debit: total },
        { accountId, credit: split.subtotal.toJSON().amount },
        ...(split.taxAmount.isZero()
          ? []
          : [{ accountId: tax.salesAccountId, credit: split.taxAmount.toJSON().amount }]),
      ];
    }
    return [
      { accountId: bankId, debit: total },
      { accountId, credit: total },
    ];
  }

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  async discard(ctx: Ctx, importId: string): Promise<void> {
    await this.load(ctx.businessId, importId);
    const posted = await this.prisma.bankImportRow.count({ where: { importId, status: 'POSTED' } });
    if (posted)
      throw AppError.conflict(
        'IMPORT_HAS_POSTED_ROWS',
        `${posted} rows are already posted; skip the rest instead`,
      );
    await this.prisma.$transaction(async (tx) => {
      await tx.bankImport.delete({ where: { id: importId } });
      await this.audit.record(tx, {
        businessId: ctx.businessId,
        actorId: ctx.userId,
        action: 'bank_import.discarded',
        entityType: 'bank_import',
        entityId: importId,
        ip: ctx.ip,
      });
    });
  }

  async list(businessId: string) {
    const imports = await this.prisma.bankImport.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true },
    });
    return Promise.all(imports.map((i) => this.get(businessId, i.id)));
  }

  async get(businessId: string, importId: string) {
    const imp = await this.prisma.bankImport.findFirst({
      where: { id: importId, businessId },
      include: { bankAccount: { select: { id: true, code: true, name: true } } },
    });
    if (!imp) throw AppError.notFound('IMPORT_NOT_FOUND', 'Import not found');
    const [counts, totals] = await Promise.all([
      this.prisma.bankImportRow.groupBy({
        by: ['status'],
        where: { importId },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<
        Array<{ inflow: string; outflow: string; first: string | null; last: string | null }>
      >`
        SELECT COALESCE(SUM(amount) FILTER (WHERE amount > 0), 0)::text AS inflow,
               COALESCE(-SUM(amount) FILTER (WHERE amount < 0), 0)::text AS outflow,
               MIN(date)::text AS first, MAX(date)::text AS last
        FROM bank_import_rows WHERE import_id = ${importId}::uuid`,
    ]);
    const byStatus = Object.fromEntries(
      ['PENDING', 'READY', 'DUPLICATE', 'SKIPPED', 'POSTED'].map((s) => [s, 0]),
    ) as Record<string, number>;
    for (const c of counts) byStatus[c.status] = c._count._all;
    const t = totals[0]!;
    return {
      id: imp.id,
      fileName: imp.fileName,
      status: imp.status,
      bankAccount: imp.bankAccount,
      headers: imp.headers as string[],
      mapping: imp.mapping as BankMapping | null,
      rowCount: imp.rowCount,
      counts: byStatus,
      totals: { in: fmt(t.inflow), out: fmt(t.outflow) },
      period: { from: t.first, to: t.last },
      createdAt: imp.createdAt.toISOString(),
      completedAt: imp.completedAt?.toISOString() ?? null,
      /** First lines of the file, to help build a mapping when detection failed. */
      preview: imp.status === 'NEEDS_MAPPING' ? parseCsv(imp.csvText).slice(0, 12) : undefined,
    };
  }

  async rows(businessId: string, importId: string, status?: string) {
    await this.load(businessId, importId);
    const rows = await this.prisma.bankImportRow.findMany({
      where: {
        importId,
        businessId,
        ...(status ? { status: status as BankImportRow['status'] } : {}),
      },
      orderBy: [{ date: 'asc' }, { rowNo: 'asc' }],
    });
    const labels = await this.decisionLabels(businessId, rows);
    return rows.map((r) => toRowView(r, labels));
  }

  async rowView(businessId: string, rowId: string) {
    const row = await this.prisma.bankImportRow.findFirstOrThrow({
      where: { id: rowId, businessId },
    });
    return toRowView(row, await this.decisionLabels(businessId, [row]));
  }

  private async decisionLabels(businessId: string, rows: BankImportRow[]) {
    const ids = (k: 'accountId' | 'invoiceId' | 'billId') => [
      ...new Set(rows.map((r) => r[k]).filter((x): x is string => Boolean(x))),
    ];
    const [accounts, invoices, bills] = await Promise.all([
      this.prisma.account.findMany({
        where: { businessId, id: { in: ids('accountId') } },
        select: { id: true, code: true, name: true },
      }),
      this.prisma.invoice.findMany({
        where: { businessId, id: { in: ids('invoiceId') } },
        select: { id: true, number: true, customer: { select: { name: true } } },
      }),
      this.prisma.bill.findMany({
        where: { businessId, id: { in: ids('billId') } },
        select: { id: true, reference: true, supplier: { select: { name: true } } },
      }),
    ]);
    const map = new Map<string, string>();
    for (const a of accounts) map.set(a.id, `${a.code} ${a.name}`);
    for (const i of invoices) map.set(i.id, `${i.number} ${i.customer.name}`);
    for (const b of bills) map.set(b.id, `${b.reference ?? 'Bill'} ${b.supplier.name}`);
    return map;
  }

  private async load(businessId: string, importId: string) {
    const imp = await this.prisma.bankImport.findFirst({ where: { id: importId, businessId } });
    if (!imp) throw AppError.notFound('IMPORT_NOT_FOUND', 'Import not found');
    return imp;
  }
}

function decisionColumns(d: RowDecision | Suggestion | null) {
  const none = {
    decisionType: null,
    accountId: null,
    taxCodeId: null,
    invoiceId: null,
    billId: null,
  };
  if (!d) return none;
  if (d.type === 'ACCOUNT')
    return {
      ...none,
      decisionType: 'ACCOUNT' as const,
      accountId: d.accountId ?? null,
      taxCodeId: d.taxCodeId ?? null,
    };
  if (d.type === 'INVOICE')
    return { ...none, decisionType: 'INVOICE' as const, invoiceId: d.invoiceId ?? null };
  if (d.type === 'BILL')
    return { ...none, decisionType: 'BILL' as const, billId: d.billId ?? null };
  return none;
}

function toRowView(r: BankImportRow, labels: Map<string, string>) {
  const target = r.accountId ?? r.invoiceId ?? r.billId;
  return {
    id: r.id,
    rowNo: r.rowNo,
    date: fromDbDate(r.date),
    description: r.description,
    reference: r.reference,
    amount: fmt(r.amount),
    balance: r.balance ? fmt(r.balance) : null,
    status: r.status,
    suggestion: r.suggestion as unknown as Suggestion | null,
    decision: r.decisionType
      ? {
          type: r.decisionType,
          accountId: r.accountId,
          taxCodeId: r.taxCodeId,
          invoiceId: r.invoiceId,
          billId: r.billId,
          label: target ? (labels.get(target) ?? null) : null,
        }
      : null,
    duplicate: r.duplicateReason
      ? { reason: r.duplicateReason, rowId: r.duplicateOfRowId, entryId: r.duplicateOfEntryId }
      : null,
    posted: r.postedEntityId
      ? {
          entityType: r.postedEntityType,
          entityId: r.postedEntityId,
          journalEntryId: r.journalEntryId,
        }
      : null,
  };
}

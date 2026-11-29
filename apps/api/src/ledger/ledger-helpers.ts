import type { Prisma } from '@prisma/client';
import { AppError } from '../common/app-error';

type Tx = Prisma.TransactionClient;

/** Resolves a system account (AR, AP, ...) by its stable subtype, not its editable code. */
export async function systemAccount(tx: Tx, businessId: string, subtype: string): Promise<string> {
  const account = await tx.account.findFirst({
    where: { businessId, subtype, isSystem: true, isActive: true },
    orderBy: { code: 'asc' },
    select: { id: true },
  });
  if (!account) {
    throw AppError.unprocessable(
      'SYSTEM_ACCOUNT_MISSING',
      `This business has no active ${subtype} system account`,
    );
  }
  return account.id;
}

/**
 * Next gap-free document number (e.g. INV-000042). Runs inside the issuing
 * transaction, so a rollback also rolls back the number: no gaps, no duplicates.
 */
export async function nextDocumentNumber(
  tx: Tx,
  businessId: string,
  kind: string,
  prefix: string,
): Promise<string> {
  const [row] = await tx.$queryRaw<Array<{ n: number; prefix: string }>>`
    INSERT INTO document_sequences (business_id, kind, prefix, next_number)
    VALUES (${businessId}::uuid, ${kind}, ${prefix}, 2)
    ON CONFLICT (business_id, kind) DO UPDATE SET next_number = document_sequences.next_number + 1
    RETURNING next_number - 1 AS n, prefix`;
  if (!row) throw new Error('document sequence did not return a number');
  return `${row.prefix}${String(row.n).padStart(6, '0')}`;
}

/** Locks rows for the rest of the transaction (serialises concurrent payments on the same documents). */
export async function lockRows(
  tx: Tx,
  table: 'invoices' | 'bills' | 'payments' | 'expenses',
  ids: string[],
) {
  if (!ids.length) return;
  // Table name comes from a fixed union, never from user input.
  await tx.$queryRawUnsafe(`SELECT id FROM ${table} WHERE id = ANY($1::uuid[]) FOR UPDATE`, ids);
}

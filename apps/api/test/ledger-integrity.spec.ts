/**
 * Runs the real Prisma migrations against an in-process Postgres (PGlite)
 * and proves the ledger rules hold at the database level, independent of
 * application code. No Docker required.
 */
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(__dirname, '..', 'prisma', 'migrations');

async function migrate(db: PGlite): Promise<void> {
  const dirs = readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const dir of dirs) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, dir, 'migration.sql'), 'utf8'));
  }
}

type Db = PGlite | Transaction;

const one = async <T>(db: Db, sql: string, params: unknown[] = []): Promise<T> =>
  (await db.query<T>(sql, params)).rows[0] as T;

async function createBusiness(db: Db, name: string) {
  const { id } = await one<{ id: string }>(
    db,
    `INSERT INTO businesses (id, name, updated_at) VALUES (gen_random_uuid(), $1, now()) RETURNING id`,
    [name],
  );
  const account = async (code: string, accName: string, type: string) =>
    (
      await one<{ id: string }>(
        db,
        `INSERT INTO accounts (id, business_id, code, name, type, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4::"AccountType", now()) RETURNING id`,
        [id, code, accName, type],
      )
    ).id;
  return {
    id,
    bank: await account('1100', 'Bank', 'ASSET'),
    sales: await account('4000', 'Sales', 'REVENUE'),
  };
}

async function draftEntry(db: Db, businessId: string, reversesEntryId: string | null = null) {
  return (
    await one<{ id: string }>(
      db,
      `INSERT INTO journal_entries (id, business_id, date, reverses_entry_id)
       VALUES (gen_random_uuid(), $1, CURRENT_DATE, $2) RETURNING id`,
      [businessId, reversesEntryId],
    )
  ).id;
}

async function addLine(
  db: Db,
  b: { id: string },
  entryId: string,
  lineNo: number,
  accountId: string,
  debit: string,
  credit: string,
) {
  await db.query(
    `INSERT INTO journal_lines (id, business_id, entry_id, account_id, line_no, debit, credit)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
    [b.id, entryId, accountId, lineNo, debit, credit],
  );
}

const post = (db: Db, entryId: string) =>
  db.query(`UPDATE journal_entries SET status = 'POSTED', posted_at = now() WHERE id = $1`, [
    entryId,
  ]);

/** The full posting flow in one transaction, as the PostingService will do it. */
async function postEntry(
  db: PGlite,
  b: { id: string },
  lines: Array<[accountId: string, debit: string, credit: string]>,
  reversesEntryId: string | null = null,
): Promise<string> {
  return db.transaction(async (tx) => {
    const entryId = await draftEntry(tx, b.id, reversesEntryId);
    for (const [i, [acc, dr, cr]] of lines.entries())
      await addLine(tx, b, entryId, i + 1, acc, dr, cr);
    await post(tx, entryId);
    return entryId;
  });
}

const sqlState = (p: Promise<unknown>) =>
  p.then(
    () => 'no error',
    (e: { code?: string }) => e.code,
  );

describe('ledger integrity (database level)', () => {
  let db: PGlite;
  let a: Awaited<ReturnType<typeof createBusiness>>;
  let b: Awaited<ReturnType<typeof createBusiness>>;

  beforeAll(async () => {
    db = new PGlite();
    await migrate(db);
    a = await createBusiness(db, 'Lanka Cafe');
    b = await createBusiness(db, 'Other Tenant');
  });

  afterAll(() => db.close());

  it('posts a balanced entry', async () => {
    const id = await postEntry(db, a, [
      [a.bank, '1500.0000', '0'],
      [a.sales, '0', '1500.0000'],
    ]);
    const row = await one<{ status: string }>(
      db,
      `SELECT status FROM journal_entries WHERE id = $1`,
      [id],
    );
    expect(row.status).toBe('POSTED');
  });

  it('rejects posting an unbalanced entry at commit (LG002)', async () => {
    const state = await sqlState(
      postEntry(db, a, [
        [a.bank, '1500.00', '0'],
        [a.sales, '0', '1499.99'],
      ]),
    );
    expect(state).toBe('LG002');
  });

  it('rejects posting an entry with a single line (LG002)', async () => {
    expect(await sqlState(postEntry(db, a, [[a.bank, '10', '0']]))).toBe('LG002');
  });

  it('rejects creating an entry directly as POSTED (LG003)', async () => {
    const state = await sqlState(
      db.query(
        `INSERT INTO journal_entries (id, business_id, date, status, posted_at)
         VALUES (gen_random_uuid(), $1, CURRENT_DATE, 'POSTED', now())`,
        [a.id],
      ),
    );
    expect(state).toBe('LG003');
  });

  it('rejects a line with both or neither debit and credit (CHECK 23514)', async () => {
    const entryId = await draftEntry(db, a.id);
    expect(await sqlState(addLine(db, a, entryId, 1, a.bank, '10', '10'))).toBe('23514');
    expect(await sqlState(addLine(db, a, entryId, 2, a.bank, '0', '0'))).toBe('23514');
    expect(await sqlState(addLine(db, a, entryId, 3, a.bank, '-5', '0'))).toBe('23514');
  });

  describe('immutability of posted entries', () => {
    let posted: string;
    beforeAll(async () => {
      posted = await postEntry(db, a, [
        [a.bank, '200', '0'],
        [a.sales, '0', '200'],
      ]);
    });

    it('blocks updating a posted entry (LG001)', async () => {
      expect(
        await sqlState(db.query(`UPDATE journal_entries SET memo = 'x' WHERE id = $1`, [posted])),
      ).toBe('LG001');
    });

    it('blocks deleting a posted entry (LG001)', async () => {
      expect(await sqlState(db.query(`DELETE FROM journal_entries WHERE id = $1`, [posted]))).toBe(
        'LG001',
      );
    });

    it('blocks changing, deleting or adding lines (LG001)', async () => {
      expect(
        await sqlState(
          db.query(`UPDATE journal_lines SET debit = 999 WHERE entry_id = $1 AND debit > 0`, [
            posted,
          ]),
        ),
      ).toBe('LG001');
      expect(
        await sqlState(db.query(`DELETE FROM journal_lines WHERE entry_id = $1`, [posted])),
      ).toBe('LG001');
      expect(await sqlState(addLine(db, a, posted, 9, a.bank, '1', '0'))).toBe('LG001');
    });

    it('allows a reversal, but only once', async () => {
      await postEntry(
        db,
        a,
        [
          [a.sales, '200', '0'],
          [a.bank, '0', '200'],
        ],
        posted,
      );
      const second = postEntry(
        db,
        a,
        [
          [a.sales, '200', '0'],
          [a.bank, '0', '200'],
        ],
        posted,
      );
      expect(await sqlState(second)).toBe('23505'); // unique reverses_entry_id
    });

    it('still allows deleting a draft', async () => {
      const draft = await draftEntry(db, a.id);
      await addLine(db, a, draft, 1, a.bank, '5', '0');
      await db.query(`DELETE FROM journal_entries WHERE id = $1`, [draft]);
    });
  });

  describe('tenant isolation', () => {
    it("blocks a line that references another tenant's account (FK 23503)", async () => {
      const entryId = await draftEntry(db, a.id);
      expect(await sqlState(addLine(db, a, entryId, 1, b.bank, '10', '0'))).toBe('23503');
    });

    it("blocks a line that points at another tenant's entry (FK 23503)", async () => {
      const entryId = await draftEntry(db, b.id);
      expect(await sqlState(addLine(db, a, entryId, 1, a.bank, '10', '0'))).toBe('23503');
    });

    it("blocks reversing another tenant's entry (LG004)", async () => {
      const foreign = await postEntry(db, b, [
        [b.bank, '50', '0'],
        [b.sales, '0', '50'],
      ]);
      expect(await sqlState(draftEntry(db, a.id, foreign))).toBe('LG004');
    });

    it('blocks a parent account from another tenant (LG004)', async () => {
      const state = await sqlState(
        db.query(
          `INSERT INTO accounts (id, business_id, code, name, type, parent_id, updated_at)
           VALUES (gen_random_uuid(), $1, '1101', 'Sub', 'ASSET', $2, now())`,
          [a.id, b.bank],
        ),
      );
      expect(state).toBe('LG004');
    });

    it('blocks moving an account to another tenant (LG007)', async () => {
      expect(
        await sqlState(
          db.query(`UPDATE accounts SET business_id = $1 WHERE id = $2`, [b.id, a.bank]),
        ),
      ).toBe('LG007');
    });
  });

  it('keeps the audit log append-only (LG006)', async () => {
    const { id } = await one<{ id: string }>(
      db,
      `INSERT INTO audit_logs (id, business_id, action, entity_type) VALUES (gen_random_uuid(), $1, 'test', 'test') RETURNING id`,
      [a.id],
    );
    expect(await sqlState(db.query(`UPDATE audit_logs SET action = 'x' WHERE id = $1`, [id]))).toBe(
      'LG006',
    );
    expect(await sqlState(db.query(`DELETE FROM audit_logs WHERE id = $1`, [id]))).toBe('LG006');
  });

  it('trial balance nets to zero across all posted entries', async () => {
    const tb = await one<{ diff: string }>(
      db,
      `SELECT (SUM(l.debit) - SUM(l.credit))::TEXT AS diff
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
       WHERE e.status = 'POSTED'`,
    );
    expect(Number(tb.diff)).toBe(0);
  });
});

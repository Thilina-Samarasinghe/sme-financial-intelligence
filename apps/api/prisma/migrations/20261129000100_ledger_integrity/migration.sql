-- Ledger integrity rules enforced by the database (ADR 0002).
-- Prisma does not model CHECK constraints or triggers, so they live here and
-- are ignored (not dropped) by future `prisma migrate dev` diffs.
--
-- Custom SQLSTATE codes (class "LG") so the API can map them to HTTP errors:
--   LG001 posted entry is immutable          LG004 cross-tenant reference
--   LG002 entry does not balance             LG005 invalid reversal
--   LG003 entry must be created as DRAFT     LG006 audit log is append-only
--   LG007 tenant (business_id) cannot change

-- ---------------------------------------------------------------------------
-- 1. Row-level shape constraints
-- ---------------------------------------------------------------------------
ALTER TABLE "journal_lines"
  ADD CONSTRAINT "journal_lines_amount_shape_chk"
  CHECK ("debit" >= 0 AND "credit" >= 0 AND (("debit" > 0) <> ("credit" > 0)));

ALTER TABLE "journal_entries"
  ADD CONSTRAINT "journal_entries_posted_at_chk"
  CHECK (("status" = 'POSTED') = ("posted_at" IS NOT NULL)),
  ADD CONSTRAINT "journal_entries_currency_chk" CHECK ("currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "journal_entries_not_self_reversal_chk" CHECK ("reverses_entry_id" <> "id");

ALTER TABLE "businesses"
  ADD CONSTRAINT "businesses_base_currency_chk" CHECK ("base_currency" ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT "businesses_fiscal_month_chk" CHECK ("fiscal_year_start_month" BETWEEN 1 AND 12);

-- ---------------------------------------------------------------------------
-- 2. Tenant cannot change on ledger rows
-- ---------------------------------------------------------------------------
CREATE FUNCTION "ledger_forbid_tenant_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."business_id" IS DISTINCT FROM OLD."business_id" THEN
    RAISE EXCEPTION '%: business_id cannot be changed', TG_TABLE_NAME USING ERRCODE = 'LG007';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "accounts_forbid_tenant_change" BEFORE UPDATE OF "business_id" ON "accounts"
  FOR EACH ROW EXECUTE FUNCTION "ledger_forbid_tenant_change"();
CREATE TRIGGER "journal_entries_forbid_tenant_change" BEFORE UPDATE OF "business_id" ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION "ledger_forbid_tenant_change"();
CREATE TRIGGER "journal_lines_forbid_tenant_change" BEFORE UPDATE OF "business_id" ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION "ledger_forbid_tenant_change"();

-- ---------------------------------------------------------------------------
-- 3. Account hierarchy stays inside one tenant
-- ---------------------------------------------------------------------------
CREATE FUNCTION "accounts_check_parent_tenant"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."parent_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "accounts" WHERE "id" = NEW."parent_id" AND "business_id" = NEW."business_id"
  ) THEN
    RAISE EXCEPTION 'parent account % belongs to another business', NEW."parent_id" USING ERRCODE = 'LG004';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "accounts_check_parent_tenant" BEFORE INSERT OR UPDATE OF "parent_id" ON "accounts"
  FOR EACH ROW EXECUTE FUNCTION "accounts_check_parent_tenant"();

-- ---------------------------------------------------------------------------
-- 4. Journal entry lifecycle: DRAFT -> POSTED, then immutable
--    Posting flow (single transaction): insert entry as DRAFT, insert lines,
--    UPDATE status = 'POSTED'. Corrections are new reversal entries.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "journal_entries_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target RECORD;
BEGIN
  IF TG_OP = 'INSERT' AND NEW."status" = 'POSTED' THEN
    RAISE EXCEPTION 'journal entries must be created as DRAFT and then posted' USING ERRCODE = 'LG003';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'POSTED' THEN
      RAISE EXCEPTION 'posted journal entry % cannot be deleted; post a reversal instead', OLD."id"
        USING ERRCODE = 'LG001';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'posted journal entry % is immutable; post a reversal instead', OLD."id"
      USING ERRCODE = 'LG001';
  END IF;

  IF NEW."reverses_entry_id" IS NOT NULL THEN
    SELECT "business_id", "status" INTO target FROM "journal_entries" WHERE "id" = NEW."reverses_entry_id";
    IF target."business_id" IS DISTINCT FROM NEW."business_id" THEN
      RAISE EXCEPTION 'reversal target % belongs to another business', NEW."reverses_entry_id"
        USING ERRCODE = 'LG004';
    END IF;
    IF target."status" <> 'POSTED' THEN
      RAISE EXCEPTION 'only posted entries can be reversed (target %)', NEW."reverses_entry_id"
        USING ERRCODE = 'LG005';
    END IF;
  END IF;

  RETURN NEW;
END $$;

CREATE TRIGGER "journal_entries_guard" BEFORE INSERT OR UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION "journal_entries_guard"();

-- Lines of a posted entry cannot be added, changed or removed.
CREATE FUNCTION "journal_lines_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND EXISTS (
    SELECT 1 FROM "journal_entries" WHERE "id" = OLD."entry_id" AND "status" = 'POSTED'
  ) THEN
    RAISE EXCEPTION 'lines of posted journal entry % are immutable', OLD."entry_id" USING ERRCODE = 'LG001';
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND EXISTS (
    SELECT 1 FROM "journal_entries" WHERE "id" = NEW."entry_id" AND "status" = 'POSTED'
  ) THEN
    RAISE EXCEPTION 'cannot add lines to posted journal entry %', NEW."entry_id" USING ERRCODE = 'LG001';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "journal_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION "journal_lines_guard"();

-- ---------------------------------------------------------------------------
-- 5. A posted entry must balance: >= 2 lines, total debits = total credits > 0.
--    Deferred to commit so the whole posting transaction is checked as a unit.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "journal_entries_check_balance"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_status TEXT;
  total_debit NUMERIC;
  total_credit NUMERIC;
  line_count INTEGER;
BEGIN
  SELECT "status"::TEXT INTO current_status FROM "journal_entries" WHERE "id" = NEW."id";
  IF current_status IS DISTINCT FROM 'POSTED' THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(SUM("debit"), 0), COALESCE(SUM("credit"), 0), COUNT(*)
    INTO total_debit, total_credit, line_count
    FROM "journal_lines" WHERE "entry_id" = NEW."id";

  IF line_count < 2 OR total_debit <> total_credit OR total_debit = 0 THEN
    RAISE EXCEPTION 'journal entry % does not balance (lines=%, debit=%, credit=%)',
      NEW."id", line_count, total_debit, total_credit USING ERRCODE = 'LG002';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "journal_entries_check_balance"
  AFTER INSERT OR UPDATE OF "status" ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "journal_entries_check_balance"();

-- ---------------------------------------------------------------------------
-- 6. Audit log is append-only
-- ---------------------------------------------------------------------------
CREATE FUNCTION "audit_logs_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'LG006';
END $$;

CREATE TRIGGER "audit_logs_append_only" BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_append_only"();

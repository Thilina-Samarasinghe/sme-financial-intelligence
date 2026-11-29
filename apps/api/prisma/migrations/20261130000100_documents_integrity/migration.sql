-- Document integrity rules (invoices, bills, payments, expenses). See ADR 0005.
-- New SQLSTATE codes:
--   LG008 document is immutable (issued/approved/posted/void)
--   LG009 amount_paid does not match the sum of live payment allocations
-- Reused: LG004 cross-tenant reference.

-- ---------------------------------------------------------------------------
-- 1. Row shape constraints
-- ---------------------------------------------------------------------------
ALTER TABLE "customers" ADD CONSTRAINT "customers_terms_chk" CHECK ("payment_terms_days" BETWEEN 0 AND 365);
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_terms_chk" CHECK ("payment_terms_days" BETWEEN 0 AND 365);
ALTER TABLE "tax_codes" ADD CONSTRAINT "tax_codes_rate_chk" CHECK ("rate" >= 0 AND "rate" < 1);

ALTER TABLE "invoices"
  ADD CONSTRAINT "invoices_amounts_chk" CHECK (
    "subtotal" >= 0 AND "tax_total" >= 0 AND "total" = "subtotal" + "tax_total"
    AND "amount_paid" >= 0 AND "amount_paid" <= "total"),
  ADD CONSTRAINT "invoices_dates_chk" CHECK ("due_date" >= "issue_date"),
  ADD CONSTRAINT "invoices_number_chk" CHECK (("status" = 'DRAFT') = ("number" IS NULL)),
  ADD CONSTRAINT "invoices_posted_chk" CHECK ("status" = 'DRAFT' OR "journal_entry_id" IS NOT NULL),
  ADD CONSTRAINT "invoices_void_chk" CHECK (("status" = 'VOID') = ("void_journal_entry_id" IS NOT NULL AND "void_date" IS NOT NULL)),
  ADD CONSTRAINT "invoices_status_paid_chk" CHECK (
    CASE "status"
      WHEN 'DRAFT' THEN "amount_paid" = 0
      WHEN 'ISSUED' THEN "amount_paid" = 0
      WHEN 'PARTIALLY_PAID' THEN "amount_paid" > 0 AND "amount_paid" < "total"
      WHEN 'PAID' THEN "amount_paid" = "total"
      WHEN 'VOID' THEN "amount_paid" = 0
    END);

ALTER TABLE "bills"
  ADD CONSTRAINT "bills_amounts_chk" CHECK (
    "subtotal" >= 0 AND "tax_total" >= 0 AND "total" = "subtotal" + "tax_total"
    AND "amount_paid" >= 0 AND "amount_paid" <= "total"),
  ADD CONSTRAINT "bills_dates_chk" CHECK ("due_date" >= "bill_date"),
  ADD CONSTRAINT "bills_posted_chk" CHECK ("status" = 'DRAFT' OR "journal_entry_id" IS NOT NULL),
  ADD CONSTRAINT "bills_void_chk" CHECK (("status" = 'VOID') = ("void_journal_entry_id" IS NOT NULL AND "void_date" IS NOT NULL)),
  ADD CONSTRAINT "bills_status_paid_chk" CHECK (
    CASE "status"
      WHEN 'DRAFT' THEN "amount_paid" = 0
      WHEN 'APPROVED' THEN "amount_paid" = 0
      WHEN 'PARTIALLY_PAID' THEN "amount_paid" > 0 AND "amount_paid" < "total"
      WHEN 'PAID' THEN "amount_paid" = "total"
      WHEN 'VOID' THEN "amount_paid" = 0
    END);

ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_amounts_chk" CHECK (
  "quantity" > 0 AND "unit_price" >= 0 AND "subtotal" >= 0 AND "tax_amount" >= 0
  AND "total" = "subtotal" + "tax_amount" AND "tax_rate" >= 0 AND "tax_rate" < 1);
ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_amounts_chk" CHECK (
  "quantity" > 0 AND "unit_price" >= 0 AND "subtotal" >= 0 AND "tax_amount" >= 0
  AND "total" = "subtotal" + "tax_amount" AND "tax_rate" >= 0 AND "tax_rate" < 1);

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_amount_chk" CHECK ("amount" > 0),
  ADD CONSTRAINT "payments_party_chk" CHECK (
    ("direction" = 'RECEIVED' AND "customer_id" IS NOT NULL AND "supplier_id" IS NULL)
    OR ("direction" = 'MADE' AND "supplier_id" IS NOT NULL AND "customer_id" IS NULL)),
  ADD CONSTRAINT "payments_void_chk" CHECK (("status" = 'VOID') = ("void_journal_entry_id" IS NOT NULL AND "void_date" IS NOT NULL));

ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_amount_chk" CHECK ("amount" > 0),
  ADD CONSTRAINT "payment_allocations_target_chk" CHECK (("invoice_id" IS NULL) <> ("bill_id" IS NULL));

ALTER TABLE "expenses"
  ADD CONSTRAINT "expenses_amounts_chk" CHECK (
    "subtotal" > 0 AND "tax_amount" >= 0 AND "total" = "subtotal" + "tax_amount" AND "tax_rate" >= 0 AND "tax_rate" < 1),
  ADD CONSTRAINT "expenses_void_chk" CHECK (("status" = 'VOID') = ("void_journal_entry_id" IS NOT NULL AND "void_date" IS NOT NULL));

-- ---------------------------------------------------------------------------
-- 2. Same-tenant checks for references Prisma cannot express as composite FKs
--    (optional relations and journal entry links).
-- ---------------------------------------------------------------------------
CREATE FUNCTION "assert_same_business"(ref_table regclass, ref_id uuid, business uuid, label text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  ok boolean;
BEGIN
  IF ref_id IS NULL THEN
    RETURN;
  END IF;
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE id = $1 AND business_id = $2)', ref_table)
    INTO ok USING ref_id, business;
  IF NOT ok THEN
    RAISE EXCEPTION '% % does not belong to business %', label, ref_id, business USING ERRCODE = 'LG004';
  END IF;
END $$;

CREATE FUNCTION "documents_check_tenant"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'tax_codes' THEN
      PERFORM assert_same_business('accounts', NEW."purchase_account_id", NEW."business_id", 'purchase account');
    WHEN 'invoice_lines', 'bill_lines' THEN
      PERFORM assert_same_business('tax_codes', NEW."tax_code_id", NEW."business_id", 'tax code');
    WHEN 'invoices', 'bills' THEN
      PERFORM assert_same_business('journal_entries', NEW."journal_entry_id", NEW."business_id", 'journal entry');
      PERFORM assert_same_business('journal_entries', NEW."void_journal_entry_id", NEW."business_id", 'journal entry');
    WHEN 'payments' THEN
      PERFORM assert_same_business('customers', NEW."customer_id", NEW."business_id", 'customer');
      PERFORM assert_same_business('suppliers', NEW."supplier_id", NEW."business_id", 'supplier');
      PERFORM assert_same_business('journal_entries', NEW."journal_entry_id", NEW."business_id", 'journal entry');
      PERFORM assert_same_business('journal_entries', NEW."void_journal_entry_id", NEW."business_id", 'journal entry');
    WHEN 'payment_allocations' THEN
      PERFORM assert_same_business('invoices', NEW."invoice_id", NEW."business_id", 'invoice');
      PERFORM assert_same_business('bills', NEW."bill_id", NEW."business_id", 'bill');
    WHEN 'expenses' THEN
      PERFORM assert_same_business('suppliers', NEW."supplier_id", NEW."business_id", 'supplier');
      PERFORM assert_same_business('tax_codes', NEW."tax_code_id", NEW."business_id", 'tax code');
      PERFORM assert_same_business('journal_entries', NEW."journal_entry_id", NEW."business_id", 'journal entry');
      PERFORM assert_same_business('journal_entries', NEW."void_journal_entry_id", NEW."business_id", 'journal entry');
  END CASE;
  RETURN NEW;
END $$;

CREATE TRIGGER "tax_codes_check_tenant" BEFORE INSERT OR UPDATE ON "tax_codes"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "invoice_lines_check_tenant" BEFORE INSERT OR UPDATE ON "invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "bill_lines_check_tenant" BEFORE INSERT OR UPDATE ON "bill_lines"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "invoices_check_tenant" BEFORE INSERT OR UPDATE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "bills_check_tenant" BEFORE INSERT OR UPDATE ON "bills"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "payments_check_tenant" BEFORE INSERT OR UPDATE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "payment_allocations_check_tenant" BEFORE INSERT ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();
CREATE TRIGGER "expenses_check_tenant" BEFORE INSERT OR UPDATE ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION "documents_check_tenant"();

-- ---------------------------------------------------------------------------
-- 3. Issued invoices / approved bills are frozen. Only payment progress and
--    voiding may change them; VOID is terminal. Lines are editable only in DRAFT.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "documents_guard_header"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  party_changed boolean;
  date_changed boolean;
  number_changed boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION '% % is not a draft and cannot be deleted; void it instead', TG_TABLE_NAME, OLD."id"
        USING ERRCODE = 'LG008';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status" = 'VOID' THEN
    RAISE EXCEPTION 'voided % % is immutable', TG_TABLE_NAME, OLD."id" USING ERRCODE = 'LG008';
  END IF;
  IF OLD."status" = 'DRAFT' THEN
    RETURN NEW;
  END IF;
  IF NEW."status" = 'DRAFT' THEN
    RAISE EXCEPTION '% % cannot return to draft', TG_TABLE_NAME, OLD."id" USING ERRCODE = 'LG008';
  END IF;

  IF TG_TABLE_NAME = 'invoices' THEN
    party_changed := NEW."customer_id" IS DISTINCT FROM OLD."customer_id";
    date_changed := NEW."issue_date" IS DISTINCT FROM OLD."issue_date";
    number_changed := NEW."number" IS DISTINCT FROM OLD."number";
  ELSE
    party_changed := NEW."supplier_id" IS DISTINCT FROM OLD."supplier_id";
    date_changed := NEW."bill_date" IS DISTINCT FROM OLD."bill_date";
    number_changed := NEW."reference" IS DISTINCT FROM OLD."reference";
  END IF;

  IF party_changed OR date_changed OR number_changed
     OR NEW."due_date" IS DISTINCT FROM OLD."due_date"
     OR NEW."currency" IS DISTINCT FROM OLD."currency"
     OR NEW."subtotal" IS DISTINCT FROM OLD."subtotal"
     OR NEW."tax_total" IS DISTINCT FROM OLD."tax_total"
     OR NEW."total" IS DISTINCT FROM OLD."total"
     OR NEW."journal_entry_id" IS DISTINCT FROM OLD."journal_entry_id"
     OR NEW."business_id" IS DISTINCT FROM OLD."business_id" THEN
    RAISE EXCEPTION '% % has been posted; its financial details are immutable (void and re-create instead)',
      TG_TABLE_NAME, OLD."id" USING ERRCODE = 'LG008';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "invoices_guard" BEFORE UPDATE OR DELETE ON "invoices"
  FOR EACH ROW EXECUTE FUNCTION "documents_guard_header"();
CREATE TRIGGER "bills_guard" BEFORE UPDATE OR DELETE ON "bills"
  FOR EACH ROW EXECUTE FUNCTION "documents_guard_header"();

CREATE FUNCTION "documents_guard_lines"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_table text := CASE TG_TABLE_NAME WHEN 'invoice_lines' THEN 'invoices' ELSE 'bills' END;
  parent_col text := CASE TG_TABLE_NAME WHEN 'invoice_lines' THEN 'invoice_id' ELSE 'bill_id' END;
  parent_id uuid;
  parent_status text;
BEGIN
  FOR parent_id IN
    SELECT x FROM unnest(ARRAY[
      CASE WHEN TG_OP <> 'INSERT' THEN (to_jsonb(OLD) ->> parent_col)::uuid END,
      CASE WHEN TG_OP <> 'DELETE' THEN (to_jsonb(NEW) ->> parent_col)::uuid END
    ]) AS x WHERE x IS NOT NULL
  LOOP
    EXECUTE format('SELECT status::text FROM %I WHERE id = $1', parent_table) INTO parent_status USING parent_id;
    IF parent_status IS NOT NULL AND parent_status <> 'DRAFT' THEN
      RAISE EXCEPTION 'lines of % % can only change while it is a draft', parent_table, parent_id
        USING ERRCODE = 'LG008';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "invoice_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION "documents_guard_lines"();
CREATE TRIGGER "bill_lines_guard" BEFORE INSERT OR UPDATE OR DELETE ON "bill_lines"
  FOR EACH ROW EXECUTE FUNCTION "documents_guard_lines"();

-- ---------------------------------------------------------------------------
-- 4. Payments and expenses: never deleted; the only allowed change is POSTED -> VOID.
--    Allocations are append-only (a void keeps them, the payment status decides).
-- ---------------------------------------------------------------------------
CREATE FUNCTION "posted_documents_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% % cannot be deleted; void it instead', TG_TABLE_NAME, OLD."id" USING ERRCODE = 'LG008';
  END IF;
  IF OLD."status" = 'VOID' OR NEW."status" <> 'VOID' THEN
    RAISE EXCEPTION '% % is immutable; the only allowed change is voiding it', TG_TABLE_NAME, OLD."id"
      USING ERRCODE = 'LG008';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status', 'void_journal_entry_id', 'void_date', 'void_reason'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'void_journal_entry_id', 'void_date', 'void_reason']) THEN
    RAISE EXCEPTION 'voiding % % may not change its other fields', TG_TABLE_NAME, OLD."id" USING ERRCODE = 'LG008';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "payments_guard" BEFORE UPDATE OR DELETE ON "payments"
  FOR EACH ROW EXECUTE FUNCTION "posted_documents_guard"();
CREATE TRIGGER "expenses_guard" BEFORE UPDATE OR DELETE ON "expenses"
  FOR EACH ROW EXECUTE FUNCTION "posted_documents_guard"();

CREATE FUNCTION "payment_allocations_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment_allocations is append-only' USING ERRCODE = 'LG008';
END $$;

CREATE TRIGGER "payment_allocations_append_only" BEFORE UPDATE OR DELETE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION "payment_allocations_append_only"();

-- ---------------------------------------------------------------------------
-- 5. amount_paid must always equal the sum of allocations from non-void
--    payments. Checked at COMMIT for every touched invoice or bill.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "assert_amount_paid"(doc_table text, doc_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  stored numeric;
  actual numeric;
  col text := CASE doc_table WHEN 'invoices' THEN 'invoice_id' ELSE 'bill_id' END;
BEGIN
  IF doc_id IS NULL THEN
    RETURN;
  END IF;
  EXECUTE format('SELECT amount_paid FROM %I WHERE id = $1', doc_table) INTO stored USING doc_id;
  IF stored IS NULL THEN
    RETURN; -- draft deleted in the same transaction
  END IF;
  EXECUTE format(
    'SELECT COALESCE(SUM(a.amount), 0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
     WHERE a.%I = $1 AND p.status = ''POSTED''', col)
    INTO actual USING doc_id;
  IF stored <> actual THEN
    RAISE EXCEPTION '%.amount_paid for % is % but live allocations total %', doc_table, doc_id, stored, actual
      USING ERRCODE = 'LG009';
  END IF;
END $$;

CREATE FUNCTION "documents_check_paid"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  r RECORD;
BEGIN
  IF TG_TABLE_NAME IN ('invoices', 'bills') THEN
    PERFORM assert_amount_paid(TG_TABLE_NAME, NEW."id");
  ELSIF TG_TABLE_NAME = 'payment_allocations' THEN
    PERFORM assert_amount_paid('invoices', NEW."invoice_id");
    PERFORM assert_amount_paid('bills', NEW."bill_id");
  ELSIF TG_TABLE_NAME = 'payments' THEN
    FOR r IN SELECT "invoice_id", "bill_id" FROM "payment_allocations" WHERE "payment_id" = NEW."id" LOOP
      PERFORM assert_amount_paid('invoices', r."invoice_id");
      PERFORM assert_amount_paid('bills', r."bill_id");
    END LOOP;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER "invoices_check_paid" AFTER INSERT OR UPDATE OF "amount_paid" ON "invoices"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "documents_check_paid"();
CREATE CONSTRAINT TRIGGER "bills_check_paid" AFTER INSERT OR UPDATE OF "amount_paid" ON "bills"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "documents_check_paid"();
CREATE CONSTRAINT TRIGGER "payment_allocations_check_paid" AFTER INSERT ON "payment_allocations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "documents_check_paid"();
CREATE CONSTRAINT TRIGGER "payments_check_paid" AFTER UPDATE OF "status" ON "payments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "documents_check_paid"();

-- ---------------------------------------------------------------------------
-- 6. Seed tax codes for businesses created before this migration.
--    (New businesses get them in BusinessesService.create.)
-- ---------------------------------------------------------------------------
INSERT INTO "tax_codes" ("id", "business_id", "code", "name", "rate", "sales_account_id", "purchase_account_id", "updated_at")
SELECT gen_random_uuid(), b."id", t.code, t.name, t.rate, vat_out."id", vat_in."id", now()
FROM "businesses" b
JOIN "accounts" vat_out ON vat_out."business_id" = b."id" AND vat_out."subtype" = 'VAT_PAYABLE' AND vat_out."is_system"
LEFT JOIN "accounts" vat_in ON vat_in."business_id" = b."id" AND vat_in."subtype" = 'VAT_RECEIVABLE' AND vat_in."is_system"
CROSS JOIN (VALUES ('VAT18', 'VAT 18%', 0.18), ('ZERO', 'Zero-rated / exempt', 0)) AS t(code, name, rate)
ON CONFLICT ("business_id", "code") DO NOTHING;

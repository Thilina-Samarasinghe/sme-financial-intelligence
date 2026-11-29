-- Data ingestion integrity (ADR 0007). Reuses LG004 (cross-tenant) and LG008 (immutable).

-- ---------------------------------------------------------------------------
-- 1. Row shape
-- ---------------------------------------------------------------------------
ALTER TABLE "bank_import_rows"
  ADD CONSTRAINT "bank_import_rows_amount_chk" CHECK ("amount" <> 0),
  ADD CONSTRAINT "bank_import_rows_decision_chk" CHECK (
    ("decision_type" IS NULL AND "account_id" IS NULL AND "invoice_id" IS NULL AND "bill_id" IS NULL)
    OR ("decision_type" = 'ACCOUNT' AND "account_id" IS NOT NULL AND "invoice_id" IS NULL AND "bill_id" IS NULL)
    OR ("decision_type" = 'INVOICE' AND "invoice_id" IS NOT NULL AND "account_id" IS NULL AND "bill_id" IS NULL)
    OR ("decision_type" = 'BILL' AND "bill_id" IS NOT NULL AND "account_id" IS NULL AND "invoice_id" IS NULL)),
  ADD CONSTRAINT "bank_import_rows_ready_chk" CHECK ("status" NOT IN ('READY', 'POSTED') OR "decision_type" IS NOT NULL),
  ADD CONSTRAINT "bank_import_rows_posted_chk" CHECK (
    ("status" = 'POSTED') = ("posted_entity_id" IS NOT NULL AND "journal_entry_id" IS NOT NULL));

ALTER TABLE "recurring_templates"
  ADD CONSTRAINT "recurring_templates_interval_chk" CHECK ("interval" BETWEEN 1 AND 12),
  ADD CONSTRAINT "recurring_templates_day_chk" CHECK ("day_of_month" IS NULL OR "day_of_month" BETWEEN 1 AND 31),
  ADD CONSTRAINT "recurring_templates_dates_chk" CHECK ("end_date" IS NULL OR "end_date" >= "start_date");

ALTER TABLE "attachments"
  ADD CONSTRAINT "attachments_size_chk" CHECK ("size" > 0 AND "size" <= 10485760);

ALTER TABLE "classification_rules"
  ADD CONSTRAINT "classification_rules_pattern_chk" CHECK (length(trim("pattern")) >= 2);

-- ---------------------------------------------------------------------------
-- 2. Same tenant for references that are not composite foreign keys
-- ---------------------------------------------------------------------------
CREATE FUNCTION "ingestion_check_tenant"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'bank_import_rows' THEN
      PERFORM assert_same_business('accounts', NEW."account_id", NEW."business_id", 'account');
      PERFORM assert_same_business('tax_codes', NEW."tax_code_id", NEW."business_id", 'tax code');
      PERFORM assert_same_business('invoices', NEW."invoice_id", NEW."business_id", 'invoice');
      PERFORM assert_same_business('bills', NEW."bill_id", NEW."business_id", 'bill');
      PERFORM assert_same_business('journal_entries', NEW."journal_entry_id", NEW."business_id", 'journal entry');
    WHEN 'classification_rules' THEN
      PERFORM assert_same_business('tax_codes', NEW."tax_code_id", NEW."business_id", 'tax code');
    WHEN 'recurring_occurrences' THEN
      PERFORM assert_same_business('journal_entries', NEW."journal_entry_id", NEW."business_id", 'journal entry');
      PERFORM assert_same_business('expenses', NEW."expense_id", NEW."business_id", 'expense');
    ELSE
      NULL;
  END CASE;
  RETURN NEW;
END $$;

CREATE TRIGGER "bank_import_rows_check_tenant" BEFORE INSERT OR UPDATE ON "bank_import_rows"
  FOR EACH ROW EXECUTE FUNCTION "ingestion_check_tenant"();
CREATE TRIGGER "classification_rules_check_tenant" BEFORE INSERT OR UPDATE ON "classification_rules"
  FOR EACH ROW EXECUTE FUNCTION "ingestion_check_tenant"();
CREATE TRIGGER "recurring_occurrences_check_tenant" BEFORE INSERT OR UPDATE ON "recurring_occurrences"
  FOR EACH ROW EXECUTE FUNCTION "ingestion_check_tenant"();

-- ---------------------------------------------------------------------------
-- 3. Posted bank rows and recurring occurrences are immutable
-- ---------------------------------------------------------------------------
CREATE FUNCTION "bank_import_rows_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" = 'POSTED' THEN
      RAISE EXCEPTION 'posted bank row % cannot be deleted', OLD."id" USING ERRCODE = 'LG008';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'POSTED' THEN
    RAISE EXCEPTION 'posted bank row % is immutable', OLD."id" USING ERRCODE = 'LG008';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "bank_import_rows_guard" BEFORE UPDATE OR DELETE ON "bank_import_rows"
  FOR EACH ROW EXECUTE FUNCTION "bank_import_rows_guard"();

CREATE FUNCTION "recurring_occurrences_append_only"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'recurring_occurrences is append-only' USING ERRCODE = 'LG008';
END $$;

CREATE TRIGGER "recurring_occurrences_append_only" BEFORE UPDATE OR DELETE ON "recurring_occurrences"
  FOR EACH ROW EXECUTE FUNCTION "recurring_occurrences_append_only"();

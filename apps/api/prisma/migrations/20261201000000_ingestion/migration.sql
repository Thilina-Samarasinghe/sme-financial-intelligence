-- CreateEnum
CREATE TYPE "BankImportStatus" AS ENUM ('NEEDS_MAPPING', 'STAGED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "BankRowStatus" AS ENUM ('PENDING', 'READY', 'DUPLICATE', 'SKIPPED', 'POSTED');

-- CreateEnum
CREATE TYPE "BankDecisionType" AS ENUM ('ACCOUNT', 'INVOICE', 'BILL');

-- CreateEnum
CREATE TYPE "RuleMatch" AS ENUM ('CONTAINS', 'STARTS_WITH', 'EXACT');

-- CreateEnum
CREATE TYPE "RuleDirection" AS ENUM ('IN', 'OUT', 'ANY');

-- CreateEnum
CREATE TYPE "RecurringKind" AS ENUM ('EXPENSE', 'JOURNAL');

-- CreateEnum
CREATE TYPE "RecurringFrequency" AS ENUM ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY');

-- CreateTable
CREATE TABLE "bank_imports" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_hash" TEXT NOT NULL,
    "status" "BankImportStatus" NOT NULL DEFAULT 'STAGED',
    "csv_text" TEXT NOT NULL,
    "headers" JSONB NOT NULL,
    "mapping" JSONB,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "bank_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_import_rows" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_no" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "reference" TEXT,
    "amount" DECIMAL(19,4) NOT NULL,
    "balance" DECIMAL(19,4),
    "fingerprint" TEXT NOT NULL,
    "status" "BankRowStatus" NOT NULL DEFAULT 'PENDING',
    "suggestion" JSONB,
    "decision_type" "BankDecisionType",
    "account_id" UUID,
    "tax_code_id" UUID,
    "invoice_id" UUID,
    "bill_id" UUID,
    "duplicate_reason" TEXT,
    "duplicate_of_row_id" UUID,
    "duplicate_of_entry_id" UUID,
    "posted_entity_type" TEXT,
    "posted_entity_id" UUID,
    "journal_entry_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bank_import_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "classification_rules" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "pattern" TEXT NOT NULL,
    "match_type" "RuleMatch" NOT NULL DEFAULT 'CONTAINS',
    "direction" "RuleDirection" NOT NULL DEFAULT 'ANY',
    "account_id" UUID NOT NULL,
    "tax_code_id" UUID,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "classification_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_templates" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "RecurringKind" NOT NULL,
    "frequency" "RecurringFrequency" NOT NULL,
    "interval" SMALLINT NOT NULL DEFAULT 1,
    "day_of_month" SMALLINT,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "next_run_date" DATE NOT NULL,
    "last_run_date" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "payload" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "recurring_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_occurrences" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "due_date" DATE NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "expense_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recurring_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "uploaded_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bank_imports_business_id_created_at_idx" ON "bank_imports"("business_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "bank_imports_business_id_bank_account_id_file_hash_key" ON "bank_imports"("business_id", "bank_account_id", "file_hash");

-- CreateIndex
CREATE UNIQUE INDEX "bank_imports_id_business_id_key" ON "bank_imports"("id", "business_id");

-- CreateIndex
CREATE INDEX "bank_import_rows_business_id_fingerprint_idx" ON "bank_import_rows"("business_id", "fingerprint");

-- CreateIndex
CREATE INDEX "bank_import_rows_import_id_status_idx" ON "bank_import_rows"("import_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "bank_import_rows_import_id_row_no_key" ON "bank_import_rows"("import_id", "row_no");

-- CreateIndex
CREATE INDEX "classification_rules_business_id_is_active_priority_idx" ON "classification_rules"("business_id", "is_active", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "classification_rules_business_id_pattern_match_type_directi_key" ON "classification_rules"("business_id", "pattern", "match_type", "direction");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_templates_business_id_name_key" ON "recurring_templates"("business_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_templates_id_business_id_key" ON "recurring_templates"("id", "business_id");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_occurrences_template_id_due_date_key" ON "recurring_occurrences"("template_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_storage_key_key" ON "attachments"("storage_key");

-- CreateIndex
CREATE INDEX "attachments_business_id_entity_type_entity_id_idx" ON "attachments"("business_id", "entity_type", "entity_id");

-- AddForeignKey
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_imports" ADD CONSTRAINT "bank_imports_bank_account_id_business_id_fkey" FOREIGN KEY ("bank_account_id", "business_id") REFERENCES "accounts"("id", "business_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_import_rows" ADD CONSTRAINT "bank_import_rows_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_import_rows" ADD CONSTRAINT "bank_import_rows_import_id_business_id_fkey" FOREIGN KEY ("import_id", "business_id") REFERENCES "bank_imports"("id", "business_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "classification_rules" ADD CONSTRAINT "classification_rules_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "classification_rules" ADD CONSTRAINT "classification_rules_account_id_business_id_fkey" FOREIGN KEY ("account_id", "business_id") REFERENCES "accounts"("id", "business_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_templates" ADD CONSTRAINT "recurring_templates_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_occurrences" ADD CONSTRAINT "recurring_occurrences_template_id_business_id_fkey" FOREIGN KEY ("template_id", "business_id") REFERENCES "recurring_templates"("id", "business_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


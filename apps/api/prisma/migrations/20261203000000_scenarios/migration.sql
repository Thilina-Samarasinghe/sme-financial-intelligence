-- CreateTable
CREATE TABLE "scenarios" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "adjustments" JSONB NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "scenarios_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "scenarios_business_id_updated_at_idx" ON "scenarios"("business_id", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "scenarios_business_id_name_key" ON "scenarios"("business_id", "name");

-- AddForeignKey
ALTER TABLE "scenarios" ADD CONSTRAINT "scenarios_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Names are what owners see in the list.
ALTER TABLE "scenarios" ADD CONSTRAINT "scenarios_name_chk" CHECK (length(btrim("name")) BETWEEN 1 AND 80);

-- Intelligence tables: value constraints (ADR 0008).
ALTER TABLE "alerts"
  ADD CONSTRAINT "alerts_type_chk" CHECK ("type" IN ('ANOMALY', 'CASH_SHORTFALL')),
  ADD CONSTRAINT "alerts_severity_chk" CHECK ("severity" IN ('info', 'warning', 'critical')),
  ADD CONSTRAINT "alerts_review_chk" CHECK ("status" = 'OPEN' OR "reviewed_at" IS NOT NULL OR "reviewed_by_id" IS NULL);

ALTER TABLE "jobs"
  ADD CONSTRAINT "jobs_attempts_chk" CHECK ("attempts" >= 0 AND "max_attempts" BETWEEN 1 AND 10),
  ADD CONSTRAINT "jobs_finished_chk" CHECK ("status" NOT IN ('SUCCEEDED', 'FAILED') OR "finished_at" IS NOT NULL);

ALTER TABLE "financial_forecasts"
  ADD CONSTRAINT "financial_forecasts_horizon_chk" CHECK ("horizon_days" BETWEEN 7 AND 180);

ALTER TABLE "health_scores"
  ADD CONSTRAINT "health_scores_score_chk" CHECK ("score" BETWEEN 0 AND 100);

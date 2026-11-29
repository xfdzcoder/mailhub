-- Inactive additive journal foundation. No attachment/file publication or backfill.
BEGIN;
ALTER TABLE "attachment_storage_reservations"
  ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'CREATE',
  ADD COLUMN "target_attachment_id" UUID,
  ADD COLUMN "repair_snapshot" JSONB,
  ADD CONSTRAINT "attachment_storage_reservations_purpose_check"
    CHECK ("purpose" IN ('CREATE', 'REPAIR')),
  ADD CONSTRAINT "attachment_storage_reservations_repair_metadata_check"
    CHECK (
      ("purpose" = 'CREATE' AND "target_attachment_id" IS NULL AND "repair_snapshot" IS NULL)
      OR
      ("purpose" = 'REPAIR' AND "target_attachment_id" IS NOT NULL
        AND "repair_snapshot" IS NOT NULL AND jsonb_typeof("repair_snapshot") = 'object')
    );
-- Target UUID is retained evidence: deliberately no attachment/account FK.
CREATE INDEX "attachment_storage_reservations_target_purpose_state_idx"
  ON "attachment_storage_reservations" ("target_attachment_id", "purpose", "state");
COMMIT;

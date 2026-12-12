CREATE TYPE "JobSource" AS ENUM ('ADZUNA', 'ARBEITNOW', 'REMOTEOK');
CREATE TYPE "JobTrackingStatus" AS ENUM ('SAVED', 'APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED');

CREATE TABLE "user_jobs" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "source" "JobSource" NOT NULL,
  "external_id" VARCHAR(200) NOT NULL,
  "snapshot" JSONB NOT NULL,
  "status" "JobTrackingStatus" NOT NULL DEFAULT 'SAVED',
  "notes" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "user_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "user_jobs_snapshot_is_object" CHECK (jsonb_typeof("snapshot") = 'object'),
  CONSTRAINT "user_jobs_notes_length" CHECK (length("notes") <= 4000),
  CONSTRAINT "user_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "user_jobs_user_id_source_external_id_key" ON "user_jobs"("user_id", "source", "external_id");
CREATE INDEX "user_jobs_user_id_status_updated_at_idx" ON "user_jobs"("user_id", "status", "updated_at" DESC);

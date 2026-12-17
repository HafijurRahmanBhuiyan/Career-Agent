CREATE TYPE "LinkedInPostStatus" AS ENUM ('DRAFT', 'APPROVED', 'PUBLISHING', 'PUBLISHED', 'FAILED');

ALTER TYPE "AuditAction" ADD VALUE 'LINKEDIN_POST_APPROVED';
ALTER TYPE "AuditAction" ADD VALUE 'LINKEDIN_POST_PUBLISHED';
ALTER TYPE "AuditAction" ADD VALUE 'LINKEDIN_POST_PUBLISH_FAILED';

CREATE TABLE "linkedin_posts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "content" TEXT NOT NULL,
    "content_hash" VARCHAR(64) NOT NULL,
    "status" "LinkedInPostStatus" NOT NULL DEFAULT 'DRAFT',
    "approved_hash" VARCHAR(64),
    "approved_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "linkedin_post_urn" VARCHAR(200),
    "error_code" VARCHAR(40),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "linkedin_posts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "linkedin_posts_content_length" CHECK (char_length("content") BETWEEN 1 AND 3000),
    CONSTRAINT "linkedin_posts_version_positive" CHECK ("version" >= 1),
    CONSTRAINT "linkedin_posts_approval_consistent" CHECK ("status" NOT IN ('APPROVED', 'PUBLISHING') OR "approved_hash" IS NOT NULL),
    CONSTRAINT "linkedin_posts_published_has_urn" CHECK ("status" <> 'PUBLISHED' OR "linkedin_post_urn" IS NOT NULL),
    CONSTRAINT "linkedin_posts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "linkedin_posts_user_id_updated_at_idx" ON "linkedin_posts"("user_id", "updated_at" DESC);
CREATE INDEX "linkedin_posts_user_id_status_idx" ON "linkedin_posts"("user_id", "status");

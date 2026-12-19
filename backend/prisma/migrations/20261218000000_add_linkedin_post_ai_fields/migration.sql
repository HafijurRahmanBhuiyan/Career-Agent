ALTER TABLE "linkedin_posts"
  ADD COLUMN "ai_generated" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "source_repo_id" UUID;

ALTER TABLE "linkedin_posts"
  ADD CONSTRAINT "linkedin_posts_source_repo_id_fkey"
  FOREIGN KEY ("source_repo_id") REFERENCES "github_repos"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "linkedin_posts_user_id_source_repo_id_idx"
  ON "linkedin_posts"("user_id", "source_repo_id");

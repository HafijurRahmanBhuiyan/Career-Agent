CREATE TYPE "TaskType" AS ENUM ('REPO_ANALYSIS');
CREATE TYPE "TaskStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

CREATE TABLE "task_runs" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "type" "TaskType" NOT NULL,
  "status" "TaskStatus" NOT NULL DEFAULT 'QUEUED',
  "progress" INTEGER NOT NULL DEFAULT 0,
  "ref_id" UUID,
  "error_code" VARCHAR(40),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "started_at" TIMESTAMPTZ(3),
  "finished_at" TIMESTAMPTZ(3),
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "task_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "task_runs_progress_range" CHECK ("progress" >= 0 AND "progress" <= 100),
  CONSTRAINT "task_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "task_runs_user_id_created_at_idx" ON "task_runs"("user_id", "created_at" DESC);
CREATE INDEX "task_runs_user_id_type_status_idx" ON "task_runs"("user_id", "type", "status");

CREATE TABLE "repo_analyses" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "repo_id" UUID NOT NULL,
  "head_sha" VARCHAR(64) NOT NULL,
  "result" JSONB NOT NULL,
  "languages" JSONB NOT NULL,
  "provider_kind" "AiProviderKind" NOT NULL,
  "model" VARCHAR(120) NOT NULL,
  "files_read" INTEGER NOT NULL,
  "truncated" BOOLEAN NOT NULL DEFAULT false,
  "analyzed_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "repo_analyses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "repo_analyses_result_is_object" CHECK (jsonb_typeof("result") = 'object'),
  CONSTRAINT "repo_analyses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "repo_analyses_repo_id_fkey" FOREIGN KEY ("repo_id") REFERENCES "github_repos"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "repo_analyses_repo_id_key" ON "repo_analyses"("repo_id");

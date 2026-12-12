ALTER TYPE "AuditAction" ADD VALUE 'INTEGRATION_CONNECTED';
ALTER TYPE "AuditAction" ADD VALUE 'INTEGRATION_DISCONNECTED';

CREATE TYPE "OAuthProvider" AS ENUM ('GITHUB', 'LINKEDIN', 'GMAIL');
CREATE TYPE "OAuthConnectionStatus" AS ENUM ('ACTIVE', 'NEEDS_REAUTH');

CREATE TABLE "oauth_connections" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "provider" "OAuthProvider" NOT NULL,
  "provider_account_id" VARCHAR(100) NOT NULL,
  "provider_login" VARCHAR(100) NOT NULL,
  "avatar_url" VARCHAR(500),
  "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "access_token_enc" TEXT NOT NULL,
  "refresh_token_enc" TEXT,
  "access_expires_at" TIMESTAMPTZ(3),
  "status" "OAuthConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
  "last_used_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "oauth_connections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "oauth_connections_login_not_blank" CHECK (length(btrim("provider_login")) > 0),
  CONSTRAINT "oauth_connections_token_not_blank" CHECK (length(btrim("access_token_enc")) > 0),
  CONSTRAINT "oauth_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "oauth_connections_user_id_provider_key" ON "oauth_connections"("user_id", "provider");
CREATE UNIQUE INDEX "oauth_connections_provider_provider_account_id_key" ON "oauth_connections"("provider", "provider_account_id");

CREATE TABLE "github_repos" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "connection_id" UUID NOT NULL,
  "github_repo_id" BIGINT NOT NULL,
  "full_name" VARCHAR(200) NOT NULL,
  "name" VARCHAR(100) NOT NULL,
  "description" VARCHAR(500),
  "html_url" VARCHAR(500) NOT NULL,
  "language" VARCHAR(60),
  "stars" INTEGER NOT NULL,
  "forks" INTEGER NOT NULL,
  "topics" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "is_fork" BOOLEAN NOT NULL,
  "is_archived" BOOLEAN NOT NULL,
  "pushed_at" TIMESTAMPTZ(3),
  "selected" BOOLEAN NOT NULL DEFAULT false,
  "selected_at" TIMESTAMPTZ(3),
  "synced_at" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "github_repos_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "github_repos_counts_non_negative" CHECK ("stars" >= 0 AND "forks" >= 0),
  CONSTRAINT "github_repos_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "github_repos_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "oauth_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "github_repos_user_id_github_repo_id_key" ON "github_repos"("user_id", "github_repo_id");
CREATE INDEX "github_repos_user_id_selected_idx" ON "github_repos"("user_id", "selected");

-- CreateEnum
CREATE TYPE "AiProviderKind" AS ENUM ('OPENAI', 'ANTHROPIC', 'GOOGLE_GEMINI', 'GROQ', 'MISTRAL', 'CEREBRAS', 'CUSTOM_OPENAI_COMPATIBLE');

-- CreateEnum
CREATE TYPE "AiProviderStatus" AS ENUM ('UNKNOWN', 'OK', 'ERROR');

-- CreateTable
CREATE TABLE "ai_provider_configs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "AiProviderKind" NOT NULL,
    "display_name" VARCHAR(80) NOT NULL,
    "base_url" VARCHAR(500),
    "model" VARCHAR(120),
    "api_key_enc" TEXT,
    "key_last4" VARCHAR(4),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL,
    "status" "AiProviderStatus" NOT NULL DEFAULT 'UNKNOWN',
    "last_error_code" VARCHAR(40),
    "last_checked_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_provider_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage_records" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "provider_config_id" UUID,
    "provider_kind" "AiProviderKind" NOT NULL,
    "model" VARCHAR(120) NOT NULL,
    "feature" VARCHAR(40) NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "tokens_estimated" BOOLEAN NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "success" BOOLEAN NOT NULL,
    "error_code" VARCHAR(40),
    "request_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_provider_configs_user_id_priority_idx" ON "ai_provider_configs"("user_id", "priority");

-- CreateIndex
CREATE INDEX "ai_usage_records_user_id_created_at_idx" ON "ai_usage_records"("user_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "ai_provider_configs" ADD CONSTRAINT "ai_provider_configs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_records" ADD CONSTRAINT "ai_usage_records_provider_config_id_fkey" FOREIGN KEY ("provider_config_id") REFERENCES "ai_provider_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Hand-added: rules Prisma cannot express in schema.prisma

-- One config per built-in provider kind per user (custom providers may repeat)
CREATE UNIQUE INDEX "ai_provider_configs_user_builtin_kind_key"
  ON "ai_provider_configs" ("user_id", "kind")
  WHERE "kind" <> 'CUSTOM_OPENAI_COMPATIBLE';

-- Provider display names are unique per user, ignoring case
CREATE UNIQUE INDEX "ai_provider_configs_user_lower_name_key"
  ON "ai_provider_configs" ("user_id", lower("display_name"));

ALTER TABLE "ai_provider_configs"
  ADD CONSTRAINT "ai_provider_name_not_blank" CHECK (length(btrim("display_name")) > 0),
  ADD CONSTRAINT "ai_provider_version_positive" CHECK ("version" >= 1),
  ADD CONSTRAINT "ai_provider_custom_needs_url" CHECK ("kind" <> 'CUSTOM_OPENAI_COMPATIBLE' OR ("base_url" IS NOT NULL AND length(btrim("base_url")) > 0));

ALTER TABLE "ai_usage_records"
  ADD CONSTRAINT "ai_usage_non_negative" CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0 AND "latency_ms" >= 0);

-- CreateEnum
CREATE TYPE "EmailCategory" AS ENUM ('INTERVIEW', 'ASSESSMENT', 'OFFER', 'APPLICATION_UPDATE', 'REJECTION', 'OTHER_CAREER');

-- AlterEnum
ALTER TYPE "TaskType" ADD VALUE 'GMAIL_SYNC';

-- CreateTable
CREATE TABLE "email_sync_states" (
    "connection_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "history_id" VARCHAR(32),
    "initial_sync_at" TIMESTAMPTZ(3),
    "last_synced_at" TIMESTAMPTZ(3),
    "last_error_code" VARCHAR(40),
    "ai_consent_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "email_sync_states_pkey" PRIMARY KEY ("connection_id")
);

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "connection_id" UUID NOT NULL,
    "gmail_message_id" VARCHAR(64) NOT NULL,
    "thread_id" VARCHAR(64) NOT NULL,
    "from_name" VARCHAR(200),
    "from_address" VARCHAR(320) NOT NULL,
    "subject" VARCHAR(500) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "category" "EmailCategory" NOT NULL,
    "company" VARCHAR(200),
    "summary" VARCHAR(600) NOT NULL,
    "important_dates" JSONB NOT NULL,
    "action_required" BOOLEAN NOT NULL,
    "action_text" VARCHAR(300),
    "handled" BOOLEAN NOT NULL DEFAULT false,
    "provider_kind" "AiProviderKind" NOT NULL,
    "model" VARCHAR(120) NOT NULL,
    "classified_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "email_messages_important_dates_is_array" CHECK (jsonb_typeof("important_dates") = 'array'),
    CONSTRAINT "email_messages_summary_not_blank" CHECK (length(btrim("summary")) > 0)
);

-- CreateIndex
CREATE INDEX "email_sync_states_user_id_idx" ON "email_sync_states"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_connection_id_gmail_message_id_key" ON "email_messages"("connection_id", "gmail_message_id");

-- CreateIndex
CREATE INDEX "email_messages_user_id_received_at_idx" ON "email_messages"("user_id", "received_at" DESC);

-- CreateIndex
CREATE INDEX "email_messages_user_id_category_received_at_idx" ON "email_messages"("user_id", "category", "received_at" DESC);

-- CreateIndex
CREATE INDEX "email_messages_user_id_action_required_handled_received_at_idx" ON "email_messages"("user_id", "action_required", "handled", "received_at" DESC);

-- AddForeignKey
ALTER TABLE "email_sync_states" ADD CONSTRAINT "email_sync_states_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "oauth_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_sync_states" ADD CONSTRAINT "email_sync_states_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_connection_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "oauth_connections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

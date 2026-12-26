CREATE TYPE "AssistantRole" AS ENUM ('USER', 'ASSISTANT');

CREATE TABLE "assistant_conversations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "last_message_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assistant_conversations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "assistant_conversations_title_not_blank" CHECK (length(btrim("title")) > 0)
);

CREATE TABLE "assistant_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" "AssistantRole" NOT NULL,
    "content" TEXT NOT NULL,
    "tools_used" JSONB NOT NULL,
    "proposed_actions" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assistant_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "assistant_messages_content_length" CHECK (char_length("content") BETWEEN 1 AND 8000),
    CONSTRAINT "assistant_messages_tools_used_is_array" CHECK (jsonb_typeof("tools_used") = 'array'),
    CONSTRAINT "assistant_messages_actions_is_array" CHECK (jsonb_typeof("proposed_actions") = 'array')
);

CREATE TABLE "assistant_settings" (
    "user_id" UUID NOT NULL,
    "career_goal" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "assistant_settings_pkey" PRIMARY KEY ("user_id")
);

CREATE INDEX "assistant_conversations_user_id_last_message_at_idx" ON "assistant_conversations"("user_id", "last_message_at" DESC);
CREATE INDEX "assistant_messages_conversation_id_created_at_idx" ON "assistant_messages"("conversation_id", "created_at");
CREATE INDEX "assistant_messages_user_id_created_at_idx" ON "assistant_messages"("user_id", "created_at");

ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "assistant_settings" ADD CONSTRAINT "assistant_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

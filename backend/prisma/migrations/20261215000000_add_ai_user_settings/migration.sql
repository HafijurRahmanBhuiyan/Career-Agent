CREATE TABLE "ai_user_settings" (
    "user_id" UUID NOT NULL,
    "daily_token_limit" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_user_settings_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "ai_user_settings_daily_limit_range" CHECK ("daily_token_limit" IS NULL OR "daily_token_limit" BETWEEN 1000 AND 100000000)
);

ALTER TABLE "ai_user_settings" ADD CONSTRAINT "ai_user_settings_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

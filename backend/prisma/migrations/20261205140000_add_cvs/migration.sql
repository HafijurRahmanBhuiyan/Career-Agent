CREATE TABLE "cvs" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "background" "ProfileBackground" NOT NULL,
    "template_key" VARCHAR(40) NOT NULL DEFAULT 'classic',
    "hidden_sections" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "target_job" TEXT NOT NULL DEFAULT '',
    "content" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "cvs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cvs_title_not_blank" CHECK (length(btrim("title")) > 0),
    CONSTRAINT "cvs_version_positive" CHECK ("version" >= 1),
    CONSTRAINT "cvs_content_is_object" CHECK (jsonb_typeof("content") = 'object')
);

CREATE INDEX "cvs_user_id_updated_at_idx" ON "cvs"("user_id", "updated_at" DESC);

ALTER TABLE "cvs"
ADD CONSTRAINT "cvs_user_id_fkey"
FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

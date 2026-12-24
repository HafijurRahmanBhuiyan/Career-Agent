ALTER TABLE "email_sync_states"
    ADD COLUMN "last_added" INTEGER,
    ADD COLUMN "last_failed" INTEGER,
    ADD COLUMN "last_skipped" INTEGER,
    ADD CONSTRAINT "email_sync_states_counts_non_negative"
        CHECK (
            ("last_added" IS NULL OR "last_added" >= 0)
            AND ("last_failed" IS NULL OR "last_failed" >= 0)
            AND ("last_skipped" IS NULL OR "last_skipped" >= 0)
        );

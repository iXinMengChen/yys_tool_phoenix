BEGIN;

-- Use Beijing wall-clock defaults regardless of the database session timezone.
ALTER TABLE "DesktopRelease" ALTER COLUMN "publishedAt" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);
ALTER TABLE "AccountSnapshot" ALTER COLUMN "cachedAt" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);
ALTER TABLE "ProductSummary" ALTER COLUMN "uploadedAt" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);
ALTER TABLE "heroes" ALTER COLUMN "updated_at" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);
ALTER TABLE "relic_suits" ALTER COLUMN "updated_at" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);
ALTER TABLE "cbg_game_auto_config" ALTER COLUMN "synced_at" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP),
    ALTER COLUMN "updated_at" SET DEFAULT timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);

-- Existing clock values are UTC. Shift expiry and event columns together.
UPDATE "DesktopRelease" SET "publishedAt" = "publishedAt" + INTERVAL '8 hours';
UPDATE "AccountSnapshot" SET "cachedAt" = "cachedAt" + INTERVAL '8 hours', "expiresAt" = "expiresAt" + INTERVAL '8 hours';
UPDATE "ProductSummary" SET "uploadedAt" = "uploadedAt" + INTERVAL '8 hours', "expiresAt" = "expiresAt" + INTERVAL '8 hours';
UPDATE "heroes" SET "updated_at" = "updated_at" + INTERVAL '8 hours';
UPDATE "relic_suits" SET "updated_at" = "updated_at" + INTERVAL '8 hours';
UPDATE "cbg_game_auto_config" SET "synced_at" = "synced_at" + INTERVAL '8 hours', "updated_at" = "updated_at" + INTERVAL '8 hours';

-- Replace Prisma's UTC @updatedAt for all catalog writers, including the importer.
CREATE FUNCTION "set_beijing_updated_at"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.updated_at := timezone('Asia/Shanghai'::text, CURRENT_TIMESTAMP);
    RETURN NEW;
END;
$$;

CREATE TRIGGER "set_beijing_updated_at" BEFORE UPDATE ON "heroes" FOR EACH ROW EXECUTE FUNCTION "set_beijing_updated_at"();
CREATE TRIGGER "set_beijing_updated_at" BEFORE UPDATE ON "relic_suits" FOR EACH ROW EXECUTE FUNCTION "set_beijing_updated_at"();
CREATE TRIGGER "set_beijing_updated_at" BEFORE UPDATE ON "cbg_game_auto_config" FOR EACH ROW EXECUTE FUNCTION "set_beijing_updated_at"();

COMMIT;

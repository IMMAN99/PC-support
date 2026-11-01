-- Part S (portal search), spec §3-§5. Columns and indexes match schema.prisma; the extension, functions and
-- triggers exist only here. searchText is written only by these triggers, never by the application.

-- pg_trgm is a trusted extension (PostgreSQL >= 13): the database owner can enable it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- AlterTable
ALTER TABLE "service_request" ADD COLUMN     "searchText" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "user" ADD COLUMN     "searchText" TEXT NOT NULL DEFAULT '';

-- §3 normalisation. Must equal searchKey() in backend/src/search/normalize.ts (tools/fixtures/search-normalisation.json).
-- Order: remove zero-width, map letters and digits, remove diacritics and tatweel, ASCII-only lower-case
-- (never lower(): it depends on the locale), collapse the 25 whitespace characters (never [[:space:]]), trim.
CREATE FUNCTION search_key(s text) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
  s := regexp_replace(s, E'[\\u200B\\u200C\\uFEFF]', '', 'g');
  s := translate(s, E'يكة۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩',
                    E'یکه01234567890123456789');
  s := regexp_replace(s, E'[\\u064B-\\u065F\\u0640]', '', 'g');
  s := translate(s, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
  s := regexp_replace(s, E'[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000]+', ' ', 'g');
  RETURN btrim(s, ' ');
END $$;

-- The searchText of one row. Fields are joined with one space (concat_ws skips NULLs), then normalised (§3 "‖").
CREATE FUNCTION user_search_key(u "user") RETURNS text LANGUAGE sql STABLE AS $$
  SELECT search_key(concat_ws(' ', u.name, u.email, u.username, u."displayUsername", u."phoneNumber",
                              regexp_replace(search_key(u."phoneNumber"), '[^0-9]', '', 'g')))
$$;

-- After retention erasure only the code stays findable, whatever the customer link (§4).
CREATE FUNCTION service_request_search_key(r service_request) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN r."personalDataErasedAt" IS NOT NULL THEN search_key(r.code)
         ELSE search_key(concat_ws(' ', r.code, r."customerName", r."customerPhone",
                                   regexp_replace(search_key(r."customerPhone"), '[^0-9]', '', 'g'),
                                   (SELECT u.username FROM "user" u WHERE u.id = r."customerId")))
         END
$$;

CREATE FUNCTION user_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchText" := user_search_key(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER user_search_text BEFORE INSERT OR UPDATE OF name, email, username, "displayUsername", "phoneNumber"
  ON "user" FOR EACH ROW EXECUTE FUNCTION user_search_text();

-- Also fires on the foreign key's SET NULL when the customer is deleted, so the username leaves at once.
CREATE FUNCTION service_request_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchText" := service_request_search_key(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER service_request_search_text BEFORE INSERT OR UPDATE OF code, "customerName", "customerPhone", "customerId", "personalDataErasedAt"
  ON service_request FOR EACH ROW EXECUTE FUNCTION service_request_search_text();

-- A username change updates that customer's requests in the same transaction (uses service_request_customerId_idx).
-- Erased requests stay code-only.
CREATE FUNCTION user_username_cascade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE service_request r SET "searchText" = service_request_search_key(r)
   WHERE r."customerId" = NEW.id AND r."personalDataErasedAt" IS NULL;
  RETURN NULL;
END $$;

CREATE TRIGGER user_username_cascade AFTER UPDATE OF username
  ON "user" FOR EACH ROW EXECUTE FUNCTION user_username_cascade();

-- Back-fill existing rows (setting searchText alone does not fire the triggers above).
UPDATE "user" u SET "searchText" = user_search_key(u);
UPDATE service_request r SET "searchText" = service_request_search_key(r);

-- CreateIndex
CREATE INDEX "service_request_searchText_trgm" ON "service_request" USING GIN ("searchText" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "user_searchText_trgm" ON "user" USING GIN ("searchText" gin_trgm_ops);

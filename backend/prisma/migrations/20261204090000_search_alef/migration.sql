-- Search: آ, أ and إ fold to ا, so «صفحه ابی» finds «صفحهٔ آبی» (troubleshoot portal #9). Must equal searchKey() in
-- backend/src/search/normalize.ts and the portal copy (tools/fixtures/search-normalisation.json pins all three).
CREATE OR REPLACE FUNCTION search_key(s text) RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
  s := regexp_replace(s, E'[\\u200B\\u200C\\uFEFF]', '', 'g');
  s := translate(s, E'يكةآأإ۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩',
                    E'یکهااا01234567890123456789');
  s := regexp_replace(s, E'[\\u064B-\\u065F\\u0640]', '', 'g');
  s := translate(s, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
  s := regexp_replace(s, E'[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000]+', ' ', 'g');
  RETURN btrim(s, ' ');
END $$;

-- Re-key existing rows (setting searchText alone does not fire the triggers).
UPDATE "user" u SET "searchText" = user_search_key(u);
UPDATE service_request r SET "searchText" = service_request_search_key(r);

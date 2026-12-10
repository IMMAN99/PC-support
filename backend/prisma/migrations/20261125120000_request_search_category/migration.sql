-- Admin request search by problem type: a request's searchText also holds its category, description and the assigned
-- technician's name. Same normalisation (search_key) and same rule as Part S: written only by these triggers.

-- Order: code, customer name, mobile (+ digits), customer username, category, description, technician name.
-- After retention erasure only code, category and technician name stay findable (no customer data, no description).
CREATE OR REPLACE FUNCTION service_request_search_key(r service_request) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN r."personalDataErasedAt" IS NOT NULL
         THEN search_key(concat_ws(' ', r.code, r.category, (SELECT u.name FROM "user" u WHERE u.id = r."assigneeId")))
         ELSE search_key(concat_ws(' ', r.code, r."customerName", r."customerPhone",
                                   regexp_replace(search_key(r."customerPhone"), '[^0-9]', '', 'g'),
                                   (SELECT u.username FROM "user" u WHERE u.id = r."customerId"),
                                   r.category, r.description,
                                   (SELECT u.name FROM "user" u WHERE u.id = r."assigneeId")))
         END
$$;

DROP TRIGGER service_request_search_text ON service_request;
CREATE TRIGGER service_request_search_text BEFORE INSERT OR UPDATE OF code, "customerName", "customerPhone", "customerId", "personalDataErasedAt", category, description, "assigneeId"
  ON service_request FOR EACH ROW EXECUTE FUNCTION service_request_search_text();

-- A technician's name change updates the requests assigned to them (uses service_request_assigneeId_idx), erased ones too.
CREATE FUNCTION user_name_cascade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE service_request r SET "searchText" = service_request_search_key(r) WHERE r."assigneeId" = NEW.id;
  RETURN NULL;
END $$;

CREATE TRIGGER user_name_cascade AFTER UPDATE OF name
  ON "user" FOR EACH ROW EXECUTE FUNCTION user_name_cascade();

-- Back-fill existing rows (setting searchText alone does not fire the triggers above).
UPDATE service_request r SET "searchText" = service_request_search_key(r);

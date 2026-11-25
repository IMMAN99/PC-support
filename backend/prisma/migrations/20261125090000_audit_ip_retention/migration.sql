-- Retention: the only UPDATE audit_log accepts is clearing the IP (non-NULL -> NULL, all else unchanged).
-- DELETE and TRUNCATE stay refused; the existing triggers keep calling this function.
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.ip IS NOT NULL AND NEW.ip IS NULL
     AND (to_jsonb(NEW) - 'ip') = (to_jsonb(OLD) - 'ip') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

-- Emails and mobile numbers in details are stored masked: 0912***6789, +989***6789, a***@example.com.
-- Latin or Persian digits. Letters/digits next to a number block the match (ids are not numbers).
CREATE FUNCTION audit_log_mask_contacts() RETURNS trigger AS $$
DECLARE t text := NEW.details::text;
BEGIN
  t := regexp_replace(t, '(?<![0-9a-zA-Z۰-۹])([0۰][9۹][0-9۰-۹]{2})[0-9۰-۹]{3}([0-9۰-۹]{4})(?![0-9a-zA-Z۰-۹])', '\1***\2', 'g');
  t := regexp_replace(t, '(?<![0-9a-zA-Z۰-۹])(\+?[9۹][8۸][9۹])[0-9۰-۹]{5}([0-9۰-۹]{4})(?![0-9a-zA-Z۰-۹])', '\1***\2', 'g');
  t := regexp_replace(t, '([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})', '\1***@\2', 'g');
  NEW.details := t::jsonb;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_mask_contacts
  BEFORE INSERT ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION audit_log_mask_contacts();

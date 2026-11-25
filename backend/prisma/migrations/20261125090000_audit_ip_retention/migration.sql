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

-- Emails and mobile numbers in details are stored masked: first 4 characters + *** + last 4 for mobiles
-- (0912***6789, +989***6789, 9891***6789; Latin or Persian digits), first character + ***@domain for emails.
-- Only JSON string values are rewritten (never keys, numbers, booleans). Letters/digits next to a number block the match
-- (ids are not numbers). Known gap: emails with non-ASCII domains are not masked.
CREATE FUNCTION audit_mask_text(t text) RETURNS text AS $$
BEGIN
  t := regexp_replace(t, '(?<![0-9a-zA-Z۰-۹])([0۰][9۹][0-9۰-۹]{2})[0-9۰-۹]{3}([0-9۰-۹]{4})(?![0-9a-zA-Z۰-۹])', '\1***\2', 'g');
  t := regexp_replace(t, '(?<![0-9a-zA-Z۰-۹])(\+[9۹][8۸][9۹])[0-9۰-۹]{5}([0-9۰-۹]{4})(?![0-9a-zA-Z۰-۹])', '\1***\2', 'g');
  t := regexp_replace(t, '(?<![0-9a-zA-Z۰-۹])([9۹][8۸][9۹][0-9۰-۹])[0-9۰-۹]{4}([0-9۰-۹]{4})(?![0-9a-zA-Z۰-۹])', '\1***\2', 'g');
  RETURN regexp_replace(t, '([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})', '\1***@\2', 'g');
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE FUNCTION audit_mask_json(j jsonb) RETURNS jsonb AS $$
BEGIN
  RETURN CASE jsonb_typeof(j)
    WHEN 'string' THEN to_jsonb(audit_mask_text(j #>> '{}'))
    WHEN 'object' THEN COALESCE((SELECT jsonb_object_agg(k, audit_mask_json(v)) FROM jsonb_each(j) AS e(k, v)), '{}'::jsonb)
    WHEN 'array' THEN COALESCE((SELECT jsonb_agg(audit_mask_json(v) ORDER BY ord) FROM jsonb_array_elements(j) WITH ORDINALITY AS a(v, ord)), '[]'::jsonb)
    ELSE j
  END;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE FUNCTION audit_log_mask_contacts() RETURNS trigger AS $$
BEGIN
  NEW.details := audit_mask_json(NEW.details);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_log_mask_contacts
  BEFORE INSERT ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION audit_log_mask_contacts();

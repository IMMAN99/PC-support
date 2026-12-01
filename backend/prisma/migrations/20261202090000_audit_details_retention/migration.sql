-- Retention: audit_log accepts exactly these UPDATEs: clear the IP (non-NULL -> NULL) and/or clear details
-- (non-empty -> '{}'); at least one of them must change and nothing else may. DELETE and TRUNCATE stay refused.
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'ip' - 'details') = (to_jsonb(OLD) - 'ip' - 'details')
     AND (NEW.ip IS NOT DISTINCT FROM OLD.ip OR (OLD.ip IS NOT NULL AND NEW.ip IS NULL))
     AND (NEW.details = OLD.details OR (OLD.details <> '{}'::jsonb AND NEW.details = '{}'::jsonb))
     AND (NEW.ip IS DISTINCT FROM OLD.ip OR NEW.details <> OLD.details) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

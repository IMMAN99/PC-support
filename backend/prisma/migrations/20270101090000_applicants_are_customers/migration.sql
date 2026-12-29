-- An applicant stays a customer until approval (claude/Poshtiban_PC_First_Sign_In_And_Join_Design.md). Approved, suspended and stopped technicians keep their role,
-- and so does an account whose email was never confirmed: the 90-day clean-up removes that one.
WITH changed AS (
  UPDATE "user" u SET role = 'customer' FROM technician_application a
  WHERE a."userId" = u.id AND u.role = 'technician' AND u."emailVerified" AND a.status::text NOT IN ('approved', 'suspended', 'revoked')
    AND NOT EXISTS (SELECT 1 FROM audit_log l WHERE l.action = 'application.approved' AND l.target = u.id)
  RETURNING u.id
), closed AS (
  -- a customer changes the name in the account: an old request must not overwrite it later (its file has no row then, and the sweep removes it)
  UPDATE change_request SET status = 'withdrawn', "storedName" = NULL, "decidedAt" = now() WHERE status = 'open' AND "userId" IN (SELECT id FROM changed)
)
-- the 12-month clean-up finds inactive customers by this row
INSERT INTO customer_profile ("userId", "updatedAt") SELECT id, now() FROM changed ON CONFLICT DO NOTHING;

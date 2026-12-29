-- An applicant stays a customer until approval (claude/Poshtiban_PC_First_Sign_In_And_Join_Design.md). Approved, suspended and stopped technicians keep their role,
-- and so does an account whose email was never confirmed: the 90-day clean-up removes that one.
UPDATE "user" u SET role = 'customer' FROM technician_application a
WHERE a."userId" = u.id AND u.role = 'technician' AND u."emailVerified" AND a.status::text NOT IN ('approved', 'suspended', 'revoked')
  AND NOT EXISTS (SELECT 1 FROM audit_log l WHERE l.action = 'application.approved' AND l.target = u.id);

-- The SMS daily cap (count of one action over 24 hours) and the per-address limit for new numbers.
CREATE INDEX "audit_log_action_createdAt_idx" ON "audit_log"("action", "createdAt");
CREATE INDEX "audit_log_action_ip_createdAt_idx" ON "audit_log"("action", "ip", "createdAt");

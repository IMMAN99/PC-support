-- C-17: the SMS code limit and the admin audit search filter on action/target/createdAt; only additive indexes.
CREATE INDEX "audit_log_action_target_createdAt_idx" ON "audit_log"("action", "target", "createdAt");
CREATE INDEX "audit_log_target_idx" ON "audit_log"("target");

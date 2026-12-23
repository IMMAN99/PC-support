-- Two indexes, no data change: the daily expiry reads by date, a wallet reads its lines newest first.
CREATE INDEX "credit_lot_expiresAt_idx" ON "credit_lot"("expiresAt");
CREATE INDEX "tech_wallet_entry_technicianId_createdAt_idx" ON "tech_wallet_entry"("technicianId", "createdAt");

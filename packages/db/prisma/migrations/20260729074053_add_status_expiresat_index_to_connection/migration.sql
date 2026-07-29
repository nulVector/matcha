-- CreateIndex
CREATE INDEX "Connection_status_expiresAt_idx" ON "Connection"("status", "expiresAt");

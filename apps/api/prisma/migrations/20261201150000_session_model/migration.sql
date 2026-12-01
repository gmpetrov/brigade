-- The harness and model a thread runs its starting teammate on, instead of its own (threadRun).
-- Only adds: an older API leaves them null, and its threads run on the teammate's own.
ALTER TABLE "Session" ADD COLUMN "harness" TEXT;
ALTER TABLE "Session" ADD COLUMN "model" TEXT;

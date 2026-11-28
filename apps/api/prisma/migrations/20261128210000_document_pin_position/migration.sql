-- Pinned library files take their place among the pinned threads and lists, where the member
-- drags them (src/routes/threads.ts, PUT /pins/order). Only adds: older APIs neither read nor
-- write it.
ALTER TABLE "DocumentPin" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

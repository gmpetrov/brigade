-- Where a sweep that goes round every workspace stopped, for its next run to go on from there.
-- CreateTable
CREATE TABLE "SweepCursor" (
    "name" TEXT NOT NULL,
    "after" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SweepCursor_pkey" PRIMARY KEY ("name")
);

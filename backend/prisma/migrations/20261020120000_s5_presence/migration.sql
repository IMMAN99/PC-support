-- CreateTable
CREATE TABLE "technician_presence" (
    "userId" TEXT NOT NULL,
    "available" BOOLEAN NOT NULL DEFAULT false,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "technician_presence_pkey" PRIMARY KEY ("userId")
);


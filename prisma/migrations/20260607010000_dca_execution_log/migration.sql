-- DCA execution tracking (BUILD I)
CREATE TYPE "DcaStatus" AS ENUM ('PENDING', 'PARTIAL', 'EXECUTED', 'SKIPPED');

CREATE TABLE "DcaExecutionLog" (
    "id" TEXT NOT NULL,
    "monthYear" TEXT NOT NULL,
    "monthIndex" INTEGER NOT NULL,
    "totalMonths" INTEGER NOT NULL,
    "plannedCzk" DOUBLE PRECISION NOT NULL,
    "executedCzk" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" "DcaStatus" NOT NULL DEFAULT 'PENDING',
    "executedAt" TIMESTAMP(3),
    "notes" TEXT,
    "allocations" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DcaExecutionLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DcaExecutionLog_monthYear_idx" ON "DcaExecutionLog"("monthYear");
CREATE INDEX "DcaExecutionLog_status_idx" ON "DcaExecutionLog"("status");

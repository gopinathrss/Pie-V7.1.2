-- CreateTable
CREATE TABLE "LifeGoal" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 3,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "icon" TEXT,
    "targetAmountCzk" DECIMAL(14,2) NOT NULL,
    "targetCurrency" TEXT NOT NULL DEFAULT 'CZK',
    "targetDate" TIMESTAMP(3),
    "currentAmountCzk" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "linkedAccountIds" TEXT[],
    "monthlyContributionCzk" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "strategy" TEXT NOT NULL DEFAULT 'BALANCED_FUND',
    "expectedReturnPct" DECIMAL(7,4) NOT NULL DEFAULT 8,
    "loanEnabled" BOOLEAN NOT NULL DEFAULT false,
    "loanAmountCzk" DECIMAL(14,2),
    "loanRatePct" DECIMAL(7,4),
    "loanTermYears" INTEGER,
    "downPaymentPct" DECIMAL(7,4) NOT NULL DEFAULT 20,
    "projectedCompletionDate" TIMESTAMP(3),
    "projectedFinalAmountCzk" DECIMAL(14,2),
    "onTrackStatus" TEXT,
    "monthsToTarget" INTEGER,
    "monthlyNeeded" DECIMAL(14,2),
    "lastInsight" TEXT,
    "lastInsightAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LifeGoal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoalContribution" (
    "id" TEXT NOT NULL,
    "goalId" TEXT NOT NULL,
    "monthYear" TEXT NOT NULL,
    "plannedCzk" DECIMAL(14,2) NOT NULL,
    "actualCzk" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoalContribution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LifeGoal_status_priority_idx" ON "LifeGoal"("status", "priority");

-- CreateIndex
CREATE INDEX "LifeGoal_category_idx" ON "LifeGoal"("category");

-- CreateIndex
CREATE INDEX "GoalContribution_goalId_idx" ON "GoalContribution"("goalId");

-- CreateIndex
CREATE UNIQUE INDEX "GoalContribution_goalId_monthYear_key" ON "GoalContribution"("goalId", "monthYear");

-- AddForeignKey
ALTER TABLE "GoalContribution" ADD CONSTRAINT "GoalContribution_goalId_fkey" FOREIGN KEY ("goalId") REFERENCES "LifeGoal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

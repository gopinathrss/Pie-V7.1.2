-- Add NOTE plan row kind for conviction-blocked goal allocations (hold in savings).
ALTER TYPE "PlanRowKind" ADD VALUE IF NOT EXISTS 'NOTE';

/**
 * Sprint 6 verification — portfolio diversification + sample deployment plan.
 * Run: node --env-file=.env ./node_modules/tsx/dist/cli.mjs scripts/verify-deployment-sprint6.ts
 */
import { computePortfolioDiversification } from '../src/intelligence/funds/fundIntelligenceV2'
import { generateDeploymentPlan } from '../src/intelligence/deployment/wealthDeployment'

async function main() {
  const div = await computePortfolioDiversification()
  console.log('=== Portfolio diversification ===')
  console.log('overallScore:', div.overallScore)
  console.log('top gaps:', div.gaps.slice(0, 2).map((g) => ({ type: g.type, severity: g.severity, description: g.description })))

  const plan = await generateDeploymentPlan({
    availableCzk: 686_530,
    timeHorizon: 'IMMEDIATE',
    priorityMode: 'BALANCED',
    riskTolerance: 'MODERATE',
    keepBufferCzk: 274_612
  })

  console.log('\n=== Deployment plan (686,530 Kc pool, 411,918 Kc deploy) ===')
  console.log('deploying:', plan.deployingCzk, 'keeping:', plan.keepingCzk)
  console.log('diversification:', plan.diversificationBefore.overallScore, '->', plan.diversificationAfter.overallScore)
  console.log('allocations:')
  for (const a of plan.allocations) {
    console.log(`  - ${a.fundName} (${a.isin}): ${a.amountCzk} Kc — ${a.rationale.slice(0, 80)}`)
  }
  console.log('goalImpact:')
  for (const g of plan.goalImpact.filter((x) => x.afterDeploymentPct > x.currentProgressPct)) {
    console.log(
      `  - ${g.goalName}: ${g.currentProgressPct}% -> ${g.afterDeploymentPct}% (saves ${g.monthsSaved} mo)`
    )
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

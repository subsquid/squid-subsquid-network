import { BigDecimal } from '@subsquid/big-decimal'

import type { Settings, Worker } from '~/model'

export type FixedBudgetRule = {
  budgetFactor: number
  operatorTargetApr: number
  delegatorTargetApr: number
  firstToBlock: number
}

export type AprHistory = {
  aprSum: number
  aprCount: number
  stakerAprSum: number
  stakerAprCount: number
}

type AprInputs = Pick<Worker, 'bond' | 'trafficWeight' | 'liveness' | 'dTenure'>

export function getFixedBudgetRule(settings: Settings): FixedBudgetRule | null {
  if (settings.rewardRule !== 'fixed_budget') return null

  const { operatorTargetApr, delegatorTargetApr, fixedBudgetFirstToBlock } = settings
  if (operatorTargetApr == null || delegatorTargetApr == null || fixedBudgetFirstToBlock == null) {
    return null
  }

  return {
    budgetFactor: settings.budgetFactor ?? 1,
    operatorTargetApr,
    delegatorTargetApr,
    firstToBlock: fixedBudgetFirstToBlock,
  }
}

/** Expected APR of the next payout, in percent. */
export function estimateFixedBudgetApr(
  worker: AprInputs,
  totalBond: bigint,
  rule: FixedBudgetRule,
): { apr: number; stakerApr: number } {
  const tenure = Math.min(1, worker.dTenure || 0)
  const quality = (worker.liveness || 0) * trafficFactor(worker, totalBond) * tenure

  return {
    apr: rule.operatorTargetApr * rule.budgetFactor * quality * 100,
    stakerApr: rule.delegatorTargetApr * rule.budgetFactor * quality * 100,
  }
}

// The fixed-budget rule compares traffic with the bond share only, not with bond + delegation.
function trafficFactor(worker: AprInputs, totalBond: bigint): number {
  if (worker.bond <= 0n || totalBond <= 0n) return 0

  const bondShare = BigDecimal(worker.bond).div(totalBond)
  const ratio = BigDecimal(worker.trafficWeight || 0)
    .div(bondShare)
    .toNumber()

  return Math.min(1, ratio ** 0.1)
}

/** Mean of the paid APRs and the current estimate. */
export function averageApr(
  history: AprHistory | undefined,
  current: { apr: number; stakerApr: number },
): { apr: number; stakerApr: number } {
  const aprSum = (history?.aprSum ?? 0) + current.apr
  const aprCount = (history?.aprCount ?? 0) + 1
  const stakerAprSum = (history?.stakerAprSum ?? 0) + current.stakerApr
  const stakerAprCount = (history?.stakerAprCount ?? 0) + 1

  return { apr: aprSum / aprCount, stakerApr: stakerAprSum / stakerAprCount }
}

/**
 * Per-worker sums of the payouts that the fixed-budget rule made. A commitment
 * holds the L1 `toBlock` of its window, so this filter is exact. As in
 * `worker_reward`, a payout with no worker reward does not count.
 *
 * The staker average skips payouts with no staker reward. For such a payout,
 * `Distributed.handler.ts` writes `workerApr / 2`, which is not a delegator APR.
 */
export const FIXED_BUDGET_HISTORY_SQL = `
  SELECT
    recipient ->> 'workerId' AS worker_id,
    COALESCE(SUM((recipient ->> 'workerApr')::float), 0) AS apr_sum,
    COUNT(*) AS apr_count,
    COALESCE(SUM((recipient ->> 'stakerApr')::float)
      FILTER (WHERE (recipient ->> 'stakerReward')::numeric > 0), 0) AS staker_apr_sum,
    COUNT(*) FILTER (WHERE (recipient ->> 'stakerReward')::numeric > 0) AS staker_apr_count
  FROM commitment, JSONB_ARRAY_ELEMENTS(recipients) AS recipient
  WHERE "to" >= $1
    AND to_block >= $2
    AND (recipient ->> 'workerReward')::numeric > 0
  GROUP BY recipient ->> 'workerId'`

export type FixedBudgetHistoryRow = {
  worker_id: string
  apr_sum: string | number
  apr_count: string | number
  staker_apr_sum: string | number
  staker_apr_count: string | number
}

export function toAprHistory(row: FixedBudgetHistoryRow): AprHistory {
  return {
    aprSum: Number(row.apr_sum),
    aprCount: Number(row.apr_count),
    stakerAprSum: Number(row.staker_apr_sum),
    stakerAprCount: Number(row.staker_apr_count),
  }
}

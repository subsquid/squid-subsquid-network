import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MappingContext } from '@sqd/shared'

vi.hoisted(() => {
  process.env.NETWORK = 'mainnet'
  process.env.RPC_ENDPOINT = 'http://rpc.invalid'
})

// esbuild does not emit decorator metadata, so the real TypeORM entities fail to load.
vi.mock('~/model', () => ({
  Settings: class {},
  Worker: class {},
  WorkerStatus: { ACTIVE: 'ACTIVE' },
}))

import { recalculateWorkerAprs } from '~/handlers/cap'
import {
  FIXED_BUDGET_HISTORY_SQL,
  type FixedBudgetRule,
  averageApr,
  estimateFixedBudgetApr,
} from '~/handlers/fixedBudget'

const SQD = 10n ** 18n
const BOND = 100_000n * SQD
// 1207 active workers, all with the default bond (mainnet, December 2026).
const TOTAL_BOND = 1207n * BOND

const RULE: FixedBudgetRule = {
  budgetFactor: 1,
  operatorTargetApr: 0.2,
  delegatorTargetApr: 0.05,
  firstToBlock: 26535387,
}

function worker(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: '1',
    bond: BOND,
    totalDelegation: 0n,
    capedDelegation: 0n,
    trafficWeight: 1 / 1207,
    liveness: 1,
    dTenure: 1,
    apr: null as number | null,
    stakerApr: null as number | null,
    ...overrides,
  }
}

describe('estimateFixedBudgetApr', () => {
  it('gives the target APRs to a worker with full quality', () => {
    const { apr, stakerApr } = estimateFixedBudgetApr(worker(), TOTAL_BOND, RULE)

    expect(apr).toBeCloseTo(20, 10)
    expect(stakerApr).toBeCloseTo(5, 10)
  })

  it('matches worker p163: a large delegation does not lower the APRs', () => {
    const p163 = worker({
      totalDelegation: 20_020_000n * SQD,
      trafficWeight: 0.00103417968630286,
    })

    const { apr, stakerApr } = estimateFixedBudgetApr(p163, TOTAL_BOND, RULE)

    expect(apr).toBeCloseTo(20, 10)
    expect(stakerApr).toBeCloseTo(5, 10)
  })

  it('compares traffic with the bond share', () => {
    const halfTraffic = worker({ trafficWeight: 0.5 / 1207 })

    const { apr, stakerApr } = estimateFixedBudgetApr(halfTraffic, TOTAL_BOND, RULE)

    const dTraffic = 0.5 ** 0.1
    expect(apr).toBeCloseTo(20 * dTraffic, 10)
    expect(stakerApr).toBeCloseTo(5 * dTraffic, 10)
  })

  it('scales both APRs by the budget factor', () => {
    const rule = { ...RULE, budgetFactor: 0.8 }

    const { apr, stakerApr } = estimateFixedBudgetApr(worker(), TOTAL_BOND, rule)

    expect(apr).toBeCloseTo(16, 10)
    expect(stakerApr).toBeCloseTo(4, 10)
  })

  it('applies liveness and caps the tenure factor at 1', () => {
    const w = worker({ liveness: 0.5, dTenure: 1.2 })

    const { apr, stakerApr } = estimateFixedBudgetApr(w, TOTAL_BOND, RULE)

    expect(apr).toBeCloseTo(10, 10)
    expect(stakerApr).toBeCloseTo(2.5, 10)
  })

  it('gives 0 when the quality inputs are missing', () => {
    const cases = [
      worker({ liveness: null }),
      worker({ dTenure: null }),
      worker({ trafficWeight: null }),
      worker({ bond: 0n }),
    ]

    for (const w of cases) {
      expect(estimateFixedBudgetApr(w as any, TOTAL_BOND, RULE)).toEqual({ apr: 0, stakerApr: 0 })
    }
    expect(estimateFixedBudgetApr(worker(), 0n, RULE)).toEqual({ apr: 0, stakerApr: 0 })
  })
})

describe('averageApr', () => {
  it('uses the current estimate when there is no history', () => {
    expect(averageApr(undefined, { apr: 20, stakerApr: 5 })).toEqual({ apr: 20, stakerApr: 5 })
  })

  it('counts worker and staker payouts separately', () => {
    const history = { aprSum: 40, aprCount: 2, stakerAprSum: 6, stakerAprCount: 1 }

    expect(averageApr(history, { apr: 22, stakerApr: 4 })).toEqual({ apr: 62 / 3, stakerApr: 5 })
  })
})

describe('FIXED_BUDGET_HISTORY_SQL', () => {
  it('reads only commitments of the fixed-budget rule inside the time window', () => {
    expect(FIXED_BUDGET_HISTORY_SQL).toMatch(/"to" >= \$1/)
    expect(FIXED_BUDGET_HISTORY_SQL).toMatch(/to_block >= \$2/)
  })

  it('skips payouts with no worker reward, like worker_reward', () => {
    expect(FIXED_BUDGET_HISTORY_SQL).toMatch(/\(recipient ->> 'workerReward'\)::numeric > 0/)
  })
})

describe('recalculateWorkerAprs', () => {
  let settings: Record<string, unknown>
  let workers: ReturnType<typeof worker>[]
  let query: ReturnType<typeof vi.fn>
  let ctx: MappingContext

  beforeEach(() => {
    workers = [
      worker({ id: '1', totalDelegation: 1_000_000n * SQD }),
      worker({ id: '2', trafficWeight: 0.5 / 1207 }),
      ...Array.from({ length: 1205 }, (_, i) => worker({ id: String(i + 3) })),
    ]
    query = vi.fn(async () => [])
    ctx = {
      store: {
        getOrFail: vi.fn(async () => settings),
        find: vi.fn(async () => workers),
        sync: vi.fn(async () => {}),
        em: { query },
      },
    } as unknown as MappingContext
  })

  describe('fixed-budget rule', () => {
    beforeEach(() => {
      settings = {
        baseApr: 0.12,
        rewardRule: 'fixed_budget',
        budgetFactor: 1,
        operatorTargetApr: 0.2,
        delegatorTargetApr: 0.05,
        fixedBudgetFirstToBlock: 26535387,
      }
    })

    it('filters the history by the first toBlock of the rule', async () => {
      await recalculateWorkerAprs(ctx)

      expect(query).toHaveBeenCalledTimes(1)
      const [sql, params] = query.mock.calls[0]!
      expect(sql).toBe(FIXED_BUDGET_HISTORY_SQL)
      expect(params[1]).toBe(26535387)
      expect(params[0]).toBeInstanceOf(Date)
    })

    it('averages the paid APRs with the current estimate', async () => {
      query.mockResolvedValue([
        {
          worker_id: '1',
          apr_sum: '40.02',
          apr_count: '2',
          staker_apr_sum: '10.004',
          staker_apr_count: '2',
        },
      ])

      await recalculateWorkerAprs(ctx)

      expect(workers[0]!.apr).toBeCloseTo(60.02 / 3, 10)
      expect(workers[0]!.stakerApr).toBeCloseTo(15.004 / 3, 10)
      expect(workers[1]!.apr).toBeCloseTo(20 * 0.5 ** 0.1, 10)
      expect(workers[1]!.stakerApr).toBeCloseTo(5 * 0.5 ** 0.1, 10)
    })

    it('sets baseApr to the operator APR that the budget pays', async () => {
      settings.budgetFactor = 0.9

      await recalculateWorkerAprs(ctx)

      expect(settings.baseApr).toBeCloseTo(0.18, 10)
    })
  })

  it('keeps the soft-cap path when the rule is absent', async () => {
    settings = { baseApr: 0.2, rewardRule: null }

    await recalculateWorkerAprs(ctx)

    const [sql] = query.mock.calls[0]!
    expect(sql).toMatch(/FROM worker_reward/)
    expect(settings.baseApr).toBe(0.2)
  })
})

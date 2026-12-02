module.exports = class FixedBudgetRule1796193100000 {
    name = 'FixedBudgetRule1796193100000'

    async up(db) {
        await db.query(`ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "reward_rule" text`)
        await db.query(`ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "budget_factor" numeric`)
        await db.query(`ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "operator_target_apr" numeric`)
        await db.query(`ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "delegator_target_apr" numeric`)
        await db.query(`ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "fixed_budget_per_year" numeric`)
        await db.query(`ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "fixed_budget_first_to_block" integer`)
    }

    async down(db) {
        await db.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "reward_rule"`)
        await db.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "budget_factor"`)
        await db.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "operator_target_apr"`)
        await db.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "delegator_target_apr"`)
        await db.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "fixed_budget_per_year"`)
        await db.query(`ALTER TABLE "settings" DROP COLUMN IF EXISTS "fixed_budget_first_to_block"`)
    }
}

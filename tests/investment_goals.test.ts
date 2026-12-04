import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { InvestmentGoalsService } from '../backend/src/services/investment-goals.service.ts';
import {
  investmentGoalSchema,
  updateInvestmentGoalSchema,
  contributeGoalSchema,
} from '../backend/src/utils/validation.ts';

describe('Investment Goals (Phase 1) Verification & Security', () => {
  let userAId: string;
  let userBId: string;
  let userAAccountId: string;
  let userBAccountId: string;
  let client: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User A
    const userARes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'goal-usera-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User A', 'INR')
       RETURNING id`
    );
    userAId = userARes.rows[0].id;

    // Create User B
    const userBRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'goal-userb-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User B', 'INR')
       RETURNING id`
    );
    userBId = userBRes.rows[0].id;

    // Create Investment Account for User A
    const accARes = await client.query(
      `INSERT INTO investment_accounts (id, user_id, name, account_type, platform)
       VALUES (gen_random_uuid(), $1, 'User A Zerodha', 'BROKER', 'Zerodha')
       RETURNING id`,
      [userAId]
    );
    userAAccountId = accARes.rows[0].id;

    // Create Investment Account for User B
    const accBRes = await client.query(
      `INSERT INTO investment_accounts (id, user_id, name, account_type, platform)
       VALUES (gen_random_uuid(), $1, 'User B Groww', 'MUTUAL_FUND_PLATFORM', 'Groww')
       RETURNING id`,
      [userBId]
    );
    userBAccountId = accBRes.rows[0].id;
  });

  after(async () => {
    // Cleanup test users (cascades to goals and accounts)
    if (client) {
      await client.query(`DELETE FROM users WHERE id IN ($1, $2)`, [userAId, userBId]);
    }
  });

  describe('1. Validation Schema Requirements & Target Date Rules', () => {
    it('should validate and parse valid goal payload', () => {
      const payload = {
        name: 'Child Higher Education',
        goalType: 'EDUCATION',
        targetAmount: '2500000.00',
        targetDate: '2035-06-30T00:00:00.000Z',
        currentAmount: '250000.00',
        initialAmount: '100000.00',
        description: 'Fund for engineering or medical college',
        priority: 'HIGH',
      };

      const parsed = investmentGoalSchema.parse(payload);
      assert.strictEqual(parsed.name, 'Child Higher Education');
      assert.strictEqual(parsed.goalType, 'EDUCATION');
      assert.strictEqual(parsed.targetAmount, '2500000.00');
      assert.strictEqual(parsed.status, 'ACTIVE');
    });

    it('should reject target amount of zero or negative', () => {
      assert.throws(() => {
        investmentGoalSchema.parse({
          name: 'Invalid Goal',
          goalType: 'RETIREMENT',
          targetAmount: '0.00',
          targetDate: '2030-01-01',
        });
      });

      assert.throws(() => {
        investmentGoalSchema.parse({
          name: 'Negative Goal',
          goalType: 'RETIREMENT',
          targetAmount: '-50000.00',
          targetDate: '2030-01-01',
        });
      });
    });

    it('should reject invalid dates', () => {
      assert.throws(() => {
        investmentGoalSchema.parse({
          name: 'Invalid Date Goal',
          goalType: 'HOME',
          targetAmount: '1000000.00',
          targetDate: 'not-a-real-date',
        });
      });
    });

    it('should reject target date in the past in creation schema', () => {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 5);

      assert.throws(() => {
        investmentGoalSchema.parse({
          name: 'Past Goal',
          goalType: 'HOME',
          targetAmount: '1000000.00',
          targetDate: pastDate.toISOString(),
        });
      }, /Target date cannot be in the past/);
    });

    it('should reject target date in the past in update schema', () => {
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 10);

      assert.throws(() => {
        updateInvestmentGoalSchema.parse({
          targetDate: pastDate.toISOString(),
        });
      }, /Target date cannot be in the past/);
    });

    it('should validate contribution schema with ADD and SET modes', () => {
      const addParsed = contributeGoalSchema.parse({ amount: '5000.00', mode: 'ADD' });
      assert.strictEqual(addParsed.amount, '5000.00');
      assert.strictEqual(addParsed.mode, 'ADD');

      const setParsed = contributeGoalSchema.parse({ amount: '50000.00', mode: 'SET' });
      assert.strictEqual(setParsed.mode, 'SET');

      assert.throws(() => {
        contributeGoalSchema.parse({ amount: '0.00' });
      });
    });
  });

  describe('2. Goal Creation, Calculations & Past Date Guard in Service', () => {
    let createdGoalId: string;

    it('should reject creating a goal with past target date in service', async () => {
      const pastDate = new Date();
      pastDate.setMonth(pastDate.getMonth() - 2);

      await assert.rejects(
        async () => {
          await InvestmentGoalsService.createGoal(userAId, {
            name: 'Service Past Goal',
            goalType: 'CUSTOM',
            targetAmount: '100000.00',
            targetDate: pastDate.toISOString(),
          });
        },
        /Target date cannot be in the past/
      );
    });

    it('should reject updating an existing goal with past target date in service', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 2);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Valid Future Goal',
        goalType: 'CUSTOM',
        targetAmount: '100000.00',
        targetDate: futureDate.toISOString(),
      });

      const pastDate = new Date();
      pastDate.setMonth(pastDate.getMonth() - 1);

      await assert.rejects(
        async () => {
          await InvestmentGoalsService.updateGoal(userAId, goal.id, {
            targetDate: pastDate.toISOString(),
          });
        },
        /Target date cannot be in the past/
      );
    });

    it('should create an active investment goal with correct decimal calculations', async () => {
      const futureDate = new Date();
      futureDate.setMonth(futureDate.getMonth() + 24);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'New Home Down Payment',
        goalType: 'HOME',
        targetAmount: '1200000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '240000.00',
        initialAmount: '100000.00',
        linkedAccountId: userAAccountId,
        description: 'Target down payment for 3BHK',
        priority: 'HIGH',
      });

      createdGoalId = goal.id;
      assert.ok(goal.id, 'Goal should have an ID');
      assert.strictEqual(goal.userId, userAId);
      assert.strictEqual(goal.name, 'New Home Down Payment');
      assert.strictEqual(goal.status, 'ACTIVE');
      assert.strictEqual(goal.targetAmount, '1200000.00');
      assert.strictEqual(goal.currentAmount, '240000.00');
      assert.strictEqual(goal.remainingAmount, '960000.00');

      // Progress percentage: 240,000 / 1,200,000 = 20.00%
      assert.strictEqual(goal.progressPercentage, 20.0);

      // Months remaining should be ~24
      assert.ok(goal.monthsRemaining >= 23 && goal.monthsRemaining <= 25);

      const expectedMonthly = new Decimal('960000.00').dividedBy(goal.monthsRemaining).toDecimalPlaces(2, Decimal.ROUND_UP).toFixed(2);
      assert.strictEqual(goal.monthlyContributionEstimate, expectedMonthly);

      assert.strictEqual(goal.isTargetAchieved, false);
      assert.strictEqual(goal.isOverdue, false);
      assert.strictEqual(goal.linkedAccountName, 'User A Zerodha');
    });

    it('should correctly calculate metrics for overdue goal without division by zero', async () => {
      // Directly insert an existing goal whose target date reached in the past
      const pastDate = new Date();
      pastDate.setMonth(pastDate.getMonth() - 2);

      const res = await client.query(
        `INSERT INTO investment_goals (
          id, user_id, name, goal_type, target_amount, target_date, current_amount, initial_amount, status, created_at, updated_at
        ) VALUES (
          gen_random_uuid(), $1, 'Legacy Overdue Goal', 'CUSTOM', '100000.00', $2, '40000.00', '0.00', 'ACTIVE', NOW(), NOW()
        ) RETURNING id`,
        [userAId, pastDate.toISOString()]
      );
      const overdueGoalId = res.rows[0].id;

      const pastGoal = await InvestmentGoalsService.getGoalById(userAId, overdueGoalId);
      assert.ok(pastGoal);
      assert.strictEqual(pastGoal.isTargetDateReached, true);
      assert.strictEqual(pastGoal.isOverdue, true);
      assert.strictEqual(pastGoal.monthsRemaining, 0);
      assert.strictEqual(pastGoal.remainingAmount, '60000.00');
      assert.strictEqual(pastGoal.monthlyContributionEstimate, '60000.00');
    });
  });

  describe('3. Server-Authoritative Completion Rules', () => {
    it('should REJECT explicit COMPLETED status when currentAmount < targetAmount on creation', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      await assert.rejects(
        async () => {
          await InvestmentGoalsService.createGoal(userAId, {
            name: 'Premature Completion Goal',
            goalType: 'CUSTOM',
            targetAmount: '100000.00',
            targetDate: futureDate.toISOString(),
            currentAmount: '20000.00',
            status: 'COMPLETED',
          });
        },
        /Cannot set goal status to COMPLETED: target amount has not been reached/
      );
    });

    it('should REJECT explicit COMPLETED status when currentAmount < targetAmount on update', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Incomplete Goal',
        goalType: 'CUSTOM',
        targetAmount: '50000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '10000.00',
      });

      await assert.rejects(
        async () => {
          await InvestmentGoalsService.updateGoal(userAId, goal.id, {
            status: 'COMPLETED',
          });
        },
        /Cannot set goal status to COMPLETED: target amount has not been reached/
      );
    });

    it('should allow COMPLETED when target is reached and automatically assign COMPLETED', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Funded Goal',
        goalType: 'TRAVEL',
        targetAmount: '100000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '100000.00',
      });

      assert.strictEqual(goal.status, 'COMPLETED');
      assert.strictEqual(goal.isTargetAchieved, true);
    });

    it('should revert status back to ACTIVE if target amount is subsequently increased above current amount', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Car Upgrade',
        goalType: 'VEHICLE',
        targetAmount: '500000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '500000.00',
      });
      assert.strictEqual(goal.status, 'COMPLETED');

      // Increase target amount to 700,000
      const updated = await InvestmentGoalsService.updateGoal(userAId, goal.id, {
        targetAmount: '700000.00',
      });
      assert.strictEqual(updated.status, 'ACTIVE');
      assert.strictEqual(updated.remainingAmount, '200000.00');
      assert.strictEqual(updated.isTargetAchieved, false);
    });

    it('should support pausing and archiving goals', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Pausable Goal',
        goalType: 'CUSTOM',
        targetAmount: '50000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '10000.00',
      });

      const paused = await InvestmentGoalsService.updateGoal(userAId, goal.id, { status: 'PAUSED' });
      assert.strictEqual(paused.status, 'PAUSED');

      const archived = await InvestmentGoalsService.updateGoal(userAId, goal.id, { status: 'ARCHIVED' });
      assert.strictEqual(archived.status, 'ARCHIVED');
    });
  });

  describe('4. Contribution Concurrency & Atomic Updates', () => {
    it('CRITICAL: two concurrent contributions of 500 to a goal with current_amount 0 must result in exactly 1000', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 2);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Concurrent Race Test Goal',
        goalType: 'CUSTOM',
        targetAmount: '5000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '0.00',
        initialAmount: '0.00',
      });
      assert.strictEqual(goal.currentAmount, '0.00');

      // Execute two contributions simultaneously
      const [res1, res2] = await Promise.all([
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '500.00', 'ADD'),
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '500.00', 'ADD'),
      ]);

      assert.ok(res1);
      assert.ok(res2);

      // Verify the final state from the database
      const finalGoal = await InvestmentGoalsService.getGoalById(userAId, goal.id);
      assert.ok(finalGoal);
      assert.strictEqual(
        finalGoal.currentAmount,
        '1000.00',
        `Expected exactly 1000.00 after two concurrent 500 contributions, got ${finalGoal.currentAmount}`
      );
      assert.strictEqual(finalGoal.remainingAmount, '4000.00');
    });

    it('should handle 5 concurrent contributions without dropping any update', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 2);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Multi-Concurrency Goal',
        goalType: 'CUSTOM',
        targetAmount: '10000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '0.00',
        initialAmount: '0.00',
      });

      // 5 concurrent additions of 250.00 each = 1,250.00
      await Promise.all([
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '250.00', 'ADD'),
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '250.00', 'ADD'),
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '250.00', 'ADD'),
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '250.00', 'ADD'),
        InvestmentGoalsService.contributeToGoal(userAId, goal.id, '250.00', 'ADD'),
      ]);

      const finalGoal = await InvestmentGoalsService.getGoalById(userAId, goal.id);
      assert.ok(finalGoal);
      assert.strictEqual(finalGoal.currentAmount, '1250.00');
      assert.strictEqual(finalGoal.remainingAmount, '8750.00');
    });

    it('should transition to COMPLETED when atomic contribution reaches target amount', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 1);

      const goal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Auto Complete Goal',
        goalType: 'CUSTOM',
        targetAmount: '1000.00',
        targetDate: futureDate.toISOString(),
        currentAmount: '800.00',
      });
      assert.strictEqual(goal.status, 'ACTIVE');

      const updated = await InvestmentGoalsService.contributeToGoal(userAId, goal.id, '200.00', 'ADD');
      assert.strictEqual(updated.currentAmount, '1000.00');
      assert.strictEqual(updated.status, 'COMPLETED');
      assert.strictEqual(updated.isTargetAchieved, true);
    });
  });

  describe('5. Security & Multi-Tenant User Isolation', () => {
    let userAGoalId: string;

    before(async () => {
      const g = await InvestmentGoalsService.createGoal(userAId, {
        name: 'User A Private Goal',
        goalType: 'RETIREMENT',
        targetAmount: '10000000.00',
        targetDate: '2045-01-01T00:00:00.000Z',
        currentAmount: '500000.00',
      });
      userAGoalId = g.id;
    });

    it('should strictly isolate user goals: User B cannot retrieve User A goal', async () => {
      const retrieved = await InvestmentGoalsService.getGoalById(userBId, userAGoalId);
      assert.strictEqual(retrieved, null, 'User B must not be able to retrieve User A goal');
    });

    it('should prevent User B from updating User A goal', async () => {
      await assert.rejects(
        async () => {
          await InvestmentGoalsService.updateGoal(userBId, userAGoalId, {
            name: 'Hacked Goal Name',
          });
        },
        /not found or access denied/
      );
    });

    it('should prevent User B from contributing to User A goal', async () => {
      await assert.rejects(
        async () => {
          await InvestmentGoalsService.contributeToGoal(userBId, userAGoalId, '1000.00');
        },
        /not found or access denied/
      );
    });

    it('should prevent User B from deleting User A goal', async () => {
      const deleted = await InvestmentGoalsService.deleteGoal(userBId, userAGoalId);
      assert.strictEqual(deleted, false, 'User B must not be able to delete User A goal');

      // Verify User A goal is still intact
      const stillExists = await InvestmentGoalsService.getGoalById(userAId, userAGoalId);
      assert.ok(stillExists);
    });

    it('should prevent User A from linking User B investment account', async () => {
      await assert.rejects(
        async () => {
          await InvestmentGoalsService.createGoal(userAId, {
            name: 'Illegal Account Link Goal',
            goalType: 'CUSTOM',
            targetAmount: '100000.00',
            targetDate: '2030-01-01',
            linkedAccountId: userBAccountId, // Belongs to User B!
          });
        },
        /Linked investment account not found or does not belong to user/
      );
    });
  });

  describe('6. Overall Goals Summary & Deletion', () => {
    it('should compute aggregate summary metrics accurately', async () => {
      const summary = await InvestmentGoalsService.getGoalsSummary(userAId);
      assert.ok(summary.totalGoals > 0);
      assert.ok(new Decimal(summary.totalTargetAmount).greaterThan(0));
      assert.ok(new Decimal(summary.totalCurrentAmount).greaterThanOrEqualTo(0));
      assert.ok(typeof summary.overallProgressPercentage === 'number');
    });

    it('should delete a goal cleanly when requested by its owner', async () => {
      const futureDate = new Date();
      futureDate.setFullYear(futureDate.getFullYear() + 2);

      const tempGoal = await InvestmentGoalsService.createGoal(userAId, {
        name: 'Temporary Goal',
        goalType: 'CUSTOM',
        targetAmount: '20000.00',
        targetDate: futureDate.toISOString(),
      });

      const deleted = await InvestmentGoalsService.deleteGoal(userAId, tempGoal.id);
      assert.strictEqual(deleted, true);

      const check = await InvestmentGoalsService.getGoalById(userAId, tempGoal.id);
      assert.strictEqual(check, null);
    });
  });
});

import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import {
  InvestmentGoal,
  InvestmentGoalsSummary,
  InvestmentGoalType,
  InvestmentGoalStatus,
  InvestmentGoalPriority,
} from '../../../frontend/src/types/index.ts';

interface GoalDbRow {
  id: string;
  userId: string;
  name: string;
  goalType: string;
  targetAmount: string;
  targetDate: string | Date;
  currentAmount: string;
  initialAmount: string;
  linkedAccountId: string | null;
  linkedAccountName: string | null;
  linkedAccountPlatform: string | null;
  description: string | null;
  status: string;
  priority: string | null;
  createdAt: string | Date;
  updatedAt: string | Date;
}

export class InvestmentGoalsService {
  /**
   * Helper to format time remaining into a clean, human-readable label
   */
  private static formatTimeRemaining(daysRemaining: number): string {
    if (daysRemaining <= 0) {
      return 'Target date reached';
    }
    const years = Math.floor(daysRemaining / 365);
    const remainingDaysAfterYears = daysRemaining % 365;
    const months = Math.floor(remainingDaysAfterYears / 30);
    const days = remainingDaysAfterYears % 30;

    if (years > 0) {
      return months > 0 ? `${years}y ${months}m left` : `${years}y left`;
    }
    if (months > 0) {
      return days > 0 ? `${months}m ${days}d left` : `${months}m left`;
    }
    return `${daysRemaining}d left`;
  }

  /**
   * Calculates all derived metrics for a goal using Decimal.js
   */
  public static computeGoalMetrics(row: GoalDbRow): InvestmentGoal {
    const target = new Decimal(row.targetAmount || '0');
    const current = new Decimal(row.currentAmount || '0');
    const initial = new Decimal(row.initialAmount || '0');

    // Remaining amount to reach target
    const remaining = Decimal.max(0, target.minus(current));

    // Progress percentage (0 to 100+)
    const progressPercentage = target.isZero()
      ? 0
      : current
          .dividedBy(target)
          .times(100)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          .toNumber();

    const isTargetAchieved = current.greaterThanOrEqualTo(target) && target.greaterThan(0);

    // Time calculations
    const now = new Date();
    const targetDateObj = new Date(row.targetDate);
    const diffMs = targetDateObj.getTime() - now.getTime();
    const daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
    const isTargetDateReached = daysRemaining <= 0;
    const isOverdue = isTargetDateReached && !isTargetAchieved;

    // Months remaining calculation
    let monthsRemaining = 0;
    if (daysRemaining > 0) {
      // 30.4375 is average days per month (365.25 / 12)
      monthsRemaining = Math.max(1, Math.round(daysRemaining / 30.4375));
    }

    // Monthly required contribution calculation
    let monthlyContributionEstimate = '0.00';
    if (!isTargetAchieved) {
      if (monthsRemaining <= 0) {
        // Target date already reached but amount remaining
        monthlyContributionEstimate = remaining.toFixed(2);
      } else {
        monthlyContributionEstimate = remaining
          .dividedBy(monthsRemaining)
          .toDecimalPlaces(2, Decimal.ROUND_UP)
          .toFixed(2);
      }
    }

    return {
      id: row.id,
      userId: row.userId,
      name: row.name,
      goalType: row.goalType as InvestmentGoalType,
      targetAmount: target.toFixed(2),
      targetDate: targetDateObj.toISOString(),
      currentAmount: current.toFixed(2),
      initialAmount: initial.toFixed(2),
      linkedAccountId: row.linkedAccountId,
      linkedAccountName: row.linkedAccountName,
      linkedAccountPlatform: row.linkedAccountPlatform,
      description: row.description,
      status: row.status as InvestmentGoalStatus,
      priority: (row.priority as InvestmentGoalPriority) || 'MEDIUM',
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),

      remainingAmount: remaining.toFixed(2),
      progressPercentage,
      monthsRemaining,
      daysRemaining,
      timeRemainingLabel: this.formatTimeRemaining(daysRemaining),
      monthlyContributionEstimate,
      isOverdue,
      isTargetDateReached,
      isTargetAchieved,
    };
  }

  /**
   * Determine server-authoritative status based on amounts and requested status.
   * COMPLETED status can NEVER be forced by client if currentAmount < targetAmount.
   */
  private static determineAuthoritativeStatus(
    currentAmount: Decimal,
    targetAmount: Decimal,
    explicitStatus?: string
  ): InvestmentGoalStatus {
    // If client explicitly requested COMPLETED while target has not been reached, reject!
    if (explicitStatus === 'COMPLETED' && currentAmount.lessThan(targetAmount)) {
      throw new Error('Cannot set goal status to COMPLETED: target amount has not been reached');
    }

    // PAUSED and ARCHIVED are explicit user-controlled states
    if (explicitStatus === 'ARCHIVED') return 'ARCHIVED';
    if (explicitStatus === 'PAUSED') return 'PAUSED';

    // Server-authoritative completion: if target is reached and positive, goal is COMPLETED
    if (currentAmount.greaterThanOrEqualTo(targetAmount) && targetAmount.greaterThan(0)) {
      return 'COMPLETED';
    }

    return 'ACTIVE';
  }

  /**
   * Verify that a linked investment account belongs to the user
   */
  private static async verifyLinkedAccount(userId: string, accountId: string): Promise<boolean> {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id FROM investment_accounts WHERE id = $1 AND user_id = $2 AND is_active = TRUE`,
      [accountId, userId]
    );
    return res.rows.length > 0;
  }

  /**
   * List all investment goals for a user
   */
  static async listGoals(
    userId: string,
    filters?: {
      status?: string;
      goalType?: string;
    }
  ): Promise<InvestmentGoal[]> {
    const client = await getRawPgClient();
    const conditions: string[] = ['g.user_id = $1'];
    const params: (string | number)[] = [userId];

    if (filters?.status) {
      params.push(filters.status);
      conditions.push(`g.status = $${params.length}`);
    }

    if (filters?.goalType) {
      params.push(filters.goalType);
      conditions.push(`g.goal_type = $${params.length}`);
    }

    const query = `
      SELECT 
        g.id,
        g.user_id as "userId",
        g.name,
        g.goal_type as "goalType",
        g.target_amount::text as "targetAmount",
        g.target_date as "targetDate",
        g.current_amount::text as "currentAmount",
        g.initial_amount::text as "initialAmount",
        g.linked_account_id as "linkedAccountId",
        ia.name as "linkedAccountName",
        ia.platform as "linkedAccountPlatform",
        g.description,
        g.status,
        g.priority,
        g.created_at as "createdAt",
        g.updated_at as "updatedAt"
      FROM investment_goals g
      LEFT JOIN investment_accounts ia ON g.linked_account_id = ia.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY 
        CASE 
          WHEN g.status = 'ACTIVE' THEN 1
          WHEN g.status = 'PAUSED' THEN 2
          WHEN g.status = 'COMPLETED' THEN 3
          ELSE 4
        END,
        g.target_date ASC,
        g.created_at DESC
    `;

    const res = await client.query(query, params);
    return res.rows.map((row: GoalDbRow) => this.computeGoalMetrics(row));
  }

  /**
   * Get single investment goal by ID
   */
  static async getGoalById(userId: string, goalId: string): Promise<InvestmentGoal | null> {
    const client = await getRawPgClient();
    const query = `
      SELECT 
        g.id,
        g.user_id as "userId",
        g.name,
        g.goal_type as "goalType",
        g.target_amount::text as "targetAmount",
        g.target_date as "targetDate",
        g.current_amount::text as "currentAmount",
        g.initial_amount::text as "initialAmount",
        g.linked_account_id as "linkedAccountId",
        ia.name as "linkedAccountName",
        ia.platform as "linkedAccountPlatform",
        g.description,
        g.status,
        g.priority,
        g.created_at as "createdAt",
        g.updated_at as "updatedAt"
      FROM investment_goals g
      LEFT JOIN investment_accounts ia ON g.linked_account_id = ia.id
      WHERE g.id = $1 AND g.user_id = $2
    `;

    const res = await client.query(query, [goalId, userId]);
    if (res.rows.length === 0) {
      return null;
    }
    return this.computeGoalMetrics(res.rows[0]);
  }

  /**
   * Create a new investment goal
   */
  static async createGoal(
    userId: string,
    data: {
      name: string;
      goalType: string;
      targetAmount: string;
      targetDate: string;
      currentAmount?: string | null;
      initialAmount?: string | null;
      linkedAccountId?: string | null;
      description?: string | null;
      status?: string;
      priority?: string | null;
    }
  ): Promise<InvestmentGoal> {
    const targetDateObj = new Date(data.targetDate);
    if (isNaN(targetDateObj.getTime())) {
      throw new Error('Target date must be a valid date');
    }
    const now = new Date();
    const todayFloor = Math.min(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    );
    if (targetDateObj.getTime() < todayFloor) {
      throw new Error('Target date cannot be in the past');
    }

    const client = await getRawPgClient();

    // Verify linked account if provided
    if (data.linkedAccountId) {
      const isValidAccount = await this.verifyLinkedAccount(userId, data.linkedAccountId);
      if (!isValidAccount) {
        throw new Error('Linked investment account not found or does not belong to user');
      }
    }

    const targetDecimal = new Decimal(data.targetAmount);
    const initialDecimal = new Decimal(data.initialAmount || data.currentAmount || '0.00');
    const currentDecimal = new Decimal(data.currentAmount || data.initialAmount || '0.00');

    // Server-authoritative status logic (rejects client forcing COMPLETED when target not reached)
    const status = this.determineAuthoritativeStatus(currentDecimal, targetDecimal, data.status);

    const query = `
      INSERT INTO investment_goals (
        id,
        user_id,
        name,
        goal_type,
        target_amount,
        target_date,
        current_amount,
        initial_amount,
        linked_account_id,
        description,
        status,
        priority,
        created_at,
        updated_at
      ) VALUES (
        gen_random_uuid(),
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW()
      )
      RETURNING id
    `;

    const res = await client.query(query, [
      userId,
      data.name.trim(),
      data.goalType,
      targetDecimal.toFixed(2),
      targetDateObj.toISOString(),
      currentDecimal.toFixed(2),
      initialDecimal.toFixed(2),
      data.linkedAccountId || null,
      data.description ? data.description.trim() : null,
      status,
      data.priority || 'MEDIUM',
    ]);

    const createdId = res.rows[0].id;
    const fullGoal = await this.getGoalById(userId, createdId);
    if (!fullGoal) {
      throw new Error('Failed to retrieve created investment goal');
    }
    return fullGoal;
  }

  /**
   * Update an existing investment goal
   */
  static async updateGoal(
    userId: string,
    goalId: string,
    data: {
      name?: string;
      goalType?: string;
      targetAmount?: string;
      targetDate?: string;
      currentAmount?: string;
      initialAmount?: string;
      linkedAccountId?: string | null;
      description?: string | null;
      status?: string;
      priority?: string | null;
    }
  ): Promise<InvestmentGoal> {
    const existing = await this.getGoalById(userId, goalId);
    if (!existing) {
      throw new Error('Investment goal not found or access denied');
    }

    if (data.targetDate) {
      const targetDateObj = new Date(data.targetDate);
      if (isNaN(targetDateObj.getTime())) {
        throw new Error('Target date must be a valid date');
      }
      const now = new Date();
      const todayFloor = Math.min(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
        new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      );
      if (targetDateObj.getTime() < todayFloor) {
        throw new Error('Target date cannot be in the past');
      }
    }

    if (data.linkedAccountId !== undefined && data.linkedAccountId !== null) {
      const isValidAccount = await this.verifyLinkedAccount(userId, data.linkedAccountId);
      if (!isValidAccount) {
        throw new Error('Linked investment account not found or does not belong to user');
      }
    }

    const updatedTarget = data.targetAmount !== undefined ? new Decimal(data.targetAmount) : new Decimal(existing.targetAmount);
    const updatedCurrent = data.currentAmount !== undefined ? new Decimal(data.currentAmount) : new Decimal(existing.currentAmount);
    const updatedInitial = data.initialAmount !== undefined ? new Decimal(data.initialAmount) : new Decimal(existing.initialAmount);

    // Server-authoritative status logic:
    // If client explicitly sent a status, validate and apply authoritative status
    // If client didn't send status, maintain PAUSED/ARCHIVED or auto-transition between ACTIVE and COMPLETED
    let statusToUse: InvestmentGoalStatus;
    if (data.status !== undefined) {
      statusToUse = this.determineAuthoritativeStatus(updatedCurrent, updatedTarget, data.status);
    } else {
      if (existing.status === 'ARCHIVED') {
        statusToUse = 'ARCHIVED';
      } else if (existing.status === 'PAUSED') {
        statusToUse = 'PAUSED';
      } else if (updatedCurrent.greaterThanOrEqualTo(updatedTarget) && updatedTarget.greaterThan(0)) {
        statusToUse = 'COMPLETED';
      } else {
        statusToUse = 'ACTIVE';
      }
    }

    const client = await getRawPgClient();
    const query = `
      UPDATE investment_goals
      SET 
        name = COALESCE($1, name),
        goal_type = COALESCE($2, goal_type),
        target_amount = $3,
        target_date = COALESCE($4, target_date),
        current_amount = $5,
        initial_amount = $6,
        linked_account_id = $7,
        description = $8,
        status = $9,
        priority = COALESCE($10, priority),
        updated_at = NOW()
      WHERE id = $11 AND user_id = $12
    `;

    await client.query(query, [
      data.name !== undefined ? data.name.trim() : null,
      data.goalType || null,
      updatedTarget.toFixed(2),
      data.targetDate ? new Date(data.targetDate).toISOString() : null,
      updatedCurrent.toFixed(2),
      updatedInitial.toFixed(2),
      data.linkedAccountId !== undefined ? data.linkedAccountId : existing.linkedAccountId,
      data.description !== undefined ? (data.description ? data.description.trim() : null) : existing.description,
      statusToUse,
      data.priority || null,
      goalId,
      userId,
    ]);

    const updated = await this.getGoalById(userId, goalId);
    if (!updated) {
      throw new Error('Failed to retrieve updated investment goal');
    }
    return updated;
  }

  /**
   * Add contribution or set current progress amount atomically at database level
   */
  static async contributeToGoal(
    userId: string,
    goalId: string,
    amount: string,
    mode: 'ADD' | 'SET' = 'ADD'
  ): Promise<InvestmentGoal> {
    const amountDecimal = new Decimal(amount);
    if (!amountDecimal.isFinite() || amountDecimal.lessThanOrEqualTo(0)) {
      throw new Error('Contribution amount must be a valid number greater than 0');
    }

    const client = await getRawPgClient();
    const amountFormatted = amountDecimal.toFixed(2);

    let query: string;
    if (mode === 'ADD') {
      query = `
        UPDATE investment_goals
        SET 
          current_amount = current_amount + $1::numeric,
          status = CASE
            WHEN status = 'ARCHIVED' THEN 'ARCHIVED'
            WHEN status = 'PAUSED' THEN 'PAUSED'
            WHEN (current_amount + $1::numeric) >= target_amount AND target_amount > 0 THEN 'COMPLETED'
            ELSE 'ACTIVE'
          END,
          updated_at = NOW()
        WHERE id = $2 AND user_id = $3
        RETURNING id
      `;
    } else {
      query = `
        UPDATE investment_goals
        SET 
          current_amount = $1::numeric,
          status = CASE
            WHEN status = 'ARCHIVED' THEN 'ARCHIVED'
            WHEN status = 'PAUSED' THEN 'PAUSED'
            WHEN $1::numeric >= target_amount AND target_amount > 0 THEN 'COMPLETED'
            ELSE 'ACTIVE'
          END,
          updated_at = NOW()
        WHERE id = $2 AND user_id = $3
        RETURNING id
      `;
    }

    const res = await client.query(query, [amountFormatted, goalId, userId]);
    if (res.rows.length === 0) {
      throw new Error('Investment goal not found or access denied');
    }

    const updated = await this.getGoalById(userId, goalId);
    if (!updated) {
      throw new Error('Failed to retrieve updated investment goal');
    }
    return updated;
  }

  /**
   * Delete an investment goal
   */
  static async deleteGoal(userId: string, goalId: string): Promise<boolean> {
    const client = await getRawPgClient();
    const res = await client.query(
      `DELETE FROM investment_goals WHERE id = $1 AND user_id = $2 RETURNING id`,
      [goalId, userId]
    );
    return res.rows.length > 0;
  }

  /**
   * Get overall goals summary & statistics for user
   */
  static async getGoalsSummary(userId: string): Promise<InvestmentGoalsSummary> {
    const goals = await this.listGoals(userId);

    let totalTarget = new Decimal(0);
    let totalCurrent = new Decimal(0);
    let totalRemaining = new Decimal(0);
    let totalMonthlyRequired = new Decimal(0);

    let activeGoals = 0;
    let completedGoals = 0;
    let pausedGoals = 0;
    let archivedGoals = 0;

    let nearestTargetGoal: InvestmentGoal | null = null;
    let minDaysRemaining = Infinity;

    for (const g of goals) {
      if (g.status === 'ACTIVE') activeGoals++;
      else if (g.status === 'COMPLETED') completedGoals++;
      else if (g.status === 'PAUSED') pausedGoals++;
      else if (g.status === 'ARCHIVED') archivedGoals++;

      // Only include non-archived in the financial totals
      if (g.status !== 'ARCHIVED') {
        totalTarget = totalTarget.plus(new Decimal(g.targetAmount));
        totalCurrent = totalCurrent.plus(new Decimal(g.currentAmount));
        totalRemaining = totalRemaining.plus(new Decimal(g.remainingAmount));

        if (g.status === 'ACTIVE' && !g.isTargetAchieved) {
          totalMonthlyRequired = totalMonthlyRequired.plus(new Decimal(g.monthlyContributionEstimate));

          if (g.daysRemaining > 0 && g.daysRemaining < minDaysRemaining) {
            minDaysRemaining = g.daysRemaining;
            nearestTargetGoal = g;
          }
        }
      }
    }

    const overallProgress = totalTarget.isZero()
      ? 0
      : Decimal.min(100, Decimal.max(0, totalCurrent.dividedBy(totalTarget).times(100)))
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          .toNumber();

    return {
      totalGoals: goals.length,
      activeGoals,
      completedGoals,
      pausedGoals,
      archivedGoals,
      totalTargetAmount: totalTarget.toFixed(2),
      totalCurrentAmount: totalCurrent.toFixed(2),
      totalRemainingAmount: totalRemaining.toFixed(2),
      overallProgressPercentage: overallProgress,
      nearestTargetDateGoal: nearestTargetGoal,
      totalMonthlyRequiredContribution: totalMonthlyRequired.toFixed(2),
    };
  }
}

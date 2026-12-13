import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import { ApiError } from '../middleware/error.middleware.ts';
import { getIndiaBusinessDateString } from '../utils/validation.ts';
import { TransactionsService } from './transactions.service.ts';
import { NetWorthService } from './networth.service.ts';

/**
 * Application business-date timezone policy: Asia/Kolkata (IST, fixed UTC+05:30, no DST).
 * Aligns with `getIndiaBusinessDateString` and `TransactionsService`.
 */
const IST_OFFSET_MS = 330 * 60 * 1000;
const STRICT_POSITIVE_INT_REGEX = /^\d+$/;
const MIN_TREND_MONTHS = 1;
const MAX_TREND_MONTHS = 24;

export type ExpenseAllocationPeriod = 'current_month' | 'last_30_days' | 'all_time';

const SUPPORTED_EXPENSE_ALLOCATION_PERIODS: ReadonlySet<ExpenseAllocationPeriod> = new Set([
  'current_month',
  'last_30_days',
  'all_time',
]);

export interface IstMonthWindow {
  year: number;
  month: number; // 1..12
  key: string; // YYYY-MM
  label: string; // e.g. 'May'
  fullLabel: string; // e.g. 'May 2026'
  startIso: string; // Inclusive IST month start in UTC ISO format
  nextMonthStartIso: string; // Exclusive next IST month start in UTC ISO format
}

export class DashboardService {
  /**
   * Validates `months` query parameter for income-expense trend.
   * Accepts omitted (`undefined`, defaults to 6) or strict integer values from 1 through 24.
   */
  static parseIncomeExpenseTrendMonths(rawMonths: unknown): number {
    if (rawMonths === undefined) {
      return 6;
    }

    if (typeof rawMonths === 'number') {
      if (!Number.isInteger(rawMonths) || rawMonths < MIN_TREND_MONTHS || rawMonths > MAX_TREND_MONTHS) {
        throw new ApiError(
          400,
          `Invalid months parameter: must be an integer between ${MIN_TREND_MONTHS} and ${MAX_TREND_MONTHS}.`
        );
      }
      return rawMonths;
    }

    if (typeof rawMonths !== 'string') {
      throw new ApiError(
        400,
        `Invalid months parameter: expected a single integer between ${MIN_TREND_MONTHS} and ${MAX_TREND_MONTHS}.`
      );
    }

    const trimmed = rawMonths.trim();
    if (!STRICT_POSITIVE_INT_REGEX.test(trimmed)) {
      throw new ApiError(
        400,
        `Invalid months parameter '${rawMonths}': must be an integer between ${MIN_TREND_MONTHS} and ${MAX_TREND_MONTHS}.`
      );
    }

    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < MIN_TREND_MONTHS || parsed > MAX_TREND_MONTHS) {
      throw new ApiError(
        400,
        `Invalid months parameter '${rawMonths}': must be an integer between ${MIN_TREND_MONTHS} and ${MAX_TREND_MONTHS}.`
      );
    }

    return parsed;
  }

  /**
   * Validates `period` query parameter for expense allocation.
   * Accepts omitted (`undefined`, defaults to 'current_month') or exact supported values.
   */
  static parseExpenseAllocationPeriod(rawPeriod: unknown): ExpenseAllocationPeriod {
    if (rawPeriod === undefined) {
      return 'current_month';
    }

    if (typeof rawPeriod !== 'string') {
      throw new ApiError(
        400,
        "Invalid period: expected a single value of 'current_month', 'last_30_days', or 'all_time'."
      );
    }

    if (!SUPPORTED_EXPENSE_ALLOCATION_PERIODS.has(rawPeriod as ExpenseAllocationPeriod)) {
      throw new ApiError(
        400,
        "Invalid period: expected 'current_month', 'last_30_days', or 'all_time'."
      );
    }

    return rawPeriod as ExpenseAllocationPeriod;
  }

  /**
   * Builds exact UTC ISO boundaries `[startIso, nextMonthStartIso)` and timezone-safe
   * labels for an IST (Asia/Kolkata, UTC+05:30) calendar month shifted by `monthOffset`
   * from `(baseYear, baseMonth)`.
   */
  static getIstMonthWindowByOffset(
    baseYear: number,
    baseMonth: number,
    monthOffset: number
  ): IstMonthWindow {
    const totalMonths = baseYear * 12 + (baseMonth - 1) + monthOffset;
    const year = Math.floor(totalMonths / 12);
    const monthIndex = ((totalMonths % 12) + 12) % 12; // 0..11
    const month = monthIndex + 1; // 1..12

    const nextTotalMonths = totalMonths + 1;
    const nextYear = Math.floor(nextTotalMonths / 12);
    const nextMonthIndex = ((nextTotalMonths % 12) + 12) % 12;

    const startUtcMs = Date.UTC(year, monthIndex, 1, 0, 0, 0, 0) - IST_OFFSET_MS;
    const nextMonthStartUtcMs = Date.UTC(nextYear, nextMonthIndex, 1, 0, 0, 0, 0) - IST_OFFSET_MS;

    const labelDateUtc = new Date(Date.UTC(year, monthIndex, 1));
    const label = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'short',
    }).format(labelDateUtc);
    const fullLabel = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      month: 'long',
      year: 'numeric',
    }).format(labelDateUtc);

    const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;

    return {
      year,
      month,
      key,
      label,
      fullLabel,
      startIso: new Date(startUtcMs).toISOString(),
      nextMonthStartIso: new Date(nextMonthStartUtcMs).toISOString(),
    };
  }

  /**
   * Returns the current IST (Asia/Kolkata) calendar month window `[startIso, nextMonthStartIso)`
   * for the given reference instant, independent of server local timezone.
   */
  static getCurrentIstMonthWindow(referenceDate: Date = new Date()): IstMonthWindow {
    const istDateStr = getIndiaBusinessDateString(referenceDate);
    const [yearStr, monthStr] = istDateStr.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10);
    return this.getIstMonthWindowByOffset(year, month, 0);
  }

  static async getSummary(userId: string, referenceDate: Date = new Date()) {
    const client = await getRawPgClient();

    // 1. Get centralized Net Worth breakdown via NetWorthService
    const nwSummary = await NetWorthService.calculateNetWorth(userId);

    // 2. Monthly Cashflow (Current IST calendar month, exclusive of next month / future-dated transactions)
    const currentMonth = this.getCurrentIstMonthWindow(referenceDate);

    const monthlyFlowRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END), 0)::text as "monthlyIncome",
         COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount ELSE 0 END), 0)::text as "monthlyExpenses"
       FROM transactions
       WHERE user_id = $1
         AND transaction_date >= $2
         AND transaction_date < $3`,
      [userId, currentMonth.startIso, currentMonth.nextMonthStartIso]
    );

    const monthlyIncomeDec = new Decimal(monthlyFlowRes.rows[0]?.monthlyIncome || '0');
    const monthlyExpensesDec = new Decimal(monthlyFlowRes.rows[0]?.monthlyExpenses || '0');
    const monthlySavingsDec = monthlyIncomeDec.minus(monthlyExpensesDec);
    const savingsRate = monthlyIncomeDec.gt(0)
      ? Math.max(0, Math.round(monthlySavingsDec.dividedBy(monthlyIncomeDec).times(100).toNumber()))
      : 0;

    // 3. Recent Transactions
    const recentTxResult = await TransactionsService.getTransactions(userId, { limit: 8 });
    const recentTransactions = recentTxResult.items;

    return {
      netWorth: nwSummary.netWorth,
      totalAssets: nwSummary.totalAssets,
      totalLiabilities: nwSummary.totalLiabilityValue,
      totalAccountBalance: nwSummary.totalAccountValue,
      liquidAssets: nwSummary.liquidAssets,
      physicalAssetsValue: nwSummary.totalAssetValue,
      investmentValue: nwSummary.investmentValue,
      totalMonthlyEmi: nwSummary.totalMonthlyEmi,
      monthlyIncome: monthlyIncomeDec.toFixed(2),
      monthlyExpenses: monthlyExpensesDec.toFixed(2),
      monthlySavings: monthlySavingsDec.toFixed(2),
      savingsRate,
      recentTransactions,
      accountsCount: nwSummary.accountsCount,
      assetsCount: nwSummary.assetsCount,
      liabilitiesCount: nwSummary.liabilitiesCount,
      investmentsCount: nwSummary.investmentsCount,
    };
  }

  static async getNetWorthTrend(userId: string, period: '6M' | '1Y' = '6M') {
    return NetWorthService.getNetWorthTrend(userId, period);
  }

  static async getIncomeExpenseTrend(
    userId: string,
    monthsCount: number = 6,
    referenceDate: Date = new Date()
  ) {
    const validatedMonths = this.parseIncomeExpenseTrendMonths(monthsCount);
    const client = await getRawPgClient();

    const currentMonth = this.getCurrentIstMonthWindow(referenceDate);
    const months: IstMonthWindow[] = [];

    for (let i = validatedMonths - 1; i >= 0; i--) {
      months.push(this.getIstMonthWindowByOffset(currentMonth.year, currentMonth.month, -i));
    }

    const startDateIso = months[0].startIso;
    const endDateExclusiveIso = months[months.length - 1].nextMonthStartIso;

    // Group strictly by IST (Asia/Kolkata, UTC+05:30) calendar month rather than PG session timezone
    const txRes = await client.query(
      `SELECT
         to_char((transaction_date AT TIME ZONE 'UTC') + INTERVAL '5 hours 30 minutes', 'YYYY-MM') as month_key,
         COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END), 0)::text as income,
         COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount ELSE 0 END), 0)::text as expense
       FROM transactions
       WHERE user_id = $1
         AND transaction_date >= $2
         AND transaction_date < $3
       GROUP BY 1
       ORDER BY 1 ASC`,
      [userId, startDateIso, endDateExclusiveIso]
    );

    const monthMap = new Map<string, { income: Decimal; expense: Decimal }>();
    txRes.rows.forEach((row: any) => {
      const key = String(row.month_key || '').trim();
      if (!key) return;
      monthMap.set(key, {
        income: new Decimal(row.income || '0'),
        expense: new Decimal(row.expense || '0'),
      });
    });

    const result = months.map((m) => {
      const data = monthMap.get(m.key) || { income: new Decimal(0), expense: new Decimal(0) };
      const savings = data.income.minus(data.expense);
      const savingsRate = data.income.gt(0)
        ? Math.max(0, Math.round(savings.dividedBy(data.income).times(100).toNumber()))
        : 0;

      return {
        month: m.label,
        fullLabel: m.fullLabel,
        income: Number(data.income.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)),
        expense: Number(data.expense.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)),
        savings: Number(savings.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)),
        savingsRate,
      };
    });

    return result;
  }

  static async getExpenseAllocation(
    userId: string,
    period: ExpenseAllocationPeriod = 'current_month',
    referenceDate: Date = new Date()
  ) {
    const validatedPeriod = this.parseExpenseAllocationPeriod(period);
    const client = await getRawPgClient();
    let dateFilter = '';
    const values: any[] = [userId];

    if (validatedPeriod === 'current_month') {
      const currentMonth = this.getCurrentIstMonthWindow(referenceDate);
      dateFilter = `AND t.transaction_date >= $2 AND t.transaction_date < $3`;
      values.push(currentMonth.startIso, currentMonth.nextMonthStartIso);
    } else if (validatedPeriod === 'last_30_days') {
      const past30 = new Date(referenceDate.getTime() - 30 * 24 * 60 * 60 * 1000);
      dateFilter = `AND t.transaction_date >= $2`;
      values.push(past30.toISOString());
    }

    const res = await client.query(
      `SELECT
         COALESCE(c.id::text, 'uncat') as "categoryId",
         COALESCE(c.name, 'Uncategorized') as "categoryName",
         COALESCE(c.color, '#94A3B8') as "categoryColor",
         COALESCE(c.icon, 'Tag') as "categoryIcon",
         COALESCE(SUM(t.amount), 0)::text as "amount"
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.user_id = $1 AND t.type = 'EXPENSE' ${dateFilter}
       GROUP BY c.id, c.name, c.color, c.icon
       ORDER BY SUM(t.amount) DESC`,
      values
    );

    const items = res.rows.map((r: any) => ({
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      categoryColor: r.categoryColor,
      categoryIcon: r.categoryIcon,
      amountDec: new Decimal(r.amount || '0'),
    }));

    const totalExpenseDec = items.reduce((sum: Decimal, it: any) => sum.plus(it.amountDec), new Decimal(0));

    const categoriesWithPercentage = items.map((it: any) => ({
      categoryId: it.categoryId,
      categoryName: it.categoryName,
      categoryColor: it.categoryColor,
      categoryIcon: it.categoryIcon,
      amount: Number(it.amountDec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)),
      percentage: totalExpenseDec.gt(0)
        ? Number(it.amountDec.dividedBy(totalExpenseDec).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1))
        : 0,
    }));

    return {
      period: validatedPeriod,
      totalExpense: totalExpenseDec.toFixed(2),
      categories: categoriesWithPercentage,
    };
  }
}


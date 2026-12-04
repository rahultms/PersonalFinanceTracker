import { getRawPgClient } from '../db/index.ts';
import { TransactionsService } from './transactions.service.ts';
import { NetWorthService } from './networth.service.ts';

export class DashboardService {
  static async getSummary(userId: string) {
    const client = await getRawPgClient();

    // 1. Get centralized Net Worth breakdown via NetWorthService
    const nwSummary = await NetWorthService.calculateNetWorth(userId);

    // 2. Monthly Cashflow (Current calendar month)
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const monthlyFlowRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END), 0)::text as "monthlyIncome",
         COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount ELSE 0 END), 0)::text as "monthlyExpenses"
       FROM transactions
       WHERE user_id = $1 AND transaction_date >= $2`,
      [userId, startOfMonth.toISOString()]
    );

    const monthlyIncomeNum = Number(monthlyFlowRes.rows[0]?.monthlyIncome || '0');
    const monthlyExpensesNum = Number(monthlyFlowRes.rows[0]?.monthlyExpenses || '0');
    const monthlySavingsNum = monthlyIncomeNum - monthlyExpensesNum;
    const savingsRate =
      monthlyIncomeNum > 0
        ? Math.max(0, Math.round((monthlySavingsNum / monthlyIncomeNum) * 100))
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
      monthlyIncome: monthlyIncomeNum.toFixed(2),
      monthlyExpenses: monthlyExpensesNum.toFixed(2),
      monthlySavings: monthlySavingsNum.toFixed(2),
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

  static async getIncomeExpenseTrend(userId: string, monthsCount: number = 6) {
    const client = await getRawPgClient();
    const now = new Date();
    const months: { label: string; fullLabel: string; start: Date; end: Date }[] = [];

    for (let i = monthsCount - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const start = new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0);
      const end = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59);
      const label = d.toLocaleString('en-US', { month: 'short' });
      const fullLabel = d.toLocaleString('en-US', { month: 'long', year: 'numeric' });
      months.push({ label, fullLabel, start, end });
    }

    const startDate = months[0].start.toISOString();

    const txRes = await client.query(
      `SELECT
         date_trunc('month', transaction_date) as month_bucket,
         COALESCE(SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END), 0) as income,
         COALESCE(SUM(CASE WHEN type = 'EXPENSE' THEN amount ELSE 0 END), 0) as expense
       FROM transactions
       WHERE user_id = $1 AND transaction_date >= $2
       GROUP BY 1
       ORDER BY 1 ASC`,
      [userId, startDate]
    );

    const monthMap = new Map<string, { income: number; expense: number }>();
    txRes.rows.forEach((row: any) => {
      const d = new Date(row.month_bucket);
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      monthMap.set(key, {
        income: Number(row.income || '0'),
        expense: Number(row.expense || '0'),
      });
    });

    const result = months.map((m) => {
      const key = `${m.start.getFullYear()}-${m.start.getMonth()}`;
      const data = monthMap.get(key) || { income: 0, expense: 0 };
      const savings = data.income - data.expense;
      const savingsRate = data.income > 0 ? Math.max(0, Math.round((savings / data.income) * 100)) : 0;

      return {
        month: m.label,
        fullLabel: m.fullLabel,
        income: Math.round(data.income * 100) / 100,
        expense: Math.round(data.expense * 100) / 100,
        savings: Math.round(savings * 100) / 100,
        savingsRate,
      };
    });

    return result;
  }

  static async getExpenseAllocation(userId: string, period: 'current_month' | 'last_30_days' | 'all_time' = 'current_month') {
    const client = await getRawPgClient();
    let dateFilter = '';
    const values: any[] = [userId];

    if (period === 'current_month') {
      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);
      dateFilter = `AND t.transaction_date >= $2`;
      values.push(startOfMonth.toISOString());
    } else if (period === 'last_30_days') {
      const past30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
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
      amount: Number(r.amount || '0'),
    }));

    const totalExpense = items.reduce((sum: number, it: any) => sum + it.amount, 0);

    const categoriesWithPercentage = items.map((it: any) => ({
      ...it,
      percentage: totalExpense > 0 ? Math.round((it.amount / totalExpense) * 1000) / 10 : 0,
    }));

    return {
      period,
      totalExpense: totalExpense.toFixed(2),
      categories: categoriesWithPercentage,
    };
  }
}

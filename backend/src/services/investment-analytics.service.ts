import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import { PortfolioService } from './portfolio.service.ts';
import {
  AnalyticsPeriod,
  HistoricalPerformanceStatus,
  HistoricalPerformancePoint,
  PerformanceOverTime,
  ReturnBreakdown,
  AnalyticsAssetAllocation,
  PerformerHolding,
  TopBottomPerformers,
  InvestmentActivitySummary,
  MonthlyActivityTrend,
  InvestmentAnalyticsResponse,
  InvestmentInstrumentType,
  YearlyPerformanceResponse,
  YearlyCategoryPerformance,
  YearlyPerformanceSummary,
  MultiYearComparisonItem,
  MultiYearAssetClassStat,
  YearlyCategoryInstrumentDetail,
} from '../../../frontend/src/types/index.ts';

export interface ResolvedInstrument {
  id: string;
  userId: string;
  name: string;
  instrumentType: InvestmentInstrumentType;
  symbol: string | null;
  isin: string | null;
  exchange: string | null;
  currency: string;
  assetClass: string | null;
  category: string | null;
  metadata: Record<string, unknown> | null;
  isActive: boolean;
  resolvedAssetClass: string;
  resolvedCategory: string;
}

const INSTRUMENT_PALETTE = [
  '#6366F1', // Indigo
  '#06B6D4', // Cyan
  '#10B981', // Emerald
  '#F59E0B', // Amber
  '#EC4899', // Pink
  '#8B5CF6', // Violet
  '#3B82F6', // Blue
  '#14B8A6', // Teal
  '#F97316', // Orange
  '#84CC16', // Lime
];

export class InvestmentAnalyticsService {
  /**
   * Computes a consistent date window for periods and custom date ranges
   */
  static computeDateWindow(
    period: AnalyticsPeriod,
    customStartDate?: string,
    customEndDate?: string,
    earliestDate?: Date
  ): { startDate: Date; endDate: Date } {
    const now = new Date();
    let endWindowDate = customEndDate ? new Date(customEndDate) : now;
    if (customEndDate && customEndDate.length === 10) {
      endWindowDate = new Date(`${customEndDate}T23:59:59.999Z`);
    }

    let startWindowDate: Date;
    if (customStartDate) {
      startWindowDate = new Date(customStartDate);
      if (customStartDate.length === 10) {
        startWindowDate = new Date(`${customStartDate}T00:00:00.000Z`);
      }
    } else {
      switch (period) {
        case '1M':
          startWindowDate = new Date(endWindowDate.getTime() - 30 * 24 * 60 * 60 * 1000);
          break;
        case '3M':
          startWindowDate = new Date(endWindowDate.getTime() - 90 * 24 * 60 * 60 * 1000);
          break;
        case '6M':
          startWindowDate = new Date(endWindowDate.getTime() - 180 * 24 * 60 * 60 * 1000);
          break;
        case '1Y':
          startWindowDate = new Date(endWindowDate.getTime() - 365 * 24 * 60 * 60 * 1000);
          break;
        case '3Y':
          startWindowDate = new Date(endWindowDate.getTime() - 3 * 365 * 24 * 60 * 60 * 1000);
          break;
        case '5Y':
          startWindowDate = new Date(endWindowDate.getTime() - 5 * 365 * 24 * 60 * 60 * 1000);
          break;
        case 'ALL':
        default:
          startWindowDate = earliestDate ? new Date(earliestDate) : new Date(0);
          break;
      }
    }

    return { startDate: startWindowDate, endDate: endWindowDate };
  }

  /**
   * Main entry point for comprehensive Investment Analytics
   */
  static async getPortfolioAnalytics(
    userId: string,
    options?: {
      period?: AnalyticsPeriod;
      startDate?: string;
      endDate?: string;
      customStartDate?: string;
      customEndDate?: string;
      accountId?: string;
    }
  ): Promise<InvestmentAnalyticsResponse> {
    const client = await getRawPgClient();
    const period: AnalyticsPeriod = options?.period || '1Y';
    const effectiveStartDate = options?.startDate ?? options?.customStartDate;
    const effectiveEndDate = options?.endDate ?? options?.customEndDate;

    // 1. Account ownership validation if accountId is passed
    if (options?.accountId) {
      const accCheck = await client.query(
        `SELECT id FROM investment_accounts WHERE id = $1 AND user_id = $2 AND is_active = TRUE`,
        [options.accountId, userId]
      );
      if (accCheck.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }
    }

    // Determine earliest transaction date for unified date window computation
    const earliestTxRes = await client.query(
      `SELECT MIN(tx.transaction_date) as "minDate"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE)
         ${options?.accountId ? 'AND tx.investment_account_id = $2' : ''}`,
      options?.accountId ? [userId, options.accountId] : [userId]
    );
    const earliestTxDate = earliestTxRes.rows[0]?.minDate ? new Date(earliestTxRes.rows[0].minDate) : undefined;
    const dateWindow = InvestmentAnalyticsService.computeDateWindow(
      period,
      effectiveStartDate,
      effectiveEndDate,
      earliestTxDate
    );

    // 2. Fetch authoritative Portfolio Summary (Single Source of Truth) - scoped to accountId
    const summary = await PortfolioService.getPortfolioSummary(userId, options?.accountId);

    // 3. Asset Allocation (By Type & By Account reused directly from PortfolioService) - scoped to accountId
    const [allocByType, allocByAccount] = await Promise.all([
      PortfolioService.getAllocationByType(userId, options?.accountId),
      PortfolioService.getAllocationByAccount(userId, options?.accountId),
    ]);

    // Allocation by Instrument - scoped to accountId
    const instrumentAllocRes = await client.query(
      `SELECT 
         i.id as "instrumentId",
         i.symbol,
         i.name,
         i.instrument_type as "instrumentType",
         COALESCE(SUM(h.invested_amount), 0)::text as "investedAmount",
         COALESCE(SUM(h.current_value), 0)::text as "currentValue"
       FROM investment_holdings h
       JOIN investment_instruments i ON i.id = h.instrument_id
       JOIN investment_accounts a ON a.id = h.investment_account_id
       WHERE h.user_id = $1 AND h.is_active = TRUE AND i.is_active = TRUE AND a.is_active = TRUE
         ${options?.accountId ? 'AND h.investment_account_id = $2' : ''}
       GROUP BY i.id, i.symbol, i.name, i.instrument_type
       HAVING SUM(h.current_value) > 0 OR SUM(h.invested_amount) > 0
       ORDER BY SUM(h.current_value) DESC`,
      options?.accountId ? [userId, options.accountId] : [userId]
    );

    let totalInstValDec = new Decimal(0);
    const instrumentRows = instrumentAllocRes.rows.map((row: any) => {
      const cv = new Decimal(row.currentValue || '0');
      totalInstValDec = totalInstValDec.plus(cv);
      return {
        ...row,
        currentValueDec: cv,
        investedAmountDec: new Decimal(row.investedAmount || '0'),
      };
    });

    const instrumentsAllocation = instrumentRows.map((row: any, idx: number) => {
      const pct = totalInstValDec.gt(0)
        ? Number(row.currentValueDec.dividedBy(totalInstValDec).times(100).toFixed(1))
        : 0;
      return {
        instrumentId: row.instrumentId,
        symbol: row.symbol,
        name: row.name,
        instrumentType: row.instrumentType as InvestmentInstrumentType,
        currentValue: row.currentValueDec.toFixed(2),
        investedAmount: row.investedAmountDec.toFixed(2),
        percentage: pct,
        color: INSTRUMENT_PALETTE[idx % INSTRUMENT_PALETTE.length],
      };
    });

    const assetAllocation: AnalyticsAssetAllocation = {
      byAssetType: allocByType,
      byAccount: allocByAccount,
      byInstrument: {
        totalValue: totalInstValDec.toFixed(2),
        instruments: instrumentsAllocation,
      },
    };

    // 4. Return Breakdown (Capital Gain vs Income vs Realized vs Unrealized)
    const realizedGainDec = new Decimal(summary.realizedPnl || '0');
    const unrealizedGainDec = new Decimal(summary.unrealizedPnl || '0');
    const capitalGainDec = realizedGainDec.plus(unrealizedGainDec);
    const dividendIncomeDec = new Decimal(summary.dividendIncome || '0');
    const interestIncomeDec = new Decimal(summary.interestIncome || '0');
    const totalIncomeDec = dividendIncomeDec.plus(interestIncomeDec);
    const totalGainDec = capitalGainDec.plus(totalIncomeDec);

    let capitalGainPct: number | null = null;
    let incomePct: number | null = null;
    if (!totalGainDec.isZero()) {
      const absTotal = totalGainDec.abs();
      capitalGainPct = Number(capitalGainDec.dividedBy(absTotal).times(100).toFixed(1));
      incomePct = Number(totalIncomeDec.dividedBy(absTotal).times(100).toFixed(1));
    }

    const returnBreakdown: ReturnBreakdown = {
      realizedGain: realizedGainDec.toFixed(2),
      unrealizedGain: unrealizedGainDec.toFixed(2),
      capitalGain: capitalGainDec.toFixed(2),
      dividendIncome: dividendIncomeDec.toFixed(2),
      interestIncome: interestIncomeDec.toFixed(2),
      totalIncome: totalIncomeDec.toFixed(2),
      totalGain: totalGainDec.toFixed(2),
      capitalGainPct,
      incomePct,
    };

    // 5. Holding-Level Analytics (Top / Bottom Performers) - scoped to accountId
    const performers = await this.getTopBottomPerformers(userId, options?.accountId, summary.currentValue);

    // 6. Investment Activity & Cash Flow History - scoped to accountId and period date range
    const activityDateRange = period === 'ALL' && !effectiveStartDate ? undefined : dateWindow;
    const activity = await this.getInvestmentActivity(userId, options?.accountId, activityDateRange);

    // 7. Performance Over Time (Historical Timeline) - scoped to accountId
    const performanceOverTime = await this.getPerformanceOverTime(
      userId,
      period,
      effectiveStartDate,
      effectiveEndDate,
      options?.accountId
    );

    const nowIso = new Date().toISOString();

    return {
      summary,
      performanceOverTime,
      returnBreakdown,
      assetAllocation,
      performers,
      activity,
      metadata: {
        period,
        startDate: performanceOverTime.startDate,
        endDate: performanceOverTime.endDate,
        accountId: options?.accountId || null,
        asOfDate: nowIso,
      },
    };
  }

  /**
   * Calculate Holding-Level Performance and Rank Top & Bottom Performers
   */
  private static async getTopBottomPerformers(
    userId: string,
    accountId?: string,
    totalPortfolioValueStr: string = '0'
  ): Promise<TopBottomPerformers> {
    const client = await getRawPgClient();
    const totalPortfolioValDec = new Decimal(totalPortfolioValueStr || '0');

    const params: any[] = [userId];
    let whereClause = `h.user_id = $1 AND h.is_active = TRUE AND i.is_active = TRUE AND a.is_active = TRUE`;
    if (accountId) {
      params.push(accountId);
      whereClause += ` AND h.investment_account_id = $2`;
    }

    const res = await client.query(
      `SELECT 
         h.id,
         h.instrument_id as "instrumentId",
         i.symbol,
         i.name,
         i.instrument_type as "instrumentType",
         i.exchange,
         a.name as "accountName",
         a.platform,
         h.invested_amount::text as "investedAmount",
         h.current_value::text as "currentValue",
         (h.current_value - h.invested_amount)::text as "unrealizedPnl",
         COALESCE(sell_tx.realized_pnl_sum, 0)::text as "realizedPnl",
         COALESCE(div_tx.dividend_income_sum, 0)::text as "dividendIncome"
       FROM investment_holdings h
       JOIN investment_instruments i ON i.id = h.instrument_id
       JOIN investment_accounts a ON a.id = h.investment_account_id
       LEFT JOIN LATERAL (
         SELECT SUM(realized_pnl) as realized_pnl_sum
         FROM investment_transactions
         WHERE user_id = h.user_id 
           AND investment_account_id = h.investment_account_id 
           AND instrument_id = h.instrument_id
           AND transaction_type = 'SELL'
       ) sell_tx ON TRUE
       LEFT JOIN LATERAL (
         SELECT SUM(net_amount) as dividend_income_sum
         FROM investment_transactions
         WHERE user_id = h.user_id 
           AND investment_account_id = h.investment_account_id 
           AND instrument_id = h.instrument_id
           AND transaction_type = 'DIVIDEND'
       ) div_tx ON TRUE
       WHERE ${whereClause}
       ORDER BY h.current_value DESC`,
      params
    );

    const holdings: PerformerHolding[] = res.rows.map((row: any) => {
      const invDec = new Decimal(row.investedAmount || '0');
      const valDec = new Decimal(row.currentValue || '0');
      const unrlPnlDec = new Decimal(row.unrealizedPnl || '0');
      const rlPnlDec = new Decimal(row.realizedPnl || '0');
      const divDec = new Decimal(row.dividendIncome || '0');
      const totalGainDec = unrlPnlDec.plus(rlPnlDec).plus(divDec);

      // Return % calculation with zero-cost edge case handling
      let returnPct: number | null = null;
      if (invDec.gt(0)) {
        returnPct = Number(totalGainDec.dividedBy(invDec).times(100).toFixed(2));
      } else if (invDec.isZero() && valDec.gt(0)) {
        returnPct = 100.0;
      } else if (invDec.isZero() && valDec.isZero()) {
        returnPct = 0;
      }

      // Portfolio Weight %
      const weightPct = totalPortfolioValDec.gt(0)
        ? Number(valDec.dividedBy(totalPortfolioValDec).times(100).toFixed(2))
        : 0;

      return {
        id: row.id,
        instrumentId: row.instrumentId,
        symbol: row.symbol,
        name: row.name,
        instrumentType: row.instrumentType,
        exchange: row.exchange,
        accountName: row.accountName,
        platform: row.platform,
        investedAmount: invDec.toFixed(2),
        currentValue: valDec.toFixed(2),
        unrealizedPnl: unrlPnlDec.toFixed(2),
        realizedPnl: rlPnlDec.toFixed(2),
        dividendIncome: divDec.toFixed(2),
        totalGain: totalGainDec.toFixed(2),
        returnPct,
        portfolioWeightPct: weightPct,
      };
    });

    // Rank by returnPct descending (with fallback to totalGain)
    const sortedDesc = [...holdings].sort((a, b) => {
      const aVal = a.returnPct ?? (new Decimal(a.totalGain).toNumber());
      const bVal = b.returnPct ?? (new Decimal(b.totalGain).toNumber());
      return bVal - aVal;
    });

    const top = sortedDesc.slice(0, 5);
    const bottom = [...sortedDesc].reverse().slice(0, 5);

    return {
      top,
      bottom,
      allRanked: sortedDesc,
    };
  }

  /**
   * Calculate Investment Activity Metrics (Contributions, Withdrawals, Sips, Dividends, Trends)
   * Scoped to accountId and period dateRange when provided
   */
  private static async getInvestmentActivity(
    userId: string,
    accountId?: string,
    dateRange?: { startDate: Date; endDate: Date }
  ): Promise<InvestmentActivitySummary> {
    const client = await getRawPgClient();

    const params: any[] = [userId];
    let accFilter = '';
    if (accountId) {
      params.push(accountId);
      accFilter = `AND tx.investment_account_id = $${params.length}`;
    }

    let dateFilterTx = '';
    if (dateRange) {
      params.push(dateRange.startDate.toISOString());
      const sIdx = params.length;
      params.push(dateRange.endDate.toISOString());
      const eIdx = params.length;
      dateFilterTx = `AND tx.transaction_date >= $${sIdx} AND tx.transaction_date <= $${eIdx}`;
    }

    // 1. Transaction aggregations (active investment accounts & active instruments)
    const aggRes = await client.query(
      `SELECT 
         COUNT(tx.id) FILTER (WHERE tx.transaction_type = 'BUY')::int as "buyCount",
         COUNT(tx.id) FILTER (WHERE tx.transaction_type = 'SELL')::int as "sellCount",
         COUNT(tx.id) FILTER (WHERE tx.transaction_type = 'DIVIDEND')::int as "dividendCount",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'BUY' THEN tx.net_amount ELSE 0 END), 0)::text as "totalContributions",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'SELL' THEN tx.net_amount ELSE 0 END), 0)::text as "totalWithdrawals",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'DIVIDEND' THEN tx.net_amount ELSE 0 END), 0)::text as "totalDividendIncome",
         COALESCE(SUM(tx.fees + tx.taxes + CASE WHEN tx.transaction_type = 'FEE' THEN tx.net_amount ELSE 0 END), 0)::text as "totalFeesAndTaxes"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE) ${accFilter} ${dateFilterTx}`,
      params
    );

    const aggRow = aggRes.rows[0] || {};
    const totalContributionsDec = new Decimal(aggRow.totalContributions || '0');
    const totalWithdrawalsDec = new Decimal(aggRow.totalWithdrawals || '0');
    const netInvestedCapitalDec = totalContributionsDec.minus(totalWithdrawalsDec);

    // 2. SIP Contributions (from sip executions in period)
    const sipParams: any[] = [userId];
    let sipAccFilter = '';
    if (accountId) {
      sipParams.push(accountId);
      sipAccFilter = `AND sp.investment_account_id = $${sipParams.length}`;
    }
    let sipDateFilter = '';
    if (dateRange) {
      sipParams.push(dateRange.startDate.toISOString());
      const sIdx = sipParams.length;
      sipParams.push(dateRange.endDate.toISOString());
      const eIdx = sipParams.length;
      sipDateFilter = `AND se.execution_date >= $${sIdx} AND se.execution_date <= $${eIdx}`;
    }

    const sipRes = await client.query(
      `SELECT COALESCE(SUM(se.amount), 0)::text as "sipContributions"
       FROM sip_executions se
       JOIN sip_plans sp ON sp.id = se.sip_plan_id
       JOIN investment_accounts a ON a.id = sp.investment_account_id
       JOIN investment_instruments i ON i.id = sp.instrument_id
       WHERE se.user_id = $1 AND se.status = 'EXECUTED'
         AND a.is_active = TRUE AND i.is_active = TRUE
         ${sipAccFilter}
         ${sipDateFilter}`,
      sipParams
    );
    const sipContributions = new Decimal(sipRes.rows[0]?.sipContributions || '0').toFixed(2);

    // 3. Monthly activity trends (active investment accounts & active instruments)
    const trendsRes = await client.query(
      `SELECT 
         to_char(tx.transaction_date, 'YYYY-MM') as "month",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'BUY' THEN tx.net_amount ELSE 0 END), 0)::text as "contributions",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'SELL' THEN tx.net_amount ELSE 0 END), 0)::text as "withdrawals",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'DIVIDEND' THEN tx.net_amount ELSE 0 END), 0)::text as "dividends",
         COUNT(tx.id)::int as "transactionCount"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE) ${accFilter} ${dateFilterTx}
       GROUP BY to_char(tx.transaction_date, 'YYYY-MM')
       ORDER BY to_char(tx.transaction_date, 'YYYY-MM') ASC`,
      params
    );

    const trends: MonthlyActivityTrend[] = trendsRes.rows.map((r: any) => {
      const contribDec = new Decimal(r.contributions || '0');
      const withdrDec = new Decimal(r.withdrawals || '0');
      const netFlowDec = contribDec.minus(withdrDec);
      return {
        month: r.month,
        contributions: contribDec.toFixed(2),
        withdrawals: withdrDec.toFixed(2),
        dividends: new Decimal(r.dividends || '0').toFixed(2),
        netFlow: netFlowDec.toFixed(2),
        transactionCount: Number(r.transactionCount || 0),
      };
    });

    return {
      totalContributions: totalContributionsDec.toFixed(2),
      totalWithdrawals: totalWithdrawalsDec.toFixed(2),
      netInvestedCapital: netInvestedCapitalDec.toFixed(2),
      buyCount: Number(aggRow.buyCount || 0),
      sellCount: Number(aggRow.sellCount || 0),
      dividendCount: Number(aggRow.dividendCount || 0),
      totalDividendIncome: new Decimal(aggRow.totalDividendIncome || '0').toFixed(2),
      sipContributions,
      totalFeesAndTaxes: new Decimal(aggRow.totalFeesAndTaxes || '0').toFixed(2),
      trends,
    };
  }

  /**
   * Authoritative Historical Performance Timeline Calculation
   * Computes exact point-in-time holdings and market valuations using Decimal arithmetic
   */
  static async getPerformanceOverTime(
    userId: string,
    period: AnalyticsPeriod,
    customStartDate?: string,
    customEndDate?: string,
    accountId?: string
  ): Promise<PerformanceOverTime> {
    const client = await getRawPgClient();

    // 1. Fetch user's active-portfolio transactions in chronological order
    const txParams: any[] = [userId];
    let txQuery = `SELECT 
         tx.id,
         tx.instrument_id as "instrumentId",
         tx.transaction_type as "transactionType",
         tx.transaction_date as "transactionDate",
         tx.quantity::text as "quantity",
         tx.price::text as "price",
         tx.net_amount::text as "netAmount",
         tx.realized_pnl::text as "realizedPnl"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE)`;
    if (accountId) {
      txParams.push(accountId);
      txQuery += ` AND tx.investment_account_id = $2`;
    }
    txQuery += ` ORDER BY tx.transaction_date ASC`;

    const txRes = await client.query(txQuery, txParams);
    const transactions = txRes.rows;

    // Handle NO_DATA edge case
    if (transactions.length === 0) {
      const nowStr = new Date().toISOString().slice(0, 10);
      return {
        period,
        startDate: nowStr,
        endDate: nowStr,
        status: 'NO_DATA',
        message: 'No investment transactions or holdings found.',
        points: [],
      };
    }

    // 2. Fetch all historical market prices for instruments the user traded
    const instIds = Array.from(new Set(transactions.map((t: any) => t.instrumentId).filter(Boolean)));
    let pricesByInstrument: Record<string, Array<{ price: Decimal; timestamp: number }>> = {};

    if (instIds.length > 0) {
      const priceRes = await client.query(
        `SELECT 
           instrument_id as "instrumentId",
           price::text as "price",
           price_timestamp as "priceTimestamp"
         FROM market_prices
         WHERE instrument_id = ANY($1)
         ORDER BY price_timestamp ASC`,
        [instIds]
      );

      for (const p of priceRes.rows) {
        if (!pricesByInstrument[p.instrumentId]) {
          pricesByInstrument[p.instrumentId] = [];
        }
        pricesByInstrument[p.instrumentId].push({
          price: new Decimal(p.price || '0'),
          timestamp: new Date(p.priceTimestamp).getTime(),
        });
      }
    }

    // 3. Determine start & end date window using unified computeDateWindow
    const earliestTxDate = new Date(transactions[0].transactionDate);
    const dateWindow = InvestmentAnalyticsService.computeDateWindow(
      period,
      customStartDate,
      customEndDate,
      earliestTxDate
    );
    const startWindowDate = dateWindow.startDate;
    const endWindowDate = dateWindow.endDate;

    // Check if user has sufficient history (at least 2 distinct calendar days)
    const distinctDates = new Set(
      transactions.map((t: any) => new Date(t.transactionDate).toISOString().slice(0, 10))
    );
    const now = new Date();
    distinctDates.add(now.toISOString().slice(0, 10));

    if (distinctDates.size < 2) {
      return {
        period,
        startDate: startWindowDate.toISOString().slice(0, 10),
        endDate: endWindowDate.toISOString().slice(0, 10),
        status: 'INSUFFICIENT_HISTORY',
        isEstimated: false,
        message: 'Insufficient historical data for performance charting. At least two distinct dates are required.',
        points: [],
      };
    }

    // 4. Generate sample timeline dates
    const sampleDates: string[] = [];
    const stepDays = period === '1M' ? 2 : period === '3M' ? 5 : period === '6M' ? 10 : 15;
    const startMs = Math.max(startWindowDate.getTime(), earliestTxDate.getTime());
    const endMs = endWindowDate.getTime();

    // Add key transaction dates in window
    for (const tx of transactions) {
      const txMs = new Date(tx.transactionDate).getTime();
      if (txMs >= startMs && txMs <= endMs) {
        sampleDates.push(new Date(tx.transactionDate).toISOString().slice(0, 10));
      }
    }

    // Add regular interval steps
    for (let t = startMs; t < endMs; t += stepDays * 24 * 60 * 60 * 1000) {
      sampleDates.push(new Date(t).toISOString().slice(0, 10));
    }

    // Always include end date
    sampleDates.push(endWindowDate.toISOString().slice(0, 10));

    // Deduplicate and sort chronologically
    const sortedSampleDates = Array.from(new Set(sampleDates)).sort();

    // 5. Compute point-in-time portfolio valuation on each sample date
    const points: HistoricalPerformancePoint[] = [];
    let usedMarketPricesCount = 0;
    let usedTxFallbackCount = 0;
    let zeroPriceHoldingCount = 0;

    for (const dStr of sortedSampleDates) {
      const dEndMs = new Date(`${dStr}T23:59:59.999Z`).getTime();

      // Transactions up to date D
      const txsUpToD = transactions.filter(
        (t: any) => new Date(t.transactionDate).getTime() <= dEndMs
      );

      if (txsUpToD.length === 0) {
        continue;
      }

      // Reconstruct holding quantities & cost basis on date D
      interface TempHolding {
        qty: Decimal;
        invested: Decimal;
        latestTxPrice: Decimal;
      }
      const holdingsOnD: Record<string, TempHolding> = {};

      for (const tx of txsUpToD) {
        const instId = tx.instrumentId;
        if (!holdingsOnD[instId]) {
          holdingsOnD[instId] = {
            qty: new Decimal(0),
            invested: new Decimal(0),
            latestTxPrice: new Decimal(tx.price || '0'),
          };
        }

        const h = holdingsOnD[instId];
        const txQty = new Decimal(tx.quantity || '0');
        const txNet = new Decimal(tx.netAmount || '0');

        if (tx.transactionType === 'BUY') {
          h.qty = h.qty.plus(txQty);
          h.invested = h.invested.plus(txNet);
          if (new Decimal(tx.price || '0').gt(0)) {
            h.latestTxPrice = new Decimal(tx.price);
          }
        } else if (tx.transactionType === 'SELL') {
          if (h.qty.gt(0)) {
            const fractionSold = Decimal.min(new Decimal(1), txQty.dividedBy(h.qty));
            h.invested = h.invested.minus(h.invested.times(fractionSold));
            h.qty = h.qty.minus(txQty);
            if (h.qty.lte(0)) {
              h.qty = new Decimal(0);
              h.invested = new Decimal(0);
            }
          }
          if (new Decimal(tx.price || '0').gt(0)) {
            h.latestTxPrice = new Decimal(tx.price);
          }
        }
      }

      // Compute total invested and total market valuation on date D
      let totalInvOnD = new Decimal(0);
      let totalValOnD = new Decimal(0);

      for (const [instId, h] of Object.entries(holdingsOnD)) {
        if (h.qty.gt(0)) {
          totalInvOnD = totalInvOnD.plus(h.invested);

          // Find market price on or before date D
          let priceOnD = h.latestTxPrice;
          const instPrices = pricesByInstrument[instId] || [];
          const eligiblePrices = instPrices.filter((p) => p.timestamp <= dEndMs);
          if (eligiblePrices.length > 0) {
            priceOnD = eligiblePrices[eligiblePrices.length - 1].price;
            usedMarketPricesCount++;
          } else if (priceOnD.gt(0)) {
            usedTxFallbackCount++;
          } else {
            zeroPriceHoldingCount++;
          }

          const holdingVal = h.qty.times(priceOnD);
          totalValOnD = totalValOnD.plus(holdingVal);
        }
      }

      const netPnlOnD = totalValOnD.minus(totalInvOnD);
      const returnPctOnD = totalInvOnD.gt(0)
        ? Number(netPnlOnD.dividedBy(totalInvOnD).times(100).toFixed(2))
        : 0;

      points.push({
        date: dStr,
        investedAmount: totalInvOnD.toFixed(2),
        portfolioValue: totalValOnD.toFixed(2),
        netPnl: netPnlOnD.toFixed(2),
        returnPct: returnPctOnD,
      });
    }

    if (points.length < 2) {
      return {
        period,
        startDate: startWindowDate.toISOString().slice(0, 10),
        endDate: endWindowDate.toISOString().slice(0, 10),
        status: 'INSUFFICIENT_HISTORY',
        isEstimated: false,
        message: 'Insufficient historical data points in the selected date range.',
        points,
      };
    }

    // Check if valid prices were completely missing
    if (usedMarketPricesCount === 0 && usedTxFallbackCount === 0 && zeroPriceHoldingCount > 0) {
      return {
        period,
        startDate: points[0].date,
        endDate: points[points.length - 1].date,
        status: 'INSUFFICIENT_PRICE_DATA',
        isEstimated: false,
        message: 'Historical market price data is insufficient for this date range.',
        points: [],
      };
    }

    const isEstimated = usedTxFallbackCount > 0;
    let status: HistoricalPerformanceStatus = 'AVAILABLE';
    let message: string | undefined = undefined;

    if (isEstimated) {
      status = 'ESTIMATED';
      message = usedMarketPricesCount > 0
        ? 'Historical valuations combine recorded market quotes with estimated transaction prices for periods with missing quotes.'
        : 'Historical valuations are estimated using transaction execution prices due to limited historical market quotes.';
    }

    const firstPt = points[0];
    const lastPt = points[points.length - 1];
    const startValDec = new Decimal(firstPt.portfolioValue);
    const endValDec = new Decimal(lastPt.portfolioValue);
    let periodReturnPct: number | null = null;
    if (startValDec.gt(0)) {
      periodReturnPct = Number(endValDec.minus(startValDec).dividedBy(startValDec).times(100).toFixed(2));
    }

    return {
      period,
      startDate: points[0].date,
      endDate: points[points.length - 1].date,
      status,
      isEstimated,
      message,
      points,
      startValue: firstPt.portfolioValue,
      endValue: lastPt.portfolioValue,
      periodReturnPct,
    };
  }

  /**
   * YEARLY INVESTMENT PERFORMANCE BY ASSET CATEGORY
   * Computes annual point-in-time performance, year-end valuation, profit/loss,
   * and cash-flow-adjusted (Modified Dietz) returns partitioned by Asset Class and Equity Category.
   */
  static async getYearlyPerformanceByCategory(
    userId: string,
    options?: {
      year?: number;
      accountId?: string;
      assetClass?: string;
      category?: string;
    }
  ): Promise<YearlyPerformanceResponse> {
    const client = await getRawPgClient();

    // Validate account ownership if accountId is passed
    if (options?.accountId) {
      const accCheck = await client.query(
        `SELECT id FROM investment_accounts WHERE id = $1 AND user_id = $2 AND is_active = TRUE`,
        [options.accountId, userId]
      );
      if (accCheck.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }
    }

    // 1. Fetch user's instruments with classification fields
    const instRes = await client.query(
      `SELECT id, user_id as "userId", name, instrument_type as "instrumentType",
              symbol, isin, exchange, currency, asset_class as "assetClass", category as "category",
              metadata, is_active as "isActive"
       FROM investment_instruments
       WHERE user_id = $1`,
      [userId]
    );
    const instruments = instRes.rows;
    const instrumentMap: Record<string, ResolvedInstrument> = {};
    for (const inst of instruments) {
      const classification = resolveInstrumentClassification(inst);
      instrumentMap[inst.id] = {
        ...inst,
        resolvedAssetClass: classification.assetClass,
        resolvedCategory: classification.category,
      };
    }

    // 2. Fetch active-portfolio investment transactions for the user (scoped to accountId if provided)
    const txParams: unknown[] = [userId];
    let txQuery = `SELECT 
         tx.id,
         tx.instrument_id as "instrumentId",
         tx.investment_account_id as "investmentAccountId",
         tx.transaction_type as "transactionType",
         tx.transaction_date as "transactionDate",
         tx.quantity::text as "quantity",
         tx.price::text as "price",
         tx.gross_amount::text as "grossAmount",
         tx.net_amount::text as "netAmount",
         tx.realized_pnl::text as "realizedPnl",
         tx.fees::text as "fees",
         tx.taxes::text as "taxes"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE)`;
    if (options?.accountId) {
      txParams.push(options.accountId);
      txQuery += ` AND tx.investment_account_id = $2`;
    }
    txQuery += ` ORDER BY transaction_date ASC`;

    const txRes = await client.query(txQuery, txParams);
    const transactions = txRes.rows;

    // 3. Determine available years
    const currentYear = new Date().getUTCFullYear();
    const yearsSet = new Set<number>();
    for (const tx of transactions) {
      const d = new Date(tx.transactionDate);
      const y = d.getUTCFullYear();
      if (!isNaN(y)) {
        yearsSet.add(y);
      }
    }
    yearsSet.add(currentYear);
    const availableYears = Array.from(yearsSet).sort((a, b) => a - b);

    // Selected year resolution: default to passed year, or current year
    let selectedYear = options?.year ? Math.floor(options.year) : currentYear;
    if (!availableYears.includes(selectedYear) && availableYears.length > 0) {
      if (selectedYear < 2000 || selectedYear > 2100) {
        selectedYear = availableYears[availableYears.length - 1];
      }
    }

    // 4. Fetch historical market prices for all traded instruments
    const instIds = Object.keys(instrumentMap);
    const pricesByInstrument: Record<string, Array<{ price: Decimal; timestamp: number }>> = {};
    if (instIds.length > 0) {
      const priceRes = await client.query(
        `SELECT 
           instrument_id as "instrumentId",
           price::text as "price",
           price_timestamp as "priceTimestamp"
         FROM market_prices
         WHERE instrument_id = ANY($1)
         ORDER BY price_timestamp ASC`,
        [instIds]
      );
      for (const p of priceRes.rows) {
        if (!pricesByInstrument[p.instrumentId]) {
          pricesByInstrument[p.instrumentId] = [];
        }
        pricesByInstrument[p.instrumentId].push({
          price: new Decimal(p.price || '0'),
          timestamp: new Date(p.priceTimestamp).getTime(),
        });
      }
    }

    // Helper to find latest historical market price on or before a given timestamp
    const getPriceOnOrBefore = (
      instId: string,
      timestamp: number,
      minTimestamp?: number
    ): Decimal | null => {
      const prices = pricesByInstrument[instId];
      if (!prices || prices.length === 0) return null;
      let eligible: Decimal | null = null;
      for (const p of prices) {
        if (p.timestamp <= timestamp) {
          if (minTimestamp === undefined || p.timestamp >= minTimestamp) {
            eligible = p.price;
          }
        } else {
          break;
        }
      }
      return eligible;
    };

    // Helper to evaluate performance for a given year and optional filters
    const evaluateYear = (
      year: number,
      filterAssetClass?: string,
      filterCategory?: string
    ) => {
      const tStartMs = Date.UTC(year, 0, 1, 0, 0, 0, 0);
      const isCurrentYear = year === currentYear;
      const tEndMs = isCurrentYear
        ? Date.now()
        : Date.UTC(year, 11, 31, 23, 59, 59, 999);

      // Replay holdings and cash flows per instrument
      const holdingsAtStart: Record<string, { qty: Decimal; costBasis: Decimal }> = {};
      const holdingsAtEnd: Record<string, { qty: Decimal; costBasis: Decimal }> = {};
      const yearActivity: Record<
        string,
        {
          contributions: Decimal;
          withdrawals: Decimal;
          realizedPnl: Decimal;
          dividendIncome: Decimal;
          cashFlows: Array<{ amount: Decimal; timestamp: number }>;
          sales: Array<{ qty: Decimal; netAmount: Decimal; realizedPnl: Decimal }>;
        }
      > = {};

      for (const instId of instIds) {
        holdingsAtStart[instId] = { qty: new Decimal(0), costBasis: new Decimal(0) };
        holdingsAtEnd[instId] = { qty: new Decimal(0), costBasis: new Decimal(0) };
        yearActivity[instId] = {
          contributions: new Decimal(0),
          withdrawals: new Decimal(0),
          realizedPnl: new Decimal(0),
          dividendIncome: new Decimal(0),
          cashFlows: [],
          sales: [],
        };
      }

      for (const tx of transactions) {
        const txMs = new Date(tx.transactionDate).getTime();
        if (txMs > tEndMs) continue;

        const instId = tx.instrumentId;
        if (!instId || !holdingsAtEnd[instId]) continue;

        const txType = (tx.transactionType || '').toUpperCase().trim();
        const txQty = new Decimal(tx.quantity || '0');
        const netAmount = new Decimal(tx.netAmount || '0');
        const realizedPnl = new Decimal(tx.realizedPnl || '0');

        // Before evaluation window: update holdingsAtStart
        if (txMs < tStartMs) {
          if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
            holdingsAtStart[instId].qty = holdingsAtStart[instId].qty.plus(txQty);
            holdingsAtStart[instId].costBasis = holdingsAtStart[instId].costBasis.plus(netAmount);
          } else if (txType === 'SELL') {
            const curQty = holdingsAtStart[instId].qty;
            const curCost = holdingsAtStart[instId].costBasis;
            if (curQty.gt(0)) {
              const fraction = txQty.div(curQty);
              const costSold = curCost.times(fraction);
              holdingsAtStart[instId].costBasis = Decimal.max(0, curCost.minus(costSold));
              holdingsAtStart[instId].qty = Decimal.max(0, curQty.minus(txQty));
            }
            if (holdingsAtStart[instId].qty.isZero()) {
              holdingsAtStart[instId].costBasis = new Decimal(0);
            }
          } else if (txType === 'BONUS') {
            holdingsAtStart[instId].qty = holdingsAtStart[instId].qty.plus(txQty);
          } else if (txType === 'SPLIT') {
            let multiplier = new Decimal(1);
            if ((tx as any).metadata) {
              try {
                const meta = typeof (tx as any).metadata === 'string' ? JSON.parse((tx as any).metadata) : (tx as any).metadata;
                if (meta.ratioNumerator && meta.ratioDenominator) {
                  multiplier = new Decimal(meta.ratioNumerator).dividedBy(new Decimal(meta.ratioDenominator));
                } else if (meta.multiplier) {
                  multiplier = new Decimal(meta.multiplier);
                }
              } catch {
                multiplier = new Decimal(1);
              }
            }
            if (multiplier.gt(0) && !multiplier.eq(1)) {
              holdingsAtStart[instId].qty = holdingsAtStart[instId].qty.times(multiplier);
            }
          }
        }

        // Within evaluation year [tStartMs, tEndMs]
        if (txMs >= tStartMs && txMs <= tEndMs) {
          if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
            yearActivity[instId].contributions = yearActivity[instId].contributions.plus(netAmount);
            // Cash inflow to portfolio (positive external capital)
            yearActivity[instId].cashFlows.push({ amount: netAmount, timestamp: txMs });
          } else if (txType === 'SELL') {
            yearActivity[instId].withdrawals = yearActivity[instId].withdrawals.plus(netAmount);
            yearActivity[instId].realizedPnl = yearActivity[instId].realizedPnl.plus(realizedPnl);
            // Cash outflow from portfolio (negative external capital)
            yearActivity[instId].cashFlows.push({ amount: netAmount.negated(), timestamp: txMs });
            yearActivity[instId].sales.push({ qty: txQty, netAmount, realizedPnl });
          } else if (txType === 'DIVIDEND' || txType === 'INTEREST') {
            // Cash income return; not external capital injection
            yearActivity[instId].dividendIncome = yearActivity[instId].dividendIncome.plus(netAmount);
          }
        }

        // Overall holdings at end of evaluation year
        if (txType === 'BUY' || txType === 'RIGHTS_ISSUE' || txType === 'RIGHTS_SUBSCRIPTION') {
          holdingsAtEnd[instId].qty = holdingsAtEnd[instId].qty.plus(txQty);
          holdingsAtEnd[instId].costBasis = holdingsAtEnd[instId].costBasis.plus(netAmount);
        } else if (txType === 'SELL') {
          const curQty = holdingsAtEnd[instId].qty;
          const curCost = holdingsAtEnd[instId].costBasis;
          if (curQty.gt(0)) {
            const fraction = txQty.div(curQty);
            const costSold = curCost.times(fraction);
            holdingsAtEnd[instId].costBasis = Decimal.max(0, curCost.minus(costSold));
            holdingsAtEnd[instId].qty = Decimal.max(0, curQty.minus(txQty));
          }
          if (holdingsAtEnd[instId].qty.isZero()) {
            holdingsAtEnd[instId].costBasis = new Decimal(0);
          }
        } else if (txType === 'BONUS') {
          holdingsAtEnd[instId].qty = holdingsAtEnd[instId].qty.plus(txQty);
        } else if (txType === 'SPLIT') {
          let multiplier = new Decimal(1);
          if ((tx as any).metadata) {
            try {
              const meta = typeof (tx as any).metadata === 'string' ? JSON.parse((tx as any).metadata) : (tx as any).metadata;
              if (meta.ratioNumerator && meta.ratioDenominator) {
                multiplier = new Decimal(meta.ratioNumerator).dividedBy(new Decimal(meta.ratioDenominator));
              } else if (meta.multiplier) {
                multiplier = new Decimal(meta.multiplier);
              }
            } catch {
              multiplier = new Decimal(1);
            }
          }
          if (multiplier.gt(0) && !multiplier.eq(1)) {
            holdingsAtEnd[instId].qty = holdingsAtEnd[instId].qty.times(multiplier);
          }
        }
      }

      // Group by Asset Class and Category
      interface CategoryAccumulator {
        assetClass: string;
        category: string;
        contributions: Decimal;
        withdrawals: Decimal;
        endingCostBasis: Decimal;
        v0: Decimal;
        v1: Decimal;
        v0Available: boolean;
        v1Available: boolean;
        realizedPnl: Decimal;
        dividendIncome: Decimal;
        netCashFlow: Decimal;
        weightedCashFlow: Decimal;
        instrumentsCount: number;
        instruments: YearlyCategoryInstrumentDetail[];
      }

      const catMap: Record<string, CategoryAccumulator> = {};

      for (const instId of instIds) {
        const inst = instrumentMap[instId];
        const assetClass = inst.resolvedAssetClass || 'Unclassified';
        const category = inst.resolvedCategory || 'Unclassified';
        const catKey = `${assetClass}___${category}`;

        const startHold = holdingsAtStart[instId];
        const endHold = holdingsAtEnd[instId];
        const activity = yearActivity[instId];

        const hadStart = startHold.qty.gt(0);
        const hasEnd = endHold.qty.gt(0);
        const hadTx =
          activity.contributions.gt(0) ||
          activity.withdrawals.gt(0) ||
          activity.dividendIncome.gt(0) ||
          !activity.realizedPnl.isZero();

        if (!hadStart && !hasEnd && !hadTx) {
          continue;
        }

        if (!catMap[catKey]) {
          catMap[catKey] = {
            assetClass,
            category,
            contributions: new Decimal(0),
            withdrawals: new Decimal(0),
            endingCostBasis: new Decimal(0),
            v0: new Decimal(0),
            v1: new Decimal(0),
            v0Available: true,
            v1Available: true,
            realizedPnl: new Decimal(0),
            dividendIncome: new Decimal(0),
            netCashFlow: new Decimal(0),
            weightedCashFlow: new Decimal(0),
            instrumentsCount: 0,
            instruments: [],
          };
        }

        catMap[catKey].instrumentsCount += 1;
        catMap[catKey].contributions = catMap[catKey].contributions.plus(activity.contributions);
        catMap[catKey].withdrawals = catMap[catKey].withdrawals.plus(activity.withdrawals);
        catMap[catKey].endingCostBasis = catMap[catKey].endingCostBasis.plus(endHold.costBasis);
        catMap[catKey].dividendIncome = catMap[catKey].dividendIncome.plus(activity.dividendIncome);

        // Calculate V0 (beginning of year valuation)
        let instV0 = new Decimal(0);
        let startPrice: Decimal | null = null;
        if (hadStart) {
          startPrice = getPriceOnOrBefore(instId, tStartMs);
          if (startPrice !== null) {
            instV0 = startHold.qty.times(startPrice);
            catMap[catKey].v0 = catMap[catKey].v0.plus(instV0);
          } else {
            // Price at start of year is missing for an open position
            catMap[catKey].v0Available = false;
          }
        }

        // Calculate V1 (end of year valuation)
        let instV1 = new Decimal(0);
        let instV1PriceStr: string | null = null;
        let instPriceAvailable = true;

        if (hasEnd) {
          // Point-in-time quote on or before tEndMs (must be >= tStartMs for past years)
          const endPrice = getPriceOnOrBefore(
            instId,
            tEndMs,
            isCurrentYear ? undefined : tStartMs
          );
          if (endPrice !== null) {
            instV1 = endHold.qty.times(endPrice);
            instV1PriceStr = endPrice.toFixed(2);
            catMap[catKey].v1 = catMap[catKey].v1.plus(instV1);
          } else {
            instPriceAvailable = false;
            catMap[catKey].v1Available = false;
          }
        }

        if (hadStart && startPrice === null) {
          instPriceAvailable = false;
        }

        // Year-specific realized P&L calculation:
        // For lots sold during the year, calculate gain earned during the year:
        // - If acquired before start of year: Proceeds - (QtySold * P0)
        // - If acquired during year: Proceeds - CostSold (transaction realizedPnl)
        let instYearRealizedPnl = new Decimal(0);
        if (activity.sales.length > 0) {
          if (hadStart && startPrice !== null) {
            // If held from previous year, year-specific gain is sale proceeds minus beginning market value
            for (const s of activity.sales) {
              const baseSoldValue = s.qty.times(startPrice);
              instYearRealizedPnl = instYearRealizedPnl.plus(s.netAmount.minus(baseSoldValue));
            }
          } else {
            // If acquired during the year, transaction realized P&L represents the year's gain
            instYearRealizedPnl = activity.realizedPnl;
          }
        }
        catMap[catKey].realizedPnl = catMap[catKey].realizedPnl.plus(instYearRealizedPnl);

        // Cash flows for Modified Dietz
        for (const cf of activity.cashFlows) {
          catMap[catKey].netCashFlow = catMap[catKey].netCashFlow.plus(cf.amount);
          const duration = tEndMs - tStartMs;
          const weight = duration > 0 ? Math.max(0, Math.min(1, (tEndMs - cf.timestamp) / duration)) : 0;
          catMap[catKey].weightedCashFlow = catMap[catKey].weightedCashFlow.plus(cf.amount.times(weight));
        }

        catMap[catKey].instruments.push({
          id: inst.id,
          name: inst.name,
          symbol: inst.symbol || null,
          instrumentType: inst.instrumentType,
          quantity: endHold.qty.toFixed(4),
          costBasis: endHold.costBasis.toFixed(2),
          yearEndPrice: instV1PriceStr,
          yearEndValue: instPriceAvailable && hasEnd ? instV1.toFixed(2) : hasEnd ? null : '0.00',
          priceAvailable: instPriceAvailable,
        });
      }

      // Build category metrics
      const categories: YearlyCategoryPerformance[] = [];
      const allAssetClasses: Record<string, MultiYearAssetClassStat> = {};

      for (const cat of Object.values(catMap)) {
        const allPricesAvailable = cat.v0Available && cat.v1Available;

        let yearEndValueStr: string | null = null;
        let profitLossStr: string | null = null;
        let unrealizedPnlStr: string | null = null;
        let returnPercent: number | null = null;
        let returnMethod: 'MODIFIED_DIETZ' | 'SIMPLE' | 'N/A' = 'N/A';

        if (allPricesAvailable) {
          yearEndValueStr = cat.v1.toFixed(2);

          // Canonical Year-Specific Profit/Loss Formula:
          // Profit/Loss = V1 - V0 - (Contributions - Withdrawals) + Dividends
          // (where Contributions - Withdrawals = netCashFlow)
          const netGain = cat.v1
            .minus(cat.v0)
            .minus(cat.netCashFlow)
            .plus(cat.dividendIncome);
          profitLossStr = netGain.toFixed(2);

          // Unrealized change during the year = Total Profit - Realized P&L - Dividends
          const unPnl = netGain.minus(cat.realizedPnl).minus(cat.dividendIncome);
          unrealizedPnlStr = unPnl.toFixed(2);

          // Modified Dietz Return:
          // Denominator: V0 + WeightedCashFlow
          const averageCapital = cat.v0.plus(cat.weightedCashFlow);
          if (averageCapital.gt(0)) {
            const r = netGain.div(averageCapital).times(100);
            returnPercent = Number(r.toFixed(2));
            returnMethod = 'MODIFIED_DIETZ';
          } else {
            // Undefined or zero/negative denominator; return N/A per specification
            returnPercent = null;
            returnMethod = 'N/A';
          }
        }

        const catItem: YearlyCategoryPerformance = {
          assetClass: cat.assetClass,
          category: cat.category,
          contributions: cat.contributions.toFixed(2),
          withdrawals: cat.withdrawals.toFixed(2),
          endingCostBasis: cat.endingCostBasis.toFixed(2),
          yearStartValue: cat.v0Available ? cat.v0.toFixed(2) : null,
          investedAmount: cat.endingCostBasis.toFixed(2),
          yearEndValue: yearEndValueStr,
          profitLoss: profitLossStr,
          returnPercent,
          returnMethod,
          realizedPnl: cat.realizedPnl.toFixed(2),
          unrealizedPnl: unrealizedPnlStr,
          dividendIncome: cat.dividendIncome.toFixed(2),
          totalGain: profitLossStr,
          historicalPriceAvailable: allPricesAvailable,
          priceStatus: allPricesAvailable ? 'AVAILABLE' : 'HISTORICAL_PRICE_UNAVAILABLE',
          instrumentsCount: cat.instrumentsCount,
          instruments: cat.instruments,
        };

        categories.push(catItem);

        // Accumulate portfolio-wide asset class stats (unfiltered baseline)
        if (!allAssetClasses[cat.assetClass]) {
          allAssetClasses[cat.assetClass] = {
            investedAmount: '0.00',
            yearEndValue: '0.00',
            profitLoss: '0.00',
            returnPercent: null,
          };
        }
        const acStat = allAssetClasses[cat.assetClass];
        const newInvested = new Decimal(acStat.investedAmount).plus(cat.endingCostBasis);
        acStat.investedAmount = newInvested.toFixed(2);
        if (allPricesAvailable && yearEndValueStr !== null && profitLossStr !== null) {
          if (acStat.yearEndValue !== null && acStat.profitLoss !== null) {
            const newYearEnd = new Decimal(acStat.yearEndValue).plus(new Decimal(yearEndValueStr));
            const newProfit = new Decimal(acStat.profitLoss).plus(new Decimal(profitLossStr));
            acStat.yearEndValue = newYearEnd.toFixed(2);
            acStat.profitLoss = newProfit.toFixed(2);
            if (newInvested.gt(0)) {
              acStat.returnPercent = Number(newProfit.div(newInvested).times(100).toFixed(2));
            }
          }
        } else {
          acStat.yearEndValue = null;
          acStat.profitLoss = null;
          acStat.returnPercent = null;
        }
      }

      // Sort categories deterministically
      categories.sort((a, b) => {
        if (a.assetClass !== b.assetClass) {
          return a.assetClass.localeCompare(b.assetClass);
        }
        return a.category.localeCompare(b.category);
      });

      // Filter categories if requested
      let filteredCategories = categories;
      if (filterAssetClass && filterAssetClass.toUpperCase() !== 'ALL') {
        filteredCategories = filteredCategories.filter(
          (c) => c.assetClass.toLowerCase() === filterAssetClass.toLowerCase()
        );
      }
      if (filterCategory && filterCategory.toUpperCase() !== 'ALL') {
        filteredCategories = filteredCategories.filter(
          (c) => c.category.toLowerCase() === filterCategory.toLowerCase()
        );
      }

      // Build byAssetClass strictly matching active filters (filteredCategories)
      const byAssetClass: Record<string, MultiYearAssetClassStat> = {};
      for (const catItem of filteredCategories) {
        if (!byAssetClass[catItem.assetClass]) {
          byAssetClass[catItem.assetClass] = {
            investedAmount: '0.00',
            yearEndValue: '0.00',
            profitLoss: '0.00',
            returnPercent: null,
          };
        }
        const acStat = byAssetClass[catItem.assetClass];
        const newInvested = new Decimal(acStat.investedAmount).plus(catItem.endingCostBasis);
        acStat.investedAmount = newInvested.toFixed(2);
        if (catItem.historicalPriceAvailable && catItem.yearEndValue !== null && catItem.profitLoss !== null) {
          if (acStat.yearEndValue !== null && acStat.profitLoss !== null) {
            const newYearEnd = new Decimal(acStat.yearEndValue).plus(new Decimal(catItem.yearEndValue));
            const newProfit = new Decimal(acStat.profitLoss).plus(new Decimal(catItem.profitLoss));
            acStat.yearEndValue = newYearEnd.toFixed(2);
            acStat.profitLoss = newProfit.toFixed(2);
            if (newInvested.gt(0)) {
              acStat.returnPercent = Number(newProfit.div(newInvested).times(100).toFixed(2));
            }
          }
        } else {
          acStat.yearEndValue = null;
          acStat.profitLoss = null;
          acStat.returnPercent = null;
        }
      }

      // Calculate Summary KPIs strictly for the filtered subset
      let totalContrib = new Decimal(0);
      let totalWithdr = new Decimal(0);
      let totalCostBasis = new Decimal(0);
      let totalV0: Decimal | null = new Decimal(0);
      let totalV1: Decimal | null = new Decimal(0);
      let totalProfitLoss: Decimal | null = new Decimal(0);
      let totalRealized = new Decimal(0);
      let totalUnrealized: Decimal | null = new Decimal(0);
      let totalDiv = new Decimal(0);
      let allPricesAvail = true;
      let sumAverageCapital = new Decimal(0);
      let sumNetGain = new Decimal(0);

      for (const catItem of filteredCategories) {
        totalContrib = totalContrib.plus(new Decimal(catItem.contributions));
        totalWithdr = totalWithdr.plus(new Decimal(catItem.withdrawals));
        totalCostBasis = totalCostBasis.plus(new Decimal(catItem.endingCostBasis));
        totalRealized = totalRealized.plus(new Decimal(catItem.realizedPnl));
        totalDiv = totalDiv.plus(new Decimal(catItem.dividendIncome));

        if (catItem.yearStartValue !== null && totalV0 !== null) {
          totalV0 = totalV0.plus(new Decimal(catItem.yearStartValue));
        } else {
          totalV0 = null;
        }

        if (catItem.historicalPriceAvailable && catItem.yearEndValue !== null && catItem.profitLoss !== null) {
          if (totalV1 !== null) totalV1 = totalV1.plus(new Decimal(catItem.yearEndValue));
          if (totalProfitLoss !== null) totalProfitLoss = totalProfitLoss.plus(new Decimal(catItem.profitLoss));
          if (totalUnrealized !== null && catItem.unrealizedPnl !== null) {
            totalUnrealized = totalUnrealized.plus(new Decimal(catItem.unrealizedPnl));
          }
          sumNetGain = sumNetGain.plus(new Decimal(catItem.profitLoss));

          // Accumulate average capital from matching raw accumulator
          const rawCat = catMap[`${catItem.assetClass}___${catItem.category}`];
          if (rawCat) {
            sumAverageCapital = sumAverageCapital.plus(rawCat.v0.plus(rawCat.weightedCashFlow));
          }
        } else {
          allPricesAvail = false;
          totalV1 = null;
          totalProfitLoss = null;
          totalUnrealized = null;
        }
      }

      let summaryReturnPercent: number | null = null;
      if (allPricesAvail && sumAverageCapital.gt(0)) {
        summaryReturnPercent = Number(sumNetGain.div(sumAverageCapital).times(100).toFixed(2));
      }

      const summary: YearlyPerformanceSummary = {
        totalContributions: totalContrib.toFixed(2),
        totalWithdrawals: totalWithdr.toFixed(2),
        totalEndingCostBasis: totalCostBasis.toFixed(2),
        totalYearStartValue: totalV0 !== null ? totalV0.toFixed(2) : null,
        totalInvested: totalCostBasis.toFixed(2),
        totalYearEndValue: totalV1 !== null ? totalV1.toFixed(2) : null,
        totalProfitLoss: totalProfitLoss !== null ? totalProfitLoss.toFixed(2) : null,
        totalRealizedPnl: totalRealized.toFixed(2),
        totalUnrealizedPnl: totalUnrealized !== null ? totalUnrealized.toFixed(2) : null,
        totalDividendIncome: totalDiv.toFixed(2),
        returnPercent: summaryReturnPercent,
        allPricesAvailable: allPricesAvail,
      };

      return {
        year,
        categories: filteredCategories,
        summary,
        byAssetClass,
        allAssetClasses,
      };
    };

    // Evaluate selected year with requested filters
    const selectedYearEval = evaluateYear(
      selectedYear,
      options?.assetClass,
      options?.category
    );

    // Multi-year comparison across available years
    const multiYearComparison: MultiYearComparisonItem[] = [];
    for (const yr of availableYears) {
      const yrEval =
        yr === selectedYear
          ? selectedYearEval
          : evaluateYear(yr, options?.assetClass, options?.category);
      multiYearComparison.push({
        year: yr,
        totalInvested: yrEval.summary.totalInvested,
        totalEndingCostBasis: yrEval.summary.totalEndingCostBasis,
        totalYearEndValue: yrEval.summary.totalYearEndValue,
        totalProfitLoss: yrEval.summary.totalProfitLoss,
        returnPercent: yrEval.summary.returnPercent,
        byAssetClass: yrEval.byAssetClass,
        allAssetClasses: yrEval.allAssetClasses,
      });
    }

    return {
      availableYears,
      selectedYear,
      categories: selectedYearEval.categories,
      summary: selectedYearEval.summary,
      byAssetClass: selectedYearEval.byAssetClass,
      allAssetClasses: selectedYearEval.allAssetClasses,
      multiYearComparison,
      metadata: {
        accountId: options?.accountId || null,
        assetClassFilter: options?.assetClass || null,
        categoryFilter: options?.category || null,
        asOfDate: new Date().toISOString(),
        generatedAt: new Date().toISOString(),
      },
    };
  }
}

/**
 * Resolves instrument classification strictly keeping Asset Class and Equity Category separate.
 * Priority:
 * 1. Explicit stored asset_class (column or metadata)
 * 2. Explicit stored category/metadata (commodity, underlying, sector, cap)
 * 3. Safe known classification by instrumentType (STOCK -> Equity, GOLD/SGB -> Gold, SILVER -> Silver, BOND -> Debt, FD/RD -> Cash)
 * 4. Fallback: Unclassified (ETFs and Mutual Funds without hints remain Unclassified, NEVER blindly defaulted to Equity)
 */
export function resolveInstrumentClassification(inst: {
  assetClass?: string | null;
  category?: string | null;
  instrumentType?: string | null;
  metadata?: unknown;
}): { assetClass: string; category: string } {
  let rawAssetClass = inst.assetClass?.trim() || null;
  let rawCategory = inst.category?.trim() || null;

  // 1. Inspect metadata if columns are empty
  let meta: Record<string, unknown> | null = null;
  if (typeof inst.metadata === 'string') {
    try {
      meta = JSON.parse(inst.metadata);
    } catch {
      // ignore malformed JSON
    }
  } else if (typeof inst.metadata === 'object' && inst.metadata !== null) {
    meta = inst.metadata as Record<string, unknown>;
  }

  if (meta) {
    if (!rawAssetClass) {
      const mac = (meta.assetClass ||
        meta.asset_class ||
        meta.assetType ||
        meta.asset_type) as string | undefined;
      if (typeof mac === 'string' && mac.trim()) {
        rawAssetClass = mac.trim();
      }
    }
    if (!rawCategory) {
      const mcat = (meta.category ||
        meta.equityCategory ||
        meta.equity_category ||
        meta.subCategory ||
        meta.sub_category) as string | undefined;
      if (typeof mcat === 'string' && mcat.trim()) {
        rawCategory = mcat.trim();
      }
    }
  }

  // 2. Standardize or infer assetClass
  const matchAssetClass = (val: string | null | undefined): string | null => {
    if (!val) return null;
    const s = val.toLowerCase().trim();
    if (s === 'equity' || s === 'stocks' || s === 'shares') return 'Equity';
    if (s === 'debt' || s === 'fixed income' || s === 'bonds' || s === 'fixed_income') return 'Debt';
    if (s === 'gold' || s === 'sgb') return 'Gold';
    if (s === 'silver') return 'Silver';
    if (
      s === 'cash' ||
      s === 'liquid' ||
      s === 'cash / liquid' ||
      s === 'cash/liquid' ||
      s === 'fd' ||
      s === 'rd'
    ) {
      return 'Cash / Liquid';
    }
    return null;
  };

  let resolvedAssetClass = 'Unclassified';
  const type = (inst.instrumentType || '').toUpperCase().trim();

  // Priority 1: Explicit stored asset_class
  const matchedExplicit = matchAssetClass(rawAssetClass);
  if (matchedExplicit) {
    resolvedAssetClass = matchedExplicit;
  } else if (rawAssetClass) {
    resolvedAssetClass = rawAssetClass;
  } else {
    // Priority 2: Check metadata commodity / underlying asset hints
    let metaAssetHint: string | null = null;
    if (meta) {
      const underlying = (meta.underlyingAsset ||
        meta.underlying ||
        meta.commodity ||
        meta.benchmark) as string | undefined;
      if (typeof underlying === 'string') {
        const u = underlying.toLowerCase();
        if (u.includes('gold')) metaAssetHint = 'Gold';
        else if (u.includes('silver')) metaAssetHint = 'Silver';
        else if (u.includes('debt') || u.includes('bond') || u.includes('gilt')) metaAssetHint = 'Debt';
        else if (u.includes('equity') || u.includes('nifty') || u.includes('sensex')) metaAssetHint = 'Equity';
      }
    }

    const matchedCategory = matchAssetClass(rawCategory);
    if (metaAssetHint) {
      resolvedAssetClass = metaAssetHint;
    } else if (matchedCategory) {
      resolvedAssetClass = matchedCategory;
    } else if (rawCategory) {
      const c = rawCategory.toLowerCase();
      if (c.includes('gold')) resolvedAssetClass = 'Gold';
      else if (c.includes('silver')) resolvedAssetClass = 'Silver';
      else if (
        c.includes('large cap') ||
        c.includes('mid cap') ||
        c.includes('small cap') ||
        c.includes('flexi cap') ||
        c.includes('multi cap') ||
        c.includes('elss') ||
        c.includes('index')
      ) {
        resolvedAssetClass = 'Equity';
      } else if (
        c.includes('liquid') ||
        c.includes('overnight') ||
        c.includes('money market') ||
        c.includes('gilt') ||
        c.includes('short term debt')
      ) {
        resolvedAssetClass = 'Debt';
      }
    }

    // Priority 3: Safe known classification by instrumentType
    if (resolvedAssetClass === 'Unclassified') {
      if (type === 'STOCK') {
        resolvedAssetClass = 'Equity';
      } else if (type === 'GOLD' || type === 'SGB') {
        resolvedAssetClass = 'Gold';
      } else if (type === 'SILVER') {
        resolvedAssetClass = 'Silver';
      } else if (type === 'BOND') {
        resolvedAssetClass = 'Debt';
      } else if (type === 'FD' || type === 'RD') {
        resolvedAssetClass = 'Cash / Liquid';
      }
      // Note: ETFs and MUTUAL_FUND without explicit classification or metadata remain 'Unclassified'
    }
  }

  // Priority 4: Category normalization
  let resolvedCategory = rawCategory || 'Unclassified';
  if (resolvedCategory !== 'Unclassified') {
    const normalizedCat = resolvedCategory.toLowerCase().replace(/[-_]/g, ' ');
    if (normalizedCat.includes('large') && normalizedCat.includes('cap')) {
      resolvedCategory = 'Large Cap';
    } else if (normalizedCat.includes('mid') && normalizedCat.includes('cap')) {
      resolvedCategory = 'Mid Cap';
    } else if (normalizedCat.includes('small') && normalizedCat.includes('cap')) {
      resolvedCategory = 'Small Cap';
    } else if (normalizedCat.includes('flexi') && normalizedCat.includes('cap')) {
      resolvedCategory = 'Flexi Cap';
    } else if (normalizedCat.includes('multi') && normalizedCat.includes('cap')) {
      resolvedCategory = 'Multi Cap';
    } else if (normalizedCat.includes('index')) {
      resolvedCategory = 'Index';
    } else if (normalizedCat.includes('elss') || normalizedCat.includes('tax saver')) {
      resolvedCategory = 'ELSS';
    } else if (
      normalizedCat.includes('intl') ||
      normalizedCat.includes('international') ||
      normalizedCat.includes('global') ||
      normalizedCat.includes('overseas')
    ) {
      resolvedCategory = 'International';
    } else if (normalizedCat.includes('sector') || normalizedCat.includes('thematic')) {
      resolvedCategory = 'Sectoral / Thematic';
    }
  }

  return { assetClass: resolvedAssetClass, category: resolvedCategory };
}

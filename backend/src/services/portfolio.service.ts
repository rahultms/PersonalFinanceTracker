import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import { calculateXirr, buildInvestmentXirrCashFlows } from '../utils/xirr.ts';

const INSTRUMENT_TYPE_CONFIG: Record<string, { label: string; color: string }> = {
  STOCK: { label: 'Stocks & Equities', color: '#10B981' },
  MUTUAL_FUND: { label: 'Mutual Funds', color: '#6366F1' },
  ETF: { label: 'ETFs', color: '#3B82F6' },
  GOLD: { label: 'Gold & Precious Metals', color: '#F59E0B' },
  SGB: { label: 'Sovereign Gold Bonds', color: '#EAB308' },
  FD: { label: 'Fixed Deposits', color: '#06B6D4' },
  RD: { label: 'Recurring Deposits', color: '#14B8A6' },
  BOND: { label: 'Bonds & Debentures', color: '#8B5CF6' },
  OTHER: { label: 'Other Investments', color: '#64748B' },
};

export class PortfolioService {
  /**
   * Get high-level portfolio overview using decimal-safe arithmetic and dated cash-flow XIRR.
   * When accountId is provided, scopes all summary metrics strictly to that account.
   */
  static async getPortfolioSummary(userId: string, accountId?: string) {
    const client = await getRawPgClient();

    // 1. Aggregate active holdings (open positions)
    const holdParams: any[] = [userId];
    let holdWhere = `h.user_id = $1 AND h.is_active = TRUE AND a.is_active = TRUE AND i.is_active = TRUE`;
    if (accountId) {
      holdParams.push(accountId);
      holdWhere += ` AND h.investment_account_id = $2`;
    }

    const holdRes = await client.query(
      `SELECT 
         COALESCE(SUM(h.invested_amount), 0)::text as "totalInvested",
         COALESCE(SUM(h.current_value), 0)::text as "currentValue",
         COUNT(h.id) FILTER (WHERE h.quantity > 0)::int as "holdingsCount"
       FROM investment_holdings h
       JOIN investment_accounts a ON a.id = h.investment_account_id
       JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE ${holdWhere}`,
      holdParams
    );

    const totalInvestedDec = new Decimal(holdRes.rows[0]?.totalInvested || '0');
    const currentValueDec = new Decimal(holdRes.rows[0]?.currentValue || '0');
    const holdingsCount = Number(holdRes.rows[0]?.holdingsCount || 0);

    // 2. Aggregate contributed capital, realized PnL, cash income, and standalone fees from transactions
    const txParams: any[] = [userId];
    let txWhere = `tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE)`;
    if (accountId) {
      txParams.push(accountId);
      txWhere += ` AND tx.investment_account_id = $2`;
    }

    const txRes = await client.query(
      `SELECT 
         COALESCE(SUM(CASE WHEN tx.transaction_type IN ('BUY', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION') THEN tx.net_amount ELSE 0 END), 0)::text as "totalCapitalContributed",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'SELL' THEN tx.realized_pnl ELSE 0 END), 0)::text as "realizedPnl",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'DIVIDEND' THEN tx.net_amount ELSE 0 END), 0)::text as "dividendIncome",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'INTEREST' THEN tx.net_amount ELSE 0 END), 0)::text as "interestIncome",
         COALESCE(SUM(tx.fees + tx.taxes + CASE WHEN tx.transaction_type = 'FEE' THEN tx.net_amount ELSE 0 END), 0)::text as "totalFees"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE ${txWhere}`,
      txParams
    );

    const totalCapitalContributedDec = new Decimal(txRes.rows[0]?.totalCapitalContributed || '0');
    const realizedPnlDec = new Decimal(txRes.rows[0]?.realizedPnl || '0');
    const dividendIncomeDec = new Decimal(txRes.rows[0]?.dividendIncome || '0');
    const interestIncomeDec = new Decimal(txRes.rows[0]?.interestIncome || '0');
    const totalFeesDec = new Decimal(txRes.rows[0]?.totalFees || '0');

    // 3. Compute Phase 2E.1 authoritative P&L and Income metrics using Decimal.js:
    // CAPITAL P&L = Realized P&L + Unrealized P&L
    // INVESTMENT INCOME = Dividend Income + Interest Income
    // TOTAL GAIN = Capital P&L + Investment Income
    const unrealizedPnlDec = currentValueDec.minus(totalInvestedDec);
    const capitalPnlDec = realizedPnlDec.plus(unrealizedPnlDec);
    const investmentIncomeDec = dividendIncomeDec.plus(interestIncomeDec);
    const totalGainDec = capitalPnlDec.plus(investmentIncomeDec);

    // 4. Return % calculation:
    // absoluteReturnPct = totalGain / totalCapitalContributed * 100
    // (with fallback to totalInvested if holdings were created without explicit BUY transactions)
    const effectiveCapitalBase = totalCapitalContributedDec.gt(0)
      ? totalCapitalContributedDec
      : (totalInvestedDec.gt(0) ? totalInvestedDec : new Decimal(0));

    const absoluteReturnPct = effectiveCapitalBase.gt(0)
      ? Number(totalGainDec.dividedBy(effectiveCapitalBase).times(100).toFixed(2))
      : 0;

    const openPositionReturnPct = totalInvestedDec.gt(0)
      ? Number(unrealizedPnlDec.dividedBy(totalInvestedDec).times(100).toFixed(2))
      : 0;

    // 5. Build dated cash flows for XIRR calculation across all active investment accounts (or scoped account)
    const xirrParams: any[] = [userId];
    let xirrWhere = `tx.user_id = $1 AND a.is_active = TRUE AND (tx.instrument_id IS NULL OR i.is_active = TRUE)`;
    if (accountId) {
      xirrParams.push(accountId);
      xirrWhere += ` AND tx.investment_account_id = $2`;
    }

    const txFlowsRes = await client.query(
      `SELECT 
         tx.transaction_type as "transactionType",
         tx.transaction_date as "transactionDate",
         tx.net_amount as "netAmount",
         tx.fees as "fees",
         tx.taxes as "taxes",
         tx.gross_amount as "grossAmount"
       FROM investment_transactions tx
       JOIN investment_accounts a ON a.id = tx.investment_account_id
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE ${xirrWhere}
       ORDER BY tx.transaction_date ASC`,
      xirrParams
    );

    const xirrCashFlows = buildInvestmentXirrCashFlows({
      transactions: txFlowsRes.rows,
      terminalValuation: currentValueDec,
    });

    const xirrResult = calculateXirr(xirrCashFlows);

    // 6. Count active accounts
    let accountsCount = 0;
    let sipsCount = 0;
    if (accountId) {
      const accRes = await client.query(
        `SELECT COUNT(id)::int as count FROM investment_accounts WHERE user_id = $1 AND id = $2 AND is_active = TRUE`,
        [userId, accountId]
      );
      accountsCount = Number(accRes.rows[0]?.count || 0);

      const sipRes = await client.query(
        `SELECT COUNT(id)::int as count FROM sip_plans WHERE user_id = $1 AND investment_account_id = $2 AND status = 'ACTIVE'`,
        [userId, accountId]
      );
      sipsCount = Number(sipRes.rows[0]?.count || 0);
    } else {
      const accRes = await client.query(
        `SELECT COUNT(id)::int as count FROM investment_accounts WHERE user_id = $1 AND is_active = TRUE`,
        [userId]
      );
      accountsCount = Number(accRes.rows[0]?.count || 0);

      const sipRes = await client.query(
        `SELECT COUNT(id)::int as count FROM sip_plans WHERE user_id = $1 AND status = 'ACTIVE'`,
        [userId]
      );
      sipsCount = Number(sipRes.rows[0]?.count || 0);
    }

    return {
      totalInvested: totalInvestedDec.toFixed(2),
      currentValue: currentValueDec.toFixed(2),
      realizedPnl: realizedPnlDec.toFixed(2),
      unrealizedPnl: unrealizedPnlDec.toFixed(2),
      capitalPnl: capitalPnlDec.toFixed(2),
      dividendIncome: dividendIncomeDec.toFixed(2),
      interestIncome: interestIncomeDec.toFixed(2),
      investmentIncome: investmentIncomeDec.toFixed(2),
      totalDividendIncome: dividendIncomeDec.toFixed(2),
      totalInterestIncome: interestIncomeDec.toFixed(2),
      totalFees: totalFeesDec.toFixed(2),
      totalGain: totalGainDec.toFixed(2),
      totalCapitalContributed: totalCapitalContributedDec.toFixed(2),
      absoluteReturnPct,
      openPositionReturnPct,
      xirrPct: xirrResult.xirrPct,
      xirrStatus: xirrResult.status,
      totalPnl: capitalPnlDec.toFixed(2),
      totalProfitLoss: totalGainDec.toFixed(2),
      totalReturnsWithIncome: totalGainDec.toFixed(2),
      absoluteReturnPercentage: absoluteReturnPct,
      totalReturnPercentage: absoluteReturnPct,
      returnPercentage: absoluteReturnPct,
      holdingsCount,
      accountsCount,
      sipsCount,
    };
  }

  /**
   * Get account-level return metrics and XIRR
   */
  static async getAccountSummary(userId: string, accountId: string) {
    const client = await getRawPgClient();

    // Verify account existence and ownership
    const accCheck = await client.query(
      `SELECT id, name, platform, account_type as "accountType", currency 
       FROM investment_accounts 
       WHERE id = $1 AND user_id = $2 AND is_active = TRUE`,
      [accountId, userId]
    );
    if (accCheck.rows.length === 0) {
      throw new Error('Investment account not found or access denied');
    }

    const account = accCheck.rows[0];

    // 1. Aggregate active holdings for this account
    const holdRes = await client.query(
      `SELECT 
         COALESCE(SUM(h.invested_amount), 0)::text as "totalInvested",
         COALESCE(SUM(h.current_value), 0)::text as "currentValue",
         COUNT(h.id) FILTER (WHERE h.quantity > 0)::int as "holdingsCount"
       FROM investment_holdings h
       JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE h.user_id = $1 AND h.investment_account_id = $2 AND h.is_active = TRUE AND i.is_active = TRUE`,
      [userId, accountId]
    );

    const totalInvestedDec = new Decimal(holdRes.rows[0]?.totalInvested || '0');
    const currentValueDec = new Decimal(holdRes.rows[0]?.currentValue || '0');
    const holdingsCount = Number(holdRes.rows[0]?.holdingsCount || 0);

    // 2. Aggregate transactions for this account (excluding archived instruments while preserving standalone fees)
    const txRes = await client.query(
      `SELECT 
         COALESCE(SUM(CASE WHEN tx.transaction_type IN ('BUY', 'RIGHTS_ISSUE', 'RIGHTS_SUBSCRIPTION') THEN tx.net_amount ELSE 0 END), 0)::text as "totalCapitalContributed",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'SELL' THEN tx.realized_pnl ELSE 0 END), 0)::text as "realizedPnl",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'DIVIDEND' THEN tx.net_amount ELSE 0 END), 0)::text as "dividendIncome",
         COALESCE(SUM(CASE WHEN tx.transaction_type = 'INTEREST' THEN tx.net_amount ELSE 0 END), 0)::text as "interestIncome",
         COALESCE(SUM(tx.fees + tx.taxes + CASE WHEN tx.transaction_type = 'FEE' THEN tx.net_amount ELSE 0 END), 0)::text as "totalFees"
       FROM investment_transactions tx
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND tx.investment_account_id = $2 AND (tx.instrument_id IS NULL OR i.is_active = TRUE)`,
      [userId, accountId]
    );

    const totalCapitalContributedDec = new Decimal(txRes.rows[0]?.totalCapitalContributed || '0');
    const realizedPnlDec = new Decimal(txRes.rows[0]?.realizedPnl || '0');
    const dividendIncomeDec = new Decimal(txRes.rows[0]?.dividendIncome || '0');
    const interestIncomeDec = new Decimal(txRes.rows[0]?.interestIncome || '0');
    const totalFeesDec = new Decimal(txRes.rows[0]?.totalFees || '0');

    // 3. Compute P&L metrics
    const unrealizedPnlDec = currentValueDec.minus(totalInvestedDec);
    const capitalPnlDec = realizedPnlDec.plus(unrealizedPnlDec);
    const investmentIncomeDec = dividendIncomeDec.plus(interestIncomeDec);
    const totalGainDec = capitalPnlDec.plus(investmentIncomeDec);

    const effectiveCapitalBase = totalCapitalContributedDec.gt(0)
      ? totalCapitalContributedDec
      : (totalInvestedDec.gt(0) ? totalInvestedDec : new Decimal(0));

    const absoluteReturnPct = effectiveCapitalBase.gt(0)
      ? Number(totalGainDec.dividedBy(effectiveCapitalBase).times(100).toFixed(2))
      : 0;

    // 4. Build dated cash flows for Account XIRR (excluding archived instruments)
    const txFlowsRes = await client.query(
      `SELECT 
         tx.transaction_type as "transactionType",
         tx.transaction_date as "transactionDate",
         tx.net_amount as "netAmount",
         tx.fees as "fees",
         tx.taxes as "taxes",
         tx.gross_amount as "grossAmount"
       FROM investment_transactions tx
       LEFT JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND tx.investment_account_id = $2 AND (tx.instrument_id IS NULL OR i.is_active = TRUE)
       ORDER BY tx.transaction_date ASC`,
      [userId, accountId]
    );

    const xirrCashFlows = buildInvestmentXirrCashFlows({
      transactions: txFlowsRes.rows,
      terminalValuation: currentValueDec,
    });

    const xirrResult = calculateXirr(xirrCashFlows);

    return {
      account,
      totalInvested: totalInvestedDec.toFixed(2),
      currentValue: currentValueDec.toFixed(2),
      realizedPnl: realizedPnlDec.toFixed(2),
      unrealizedPnl: unrealizedPnlDec.toFixed(2),
      capitalPnl: capitalPnlDec.toFixed(2),
      dividendIncome: dividendIncomeDec.toFixed(2),
      interestIncome: interestIncomeDec.toFixed(2),
      investmentIncome: investmentIncomeDec.toFixed(2),
      totalFees: totalFeesDec.toFixed(2),
      totalGain: totalGainDec.toFixed(2),
      totalCapitalContributed: totalCapitalContributedDec.toFixed(2),
      absoluteReturnPct,
      xirrPct: xirrResult.xirrPct,
      xirrStatus: xirrResult.status,
      holdingsCount,
    };
  }

  /**
   * Get portfolio allocation by instrument type using decimal-safe arithmetic.
   * When accountId is provided, filters holdings strictly to that account.
   */
  static async getAllocationByType(userId: string, accountId?: string) {
    const client = await getRawPgClient();

    const params: any[] = [userId];
    let whereClause = `h.user_id = $1 AND h.is_active = TRUE AND h.quantity > 0 AND a.is_active = TRUE AND i.is_active = TRUE`;
    if (accountId) {
      params.push(accountId);
      whereClause += ` AND h.investment_account_id = $2`;
    }

    const res = await client.query(
      `SELECT 
         i.instrument_type as "instrumentType",
         COALESCE(SUM(h.invested_amount), 0)::text as "investedAmount",
         COALESCE(SUM(h.current_value), 0)::text as "currentValue",
         COUNT(h.id)::int as "count"
       FROM investment_holdings h
       JOIN investment_accounts a ON a.id = h.investment_account_id
       JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE ${whereClause}
       GROUP BY i.instrument_type
       ORDER BY SUM(h.current_value) DESC`,
      params
    );

    let totalVal = new Decimal(0);
    let totalInv = new Decimal(0);

    const rows = res.rows.map((r: any) => {
      const cv = new Decimal(r.currentValue || '0');
      const iv = new Decimal(r.investedAmount || '0');
      totalVal = totalVal.plus(cv);
      totalInv = totalInv.plus(iv);
      return {
        instrumentType: r.instrumentType,
        investedAmount: iv.toFixed(2),
        currentValue: cv.toFixed(2),
        investedAmountDec: iv,
        currentValueDec: cv,
        count: Number(r.count || 0),
      };
    });

    const allocations = rows.map((r: any) => {
      const cfg = INSTRUMENT_TYPE_CONFIG[r.instrumentType] || {
        label: r.instrumentType,
        color: '#64748B',
      };
      const percentage = totalVal.gt(0)
        ? Number(r.currentValueDec.dividedBy(totalVal).times(100).toFixed(1))
        : 0;
      return {
        instrumentType: r.instrumentType,
        label: cfg.label,
        investedAmount: r.investedAmount,
        currentValue: r.currentValue,
        percentage,
        count: r.count,
        color: cfg.color,
      };
    });

    const totalProfitLossDec = totalVal.minus(totalInv);
    const returnPercentage = totalInv.gt(0)
      ? Number(totalVal.minus(totalInv).dividedBy(totalInv).times(100).toFixed(1))
      : 0;

    return {
      totalInvested: totalInv.toFixed(2),
      currentValue: totalVal.toFixed(2),
      totalProfitLoss: totalProfitLossDec.toFixed(2),
      returnPercentage,
      allocations,
    };
  }

  /**
   * Get portfolio allocation by investment platform / account using decimal-safe arithmetic.
   * When accountId is provided, returns only the specified account.
   */
  static async getAllocationByAccount(userId: string, accountId?: string) {
    const client = await getRawPgClient();

    const params: any[] = [userId];
    let whereClause = `a.user_id = $1 AND a.is_active = TRUE`;
    if (accountId) {
      params.push(accountId);
      whereClause += ` AND a.id = $2`;
    }

    const res = await client.query(
      `SELECT 
         a.id as "accountId",
         a.name as "accountName",
         a.platform,
         a.account_type as "accountType",
         COALESCE(SUM(h.invested_amount) FILTER (WHERE h.id IS NOT NULL AND i.is_active = TRUE), 0)::text as "investedAmount",
         COALESCE(SUM(h.current_value) FILTER (WHERE h.id IS NOT NULL AND i.is_active = TRUE), 0)::text as "currentValue",
         COUNT(h.id) FILTER (WHERE h.id IS NOT NULL AND i.is_active = TRUE AND h.quantity > 0)::int as "holdingsCount"
       FROM investment_accounts a
       LEFT JOIN investment_holdings h ON h.investment_account_id = a.id AND h.is_active = TRUE
       LEFT JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE ${whereClause}
       GROUP BY a.id, a.name, a.platform, a.account_type
       ORDER BY COALESCE(SUM(h.current_value) FILTER (WHERE h.id IS NOT NULL AND i.is_active = TRUE), 0) DESC, a.name ASC`,
      params
    );

    let totalVal = new Decimal(0);
    res.rows.forEach((r: any) => {
      totalVal = totalVal.plus(new Decimal(r.currentValue || '0'));
    });

    const accounts = res.rows.map((r: any) => {
      const cv = new Decimal(r.currentValue || '0');
      const percentage = totalVal.gt(0)
        ? Number(cv.dividedBy(totalVal).times(100).toFixed(1))
        : 0;
      return {
        accountId: r.accountId,
        accountName: r.accountName,
        platform: r.platform,
        accountType: r.accountType,
        investedAmount: new Decimal(r.investedAmount || '0').toFixed(2),
        currentValue: cv.toFixed(2),
        holdingsCount: Number(r.holdingsCount || 0),
        percentage,
      };
    });

    return {
      totalValue: totalVal.toFixed(2),
      accounts,
    };
  }
}


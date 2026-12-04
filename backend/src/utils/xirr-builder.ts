import Decimal from 'decimal.js';
import { XirrCashFlow } from './xirr.ts';

export interface InvestmentCashFlowInputTransaction {
  transactionType: string;
  transactionDate: string | Date;
  netAmount: string | number;
  fees?: string | number;
  taxes?: string | number;
  grossAmount?: string | number;
}

export interface BuildCashFlowOptions {
  transactions: InvestmentCashFlowInputTransaction[];
  terminalValuation?: Decimal | number | string | null;
  evaluationDate?: string | Date;
}

/**
 * Normalizes date to UTC midnight YYYY-MM-DD timestamp to avoid time-of-day offsets
 */
export function normalizeDateToUtcMidnight(d: Date | string | number): number {
  if (typeof d === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(d.trim());
    if (match) {
      const year = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      const day = parseInt(match[3], 10);
      return Date.UTC(year, month, day);
    }
  }
  const dateObj = d instanceof Date ? d : new Date(d);
  if (isNaN(dateObj.getTime())) {
    throw new Error(`Invalid date encountered: ${d}`);
  }
  return Date.UTC(dateObj.getUTCFullYear(), dateObj.getUTCMonth(), dateObj.getUTCDate());
}

/**
 * Authoritative XIRR Cash-Flow Builder
 *
 * CANONICAL FEE & CASH FLOW RULES:
 * 1. BUY: Cash outflow = -netAmount
 *    (where netAmount = gross + fees + taxes, so fees & taxes are included ONCE).
 * 2. SELL: Cash inflow = +netAmount
 *    (where netAmount = gross - fees - taxes, so fees & taxes are deducted ONCE).
 * 3. DIVIDEND: Cash inflow = +netAmount.
 * 4. INTEREST: Cash inflow = +netAmount.
 * 5. FEE: Standalone fee = -netAmount (representing separate economic outflow).
 *
 * NEVER creates duplicate fee cash flows.
 * Preserves decimal arithmetic and effective transaction dates.
 */
export function buildInvestmentXirrCashFlows(options: BuildCashFlowOptions): XirrCashFlow[] {
  const cashFlows: XirrCashFlow[] = [];
  const { transactions, terminalValuation, evaluationDate } = options;

  if (transactions && transactions.length > 0) {
    for (const tx of transactions) {
      const netDec = new Decimal(String(tx.netAmount || '0'));
      if (netDec.lte(0)) continue;

      const type = (tx.transactionType || '').toUpperCase();
      const txDate = tx.transactionDate;

      if (type === 'BUY' || type === 'RIGHTS_ISSUE' || type === 'RIGHTS_SUBSCRIPTION') {
        cashFlows.push({
          date: txDate,
          amount: netDec.negated().toNumber(),
        });
      } else if (type === 'SELL' || type === 'DIVIDEND' || type === 'INTEREST') {
        cashFlows.push({
          date: txDate,
          amount: netDec.toNumber(),
        });
      } else if (type === 'FEE') {
        cashFlows.push({
          date: txDate,
          amount: netDec.negated().toNumber(),
        });
      }
    }
  }

  // Add terminal valuation as positive cash flow on evaluation date ONLY if open positions exist
  if (terminalValuation !== undefined && terminalValuation !== null) {
    const termDec = new Decimal(String(terminalValuation));
    if (termDec.gt(0)) {
      cashFlows.push({
        date: evaluationDate ? evaluationDate : new Date(),
        amount: termDec.toNumber(),
      });
    }
  }

  return cashFlows;
}

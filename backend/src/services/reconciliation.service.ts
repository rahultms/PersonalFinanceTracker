import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import { AccountsService } from './accounts.service.ts';

export interface AccountReconciliationResult {
  accountId: string;
  accountName: string;
  openingBalance: string;
  normalIncome: string;
  normalExpense: string;
  normalTransferIn: string;
  normalTransferOut: string;
  investmentCashIn: string;
  investmentCashOut: string;
  expectedBalance: string;
  storedBalance: string;
  difference: string;
  isConsistent: boolean;
}

export class AccountBalanceReconciliationService {
  /**
   * Reconciles a single account's stored current_balance against its full authoritative ledger:
   * 
   * Expected Balance =
   *   Opening Balance
   *   + Normal Income (transactions WHERE type = 'INCOME' AND account_id = account.id)
   *   - Normal Expense (transactions WHERE type = 'EXPENSE' AND account_id = account.id)
   *   + Normal Transfer In (transactions WHERE type = 'TRANSFER' AND destination_account_id = account.id)
   *   - Normal Transfer Out (transactions WHERE type = 'TRANSFER' AND account_id = account.id)
   *   + Investment Cash In (investment_cash_movements WHERE direction = 'IN' AND account_id = account.id)
   *   - Investment Cash Out (investment_cash_movements WHERE direction = 'OUT' AND account_id = account.id)
   */
  static async reconcileAccount(userId: string, accountId: string): Promise<AccountReconciliationResult> {
    const client = await getRawPgClient();
    const account = await AccountsService.getAccountById(userId, accountId);

    // 1. Compute Normal Financial Movements from transactions table
    const normalTxRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'INCOME' AND account_id = $1 THEN amount ELSE 0 END), 0)::text as "income",
         COALESCE(SUM(CASE WHEN type = 'EXPENSE' AND account_id = $1 THEN amount ELSE 0 END), 0)::text as "expense",
         COALESCE(SUM(CASE WHEN type = 'TRANSFER' AND destination_account_id = $1 THEN amount ELSE 0 END), 0)::text as "transferIn",
         COALESCE(SUM(CASE WHEN type = 'TRANSFER' AND account_id = $1 THEN amount ELSE 0 END), 0)::text as "transferOut"
       FROM transactions
       WHERE user_id = $2 AND (account_id = $1 OR destination_account_id = $1)`,
      [accountId, userId]
    );

    const normalIncome = new Decimal(normalTxRes.rows[0]?.income || '0');
    const normalExpense = new Decimal(normalTxRes.rows[0]?.expense || '0');
    const normalTransferIn = new Decimal(normalTxRes.rows[0]?.transferIn || '0');
    const normalTransferOut = new Decimal(normalTxRes.rows[0]?.transferOut || '0');

    // 2. Compute Investment Cash Movements from investment_cash_movements table
    const invCashRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN direction = 'IN' AND account_id = $1 THEN amount ELSE 0 END), 0)::text as "cashIn",
         COALESCE(SUM(CASE WHEN direction = 'OUT' AND account_id = $1 THEN amount ELSE 0 END), 0)::text as "cashOut"
       FROM investment_cash_movements
       WHERE user_id = $2 AND account_id = $1`,
      [accountId, userId]
    );

    const investmentCashIn = new Decimal(invCashRes.rows[0]?.cashIn || '0');
    const investmentCashOut = new Decimal(invCashRes.rows[0]?.cashOut || '0');

    // 3. Opening Balance
    const openingBal = new Decimal(account.openingBalance || '0');

    // 4. Calculate Authoritative Expected Balance
    const expected = openingBal
      .plus(normalIncome)
      .minus(normalExpense)
      .plus(normalTransferIn)
      .minus(normalTransferOut)
      .plus(investmentCashIn)
      .minus(investmentCashOut);

    const stored = new Decimal(account.currentBalance || '0');
    const diff = stored.minus(expected);

    return {
      accountId,
      accountName: account.name,
      openingBalance: openingBal.toFixed(2),
      normalIncome: normalIncome.toFixed(2),
      normalExpense: normalExpense.toFixed(2),
      normalTransferIn: normalTransferIn.toFixed(2),
      normalTransferOut: normalTransferOut.toFixed(2),
      investmentCashIn: investmentCashIn.toFixed(2),
      investmentCashOut: investmentCashOut.toFixed(2),
      expectedBalance: expected.toFixed(2),
      storedBalance: stored.toFixed(2),
      difference: diff.toFixed(2),
      isConsistent: diff.abs().lessThan(0.001),
    };
  }

  /**
   * Reconciles all accounts for a given user
   */
  static async reconcileAllAccounts(userId: string): Promise<AccountReconciliationResult[]> {
    const accounts = await AccountsService.getUserAccounts(userId);
    const results: AccountReconciliationResult[] = [];

    for (const acc of accounts) {
      const rec = await this.reconcileAccount(userId, acc.id);
      results.push(rec);
    }

    return results;
  }
}

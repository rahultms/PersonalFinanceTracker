import Decimal from 'decimal.js';
import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { assertNoActiveSIPsForEntity } from '../utils/sip-utils.ts';

export class AccountsService {
  static async getUserAccounts(userId: string) {
    const client = await getRawPgClient();
    const result = await client.query(
      `SELECT id, user_id as "userId", name, type, institution,
              opening_balance::text as "openingBalance",
              current_balance::text as "currentBalance",
              currency, is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM accounts
       WHERE user_id = $1
       ORDER BY is_active DESC, created_at ASC`,
      [userId]
    );
    return result.rows;
  }

  static async getAccountById(userId: string, accountId: string) {
    const client = await getRawPgClient();
    const result = await client.query(
      `SELECT id, user_id as "userId", name, type, institution,
              opening_balance::text as "openingBalance",
              current_balance::text as "currentBalance",
              currency, is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM accounts
       WHERE id = $1 AND user_id = $2`,
      [accountId, userId]
    );

    if (result.rows.length === 0) {
      throw new Error('Account not found or access denied.');
    }
    return result.rows[0];
  }

  static async createAccount(userId: string, data: {
    name: string;
    type: string;
    institution?: string | null;
    openingBalance: string;
    currency?: string;
    isActive?: boolean;
  }) {
    const openingBalanceDec = new Decimal(String(data.openingBalance ?? '0').trim());
    if (!openingBalanceDec.isFinite()) {
      throw new Error('Opening balance must be a valid number.');
    }
    if (data.type !== 'CREDIT_CARD' && openingBalanceDec.lessThan(0)) {
      throw new Error('Opening balance must be a valid non-negative number for non-credit-card accounts.');
    }

    const client = await getRawPgClient();
    // Rule 1: Current balance initialized strictly from opening balance upon creation. Transactions are the source of truth.
    const normalizedOpeningBalance = openingBalanceDec.toFixed(2);

    const result = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, institution, opening_balance, current_balance, currency, is_active)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, user_id as "userId", name, type, institution,
                 opening_balance::text as "openingBalance",
                 current_balance::text as "currentBalance",
                 currency, is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        data.name.trim(),
        data.type,
        data.institution?.trim() || null,
        normalizedOpeningBalance,
        normalizedOpeningBalance,
        data.currency || 'INR',
        data.isActive !== undefined ? data.isActive : true,
      ]
    );
    return result.rows[0];
  }

  static async updateAccount(userId: string, accountId: string, data: {
    name?: string;
    type?: string;
    institution?: string | null;
    currency?: string;
    isActive?: boolean;
  }) {
    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name !== undefined) {
      updates.push(`name = $${idx++}`);
      values.push(data.name.trim());
    }
    if (data.type !== undefined) {
      updates.push(`type = $${idx++}`);
      values.push(data.type);
    }
    if (data.institution !== undefined) {
      updates.push(`institution = $${idx++}`);
      values.push(data.institution?.trim() || null);
    }
    if (data.currency !== undefined) {
      updates.push(`currency = $${idx++}`);
      values.push(data.currency.trim());
    }
    if (data.isActive !== undefined) {
      updates.push(`is_active = $${idx++}`);
      values.push(data.isActive);
    }

    if (updates.length === 0) {
      return this.getAccountById(userId, accountId);
    }

    return await executeTransaction(async (txClient) => {
      const locked = await txClient.query(
        `SELECT id FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [accountId, userId]
      );
      if (locked.rows.length === 0) {
        throw new Error('Account not found or access denied.');
      }

      // Option A (M6-06): Block deactivation when one or more active SIP plans are linked
      if (data.isActive === false) {
        await assertNoActiveSIPsForEntity(txClient, userId, 'BANK_ACCOUNT', accountId);
      }

      updates.push(`updated_at = NOW()`);
      values.push(accountId);
      values.push(userId);

      const sql = `UPDATE accounts SET ${updates.join(', ')} WHERE id = $${idx++} AND user_id = $${idx}
                   RETURNING id, user_id as "userId", name, type, institution,
                             opening_balance::text as "openingBalance",
                             current_balance::text as "currentBalance",
                             currency, is_active as "isActive",
                             created_at as "createdAt", updated_at as "updatedAt"`;
      const result = await txClient.query(sql, values);
      return result.rows[0];
    });
  }

  static async deleteAccount(userId: string, accountId: string) {
    return await executeTransaction(async (txClient) => {
      const locked = await txClient.query(
        `SELECT id FROM accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [accountId, userId]
      );
      if (locked.rows.length === 0) {
        throw new Error('Account not found or access denied.');
      }

      // Option A (M6-06): Block archival/deactivation/deletion if any ACTIVE SIP plan uses this bank account
      await assertNoActiveSIPsForEntity(txClient, userId, 'BANK_ACCOUNT', accountId);

      // Check if account has any associated normal transactions, investment cash movements, or historical SIP plans
      const txCheck = await txClient.query(
        `SELECT COUNT(id)::int as count FROM transactions
         WHERE user_id = $1 AND (account_id = $2 OR destination_account_id = $2)`,
        [userId, accountId]
      );
      const invCheck = await txClient.query(
        `SELECT COUNT(id)::int as count FROM investment_cash_movements
         WHERE user_id = $1 AND account_id = $2`,
        [userId, accountId]
      );
      const sipRefCheck = await txClient.query(
        `SELECT COUNT(id)::int as count FROM sip_plans
         WHERE user_id = $1 AND source_account_id = $2`,
        [userId, accountId]
      );
      const txCount = (txCheck.rows[0]?.count || 0) + (invCheck.rows[0]?.count || 0);
      const historicalSipCount = Number(sipRefCheck.rows[0]?.count || 0);

      if (txCount > 0 || historicalSipCount > 0) {
        // Account has transaction, cash movement, or historical SIP references: deactivate to preserve integrity.
        await txClient.query(
          `UPDATE accounts SET is_active = FALSE, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
          [accountId, userId]
        );
        return {
          success: true,
          deactivated: true,
          message:
            txCount > 0
              ? 'Account has associated transaction history. It has been deactivated and archived to preserve your financial ledger integrity.'
              : 'Account has associated historical SIP plans. It has been deactivated and archived to preserve your SIP history.',
        };
      } else {
        // No transaction or SIP history: safe to delete
        await txClient.query(`DELETE FROM accounts WHERE id = $1 AND user_id = $2`, [accountId, userId]);
        return {
          success: true,
          deactivated: false,
          message: 'Account deleted successfully.',
        };
      }
    });
  }

  static async recalculateBalance(userId: string, accountId: string) {
    return await executeTransaction(async (txClient) => {
      // Lock the account row FOR UPDATE before aggregating ledger flows to prevent lost updates
      const accRes = await txClient.query(
        `SELECT id, opening_balance::text as "openingBalance"
         FROM accounts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [accountId, userId]
      );

      if (accRes.rows.length === 0) {
        throw new Error('Account not found or access denied.');
      }
      const account = accRes.rows[0];

      // 1. Compute net flow from normal transactions table
      const normalTxRes = await txClient.query(
        `SELECT
           COALESCE(SUM(CASE WHEN type = 'INCOME' AND account_id = $1 THEN amount ELSE 0 END), 0) +
           COALESCE(SUM(CASE WHEN type = 'TRANSFER' AND destination_account_id = $1 THEN amount ELSE 0 END), 0) -
           COALESCE(SUM(CASE WHEN type = 'EXPENSE' AND account_id = $1 THEN amount ELSE 0 END), 0) -
           COALESCE(SUM(CASE WHEN type = 'TRANSFER' AND account_id = $1 THEN amount ELSE 0 END), 0) as "normalNetFlow"
         FROM transactions
         WHERE user_id = $2 AND (account_id = $1 OR destination_account_id = $1)`,
        [accountId, userId]
      );

      // 2. Compute net flow from investment_cash_movements table
      const invCashRes = await txClient.query(
        `SELECT
           COALESCE(SUM(CASE WHEN direction = 'IN' AND account_id = $1 THEN amount ELSE 0 END), 0) -
           COALESCE(SUM(CASE WHEN direction = 'OUT' AND account_id = $1 THEN amount ELSE 0 END), 0) as "invNetFlow"
         FROM investment_cash_movements
         WHERE user_id = $2 AND account_id = $1`,
        [accountId, userId]
      );

      const normalNetFlow = new Decimal(normalTxRes.rows[0]?.normalNetFlow || '0');
      const invNetFlow = new Decimal(invCashRes.rows[0]?.invNetFlow || '0');
      const openingBal = new Decimal(account.openingBalance || '0');
      const computedCurrentBal = openingBal.plus(normalNetFlow).plus(invNetFlow).toFixed(2);

      const updateRes = await txClient.query(
        `UPDATE accounts SET current_balance = $1, updated_at = NOW()
         WHERE id = $2 AND user_id = $3
         RETURNING id, user_id as "userId", name, type, institution,
                   opening_balance::text as "openingBalance",
                   current_balance::text as "currentBalance",
                   currency, is_active as "isActive",
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [computedCurrentBal, accountId, userId]
      );

      return updateRes.rows[0];
    });
  }
}


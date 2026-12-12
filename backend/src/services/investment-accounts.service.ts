import { executeTransaction, getRawPgClient } from '../db/index.ts';
import { assertNoActiveSIPsForEntity } from '../utils/sip-utils.ts';

export class InvestmentAccountsService {
  /**
   * List all active investment accounts for an authenticated user
   */
  static async listAccounts(userId: string, includeInactive = false) {
    const client = await getRawPgClient();
    const query = includeInactive
      ? `SELECT a.id, a.user_id as "userId", a.name, a.platform, a.account_type as "accountType", 
                a.account_identifier as "accountIdentifier", a.currency, a.is_active as "isActive", 
                a.created_at as "createdAt", a.updated_at as "updatedAt",
                COUNT(h.id) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE AND h.quantity > 0)::int as "holdingsCount",
                COALESCE(SUM(h.current_value) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE), 0)::text as "currentValue",
                COALESCE(SUM(h.invested_amount) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE), 0)::text as "investedAmount"
         FROM investment_accounts a
         LEFT JOIN investment_holdings h ON h.investment_account_id = a.id
         LEFT JOIN investment_instruments i ON i.id = h.instrument_id
         WHERE a.user_id = $1
         GROUP BY a.id
         ORDER BY a.name ASC`
      : `SELECT a.id, a.user_id as "userId", a.name, a.platform, a.account_type as "accountType", 
                a.account_identifier as "accountIdentifier", a.currency, a.is_active as "isActive", 
                a.created_at as "createdAt", a.updated_at as "updatedAt",
                COUNT(h.id) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE AND h.quantity > 0)::int as "holdingsCount",
                COALESCE(SUM(h.current_value) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE), 0)::text as "currentValue",
                COALESCE(SUM(h.invested_amount) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE), 0)::text as "investedAmount"
         FROM investment_accounts a
         LEFT JOIN investment_holdings h ON h.investment_account_id = a.id
         LEFT JOIN investment_instruments i ON i.id = h.instrument_id
         WHERE a.user_id = $1 AND a.is_active = TRUE
         GROUP BY a.id
         ORDER BY a.name ASC`;

    const res = await client.query(query, [userId]);
    return res.rows;
  }

  /**
   * Get single investment account by ID enforcing user isolation
   */
  static async getAccountById(userId: string, id: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT a.id, a.user_id as "userId", a.name, a.platform, a.account_type as "accountType", 
              a.account_identifier as "accountIdentifier", a.currency, a.is_active as "isActive", 
              a.created_at as "createdAt", a.updated_at as "updatedAt",
              COUNT(h.id) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE AND h.quantity > 0)::int as "holdingsCount",
              COALESCE(SUM(h.current_value) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE), 0)::text as "currentValue",
              COALESCE(SUM(h.invested_amount) FILTER (WHERE h.is_active = TRUE AND i.is_active = TRUE), 0)::text as "investedAmount"
       FROM investment_accounts a
       LEFT JOIN investment_holdings h ON h.investment_account_id = a.id
       LEFT JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE a.id = $1 AND a.user_id = $2
       GROUP BY a.id`,
      [id, userId]
    );

    return res.rows[0] || null;
  }

  /**
   * Create a new investment account
   */
  static async createAccount(
    userId: string,
    data: {
      name: string;
      platform?: string | null;
      accountType: string;
      accountIdentifier?: string | null;
      currency?: string;
      isActive?: boolean;
    }
  ) {
    const client = await getRawPgClient();
    const res = await client.query(
      `INSERT INTO investment_accounts (user_id, name, platform, account_type, account_identifier, currency, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id as "userId", name, platform, account_type as "accountType", 
                 account_identifier as "accountIdentifier", currency, is_active as "isActive", 
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        data.name.trim(),
        data.platform?.trim() || null,
        data.accountType,
        data.accountIdentifier?.trim() || null,
        data.currency || 'INR',
        data.isActive ?? true,
      ]
    );

    return res.rows[0];
  }

  /**
   * Update investment account details
   */
  static async updateAccount(
    userId: string,
    id: string,
    data: {
      name?: string;
      platform?: string | null;
      accountType?: string;
      accountIdentifier?: string | null;
      currency?: string;
      isActive?: boolean;
    }
  ) {
    return await executeTransaction(async (txClient) => {
      const existingRes = await txClient.query(
        `SELECT id, is_active as "isActive"
         FROM investment_accounts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [id, userId]
      );
      if (existingRes.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }

      // Option A (M6-06): Block deactivation when one or more active SIP plans are linked
      if (data.isActive === false) {
        await assertNoActiveSIPsForEntity(txClient, userId, 'INVESTMENT_ACCOUNT', id);
      }

      const res = await txClient.query(
        `UPDATE investment_accounts
         SET name = COALESCE($1, name),
             platform = CASE WHEN $2::text IS NOT NULL THEN $2 ELSE platform END,
             account_type = COALESCE($3, account_type),
             account_identifier = CASE WHEN $4::text IS NOT NULL THEN $4 ELSE account_identifier END,
             currency = COALESCE($5, currency),
             is_active = COALESCE($6, is_active),
             updated_at = NOW()
         WHERE id = $7 AND user_id = $8
         RETURNING id, user_id as "userId", name, platform, account_type as "accountType", 
                   account_identifier as "accountIdentifier", currency, is_active as "isActive", 
                   created_at as "createdAt", updated_at as "updatedAt"`,
        [
          data.name?.trim() ?? null,
          data.platform !== undefined ? data.platform?.trim() || null : null,
          data.accountType ?? null,
          data.accountIdentifier !== undefined ? data.accountIdentifier?.trim() || null : null,
          data.currency ?? null,
          data.isActive ?? null,
          id,
          userId,
        ]
      );

      return res.rows[0];
    });
  }

  /**
   * Archive / Soft delete investment account
   * Option A (M6-06): Blocked with HTTP 409 if any ACTIVE SIP plan references this account.
   */
  static async archiveAccount(userId: string, id: string) {
    return await executeTransaction(async (txClient) => {
      const locked = await txClient.query(
        `SELECT id FROM investment_accounts WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [id, userId]
      );
      if (locked.rows.length === 0) {
        throw new Error('Investment account not found or access denied');
      }

      await assertNoActiveSIPsForEntity(txClient, userId, 'INVESTMENT_ACCOUNT', id);

      await txClient.query(
        `UPDATE investment_accounts
         SET is_active = FALSE, updated_at = NOW()
         WHERE id = $1 AND user_id = $2`,
        [id, userId]
      );

      return { success: true, message: 'Investment account archived successfully' };
    });
  }
}

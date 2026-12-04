import { getRawPgClient } from '../db/index.ts';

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
                COUNT(h.id) FILTER (WHERE h.is_active = TRUE)::int as "holdingsCount",
                COALESCE(SUM(h.current_value) FILTER (WHERE h.is_active = TRUE), 0)::text as "currentValue",
                COALESCE(SUM(h.invested_amount) FILTER (WHERE h.is_active = TRUE), 0)::text as "investedAmount"
         FROM investment_accounts a
         LEFT JOIN investment_holdings h ON h.investment_account_id = a.id
         WHERE a.user_id = $1
         GROUP BY a.id
         ORDER BY a.name ASC`
      : `SELECT a.id, a.user_id as "userId", a.name, a.platform, a.account_type as "accountType", 
                a.account_identifier as "accountIdentifier", a.currency, a.is_active as "isActive", 
                a.created_at as "createdAt", a.updated_at as "updatedAt",
                COUNT(h.id) FILTER (WHERE h.is_active = TRUE)::int as "holdingsCount",
                COALESCE(SUM(h.current_value) FILTER (WHERE h.is_active = TRUE), 0)::text as "currentValue",
                COALESCE(SUM(h.invested_amount) FILTER (WHERE h.is_active = TRUE), 0)::text as "investedAmount"
         FROM investment_accounts a
         LEFT JOIN investment_holdings h ON h.investment_account_id = a.id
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
              COUNT(h.id) FILTER (WHERE h.is_active = TRUE)::int as "holdingsCount",
              COALESCE(SUM(h.current_value) FILTER (WHERE h.is_active = TRUE), 0)::text as "currentValue",
              COALESCE(SUM(h.invested_amount) FILTER (WHERE h.is_active = TRUE), 0)::text as "investedAmount"
       FROM investment_accounts a
       LEFT JOIN investment_holdings h ON h.investment_account_id = a.id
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
    const existing = await this.getAccountById(userId, id);
    if (!existing) {
      throw new Error('Investment account not found or access denied');
    }

    const client = await getRawPgClient();
    const res = await client.query(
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
  }

  /**
   * Archive / Soft delete investment account
   */
  static async archiveAccount(userId: string, id: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `UPDATE investment_accounts
       SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [id, userId]
    );

    if (res.rows.length === 0) {
      throw new Error('Investment account not found or access denied');
    }

    return { success: true, message: 'Investment account archived successfully' };
  }
}

import { getRawPgClient, executeTransaction } from '../db/index.ts';

export class TransactionsService {
  static async getTransactions(
    userId: string,
    filters?: {
      type?: string;
      accountId?: string;
      categoryId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      sortBy?: 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';
      limit?: number;
      offset?: number;
    }
  ) {
    const client = await getRawPgClient();
    const conditions: string[] = [`t.user_id = $1`];
    const values: any[] = [userId];
    let idx = 2;

    if (filters?.type && filters.type !== 'ALL') {
      conditions.push(`t.type = $${idx++}`);
      values.push(filters.type);
    }
    if (filters?.accountId && filters.accountId !== 'ALL') {
      conditions.push(`(t.account_id = $${idx} OR t.destination_account_id = $${idx})`);
      values.push(filters.accountId);
      idx++;
    }
    if (filters?.categoryId && filters.categoryId !== 'ALL') {
      conditions.push(`t.category_id = $${idx++}`);
      values.push(filters.categoryId);
    }
    if (filters?.startDate) {
      conditions.push(`t.transaction_date >= $${idx++}`);
      values.push(filters.startDate);
    }
    if (filters?.endDate) {
      conditions.push(`t.transaction_date <= $${idx++}`);
      values.push(filters.endDate);
    }
    if (filters?.search && filters.search.trim()) {
      conditions.push(
        `(t.description ILIKE $${idx} OR COALESCE(t.notes, '') ILIKE $${idx} OR COALESCE(a.name, '') ILIKE $${idx} OR COALESCE(c.name, '') ILIKE $${idx})`
      );
      values.push(`%${filters.search.trim()}%`);
      idx++;
    }

    let orderClause = 'ORDER BY t.transaction_date DESC, t.created_at DESC';
    if (filters?.sortBy === 'date_asc') {
      orderClause = 'ORDER BY t.transaction_date ASC, t.created_at ASC';
    } else if (filters?.sortBy === 'amount_desc') {
      orderClause = 'ORDER BY t.amount DESC, t.transaction_date DESC';
    } else if (filters?.sortBy === 'amount_asc') {
      orderClause = 'ORDER BY t.amount ASC, t.transaction_date DESC';
    }

    const rawLimit = typeof filters?.limit === 'number' && Number.isFinite(filters.limit) ? Math.floor(filters.limit) : 50;
    const rawOffset = typeof filters?.offset === 'number' && Number.isFinite(filters.offset) ? Math.floor(filters.offset) : 0;
    const limitVal = Math.max(1, Math.min(rawLimit, 200));
    const offsetVal = Math.max(0, rawOffset);

    const countSql = `
      SELECT COUNT(t.id)::int as total
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN accounts da ON da.id = t.destination_account_id
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE ${conditions.join(' AND ')}
    `;

    const countResult = await client.query(countSql, values);
    const total = countResult.rows[0]?.total || 0;

    const queryValues = [...values, limitVal, offsetVal];
    const limitParam = idx++;
    const offsetParam = idx++;

    const sql = `
      SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
             t.destination_account_id as "destinationAccountId",
             t.category_id as "categoryId",
             t.investment_transaction_id as "investmentTransactionId",
             t.type,
             t.amount::text as "amount",
             t.transaction_date as "transactionDate",
             t.description, t.notes,
             t.created_at as "createdAt", t.updated_at as "updatedAt",
             a.name as "accountName", a.type as "accountType",
             da.name as "destinationAccountName",
             c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN accounts da ON da.id = t.destination_account_id
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE ${conditions.join(' AND ')}
      ${orderClause}
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `;

    const result = await client.query(sql, queryValues);
    return {
      items: result.rows,
      total,
      limit: limitVal,
      offset: offsetVal,
    };
  }

  static async getTransactionById(userId: string, transactionId: string) {
    const client = await getRawPgClient();
    const sql = `
      SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
             t.destination_account_id as "destinationAccountId",
             t.category_id as "categoryId",
             t.investment_transaction_id as "investmentTransactionId",
             t.type,
             t.amount::text as "amount",
             t.transaction_date as "transactionDate",
             t.description, t.notes,
             t.created_at as "createdAt", t.updated_at as "updatedAt",
             a.name as "accountName", a.type as "accountType",
             da.name as "destinationAccountName",
             c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
      FROM transactions t
      LEFT JOIN accounts a ON a.id = t.account_id
      LEFT JOIN accounts da ON da.id = t.destination_account_id
      LEFT JOIN categories c ON c.id = t.category_id
      WHERE t.id = $1 AND t.user_id = $2
    `;
    const result = await client.query(sql, [transactionId, userId]);
    if (result.rows.length === 0) {
      throw new Error('Transaction not found or access denied.');
    }
    return result.rows[0];
  }

  static async createTransaction(
    userId: string,
    data: {
      accountId: string;
      destinationAccountId?: string | null;
      categoryId?: string | null;
      type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
      amount: string;
      transactionDate: string;
      description: string;
      notes?: string | null;
      externalId?: string | null;
    },
    existingClient?: any
  ) {
    const executeLogic = async (client: any) => {
      // Verify source account ownership
      const sourceAcc = await client.query(
        `SELECT id, current_balance FROM accounts WHERE id = $1 AND user_id = $2`,
        [data.accountId, userId]
      );
      if (sourceAcc.rows.length === 0) {
        throw new Error('Selected account not found or access denied.');
      }

      if (data.type === 'TRANSFER') {
        if (!data.destinationAccountId) {
          throw new Error('Destination account is required for transfers.');
        }
        if (data.destinationAccountId === data.accountId) {
          throw new Error('Source and destination accounts must be different.');
        }
        const destAcc = await client.query(
          `SELECT id, current_balance FROM accounts WHERE id = $1 AND user_id = $2`,
          [data.destinationAccountId, userId]
        );
        if (destAcc.rows.length === 0) {
          throw new Error('Selected destination account not found or access denied.');
        }
      }

      if (data.categoryId) {
        const catCheck = await client.query(
          `SELECT id FROM categories WHERE id = $1 AND (user_id = $2 OR is_system = TRUE)`,
          [data.categoryId, userId]
        );
        if (catCheck.rows.length === 0) {
          throw new Error('Selected category not found or access denied.');
        }
      }

      // Insert transaction
      const insertRes = await client.query(
        `INSERT INTO transactions (id, user_id, account_id, destination_account_id, category_id, type, amount, transaction_date, description, notes, external_id)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          userId,
          data.accountId,
          data.destinationAccountId || null,
          data.categoryId || null,
          data.type,
          data.amount,
          data.transactionDate,
          data.description.trim(),
          data.notes ? data.notes.trim() : null,
          data.externalId ? data.externalId.trim() : null,
        ]
      );
      const txId = insertRes.rows[0].id;

      // Adjust balances atomically
      if (data.type === 'INCOME') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [data.amount, data.accountId, userId]
        );
      } else if (data.type === 'EXPENSE') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [data.amount, data.accountId, userId]
        );
      } else if (data.type === 'TRANSFER') {
        // Subtract from source
        await client.query(
          `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [data.amount, data.accountId, userId]
        );
        // Add to destination
        await client.query(
          `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [data.amount, data.destinationAccountId!, userId]
        );
      }

      const fetchRes = await client.query(
        `SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
                t.destination_account_id as "destinationAccountId",
                t.category_id as "categoryId",
                t.investment_transaction_id as "investmentTransactionId",
                t.type,
                t.amount::text as "amount",
                t.transaction_date as "transactionDate",
                t.description, t.notes,
                t.created_at as "createdAt", t.updated_at as "updatedAt",
                a.name as "accountName", a.type as "accountType",
                da.name as "destinationAccountName",
                c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
         FROM transactions t
         LEFT JOIN accounts a ON a.id = t.account_id
         LEFT JOIN accounts da ON da.id = t.destination_account_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.id = $1 AND t.user_id = $2`,
        [txId, userId]
      );
      return fetchRes.rows[0];
    };

    if (existingClient) {
      return await executeLogic(existingClient);
    }
    return await executeTransaction(executeLogic);
  }

  static async updateTransaction(
    userId: string,
    transactionId: string,
    data: {
      accountId?: string;
      destinationAccountId?: string | null;
      categoryId?: string | null;
      type?: 'INCOME' | 'EXPENSE' | 'TRANSFER';
      amount?: string;
      transactionDate?: string;
      description?: string;
      notes?: string | null;
    }
  ) {
    return await executeTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT id, user_id, account_id, destination_account_id, category_id, type, amount::text, transaction_date, description, notes
         FROM transactions WHERE id = $1 AND user_id = $2`,
        [transactionId, userId]
      );
      if (existingRes.rows.length === 0) {
        throw new Error('Transaction not found or access denied.');
      }
      const existing = existingRes.rows[0];

      // 1. Revert previous balance impact
      if (existing.type === 'INCOME') {
        if (existing.account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.account_id, userId]
          );
        }
      } else if (existing.type === 'EXPENSE') {
        if (existing.account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.account_id, userId]
          );
        }
      } else if (existing.type === 'TRANSFER') {
        if (existing.account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.account_id, userId]
          );
        }
        if (existing.destination_account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.destination_account_id, userId]
          );
        }
      }

      // 2. Prepare new values
      const newAccountId = data.accountId || existing.account_id;
      const newType = data.type || existing.type;
      const newAmount = data.amount || existing.amount;
      const newDestinationAccountId =
        data.destinationAccountId !== undefined ? data.destinationAccountId : existing.destination_account_id;
      const newCategoryId = data.categoryId !== undefined ? data.categoryId : existing.category_id;
      const newDate = data.transactionDate || existing.transaction_date;
      const newDesc = data.description || existing.description;
      const newNotes = data.notes !== undefined ? data.notes : existing.notes;

      // Verify target accounts
      const sourceAcc = await client.query(
        `SELECT id FROM accounts WHERE id = $1 AND user_id = $2`,
        [newAccountId, userId]
      );
      if (sourceAcc.rows.length === 0) {
        throw new Error('Selected account not found or access denied.');
      }
      if (newType === 'TRANSFER') {
        if (!newDestinationAccountId || newDestinationAccountId === newAccountId) {
          throw new Error('Valid destination account required for transfers.');
        }
        const destAcc = await client.query(
          `SELECT id FROM accounts WHERE id = $1 AND user_id = $2`,
          [newDestinationAccountId, userId]
        );
        if (destAcc.rows.length === 0) {
          throw new Error('Destination account not found or access denied.');
        }
      }

      if (newCategoryId) {
        const catCheck = await client.query(
          `SELECT id FROM categories WHERE id = $1 AND (user_id = $2 OR is_system = TRUE)`,
          [newCategoryId, userId]
        );
        if (catCheck.rows.length === 0) {
          throw new Error('Selected category not found or access denied.');
        }
      }

      // Update transaction record
      await client.query(
        `UPDATE transactions
         SET account_id = $1, destination_account_id = $2, category_id = $3,
             type = $4, amount = $5, transaction_date = $6, description = $7,
             notes = $8, updated_at = NOW()
         WHERE id = $9 AND user_id = $10`,
        [
          newAccountId,
          newDestinationAccountId || null,
          newCategoryId || null,
          newType,
          newAmount,
          newDate,
          newDesc,
          newNotes,
          transactionId,
          userId,
        ]
      );

      // 3. Apply new balance impact
      if (newType === 'INCOME') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [newAmount, newAccountId, userId]
        );
      } else if (newType === 'EXPENSE') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [newAmount, newAccountId, userId]
        );
      } else if (newType === 'TRANSFER') {
        await client.query(
          `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [newAmount, newAccountId, userId]
        );
        if (newDestinationAccountId) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [newAmount, newDestinationAccountId, userId]
          );
        }
      }

      const fetchRes = await client.query(
        `SELECT t.id, t.user_id as "userId", t.account_id as "accountId",
                t.destination_account_id as "destinationAccountId",
                t.category_id as "categoryId",
                t.investment_transaction_id as "investmentTransactionId",
                t.type,
                t.amount::text as "amount",
                t.transaction_date as "transactionDate",
                t.description, t.notes,
                t.created_at as "createdAt", t.updated_at as "updatedAt",
                a.name as "accountName", a.type as "accountType",
                da.name as "destinationAccountName",
                c.name as "categoryName", c.icon as "categoryIcon", c.color as "categoryColor"
         FROM transactions t
         LEFT JOIN accounts a ON a.id = t.account_id
         LEFT JOIN accounts da ON da.id = t.destination_account_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.id = $1 AND t.user_id = $2`,
        [transactionId, userId]
      );
      return fetchRes.rows[0];
    });
  }

  static async deleteTransaction(userId: string, transactionId: string) {
    return await executeTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT id, user_id, account_id, destination_account_id, type, amount::text
         FROM transactions WHERE id = $1 AND user_id = $2`,
        [transactionId, userId]
      );
      if (existingRes.rows.length === 0) {
        throw new Error('Transaction not found or access denied.');
      }
      const existing = existingRes.rows[0];

      // Revert balance impact
      if (existing.type === 'INCOME') {
        if (existing.account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.account_id, userId]
          );
        }
      } else if (existing.type === 'EXPENSE') {
        if (existing.account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.account_id, userId]
          );
        }
      } else if (existing.type === 'TRANSFER') {
        if (existing.account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance + $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.account_id, userId]
          );
        }
        if (existing.destination_account_id) {
          await client.query(
            `UPDATE accounts SET current_balance = current_balance - $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
            [existing.amount, existing.destination_account_id, userId]
          );
        }
      }

      await client.query(`DELETE FROM transactions WHERE id = $1 AND user_id = $2`, [transactionId, userId]);
      return { success: true, message: 'Transaction deleted successfully' };
    });
  }
}

import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';

function normalizeInterestRate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Interest rate must be a valid percentage between 0 and 100');
  }
  let rate: Decimal;
  try {
    rate = new Decimal(trimmed);
  } catch {
    throw new Error('Interest rate must be a valid percentage between 0 and 100');
  }
  if (!rate.isFinite() || rate.lessThan(0) || rate.greaterThan(100)) {
    throw new Error('Interest rate must be a valid percentage between 0 and 100');
  }
  return rate.toFixed(2);
}

export class LiabilitiesService {
  static async getUserLiabilities(userId: string, options?: { includeInactive?: boolean }) {
    const client = await getRawPgClient();
    const activeCondition = options?.includeInactive ? '' : 'AND is_active = TRUE';

    const result = await client.query(
      `SELECT id, user_id as "userId", name, type,
              principal_amount::text as "principalAmount",
              outstanding_amount::text as "outstandingAmount",
              interest_rate::text as "interestRate",
              emi_amount::text as "emiAmount",
              start_date as "startDate", end_date as "endDate", notes,
              is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM liabilities
       WHERE user_id = $1 ${activeCondition}
       ORDER BY is_active DESC, outstanding_amount DESC, created_at ASC`,
      [userId]
    );
    return result.rows;
  }

  static async getLiabilityById(userId: string, liabilityId: string) {
    const client = await getRawPgClient();
    const result = await client.query(
      `SELECT id, user_id as "userId", name, type,
              principal_amount::text as "principalAmount",
              outstanding_amount::text as "outstandingAmount",
              interest_rate::text as "interestRate",
              emi_amount::text as "emiAmount",
              start_date as "startDate", end_date as "endDate", notes,
              is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM liabilities
       WHERE id = $1 AND user_id = $2`,
      [liabilityId, userId]
    );
    if (result.rows.length === 0) {
      throw new Error('Liability not found or access denied.');
    }
    return result.rows[0];
  }

  static async createLiability(userId: string, data: {
    name: string;
    type: string;
    principalAmount: string;
    outstandingAmount: string;
    interestRate?: string;
    emiAmount?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    notes?: string | null;
    isActive?: boolean;
  }) {
    if (data.type === 'CREDIT_CARD') {
      throw new Error('Credit cards are tracked as accounts and cannot be added as separate liabilities.');
    }

    const normalizedInterestRate =
      data.interestRate !== undefined ? normalizeInterestRate(data.interestRate) : '0.00';

    const client = await getRawPgClient();
    const result = await client.query(
      `INSERT INTO liabilities (id, user_id, name, type, principal_amount, outstanding_amount, interest_rate, emi_amount, start_date, end_date, notes, is_active)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, user_id as "userId", name, type,
                 principal_amount::text as "principalAmount",
                 outstanding_amount::text as "outstandingAmount",
                 interest_rate::text as "interestRate",
                 emi_amount::text as "emiAmount",
                 start_date as "startDate", end_date as "endDate", notes,
                 is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        data.name.trim(),
        data.type,
        data.principalAmount,
        data.outstandingAmount,
        normalizedInterestRate,
        data.emiAmount || null,
        data.startDate || null,
        data.endDate || null,
        data.notes ? data.notes.trim() : null,
        data.isActive !== undefined ? data.isActive : true,
      ]
    );
    return result.rows[0];
  }

  static async updateLiability(userId: string, liabilityId: string, data: {
    name?: string;
    type?: string;
    principalAmount?: string;
    outstandingAmount?: string;
    interestRate?: string;
    emiAmount?: string | null;
    startDate?: string | null;
    endDate?: string | null;
    notes?: string | null;
    isActive?: boolean;
  }) {
    if (data.type === 'CREDIT_CARD') {
      throw new Error('Credit cards are tracked as accounts and cannot be added as separate liabilities.');
    }

    const client = await getRawPgClient();
    await this.getLiabilityById(userId, liabilityId);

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
    if (data.principalAmount !== undefined) {
      updates.push(`principal_amount = $${idx++}`);
      values.push(data.principalAmount);
    }
    if (data.outstandingAmount !== undefined) {
      updates.push(`outstanding_amount = $${idx++}`);
      values.push(data.outstandingAmount);
    }
    if (data.interestRate !== undefined) {
      updates.push(`interest_rate = $${idx++}`);
      values.push(normalizeInterestRate(data.interestRate));
    }
    if (data.emiAmount !== undefined) {
      updates.push(`emi_amount = $${idx++}`);
      values.push(data.emiAmount || null);
    }
    if (data.startDate !== undefined) {
      updates.push(`start_date = $${idx++}`);
      values.push(data.startDate || null);
    }
    if (data.endDate !== undefined) {
      updates.push(`end_date = $${idx++}`);
      values.push(data.endDate || null);
    }
    if (data.notes !== undefined) {
      updates.push(`notes = $${idx++}`);
      values.push(data.notes ? data.notes.trim() : null);
    }
    if (data.isActive !== undefined) {
      updates.push(`is_active = $${idx++}`);
      values.push(data.isActive);
    }

    if (updates.length === 0) {
      return this.getLiabilityById(userId, liabilityId);
    }

    updates.push(`updated_at = NOW()`);
    values.push(liabilityId);
    values.push(userId);

    const sql = `UPDATE liabilities SET ${updates.join(', ')} WHERE id = $${idx++} AND user_id = $${idx}
                 RETURNING id, user_id as "userId", name, type,
                           principal_amount::text as "principalAmount",
                           outstanding_amount::text as "outstandingAmount",
                           interest_rate::text as "interestRate",
                           emi_amount::text as "emiAmount",
                           start_date as "startDate", end_date as "endDate", notes,
                           is_active as "isActive",
                           created_at as "createdAt", updated_at as "updatedAt"`;
    const result = await client.query(sql, values);
    return result.rows[0];
  }

  static async deleteLiability(userId: string, liabilityId: string) {
    const client = await getRawPgClient();
    await this.getLiabilityById(userId, liabilityId);
    // Rule 3: Soft delete / deactivate / archive instead of hard deletion to preserve loan history
    const result = await client.query(
      `UPDATE liabilities SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id as "userId", name, is_active as "isActive"`,
      [liabilityId, userId]
    );
    return {
      success: true,
      deactivated: true,
      message: 'Liability deactivated and archived successfully',
      data: result.rows[0],
    };
  }
}

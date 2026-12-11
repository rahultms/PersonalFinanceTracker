import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';

export class AssetsService {
  static async getUserAssets(userId: string, options?: { includeInactive?: boolean }) {
    const client = await getRawPgClient();
    const activeCondition = options?.includeInactive ? '' : 'AND is_active = TRUE';

    const result = await client.query(
      `SELECT id, user_id as "userId", name, asset_type as "assetType",
              purchase_value::text as "purchaseValue",
              current_value::text as "currentValue",
              purchase_date as "purchaseDate", notes,
              is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM assets
       WHERE user_id = $1 ${activeCondition}
       ORDER BY is_active DESC, current_value DESC, created_at ASC`,
      [userId]
    );
    return result.rows;
  }

  static async getAssetById(userId: string, assetId: string) {
    const client = await getRawPgClient();
    const result = await client.query(
      `SELECT id, user_id as "userId", name, asset_type as "assetType",
              purchase_value::text as "purchaseValue",
              current_value::text as "currentValue",
              purchase_date as "purchaseDate", notes,
              is_active as "isActive",
              created_at as "createdAt", updated_at as "updatedAt"
       FROM assets
       WHERE id = $1 AND user_id = $2`,
      [assetId, userId]
    );
    if (result.rows.length === 0) {
      throw new Error('Asset not found or access denied.');
    }
    return result.rows[0];
  }

  static async createAsset(userId: string, data: {
    name: string;
    assetType: string;
    purchaseValue?: string | null;
    currentValue: string;
    purchaseDate?: string | null;
    notes?: string | null;
    isActive?: boolean;
  }) {
    const client = await getRawPgClient();
    const normalizedPurchaseValue =
      data.purchaseValue !== undefined && data.purchaseValue !== null
        ? new Decimal(data.purchaseValue.trim()).toFixed(2)
        : null;
    const normalizedCurrentValue = new Decimal(data.currentValue.trim()).toFixed(2);
    const normalizedPurchaseDate =
      data.purchaseDate !== undefined && data.purchaseDate !== null
        ? data.purchaseDate.trim()
        : null;

    const result = await client.query(
      `INSERT INTO assets (id, user_id, name, asset_type, purchase_value, current_value, purchase_date, notes, is_active)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, user_id as "userId", name, asset_type as "assetType",
                 purchase_value::text as "purchaseValue",
                 current_value::text as "currentValue",
                 purchase_date as "purchaseDate", notes,
                 is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        data.name.trim(),
        data.assetType,
        normalizedPurchaseValue,
        normalizedCurrentValue,
        normalizedPurchaseDate,
        data.notes ? data.notes.trim() : null,
        data.isActive !== undefined ? data.isActive : true,
      ]
    );
    return result.rows[0];
  }

  static async updateAsset(userId: string, assetId: string, data: {
    name?: string;
    assetType?: string;
    purchaseValue?: string | null;
    currentValue?: string;
    purchaseDate?: string | null;
    notes?: string | null;
    isActive?: boolean;
  }) {
    const client = await getRawPgClient();
    await this.getAssetById(userId, assetId);

    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name !== undefined) {
      updates.push(`name = $${idx++}`);
      values.push(data.name.trim());
    }
    if (data.assetType !== undefined) {
      updates.push(`asset_type = $${idx++}`);
      values.push(data.assetType);
    }
    if (data.purchaseValue !== undefined) {
      updates.push(`purchase_value = $${idx++}`);
      values.push(
        data.purchaseValue !== null ? new Decimal(data.purchaseValue.trim()).toFixed(2) : null
      );
    }
    if (data.currentValue !== undefined) {
      updates.push(`current_value = $${idx++}`);
      values.push(new Decimal(data.currentValue.trim()).toFixed(2));
    }
    if (data.purchaseDate !== undefined) {
      updates.push(`purchase_date = $${idx++}`);
      values.push(data.purchaseDate !== null ? data.purchaseDate.trim() : null);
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
      return this.getAssetById(userId, assetId);
    }

    updates.push(`updated_at = NOW()`);
    values.push(assetId);
    values.push(userId);

    const sql = `UPDATE assets SET ${updates.join(', ')} WHERE id = $${idx++} AND user_id = $${idx}
                 RETURNING id, user_id as "userId", name, asset_type as "assetType",
                           purchase_value::text as "purchaseValue",
                           current_value::text as "currentValue",
                           purchase_date as "purchaseDate", notes,
                           is_active as "isActive",
                           created_at as "createdAt", updated_at as "updatedAt"`;
    const result = await client.query(sql, values);
    return result.rows[0];
  }

  static async deleteAsset(userId: string, assetId: string) {
    const client = await getRawPgClient();
    await this.getAssetById(userId, assetId);
    // Rule 2: Soft delete / deactivate / archive instead of hard deletion to preserve asset history
    const result = await client.query(
      `UPDATE assets SET is_active = FALSE, updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id as "userId", name, is_active as "isActive"`,
      [assetId, userId]
    );
    return {
      success: true,
      deactivated: true,
      message: 'Asset deactivated and archived successfully',
      data: result.rows[0],
    };
  }
}

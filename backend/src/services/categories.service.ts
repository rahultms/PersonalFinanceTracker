import { getRawPgClient } from '../db/index.ts';

export class CategoriesService {
  static async getCategories(userId: string, options?: { includeInactive?: boolean }) {
    const client = await getRawPgClient();
    const whereActive = options?.includeInactive ? '' : 'AND c.is_active = TRUE';

    const result = await client.query(
      `SELECT c.id, c.user_id as "userId", c.name, c.type, c.icon, c.color,
              c.is_system as "isSystem", c.is_active as "isActive",
              c.created_at as "createdAt", c.updated_at as "updatedAt",
              (EXISTS(SELECT 1 FROM transactions t WHERE t.category_id = c.id AND t.user_id = $1)) as "isUsed"
       FROM categories c
       WHERE (c.is_system = TRUE OR c.user_id = $1) ${whereActive}
       ORDER BY c.is_system DESC, c.type ASC, c.name ASC`,
      [userId]
    );
    return result.rows;
  }

  static async createCategory(userId: string, data: {
    name: string;
    type: 'INCOME' | 'EXPENSE';
    icon?: string;
    color?: string;
  }) {
    const client = await getRawPgClient();

    // Check duplicate among active categories for this user and system
    const check = await client.query(
      `SELECT id FROM categories
       WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))
         AND type = $2
         AND is_active = TRUE
         AND (user_id = $3 OR is_system = TRUE)`,
      [data.name.trim(), data.type, userId]
    );
    if (check.rows.length > 0) {
      throw new Error('A category with this name already exists.');
    }

    const result = await client.query(
      `INSERT INTO categories (user_id, name, type, icon, color, is_system, is_active)
       VALUES ($1, $2, $3, $4, $5, FALSE, TRUE)
       RETURNING id, user_id as "userId", name, type, icon, color,
                 is_system as "isSystem", is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [
        userId,
        data.name.trim(),
        data.type,
        data.icon || 'Tag',
        data.color || '#6366F1',
      ]
    );
    return {
      ...result.rows[0],
      isUsed: false,
    };
  }

  static async updateCategory(userId: string, categoryId: string, data: {
    name?: string;
    icon?: string;
    color?: string;
    isActive?: boolean;
  }) {
    const client = await getRawPgClient();
    const check = await client.query(
      `SELECT id, name, type, is_system as "isSystem", user_id as "userId", is_active as "isActive"
       FROM categories WHERE id = $1`,
      [categoryId]
    );

    if (check.rows.length === 0) {
      throw new Error('Category not found or access denied.');
    }

    const cat = check.rows[0];

    if (cat.isSystem) {
      throw new Error('System categories cannot be modified.');
    }

    if (cat.userId !== userId) {
      throw new Error('Category not found or access denied.');
    }

    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name !== undefined) {
      const trimmedName = data.name.trim();
      if (!trimmedName) {
        throw new Error('Category name cannot be empty.');
      }
      const dup = await client.query(
        `SELECT id FROM categories
         WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))
           AND type = $2
           AND is_active = TRUE
           AND (user_id = $3 OR is_system = TRUE)
           AND id != $4`,
        [trimmedName, cat.type, userId, categoryId]
      );
      if (dup.rows.length > 0) {
        throw new Error('A category with this name already exists.');
      }
      updates.push(`name = $${idx++}`);
      values.push(trimmedName);
    }

    if (data.icon !== undefined) {
      updates.push(`icon = $${idx++}`);
      values.push(data.icon ? data.icon.trim() : 'Tag');
    }

    if (data.color !== undefined) {
      updates.push(`color = $${idx++}`);
      values.push(data.color ? data.color.trim() : '#6366F1');
    }

    if (data.isActive !== undefined) {
      updates.push(`is_active = $${idx++}`);
      values.push(data.isActive);
    }

    if (updates.length === 0) {
      const res = await client.query(
        `SELECT c.id, c.user_id as "userId", c.name, c.type, c.icon, c.color,
                c.is_system as "isSystem", c.is_active as "isActive",
                c.created_at as "createdAt", c.updated_at as "updatedAt",
                (EXISTS(SELECT 1 FROM transactions t WHERE t.category_id = c.id AND t.user_id = $2)) as "isUsed"
         FROM categories c WHERE c.id = $1 AND c.user_id = $2`,
        [categoryId, userId]
      );
      return res.rows[0];
    }

    updates.push(`updated_at = NOW()`);
    values.push(categoryId);
    values.push(userId);

    const sql = `UPDATE categories SET ${updates.join(', ')} WHERE id = $${idx++} AND user_id = $${idx}
                 RETURNING id, user_id as "userId", name, type, icon, color,
                           is_system as "isSystem", is_active as "isActive",
                           created_at as "createdAt", updated_at as "updatedAt"`;
    const result = await client.query(sql, values);
    return {
      ...result.rows[0],
      isUsed: (await client.query(
        `SELECT EXISTS(SELECT 1 FROM transactions WHERE category_id = $1 AND user_id = $2) as "isUsed"`,
        [categoryId, userId]
      )).rows[0]?.isUsed,
    };
  }

  static async reactivateCategory(userId: string, categoryId: string) {
    const client = await getRawPgClient();

    const check = await client.query(
      `SELECT id, name, type, is_system as "isSystem", user_id as "userId", is_active as "isActive"
       FROM categories WHERE id = $1`,
      [categoryId]
    );

    if (check.rows.length === 0) {
      throw new Error('Category not found or access denied.');
    }

    const cat = check.rows[0];

    if (cat.isSystem) {
      throw new Error('System categories cannot be modified.');
    }

    if (cat.userId !== userId) {
      throw new Error('Category not found or access denied.');
    }

    // Check duplicate among active categories
    const dup = await client.query(
      `SELECT id FROM categories
       WHERE LOWER(TRIM(name)) = LOWER(TRIM($1))
         AND type = $2
         AND is_active = TRUE
         AND (user_id = $3 OR is_system = TRUE)
         AND id != $4`,
      [cat.name, cat.type, userId, categoryId]
    );

    if (dup.rows.length > 0) {
      throw new Error('An active category with this name already exists.');
    }

    const result = await client.query(
      `UPDATE categories
       SET is_active = TRUE, updated_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id, user_id as "userId", name, type, icon, color,
                 is_system as "isSystem", is_active as "isActive",
                 created_at as "createdAt", updated_at as "updatedAt"`,
      [categoryId, userId]
    );

    return {
      success: true,
      data: result.rows[0],
      message: 'Category reactivated successfully.',
    };
  }

  static async deleteCategory(userId: string, categoryId: string) {
    const client = await getRawPgClient();

    const check = await client.query(
      `SELECT id, name, type, is_system as "isSystem", is_active as "isActive", user_id as "userId"
       FROM categories WHERE id = $1`,
      [categoryId]
    );

    if (check.rows.length === 0) {
      throw new Error('Category not found or access denied.');
    }

    const cat = check.rows[0];

    // System categories must NEVER be deleted or archived
    if (cat.isSystem) {
      throw new Error('System categories cannot be deleted or archived.');
    }

    // User isolation check
    if (cat.userId !== userId) {
      throw new Error('Category not found or access denied.');
    }

    // Check if category is used by existing transactions
    const usageCheck = await client.query(
      `SELECT COUNT(*)::int as count FROM transactions WHERE category_id = $1 AND user_id = $2`,
      [categoryId, userId]
    );
    const count = usageCheck.rows[0]?.count || 0;

    if (count > 0) {
      // Used by transactions -> Archive only to preserve history
      await client.query(
        `UPDATE categories SET is_active = FALSE, updated_at = NOW() WHERE id = $1 AND user_id = $2`,
        [categoryId, userId]
      );
      return {
        success: true,
        action: 'ARCHIVED',
        message: 'Category is in use and has been archived to preserve transaction history.',
      };
    } else {
      // Never referenced by any transaction -> Permanent delete allowed
      await client.query(
        `DELETE FROM categories WHERE id = $1 AND user_id = $2`,
        [categoryId, userId]
      );
      return {
        success: true,
        action: 'DELETED',
        message: 'Category deleted successfully.',
      };
    }
  }
}

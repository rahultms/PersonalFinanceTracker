import { getRawPgClient } from '../db/index.ts';
import {
  hashPassword,
  verifyPassword,
  verifyDummyPassword,
  generateToken,
} from '../utils/auth.ts';

export class AuthService {
  static async register(data: {
    name: string;
    email: string;
    password: string;
    currency?: string;
    timezone?: string;
  }) {
    const client = await getRawPgClient();
    const normalizedEmail = data.email.toLowerCase().trim();

    // Check if user already exists
    const existing = await client.query(`SELECT id FROM users WHERE email = $1`, [normalizedEmail]);
    if (existing.rows.length > 0) {
      throw new Error('An account with this email address already exists.');
    }

    const passwordHash = await hashPassword(data.password);
    const result = await client.query(
      `INSERT INTO users (name, email, password_hash, currency, timezone, token_version)
       VALUES ($1, $2, $3, $4, $5, 1)
       RETURNING id, name, email, currency, timezone, token_version, created_at, updated_at`,
      [
        data.name.trim(),
        normalizedEmail,
        passwordHash,
        data.currency || 'INR',
        data.timezone || 'Asia/Kolkata',
      ]
    );

    const { token_version, ...user } = result.rows[0];
    const token = generateToken({
      userId: user.id,
      email: user.email,
      tokenVersion: Number(token_version ?? 1),
    });

    return { user, token };
  }

  static async login(data: { email: string; password: string }) {
    const client = await getRawPgClient();
    const normalizedEmail = data.email.toLowerCase().trim();

    const result = await client.query(
      `SELECT id, name, email, password_hash, currency, timezone,
              COALESCE(token_version, 1) as token_version,
              created_at, updated_at
       FROM users
       WHERE email = $1`,
      [normalizedEmail]
    );

    if (result.rows.length === 0) {
      // Equalize timing to reduce email enumeration via response latency
      await verifyDummyPassword(data.password);
      throw new Error('Invalid email or password.');
    }

    const userRecord = result.rows[0];
    const isMatch = await verifyPassword(data.password, userRecord.password_hash);
    if (!isMatch) {
      throw new Error('Invalid email or password.');
    }

    const tokenVersion = Number(userRecord.token_version ?? 1);
    const token = generateToken({
      userId: userRecord.id,
      email: userRecord.email,
      tokenVersion,
    });

    const { password_hash, token_version, ...user } = userRecord;
    return { user, token };
  }

  static async revokeToken(userId: string, jti: string, exp?: number): Promise<void> {
    if (!jti || !jti.trim()) {
      throw new Error('Cannot revoke session token without a valid token identifier.');
    }
    const client = await getRawPgClient();
    const expiresAt = exp ? new Date(exp * 1000) : new Date(Date.now() + 24 * 60 * 60 * 1000);

    await client.query(
      `INSERT INTO revoked_tokens (jti, user_id, expires_at)
       VALUES ($1, $2, $3)
       ON CONFLICT (jti) DO NOTHING`,
      [jti.trim(), userId, expiresAt.toISOString()]
    );

    // Opportunistic cleanup of expired revocation entries
    await client.query(`DELETE FROM revoked_tokens WHERE expires_at <= NOW()`).catch(() => {});
  }

  static async revokeAllSessions(userId: string): Promise<number> {
    const client = await getRawPgClient();
    const result = await client.query(
      `UPDATE users
       SET token_version = COALESCE(token_version, 1) + 1, updated_at = NOW()
       WHERE id = $1
       RETURNING token_version`,
      [userId]
    );
    if (result.rows.length === 0) {
      throw new Error('User not found.');
    }
    return Number(result.rows[0].token_version);
  }

  static async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ): Promise<{ token: string }> {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, email, password_hash FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    if (res.rows.length === 0) {
      throw new Error('User not found.');
    }

    const record = res.rows[0];
    const validCurrent = await verifyPassword(currentPassword, record.password_hash);
    if (!validCurrent) {
      throw new Error('Current password is incorrect.');
    }

    const nextHash = await hashPassword(newPassword);
    const updated = await client.query(
      `UPDATE users
       SET password_hash = $1,
           token_version = COALESCE(token_version, 1) + 1,
           updated_at = NOW()
       WHERE id = $2
       RETURNING token_version`,
      [nextHash, userId]
    );

    const newVersion = Number(updated.rows[0].token_version);
    const token = generateToken({
      userId: record.id,
      email: record.email,
      tokenVersion: newVersion,
    });

    return { token };
  }

  static async getProfile(userId: string) {
    const client = await getRawPgClient();
    const result = await client.query(
      `SELECT id, name, email, currency, timezone, created_at, updated_at
       FROM users WHERE id = $1`,
      [userId]
    );

    if (result.rows.length === 0) {
      throw new Error('User not found.');
    }

    return result.rows[0];
  }

  static async updateProfile(
    userId: string,
    data: { name?: string; currency?: string; timezone?: string }
  ) {
    const client = await getRawPgClient();
    const updates: string[] = [];
    const values: any[] = [];
    let idx = 1;

    if (data.name) {
      updates.push(`name = $${idx++}`);
      values.push(data.name.trim());
    }
    if (data.currency) {
      updates.push(`currency = $${idx++}`);
      values.push(data.currency.trim());
    }
    if (data.timezone) {
      updates.push(`timezone = $${idx++}`);
      values.push(data.timezone.trim());
    }

    if (updates.length === 0) {
      return this.getProfile(userId);
    }

    updates.push(`updated_at = NOW()`);
    values.push(userId);

    const sql = `UPDATE users SET ${updates.join(', ')} WHERE id = $${idx}
                 RETURNING id, name, email, currency, timezone, created_at, updated_at`;
    const result = await client.query(sql, values);
    return result.rows[0];
  }
}

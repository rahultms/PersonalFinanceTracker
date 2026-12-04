import { executeTransaction } from '../db/index.ts';
import { env } from '../config/env.ts';
import {
  generateSecureOtp,
  generateOpaqueToken,
  hashSecretCode,
  constantTimeEqualHex,
  hashPassword,
} from '../utils/auth.ts';

export interface OtpDeliveryResult {
  delivered: boolean;
  provider: string;
  error?: string;
}

export interface OtpDeliveryProvider {
  isConfigured(): boolean;
  sendPasswordResetOtp(params: {
    email: string;
    otp: string;
    expiresInMinutes: number;
  }): Promise<OtpDeliveryResult>;
}

/**
 * Safe default delivery provider when no real SMTP/email or SMS integration is configured.
 * Never logs or exposes OTP values and explicitly reports that external delivery is not configured.
 */
const unconfiguredOtpDeliveryProvider: OtpDeliveryProvider = {
  isConfigured: () => false,
  async sendPasswordResetOtp(): Promise<OtpDeliveryResult> {
    return {
      delivered: false,
      provider: 'none',
      error: 'No email or SMS delivery provider is configured.',
    };
  },
};

let activeDeliveryProvider: OtpDeliveryProvider = unconfiguredOtpDeliveryProvider;

export function setOtpDeliveryProvider(provider: OtpDeliveryProvider): void {
  activeDeliveryProvider = provider;
}

export function resetOtpDeliveryProvider(): void {
  activeDeliveryProvider = unconfiguredOtpDeliveryProvider;
}

export class OtpSecurityError extends Error {
  statusCode: number;
  retryAfterSeconds?: number;

  constructor(message: string, statusCode: number = 400, retryAfterSeconds?: number) {
    super(message);
    this.name = 'OtpSecurityError';
    this.statusCode = statusCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class PasswordResetService {
  /**
   * Generates a single-use, hashed, time-limited OTP for password reset.
   * - Enforces resend cooldown to prevent spam/abuse
   * - Invalidates any previously active OTPs for the user
   * - Prevents account enumeration by returning an identical generic message for unknown emails
   * - Never returns or logs raw OTP values
   */
  static async requestPasswordResetOtp(
    email: string,
    options?: {
      expiryMinutes?: number;
      maxAttempts?: number;
      resendCooldownSeconds?: number;
      now?: Date;
    }
  ): Promise<{
    message: string;
    expiresInMinutes: number;
    resendCooldownSeconds: number;
    deliveryConfigured: boolean;
    deliverySucceeded: boolean;
  }> {
    const normalizedEmail = email.toLowerCase().trim();
    const expiryMinutes = options?.expiryMinutes ?? env.otpExpiryMinutes;
    const maxAttempts = options?.maxAttempts ?? env.otpMaxAttempts;
    const cooldownSeconds = options?.resendCooldownSeconds ?? env.otpResendCooldownSeconds;
    const now = options?.now ?? new Date();
    const nowIso = now.toISOString();
    const cutoffIso = new Date(now.getTime() - cooldownSeconds * 1000).toISOString();
    const deliveryConfigured = activeDeliveryProvider.isConfigured();

    type RequestOutcome =
      | { ok: false; retryAfter: number }
      | { ok: true; userId: string | null; otp: string | null };

    const outcome = await executeTransaction<RequestOutcome>(async (txClient) => {
      // 1. Serialize concurrent requests per normalized email even when no cooldown row exists yet.
      // Transaction-scoped advisory lock is automatically released on COMMIT or ROLLBACK.
      await txClient.query(
        `SELECT pg_advisory_xact_lock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint)`,
        [`password-reset-cooldown:${normalizedEmail}`]
      );

      // 2. Honor any pre-existing OTP record created prior to password_reset_cooldowns table
      const existingCooldownRes = await txClient.query(
        `SELECT last_requested_at
         FROM password_reset_cooldowns
         WHERE email = $1`,
        [normalizedEmail]
      );

      if (existingCooldownRes.rows.length === 0) {
        const legacyRes = await txClient.query(
          `SELECT created_at
           FROM password_reset_otps
           WHERE email = $1
           ORDER BY created_at DESC
           LIMIT 1`,
          [normalizedEmail]
        );
        if (legacyRes.rows.length > 0) {
          const legacyCreatedMs = new Date(legacyRes.rows[0].created_at).getTime();
          const elapsedSeconds = (now.getTime() - legacyCreatedMs) / 1000;
          if (elapsedSeconds < cooldownSeconds) {
            const retryAfter = Math.max(1, Math.ceil(cooldownSeconds - elapsedSeconds));
            return { ok: false, retryAfter };
          }
        }
      }

      // 3. Atomically claim the cooldown window for this normalized email (existing or nonexistent).
      // Inserts on first request or updates only if the previous cooldown window has elapsed.
      const claimRes = await txClient.query(
        `INSERT INTO password_reset_cooldowns (email, last_requested_at, updated_at)
         VALUES ($1, $2::timestamptz, $2::timestamptz)
         ON CONFLICT (email)
         DO UPDATE SET last_requested_at = EXCLUDED.last_requested_at,
                       updated_at = EXCLUDED.updated_at
           WHERE password_reset_cooldowns.last_requested_at <= $3::timestamptz
         RETURNING last_requested_at`,
        [normalizedEmail, nowIso, cutoffIso]
      );

      if (claimRes.rows.length === 0) {
        const currentCooldownRes = await txClient.query(
          `SELECT last_requested_at
           FROM password_reset_cooldowns
           WHERE email = $1`,
          [normalizedEmail]
        );
        const lastRequestedMs =
          currentCooldownRes.rows.length > 0
            ? new Date(currentCooldownRes.rows[0].last_requested_at).getTime()
            : now.getTime();
        const elapsedSeconds = (now.getTime() - lastRequestedMs) / 1000;
        const retryAfter = Math.max(1, Math.ceil(cooldownSeconds - elapsedSeconds));
        return { ok: false, retryAfter };
      }

      // 4. Opportunistically prune stale cooldown records older than 24 hours to bound table growth
      const staleCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
      await txClient
        .query(`DELETE FROM password_reset_cooldowns WHERE last_requested_at < $1`, [
          staleCutoff.toISOString(),
        ])
        .catch(() => {});

      const userRes = await txClient.query(
        `SELECT id, email FROM users WHERE email = $1 LIMIT 1`,
        [normalizedEmail]
      );

      if (userRes.rows.length === 0) {
        // Equalize computation without revealing whether email exists
        hashSecretCode(generateSecureOtp(), `password-reset-otp:nonexistent:${normalizedEmail}`);
        return { ok: true, userId: null, otp: null };
      }

      const user = userRes.rows[0];
      const otp = generateSecureOtp();
      const otpHash = hashSecretCode(otp, `password-reset-otp:${user.id}`);
      const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);

      // Invalidate all previously active OTPs for this user
      await txClient.query(
        `UPDATE password_reset_otps
         SET invalidated_at = $1
         WHERE user_id = $2 AND used_at IS NULL AND invalidated_at IS NULL`,
        [nowIso, user.id]
      );

      await txClient.query(
        `INSERT INTO password_reset_otps
           (user_id, email, otp_hash, attempts, max_attempts, expires_at, created_at)
         VALUES ($1, $2, $3, 0, $4, $5, $6)`,
        [user.id, normalizedEmail, otpHash, maxAttempts, expiresAt.toISOString(), nowIso]
      );

      return { ok: true, userId: user.id, otp };
    });

    if ('retryAfter' in outcome) {
      throw new OtpSecurityError(
        `Please wait ${outcome.retryAfter} seconds before requesting another verification code.`,
        429,
        outcome.retryAfter
      );
    }

    // Message depends strictly on server-level delivery configuration, never on account existence
    const responseMessage = deliveryConfigured
      ? 'If an account exists for this email address, a password reset verification code has been issued.'
      : 'Password reset code delivery is not configured on this server yet. No email or SMS was sent.';

    if (!outcome.userId || !outcome.otp) {
      return {
        message: responseMessage,
        expiresInMinutes: expiryMinutes,
        resendCooldownSeconds: cooldownSeconds,
        deliveryConfigured,
        deliverySucceeded: false,
      };
    }

    // Deliver via configured provider safely (never leak raw OTP on failure or in logs).
    // Note: Cooldown is already committed above, so delivery failures never permit unrestricted OTP generation.
    let deliverySucceeded = false;
    try {
      const delivery = await activeDeliveryProvider.sendPasswordResetOtp({
        email: normalizedEmail,
        otp: outcome.otp,
        expiresInMinutes: expiryMinutes,
      });
      deliverySucceeded = Boolean(delivery?.delivered);
    } catch {
      // Provider failure must not leak OTP or stack traces
      deliverySucceeded = false;
    }

    return {
      message: responseMessage,
      expiresInMinutes: expiryMinutes,
      resendCooldownSeconds: cooldownSeconds,
      deliveryConfigured,
      deliverySucceeded,
    };
  }

  /**
   * Verifies a 6-digit OTP and exchanges it for a single-use password reset token.
   * - Single-use: marks OTP used atomically upon success
   * - Enforces expiry and incorrect attempt limits
   * - Constant-time hash comparison prevents timing side-channels
   */
  static async verifyPasswordResetOtp(
    email: string,
    otp: string,
    options?: { now?: Date }
  ): Promise<{ resetToken: string; expiresAt: string }> {
    const normalizedEmail = email.toLowerCase().trim();
    const cleanOtp = otp.trim();
    const now = options?.now ?? new Date();

    type VerifyOutcome =
      | { ok: true; resetToken: string; expiresAt: string }
      | { ok: false; message: string; statusCode: number };

    const outcome = await executeTransaction<VerifyOutcome>(async (txClient) => {
      await txClient.query(
        `SELECT pg_advisory_xact_lock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint)`,
        [`password-reset-verify:${normalizedEmail}`]
      );

      const res = await txClient.query(
        `SELECT id, user_id, otp_hash, attempts, max_attempts, expires_at, used_at, invalidated_at
         FROM password_reset_otps
         WHERE email = $1
           AND used_at IS NULL
           AND invalidated_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE`,
        [normalizedEmail]
      );

      if (res.rows.length === 0) {
        return { ok: false, message: 'Invalid or expired verification code.', statusCode: 400 };
      }

      const record = res.rows[0];
      const expiresAt = new Date(record.expires_at);

      if (expiresAt.getTime() <= now.getTime()) {
        await txClient.query(
          `UPDATE password_reset_otps SET invalidated_at = $1 WHERE id = $2`,
          [now.toISOString(), record.id]
        );
        return {
          ok: false,
          message: 'Verification code has expired. Please request a new code.',
          statusCode: 400,
        };
      }

      if (Number(record.attempts) >= Number(record.max_attempts)) {
        await txClient.query(
          `UPDATE password_reset_otps SET invalidated_at = $1 WHERE id = $2`,
          [now.toISOString(), record.id]
        );
        return {
          ok: false,
          message: 'Maximum verification attempts exceeded. Please request a new code.',
          statusCode: 429,
        };
      }

      const candidateHash = hashSecretCode(cleanOtp, `password-reset-otp:${record.user_id}`);
      const isValid = constantTimeEqualHex(candidateHash, record.otp_hash);

      if (!isValid) {
        const nextAttempts = Number(record.attempts) + 1;
        const exhausted = nextAttempts >= Number(record.max_attempts);
        await txClient.query(
          `UPDATE password_reset_otps
           SET attempts = $1,
               invalidated_at = CASE WHEN $2 THEN $3::timestamptz ELSE invalidated_at END
           WHERE id = $4`,
          [nextAttempts, exhausted, now.toISOString(), record.id]
        );

        if (exhausted) {
          return {
            ok: false,
            message: 'Maximum verification attempts exceeded. Please request a new code.',
            statusCode: 429,
          };
        }
        return { ok: false, message: 'Invalid or expired verification code.', statusCode: 400 };
      }

      // Single-use OTP consumed -> mint short-lived opaque reset confirmation token (stored hashed)
      const resetToken = generateOpaqueToken();
      const resetTokenHash = hashSecretCode(resetToken, `password-reset-confirm:${record.user_id}`);
      const resetExpiresAt = new Date(now.getTime() + 10 * 60 * 1000);

      await txClient.query(
        `UPDATE password_reset_otps
         SET used_at = $1,
             reset_token_hash = $2,
             expires_at = $3
         WHERE id = $4`,
        [now.toISOString(), resetTokenHash, resetExpiresAt.toISOString(), record.id]
      );

      return {
        ok: true,
        resetToken,
        expiresAt: resetExpiresAt.toISOString(),
      };
    });

    if ('statusCode' in outcome) {
      throw new OtpSecurityError(outcome.message, outcome.statusCode);
    }

    return {
      resetToken: outcome.resetToken,
      expiresAt: outcome.expiresAt,
    };
  }

  /**
   * Completes password reset using the single-use resetToken issued after OTP verification.
   * Updates password hash and increments users.token_version to invalidate all prior JWT sessions.
   */
  static async confirmPasswordReset(
    email: string,
    resetToken: string,
    newPassword: string,
    options?: { now?: Date }
  ): Promise<{ message: string }> {
    const normalizedEmail = email.toLowerCase().trim();
    const cleanToken = resetToken.trim();
    const now = options?.now ?? new Date();

    type ConfirmOutcome =
      | { ok: true; message: string }
      | { ok: false; message: string; statusCode: number };

    const outcome = await executeTransaction<ConfirmOutcome>(async (txClient) => {
      await txClient.query(
        `SELECT pg_advisory_xact_lock(('x' || substr(md5($1), 1, 16))::bit(64)::bigint)`,
        [`password-reset-verify:${normalizedEmail}`]
      );

      const res = await txClient.query(
        `SELECT id, user_id, reset_token_hash, expires_at
         FROM password_reset_otps
         WHERE email = $1
           AND used_at IS NOT NULL
           AND invalidated_at IS NULL
           AND reset_token_hash IS NOT NULL
         ORDER BY used_at DESC
         LIMIT 1
         FOR UPDATE`,
        [normalizedEmail]
      );

      if (res.rows.length === 0) {
        return {
          ok: false,
          message: 'Invalid or expired password reset session.',
          statusCode: 400,
        };
      }

      const record = res.rows[0];
      if (new Date(record.expires_at).getTime() <= now.getTime()) {
        await txClient.query(
          `UPDATE password_reset_otps
           SET invalidated_at = $1, reset_token_hash = NULL
           WHERE id = $2`,
          [now.toISOString(), record.id]
        );
        return {
          ok: false,
          message: 'Password reset session has expired. Please start over.',
          statusCode: 400,
        };
      }

      const candidateHash = hashSecretCode(
        cleanToken,
        `password-reset-confirm:${record.user_id}`
      );
      if (!constantTimeEqualHex(candidateHash, record.reset_token_hash)) {
        return {
          ok: false,
          message: 'Invalid or expired password reset session.',
          statusCode: 400,
        };
      }

      const newPasswordHash = await hashPassword(newPassword);

      // Consume reset token and invalidate all remaining OTP records for this user
      await txClient.query(
        `UPDATE password_reset_otps
         SET invalidated_at = $1, reset_token_hash = NULL
         WHERE user_id = $2 AND invalidated_at IS NULL`,
        [now.toISOString(), record.user_id]
      );

      // Update password and bump token_version to revoke all existing JWT sessions
      await txClient.query(
        `UPDATE users
         SET password_hash = $1,
             token_version = COALESCE(token_version, 1) + 1,
             updated_at = NOW()
         WHERE id = $2`,
        [newPasswordHash, record.user_id]
      );

      return {
        ok: true,
        message: 'Password has been reset successfully. Please log in with your new password.',
      };
    });

    if ('statusCode' in outcome) {
      throw new OtpSecurityError(outcome.message, outcome.statusCode);
    }

    return { message: outcome.message };
  }
}

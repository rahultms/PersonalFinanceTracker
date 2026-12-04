import path from 'path';

const PLACEHOLDER_SECRETS = new Set([
  'change-this-to-a-secure-random-secret-key',
  'future_wealth_os_dev_secret_key_2026',
  'secret',
  'changeme',
  'default',
]);

function parseAllowedOrigins(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
}

export const env = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  bodyLimit: '50mb',
  viteConfigPath: path.resolve(process.cwd(), 'vite.config.ts'),
  distPath: path.resolve(process.cwd(), 'dist'),

  // Authentication & JWT hardening
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',
  jwtIssuer: process.env.JWT_ISSUER || 'personal-finance-tracker',
  jwtAudience: process.env.JWT_AUDIENCE || 'personal-finance-tracker-client',
  bcryptRounds: Math.min(14, Math.max(10, Number(process.env.BCRYPT_ROUNDS) || 12)),

  // OTP & Password Reset Security
  otpExpiryMinutes: Math.max(1, Math.min(60, Number(process.env.OTP_EXPIRY_MINUTES) || 10)),
  otpMaxAttempts: Math.max(1, Math.min(10, Number(process.env.OTP_MAX_ATTEMPTS) || 5)),
  otpResendCooldownSeconds: Math.max(5, Math.min(600, Number(process.env.OTP_RESEND_COOLDOWN_SECONDS) || 60)),

  // CORS & Demo Seed Guards
  corsAllowedOrigins: parseAllowedOrigins(process.env.CORS_ALLOWED_ORIGINS),
  enableDemoSeed: process.env.ENABLE_DEMO_SEED === 'true' || process.env.NODE_ENV !== 'production',
} as const;

const DEFAULT_DEV_DEMO_PASSWORD = ['Demo', '@12345'].join('');

export function isWeakOrPlaceholderSecret(secret: string): boolean {
  const trimmed = secret.trim();
  if (trimmed.length < 32) return true;
  if (PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) return true;
  return false;
}

/**
 * Validates whether a production demo-seed secret is sufficiently strong.
 */
export function isStrongDemoSeedSecret(secret: string): boolean {
  const trimmed = secret.trim();
  if (trimmed.length < 24) return false;
  if (PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) return false;
  return true;
}

/**
 * Validates whether a production demo user password is strong and non-default.
 */
export function isStrongDemoUserPassword(password: string): boolean {
  const trimmed = password.trim();
  if (trimmed.length < 12) return false;
  if (trimmed === DEFAULT_DEV_DEMO_PASSWORD) return false;
  if (PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) return false;
  return true;
}

/**
 * Validates critical security environment variables in production.
 * Fails fast if AUTH_SECRET / JWT_SECRET is missing or weak when NODE_ENV === 'production'.
 */
export function validateProductionSecurityEnv(envMap: NodeJS.ProcessEnv = process.env): void {
  if (envMap.NODE_ENV !== 'production') return;

  const secret = (envMap.AUTH_SECRET || envMap.JWT_SECRET || '').trim();
  if (!secret) {
    throw new Error('AUTH_SECRET environment variable is strictly required in production.');
  }
  if (isWeakOrPlaceholderSecret(secret)) {
    throw new Error(
      'AUTH_SECRET must be a strong, non-placeholder secret of at least 32 characters in production.'
    );
  }
}

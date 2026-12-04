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

const SAFE_PROXY_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);
const IP_OR_CIDR_REGEX =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?|[0-9a-fA-F:]+(?:\/\d{1,3})?)$/;

export type TrustProxyConfig = false | number | string | string[];

const BODY_LIMIT_REGEX = /^\d+(?:\.\d+)?(?:b|kb|mb|gb)?$/i;

function isUnsetEnvPlaceholder(raw: string | undefined, varName: string): boolean {
  if (raw === undefined || raw === null) return true;
  const trimmed = String(raw).trim();
  return (
    trimmed === '' ||
    trimmed === varName ||
    trimmed === 'undefined' ||
    trimmed === 'null'
  );
}

export function parseBodyLimit(
  raw: string | undefined,
  fallback: string,
  varName: string
): string {
  if (isUnsetEnvPlaceholder(raw, varName)) {
    return fallback;
  }
  const trimmed = String(raw).trim();
  return BODY_LIMIT_REGEX.test(trimmed) ? trimmed : fallback;
}

/**
 * Parses Express `trust proxy` configuration explicitly and safely.
 *
 * Allowed values:
 * - Unset / empty / placeholder / 'false' / '0' -> `false` (direct connections; ignore X-Forwarded-For)
 * - Positive integer hop count '1'..'10' -> number (e.g. `1` behind a single reverse proxy)
 * - Comma-separated trusted proxy keywords ('loopback', 'linklocal', 'uniquelocal') or IP/CIDR entries
 *
 * Explicitly REJECTS blindly trusting all proxies ('true', '*', 'all') so clients cannot
 * spoof X-Forwarded-For to bypass IP-based authentication rate limiting.
 */
export function parseTrustProxyConfig(raw?: string): TrustProxyConfig {
  if (isUnsetEnvPlaceholder(raw, 'TRUST_PROXY')) {
    return false;
  }

  const trimmed = String(raw).trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }

  if (lower === 'true' || lower === '*' || lower === 'all' || lower === 'yes') {
    throw new Error(
      `Unsafe TRUST_PROXY value "${trimmed}". Blindly trusting all forwarded IP headers is disabled. ` +
        `Configure an explicit hop count (e.g. "1"), "false", or explicit trusted subnets/IPs (e.g. "loopback").`
    );
  }

  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (!Number.isInteger(hops) || hops < 1 || hops > 10) {
      throw new Error(
        `Invalid TRUST_PROXY hop count "${trimmed}". Expected an integer between 1 and 10, or "false".`
      );
    }
    return hops;
  }

  const entries = trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (entries.length === 0) {
    return false;
  }

  for (const entry of entries) {
    const entryLower = entry.toLowerCase();
    if (entryLower === 'true' || entryLower === '*' || entryLower === 'all') {
      throw new Error(
        `Unsafe TRUST_PROXY entry "${entry}". Blindly trusting all proxies is not permitted.`
      );
    }
    if (!SAFE_PROXY_KEYWORDS.has(entryLower) && !IP_OR_CIDR_REGEX.test(entry)) {
      throw new Error(
        `Invalid TRUST_PROXY entry "${entry}". Expected "false", an integer hop count (1-10), ` +
          `"loopback", "linklocal", "uniquelocal", or valid IP/CIDR addresses.`
      );
    }
  }

  return entries.length === 1 ? entries[0] : entries;
}

const resolvedDefaultBodyLimit = parseBodyLimit(process.env.API_BODY_LIMIT, '1mb', 'API_BODY_LIMIT');
const resolvedImportBodyLimit = parseBodyLimit(process.env.IMPORT_BODY_LIMIT, '50mb', 'IMPORT_BODY_LIMIT');

export const env = {
  port: Number(process.env.PORT) || 3000,
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',

  // Conservative default body limit for standard API requests;
  // larger limit is applied ONLY to documented import/backup preview routes.
  defaultBodyLimit: resolvedDefaultBodyLimit,
  importBodyLimit: resolvedImportBodyLimit,
  bodyLimit: resolvedDefaultBodyLimit,

  // Explicit trusted reverse-proxy policy (default false for safe local/direct usage)
  trustProxy: parseTrustProxyConfig(process.env.TRUST_PROXY),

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

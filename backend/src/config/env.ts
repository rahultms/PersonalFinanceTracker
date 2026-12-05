import path from 'path';

const PLACEHOLDER_SECRETS = new Set([
  'change-this-to-a-secure-random-secret-key',
  'future_wealth_os_dev_secret_key_2026',
  'secret',
  'changeme',
  'default',
]);

export interface ParsedOrigin {
  /** Canonical serialized origin (e.g. "https://app.example.com" or "http://localhost:3000") */
  origin: string;
  protocol: 'http:' | 'https:';
  hostname: string;
  /** Effective normalized port ("80", "443", or explicit non-default port) */
  port: string;
}

const BODY_LIMIT_REGEX = /^\d+(?:\.\d+)?(?:b|kb|mb|gb)?$/i;
const JWT_TIMESPAN_REGEX =
  /^\d+(?:\.\d+)?\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|y|yrs?|years?)$/i;

export function isUnsetEnvPlaceholder(raw: string | undefined, varName: string): boolean {
  if (raw === undefined || raw === null) return true;
  const trimmed = String(raw).trim();
  return (
    trimmed === '' ||
    trimmed === varName ||
    trimmed === 'undefined' ||
    trimmed === 'null'
  );
}

/**
 * Safely parses JWT_EXPIRES_IN so container placeholder strings (e.g. "JWT_EXPIRES_IN")
 * or invalid timespans never crash jsonwebtoken.sign at runtime.
 */
export function parseJwtExpiresIn(raw: string | undefined, fallback = '24h'): string | number {
  if (isUnsetEnvPlaceholder(raw, 'JWT_EXPIRES_IN')) {
    return fallback;
  }
  const trimmed = String(raw).trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : fallback;
  }
  return JWT_TIMESPAN_REGEX.test(trimmed) ? trimmed : fallback;
}

/**
 * Strictly parses an HTTP(S) origin using the URL API.
 * Validates protocol (`http:` or `https:`), hostname, and effective port together.
 * Rejects malformed strings, `null`, wildcards (`*`), userinfo (`user:pass@`),
 * paths, query strings, and hash fragments.
 */
export function parseStrictOrigin(
  rawOrigin: string,
  options?: { allowTrailingSlash?: boolean }
): ParsedOrigin | null {
  if (typeof rawOrigin !== 'string') return null;

  // Reject leading/trailing whitespace or embedded whitespace in raw origin strings
  if (rawOrigin.length === 0 || rawOrigin !== rawOrigin.trim() || /\s/.test(rawOrigin)) {
    return null;
  }

  const lower = rawOrigin.toLowerCase();
  if (lower === 'null' || rawOrigin.includes('*') || rawOrigin.includes('?') || rawOrigin.includes('#')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (!parsed.hostname || parsed.origin === 'null') {
    return null;
  }

  // Reject userinfo (username/password), query params, hash fragments, or non-root paths
  if (parsed.username !== '' || parsed.password !== '') {
    return null;
  }
  if (parsed.search !== '' || parsed.hash !== '' || parsed.pathname !== '/') {
    return null;
  }

  // Reject any path/slash after `scheme://authority` (optionally allow a single trailing slash for config normalization)
  const schemePrefix = `${parsed.protocol}//`;
  if (!lower.startsWith(schemePrefix)) {
    return null;
  }
  const authorityPart = rawOrigin.slice(schemePrefix.length);
  if (options?.allowTrailingSlash) {
    const withoutTrailingSlash = authorityPart.endsWith('/')
      ? authorityPart.slice(0, -1)
      : authorityPart;
    if (!withoutTrailingSlash || withoutTrailingSlash.includes('/')) {
      return null;
    }
  } else if (!authorityPart || authorityPart.includes('/')) {
    return null;
  }

  const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');

  return {
    origin: parsed.origin,
    protocol: parsed.protocol,
    hostname: parsed.hostname.toLowerCase(),
    port: effectivePort,
  };
}

/**
 * Exact origin comparison checking protocol, hostname, effective port, and canonical origin.
 */
export function originsMatchStrictly(a: ParsedOrigin, b: ParsedOrigin): boolean {
  return (
    a.protocol === b.protocol &&
    a.hostname === b.hostname &&
    a.port === b.port &&
    a.origin === b.origin
  );
}

/**
 * Parses, normalizes, and strictly validates comma-separated CORS_ALLOWED_ORIGINS.
 * Throws on any malformed entry (wildcards, `null`, missing scheme, paths, non-http(s) schemes, etc.).
 */
export function parseAllowedOrigins(raw?: string | string[]): string[] {
  if (Array.isArray(raw)) {
    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      const trimmed = String(item ?? '').trim();
      if (!trimmed) continue;
      const parsed = parseStrictOrigin(trimmed, { allowTrailingSlash: true });
      if (!parsed) {
        throw new Error(
          `Invalid CORS_ALLOWED_ORIGINS entry "${trimmed}". Expected exact http(s) origins ` +
            `(e.g. "https://app.example.com" or "https://app.example.com:8443") without wildcards, paths, query strings, or credentials.`
        );
      }
      if (!seen.has(parsed.origin)) {
        seen.add(parsed.origin);
        normalized.push(parsed.origin);
      }
    }
    return normalized;
  }

  if (raw === undefined || raw === null) {
    return [];
  }

  const trimmedRaw = String(raw).trim();
  if (
    trimmedRaw === '' ||
    trimmedRaw === 'CORS_ALLOWED_ORIGINS' ||
    trimmedRaw === 'undefined'
  ) {
    return [];
  }

  const entries = trimmedRaw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  return parseAllowedOrigins(entries);
}

/**
 * Parses optional platform-supplied APP_URL into a strict canonical origin, or null if unset.
 */
export function parseOptionalAppOrigin(raw?: string): ParsedOrigin | null {
  if (isUnsetEnvPlaceholder(raw, 'APP_URL')) {
    return null;
  }
  return parseStrictOrigin(String(raw).trim(), { allowTrailingSlash: true });
}

const SAFE_PROXY_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);
const IP_OR_CIDR_REGEX =
  /^(?:(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?|[0-9a-fA-F:]+(?:\/\d{1,3})?)$/;

export type TrustProxyConfig = false | number | string | string[];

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
  jwtExpiresIn: parseJwtExpiresIn(process.env.JWT_EXPIRES_IN, '24h'),
  jwtIssuer: isUnsetEnvPlaceholder(process.env.JWT_ISSUER, 'JWT_ISSUER')
    ? 'personal-finance-tracker'
    : String(process.env.JWT_ISSUER).trim(),
  jwtAudience: isUnsetEnvPlaceholder(process.env.JWT_AUDIENCE, 'JWT_AUDIENCE')
    ? 'personal-finance-tracker-client'
    : String(process.env.JWT_AUDIENCE).trim(),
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
  if (isUnsetEnvPlaceholder(secret, 'DEMO_SEED_SECRET')) return false;
  const trimmed = secret.trim();
  if (trimmed.length < 24) return false;
  if (PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) return false;
  return true;
}

/**
 * Validates whether a production demo user password is strong and non-default.
 */
export function isStrongDemoUserPassword(password: string): boolean {
  if (isUnsetEnvPlaceholder(password, 'DEMO_USER_PASSWORD')) return false;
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
  // Always reject malformed CORS_ALLOWED_ORIGINS configuration at startup
  parseAllowedOrigins(envMap.CORS_ALLOWED_ORIGINS);

  if (envMap.NODE_ENV !== 'production') return;

  const authSecret = isUnsetEnvPlaceholder(envMap.AUTH_SECRET, 'AUTH_SECRET')
    ? ''
    : String(envMap.AUTH_SECRET).trim();
  const jwtSecret = isUnsetEnvPlaceholder(envMap.JWT_SECRET, 'JWT_SECRET')
    ? ''
    : String(envMap.JWT_SECRET).trim();
  const secret = authSecret || jwtSecret;
  if (!secret) {
    throw new Error('AUTH_SECRET environment variable is strictly required in production.');
  }
  if (isWeakOrPlaceholderSecret(secret)) {
    throw new Error(
      'AUTH_SECRET must be a strong, non-placeholder secret of at least 32 characters in production.'
    );
  }
}

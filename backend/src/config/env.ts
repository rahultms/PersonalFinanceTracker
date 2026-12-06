import fs from 'fs';
import path from 'path';

const PLACEHOLDER_SECRETS = new Set([
  'change-this-to-a-secure-random-secret-key',
  'future_wealth_os_dev_secret_key_2026',
  'secret',
  'changeme',
  'default',
]);

export type AuthCookieSameSite = 'strict' | 'lax' | 'none';

export interface CookieSecurityConfig {
  secure: boolean;
  sameSite: AuthCookieSameSite;
  corsAllowCredentials: boolean;
  allowBearerAuthFallback: boolean;
  hasExplicitCsrfSecret: boolean;
}

export const DB_POOL_DEFAULTS = {
  max: 10,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  statementTimeoutMillis: 30_000,
} as const;

export const DB_POOL_LIMITS = {
  max: { min: 1, max: 100 },
  connectionTimeoutMillis: { min: 500, max: 120_000 },
  idleTimeoutMillis: { min: 1_000, max: 600_000 },
  statementTimeoutMillis: { min: 1_000, max: 300_000 },
} as const;

export interface DatabasePoolConfig {
  max: number;
  connectionTimeoutMillis: number;
  idleTimeoutMillis: number;
  statementTimeoutMillis: number;
}

export const DB_OPERATIONAL_DEFAULTS = {
  healthCheckTimeoutMillis: 2_000,
  migrationLockTimeoutMillis: 30_000,
} as const;

export const DB_OPERATIONAL_LIMITS = {
  healthCheckTimeoutMillis: { min: 250, max: 30_000 },
  migrationLockTimeoutMillis: { min: 1_000, max: 300_000 },
} as const;

export interface DatabaseOperationalConfig {
  healthCheckTimeoutMillis: number;
  migrationLockTimeoutMillis: number;
}

export const PROCESS_SHUTDOWN_DEFAULTS = {
  timeoutMillis: 15_000,
} as const;

export const PROCESS_SHUTDOWN_LIMITS = {
  timeoutMillis: { min: 1_000, max: 120_000 },
} as const;

export interface ProcessShutdownConfig {
  timeoutMillis: number;
}

export type DatabaseSslMode = 'disable' | 'verify-full';

export interface DatabaseSslConfig {
  enabled: boolean;
  mode: DatabaseSslMode;
  rejectUnauthorized: boolean;
  ca?: string;
  caSource?: 'inline' | 'file';
  sslnegotiation?: 'postgres' | 'direct';
}

export interface ParsedOrigin {
  /** Canonical serialized origin (e.g. "https://app.example.com" or "http://localhost:3000") */
  origin: string;
  protocol: 'http:' | 'https:';
  hostname: string;
  /** Effective normalized port ("80", "443", or explicit non-default port) */
  port: string;
}

const BODY_LIMIT_REGEX = /^\d+(?:\.\d+)?(?:b|kb|mb|gb)?$/i;

/**
 * Default JWT access-token lifetime used when JWT_EXPIRES_IN is unset or a container placeholder.
 */
export const DEFAULT_JWT_EXPIRES_IN = '24h';

/**
 * Minimum allowed JWT access-token lifetime (1 second) so sub-second durations
 * cannot silently produce immediately-expired tokens (delta = 0 in jsonwebtoken).
 */
export const MIN_JWT_EXPIRY_SECONDS = 1;

/**
 * Documented maximum approved JWT access-token lifetime in production: 7 days (604,800 seconds).
 * Limits the exposure window of stateless bearer tokens in production deployments;
 * any explicitly configured production JWT_EXPIRES_IN exceeding this cap fails fast at startup.
 */
export const MAX_PRODUCTION_JWT_EXPIRY_SECONDS = 7 * 24 * 60 * 60; // 604800 seconds (7d)

const JWT_UNIT_SECONDS: Record<string, number> = {
  ms: 0.001,
  msec: 0.001,
  msecs: 0.001,
  millisecond: 0.001,
  milliseconds: 0.001,
  s: 1,
  sec: 1,
  secs: 1,
  second: 1,
  seconds: 1,
  m: 60,
  min: 60,
  mins: 60,
  minute: 60,
  minutes: 60,
  h: 3600,
  hr: 3600,
  hrs: 3600,
  hour: 3600,
  hours: 3600,
  d: 86400,
  day: 86400,
  days: 86400,
  w: 604800,
  week: 604800,
  weeks: 604800,
  y: 31557600,
  yr: 31557600,
  yrs: 31557600,
  year: 31557600,
  years: 31557600,
};

// Matches positive integer/decimal magnitude + ASCII space(s) + valid ms/jsonwebtoken time unit.
const JWT_TIMESPAN_WITH_UNIT_REGEX =
  /^(\d+(?:\.\d+)?) *(ms|msecs?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|y|yrs?|years?)$/i;

export interface ParseJwtExpiresInOptions {
  /** Fallback value used when unset/placeholder (or invalid in non-production). Defaults to '24h'. */
  fallback?: string;
  /** When true, invalid values and values exceeding maxProductionSeconds throw instead of falling back. */
  isProduction?: boolean;
  /** Maximum approved duration in seconds when isProduction is true. Defaults to MAX_PRODUCTION_JWT_EXPIRY_SECONDS (7d). */
  maxProductionSeconds?: number;
}

export function isUnsetEnvPlaceholder(raw: string | undefined, varName: string): boolean {
  if (raw === undefined || raw === null) return true;
  const trimmed = String(raw).trim();
  return (
    trimmed === '' ||
    trimmed === varName ||
    trimmed === `MY_${varName}` ||
    trimmed === 'undefined' ||
    trimmed === 'null'
  );
}

function isContainerPlaceholderLiteral(trimmed: string, varName: string): boolean {
  return (
    trimmed === varName ||
    trimmed === `MY_${varName}` ||
    trimmed === 'undefined' ||
    trimmed === 'null'
  );
}

/**
 * Parses and validates JWT_EXPIRES_IN while preserving exact `jsonwebtoken` semantics:
 * - Numeric inputs and positive integer strings (e.g. `3600` or `"3600"`) are returned as
 *   a `number` representing **seconds** (not milliseconds).
 * - String inputs with explicit time units (e.g. `"15m"`, `"24h"`, `"7d"`, `"1.5h"`) are
 *   validated against supported `ms` units and must resolve to at least 1 second.
 * - Unset, empty, or container placeholder values (`"JWT_EXPIRES_IN"`, `"undefined"`, `"null"`)
 *   safely fall back to `DEFAULT_JWT_EXPIRES_IN` (`'24h'`).
 * - In production (`isProduction: true`), any explicitly configured invalid format, zero/negative/
 *   decimal numeric string without units, sub-second duration, unsafe integer, or duration exceeding
 *   `MAX_PRODUCTION_JWT_EXPIRY_SECONDS` (7 days / 604800s) throws an Error (fail-fast).
 */
export function parseJwtExpiresIn(
  raw: string | number | undefined,
  optionsOrFallback?: ParseJwtExpiresInOptions | string
): string | number {
  const opts: ParseJwtExpiresInOptions =
    typeof optionsOrFallback === 'string'
      ? { fallback: optionsOrFallback }
      : optionsOrFallback ?? {};
  const fallback = opts.fallback ?? DEFAULT_JWT_EXPIRES_IN;
  const isProduction = opts.isProduction ?? false;
  const maxProductionSeconds = opts.maxProductionSeconds ?? MAX_PRODUCTION_JWT_EXPIRY_SECONDS;

  const failOrFallback = (reason: string): string => {
    if (isProduction) {
      throw new Error(`Invalid production JWT_EXPIRES_IN configuration: ${reason}`);
    }
    return fallback;
  };

  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < MIN_JWT_EXPIRY_SECONDS) {
      return failOrFallback(
        `expected a positive safe integer number of seconds, received "${String(raw)}".`
      );
    }
    if (isProduction && raw > maxProductionSeconds) {
      throw new Error(
        `Invalid production JWT_EXPIRES_IN configuration: ${raw}s exceeds the maximum allowed ` +
          `production expiry of ${maxProductionSeconds}s (7d).`
      );
    }
    return raw;
  }

  if (isUnsetEnvPlaceholder(raw, 'JWT_EXPIRES_IN')) {
    return fallback;
  }

  const trimmed = String(raw).trim();

  // Pure unsigned integer string -> interpret strictly as numeric seconds (never milliseconds)
  if (/^\d+$/.test(trimmed)) {
    let asBigInt: bigint;
    try {
      asBigInt = BigInt(trimmed);
    } catch {
      return failOrFallback(`unable to parse numeric duration "${trimmed}".`);
    }
    if (
      asBigInt < BigInt(MIN_JWT_EXPIRY_SECONDS) ||
      asBigInt > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return failOrFallback(
        `numeric seconds value "${trimmed}" must be a positive safe integer (>= ${MIN_JWT_EXPIRY_SECONDS}).`
      );
    }
    const seconds = Number(asBigInt);
    if (!Number.isSafeInteger(seconds) || seconds < MIN_JWT_EXPIRY_SECONDS) {
      return failOrFallback(`numeric seconds value "${trimmed}" is not a safe positive integer.`);
    }
    if (isProduction && seconds > maxProductionSeconds) {
      throw new Error(
        `Invalid production JWT_EXPIRES_IN configuration: "${trimmed}" (${seconds}s) exceeds the ` +
          `maximum allowed production expiry of ${maxProductionSeconds}s (7d).`
      );
    }
    return seconds;
  }

  // String with explicit time unit (rejects unitless decimals like "12.5", negatives, and invalid units)
  const unitMatch = JWT_TIMESPAN_WITH_UNIT_REGEX.exec(trimmed);
  if (!unitMatch) {
    return failOrFallback(
      `value "${trimmed}" must be a positive safe integer (seconds) or a positive duration with a valid time unit (e.g. "15m", "24h", "7d").`
    );
  }

  const amount = Number(unitMatch[1]);
  const unitKey = unitMatch[2].toLowerCase();
  const unitSeconds = JWT_UNIT_SECONDS[unitKey];
  if (!unitSeconds || !Number.isFinite(amount) || amount <= 0) {
    return failOrFallback(`duration "${trimmed}" must be a positive finite timespan.`);
  }

  const totalSeconds = amount * unitSeconds;
  if (
    !Number.isFinite(totalSeconds) ||
    totalSeconds < MIN_JWT_EXPIRY_SECONDS ||
    totalSeconds > Number.MAX_SAFE_INTEGER
  ) {
    return failOrFallback(
      `duration "${trimmed}" resolves to ${totalSeconds}s, which is outside the valid range (>= ${MIN_JWT_EXPIRY_SECONDS}s).`
    );
  }

  if (isProduction && totalSeconds > maxProductionSeconds) {
    throw new Error(
      `Invalid production JWT_EXPIRES_IN configuration: "${trimmed}" (${Math.round(totalSeconds)}s) ` +
        `exceeds the maximum allowed production expiry of ${maxProductionSeconds}s (7d).`
    );
  }

  return trimmed;
}

/**
 * Validates an explicit `options.expiresIn` override passed directly to `generateToken()`.
 *
 * - Never allows explicit options to bypass production validation or the documented
 *   `MAX_PRODUCTION_JWT_EXPIRY_SECONDS` (7d / 604800s) cap.
 * - Rejects empty/placeholder values, zero, sub-second durations, unitless decimals,
 *   unsafe integers, and malformed strings in all environments.
 * - Rejects negative durations in production, while preserving negative explicit durations
 *   (e.g. `'-10s'`) strictly in non-production environments for expired-token testing.
 */
export function parseExplicitJwtExpiresIn(
  raw: string | number,
  options?: { isProduction?: boolean; maxProductionSeconds?: number }
): string | number {
  const isProduction = options?.isProduction ?? false;
  const maxProductionSeconds = options?.maxProductionSeconds ?? MAX_PRODUCTION_JWT_EXPIRY_SECONDS;
  const label = isProduction
    ? 'Invalid production JWT expiresIn option'
    : 'Invalid JWT expiresIn option';

  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw === 0) {
      throw new Error(
        `${label}: expected a non-zero safe integer number of seconds, received "${String(raw)}".`
      );
    }
    if (raw < 0) {
      if (isProduction) {
        throw new Error(`${label}: negative duration "${raw}" is not allowed in production.`);
      }
      return raw;
    }
    if (isProduction && raw > maxProductionSeconds) {
      throw new Error(
        `${label}: ${raw}s exceeds the maximum allowed production expiry of ${maxProductionSeconds}s (7d).`
      );
    }
    return raw;
  }

  if (typeof raw !== 'string') {
    throw new Error(`${label}: expected a safe integer (seconds) or a valid duration string.`);
  }

  const trimmed = raw.trim();
  if (!trimmed || isUnsetEnvPlaceholder(trimmed, 'JWT_EXPIRES_IN')) {
    throw new Error(`${label}: explicit expiresIn cannot be empty or a placeholder value.`);
  }

  // Negative explicit durations are strictly rejected in production; allowed in dev/test for expired-token tests
  if (trimmed.startsWith('-')) {
    if (isProduction) {
      throw new Error(`${label}: negative duration "${trimmed}" is not allowed in production.`);
    }
    const positivePart = trimmed.slice(1);
    if (/^\d+$/.test(positivePart)) {
      const asBigInt = BigInt(positivePart);
      if (
        asBigInt < BigInt(MIN_JWT_EXPIRY_SECONDS) ||
        asBigInt > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new Error(`${label}: "${trimmed}" is not a valid safe integer duration.`);
      }
      return -Number(asBigInt);
    }
    const negUnitMatch = JWT_TIMESPAN_WITH_UNIT_REGEX.exec(positivePart);
    if (!negUnitMatch) {
      throw new Error(`${label}: "${trimmed}" is not a valid duration.`);
    }
    const negAmount = Number(negUnitMatch[1]);
    const negUnitSeconds = JWT_UNIT_SECONDS[negUnitMatch[2].toLowerCase()];
    const negTotalSeconds = negAmount * (negUnitSeconds || 0);
    if (
      !negUnitSeconds ||
      !Number.isFinite(negAmount) ||
      negAmount <= 0 ||
      !Number.isFinite(negTotalSeconds) ||
      negTotalSeconds < MIN_JWT_EXPIRY_SECONDS ||
      negTotalSeconds > Number.MAX_SAFE_INTEGER
    ) {
      throw new Error(`${label}: "${trimmed}" is outside the valid duration range.`);
    }
    return trimmed;
  }

  // Pure positive integer string -> convert to numeric seconds (never milliseconds)
  if (/^\d+$/.test(trimmed)) {
    const asBigInt = BigInt(trimmed);
    if (
      asBigInt < BigInt(MIN_JWT_EXPIRY_SECONDS) ||
      asBigInt > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      throw new Error(
        `${label}: numeric seconds value "${trimmed}" must be a positive safe integer (>= ${MIN_JWT_EXPIRY_SECONDS}).`
      );
    }
    const seconds = Number(asBigInt);
    if (isProduction && seconds > maxProductionSeconds) {
      throw new Error(
        `${label}: "${trimmed}" (${seconds}s) exceeds the maximum allowed production expiry of ${maxProductionSeconds}s (7d).`
      );
    }
    return seconds;
  }

  const unitMatch = JWT_TIMESPAN_WITH_UNIT_REGEX.exec(trimmed);
  if (!unitMatch) {
    throw new Error(
      `${label}: value "${trimmed}" must be a positive safe integer (seconds) or a positive duration with a valid time unit (e.g. "15m", "24h", "7d").`
    );
  }

  const amount = Number(unitMatch[1]);
  const unitSeconds = JWT_UNIT_SECONDS[unitMatch[2].toLowerCase()];
  if (!unitSeconds || !Number.isFinite(amount) || amount <= 0) {
    throw new Error(`${label}: duration "${trimmed}" must be a positive finite timespan.`);
  }

  const totalSeconds = amount * unitSeconds;
  if (
    !Number.isFinite(totalSeconds) ||
    totalSeconds < MIN_JWT_EXPIRY_SECONDS ||
    totalSeconds > Number.MAX_SAFE_INTEGER
  ) {
    throw new Error(
      `${label}: duration "${trimmed}" resolves to ${totalSeconds}s, which is outside the valid range (>= ${MIN_JWT_EXPIRY_SECONDS}s).`
    );
  }

  if (isProduction && totalSeconds > maxProductionSeconds) {
    throw new Error(
      `${label}: "${trimmed}" (${Math.round(totalSeconds)}s) exceeds the maximum allowed production expiry of ${maxProductionSeconds}s (7d).`
    );
  }

  return trimmed;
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
  distRootPath: path.resolve(process.cwd(), 'dist'),
  clientDistPath: path.resolve(process.cwd(), 'dist', 'client'),
  serverDistPath: path.resolve(process.cwd(), 'dist', 'server'),
  distPath: path.resolve(process.cwd(), 'dist', 'client'),

  // Authentication & JWT hardening
  jwtExpiresIn: parseJwtExpiresIn(process.env.JWT_EXPIRES_IN, {
    fallback: DEFAULT_JWT_EXPIRES_IN,
    isProduction: process.env.NODE_ENV === 'production',
  }),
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

  // CORS & Demo Seed Guards (fail-closed: only explicit development/test or production with ENABLE_DEMO_SEED=true)
  corsAllowedOrigins: parseAllowedOrigins(process.env.CORS_ALLOWED_ORIGINS),
  enableDemoSeed:
    process.env.NODE_ENV === 'development' ||
    process.env.NODE_ENV === 'test' ||
    (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEMO_SEED === 'true'),

  // HttpOnly Cookie & CSRF Security Policy (Phase 11B.1.6 Step 2)
  cookieSecurity: parseCookieSecurityConfig(process.env),

  // PostgreSQL Pool, Operational Timeouts & SSL/TLS Configuration (Phase 11B.1.7 Step 3A / 3B.1)
  dbPool: parseDatabasePoolConfig(process.env),
  dbOps: parseDatabaseOperationalConfig(process.env),
  dbSsl: parseDatabaseSslConfig(process.env),

  // Graceful Process Shutdown Configuration (Phase 11B.1.7 Step 3C)
  shutdown: parseProcessShutdownConfig(process.env),
} as const;

const WEAK_DEMO_PASSWORD_PATTERN =
  /^(?:demo|password|admin|changeme|letmein|welcome|qwerty|default)[@!#$%^&*_.-]*\d*$/i;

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
  if (WEAK_DEMO_PASSWORD_PATTERN.test(trimmed)) return false;
  if (PLACEHOLDER_SECRETS.has(trimmed.toLowerCase())) return false;
  return true;
}

function parseStrictBooleanEnv(
  raw: string | undefined,
  varName: string,
  defaultValue: boolean
): boolean {
  if (isUnsetEnvPlaceholder(raw, varName)) {
    return defaultValue;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Invalid ${varName} configuration. Expected "true" or "false".`);
}

function parseStrictSameSiteEnv(raw: string | undefined): AuthCookieSameSite {
  if (isUnsetEnvPlaceholder(raw, 'AUTH_COOKIE_SAMESITE')) {
    return 'lax';
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'strict' || normalized === 'lax' || normalized === 'none') {
    return normalized;
  }
  throw new Error(
    `Invalid AUTH_COOKIE_SAMESITE configuration. Expected "strict", "lax", or "none".`
  );
}

/**
 * Validates and resolves HttpOnly cookie, SameSite, CSRF secret, Bearer fallback,
 * and credentialed CORS configuration. Fails closed on invalid boolean or SameSite values,
 * never echoes secret values, and enforces production Secure / SameSite=None invariants.
 */
export function parseCookieSecurityConfig(
  envMap: NodeJS.ProcessEnv = process.env
): CookieSecurityConfig {
  const isProduction = envMap.NODE_ENV === 'production';

  const secure = parseStrictBooleanEnv(
    envMap.AUTH_COOKIE_SECURE,
    'AUTH_COOKIE_SECURE',
    isProduction
  );
  if (isProduction && !secure) {
    throw new Error('AUTH_COOKIE_SECURE must be set to "true" in production.');
  }

  const sameSite = parseStrictSameSiteEnv(envMap.AUTH_COOKIE_SAMESITE);
  if (sameSite === 'none' && !secure) {
    throw new Error('AUTH_COOKIE_SAMESITE="none" strictly requires AUTH_COOKIE_SECURE=true.');
  }

  const corsAllowCredentials = parseStrictBooleanEnv(
    envMap.CORS_ALLOW_CREDENTIALS,
    'CORS_ALLOW_CREDENTIALS',
    false
  );

  const allowBearerAuthFallback = parseStrictBooleanEnv(
    envMap.ALLOW_BEARER_AUTH_FALLBACK,
    'ALLOW_BEARER_AUTH_FALLBACK',
    false
  );

  const hasExplicitCsrfSecret = !isUnsetEnvPlaceholder(envMap.CSRF_SECRET, 'CSRF_SECRET');
  if (hasExplicitCsrfSecret) {
    const candidateCsrfSecret = String(envMap.CSRF_SECRET).trim();
    if (isWeakOrPlaceholderSecret(candidateCsrfSecret)) {
      throw new Error(
        'CSRF_SECRET must be a strong, non-placeholder secret of at least 32 characters when configured.'
      );
    }
  }

  return {
    secure,
    sameSite,
    corsAllowCredentials,
    allowBearerAuthFallback,
    hasExplicitCsrfSecret,
  };
}

function parseStrictPositiveIntegerEnv(
  envMap: NodeJS.ProcessEnv,
  varName: string,
  defaultValue: number,
  bounds: { min: number; max: number }
): number {
  if (!Object.prototype.hasOwnProperty.call(envMap, varName) || envMap[varName] === undefined) {
    return defaultValue;
  }

  const trimmed = String(envMap[varName]).trim();
  if (trimmed === '') {
    throw new Error(
      `Invalid ${varName} configuration: value must not be empty. Expected an integer between ${bounds.min} and ${bounds.max}.`
    );
  }

  if (isContainerPlaceholderLiteral(trimmed, varName)) {
    return defaultValue;
  }

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid ${varName} configuration: expected a positive integer between ${bounds.min} and ${bounds.max}.`
    );
  }

  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < bounds.min || parsed > bounds.max) {
    throw new Error(
      `Invalid ${varName} configuration: value must be an integer between ${bounds.min} and ${bounds.max}.`
    );
  }

  return parsed;
}

/**
 * Validates and resolves PostgreSQL connection pool sizing and timeout settings.
 * Rejects empty, non-integer, negative, zero, decimal, and out-of-range values
 * instead of silently falling back.
 */
export function parseDatabasePoolConfig(
  envMap: NodeJS.ProcessEnv = process.env
): DatabasePoolConfig {
  return {
    max: parseStrictPositiveIntegerEnv(
      envMap,
      'DB_POOL_MAX',
      DB_POOL_DEFAULTS.max,
      DB_POOL_LIMITS.max
    ),
    connectionTimeoutMillis: parseStrictPositiveIntegerEnv(
      envMap,
      'DB_CONNECT_TIMEOUT_MS',
      DB_POOL_DEFAULTS.connectionTimeoutMillis,
      DB_POOL_LIMITS.connectionTimeoutMillis
    ),
    idleTimeoutMillis: parseStrictPositiveIntegerEnv(
      envMap,
      'DB_IDLE_TIMEOUT_MS',
      DB_POOL_DEFAULTS.idleTimeoutMillis,
      DB_POOL_LIMITS.idleTimeoutMillis
    ),
    statementTimeoutMillis: parseStrictPositiveIntegerEnv(
      envMap,
      'DB_STATEMENT_TIMEOUT_MS',
      DB_POOL_DEFAULTS.statementTimeoutMillis,
      DB_POOL_LIMITS.statementTimeoutMillis
    ),
  };
}

/**
 * Validates and resolves bounded database operational timeouts (live readiness probe
 * and PostgreSQL migration advisory-lock acquisition).
 */
export function parseDatabaseOperationalConfig(
  envMap: NodeJS.ProcessEnv = process.env
): DatabaseOperationalConfig {
  return {
    healthCheckTimeoutMillis: parseStrictPositiveIntegerEnv(
      envMap,
      'DB_HEALTH_CHECK_TIMEOUT_MS',
      DB_OPERATIONAL_DEFAULTS.healthCheckTimeoutMillis,
      DB_OPERATIONAL_LIMITS.healthCheckTimeoutMillis
    ),
    migrationLockTimeoutMillis: parseStrictPositiveIntegerEnv(
      envMap,
      'DB_MIGRATION_LOCK_TIMEOUT_MS',
      DB_OPERATIONAL_DEFAULTS.migrationLockTimeoutMillis,
      DB_OPERATIONAL_LIMITS.migrationLockTimeoutMillis
    ),
  };
}

/**
 * Validates and resolves the global hard deadline for graceful process shutdown
 * (`SHUTDOWN_TIMEOUT_MS`). Rejects empty, non-integer, negative, zero, decimal,
 * and out-of-range values.
 */
export function parseProcessShutdownConfig(
  envMap: NodeJS.ProcessEnv = process.env
): ProcessShutdownConfig {
  return {
    timeoutMillis: parseStrictPositiveIntegerEnv(
      envMap,
      'SHUTDOWN_TIMEOUT_MS',
      PROCESS_SHUTDOWN_DEFAULTS.timeoutMillis,
      PROCESS_SHUTDOWN_LIMITS.timeoutMillis
    ),
  };
}

function isValidPemCertificate(pem: string): boolean {
  const beginMarker = '-----BEGIN CERTIFICATE-----';
  const endMarker = '-----END CERTIFICATE-----';
  const beginIdx = pem.indexOf(beginMarker);
  const endIdx = pem.indexOf(endMarker);
  if (beginIdx === -1 || endIdx === -1 || endIdx <= beginIdx + beginMarker.length) {
    return false;
  }
  const body = pem.slice(beginIdx + beginMarker.length, endIdx).replace(/\s+/g, '');
  return body.length >= 16 && /^[A-Za-z0-9+/=]+$/.test(body);
}

const URL_SSL_PARAM_NAMES = new Set([
  'ssl',
  'sslmode',
  'uselibpqcompat',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'sslnegotiation',
]);

const VALID_URL_SSL_MODES = new Set([
  'disable',
  'allow',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
]);

const URL_SSL_ENABLE_MODES = new Set([
  'allow',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
]);

interface ParsedUrlSslParams {
  sslmode: string | null;
  sslFlag: boolean | null;
  sslnegotiation: 'postgres' | 'direct' | null;
}

/**
 * Inspects all SSL-related query parameters in a PostgreSQL connection URL
 * (case-insensitively across every entry, never relying on first-value-only `.get()`).
 * Rejects duplicate, malformed, insecure (`no-verify`, `uselibpqcompat`), file-loading
 * (`sslrootcert`, `sslcert`, `sslkey`), or internally conflicting SSL query parameters
 * without ever echoing the connection URL or credentials in thrown errors.
 */
function inspectDatabaseUrlSslParams(rawUrl?: string): ParsedUrlSslParams {
  if (!rawUrl) {
    return { sslmode: null, sslFlag: null, sslnegotiation: null };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('postgres://') && !trimmed.startsWith('postgresql://')) {
    return { sslmode: null, sslFlag: null, sslnegotiation: null };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { sslmode: null, sslFlag: null, sslnegotiation: null };
  }

  const collected = new Map<string, string[]>();
  for (const [rawKey, rawVal] of parsed.searchParams.entries()) {
    const key = rawKey.trim().toLowerCase();
    if (!URL_SSL_PARAM_NAMES.has(key)) continue;
    const list = collected.get(key) ?? [];
    list.push(rawVal.trim());
    collected.set(key, list);
  }

  // Reject duplicate SSL parameters (prevents URL.searchParams.get() vs pg-connection-string last-wins mismatch)
  for (const [key, values] of collected.entries()) {
    if (values.length > 1) {
      throw new Error(
        `Ambiguous DATABASE_URL SSL configuration: duplicate "${key}" parameters are not permitted.`
      );
    }
  }

  // Reject uselibpqcompat (weakens require/prefer/verify-ca certificate or hostname verification in pg-connection-string)
  if (collected.has('uselibpqcompat')) {
    throw new Error(
      'Invalid DATABASE_URL parameter "uselibpqcompat": libpq SSL downgrade compatibility mode is not permitted.'
    );
  }

  // Reject URL-based TLS file parameters (prevents connection-string filesystem reads and PoolConfig.ssl overwrite)
  for (const forbiddenFileParam of ['sslrootcert', 'sslcert', 'sslkey'] as const) {
    if (collected.has(forbiddenFileParam)) {
      throw new Error(
        `Invalid DATABASE_URL parameter "${forbiddenFileParam}": configure custom TLS CA certificates explicitly using DATABASE_SSL=true with DATABASE_SSL_CA or DATABASE_SSL_CA_PATH.`
      );
    }
  }

  // Validate sslmode
  let sslmode: string | null = null;
  if (collected.has('sslmode')) {
    const rawMode = collected.get('sslmode')![0].toLowerCase();
    if (rawMode === 'no-verify') {
      throw new Error(
        'Invalid DATABASE_URL sslmode="no-verify": disabling TLS certificate verification is not permitted.'
      );
    }
    if (!VALID_URL_SSL_MODES.has(rawMode)) {
      throw new Error(
        'Invalid DATABASE_URL "sslmode" parameter. Expected one of "disable", "allow", "prefer", "require", "verify-ca", or "verify-full".'
      );
    }
    sslmode = rawMode;
  }

  // Validate ssl query parameter
  let sslFlag: boolean | null = null;
  if (collected.has('ssl')) {
    const rawSsl = collected.get('ssl')![0].toLowerCase();
    if (rawSsl === 'no-verify') {
      throw new Error(
        'Invalid DATABASE_URL ssl="no-verify": disabling TLS certificate verification is not permitted.'
      );
    }
    if (rawSsl === 'true' || rawSsl === '1') {
      sslFlag = true;
    } else if (rawSsl === 'false' || rawSsl === '0') {
      sslFlag = false;
    } else {
      throw new Error(
        'Invalid DATABASE_URL "ssl" parameter. Expected "true", "false", "1", or "0".'
      );
    }
  }

  // Validate sslnegotiation
  let sslnegotiation: 'postgres' | 'direct' | null = null;
  if (collected.has('sslnegotiation')) {
    const rawNeg = collected.get('sslnegotiation')![0].toLowerCase();
    if (rawNeg !== 'postgres' && rawNeg !== 'direct') {
      throw new Error(
        'Invalid DATABASE_URL "sslnegotiation" parameter. Expected "postgres" or "direct".'
      );
    }
    sslnegotiation = rawNeg;
  }

  // Reject internal URL contradictions (e.g., ssl=true&sslmode=disable or ssl=false&sslmode=require)
  if (sslFlag === true && sslmode === 'disable') {
    throw new Error(
      'Incompatible DATABASE_URL SSL parameters: "ssl=true" conflicts with "sslmode=disable".'
    );
  }
  if (sslFlag === false && sslmode !== null && URL_SSL_ENABLE_MODES.has(sslmode)) {
    throw new Error(
      'Incompatible DATABASE_URL SSL parameters: "ssl=false" conflicts with an SSL-enabling "sslmode".'
    );
  }
  if (sslnegotiation === 'direct' && (sslFlag === false || sslmode === 'disable')) {
    throw new Error(
      'Incompatible DATABASE_URL SSL parameters: "sslnegotiation=direct" requires SSL to be enabled.'
    );
  }

  return { sslmode, sslFlag, sslnegotiation };
}

/**
 * Strips SSL-controlling query parameters from a PostgreSQL connection string so
 * `pg` / `pg-connection-string` cannot override the authoritative `PoolConfig.ssl`
 * object via `Object.assign({}, config, parse(config.connectionString))`.
 * Preserves host, port, credentials, database name, and all unrelated query parameters.
 * Never logs the input or output URL.
 */
export function normalizePgConnectionString(connectionString: string): string {
  const trimmed = connectionString.trim();
  const parsed = new URL(trimmed);

  const keysToDelete: string[] = [];
  for (const key of parsed.searchParams.keys()) {
    if (URL_SSL_PARAM_NAMES.has(key.trim().toLowerCase())) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    parsed.searchParams.delete(key);
  }

  return parsed.toString();
}

/**
 * Validates and resolves PostgreSQL TLS/SSL settings with DATABASE_SSL as the single
 * authoritative policy.
 * - Local development defaults to SSL disabled when DATABASE_SSL is unset and URL has no SSL params.
 * - Enabling SSL always enforces certificate verification (rejectUnauthorized: true).
 * - Supports optional custom PEM CA certificate via DATABASE_SSL_CA or DATABASE_SSL_CA_PATH.
 * - Rejects malformed, duplicate, insecure (no-verify / uselibpqcompat), URL file-based,
 *   incomplete, or conflicting SSL configurations without ever logging certificate contents
 *   or database credentials.
 */
export function parseDatabaseSslConfig(
  envMap: NodeJS.ProcessEnv = process.env,
  databaseUrlOverride?: string
): DatabaseSslConfig {
  let explicitSsl: boolean | undefined;

  if (Object.prototype.hasOwnProperty.call(envMap, 'DATABASE_SSL') && envMap.DATABASE_SSL !== undefined) {
    const rawTrimmed = String(envMap.DATABASE_SSL).trim();
    if (rawTrimmed === '') {
      throw new Error(
        'Invalid DATABASE_SSL configuration: value must not be empty. Expected "true", "false", "verify-full", or "disable".'
      );
    }
    if (!isContainerPlaceholderLiteral(rawTrimmed, 'DATABASE_SSL')) {
      const normalized = rawTrimmed.toLowerCase();
      if (normalized === 'true' || normalized === 'verify-full') {
        explicitSsl = true;
      } else if (normalized === 'false' || normalized === 'disable') {
        explicitSsl = false;
      } else {
        throw new Error(
          'Invalid DATABASE_SSL configuration. Expected "true", "false", "verify-full", or "disable". Disabling TLS certificate verification is not permitted.'
        );
      }
    }
  }

  const effectiveUrl = databaseUrlOverride ?? envMap.DATABASE_URL;
  const urlSsl = inspectDatabaseUrlSslParams(effectiveUrl);

  const urlDisablesSsl = urlSsl.sslmode === 'disable' || urlSsl.sslFlag === false;
  const urlEnablesSsl =
    (urlSsl.sslmode !== null && URL_SSL_ENABLE_MODES.has(urlSsl.sslmode)) ||
    urlSsl.sslFlag === true ||
    urlSsl.sslnegotiation === 'direct';

  if (explicitSsl === true && urlDisablesSsl) {
    throw new Error(
      'Incompatible SSL configuration: DATABASE_SSL is enabled while DATABASE_URL disables SSL.'
    );
  }

  if (explicitSsl === false && urlEnablesSsl) {
    throw new Error(
      'Incompatible SSL configuration: DATABASE_SSL is disabled while DATABASE_URL specifies TLS/SSL parameters.'
    );
  }

  const enabled = explicitSsl !== undefined ? explicitSsl : urlEnablesSsl;

  const hasInlineCa = !isUnsetEnvPlaceholder(envMap.DATABASE_SSL_CA, 'DATABASE_SSL_CA');
  const hasCaPath = !isUnsetEnvPlaceholder(envMap.DATABASE_SSL_CA_PATH, 'DATABASE_SSL_CA_PATH');

  if (hasInlineCa && hasCaPath) {
    throw new Error(
      'Incompatible SSL configuration: specify either DATABASE_SSL_CA or DATABASE_SSL_CA_PATH, not both.'
    );
  }

  if ((hasInlineCa || hasCaPath) && !enabled) {
    throw new Error(
      'Incomplete SSL configuration: DATABASE_SSL_CA or DATABASE_SSL_CA_PATH requires DATABASE_SSL=true.'
    );
  }

  if (!enabled) {
    return {
      enabled: false,
      mode: 'disable',
      rejectUnauthorized: true,
    };
  }

  const negotiationProp = urlSsl.sslnegotiation ? { sslnegotiation: urlSsl.sslnegotiation } : {};

  if (hasInlineCa) {
    const normalizedPem = String(envMap.DATABASE_SSL_CA).trim().replace(/\\n/g, '\n');
    if (!isValidPemCertificate(normalizedPem)) {
      throw new Error(
        'Invalid DATABASE_SSL_CA configuration: expected a valid PEM-encoded X.509 certificate.'
      );
    }
    return {
      enabled: true,
      mode: 'verify-full',
      rejectUnauthorized: true,
      ca: normalizedPem,
      caSource: 'inline',
      ...negotiationProp,
    };
  }

  if (hasCaPath) {
    const resolvedCaPath = path.resolve(String(envMap.DATABASE_SSL_CA_PATH).trim());
    let fileContent: string;
    try {
      const stat = fs.statSync(resolvedCaPath);
      if (!stat.isFile()) {
        throw new Error('Not a regular file');
      }
      fileContent = fs.readFileSync(resolvedCaPath, 'utf8').trim();
    } catch {
      throw new Error(
        'Invalid DATABASE_SSL_CA_PATH configuration: CA certificate file does not exist or cannot be read.'
      );
    }

    if (!isValidPemCertificate(fileContent)) {
      throw new Error(
        'Invalid DATABASE_SSL_CA_PATH configuration: file must contain a valid PEM-encoded X.509 certificate.'
      );
    }

    return {
      enabled: true,
      mode: 'verify-full',
      rejectUnauthorized: true,
      ca: fileContent,
      caSource: 'file',
      ...negotiationProp,
    };
  }

  return {
    enabled: true,
    mode: 'verify-full',
    rejectUnauthorized: true,
    ...negotiationProp,
  };
}

/**
 * Validates critical security environment variables in production.
 * Fails fast if AUTH_SECRET / JWT_SECRET is missing or weak, if JWT_EXPIRES_IN
 * is explicitly configured with an invalid or over-limit duration, or if cookie/CSRF
 * or database pool/SSL settings violate invariants.
 */
export function validateProductionSecurityEnv(envMap: NodeJS.ProcessEnv = process.env): void {
  // Always reject malformed CORS_ALLOWED_ORIGINS, cookie/CSRF, database pool/SSL/timeout, and shutdown config at startup
  parseAllowedOrigins(envMap.CORS_ALLOWED_ORIGINS);
  parseCookieSecurityConfig(envMap);
  parseDatabasePoolConfig(envMap);
  parseDatabaseOperationalConfig(envMap);
  parseDatabaseSslConfig(envMap);
  parseProcessShutdownConfig(envMap);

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

  // Fail fast if production JWT_EXPIRES_IN is explicitly configured with an invalid format
  // or exceeds MAX_PRODUCTION_JWT_EXPIRY_SECONDS (7d). Missing/placeholder values fall back to '24h'.
  parseJwtExpiresIn(envMap.JWT_EXPIRES_IN, {
    fallback: DEFAULT_JWT_EXPIRES_IN,
    isProduction: true,
  });

  // Fail fast if production ENABLE_DEMO_SEED is invalid or enabled without strong credentials/secrets
  const demoSeedEnabledInProd = parseStrictBooleanEnv(
    envMap.ENABLE_DEMO_SEED,
    'ENABLE_DEMO_SEED',
    false
  );
  if (demoSeedEnabledInProd) {
    const demoPassword = isUnsetEnvPlaceholder(envMap.DEMO_USER_PASSWORD, 'DEMO_USER_PASSWORD')
      ? ''
      : String(envMap.DEMO_USER_PASSWORD).trim();
    if (!isStrongDemoUserPassword(demoPassword)) {
      throw new Error(
        'DEMO_USER_PASSWORD must be configured with a strong, non-default password (at least 12 characters) when ENABLE_DEMO_SEED=true in production.'
      );
    }
    const demoSeedSecret = isUnsetEnvPlaceholder(envMap.DEMO_SEED_SECRET, 'DEMO_SEED_SECRET')
      ? ''
      : String(envMap.DEMO_SEED_SECRET).trim();
    if (!isStrongDemoSeedSecret(demoSeedSecret)) {
      throw new Error(
        'DEMO_SEED_SECRET must be configured with a strong, non-placeholder secret (at least 24 characters) when ENABLE_DEMO_SEED=true in production.'
      );
    }
  }
}

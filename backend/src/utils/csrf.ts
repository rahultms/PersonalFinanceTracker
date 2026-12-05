import crypto from 'crypto';
import {
  isUnsetEnvPlaceholder,
  isWeakOrPlaceholderSecret,
  validateProductionSecurityEnv,
} from '../config/env.ts';
import { constantTimeEqualHex } from './auth.ts';

export const CSRF_HEADER_NAME = 'x-csrf-token';
export const CSRF_NONCE_BYTES = 32; // 256 bits -> 64 lowercase hex characters
export const CSRF_SIGNATURE_HEX_LENGTH = 64; // SHA-256 -> 64 lowercase hex characters
export const CSRF_EXPECTED_TOKEN_LENGTH = 4 + 1 + CSRF_NONCE_BYTES * 2 + 1 + CSRF_SIGNATURE_HEX_LENGTH; // 134
export const CSRF_MAX_TOKEN_LENGTH = 200;

const HEX_64_LOWER_REGEX = /^[0-9a-f]{64}$/;
const UUID_V4_OR_STANDARD_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const EXPLICIT_CSRF_KEY_CONTEXT = 'pft:csrf-signing-key:v1';
const DERIVED_AUTH_CSRF_KEY_CONTEXT = 'pft:csrf-key-derivation-from-auth-secret:v1';

let ephemeralDevCsrfKey: Buffer | null = null;

export interface CsrfCryptoOptions {
  /** Optional explicit secret override (intended for isolated unit tests). */
  secret?: string;
}

/**
 * Resolves the 32-byte HMAC-SHA256 key used strictly for CSRF token signing and verification.
 *
 * - Never uses raw JWT bytes.
 * - Never logs or echoes secret values in errors.
 * - Uses `CSRF_SECRET` when configured (must be >= 32 chars, non-placeholder).
 * - Otherwise derives a domain-separated key from `AUTH_SECRET`/`JWT_SECRET` via HMAC-SHA256.
 * - In non-production with no secret configured, falls back to an in-memory CSPRNG key.
 */
function resolveCsrfSigningKey(options?: CsrfCryptoOptions): Buffer {
  if (options?.secret !== undefined) {
    const trimmedOverride = String(options.secret).trim();
    if (isWeakOrPlaceholderSecret(trimmedOverride)) {
      throw new Error(
        'CSRF signing secret must be a strong, non-placeholder secret of at least 32 characters.'
      );
    }
    return crypto
      .createHmac('sha256', trimmedOverride)
      .update(EXPLICIT_CSRF_KEY_CONTEXT)
      .digest();
  }

  validateProductionSecurityEnv(process.env);

  if (!isUnsetEnvPlaceholder(process.env.CSRF_SECRET, 'CSRF_SECRET')) {
    const explicitCsrfSecret = String(process.env.CSRF_SECRET).trim();
    if (isWeakOrPlaceholderSecret(explicitCsrfSecret)) {
      throw new Error(
        'CSRF_SECRET must be a strong, non-placeholder secret of at least 32 characters when configured.'
      );
    }
    return crypto
      .createHmac('sha256', explicitCsrfSecret)
      .update(EXPLICIT_CSRF_KEY_CONTEXT)
      .digest();
  }

  const authSecret = isUnsetEnvPlaceholder(process.env.AUTH_SECRET, 'AUTH_SECRET')
    ? ''
    : String(process.env.AUTH_SECRET).trim();
  const jwtSecret = isUnsetEnvPlaceholder(process.env.JWT_SECRET, 'JWT_SECRET')
    ? ''
    : String(process.env.JWT_SECRET).trim();
  const baseSecret = authSecret || jwtSecret;

  if (baseSecret) {
    return crypto
      .createHmac('sha256', baseSecret)
      .update(DERIVED_AUTH_CSRF_KEY_CONTEXT)
      .digest();
  }

  if (!ephemeralDevCsrfKey) {
    ephemeralDevCsrfKey = crypto.randomBytes(32);
  }
  return ephemeralDevCsrfKey;
}

function generateNonceHex(): string {
  return crypto.randomBytes(CSRF_NONCE_BYTES).toString('hex');
}

function computeSignatureHex(key: Buffer, message: string): string {
  return crypto.createHmac('sha256', key).update(message, 'utf8').digest('hex');
}

function normalizeAndValidateJti(jti: string): string | null {
  if (typeof jti !== 'string') return null;
  const trimmed = jti.trim();
  if (!UUID_V4_OR_STANDARD_REGEX.test(trimmed)) return null;
  return trimmed;
}

interface ParsedCsrfToken {
  scope: 'anon' | 'sess';
  nonceHex: string;
  signatureHex: string;
}

function parseCsrfTokenStructure(token: unknown): ParsedCsrfToken | null {
  if (typeof token !== 'string') return null;
  if (
    token.length === 0 ||
    token.length > CSRF_MAX_TOKEN_LENGTH ||
    token.length !== CSRF_EXPECTED_TOKEN_LENGTH
  ) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [scope, nonceHex, signatureHex] = parts;
  if (scope !== 'anon' && scope !== 'sess') return null;
  if (!HEX_64_LOWER_REGEX.test(nonceHex) || !HEX_64_LOWER_REGEX.test(signatureHex)) {
    return null;
  }

  return { scope, nonceHex, signatureHex };
}

/**
 * Constant-time equality comparison for CSRF tokens (cookie vs. X-CSRF-Token header).
 * Rejects empty, non-string, or oversized values and hashes both inputs to avoid length timing leaks.
 */
export function constantTimeEqualCsrfToken(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (
    a.length === 0 ||
    b.length === 0 ||
    a.length > CSRF_MAX_TOKEN_LENGTH ||
    b.length > CSRF_MAX_TOKEN_LENGTH
  ) {
    return false;
  }

  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  const digestsMatch = crypto.timingSafeEqual(digestA, digestB);
  if (!digestsMatch || a.length !== b.length) {
    return false;
  }

  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Generates an anonymous (pre-authentication) CSRF token:
 *   Format: `anon.<nonceHex>.<signatureHex>`
 *   HMAC input: `csrf:anon:<nonceHex>`
 */
export function generateAnonymousCsrfToken(options?: CsrfCryptoOptions): string {
  const key = resolveCsrfSigningKey(options);
  const nonceHex = generateNonceHex();
  const signatureHex = computeSignatureHex(key, `csrf:anon:${nonceHex}`);
  return `anon.${nonceHex}.${signatureHex}`;
}

/**
 * Verifies an anonymous (pre-authentication) CSRF token.
 * Strictly rejects session-scoped (`sess.`), malformed, truncated, oversized, or tampered tokens.
 */
export function verifyAnonymousCsrfToken(token: unknown, options?: CsrfCryptoOptions): boolean {
  const parsed = parseCsrfTokenStructure(token);
  if (!parsed || parsed.scope !== 'anon') {
    return false;
  }

  try {
    const key = resolveCsrfSigningKey(options);
    const expectedSig = computeSignatureHex(key, `csrf:anon:${parsed.nonceHex}`);
    return constantTimeEqualHex(parsed.signatureHex, expectedSig);
  } catch {
    return false;
  }
}

/**
 * Generates an authenticated CSRF token cryptographically bound to the JWT's `jti`:
 *   Format: `sess.<nonceHex>.<signatureHex>`
 *   HMAC input: `csrf:sess:<jti>:<nonceHex>`
 */
export function generateAuthenticatedCsrfToken(
  jti: string,
  options?: CsrfCryptoOptions
): string {
  const normalizedJti = normalizeAndValidateJti(jti);
  if (!normalizedJti) {
    throw new Error('Cannot generate authenticated CSRF token without a valid session jti.');
  }
  const key = resolveCsrfSigningKey(options);
  const nonceHex = generateNonceHex();
  const signatureHex = computeSignatureHex(key, `csrf:sess:${normalizedJti}:${nonceHex}`);
  return `sess.${nonceHex}.${signatureHex}`;
}

/**
 * Verifies an authenticated CSRF token bound to a specific JWT `jti`.
 * Strictly rejects anonymous (`anon.`) tokens, tokens bound to any other `jti`,
 * malformed, truncated, oversized, or tampered tokens.
 */
export function verifyAuthenticatedCsrfToken(
  token: unknown,
  jti: string,
  options?: CsrfCryptoOptions
): boolean {
  const normalizedJti = normalizeAndValidateJti(jti);
  if (!normalizedJti) {
    return false;
  }

  const parsed = parseCsrfTokenStructure(token);
  if (!parsed || parsed.scope !== 'sess') {
    return false;
  }

  try {
    const key = resolveCsrfSigningKey(options);
    const expectedSig = computeSignatureHex(key, `csrf:sess:${normalizedJti}:${parsed.nonceHex}`);
    return constantTimeEqualHex(parsed.signatureHex, expectedSig);
  } catch {
    return false;
  }
}

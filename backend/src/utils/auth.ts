import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt, { SignOptions } from 'jsonwebtoken';
import {
  DEFAULT_JWT_EXPIRES_IN,
  env,
  isUnsetEnvPlaceholder,
  parseExplicitJwtExpiresIn,
  parseJwtExpiresIn,
  validateProductionSecurityEnv,
} from '../config/env.ts';

let ephemeralRuntimeSecret: string | null = null;

function getJwtSecret(): string {
  validateProductionSecurityEnv(process.env);
  const authSecret = isUnsetEnvPlaceholder(process.env.AUTH_SECRET, 'AUTH_SECRET')
    ? ''
    : String(process.env.AUTH_SECRET).trim();
  const jwtSecret = isUnsetEnvPlaceholder(process.env.JWT_SECRET, 'JWT_SECRET')
    ? ''
    : String(process.env.JWT_SECRET).trim();
  const configured = authSecret || jwtSecret;
  if (configured) {
    return configured;
  }
  if (!ephemeralRuntimeSecret) {
    // Non-production ephemeral CSPRNG secret kept strictly in memory (never hardcoded or written to disk)
    ephemeralRuntimeSecret = crypto.randomBytes(32).toString('hex');
  }
  return ephemeralRuntimeSecret;
}

// Pre-computed dummy bcrypt hash used to normalize timing when verifying unknown email addresses
const DUMMY_PASSWORD_HASH =
  '$2a$12$C6UzMDM.H6dfI/f/IKcEeO9a7bK8X1wQ0dJ1pY7R6tM9kL2nV4qW2';

const UUID_V4_OR_STANDARD_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface JwtPayload {
  userId: string;
  email: string;
  jti: string;
  ver: number;
  iat?: number;
  exp: number;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, env.bcryptRounds);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export async function verifyDummyPassword(password: string): Promise<void> {
  try {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
  } catch {
    // Ignore errors from timing equalization helper
  }
}

export function generateToken(
  payload: { userId: string; email: string; tokenVersion?: number },
  options?: { expiresIn?: SignOptions['expiresIn'] }
): string {
  const jti = crypto.randomUUID();
  const ver =
    typeof payload.tokenVersion === 'number' &&
    Number.isInteger(payload.tokenVersion) &&
    payload.tokenVersion >= 1
      ? payload.tokenVersion
      : 1;

  const tokenClaims = {
    userId: payload.userId,
    email: payload.email,
    ver,
  };

  const isProduction = process.env.NODE_ENV === 'production';
  const resolvedExpiresIn: SignOptions['expiresIn'] =
    options?.expiresIn !== undefined
      ? (parseExplicitJwtExpiresIn(options.expiresIn as string | number, {
          isProduction,
        }) as SignOptions['expiresIn'])
      : (parseJwtExpiresIn(process.env.JWT_EXPIRES_IN, {
          fallback: DEFAULT_JWT_EXPIRES_IN,
          isProduction,
        }) as SignOptions['expiresIn']);

  return jwt.sign(tokenClaims, getJwtSecret(), {
    algorithm: 'HS256',
    expiresIn: resolvedExpiresIn,
    issuer: env.jwtIssuer,
    audience: env.jwtAudience,
    jwtid: jti,
  });
}

export function verifyToken(token: string): JwtPayload | null {
  try {
    const decoded = jwt.verify(token, getJwtSecret(), {
      algorithms: ['HS256'],
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
    });

    if (!decoded || typeof decoded !== 'object') {
      return null;
    }

    const record = decoded as jwt.JwtPayload;
    if (typeof record.userId !== 'string' || !record.userId.trim()) {
      return null;
    }
    if (typeof record.email !== 'string' || !record.email.trim()) {
      return null;
    }

    // Phase 11B.1.1: Reject legacy tokens missing mandatory jti (UUID), ver (>= 1 integer), or exp
    if (typeof record.jti !== 'string' || !UUID_V4_OR_STANDARD_REGEX.test(record.jti.trim())) {
      return null;
    }
    if (typeof record.ver !== 'number' || !Number.isInteger(record.ver) || record.ver < 1) {
      return null;
    }
    if (typeof record.exp !== 'number' || !Number.isFinite(record.exp)) {
      return null;
    }

    return {
      userId: record.userId,
      email: record.email,
      jti: record.jti.trim(),
      ver: record.ver,
      iat: typeof record.iat === 'number' ? record.iat : undefined,
      exp: record.exp,
    };
  } catch {
    return null;
  }
}

/**
 * Generates a cryptographically secure 6-digit numeric OTP using crypto.randomInt.
 */
export function generateSecureOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

/**
 * Generates a cryptographically secure 256-bit opaque token (used after OTP verification).
 */
export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Computes a keyed HMAC-SHA256 digest of an OTP or reset token so plaintext values are never stored.
 */
export function hashSecretCode(value: string, context: string): string {
  return crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${context}:${value}`)
    .digest('hex');
}

/**
 * Constant-time hex string comparison to prevent timing side-channel leaks.
 */
export function constantTimeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    const bufA = Buffer.from(a, 'hex');
    const bufB = Buffer.from(b, 'hex');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
}

/**
 * Constant-time UTF-8 secret comparison (hashes both inputs first to equalize length).
 */
export function constantTimeEqualSecret(a: string, b: string): boolean {
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

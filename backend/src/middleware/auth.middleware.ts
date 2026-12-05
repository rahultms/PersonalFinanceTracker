import { Request, Response, NextFunction } from 'express';
import { parseCookieSecurityConfig } from '../config/env.ts';
import { verifyToken } from '../utils/auth.ts';
import { getCookieNames, getValidatedCookie } from '../utils/cookies.ts';
import { getRawPgClient } from '../db/index.ts';
import { logSafeServerError } from './error.middleware.ts';

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  currency: string;
  timezone: string;
}

export interface AuthTokenContext {
  jti: string;
  exp: number;
  ver: number;
}

export type AuthSource = 'cookie' | 'bearer';

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
  authToken?: AuthTokenContext;
  authSource?: AuthSource;
}

export interface VerifiedSessionRecord {
  user: AuthenticatedUser;
  authToken: AuthTokenContext;
}

async function verifyActiveSessionInDb(
  token: string
): Promise<
  | { ok: true; session: VerifiedSessionRecord }
  | { ok: false; status: 401; error: string }
> {
  const payload = verifyToken(token);
  if (
    !payload ||
    !payload.userId ||
    !payload.jti ||
    typeof payload.ver !== 'number' ||
    !Number.isInteger(payload.ver) ||
    payload.ver < 1
  ) {
    return {
      ok: false,
      status: 401,
      error: 'Invalid or expired session. Please log in again.',
    };
  }

  const client = await getRawPgClient();

  // 1. Always check revoked_tokens using mandatory jti (rejects logged-out tokens immediately)
  const revokedRes = await client.query(
    `SELECT jti FROM revoked_tokens WHERE jti = $1 AND expires_at > NOW() LIMIT 1`,
    [payload.jti]
  );
  if (revokedRes.rows.length > 0) {
    return {
      ok: false,
      status: 401,
      error: 'Session has been invalidated. Please log in again.',
    };
  }

  // 2. Verify user exists and token version matches strictly (no silent fallback)
  const result = await client.query(
    `SELECT id, name, email, currency, timezone, COALESCE(token_version, 1) as token_version
     FROM users
     WHERE id = $1
     LIMIT 1`,
    [payload.userId]
  );

  if (result.rows.length === 0) {
    return {
      ok: false,
      status: 401,
      error: 'User account not found.',
    };
  }

  const row = result.rows[0];
  const currentVersion = Number(row.token_version ?? 1);
  const tokenVersion = payload.ver;
  if (tokenVersion !== currentVersion) {
    return {
      ok: false,
      status: 401,
      error: 'Session has been invalidated. Please log in again.',
    };
  }

  return {
    ok: true,
    session: {
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        currency: row.currency,
        timezone: row.timezone,
      },
      authToken: {
        jti: payload.jti,
        exp: payload.exp,
        ver: tokenVersion,
      },
    },
  };
}

/**
 * Read-only session peek strictly from the active HttpOnly auth cookie (never reads Authorization: Bearer).
 * Used by `GET /api/auth/csrf` to decide whether to issue a session-bound (`sess.`) or anonymous (`anon.`) CSRF token.
 * Returns null if no valid, non-revoked, version-matched auth cookie session exists.
 */
export async function peekAuthenticatedCookieSession(
  req: Request
): Promise<VerifiedSessionRecord | null> {
  const cookieConfig = parseCookieSecurityConfig(process.env);
  const { auth: authCookieName } = getCookieNames(cookieConfig.secure);
  const cookieLookup = getValidatedCookie(req.headers.cookie, authCookieName);

  if (!cookieLookup.present || cookieLookup.invalid || !cookieLookup.value) {
    return null;
  }

  const verified = await verifyActiveSessionInDb(cookieLookup.value);
  return verified.ok ? verified.session : null;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  let cookieConfig;
  try {
    cookieConfig = parseCookieSecurityConfig(process.env);
  } catch (err: unknown) {
    logSafeServerError('Auth middleware configuration error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
    });
    return res.status(500).json({
      success: false,
      error: 'Internal authentication error.',
    });
  }

  const { auth: authCookieName } = getCookieNames(cookieConfig.secure);
  const cookieLookup = getValidatedCookie(req.headers.cookie, authCookieName);

  let token: string | null = null;
  let authSource: AuthSource | null = null;

  // 1. Cookie-first precedence: if the active auth cookie is present (even if malformed or duplicated),
  // it MUST take precedence and NEVER fall back to Authorization: Bearer.
  if (cookieLookup.present) {
    if (cookieLookup.invalid || !cookieLookup.value) {
      return res.status(401).json({
        success: false,
        error: 'Invalid or expired session. Please log in again.',
      });
    }
    token = cookieLookup.value;
    authSource = 'cookie';
  } else if (cookieConfig.allowBearerAuthFallback) {
    // 2. Explicit opt-in Bearer fallback (disabled by default in production and development)
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const candidateBearer = authHeader.slice('Bearer '.length).trim();
      if (candidateBearer) {
        token = candidateBearer;
        authSource = 'bearer';
      }
    }
  }

  if (!token || !authSource) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please log in.',
    });
  }

  try {
    const verified = await verifyActiveSessionInDb(token);
    if (verified.ok === false) {
      return res.status(verified.status).json({
        success: false,
        error: verified.error,
      });
    }

    req.user = verified.session.user;
    req.authToken = verified.session.authToken;
    req.authSource = authSource;

    return next();
  } catch (err: unknown) {
    logSafeServerError('Auth middleware database error', err, {
      method: req.method,
      path: req.originalUrl || req.path,
      statusCode: 500,
    });
    return res.status(500).json({
      success: false,
      error: 'Internal authentication error.',
    });
  }
}

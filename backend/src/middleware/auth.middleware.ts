import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../utils/auth.ts';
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

export interface AuthRequest extends Request {
  user?: AuthenticatedUser;
  authToken?: AuthTokenContext;
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please log in.',
    });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({
      success: false,
      error: 'Authentication required. Please log in.',
    });
  }

  const payload = verifyToken(token);
  if (
    !payload ||
    !payload.userId ||
    !payload.jti ||
    typeof payload.ver !== 'number' ||
    !Number.isInteger(payload.ver) ||
    payload.ver < 1
  ) {
    return res.status(401).json({
      success: false,
      error: 'Invalid or expired session. Please log in again.',
    });
  }

  try {
    const client = await getRawPgClient();

    // 1. Always check revoked_tokens using mandatory jti (rejects logged-out tokens immediately)
    const revokedRes = await client.query(
      `SELECT jti FROM revoked_tokens WHERE jti = $1 AND expires_at > NOW() LIMIT 1`,
      [payload.jti]
    );
    if (revokedRes.rows.length > 0) {
      return res.status(401).json({
        success: false,
        error: 'Session has been invalidated. Please log in again.',
      });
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
      return res.status(401).json({
        success: false,
        error: 'User account not found.',
      });
    }

    const row = result.rows[0];
    const currentVersion = Number(row.token_version ?? 1);
    const tokenVersion = payload.ver;
    if (tokenVersion !== currentVersion) {
      return res.status(401).json({
        success: false,
        error: 'Session has been invalidated. Please log in again.',
      });
    }

    req.user = {
      id: row.id,
      name: row.name,
      email: row.email,
      currency: row.currency,
      timezone: row.timezone,
    };
    req.authToken = {
      jti: payload.jti,
      exp: payload.exp,
      ver: tokenVersion,
    };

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

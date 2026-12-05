import type { Response } from 'express';
import { parseCookieSecurityConfig } from '../config/env.ts';
import { verifyToken } from './auth.ts';
import {
  serializeAuthCookie,
  serializeClearAuthCookie,
  serializeClearCsrfCookie,
  serializeCsrfCookie,
} from './cookies.ts';
import { generateAuthenticatedCsrfToken } from './csrf.ts';

export interface IssuedJwtCookieMeta {
  jti: string;
  iat: number;
  exp: number;
  maxAgeSeconds: number;
}

/**
 * Extracts and validates JWT `jti`, `iat`, and `exp` claims and computes exact cookie `Max-Age = exp - iat`.
 */
export function computeJwtCookieMaxAgeSeconds(jwtToken: string): IssuedJwtCookieMeta {
  const payload = verifyToken(jwtToken);
  if (
    !payload ||
    !payload.jti ||
    typeof payload.iat !== 'number' ||
    !Number.isSafeInteger(payload.iat) ||
    typeof payload.exp !== 'number' ||
    !Number.isSafeInteger(payload.exp)
  ) {
    throw new Error('Cannot issue auth cookie from a token missing valid jti, iat, or exp claims.');
  }

  const maxAgeSeconds = payload.exp - payload.iat;
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1) {
    throw new Error('Computed auth cookie Max-Age (exp - iat) must be a positive safe integer.');
  }

  return {
    jti: payload.jti,
    iat: payload.iat,
    exp: payload.exp,
    maxAgeSeconds,
  };
}

/**
 * Issues the HttpOnly JWT session cookie and a freshly rotated session-bound CSRF cookie
 * with matching `Max-Age = exp - iat` and strict `Cache-Control: no-store`.
 */
export function issueSessionCookies(
  res: Response,
  jwtToken: string
): { csrfToken: string; maxAgeSeconds: number } {
  const cookieConfig = parseCookieSecurityConfig(process.env);
  const { jti, maxAgeSeconds } = computeJwtCookieMaxAgeSeconds(jwtToken);
  const csrfToken = generateAuthenticatedCsrfToken(jti);

  res.append(
    'Set-Cookie',
    serializeAuthCookie(jwtToken, {
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
      maxAgeSeconds,
    })
  );
  res.append(
    'Set-Cookie',
    serializeCsrfCookie(csrfToken, {
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
      maxAgeSeconds,
    })
  );
  res.setHeader('Cache-Control', 'no-store');

  return { csrfToken, maxAgeSeconds };
}

/**
 * Clears both the HttpOnly auth cookie and CSRF cookie using exact matching attributes (`Max-Age=0`).
 */
export function clearSessionCookies(res: Response): void {
  const cookieConfig = parseCookieSecurityConfig(process.env);
  res.append(
    'Set-Cookie',
    serializeClearAuthCookie({
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
    })
  );
  res.append(
    'Set-Cookie',
    serializeClearCsrfCookie({
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
    })
  );
  res.setHeader('Cache-Control', 'no-store');
}

/**
 * Sets strict no-store cache headers and emits the readable CSRF double-submit cookie for `GET /api/auth/csrf`.
 */
export function setCsrfEndpointCookie(
  res: Response,
  csrfToken: string,
  maxAgeSeconds?: number
): void {
  const cookieConfig = parseCookieSecurityConfig(process.env);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.append(
    'Set-Cookie',
    serializeCsrfCookie(csrfToken, {
      secure: cookieConfig.secure,
      sameSite: cookieConfig.sameSite,
      maxAgeSeconds,
    })
  );
}

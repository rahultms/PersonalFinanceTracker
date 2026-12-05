import type { Request, Response, NextFunction } from 'express';
import {
  originsMatchStrictly,
  parseAllowedOrigins,
  parseCookieSecurityConfig,
  parseOptionalAppOrigin,
  parseStrictOrigin,
  type ParsedOrigin,
} from '../config/env.ts';
import type { AuthRequest } from './auth.middleware.ts';
import { ApiError } from './error.middleware.ts';
import {
  DEV_AUTH_COOKIE_NAME,
  SECURE_AUTH_COOKIE_NAME,
  getCookieNames,
  getValidatedCookie,
} from '../utils/cookies.ts';
import {
  CSRF_HEADER_NAME,
  CSRF_MAX_TOKEN_LENGTH,
  constantTimeEqualCsrfToken,
  verifyAnonymousCsrfToken,
  verifyAuthenticatedCsrfToken,
} from '../utils/csrf.ts';

const SAFE_HTTP_METHODS = new Set<string>(['GET', 'HEAD', 'OPTIONS']);

export interface CsrfMiddlewareOptions {
  /** Override whether Secure (`__Host-`) cookie names are expected; defaults to validated env config. */
  secure?: boolean;
  /** Override configured allowed origins; defaults to `process.env.CORS_ALLOWED_ORIGINS`. */
  allowedOrigins?: string | string[];
  /** Whether to include canonical `APP_URL` as an allowed origin (defaults to true when allowedOrigins is omitted). */
  includeAppUrlOrigin?: boolean;
  /** Override NODE_ENV for isolated unit testing. */
  nodeEnv?: string;
  /** Override CSRF signing secret for isolated unit testing. */
  secret?: string;
}

function createCsrfInvalidError(): ApiError {
  return new ApiError(403, 'Invalid or missing CSRF token.', {
    code: 'CSRF_INVALID',
    expose: true,
  });
}

function isTrustedProxyPeer(req: Request): boolean {
  const trustProxySetting = req.app?.get?.('trust proxy');
  if (!trustProxySetting) {
    return false;
  }
  const trustProxyFn = req.app?.get?.('trust proxy fn');
  const remoteAddr = req.socket?.remoteAddress || '';
  if (typeof trustProxyFn === 'function' && remoteAddr) {
    return Boolean(trustProxyFn(remoteAddr, 0));
  }
  return false;
}

function resolveTargetOriginForCsrf(req: Request): ParsedOrigin | null {
  const proxyTrusted = isTrustedProxyPeer(req);
  const socketProtocol = (req.socket as any)?.encrypted ? 'https' : 'http';
  let protocol = socketProtocol;

  if (proxyTrusted) {
    const rawForwardedProto = req.headers['x-forwarded-proto'];
    if (typeof rawForwardedProto === 'string' && rawForwardedProto.trim()) {
      const candidateProto = rawForwardedProto.split(',')[0].trim().toLowerCase();
      if (candidateProto === 'http' || candidateProto === 'https') {
        protocol = candidateProto;
      } else {
        return null;
      }
    }
  }

  const rawHostHeader = proxyTrusted
    ? req.headers['x-forwarded-host'] || req.headers.host || ''
    : req.headers.host || '';

  if (Array.isArray(rawHostHeader)) {
    return null;
  }

  const host = String(rawHostHeader).split(',')[0].trim();
  if (!host || /[\s/?#@]/.test(host)) {
    return null;
  }

  return parseStrictOrigin(`${protocol}://${host}`);
}

function isLocalDevOrigin(parsed: ParsedOrigin, nodeEnv?: string): boolean {
  if ((nodeEnv ?? process.env.NODE_ENV) === 'production') {
    return false;
  }
  return (
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]'
  );
}

function isOriginPermitted(
  candidate: ParsedOrigin,
  req: Request,
  options?: CsrfMiddlewareOptions
): boolean {
  // 1. Strict same-origin match (protocol + hostname + effective port)
  const targetOrigin = resolveTargetOriginForCsrf(req);
  if (targetOrigin && originsMatchStrictly(candidate, targetOrigin)) {
    return true;
  }

  // 2. Exact match against validated configured CORS_ALLOWED_ORIGINS
  const rawAllowed =
    options?.allowedOrigins !== undefined
      ? options.allowedOrigins
      : process.env.CORS_ALLOWED_ORIGINS;
  const configuredAllowed = parseAllowedOrigins(rawAllowed)
    .map((originStr) => parseStrictOrigin(originStr))
    .filter((parsed): parsed is ParsedOrigin => parsed !== null);

  if (configuredAllowed.some((allowed) => originsMatchStrictly(candidate, allowed))) {
    return true;
  }

  // 3. Exact match against canonical APP_URL (when enabled)
  const shouldIncludeAppUrl =
    options?.includeAppUrlOrigin !== undefined
      ? options.includeAppUrlOrigin
      : options?.allowedOrigins === undefined;
  if (shouldIncludeAppUrl) {
    const appOrigin = parseOptionalAppOrigin(process.env.APP_URL);
    if (appOrigin && originsMatchStrictly(candidate, appOrigin)) {
      return true;
    }
  }

  // 4. Localhost origins strictly outside production
  if (isLocalDevOrigin(candidate, options?.nodeEnv)) {
    return true;
  }

  return false;
}

function extractStrictRefererOrigin(rawReferer: string | string[] | undefined): ParsedOrigin | null {
  if (typeof rawReferer !== 'string') return null;
  const trimmed = rawReferer.trim();
  if (!trimmed || /[\x00-\x1F\x7F]/.test(trimmed)) return null;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return null;
  }
  if (parsedUrl.username !== '' || parsedUrl.password !== '') {
    return null;
  }

  return parseStrictOrigin(parsedUrl.origin);
}

/**
 * Validates request origin for CSRF protection on state-changing HTTP methods:
 * - If `Origin` header is present: strictly parses and validates it (never falls back to `Referer` on failure).
 * - If `Origin` header is absent: requires a strictly valid and permitted `Referer` origin.
 * - Rejects requests where both `Origin` and `Referer` are absent, malformed, or untrusted.
 */
export function validateCsrfRequestOrigin(
  req: Request,
  options?: CsrfMiddlewareOptions
): boolean {
  const rawOrigin = req.headers.origin;

  if (rawOrigin !== undefined) {
    if (Array.isArray(rawOrigin) || typeof rawOrigin !== 'string') {
      return false;
    }
    const parsedOrigin = parseStrictOrigin(rawOrigin);
    if (!parsedOrigin) {
      return false;
    }
    return isOriginPermitted(parsedOrigin, req, options);
  }

  const parsedRefererOrigin = extractStrictRefererOrigin(req.headers.referer);
  if (!parsedRefererOrigin) {
    return false;
  }
  return isOriginPermitted(parsedRefererOrigin, req, options);
}

function extractDoubleSubmitTokens(
  req: Request,
  options?: CsrfMiddlewareOptions
): { cookieToken: string; headerToken: string } | null {
  let secure: boolean;
  try {
    secure =
      options?.secure !== undefined
        ? options.secure
        : parseCookieSecurityConfig(process.env).secure;
  } catch {
    return null;
  }

  const { csrf: csrfCookieName } = getCookieNames(secure);
  const cookieLookup = getValidatedCookie(req.headers.cookie, csrfCookieName);
  if (!cookieLookup.present || cookieLookup.invalid || !cookieLookup.value) {
    return null;
  }

  const rawHeader = req.headers[CSRF_HEADER_NAME];
  if (typeof rawHeader !== 'string') {
    return null;
  }
  const headerToken = rawHeader.trim();
  if (!headerToken || headerToken.length > CSRF_MAX_TOKEN_LENGTH) {
    return null;
  }

  if (!constantTimeEqualCsrfToken(cookieLookup.value, headerToken)) {
    return null;
  }

  return { cookieToken: cookieLookup.value, headerToken };
}

/**
 * Factory for pre-authentication CSRF middleware (login, register, password-reset, dev seed).
 *
 * - Safe methods (`GET`, `HEAD`, `OPTIONS`) pass through immediately.
 * - Does not require or assume `req.authToken` exists.
 * - Enforces strict Origin/Referer policy, double-submit cookie/header equality,
 *   and anonymous (`anon.`) HMAC verification.
 */
export function createPreAuthCsrfMiddleware(options?: CsrfMiddlewareOptions) {
  return function preAuthCsrfMiddleware(req: Request, _res: Response, next: NextFunction): void {
    const method = (req.method || '').toUpperCase();
    if (SAFE_HTTP_METHODS.has(method)) {
      return next();
    }

    if (!validateCsrfRequestOrigin(req, options)) {
      return next(createCsrfInvalidError());
    }

    const tokens = extractDoubleSubmitTokens(req, options);
    if (!tokens) {
      return next(createCsrfInvalidError());
    }

    if (!verifyAnonymousCsrfToken(tokens.headerToken, { secret: options?.secret })) {
      return next(createCsrfInvalidError());
    }

    return next();
  };
}

function isPureBearerFallbackAuthorized(req: AuthRequest): boolean {
  if (req.authSource !== 'bearer') {
    return false;
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return false;
  }

  let allowBearerFallback = false;
  try {
    allowBearerFallback = parseCookieSecurityConfig(process.env).allowBearerAuthFallback;
  } catch {
    return false;
  }
  if (!allowBearerFallback) {
    return false;
  }

  // Defense-in-depth: if ANY auth cookie is present on the request, never exempt from CSRF
  const secureCookie = getValidatedCookie(req.headers.cookie, SECURE_AUTH_COOKIE_NAME);
  const devCookie = getValidatedCookie(req.headers.cookie, DEV_AUTH_COOKIE_NAME);
  if (secureCookie.present || devCookie.present) {
    return false;
  }

  return true;
}

/**
 * Factory for authenticated CSRF middleware.
 * Must run ONLY AFTER `requireAuth` has verified the session JWT and populated `req.authToken.jti`.
 *
 * - Safe methods (`GET`, `HEAD`, `OPTIONS`) pass through immediately.
 * - Cookie-authenticated mutations (and any request with an auth cookie present) ALWAYS require
 *   Origin/Referer validation, double-submit equality, and `sess.` HMAC bound to `req.authToken.jti`.
 * - Pure non-cookie `Authorization: Bearer` requests are exempted ONLY when
 *   `ALLOW_BEARER_AUTH_FALLBACK=true` is explicitly configured and zero auth cookies are present.
 * - Fails closed if `req.authToken?.jti` is missing.
 */
export function createAuthenticatedCsrfMiddleware(options?: CsrfMiddlewareOptions) {
  return function authenticatedCsrfMiddleware(
    req: AuthRequest,
    _res: Response,
    next: NextFunction
  ): void {
    const method = (req.method || '').toUpperCase();
    if (SAFE_HTTP_METHODS.has(method)) {
      return next();
    }

    const jti = req.authToken?.jti;
    if (typeof jti !== 'string' || !jti.trim()) {
      return next(createCsrfInvalidError());
    }

    if (isPureBearerFallbackAuthorized(req)) {
      return next();
    }

    if (!validateCsrfRequestOrigin(req, options)) {
      return next(createCsrfInvalidError());
    }

    const tokens = extractDoubleSubmitTokens(req, options);
    if (!tokens) {
      return next(createCsrfInvalidError());
    }

    if (!verifyAuthenticatedCsrfToken(tokens.headerToken, jti, { secret: options?.secret })) {
      return next(createCsrfInvalidError());
    }

    return next();
  };
}

/** Default pre-authentication CSRF middleware (for public mutation endpoints in Step 3). */
export const requirePreAuthCsrf = createPreAuthCsrfMiddleware();

/** Default authenticated CSRF middleware (for session-protected mutation endpoints in Step 3). */
export const requireAuthenticatedCsrf = createAuthenticatedCsrfMiddleware();

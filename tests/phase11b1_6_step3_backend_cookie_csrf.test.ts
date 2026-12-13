import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp, type CreateAppOptions } from '../backend/src/app.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { generateToken, verifyToken } from '../backend/src/utils/auth.ts';
import {
  DEV_AUTH_COOKIE_NAME,
  DEV_CSRF_COOKIE_NAME,
  SECURE_AUTH_COOKIE_NAME,
  SECURE_CSRF_COOKIE_NAME,
  parseCookieHeader,
} from '../backend/src/utils/cookies.ts';
import {
  generateAnonymousCsrfToken,
  generateAuthenticatedCsrfToken,
  verifyAnonymousCsrfToken,
  verifyAuthenticatedCsrfToken,
} from '../backend/src/utils/csrf.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import {
  setOtpDeliveryProvider,
  resetOtpDeliveryProvider,
} from '../backend/src/services/password-reset.service.ts';

interface CapturedCookie {
  name: string;
  value: string;
  raw: string;
  attributes: string[];
}

function parseSetCookieHeaders(headers: Headers): Map<string, CapturedCookie> {
  const map = new Map<string, CapturedCookie>();
  const rawList =
    typeof (headers as any).getSetCookie === 'function'
      ? ((headers as any).getSetCookie() as string[])
      : headers.get('set-cookie')
        ? [headers.get('set-cookie') as string]
        : [];

  for (const raw of rawList) {
    const parts = raw.split(';').map((p) => p.trim());
    const first = parts[0] || '';
    const eqIdx = first.indexOf('=');
    if (eqIdx === -1) continue;
    const name = first.slice(0, eqIdx).trim();
    const value = first.slice(eqIdx + 1).trim();
    map.set(name, { name, value, raw, attributes: parts.slice(1) });
  }
  return map;
}

function hasCookieAttribute(cookie: CapturedCookie, expectedAttr: string): boolean {
  return cookie.attributes.some((attr) => attr.toLowerCase() === expectedAttr.toLowerCase());
}

function getCookieMaxAge(cookie: CapturedCookie): number | null {
  const found = cookie.attributes.find((attr) => attr.toLowerCase().startsWith('max-age='));
  if (!found) return null;
  return Number(found.split('=')[1]);
}

async function listenEphemeral(app: ReturnType<typeof createApp>): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as { port: number };
      resolve({ server: srv, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function closeServer(srv: http.Server | null): Promise<void> {
  if (!srv) return;
  await new Promise<void>((resolve) => srv.close(() => resolve()));
}

async function httpJson(
  baseUrl: string,
  reqPath: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = {
    ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(`${baseUrl}${reqPath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return {
    status: res.status,
    headers: res.headers,
    cookies: parseSetCookieHeaders(res.headers),
    json,
    text,
  };
}

describe('Phase 11B.1.6 Step 3: Backend Cookie & CSRF Integration', () => {
  const createdEmails: string[] = [];
  const touchedCooldownEmails: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const trackedEnvKeys = [
    'NODE_ENV',
    'AUTH_SECRET',
    'JWT_SECRET',
    'JWT_EXPIRES_IN',
    'AUTH_COOKIE_SECURE',
    'AUTH_COOKIE_SAMESITE',
    'CSRF_SECRET',
    'ALLOW_BEARER_AUTH_FALLBACK',
    'CORS_ALLOW_CREDENTIALS',
    'CORS_ALLOWED_ORIGINS',
    'ENABLE_DEMO_SEED',
    'DEMO_USER_PASSWORD',
    'DEMO_SEED_SECRET',
  ];

  const testSecret = 'phase11b16_step3_auth_secret_minimum_48_chars_secure_key';
  let devServer: http.Server | null = null;
  let devBaseUrl = '';

  function uniqueEmail(prefix: string): string {
    const email = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@p11b16-step3.local`;
    createdEmails.push(email);
    touchedCooldownEmails.push(email);
    return email;
  }

  function restoreEnv(): void {
    for (const key of trackedEnvKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    process.env.AUTH_SECRET = testSecret;
    process.env.NODE_ENV = 'test';
  }

  async function fetchAnonCsrf(baseUrl: string, secure = false) {
    const csrfRes = await httpJson(baseUrl, '/api/auth/csrf');
    assert.equal(csrfRes.status, 200);
    assert.equal(csrfRes.json.success, true);
    assert.equal(csrfRes.json.scope, 'anonymous');
    const csrfCookieName = secure ? SECURE_CSRF_COOKIE_NAME : DEV_CSRF_COOKIE_NAME;
    const cookie = csrfRes.cookies.get(csrfCookieName);
    assert.ok(cookie, `Expected ${csrfCookieName} cookie from GET /api/auth/csrf`);
    assert.equal(cookie.value, csrfRes.json.csrfToken);
    return {
      csrfToken: csrfRes.json.csrfToken as string,
      csrfCookieName,
      cookieHeader: `${csrfCookieName}=${cookie.value}`,
      res: csrfRes,
    };
  }

  async function registerCookieSession(
    baseUrl: string,
    email: string,
    password = 'StrongPassword123!',
    secure = false
  ) {
    const anon = await fetchAnonCsrf(baseUrl, secure);
    const reg = await httpJson(baseUrl, '/api/auth/register', {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Cookie: anon.cookieHeader,
        'X-CSRF-Token': anon.csrfToken,
      },
      body: { name: 'Step 3 User', email, password },
    });
    assert.equal(reg.status, 201, `Expected 201 register, got ${reg.status}: ${reg.text}`);
    const authName = secure ? SECURE_AUTH_COOKIE_NAME : DEV_AUTH_COOKIE_NAME;
    const csrfName = secure ? SECURE_CSRF_COOKIE_NAME : DEV_CSRF_COOKIE_NAME;
    const authCookie = reg.cookies.get(authName);
    const csrfCookie = reg.cookies.get(csrfName);
    assert.ok(authCookie, `Expected ${authName} cookie on register`);
    assert.ok(csrfCookie, `Expected ${csrfName} cookie on register`);
    return {
      user: reg.json.data.user,
      authName,
      csrfName,
      authToken: authCookie.value,
      csrfToken: csrfCookie.value,
      authCookie,
      csrfCookie,
      cookieHeader: `${authName}=${authCookie.value}; ${csrfName}=${csrfCookie.value}`,
      res: reg,
    };
  }

  before(async () => {
    for (const key of trackedEnvKeys) {
      savedEnv[key] = process.env[key];
    }
    restoreEnv();

    const dbReadyPromise = runMigrations();
    await dbReadyPromise;
    resetAllRateLimiters();

    const app = createApp({
      dbReadyPromise,
      isDbReady: () => true,
    });
    const started = await listenEphemeral(app);
    devServer = started.server;
    devBaseUrl = started.baseUrl;
  });

  afterEach(() => {
    restoreEnv();
    resetOtpDeliveryProvider();
    resetAllRateLimiters();
  });

  after(async () => {
    await closeServer(devServer);
    for (const key of trackedEnvKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    const client = await getRawPgClient();
    if (createdEmails.length > 0) {
      await client.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [createdEmails]);
    }
    if (touchedCooldownEmails.length > 0) {
      await client.query(`DELETE FROM password_reset_cooldowns WHERE email = ANY($1::text[])`, [
        touchedCooldownEmails,
      ]);
    }
  });

  it('1. GET /api/auth/csrf issues anonymous and session-scoped CSRF cookies with no-store headers and never exposes JWT', async () => {
    // 1a. Unauthenticated -> anonymous scope
    const anonRes = await httpJson(devBaseUrl, '/api/auth/csrf');
    assert.equal(anonRes.status, 200);
    assert.equal(anonRes.json.success, true);
    assert.equal(anonRes.json.scope, 'anonymous');
    assert.equal(verifyAnonymousCsrfToken(anonRes.json.csrfToken), true);
    assert.match(anonRes.headers.get('cache-control') || '', /no-store/i);
    assert.equal(anonRes.headers.get('pragma'), 'no-cache');

    const anonCookie = anonRes.cookies.get(DEV_CSRF_COOKIE_NAME);
    assert.ok(anonCookie);
    assert.equal(anonCookie.value, anonRes.json.csrfToken);
    assert.equal(hasCookieAttribute(anonCookie, 'HttpOnly'), false, 'CSRF cookie must be readable');
    assert.equal(hasCookieAttribute(anonCookie, 'Path=/'), true);
    assert.equal(
      anonCookie.attributes.some((a) => a.toLowerCase().startsWith('domain=')),
      false
    );

    // 1b. Authenticated cookie -> session-scoped CSRF bound to jti, never exposes JWT
    const email = uniqueEmail('csrf_endpoint');
    const session = await registerCookieSession(devBaseUrl, email);
    const decoded = verifyToken(session.authToken)!;
    assert.ok(decoded?.jti);

    const authCsrfRes = await httpJson(devBaseUrl, '/api/auth/csrf', {
      headers: { Cookie: `${DEV_AUTH_COOKIE_NAME}=${session.authToken}` },
    });
    assert.equal(authCsrfRes.status, 200);
    assert.equal(authCsrfRes.json.success, true);
    assert.equal(authCsrfRes.json.scope, 'authenticated');
    assert.equal(verifyAuthenticatedCsrfToken(authCsrfRes.json.csrfToken, decoded.jti), true);
    assert.equal(authCsrfRes.text.includes(session.authToken), false, 'Must never expose JWT');
    assert.match(authCsrfRes.headers.get('cache-control') || '', /no-store/i);

    // 1c. Invalid/tampered auth cookie or Bearer-only header falls back cleanly to anonymous scope
    const badCookieCsrf = await httpJson(devBaseUrl, '/api/auth/csrf', {
      headers: { Cookie: `${DEV_AUTH_COOKIE_NAME}=invalid.jwt.value` },
    });
    assert.equal(badCookieCsrf.status, 200);
    assert.equal(badCookieCsrf.json.scope, 'anonymous');

    const bearerOnlyCsrf = await httpJson(devBaseUrl, '/api/auth/csrf', {
      headers: { Authorization: `Bearer ${session.authToken}` },
    });
    assert.equal(bearerOnlyCsrf.status, 200);
    assert.equal(bearerOnlyCsrf.json.scope, 'anonymous');
  });

  it('2. Enforces cookie-first precedence, zero Bearer fallback when cookie exists, and explicit ALLOW_BEARER_AUTH_FALLBACK opt-in', async () => {
    const email = uniqueEmail('precedence');
    const session = await registerCookieSession(devBaseUrl, email);

    // 2a. Valid auth cookie authenticates GET /api/auth/me
    const cookieOk = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: { Cookie: `${DEV_AUTH_COOKIE_NAME}=${session.authToken}` },
    });
    assert.equal(cookieOk.status, 200);
    assert.equal(cookieOk.json.data.email, email);

    // 2b. Default ALLOW_BEARER_AUTH_FALLBACK=false rejects Bearer-only requests with 401
    const bearerBlockedDefault = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: { Authorization: `Bearer ${session.authToken}` },
    });
    assert.equal(bearerBlockedDefault.status, 401);

    // 2c. When ALLOW_BEARER_AUTH_FALLBACK=true, Bearer-only works ONLY when NO auth cookie is present
    process.env.ALLOW_BEARER_AUTH_FALLBACK = 'true';
    const bearerAllowed = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: { Authorization: `Bearer ${session.authToken}` },
    });
    assert.equal(bearerAllowed.status, 200);

    // 2d. Invalid, malformed, duplicate, or expired auth cookie + VALID Bearer header MUST return 401 (zero fallback!)
    const invalidCookieWithValidBearer = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: {
        Cookie: `${DEV_AUTH_COOKIE_NAME}=tampered.invalid.jwt`,
        Authorization: `Bearer ${session.authToken}`,
      },
    });
    assert.equal(invalidCookieWithValidBearer.status, 401);

    const expiredJwt = generateToken(
      { userId: session.user.id, email, tokenVersion: 1 },
      { expiresIn: '-10s' }
    );
    const expiredCookieWithValidBearer = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: {
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${expiredJwt}`,
        Authorization: `Bearer ${session.authToken}`,
      },
    });
    assert.equal(expiredCookieWithValidBearer.status, 401);

    const duplicateCookieWithValidBearer = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: {
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${session.authToken}; ${DEV_AUTH_COOKIE_NAME}=${session.authToken}`,
        Authorization: `Bearer ${session.authToken}`,
      },
    });
    assert.equal(duplicateCookieWithValidBearer.status, 401);

    // 2e. Valid auth cookie + valid Bearer header on a mutation WITHOUT CSRF MUST STILL FAIL with 403 CSRF_INVALID!
    const cookiePlusBearerNoCsrf = await httpJson(devBaseUrl, '/api/accounts', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${session.authToken}`,
        Authorization: `Bearer ${session.authToken}`,
      },
      body: { name: 'Should Fail Without CSRF', type: 'BANK', openingBalance: '100.00' },
    });
    assert.equal(cookiePlusBearerNoCsrf.status, 403);
    assert.equal(cookiePlusBearerNoCsrf.json.code, 'CSRF_INVALID');

    // 2f. Pure Bearer mutation (no auth cookie at all) works ONLY when ALLOW_BEARER_AUTH_FALLBACK=true
    const pureBearerMutation = await httpJson(devBaseUrl, '/api/accounts', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.authToken}`,
      },
      body: { name: 'Pure Bearer Opt-In Account', type: 'BANK', openingBalance: '500.00' },
    });
    assert.equal(pureBearerMutation.status, 201);

    // 2g. Revoked cookie + valid Bearer token for another active session MUST STILL return 401
    const anon = await fetchAnonCsrf(devBaseUrl);
    const login2 = await httpJson(devBaseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: anon.cookieHeader, 'X-CSRF-Token': anon.csrfToken },
      body: { email, password: 'StrongPassword123!' },
    });
    assert.equal(login2.status, 200);
    const activeToken2 = login2.cookies.get(DEV_AUTH_COOKIE_NAME)!.value;

    // Logout session 1
    const logout1 = await httpJson(devBaseUrl, '/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: session.cookieHeader,
        'X-CSRF-Token': session.csrfToken,
      },
    });
    assert.equal(logout1.status, 200);

    const revokedCookieWithValidBearer2 = await httpJson(devBaseUrl, '/api/auth/me', {
      headers: {
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${session.authToken}`,
        Authorization: `Bearer ${activeToken2}`,
      },
    });
    assert.equal(revokedCookieWithValidBearer2.status, 401);
  });

  it('3. Stops returning raw JWTs in JSON, matches cookie Max-Age to JWT exp - iat, rotates CSRF on login/change-password, and clears cookies on logout/logout-all/password-reset', async () => {
    process.env.JWT_EXPIRES_IN = '3600';
    const email = uniqueEmail('lifecycle');

    // 3a. Register: sets HttpOnly auth cookie + CSRF cookie, exact Max-Age = exp - iat, NO raw JWT in JSON
    const session1 = await registerCookieSession(devBaseUrl, email, 'InitialPass123!');
    assert.equal(session1.res.json.data.token, undefined, 'Register must not return raw JWT in JSON');
    assert.equal(session1.res.text.includes(session1.authToken), false, 'Register JSON must not contain JWT');
    assert.equal(hasCookieAttribute(session1.authCookie, 'HttpOnly'), true);
    assert.equal(hasCookieAttribute(session1.authCookie, 'Path=/'), true);
    assert.equal(hasCookieAttribute(session1.authCookie, 'SameSite=Lax'), true);
    assert.equal(
      session1.authCookie.attributes.some((a) => a.toLowerCase().startsWith('domain=')),
      false
    );

    const decoded1 = verifyToken(session1.authToken)!;
    assert.ok(decoded1.iat && decoded1.exp);
    assert.equal(getCookieMaxAge(session1.authCookie), decoded1.exp - decoded1.iat);
    assert.equal(getCookieMaxAge(session1.authCookie), 3600);
    assert.equal(verifyAuthenticatedCsrfToken(session1.csrfToken, decoded1.jti), true);

    // 3b. Login: sets fresh HttpOnly auth cookie + rotated session CSRF cookie, NO raw JWT in JSON
    const anon = await fetchAnonCsrf(devBaseUrl);
    const loginRes = await httpJson(devBaseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: anon.cookieHeader, 'X-CSRF-Token': anon.csrfToken },
      body: { email, password: 'InitialPass123!' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.data.token, undefined, 'Login must not return raw JWT in JSON');
    const loginAuthCookie = loginRes.cookies.get(DEV_AUTH_COOKIE_NAME)!;
    const loginCsrfCookie = loginRes.cookies.get(DEV_CSRF_COOKIE_NAME)!;
    assert.ok(loginAuthCookie && loginCsrfCookie);
    assert.equal(loginRes.text.includes(loginAuthCookie.value), false);
    const decoded2 = verifyToken(loginAuthCookie.value)!;
    assert.equal(getCookieMaxAge(loginAuthCookie), decoded2.exp - decoded2.iat);
    assert.notEqual(loginCsrfCookie.value, session1.csrfToken);
    assert.equal(verifyAuthenticatedCsrfToken(loginCsrfCookie.value, decoded2.jti), true);

    // 3c. Change password: rotates BOTH auth & CSRF cookies, invalidates old session and old CSRF, NO raw JWT in JSON
    const changeRes = await httpJson(devBaseUrl, '/api/auth/change-password', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${loginAuthCookie.value}; ${DEV_CSRF_COOKIE_NAME}=${loginCsrfCookie.value}`,
        'X-CSRF-Token': loginCsrfCookie.value,
      },
      body: { currentPassword: 'InitialPass123!', newPassword: 'RotatedPass456!' },
    });
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.json.data.token, undefined, 'change-password must not return raw JWT');
    const rotatedAuthCookie = changeRes.cookies.get(DEV_AUTH_COOKIE_NAME)!;
    const rotatedCsrfCookie = changeRes.cookies.get(DEV_CSRF_COOKIE_NAME)!;
    assert.ok(rotatedAuthCookie && rotatedCsrfCookie);
    assert.equal(changeRes.text.includes(rotatedAuthCookie.value), false);
    const decoded3 = verifyToken(rotatedAuthCookie.value)!;
    assert.equal(decoded3.ver, 2);
    assert.equal(getCookieMaxAge(rotatedAuthCookie), decoded3.exp - decoded3.iat);
    assert.equal(verifyAuthenticatedCsrfToken(rotatedCsrfCookie.value, decoded3.jti), true);

    // Old CSRF token rejected with new session cookie
    const oldCsrfWithNewSession = await httpJson(devBaseUrl, '/api/auth/profile', {
      method: 'PUT',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${rotatedAuthCookie.value}; ${DEV_CSRF_COOKIE_NAME}=${loginCsrfCookie.value}`,
        'X-CSRF-Token': loginCsrfCookie.value,
      },
      body: { name: 'Should Fail Old CSRF' },
    });
    assert.equal(oldCsrfWithNewSession.status, 403);
    assert.equal(oldCsrfWithNewSession.json.code, 'CSRF_INVALID');

    // New rotated session + new CSRF succeeds
    const validProfileUpdate = await httpJson(devBaseUrl, '/api/auth/profile', {
      method: 'PUT',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${rotatedAuthCookie.value}; ${DEV_CSRF_COOKIE_NAME}=${rotatedCsrfCookie.value}`,
        'X-CSRF-Token': rotatedCsrfCookie.value,
      },
      body: { name: 'Updated Profile Name' },
    });
    assert.equal(validProfileUpdate.status, 200);

    // 3d. Logout clears BOTH cookies with exact matching attributes and Max-Age=0
    const logoutRes = await httpJson(devBaseUrl, '/api/auth/logout', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${rotatedAuthCookie.value}; ${DEV_CSRF_COOKIE_NAME}=${rotatedCsrfCookie.value}`,
        'X-CSRF-Token': rotatedCsrfCookie.value,
      },
    });
    assert.equal(logoutRes.status, 200);
    const clearedAuth = logoutRes.cookies.get(DEV_AUTH_COOKIE_NAME)!;
    const clearedCsrf = logoutRes.cookies.get(DEV_CSRF_COOKIE_NAME)!;
    assert.ok(clearedAuth && clearedCsrf);
    assert.equal(clearedAuth.value, '');
    assert.equal(getCookieMaxAge(clearedAuth), 0);
    assert.equal(hasCookieAttribute(clearedAuth, 'HttpOnly'), true);
    assert.equal(hasCookieAttribute(clearedAuth, 'Path=/'), true);
    assert.equal(hasCookieAttribute(clearedAuth, 'SameSite=Lax'), true);
    assert.equal(clearedCsrf.value, '');
    assert.equal(getCookieMaxAge(clearedCsrf), 0);
    assert.equal(hasCookieAttribute(clearedCsrf, 'HttpOnly'), false);
    assert.equal(hasCookieAttribute(clearedCsrf, 'Path=/'), true);

    // 3e. Logout-all clears both cookies with matching attributes
    const anon2 = await fetchAnonCsrf(devBaseUrl);
    const loginForAll = await httpJson(devBaseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: anon2.cookieHeader, 'X-CSRF-Token': anon2.csrfToken },
      body: { email, password: 'RotatedPass456!' },
    });
    assert.equal(loginForAll.status, 200);
    const allAuth = loginForAll.cookies.get(DEV_AUTH_COOKIE_NAME)!.value;
    const allCsrf = loginForAll.cookies.get(DEV_CSRF_COOKIE_NAME)!.value;

    const logoutAllRes = await httpJson(devBaseUrl, '/api/auth/logout-all', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${allAuth}; ${DEV_CSRF_COOKIE_NAME}=${allCsrf}`,
        'X-CSRF-Token': allCsrf,
      },
    });
    assert.equal(logoutAllRes.status, 200);
    assert.equal(getCookieMaxAge(logoutAllRes.cookies.get(DEV_AUTH_COOKIE_NAME)!), 0);
    assert.equal(getCookieMaxAge(logoutAllRes.cookies.get(DEV_CSRF_COOKIE_NAME)!), 0);

    // 3f. Password reset confirm clears both auth & CSRF cookies
    const capturedOtps: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        capturedOtps.push(otp);
        return { delivered: true, provider: 'step3-test' };
      },
    });

    const resetAnon = await fetchAnonCsrf(devBaseUrl);
    const reqOtp = await httpJson(devBaseUrl, '/api/auth/password-reset/request', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: resetAnon.cookieHeader, 'X-CSRF-Token': resetAnon.csrfToken },
      body: { email },
    });
    assert.equal(reqOtp.status, 200);
    assert.equal(capturedOtps.length, 1);

    const verOtp = await httpJson(devBaseUrl, '/api/auth/password-reset/verify-otp', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: resetAnon.cookieHeader, 'X-CSRF-Token': resetAnon.csrfToken },
      body: { email, otp: capturedOtps[0] },
    });
    assert.equal(verOtp.status, 200);

    const confReset = await httpJson(devBaseUrl, '/api/auth/password-reset/confirm', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: resetAnon.cookieHeader, 'X-CSRF-Token': resetAnon.csrfToken },
      body: { email, resetToken: verOtp.json.data.resetToken, newPassword: 'ResetFinalPass789!' },
    });
    assert.equal(confReset.status, 200);
    assert.equal(getCookieMaxAge(confReset.cookies.get(DEV_AUTH_COOKIE_NAME)!), 0);
    assert.equal(getCookieMaxAge(confReset.cookies.get(DEV_CSRF_COOKIE_NAME)!), 0);
  });

  it('4. Enforces pre-auth CSRF BEFORE rate limiters on public mutations so forged cross-site POSTs cannot exhaust rate limits', async () => {
    const email = uniqueEmail('csrf_before_ratelimit');
    await registerCookieSession(devBaseUrl, email, 'ValidLoginPass123!');
    resetAllRateLimiters();

    // Send 15 forged login POSTs without CSRF -> all 15 must return 403 CSRF_INVALID (NOT 429)
    for (let i = 0; i < 15; i++) {
      const forged = await httpJson(devBaseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { Origin: devBaseUrl },
        body: { email, password: 'WrongPassword123!' },
      });
      assert.equal(forged.status, 403, `Attempt ${i} without CSRF must fail with 403`);
      assert.equal(forged.json.code, 'CSRF_INVALID');
    }

    // Legitimate user with valid anonymous CSRF can still log in immediately (bucket was NOT exhausted!)
    const anon = await fetchAnonCsrf(devBaseUrl);
    const legitimateLogin = await httpJson(devBaseUrl, '/api/auth/login', {
      method: 'POST',
      headers: { Origin: devBaseUrl, Cookie: anon.cookieHeader, 'X-CSRF-Token': anon.csrfToken },
      body: { email, password: 'ValidLoginPass123!' },
    });
    assert.equal(legitimateLogin.status, 200);

    // Session-scoped CSRF token is rejected on pre-auth endpoints
    const sessToken = legitimateLogin.cookies.get(DEV_CSRF_COOKIE_NAME)!.value;
    const wrongScopePreAuth = await httpJson(devBaseUrl, '/api/auth/password-reset/request', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_CSRF_COOKIE_NAME}=${sessToken}`,
        'X-CSRF-Token': sessToken,
      },
      body: { email },
    });
    assert.equal(wrongScopePreAuth.status, 403);
    assert.equal(wrongScopePreAuth.json.code, 'CSRF_INVALID');
  });

  it('5. Enforces authenticated CSRF across domain routers, rejects anonymous/cross-session CSRF, and exempts safe GET/HEAD/OPTIONS', async () => {
    const userA = await registerCookieSession(devBaseUrl, uniqueEmail('csrf_domain_a'));
    const userB = await registerCookieSession(devBaseUrl, uniqueEmail('csrf_domain_b'));
    const anonCsrf = generateAnonymousCsrfToken();

    // Safe GET & HEAD succeed with auth cookie alone (no CSRF token/header)
    for (const safePath of [
      '/api/accounts',
      '/api/assets',
      '/api/categories',
      '/api/transactions',
      '/api/liabilities',
      '/api/dashboard/summary',
      '/api/net-worth/summary',
      '/api/investments/accounts',
      '/api/investment-goals',
      '/api/notifications',
      '/api/tax/summary',
      '/api/corporate-actions',
      '/api/export/backup',
    ]) {
      const getRes = await httpJson(devBaseUrl, safePath, {
        headers: { Cookie: `${DEV_AUTH_COOKIE_NAME}=${userA.authToken}` },
      });
      assert.equal(getRes.status, 200, `Safe GET ${safePath} must succeed without CSRF`);
    }

    const headRes = await fetch(`${devBaseUrl}/api/accounts`, {
      method: 'HEAD',
      headers: { Cookie: `${DEV_AUTH_COOKIE_NAME}=${userA.authToken}` },
    });
    assert.equal(headRes.status, 200);

    // Authenticated mutations across domain routers MUST fail with 403 CSRF_INVALID when CSRF is missing
    const mutationSamples: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'POST', path: '/api/accounts', body: { name: 'Bank', type: 'BANK', openingBalance: '100' } },
      { method: 'POST', path: '/api/assets', body: { name: 'Gold', assetType: 'GOLD', purchaseValue: '100', currentValue: '100', purchaseDate: new Date().toISOString() } },
      { method: 'POST', path: '/api/categories', body: { name: 'TestCat', type: 'EXPENSE' } },
      { method: 'POST', path: '/api/transactions', body: { type: 'EXPENSE', amount: '10' } },
      { method: 'POST', path: '/api/liabilities', body: { name: 'Loan', type: 'PERSONAL_LOAN', principalAmount: '100', outstandingAmount: '100' } },
      { method: 'POST', path: '/api/investments/accounts', body: { name: 'Broker', accountType: 'BROKER', platform: 'Test' } },
      { method: 'POST', path: '/api/investment-goals', body: { name: 'Goal', goalType: 'HOME', targetAmount: '1000', targetDate: '2030-01-01' } },
      { method: 'POST', path: '/api/corporate-actions/validate', body: {} },
      { method: 'POST', path: '/api/import/preview', body: { format: 'JSON', rawData: '{}' } },
      { method: 'PATCH', path: '/api/notifications/read-all', body: {} },
      { method: 'PUT', path: '/api/auth/profile', body: { name: 'No CSRF' } },
      { method: 'POST', path: '/api/seed/demo-investments' },
      { method: 'POST', path: '/api/seed/reset-demo-investments' },
    ];

    for (const sample of mutationSamples) {
      const noCsrf = await httpJson(devBaseUrl, sample.path, {
        method: sample.method,
        headers: {
          Origin: devBaseUrl,
          Cookie: `${DEV_AUTH_COOKIE_NAME}=${userA.authToken}`,
        },
        body: sample.body,
      });
      assert.equal(
        noCsrf.status,
        403,
        `${sample.method} ${sample.path} without CSRF must return 403, got ${noCsrf.status}`
      );
      assert.equal(noCsrf.json.code, 'CSRF_INVALID');
    }

    // Anonymous CSRF token rejected on authenticated route
    const anonOnAuth = await httpJson(devBaseUrl, '/api/accounts', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${userA.authToken}; ${DEV_CSRF_COOKIE_NAME}=${anonCsrf}`,
        'X-CSRF-Token': anonCsrf,
      },
      body: { name: 'Anon CSRF Bank', type: 'BANK', openingBalance: '100' },
    });
    assert.equal(anonOnAuth.status, 403);
    assert.equal(anonOnAuth.json.code, 'CSRF_INVALID');

    // User B's valid session CSRF token rejected with User A's auth cookie (jti binding!)
    const crossSessionCsrf = await httpJson(devBaseUrl, '/api/accounts', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: `${DEV_AUTH_COOKIE_NAME}=${userA.authToken}; ${DEV_CSRF_COOKIE_NAME}=${userB.csrfToken}`,
        'X-CSRF-Token': userB.csrfToken,
      },
      body: { name: 'Cross Session CSRF', type: 'BANK', openingBalance: '100' },
    });
    assert.equal(crossSessionCsrf.status, 403);
    assert.equal(crossSessionCsrf.json.code, 'CSRF_INVALID');

    // Valid User A auth cookie + matching User A session CSRF + trusted Origin succeeds
    const validCreate = await httpJson(devBaseUrl, '/api/accounts', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: userA.cookieHeader,
        'X-CSRF-Token': userA.csrfToken,
      },
      body: { name: 'Valid Cookie+CSRF Bank', type: 'BANK', openingBalance: '2500.00' },
    });
    assert.equal(validCreate.status, 201);
  });

  it('6. Enforces production __Host- Secure cookies, credentialed CORS with X-CSRF-Token, and strict demo seed protections', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = testSecret;
    process.env.AUTH_COOKIE_SECURE = 'true';
    process.env.AUTH_COOKIE_SAMESITE = 'lax';
    process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.com';
    process.env.CORS_ALLOW_CREDENTIALS = 'true';
    process.env.ENABLE_DEMO_SEED = 'true';
    process.env.DEMO_USER_PASSWORD = 'ProdDemo!StrongPass#2026';
    const seedSecret = crypto.randomBytes(24).toString('hex');
    process.env.DEMO_SEED_SECRET = seedSecret;

    const prodApp = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
      }),
    });
    const started = await listenEphemeral(prodApp);

    try {
      // 6a. Credentialed CORS preflight allows X-CSRF-Token for exact allowed origin and blocks untrusted origin
      const allowedPreflight = await fetch(`${started.baseUrl}/api/accounts`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://app.example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, X-CSRF-Token',
        },
      });
      assert.equal(allowedPreflight.status, 204);
      assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'https://app.example.com');
      assert.equal(allowedPreflight.headers.get('access-control-allow-credentials'), 'true');
      assert.ok(
        allowedPreflight.headers.get('access-control-allow-headers')?.includes('X-CSRF-Token')
      );

      const blockedPreflight = await fetch(`${started.baseUrl}/api/accounts`, {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(blockedPreflight.status, 403);
      assert.equal(blockedPreflight.headers.get('access-control-allow-origin'), null);
      assert.equal(blockedPreflight.headers.get('access-control-allow-credentials'), null);

      // 6b. Production GET /api/auth/csrf emits __Host-pft_csrf with Secure + Path=/ + no Domain
      const prodCsrf = await httpJson(started.baseUrl, '/api/auth/csrf', {
        headers: { Origin: 'https://app.example.com' },
      });
      assert.equal(prodCsrf.status, 200);
      const hostCsrfCookie = prodCsrf.cookies.get(SECURE_CSRF_COOKIE_NAME);
      assert.ok(hostCsrfCookie, 'Production must emit __Host-pft_csrf');
      assert.equal(hasCookieAttribute(hostCsrfCookie, 'Secure'), true);
      assert.equal(hasCookieAttribute(hostCsrfCookie, 'Path=/'), true);
      assert.equal(hasCookieAttribute(hostCsrfCookie, 'HttpOnly'), false);

      // 6c. Production POST /api/seed/demo requires X-Demo-Seed-Secret, works for non-browser automation,
      // and NEVER issues authentication or CSRF cookies or raw JWTs
      const prodSeedNoSecret = await httpJson(started.baseUrl, '/api/seed/demo', {
        method: 'POST',
      });
      assert.equal(prodSeedNoSecret.status, 403);
      assert.equal(prodSeedNoSecret.cookies.size, 0);

      const prodSeedOk = await httpJson(started.baseUrl, '/api/seed/demo', {
        method: 'POST',
        headers: { 'X-Demo-Seed-Secret': seedSecret },
      });
      assert.equal(prodSeedOk.status, 200);
      assert.equal(prodSeedOk.json.data.seeded, true);
      assert.equal(prodSeedOk.json.data.token, undefined);
      assert.equal(
        prodSeedOk.cookies.size,
        0,
        'Production POST /api/seed/demo must NEVER issue authentication or CSRF cookies'
      );

      // 6d. Production login sets __Host-pft_session (HttpOnly; Secure; Path=/; no Domain) + __Host-pft_csrf
      const prodLogin = await httpJson(started.baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: {
          Origin: 'https://app.example.com',
          Cookie: `${SECURE_CSRF_COOKIE_NAME}=${hostCsrfCookie.value}`,
          'X-CSRF-Token': hostCsrfCookie.value,
        },
        body: { email: 'demo@financetracker.dev', password: 'ProdDemo!StrongPass#2026' },
      });
      assert.equal(prodLogin.status, 200);
      assert.equal(prodLogin.json.data.token, undefined);
      const hostAuthCookie = prodLogin.cookies.get(SECURE_AUTH_COOKIE_NAME);
      const hostSessCsrf = prodLogin.cookies.get(SECURE_CSRF_COOKIE_NAME);
      assert.ok(hostAuthCookie && hostSessCsrf);
      assert.equal(hasCookieAttribute(hostAuthCookie, 'HttpOnly'), true);
      assert.equal(hasCookieAttribute(hostAuthCookie, 'Secure'), true);
      assert.equal(hasCookieAttribute(hostAuthCookie, 'Path=/'), true);
      assert.equal(
        hostAuthCookie.attributes.some((a) => a.toLowerCase().startsWith('domain=')),
        false
      );

      // Unprefixed pft_session is rejected in production Secure mode
      const wrongPrefixRes = await httpJson(started.baseUrl, '/api/auth/me', {
        headers: { Cookie: `${DEV_AUTH_COOKIE_NAME}=${hostAuthCookie.value}` },
      });
      assert.equal(wrongPrefixRes.status, 401);

      // Proper __Host-pft_session works in production
      const rightPrefixRes = await httpJson(started.baseUrl, '/api/auth/me', {
        headers: { Cookie: `${SECURE_AUTH_COOKIE_NAME}=${hostAuthCookie.value}` },
      });
      assert.equal(rightPrefixRes.status, 200);

      // Production logout clears __Host-pft_session and __Host-pft_csrf with matching Secure attributes
      const prodLogout = await httpJson(started.baseUrl, '/api/auth/logout', {
        method: 'POST',
        headers: {
          Origin: 'https://app.example.com',
          Cookie: `${SECURE_AUTH_COOKIE_NAME}=${hostAuthCookie.value}; ${SECURE_CSRF_COOKIE_NAME}=${hostSessCsrf.value}`,
          'X-CSRF-Token': hostSessCsrf.value,
        },
      });
      assert.equal(prodLogout.status, 200);
      const clearedHostAuth = prodLogout.cookies.get(SECURE_AUTH_COOKIE_NAME)!;
      const clearedHostCsrf = prodLogout.cookies.get(SECURE_CSRF_COOKIE_NAME)!;
      assert.equal(getCookieMaxAge(clearedHostAuth), 0);
      assert.equal(hasCookieAttribute(clearedHostAuth, 'Secure'), true);
      assert.equal(hasCookieAttribute(clearedHostAuth, 'HttpOnly'), true);
      assert.equal(getCookieMaxAge(clearedHostCsrf), 0);
      assert.equal(hasCookieAttribute(clearedHostCsrf, 'Secure'), true);
      assert.equal(hasCookieAttribute(clearedHostCsrf, 'HttpOnly'), false);
    } finally {
      await closeServer(started.server);
    }

    // 6e. Dev POST /api/seed/demo requires pre-auth CSRF, is strictly seed-only, and NEVER issues cookies or tokens
    restoreEnv();
    const devSeedNoCsrf = await httpJson(devBaseUrl, '/api/seed/demo', {
      method: 'POST',
      headers: { Origin: devBaseUrl },
    });
    assert.equal(devSeedNoCsrf.status, 403);
    assert.equal(devSeedNoCsrf.json.code, 'CSRF_INVALID');

    const devAnon = await fetchAnonCsrf(devBaseUrl);
    const devSeedOk = await httpJson(devBaseUrl, '/api/seed/demo', {
      method: 'POST',
      headers: {
        Origin: devBaseUrl,
        Cookie: devAnon.cookieHeader,
        'X-CSRF-Token': devAnon.csrfToken,
      },
    });
    assert.equal(devSeedOk.status, 200);
    assert.equal(devSeedOk.json.data.seeded, true);
    assert.equal(devSeedOk.json.data.user, undefined);
    assert.equal(devSeedOk.json.data.token, undefined);
    assert.equal(devSeedOk.cookies.get(DEV_AUTH_COOKIE_NAME), undefined);
    assert.equal(devSeedOk.cookies.get(DEV_CSRF_COOKIE_NAME), undefined);
    assert.equal(devSeedOk.cookies.size, 0, 'Dev POST /api/seed/demo must NEVER issue session or CSRF cookies');
  });
});

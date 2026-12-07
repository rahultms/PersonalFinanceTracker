/**
 * Phase 11B.1.6 — Step 5: Final End-to-End Security Integration & Acceptance Suite
 *
 * Covers the remaining cross-layer integration and acceptance criteria:
 *  1. Complete continuous 12-step authentication lifecycle driven by the real frontend API client
 *     and AuthContext against the live Express backend (anonymous startup -> register -> /me ->
 *     domain mutations -> reload restoration -> logout -> re-login -> password change & rotation ->
 *     logout-all -> password reset -> expired/revoked/malformed/duplicate cookie rejection).
 *  2. Live HTTP enforcement audit across ALL 13 mounted domain routers (auth before CSRF, safe
 *     methods exempt, unsafe mutations require session-bound CSRF, file exports require auth,
 *     zero routes accidentally public).
 *  3. Production cookie attributes, Max-Age parity, no Domain attribute, exact allowlisted
 *     credentialed CORS + X-CSRF-Token preflight, untrusted origin rejection, and fail-fast
 *     rejection of wildcard CORS origins.
 */

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase11b1_6_step5_acceptance_jwt_secret_minimum_64_characters_long';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { generateToken, verifyToken } from '../backend/src/utils/auth.ts';
import {
  setOtpDeliveryProvider,
  resetOtpDeliveryProvider,
} from '../backend/src/services/password-reset.service.ts';
import {
  api,
  ApiRequestError,
  clearInMemoryCsrfToken,
  getInMemoryCsrfScope,
  getInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';
import {
  createAuthStateController,
  executeCredentialAuthAction,
  initializeAuthSession,
  executeLogoutSession,
} from '../frontend/src/context/AuthContext.tsx';

function getSetCookies(headers: Headers): string[] {
  return typeof (headers as any).getSetCookie === 'function'
    ? ((headers as any).getSetCookie() as string[])
    : headers.get('set-cookie')
      ? [headers.get('set-cookie')!]
      : [];
}

function parseSetCookieMap(headers: Headers): Map<string, { value: string; raw: string; attrs: string[] }> {
  const out = new Map<string, { value: string; raw: string; attrs: string[] }>();
  for (const raw of getSetCookies(headers)) {
    const parts = raw.split(';').map((p) => p.trim());
    const [pair, ...attrs] = parts;
    const eq = pair.indexOf('=');
    if (eq > 0) {
      out.set(pair.slice(0, eq).trim(), {
        value: pair.slice(eq + 1).trim(),
        raw,
        attrs,
      });
    }
  }
  return out;
}

describe('Phase 11B.1.6 — Step 5: Final End-to-End Security Integration & Acceptance', () => {
  let server: http.Server;
  let baseUrl: string;
  let originalFetch: typeof fetch;
  let originalWindow: any;
  let originalLocalStorage: any;
  let originalSessionStorage: any;

  let cookieJar: Map<string, string>;
  let localStorageStore: Map<string, string>;
  let storageWrites: Array<{ key: string; value: string }>;

  const uniqueEmail = (prefix: string) =>
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.com`;

  function installFrontendCookieJar() {
    cookieJar = new Map();
    localStorageStore = new Map([['pft-theme-preference', 'dark']]);
    storageWrites = [];

    const storageStub: Storage = {
      getItem: (k: string) => (localStorageStore.has(k) ? localStorageStore.get(k)! : null),
      setItem: (k: string, v: string) => {
        storageWrites.push({ key: k, value: String(v) });
        localStorageStore.set(k, String(v));
      },
      removeItem: (k: string) => {
        localStorageStore.delete(k);
      },
      clear: () => {
        localStorageStore.clear();
      },
      key: (idx: number) => Array.from(localStorageStore.keys())[idx] ?? null,
      get length() {
        return localStorageStore.size;
      },
    };

    (globalThis as any).localStorage = storageStub;
    (globalThis as any).sessionStorage = storageStub;
    (globalThis as any).window = {
      localStorage: storageStub,
      sessionStorage: storageStub,
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('/api/')) {
        assert.equal(init?.credentials, 'include', `Frontend call to ${url} must include credentials: 'include'`);
        const headers: Record<string, string> = {
          ...(init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
            ? (init.headers as Record<string, string>)
            : {}),
          Origin: baseUrl,
        };
        assert.equal(
          headers.Authorization ?? headers.authorization,
          undefined,
          `Frontend call to ${url} must never send Authorization header`
        );
        if (cookieJar.size > 0) {
          headers.Cookie = Array.from(cookieJar.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
        }

        const res = await originalFetch(`${baseUrl}${url}`, { ...init, headers });
        for (const [name, cookie] of parseSetCookieMap(res.headers).entries()) {
          if (!cookie.value || /Max-Age=0/i.test(cookie.raw)) {
            cookieJar.delete(name);
          } else {
            cookieJar.set(name, cookie.value);
          }
        }
        return res;
      }
      return originalFetch(input, init);
    }) as typeof fetch;
  }

  before(async () => {
    await runMigrations();
    const app = createApp({ isDbReady: () => true });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    originalFetch = globalThis.fetch;
    originalWindow = (globalThis as any).window;
    originalLocalStorage = (globalThis as any).localStorage;
    originalSessionStorage = (globalThis as any).sessionStorage;
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
    if (originalLocalStorage === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = originalLocalStorage;
    if (originalSessionStorage === undefined) delete (globalThis as any).sessionStorage;
    else (globalThis as any).sessionStorage = originalSessionStorage;
    resetOtpDeliveryProvider();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetAllRateLimiters();
    clearInMemoryCsrfToken();
    installFrontendCookieJar();
  });

  afterEach(() => {
    clearInMemoryCsrfToken();
    resetOtpDeliveryProvider();
  });

  it('1. Full 12-step continuous authentication lifecycle across frontend client and live Express backend', async () => {
    const email = uniqueEmail('step5_lifecycle');
    const initialPassword = 'InitialStrongPassword123!';
    const changedPassword = 'ChangedStrongPassword456!';
    const resetPassword = 'ResetStrongPassword789!';

    // Step 1 & 2: Anonymous startup -> GET /api/auth/csrf (anonymous) -> GET /api/auth/me (401)
    const startup = await initializeAuthSession({ force: true });
    assert.equal(startup.user, null);
    assert.equal(startup.authInitError, null);
    assert.equal(getInMemoryCsrfScope(), 'anonymous');
    assert.ok(getInMemoryCsrfToken()?.startsWith('anon.'));
    assert.ok(cookieJar.has('pft_csrf'));
    assert.equal(cookieJar.has('pft_session'), false);

    // Step 3 & 4: Registration with anonymous CSRF -> HttpOnly session cookie + AuthContext-committed authenticated CSRF
    const authController = createAuthStateController();
    authController.applyUnauthenticated();
    let reg!: Awaited<ReturnType<typeof api.auth.register>>;
    const regApplied = await executeCredentialAuthAction(authController, async () => {
      reg = await api.auth.register({
        name: 'Lifecycle User',
        email,
        password: initialPassword,
        currency: 'INR',
      });
      return reg;
    });
    assert.equal(regApplied, true);
    assert.equal(reg.user.email, email);
    assert.equal((reg as any).token, undefined);
    assert.ok(reg.csrfToken.startsWith('sess.'));
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.equal(getInMemoryCsrfToken(), reg.csrfToken);
    const firstSessionJwt = cookieJar.get('pft_session');
    assert.ok(firstSessionJwt && firstSessionJwt.split('.').length === 3);

    // Step 5: Authenticated GET /api/auth/me
    const me = await api.auth.me();
    assert.equal(me.id, reg.user.id);
    assert.equal(me.email, email);

    // Step 6: Authenticated domain mutations (create, update, delete)
    const acct = await api.accounts.create({
      name: 'Acceptance Checking',
      type: 'BANK',
      openingBalance: '2500',
      currency: 'INR',
    });
    assert.ok(acct.id);
    const updatedAcct = await api.accounts.update(acct.id, { name: 'Acceptance Checking Prime' });
    assert.equal(updatedAcct.name, 'Acceptance Checking Prime');
    await api.accounts.delete(acct.id);

    // Step 7: Simulated browser reload (in-memory CSRF cleared, browser cookie jar retained) -> session restored
    clearInMemoryCsrfToken();
    assert.equal(getInMemoryCsrfToken(), null);
    const reloaded = await initializeAuthSession({ force: true });
    assert.equal(reloaded.authInitError, null);
    assert.equal(reloaded.user?.email, email);
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.ok(getInMemoryCsrfToken()?.startsWith('sess.'));

    // Step 8a: Logout revokes token and clears cookies + local state
    let localCleared = false;
    const logoutRes = await executeLogoutSession('single', () => {
      localCleared = true;
    });
    assert.equal(logoutRes.success, true);
    assert.equal(logoutRes.localCleared, true);
    assert.equal(localCleared, true);
    assert.equal(getInMemoryCsrfToken(), null);
    assert.equal(cookieJar.has('pft_session'), false);
    assert.equal(cookieJar.has('pft_csrf'), false);

    // Revoked session cookie must return 401 even if replayed directly
    const replayedRevoked = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `pft_session=${firstSessionJwt}` },
    });
    assert.equal(replayedRevoked.status, 401);

    // Step 9: Login again after logout
    const loginRes = await api.auth.login({ email, password: initialPassword });
    assert.equal(loginRes.user.email, email);
    assert.equal((loginRes as any).token, undefined);
    assert.ok(loginRes.csrfToken.startsWith('sess.'));
    const preChangeSessionJwt = cookieJar.get('pft_session')!;
    const preChangeCsrf = loginRes.csrfToken;

    // Step 10: Password change rotates both HttpOnly session cookie and session CSRF
    const pwChange = await api.auth.changePassword({
      currentPassword: initialPassword,
      newPassword: changedPassword,
    });
    assert.ok(pwChange.csrfToken.startsWith('sess.'));
    assert.notEqual(pwChange.csrfToken, preChangeCsrf);
    assert.equal(getInMemoryCsrfToken(), pwChange.csrfToken);
    const postChangeSessionJwt = cookieJar.get('pft_session')!;
    assert.notEqual(postChangeSessionJwt, preChangeSessionJwt);

    // Old pre-change session cookie is invalidated immediately (token_version incremented)
    const oldAfterPwChange = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `pft_session=${preChangeSessionJwt}` },
    });
    assert.equal(oldAfterPwChange.status, 401);

    // Step 8b: Logout-all revokes active session and clears cookies
    const logoutAllRes = await executeLogoutSession('all');
    assert.equal(logoutAllRes.success, true);
    assert.equal(cookieJar.has('pft_session'), false);
    const oldAfterLogoutAll = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `pft_session=${postChangeSessionJwt}` },
    });
    assert.equal(oldAfterLogoutAll.status, 401);

    // Step 11: Password reset request -> OTP verify -> confirm -> login with new password
    const capturedOtps: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        capturedOtps.push(otp);
        return { delivered: true, provider: 'step5-acceptance' };
      },
    });
    const reqReset = await api.auth.requestPasswordReset(email);
    assert.equal(reqReset.deliveryConfigured, true);
    assert.equal(capturedOtps.length, 1);

    const verifyOtp = await api.auth.verifyPasswordResetOtp(email, capturedOtps[0]);
    assert.ok(verifyOtp.resetToken.length >= 64);

    const confirmReset = await api.auth.confirmPasswordReset({
      email,
      resetToken: verifyOtp.resetToken,
      newPassword: resetPassword,
    });
    assert.ok(confirmReset.message.toLowerCase().includes('reset successfully'));
    assert.equal(getInMemoryCsrfToken(), null);

    const reloginAfterReset = await api.auth.login({ email, password: resetPassword });
    assert.equal(reloginAfterReset.user.email, email);
    const validJwt = cookieJar.get('pft_session')!;

    // Step 12: Expired, malformed, and duplicate session cookies must all return 401 and NEVER fall back to Bearer
    const expiredJwt = generateToken(
      { userId: reg.user.id, email, tokenVersion: 999 },
      { expiresIn: 1 }
    );
    await new Promise((r) => setTimeout(r, 1100));

    const expiredRes = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: {
        Cookie: `pft_session=${expiredJwt}`,
        Authorization: `Bearer ${validJwt}`,
      },
    });
    assert.equal(expiredRes.status, 401, 'Expired auth cookie must return 401 and never fall back to Bearer');

    const malformedRes = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: {
        Cookie: 'pft_session=not.a.valid.jwt',
        Authorization: `Bearer ${validJwt}`,
      },
    });
    assert.equal(malformedRes.status, 401, 'Malformed auth cookie must return 401 and never fall back to Bearer');

    const duplicateRes = await originalFetch(`${baseUrl}/api/auth/me`, {
      headers: {
        Cookie: `pft_session=${validJwt}; pft_session=${validJwt}`,
        Authorization: `Bearer ${validJwt}`,
      },
    });
    assert.equal(duplicateRes.status, 401, 'Duplicate auth cookies must return 401 and never fall back to Bearer');

    // Zero browser storage writes occurred; unrelated theme preference intact
    assert.equal(storageWrites.length, 0);
    assert.equal(localStorageStore.get('pft-theme-preference'), 'dark');
  });

  it('2. Live route enforcement audit across all 13 mounted domain routers (auth before CSRF, safe exempt, unsafe protected)', async () => {
    const email = uniqueEmail('step5_13_routers');
    await api.auth.register({
      name: 'Domain Audit User',
      email,
      password: 'StrongPassword123!',
    });

    const sessionCookie = cookieJar.get('pft_session')!;
    const csrfCookie = cookieJar.get('pft_csrf')!;
    assert.ok(sessionCookie && csrfCookie.startsWith('sess.'));

    // Also fetch an anonymous CSRF token pair to verify anonymous tokens cannot authorize domain mutations
    const anonRes = await originalFetch(`${baseUrl}/api/auth/csrf`);
    const anonJson = (await anonRes.json()) as { csrfToken: string };
    const anonCsrf = anonJson.csrfToken;
    assert.ok(anonCsrf.startsWith('anon.'));

    // All 13 domain routers: safe GET endpoint + representative unsafe mutation endpoint (where mutations exist)
    const domainAuditTargets: Array<{
      name: string;
      getPath: string;
      mutation?: { method: string; path: string; body?: Record<string, unknown> };
    }> = [
      { name: 'accounts', getPath: '/api/accounts', mutation: { method: 'POST', path: '/api/accounts', body: {} } },
      { name: 'assets', getPath: '/api/assets', mutation: { method: 'POST', path: '/api/assets', body: {} } },
      { name: 'categories', getPath: '/api/categories', mutation: { method: 'POST', path: '/api/categories', body: {} } },
      { name: 'corporate-actions', getPath: '/api/corporate-actions', mutation: { method: 'POST', path: '/api/corporate-actions/validate', body: {} } },
      { name: 'dashboard', getPath: '/api/dashboard/summary' },
      { name: 'import-export (backup)', getPath: '/api/export/backup', mutation: { method: 'POST', path: '/api/import/preview', body: {} } },
      { name: 'import-export (transactions.csv)', getPath: '/api/export/transactions.csv' },
      { name: 'import-export (investments.csv)', getPath: '/api/export/investments.csv' },
      { name: 'investment-goals', getPath: '/api/investment-goals', mutation: { method: 'POST', path: '/api/investment-goals', body: {} } },
      { name: 'investments', getPath: '/api/investments/portfolio/summary', mutation: { method: 'POST', path: '/api/investments/accounts', body: {} } },
      { name: 'liabilities', getPath: '/api/liabilities', mutation: { method: 'POST', path: '/api/liabilities', body: {} } },
      { name: 'networth', getPath: '/api/net-worth/summary', mutation: { method: 'POST', path: '/api/net-worth/snapshot', body: {} } },
      { name: 'notifications', getPath: '/api/notifications', mutation: { method: 'POST', path: '/api/notifications/read-all', body: {} } },
      { name: 'tax', getPath: '/api/tax/years', mutation: { method: 'POST', path: '/api/tax/recalculate', body: {} } },
      { name: 'tax (export)', getPath: '/api/tax/export?financialYear=2025-26&format=json' },
      { name: 'transactions', getPath: '/api/transactions', mutation: { method: 'POST', path: '/api/transactions', body: {} } },
    ];

    for (const target of domainAuditTargets) {
      // 1. Unauthenticated GET must return 401 (no route accidentally public)
      const unauthGet = await originalFetch(`${baseUrl}${target.getPath}`);
      assert.equal(unauthGet.status, 401, `[${target.name}] Unauthenticated GET ${target.getPath} must return 401`);

      // 2. Authenticated GET without X-CSRF-Token must succeed (safe method exempt from CSRF)
      const authGet = await originalFetch(`${baseUrl}${target.getPath}`, {
        headers: { Cookie: `pft_session=${sessionCookie}` },
      });
      assert.equal(authGet.status, 200, `[${target.name}] Authenticated GET ${target.getPath} must succeed without CSRF`);

      if (target.mutation) {
        const { method, path, body } = target.mutation;

        // 3. Unauthenticated mutation (no cookie, no CSRF) must return 401 (proves requireAuth runs BEFORE CSRF)
        const unauthMut = await originalFetch(`${baseUrl}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json', Origin: baseUrl },
          body: JSON.stringify(body ?? {}),
        });
        assert.equal(
          unauthMut.status,
          401,
          `[${target.name}] Unauthenticated ${method} ${path} must return 401 (auth before CSRF)`
        );

        // 4. Authenticated mutation WITHOUT X-CSRF-Token must return 403 CSRF_INVALID
        const noCsrfMut = await originalFetch(`${baseUrl}${path}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: `pft_session=${sessionCookie}; pft_csrf=${csrfCookie}`,
          },
          body: JSON.stringify(body ?? {}),
        });
        assert.equal(
          noCsrfMut.status,
          403,
          `[${target.name}] Authenticated ${method} ${path} without CSRF must return 403`
        );
        const noCsrfJson = (await noCsrfMut.json()) as { code?: string };
        assert.equal(noCsrfJson.code, 'CSRF_INVALID');

        // 5. Authenticated mutation WITH anonymous CSRF token must return 403 CSRF_INVALID
        const anonCsrfMut = await originalFetch(`${baseUrl}${path}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: `pft_session=${sessionCookie}; pft_csrf=${anonCsrf}`,
            'X-CSRF-Token': anonCsrf,
          },
          body: JSON.stringify(body ?? {}),
        });
        assert.equal(
          anonCsrfMut.status,
          403,
          `[${target.name}] Authenticated ${method} ${path} with anonymous CSRF must return 403`
        );
      }
    }
  });

  it('3. Production cookie attributes, Max-Age parity, no Domain attribute, credentialed CORS allowlist, and wildcard rejection', async () => {
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      DATABASE_URL: process.env.DATABASE_URL,
      AUTH_SECRET: process.env.AUTH_SECRET,
      AUTH_COOKIE_SECURE: process.env.AUTH_COOKIE_SECURE,
      AUTH_COOKIE_SAMESITE: process.env.AUTH_COOKIE_SAMESITE,
      CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
      CORS_ALLOW_CREDENTIALS: process.env.CORS_ALLOW_CREDENTIALS,
      JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN,
      TRUST_PROXY: process.env.TRUST_PROXY,
    };

    let prodServer: http.Server | null = null;
    try {
      process.env.NODE_ENV = 'production';
      process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/pft_prod_check';
      process.env.AUTH_SECRET = 'prod_acceptance_strong_secret_at_least_64_characters_long_1234567890';
      process.env.AUTH_COOKIE_SECURE = 'true';
      process.env.AUTH_COOKIE_SAMESITE = 'lax';
      process.env.CORS_ALLOW_CREDENTIALS = 'true';
      process.env.JWT_EXPIRES_IN = '2h';
      process.env.TRUST_PROXY = '1';

      // 3a. Wildcard origin '*' must fail fast at startup and never combine with credentials
      process.env.CORS_ALLOWED_ORIGINS = '*';
      assert.throws(
        () => createApp({ isDbReady: () => true }),
        /wildcard|origin/i,
        'Wildcard CORS origin must be rejected at startup'
      );

      // 3b. Valid exact production allowlist
      const allowedOrigin = 'https://app.example.com';
      const untrustedOrigin = 'https://evil.example.net';
      process.env.CORS_ALLOWED_ORIGINS = allowedOrigin;

      const prodApp = createApp({ isDbReady: () => true });
      prodServer = http.createServer(prodApp);
      await new Promise<void>((resolve) => prodServer!.listen(0, '127.0.0.1', resolve));
      const prodPort = (prodServer.address() as AddressInfo).port;
      const prodBase = `http://127.0.0.1:${prodPort}`;

      // Exact allowlisted origin preflight OPTIONS
      const allowedPreflight = await originalFetch(`${prodBase}/api/auth/login`, {
        method: 'OPTIONS',
        headers: {
          Origin: allowedOrigin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Content-Type, X-CSRF-Token',
          'X-Forwarded-Proto': 'https',
        },
      });
      assert.equal(allowedPreflight.status, 204);
      assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), allowedOrigin);
      assert.equal(allowedPreflight.headers.get('access-control-allow-credentials'), 'true');
      assert.equal(allowedPreflight.headers.get('vary'), 'Origin');
      assert.ok(allowedPreflight.headers.get('access-control-allow-headers')?.includes('X-CSRF-Token'));

      // Untrusted origin must receive 403 and zero permissive CORS headers
      const blockedPreflight = await originalFetch(`${prodBase}/api/auth/login`, {
        method: 'OPTIONS',
        headers: {
          Origin: untrustedOrigin,
          'X-Forwarded-Proto': 'https',
        },
      });
      assert.equal(blockedPreflight.status, 403);
      assert.equal(blockedPreflight.headers.get('access-control-allow-origin'), null);
      assert.equal(blockedPreflight.headers.get('access-control-allow-credentials'), null);
      assert.equal(blockedPreflight.headers.get('access-control-allow-headers'), null);

      // Production cookie issuance attributes + Max-Age parity + no Domain attribute + logout clearing
      const csrfRes = await originalFetch(`${prodBase}/api/auth/csrf`, {
        headers: { Origin: allowedOrigin, 'X-Forwarded-Proto': 'https' },
      });
      assert.equal(csrfRes.status, 200);
      assert.equal(csrfRes.headers.get('access-control-allow-origin'), allowedOrigin);
      assert.equal(csrfRes.headers.get('access-control-allow-credentials'), 'true');
      const csrfCookies = parseSetCookieMap(csrfRes.headers);
      const anonCookie = csrfCookies.get('__Host-pft_csrf');
      assert.ok(anonCookie, 'Production CSRF cookie must use __Host-pft_csrf prefix');
      assert.equal(anonCookie.attrs.some((a) => /^HttpOnly$/i.test(a)), false, 'CSRF cookie must be browser-readable');
      assert.equal(anonCookie.attrs.some((a) => /^Secure$/i.test(a)), true);
      assert.equal(anonCookie.attrs.some((a) => /^Path=\/$/i.test(a)), true);
      assert.equal(anonCookie.attrs.some((a) => /^SameSite=Lax$/i.test(a)), true);
      assert.equal(anonCookie.attrs.some((a) => /^Domain=/i.test(a)), false, 'Must never set Domain attribute');

      const prodEmail = uniqueEmail('step5_prod_cookies');
      const regRes = await originalFetch(`${prodBase}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: allowedOrigin,
          'X-Forwarded-Proto': 'https',
          Cookie: `__Host-pft_csrf=${anonCookie.value}`,
          'X-CSRF-Token': anonCookie.value,
        },
        body: JSON.stringify({ name: 'Prod Cookie User', email: prodEmail, password: 'StrongPassword123!' }),
      });
      assert.equal(regRes.status, 201);
      const regJson = (await regRes.json()) as any;
      assert.equal(regJson.data.token, undefined, 'Must never expose raw JWT in JSON');

      const regCookies = parseSetCookieMap(regRes.headers);
      const authCookie = regCookies.get('__Host-pft_session');
      const sessCsrfCookie = regCookies.get('__Host-pft_csrf');
      assert.ok(authCookie && sessCsrfCookie);

      // Verify HttpOnly, Secure, Path=/, SameSite=Lax, no Domain, and Max-Age matching JWT exp - iat (7200s for 2h)
      assert.equal(authCookie.attrs.some((a) => /^HttpOnly$/i.test(a)), true);
      assert.equal(authCookie.attrs.some((a) => /^Secure$/i.test(a)), true);
      assert.equal(authCookie.attrs.some((a) => /^Path=\/$/i.test(a)), true);
      assert.equal(authCookie.attrs.some((a) => /^SameSite=Lax$/i.test(a)), true);
      assert.equal(authCookie.attrs.some((a) => /^Domain=/i.test(a)), false);

      const decodedJwt = verifyToken(authCookie.value);
      const jwtLifetimeSeconds = decodedJwt.exp! - decodedJwt.iat!;
      assert.equal(jwtLifetimeSeconds, 7200);
      const maxAgeAttr = authCookie.attrs.find((a) => /^Max-Age=/i.test(a));
      assert.ok(maxAgeAttr);
      const cookieMaxAge = Number(maxAgeAttr.split('=')[1]);
      assert.ok(
        Math.abs(cookieMaxAge - jwtLifetimeSeconds) <= 2,
        `Cookie Max-Age (${cookieMaxAge}) must match JWT lifetime (${jwtLifetimeSeconds})`
      );

      // Logout clears both __Host- cookies with Max-Age=0 and matching Secure/Path/SameSite attributes
      const logoutRes = await originalFetch(`${prodBase}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: allowedOrigin,
          'X-Forwarded-Proto': 'https',
          Cookie: `__Host-pft_session=${authCookie.value}; __Host-pft_csrf=${sessCsrfCookie.value}`,
          'X-CSRF-Token': sessCsrfCookie.value,
        },
      });
      assert.equal(logoutRes.status, 200);
      const clearedCookies = parseSetCookieMap(logoutRes.headers);
      for (const name of ['__Host-pft_session', '__Host-pft_csrf']) {
        const cleared = clearedCookies.get(name);
        assert.ok(cleared, `Logout must clear ${name}`);
        assert.equal(cleared.attrs.some((a) => /^Max-Age=0$/i.test(a)), true);
        assert.equal(cleared.attrs.some((a) => /^Secure$/i.test(a)), true);
        assert.equal(cleared.attrs.some((a) => /^Path=\/$/i.test(a)), true);
        assert.equal(cleared.attrs.some((a) => /^SameSite=Lax$/i.test(a)), true);
        assert.equal(cleared.attrs.some((a) => /^Domain=/i.test(a)), false);
      }
    } finally {
      if (prodServer) {
        await new Promise<void>((resolve) => prodServer!.close(() => resolve()));
      }
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) delete process.env[key];
        else process.env[key] = val;
      }
    }
  });
});

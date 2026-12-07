/**
 * Phase 11B.1.6 — Step 4: Frontend Cookie Authentication & CSRF Cutover Tests
 *
 * Verifies the migrated frontend API client and AuthContext against the live Express backend
 * (using a browser-faithful cookie jar over Node fetch) as well as targeted edge cases:
 *  - All API requests include `credentials: 'include'` and NEVER send `Authorization: Bearer`.
 *  - State-changing requests (POST, PUT, PATCH, DELETE) send `X-CSRF-Token`;
 *    safe methods (GET, HEAD, OPTIONS) do NOT send `X-CSRF-Token`.
 *  - Anonymous CSRF bootstrap precedes register/login/password-reset/demo login.
 *  - Login, registration, and demo login replace anonymous CSRF with session-bound CSRF in memory
 *    and never persist JWTs in localStorage/sessionStorage.
 *  - Page-reload session restoration calls GET /api/auth/csrf -> GET /api/auth/me with deduplication,
 *    and handles CSRF bootstrap failure explicitly without falsely marking authenticated.
 *  - Invalid/expired sessions (401) clear auth state cleanly without looping or retrying mutations.
 *  - Logout and logout-all send credentials + session CSRF and clear frontend auth & CSRF state.
 *  - Password change rotates session CSRF token in memory without logging out on wrong current password.
 *  - Password reset flows use anonymous CSRF and preserve ApiRequestError + retryAfterSeconds.
 *  - Bounded single retry on stale CSRF (403 CSRF_INVALID) without infinite loops.
 *  - Legacy `finance_tracker_jwt_token` scrub leaves unrelated localStorage keys intact.
 *  - Static audit across frontend/src confirms zero Bearer auth or JWT storage remains.
 */

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase11b1_6_step4_test_jwt_secret_minimum_64_characters_long_1234';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import {
  setOtpDeliveryProvider,
  resetOtpDeliveryProvider,
} from '../backend/src/services/password-reset.service.ts';
import {
  api,
  ApiRequestError,
  bootstrapCsrfToken,
  clearInMemoryCsrfToken,
  clearLegacyStoredJwt,
  getInMemoryCsrfScope,
  getInMemoryCsrfToken,
  setInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';
import {
  createAuthStateController,
  executeCredentialAuthAction,
  initializeAuthSession,
  executeLogoutSession,
} from '../frontend/src/context/AuthContext.tsx';
import {
  handleSignOutAction,
  LOGOUT_FAILURE_TOAST_MESSAGE,
} from '../frontend/src/components/layout/Header.tsx';
import { getSafeErrorMessage } from '../frontend/src/utils/runtimeEnv.ts';

interface RecordedFetchCall {
  url: string;
  method: string;
  credentials?: RequestCredentials;
  headers: Record<string, string>;
  status: number;
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      out[k.toLowerCase()] = v;
    });
  } else if (Array.isArray(headers)) {
    for (const [k, v] of headers) {
      out[k.toLowerCase()] = v;
    }
  } else {
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) out[k.toLowerCase()] = String(v);
    }
  }
  return out;
}

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const writes: Array<{ key: string; value: string }> = [];
  const removals: string[] = [];

  return {
    store,
    writes,
    removals,
    storage: {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => {
        writes.push({ key, value: String(value) });
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        removals.push(key);
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      get length() {
        return store.size;
      },
    } as Storage,
  };
}

function walkFiles(dir: string, exts = ['.ts', '.tsx']): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe('Phase 11B.1.6 — Step 4: Frontend Cookie Authentication & CSRF Cutover', () => {
  let server: http.Server;
  let baseUrl: string;
  let originalFetch: typeof fetch;
  let originalWindow: any;
  let originalLocalStorage: any;
  let originalSessionStorage: any;

  let cookieJar: Map<string, string>;
  let recordedCalls: RecordedFetchCall[];
  let unauthorizedEvents: number;
  let localStorageMock: ReturnType<typeof createMemoryStorage>;
  let sessionStorageMock: ReturnType<typeof createMemoryStorage>;

  const uniqueEmail = (prefix: string) =>
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.com`;

  function installBrowserEnvironment(initialLocalStorage: Record<string, string> = {}) {
    cookieJar = new Map();
    recordedCalls = [];
    unauthorizedEvents = 0;
    localStorageMock = createMemoryStorage(initialLocalStorage);
    sessionStorageMock = createMemoryStorage();

    (globalThis as any).localStorage = localStorageMock.storage;
    (globalThis as any).sessionStorage = sessionStorageMock.storage;
    (globalThis as any).window = {
      localStorage: localStorageMock.storage,
      sessionStorage: sessionStorageMock.storage,
      dispatchEvent: (event: Event) => {
        if (event?.type === 'auth_unauthorized') {
          unauthorizedEvents += 1;
        }
        return true;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      const lowerHeaders = normalizeHeaders(init?.headers);

      if (url.startsWith('/api/')) {
        const forwardedHeaders: Record<string, string> = {
          ...(init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
            ? (init.headers as Record<string, string>)
            : {}),
          Origin: baseUrl,
        };
        if (init?.credentials === 'include' && cookieJar.size > 0) {
          forwardedHeaders.Cookie = Array.from(cookieJar.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
        }

        const res = await originalFetch(`${baseUrl}${url}`, {
          ...init,
          headers: forwardedHeaders,
        });

        recordedCalls.push({
          url,
          method,
          credentials: init?.credentials,
          headers: lowerHeaders,
          status: res.status,
        });

        const setCookies: string[] =
          typeof (res.headers as any).getSetCookie === 'function'
            ? (res.headers as any).getSetCookie()
            : res.headers.get('set-cookie')
              ? [res.headers.get('set-cookie')!]
              : [];

        for (const raw of setCookies) {
          const pair = raw.split(';')[0];
          const eq = pair.indexOf('=');
          if (eq > 0) {
            const name = pair.slice(0, eq).trim();
            const value = pair.slice(eq + 1).trim();
            if (!value || /Max-Age=0/i.test(raw)) {
              cookieJar.delete(name);
            } else {
              cookieJar.set(name, value);
            }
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
    installBrowserEnvironment({
      'pft-theme-preference': 'dark',
      finance_tracker_jwt_token: 'legacy.jwt.should-be-removed',
    });
  });

  afterEach(() => {
    clearInMemoryCsrfToken();
    resetOtpDeliveryProvider();
  });

  it('1. Legacy JWT cleanup removes only finance_tracker_jwt_token and preserves unrelated localStorage keys', () => {
    assert.equal(localStorageMock.store.get('finance_tracker_jwt_token'), 'legacy.jwt.should-be-removed');
    assert.equal(localStorageMock.store.get('pft-theme-preference'), 'dark');

    clearLegacyStoredJwt();

    assert.equal(localStorageMock.store.has('finance_tracker_jwt_token'), false);
    assert.equal(localStorageMock.store.get('pft-theme-preference'), 'dark');
    assert.deepEqual(localStorageMock.removals, ['finance_tracker_jwt_token']);
    assert.equal(localStorageMock.writes.length, 0);
  });

  it('2. Registration & login bootstrap anonymous CSRF, upgrade to session CSRF, send credentials: include, never send Bearer, and store zero tokens in Web Storage', async () => {
    const email = uniqueEmail('step4_reg_login');
    const password = 'StrongPassword123!';

    const authController = createAuthStateController();
    authController.applyUnauthenticated();

    // Register bootstraps anonymous CSRF automatically then calls POST /api/auth/register;
    // AuthContext commits the rotated authenticated CSRF token for the active generation.
    let regResult!: Awaited<ReturnType<typeof api.auth.register>>;
    const regApplied = await executeCredentialAuthAction(authController, async () => {
      regResult = await api.auth.register({
        name: 'Step 4 User',
        email,
        password,
        currency: 'INR',
      });
      return regResult;
    });

    assert.equal(regApplied, true);
    assert.equal(regResult.user.email, email);
    assert.ok(regResult.csrfToken.startsWith('sess.'), 'Register must return session-bound CSRF token');
    assert.equal((regResult as any).token, undefined, 'Register must never return raw JWT');
    assert.equal(getInMemoryCsrfToken(), regResult.csrfToken);
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.ok(cookieJar.has('pft_session'), 'HttpOnly session cookie must be set');
    assert.ok(cookieJar.has('pft_csrf'), 'CSRF cookie must be set');

    // Verify call sequence & headers: GET /api/auth/csrf (no X-CSRF-Token) -> POST /api/auth/register (anon X-CSRF-Token)
    assert.equal(recordedCalls[0].url, '/api/auth/csrf');
    assert.equal(recordedCalls[0].method, 'GET');
    assert.equal(recordedCalls[0].credentials, 'include');
    assert.equal(recordedCalls[0].headers['x-csrf-token'], undefined);
    assert.equal(recordedCalls[0].headers['authorization'], undefined);

    assert.equal(recordedCalls[1].url, '/api/auth/register');
    assert.equal(recordedCalls[1].method, 'POST');
    assert.equal(recordedCalls[1].credentials, 'include');
    assert.ok(recordedCalls[1].headers['x-csrf-token']?.startsWith('anon.'));
    assert.equal(recordedCalls[1].headers['authorization'], undefined);

    // Logout clears session cookie & in-memory CSRF token
    await api.auth.logout();
    assert.equal(getInMemoryCsrfToken(), null);
    assert.equal(getInMemoryCsrfScope(), null);
    assert.equal(cookieJar.has('pft_session'), false);

    // Login bootstraps fresh anonymous CSRF then AuthContext upgrades to session CSRF
    recordedCalls = [];
    let loginResult!: Awaited<ReturnType<typeof api.auth.login>>;
    const loginApplied = await executeCredentialAuthAction(authController, async () => {
      loginResult = await api.auth.login({ email, password });
      return loginResult;
    });
    assert.equal(loginApplied, true);
    assert.equal(loginResult.user.email, email);
    assert.ok(loginResult.csrfToken.startsWith('sess.'));
    assert.equal((loginResult as any).token, undefined);
    assert.equal(getInMemoryCsrfToken(), loginResult.csrfToken);
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.equal(recordedCalls[0].url, '/api/auth/csrf');
    assert.equal(recordedCalls[1].url, '/api/auth/login');
    assert.ok(recordedCalls[1].headers['x-csrf-token']?.startsWith('anon.'));

    // Zero writes to localStorage or sessionStorage across register/logout/login
    assert.equal(localStorageMock.writes.length, 0);
    assert.equal(sessionStorageMock.writes.length, 0);
    assert.equal(localStorageMock.store.get('pft-theme-preference'), 'dark');
  });

  it('3. Safe methods (GET) never send X-CSRF-Token; state-changing requests (POST/PUT/DELETE) send session X-CSRF-Token; exports use credentials: include without Bearer', async () => {
    const email = uniqueEmail('step4_methods');
    await api.auth.register({
      name: 'Methods User',
      email,
      password: 'StrongPassword123!',
    });

    recordedCalls = [];

    // Safe GET requests
    const accounts = await api.accounts.getAll();
    assert.ok(Array.isArray(accounts));
    const me = await api.auth.me();
    assert.equal(me.email, email);

    // Export GET request
    const taxBlob = await api.tax.exportReport('2025-26', 'json');
    assert.ok(taxBlob instanceof Blob);

    // Mutating POST, PUT, DELETE requests
    const created = await api.accounts.create({
      name: 'Step 4 Checking',
      type: 'BANK',
      openingBalance: '1500',
      currency: 'INR',
    });
    assert.ok(created.id);

    const updated = await api.accounts.update(created.id, { name: 'Step 4 Checking Updated' });
    assert.equal(updated.name, 'Step 4 Checking Updated');

    await api.accounts.delete(created.id);

    // Verify every recorded call
    for (const call of recordedCalls) {
      assert.equal(call.credentials, 'include', `Missing credentials: 'include' on ${call.method} ${call.url}`);
      assert.equal(call.headers['authorization'], undefined, `Unexpected Authorization header on ${call.method} ${call.url}`);

      if (call.method === 'GET' || call.method === 'HEAD' || call.method === 'OPTIONS') {
        assert.equal(call.headers['x-csrf-token'], undefined, `Safe ${call.method} ${call.url} must NOT send X-CSRF-Token`);
      } else {
        assert.ok(
          call.headers['x-csrf-token']?.startsWith('sess.'),
          `Mutating ${call.method} ${call.url} must send session X-CSRF-Token`
        );
      }
    }
  });

  it('4. Page reload session restoration bootstraps CSRF then /api/auth/me, deduplicates concurrent StrictMode calls, and fails explicitly if CSRF bootstrap fails', async () => {
    const email = uniqueEmail('step4_reload');
    await api.auth.register({
      name: 'Reload User',
      email,
      password: 'StrongPassword123!',
    });

    // Simulate full page reload: in-memory CSRF state is lost, browser cookies persist in cookieJar
    clearInMemoryCsrfToken();
    recordedCalls = [];

    // Concurrent calls (simulating React StrictMode double-effect invocation)
    const [r1, r2] = await Promise.all([initializeAuthSession(), initializeAuthSession()]);
    assert.equal(r1.authInitError, null);
    assert.equal(r1.user?.email, email);
    assert.equal(r2.user?.email, email);
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.ok(getInMemoryCsrfToken()?.startsWith('sess.'));

    // Exactly ONE /api/auth/csrf and ONE /api/auth/me call occurred despite two concurrent callers
    const csrfCalls = recordedCalls.filter((c) => c.url === '/api/auth/csrf');
    const meCalls = recordedCalls.filter((c) => c.url === '/api/auth/me');
    assert.equal(csrfCalls.length, 1, 'StrictMode deduplication must issue only one GET /api/auth/csrf');
    assert.equal(meCalls.length, 1, 'StrictMode deduplication must issue only one GET /api/auth/me');
    assert.equal(localStorageMock.store.has('finance_tracker_jwt_token'), false);
    assert.equal(localStorageMock.store.get('pft-theme-preference'), 'dark');

    // Unauthenticated reload: clear cookies & memory, verify 401 on /api/auth/me cleanly yields user=null and preserves anon CSRF
    cookieJar.clear();
    clearInMemoryCsrfToken();
    recordedCalls = [];
    const unauthResult = await initializeAuthSession({ force: true });
    assert.equal(unauthResult.user, null);
    assert.equal(unauthResult.authInitError, null);
    assert.equal(getInMemoryCsrfScope(), 'anonymous');
    assert.ok(getInMemoryCsrfToken()?.startsWith('anon.'));
    assert.equal(unauthorizedEvents, 0, 'Initial unauthenticated /api/auth/me should not trigger unauthorized loop');

    // Explicit CSRF bootstrap failure: must never silently mark user authenticated
    const liveFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === '/api/auth/csrf') {
        return new Response(JSON.stringify({ success: false, error: 'CSRF service unavailable' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Should not call ${String(input)} after CSRF bootstrap failure`);
    }) as typeof fetch;

    try {
      clearInMemoryCsrfToken();
      const failedInit = await initializeAuthSession({ force: true });
      assert.equal(failedInit.user, null);
      assert.equal(failedInit.authInitError, getSafeErrorMessage('auth_init'));
      assert.ok(!failedInit.authInitError?.includes('CSRF service unavailable'));
      assert.equal(getInMemoryCsrfToken(), null);
    } finally {
      globalThis.fetch = liveFetch;
    }
  });

  it('5. Invalid/expired session (401) transitions to unauthenticated state cleanly without retrying or looping', async () => {
    const email = uniqueEmail('step4_401');
    const authController = createAuthStateController();
    authController.applyUnauthenticated();
    await executeCredentialAuthAction(authController, () =>
      api.auth.register({
        name: 'Expired Session User',
        email,
        password: 'StrongPassword123!',
      })
    );

    // Corrupt the HttpOnly session cookie to simulate an expired/tampered session
    cookieJar.set('pft_session', 'invalid.jwt.cookie');
    recordedCalls = [];
    unauthorizedEvents = 0;

    await assert.rejects(
      () => api.accounts.create({ name: 'Should Fail', type: 'BANK', openingBalance: '100' }),
      (err: any) => err instanceof ApiRequestError && err.status === 401
    );

    assert.equal(unauthorizedEvents, 1, '401 must dispatch auth_unauthorized once');
    assert.equal(getInMemoryCsrfToken(), null, '401 must clear authenticated in-memory CSRF token');
    const postCalls = recordedCalls.filter((c) => c.url === '/api/accounts');
    assert.equal(postCalls.length, 1, '401 must NEVER trigger retry loops');
  });

  it('6. Change password rotates session CSRF in memory and preserves session on wrong current password; logout-all revokes all sessions', async () => {
    const email = uniqueEmail('step4_pw_logout_all');
    const authController = createAuthStateController();
    authController.applyUnauthenticated();
    await executeCredentialAuthAction(authController, () =>
      api.auth.register({
        name: 'Password User',
        email,
        password: 'OldPassword123!',
      })
    );

    const beforeCsrf = getInMemoryCsrfToken();
    assert.ok(beforeCsrf?.startsWith('sess.'));

    // Wrong current password returns 401, but must NOT clear valid session or dispatch auth_unauthorized
    unauthorizedEvents = 0;
    await assert.rejects(
      () =>
        api.auth.changePassword({
          currentPassword: 'WrongPassword999!',
          newPassword: 'NewPassword456!',
        }),
      (err: any) => err instanceof ApiRequestError && err.status === 401
    );
    assert.equal(unauthorizedEvents, 0, 'Wrong current password must not log the active user out');
    assert.equal(getInMemoryCsrfToken(), beforeCsrf, 'Valid session CSRF token must remain intact');

    // Correct current password rotates both HttpOnly session cookie and session CSRF token
    const pwRes = await api.auth.changePassword({
      currentPassword: 'OldPassword123!',
      newPassword: 'NewPassword456!',
    });
    assert.ok(pwRes.csrfToken.startsWith('sess.'));
    assert.notEqual(pwRes.csrfToken, beforeCsrf, 'Change password must rotate CSRF token');
    assert.equal(getInMemoryCsrfToken(), pwRes.csrfToken);

    // Subsequent authenticated mutation works immediately with the newly rotated CSRF token
    const updatedProfile = await api.auth.updateProfile({ name: 'Password User Updated' });
    assert.equal(updatedProfile.name, 'Password User Updated');

    // Logout-all sends credentials + session CSRF and clears local CSRF & cookies
    recordedCalls = [];
    await api.auth.logoutAll();
    assert.equal(recordedCalls.length, 1);
    assert.equal(recordedCalls[0].url, '/api/auth/logout-all');
    assert.equal(recordedCalls[0].credentials, 'include');
    assert.equal(recordedCalls[0].headers['x-csrf-token'], pwRes.csrfToken);
    assert.equal(getInMemoryCsrfToken(), null);
    assert.equal(cookieJar.has('pft_session'), false);
  });

  it('7. Stale CSRF token (403 CSRF_INVALID) refreshes CSRF and retries at most once (bounded)', async () => {
    const email = uniqueEmail('step4_csrf_retry');
    await api.auth.register({
      name: 'Retry User',
      email,
      password: 'StrongPassword123!',
    });

    // Inject a mismatched in-memory CSRF token while cookie jar still holds the valid session cookie
    setInMemoryCsrfToken('sess.stale_mismatched_token', 'authenticated');
    recordedCalls = [];

    const created = await api.accounts.create({
      name: 'Recovered Account',
      type: 'BANK',
      openingBalance: '250',
    });
    assert.equal(created.name, 'Recovered Account');

    // Expect: POST /api/accounts (403) -> GET /api/auth/csrf (200) -> POST /api/accounts (201)
    assert.equal(recordedCalls.length, 3);
    assert.equal(recordedCalls[0].url, '/api/accounts');
    assert.equal(recordedCalls[0].status, 403);
    assert.equal(recordedCalls[1].url, '/api/auth/csrf');
    assert.equal(recordedCalls[1].status, 200);
    assert.equal(recordedCalls[2].url, '/api/accounts');
    assert.equal(recordedCalls[2].status, 201);

    // Bounded retry verification: if server persistently returns 403 CSRF_INVALID, stop after 1 retry (2 total POSTs)
    const liveFetch = globalThis.fetch;
    let persistentPosts = 0;
    let persistentCsrfBootstraps = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        persistentCsrfBootstraps += 1;
        return new Response(
          JSON.stringify({ success: true, csrfToken: 'sess.refreshed_token', scope: 'authenticated' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/accounts' && (init?.method || 'GET').toUpperCase() === 'POST') {
        persistentPosts += 1;
        return new Response(
          JSON.stringify({ success: false, error: 'Invalid or missing CSRF token.', code: 'CSRF_INVALID' }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return liveFetch(input, init);
    }) as typeof fetch;

    try {
      await assert.rejects(
        () => api.accounts.create({ name: 'Persistent Fail', type: 'BANK', openingBalance: '0' }),
        (err: any) => err instanceof ApiRequestError && err.status === 403 && err.code === 'CSRF_INVALID'
      );
      assert.equal(persistentPosts, 2, 'Must retry 403 CSRF_INVALID at most once');
      assert.equal(persistentCsrfBootstraps, 1, 'Must refresh CSRF at most once per mutation');
    } finally {
      globalThis.fetch = liveFetch;
    }
  });

  it('8. Password-reset flow uses anonymous CSRF, preserves retryAfterSeconds, and clears CSRF state on confirmation', async () => {
    const email = uniqueEmail('step4_pw_reset');
    await api.auth.register({
      name: 'Reset Flow User',
      email,
      password: 'InitialPassword123!',
    });
    await api.auth.logout();

    const capturedOtps: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        capturedOtps.push(otp);
        return { delivered: true, provider: 'step4-test' };
      },
    });

    recordedCalls = [];
    const reqRes = await api.auth.requestPasswordReset(email);
    assert.equal(reqRes.deliveryConfigured, true);
    assert.equal(capturedOtps.length, 1);
    assert.equal(recordedCalls[0].url, '/api/auth/csrf');
    assert.equal(recordedCalls[1].url, '/api/auth/password-reset/request');
    assert.equal(recordedCalls[1].credentials, 'include');
    assert.ok(recordedCalls[1].headers['x-csrf-token']?.startsWith('anon.'));

    // Immediate resend preserves ApiRequestError with status 429 and retryAfterSeconds
    let cooldownErr: ApiRequestError | null = null;
    try {
      await api.auth.requestPasswordReset(email);
    } catch (err) {
      if (err instanceof ApiRequestError) cooldownErr = err;
    }
    assert.ok(cooldownErr, 'Expected ApiRequestError on cooldown');
    assert.equal(cooldownErr.status, 429);
    assert.ok(typeof cooldownErr.retryAfterSeconds === 'number' && cooldownErr.retryAfterSeconds > 0);

    const verifyRes = await api.auth.verifyPasswordResetOtp(email, capturedOtps[0]);
    assert.ok(verifyRes.resetToken.length >= 64);

    const confirmRes = await api.auth.confirmPasswordReset({
      email,
      resetToken: verifyRes.resetToken,
      newPassword: 'ResetSuccessPassword456!',
    });
    assert.ok(confirmRes.message.toLowerCase().includes('reset successfully'));
    assert.equal(getInMemoryCsrfToken(), null, 'Password-reset confirm must clear in-memory CSRF token');
    assert.equal(localStorageMock.writes.length, 0);
    assert.equal(sessionStorageMock.writes.length, 0);
  });

  it('9. Demo login uses anonymous CSRF, replaces with session CSRF, and never stores raw JWT', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      recordedCalls = [];
      const demoRes = await api.seed.demo();
      assert.ok(demoRes.user?.id);
      assert.ok(demoRes.csrfToken.startsWith('sess.'));
      assert.equal((demoRes as any).token, undefined);
      assert.equal(getInMemoryCsrfToken(), demoRes.csrfToken);
      assert.equal(getInMemoryCsrfScope(), 'authenticated');
      assert.ok(cookieJar.has('pft_session'));

      assert.equal(recordedCalls[0].url, '/api/auth/csrf');
      assert.equal(recordedCalls[1].url, '/api/seed/demo');
      assert.equal(recordedCalls[1].credentials, 'include');
      assert.ok(recordedCalls[1].headers['x-csrf-token']?.startsWith('anon.'));
      assert.equal(recordedCalls[1].headers['authorization'], undefined);
      assert.equal(localStorageMock.writes.length, 0);
      assert.equal(sessionStorageMock.writes.length, 0);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
    }
  });

  it('10. Static source audit: frontend/src contains zero Bearer auth headers and zero JWT Web Storage persistence', () => {
    const frontendSrc = path.resolve(process.cwd(), 'frontend/src');
    const files = walkFiles(frontendSrc);
    assert.ok(files.length > 0);

    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.relative(process.cwd(), filePath);

      assert.equal(
        /Bearer\s*\$\{|['"`]Bearer\s/i.test(content),
        false,
        `${rel} must not construct Authorization: Bearer headers`
      );
      assert.equal(
        /\b(getStoredToken|setStoredToken|clearStoredToken)\b/.test(content),
        false,
        `${rel} must not reference legacy JWT localStorage helpers`
      );
      assert.equal(
        /localStorage\.setItem\s*\([^)]*token/i.test(content),
        false,
        `${rel} must not write tokens to localStorage`
      );
      assert.equal(
        /sessionStorage\.setItem\s*\([^)]*token/i.test(content),
        false,
        `${rel} must not write tokens to sessionStorage`
      );
    }
  });

  it('11. Step 4.1: Authenticated mutation rejects anonymous CSRF scope before sending the mutation', async () => {
    // Unauthenticated browser (no session cookie): GET /api/auth/csrf returns scope='anonymous'
    cookieJar.clear();
    clearInMemoryCsrfToken();
    recordedCalls = [];

    await assert.rejects(
      () => api.accounts.create({ name: 'Blocked Unauth Account', type: 'BANK', openingBalance: '500' }),
      (err: any) =>
        err instanceof ApiRequestError &&
        err.status === 403 &&
        err.code === 'CSRF_SCOPE_MISMATCH' &&
        /authenticated/i.test(err.message)
    );

    // Must have bootstrapped CSRF once and NEVER sent POST /api/accounts
    assert.equal(recordedCalls.filter((c) => c.url === '/api/auth/csrf').length, 1);
    assert.equal(
      recordedCalls.filter((c) => c.url === '/api/accounts').length,
      0,
      'Authenticated mutation must not be sent when CSRF scope is anonymous'
    );
  });

  it('12. Step 4.1: Public auth mutations (request and publicAuthRequest) reject authenticated CSRF scope before sending', async () => {
    const email = uniqueEmail('step4_1_pub_scope');
    const authController = createAuthStateController();
    authController.applyUnauthenticated();
    await executeCredentialAuthAction(authController, () =>
      api.auth.register({
        name: 'Active Session User',
        email,
        password: 'StrongPassword123!',
      })
    );

    // Active session cookie exists, so GET /api/auth/csrf returns scope='authenticated'
    recordedCalls = [];

    // 12a. request()-based public auth mutation (login) must refuse authenticated CSRF scope
    await assert.rejects(
      () => api.auth.login({ email, password: 'StrongPassword123!' }),
      (err: any) =>
        err instanceof ApiRequestError &&
        err.status === 403 &&
        err.code === 'CSRF_SCOPE_MISMATCH' &&
        /anonymous/i.test(err.message)
    );
    assert.equal(
      recordedCalls.filter((c) => c.url === '/api/auth/login').length,
      0,
      'POST /api/auth/login must not be sent when CSRF scope is authenticated'
    );

    // 12b. publicAuthRequest()-based public mutation (password-reset request) must also refuse authenticated scope
    recordedCalls = [];
    await assert.rejects(
      () => api.auth.requestPasswordReset(email),
      (err: any) =>
        err instanceof ApiRequestError &&
        err.status === 403 &&
        err.code === 'CSRF_SCOPE_MISMATCH' &&
        /anonymous/i.test(err.message)
    );
    assert.equal(
      recordedCalls.filter((c) => c.url === '/api/auth/password-reset/request').length,
      0,
      'POST /api/auth/password-reset/request must not be sent when CSRF scope is authenticated'
    );
  });

  it('13. Step 4.1: Bounded CSRF_INVALID retry rejects refreshed token with mismatched scope (both authenticated and publicAuthRequest)', async () => {
    const liveFetch = globalThis.fetch;

    try {
      // 13a. Authenticated mutation gets 403 CSRF_INVALID -> refresh returns anonymous -> must abort without retrying
      setInMemoryCsrfToken('sess.stale_token', 'authenticated');
      let authMutationCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/accounts' && (init?.method || 'GET').toUpperCase() === 'POST') {
          authMutationCalls += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Invalid or missing CSRF token.', code: 'CSRF_INVALID' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'anon.wrong_scope_token', scope: 'anonymous' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input, init);
      }) as typeof fetch;

      await assert.rejects(
        () => api.accounts.create({ name: 'Should Not Retry', type: 'BANK', openingBalance: '100' }),
        (err: any) => err instanceof ApiRequestError && err.status === 403 && err.code === 'CSRF_SCOPE_MISMATCH'
      );
      assert.equal(authMutationCalls, 1, 'Authenticated mutation must not retry when refreshed CSRF has anonymous scope');

      // 13b. Public auth request() (login) gets 403 CSRF_INVALID -> refresh returns authenticated -> must abort without retrying
      setInMemoryCsrfToken('anon.stale_token', 'anonymous');
      let loginCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/login' && (init?.method || 'GET').toUpperCase() === 'POST') {
          loginCalls += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Invalid or missing CSRF token.', code: 'CSRF_INVALID' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'sess.wrong_scope_token', scope: 'authenticated' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input, init);
      }) as typeof fetch;

      await assert.rejects(
        () => api.auth.login({ email: 'user@example.com', password: 'StrongPassword123!' }),
        (err: any) => err instanceof ApiRequestError && err.status === 403 && err.code === 'CSRF_SCOPE_MISMATCH'
      );
      assert.equal(loginCalls, 1, 'Public login mutation must not retry when refreshed CSRF has authenticated scope');

      // 13c. publicAuthRequest() (password-reset) gets 403 CSRF_INVALID -> refresh returns authenticated -> must abort without retrying
      setInMemoryCsrfToken('anon.stale_token_2', 'anonymous');
      let resetCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/password-reset/request' && (init?.method || 'GET').toUpperCase() === 'POST') {
          resetCalls += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Invalid or missing CSRF token.', code: 'CSRF_INVALID' }),
            { status: 403, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'sess.wrong_scope_token_2', scope: 'authenticated' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input, init);
      }) as typeof fetch;

      await assert.rejects(
        () => api.auth.requestPasswordReset('user@example.com'),
        (err: any) => err instanceof ApiRequestError && err.status === 403 && err.code === 'CSRF_SCOPE_MISMATCH'
      );
      assert.equal(resetCalls, 1, 'publicAuthRequest must not retry when refreshed CSRF has authenticated scope');
    } finally {
      globalThis.fetch = liveFetch;
    }
  });

  it('14. Step 4.1: /api/auth/me 401 yields normal unauthenticated state, while 500 and network failure yield explicit authInitError without retry loops', async () => {
    const liveFetch = globalThis.fetch;

    try {
      // 14a. Explicit 401 -> user: null, authInitError: null
      let meCalls401 = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'anon.valid_token', scope: 'anonymous' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/auth/me') {
          meCalls401 += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Authentication required' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input);
      }) as typeof fetch;

      const res401 = await initializeAuthSession({ force: true });
      assert.equal(res401.user, null);
      assert.equal(res401.authInitError, null);
      assert.equal(meCalls401, 1);

      // 14b. 500 Internal Server Error -> user: null, explicit authInitError (not silently unauthenticated)
      let meCalls500 = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'sess.valid_token', scope: 'authenticated' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/auth/me') {
          meCalls500 += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Database temporarily unavailable' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input);
      }) as typeof fetch;

      const res500 = await initializeAuthSession({ force: true });
      assert.equal(res500.user, null);
      assert.equal(
        res500.authInitError,
        getSafeErrorMessage('auth_init'),
        '500 from /api/auth/me must produce the fixed safe authInitError'
      );
      assert.ok(!res500.authInitError?.includes('Database temporarily unavailable'));
      assert.equal(getInMemoryCsrfToken(), null);
      assert.equal(meCalls500, 1, 'Must not retry /api/auth/me indefinitely on 500');

      // 14c. Network failure -> user: null, explicit safe authInitError
      let meCallsNetwork = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'sess.valid_token', scope: 'authenticated' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/auth/me') {
          meCallsNetwork += 1;
          throw new TypeError('Failed to fetch');
        }
        return liveFetch(input);
      }) as typeof fetch;

      const resNetwork = await initializeAuthSession({ force: true });
      assert.equal(resNetwork.user, null);
      assert.equal(
        resNetwork.authInitError,
        getSafeErrorMessage('auth_init'),
        'Network failure on /api/auth/me must produce the fixed safe authInitError'
      );
      assert.ok(!resNetwork.authInitError?.includes('Failed to fetch'));
      assert.equal(getInMemoryCsrfToken(), null);
      assert.equal(meCallsNetwork, 1, 'Must not retry /api/auth/me indefinitely on network failure');
    } finally {
      globalThis.fetch = liveFetch;
    }
  });

  it('15. Step 4.1: Logout failure clears local state and in-memory CSRF without retrying or misreporting backend success', async () => {
    const liveFetch = globalThis.fetch;

    try {
      // 15a. Single logout backend 500 failure
      setInMemoryCsrfToken('sess.active_logout_token', 'authenticated');
      let logoutCalls = 0;
      let localUserCleared = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/logout' && (init?.method || 'GET').toUpperCase() === 'POST') {
          logoutCalls += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Failed to revoke session token.' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input, init);
      }) as typeof fetch;

      const failedLogout = await executeLogoutSession('single', () => {
        localUserCleared = true;
      });
      assert.equal(failedLogout.success, false, 'Backend 500 logout must not be reported as success');
      assert.equal(failedLogout.localCleared, true, 'Local state must still be cleared');
      assert.equal(localUserCleared, true, 'Local user cleanup callback must run');
      assert.equal(getInMemoryCsrfToken(), null, 'In-memory CSRF token must be cleared on logout failure');
      assert.ok(failedLogout.error instanceof ApiRequestError);
      assert.equal((failedLogout.error as ApiRequestError).status, 500);
      assert.equal(logoutCalls, 1, 'Logout must not automatically retry on failure');

      // 15b. Logout-all network failure
      setInMemoryCsrfToken('sess.active_logout_all_token', 'authenticated');
      let logoutAllCalls = 0;
      let localUserClearedAll = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/auth/logout-all' && (init?.method || 'GET').toUpperCase() === 'POST') {
          logoutAllCalls += 1;
          throw new TypeError('Network disconnected');
        }
        return liveFetch(input, init);
      }) as typeof fetch;

      const failedLogoutAll = await executeLogoutSession('all', () => {
        localUserClearedAll = true;
      });
      assert.equal(failedLogoutAll.success, false, 'Network logout-all failure must not be reported as success');
      assert.equal(failedLogoutAll.localCleared, true);
      assert.equal(localUserClearedAll, true);
      assert.equal(getInMemoryCsrfToken(), null);
      assert.ok(failedLogoutAll.error instanceof Error);
      assert.equal(failedLogoutAll.error.message, 'Network disconnected');
      assert.equal(logoutAllCalls, 1, 'Logout-all must not automatically retry on network failure');
    } finally {
      globalThis.fetch = liveFetch;
    }

    // 15c. Successful live logout returns { success: true, localCleared: true }
    const email = uniqueEmail('step4_1_logout_ok');
    await api.auth.register({
      name: 'Logout OK User',
      email,
      password: 'StrongPassword123!',
    });
    let cleared = false;
    const okResult = await executeLogoutSession('single', () => {
      cleared = true;
    });
    assert.equal(okResult.success, true);
    assert.equal(okResult.localCleared, true);
    assert.equal(okResult.error, undefined);
    assert.equal(cleared, true);
    assert.equal(getInMemoryCsrfToken(), null);
  });

  it('16. Step 4.1.1: Header sign-out action handles logout success, shows error toast on backend failure, and blocks duplicate clicks while in flight', async () => {
    // 16a. Success flow: closes menu, emits zero error toasts, clears loading state
    const successRef = { current: false };
    const successErrors: string[] = [];
    const loadingTransitions: boolean[] = [];
    let menuClosedCount = 0;

    const okResult = await handleSignOutAction({
      inFlightRef: successRef,
      setIsLoggingOut: (v) => loadingTransitions.push(v),
      closeMenu: () => {
        menuClosedCount += 1;
      },
      logout: async () => ({ success: true, localCleared: true }),
      onErrorToast: (msg) => successErrors.push(msg),
    });

    assert.equal(okResult?.success, true);
    assert.equal(successErrors.length, 0, 'Successful logout must not emit an error toast');
    assert.equal(menuClosedCount, 1);
    assert.deepEqual(loadingTransitions, [true, false]);
    assert.equal(successRef.current, false);

    // 16b. Backend failure flow wired through executeLogoutSession: clears local state + CSRF and emits error toast
    const liveFetch = globalThis.fetch;
    try {
      setInMemoryCsrfToken('sess.header_fail_token', 'authenticated');
      let backendCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/auth/logout' && (init?.method || 'GET').toUpperCase() === 'POST') {
          backendCalls += 1;
          return new Response(
            JSON.stringify({ success: false, error: 'Failed to revoke session token.' }),
            { status: 500, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return liveFetch(input, init);
      }) as typeof fetch;

      const failRef = { current: false };
      const failErrors: string[] = [];
      let localUserCleared = false;
      let failMenuClosed = false;

      const failResult = await handleSignOutAction({
        inFlightRef: failRef,
        closeMenu: () => {
          failMenuClosed = true;
        },
        logout: () =>
          executeLogoutSession('single', () => {
            localUserCleared = true;
          }),
        onErrorToast: (msg) => failErrors.push(msg),
      });

      assert.equal(failResult?.success, false);
      assert.equal(failResult?.localCleared, true);
      assert.equal(localUserCleared, true, 'Local user state must be cleared on logout failure');
      assert.equal(getInMemoryCsrfToken(), null, 'In-memory CSRF must be cleared on logout failure');
      assert.equal(failMenuClosed, true);
      assert.equal(backendCalls, 1, 'Logout must not retry on backend failure');
      assert.deepEqual(failErrors, [LOGOUT_FAILURE_TOAST_MESSAGE]);
      assert.equal(failRef.current, false);
    } finally {
      globalThis.fetch = liveFetch;
    }

    // 16c. Duplicate-click prevention: concurrent clicks invoke logout() only once
    const dupRef = { current: false };
    let logoutInvocations = 0;
    let resolvePendingLogout!: (val: { success: boolean; localCleared: true }) => void;

    const pendingLogout = () => {
      logoutInvocations += 1;
      return new Promise<{ success: boolean; localCleared: true }>((resolve) => {
        resolvePendingLogout = resolve;
      });
    };

    const firstClick = handleSignOutAction({
      inFlightRef: dupRef,
      logout: pendingLogout,
    });
    const secondClick = handleSignOutAction({
      inFlightRef: dupRef,
      logout: pendingLogout,
    });

    assert.equal(await secondClick, null, 'Duplicate click while logout is in flight must be ignored');
    assert.equal(logoutInvocations, 1, 'logout() must only be called once for overlapping clicks');
    assert.equal(dupRef.current, true);

    resolvePendingLogout({ success: true, localCleared: true });
    const firstResult = await firstClick;
    assert.equal(firstResult?.success, true);
    assert.equal(dupRef.current, false);
  });
});

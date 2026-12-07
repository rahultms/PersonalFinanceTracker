/**
 * Phase 11B.1.8 — Step 3C.2 (H-6.2 Step 2): Auth Initialization Error Handling Tests
 *
 * Deterministic unit & SSR verification for frontend/src/context/AuthContext.tsx
 * and frontend/src/app/App.tsx:
 *  - HTTP 401 is treated as confirmed unauthenticated, preserving anonymous CSRF.
 *  - Timeout on /api/auth/csrf or /api/auth/me produces the fixed safe timeout message
 *    and renders the recovery UI with Retry action (using deterministic fake timers).
 *  - Network, HTTP 403, HTTP 500, and invalid/malformed /api/auth/me payloads produce
 *    fixed safe initialization errors without automatic retry loops.
 *  - Non-401 initialization failures clear stale in-memory CSRF tokens.
 *  - Explicit Retry recovers cleanly from failure to authenticated or unauthenticated state.
 *  - Duplicate concurrent initialization/retry calls (and StrictMode remounts) do not
 *    trigger duplicate network requests.
 *  - Stale initialization responses cannot overwrite newer login, logout, unauthorized,
 *    or unmounted state.
 *  - In-flight locks release reliably on success, failure, timeout, and cancellation.
 *  - Raw server/exception text never leaks into auth state or rendered UI, and protected
 *    routes are never rendered while loading or in error state.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  clearInMemoryCsrfToken,
  DEFAULT_API_TIMEOUT_MS,
  getInMemoryCsrfScope,
  getInMemoryCsrfToken,
  isRequestAbortError,
  setInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';
import {
  classifyAuthInitError,
  createAuthStateController,
  initializeAuthSession,
  type AuthSessionState,
} from '../frontend/src/context/AuthContext.tsx';
import {
  App,
  AuthInitErrorScreen,
  resolveAuthGateView,
  resolveSafeAuthInitMessage,
} from '../frontend/src/app/App.tsx';
import { getSafeErrorMessage } from '../frontend/src/utils/runtimeEnv.ts';
import type { User } from '../frontend/src/types/index.ts';

const VALID_USER: User = {
  id: 'user-123',
  name: 'Priya Verma',
  email: 'priya@example.com',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createSignalAwareHangingFetch(
  onCall?: (url: string, init?: RequestInit) => void
): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    onCall?.(url, init);
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => {
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
  }) as typeof fetch;
}

describe('Phase 11B.1.8 — Step 3C.2: Auth Initialization Error Handling', () => {
  let originalFetch: typeof fetch;
  let originalWindow: unknown;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalWindow = (globalThis as Record<string, unknown>).window;
    clearInMemoryCsrfToken();

    (globalThis as Record<string, unknown>).window = {
      dispatchEvent: () => true,
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    };
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    clearInMemoryCsrfToken();
  });

  it('1. Treats HTTP 401 on /api/auth/me as confirmed unauthenticated, preserving anonymous CSRF', async () => {
    let csrfCalls = 0;
    let meCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        csrfCalls += 1;
        return createJsonResponse({
          success: true,
          csrfToken: 'anon.fresh_token',
          scope: 'anonymous',
        });
      }
      if (url === '/api/auth/me') {
        meCalls += 1;
        return createJsonResponse({ success: false, error: 'Authentication required' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const controller = createAuthStateController();
    const result = await controller.runInit();

    assert.equal(csrfCalls, 1);
    assert.equal(meCalls, 1);
    assert.deepEqual(result, {
      status: 'unauthenticated',
      user: null,
      authInitError: null,
    });
    assert.deepEqual(controller.getState(), {
      user: null,
      authInitStatus: 'unauthenticated',
      authInitError: null,
    });
    assert.equal(getInMemoryCsrfToken(), 'anon.fresh_token');
    assert.equal(getInMemoryCsrfScope(), 'anonymous');
    assert.equal(
      resolveAuthGateView({
        isLoading: false,
        isAuthenticated: false,
        authInitStatus: controller.getState().authInitStatus,
        authInitError: controller.getState().authInitError,
      }),
      'unauthenticated'
    );

    // If session expired between /api/auth/csrf (authenticated) and /api/auth/me (401),
    // authenticated CSRF is cleared while still resolving to unauthenticated (not error)
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return createJsonResponse({
          success: true,
          csrfToken: 'sess.expired_token',
          scope: 'authenticated',
        });
      }
      if (url === '/api/auth/me') {
        return createJsonResponse({ success: false, error: 'Session expired' }, 401);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const expiredResult = await initializeAuthSession({ force: true });
    assert.equal(expiredResult.status, 'unauthenticated');
    assert.equal(expiredResult.user, null);
    assert.equal(expiredResult.authInitError, null);
    assert.equal(getInMemoryCsrfToken(), null);
  });

  it('2. Classifies /api/auth/csrf and /api/auth/me timeouts with safe timeout message and renders Retry UI', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    // 2a. Timeout during /api/auth/csrf
    setInMemoryCsrfToken('sess.stale_before_csrf_timeout', 'authenticated');
    let csrfTimeoutCalls = 0;
    globalThis.fetch = createSignalAwareHangingFetch(() => {
      csrfTimeoutCalls += 1;
    });

    const csrfTimeoutPromise = initializeAuthSession({ force: true });
    t.mock.timers.tick(DEFAULT_API_TIMEOUT_MS);
    const csrfTimeoutResult = await csrfTimeoutPromise;

    assert.equal(csrfTimeoutCalls, 1, 'must not automatically retry timed out CSRF bootstrap');
    assert.equal(csrfTimeoutResult.status, 'error');
    assert.equal(csrfTimeoutResult.user, null);
    assert.equal(csrfTimeoutResult.authInitError, getSafeErrorMessage('auth_init_timeout'));
    assert.equal(getInMemoryCsrfToken(), null, 'stale CSRF must be cleared on CSRF timeout');

    // 2b. Timeout during /api/auth/me (after /api/auth/csrf returned authenticated token)
    let meTimeoutCalls = 0;
    const meStarted = createDeferred<void>();
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return Promise.resolve(
          createJsonResponse({
            success: true,
            csrfToken: 'sess.stale_before_me_timeout',
            scope: 'authenticated',
          })
        );
      }
      if (url === '/api/auth/me') {
        meTimeoutCalls += 1;
        meStarted.resolve();
        return createSignalAwareHangingFetch()(input, init);
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const controller = createAuthStateController();
    const meTimeoutPromise = controller.runInit({ force: true });
    await meStarted.promise;
    t.mock.timers.tick(DEFAULT_API_TIMEOUT_MS);
    const meTimeoutResult = await meTimeoutPromise;

    assert.equal(meTimeoutCalls, 1, 'must not automatically retry timed out /api/auth/me');
    assert.equal(meTimeoutResult?.status, 'error');
    assert.equal(meTimeoutResult?.user, null);
    assert.equal(meTimeoutResult?.authInitError, getSafeErrorMessage('auth_init_timeout'));
    assert.equal(controller.getState().authInitStatus, 'error');
    assert.equal(controller.getState().authInitError, getSafeErrorMessage('auth_init_timeout'));
    assert.equal(getInMemoryCsrfToken(), null, 'stale authenticated CSRF must be cleared on /api/auth/me timeout');
    assert.equal(getInMemoryCsrfScope(), null);

    // Verify gate view and rendered Recovery UI
    assert.equal(
      resolveAuthGateView({
        isLoading: false,
        isAuthenticated: false,
        authInitStatus: controller.getState().authInitStatus,
        authInitError: controller.getState().authInitError,
      }),
      'error'
    );

    const html = renderToStaticMarkup(
      React.createElement(AuthInitErrorScreen, {
        message: controller.getState().authInitError!,
        onRetry: () => {},
      })
    );
    assert.ok(html.includes('role="alert"'));
    assert.ok(html.includes(getSafeErrorMessage('auth_init_timeout')));
    assert.ok(html.includes('Retry'));
  });

  it('3. Produces fixed safe errors and clears stale CSRF for network, 403, 500, and invalid /api/auth/me payloads', async () => {
    const scenarios: Array<{
      name: string;
      rawLeak: string;
      meHandler: () => Promise<Response>;
    }> = [
      {
        name: 'network TypeError',
        rawLeak: 'ECONNREFUSED 127.0.0.1:5432 postgres://admin:secret',
        meHandler: async () => {
          throw new TypeError('ECONNREFUSED 127.0.0.1:5432 postgres://admin:secret');
        },
      },
      {
        name: 'HTTP 403',
        rawLeak: 'RBAC policy denied internal role_id=99',
        meHandler: async () =>
          createJsonResponse({ success: false, error: 'RBAC policy denied internal role_id=99' }, 403),
      },
      {
        name: 'HTTP 500',
        rawLeak: 'FATAL: relation "users" does not exist at /app/backend/src/db',
        meHandler: async () =>
          createJsonResponse(
            { success: false, error: 'FATAL: relation "users" does not exist at /app/backend/src/db' },
            500
          ),
      },
      {
        name: 'invalid payload null',
        rawLeak: 'null_payload_marker',
        meHandler: async () => createJsonResponse({ success: true, data: null }, 200),
      },
      {
        name: 'invalid payload empty object',
        rawLeak: 'empty_object_marker',
        meHandler: async () => createJsonResponse({ success: true, data: {} }, 200),
      },
      {
        name: 'invalid payload missing email',
        rawLeak: 'missing_email_marker',
        meHandler: async () =>
          createJsonResponse({ success: true, data: { id: 'u1', name: 'No Email' } }, 200),
      },
    ];

    for (const scenario of scenarios) {
      let meCalls = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/csrf') {
          return createJsonResponse({
            success: true,
            csrfToken: 'sess.stale_token_must_clear',
            scope: 'authenticated',
          });
        }
        if (url === '/api/auth/me') {
          meCalls += 1;
          return scenario.meHandler();
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as typeof fetch;

      const result = await initializeAuthSession({ force: true });
      assert.equal(result.status, 'error', `${scenario.name}: expected error status`);
      assert.equal(result.user, null, `${scenario.name}: user must stay null`);
      assert.equal(
        result.authInitError,
        getSafeErrorMessage('auth_init'),
        `${scenario.name}: must return fixed safe auth_init message`
      );
      assert.equal(
        typeof result.authInitError,
        'string',
        `${scenario.name}: authInitError must be a plain string, never an Error object`
      );
      assert.ok(
        !result.authInitError.includes(scenario.rawLeak),
        `${scenario.name}: must never leak raw error text`
      );
      assert.equal(
        getInMemoryCsrfToken(),
        null,
        `${scenario.name}: stale in-memory CSRF must be cleared on non-401 failure`
      );
      assert.equal(getInMemoryCsrfScope(), null);
      assert.equal(meCalls, 1, `${scenario.name}: must not automatically retry`);
    }

    // Also verify /api/auth/csrf 401/403/500 fail safely and clear stale CSRF
    for (const status of [401, 403, 500]) {
      setInMemoryCsrfToken('sess.preexisting', 'authenticated');
      globalThis.fetch = (async () =>
        createJsonResponse({ success: false, error: `Secret CSRF internal ${status}` }, status)) as typeof fetch;

      const res = await initializeAuthSession({ force: true });
      assert.equal(res.status, 'error');
      assert.equal(res.user, null);
      assert.equal(res.authInitError, getSafeErrorMessage('auth_init'));
      assert.ok(!res.authInitError?.includes(`Secret CSRF internal ${status}`));
      assert.equal(getInMemoryCsrfToken(), null);
    }
  });

  it('4. Retry recovers cleanly after failure (to both authenticated and unauthenticated states)', async () => {
    const transitions: AuthSessionState[] = [];
    const controller = createAuthStateController((next) => transitions.push({ ...next }));

    // Attempt 1: 500 failure
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'sess.attempt1', scope: 'authenticated' });
      }
      return createJsonResponse({ success: false, error: 'DB restart in progress' }, 500);
    }) as typeof fetch;

    await controller.runInit();
    assert.equal(controller.getState().authInitStatus, 'error');
    assert.equal(controller.getState().authInitError, getSafeErrorMessage('auth_init'));
    assert.equal(getInMemoryCsrfToken(), null);

    // Attempt 2 (Retry): succeeds with valid authenticated session
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'sess.attempt2', scope: 'authenticated' });
      }
      return createJsonResponse({ success: true, data: VALID_USER }, 200);
    }) as typeof fetch;

    await controller.runInit({ force: true });
    assert.deepEqual(controller.getState(), {
      user: VALID_USER,
      authInitStatus: 'authenticated',
      authInitError: null,
    });
    assert.equal(getInMemoryCsrfToken(), 'sess.attempt2');
    assert.deepEqual(
      transitions.map((s) => s.authInitStatus),
      ['error', 'loading', 'authenticated']
    );

    // Attempt 3: fails with 503, then Retry recovers cleanly to confirmed 401 unauthenticated
    globalThis.fetch = (async () =>
      createJsonResponse({ success: false, error: 'Gateway error' }, 503)) as typeof fetch;
    await controller.runInit({ force: true });
    assert.equal(controller.getState().authInitStatus, 'error');

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'anon.attempt4', scope: 'anonymous' });
      }
      return createJsonResponse({ success: false, error: 'Not signed in' }, 401);
    }) as typeof fetch;

    await controller.runInit({ force: true });
    assert.deepEqual(controller.getState(), {
      user: null,
      authInitStatus: 'unauthenticated',
      authInitError: null,
    });
    assert.equal(getInMemoryCsrfToken(), 'anon.attempt4');
    assert.equal(getInMemoryCsrfScope(), 'anonymous');
  });

  it('5. Deduplicates concurrent initialization/retry calls and React StrictMode remounts', async () => {
    const csrfDeferred = createDeferred<Response>();
    const meDeferred = createDeferred<Response>();
    const meStarted = createDeferred<void>();
    let csrfCalls = 0;
    let meCalls = 0;

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        csrfCalls += 1;
        return csrfDeferred.promise;
      }
      if (url === '/api/auth/me') {
        meCalls += 1;
        meStarted.resolve();
        return meDeferred.promise;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const controller = createAuthStateController();
    // Simulate duplicate concurrent Retry clicks + StrictMode deactivate/activate cycle
    controller.activate();
    const p1 = controller.runInit({ force: true });
    const p2 = controller.runInit({ force: true });
    controller.deactivate();
    controller.activate();
    const p3 = controller.runInit({ force: false });

    assert.equal(csrfCalls, 1, 'concurrent init/retry calls must issue only 1 CSRF request');

    csrfDeferred.resolve(
      createJsonResponse({ success: true, csrfToken: 'sess.dedup', scope: 'authenticated' })
    );
    await meStarted.promise;
    assert.equal(meCalls, 1, 'concurrent init/retry calls must issue only 1 /api/auth/me request');

    meDeferred.resolve(createJsonResponse({ success: true, data: VALID_USER }, 200));

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1?.status, 'authenticated');
    assert.equal(r2?.status, 'authenticated');
    assert.equal(r3?.status, 'authenticated');
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, VALID_USER);
  });

  it('6. Prevents stale initialization responses from overwriting newer login, logout, unauthorized, or unmounted state', async () => {
    // 6a. Slow init (about to fail/401) must NOT overwrite a superseding login
    const slowMe1 = createDeferred<Response>();
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return Promise.resolve(
          createJsonResponse({ success: true, csrfToken: 'anon.race1', scope: 'anonymous' })
        );
      }
      return slowMe1.promise;
    }) as typeof fetch;

    const cLogin = createAuthStateController();
    const staleInit1 = cLogin.runInit();
    await Promise.resolve();

    const loginGen = cLogin.beginAuthAction();
    assert.equal(cLogin.applyAuthenticated(VALID_USER, loginGen), true);

    slowMe1.resolve(createJsonResponse({ success: false, error: 'Server failed' }, 500));
    const applied1 = await staleInit1;
    assert.equal(applied1, null, 'stale init result must be discarded after login');
    assert.deepEqual(cLogin.getState(), {
      user: VALID_USER,
      authInitStatus: 'authenticated',
      authInitError: null,
    });

    // 6b. Slow init (about to return a user) must NOT resurrect a logged-out session
    const slowMe2 = createDeferred<Response>();
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return Promise.resolve(
          createJsonResponse({ success: true, csrfToken: 'sess.race2', scope: 'authenticated' })
        );
      }
      return slowMe2.promise;
    }) as typeof fetch;

    const cLogout = createAuthStateController();
    const staleInit2 = cLogout.runInit();
    await Promise.resolve();

    const logoutGen = cLogout.beginAuthAction();
    assert.equal(cLogout.applyUnauthenticated(logoutGen), true);

    slowMe2.resolve(createJsonResponse({ success: true, data: VALID_USER }, 200));
    const applied2 = await staleInit2;
    assert.equal(applied2, null, 'stale init result must be discarded after logout');
    assert.deepEqual(cLogout.getState(), {
      user: null,
      authInitStatus: 'unauthenticated',
      authInitError: null,
    });

    // 6c. Stale profile update cannot resurrect user after logout
    assert.equal(cLogout.applyProfileUpdate(VALID_USER, logoutGen - 1), false);
    assert.equal(cLogout.getState().user, null);

    // 6d. Unmounted (deactivated/disposed) controller ignores late init responses
    const slowMe3 = createDeferred<Response>();
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return Promise.resolve(
          createJsonResponse({ success: true, csrfToken: 'sess.race3', scope: 'authenticated' })
        );
      }
      return slowMe3.promise;
    }) as typeof fetch;

    let commitsAfterUnmount = 0;
    const cUnmount = createAuthStateController(() => {
      commitsAfterUnmount += 1;
    });
    const staleInit3 = cUnmount.runInit();
    await Promise.resolve();
    cUnmount.dispose();

    slowMe3.resolve(createJsonResponse({ success: true, data: VALID_USER }, 200));
    assert.equal(await staleInit3, null);
    assert.equal(commitsAfterUnmount, 0);
  });

  it('7. Releases in-flight locks reliably on success, failure, timeout, and cancellation', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const controller = createAuthStateController();

    // 7a. Cancellation via AbortController releases both module & controller locks
    const abortController = new AbortController();
    globalThis.fetch = createSignalAwareHangingFetch();
    const cancelledInit = controller.runInit({ signal: abortController.signal });
    abortController.abort();
    await assert.rejects(() => cancelledInit, (err: unknown) => isRequestAbortError(err));

    // Next call starts fresh (not stuck on cancelled promise)
    let callsAfterCancel = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      callsAfterCancel += 1;
      if (String(input) === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'sess.ok1', scope: 'authenticated' });
      }
      return createJsonResponse({ success: true, data: VALID_USER }, 200);
    }) as typeof fetch;

    const afterCancel = await controller.runInit({ force: true });
    assert.equal(callsAfterCancel, 2);
    assert.equal(afterCancel?.status, 'authenticated');

    // 7b. Timeout releases locks so subsequent retry succeeds
    globalThis.fetch = createSignalAwareHangingFetch();
    const timedOutInit = controller.runInit({ force: true, timeoutMs: 250 });
    t.mock.timers.tick(250);
    const timeoutRes = await timedOutInit;
    assert.equal(timeoutRes?.status, 'error');
    assert.equal(timeoutRes?.authInitError, getSafeErrorMessage('auth_init_timeout'));

    // 7c. HTTP 500 failure releases locks so subsequent retry succeeds
    globalThis.fetch = (async () =>
      createJsonResponse({ success: false, error: 'Upstream failure' }, 500)) as typeof fetch;
    const failedRes = await controller.runInit({ force: true });
    assert.equal(failedRes?.status, 'error');

    // 7d. Final recovery succeeds cleanly
    let finalCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      finalCalls += 1;
      if (String(input) === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'sess.recovered', scope: 'authenticated' });
      }
      return createJsonResponse({ success: true, data: VALID_USER }, 200);
    }) as typeof fetch;

    const recovered = await controller.runInit({ force: true });
    assert.equal(finalCalls, 2);
    assert.equal(recovered?.status, 'authenticated');
    assert.equal(controller.getState().authInitStatus, 'authenticated');
  });

  it('8. Never leaks raw exceptions into UI or renders protected routes during loading or error states', () => {
    const sensitiveRaw = 'Error: password=supersecret token=eyJhbGciOiJIUzI1NiJ9 at /backend/src/db.ts:42';

    // classifyAuthInitError never echoes raw text
    const classified = classifyAuthInitError(new Error(sensitiveRaw));
    assert.equal(classified, getSafeErrorMessage('auth_init'));
    assert.ok(!classified.includes('supersecret'));
    assert.ok(!classified.includes('eyJhbGciOiJIUzI1NiJ9'));

    // resolveSafeAuthInitMessage strictly whitelists fixed safe messages
    assert.equal(resolveSafeAuthInitMessage(sensitiveRaw), getSafeErrorMessage('auth_init'));
    assert.equal(
      resolveSafeAuthInitMessage(getSafeErrorMessage('auth_init_timeout')),
      getSafeErrorMessage('auth_init_timeout')
    );

    // AuthInitErrorScreen sanitizes even if passed an unexpected raw string
    const errorHtml = renderToStaticMarkup(
      React.createElement(AuthInitErrorScreen, {
        message: sensitiveRaw,
        onRetry: () => {},
      })
    );
    assert.ok(errorHtml.includes(getSafeErrorMessage('auth_init')));
    assert.ok(errorHtml.includes('Retry'));
    assert.ok(!errorHtml.includes('supersecret'));
    assert.ok(!errorHtml.includes('eyJhbGciOiJIUzI1NiJ9'));
    assert.ok(!errorHtml.includes('/backend/src/db.ts'));

    // Gate precedence: loading and error NEVER render protected routes or silently show AuthScreen
    assert.equal(
      resolveAuthGateView({
        isLoading: true,
        isAuthenticated: true,
        authInitStatus: 'loading',
        authInitError: null,
      }),
      'loading'
    );
    assert.equal(
      resolveAuthGateView({
        isLoading: false,
        isAuthenticated: true,
        authInitStatus: 'error',
        authInitError: getSafeErrorMessage('auth_init'),
      }),
      'error'
    );
    assert.equal(
      resolveAuthGateView({
        isLoading: false,
        isAuthenticated: false,
        authInitStatus: 'authenticated',
        authInitError: null,
      }),
      'unauthenticated'
    );
    assert.equal(
      resolveAuthGateView({
        isLoading: false,
        isAuthenticated: true,
        authInitStatus: 'authenticated',
        authInitError: null,
      }),
      'authenticated'
    );

    // Initial <App /> render shows loading state only (never protected dashboard or AuthScreen)
    const appInitialHtml = renderToStaticMarkup(React.createElement(App));
    assert.ok(appInitialHtml.includes('Loading Wealth OS...'));
    assert.ok(!appInitialHtml.includes('Sign In to Tracker'));
    assert.ok(!appInitialHtml.includes('Unable to Verify Session'));
  });

  it('9. Remediation (a): Pending init A superseded by successful login cannot clear login CSRF or overwrite user when A later fails', async () => {
    const staleMeA = createDeferred<Response>();
    const meAStarted = createDeferred<void>();
    let signalA: AbortSignal | undefined;

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return Promise.resolve(
          createJsonResponse({ success: true, csrfToken: 'anon.init_a', scope: 'anonymous' })
        );
      }
      if (url === '/api/auth/me') {
        signalA = init?.signal ?? undefined;
        meAStarted.resolve();
        // Deliberately ignore signal on the underlying stub to prove BOTH AbortSignal
        // cancellation and epoch guards protect newer state & CSRF even if stub settles late
        return staleMeA.promise;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const controller = createAuthStateController();
    const initAPromise = controller.runInit();
    await meAStarted.promise;
    assert.ok(signalA, 'init A must pass an AbortSignal to /api/auth/me');
    assert.equal(signalA.aborted, false);

    // Newer login action begins (superseding init A), establishes new CSRF + authenticated user
    const loginGen = controller.beginAuthAction();
    assert.equal(signalA.aborted, true, 'superseding login must cancel pending init A');

    setInMemoryCsrfToken('sess.new_login_csrf', 'authenticated');
    assert.equal(controller.applyAuthenticated(VALID_USER, loginGen), true);

    // Pending init A's underlying fetch later fails with HTTP 500
    staleMeA.resolve(createJsonResponse({ success: false, error: 'Stale 500 failure' }, 500));

    // Superseded init A resolves to null (expected control flow, not an error)
    assert.equal(await initAPromise, null);
    assert.deepEqual(controller.getState(), {
      user: VALID_USER,
      authInitStatus: 'authenticated',
      authInitError: null,
    });
    assert.equal(
      getInMemoryCsrfToken(),
      'sess.new_login_csrf',
      'stale init A failure must NOT clear CSRF token established by newer login'
    );
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
  });

  it('10. Remediation (b): Pending init A -> auth action -> refresh B executes a genuinely fresh request and never adopts A', async () => {
    const staleUser: User = {
      id: 'stale-user-A',
      name: 'Stale User',
      email: 'stale@example.com',
      currency: 'USD',
      timezone: 'UTC',
    };
    const freshUser: User = {
      id: 'fresh-user-B',
      name: 'Fresh User',
      email: 'fresh@example.com',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    };

    const meADeferred = createDeferred<Response>();
    const meAStarted = createDeferred<void>();
    const meBDeferred = createDeferred<Response>();
    const meBStarted = createDeferred<void>();
    let csrfCalls = 0;
    let meCalls = 0;
    let signalA: AbortSignal | undefined;
    let signalB: AbortSignal | undefined;

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        csrfCalls += 1;
        if (csrfCalls === 1) {
          return Promise.resolve(
            createJsonResponse({ success: true, csrfToken: 'sess.csrf_A', scope: 'authenticated' })
          );
        }
        return Promise.resolve(
          createJsonResponse({ success: true, csrfToken: 'sess.csrf_B', scope: 'authenticated' })
        );
      }
      if (url === '/api/auth/me') {
        meCalls += 1;
        if (meCalls === 1) {
          signalA = init?.signal ?? undefined;
          meAStarted.resolve();
          return meADeferred.promise;
        }
        signalB = init?.signal ?? undefined;
        meBStarted.resolve();
        return meBDeferred.promise;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const controller = createAuthStateController();

    // 1. Initialization A starts and stays pending on /api/auth/me
    const initAPromise = controller.runInit();
    await meAStarted.promise;
    assert.equal(csrfCalls, 1);
    assert.equal(meCalls, 1);

    // 2. Auth action supersedes A
    const authGen = controller.beginAuthAction();
    assert.equal(signalA?.aborted, true, 'auth action must abort stale init A');
    controller.applyAuthenticated(VALID_USER, authGen);

    // 3. Subsequent refresh B starts while A's underlying fetch promise is still unsettled
    const initBPromise = controller.runInit({ force: true });
    await meBStarted.promise;

    assert.equal(csrfCalls, 2, 'refresh B must run a fresh /api/auth/csrf request');
    assert.equal(meCalls, 2, 'refresh B must run a fresh /api/auth/me request instead of adopting A');
    assert.equal(signalB?.aborted, false, 'refresh B must have its own active AbortSignal');

    // 4. Stale A settles FIRST with staleUser (before B finishes)
    meADeferred.resolve(createJsonResponse({ success: true, data: staleUser }, 200));
    assert.equal(await initAPromise, null, 'stale init A must resolve to null without committing');
    assert.equal(
      controller.getState().authInitStatus,
      'loading',
      'stale init A must not overwrite pending refresh B loading state'
    );

    // 5. Refresh B finishes with freshUser and commits cleanly
    meBDeferred.resolve(createJsonResponse({ success: true, data: freshUser }, 200));
    const resultB = await initBPromise;

    assert.equal(resultB?.status, 'authenticated');
    assert.deepEqual(resultB?.user, freshUser);
    assert.deepEqual(controller.getState(), {
      user: freshUser,
      authInitStatus: 'authenticated',
      authInitError: null,
    });
    assert.equal(getInMemoryCsrfToken(), 'sess.csrf_B');
  });

  it('11. Remediation (c): Pending init A -> logout -> A later returns authenticated user; logged-out state stays intact', async () => {
    const staleMeA = createDeferred<Response>();
    const meAStarted = createDeferred<void>();
    let signalA: AbortSignal | undefined;

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return Promise.resolve(
          createJsonResponse({ success: true, csrfToken: 'sess.before_logout', scope: 'authenticated' })
        );
      }
      if (url === '/api/auth/me') {
        signalA = init?.signal ?? undefined;
        meAStarted.resolve();
        return staleMeA.promise;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    const controller = createAuthStateController();
    const initAPromise = controller.runInit();
    await meAStarted.promise;

    // Logout supersedes init A and clears local state & CSRF
    const logoutGen = controller.beginAuthAction();
    clearInMemoryCsrfToken();
    assert.equal(controller.applyUnauthenticated(logoutGen), true);
    assert.equal(signalA?.aborted, true, 'logout must abort pending init A');

    // Stale init A later resolves with an authenticated user
    staleMeA.resolve(createJsonResponse({ success: true, data: VALID_USER }, 200));

    assert.equal(await initAPromise, null);
    assert.deepEqual(controller.getState(), {
      user: null,
      authInitStatus: 'unauthenticated',
      authInitError: null,
    });
    assert.equal(getInMemoryCsrfToken(), null);
  });

  it('12. Remediation (d, e & Retry UI): Same-generation deduplication, post-cancellation lock cleanup, and synchronous Retry loading state', async () => {
    // 1. Start in error state after 500 failure
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'anon.err', scope: 'anonymous' });
      }
      return createJsonResponse({ success: false, error: 'Temporary outage' }, 500);
    }) as typeof fetch;

    const controller = createAuthStateController();
    await controller.runInit();
    assert.equal(controller.getState().authInitStatus, 'error');

    // 2. Retry synchronously transitions error -> loading (showing loading indicator & preventing double clicks)
    const retryCsrf = createDeferred<Response>();
    let retryCsrfCalls = 0;
    let retryMeCalls = 0;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (String(input) === '/api/auth/csrf') {
        retryCsrfCalls += 1;
        return retryCsrf.promise;
      }
      retryMeCalls += 1;
      return Promise.resolve(createJsonResponse({ success: true, data: VALID_USER }, 200));
    }) as typeof fetch;

    const retry1 = controller.runInit({ force: true });
    // Immediately (synchronously) in loading state before network settles
    assert.equal(controller.getState().authInitStatus, 'loading');
    assert.equal(
      resolveAuthGateView({
        isLoading: controller.getState().authInitStatus === 'loading',
        isAuthenticated: false,
        authInitStatus: controller.getState().authInitStatus,
        authInitError: controller.getState().authInitError,
      }),
      'loading'
    );

    // Concurrent calls within the same generation (controller + direct initializeAuthSession) deduplicate to 1 request
    const retry2 = controller.runInit({ force: true });
    const directConcurrent = initializeAuthSession({ force: true });
    assert.equal(retryCsrfCalls, 1, 'same-generation concurrent calls must deduplicate');

    retryCsrf.resolve(
      createJsonResponse({ success: true, csrfToken: 'sess.retry_ok', scope: 'authenticated' })
    );

    const [r1, r2, rDirect] = await Promise.all([retry1, retry2, directConcurrent]);
    assert.equal(retryMeCalls, 1);
    assert.equal(r1?.status, 'authenticated');
    assert.equal(r2?.status, 'authenticated');
    assert.equal(rDirect.status, 'authenticated');

    // 3. Explicit AbortController cancellation releases locks cleanly so subsequent Retry works
    const abortCtrl = new AbortController();
    globalThis.fetch = createSignalAwareHangingFetch();
    const cancelledRetry = controller.runInit({ force: true, signal: abortCtrl.signal });
    abortCtrl.abort();
    await assert.rejects(() => cancelledRetry, (err: unknown) => isRequestAbortError(err));

    // Also test supersession cancellation followed by fresh Retry
    const hangingA = createDeferred<Response>();
    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (String(input) === '/api/auth/csrf') {
        return hangingA.promise;
      }
      return Promise.resolve(createJsonResponse({ success: true, data: VALID_USER }, 200));
    }) as typeof fetch;

    const supersededInit = controller.runInit({ force: true });
    controller.beginAuthAction(); // cancels supersededInit
    assert.equal(await supersededInit, null);

    // Subsequent fresh Retry succeeds cleanly with zero stale lock
    let freshCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      freshCalls += 1;
      if (String(input) === '/api/auth/csrf') {
        return createJsonResponse({ success: true, csrfToken: 'sess.after_cancel', scope: 'authenticated' });
      }
      return createJsonResponse({ success: true, data: VALID_USER }, 200);
    }) as typeof fetch;

    const afterCancel = await controller.runInit({ force: true });
    assert.equal(freshCalls, 2);
    assert.equal(afterCancel?.status, 'authenticated');
    assert.equal(getInMemoryCsrfToken(), 'sess.after_cancel');
  });
});

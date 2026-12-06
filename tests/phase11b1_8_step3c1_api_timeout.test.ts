/**
 * Phase 11B.1.8 — Step 3C.1 (H-6.2 Step 1): Bounded API Request Timeout Hardening Tests
 *
 * Deterministic unit and contract tests for frontend/src/services/api.ts:
 *  - Default 15-second bounded timeout and fail-closed timeout normalization.
 *  - Request succeeds before timeout (headers, credentials, response parsing preserved).
 *  - Request times out after configured duration (both stalled fetch and stalled body read)
 *    without automatic retries.
 *  - Network failures are not misclassified as timeouts.
 *  - Caller-triggered aborts (pre-aborted, in-flight, custom reason, init.signal) are not
 *    misclassified as timeouts.
 *  - HTTP 401, 403, and 500 responses retain existing status, code, CSRF, and event behavior.
 *  - Timeout timers and caller AbortSignal listeners are cleaned up reliably across all paths:
 *    success, HTTP error, network failure, timeout, and caller cancellation.
 *  - Existing API behaviors (CSRF deduplication, publicAuthRequest, blob downloads) stay compatible.
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  api,
  API_TIMEOUT_ERROR_CODE,
  ApiRequestError,
  ApiTimeoutError,
  bootstrapCsrfToken,
  clearInMemoryCsrfToken,
  DEFAULT_API_TIMEOUT_MS,
  fetchWithTimeout,
  getInMemoryCsrfScope,
  getInMemoryCsrfToken,
  isApiTimeoutError,
  isRequestAbortError,
  setInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  });
}

function createSignalAwareHangingFetch(onCall?: (url: string, init?: RequestInit) => void): typeof fetch {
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

function installTimerTracker() {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();
  const scheduledDelays: number[] = [];
  let clearCount = 0;

  globalThis.setTimeout = ((
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ): ReturnType<typeof setTimeout> => {
    scheduledDelays.push(typeof timeout === 'number' ? timeout : 0);
    let handle!: ReturnType<typeof setTimeout>;
    const wrapped = (...cbArgs: unknown[]) => {
      activeTimers.delete(handle);
      if (typeof handler === 'function') {
        handler(...cbArgs);
      }
    };
    handle = originalSetTimeout(wrapped, timeout, ...args);
    activeTimers.add(handle);
    return handle;
  }) as typeof setTimeout;

  globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
    if (handle !== undefined && activeTimers.has(handle)) {
      activeTimers.delete(handle);
      clearCount += 1;
    }
    return originalClearTimeout(handle);
  }) as typeof clearTimeout;

  return {
    get activeCount() {
      return activeTimers.size;
    },
    get scheduledCount() {
      return scheduledDelays.length;
    },
    get clearCount() {
      return clearCount;
    },
    scheduledDelays,
    restore() {
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    },
  };
}

function createTrackedAbortController() {
  const controller = new AbortController();
  const originalAdd = controller.signal.addEventListener.bind(controller.signal);
  const originalRemove = controller.signal.removeEventListener.bind(controller.signal);
  let activeListeners = 0;

  controller.signal.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) => {
    if (type === 'abort') activeListeners += 1;
    return originalAdd(type, listener, options);
  }) as typeof controller.signal.addEventListener;

  controller.signal.removeEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions
  ) => {
    if (type === 'abort') activeListeners = Math.max(0, activeListeners - 1);
    return originalRemove(type, listener, options);
  }) as typeof controller.signal.removeEventListener;

  return {
    controller,
    get activeListeners() {
      return activeListeners;
    },
  };
}

describe('Phase 11B.1.8 — Step 3C.1: Bounded API Request Timeout Hardening', () => {
  let originalFetch: typeof fetch;
  let originalWindow: unknown;
  let unauthorizedEvents: number;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    originalWindow = (globalThis as Record<string, unknown>).window;
    unauthorizedEvents = 0;
    clearInMemoryCsrfToken();

    (globalThis as Record<string, unknown>).window = {
      dispatchEvent: (event: Event) => {
        if (event?.type === 'auth_unauthorized') {
          unauthorizedEvents += 1;
        }
        return true;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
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

  it('defaults to 15 seconds and times out stalled requests cleanly without real-time waiting', async (t) => {
    assert.equal(DEFAULT_API_TIMEOUT_MS, 15_000);
    t.mock.timers.enable({ apis: ['setTimeout'] });

    let capturedSignal: AbortSignal | undefined;
    let fetchCalls = 0;
    globalThis.fetch = createSignalAwareHangingFetch((_url, init) => {
      fetchCalls += 1;
      capturedSignal = init?.signal ?? undefined;
    });

    let settled = false;
    const pending = api.auth.me().then(
      () => {
        settled = true;
      },
      (err) => {
        settled = true;
        return err;
      }
    );

    assert.equal(fetchCalls, 1);
    assert.ok(capturedSignal, 'fetch must receive an AbortSignal');
    assert.equal(capturedSignal.aborted, false);

    // Just before 15 seconds: still pending
    t.mock.timers.tick(14_999);
    await Promise.resolve();
    assert.equal(settled, false);
    assert.equal(capturedSignal.aborted, false);

    // At 15 seconds: aborts and rejects with ApiTimeoutError
    t.mock.timers.tick(1);
    const error = await pending;

    assert.equal(capturedSignal.aborted, true);
    assert.equal(fetchCalls, 1, 'timed out request must not automatically retry');
    assert.ok(error instanceof ApiTimeoutError);
    assert.ok(error instanceof ApiRequestError);
    assert.equal(error.code, API_TIMEOUT_ERROR_CODE);
    assert.equal(error.status, undefined);
    assert.equal(error.timeoutMs, 15_000);
    assert.equal(isApiTimeoutError(error), true);
    assert.equal(isRequestAbortError(error), false);
  });

  it('fails closed to 15 seconds on invalid timeout overrides and caps excessive values', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    for (const invalidTimeout of [0, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
      globalThis.fetch = createSignalAwareHangingFetch();
      const promise = api.auth.me({ timeoutMs: invalidTimeout });

      t.mock.timers.tick(14_999);
      await Promise.resolve();
      t.mock.timers.tick(1);

      await assert.rejects(
        () => promise,
        (err: unknown) => {
          assert.ok(err instanceof ApiTimeoutError);
          assert.equal(err.timeoutMs, DEFAULT_API_TIMEOUT_MS);
          return true;
        }
      );
    }

    // Excessive timeoutMs is bounded to 60s max so requests cannot hang indefinitely
    globalThis.fetch = createSignalAwareHangingFetch();
    const cappedPromise = api.auth.me({ timeoutMs: 999_999 });
    t.mock.timers.tick(60_000);

    await assert.rejects(
      () => cappedPromise,
      (err: unknown) => {
        assert.ok(err instanceof ApiTimeoutError);
        assert.equal(err.timeoutMs, 60_000);
        return true;
      }
    );
  });

  it('succeeds before timeout and preserves headers, credentials, and parsed payload', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    const deferred = createDeferred<Response>();
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = typeof input === 'string' ? input : input.toString();
      capturedInit = init;
      return deferred.promise;
    }) as typeof fetch;

    const mePromise = api.auth.me({ timeoutMs: 500 });

    t.mock.timers.tick(250);
    deferred.resolve(
      createJsonResponse({
        success: true,
        data: { id: 'u1', name: 'Alice', email: 'alice@example.com' },
      })
    );

    const user = await mePromise;
    assert.equal(user.id, 'u1');
    assert.equal(user.email, 'alice@example.com');
    assert.equal(capturedUrl, '/api/auth/me');
    assert.equal(capturedInit?.method, 'GET');
    assert.equal(capturedInit?.credentials, 'include');
    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers['Content-Type'], 'application/json');
    assert.equal(headers['X-CSRF-Token'], undefined);
    assert.equal(headers.Authorization, undefined);

    // Advancing past original timeout after success causes no side effects
    t.mock.timers.tick(1_000);
  });

  it('times out after configured duration for /api/auth/csrf, /api/auth/me, and stalled body reads', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    // 1. Stalled /api/auth/csrf
    let csrfCalls = 0;
    globalThis.fetch = createSignalAwareHangingFetch(() => {
      csrfCalls += 1;
    });

    const csrfPromise = api.auth.getCsrf({ timeoutMs: 300 });
    t.mock.timers.tick(300);
    await assert.rejects(
      () => csrfPromise,
      (err: unknown) => {
        assert.ok(isApiTimeoutError(err));
        assert.equal(err.timeoutMs, 300);
        return true;
      }
    );
    assert.equal(csrfCalls, 1, 'timed out CSRF bootstrap must not retry automatically');

    // Subsequent call after timeout succeeds (in-flight lock was cleared)
    globalThis.fetch = (async () =>
      createJsonResponse({
        success: true,
        csrfToken: 'fresh-csrf-token',
        scope: 'anonymous',
      })) as typeof fetch;

    const recovered = await api.auth.getCsrf();
    assert.equal(recovered.csrfToken, 'fresh-csrf-token');
    assert.equal(recovered.scope, 'anonymous');

    // 2. Stalled response.json() body read must reject as ApiTimeoutError (not invalid JSON)
    globalThis.fetch = (async () => {
      const stalledResponse = {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => new Promise(() => {}),
      } as unknown as Response;
      return stalledResponse;
    }) as typeof fetch;

    const stalledBodyPromise = api.auth.me({ timeoutMs: 200 });
    t.mock.timers.tick(200);
    await assert.rejects(
      () => stalledBodyPromise,
      (err: unknown) => {
        assert.ok(isApiTimeoutError(err));
        assert.equal(err.code, API_TIMEOUT_ERROR_CODE);
        assert.equal(err.timeoutMs, 200);
        return true;
      }
    );

    // 3. Non-signal-aware hanging fetch stub still times out deterministically
    globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
    const ignoringSignalPromise = api.auth.me({ timeoutMs: 120 });
    t.mock.timers.tick(120);
    await assert.rejects(
      () => ignoringSignalPromise,
      (err: unknown) => isApiTimeoutError(err) && err.timeoutMs === 120
    );
  });

  it('does not misclassify ordinary network failures as timeouts and does not retry', async () => {
    let fetchCalls = 0;
    const networkError = new TypeError('Failed to fetch');

    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw networkError;
    }) as typeof fetch;

    await assert.rejects(
      () => api.auth.me({ timeoutMs: 500 }),
      (err: unknown) => {
        assert.strictEqual(err, networkError);
        assert.equal(isApiTimeoutError(err), false);
        assert.equal(isRequestAbortError(err), false);
        assert.equal(err instanceof ApiRequestError, false);
        return true;
      }
    );
    assert.equal(fetchCalls, 1);
  });

  it('does not misclassify caller-triggered aborts (in-flight, pre-aborted, custom reason, init.signal) as timeouts', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    // 1. In-flight caller abort
    const caller1 = new AbortController();
    let capturedSignal1: AbortSignal | undefined;
    globalThis.fetch = createSignalAwareHangingFetch((_url, init) => {
      capturedSignal1 = init?.signal ?? undefined;
    });

    const p1 = api.auth.me({ timeoutMs: 5_000, signal: caller1.signal });
    t.mock.timers.tick(100);
    caller1.abort();

    await assert.rejects(
      () => p1,
      (err: unknown) => {
        assert.equal(isApiTimeoutError(err), false);
        assert.equal(isRequestAbortError(err), true);
        assert.equal(err instanceof ApiRequestError, false);
        return true;
      }
    );
    assert.equal(capturedSignal1?.aborted, true);

    // Advancing past timeout after caller abort has no further effect
    t.mock.timers.tick(10_000);

    // 2. Pre-aborted caller signal never invokes fetch
    let preAbortedFetchCalls = 0;
    globalThis.fetch = (async () => {
      preAbortedFetchCalls += 1;
      return createJsonResponse({ success: true, data: {} });
    }) as typeof fetch;

    const caller2 = new AbortController();
    caller2.abort();

    await assert.rejects(
      () => api.auth.me({ timeoutMs: 5_000, signal: caller2.signal }),
      (err: unknown) => isRequestAbortError(err) && !isApiTimeoutError(err)
    );
    await assert.rejects(
      () => api.auth.getCsrf({ timeoutMs: 5_000, signal: caller2.signal }),
      (err: unknown) => isRequestAbortError(err) && !isApiTimeoutError(err)
    );
    assert.equal(preAbortedFetchCalls, 0);

    // 3. Caller abort with custom reason preserves reason and is not classified as timeout
    const caller3 = new AbortController();
    const customReason = new Error('Navigation cancelled request');
    globalThis.fetch = createSignalAwareHangingFetch();
    const p3 = api.auth.getCsrf({ timeoutMs: 5_000, signal: caller3.signal });
    caller3.abort(customReason);

    await assert.rejects(
      () => p3,
      (err: unknown) => err === customReason && !isApiTimeoutError(err)
    );

    // 4. Caller-provided init.signal in fetchWithTimeout is respected without mutating init
    const caller4 = new AbortController();
    const callerInit: RequestInit = { method: 'GET', signal: caller4.signal };
    globalThis.fetch = createSignalAwareHangingFetch();
    const p4 = fetchWithTimeout('/api/test', callerInit, { timeoutMs: 5_000 }, async (res) =>
      res.json()
    );
    caller4.abort();

    await assert.rejects(
      () => p4,
      (err: unknown) => isRequestAbortError(err) && !isApiTimeoutError(err)
    );
    assert.strictEqual(callerInit.signal, caller4.signal, 'caller init object must not be mutated');

    // 5. Direct fetchWithTimeout also bounds stalled response body consumption
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        headers: new Headers(),
        text: () => new Promise<string>(() => {}),
      }) as unknown as Response) as typeof fetch;

    const p5 = fetchWithTimeout(
      '/api/test',
      { method: 'GET' },
      { timeoutMs: 300 },
      async (res) => res.text()
    );
    t.mock.timers.tick(300);
    await assert.rejects(
      () => p5,
      (err: unknown) => isApiTimeoutError(err) && err.timeoutMs === 300
    );
  });

  it('preserves HTTP 401, 403, and 500 status/error/CSRF/event behavior', async () => {
    // 401 on /api/auth/me: preserves anonymous CSRF and suppresses auth_unauthorized event
    setInMemoryCsrfToken('anon-token', 'anonymous');
    globalThis.fetch = (async () =>
      createJsonResponse({ success: false, error: 'Authentication required' }, 401)) as typeof fetch;

    await assert.rejects(
      () => api.auth.me(),
      (err: unknown) => {
        assert.ok(err instanceof ApiRequestError);
        assert.equal(isApiTimeoutError(err), false);
        assert.equal(err.status, 401);
        assert.equal(err.message, 'Authentication required');
        return true;
      }
    );
    assert.equal(getInMemoryCsrfToken(), 'anon-token');
    assert.equal(getInMemoryCsrfScope(), 'anonymous');
    assert.equal(unauthorizedEvents, 0);

    // 401 on authenticated resource endpoint: clears authenticated CSRF and dispatches event
    setInMemoryCsrfToken('auth-token', 'authenticated');
    await assert.rejects(
      () => api.accounts.getAll(),
      (err: unknown) => err instanceof ApiRequestError && err.status === 401
    );
    assert.equal(getInMemoryCsrfToken(), null);
    assert.equal(unauthorizedEvents, 1);

    // 403 preserves status, message, and code
    globalThis.fetch = (async () =>
      createJsonResponse(
        { success: false, error: 'Forbidden action', code: 'ACCESS_DENIED' },
        403
      )) as typeof fetch;

    await assert.rejects(
      () => api.auth.me(),
      (err: unknown) => {
        assert.ok(err instanceof ApiRequestError);
        assert.equal(isApiTimeoutError(err), false);
        assert.equal(err.status, 403);
        assert.equal(err.code, 'ACCESS_DENIED');
        assert.equal(err.message, 'Forbidden action');
        return true;
      }
    );

    // 500 preserves status and message without retrying
    let calls500 = 0;
    globalThis.fetch = (async () => {
      calls500 += 1;
      return createJsonResponse(
        { success: false, error: 'Database temporarily unavailable' },
        500
      );
    }) as typeof fetch;

    await assert.rejects(
      () => api.auth.me(),
      (err: unknown) => {
        assert.ok(err instanceof ApiRequestError);
        assert.equal(isApiTimeoutError(err), false);
        assert.equal(err.status, 500);
        assert.equal(err.message, 'Database temporarily unavailable');
        return true;
      }
    );
    assert.equal(calls500, 1);

    // 500 on /api/auth/csrf preserves existing CSRF clear and ApiRequestError(500)
    setInMemoryCsrfToken('existing-token', 'authenticated');
    await assert.rejects(
      () => api.auth.getCsrf({ force: true }),
      (err: unknown) => err instanceof ApiRequestError && err.status === 500
    );
    assert.equal(getInMemoryCsrfToken(), null);
  });

  it('cleans up timeout timers and caller AbortSignal listeners in every completion path', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const tracker = installTimerTracker();
    try {
      // 1. Successful response
      const c1 = createTrackedAbortController();
      globalThis.fetch = (async () =>
        createJsonResponse({
          success: true,
          data: { id: 'u1', name: 'A', email: 'a@example.com' },
        })) as typeof fetch;
      await api.auth.me({ timeoutMs: 2_000, signal: c1.controller.signal });
      assert.equal(tracker.activeCount, 0, 'timer leaked after success');
      assert.equal(tracker.clearCount, 1, 'clearTimeout must be invoked after success');
      assert.equal(c1.activeListeners, 0, 'abort listener leaked after success');

      // 2. HTTP error response (500)
      const c2 = createTrackedAbortController();
      globalThis.fetch = (async () =>
        createJsonResponse({ success: false, error: 'Server error' }, 500)) as typeof fetch;
      await assert.rejects(() => api.auth.me({ timeoutMs: 2_000, signal: c2.controller.signal }));
      assert.equal(tracker.activeCount, 0, 'timer leaked after HTTP error');
      assert.equal(tracker.clearCount, 2, 'clearTimeout must be invoked after HTTP error');
      assert.equal(c2.activeListeners, 0, 'abort listener leaked after HTTP error');

      // 3. Network failure
      const c3 = createTrackedAbortController();
      globalThis.fetch = (async () => {
        throw new TypeError('Network down');
      }) as typeof fetch;
      await assert.rejects(() => api.auth.me({ timeoutMs: 2_000, signal: c3.controller.signal }));
      assert.equal(tracker.activeCount, 0, 'timer leaked after network failure');
      assert.equal(tracker.clearCount, 3, 'clearTimeout must be invoked after network failure');
      assert.equal(c3.activeListeners, 0, 'abort listener leaked after network failure');

      // 4. Caller-triggered cancellation (in-flight)
      const c4 = createTrackedAbortController();
      globalThis.fetch = createSignalAwareHangingFetch();
      const cancelPromise = api.auth.me({ timeoutMs: 2_000, signal: c4.controller.signal });
      c4.controller.abort();
      await assert.rejects(() => cancelPromise);
      assert.equal(tracker.activeCount, 0, 'timer leaked after caller cancellation');
      assert.equal(tracker.clearCount, 4, 'clearTimeout must be invoked after caller cancellation');
      assert.equal(c4.activeListeners, 0, 'abort listener leaked after caller cancellation');

      // 5. Timeout (deterministic fake timer — zero real-time waiting)
      const c5 = createTrackedAbortController();
      globalThis.fetch = createSignalAwareHangingFetch();
      const timeoutPromise = api.auth.me({ timeoutMs: 2_000, signal: c5.controller.signal });
      assert.equal(tracker.activeCount, 1, 'timer should be active while request is pending');
      t.mock.timers.tick(2_000);
      await assert.rejects(
        () => timeoutPromise,
        (err: unknown) => isApiTimeoutError(err) && err.timeoutMs === 2_000
      );
      assert.equal(tracker.activeCount, 0, 'timer leaked after timeout');
      assert.equal(c5.activeListeners, 0, 'abort listener leaked after timeout');

      // 6. Pre-aborted caller signal never schedules a timer or attaches a listener
      const scheduledBefore = tracker.scheduledCount;
      const c6 = createTrackedAbortController();
      c6.controller.abort();
      await assert.rejects(() => api.auth.me({ timeoutMs: 2_000, signal: c6.controller.signal }));
      assert.equal(tracker.scheduledCount, scheduledBefore);
      assert.equal(tracker.activeCount, 0);
      assert.equal(c6.activeListeners, 0);
    } finally {
      tracker.restore();
    }
  });

  it('bounds publicAuthRequest and blob downloads while keeping CSRF deduplication compatible', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });

    // 1. Concurrent bootstrapCsrfToken() calls still deduplicate to 1 fetch
    let csrfFetchCount = 0;
    const csrfDeferred = createDeferred<Response>();
    globalThis.fetch = (() => {
      csrfFetchCount += 1;
      return csrfDeferred.promise;
    }) as typeof fetch;

    const pA = bootstrapCsrfToken();
    const pB = bootstrapCsrfToken();
    assert.equal(csrfFetchCount, 1);

    csrfDeferred.resolve(
      createJsonResponse({
        success: true,
        csrfToken: 'dedup-token',
        scope: 'anonymous',
      })
    );
    const [rA, rB] = await Promise.all([pA, pB]);
    assert.equal(rA.csrfToken, 'dedup-token');
    assert.equal(rB.csrfToken, 'dedup-token');

    // 2. publicAuthRequest (password reset) times out cleanly at 15s default
    globalThis.fetch = createSignalAwareHangingFetch();
    const resetPromise = api.auth.requestPasswordReset('user@example.com');
    await Promise.resolve();
    t.mock.timers.tick(DEFAULT_API_TIMEOUT_MS);
    await assert.rejects(
      () => resetPromise,
      (err: unknown) => isApiTimeoutError(err) && err.timeoutMs === DEFAULT_API_TIMEOUT_MS
    );

    // 3. downloadAuthenticatedBlob (tax export) times out cleanly at 15s default
    globalThis.fetch = createSignalAwareHangingFetch();
    const exportPromise = api.tax.exportReport('2025-26', 'csv');
    t.mock.timers.tick(DEFAULT_API_TIMEOUT_MS);
    await assert.rejects(
      () => exportPromise,
      (err: unknown) => isApiTimeoutError(err) && err.timeoutMs === DEFAULT_API_TIMEOUT_MS
    );

    // 4. downloadAuthenticatedBlob preserves 401 handling when response returns before timeout
    setInMemoryCsrfToken('session-token', 'authenticated');
    globalThis.fetch = (async () =>
      new Response('Unauthorized', { status: 401 })) as typeof fetch;
    await assert.rejects(
      () => api.tax.exportReport('2025-26', 'csv'),
      (err: unknown) => err instanceof ApiRequestError && err.status === 401
    );
    assert.equal(getInMemoryCsrfToken(), null);
    assert.equal(unauthorizedEvents, 1);
  });
});

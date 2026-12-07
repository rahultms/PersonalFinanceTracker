import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  AUTH_FORM_FALLBACK_ERROR_MESSAGE,
  AUTH_FORM_TIMEOUT_ERROR_MESSAGE,
  createAuthScreenHandlers,
  resolveAuthFormErrorMessage,
  runWithSubmissionLock,
  type AuthScreenMode,
} from '../frontend/src/features/auth/pages/AuthScreen.tsx';
import {
  createAuthStateController,
  executeCredentialAuthAction,
  SAFE_AUTH_PAYLOAD_ERROR_MESSAGE,
} from '../frontend/src/context/AuthContext.tsx';
import { resolveAuthGateView } from '../frontend/src/app/App.tsx';
import {
  api,
  ApiRequestError,
  ApiTimeoutError,
  clearInMemoryCsrfToken,
  getInMemoryCsrfScope,
  getInMemoryCsrfToken,
  setInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';
import type { User } from '../frontend/src/types/index.ts';

const REPO_ROOT = process.cwd();

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const VALID_USER: User = {
  id: 'usr-r4-001',
  name: 'R4 Test User',
  email: 'r4@example.com',
  currency: 'INR',
  timezone: 'Asia/Kolkata',
};

function createTestHarness(initialMode: AuthScreenMode = 'login', demoLoginEnabled = true) {
  const lockRef = { current: false };
  let mode: AuthScreenMode = initialMode;
  let name = 'Rahul Sharma';
  let email = 'rahul@example.com';
  let password = 'Password123!';
  let currency = 'USD';
  let isLoading = false;
  let isDemoLoading = false;

  const successToasts: string[] = [];
  const errorToasts: string[] = [];
  const loginCalls: Array<{ email: string; password: string }> = [];
  const registerCalls: Array<{ name: string; email: string; password: string; currency?: string }> =
    [];
  let demoCalls = 0;

  let loginImpl: (e: string, p: string) => Promise<void> = async () => {};
  let registerImpl: (d: {
    name: string;
    email: string;
    password: string;
    currency?: string;
  }) => Promise<void> = async () => {};
  let demoImpl: () => Promise<void> = async () => {};

  const handlers = createAuthScreenHandlers({
    lockRef,
    getMode: () => mode,
    getFormValues: () => ({ name, email, password, currency }),
    isBusy: () => isLoading || isDemoLoading,
    demoLoginEnabled,
    login: async (e, p) => {
      loginCalls.push({ email: e, password: p });
      return loginImpl(e, p);
    },
    register: async (data) => {
      registerCalls.push(data);
      return registerImpl(data);
    },
    loadDemoUser: async () => {
      demoCalls += 1;
      return demoImpl();
    },
    setIsLoading: (v) => {
      isLoading = v;
    },
    setIsDemoLoading: (v) => {
      isDemoLoading = v;
    },
    setPassword: (v) => {
      password = v;
    },
    setMode: (next) => {
      mode = next;
    },
    toastSuccess: (msg) => {
      successToasts.push(msg);
    },
    toastError: (msg) => {
      errorToasts.push(msg);
    },
  });

  const makeSubmitEvent = () => {
    let prevented = false;
    return {
      preventDefault: () => {
        prevented = true;
      },
      wasPrevented: () => prevented,
    };
  };

  return {
    lockRef,
    handlers,
    makeSubmitEvent,
    setLoginImpl: (fn: typeof loginImpl) => {
      loginImpl = fn;
    },
    setRegisterImpl: (fn: typeof registerImpl) => {
      registerImpl = fn;
    },
    setDemoImpl: (fn: typeof demoImpl) => {
      demoImpl = fn;
    },
    getState: () => ({
      mode,
      name,
      email,
      password,
      currency,
      isLoading,
      isDemoLoading,
      isBusy: isLoading || isDemoLoading,
      locked: lockRef.current,
    }),
    loginCalls,
    registerCalls,
    getDemoCalls: () => demoCalls,
    successToasts,
    errorToasts,
  };
}

describe('Phase 11B.1.8 — R-4: Minimal Auth Flow Hardening', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearInMemoryCsrfToken();
  });

  it('1. Blocks rapid duplicate Login submissions synchronously before React state commits', async () => {
    const h = createTestHarness('login');
    const deferred = createDeferred<void>();
    h.setLoginImpl(() => deferred.promise);

    // Fire two rapid submit events back-to-back in the same synchronous tick
    const p1 = h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.equal(h.lockRef.current, true, 'Submission lock must be acquired synchronously');
    const p2 = h.handlers.handleSubmit(h.makeSubmitEvent());

    assert.equal(h.loginCalls.length, 1, 'Duplicate Login submission must be blocked');
    assert.equal(h.getState().isLoading, true);

    deferred.resolve();
    await Promise.all([p1, p2]);

    assert.equal(h.loginCalls.length, 1);
    assert.equal(h.lockRef.current, false);
    assert.equal(h.getState().isLoading, false);
    assert.deepEqual(h.successToasts, ['Welcome back!']);
  });

  it('2. Blocks rapid duplicate Register submissions synchronously', async () => {
    const h = createTestHarness('register');
    const deferred = createDeferred<void>();
    h.setRegisterImpl(() => deferred.promise);

    const p1 = h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.equal(h.lockRef.current, true);
    const p2 = h.handlers.handleSubmit(h.makeSubmitEvent());

    assert.equal(h.registerCalls.length, 1, 'Duplicate Register submission must be blocked');
    assert.equal(h.getState().isLoading, true);

    deferred.resolve();
    await Promise.all([p1, p2]);

    assert.equal(h.registerCalls.length, 1);
    assert.equal(h.lockRef.current, false);
    assert.equal(h.getState().isLoading, false);
    assert.deepEqual(h.successToasts, ['Account created successfully!']);
  });

  it('3. Prevents Demo Login and Login/Register form submission from overlapping in either order', async () => {
    // 3a. Demo Login first -> form submit blocked
    const h1 = createTestHarness('login', true);
    const demoDeferred = createDeferred<void>();
    h1.setDemoImpl(() => demoDeferred.promise);

    const pDemo = h1.handlers.handleLaunchDemo();
    assert.equal(h1.lockRef.current, true);
    assert.equal(h1.getState().isDemoLoading, true);

    await h1.handlers.handleSubmit(h1.makeSubmitEvent());
    assert.equal(h1.loginCalls.length, 0, 'Form login must not overlap in-flight Demo Login');
    assert.equal(h1.getDemoCalls(), 1);

    demoDeferred.resolve();
    await pDemo;
    assert.equal(h1.lockRef.current, false);
    assert.equal(h1.getState().isDemoLoading, false);

    // 3b. Login first -> Demo Login blocked
    const h2 = createTestHarness('login', true);
    const loginDeferred = createDeferred<void>();
    h2.setLoginImpl(() => loginDeferred.promise);

    const pLogin = h2.handlers.handleSubmit(h2.makeSubmitEvent());
    assert.equal(h2.lockRef.current, true);

    await h2.handlers.handleLaunchDemo();
    assert.equal(h2.getDemoCalls(), 0, 'Demo Login must not overlap in-flight form login');
    assert.equal(h2.loginCalls.length, 1);

    loginDeferred.resolve();
    await pLogin;
    assert.equal(h2.lockRef.current, false);
  });

  it('4. Releases submission lock reliably after success, failure, and timeout', async () => {
    const lockRef = { current: false };

    // 4a. Success
    const ranSuccess = await runWithSubmissionLock(lockRef, async () => {});
    assert.equal(ranSuccess, true);
    assert.equal(lockRef.current, false);

    // 4b. Failure
    await assert.rejects(
      runWithSubmissionLock(lockRef, async () => {
        assert.equal(lockRef.current, true);
        throw new ApiRequestError('Invalid email or password', 401);
      }),
      /Invalid email or password/
    );
    assert.equal(lockRef.current, false, 'Lock must release after failure');

    // 4c. Timeout
    await assert.rejects(
      runWithSubmissionLock(lockRef, async () => {
        assert.equal(lockRef.current, true);
        throw new ApiTimeoutError(15_000);
      }),
      ApiTimeoutError
    );
    assert.equal(lockRef.current, false, 'Lock must release after timeout');

    // Subsequent submission succeeds after failure and timeout
    const h = createTestHarness('login');
    h.setLoginImpl(async () => {
      throw new ApiTimeoutError(15_000);
    });
    await h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.equal(h.lockRef.current, false);
    assert.equal(h.getState().isLoading, false);

    h.setLoginImpl(async () => {});
    await h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.equal(h.loginCalls.length, 2, 'Retry after timeout must be allowed');
    assert.equal(h.lockRef.current, false);
  });

  it('5. Blocks Forgot Password and mode toggle while a request is in flight, then allows them afterward', async () => {
    const h = createTestHarness('login');
    const deferred = createDeferred<void>();
    h.setLoginImpl(() => deferred.promise);

    const pLogin = h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.equal(h.getState().isBusy, true);

    // Mid-flight navigation attempts must be ignored without clearing password
    h.handlers.handleOpenForgotPassword();
    assert.equal(h.getState().mode, 'login');
    assert.equal(h.getState().password, 'Password123!');

    h.handlers.handleToggleMode();
    assert.equal(h.getState().mode, 'login');
    assert.equal(h.getState().password, 'Password123!');

    deferred.reject(new ApiRequestError('Invalid email or password', 401));
    await pLogin;

    // After failure, mode toggle and Forgot Password work normally again
    assert.equal(h.getState().isBusy, false);
    h.handlers.handleToggleMode();
    assert.equal(h.getState().mode, 'register');
    assert.equal(h.getState().password, '');

    h.handlers.handleOpenForgotPassword();
    assert.equal(h.getState().mode, 'forgot-password');
  });

  it('6. Disables inputs, currency Select, Forgot Password, mode toggle, and buttons during submission in AuthScreen JSX', () => {
    const source = fs.readFileSync(
      path.resolve(REPO_ROOT, 'frontend/src/features/auth/pages/AuthScreen.tsx'),
      'utf8'
    );

    assert.ok(source.includes('const submissionLockRef = useRef(false);'));
    assert.ok(source.includes('const isSubmitting = isLoading || isDemoLoading;'));
    assert.ok(source.includes('aria-busy={isSubmitting || undefined}'));

    // Verify every interactive form control in AuthScreen is bound to disabled={isSubmitting}
    const disabledOccurrences = source.match(/disabled=\{isSubmitting\}/g) ?? [];
    // Expected: Demo Button, Full Name Input, Email Input, Password Input, Forgot Password button,
    // Currency Select, Submit Button, Toggle Mode button -> 8 controls
    assert.equal(
      disabledOccurrences.length,
      8,
      `Expected all 8 auth controls to bind disabled={isSubmitting}, found ${disabledOccurrences.length}`
    );

    // Ensure Forgot Password and Toggle Mode delegate to the guarded handlers
    assert.ok(source.includes('onClick={handleOpenForgotPassword}'));
    assert.ok(source.includes('onClick={handleToggleMode}'));
  });

  it('7. Preserves existing form values and keeps AuthScreen mounted after failed Login/Register', async () => {
    const controller = createAuthStateController();
    controller.applyUnauthenticated();

    const h = createTestHarness('register');
    h.setRegisterImpl(async () => {
      throw new ApiRequestError('An account with this email already exists', 409);
    });

    await h.handlers.handleSubmit(h.makeSubmitEvent());

    // Form state survives intact
    assert.equal(h.getState().mode, 'register');
    assert.equal(h.getState().name, 'Rahul Sharma');
    assert.equal(h.getState().email, 'rahul@example.com');
    assert.equal(h.getState().password, 'Password123!');
    assert.equal(h.getState().currency, 'USD');
    assert.equal(h.getState().isLoading, false);
    assert.equal(h.lockRef.current, false);

    // Global auth gate stays unauthenticated (never flickers to loading or unmounts AuthScreen)
    assert.equal(controller.getState().authInitStatus, 'unauthenticated');
    assert.equal(
      resolveAuthGateView({
        isLoading: controller.getState().authInitStatus === 'loading',
        isAuthenticated: false,
        authInitStatus: controller.getState().authInitStatus,
        authInitError: controller.getState().authInitError,
      }),
      'unauthenticated'
    );
  });

  it('8. Maps ApiTimeoutError to safe timeout copy without exposing internal milliseconds', async () => {
    const timeoutErr = new ApiTimeoutError(15_000);
    assert.equal(timeoutErr instanceof ApiRequestError, true);

    const resolved = resolveAuthFormErrorMessage(timeoutErr);
    assert.equal(resolved, AUTH_FORM_TIMEOUT_ERROR_MESSAGE);
    assert.ok(!resolved.includes('15000'));
    assert.ok(!resolved.includes('ms'));

    const h = createTestHarness('login');
    h.setLoginImpl(async () => {
      throw timeoutErr;
    });
    await h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.deepEqual(h.errorToasts, [AUTH_FORM_TIMEOUT_ERROR_MESSAGE]);
  });

  it('9. Preserves legitimate structured backend ApiRequestError validation and authentication messages', async () => {
    const invalidCreds = new ApiRequestError('Invalid email or password', 401);
    const duplicateEmail = new ApiRequestError('An account with this email already exists', 409);
    const rateLimited = new ApiRequestError('Too many attempts. Please try again later.', 429);

    assert.equal(resolveAuthFormErrorMessage(invalidCreds), 'Invalid email or password');
    assert.equal(
      resolveAuthFormErrorMessage(duplicateEmail),
      'An account with this email already exists'
    );
    assert.equal(
      resolveAuthFormErrorMessage(rateLimited),
      'Too many attempts. Please try again later.'
    );

    const h = createTestHarness('login');
    h.setLoginImpl(async () => {
      throw invalidCreds;
    });
    await h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.deepEqual(h.errorToasts, ['Invalid email or password']);
  });

  it('10. Maps raw network TypeErrors and unexpected exceptions to fixed safe fallback copy', async () => {
    const networkErrors: unknown[] = [
      new TypeError('Failed to fetch'),
      new TypeError('Load failed'),
      new Error('connect ECONNREFUSED 127.0.0.1:5432'),
      'raw string failure',
      null,
    ];

    for (const err of networkErrors) {
      const msg = resolveAuthFormErrorMessage(err);
      assert.equal(msg, AUTH_FORM_FALLBACK_ERROR_MESSAGE);
      assert.ok(!msg.includes('Failed to fetch'));
      assert.ok(!msg.includes('Load failed'));
      assert.ok(!msg.includes('ECONNREFUSED'));
    }

    const h = createTestHarness('login');
    h.setLoginImpl(async () => {
      throw new TypeError('Failed to fetch');
    });
    await h.handlers.handleSubmit(h.makeSubmitEvent());
    assert.deepEqual(h.errorToasts, [AUTH_FORM_FALLBACK_ERROR_MESSAGE]);
  });

  it('11. Rejects Login responses with missing or malformed user payloads and clears invalid CSRF', async () => {
    const malformedPayloads = [
      null,
      {},
      { user: null, csrfToken: 'bad-auth-csrf-1' },
      { user: { id: '', name: 'A', email: 'a@b.com' }, csrfToken: 'bad-auth-csrf-2' },
      { user: { id: 'u1', name: 'A' }, csrfToken: 'bad-auth-csrf-3' },
    ];

    for (const payload of malformedPayloads) {
      const controller = createAuthStateController();
      controller.applyUnauthenticated();
      setInMemoryCsrfToken('anon-csrf', 'anonymous');

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ success: true, data: payload }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

      await assert.rejects(
        executeCredentialAuthAction(controller, () =>
          api.auth.login({ email: 'r4@example.com', password: 'Password123!' })
        ),
        (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
      );

      assert.equal(controller.getState().authInitStatus, 'unauthenticated');
      assert.equal(controller.getState().user, null);
      assert.equal(
        getInMemoryCsrfToken(),
        null,
        'Invalid authenticated CSRF token set by malformed login response must be cleared'
      );
    }
  });

  it('12. Rejects Register responses with missing or malformed user payloads and clears invalid CSRF', async () => {
    const controller = createAuthStateController();
    controller.applyUnauthenticated();
    setInMemoryCsrfToken('anon-csrf', 'anonymous');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            user: { id: 'u2', name: '   ', email: 'bad@example.com' },
            csrfToken: 'bad-register-auth-csrf',
          },
        }),
        {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }
      )) as typeof fetch;

    await assert.rejects(
      executeCredentialAuthAction(controller, () =>
        api.auth.register({
          name: 'Test',
          email: 'bad@example.com',
          password: 'Password123!',
          currency: 'INR',
        })
      ),
      (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
    );

    assert.equal(controller.getState().authInitStatus, 'unauthenticated');
    assert.equal(controller.getState().user, null);
    assert.equal(
      getInMemoryCsrfToken(),
      null,
      'Invalid authenticated CSRF token set by malformed register response must be cleared'
    );
  });

  it('13. Rejects invalid user passed directly to controller.applyAuthenticated', () => {
    const controller = createAuthStateController();
    controller.applyUnauthenticated();

    assert.equal(controller.applyAuthenticated(undefined as unknown as User), false);
    assert.equal(controller.applyAuthenticated(null as unknown as User), false);
    assert.equal(controller.applyAuthenticated({ id: '', name: 'X', email: 'x@y.com' } as User), false);
    assert.equal(controller.getState().authInitStatus, 'unauthenticated');
    assert.equal(controller.getState().user, null);

    // Valid user succeeds cleanly
    assert.equal(controller.applyAuthenticated(VALID_USER), true);
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, VALID_USER);
  });

  it('14. Stale malformed auth request does not clear CSRF or overwrite state belonging to a newer auth action', async () => {
    const controller = createAuthStateController();
    controller.applyUnauthenticated();

    const staleRequest = createDeferred<unknown>();
    const newerRequest = createDeferred<{ user: User; csrfToken: string }>();

    // Action A starts first and remains pending
    const actionAPromise = executeCredentialAuthAction(controller, () => staleRequest.promise);

    // Newer Action B starts, establishes valid authenticated CSRF & session
    const actionBPromise = executeCredentialAuthAction(controller, async () => {
      const payload = await newerRequest.promise;
      setInMemoryCsrfToken(payload.csrfToken, 'authenticated');
      return payload;
    });

    newerRequest.resolve({ user: VALID_USER, csrfToken: 'fresh-valid-auth-csrf' });
    const appliedB = await actionBPromise;

    assert.equal(appliedB, true);
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, VALID_USER);
    assert.equal(getInMemoryCsrfToken(), 'fresh-valid-auth-csrf');

    // Now stale Action A resolves with a malformed payload
    staleRequest.resolve({ user: null });
    await assert.rejects(
      actionAPromise,
      (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
    );

    // Newer Action B's authenticated user and CSRF token remain completely untouched
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, VALID_USER);
    assert.equal(
      getInMemoryCsrfToken(),
      'fresh-valid-auth-csrf',
      'Stale failed payload validation must NOT clear newer action CSRF token'
    );
  });

  it('15. R-4.1: Older real api.auth.login() A resolving late with valid user and different CSRF token cannot overwrite newer Login B token or user', async () => {
    const controller = createAuthStateController();
    controller.applyUnauthenticated();
    setInMemoryCsrfToken('anon.bootstrap-login-race-1', 'anonymous');

    const userA: User = {
      id: 'usr-login-a',
      name: 'User A',
      email: 'a@example.com',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    };
    const userB: User = {
      id: 'usr-login-b',
      name: 'User B',
      email: 'b@example.com',
      currency: 'USD',
      timezone: 'UTC',
    };

    const deferredLoginA = createDeferred<Response>();
    const deferredLoginB = createDeferred<Response>();
    let loginFetchCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      assert.equal(url, '/api/auth/login');
      loginFetchCount += 1;
      return loginFetchCount === 1 ? deferredLoginA.promise : deferredLoginB.promise;
    }) as typeof fetch;

    // Start older Login A and keep it in flight
    const loginAPromise = executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: userA.email, password: 'PasswordA1!' })
    );

    // Start newer Login B and resolve it first
    const loginBPromise = executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: userB.email, password: 'PasswordB1!' })
    );

    deferredLoginB.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { user: userB, csrfToken: 'sess.fresh-login-b' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const appliedB = await loginBPromise;
    assert.equal(appliedB, true);
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB);
    assert.equal(getInMemoryCsrfToken(), 'sess.fresh-login-b');
    assert.equal(getInMemoryCsrfScope(), 'authenticated');

    // Now older Login A resolves late with valid userA and a different CSRF token
    deferredLoginA.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { user: userA, csrfToken: 'sess.stale-login-a' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const appliedA = await loginAPromise;
    assert.equal(appliedA, false, 'Superseded valid Login A must return false');
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB, 'Login B user must remain intact');
    assert.equal(
      getInMemoryCsrfToken(),
      'sess.fresh-login-b',
      'Stale Login A must NOT overwrite Login B authenticated CSRF token'
    );
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
  });

  it('16. R-4.1: Older real api.auth.login() A resolving late with malformed user and different CSRF token cannot overwrite or clear Login B state', async () => {
    const controller = createAuthStateController();
    controller.applyUnauthenticated();
    setInMemoryCsrfToken('anon.bootstrap-login-race-2', 'anonymous');

    const userB: User = {
      id: 'usr-login-b2',
      name: 'User B2',
      email: 'b2@example.com',
      currency: 'USD',
      timezone: 'UTC',
    };

    const deferredLoginA = createDeferred<Response>();
    const deferredLoginB = createDeferred<Response>();
    let loginFetchCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      assert.equal(url, '/api/auth/login');
      loginFetchCount += 1;
      return loginFetchCount === 1 ? deferredLoginA.promise : deferredLoginB.promise;
    }) as typeof fetch;

    const loginAPromise = executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: 'stale@example.com', password: 'PasswordA1!' })
    );
    const loginBPromise = executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: userB.email, password: 'PasswordB2!' })
    );

    deferredLoginB.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { user: userB, csrfToken: 'sess.fresh-login-b2' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    assert.equal(await loginBPromise, true);
    assert.equal(getInMemoryCsrfToken(), 'sess.fresh-login-b2');

    // Stale Login A arrives late with malformed user AND a different csrfToken
    deferredLoginA.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { user: { id: '', name: 'Malformed' }, csrfToken: 'sess.stale-malformed-a' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await assert.rejects(
      loginAPromise,
      (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
    );

    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB);
    assert.equal(
      getInMemoryCsrfToken(),
      'sess.fresh-login-b2',
      'Stale malformed Login A must neither overwrite nor clear Login B CSRF token'
    );
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
  });

  it('17. R-4.1: Older real api.auth.register() A resolving late (valid or malformed) cannot overwrite or clear newer Register B token or user', async () => {
    const userA: User = {
      id: 'usr-reg-a',
      name: 'Reg A',
      email: 'rega@example.com',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    };
    const userB: User = {
      id: 'usr-reg-b',
      name: 'Reg B',
      email: 'regb@example.com',
      currency: 'EUR',
      timezone: 'UTC',
    };

    // 17a. Late valid Register A
    {
      const controller = createAuthStateController();
      controller.applyUnauthenticated();
      setInMemoryCsrfToken('anon.bootstrap-reg-race-1', 'anonymous');

      const deferredRegA = createDeferred<Response>();
      const deferredRegB = createDeferred<Response>();
      let regFetchCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        assert.equal(url, '/api/auth/register');
        regFetchCount += 1;
        return regFetchCount === 1 ? deferredRegA.promise : deferredRegB.promise;
      }) as typeof fetch;

      const regAPromise = executeCredentialAuthAction(controller, () =>
        api.auth.register({
          name: userA.name,
          email: userA.email,
          password: 'PasswordA1!',
          currency: 'INR',
        })
      );
      const regBPromise = executeCredentialAuthAction(controller, () =>
        api.auth.register({
          name: userB.name,
          email: userB.email,
          password: 'PasswordB1!',
          currency: 'EUR',
        })
      );

      deferredRegB.resolve(
        new Response(
          JSON.stringify({
            success: true,
            data: { user: userB, csrfToken: 'sess.fresh-reg-b' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      );

      assert.equal(await regBPromise, true);
      assert.equal(getInMemoryCsrfToken(), 'sess.fresh-reg-b');
      assert.equal(getInMemoryCsrfScope(), 'authenticated');

      deferredRegA.resolve(
        new Response(
          JSON.stringify({
            success: true,
            data: { user: userA, csrfToken: 'sess.stale-reg-a' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      );

      assert.equal(await regAPromise, false);
      assert.deepEqual(controller.getState().user, userB);
      assert.equal(getInMemoryCsrfToken(), 'sess.fresh-reg-b');
      assert.equal(getInMemoryCsrfScope(), 'authenticated');
    }

    // 17b. Late malformed Register A
    {
      const controller = createAuthStateController();
      controller.applyUnauthenticated();
      setInMemoryCsrfToken('anon.bootstrap-reg-race-2', 'anonymous');

      const deferredRegA = createDeferred<Response>();
      const deferredRegB = createDeferred<Response>();
      let regFetchCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        assert.equal(url, '/api/auth/register');
        regFetchCount += 1;
        return regFetchCount === 1 ? deferredRegA.promise : deferredRegB.promise;
      }) as typeof fetch;

      const regAPromise = executeCredentialAuthAction(controller, () =>
        api.auth.register({
          name: 'Stale Bad',
          email: 'stalebad@example.com',
          password: 'PasswordA1!',
        })
      );
      const regBPromise = executeCredentialAuthAction(controller, () =>
        api.auth.register({
          name: userB.name,
          email: userB.email,
          password: 'PasswordB1!',
        })
      );

      deferredRegB.resolve(
        new Response(
          JSON.stringify({
            success: true,
            data: { user: userB, csrfToken: 'sess.fresh-reg-b2' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      );

      assert.equal(await regBPromise, true);

      deferredRegA.resolve(
        new Response(
          JSON.stringify({
            success: true,
            data: { user: null, csrfToken: 'sess.stale-malformed-reg-a' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )
      );

      await assert.rejects(
        regAPromise,
        (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
      );

      assert.equal(controller.getState().authInitStatus, 'authenticated');
      assert.deepEqual(controller.getState().user, userB);
      assert.equal(getInMemoryCsrfToken(), 'sess.fresh-reg-b2');
      assert.equal(getInMemoryCsrfScope(), 'authenticated');
    }
  });

  it('18. R-4.1: Current-generation valid Login and Register responses commit authenticated CSRF token and user', async () => {
    // 18a. Login
    {
      const controller = createAuthStateController();
      controller.applyUnauthenticated();
      setInMemoryCsrfToken('anon.valid-login', 'anonymous');

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { user: VALID_USER, csrfToken: 'sess.valid-login-token' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const applied = await executeCredentialAuthAction(controller, () =>
        api.auth.login({ email: VALID_USER.email, password: 'Password123!' })
      );

      assert.equal(applied, true);
      assert.equal(controller.getState().authInitStatus, 'authenticated');
      assert.deepEqual(controller.getState().user, VALID_USER);
      assert.equal(getInMemoryCsrfToken(), 'sess.valid-login-token');
      assert.equal(getInMemoryCsrfScope(), 'authenticated');
    }

    // 18b. Register
    {
      const controller = createAuthStateController();
      controller.applyUnauthenticated();
      setInMemoryCsrfToken('anon.valid-register', 'anonymous');

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: { user: VALID_USER, csrfToken: 'sess.valid-register-token' },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      const applied = await executeCredentialAuthAction(controller, () =>
        api.auth.register({
          name: VALID_USER.name,
          email: VALID_USER.email,
          password: 'Password123!',
          currency: 'INR',
        })
      );

      assert.equal(applied, true);
      assert.equal(controller.getState().authInitStatus, 'authenticated');
      assert.deepEqual(controller.getState().user, VALID_USER);
      assert.equal(getInMemoryCsrfToken(), 'sess.valid-register-token');
      assert.equal(getInMemoryCsrfScope(), 'authenticated');
    }
  });

  it('19. R-4.1: Rejects missing, empty, or whitespace-only csrfToken on Login and Register safely and clears CSRF state', async () => {
    const invalidTokens: unknown[] = [undefined, null, '', '   ', 12345];

    for (const badToken of invalidTokens) {
      // Login
      const loginController = createAuthStateController();
      loginController.applyUnauthenticated();
      setInMemoryCsrfToken('anon.before-bad-csrf-login', 'anonymous');

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data:
              badToken === undefined
                ? { user: VALID_USER }
                : { user: VALID_USER, csrfToken: badToken },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        executeCredentialAuthAction(loginController, () =>
          api.auth.login({ email: VALID_USER.email, password: 'Password123!' })
        ),
        (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
      );
      assert.equal(loginController.getState().authInitStatus, 'unauthenticated');
      assert.equal(loginController.getState().user, null);
      assert.equal(getInMemoryCsrfToken(), null);
      assert.equal(getInMemoryCsrfScope(), null);

      // Register
      const regController = createAuthStateController();
      regController.applyUnauthenticated();
      setInMemoryCsrfToken('anon.before-bad-csrf-register', 'anonymous');

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            success: true,
            data:
              badToken === undefined
                ? { user: VALID_USER }
                : { user: VALID_USER, csrfToken: badToken },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;

      await assert.rejects(
        executeCredentialAuthAction(regController, () =>
          api.auth.register({
            name: VALID_USER.name,
            email: VALID_USER.email,
            password: 'Password123!',
          })
        ),
        (err: unknown) => err instanceof Error && err.message === SAFE_AUTH_PAYLOAD_ERROR_MESSAGE
      );
      assert.equal(regController.getState().authInitStatus, 'unauthenticated');
      assert.equal(regController.getState().user, null);
      assert.equal(getInMemoryCsrfToken(), null);
      assert.equal(getInMemoryCsrfScope(), null);
    }
  });
});

describe('Phase 11B.1.8 — R-4.2: Stale Credential 401 CSRF Preservation (Real API)', () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = (globalThis as Record<string, unknown>).window;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }
    clearInMemoryCsrfToken();
  });

  function installWindowEventSpy(): string[] {
    const dispatched: string[] = [];
    (globalThis as Record<string, unknown>).window = {
      dispatchEvent(event: Event) {
        dispatched.push(event.type);
        return true;
      },
    };
    return dispatched;
  }

  it('20. R-4.2: Older real api.auth.login() A returning HTTP 401 after newer Login B succeeds preserves Login B user and authenticated CSRF token', async () => {
    const dispatchedEvents = installWindowEventSpy();
    const controller = createAuthStateController();
    controller.applyUnauthenticated();
    setInMemoryCsrfToken('anon.r42-login-bootstrap', 'anonymous');

    const userB: User = {
      id: 'usr-r42-login-b',
      name: 'Fresh Login User',
      email: 'fresh.login@example.com',
      currency: 'USD',
      timezone: 'UTC',
    };

    const deferredLoginA = createDeferred<Response>();
    const deferredLoginB = createDeferred<Response>();
    let loginFetchCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      assert.equal(url, '/api/auth/login');
      loginFetchCount += 1;
      return loginFetchCount === 1 ? deferredLoginA.promise : deferredLoginB.promise;
    }) as typeof fetch;

    // Start older Login A and keep it in flight
    const loginAPromise = executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: 'stale.login@example.com', password: 'WrongPassword!' })
    );

    // Start newer Login B and resolve it first with valid user + authenticated CSRF token
    const loginBPromise = executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: userB.email, password: 'ValidPassword1!' })
    );

    deferredLoginB.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { user: userB, csrfToken: 'sess.r42-fresh-login-b' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const appliedB = await loginBPromise;
    assert.equal(appliedB, true);
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB);
    assert.equal(getInMemoryCsrfToken(), 'sess.r42-fresh-login-b');
    assert.equal(getInMemoryCsrfScope(), 'authenticated');

    // Now older Login A arrives late with HTTP 401
    deferredLoginA.resolve(
      new Response(
        JSON.stringify({
          success: false,
          error: 'Invalid email or password',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await assert.rejects(
      loginAPromise,
      (err: unknown) =>
        err instanceof ApiRequestError &&
        err.status === 401 &&
        err.message === 'Invalid email or password'
    );

    // Login B session and authenticated CSRF token must remain completely intact
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB);
    assert.equal(
      getInMemoryCsrfToken(),
      'sess.r42-fresh-login-b',
      'Late 401 from older Login A must NOT clear newer Login B authenticated CSRF token'
    );
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.deepEqual(
      dispatchedEvents,
      [],
      'Login 401 must keep auth_unauthorized event suppressed'
    );
  });

  it('21. R-4.2: Older real api.auth.register() A returning HTTP 401 after newer Register B succeeds preserves Register B user and authenticated CSRF token', async () => {
    const dispatchedEvents = installWindowEventSpy();
    const controller = createAuthStateController();
    controller.applyUnauthenticated();
    setInMemoryCsrfToken('anon.r42-register-bootstrap', 'anonymous');

    const userB: User = {
      id: 'usr-r42-register-b',
      name: 'Fresh Register User',
      email: 'fresh.register@example.com',
      currency: 'INR',
      timezone: 'Asia/Kolkata',
    };

    const deferredRegA = createDeferred<Response>();
    const deferredRegB = createDeferred<Response>();
    let regFetchCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      assert.equal(url, '/api/auth/register');
      regFetchCount += 1;
      return regFetchCount === 1 ? deferredRegA.promise : deferredRegB.promise;
    }) as typeof fetch;

    const regAPromise = executeCredentialAuthAction(controller, () =>
      api.auth.register({
        name: 'Stale Register User',
        email: 'stale.register@example.com',
        password: 'PasswordA1!',
      })
    );

    const regBPromise = executeCredentialAuthAction(controller, () =>
      api.auth.register({
        name: userB.name,
        email: userB.email,
        password: 'PasswordB1!',
        currency: 'INR',
      })
    );

    deferredRegB.resolve(
      new Response(
        JSON.stringify({
          success: true,
          data: { user: userB, csrfToken: 'sess.r42-fresh-register-b' },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const appliedB = await regBPromise;
    assert.equal(appliedB, true);
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB);
    assert.equal(getInMemoryCsrfToken(), 'sess.r42-fresh-register-b');
    assert.equal(getInMemoryCsrfScope(), 'authenticated');

    // Older Register A returns HTTP 401 late
    deferredRegA.resolve(
      new Response(
        JSON.stringify({
          success: false,
          error: 'Unauthorized registration attempt',
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await assert.rejects(
      regAPromise,
      (err: unknown) =>
        err instanceof ApiRequestError &&
        err.status === 401 &&
        err.message === 'Unauthorized registration attempt'
    );

    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, userB);
    assert.equal(
      getInMemoryCsrfToken(),
      'sess.r42-fresh-register-b',
      'Late 401 from older Register A must NOT clear newer Register B authenticated CSRF token'
    );
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.deepEqual(
      dispatchedEvents,
      [],
      'Register 401 must keep auth_unauthorized event suppressed'
    );
  });

  it('22. R-4.2: Ordinary authenticated API requests returning HTTP 401 still clear authenticated CSRF token and dispatch auth_unauthorized', async () => {
    // 22a. Authenticated GET request (api.accounts.getAll)
    {
      const dispatchedEvents = installWindowEventSpy();
      setInMemoryCsrfToken('sess.active-auth-get', 'authenticated');

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        assert.equal(url, '/api/accounts');
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Session expired',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      await assert.rejects(
        api.accounts.getAll(),
        (err: unknown) =>
          err instanceof ApiRequestError &&
          err.status === 401 &&
          err.message === 'Session expired'
      );

      assert.equal(
        getInMemoryCsrfToken(),
        null,
        'Ordinary authenticated GET 401 must clear in-memory CSRF token'
      );
      assert.equal(getInMemoryCsrfScope(), null);
      assert.deepEqual(dispatchedEvents, ['auth_unauthorized']);
    }

    // 22b. Authenticated mutating POST request (api.accounts.create)
    {
      const dispatchedEvents = installWindowEventSpy();
      setInMemoryCsrfToken('sess.active-auth-post', 'authenticated');

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        assert.equal(url, '/api/accounts');
        assert.equal(init?.method, 'POST');
        const headers = (init?.headers ?? {}) as Record<string, string>;
        assert.equal(headers['X-CSRF-Token'], 'sess.active-auth-post');
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Authentication required',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      await assert.rejects(
        api.accounts.create({
          name: 'Checking',
          type: 'BANK',
          openingBalance: '100',
        }),
        (err: unknown) =>
          err instanceof ApiRequestError &&
          err.status === 401 &&
          err.message === 'Authentication required'
      );

      assert.equal(
        getInMemoryCsrfToken(),
        null,
        'Ordinary authenticated POST 401 must clear in-memory CSRF token'
      );
      assert.equal(getInMemoryCsrfScope(), null);
      assert.deepEqual(dispatchedEvents, ['auth_unauthorized']);
    }
  });

  it('23. R-4.2: Current-generation invalid-credentials Login 401 reports original safe backend error, preserves anonymous CSRF, and allows clean retry', async () => {
    const dispatchedEvents = installWindowEventSpy();
    const controller = createAuthStateController();
    controller.applyUnauthenticated();
    setInMemoryCsrfToken('anon.r42-retry-token', 'anonymous');

    const sentCsrfHeaders: Array<string | undefined> = [];
    let attempt = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      assert.equal(url, '/api/auth/login');
      const headers = (init?.headers ?? {}) as Record<string, string>;
      sentCsrfHeaders.push(headers['X-CSRF-Token']);
      attempt += 1;

      if (attempt === 1) {
        return new Response(
          JSON.stringify({
            success: false,
            error: 'Invalid email or password',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }

      return new Response(
        JSON.stringify({
          success: true,
          data: { user: VALID_USER, csrfToken: 'sess.r42-retry-success' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    // First attempt: invalid credentials -> HTTP 401
    let capturedErr: unknown;
    try {
      await executeCredentialAuthAction(controller, () =>
        api.auth.login({ email: VALID_USER.email, password: 'WrongPassword!' })
      );
    } catch (err) {
      capturedErr = err;
    }

    assert.ok(capturedErr instanceof ApiRequestError);
    assert.equal(capturedErr.status, 401);
    assert.equal(capturedErr.message, 'Invalid email or password');
    assert.equal(resolveAuthFormErrorMessage(capturedErr), 'Invalid email or password');
    assert.equal(controller.getState().authInitStatus, 'unauthenticated');
    assert.equal(controller.getState().user, null);
    assert.equal(getInMemoryCsrfToken(), 'anon.r42-retry-token');
    assert.equal(getInMemoryCsrfScope(), 'anonymous');
    assert.deepEqual(dispatchedEvents, []);

    // Second attempt: user corrects password and retries without re-bootstrapping CSRF
    const retryApplied = await executeCredentialAuthAction(controller, () =>
      api.auth.login({ email: VALID_USER.email, password: 'CorrectPassword1!' })
    );

    assert.equal(retryApplied, true);
    assert.deepEqual(sentCsrfHeaders, ['anon.r42-retry-token', 'anon.r42-retry-token']);
    assert.equal(controller.getState().authInitStatus, 'authenticated');
    assert.deepEqual(controller.getState().user, VALID_USER);
    assert.equal(getInMemoryCsrfToken(), 'sess.r42-retry-success');
    assert.equal(getInMemoryCsrfScope(), 'authenticated');
    assert.deepEqual(dispatchedEvents, []);
  });
});


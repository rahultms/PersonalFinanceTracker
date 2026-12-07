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
});

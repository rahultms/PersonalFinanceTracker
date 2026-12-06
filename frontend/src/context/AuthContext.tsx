import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { User } from '../types/index.ts';
import {
  api,
  ApiRequestError,
  clearInMemoryCsrfToken,
  clearLegacyStoredJwt,
  isApiTimeoutError,
  isRequestAbortError,
} from '../services/api.ts';
import { getSafeErrorMessage, isDemoLoginEnabled } from '../utils/runtimeEnv.ts';

export type AuthInitStatus = 'loading' | 'authenticated' | 'unauthenticated' | 'error';

export interface AuthBootstrapResult {
  status: Exclude<AuthInitStatus, 'loading'>;
  user: User | null;
  authInitError: string | null;
}

export interface AuthSessionState {
  user: User | null;
  authInitStatus: AuthInitStatus;
  authInitError: string | null;
}

export const INITIAL_AUTH_SESSION_STATE: Readonly<AuthSessionState> = Object.freeze({
  user: null,
  authInitStatus: 'loading',
  authInitError: null,
});

export interface LogoutResult {
  success: boolean;
  localCleared: true;
  error?: Error;
}

export interface InitializeAuthSessionOptions {
  force?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authInitStatus: AuthInitStatus;
  authInitError: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (data: { name: string; email: string; password: string; currency?: string }) => Promise<void>;
  logout: () => Promise<LogoutResult>;
  logoutAll: () => Promise<LogoutResult>;
  changePassword: (data: { currentPassword: string; newPassword: string }) => Promise<void>;
  updateProfile: (data: { name?: string; currency?: string; timezone?: string }) => Promise<void>;
  loadDemoUser: () => Promise<void>;
  refreshUser: () => Promise<void>;
  retryAuthInit: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

let authBootstrapInFlight: Promise<AuthBootstrapResult> | null = null;

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('The operation was aborted.', 'AbortError');
  }
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
}

function getAbortReason(signal: AbortSignal): unknown {
  return signal.reason !== undefined ? signal.reason : createAbortError();
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(getAbortReason(signal));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(getAbortReason(signal));
    };

    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

function isValidSessionUser(candidate: unknown): candidate is User {
  if (!candidate || typeof candidate !== 'object') {
    return false;
  }
  const record = candidate as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    record.id.trim().length > 0 &&
    typeof record.name === 'string' &&
    record.name.trim().length > 0 &&
    typeof record.email === 'string' &&
    record.email.trim().length > 0
  );
}

/**
 * Maps any non-401 auth initialization failure to a fixed, user-safe message.
 * Never returns raw server responses, exception text, or stack traces.
 */
export function classifyAuthInitError(err: unknown): string {
  if (isApiTimeoutError(err)) {
    return getSafeErrorMessage('auth_init_timeout');
  }
  return getSafeErrorMessage('auth_init');
}

/**
 * Performs cookie-based session bootstrap:
 * 1. One-time cleanup of only the legacy JWT localStorage key.
 * 2. GET /api/auth/csrf (credentials: include) under the bounded API timeout.
 * 3. GET /api/auth/me (credentials: include) under the bounded API timeout.
 *    - Valid user payload -> authenticated (status: 'authenticated', user, authInitError: null).
 *    - HTTP 401 -> confirmed unauthenticated (status: 'unauthenticated', user: null, authInitError: null),
 *      preserving anonymous CSRF tokens while clearing any authenticated CSRF token.
 *    - Timeout, network failure, HTTP 403/5xx, or invalid payload -> clears stale in-memory CSRF
 *      and returns status: 'error' with a fixed safe message.
 * Deduplicates concurrent initialization calls and releases the in-flight lock in every completion path.
 */
export async function initializeAuthSession(
  options?: InitializeAuthSessionOptions
): Promise<AuthBootstrapResult> {
  const forceCsrf = Boolean(options?.force);
  const callerSignal = options?.signal;

  if (callerSignal?.aborted) {
    throw getAbortReason(callerSignal);
  }

  if (authBootstrapInFlight) {
    return callerSignal ? raceWithSignal(authBootstrapInFlight, callerSignal) : authBootstrapInFlight;
  }

  const requestOptions = {
    timeoutMs: options?.timeoutMs,
    signal: callerSignal,
  };

  const promise = (async (): Promise<AuthBootstrapResult> => {
    clearLegacyStoredJwt();

    try {
      await api.auth.getCsrf({
        force: forceCsrf,
        timeoutMs: requestOptions.timeoutMs,
        signal: requestOptions.signal,
      });
    } catch (err: unknown) {
      if (isRequestAbortError(err) || callerSignal?.aborted) {
        throw err;
      }
      clearInMemoryCsrfToken();
      return {
        status: 'error',
        user: null,
        authInitError: classifyAuthInitError(err),
      };
    }

    try {
      const userData = await api.auth.me(requestOptions);
      if (!isValidSessionUser(userData)) {
        clearInMemoryCsrfToken();
        return {
          status: 'error',
          user: null,
          authInitError: getSafeErrorMessage('auth_init'),
        };
      }
      return {
        status: 'authenticated',
        user: userData,
        authInitError: null,
      };
    } catch (err: unknown) {
      if (isRequestAbortError(err) || callerSignal?.aborted) {
        throw err;
      }
      if (err instanceof ApiRequestError && !isApiTimeoutError(err) && err.status === 401) {
        // Confirmed unauthenticated session (anonymous CSRF preserved by api.ts)
        return {
          status: 'unauthenticated',
          user: null,
          authInitError: null,
        };
      }

      // Timeout, network failure, HTTP 403/5xx, or unexpected non-401 error:
      // clear stale in-memory CSRF and surface a fixed safe initialization error
      clearInMemoryCsrfToken();
      return {
        status: 'error',
        user: null,
        authInitError: classifyAuthInitError(err),
      };
    }
  })();

  authBootstrapInFlight = promise;
  try {
    return await promise;
  } finally {
    if (authBootstrapInFlight === promise) {
      authBootstrapInFlight = null;
    }
  }
}

export interface AuthStateController {
  getState: () => AuthSessionState;
  getGeneration: () => number;
  activate: () => void;
  deactivate: () => void;
  dispose: () => void;
  runInit: (options?: InitializeAuthSessionOptions) => Promise<AuthBootstrapResult | null>;
  beginAuthAction: () => number;
  applyAuthenticated: (user: User, actionGeneration?: number) => boolean;
  applyUnauthenticated: (actionGeneration?: number) => boolean;
  applyProfileUpdate: (user: User, expectedGeneration: number) => boolean;
}

/**
 * Pure generation-guarded state controller for AuthProvider.
 * Prevents stale initialization responses from overwriting newer login,
 * register, demo login, logout, or unauthorized state transitions, and
 * prevents duplicate concurrent initialization/retry calls.
 */
export function createAuthStateController(
  onStateChange?: (nextState: AuthSessionState) => void
): AuthStateController {
  let state: AuthSessionState = { ...INITIAL_AUTH_SESSION_STATE };
  let generation = 0;
  let active = true;
  let disposed = false;
  let activeInitPromise: Promise<AuthBootstrapResult | null> | null = null;
  let activeInitGeneration: number | null = null;

  const commit = (next: AuthSessionState): boolean => {
    if (!active || disposed) {
      return false;
    }
    state = next;
    onStateChange?.(state);
    return true;
  };

  return {
    getState: () => state,
    getGeneration: () => generation,
    activate: () => {
      if (!disposed) {
        active = true;
      }
    },
    deactivate: () => {
      active = false;
    },
    dispose: () => {
      disposed = true;
      active = false;
      generation += 1;
    },
    runInit: (options?: InitializeAuthSessionOptions): Promise<AuthBootstrapResult | null> => {
      if (disposed) {
        return Promise.resolve(null);
      }

      const callerSignal = options?.signal;
      if (callerSignal?.aborted) {
        return Promise.reject(getAbortReason(callerSignal));
      }

      if (activeInitPromise && activeInitGeneration === generation) {
        return callerSignal ? raceWithSignal(activeInitPromise, callerSignal) : activeInitPromise;
      }

      const requestGen = ++generation;
      if (state.authInitStatus !== 'loading') {
        commit({
          user: null,
          authInitStatus: 'loading',
          authInitError: null,
        });
      }

      const runPromise = (async (): Promise<AuthBootstrapResult | null> => {
        try {
          const result = await initializeAuthSession(options);
          if (disposed || !active || requestGen !== generation) {
            return null;
          }
          commit({
            user: result.user,
            authInitStatus: result.status,
            authInitError: result.authInitError,
          });
          return result;
        } catch (err: unknown) {
          if (isRequestAbortError(err) || callerSignal?.aborted) {
            throw err;
          }
          if (disposed || !active || requestGen !== generation) {
            return null;
          }
          clearInMemoryCsrfToken();
          const safeError = classifyAuthInitError(err);
          const fallbackResult: AuthBootstrapResult = {
            status: 'error',
            user: null,
            authInitError: safeError,
          };
          commit({
            user: null,
            authInitStatus: 'error',
            authInitError: safeError,
          });
          return fallbackResult;
        } finally {
          if (activeInitPromise === runPromise) {
            activeInitPromise = null;
            activeInitGeneration = null;
          }
        }
      })();

      activeInitPromise = runPromise;
      activeInitGeneration = requestGen;
      return runPromise;
    },
    beginAuthAction: () => {
      generation += 1;
      return generation;
    },
    applyAuthenticated: (user: User, actionGeneration?: number) => {
      if (disposed || !active) {
        return false;
      }
      if (actionGeneration !== undefined) {
        if (actionGeneration !== generation) {
          return false;
        }
      } else {
        generation += 1;
      }
      return commit({
        user,
        authInitStatus: 'authenticated',
        authInitError: null,
      });
    },
    applyUnauthenticated: (actionGeneration?: number) => {
      if (disposed || !active) {
        return false;
      }
      if (actionGeneration !== undefined) {
        if (actionGeneration !== generation) {
          return false;
        }
      } else {
        generation += 1;
      }
      return commit({
        user: null,
        authInitStatus: 'unauthenticated',
        authInitError: null,
      });
    },
    applyProfileUpdate: (user: User, expectedGeneration: number) => {
      if (disposed || !active || expectedGeneration !== generation) {
        return false;
      }
      if (state.authInitStatus !== 'authenticated') {
        return false;
      }
      return commit({
        user,
        authInitStatus: 'authenticated',
        authInitError: null,
      });
    },
  };
}

/**
 * Executes backend logout (single session or all sessions) without automatic retries.
 * Always clears local in-memory CSRF state and invokes onClearLocalState in finally,
 * while preserving backend failure status and original error in the returned LogoutResult.
 */
export async function executeLogoutSession(
  mode: 'single' | 'all',
  onClearLocalState?: () => void
): Promise<LogoutResult> {
  try {
    if (mode === 'all') {
      await api.auth.logoutAll();
    } else {
      await api.auth.logout();
    }
    return {
      success: true,
      localCleared: true,
    };
  } catch (err: unknown) {
    const error = err instanceof Error ? err : new Error(String(err || 'Logout request failed'));
    return {
      success: false,
      localCleared: true,
      error,
    };
  } finally {
    clearInMemoryCsrfToken();
    onClearLocalState?.();
  }
}

/**
 * Executes development-only demo login with strict build-time gating,
 * response-shape validation, and fixed user-safe error messages.
 * Backend `/api/seed/*` production guards remain the authoritative control.
 */
export async function executeDemoLoginSession(): Promise<User> {
  if (!isDemoLoginEnabled()) {
    throw new Error(getSafeErrorMessage('demo_disabled'));
  }

  let res: unknown;
  try {
    res = await api.seed.demo();
  } catch (err: unknown) {
    if (
      err instanceof ApiRequestError &&
      (err.status === 403 || err.status === 404) &&
      err.code !== 'CSRF_INVALID' &&
      err.code !== 'CSRF_SCOPE_MISMATCH'
    ) {
      throw new Error(getSafeErrorMessage('demo_disabled'));
    }
    throw new Error(getSafeErrorMessage('demo_failed'));
  }

  const payload = res as { user?: unknown; csrfToken?: unknown } | null | undefined;
  const hasValidCsrfToken =
    typeof payload?.csrfToken === 'string' && payload.csrfToken.trim().length > 0;

  if (!payload || !isValidSessionUser(payload.user) || !hasValidCsrfToken) {
    clearInMemoryCsrfToken();
    throw new Error(getSafeErrorMessage('demo_failed'));
  }

  return payload.user;
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authState, setAuthState] = useState<AuthSessionState>(() => ({
    ...INITIAL_AUTH_SESSION_STATE,
  }));

  const controllerRef = useRef<AuthStateController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createAuthStateController((nextState) => {
      setAuthState(nextState);
    });
  }

  const runAuthBootstrap = useCallback(async (force = false) => {
    const controller = controllerRef.current;
    if (!controller) return;
    try {
      await controller.runInit({ force });
    } catch (err: unknown) {
      if (isRequestAbortError(err)) {
        return;
      }
      // Errors are handled and stored safely inside controller.runInit
    }
  }, []);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;

    controller.activate();
    void runAuthBootstrap(false);

    const handleUnauthorized = () => {
      controller.applyUnauthenticated();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('auth_unauthorized', handleUnauthorized);
    }

    return () => {
      controller.deactivate();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('auth_unauthorized', handleUnauthorized);
      }
    };
  }, [runAuthBootstrap]);

  const login = async (email: string, password: string) => {
    const controller = controllerRef.current!;
    const actionGen = controller.beginAuthAction();
    const { user: loggedInUser } = await api.auth.login({ email, password });
    controller.applyAuthenticated(loggedInUser, actionGen);
  };

  const register = async (data: { name: string; email: string; password: string; currency?: string }) => {
    const controller = controllerRef.current!;
    const actionGen = controller.beginAuthAction();
    const { user: registeredUser } = await api.auth.register(data);
    controller.applyAuthenticated(registeredUser, actionGen);
  };

  const logout = async (): Promise<LogoutResult> => {
    const controller = controllerRef.current!;
    const actionGen = controller.beginAuthAction();
    return executeLogoutSession('single', () => {
      controller.applyUnauthenticated(actionGen);
    });
  };

  const logoutAll = async (): Promise<LogoutResult> => {
    const controller = controllerRef.current!;
    const actionGen = controller.beginAuthAction();
    return executeLogoutSession('all', () => {
      controller.applyUnauthenticated(actionGen);
    });
  };

  const changePassword = async (data: { currentPassword: string; newPassword: string }) => {
    await api.auth.changePassword(data);
  };

  const updateProfile = async (data: { name?: string; currency?: string; timezone?: string }) => {
    const controller = controllerRef.current!;
    const expectedGen = controller.getGeneration();
    const updated = await api.auth.updateProfile(data);
    controller.applyProfileUpdate(updated, expectedGen);
  };

  const loadDemoUser = async () => {
    if (!isDemoLoginEnabled()) {
      throw new Error(getSafeErrorMessage('demo_disabled'));
    }
    const controller = controllerRef.current!;
    const actionGen = controller.beginAuthAction();
    const demoUser = await executeDemoLoginSession();
    controller.applyAuthenticated(demoUser, actionGen);
  };

  const retryAuthInit = useCallback(async () => {
    await runAuthBootstrap(true);
  }, [runAuthBootstrap]);

  const refreshUser = useCallback(async () => {
    await runAuthBootstrap(true);
  }, [runAuthBootstrap]);

  const isLoading = authState.authInitStatus === 'loading';
  const isAuthenticated =
    authState.authInitStatus === 'authenticated' && authState.user !== null;

  return (
    <AuthContext.Provider
      value={{
        user: authState.user,
        isAuthenticated,
        isLoading,
        authInitStatus: authState.authInitStatus,
        authInitError: authState.authInitError,
        login,
        register,
        logout,
        logoutAll,
        changePassword,
        updateProfile,
        loadDemoUser,
        refreshUser,
        retryAuthInit,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

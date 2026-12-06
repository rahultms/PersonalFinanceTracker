import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { User } from '../types/index.ts';
import {
  api,
  ApiRequestError,
  clearInMemoryCsrfToken,
  clearLegacyStoredJwt,
} from '../services/api.ts';
import {
  getSafeErrorMessage,
  isDemoLoginEnabled,
  type RuntimeBuildEnv,
} from '../utils/runtimeEnv.ts';

export interface AuthBootstrapResult {
  user: User | null;
  authInitError: string | null;
}

export interface LogoutResult {
  success: boolean;
  localCleared: true;
  error?: Error;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authInitError: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (data: { name: string; email: string; password: string; currency?: string }) => Promise<void>;
  logout: () => Promise<LogoutResult>;
  logoutAll: () => Promise<LogoutResult>;
  changePassword: (data: { currentPassword: string; newPassword: string }) => Promise<void>;
  updateProfile: (data: { name?: string; currency?: string; timezone?: string }) => Promise<void>;
  loadDemoUser: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

let authBootstrapInFlight: Promise<AuthBootstrapResult> | null = null;

/**
 * Performs cookie-based session bootstrap:
 * 1. One-time cleanup of only the legacy JWT localStorage key.
 * 2. GET /api/auth/csrf (credentials: include) to retain CSRF token in memory.
 * 3. GET /api/auth/me (credentials: include) to restore any active session.
 *    - 401 means unauthenticated (user: null, authInitError: null).
 *    - 5xx, network errors, or unexpected non-401 errors keep user: null and surface authInitError.
 * Deduplicates concurrent calls (e.g. React StrictMode double-effect mounts).
 */
export async function initializeAuthSession(options?: {
  force?: boolean;
}): Promise<AuthBootstrapResult> {
  const force = Boolean(options?.force);

  if (!force && authBootstrapInFlight) {
    return authBootstrapInFlight;
  }

  const promise = (async (): Promise<AuthBootstrapResult> => {
    clearLegacyStoredJwt();

    try {
      await api.auth.getCsrf({ force });
    } catch (err: any) {
      clearInMemoryCsrfToken();
      return {
        user: null,
        authInitError:
          err?.message || 'Unable to initialize secure session. Please refresh and try again.',
      };
    }

    try {
      const userData = await api.auth.me();
      return {
        user: userData,
        authInitError: null,
      };
    } catch (err: any) {
      if (err instanceof ApiRequestError && err.status === 401) {
        // Explicit 401 indicates no valid authenticated session
        return {
          user: null,
          authInitError: null,
        };
      }

      // Network failure, 5xx, or other unexpected non-401 error:
      // keep user null and report an explicit initialization failure
      return {
        user: null,
        authInitError:
          err?.message || 'Unable to verify session status. Please check your connection and try again.',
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
 * Executes development-only demo login with strict build-time gating,
 * response-shape validation, and fixed user-safe error messages.
 * Backend `/api/seed/*` production guards remain the authoritative control.
 */
export async function executeDemoLoginSession(options?: {
  buildEnv?: RuntimeBuildEnv;
}): Promise<User> {
  if (!isDemoLoginEnabled(options?.buildEnv)) {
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
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [authInitError, setAuthInitError] = useState<string | null>(null);

  const restoreSession = useCallback(async (force = false) => {
    const result = await initializeAuthSession({ force });
    setUser(result.user);
    setAuthInitError(result.authInitError);
    setIsLoading(false);
    return result;
  }, []);

  useEffect(() => {
    let isMounted = true;

    initializeAuthSession().then((result) => {
      if (!isMounted) return;
      setUser(result.user);
      setAuthInitError(result.authInitError);
      setIsLoading(false);
    });

    const handleUnauthorized = () => {
      if (!isMounted) return;
      setUser(null);
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('auth_unauthorized', handleUnauthorized);
    }

    return () => {
      isMounted = false;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('auth_unauthorized', handleUnauthorized);
      }
    };
  }, []);

  const login = async (email: string, password: string) => {
    setIsLoading(true);
    try {
      const { user: loggedInUser } = await api.auth.login({ email, password });
      setUser(loggedInUser);
      setAuthInitError(null);
    } finally {
      setIsLoading(false);
    }
  };

  const register = async (data: { name: string; email: string; password: string; currency?: string }) => {
    setIsLoading(true);
    try {
      const { user: registeredUser } = await api.auth.register(data);
      setUser(registeredUser);
      setAuthInitError(null);
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async (): Promise<LogoutResult> => {
    return executeLogoutSession('single', () => setUser(null));
  };

  const logoutAll = async (): Promise<LogoutResult> => {
    return executeLogoutSession('all', () => setUser(null));
  };

  const changePassword = async (data: { currentPassword: string; newPassword: string }) => {
    await api.auth.changePassword(data);
  };

  const updateProfile = async (data: { name?: string; currency?: string; timezone?: string }) => {
    const updated = await api.auth.updateProfile(data);
    setUser(updated);
  };

  const loadDemoUser = async () => {
    if (!isDemoLoginEnabled()) {
      throw new Error(getSafeErrorMessage('demo_disabled'));
    }
    setIsLoading(true);
    try {
      const demoUser = await executeDemoLoginSession();
      setUser(demoUser);
      setAuthInitError(null);
    } finally {
      setIsLoading(false);
    }
  };

  const refreshUser = async () => {
    await restoreSession(true);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isLoading,
        authInitError,
        login,
        register,
        logout,
        logoutAll,
        changePassword,
        updateProfile,
        loadDemoUser,
        refreshUser,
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

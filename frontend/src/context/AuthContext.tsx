import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { User } from '../types/index.ts';
import {
  api,
  clearInMemoryCsrfToken,
  clearLegacyStoredJwt,
} from '../services/api.ts';

export interface AuthBootstrapResult {
  user: User | null;
  authInitError: string | null;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authInitError: string | null;
  login: (email: string, password: string) => Promise<void>;
  register: (data: { name: string; email: string; password: string; currency?: string }) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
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
    } catch {
      // Unauthenticated (401) or session invalid/expired — cleanly remain unauthenticated
      return {
        user: null,
        authInitError: null,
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

  const logout = async () => {
    try {
      await api.auth.logout().catch(() => {});
    } finally {
      clearInMemoryCsrfToken();
      setUser(null);
    }
  };

  const logoutAll = async () => {
    try {
      await api.auth.logoutAll().catch(() => {});
    } finally {
      clearInMemoryCsrfToken();
      setUser(null);
    }
  };

  const changePassword = async (data: { currentPassword: string; newPassword: string }) => {
    await api.auth.changePassword(data);
  };

  const updateProfile = async (data: { name?: string; currency?: string; timezone?: string }) => {
    const updated = await api.auth.updateProfile(data);
    setUser(updated);
  };

  const loadDemoUser = async () => {
    setIsLoading(true);
    try {
      const res = await api.seed.demo();
      setUser(res.user);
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

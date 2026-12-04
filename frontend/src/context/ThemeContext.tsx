import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';

export type ThemePreference = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export interface ThemeContextValue {
  theme: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemePreference) => void;
  isDark: boolean;
  isLight: boolean;
}

export const THEME_STORAGE_KEY = 'pft-theme-preference';

/**
 * Validates whether an arbitrary input is a recognized ThemePreference.
 */
export function isValidThemePreference(value: unknown): value is ThemePreference {
  return value === 'dark' || value === 'light' || value === 'system';
}

/**
 * Authoritatively reads the operating system/browser color scheme preference.
 */
export function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'dark'; // Fallback to existing dark visual identity
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'dark';
  }
}

/**
 * Resolves a ThemePreference into the active ResolvedTheme ('dark' | 'light').
 * Does not overwrite the stored user preference.
 */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'system') {
    return getSystemTheme();
  }
  return preference;
}

/**
 * Synchronizes document attributes and class list with the active resolved theme.
 */
export function applyThemeToDOM(resolved: ResolvedTheme, preference: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;

  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-theme-preference', preference);

  if (resolved === 'dark') {
    root.classList.add('dark');
    root.classList.remove('light');
    root.style.colorScheme = 'dark';
  } else {
    root.classList.add('light');
    root.classList.remove('dark');
    root.style.colorScheme = 'light';
  }
}

/**
 * Safely retrieves initial preference from localStorage with defensive error handling.
 */
export function getInitialThemePreference(storage: Storage | null = null): ThemePreference {
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  if (!store) return 'system';

  try {
    const saved = store.getItem(THEME_STORAGE_KEY);
    if (isValidThemePreference(saved)) {
      return saved;
    }
  } catch (err) {
    // Inaccessible localStorage (e.g. privacy mode, cross-origin iframe security)
    console.warn('Unable to read theme preference from storage:', err);
  }
  return 'system';
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

interface ThemeProviderProps {
  children: React.ReactNode;
  initialPreference?: ThemePreference;
  storage?: Storage | null;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  children,
  initialPreference,
  storage,
}) => {
  // 1. Initialize user preference state
  const [preference, setPreference] = useState<ThemePreference>(() => {
    if (initialPreference && isValidThemePreference(initialPreference)) {
      return initialPreference;
    }
    return getInitialThemePreference(storage);
  });

  // 2. Derive resolved theme
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => {
    return resolveTheme(preference);
  });

  // 3. Keep DOM in sync on mount and when resolved theme changes
  useEffect(() => {
    applyThemeToDOM(resolvedTheme, preference);
  }, [resolvedTheme, preference]);

  // 4. Handle System theme change events dynamically via matchMedia
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    let mediaQuery: MediaQueryList;
    try {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return;
    }

    const handleMediaChange = (e: MediaQueryListEvent | MediaQueryList) => {
      // Only react if active user preference is 'system'
      if (preference === 'system') {
        const nextResolved: ResolvedTheme = e.matches ? 'dark' : 'light';
        setResolvedTheme(nextResolved);
        applyThemeToDOM(nextResolved, 'system');
      }
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleMediaChange);
    } else if (typeof (mediaQuery as any).addListener === 'function') {
      (mediaQuery as any).addListener(handleMediaChange);
    }

    return () => {
      if (typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleMediaChange);
      } else if (typeof (mediaQuery as any).removeListener === 'function') {
        (mediaQuery as any).removeListener(handleMediaChange);
      }
    };
  }, [preference]);

  // 5. Authoritative setTheme callback
  const handleSetTheme = useCallback(
    (newPref: ThemePreference) => {
      if (!isValidThemePreference(newPref)) return;

      const nextResolved = resolveTheme(newPref);
      setPreference(newPref);
      setResolvedTheme(nextResolved);
      applyThemeToDOM(nextResolved, newPref);

      const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
      if (store) {
        try {
          store.setItem(THEME_STORAGE_KEY, newPref);
        } catch (err) {
          console.warn('Unable to persist theme preference to storage:', err);
        }
      }
    },
    [storage]
  );

  const contextValue = useMemo<ThemeContextValue>(() => {
    return {
      theme: preference,
      resolvedTheme,
      setTheme: handleSetTheme,
      isDark: resolvedTheme === 'dark',
      isLight: resolvedTheme === 'light',
    };
  }, [preference, resolvedTheme, handleSetTheme]);

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>;
};

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}

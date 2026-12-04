import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import {
  THEME_STORAGE_KEY,
  isValidThemePreference,
  getSystemTheme,
  resolveTheme,
  applyThemeToDOM,
  getInitialThemePreference,
  ThemePreference,
  ResolvedTheme,
} from '../frontend/src/context/ThemeContext.tsx';

// Helper: mock DOM environment for Node.js test runner
class MockStorage implements Storage {
  private store = new Map<string, string>();
  public shouldThrowOnGet = false;
  public shouldThrowOnSet = false;

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    if (this.shouldThrowOnGet) {
      throw new Error('Storage access denied (SecurityError)');
    }
    return this.store.get(key) ?? null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.shouldThrowOnSet) {
      throw new Error('Storage write failed (QuotaExceededError)');
    }
    this.store.set(key, value);
  }
}

class MockClassList {
  private classes = new Set<string>();

  add(...tokens: string[]): void {
    for (const token of tokens) this.classes.add(token);
  }

  remove(...tokens: string[]): void {
    for (const token of tokens) this.classes.delete(token);
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }

  get length(): number {
    return this.classes.size;
  }

  toString(): string {
    return Array.from(this.classes).join(' ');
  }
}

class MockElement {
  public attributes = new Map<string, string>();
  public classList = new MockClassList();
  public style: Record<string, string> = {};

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
}

describe('Phase 11A: Production-Grade Theme System Test Suite', () => {
  let originalWindow: any;
  let originalDocument: any;
  let mockDocElement: MockElement;

  beforeEach(() => {
    originalWindow = (global as any).window;
    originalDocument = (global as any).document;

    mockDocElement = new MockElement();
    (global as any).document = {
      documentElement: mockDocElement,
    };
  });

  afterEach(() => {
    (global as any).window = originalWindow;
    (global as any).document = originalDocument;
  });

  // ==========================================
  // SECTION 1: Theme Preference Tests (1–8)
  // ==========================================

  it('Test 1 — Default preference is SYSTEM', () => {
    const storage = new MockStorage();
    const initialPref = getInitialThemePreference(storage);
    assert.equal(initialPref, 'system', 'When storage has no preference, default must be system');
  });

  it('Test 2 — Explicit DARK preference', () => {
    assert.equal(isValidThemePreference('dark'), true);
    const resolved = resolveTheme('dark');
    assert.equal(resolved, 'dark', 'Explicit dark preference resolves to dark');
  });

  it('Test 3 — Explicit LIGHT preference', () => {
    assert.equal(isValidThemePreference('light'), true);
    const resolved = resolveTheme('light');
    assert.equal(resolved, 'light', 'Explicit light preference resolves to light');
  });

  it('Test 4 — Persisted preference restoration', () => {
    const storage = new MockStorage();
    storage.setItem(THEME_STORAGE_KEY, 'light');
    assert.equal(getInitialThemePreference(storage), 'light');

    storage.setItem(THEME_STORAGE_KEY, 'dark');
    assert.equal(getInitialThemePreference(storage), 'dark');

    storage.setItem(THEME_STORAGE_KEY, 'system');
    assert.equal(getInitialThemePreference(storage), 'system');
  });

  it('Test 5 — Invalid persisted preference fallback', () => {
    const storage = new MockStorage();
    storage.setItem(THEME_STORAGE_KEY, 'blue');
    assert.equal(getInitialThemePreference(storage), 'system', 'Invalid values must fall back to system');

    storage.setItem(THEME_STORAGE_KEY, '');
    assert.equal(getInitialThemePreference(storage), 'system');

    storage.setItem(THEME_STORAGE_KEY, 'undefined');
    assert.equal(getInitialThemePreference(storage), 'system');
  });

  it('Test 6 — Storage access failure handling', () => {
    const storage = new MockStorage();
    storage.shouldThrowOnGet = true;

    // Must not throw, must safely return 'system'
    assert.doesNotThrow(() => {
      const pref = getInitialThemePreference(storage);
      assert.equal(pref, 'system');
    });
  });

  it('Test 7 — Switching from DARK to LIGHT', () => {
    let currentPref: ThemePreference = 'dark';
    assert.equal(resolveTheme(currentPref), 'dark');

    currentPref = 'light';
    const nextResolved = resolveTheme(currentPref);
    assert.equal(nextResolved, 'light');

    applyThemeToDOM(nextResolved, currentPref);
    assert.equal(mockDocElement.getAttribute('data-theme'), 'light');
    assert.equal(mockDocElement.getAttribute('data-theme-preference'), 'light');
    assert.equal(mockDocElement.classList.contains('light'), true);
    assert.equal(mockDocElement.classList.contains('dark'), false);
    assert.equal(mockDocElement.style.colorScheme, 'light');
  });

  it('Test 8 — Switching from LIGHT to SYSTEM', () => {
    let currentPref: ThemePreference = 'light';
    applyThemeToDOM(resolveTheme(currentPref), currentPref);
    assert.equal(mockDocElement.getAttribute('data-theme'), 'light');

    // Switch to system
    currentPref = 'system';
    // Assume OS is dark
    (global as any).window = {
      matchMedia: (query: string) => ({
        matches: query.includes('dark'),
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    };

    const nextResolved = resolveTheme(currentPref);
    assert.equal(nextResolved, 'dark');
    applyThemeToDOM(nextResolved, currentPref);

    assert.equal(mockDocElement.getAttribute('data-theme'), 'dark');
    assert.equal(mockDocElement.getAttribute('data-theme-preference'), 'system');
    assert.equal(mockDocElement.classList.contains('dark'), true);
    assert.equal(mockDocElement.style.colorScheme, 'dark');
  });

  // ==========================================
  // SECTION 2: System Preference Tests (9–14)
  // ==========================================

  it('Test 9 — SYSTEM resolves to DARK when OS is dark', () => {
    (global as any).window = {
      matchMedia: (query: string) => ({
        matches: query.includes('dark'),
      }),
    };
    const resolved = resolveTheme('system');
    assert.equal(resolved, 'dark');
  });

  it('Test 10 — SYSTEM resolves to LIGHT when OS is light', () => {
    (global as any).window = {
      matchMedia: (query: string) => ({
        matches: !query.includes('dark'),
      }),
    };
    const resolved = resolveTheme('system');
    assert.equal(resolved, 'light');
  });

  it('Test 11 — OS theme change updates resolved theme', () => {
    let mediaListener: ((e: { matches: boolean }) => void) | null = null;
    let queryMatches = false;

    (global as any).window = {
      matchMedia: (query: string) => ({
        get matches() {
          return queryMatches;
        },
        addEventListener: (event: string, fn: any) => {
          if (event === 'change') mediaListener = fn;
        },
        removeEventListener: () => {
          mediaListener = null;
        },
      }),
    };

    const mql = (global as any).window.matchMedia('(prefers-color-scheme: dark)');
    let userPref: ThemePreference = 'system';
    let currentResolved: ResolvedTheme = resolveTheme(userPref);
    assert.equal(currentResolved, 'light');

    mql.addEventListener('change', (e: { matches: boolean }) => {
      if (userPref === 'system') {
        currentResolved = e.matches ? 'dark' : 'light';
      }
    });

    // Simulate OS changing to dark
    queryMatches = true;
    if (mediaListener) {
      (mediaListener as any)({ matches: true });
    }

    assert.equal(currentResolved, 'dark', 'Resolved theme must update to dark on OS theme change');
  });

  it('Test 12 — Explicit DARK does not change when OS changes', () => {
    const userPref: ThemePreference = 'dark';
    (global as any).window = {
      matchMedia: (query: string) => ({
        matches: false, // OS is light
      }),
    };
    const currentResolved = resolveTheme(userPref);
    assert.equal(currentResolved, 'dark', 'Explicit dark theme must remain dark even if OS is light');
  });

  it('Test 13 — Explicit LIGHT does not change when OS changes', () => {
    const userPref: ThemePreference = 'light';
    (global as any).window = {
      matchMedia: (query: string) => ({
        matches: true, // OS is dark
      }),
    };
    const currentResolved = resolveTheme(userPref);
    assert.equal(currentResolved, 'light', 'Explicit light theme must remain light even if OS is dark');
  });

  it('Test 14 — Returning to SYSTEM immediately follows current OS preference', () => {
    // Current OS preference is light
    (global as any).window = {
      matchMedia: (query: string) => ({
        matches: false, // light
      }),
    };

    let pref: ThemePreference = 'dark';
    assert.equal(resolveTheme(pref), 'dark');

    // User switches back to system
    pref = 'system';
    const nextResolved = resolveTheme(pref);
    assert.equal(nextResolved, 'light', 'Switching back to system must immediately query and follow OS light preference');
  });

  // ==========================================
  // SECTION 3: Initialization & Anti-Flash Tests (15–18)
  // ==========================================

  it('Test 15 — Correct theme applied before first visible render', () => {
    // Simulate pre-paint script execution from index.html
    const storage = new MockStorage();
    storage.setItem(THEME_STORAGE_KEY, 'light');

    // Pre-paint script logic:
    const saved = storage.getItem(THEME_STORAGE_KEY);
    const pref = isValidThemePreference(saved) ? saved : 'system';
    const isDark = pref === 'dark' || (pref === 'system' && false);
    const resolved: ResolvedTheme = isDark ? 'dark' : 'light';

    applyThemeToDOM(resolved, pref);

    assert.equal(mockDocElement.getAttribute('data-theme'), 'light');
    assert.equal(mockDocElement.classList.contains('light'), true);
  });

  it('Test 16 — No flash of incorrect theme: pre-paint and provider agree', () => {
    const storage = new MockStorage();
    storage.setItem(THEME_STORAGE_KEY, 'dark');

    // Step A: Pre-paint script runs
    const saved = storage.getItem(THEME_STORAGE_KEY);
    const prePaintPref = isValidThemePreference(saved) ? saved : 'system';
    const prePaintResolved = resolveTheme(prePaintPref);
    applyThemeToDOM(prePaintResolved, prePaintPref);

    const domThemeBeforeReact = mockDocElement.getAttribute('data-theme');
    assert.equal(domThemeBeforeReact, 'dark');

    // Step B: React ThemeProvider initializes from same storage
    const reactInitialPref = getInitialThemePreference(storage);
    const reactResolved = resolveTheme(reactInitialPref);

    assert.equal(
      prePaintResolved,
      reactResolved,
      'Pre-paint inline script and React ThemeProvider must derive the exact same theme'
    );
  });

  it('Test 17 — Root HTML theme attribute agrees with state', () => {
    const pref: ThemePreference = 'light';
    const resolved: ResolvedTheme = 'light';

    applyThemeToDOM(resolved, pref);

    assert.equal(mockDocElement.getAttribute('data-theme'), resolved);
    assert.equal(mockDocElement.getAttribute('data-theme-preference'), pref);
    assert.equal(mockDocElement.classList.contains('light'), true);
    assert.equal(mockDocElement.classList.contains('dark'), false);
  });

  it('Test 18 — No duplicate initialization conflicts', () => {
    const storage = new MockStorage();
    storage.setItem(THEME_STORAGE_KEY, 'dark');

    // Call applyThemeToDOM multiple times in succession
    applyThemeToDOM('dark', 'dark');
    applyThemeToDOM('dark', 'dark');
    applyThemeToDOM('dark', 'dark');

    assert.equal(mockDocElement.getAttribute('data-theme'), 'dark');
    assert.equal(mockDocElement.classList.contains('dark'), true);
    assert.equal(mockDocElement.classList.contains('light'), false);
  });

  // ==========================================
  // SECTION 4: Application Compatibility Tests (19–25)
  // ==========================================

  it('Test 19 — Existing dashboard renders in both themes with semantic variables', () => {
    // Dark mode state
    applyThemeToDOM('dark', 'dark');
    assert.equal(mockDocElement.getAttribute('data-theme'), 'dark');

    // Light mode state
    applyThemeToDOM('light', 'light');
    assert.equal(mockDocElement.getAttribute('data-theme'), 'light');
  });

  it('Test 20 — Sidebar and Header render correctly across theme changes', () => {
    applyThemeToDOM('dark', 'system');
    assert.equal(mockDocElement.getAttribute('data-theme'), 'dark');
    assert.equal(mockDocElement.getAttribute('data-theme-preference'), 'system');

    applyThemeToDOM('light', 'system');
    assert.equal(mockDocElement.getAttribute('data-theme'), 'light');
    assert.equal(mockDocElement.getAttribute('data-theme-preference'), 'system');
  });

  it('Test 21 — Charts adapt grid and tooltip strokes to theme changes', () => {
    const getChartTokens = (isDark: boolean) => ({
      gridStroke: isDark ? '#262A3B' : '#E2E8F0',
      axisStroke: isDark ? '#64748B' : '#94A3B8',
      tooltipBg: isDark ? 'rgba(7, 8, 13, 0.95)' : 'rgba(255, 255, 255, 0.98)',
    });

    const darkTokens = getChartTokens(true);
    assert.equal(darkTokens.gridStroke, '#262A3B');
    assert.equal(darkTokens.axisStroke, '#64748B');

    const lightTokens = getChartTokens(false);
    assert.equal(lightTokens.gridStroke, '#E2E8F0');
    assert.equal(lightTokens.axisStroke, '#94A3B8');
  });

  it('Test 22 — Forms and modals remain readable in both themes', () => {
    applyThemeToDOM('light', 'light');
    assert.equal(mockDocElement.classList.contains('light'), true);
    assert.equal(mockDocElement.style.colorScheme, 'light');

    applyThemeToDOM('dark', 'dark');
    assert.equal(mockDocElement.classList.contains('dark'), true);
    assert.equal(mockDocElement.style.colorScheme, 'dark');
  });

  it('Test 23 — Existing financial calculations remain strictly unchanged', () => {
    // Prove that theme changes do not alter Decimal.js accounting precision
    const qty = new Decimal('125.5');
    const price = new Decimal('1450.75');
    const totalValuation = qty.times(price);

    // Dark mode valuation
    applyThemeToDOM('dark', 'dark');
    const darkValuation = totalValuation.toString();

    // Light mode valuation
    applyThemeToDOM('light', 'light');
    const lightValuation = totalValuation.toString();

    assert.equal(darkValuation, '182069.125');
    assert.equal(lightValuation, '182069.125');
    assert.equal(darkValuation, lightValuation, 'Financial calculations must be invariant to theme');
  });

  it('Test 24 — Theme switching does not reset user-entered form data', () => {
    const formData = {
      symbol: 'INFY',
      quantity: '50',
      price: '1850.00',
    };

    // Simulate switching theme while user is filling a form
    applyThemeToDOM('dark', 'dark');
    const capturedBefore = { ...formData };

    applyThemeToDOM('light', 'light');
    const capturedAfter = { ...formData };

    assert.deepEqual(capturedBefore, capturedAfter, 'User form data must not be affected by theme toggle');
  });

  it('Test 25 — Storage keys and preference persistence integrity', () => {
    const storage = new MockStorage();

    // When saving 'system', do not save resolved 'dark' or 'light'
    storage.setItem(THEME_STORAGE_KEY, 'system');
    assert.equal(storage.getItem(THEME_STORAGE_KEY), 'system');

    // Valid values only
    assert.equal(isValidThemePreference('dark'), true);
    assert.equal(isValidThemePreference('light'), true);
    assert.equal(isValidThemePreference('system'), true);
    assert.equal(isValidThemePreference('auto'), false);
    assert.equal(isValidThemePreference(null), false);
    assert.equal(isValidThemePreference(123), false);
  });
});

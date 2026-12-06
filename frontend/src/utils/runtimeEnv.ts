/// <reference types="vite/client" />

/**
 * Minimal build-time environment shape aligned with Vite's `import.meta.env`.
 */
export interface RuntimeBuildEnv {
  readonly DEV?: boolean;
  readonly PROD?: boolean;
  readonly MODE?: string;
}

/**
 * Supported contexts for fixed, user-safe UI error messages.
 */
export type SafeErrorContext =
  | 'auth_init'
  | 'auth_init_timeout'
  | 'demo_disabled'
  | 'demo_failed'
  | 'view_render'
  | 'root_render'
  | 'chunk_load'
  | 'generic';

/**
 * Fixed, user-safe messages that never echo raw server text, stack traces,
 * tokens, cookies, account details, financial data, or internal paths.
 */
export const SAFE_ERROR_MESSAGES: Readonly<Record<SafeErrorContext, string>> = Object.freeze({
  auth_init:
    'Unable to verify your session right now. Please check your connection and try again.',
  auth_init_timeout:
    'Session verification timed out. Please check your connection and try again.',
  demo_disabled: 'Demo login is not available in this environment.',
  demo_failed: 'Unable to start the demo session. Please try again.',
  view_render:
    'Something went wrong while displaying this view. Please reload the view to continue.',
  root_render:
    'Something went wrong while loading the application. Please try again or reload the page.',
  chunk_load:
    'A required application module failed to load. Please reload the page to continue.',
  generic: 'An unexpected error occurred. Please try again.',
});

/**
 * Reads Vite's build-time environment values using literal property accesses so
 * Vite statically inlines them during production builds while failing safely
 * (returning `undefined`) when executed outside Vite (e.g. Node test runners).
 */
function readViteBuildEnv(): RuntimeBuildEnv | undefined {
  if (typeof import.meta === 'undefined' || typeof import.meta.env === 'undefined') {
    return undefined;
  }
  return {
    DEV: import.meta.env.DEV,
    PROD: import.meta.env.PROD,
    MODE: import.meta.env.MODE,
  };
}

/**
 * Returns `true` strictly when build-time metadata unambiguously indicates
 * Vite development mode (`DEV === true`, `PROD === false`, `MODE === 'development'`).
 * Missing, partial, or contradictory metadata fails closed to `false`.
 */
export function isDevelopmentBuild(env: RuntimeBuildEnv | undefined = readViteBuildEnv()): boolean {
  if (!env) {
    return false;
  }
  return env.DEV === true && env.PROD === false && env.MODE === 'development';
}

/**
 * Fail-closed production check. Returns `true` for production builds and for any
 * missing, partial, or ambiguous environment metadata.
 */
export function isProductionBuild(env: RuntimeBuildEnv | undefined = readViteBuildEnv()): boolean {
  return !isDevelopmentBuild(env);
}

/**
 * Controls frontend Demo Login UI visibility strictly from Vite build-time mode.
 * Disabled in production builds and fails closed when environment metadata is
 * missing or ambiguous. Backend `/api/seed/*` guards remain authoritative.
 */
export function isDemoLoginEnabled(env: RuntimeBuildEnv | undefined = readViteBuildEnv()): boolean {
  return isDevelopmentBuild(env);
}

/**
 * Pure, deterministic lookup returning a fixed, user-safe error message for the
 * given UI context. Never exposes raw error text or internal details.
 */
export function getSafeErrorMessage(context: SafeErrorContext = 'generic'): string {
  if (Object.prototype.hasOwnProperty.call(SAFE_ERROR_MESSAGES, context)) {
    return SAFE_ERROR_MESSAGES[context];
  }
  return SAFE_ERROR_MESSAGES.generic;
}

/**
 * Minimal UI error logging helper for React error boundaries.
 * - Production / fail-closed: emits only a static scope notice without raw
 *   Error objects, messages, stack traces, component stacks, or payloads.
 * - Development: retains raw error and component stack diagnostics for debugging.
 */
export function logUiError(
  scope: string,
  error?: unknown,
  info?: { componentStack?: string | null },
  env: RuntimeBuildEnv | undefined = readViteBuildEnv()
): void {
  const safeScope = typeof scope === 'string' && scope.trim().length > 0 ? scope.trim() : 'application';

  if (isProductionBuild(env)) {
    console.error(`[UI Error] Unexpected error in ${safeScope}.`);
    return;
  }

  if (info?.componentStack) {
    console.error(`[UI Error] ${safeScope}:`, error, info.componentStack);
  } else {
    console.error(`[UI Error] ${safeScope}:`, error);
  }
}

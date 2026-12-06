import type { Request, Response, NextFunction, RequestHandler } from 'express';
import helmet, { type HelmetOptions } from 'helmet';

export const PERMISSIONS_POLICY_VALUE =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

export const PRODUCTION_HSTS_OPTIONS = {
  maxAge: 31536000,
  includeSubDomains: true,
} as const;

export type CspDirectivesMap = Record<string, string[]>;

/**
 * Resolves whether the current runtime environment is production directly from
 * the supplied environment map (defaulting to live `process.env`), avoiding
 * stale module-load-time booleans.
 */
export function isProductionRuntime(envMap: NodeJS.ProcessEnv = process.env): boolean {
  return String(envMap.NODE_ENV ?? '').trim().toLowerCase() === 'production';
}

/**
 * Returns the explicit Content-Security-Policy directive map for production or development.
 *
 * Production:
 * - Zero `unsafe-inline` in `script-src`, `style-src`, and `style-src-elem`.
 * - Zero `unsafe-eval`.
 * - `style-src-attr 'unsafe-inline'` narrowly permitted for dynamic React/Recharts/Motion inline attributes.
 * - `frame-ancestors 'none'` for clickjacking protection.
 * - `upgrade-insecure-requests` enabled (aligned with mandatory production HTTPS).
 *
 * Development:
 * - Compatible with Vite middleware mode, React Fast Refresh preamble, dynamic Vite CSS `<style>` injection,
 *   HMR WebSockets (`ws:`, `wss:`), local HTTP, and embedded preview iframes.
 * - Zero `unsafe-eval` and no `upgrade-insecure-requests`.
 */
export function getCspDirectives(isProduction: boolean): CspDirectivesMap {
  if (isProduction) {
    return {
      'default-src': ["'self'"],
      'base-uri': ["'self'"],
      'object-src': ["'none'"],
      'script-src': ["'self'"],
      'script-src-attr': ["'none'"],
      'style-src': ["'self'"],
      'style-src-elem': ["'self'"],
      'style-src-attr': ["'unsafe-inline'"],
      'img-src': ["'self'", 'data:'],
      'font-src': ["'self'"],
      'connect-src': ["'self'"],
      'form-action': ["'self'"],
      'frame-src': ["'none'"],
      'frame-ancestors': ["'none'"],
      'worker-src': ["'none'"],
      'media-src': ["'none'"],
      'upgrade-insecure-requests': [],
    };
  }

  return {
    'default-src': ["'self'"],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
    'script-src': ["'self'", "'unsafe-inline'"],
    'script-src-attr': ["'none'"],
    'style-src': ["'self'"],
    'style-src-elem': ["'self'", "'unsafe-inline'"],
    'style-src-attr': ["'unsafe-inline'"],
    'img-src': ["'self'", 'data:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'", 'ws:', 'wss:'],
    'form-action': ["'self'"],
    'frame-src': ["'none'"],
    'worker-src': ["'none'"],
    'media-src': ["'none'"],
  };
}

/**
 * Builds deterministic Helmet options using `useDefaults: false` for CSP so
 * every emitted directive matches our explicit production or development policy.
 */
export function buildHelmetOptions(isProduction: boolean): HelmetOptions {
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: getCspDirectives(isProduction),
    },
    frameguard: isProduction ? { action: 'deny' } : false,
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: isProduction ? { ...PRODUCTION_HSTS_OPTIONS } : false,
  };
}

/**
 * Emits a conservative Permissions-Policy header denying unused browser capabilities.
 */
export function permissionsPolicyMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction
): void {
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY_VALUE);
  next();
}

/**
 * Creates the ordered security-header middleware stack evaluated dynamically from
 * runtime `process.env.NODE_ENV` (or supplied `envMap`).
 */
export function createSecurityHeadersMiddleware(
  envMap: NodeJS.ProcessEnv = process.env
): RequestHandler[] {
  const isProduction = isProductionRuntime(envMap);
  return [helmet(buildHelmetOptions(isProduction)), permissionsPolicyMiddleware];
}

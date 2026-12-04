import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import {
  env,
  parseTrustProxyConfig,
  validateProductionSecurityEnv,
  type TrustProxyConfig,
} from './config/env.ts';
import { apiRouter } from './routes/index.ts';
import { sanitizeDatabaseErrorMessage } from './db/index.ts';

export interface HealthReadinessState {
  databaseConnected: boolean;
  migrationsCompleted: boolean;
  applicationReady: boolean;
}

export interface CreateAppOptions {
  /** Legacy/test promise gate; awaited on non-health API requests when supplied. */
  dbReadyPromise?: Promise<void>;
  /** Legacy/test readiness callback; mapped into HealthReadinessState when getReadinessState is omitted. */
  isDbReady?: () => boolean;
  /** Structured readiness provider distinguishing DB connection, migrations, and application readiness. */
  getReadinessState?: () => HealthReadinessState;
  /** Explicit trusted reverse-proxy policy override (never permits blind `true` wildcard trust). */
  trustProxy?: TrustProxyConfig;
  /** Override conservative default body limit for standard API requests. */
  defaultBodyLimit?: string;
  /** Override explicit larger body limit for documented import/backup routes. */
  importBodyLimit?: string;
}

/**
 * Explicitly documented API endpoints permitted to receive larger request payloads
 * (full JSON system backups and multi-year CSV transaction/trade logs).
 * All other API routes are constrained to the conservative default body limit (1MB).
 */
export const LARGE_PAYLOAD_API_PATHS = new Set<string>([
  '/api/import/preview',
  '/api/data/preview',
]);

function normalizeRequestPath(reqPath: string): string {
  const trimmed = reqPath.replace(/\/+$/, '');
  return trimmed || '/';
}

function resolveTrustProxy(override?: TrustProxyConfig): TrustProxyConfig {
  if (override === undefined) {
    return parseTrustProxyConfig(process.env.TRUST_PROXY);
  }
  if ((override as unknown) === true) {
    throw new Error(
      'Unsafe trustProxy configuration: boolean `true` blindly trusts all forwarded IP headers and is disabled.'
    );
  }
  if (typeof override === 'string') {
    return parseTrustProxyConfig(override);
  }
  return override;
}

function isAllowedCorsOrigin(origin: string, req: Request): boolean {
  // Always allow exact same-origin requests.
  // Only honor X-Forwarded-Host when an explicit trusted proxy policy is configured.
  const proxyTrusted = Boolean(req.app.get('trust proxy'));
  const rawHost = proxyTrusted
    ? req.headers['x-forwarded-host'] || req.headers.host || ''
    : req.headers.host || '';
  const host = rawHost.toString().split(',')[0].trim();

  if (host) {
    try {
      const parsed = new URL(origin);
      if (parsed.host === host) {
        return true;
      }
    } catch {
      return false;
    }
  }

  // Allow explicitly configured origins from CORS_ALLOWED_ORIGINS
  const configuredOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (configuredOrigins.includes(origin)) {
    return true;
  }

  // In non-production, allow local development origins
  if (process.env.NODE_ENV !== 'production') {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export function createApp(options: CreateAppOptions) {
  validateProductionSecurityEnv(process.env);

  const app = express();

  // Explicit, safe reverse-proxy IP handling (never blindly trusts arbitrary X-Forwarded-For headers)
  const trustProxy = resolveTrustProxy(options.trustProxy);
  app.set('trust proxy', trustProxy);

  // Hide Express fingerprint header
  app.disable('x-powered-by');

  // Security headers via Helmet (iframe-safe for embedded preview, strict HSTS in production)
  app.use(
    helmet({
      frameguard: false,
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: env.isProduction
        ? { maxAge: 31536000, includeSubDomains: true }
        : false,
    })
  );

  // Restrictive CORS policy (never wildcard '*' on authenticated API routes)
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (isAllowedCorsOrigin(origin, req)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      } else {
        if (req.method === 'OPTIONS') {
          return res.status(403).json({
            success: false,
            error: 'Cross-origin request blocked by CORS policy.',
          });
        }
        return res.status(403).json({
          success: false,
          error: 'Cross-origin request blocked by CORS policy.',
        });
      }
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  // Scoped request body parsers:
  // - Conservative default limit (1MB) for all standard API routes
  // - Explicitly scoped larger limit (50MB) ONLY for documented import/backup preview routes
  // - Multipart requests pass through untouched if ever added
  const defaultLimit = options.defaultBodyLimit ?? env.defaultBodyLimit;
  const importLimit = options.importBodyLimit ?? env.importBodyLimit;

  const defaultJsonParser = express.json({ limit: defaultLimit });
  const defaultUrlEncodedParser = express.urlencoded({ limit: defaultLimit, extended: true });
  const importJsonParser = express.json({ limit: importLimit });
  const importUrlEncodedParser = express.urlencoded({ limit: importLimit, extended: true });

  app.use((req: Request, res: Response, next: NextFunction) => {
    const isLargePayloadRoute =
      req.method === 'POST' && LARGE_PAYLOAD_API_PATHS.has(normalizeRequestPath(req.path));

    const jsonParser = isLargePayloadRoute ? importJsonParser : defaultJsonParser;
    const urlEncodedParser = isLargePayloadRoute ? importUrlEncodedParser : defaultUrlEncodedParser;

    jsonParser(req, res, (jsonErr) => {
      if (jsonErr) return next(jsonErr);
      return urlEncodedParser(req, res, next);
    });
  });

  const readState = (): HealthReadinessState => {
    if (options.getReadinessState) {
      return options.getReadinessState();
    }
    const ready = options.isDbReady ? Boolean(options.isDbReady()) : false;
    return {
      databaseConnected: ready,
      migrationsCompleted: ready,
      applicationReady: ready,
    };
  };

  // Health & readiness endpoint (never leaks internal DB credentials, SQL errors, or sensitive config)
  app.get('/api/health', (_req, res) => {
    const state = readState();
    const dbReady = Boolean(state.databaseConnected && state.migrationsCompleted);
    const isReady = Boolean(dbReady && state.applicationReady);

    return res.status(isReady ? 200 : 503).json({
      status: isReady ? 'ok' : 'not_ready',
      ready: isReady,
      dbReady,
      checks: {
        database: state.databaseConnected ? 'ready' : 'unavailable',
        migrations: state.migrationsCompleted ? 'ready' : 'pending',
        application: state.applicationReady ? 'ready' : 'starting',
      },
      time: new Date().toISOString(),
    });
  });

  // Gate all operational API routes until database initialization and migrations complete
  app.use('/api', async (_req, res, next) => {
    try {
      if (options.dbReadyPromise) {
        await options.dbReadyPromise;
      }
      const state = readState();
      if (!state.databaseConnected || !state.migrationsCompleted) {
        return res.status(503).json({
          success: false,
          error: 'Service is not ready. Database initialization or migrations have not completed.',
        });
      }
      return next();
    } catch {
      return res.status(503).json({
        success: false,
        error: 'Service is unavailable because database startup did not complete.',
      });
    }
  });

  // Mount REST API routes
  app.use('/api', apiRouter);

  // Global safe API error handler (prevents leaking stack traces, credentials, or internal DB details)
  app.use('/api', (err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.too.large' || err?.status === 413 || err?.statusCode === 413) {
      return res.status(413).json({
        success: false,
        error: 'Request payload exceeds the allowed size limit.',
      });
    }

    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({
        success: false,
        error: 'Malformed JSON request body.',
      });
    }

    const safeMessage = sanitizeDatabaseErrorMessage(err);
    console.error('Unhandled API error:', safeMessage);
    const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : 500;
    return res.status(statusCode).json({
      success: false,
      error: env.isProduction ? 'Internal server error.' : safeMessage || 'Internal server error.',
    });
  });

  return app;
}

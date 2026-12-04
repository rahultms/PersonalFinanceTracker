import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import {
  env,
  originsMatchStrictly,
  parseAllowedOrigins,
  parseOptionalAppOrigin,
  parseStrictOrigin,
  parseTrustProxyConfig,
  validateProductionSecurityEnv,
  type ParsedOrigin,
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
  /** Explicit CORS allowed origins override (validated strictly; defaults to CORS_ALLOWED_ORIGINS env). */
  corsAllowedOrigins?: string | string[];
  /** Optional explicit credentialed CORS flag (defaults to false; never combined with wildcard '*'). */
  corsAllowCredentials?: boolean;
  /** Whether to include platform-supplied APP_URL as an exact canonical origin (default: true when corsAllowedOrigins is not explicitly overridden). */
  includeAppUrlOrigin?: boolean;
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

/**
 * Checks whether the immediate connecting peer is trusted under Express's explicit `trust proxy` policy.
 */
function isTrustedProxyRequest(req: Request): boolean {
  const trustProxySetting = req.app.get('trust proxy');
  if (!trustProxySetting) {
    return false;
  }

  const trustProxyFn = req.app.get('trust proxy fn');
  const remoteAddr = req.socket?.remoteAddress || '';
  if (typeof trustProxyFn === 'function' && remoteAddr) {
    return Boolean(trustProxyFn(remoteAddr, 0));
  }

  return false;
}

/**
 * Resolves the effective request target origin (`protocol://hostname[:port]`) using `Host`
 * and socket TLS state by default, honoring `X-Forwarded-Host` and `X-Forwarded-Proto`
 * ONLY when an explicitly configured trusted proxy policy trusts the connecting peer.
 */
export function resolveTargetRequestOrigin(req: Request): ParsedOrigin | null {
  const proxyTrusted = isTrustedProxyRequest(req);

  const socketProtocol = (req.socket as any)?.encrypted ? 'https' : 'http';
  let protocol = socketProtocol;

  if (proxyTrusted) {
    const rawForwardedProto = req.headers['x-forwarded-proto'];
    if (typeof rawForwardedProto === 'string' && rawForwardedProto.trim()) {
      const candidateProto = rawForwardedProto.split(',')[0].trim().toLowerCase();
      if (candidateProto === 'http' || candidateProto === 'https') {
        protocol = candidateProto;
      } else {
        return null;
      }
    }
  }

  const rawHostHeader = proxyTrusted
    ? req.headers['x-forwarded-host'] || req.headers.host || ''
    : req.headers.host || '';

  if (Array.isArray(rawHostHeader)) {
    return null;
  }

  const host = String(rawHostHeader).split(',')[0].trim();
  if (!host || /[\s/?#@]/.test(host)) {
    return null;
  }

  return parseStrictOrigin(`${protocol}://${host}`);
}

function isLocalDevelopmentOrigin(parsedOrigin: ParsedOrigin, nodeEnv?: string): boolean {
  if ((nodeEnv ?? process.env.NODE_ENV) === 'production') {
    return false;
  }
  return (
    parsedOrigin.hostname === 'localhost' ||
    parsedOrigin.hostname === '127.0.0.1' ||
    parsedOrigin.hostname === '[::1]'
  );
}

export interface CorsEvaluationResult {
  hasOriginHeader: boolean;
  allowed: boolean;
  canonicalOrigin: string | null;
}

export function evaluateCorsOrigin(
  rawOriginHeader: string | string[] | undefined,
  req: Request,
  config: {
    allowedOrigins: ParsedOrigin[];
    appOrigin: ParsedOrigin | null;
    nodeEnv?: string;
  }
): CorsEvaluationResult {
  if (rawOriginHeader === undefined) {
    return { hasOriginHeader: false, allowed: true, canonicalOrigin: null };
  }

  // Reject duplicate or non-string Origin headers
  if (Array.isArray(rawOriginHeader) || typeof rawOriginHeader !== 'string') {
    return { hasOriginHeader: true, allowed: false, canonicalOrigin: null };
  }

  const incoming = parseStrictOrigin(rawOriginHeader);
  if (!incoming) {
    return { hasOriginHeader: true, allowed: false, canonicalOrigin: null };
  }

  // 1. Strict same-origin match (protocol + hostname + effective port)
  const targetOrigin = resolveTargetRequestOrigin(req);
  if (targetOrigin && originsMatchStrictly(incoming, targetOrigin)) {
    return { hasOriginHeader: true, allowed: true, canonicalOrigin: incoming.origin };
  }

  // 2. Exact match against validated configured CORS_ALLOWED_ORIGINS
  if (config.allowedOrigins.some((allowed) => originsMatchStrictly(incoming, allowed))) {
    return { hasOriginHeader: true, allowed: true, canonicalOrigin: incoming.origin };
  }

  // 3. Exact match against platform-configured canonical APP_URL (when enabled)
  if (config.appOrigin && originsMatchStrictly(incoming, config.appOrigin)) {
    return { hasOriginHeader: true, allowed: true, canonicalOrigin: incoming.origin };
  }

  // 4. Localhost development origins ONLY outside production
  if (isLocalDevelopmentOrigin(incoming, config.nodeEnv)) {
    return { hasOriginHeader: true, allowed: true, canonicalOrigin: incoming.origin };
  }

  return { hasOriginHeader: true, allowed: false, canonicalOrigin: null };
}

export function createApp(options: CreateAppOptions) {
  validateProductionSecurityEnv(process.env);

  // Validate and normalize configured CORS origins at startup (fails fast on malformed config)
  const configuredOriginStrings = parseAllowedOrigins(
    options.corsAllowedOrigins !== undefined
      ? options.corsAllowedOrigins
      : process.env.CORS_ALLOWED_ORIGINS
  );
  const parsedConfiguredOrigins: ParsedOrigin[] = configuredOriginStrings
    .map((originStr) => parseStrictOrigin(originStr))
    .filter((parsed): parsed is ParsedOrigin => parsed !== null);

  const shouldIncludeAppUrl =
    options.includeAppUrlOrigin !== undefined
      ? options.includeAppUrlOrigin
      : options.corsAllowedOrigins === undefined;
  const resolvedAppOrigin = shouldIncludeAppUrl
    ? parseOptionalAppOrigin(process.env.APP_URL)
    : null;

  const corsAllowCredentials = options.corsAllowCredentials === true;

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

  // Strict CORS policy:
  // - Exact protocol + hostname + port validation via URL API
  // - Never emits wildcard '*' (with or without credentials)
  // - Rejected origins receive HTTP 403 and zero permissive Access-Control-* headers
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    const evaluation = evaluateCorsOrigin(req.headers.origin, req, {
      allowedOrigins: parsedConfiguredOrigins,
      appOrigin: resolvedAppOrigin,
      nodeEnv: process.env.NODE_ENV,
    });

    if (evaluation.hasOriginHeader) {
      res.setHeader('Vary', 'Origin');

      if (!evaluation.allowed || !evaluation.canonicalOrigin || evaluation.canonicalOrigin === '*') {
        return res.status(403).json({
          success: false,
          error: 'Cross-origin request blocked by CORS policy.',
        });
      }

      // Echo ONLY the validated canonical origin; never wildcard '*'
      res.setHeader('Access-Control-Allow-Origin', evaluation.canonicalOrigin);
      if (corsAllowCredentials) {
        res.setHeader('Access-Control-Allow-Credentials', 'true');
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Max-Age', '600');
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

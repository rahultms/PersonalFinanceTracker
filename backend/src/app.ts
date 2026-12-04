import express, { Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import { env, validateProductionSecurityEnv } from './config/env.ts';
import { apiRouter } from './routes/index.ts';

interface CreateAppOptions {
  dbReadyPromise: Promise<void>;
  isDbReady: () => boolean;
}

function isAllowedCorsOrigin(origin: string, req: Request): boolean {
  // Always allow exact same-origin requests
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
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

export function createApp({ dbReadyPromise, isDbReady }: CreateAppOptions) {
  validateProductionSecurityEnv(process.env);

  const app = express();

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

  // Body parser middleware (supports up to 50MB for complete backups and trade logs)
  app.use(express.json({ limit: env.bodyLimit }));
  app.use(express.urlencoded({ limit: env.bodyLimit, extended: true }));

  // Health check endpoint (always available immediately)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      dbReady: isDbReady(),
      time: new Date().toISOString(),
    });
  });

  // Ensure DB migrations are complete before processing other API routes
  app.use('/api', async (_req, _res, next) => {
    try {
      await dbReadyPromise;
      next();
    } catch (err) {
      next(err);
    }
  });

  // Mount REST API routes
  app.use('/api', apiRouter);

  // Global safe API error handler (prevents leaking stack traces or internal DB details)
  app.use('/api', (err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({
        success: false,
        error: 'Malformed JSON request body.',
      });
    }

    console.error('Unhandled API error:', err?.message || 'Unexpected error');
    const statusCode = typeof err?.statusCode === 'number' ? err.statusCode : 500;
    return res.status(statusCode).json({
      success: false,
      error: env.isProduction ? 'Internal server error.' : err?.message || 'Internal server error.',
    });
  });

  return app;
}

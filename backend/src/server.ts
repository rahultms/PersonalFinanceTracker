import express, { type Express } from 'express';
import type { Server } from 'http';
import path from 'path';
import { env, validateProductionSecurityEnv, type TrustProxyConfig } from './config/env.ts';
import { createApp, type StartupLifecyclePhase } from './app.ts';
import { initDb, closeDb, pingDatabase, sanitizeDatabaseErrorMessage } from './db/index.ts';
import { runMigrations } from './db/migrate.ts';
import { SIPSchedulerService } from './services/sip-scheduler.service.ts';

export const HASHED_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const INDEX_HTML_CACHE_CONTROL = 'no-cache, no-store, must-revalidate';
export const DEFAULT_STATIC_ASSET_CACHE_CONTROL = 'public, max-age=3600, must-revalidate';

const HASHED_ASSET_FILENAME_PATTERN = /-[A-Za-z0-9_-]{6,}\.[A-Za-z0-9]+$/;

export function isHashedStaticAsset(relativeFilePath: string): boolean {
  const normalized = relativeFilePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized.startsWith('assets/')) {
    return false;
  }
  return HASHED_ASSET_FILENAME_PATTERN.test(path.posix.basename(normalized));
}

/**
 * Serves ONLY the isolated frontend client build directory (e.g., dist/client)
 * with explicit Cache-Control policies and safe SPA fallback handling.
 * Never exposes parent dist/ or backend server bundles/source maps.
 */
export function mountProductionStaticAssets(app: Express, clientDistDir: string): void {
  const resolvedClientDir = path.resolve(clientDistDir);
  const indexHtmlPath = path.join(resolvedClientDir, 'index.html');

  app.use(
    express.static(resolvedClientDir, {
      index: false,
      redirect: false,
      dotfiles: 'ignore',
      fallthrough: true,
      setHeaders: (res, filePath) => {
        const relPath = path.relative(resolvedClientDir, filePath).split(path.sep).join('/');
        if (relPath === 'index.html') {
          res.setHeader('Cache-Control', INDEX_HTML_CACHE_CONTROL);
        } else if (isHashedStaticAsset(relPath)) {
          res.setHeader('Cache-Control', HASHED_ASSET_CACHE_CONTROL);
        } else {
          res.setHeader('Cache-Control', DEFAULT_STATIC_ASSET_CACHE_CONTROL);
        }
      },
    })
  );

  app.get('*', (req, res, next) => {
    // Defense-in-depth: never let SPA fallback intercept API routes
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      return next();
    }

    // Reject missing files under /assets/* or requests with file extensions (e.g. .cjs, .map, .js)
    // so non-existent static files or probed server artifacts return 404 rather than HTML.
    if (
      req.path !== '/index.html' &&
      (req.path.startsWith('/assets/') || Boolean(path.posix.extname(req.path)))
    ) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).type('text/plain').send('Not Found');
    }

    res.setHeader('Cache-Control', INDEX_HTML_CACHE_CONTROL);
    return res.sendFile(indexHtmlPath);
  });
}

export interface StartServerOptions {
  port?: number;
  host?: string;
  trustProxy?: TrustProxyConfig;
  /** Skip Vite/static SPA middleware (primarily for isolated backend tests). */
  skipFrontend?: boolean;
  /** Disable background SIP scheduler (primarily for isolated tests). */
  startSipScheduler?: boolean;
  /** Disable SIGTERM/SIGINT listeners (primarily for isolated tests). */
  registerSignalHandlers?: boolean;
  /** Optional production mode override (defaults to NODE_ENV === 'production'). */
  isProduction?: boolean;
  /** Optional public frontend build directory override (defaults to env.clientDistPath). */
  clientDistPath?: string;
  /** Dependency overrides for deterministic startup/migration/Vite/health testing. */
  initDbFn?: () => Promise<void>;
  runMigrationsFn?: () => Promise<void>;
  closeDbFn?: () => Promise<void>;
  loadViteFn?: () => Promise<{ createServer: typeof import('vite').createServer }>;
  checkDatabaseHealth?: (timeoutMs: number) => Promise<boolean>;
  healthCheckTimeoutMs?: number;
}

/**
 * Starts the Personal Finance Tracker server with strict fail-fast sequencing:
 * 1. Validate production security environment variables.
 * 2. Initialize and verify database connectivity.
 * 3. Execute all required database migrations (errors are NEVER swallowed).
 * 4. Construct Express app and frontend middleware.
 * 5. Bind HTTP listener only after DB init + migrations succeed.
 * 6. Mark application ready and start background SIP scheduler.
 */
export async function startServer(options: StartServerOptions = {}): Promise<Server> {
  let databaseConnected = false;
  let migrationsRunning = false;
  let migrationsCompleted = false;
  let applicationReady = false;
  let startupFailed = false;
  let phase: StartupLifecyclePhase = 'db_init_pending';

  const doInitDb = options.initDbFn ?? (() => initDb());
  const doRunMigrations = options.runMigrationsFn ?? (() => runMigrations());
  const doCloseDb = options.closeDbFn ?? (() => closeDb());
  const loadVite = options.loadViteFn ?? (() => import('vite'));
  const isProd = options.isProduction ?? (process.env.NODE_ENV === 'production' || env.isProduction);
  const liveDbCheck =
    options.checkDatabaseHealth ??
    (options.initDbFn ? undefined : (timeoutMs: number) => pingDatabase(timeoutMs));

  try {
    // Step 1: Fail fast on invalid production security configuration
    validateProductionSecurityEnv(process.env);

    // Step 2: Initialize database connection BEFORE running migrations
    await doInitDb();
    databaseConnected = true;

    // Step 3: Run all required migrations BEFORE starting the HTTP server
    migrationsRunning = true;
    phase = 'migrations_running';
    await doRunMigrations();
    migrationsRunning = false;
    migrationsCompleted = true;
    console.log('Database initialized and migrations completed successfully.');

    // Step 4: Build Express app with live readiness state & bounded DB probe
    const app = createApp({
      trustProxy: options.trustProxy,
      checkDatabaseHealth: liveDbCheck,
      healthCheckTimeoutMs: options.healthCheckTimeoutMs,
      getReadinessState: () => ({
        databaseConnected,
        migrationsRunning,
        migrationsCompleted,
        applicationReady,
        startupFailed,
        phase,
      }),
    });

    // Vite Middleware for SPA development (lazy-loaded) & isolated client static serving in production
    if (!options.skipFrontend) {
      if (!isProd) {
        const { createServer: createViteServer } = await loadVite();
        const vite = await createViteServer({
          configFile: env.viteConfigPath,
          server: { middlewareMode: true },
          appType: 'spa',
        });
        app.use(vite.middlewares);
      } else {
        mountProductionStaticAssets(app, options.clientDistPath ?? env.clientDistPath);
      }
    }

    // Step 5: Start listening ONLY after DB initialization and migrations succeeded
    const listenPort = options.port ?? env.port;
    const listenHost = options.host ?? '0.0.0.0';

    const server = await new Promise<Server>((resolve, reject) => {
      const srv = app.listen(listenPort, listenHost, () => {
        applicationReady = true;
        phase = 'ready';
        const addr = srv.address();
        const boundPort = typeof addr === 'object' && addr ? addr.port : listenPort;
        console.log(`Finance Tracker server running at http://${listenHost}:${boundPort}`);
        resolve(srv);
      });
      srv.once('error', (listenErr) => {
        reject(listenErr);
      });
    });

    // Step 6: Start background jobs only after server is ready
    if (options.startSipScheduler !== false) {
      SIPSchedulerService.start();
    }

    if (options.registerSignalHandlers !== false) {
      const shutdown = () => {
        applicationReady = false;
        console.log('Stopping server and background jobs...');
        SIPSchedulerService.stop();
        server.close(async () => {
          await doCloseDb().catch(() => {});
          console.log('HTTP server and database connections closed.');
          process.exit(0);
        });
      };

      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
    }

    return server;
  } catch (err) {
    phase = migrationsRunning ? 'migration_failed' : 'startup_failed';
    migrationsRunning = false;
    applicationReady = false;
    startupFailed = true;
    console.error('Server startup aborted:', sanitizeDatabaseErrorMessage(err));
    if (databaseConnected) {
      await doCloseDb().catch(() => {});
    }
    throw err;
  }
}

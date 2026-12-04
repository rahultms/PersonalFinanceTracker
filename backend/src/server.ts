import express from 'express';
import type { Server } from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { env, validateProductionSecurityEnv, type TrustProxyConfig } from './config/env.ts';
import { createApp } from './app.ts';
import { initDb, closeDb, sanitizeDatabaseErrorMessage } from './db/index.ts';
import { runMigrations } from './db/migrate.ts';
import { SIPSchedulerService } from './services/sip-scheduler.service.ts';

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
  /** Dependency overrides for deterministic startup/migration failure testing. */
  initDbFn?: () => Promise<void>;
  runMigrationsFn?: () => Promise<void>;
  closeDbFn?: () => Promise<void>;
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
  let migrationsCompleted = false;
  let applicationReady = false;

  const doInitDb = options.initDbFn ?? (() => initDb());
  const doRunMigrations = options.runMigrationsFn ?? (() => runMigrations());
  const doCloseDb = options.closeDbFn ?? (() => closeDb());

  try {
    // Step 1: Fail fast on invalid production security configuration
    validateProductionSecurityEnv(process.env);

    // Step 2: Initialize database connection BEFORE running migrations
    await doInitDb();
    databaseConnected = true;

    // Step 3: Run all required migrations BEFORE starting the HTTP server
    await doRunMigrations();
    migrationsCompleted = true;
    console.log('Database initialized and migrations completed successfully.');

    // Step 4: Build Express app with live readiness state
    const app = createApp({
      trustProxy: options.trustProxy,
      getReadinessState: () => ({
        databaseConnected,
        migrationsCompleted,
        applicationReady,
      }),
    });

    // Vite Middleware for SPA development & static dist serving in production
    if (!options.skipFrontend) {
      if (!env.isProduction) {
        const vite = await createViteServer({
          configFile: env.viteConfigPath,
          server: { middlewareMode: true },
          appType: 'spa',
        });
        app.use(vite.middlewares);
      } else {
        app.use(express.static(env.distPath));
        app.get('*', (_req, res) => {
          res.sendFile(path.join(env.distPath, 'index.html'));
        });
      }
    }

    // Step 5: Start listening ONLY after DB initialization and migrations succeeded
    const listenPort = options.port ?? env.port;
    const listenHost = options.host ?? '0.0.0.0';

    const server = await new Promise<Server>((resolve, reject) => {
      const srv = app.listen(listenPort, listenHost, () => {
        applicationReady = true;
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
    applicationReady = false;
    console.error('Server startup aborted:', sanitizeDatabaseErrorMessage(err));
    if (databaseConnected) {
      await doCloseDb().catch(() => {});
    }
    throw err;
  }
}

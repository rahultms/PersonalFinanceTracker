import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { env } from './config/env.ts';
import { createApp } from './app.ts';
import { runMigrations } from './db/migrate.ts';
import { SIPSchedulerService } from './services/sip-scheduler.service.ts';

export async function startServer() {
  let dbReady = false;
  const dbReadyPromise = runMigrations()
    .then(() => {
      dbReady = true;
      console.log('Database initialized successfully.');
      SIPSchedulerService.start();
    })
    .catch((err) => {
      console.error('Initial migration error:', err);
    });

  const app = createApp({
    dbReadyPromise,
    isDbReady: () => dbReady,
  });

  // Vite Middleware for SPA development & static dist serving in production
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

  const server = app.listen(env.port, '0.0.0.0', () => {
    console.log(`Finance Tracker server running at http://0.0.0.0:${env.port}`);
  });

  const shutdown = () => {
    console.log('Stopping server and background jobs...');
    SIPSchedulerService.stop();
    server.close(() => {
      console.log('HTTP server closed.');
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  return server;
}

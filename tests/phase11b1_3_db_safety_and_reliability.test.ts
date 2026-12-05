import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  getDb,
  initDb,
  closeDb,
  getActiveDatabaseBackend,
  isDatabaseConnected,
  DatabaseInitializationError,
  sanitizeDatabaseErrorMessage,
} from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { parseTrustProxyConfig } from '../backend/src/config/env.ts';
import { createApp, type HealthReadinessState } from '../backend/src/app.ts';
import { startServer } from '../backend/src/server.ts';
import {
  createLoginRateLimiter,
  getClientIp,
  resetAllRateLimiters,
} from '../backend/src/middleware/rate-limit.middleware.ts';
import { AuthService } from '../backend/src/services/auth.service.ts';

function listenEphemeral(app: express.Express): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
    server.once('error', reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeTempDir(dir: string): void {
  if (dir && dir.startsWith(os.tmpdir()) && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('Phase 11B.1.3: Database Safety & Production Reliability Hardening', () => {
  afterEach(async () => {
    await closeDb();
    resetAllRateLimiters();
  });

  it('1. Never deletes existing PGlite data directory automatically after initialization failure', async () => {
    const isolatedDir = makeTempDir('pft-pglite-protect-');
    const nestedBaseDir = path.join(isolatedDir, 'base');
    fs.mkdirSync(nestedBaseDir, { recursive: true });

    const pgVersionPath = path.join(isolatedDir, 'PG_VERSION');
    const ledgerFilePath = path.join(nestedBaseDir, 'financial_ledger_sentinel.dat');
    const sentinelPayload = 'CRITICAL_USER_FINANCIAL_DATA_DO_NOT_DELETE_2026';

    fs.writeFileSync(pgVersionPath, '16\n', 'utf8');
    fs.writeFileSync(ledgerFilePath, sentinelPayload, 'utf8');

    try {
      await closeDb();

      await assert.rejects(
        () =>
          getDb({
            dataDir: isolatedDir,
            envMap: { NODE_ENV: 'development' },
            createPglite: () =>
              ({
                waitReady: Promise.reject(new Error('Simulated corrupted WAL header on startup')),
                close: async () => {},
              }) as any,
          }),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'PGLITE_INIT_FAILED');
          assert.match(err.message, /preserved untouched/i);
          assert.match(err.message, /backup/i);
          assert.ok(err.recoveryGuidance && err.recoveryGuidance.includes(isolatedDir));
          return true;
        }
      );

      // Existing data directory and every file inside must remain completely untouched
      assert.equal(fs.existsSync(isolatedDir), true, 'Data directory must still exist');
      assert.equal(fs.readFileSync(pgVersionPath, 'utf8'), '16\n', 'PG_VERSION must be intact');
      assert.equal(
        fs.readFileSync(ledgerFilePath, 'utf8'),
        sentinelPayload,
        'Existing financial data file must be preserved byte-for-byte'
      );

      // Must NOT silently fall back to an ephemeral in-memory database
      assert.equal(isDatabaseConnected(), false);
      assert.equal(getActiveDatabaseBackend(), null);
    } finally {
      removeTempDir(isolatedDir);
    }
  });

  it('2. Production PostgreSQL connection failure prevents startup and redacts credentials', async () => {
    let pgliteCalled = false;
    let poolEnded = false;
    const secretPassword = 'UltraSecretProdDbPassword987654!';
    const prodUrl = `postgresql://finance_admin:${secretPassword}@db.prod.internal:5432/finance_prod`;

    const failingPoolFactory = () =>
      ({
        connect: async () => {
          const err: any = new Error(
            `connect ECONNREFUSED postgresql://finance_admin:${secretPassword}@db.prod.internal:5432/finance_prod`
          );
          err.code = 'ECONNREFUSED';
          throw err;
        },
        end: async () => {
          poolEnded = true;
        },
      }) as any;

    await assert.rejects(
      () =>
        initDb({
          envMap: {
            NODE_ENV: 'production',
            DATABASE_URL: prodUrl,
          },
          createPgPool: failingPoolFactory,
          createPglite: () => {
            pgliteCalled = true;
            throw new Error('PGlite must never be invoked in production');
          },
        }),
      (err: any) => {
        assert.ok(err instanceof DatabaseInitializationError);
        assert.equal(err.code, 'PRODUCTION_POSTGRES_CONNECTION_FAILED');
        assert.match(err.message, /Refusing to fall back to embedded PGlite/i);
        assert.equal(
          err.message.includes(secretPassword),
          false,
          'Startup error must never expose database password'
        );
        return true;
      }
    );

    assert.equal(poolEnded, true, 'Failed PostgreSQL pool must be closed cleanly');
    assert.equal(pgliteCalled, false, 'Production must never attempt PGlite fallback');
    assert.equal(isDatabaseConnected(), false);

    // Verify startServer also aborts before listening when DB init fails in production
    const prevNodeEnv = process.env.NODE_ENV;
    const prevAuthSecret = process.env.AUTH_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');

      let migrationsRan = false;
      await assert.rejects(
        () =>
          startServer({
            port: 0,
            host: '127.0.0.1',
            skipFrontend: true,
            startSipScheduler: false,
            registerSignalHandlers: false,
            initDbFn: () =>
              initDb({
                envMap: { NODE_ENV: 'production', DATABASE_URL: prodUrl },
                createPgPool: failingPoolFactory,
              }),
            runMigrationsFn: async () => {
              migrationsRan = true;
            },
          }),
        (err: any) => err?.code === 'PRODUCTION_POSTGRES_CONNECTION_FAILED'
      );
      assert.equal(migrationsRan, false, 'Migrations must not run if DB initialization fails');
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevAuthSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevAuthSecret;
    }

    // Verify real process entrypoint (server.ts) exits non-zero when production DB fails
    const child = spawnSync(process.execPath, ['--import', 'tsx', 'server.ts'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        AUTH_SECRET: crypto.randomBytes(32).toString('hex'),
        DATABASE_URL: 'postgresql://finance_admin:HiddenPwd123@127.0.0.1:1/finance_prod',
        PORT: '0',
      },
      timeout: 15_000,
      encoding: 'utf8',
    });
    assert.notEqual(child.status, 0, 'Production server entrypoint must exit non-zero on DB connection failure');
    assert.equal(
      (child.stderr + child.stdout).includes('HiddenPwd123'),
      false,
      'Process logs must not leak DATABASE_URL password'
    );
  });

  it('3. Production never silently falls back to PGlite when DATABASE_URL is missing or invalid', async () => {
    let pgliteCalled = false;
    const guardPglite = () => {
      pgliteCalled = true;
      throw new Error('PGlite must never be called silently in production');
    };

    // Case A: Missing DATABASE_URL in production
    await assert.rejects(
      () =>
        initDb({
          envMap: { NODE_ENV: 'production' },
          createPglite: guardPglite,
        }),
      (err: any) => {
        assert.ok(err instanceof DatabaseInitializationError);
        assert.equal(err.code, 'PRODUCTION_DATABASE_REQUIRED');
        return true;
      }
    );

    // Case B: Invalid non-PostgreSQL DATABASE_URL in production
    await assert.rejects(
      () =>
        initDb({
          envMap: {
            NODE_ENV: 'production',
            DATABASE_URL: 'mysql://user:pass@localhost:3306/finance',
          },
          createPglite: guardPglite,
        }),
      (err: any) => {
        assert.ok(err instanceof DatabaseInitializationError);
        assert.equal(err.code, 'INVALID_DATABASE_URL');
        return true;
      }
    );

    assert.equal(pgliteCalled, false, 'PGlite must never be initialized silently in production');
  });

  it('4. Development fallback to persistent local PGlite remains compatible when remote DB is unreachable', async () => {
    const devIsolatedDir = makeTempDir('pft-dev-fallback-');
    let poolEnded = false;

    try {
      await initDb({
        envMap: {
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://devuser:devpass@127.0.0.1:59999/dev_finance',
        },
        dataDir: devIsolatedDir,
        createPgPool: () =>
          ({
            connect: async () => {
              throw new Error('connect ECONNREFUSED 127.0.0.1:59999');
            },
            end: async () => {
              poolEnded = true;
            },
          }) as any,
      });

      assert.equal(poolEnded, true, 'Failed dev pool should be cleaned up');
      assert.equal(isDatabaseConnected(), true, 'Development fallback should initialize PGlite');
      assert.equal(getActiveDatabaseBackend(), 'pglite');
      assert.equal(
        fs.existsSync(path.join(devIsolatedDir, 'PG_VERSION')),
        true,
        'Local PGlite should persist inside the isolated dev directory'
      );
    } finally {
      await closeDb();
      removeTempDir(devIsolatedDir);
    }
  });

  it('5. Migration failure prevents HTTP server startup and closes DB cleanly', async () => {
    const sequence: string[] = [];

    await assert.rejects(
      () =>
        startServer({
          port: 0,
          host: '127.0.0.1',
          skipFrontend: true,
          startSipScheduler: false,
          registerSignalHandlers: false,
          initDbFn: async () => {
            sequence.push('initDb');
          },
          runMigrationsFn: async () => {
            sequence.push('runMigrations');
            throw new Error('Simulated migration constraint violation');
          },
          closeDbFn: async () => {
            sequence.push('closeDb');
          },
        }),
      /Simulated migration constraint violation/
    );

    assert.deepEqual(
      sequence,
      ['initDb', 'runMigrations', 'closeDb'],
      'Server must init DB first, run migrations before listening, abort on migration error, and close DB'
    );
  });

  it('6. Successful DB initialization and migrations allow HTTP server startup and report ready', async () => {
    const sequence: string[] = [];

    const server = await startServer({
      port: 0,
      host: '127.0.0.1',
      skipFrontend: true,
      startSipScheduler: false,
      registerSignalHandlers: false,
      initDbFn: async () => {
        sequence.push('initDb');
      },
      runMigrationsFn: async () => {
        sequence.push('runMigrations');
      },
      closeDbFn: async () => {
        sequence.push('closeDb');
      },
    });

    try {
      assert.deepEqual(sequence, ['initDb', 'runMigrations']);
      const addr = server.address() as AddressInfo;
      assert.ok(addr && addr.port > 0, 'HTTP server must be listening after migrations complete');

      const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
      assert.equal(res.status, 200);
      const body: any = await res.json();
      assert.equal(body.status, 'ok');
      assert.equal(body.ready, true);
      assert.equal(body.dbReady, true);
      assert.deepEqual(body.checks, {
        database: 'ready',
        migrations: 'ready',
        application: 'ready',
      });
    } finally {
      await closeServer(server);
    }
  });

  it('7. Default API body-size limits reject oversized payloads with HTTP 413', async () => {
    const app = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
      }),
    });

    const { server, baseUrl } = await listenEphemeral(app);
    try {
      // Build ~1.5 MB JSON payload (exceeds 1 MB conservative default limit)
      const oversizedPayload = JSON.stringify({
        email: 'user@example.com',
        password: 'ValidPassword123!',
        padding: 'x'.repeat(1_500_000),
      });

      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: oversizedPayload,
      });
      assert.equal(loginRes.status, 413, 'Standard auth route must reject >1MB JSON payload');
      const loginBody: any = await loginRes.json();
      assert.equal(loginBody.success, false);
      assert.match(loginBody.error, /size limit/i);

      // Standard non-preview import commit route must also enforce default 1MB limit
      const commitRes = await fetch(`${baseUrl}/api/import/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: oversizedPayload,
      });
      assert.equal(commitRes.status, 413, 'Import commit route must enforce default 1MB body limit');
    } finally {
      await closeServer(server);
    }
  });

  it('8. Explicitly supported import/backup preview payloads larger than default limit still work', async () => {
    const isolatedDbDir = makeTempDir('pft-import-limit-');
    let server: Server | null = null;

    try {
      await initDb({
        envMap: { NODE_ENV: 'development' },
        dataDir: isolatedDbDir,
      });
      await runMigrations();

      const registered = await AuthService.register({
        name: 'Import Limit Tester',
        email: `import-limit-${Date.now()}@example.com`,
        password: 'StrongPassword123!',
      });

      const app = createApp({
        getReadinessState: () => ({
          databaseConnected: true,
          migrationsCompleted: true,
          applicationReady: true,
        }),
      });
      const started = await listenEphemeral(app);
      server = started.server;

      // Construct a real full backup payload > 1.3 MB (larger than 1MB default, well within 50MB import limit)
      const { ImportExportService } = await import('../backend/src/services/import-export.service.ts');
      const baseBackup = await ImportExportService.exportFullBackup(registered.user.id);
      baseBackup.accounts = [
        {
          name: 'Primary Bank',
          type: 'BANK',
          institution: 'HDFC',
          openingBalance: '100000.00',
          currency: 'INR',
          isActive: true,
        } as any,
      ];
      baseBackup.transactions = Array.from({ length: 4500 }, (_, i) => ({
        date: '2025-04-15T10:00:00.000Z',
        type: 'EXPENSE',
        amount: String(100 + (i % 50)),
        accountName: 'Primary Bank',
        categoryName: 'Groceries',
        description: `Backup Transaction Row #${i} - ${'A'.repeat(180)}`,
        notes: 'Valid backup payload verification',
      })) as any;

      const requestBody = JSON.stringify({
        format: 'JSON',
        rawData: JSON.stringify(baseBackup),
      });
      assert.ok(
        Buffer.byteLength(requestBody, 'utf8') > 1_200_000,
        'Test backup payload must exceed the 1MB default API body limit'
      );

      const { verifyToken } = await import('../backend/src/utils/auth.ts');
      const { generateAuthenticatedCsrfToken } = await import('../backend/src/utils/csrf.ts');
      const registeredPayload = verifyToken(registered.token);
      assert.ok(registeredPayload?.jti);
      const sessCsrf = generateAuthenticatedCsrfToken(registeredPayload.jti);

      const previewRes = await fetch(`${started.baseUrl}/api/import/preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: started.baseUrl,
          Cookie: `pft_session=${registered.token}; pft_csrf=${sessCsrf}`,
          'X-CSRF-Token': sessCsrf,
        },
        body: requestBody,
      });

      assert.equal(
        previewRes.status,
        200,
        'POST /api/import/preview must accept >1MB backup payload under explicit import limit'
      );
      const previewJson: any = await previewRes.json();
      assert.equal(previewJson.success, true);
      assert.ok(previewJson.data?.previewId, 'Import preview must return a valid previewId');
    } finally {
      if (server) await closeServer(server);
      await closeDb();
      removeTempDir(isolatedDbDir);
    }
  });

  it('9. Health endpoint distinguishes readiness states and never reports ready or leaks secrets on failure', async () => {
    let state: HealthReadinessState = {
      databaseConnected: false,
      migrationsCompleted: false,
      applicationReady: false,
    };

    const rejectedPromise = Promise.reject(
      new Error('FATAL: password authentication failed for postgresql://admin:TopSecret99@db/prod')
    );
    // Attach no-op catch so Node does not emit unhandledRejection warning during test setup
    rejectedPromise.catch(() => {});

    const app = createApp({
      dbReadyPromise: rejectedPromise,
      getReadinessState: () => state,
    });

    const { server, baseUrl } = await listenEphemeral(app);
    try {
      // Case A: Database not connected
      const resA = await fetch(`${baseUrl}/api/health`);
      assert.equal(resA.status, 503);
      const bodyA: any = await resA.json();
      assert.equal(bodyA.status, 'not_ready');
      assert.equal(bodyA.ready, false);
      assert.equal(bodyA.dbReady, false);
      assert.deepEqual(bodyA.checks, {
        database: 'unavailable',
        migrations: 'pending',
        application: 'starting',
      });
      assert.equal(JSON.stringify(bodyA).includes('TopSecret99'), false);

      // Case B: Database connected, migrations failed/incomplete
      state = { databaseConnected: true, migrationsCompleted: false, applicationReady: false };
      const resB = await fetch(`${baseUrl}/api/health`);
      assert.equal(resB.status, 503);
      const bodyB: any = await resB.json();
      assert.equal(bodyB.ready, false);
      assert.equal(bodyB.dbReady, false);
      assert.deepEqual(bodyB.checks, {
        database: 'ready',
        migrations: 'pending',
        application: 'starting',
      });

      // Case C: DB + migrations ready, application not yet ready
      state = { databaseConnected: true, migrationsCompleted: true, applicationReady: false };
      const resC = await fetch(`${baseUrl}/api/health`);
      assert.equal(resC.status, 503);
      const bodyC: any = await resC.json();
      assert.equal(bodyC.ready, false);
      assert.equal(bodyC.dbReady, true);
      assert.deepEqual(bodyC.checks, {
        database: 'ready',
        migrations: 'ready',
        application: 'starting',
      });

      // Operational API route must fail closed with 503 without exposing DB credentials/errors
      const apiRes = await fetch(`${baseUrl}/api/accounts`);
      assert.equal(apiRes.status, 503);
      const apiText = await apiRes.text();
      assert.equal(apiText.includes('TopSecret99'), false);
      assert.equal(apiText.includes('postgresql://'), false);

      // Case D: Fully ready
      state = { databaseConnected: true, migrationsCompleted: true, applicationReady: true };
      const resD = await fetch(`${baseUrl}/api/health`);
      assert.equal(resD.status, 200);
      const bodyD: any = await resD.json();
      assert.equal(bodyD.status, 'ok');
      assert.equal(bodyD.ready, true);
      assert.equal(bodyD.dbReady, true);
      assert.deepEqual(bodyD.checks, {
        database: 'ready',
        migrations: 'ready',
        application: 'ready',
      });
    } finally {
      await closeServer(server);
    }
  });

  it('10. Proxy IP handling follows configured trusted-proxy policy and rejects blind wildcard trust', async () => {
    // Reject blindly permissive proxy configs
    assert.throws(() => parseTrustProxyConfig('true'), /Unsafe TRUST_PROXY/i);
    assert.throws(() => parseTrustProxyConfig('*'), /Unsafe TRUST_PROXY/i);
    assert.throws(() => parseTrustProxyConfig('all'), /Unsafe TRUST_PROXY/i);
    assert.throws(() => parseTrustProxyConfig('loopback, *'), /Unsafe TRUST_PROXY/i);
    assert.throws(
      () =>
        createApp({
          trustProxy: true as any,
          isDbReady: () => true,
        }),
      /Unsafe trustProxy/i
    );

    assert.equal(parseTrustProxyConfig(undefined), false);
    assert.equal(parseTrustProxyConfig('TRUST_PROXY'), false);
    assert.equal(parseTrustProxyConfig('false'), false);
    assert.equal(parseTrustProxyConfig('0'), false);
    assert.equal(parseTrustProxyConfig('1'), 1);
    assert.equal(parseTrustProxyConfig('loopback'), 'loopback');
    assert.deepEqual(parseTrustProxyConfig('loopback, 10.0.0.0/8'), ['loopback', '10.0.0.0/8']);

    // Verify sanitizeDatabaseErrorMessage strips embedded credentials
    const sanitized = sanitizeDatabaseErrorMessage(
      new Error('Failed connecting to postgres://alice:MyPass123@db.local:5432/app')
    );
    assert.equal(sanitized.includes('MyPass123'), false);
    assert.match(sanitized, /postgres:\/\/\*\*\*:\*\*\*@db\.local:5432\/app/);

    // Policy A: trustProxy = false (default direct/local mode) ignores spoofed X-Forwarded-For
    const directApp = express();
    directApp.set('trust proxy', parseTrustProxyConfig('false'));
    directApp.use(express.json());
    const directLimiter = createLoginRateLimiter({
      prefix: 'p11b13-direct',
      ipMaxRequests: 2,
      emailMaxRequests: 100,
      ipEmailMaxRequests: 100,
    });
    directApp.post('/probe', directLimiter, (req, res) => {
      res.json({ ip: getClientIp(req) });
    });

    const direct = await listenEphemeral(directApp);
    try {
      const r1 = await fetch(`${direct.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.10' },
        body: JSON.stringify({ email: 'a@example.com' }),
      });
      const r2 = await fetch(`${direct.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.11' },
        body: JSON.stringify({ email: 'b@example.com' }),
      });
      const r3 = await fetch(`${direct.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.12' },
        body: JSON.stringify({ email: 'c@example.com' }),
      });

      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      const b1: any = await r1.json();
      assert.equal(
        b1.ip.includes('203.0.113.10'),
        false,
        'When trust proxy is false, spoofed X-Forwarded-For must be ignored'
      );
      assert.equal(
        r3.status,
        429,
        'Rotating spoofed X-Forwarded-For must NOT bypass IP rate limiting when trust proxy is false'
      );
    } finally {
      await closeServer(direct.server);
    }

    // Policy B: trustProxy = 1 (single trusted reverse proxy hop) trusts ONLY the rightmost proxy-appended IP
    const proxyApp = express();
    proxyApp.set('trust proxy', parseTrustProxyConfig('1'));
    proxyApp.use(express.json());
    const proxyLimiter = createLoginRateLimiter({
      prefix: 'p11b13-proxy1',
      ipMaxRequests: 2,
      emailMaxRequests: 100,
      ipEmailMaxRequests: 100,
    });
    proxyApp.post('/probe', proxyLimiter, (req, res) => {
      res.json({ ip: getClientIp(req) });
    });

    const proxied = await listenEphemeral(proxyApp);
    try {
      // Attacker rotates leftmost spoofed IP while single reverse proxy appends real client IP 198.51.100.20
      const p1 = await fetch(`${proxied.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.1.1.1, 198.51.100.20' },
        body: JSON.stringify({ email: 'u1@example.com' }),
      });
      const p2 = await fetch(`${proxied.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.2.2.2, 198.51.100.20' },
        body: JSON.stringify({ email: 'u2@example.com' }),
      });
      const p3 = await fetch(`${proxied.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.3.3.3, 198.51.100.20' },
        body: JSON.stringify({ email: 'u3@example.com' }),
      });

      assert.equal(p1.status, 200);
      assert.equal(p2.status, 200);
      const pb1: any = await p1.json();
      assert.equal(pb1.ip, '198.51.100.20', 'With trust proxy=1, Express must use rightmost proxy-appended client IP');
      assert.equal(
        p3.status,
        429,
        'Rotating leftmost spoofed X-Forwarded-For IP must NOT bypass rate limit under trust proxy=1'
      );

      // A genuinely distinct client IP appended by the reverse proxy gets its own independent bucket
      const otherClient = await fetch(`${proxied.baseUrl}/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.99' },
        body: JSON.stringify({ email: 'legit@example.com' }),
      });
      assert.equal(otherClient.status, 200);
      const otherBody: any = await otherClient.json();
      assert.equal(otherBody.ip, '198.51.100.99');
    } finally {
      await closeServer(proxied.server);
    }
  });
});

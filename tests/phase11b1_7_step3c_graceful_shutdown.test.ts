import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PoolConfig } from 'pg';
import {
  parseProcessShutdownConfig,
  PROCESS_SHUTDOWN_DEFAULTS,
  PROCESS_SHUTDOWN_LIMITS,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import { initDb, closeDb } from '../backend/src/db/index.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { SIPSchedulerService } from '../backend/src/services/sip-scheduler.service.ts';
import { ShutdownCoordinator } from '../backend/src/lifecycle/shutdown-coordinator.ts';
import { startServer } from '../backend/src/server.ts';

function listenServer(server: http.Server): Promise<{ port: number; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected TCP address'));
        return;
      }
      resolve({ port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function makeHttpRequest(
  url: string,
  agent?: http.Agent
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({ statusCode: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject);
  });
}

describe('Phase 11B.1.7 Step 3C — Graceful Shutdown & Process Safety', () => {
  afterEach(async () => {
    SIPSchedulerService.stop();
    SIPSchedulerService.resetShutdownState();
    await closeDb();
  });

  describe('1. SHUTDOWN_TIMEOUT_MS environment configuration validation', () => {
    test('provides documented defaults, accepts valid range, and fails fast on invalid values', () => {
      assert.equal(PROCESS_SHUTDOWN_DEFAULTS.timeoutMillis, 15_000);
      assert.deepEqual(PROCESS_SHUTDOWN_LIMITS.timeoutMillis, { min: 1_000, max: 120_000 });

      // Default when unset or container placeholder
      assert.equal(parseProcessShutdownConfig({}).timeoutMillis, 15_000);
      assert.equal(
        parseProcessShutdownConfig({ SHUTDOWN_TIMEOUT_MS: 'SHUTDOWN_TIMEOUT_MS' }).timeoutMillis,
        15_000
      );

      // Valid overrides at boundaries
      assert.equal(parseProcessShutdownConfig({ SHUTDOWN_TIMEOUT_MS: '1000' }).timeoutMillis, 1_000);
      assert.equal(parseProcessShutdownConfig({ SHUTDOWN_TIMEOUT_MS: '30000' }).timeoutMillis, 30_000);
      assert.equal(
        parseProcessShutdownConfig({ SHUTDOWN_TIMEOUT_MS: '120000' }).timeoutMillis,
        120_000
      );

      // Invalid values must throw
      for (const bad of ['', '   ', '0', '-5000', '999', '120001', '15.5', '15s', 'abc']) {
        assert.throws(
          () => parseProcessShutdownConfig({ SHUTDOWN_TIMEOUT_MS: bad }),
          /Invalid SHUTDOWN_TIMEOUT_MS configuration/,
          `Expected SHUTDOWN_TIMEOUT_MS="${bad}" to be rejected`
        );
      }

      // Enforced during validateProductionSecurityEnv
      assert.throws(
        () => validateProductionSecurityEnv({ NODE_ENV: 'development', SHUTDOWN_TIMEOUT_MS: '0' }),
        /Invalid SHUTDOWN_TIMEOUT_MS configuration/
      );
    });
  });

  describe('2. Re-entrant Shutdown Coordinator & Strict Ordering', () => {
    test('concurrent SIGTERM/SIGINT signals execute shutdown once, reuse the same Promise, and preserve first reason', async () => {
      const fakeProcess = new EventEmitter();
      const events: string[] = [];
      const exitCodes: number[] = [];
      let dbCloseCalls = 0;
      let httpCloseCalls = 0;
      let schedulerWaitCalls = 0;

      const mockServer = {
        listening: true,
        close(cb?: (err?: Error) => void) {
          httpCloseCalls += 1;
          events.push('http_close_start');
          setTimeout(() => {
            events.push('http_close_done');
            cb?.();
          }, 40);
          return this as any;
        },
        closeIdleConnections() {
          events.push('http_close_idle');
        },
      };

      const coordinator = new ShutdownCoordinator({
        server: mockServer,
        onMarkNotReady: () => events.push('mark_not_ready'),
        stopFutureSchedulerWork: () => events.push('sip_stop_future'),
        waitForActiveSchedulerWork: async () => {
          schedulerWaitCalls += 1;
          events.push('sip_wait_start');
          await new Promise((r) => setTimeout(r, 30));
          events.push('sip_wait_done');
          return { completed: true, timedOut: false };
        },
        closeDb: async () => {
          dbCloseCalls += 1;
          events.push('db_close_start');
          await new Promise((r) => setTimeout(r, 20));
          events.push('db_close_done');
        },
        shutdownTimeoutMs: 2_000,
        onExit: (code) => exitCodes.push(code),
        logger: { info: () => {}, error: () => {} },
      });

      coordinator.registerProcessHandlers(fakeProcess);

      // Fire concurrent SIGTERM and SIGINT signals + direct repeated shutdown() calls
      fakeProcess.emit('SIGTERM');
      fakeProcess.emit('SIGINT');
      const p1 = coordinator.shutdown('SIGINT');
      const p2 = coordinator.shutdown('SIGTERM');
      assert.strictEqual(p1, p2, 'Repeated shutdown calls must reuse the exact same Promise');

      const result = await p1;
      assert.equal(result.reason, 'SIGTERM', 'First shutdown reason must be preserved');
      assert.equal(result.exitCode, 0);
      assert.equal(result.timedOut, false);
      assert.equal(result.httpClosed, true);
      assert.equal(result.schedulerDrained, true);
      assert.equal(result.dbClosed, true);

      assert.equal(httpCloseCalls, 1);
      assert.equal(schedulerWaitCalls, 1);
      assert.equal(dbCloseCalls, 1);
      assert.deepEqual(exitCodes, [0]);

      // Verify strict ordering: mark not ready + stop future SIP -> HTTP drain -> SIP active wait -> DB close
      assert.ok(events.indexOf('mark_not_ready') < events.indexOf('http_close_start'));
      assert.ok(events.indexOf('sip_stop_future') < events.indexOf('http_close_start'));
      assert.ok(events.indexOf('http_close_done') < events.indexOf('sip_wait_start'));
      assert.ok(events.indexOf('sip_wait_done') < events.indexOf('db_close_start'));
      assert.ok(events.indexOf('db_close_done') === events.length - 1);
    });

    test('database cleanup still runs when HTTP close or SIP scheduler drain fails', async () => {
      let dbCloseCalls = 0;
      const exitCodes: number[] = [];
      const errorLogs: string[] = [];

      const failingServer = {
        listening: true,
        close(cb?: (err?: Error) => void) {
          cb?.(new Error('HTTP close failed on postgresql://user:TopSecret123@db.internal:5432/prod'));
          return this as any;
        },
      };

      const coordinator = new ShutdownCoordinator({
        server: failingServer,
        waitForActiveSchedulerWork: async () => {
          throw new Error('Scheduler wait failed with token=SecretToken999');
        },
        closeDb: async () => {
          dbCloseCalls += 1;
        },
        shutdownTimeoutMs: 2_000,
        onExit: (code) => exitCodes.push(code),
        logger: {
          info: () => {},
          error: (msg) => errorLogs.push(msg),
        },
      });

      const result = await coordinator.shutdown('SIGTERM');
      assert.equal(dbCloseCalls, 1, 'Database cleanup must still execute after earlier cleanup errors');
      assert.equal(result.dbClosed, true);
      assert.equal(result.httpClosed, false);
      assert.equal(result.schedulerDrained, false);
      assert.equal(result.exitCode, 1);
      assert.deepEqual(exitCodes, [1]);

      // Verify sanitized logging
      assert.ok(errorLogs.every((l) => !l.includes('TopSecret123') && !l.includes('SecretToken999')));
    });
  });

  describe('3. Real HTTP Server Graceful Draining, Keep-Alive & Hard Deadline', () => {
    test('stops accepting new connections, closes idle keep-alive sockets, and lets active HTTP request finish', async () => {
      let releaseSlowRequest!: () => void;
      let slowRequestStarted!: () => void;
      const slowStartedPromise = new Promise<void>((r) => {
        slowRequestStarted = r;
      });
      const events: string[] = [];

      const server = http.createServer((req, res) => {
        if (req.url === '/fast') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('fast-ok');
          return;
        }
        if (req.url === '/slow') {
          slowRequestStarted();
          new Promise<void>((resolve) => {
            releaseSlowRequest = resolve;
          }).then(() => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('slow-completed');
          });
          return;
        }
        res.writeHead(404);
        res.end('not-found');
      });

      const { baseUrl } = await listenServer(server);
      const idleAgent = new http.Agent({ keepAlive: true, maxSockets: 2 });
      const activeAgent = new http.Agent({ keepAlive: true, maxSockets: 2 });

      try {
        // 1. Open an idle keep-alive socket first (would stall naive server.close() without closeIdleConnections)
        const fastRes = await makeHttpRequest(`${baseUrl}/fast`, idleAgent);
        assert.equal(fastRes.statusCode, 200);
        assert.equal(fastRes.body, 'fast-ok');

        // 2. Start an in-flight slow request on a second keep-alive socket
        const slowReqPromise = makeHttpRequest(`${baseUrl}/slow`, activeAgent);
        await slowStartedPromise;

        const exitCodes: number[] = [];
        const coordinator = new ShutdownCoordinator({
          server,
          closeDb: async () => {
            events.push('db_closed');
          },
          shutdownTimeoutMs: 3_000,
          onExit: (code) => exitCodes.push(code),
          logger: { info: () => {}, error: () => {} },
        });

        // 3. Initiate graceful shutdown while slow request is active and idle socket is open
        const shutdownPromise = coordinator.shutdown('SIGTERM');

        // Give server.close() a tick to stop listening
        await new Promise((r) => setTimeout(r, 25));

        // 4. New connections must be refused once shutdown began
        await assert.rejects(
          () => makeHttpRequest(`${baseUrl}/fast`),
          (err: any) => err && (err.code === 'ECONNREFUSED' || err.code === 'ECONNRESET')
        );

        // 5. DB must NOT be closed yet while active HTTP request is still in-flight
        assert.deepEqual(events, []);

        // 6. Complete the active HTTP request cleanly
        releaseSlowRequest();
        const slowRes = await slowReqPromise;
        assert.equal(slowRes.statusCode, 200);
        assert.equal(slowRes.body, 'slow-completed');

        // 7. Shutdown now finishes cleanly with exit 0 and DB closed after HTTP drain
        const result = await shutdownPromise;
        assert.equal(result.exitCode, 0);
        assert.equal(result.timedOut, false);
        assert.equal(result.httpClosed, true);
        assert.equal(result.dbClosed, true);
        assert.deepEqual(events, ['db_closed']);
        assert.deepEqual(exitCodes, [0]);
      } finally {
        idleAgent.destroy();
        activeAgent.destroy();
        if (server.listening) {
          server.closeAllConnections?.();
          await new Promise<void>((r) => server.close(() => r()));
        }
      }
    });

    test('hard SHUTDOWN_TIMEOUT_MS deadline forces bounded non-zero termination on hung HTTP request', async () => {
      let hungStarted!: () => void;
      const hungStartedPromise = new Promise<void>((r) => {
        hungStarted = r;
      });

      const server = http.createServer((_req, _res) => {
        // Intentionally never responds to simulate hung in-flight request
        hungStarted();
      });

      const { baseUrl } = await listenServer(server);
      const clientReq = http.get(`${baseUrl}/hang`);
      clientReq.on('error', () => {
        // Expected socket reset when hard deadline force-closes connections
      });

      await hungStartedPromise;

      const exitCodes: number[] = [];
      const errorLogs: string[] = [];
      const coordinator = new ShutdownCoordinator({
        server,
        closeDb: async () => {},
        shutdownTimeoutMs: 120,
        onExit: (code) => exitCodes.push(code),
        logger: { info: () => {}, error: (m) => errorLogs.push(m) },
      });

      const startedAt = Date.now();
      const result = await coordinator.shutdown('SIGTERM');
      const elapsedMs = Date.now() - startedAt;

      assert.equal(result.timedOut, true);
      assert.equal(result.exitCode, 1);
      assert.deepEqual(exitCodes, [1]);
      assert.ok(elapsedMs >= 100 && elapsedMs < 1_000, `Expected bounded hard deadline (~120ms), got ${elapsedMs}ms`);
      assert.ok(errorLogs.some((m) => m.includes('Hard shutdown deadline')));

      clientReq.destroy();
    });
  });

  describe('4. SIP Scheduler Graceful Lifecycle & Active-Cycle Waiting', () => {
    test('stops future cycles, awaits an active SIP cycle cleanly, refuses new cycles during shutdown, and closes DB afterward', async () => {
      const origFindDue = SIPService.findDueSIPsForScheduler;
      let cycleEntered!: () => void;
      const cycleEnteredPromise = new Promise<void>((r) => {
        cycleEntered = r;
      });
      let releaseCycle!: () => void;
      let discoveryCalls = 0;
      const events: string[] = [];

      try {
        // Stub discovery only to deterministically hold an active SIP cycle in flight
        (SIPService as any).findDueSIPsForScheduler = async () => {
          discoveryCalls += 1;
          events.push('sip_cycle_started');
          cycleEntered();
          await new Promise<void>((resolve) => {
            releaseCycle = resolve;
          });
          events.push('sip_cycle_finished');
          return [];
        };

        SIPSchedulerService.resetShutdownState();
        // Start scheduler (also queues startupImmediate and periodic timer)
        const started = SIPSchedulerService.start();
        assert.equal(started, true);
        assert.equal(SIPSchedulerService.isSchedulerRunning(), true);

        // Wait until the active cycle is running
        await cycleEnteredPromise;
        assert.equal(SIPSchedulerService.isCycleActive(), true);
        assert.equal(discoveryCalls, 1);

        const exitCodes: number[] = [];
        const coordinator = new ShutdownCoordinator({
          stopFutureSchedulerWork: () => {
            events.push('sip_begin_shutdown');
            SIPSchedulerService.beginShutdown();
          },
          waitForActiveSchedulerWork: async (remainingMs) => {
            events.push('sip_awaiting_active');
            return await SIPSchedulerService.waitForActiveCycle(remainingMs);
          },
          closeDb: async () => {
            events.push('db_closed');
          },
          shutdownTimeoutMs: 2_000,
          onExit: (code) => exitCodes.push(code),
          logger: { info: () => {}, error: () => {} },
        });

        const shutdownPromise = coordinator.shutdown('SIGTERM');

        // Give coordinator a tick to stop future cycles and begin waiting
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(SIPSchedulerService.isSchedulerRunning(), false);
        assert.equal(SIPSchedulerService.isShuttingDown(), true);

        // Attempt to start a new SIP cycle during shutdown -> must be refused without calling discovery
        const skippedDuringShutdown = await SIPSchedulerService.runCycle();
        assert.equal(skippedDuringShutdown.cycleId, 'skipped');
        assert.equal(discoveryCalls, 1, 'No new SIP cycle may start during shutdown');

        // Database must NOT be closed while active SIP cycle is still running
        assert.equal(events.includes('db_closed'), false);

        // Complete the active SIP cycle cleanly
        releaseCycle();
        const result = await shutdownPromise;

        assert.equal(result.exitCode, 0);
        assert.equal(result.schedulerDrained, true);
        assert.equal(result.dbClosed, true);
        assert.deepEqual(exitCodes, [0]);
        assert.equal(SIPSchedulerService.isCycleActive(), false);
        assert.ok(events.indexOf('sip_cycle_finished') < events.indexOf('db_closed'));
      } finally {
        (SIPService as any).findDueSIPsForScheduler = origFindDue;
        SIPSchedulerService.stop();
        SIPSchedulerService.resetShutdownState();
      }
    });
  });

  describe('5. Process Error Handling (uncaughtException & unhandledRejection)', () => {
    test('uncaughtException initiates fatal shutdown (exit 1), sanitizes secrets, prevents recursive shutdown, and does not resume', async () => {
      const fakeProcess = new EventEmitter();
      const exitCodes: number[] = [];
      const errorLogs: string[] = [];
      let closeDbCalls = 0;

      const coordinator = new ShutdownCoordinator({
        closeDb: async () => {
          closeDbCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
        },
        shutdownTimeoutMs: 2_000,
        onExit: (code) => exitCodes.push(code),
        logger: {
          info: () => {},
          error: (m) => errorLogs.push(m),
        },
      });

      coordinator.registerProcessHandlers(fakeProcess);

      fakeProcess.emit(
        'uncaughtException',
        new Error('Crash talking to postgresql://app:SuperSecretPwd@db.prod:5432/app Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123456')
      );
      // Secondary recursive uncaughtException while shutdown is already in progress must NOT duplicate cleanup
      fakeProcess.emit('uncaughtException', new Error('Secondary exception during shutdown'));

      assert.equal(coordinator.isShuttingDown(), true);
      const result = await coordinator.shutdown('manual');

      assert.equal(result.reason, 'uncaughtException');
      assert.equal(result.exitCode, 1);
      assert.equal(closeDbCalls, 1, 'Recursive uncaught exceptions must not duplicate cleanup');
      assert.deepEqual(exitCodes, [1]);
      assert.ok(errorLogs.length > 0);
      assert.ok(
        errorLogs.every(
          (l) => !l.includes('SuperSecretPwd') && !l.includes('eyJhbGciOiJIUzI1NiJ9')
        ),
        'Process error logs must never expose DB credentials or JWTs'
      );
      // Process handlers detached after shutdown
      assert.equal(fakeProcess.listenerCount('uncaughtException'), 0);
      assert.equal(fakeProcess.listenerCount('SIGTERM'), 0);
    });

    test('unhandledRejection follows documented fatal-shutdown policy (exit 1) with sanitized logging', async () => {
      const fakeProcess = new EventEmitter();
      const exitCodes: number[] = [];
      const errorLogs: string[] = [];
      let closeDbCalls = 0;

      const coordinator = new ShutdownCoordinator({
        closeDb: async () => {
          closeDbCalls += 1;
        },
        shutdownTimeoutMs: 2_000,
        onExit: (code) => exitCodes.push(code),
        logger: {
          info: () => {},
          error: (m) => errorLogs.push(m),
        },
      });

      coordinator.registerProcessHandlers(fakeProcess);

      fakeProcess.emit(
        'unhandledRejection',
        new Error('Rejected promise with password=MySecretPass999 and x-csrf-token=anon.abc')
      );
      const result = await coordinator.shutdown('manual');

      assert.equal(result.reason, 'unhandledRejection');
      assert.equal(result.exitCode, 1);
      assert.equal(closeDbCalls, 1);
      assert.deepEqual(exitCodes, [1]);
      assert.ok(errorLogs.some((l) => l.includes('Unhandled promise rejection')));
      assert.ok(
        errorLogs.every((l) => !l.includes('MySecretPass999')),
        'Unhandled rejection logs must sanitize secrets'
      );
    });
  });

  describe('6. Startup Failure Cleanup (startServer)', () => {
    test('closes all partially initialized resources (DB, Vite, HTTP server) without masking original error', async () => {
      // Case A: DB + Vite initialized, then HTTP listen fails (EADDRINUSE) -> closes Vite & DB, preserves original error
      const blocker = http.createServer();
      const { port: occupiedPort } = await listenServer(blocker);

      let viteClosed = false;
      let dbClosed = false;
      try {
        await assert.rejects(
          () =>
            startServer({
              port: occupiedPort,
              host: '127.0.0.1',
              isProduction: false,
              skipFrontend: false,
              startSipScheduler: false,
              registerSignalHandlers: false,
              initDbFn: async () => {},
              runMigrationsFn: async () => {},
              closeDbFn: async () => {
                dbClosed = true;
                throw new Error('secondary db close error must not mask original startup error');
              },
              loadViteFn: async () => ({
                createServer: (async () => ({
                  middlewares: (_req: any, _res: any, next: any) => next(),
                  close: async () => {
                    viteClosed = true;
                  },
                })) as any,
              }),
            }),
          (err: any) => {
            assert.equal(err?.code, 'EADDRINUSE', 'Original listen error must be preserved');
            return true;
          }
        );

        assert.equal(viteClosed, true, 'Partially initialized Vite server must be closed on startup failure');
        assert.equal(dbClosed, true, 'Partially initialized database must be closed on startup failure');
      } finally {
        await new Promise<void>((r) => blocker.close(() => r()));
      }

      // Case B: DB + HTTP server initialized, then SIP scheduler start throws -> closes HTTP server & DB, preserves original error
      let dbClosedB = false;
      await assert.rejects(
        () =>
          startServer({
            port: 0,
            host: '127.0.0.1',
            skipFrontend: true,
            startSipScheduler: true,
            registerSignalHandlers: false,
            initDbFn: async () => {},
            runMigrationsFn: async () => {},
            closeDbFn: async () => {
              dbClosedB = true;
            },
            startSipSchedulerFn: () => {
              throw new Error('ORIGINAL_SCHEDULER_BOOT_FAILURE');
            },
          }),
        /ORIGINAL_SCHEDULER_BOOT_FAILURE/
      );
      assert.equal(dbClosedB, true, 'Database must be closed when scheduler boot fails after HTTP bind');
    });
  });

  describe('7. PostgreSQL Pool & PGlite Idempotent Cleanup Compatibility', () => {
    test('closeDb() is single-flight idempotent for both PostgreSQL Pool and real PGlite', async () => {
      // Part A: PostgreSQL mock Pool — concurrent and repeated closeDb() calls pool.end() exactly once
      let poolEndCalls = 0;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (_cfg: PoolConfig) => {
          const mockPool = Object.assign(new EventEmitter(), {
            connect: async () => ({
              query: async () => ({ rows: [{ '?column?': 1 }] }),
              release: () => {},
            }),
            query: async () => ({ rows: [{ '?column?': 1 }] }),
            end: async () => {
              poolEndCalls += 1;
              await new Promise((r) => setTimeout(r, 25));
            },
          });
          return mockPool as any;
        },
      });

      await Promise.all([closeDb(), closeDb(), closeDb()]);
      await closeDb();
      assert.equal(poolEndCalls, 1, 'PostgreSQL pool.end() must be called exactly once');

      // Part B: Real PGlite — concurrent and repeated closeDb() closes cleanly once
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c-pglite-'));
      let pgliteCloseCalls = 0;
      try {
        const { PGlite } = await import('@electric-sql/pglite');
        await initDb({
          dataDir: tmpDir,
          createPglite: (dir) => {
            const real = new PGlite(dir);
            const origClose = real.close.bind(real);
            (real as any).close = async () => {
              pgliteCloseCalls += 1;
              return await origClose();
            };
            return real;
          },
        });

        await Promise.all([closeDb(), closeDb()]);
        await closeDb();
        assert.equal(pgliteCloseCalls, 1, 'Real PGlite close() must be called exactly once');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('8. Real Child-Process OS SIGTERM Integration (PGlite + Real HTTP Server)', () => {
    test('spawned server process handles real OS SIGTERM gracefully and exits with code 0', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c-proc-'));
      const script = `
        import { startServer } from './backend/src/server.ts';
        const server = await startServer({
          port: 0,
          host: '127.0.0.1',
          skipFrontend: true,
          startSipScheduler: true,
          registerSignalHandlers: true,
          shutdownTimeoutMs: 5000,
        });
        const addr = server.address();
        console.log('READY_PORT:' + addr.port);
      `;

      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: 'development',
          DATABASE_URL: '',
          PGLITE_DATA_DIR: tmpDir,
          SIP_SCHEDULER_INTERVAL_MS: '600000',
          SHUTDOWN_TIMEOUT_MS: '5000',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';

      try {
        const port = await new Promise<number>((resolve, reject) => {
          const timeout = setTimeout(() => {
            reject(new Error(`Child server did not become ready in time. stdout=${stdout} stderr=${stderr}`));
          }, 30_000);

          child.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
            const match = stdout.match(/READY_PORT:(\d+)/);
            if (match) {
              clearTimeout(timeout);
              resolve(Number(match[1]));
            }
          });
          child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          child.once('exit', (code) => {
            clearTimeout(timeout);
            reject(new Error(`Child exited prematurely with code ${code}. stderr=${stderr}`));
          });
        });

        // Verify live readiness returns 200 before SIGTERM
        const readyRes = await makeHttpRequest(`http://127.0.0.1:${port}/api/health/ready`);
        assert.equal(readyRes.statusCode, 200);

        // Send real OS SIGTERM twice in rapid succession to verify real-process re-entrancy
        const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          child.once('exit', (code, signal) => resolve({ code, signal }));
        });
        child.kill('SIGTERM');
        child.kill('SIGTERM');

        const { code, signal } = await exitPromise;
        assert.equal(signal, null, 'Process should exit cleanly via process.exit(0), not default signal termination');
        assert.equal(code, 0, `Expected clean exit code 0 on SIGTERM. stdout=${stdout} stderr=${stderr}`);
        assert.ok(
          stdout.includes('Graceful shutdown complete (reason=SIGTERM)'),
          `Expected graceful shutdown log in stdout, got: ${stdout}`
        );
      } finally {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});

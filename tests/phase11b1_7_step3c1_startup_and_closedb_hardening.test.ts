import { describe, test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PoolConfig } from 'pg';
import {
  initDb,
  closeDb,
  closeDatabaseResources,
  isDatabaseConnected,
} from '../backend/src/db/index.ts';
import { startServer } from '../backend/src/server.ts';
import { ShutdownCoordinator } from '../backend/src/lifecycle/shutdown-coordinator.ts';

describe('Phase 11B.1.7 Step 3C.1 — Startup DB Cleanup & Shutdown Error Propagation Hardening', () => {
  afterEach(async () => {
    try {
      await closeDb();
    } catch {
      // Ignore intentional closeDb error in teardown
    }
  });

  describe('Finding 1 — Partial DB initialization cleanup on startup failure', () => {
    test('closes partially initialized database exactly once when initDb fails after creating Pool (e.g. post-getDb probe failure)', async () => {
      let poolEndCalls = 0;
      let closeDbWrapperCalls = 0;
      let migrationsRan = false;
      let connectCount = 0;

      const partialFailurePoolFactory = (_cfg: PoolConfig) => {
        const mockPool = Object.assign(new EventEmitter(), {
          connect: async () => {
            connectCount += 1;
            return {
              query: async () => ({ rows: [{ '?column?': 1 }] }),
              release: () => {},
            };
          },
          // getDb() succeeds via connect()+SELECT 1, then initDb()'s subsequent rawClient.query('SELECT 1') fails!
          query: async () => {
            throw new Error('POST_GETDB_CONNECTIVITY_PROBE_FAILED');
          },
          end: async () => {
            poolEndCalls += 1;
          },
        });
        return mockPool as any;
      };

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
                envMap: {
                  NODE_ENV: 'production',
                  DATABASE_URL: 'postgresql://app:SecretPwd@db.example.com:5432/prod',
                  DATABASE_SSL: 'true',
                },
                createPgPool: partialFailurePoolFactory,
              }),
            runMigrationsFn: async () => {
              migrationsRan = true;
            },
            closeDbFn: async () => {
              closeDbWrapperCalls += 1;
              await closeDb();
            },
          }),
        /POST_GETDB_CONNECTIVITY_PROBE_FAILED/
      );

      assert.equal(connectCount, 1, 'Pool was created inside getDb() before initDb() failed');
      assert.equal(migrationsRan, false, 'Migrations must not run after initDb failure');
      assert.equal(closeDbWrapperCalls, 1, 'closeDbFn must be invoked exactly once on partial initDb failure');
      assert.equal(poolEndCalls, 1, 'Partially initialized PostgreSQL pool must be closed cleanly');
      assert.equal(isDatabaseConnected(), false, 'Database singleton must be cleared after startup cleanup');
    });

    test('preserves original initDb error when closeDbFn also rejects and invokes closeDbFn exactly once', async () => {
      let closeDbCalls = 0;
      const originalError = new Error('ORIGINAL_PARTIAL_DB_INIT_FAILURE');

      await assert.rejects(
        () =>
          startServer({
            port: 0,
            host: '127.0.0.1',
            skipFrontend: true,
            startSipScheduler: false,
            registerSignalHandlers: false,
            initDbFn: async () => {
              throw originalError;
            },
            closeDbFn: async () => {
              closeDbCalls += 1;
              throw new Error('SECONDARY_CLOSEDB_FAILURE_MUST_NOT_MASK');
            },
          }),
        (err: unknown) => {
          assert.strictEqual(err, originalError, 'Original startup error must be preserved intact');
          return true;
        }
      );

      assert.equal(closeDbCalls, 1, 'closeDbFn must be invoked exactly once when initDb was attempted');
    });

    test('does not invoke closeDbFn when startup fails before database initialization is attempted', async () => {
      let initDbCalls = 0;
      let closeDbCalls = 0;
      const prevShutdownTimeout = process.env.SHUTDOWN_TIMEOUT_MS;

      try {
        process.env.SHUTDOWN_TIMEOUT_MS = '0'; // Invalid config fails at Step 1 before initDb
        await assert.rejects(
          () =>
            startServer({
              port: 0,
              host: '127.0.0.1',
              skipFrontend: true,
              startSipScheduler: false,
              registerSignalHandlers: false,
              initDbFn: async () => {
                initDbCalls += 1;
              },
              closeDbFn: async () => {
                closeDbCalls += 1;
              },
            }),
          /Invalid SHUTDOWN_TIMEOUT_MS configuration/
        );
      } finally {
        if (prevShutdownTimeout === undefined) {
          delete process.env.SHUTDOWN_TIMEOUT_MS;
        } else {
          process.env.SHUTDOWN_TIMEOUT_MS = prevShutdownTimeout;
        }
      }

      assert.equal(initDbCalls, 0, 'initDbFn must not run when env validation fails');
      assert.equal(closeDbCalls, 0, 'closeDbFn must NOT run when DB initialization was never attempted');
    });
  });

  describe('Finding 2 — closeDb() error propagation & single-flight semantics', () => {
    test('propagates PostgreSQL Pool.end() rejection, updates ShutdownCoordinator exit code to 1, and prevents duplicate close retries', async () => {
      let poolEndCalls = 0;
      const poolCloseError = new Error(
        'PG_POOL_END_FAILED on postgresql://app:TopSecretPwd99@db.example.com:5432/prod'
      );

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:TopSecretPwd99@db.example.com:5432/prod',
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
              throw poolCloseError;
            },
          });
          return mockPool as any;
        },
      });

      // Verify ShutdownCoordinator observes closeDb() failure -> dbClosed=false, exitCode=1, sanitized logs
      const exitCodes: number[] = [];
      const errorLogs: string[] = [];
      const coordinator = new ShutdownCoordinator({
        closeDb: () => closeDb(),
        shutdownTimeoutMs: 2_000,
        onExit: (code) => exitCodes.push(code),
        logger: {
          info: () => {},
          error: (msg) => errorLogs.push(msg),
        },
      });

      const shutdownRes = await coordinator.shutdown('SIGTERM');
      assert.equal(poolEndCalls, 1);
      assert.equal(shutdownRes.dbClosed, false, 'ShutdownCoordinator must not report dbClosed=true when closeDb rejects');
      assert.equal(shutdownRes.exitCode, 1, 'ShutdownCoordinator must exit non-zero when closeDb rejects');
      assert.deepEqual(exitCodes, [1]);
      assert.ok(errorLogs.some((m) => m.includes('PG_POOL_END_FAILED')));
      assert.ok(
        errorLogs.every((m) => !m.includes('TopSecretPwd99')),
        'Shutdown error logs must not leak DB credentials'
      );

      // Module references were cleared safely: a subsequent closeDb() is an idempotent no-op (no retry on dead pool)
      await closeDb();
      assert.equal(poolEndCalls, 1, 'Failed closeDb() must not cause duplicate close attempts on subsequent calls');
    });

    test('propagates PGlite.close() rejection and preserves original error', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c1-pglite-fail-'));
      let pgliteCloseCalls = 0;
      const pgliteCloseError = new Error('PGLITE_CLOSE_DISK_FLUSH_ERROR');
      let realInstance: any = null;

      try {
        const { PGlite } = await import('@electric-sql/pglite');
        await initDb({
          dataDir: tmpDir,
          createPglite: (dir) => {
            const real = new PGlite(dir);
            realInstance = real;
            const origClose = real.close.bind(real);
            (real as any).close = async () => {
              pgliteCloseCalls += 1;
              await origClose();
              throw pgliteCloseError;
            };
            return real;
          },
        });

        await assert.rejects(
          () => closeDb(),
          (err: unknown) => {
            assert.strictEqual(err, pgliteCloseError, 'Original PGlite close error must be preserved');
            return true;
          }
        );
        assert.equal(pgliteCloseCalls, 1);
        assert.equal(isDatabaseConnected(), false);

        // Subsequent closeDb() is a clean no-op
        await closeDb();
        assert.equal(pgliteCloseCalls, 1);
      } finally {
        if (realInstance && !realInstance.closed) {
          await realInstance.close().catch(() => {});
        }
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('concurrent closeDb() calls during a failing cleanup invoke pool.end() once and all callers observe the same rejection', async () => {
      let poolEndCalls = 0;
      const sharedFailure = new Error('CONCURRENT_POOL_END_FAILURE');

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
              await new Promise((r) => setTimeout(r, 30));
              throw sharedFailure;
            },
          });
          return mockPool as any;
        },
      });

      const outcomes = await Promise.allSettled([closeDb(), closeDb(), closeDb()]);
      assert.equal(poolEndCalls, 1, 'Concurrent closeDb() calls must execute pool.end() exactly once');
      for (const outcome of outcomes) {
        assert.equal(outcome.status, 'rejected', 'Every concurrent caller must observe the cleanup failure');
        assert.strictEqual(
          (outcome as PromiseRejectedResult).reason,
          sharedFailure,
          'Every concurrent caller must receive the same failure'
        );
      }

      // After settlement, module state is cleared so subsequent closeDb() does not re-attempt
      await closeDb();
      assert.equal(poolEndCalls, 1);
    });

    test('when both Pool and PGlite cleanups fail, both are attempted and AggregateError reports sanitized failures', async () => {
      const attemptOrder: string[] = [];
      const poolErr = new Error('pool end failed for postgresql://admin:PoolSecret123@db.prod:5432/main');
      const pgliteErr = new Error('pglite close failed with password=LocalSecret456');

      await assert.rejects(
        () =>
          closeDatabaseResources({
            pool: {
              end: async () => {
                attemptOrder.push('pool.end');
                throw poolErr;
              },
            },
            pglite: {
              close: async () => {
                attemptOrder.push('pglite.close');
                throw pgliteErr;
              },
            },
          }),
        (err: any) => {
          assert.ok(err instanceof AggregateError, 'Multiple cleanup failures must throw AggregateError');
          assert.equal(err.errors.length, 2);
          assert.strictEqual(err.errors[0], poolErr);
          assert.strictEqual(err.errors[1], pgliteErr);
          assert.ok(err.message.includes('pool end failed'));
          assert.ok(err.message.includes('pglite close failed'));
          assert.equal(err.message.includes('PoolSecret123'), false, 'Pool secret must be sanitized');
          assert.equal(err.message.includes('LocalSecret456'), false, 'PGlite secret must be sanitized');
          return true;
        }
      );

      assert.deepEqual(
        attemptOrder,
        ['pool.end', 'pglite.close'],
        'Both pool.end() and pglite.close() must be attempted even when the first fails'
      );
    });

    test('successful concurrent and repeated closeDb() calls still close PostgreSQL Pool and PGlite exactly once', async () => {
      // PostgreSQL mock Pool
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
              await new Promise((r) => setTimeout(r, 20));
            },
          });
          return mockPool as any;
        },
      });

      await Promise.all([closeDb(), closeDb(), closeDb()]);
      await closeDb();
      assert.equal(poolEndCalls, 1);

      // Real PGlite
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c1-pglite-ok-'));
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
        assert.equal(pgliteCloseCalls, 1);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});

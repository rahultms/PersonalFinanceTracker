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
  isDatabaseConnected,
  getActiveDatabaseBackend,
  DatabaseInitializationError,
} from '../backend/src/db/index.ts';

describe('Phase 11B.1.7 Step 3C.1.1 — Partial Database Resource Initialization Cleanup', () => {
  afterEach(async () => {
    try {
      await closeDb();
    } catch {
      // Ignore cleanup errors during teardown
    }
  });

  describe('Finding 1 — PostgreSQL Pool cleanup failure during initialization', () => {
    test('1. PostgreSQL Pool.connect() fails and pool.end() succeeds; unhealthy pool is not assigned to singleton', async () => {
      let poolEndCalls = 0;
      const cleanupLogs: string[] = [];
      const connectErr = new Error(
        'ECONNREFUSED connecting to postgresql://prod_user:TopSecretPass1@db.prod.internal:5432/finance'
      );

      await assert.rejects(
        () =>
          initDb({
            envMap: {
              NODE_ENV: 'production',
              DATABASE_URL: 'postgresql://prod_user:TopSecretPass1@db.prod.internal:5432/finance',
              DATABASE_SSL: 'true',
            },
            createPgPool: (_cfg: PoolConfig) =>
              Object.assign(new EventEmitter(), {
                connect: async () => {
                  throw connectErr;
                },
                end: async () => {
                  poolEndCalls += 1;
                },
              }) as any,
            onInitCleanupErrorLog: (msg) => cleanupLogs.push(msg),
          }),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'PRODUCTION_POSTGRES_CONNECTION_FAILED');
          assert.strictEqual(err.cause, connectErr);
          assert.equal(err.cleanupError, undefined);
          assert.ok(err.message.includes('ECONNREFUSED'));
          assert.equal(err.message.includes('TopSecretPass1'), false);
          return true;
        }
      );

      assert.equal(poolEndCalls, 1, 'Locally created pool.end() must be invoked exactly once');
      assert.equal(cleanupLogs.length, 0, 'No cleanup error should be logged when pool.end() succeeds');
      assert.equal(isDatabaseConnected(), false, 'Unhealthy pool must never be assigned to module singleton');

      // Subsequent closeDb() must not duplicate pool.end()
      await closeDb();
      assert.equal(poolEndCalls, 1);
    });

    test('2. PostgreSQL Pool.connect() fails and pool.end() also fails; both errors are observable without exposing secrets', async () => {
      let poolEndCalls = 0;
      const cleanupLogs: string[] = [];
      const connectErr = new Error(
        'ECONNRESET postgresql://admin:ConnectSecret99@db.prod.internal:5432/finance'
      );
      const endErr = new Error(
        'POOL_TEARDOWN_ERROR postgresql://admin:CleanupSecret88@db.prod.internal:5432/finance password=InlinePwd77'
      );

      await assert.rejects(
        () =>
          initDb({
            envMap: {
              NODE_ENV: 'production',
              DATABASE_URL: 'postgresql://admin:ConnectSecret99@db.prod.internal:5432/finance',
              DATABASE_SSL: 'true',
            },
            createPgPool: (_cfg: PoolConfig) =>
              Object.assign(new EventEmitter(), {
                connect: async () => {
                  throw connectErr;
                },
                end: async () => {
                  poolEndCalls += 1;
                  throw endErr;
                },
              }) as any,
            onInitCleanupErrorLog: (msg) => cleanupLogs.push(msg),
          }),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'PRODUCTION_POSTGRES_CONNECTION_FAILED');
          assert.strictEqual(err.cause, connectErr, 'Primary connection error must be preserved as cause');
          assert.ok(err.message.includes('ECONNRESET'), 'Primary connection error must remain observable in message');
          assert.ok(err.cleanupError, 'Sanitized cleanupError must be attached separately');
          assert.ok(err.cleanupError.includes('POOL_TEARDOWN_ERROR'));
          assert.equal(err.cleanupError.includes('CleanupSecret88'), false);
          assert.equal(err.cleanupError.includes('InlinePwd77'), false);
          assert.equal(err.message.includes('ConnectSecret99'), false);
          assert.equal(err.message.includes('CleanupSecret88'), false);
          assert.equal(err.message.includes('InlinePwd77'), false);
          return true;
        }
      );

      assert.equal(poolEndCalls, 1);
      assert.equal(cleanupLogs.length, 1, 'Cleanup failure must be reported separately via sanitized logger');
      assert.ok(cleanupLogs[0].includes('POOL_TEARDOWN_ERROR'));
      assert.equal(cleanupLogs[0].includes('CleanupSecret88'), false);
      assert.equal(cleanupLogs[0].includes('InlinePwd77'), false);
      assert.equal(isDatabaseConnected(), false);

      // Subsequent closeDb() must remain a safe no-op with no duplicate close
      await closeDb();
      assert.equal(poolEndCalls, 1);
    });

    test('5. Development fallback still falls back to PGlite even when failed dev Pool.end() rejects, reporting sanitized cleanup error', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c1-1-dev-fallback-'));
      let poolEndCalls = 0;
      const cleanupLogs: string[] = [];

      try {
        await initDb({
          envMap: {
            NODE_ENV: 'development',
            DATABASE_URL: 'postgresql://dev:DevSecret55@127.0.0.1:59998/dev_db',
          },
          dataDir: tmpDir,
          createPgPool: (_cfg: PoolConfig) =>
            Object.assign(new EventEmitter(), {
              connect: async () => {
                throw new Error('connect ECONNREFUSED 127.0.0.1:59998');
              },
              end: async () => {
                poolEndCalls += 1;
                throw new Error('DEV_POOL_END_ERROR postgresql://dev:DevSecret55@127.0.0.1:59998/dev_db');
              },
            }) as any,
          onInitCleanupErrorLog: (msg) => cleanupLogs.push(msg),
        });

        assert.equal(poolEndCalls, 1);
        assert.equal(cleanupLogs.length, 1);
        assert.ok(cleanupLogs[0].includes('DEV_POOL_END_ERROR'));
        assert.equal(cleanupLogs[0].includes('DevSecret55'), false);
        assert.equal(isDatabaseConnected(), true);
        assert.equal(getActiveDatabaseBackend(), 'pglite');
      } finally {
        await closeDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('Finding 2 — PGlite instance leak when waitReady rejects', () => {
    test('3. PGlite factory returns instance whose waitReady rejects; local close() is attempted exactly once and data files are preserved', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c1-1-pglite-wait-'));
      const sentinelFile = path.join(tmpDir, 'sentinel.dat');
      fs.writeFileSync(sentinelFile, 'preserve-me');

      let pgliteCloseCalls = 0;
      const cleanupLogs: string[] = [];
      const waitReadyErr = new Error('PGLITE_WASM_BOOT_FAILED');

      try {
        await assert.rejects(
          () =>
            initDb({
              envMap: { NODE_ENV: 'development', DATABASE_URL: '' },
              dataDir: tmpDir,
              createPglite: () =>
                ({
                  waitReady: Promise.reject(waitReadyErr),
                  close: async () => {
                    pgliteCloseCalls += 1;
                  },
                }) as any,
              onInitCleanupErrorLog: (msg) => cleanupLogs.push(msg),
            }),
          (err: any) => {
            assert.ok(err instanceof DatabaseInitializationError);
            assert.equal(err.code, 'PGLITE_INIT_FAILED');
            assert.strictEqual(err.cause, waitReadyErr);
            assert.equal(err.cleanupError, undefined);
            assert.ok(err.message.includes('PGLITE_WASM_BOOT_FAILED'));
            return true;
          }
        );

        assert.equal(pgliteCloseCalls, 1, 'Local PGlite instance must be closed exactly once when waitReady rejects');
        assert.equal(cleanupLogs.length, 0);
        assert.equal(isDatabaseConnected(), false);
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'preserve-me', 'Existing PGlite data files must never be deleted');

        // Subsequent closeDb() must not close the failed local PGlite instance a second time
        await closeDb();
        assert.equal(pgliteCloseCalls, 1);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('4. PGlite waitReady and close both fail; primary init error is preserved and cleanup failure is reported safely', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3c1-1-pglite-both-'));
      const sentinelFile = path.join(tmpDir, 'existing_data.bin');
      fs.writeFileSync(sentinelFile, 'important-ledger-data');

      let pgliteCloseCalls = 0;
      const cleanupLogs: string[] = [];
      const waitReadyErr = new Error('PGLITE_CORRUPT_WAL_BOOT_ERR');
      const closeErr = new Error('PGLITE_CLOSE_HANG_ERR token=LeakToken123 password=LocalSecret99');

      try {
        await assert.rejects(
          () =>
            initDb({
              envMap: { NODE_ENV: 'development', DATABASE_URL: '' },
              dataDir: tmpDir,
              createPglite: () =>
                ({
                  waitReady: Promise.reject(waitReadyErr),
                  close: async () => {
                    pgliteCloseCalls += 1;
                    throw closeErr;
                  },
                }) as any,
              onInitCleanupErrorLog: (msg) => cleanupLogs.push(msg),
            }),
          (err: any) => {
            assert.ok(err instanceof DatabaseInitializationError);
            assert.equal(err.code, 'PGLITE_INIT_FAILED');
            assert.strictEqual(err.cause, waitReadyErr, 'Primary waitReady error must remain primary cause');
            assert.ok(err.message.includes('PGLITE_CORRUPT_WAL_BOOT_ERR'));
            assert.ok(err.cleanupError, 'Sanitized cleanupError must be reported separately');
            assert.ok(err.cleanupError.includes('PGLITE_CLOSE_HANG_ERR'));
            assert.equal(err.cleanupError.includes('LeakToken123'), false);
            assert.equal(err.cleanupError.includes('LocalSecret99'), false);
            assert.equal(err.message.includes('LeakToken123'), false);
            assert.equal(err.message.includes('LocalSecret99'), false);
            return true;
          }
        );

        assert.equal(pgliteCloseCalls, 1);
        assert.equal(cleanupLogs.length, 1);
        assert.ok(cleanupLogs[0].includes('PGLITE_CLOSE_HANG_ERR'));
        assert.equal(cleanupLogs[0].includes('LeakToken123'), false);
        assert.equal(cleanupLogs[0].includes('LocalSecret99'), false);
        assert.equal(isDatabaseConnected(), false);
        assert.equal(fs.readFileSync(sentinelFile, 'utf8'), 'important-ledger-data');

        // Singleton state remains clean: subsequent closeDb() does not re-close
        await closeDb();
        assert.equal(pgliteCloseCalls, 1);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});

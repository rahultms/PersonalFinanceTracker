import test, { describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import type { PoolConfig } from 'pg';
import {
  DB_OPERATIONAL_DEFAULTS,
  parseDatabaseOperationalConfig,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import {
  closeDb,
  DatabaseInitializationError,
  initDb,
  pingDatabase,
  POSTGRES_MIGRATION_ADVISORY_LOCK_KEY,
  withPostgresMigrationLock,
} from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp, type HealthReadinessState } from '../backend/src/app.ts';
import { startServer } from '../backend/src/server.ts';

async function listenEphemeral(app: ReturnType<typeof createApp>): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const server = await new Promise<http.Server>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * Realistic multi-client PostgreSQL Pool mock implementing session-specific
 * pg_try_advisory_lock(int4, int4) / pg_advisory_unlock(int4, int4) semantics.
 */
class LockAwareMockPgPool extends EventEmitter {
  public readonly clients: MockDedicatedPgClient[] = [];
  public readonly heldLocks = new Map<string, number>(); // lockKey -> clientId
  public nextClientId = 1;
  public pingMode: 'ok' | 'fail' | 'hang' = 'ok';
  public failConnectWith: Error | null = null;
  public failLockQueryWith: Error | null = null;
  public failUnlockWith: Error | null = null;
  public readonly queryLog: Array<{ clientId: number; sql: string; params?: any[] }> = [];

  constructor(_cfg: PoolConfig) {
    super();
  }

  async connect() {
    if (this.failConnectWith) {
      throw this.failConnectWith;
    }
    const client = new MockDedicatedPgClient(this, this.nextClientId++);
    this.clients.push(client);
    return client;
  }

  async query(sql: string, params?: any[]) {
    if (sql.trim().toUpperCase() === 'SELECT 1') {
      if (this.pingMode === 'fail') {
        throw new Error(
          'FATAL: connection refused to postgresql://admin:TopSecretDbPwd99@db.internal:5432/prod'
        );
      }
      if (this.pingMode === 'hang') {
        return await new Promise(() => {});
      }
      return { rows: [{ '?column?': 1 }] };
    }
    this.queryLog.push({ clientId: 0, sql, params });
    return { rows: [] };
  }

  async end() {
    this.heldLocks.clear();
  }
}

class MockDedicatedPgClient extends EventEmitter {
  public readonly pool: LockAwareMockPgPool;
  public readonly clientId: number;
  public released = false;
  public destroyedOnRelease = false;
  public readonly statements: string[] = [];

  constructor(pool: LockAwareMockPgPool, clientId: number) {
    super();
    this.pool = pool;
    this.clientId = clientId;
  }

  async query(sql: string, params?: any[]) {
    this.statements.push(sql);
    this.pool.queryLog.push({ clientId: this.clientId, sql, params });

    if (sql.includes('pg_try_advisory_lock')) {
      if (this.pool.failLockQueryWith) {
        throw this.pool.failLockQueryWith;
      }
      const key = `${params?.[0]}:${params?.[1]}`;
      const holder = this.pool.heldLocks.get(key);
      if (holder === undefined || holder === this.clientId) {
        this.pool.heldLocks.set(key, this.clientId);
        return { rows: [{ locked: true }] };
      }
      return { rows: [{ locked: false }] };
    }

    if (sql.includes('pg_advisory_unlock')) {
      if (this.pool.failUnlockWith) {
        throw this.pool.failUnlockWith;
      }
      const key = `${params?.[0]}:${params?.[1]}`;
      const holder = this.pool.heldLocks.get(key);
      if (holder === this.clientId) {
        this.pool.heldLocks.delete(key);
        return { rows: [{ unlocked: true }] };
      }
      return { rows: [{ unlocked: false }] };
    }

    if (sql.trim().toUpperCase() === 'SELECT 1') {
      if (this.pool.pingMode === 'fail') {
        throw new Error(
          'FATAL: connection refused to postgresql://admin:TopSecretDbPwd99@db.internal:5432/prod'
        );
      }
      if (this.pool.pingMode === 'hang') {
        return await new Promise(() => {});
      }
      return { rows: [{ '?column?': 1 }] };
    }

    return { rows: [] };
  }

  release(destroy?: boolean | Error) {
    this.released = true;
    this.destroyedOnRelease = Boolean(destroy);
    // In PostgreSQL, closing a broken TCP connection automatically releases its session-level locks
    if (destroy) {
      for (const [key, holder] of this.pool.heldLocks.entries()) {
        if (holder === this.clientId) {
          this.pool.heldLocks.delete(key);
        }
      }
    }
  }
}

describe('Phase 11B.1.7 Step 3B.1 — Live Health Probes & PostgreSQL Migration Advisory Lock', () => {
  afterEach(async () => {
    await closeDb();
  });

  describe('1. Health probes (/api/health/live, /api/health/ready, /api/health)', () => {
    test('liveness succeeds even when DB is unavailable, migrations are running, or startup failed', async () => {
      let state: HealthReadinessState = {
        databaseConnected: false,
        migrationsRunning: false,
        migrationsCompleted: false,
        applicationReady: false,
        startupFailed: false,
        phase: 'db_init_pending',
      };

      const app = createApp({
        getReadinessState: () => state,
        checkDatabaseHealth: async () => {
          throw new Error('FATAL: postgresql://admin:LeakCheckPwd@db:5432/prod refused');
        },
      });

      const { server, baseUrl } = await listenEphemeral(app);
      try {
        for (const phase of ['db_init_pending', 'migrations_running', 'migration_failed', 'startup_failed'] as const) {
          state = {
            databaseConnected: phase === 'migrations_running',
            migrationsRunning: phase === 'migrations_running',
            migrationsCompleted: false,
            applicationReady: false,
            startupFailed: phase === 'migration_failed' || phase === 'startup_failed',
            phase,
          };

          const liveRes = await fetch(`${baseUrl}/api/health/live`);
          assert.equal(liveRes.status, 200, `/api/health/live must return 200 during phase ${phase}`);
          assert.equal(liveRes.headers.get('cache-control'), 'no-store');
          const liveBody: any = await liveRes.json();
          assert.equal(liveBody.status, 'ok');
          assert.equal(liveBody.live, true);
          assert.ok(typeof liveBody.time === 'string');
          assert.deepEqual(Object.keys(liveBody).sort(), ['live', 'status', 'time']);
        }
      } finally {
        await closeServer(server);
      }
    });

    test('readiness reflects pending, migrating, migration_failed, ready, and post-startup DB loss states without leaking secrets', async () => {
      let mockPool: LockAwareMockPgPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://admin:TopSecretDbPwd99@db.internal:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new LockAwareMockPgPool(cfg);
          return mockPool as any;
        },
      });

      let state: HealthReadinessState = {
        databaseConnected: false,
        migrationsRunning: false,
        migrationsCompleted: false,
        applicationReady: false,
        startupFailed: false,
        phase: 'db_init_pending',
      };

      const app = createApp({
        getReadinessState: () => state,
        healthCheckTimeoutMs: 150,
      });

      const { server, baseUrl } = await listenEphemeral(app);
      try {
        // 1. DB init pending -> 503
        const pendingRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(pendingRes.status, 503);
        const pendingBody: any = await pendingRes.json();
        assert.equal(pendingBody.ready, false);
        assert.equal(pendingBody.checks.database, 'unavailable');

        // 2. Migrations running -> 503
        state = {
          databaseConnected: true,
          migrationsRunning: true,
          migrationsCompleted: false,
          applicationReady: false,
          startupFailed: false,
          phase: 'migrations_running',
        };
        const migRunningRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(migRunningRes.status, 503);
        const migRunningBody: any = await migRunningRes.json();
        assert.equal(migRunningBody.ready, false);
        assert.equal(migRunningBody.checks.migrations, 'running');

        // 3. Migration failed -> 503
        state = {
          databaseConnected: true,
          migrationsRunning: false,
          migrationsCompleted: false,
          applicationReady: false,
          startupFailed: true,
          phase: 'migration_failed',
        };
        const migFailedRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(migFailedRes.status, 503);
        const migFailedBody: any = await migFailedRes.json();
        assert.equal(migFailedBody.ready, false);
        assert.equal(migFailedBody.checks.migrations, 'failed');
        assert.equal(migFailedBody.checks.application, 'failed');

        // 4. Startup complete + live SELECT 1 succeeds -> 200
        state = {
          databaseConnected: true,
          migrationsRunning: false,
          migrationsCompleted: true,
          applicationReady: true,
          startupFailed: false,
          phase: 'ready',
        };
        const readyRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(readyRes.status, 200);
        assert.equal(readyRes.headers.get('cache-control'), 'no-store');
        const readyBody: any = await readyRes.json();
        assert.equal(readyBody.status, 'ok');
        assert.equal(readyBody.ready, true);
        assert.equal(readyBody.dbReady, true);
        assert.deepEqual(readyBody.checks, {
          database: 'ready',
          migrations: 'ready',
          application: 'ready',
        });

        // 5. Post-startup DB connectivity loss -> /api/health/ready flips to 503 without leaking password
        mockPool!.pingMode = 'fail';
        const lostDbRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(lostDbRes.status, 503);
        const lostDbText = await lostDbRes.text();
        assert.equal(lostDbText.includes('TopSecretDbPwd99'), false);
        assert.equal(lostDbText.includes('postgresql://'), false);
        const lostDbBody = JSON.parse(lostDbText);
        assert.equal(lostDbBody.ready, false);
        assert.equal(lostDbBody.dbReady, false);
        assert.equal(lostDbBody.checks.database, 'unavailable');
        assert.equal(lostDbBody.checks.application, 'not_ready');

        // Liveness STILL returns 200 during DB outage
        const liveDuringOutage = await fetch(`${baseUrl}/api/health/live`);
        assert.equal(liveDuringOutage.status, 200);

        // 6. Hanging DB probe times out safely within bounded timeout -> 503
        mockPool!.pingMode = 'hang';
        const startedAt = Date.now();
        const timeoutRes = await fetch(`${baseUrl}/api/health/ready`);
        const elapsedMs = Date.now() - startedAt;
        assert.equal(timeoutRes.status, 503);
        assert.ok(elapsedMs < 1500, `Expected bounded probe timeout (<1500ms), got ${elapsedMs}ms`);
      } finally {
        await closeServer(server);
      }
    });

    test('startServer wires live DB probing into both /api/health/ready and backward-compatible /api/health', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3b1-live-pglite-'));
      let server: http.Server | null = null;
      try {
        await initDb({ dataDir: tmpDir });
        server = await startServer({
          port: 0,
          host: '127.0.0.1',
          skipFrontend: true,
          startSipScheduler: false,
          registerSignalHandlers: false,
          // Default real DB init already ran above; pingDatabase runs live SELECT 1 against PGlite
          checkDatabaseHealth: (timeoutMs) => pingDatabase(timeoutMs),
          healthCheckTimeoutMs: 500,
        });

        const addr = server.address();
        assert.ok(addr && typeof addr !== 'string');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        const readyRes = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(readyRes.status, 200);

        const compatRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(compatRes.status, 200);
        const compatBody: any = await compatRes.json();
        assert.equal(compatBody.status, 'ok');
        assert.equal(compatBody.ready, true);
        assert.equal(compatBody.dbReady, true);
        assert.deepEqual(compatBody.checks, {
          database: 'ready',
          migrations: 'ready',
          application: 'ready',
        });

        // Simulate post-startup database closure -> both /api/health/ready and /api/health return 503
        await closeDb();
        const readyAfterClose = await fetch(`${baseUrl}/api/health/ready`);
        assert.equal(readyAfterClose.status, 503);
        const compatAfterClose = await fetch(`${baseUrl}/api/health`);
        assert.equal(compatAfterClose.status, 503);
        const liveAfterClose = await fetch(`${baseUrl}/api/health/live`);
        assert.equal(liveAfterClose.status, 200);
      } finally {
        if (server) await closeServer(server);
        await closeDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('validates DB_HEALTH_CHECK_TIMEOUT_MS and DB_MIGRATION_LOCK_TIMEOUT_MS env config', () => {
      assert.deepEqual(parseDatabaseOperationalConfig({}), DB_OPERATIONAL_DEFAULTS);
      assert.deepEqual(
        parseDatabaseOperationalConfig({
          DB_HEALTH_CHECK_TIMEOUT_MS: '1500',
          DB_MIGRATION_LOCK_TIMEOUT_MS: '45000',
        }),
        { healthCheckTimeoutMillis: 1500, migrationLockTimeoutMillis: 45000 }
      );
      assert.deepEqual(
        parseDatabaseOperationalConfig({
          DB_HEALTH_CHECK_TIMEOUT_MS: 'DB_HEALTH_CHECK_TIMEOUT_MS',
          DB_MIGRATION_LOCK_TIMEOUT_MS: 'MY_DB_MIGRATION_LOCK_TIMEOUT_MS',
        }),
        DB_OPERATIONAL_DEFAULTS
      );

      for (const bad of ['', '0', '-50', '100', '999999', '1.5', 'abc']) {
        assert.throws(
          () => validateProductionSecurityEnv({ DB_HEALTH_CHECK_TIMEOUT_MS: bad }),
          /Invalid DB_HEALTH_CHECK_TIMEOUT_MS/
        );
        assert.throws(
          () => validateProductionSecurityEnv({ DB_MIGRATION_LOCK_TIMEOUT_MS: bad }),
          /Invalid DB_MIGRATION_LOCK_TIMEOUT_MS/
        );
      }
    });
  });

  describe('2. PostgreSQL migration advisory lock & PGlite compatibility', () => {
    test('acquires lock before migrations, keeps it held on the same dedicated client, and releases on success', async () => {
      let mockPool: LockAwareMockPgPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new LockAwareMockPgPool(cfg);
          return mockPool as any;
        },
      });

      const lockKeyStr = `${POSTGRES_MIGRATION_ADVISORY_LOCK_KEY.classId}:${POSTGRES_MIGRATION_ADVISORY_LOCK_KEY.objId}`;
      let lockHeldDuringMigration = false;

      await runMigrations({
        lockTimeoutMs: 500,
        pollIntervalMs: 15,
        migrationStepFn: async (client) => {
          lockHeldDuringMigration = mockPool!.heldLocks.has(lockKeyStr);
          await client.exec('CREATE TABLE IF NOT EXISTS step3b1_probe (id INT)');
          await client.query('SELECT 1');
        },
      });

      assert.equal(lockHeldDuringMigration, true, 'Advisory lock must be held throughout migration execution');
      assert.equal(mockPool!.heldLocks.size, 0, 'Advisory lock must be released after success');

      // Find the dedicated client that ran the migration (clientId 1 was initDb's SELECT 1 check, clientId 2 is migration)
      const migClient = mockPool!.clients.find((c) =>
        c.statements.some((s) => s.includes('pg_try_advisory_lock'))
      );
      assert.ok(migClient, 'Dedicated migration client must have acquired the advisory lock');
      assert.equal(migClient!.released, true, 'Dedicated client must be released');
      assert.equal(migClient!.destroyedOnRelease, false, 'Healthy client should be returned cleanly to pool');

      // Verify exact sequence on the SAME dedicated client: lock -> migration SQL -> unlock
      const lockIdx = migClient!.statements.findIndex((s) => s.includes('pg_try_advisory_lock'));
      const ddlIdx = migClient!.statements.findIndex((s) => s.includes('step3b1_probe'));
      const unlockIdx = migClient!.statements.findIndex((s) => s.includes('pg_advisory_unlock'));
      assert.ok(lockIdx >= 0 && ddlIdx > lockIdx && unlockIdx > ddlIdx);
    });

    test('releases advisory lock and dedicated client in finally when migration fails and never swallows errors', async () => {
      let mockPool: LockAwareMockPgPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new LockAwareMockPgPool(cfg);
          return mockPool as any;
        },
      });

      await assert.rejects(
        () =>
          runMigrations({
            lockTimeoutMs: 500,
            pollIntervalMs: 15,
            migrationStepFn: async (client) => {
              await client.exec('ALTER TABLE failing_step ADD COLUMN x INT');
              throw new Error('simulated DDL failure');
            },
          }),
        /simulated DDL failure/
      );

      assert.equal(mockPool!.heldLocks.size, 0, 'Advisory lock must be released even after migration failure');
      const migClient = mockPool!.clients.find((c) =>
        c.statements.some((s) => s.includes('pg_try_advisory_lock'))
      );
      assert.ok(migClient);
      assert.ok(migClient!.statements.some((s) => s.includes('pg_advisory_unlock')));
      assert.equal(migClient!.released, true);
    });

    test('fails safely with MIGRATION_LOCK_TIMEOUT when lock is held beyond bounded timeout', async () => {
      let mockPool: LockAwareMockPgPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new LockAwareMockPgPool(cfg);
          return mockPool as any;
        },
      });

      // Pre-hold lock as another simulated instance (clientId 999)
      const lockKeyStr = `${POSTGRES_MIGRATION_ADVISORY_LOCK_KEY.classId}:${POSTGRES_MIGRATION_ADVISORY_LOCK_KEY.objId}`;
      mockPool!.heldLocks.set(lockKeyStr, 999);

      const startedAt = Date.now();
      await assert.rejects(
        () =>
          runMigrations({
            lockTimeoutMs: 120,
            pollIntervalMs: 20,
            migrationStepFn: async () => {
              throw new Error('Migration body must not run when lock acquisition times out');
            },
          }),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'MIGRATION_LOCK_TIMEOUT');
          return true;
        }
      );

      const elapsedMs = Date.now() - startedAt;
      assert.ok(elapsedMs >= 100 && elapsedMs < 2000, `Expected bounded timeout (~120ms), got ${elapsedMs}ms`);
      // Other instance's lock must remain untouched, and our dedicated client must be released without calling unlock
      assert.equal(mockPool!.heldLocks.get(lockKeyStr), 999);
      const attemptedClient = mockPool!.clients.find((c) =>
        c.statements.some((s) => s.includes('pg_try_advisory_lock'))
      );
      assert.ok(attemptedClient);
      assert.equal(attemptedClient!.released, true);
      assert.equal(
        attemptedClient!.statements.some((s) => s.includes('pg_advisory_unlock')),
        false
      );
    });

    test('handles PostgreSQL connection loss while acquiring, holding, or unlocking the advisory lock safely', async () => {
      let mockPool: LockAwareMockPgPool | null = null;
      const lockLogs: string[] = [];

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new LockAwareMockPgPool(cfg);
          return mockPool as any;
        },
      });

      // Case A: Connection loss during lock acquisition
      mockPool!.failLockQueryWith = new Error(
        'connection lost to postgresql://app:SecretPwd123@db.example.com:5432/prod'
      );
      await assert.rejects(
        () =>
          withPostgresMigrationLock(async () => {}, {
            lockTimeoutMs: 200,
            onLockLog: (m) => lockLogs.push(m),
          }),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'MIGRATION_LOCK_CONNECTION_FAILED');
          assert.equal(err.message.includes('SecretPwd123'), false);
          return true;
        }
      );
      mockPool!.failLockQueryWith = null;
      const failedAcqClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(failedAcqClient.released, true);
      assert.equal(failedAcqClient.destroyedOnRelease, true);

      // Case B: Connection drops asynchronously while holding the lock
      await assert.rejects(
        () =>
          withPostgresMigrationLock(
            async (client) => {
              const activeClient = mockPool!.clients[mockPool!.clients.length - 1];
              activeClient.emit(
                'error',
                new Error('socket closed postgresql://app:SecretPwd123@db.example.com:5432/prod')
              );
              await client.exec('SELECT 1');
            },
            { lockTimeoutMs: 300, onLockLog: (m) => lockLogs.push(m) }
          ),
        (err: any) => err instanceof DatabaseInitializationError && err.code === 'MIGRATION_LOCK_CONNECTION_FAILED'
      );
      const droppedHoldClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(droppedHoldClient.released, true);
      assert.equal(droppedHoldClient.destroyedOnRelease, true);
      assert.equal(mockPool!.heldLocks.size, 0, 'Destroyed connection must clear lock');
      assert.ok(lockLogs.every((l) => !l.includes('SecretPwd123')));

      // Case C: Unlock query throws -> client is destroyed so Postgres releases the session lock
      mockPool!.failUnlockWith = new Error(
        'unlock failed on postgresql://app:SecretPwd123@db.example.com:5432/prod'
      );
      await withPostgresMigrationLock(async () => 'ok', {
        lockTimeoutMs: 300,
        onLockLog: (m) => lockLogs.push(m),
      });
      mockPool!.failUnlockWith = null;
      const failedUnlockClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(failedUnlockClient.released, true);
      assert.equal(failedUnlockClient.destroyedOnRelease, true);
      assert.equal(mockPool!.heldLocks.size, 0);
      assert.ok(lockLogs.every((l) => !l.includes('SecretPwd123')));
    });

    test('serializes concurrent PostgreSQL migration attempts without overlap', async () => {
      let mockPool: LockAwareMockPgPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new LockAwareMockPgPool(cfg);
          return mockPool as any;
        },
      });

      const events: string[] = [];
      let activeCount = 0;
      let maxConcurrent = 0;

      const runInstance = (name: string, holdMs: number) =>
        runMigrations({
          lockTimeoutMs: 2000,
          pollIntervalMs: 15,
          migrationStepFn: async (client) => {
            activeCount += 1;
            maxConcurrent = Math.max(maxConcurrent, activeCount);
            events.push(`${name}:start`);
            await client.query(`SELECT '${name}'`);
            await new Promise((r) => setTimeout(r, holdMs));
            events.push(`${name}:end`);
            activeCount -= 1;
          },
        });

      await Promise.all([runInstance('instA', 80), runInstance('instB', 40)]);

      assert.equal(maxConcurrent, 1, 'Concurrent migration executions must never overlap');
      assert.equal(events.length, 4);
      // Either instA fully completes before instB starts, or instB fully completes before instA starts
      assert.equal(events[0].split(':')[0], events[1].split(':')[0]);
      assert.equal(events[2].split(':')[0], events[3].split(':')[0]);
      assert.equal(mockPool!.heldLocks.size, 0);
    });

    test('PGlite runs migrations cleanly without executing PostgreSQL advisory-lock SQL', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3b1-pglite-'));
      const seenSql: string[] = [];

      try {
        const { PGlite } = await import('@electric-sql/pglite');
        await initDb({
          dataDir: tmpDir,
          createPglite: (dir) => {
            const real = new PGlite(dir);
            const origQuery = real.query.bind(real);
            const origExec = real.exec.bind(real);
            (real as any).query = async (sqlText: string, params?: any[]) => {
              seenSql.push(sqlText);
              return await origQuery(sqlText, params);
            };
            (real as any).exec = async (sqlText: string) => {
              seenSql.push(sqlText);
              return await origExec(sqlText);
            };
            return real;
          },
        });

        await withPostgresMigrationLock(async (client) => {
          await client.exec('CREATE TABLE IF NOT EXISTS pglite_lock_check (id INT)');
          const res = await client.query('SELECT 1 AS ok');
          assert.equal(res.rows[0].ok, 1);
        });

        // Run full real schema migrations against PGlite
        await runMigrations();

        assert.ok(seenSql.length > 5, 'Expected real PGlite DDL/SQL statements to have been executed');
        assert.equal(
          seenSql.some((s) => s.includes('pg_try_advisory_lock') || s.includes('pg_advisory_unlock')),
          false,
          'PGlite must never execute PostgreSQL advisory-lock SQL'
        );

        const alive = await pingDatabase(1000);
        assert.equal(alive, true);
      } finally {
        await closeDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});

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
  pingDatabase,
  withPostgresMigrationLock,
  DatabaseInitializationError,
  POSTGRES_MIGRATION_ADVISORY_LOCK_KEY,
} from '../backend/src/db/index.ts';

/**
 * Capacity-enforced mock PostgreSQL Pool to verify health-probe pool safety:
 * - Enforces a strict `max` concurrent checked-out client limit.
 * - Supports hanging `SELECT 1` (either abortable via `release(true)` or permanently stalled).
 * - Supports hanging `connect()` with manual late resolution.
 * - Tracks healthy vs destroyed client releases.
 */
class BoundedHealthMockClient extends EventEmitter {
  public readonly id: number;
  public released = false;
  public destroyedOnRelease = false;
  public queryCount = 0;
  private rejectActiveQuery: ((err: Error) => void) | null = null;
  private readonly pool: BoundedHealthMockPool;

  constructor(id: number, pool: BoundedHealthMockPool) {
    super();
    this.id = id;
    this.pool = pool;
  }

  async query(sql: string) {
    this.queryCount += 1;
    this.pool.totalQueries += 1;
    this.pool.activeQueries += 1;
    this.pool.maxConcurrentQueries = Math.max(
      this.pool.maxConcurrentQueries,
      this.pool.activeQueries
    );

    if (sql.trim() === 'SELECT 1' && this.pool.selectOneMode !== 'healthy') {
      if (this.pool.selectOneMode === 'hang-abortable') {
        try {
          return await new Promise<any>((_resolve, reject) => {
            this.rejectActiveQuery = reject;
          });
        } finally {
          this.rejectActiveQuery = null;
          this.pool.activeQueries -= 1;
        }
      }

      if (this.pool.selectOneMode === 'hang-until-manual-resolve') {
        try {
          return await new Promise<any>((resolve) => {
            this.pool.pendingManualQueryResolvers.push(() => resolve({ rows: [{ '?column?': 1 }] }));
          });
        } finally {
          this.pool.activeQueries -= 1;
        }
      }
    }

    this.pool.activeQueries -= 1;
    return { rows: [{ '?column?': 1 }] };
  }

  release(err?: Error | boolean) {
    if (this.released) {
      return;
    }
    this.released = true;
    this.destroyedOnRelease = Boolean(err);
    this.pool.activeClients -= 1;
    if (this.destroyedOnRelease) {
      this.pool.destroyedReleases += 1;
      // Mirrors pg@8.23.0 Client.end() destroying the socket when an active query is hung
      if (this.rejectActiveQuery) {
        const rejectFn = this.rejectActiveQuery;
        this.rejectActiveQuery = null;
        rejectFn(new Error('Connection terminated due to client destroy'));
      }
    } else {
      this.pool.cleanReleases += 1;
    }
  }
}

class BoundedHealthMockPool extends EventEmitter {
  public readonly config: PoolConfig;
  public readonly max: number;
  public clients: BoundedHealthMockClient[] = [];
  public connectCalls = 0;
  public activeClients = 0;
  public maxConcurrentClients = 0;
  public totalQueries = 0;
  public activeQueries = 0;
  public maxConcurrentQueries = 0;
  public cleanReleases = 0;
  public destroyedReleases = 0;
  public selectOneMode: 'healthy' | 'hang-abortable' | 'hang-until-manual-resolve' = 'healthy';
  public hangConnect = false;
  public pendingConnectResolvers: Array<() => void> = [];
  public pendingManualQueryResolvers: Array<() => void> = [];
  private nextClientId = 1;

  constructor(config: PoolConfig, max = 2) {
    super();
    this.config = config;
    this.max = max;
  }

  async connect(): Promise<BoundedHealthMockClient> {
    this.connectCalls += 1;

    if (this.hangConnect) {
      await new Promise<void>((resolve) => {
        this.pendingConnectResolvers.push(resolve);
      });
    }

    if (this.activeClients >= this.max) {
      throw new Error(`Mock pool exhausted (max=${this.max})`);
    }

    this.activeClients += 1;
    this.maxConcurrentClients = Math.max(this.maxConcurrentClients, this.activeClients);
    const client = new BoundedHealthMockClient(this.nextClientId++, this);
    this.clients.push(client);
    return client;
  }

  async query(sql: string) {
    const c = await this.connect();
    try {
      return await c.query(sql);
    } finally {
      c.release();
    }
  }

  async end() {
    this.pendingConnectResolvers = [];
    this.pendingManualQueryResolvers = [];
  }
}

/**
 * Session-aware PostgreSQL advisory lock mock supporting post-callback async errors
 * and configurable pg_advisory_unlock boolean return values.
 */
class HardeningLockMockClient extends EventEmitter {
  public readonly id: number;
  public readonly statements: string[] = [];
  public released = false;
  public destroyedOnRelease = false;
  private readonly pool: HardeningLockMockPool;

  constructor(id: number, pool: HardeningLockMockPool) {
    super();
    this.id = id;
    this.pool = pool;
  }

  async query(sql: string, params: any[] = []) {
    this.statements.push(sql);

    if (sql.includes('pg_try_advisory_lock')) {
      const key = `${params[0]}:${params[1]}`;
      const owner = this.pool.heldLocks.get(key);
      if (owner === undefined || owner === this.id) {
        this.pool.heldLocks.set(key, this.id);
        return { rows: [{ locked: true }] };
      }
      return { rows: [{ locked: false }] };
    }

    if (sql.includes('pg_advisory_unlock')) {
      if (this.pool.onUnlockQuery) {
        await this.pool.onUnlockQuery(this);
      }
      if (this.pool.forceUnlockReturnFalse) {
        return { rows: [{ unlocked: false }] };
      }
      const key = `${params[0]}:${params[1]}`;
      if (this.pool.heldLocks.get(key) === this.id) {
        this.pool.heldLocks.delete(key);
        return { rows: [{ unlocked: true }] };
      }
      return { rows: [{ unlocked: false }] };
    }

    return { rows: [{ ok: 1 }] };
  }

  release(err?: Error | boolean) {
    if (this.released) {
      return;
    }
    this.released = true;
    this.destroyedOnRelease = Boolean(err);
    if (this.destroyedOnRelease) {
      for (const [key, owner] of this.pool.heldLocks.entries()) {
        if (owner === this.id) {
          this.pool.heldLocks.delete(key);
        }
      }
    }
  }
}

class HardeningLockMockPool extends EventEmitter {
  public readonly config: PoolConfig;
  public readonly heldLocks = new Map<string, number>();
  public readonly clients: HardeningLockMockClient[] = [];
  public forceUnlockReturnFalse = false;
  public onUnlockQuery: ((client: HardeningLockMockClient) => Promise<void> | void) | null = null;
  private nextClientId = 1;

  constructor(config: PoolConfig) {
    super();
    this.config = config;
  }

  async connect() {
    const client = new HardeningLockMockClient(this.nextClientId++, this);
    this.clients.push(client);
    return client;
  }

  async query(sql: string, params: any[] = []) {
    const client = await this.connect();
    try {
      return await client.query(sql, params);
    } finally {
      client.release();
    }
  }

  async end() {
    this.heldLocks.clear();
  }
}

describe('Phase 11B.1.7 Step 3B.1.1 — Health Probe Resource Safety & Migration Lock Hardening', () => {
  afterEach(async () => {
    await closeDb();
  });

  describe('1. Bounded health probe resource safety (pingDatabase)', () => {
    test('repeated and concurrent hanging SELECT 1 probes remain bounded and do not exhaust a small pool', async () => {
      let mockPool: BoundedHealthMockPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new BoundedHealthMockPool(cfg, 2);
          return mockPool as any;
        },
      });

      // Reset counters after initDb's own startup SELECT 1
      const initConnects = mockPool!.connectCalls;
      const initQueries = mockPool!.totalQueries;
      mockPool!.maxConcurrentClients = 0;
      mockPool!.maxConcurrentQueries = 0;

      // Case A: Non-aborting hanging query (simulates driver/query that refuses to cancel on release)
      mockPool!.selectOneMode = 'hang-until-manual-resolve';

      // First batch: 8 concurrent probes coalesce onto a SINGLE in-flight query
      const startedConcurrent = Date.now();
      const concurrentResults = await Promise.all(
        Array.from({ length: 8 }, () => pingDatabase(70))
      );
      const elapsedConcurrent = Date.now() - startedConcurrent;

      assert.deepEqual(concurrentResults, Array(8).fill(false));
      assert.ok(elapsedConcurrent < 500, `Concurrent probes must stay bounded, took ${elapsedConcurrent}ms`);
      assert.equal(
        mockPool!.connectCalls - initConnects,
        1,
        'Concurrent health probes must coalesce onto exactly 1 pool.connect()'
      );
      assert.equal(
        mockPool!.totalQueries - initQueries,
        1,
        'Concurrent health probes must issue at most 1 SELECT 1 query'
      );

      // Repeated sequential probes while that 1 query is still stalled MUST NOT queue new queries
      for (let i = 0; i < 10; i++) {
        const ok = await pingDatabase(70);
        assert.equal(ok, false);
      }
      assert.equal(
        mockPool!.connectCalls - initConnects,
        1,
        'Repeated probes while a timed-out query is still hanging must NOT create new pool queries'
      );
      assert.equal(mockPool!.maxConcurrentQueries, 1);

      // Pool still has capacity for normal application queries (not exhausted!)
      const appRes = await mockPool!.query('SELECT 2');
      assert.equal(appRes.rows[0]['?column?'], 1);

      // Even if the stale timed-out query eventually resolves later, it must NOT report readiness
      assert.equal(mockPool!.pendingManualQueryResolvers.length, 1);
      mockPool!.pendingManualQueryResolvers.shift()!();
      await new Promise((r) => setTimeout(r, 15));

      // Now switch back to healthy mode and verify recovery works and preserves healthy connections
      mockPool!.selectOneMode = 'healthy';
      const cleanBefore = mockPool!.cleanReleases;
      const destroyedBefore = mockPool!.destroyedReleases;

      const recovered = await pingDatabase(300);
      assert.equal(recovered, true);
      assert.equal(
        mockPool!.cleanReleases,
        cleanBefore + 1,
        'Healthy probe must return shared pool connection cleanly'
      );
      assert.equal(
        mockPool!.destroyedReleases,
        destroyedBefore,
        'Healthy probe must never destroy healthy shared pool connections'
      );
    });

    test('abortable hanging PostgreSQL probe destroys only the hung client, frees pool slot, and allows normal traffic', async () => {
      let mockPool: BoundedHealthMockPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new BoundedHealthMockPool(cfg, 2);
          return mockPool as any;
        },
      });

      mockPool!.selectOneMode = 'hang-abortable';
      mockPool!.maxConcurrentClients = 0;
      mockPool!.maxConcurrentQueries = 0;

      // Run 5 repeated sequential timed-out health probes on a max=2 pool
      for (let i = 0; i < 5; i++) {
        const started = Date.now();
        const ok = await pingDatabase(60);
        const elapsed = Date.now() - started;
        assert.equal(ok, false);
        assert.ok(elapsed < 400, `Probe ${i} must stay bounded, took ${elapsed}ms`);
        // Each hung client was destroyed on timeout, so activeClients immediately drops back to 0
        assert.equal(mockPool!.activeClients, 0, 'Hung client must be reclaimed from pool on timeout');
      }

      assert.equal(mockPool!.maxConcurrentClients, 1, 'Never more than 1 active health client at once');
      assert.equal(mockPool!.maxConcurrentQueries, 1, 'Never more than 1 active health query at once');
      assert.equal(mockPool!.destroyedReleases, 5, 'Only the 5 hung clients should be destroyed');

      // Normal application query still works cleanly on the pool
      const appRes = await mockPool!.query('SELECT 42');
      assert.equal(appRes.rows[0]['?column?'], 1);
      assert.equal(mockPool!.activeClients, 0);
    });

    test('hanging pool.connect() stays single-flight bounded and late-acquired client is released cleanly without reporting ready', async () => {
      let mockPool: BoundedHealthMockPool | null = null;
      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new BoundedHealthMockPool(cfg, 2);
          return mockPool as any;
        },
      });

      const connectsBefore = mockPool!.connectCalls;
      const queriesBefore = mockPool!.totalQueries;
      const cleanBefore = mockPool!.cleanReleases;
      const destroyedBefore = mockPool!.destroyedReleases;

      mockPool!.hangConnect = true;

      // Fire concurrent + sequential probes while pool.connect() is stalled
      const batch1 = await Promise.all([pingDatabase(60), pingDatabase(60), pingDatabase(60)]);
      const seq1 = await pingDatabase(60);
      const seq2 = await pingDatabase(60);

      assert.deepEqual(batch1, [false, false, false]);
      assert.equal(seq1, false);
      assert.equal(seq2, false);
      assert.equal(
        mockPool!.connectCalls - connectsBefore,
        1,
        'Repeated probes while connect() is stalled must never queue unbounded connect calls'
      );
      assert.equal(mockPool!.totalQueries, queriesBefore, 'No SELECT 1 should run before connect resolves');

      // Unblock the late connect() — client should be returned cleanly (not destroyed) and no SELECT 1 executed
      mockPool!.hangConnect = false;
      assert.equal(mockPool!.pendingConnectResolvers.length, 1);
      mockPool!.pendingConnectResolvers.shift()!();
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(mockPool!.totalQueries, queriesBefore, 'Timed-out late connect must not run SELECT 1');
      assert.equal(mockPool!.cleanReleases, cleanBefore + 1, 'Late healthy connect must be released cleanly');
      assert.equal(mockPool!.destroyedReleases, destroyedBefore, 'Late healthy connect must not be destroyed');
      assert.equal(mockPool!.activeClients, 0);

      // Next probe succeeds cleanly
      assert.equal(await pingDatabase(300), true);
    });

    test('PGlite health probe behavior is preserved and remains single-flight bounded when stalled', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3b1-1-pglite-'));
      let stallNext = false;
      let pgliteSelectOneCount = 0;
      let releaseStall: (() => void) | null = null;

      try {
        const { PGlite } = await import('@electric-sql/pglite');
        await initDb({
          dataDir: tmpDir,
          createPglite: (dir) => {
            const real = new PGlite(dir);
            const origQuery = real.query.bind(real);
            (real as any).query = async (sqlText: string, params?: any[]) => {
              if (sqlText.trim() === 'SELECT 1' && stallNext) {
                pgliteSelectOneCount += 1;
                await new Promise<void>((resolve) => {
                  releaseStall = resolve;
                });
              }
              return await origQuery(sqlText, params);
            };
            return real;
          },
        });

        // Healthy PGlite probe succeeds
        assert.equal(await pingDatabase(1000), true);

        // Stalled PGlite probe remains bounded to 1 in-flight query
        stallNext = true;
        const results = await Promise.all([pingDatabase(60), pingDatabase(60), pingDatabase(60)]);
        const extra = await pingDatabase(60);
        assert.deepEqual(results, [false, false, false]);
        assert.equal(extra, false);
        assert.equal(pgliteSelectOneCount, 1, 'PGlite health probes must remain single-flight bounded');

        // Unblock and verify recovery
        stallNext = false;
        releaseStall!();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(await pingDatabase(1000), true);
      } finally {
        await closeDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('2. PostgreSQL migration advisory lock connection-loss & unlock validation', () => {
    test('detects async connection error emitted after migration callback final SQL and refuses to return success', async () => {
      let mockPool: HardeningLockMockPool | null = null;
      const lockLogs: string[] = [];

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new HardeningLockMockPool(cfg);
          return mockPool as any;
        },
      });

      // Case A: Connection error fires right after callback's final SQL query, before callback returns
      await assert.rejects(
        () =>
          withPostgresMigrationLock(
            async (client) => {
              await client.exec('CREATE TABLE IF NOT EXISTS step3b1_1_check (id INT)');
              // Final SQL succeeded, then async connection error arrives before callback returns
              const activeClient = mockPool!.clients[mockPool!.clients.length - 1];
              activeClient.emit(
                'error',
                new Error('socket reset on postgresql://app:SecretPwd123@db.example.com:5432/prod')
              );
              return 'MUST_NOT_RETURN_SUCCESS';
            },
            { lockTimeoutMs: 500, onLockLog: (m) => lockLogs.push(m) }
          ),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'MIGRATION_LOCK_CONNECTION_FAILED');
          assert.equal(err.message.includes('SecretPwd123'), false);
          return true;
        }
      );

      const postSqlClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(postSqlClient.released, true);
      assert.equal(
        postSqlClient.destroyedOnRelease,
        true,
        'Broken dedicated connection must be destroyed and never returned to pool'
      );
      assert.equal(
        postSqlClient.statements.some((s) => s.includes('pg_advisory_unlock')),
        false,
        'Unlock query should be skipped when connection is already broken'
      );
      assert.equal(mockPool!.heldLocks.size, 0);
      assert.ok(lockLogs.every((l) => !l.includes('SecretPwd123')));

      // Case B: Connection error fires AFTER callback returns, during pg_advisory_unlock cleanup
      mockPool!.onUnlockQuery = async (client) => {
        client.emit(
          'error',
          new Error('connection dropped during unlock postgresql://app:SecretPwd123@db.example.com:5432/prod')
        );
      };

      await assert.rejects(
        () =>
          withPostgresMigrationLock(
            async (client) => {
              await client.exec('SELECT 1');
              return 'MUST_NOT_RETURN_SUCCESS_EITHER';
            },
            { lockTimeoutMs: 500, onLockLog: (m) => lockLogs.push(m) }
          ),
        (err: any) => {
          assert.ok(err instanceof DatabaseInitializationError);
          assert.equal(err.code, 'MIGRATION_LOCK_CONNECTION_FAILED');
          return true;
        }
      );
      mockPool!.onUnlockQuery = null;

      const duringUnlockClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(duringUnlockClient.released, true);
      assert.equal(duringUnlockClient.destroyedOnRelease, true);
      assert.equal(mockPool!.heldLocks.size, 0);
      assert.ok(lockLogs.every((l) => !l.includes('SecretPwd123')));
    });

    test('destroys dedicated client when pg_advisory_unlock returns false', async () => {
      let mockPool: HardeningLockMockPool | null = null;
      const lockLogs: string[] = [];

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new HardeningLockMockPool(cfg);
          return mockPool as any;
        },
      });

      mockPool!.forceUnlockReturnFalse = true;

      await withPostgresMigrationLock(
        async (client) => {
          await client.exec('SELECT 1');
        },
        { lockTimeoutMs: 500, onLockLog: (m) => lockLogs.push(m) }
      );

      const migClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.ok(
        migClient.statements.some((s) => s.includes('pg_advisory_unlock')),
        'pg_advisory_unlock must have been executed'
      );
      assert.equal(migClient.released, true);
      assert.equal(
        migClient.destroyedOnRelease,
        true,
        'pg_advisory_unlock returning false must treat cleanup as unsuccessful and destroy the dedicated client'
      );
      assert.equal(
        mockPool!.heldLocks.size,
        0,
        'Destroying the dedicated connection clears any remaining session lock'
      );
      assert.ok(
        lockLogs.some((l) => l.includes('pg_advisory_unlock') && l.includes('false')),
        'Sanitized cleanup failure should be logged'
      );
      assert.ok(lockLogs.every((l) => !l.includes('SecretPwd123')));
    });

    test('existing successful lock/unlock behavior remains unchanged and returns clean connection to pool', async () => {
      let mockPool: HardeningLockMockPool | null = null;

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new HardeningLockMockPool(cfg);
          return mockPool as any;
        },
      });

      const lockKeyStr = `${POSTGRES_MIGRATION_ADVISORY_LOCK_KEY.classId}:${POSTGRES_MIGRATION_ADVISORY_LOCK_KEY.objId}`;
      let lockHeldDuringCallback = false;

      const result = await withPostgresMigrationLock(async (client) => {
        lockHeldDuringCallback = mockPool!.heldLocks.has(lockKeyStr);
        await client.exec('CREATE TABLE IF NOT EXISTS healthy_mig (id INT)');
        return { applied: 1 };
      });

      assert.deepEqual(result, { applied: 1 });
      assert.equal(lockHeldDuringCallback, true);
      assert.equal(mockPool!.heldLocks.size, 0);

      const migClient = mockPool!.clients[mockPool!.clients.length - 1];
      assert.ok(migClient.statements[0].includes('pg_try_advisory_lock'));
      assert.ok(migClient.statements[migClient.statements.length - 1].includes('pg_advisory_unlock'));
      assert.equal(migClient.released, true);
      assert.equal(
        migClient.destroyedOnRelease,
        false,
        'Healthy lock/unlock cycle must return the dedicated client cleanly to the pool'
      );
    });

    test('preserves original migration callback error even when connection breaks or unlock returns false', async () => {
      let mockPool: HardeningLockMockPool | null = null;
      const lockLogs: string[] = [];

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:SecretPwd123@db.example.com:5432/prod',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          mockPool = new HardeningLockMockPool(cfg);
          return mockPool as any;
        },
      });

      // Sub-case A: Callback fails cleanly -> original error preserved, lock released, client released cleanly
      await assert.rejects(
        () =>
          withPostgresMigrationLock(
            async (client) => {
              await client.exec('SELECT 1');
              throw new Error('ORIGINAL_DDL_FAILURE_CLEAN');
            },
            { lockTimeoutMs: 500, onLockLog: (m) => lockLogs.push(m) }
          ),
        /ORIGINAL_DDL_FAILURE_CLEAN/
      );
      const clientA = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(clientA.released, true);
      assert.equal(clientA.destroyedOnRelease, false);
      assert.equal(mockPool!.heldLocks.size, 0);

      // Sub-case B: Connection breaks AND callback throws -> original error preserved, client destroyed
      await assert.rejects(
        () =>
          withPostgresMigrationLock(
            async () => {
              const activeClient = mockPool!.clients[mockPool!.clients.length - 1];
              activeClient.emit('error', new Error('async disconnect'));
              throw new Error('ORIGINAL_DDL_FAILURE_WITH_BROKEN_CONN');
            },
            { lockTimeoutMs: 500, onLockLog: (m) => lockLogs.push(m) }
          ),
        /ORIGINAL_DDL_FAILURE_WITH_BROKEN_CONN/
      );
      const clientB = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(clientB.released, true);
      assert.equal(clientB.destroyedOnRelease, true);
      assert.equal(mockPool!.heldLocks.size, 0);

      // Sub-case C: Callback throws AND pg_advisory_unlock returns false -> original error preserved, client destroyed
      mockPool!.forceUnlockReturnFalse = true;
      await assert.rejects(
        () =>
          withPostgresMigrationLock(
            async (client) => {
              await client.exec('SELECT 1');
              throw new Error('ORIGINAL_DDL_FAILURE_WITH_UNLOCK_FALSE');
            },
            { lockTimeoutMs: 500, onLockLog: (m) => lockLogs.push(m) }
          ),
        /ORIGINAL_DDL_FAILURE_WITH_UNLOCK_FALSE/
      );
      const clientC = mockPool!.clients[mockPool!.clients.length - 1];
      assert.equal(clientC.released, true);
      assert.equal(clientC.destroyedOnRelease, true);
      assert.equal(mockPool!.heldLocks.size, 0);
    });
  });
});

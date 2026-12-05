import test, { describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PoolConfig } from 'pg';
import {
  DB_POOL_DEFAULTS,
  DB_POOL_LIMITS,
  parseDatabasePoolConfig,
  parseDatabaseSslConfig,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import {
  buildPgPoolConfig,
  closeDb,
  executeTransaction,
  getRawPgClient,
  initDb,
  registerPoolErrorListener,
  sanitizeDatabaseErrorMessage,
} from '../backend/src/db/index.ts';
import { createApp } from '../backend/src/app.ts';

const SAMPLE_VALID_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvSampleCertBodyForTest==',
  '-----END CERTIFICATE-----',
].join('\n');

class MockPgPool extends EventEmitter {
  public readonly receivedConfig: PoolConfig;
  public connectCalled = false;
  public errorListenerCountAtConnect = 0;
  public ended = false;
  public readonly executedSql: string[] = [];

  constructor(config: PoolConfig) {
    super();
    this.receivedConfig = config;
  }

  async connect() {
    this.connectCalled = true;
    this.errorListenerCountAtConnect = this.listenerCount('error');
    const pool = this;
    return {
      async query(sql: string, _params?: any[]) {
        pool.executedSql.push(sql);
        if (sql.includes('FAIL_TX')) {
          throw new Error('simulated query failure');
        }
        return { rows: [{ ok: 1 }] };
      },
      release() {},
    };
  }

  async query(sql: string, _params?: any[]) {
    this.executedSql.push(sql);
    return { rows: [{ ok: 1 }] };
  }

  async end() {
    this.ended = true;
  }
}

describe('Phase 11B.1.7 Step 3A — PostgreSQL Pool Resilience & Configuration', () => {
  afterEach(async () => {
    await closeDb();
  });

  describe('1. Pool error listener & sanitized idle-client error handling', () => {
    test('registers pool.on("error") immediately before pool.connect() and handles idle-client errors safely without throwing', async () => {
      const logs: string[] = [];
      let createdPool: MockPgPool | null = null;

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://finance_admin:SuperSecretDbPwd99@db.internal:5432/finance',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          createdPool = new MockPgPool(cfg);
          return createdPool as any;
        },
        onPoolErrorLog: (msg) => logs.push(msg),
      });

      assert.ok(createdPool, 'Pool factory must be invoked');
      assert.equal(createdPool!.connectCalled, true);
      assert.equal(
        createdPool!.errorListenerCountAtConnect,
        1,
        'pool.on("error") must be registered before initial pool.connect()'
      );
      assert.equal(createdPool!.listenerCount('error'), 1);

      // Simulate unexpected idle client disconnect containing sensitive credentials, token, PEM, and SQL params
      const idleErr = Object.assign(
        new Error(
          `terminating connection for postgresql://finance_admin:SuperSecretDbPwd99@db.internal:5432/finance ` +
            `password=InlineSecret123 Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig ` +
            `Key (email)=(alice@example.com) parameters: [$1 = 'topsecret'] ${SAMPLE_VALID_PEM}`
        ),
        { code: '57P01' }
      );

      assert.doesNotThrow(() => {
        createdPool!.emit('error', idleErr);
      });

      assert.equal(logs.length, 1);
      const logged = logs[0];
      assert.match(logged, /\[PostgreSQL Pool\] Unexpected error on idle client:/);
      assert.match(logged, /\[57P01\]/);
      assert.equal(logged.includes('SuperSecretDbPwd99'), false, 'Must not log DB URL password');
      assert.equal(logged.includes('finance_admin:'), false, 'Must not log DB URL username');
      assert.equal(logged.includes('InlineSecret123'), false, 'Must not log password= parameter');
      assert.equal(logged.includes('eyJhbGciOiJIUzI1NiJ9'), false, 'Must not log Bearer token');
      assert.equal(logged.includes('alice@example.com'), false, 'Must not log Key constraint values');
      assert.equal(logged.includes('topsecret'), false, 'Must not log SQL parameter values');
      assert.equal(
        logged.includes('MIIBIjANBgkqhkiG9w0'),
        false,
        'Must not log PEM certificate contents'
      );
    });

    test('registerPoolErrorListener never throws on malformed error payloads or failing logger callbacks', () => {
      const emitter = new EventEmitter();
      registerPoolErrorListener(emitter as any, () => {
        throw new Error('logger transport failed');
      });

      assert.doesNotThrow(() => emitter.emit('error', new Error('idle reset')));
      assert.doesNotThrow(() => emitter.emit('error', null));
      assert.doesNotThrow(() => emitter.emit('error', { weird: true }));

      assert.equal(
        sanitizeDatabaseErrorMessage(
          new Error('failed postgres://u:p@host:5432/db token=abc123')
        ).includes('p@host'),
        false
      );
      assert.equal(
        sanitizeDatabaseErrorMessage(
          new Error('failed postgres://u:p@host:5432/db token=abc123')
        ).includes('abc123'),
        false
      );
    });

    test('preserves existing pg.Pool query and transaction commit/rollback behavior', async () => {
      let createdPool: MockPgPool | null = null;

      await initDb({
        envMap: {
          NODE_ENV: 'development',
          DATABASE_URL: 'postgresql://dev:dev@127.0.0.1:5432/finance_dev',
          DATABASE_SSL: 'false',
        },
        createPgPool: (cfg) => {
          createdPool = new MockPgPool(cfg);
          return createdPool as any;
        },
      });

      const client = await getRawPgClient();
      const qRes = await client.query('SELECT 42');
      assert.deepEqual(qRes.rows, [{ ok: 1 }]);

      const txResult = await executeTransaction(async (tx) => {
        await tx.query('INSERT INTO test_tx VALUES (1)');
        return 'committed';
      });
      assert.equal(txResult, 'committed');
      assert.ok(createdPool!.executedSql.includes('BEGIN'));
      assert.ok(createdPool!.executedSql.includes('COMMIT'));

      await assert.rejects(
        () =>
          executeTransaction(async (tx) => {
            await tx.query('FAIL_TX');
          }),
        /simulated query failure/
      );
      assert.ok(createdPool!.executedSql.includes('ROLLBACK'));
    });
  });

  describe('2. Configurable PostgreSQL pool settings', () => {
    test('uses documented production-safe defaults when env vars are unset or container placeholders', () => {
      const cfg = parseDatabasePoolConfig({});
      assert.deepEqual(cfg, {
        max: DB_POOL_DEFAULTS.max,
        connectionTimeoutMillis: DB_POOL_DEFAULTS.connectionTimeoutMillis,
        idleTimeoutMillis: DB_POOL_DEFAULTS.idleTimeoutMillis,
        statementTimeoutMillis: DB_POOL_DEFAULTS.statementTimeoutMillis,
      });

      const fromPlaceholders = parseDatabasePoolConfig({
        DB_POOL_MAX: 'DB_POOL_MAX',
        DB_CONNECT_TIMEOUT_MS: 'MY_DB_CONNECT_TIMEOUT_MS',
        DB_IDLE_TIMEOUT_MS: 'undefined',
        DB_STATEMENT_TIMEOUT_MS: 'null',
      });
      assert.deepEqual(fromPlaceholders, cfg);

      const sslFromPlaceholders = parseDatabaseSslConfig({
        DATABASE_SSL: 'DATABASE_SSL',
        DATABASE_SSL_CA: 'DATABASE_SSL_CA',
        DATABASE_SSL_CA_PATH: 'MY_DATABASE_SSL_CA_PATH',
      });
      assert.equal(sslFromPlaceholders.enabled, false);
    });

    test('accepts valid custom values including boundary min and max limits', () => {
      const custom = parseDatabasePoolConfig({
        DB_POOL_MAX: '25',
        DB_CONNECT_TIMEOUT_MS: '15000',
        DB_IDLE_TIMEOUT_MS: '45000',
        DB_STATEMENT_TIMEOUT_MS: '60000',
      });
      assert.deepEqual(custom, {
        max: 25,
        connectionTimeoutMillis: 15000,
        idleTimeoutMillis: 45000,
        statementTimeoutMillis: 60000,
      });

      const minBounds = parseDatabasePoolConfig({
        DB_POOL_MAX: String(DB_POOL_LIMITS.max.min),
        DB_CONNECT_TIMEOUT_MS: String(DB_POOL_LIMITS.connectionTimeoutMillis.min),
        DB_IDLE_TIMEOUT_MS: String(DB_POOL_LIMITS.idleTimeoutMillis.min),
        DB_STATEMENT_TIMEOUT_MS: String(DB_POOL_LIMITS.statementTimeoutMillis.min),
      });
      assert.equal(minBounds.max, DB_POOL_LIMITS.max.min);
      assert.equal(minBounds.connectionTimeoutMillis, DB_POOL_LIMITS.connectionTimeoutMillis.min);

      const maxBounds = parseDatabasePoolConfig({
        DB_POOL_MAX: String(DB_POOL_LIMITS.max.max),
        DB_CONNECT_TIMEOUT_MS: String(DB_POOL_LIMITS.connectionTimeoutMillis.max),
        DB_IDLE_TIMEOUT_MS: String(DB_POOL_LIMITS.idleTimeoutMillis.max),
        DB_STATEMENT_TIMEOUT_MS: String(DB_POOL_LIMITS.statementTimeoutMillis.max),
      });
      assert.equal(maxBounds.max, DB_POOL_LIMITS.max.max);
      assert.equal(maxBounds.statementTimeoutMillis, DB_POOL_LIMITS.statementTimeoutMillis.max);
    });

    test('rejects invalid, empty, negative, zero, decimal, and out-of-range values for all pool variables', () => {
      const vars = [
        { name: 'DB_POOL_MAX', belowMin: '0', aboveMax: '101' },
        { name: 'DB_CONNECT_TIMEOUT_MS', belowMin: '499', aboveMax: '120001' },
        { name: 'DB_IDLE_TIMEOUT_MS', belowMin: '999', aboveMax: '600001' },
        { name: 'DB_STATEMENT_TIMEOUT_MS', belowMin: '999', aboveMax: '300001' },
      ] as const;

      for (const item of vars) {
        const invalidValues = [
          '',
          '   ',
          '0',
          '-1',
          '-5000',
          '10.5',
          '1000.01',
          'abc',
          '10ms',
          'NaN',
          'Infinity',
          item.belowMin,
          item.aboveMax,
        ];

        for (const badVal of invalidValues) {
          assert.throws(
            () => parseDatabasePoolConfig({ [item.name]: badVal }),
            new RegExp(`Invalid ${item.name}`),
            `Expected ${item.name}="${badVal}" to be rejected`
          );

          assert.throws(
            () => validateProductionSecurityEnv({ [item.name]: badVal }),
            new RegExp(`Invalid ${item.name}`),
            `Expected validateProductionSecurityEnv to reject ${item.name}="${badVal}"`
          );
        }
      }
    });

    test('passes validated pool settings through buildPgPoolConfig and initDb to pg.Pool', async () => {
      let capturedConfig: PoolConfig | null = null;

      await initDb({
        envMap: {
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://app:secret@db.example.com:5432/finance',
          DB_POOL_MAX: '18',
          DB_CONNECT_TIMEOUT_MS: '8500',
          DB_IDLE_TIMEOUT_MS: '40000',
          DB_STATEMENT_TIMEOUT_MS: '20000',
          DATABASE_SSL: 'true',
        },
        createPgPool: (cfg) => {
          capturedConfig = cfg;
          return new MockPgPool(cfg) as any;
        },
      });

      assert.ok(capturedConfig);
      assert.equal(capturedConfig!.max, 18);
      assert.equal(capturedConfig!.connectionTimeoutMillis, 8500);
      assert.equal(capturedConfig!.idleTimeoutMillis, 40000);
      assert.equal(capturedConfig!.statement_timeout, 20000);
      assert.deepEqual(capturedConfig!.ssl, { rejectUnauthorized: true });
    });
  });

  describe('3. PostgreSQL SSL/TLS configuration & validation', () => {
    test('keeps SSL disabled for local development when DATABASE_SSL is unset or false/disable', () => {
      const localDefault = parseDatabaseSslConfig({
        NODE_ENV: 'development',
        DATABASE_URL: 'postgresql://postgres:local@127.0.0.1:5432/finance_dev',
      });
      assert.equal(localDefault.enabled, false);
      assert.equal(localDefault.mode, 'disable');

      const explicitFalse = parseDatabaseSslConfig({
        DATABASE_SSL: 'false',
        DATABASE_URL: 'postgresql://postgres:local@127.0.0.1:5432/finance_dev',
      });
      assert.equal(explicitFalse.enabled, false);

      const explicitDisable = parseDatabaseSslConfig({
        DATABASE_SSL: 'disable',
      });
      assert.equal(explicitDisable.enabled, false);

      const poolCfg = buildPgPoolConfig('postgresql://postgres:local@127.0.0.1:5432/finance_dev', {
        NODE_ENV: 'development',
      });
      assert.equal(poolCfg.ssl, false);
    });

    test('enables SSL with strict certificate verification (rejectUnauthorized: true) and supports custom inline or file PEM CA', () => {
      const verified = parseDatabaseSslConfig({ DATABASE_SSL: 'true' });
      assert.equal(verified.enabled, true);
      assert.equal(verified.mode, 'verify-full');
      assert.equal(verified.rejectUnauthorized, true);
      assert.equal(verified.ca, undefined);

      const verifyFull = parseDatabaseSslConfig({ DATABASE_SSL: 'verify-full' });
      assert.equal(verifyFull.enabled, true);
      assert.equal(verifyFull.rejectUnauthorized, true);

      // Inline escaped-newline CA
      const inlineEscaped = SAMPLE_VALID_PEM.replace(/\n/g, '\\n');
      const withInlineCa = buildPgPoolConfig('postgresql://app:pw@db.example.com:5432/prod', {
        DATABASE_SSL: 'true',
        DATABASE_SSL_CA: inlineEscaped,
      });
      assert.deepEqual(withInlineCa.ssl, {
        rejectUnauthorized: true,
        ca: SAMPLE_VALID_PEM,
      });

      // Custom CA from file path
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3a-ca-'));
      const caFile = path.join(tmpDir, 'root-ca.pem');
      fs.writeFileSync(caFile, SAMPLE_VALID_PEM, 'utf8');
      try {
        const withFileCa = buildPgPoolConfig('postgresql://app:pw@db.example.com:5432/prod', {
          DATABASE_SSL: 'true',
          DATABASE_SSL_CA_PATH: caFile,
        });
        assert.deepEqual(withFileCa.ssl, {
          rejectUnauthorized: true,
          ca: SAMPLE_VALID_PEM,
        });
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('rejects invalid, insecure, incomplete, and conflicting SSL configurations without leaking cert contents', () => {
      // Invalid / empty / insecure DATABASE_SSL values
      for (const badSsl of ['', '   ', 'no-verify', 'insecure', 'require', 'yes', '1', 'prefer']) {
        assert.throws(
          () => parseDatabaseSslConfig({ DATABASE_SSL: badSsl }),
          /Invalid DATABASE_SSL/,
          `Expected DATABASE_SSL="${badSsl}" to be rejected`
        );
      }

      // Insecure sslmode=no-verify in DATABASE_URL
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_URL: 'postgresql://app:pw@db.example.com:5432/prod?sslmode=no-verify',
          }),
        /no-verify/i
      );

      // Conflicting DATABASE_SSL=true with sslmode=disable
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_SSL: 'true',
            DATABASE_URL: 'postgresql://app:pw@db.example.com:5432/prod?sslmode=disable',
          }),
        /Incompatible SSL configuration/
      );

      // Conflicting DATABASE_SSL=false with sslmode=verify-full
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_SSL: 'false',
            DATABASE_URL: 'postgresql://app:pw@db.example.com:5432/prod?sslmode=verify-full',
          }),
        /Incompatible SSL configuration/
      );

      // Incomplete: CA provided while SSL disabled
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_SSL: 'false',
            DATABASE_SSL_CA: SAMPLE_VALID_PEM,
          }),
        /Incomplete SSL configuration/
      );

      // Conflicting: both DATABASE_SSL_CA and DATABASE_SSL_CA_PATH provided
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_SSL: 'true',
            DATABASE_SSL_CA: SAMPLE_VALID_PEM,
            DATABASE_SSL_CA_PATH: '/tmp/some-ca.pem',
          }),
        /not both/i
      );

      // Missing CA file path
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_SSL: 'true',
            DATABASE_SSL_CA_PATH: '/nonexistent/path/to/ca-bundle.pem',
          }),
        /Invalid DATABASE_SSL_CA_PATH/
      );

      // Malformed inline CA must fail without echoing secret text
      const bogusSecret = 'NOT_A_CERT_SECRET_MARKER_XYZ123';
      assert.throws(
        () =>
          parseDatabaseSslConfig({
            DATABASE_SSL: 'true',
            DATABASE_SSL_CA: bogusSecret,
          }),
        (err: any) => {
          assert.match(err.message, /Invalid DATABASE_SSL_CA/);
          assert.equal(err.message.includes(bogusSecret), false);
          return true;
        }
      );

      // Malformed CA file content must fail without echoing file contents
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3a-badca-'));
      const badCaFile = path.join(tmpDir, 'bad-ca.pem');
      fs.writeFileSync(badCaFile, bogusSecret, 'utf8');
      try {
        assert.throws(
          () =>
            parseDatabaseSslConfig({
              DATABASE_SSL: 'true',
              DATABASE_SSL_CA_PATH: badCaFile,
            }),
          (err: any) => {
            assert.match(err.message, /Invalid DATABASE_SSL_CA_PATH/);
            assert.equal(err.message.includes(bogusSecret), false);
            return true;
          }
        );
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    test('public health endpoint does not expose internal DB pool or SSL configuration values', async () => {
      const app = createApp({
        getReadinessState: () => ({
          databaseConnected: true,
          migrationsCompleted: true,
          applicationReady: true,
        }),
      });

      const server = await new Promise<import('http').Server>((resolve, reject) => {
        const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        srv.once('error', reject);
      });

      try {
        const addr = server.address();
        assert.ok(addr && typeof addr !== 'string');
        const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
        const bodyText = await res.text();
        assert.equal(res.status, 200);
        for (const forbidden of [
          'DB_POOL_MAX',
          'connectionTimeoutMillis',
          'idleTimeoutMillis',
          'statement_timeout',
          'DATABASE_SSL',
          'rejectUnauthorized',
        ]) {
          assert.equal(
            bodyText.includes(forbidden),
            false,
            `/api/health must not expose ${forbidden}`
          );
        }
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});

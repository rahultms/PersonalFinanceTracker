import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  normalizePgConnectionString,
  parseDatabaseSslConfig,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import { buildPgPoolConfig } from '../backend/src/db/index.ts';

const require = createRequire(import.meta.url);
const ConnectionParameters = require('pg/lib/connection-parameters.js');
const pgConnStringParse = require('pg-connection-string').parse;

const SAMPLE_VALID_PEM = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvSampleCertBodyForTest==',
  '-----END CERTIFICATE-----',
].join('\n');

const SECRET_PASSWORD = 'SuperSecretUrlPassword42XYZ';

describe('Phase 11B.1.7 Step 3A.1 — PostgreSQL SSL Connection-String Precedence Hardening', () => {
  test('confirms actual installed pg / pg-connection-string overwrite hazard that normalization prevents', () => {
    // Raw pg ConnectionParameters uses Object.assign({}, config, parse(config.connectionString)),
    // which wipes out an explicit PoolConfig.ssl custom CA when connectionString contains sslmode.
    const rawParamsWithUrlSslMode = new ConnectionParameters({
      connectionString: `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=verify-full`,
      ssl: { rejectUnauthorized: true, ca: SAMPLE_VALID_PEM },
    });
    assert.equal(
      rawParamsWithUrlSslMode.ssl?.ca,
      undefined,
      'Confirms un-normalized connectionString sslmode overwrites PoolConfig.ssl in installed pg'
    );

    // Raw pg-connection-string with uselibpqcompat=true&sslmode=require downgrades to rejectUnauthorized: false
    const rawLibpqDowngrade = new ConnectionParameters({
      connectionString: `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?uselibpqcompat=true&sslmode=require`,
      ssl: { rejectUnauthorized: true },
    });
    assert.equal(
      rawLibpqDowngrade.ssl?.rejectUnauthorized,
      false,
      'Confirms un-normalized uselibpqcompat=true&sslmode=require downgrades PoolConfig.ssl in installed pg'
    );
  });

  test('DATABASE_SSL=true cannot be downgraded by sslmode=require, prefer, or allow (verified via real pg ConnectionParameters)', () => {
    for (const mode of ['require', 'prefer', 'allow', 'verify-ca', 'verify-full'] as const) {
      const url = `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=${mode}&application_name=pft_api`;
      const poolConfig = buildPgPoolConfig(url, { DATABASE_SSL: 'true' });

      // Normalized connectionString must strip sslmode while preserving unrelated params
      const parsedStr = pgConnStringParse(poolConfig.connectionString);
      assert.equal(parsedStr.ssl, undefined, `sslmode=${mode} must be stripped from connectionString`);
      assert.equal(parsedStr.application_name, 'pft_api');

      // Actual pg ConnectionParameters must resolve strictly verified SSL
      const params = new ConnectionParameters(poolConfig);
      assert.deepEqual(params.ssl, { rejectUnauthorized: true });
      assert.equal(params.application_name, 'pft_api');
      assert.equal(params.database, 'prod');
      assert.equal(params.host, 'db.example.com');
    }
  });

  test('custom CA verification (inline and file) remains intact through real pg ConnectionParameters even when URL includes sslmode/ssl/sslnegotiation', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step3a1-ca-'));
    const caPath = path.join(tmpDir, 'custom-ca.pem');
    fs.writeFileSync(caPath, SAMPLE_VALID_PEM, 'utf8');

    try {
      const urls = [
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=require`,
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=verify-full`,
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=prefer`,
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=allow`,
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=true`,
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslnegotiation=direct`,
      ];

      for (const url of urls) {
        // Inline CA
        const inlineCfg = buildPgPoolConfig(url, {
          DATABASE_SSL: 'true',
          DATABASE_SSL_CA: SAMPLE_VALID_PEM.replace(/\n/g, '\\n'),
        });
        const inlineParams = new ConnectionParameters(inlineCfg);
        assert.equal(inlineParams.ssl.rejectUnauthorized, true);
        assert.equal(inlineParams.ssl.ca, SAMPLE_VALID_PEM);

        // File CA
        const fileCfg = buildPgPoolConfig(url, {
          DATABASE_SSL: 'true',
          DATABASE_SSL_CA_PATH: caPath,
        });
        const fileParams = new ConnectionParameters(fileCfg);
        assert.equal(fileParams.ssl.rejectUnauthorized, true);
        assert.equal(fileParams.ssl.ca, SAMPLE_VALID_PEM);

        if (url.includes('sslnegotiation=direct')) {
          assert.equal(inlineParams.sslnegotiation, 'direct');
          assert.equal(fileParams.sslnegotiation, 'direct');
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('sslmode=no-verify, ssl=no-verify, uselibpqcompat, and URL file cert params are strictly rejected without leaking credentials', () => {
    const forbiddenUrls = [
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=no-verify`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=no-verify`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?uselibpqcompat=true&sslmode=require`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?uselibpqcompat=false&sslmode=verify-full`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslrootcert=/etc/ssl/ca.pem`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslcert=/etc/ssl/client.crt`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslkey=/etc/ssl/client.key`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=unknown-mode`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=maybe`,
    ];

    for (const url of forbiddenUrls) {
      for (const envMap of [{}, { DATABASE_SSL: 'true' }, { DATABASE_SSL: 'false' }] as NodeJS.ProcessEnv[]) {
        assert.throws(
          () => buildPgPoolConfig(url, envMap),
          (err: any) => {
            assert.ok(err instanceof Error);
            assert.equal(
              err.message.includes(SECRET_PASSWORD),
              false,
              'Error message must never expose connection-string password'
            );
            return true;
          },
          `Expected URL "${url.replace(SECRET_PASSWORD, '***')}" to be rejected`
        );
      }
    }
  });

  test('sslmode=disable and ssl=false conflict with explicit DATABASE_SSL=true', () => {
    for (const url of [
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=disable`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=false`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=0`,
    ]) {
      assert.throws(
        () => buildPgPoolConfig(url, { DATABASE_SSL: 'true' }),
        (err: any) => {
          assert.match(err.message, /Incompatible SSL configuration/);
          assert.equal(err.message.includes(SECRET_PASSWORD), false);
          return true;
        }
      );
    }
  });

  test('DATABASE_SSL=false rejects conflicting TLS parameters and never accidentally enables TLS (even with PGSSLMODE set)', () => {
    const conflictingTlsUrls = [
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?sslmode=require`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?sslmode=verify-ca`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?sslmode=verify-full`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?sslmode=prefer`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?sslmode=allow`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?ssl=true`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?ssl=1`,
      `postgresql://app:${SECRET_PASSWORD}@127.0.0.1:5432/dev?sslnegotiation=direct`,
    ];

    for (const url of conflictingTlsUrls) {
      assert.throws(
        () => buildPgPoolConfig(url, { DATABASE_SSL: 'false' }),
        (err: any) => {
          assert.match(err.message, /Incompatible SSL configuration/);
          assert.equal(err.message.includes(SECRET_PASSWORD), false);
          return true;
        },
        `Expected DATABASE_SSL=false to reject conflicting TLS URL`
      );
    }

    // Valid local dev URLs with DATABASE_SSL=false stay strictly ssl: false even if PGSSLMODE is polluted
    const prevPgSslMode = process.env.PGSSLMODE;
    process.env.PGSSLMODE = 'no-verify';
    try {
      for (const localUrl of [
        `postgresql://dev:${SECRET_PASSWORD}@127.0.0.1:5432/finance_dev?application_name=local_dev`,
        `postgresql://dev:${SECRET_PASSWORD}@127.0.0.1:5432/finance_dev?sslmode=disable&application_name=local_dev`,
        `postgresql://dev:${SECRET_PASSWORD}@127.0.0.1:5432/finance_dev?ssl=false&application_name=local_dev`,
      ]) {
        const cfg = buildPgPoolConfig(localUrl, { DATABASE_SSL: 'false' });
        const params = new ConnectionParameters(cfg);
        assert.equal(params.ssl, false, 'DATABASE_SSL=false must keep ConnectionParameters.ssl === false');
        assert.equal(params.application_name, 'local_dev');
      }

      // Also verify DATABASE_SSL=true cannot be downgraded by process.env.PGSSLMODE=no-verify
      const prodCfg = buildPgPoolConfig(
        `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod`,
        { DATABASE_SSL: 'true' }
      );
      const prodParams = new ConnectionParameters(prodCfg);
      assert.deepEqual(prodParams.ssl, { rejectUnauthorized: true });
    } finally {
      if (prevPgSslMode === undefined) delete process.env.PGSSLMODE;
      else process.env.PGSSLMODE = prevPgSslMode;
    }
  });

  test('duplicate sslmode and ssl query parameters (including mixed case) are strictly rejected', () => {
    const duplicateUrls = [
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=verify-full&sslmode=no-verify`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=require&sslmode=disable`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?sslmode=verify-full&SSLMODE=verify-full`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=true&ssl=false`,
      `postgresql://app:${SECRET_PASSWORD}@db.example.com:5432/prod?ssl=true&SSL=no-verify`,
    ];

    for (const url of duplicateUrls) {
      assert.throws(
        () => parseDatabaseSslConfig({ DATABASE_SSL: 'true', DATABASE_URL: url }),
        (err: any) => {
          assert.match(err.message, /Ambiguous DATABASE_URL SSL configuration: duplicate/i);
          assert.equal(err.message.includes(SECRET_PASSWORD), false);
          return true;
        }
      );

      assert.throws(
        () => validateProductionSecurityEnv({ DATABASE_SSL: 'true', DATABASE_URL: url }),
        /Ambiguous DATABASE_URL SSL configuration/i
      );
    }
  });

  test('normalizePgConnectionString strips all SSL query parameters while preserving unrelated parameters', () => {
    const normalized = normalizePgConnectionString(
      `postgresql://user:${SECRET_PASSWORD}@db.example.com:5432/appdb?application_name=pft&sslmode=require&SSL=true&connect_timeout=5&options=-c%20search_path%3Dpublic`
    );
    const parsed = new URL(normalized);
    assert.equal(parsed.searchParams.has('sslmode'), false);
    assert.equal(parsed.searchParams.has('SSL'), false);
    assert.equal(parsed.searchParams.has('ssl'), false);
    assert.equal(parsed.searchParams.get('application_name'), 'pft');
    assert.equal(parsed.searchParams.get('connect_timeout'), '5');
    assert.equal(parsed.searchParams.get('options'), '-c search_path=public');
    assert.equal(parsed.hostname, 'db.example.com');
    assert.equal(parsed.port, '5432');
    assert.equal(parsed.pathname, '/appdb');
  });
});

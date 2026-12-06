import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import bcrypt from 'bcryptjs';
import { createApp } from '../backend/src/app.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import {
  seedDemoData,
  getDemoCredentials,
  runSeedDemoDataCli,
} from '../backend/src/db/seed.ts';
import {
  seedDemoInvestments,
  runSeedDemoInvestmentsCli,
  DEMO_USER_EMAIL,
} from '../scripts/seed-demo-investments.ts';
import {
  resetDemoInvestments,
  runResetDemoInvestmentsCli,
} from '../scripts/reset-demo-investments.ts';
import {
  DemoSeedGuardError,
  PRIMARY_DEMO_EMAIL,
  assertAllowedDemoEmail,
  assertCliDemoAllowed,
  assertCliResetConfirmed,
  classifyDemoEnvironment,
  resetEphemeralDemoPasswordForTests,
  resolveRuntimeDemoPassword,
  validateLocalDemoServerUrl,
} from '../backend/src/utils/demo-seed-guard.ts';
import { validateProductionSecurityEnv } from '../backend/src/config/env.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';

const REPO_ROOT = process.cwd();
const TSX_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

function runCliScript(
  relativeScriptPath: string,
  args: string[],
  envOverrides: Record<string, string | undefined>
) {
  const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
  // Strip demo-related vars first so each test controls exact inputs cleanly
  delete cleanEnv.NODE_ENV;
  delete cleanEnv.ENABLE_DEMO_SEED;
  delete cleanEnv.DEMO_USER_PASSWORD;
  delete cleanEnv.DEMO_SEED_SECRET;
  delete cleanEnv.CONFIRM_DEMO_RESET;
  delete cleanEnv.DEMO_CLI_SERVER_URL;
  delete cleanEnv.DATABASE_URL;

  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete cleanEnv[k];
    else cleanEnv[k] = v;
  }

  return spawnSync(TSX_BIN, [path.join(REPO_ROOT, relativeScriptPath), ...args], {
    cwd: REPO_ROOT,
    env: cleanEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
}

async function listenEphemeral(
  handler: http.RequestListener
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as any;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function parseSetCookies(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  const list =
    typeof (headers as any).getSetCookie === 'function'
      ? ((headers as any).getSetCookie() as string[])
      : [];
  for (const raw of list) {
    const pair = (raw.split(';')[0] || '').trim();
    const eq = pair.indexOf('=');
    if (eq > 0) {
      out[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
    }
  }
  return out;
}

describe('Phase 11B.1.8 — Step 1: H-4 Demo Seed & Reset Production Safety', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const trackedVars = [
    'NODE_ENV',
    'ENABLE_DEMO_SEED',
    'DEMO_USER_PASSWORD',
    'DEMO_SEED_SECRET',
    'CONFIRM_DEMO_RESET',
    'DEMO_CLI_SERVER_URL',
    'AUTH_SECRET',
    'AUTH_COOKIE_SECURE',
    'AUTH_COOKIE_SAMESITE',
  ];

  let appServer: http.Server;
  let baseUrl: string;

  before(async () => {
    for (const key of trackedVars) {
      savedEnv[key] = process.env[key];
    }
    process.env.NODE_ENV = 'development';
    await runMigrations();

    const app = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
      }),
    });
    const started = await listenEphemeral(app);
    appServer = started.server;
    baseUrl = started.baseUrl;
  });

  afterEach(() => {
    for (const key of trackedVars) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    process.env.NODE_ENV = 'development';
    resetAllRateLimiters();
  });

  after(async () => {
    for (const key of trackedVars) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    if (appServer) {
      await closeServer(appServer);
    }
  });

  it('1. Rejects all CLI seed/reset entry points in production and fails closed on missing/invalid NODE_ENV', async () => {
    const strongPassword = 'ProdDemo!StrongPass#2026';
    const strongSecret = crypto.randomBytes(24).toString('hex');

    const cliTargets = [
      { script: 'backend/src/db/seed.ts', args: [] },
      { script: 'scripts/seed-demo-investments.ts', args: [] },
      { script: 'scripts/reset-demo-investments.ts', args: ['--confirm-reset'] },
    ];

    const blockedEnvCases: Array<{ label: string; env: Record<string, string | undefined> }> = [
      {
        label: 'NODE_ENV=production default',
        env: { NODE_ENV: 'production' },
      },
      {
        label: 'NODE_ENV=production even with ENABLE_DEMO_SEED=true and strong secrets',
        env: {
          NODE_ENV: 'production',
          ENABLE_DEMO_SEED: 'true',
          DEMO_USER_PASSWORD: strongPassword,
          DEMO_SEED_SECRET: strongSecret,
          CONFIRM_DEMO_RESET: 'true',
        },
      },
      {
        label: 'NODE_ENV=PRODUCTION uppercase variant',
        env: { NODE_ENV: 'PRODUCTION', CONFIRM_DEMO_RESET: 'true' },
      },
      {
        label: 'NODE_ENV=prod shorthand',
        env: { NODE_ENV: 'prod', CONFIRM_DEMO_RESET: 'true' },
      },
      {
        label: 'missing NODE_ENV',
        env: { NODE_ENV: undefined, CONFIRM_DEMO_RESET: 'true' },
      },
      {
        label: 'empty NODE_ENV',
        env: { NODE_ENV: '', CONFIRM_DEMO_RESET: 'true' },
      },
      {
        label: 'unrecognized NODE_ENV=staging',
        env: { NODE_ENV: 'staging', CONFIRM_DEMO_RESET: 'true' },
      },
    ];

    // Verify both unit guard and real spawned CLI processes reject every blocked configuration
    for (const testCase of blockedEnvCases) {
      assert.throws(
        () => assertCliDemoAllowed('cli-test', testCase.env as NodeJS.ProcessEnv),
        (err: any) =>
          err instanceof DemoSeedGuardError &&
          (err.code === 'PROD_BLOCKED' || err.code === 'INVALID_ENV'),
        `Guard must reject ${testCase.label}`
      );
    }

    // Spawn actual CLI processes for production (even with ENABLE_DEMO_SEED=true), missing NODE_ENV, and staging
    for (const target of cliTargets) {
      const prodRes = runCliScript(target.script, target.args, {
        NODE_ENV: 'production',
        ENABLE_DEMO_SEED: 'true',
        DEMO_USER_PASSWORD: strongPassword,
        DEMO_SEED_SECRET: strongSecret,
        CONFIRM_DEMO_RESET: 'true',
      });
      assert.equal(
        prodRes.status,
        1,
        `${target.script} must exit with code 1 in production (stdout=${prodRes.stdout}, stderr=${prodRes.stderr})`
      );

      const missingEnvRes = runCliScript(target.script, target.args, {
        NODE_ENV: undefined,
        CONFIRM_DEMO_RESET: 'true',
      });
      assert.equal(
        missingEnvRes.status,
        1,
        `${target.script} must fail closed with code 1 when NODE_ENV is missing`
      );

      const stagingRes = runCliScript(target.script, target.args, {
        NODE_ENV: 'staging',
        CONFIRM_DEMO_RESET: 'true',
      });
      assert.equal(
        stagingRes.status,
        1,
        `${target.script} must fail closed with code 1 when NODE_ENV=staging`
      );
    }
  });

  it('2. Preserves development CLI compatibility for db:seed, seed:demo, and confirmed reset:demo', async () => {
    const tmpPgliteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-h4-dev-cli-'));
    try {
      const devEnv = {
        NODE_ENV: 'development',
        PGLITE_DATA_DIR: tmpPgliteDir,
      };

      const dbSeedRes = runCliScript('backend/src/db/seed.ts', [], devEnv);
      assert.equal(
        dbSeedRes.status,
        0,
        `db:seed must succeed in development (stderr=${dbSeedRes.stderr})`
      );

      const invSeedRes = runCliScript('scripts/seed-demo-investments.ts', [], devEnv);
      assert.equal(
        invSeedRes.status,
        0,
        `seed:demo must succeed in development (stderr=${invSeedRes.stderr})`
      );

      // Confirmed via CLI flag
      const resetFlagRes = runCliScript(
        'scripts/reset-demo-investments.ts',
        ['--confirm-reset'],
        devEnv
      );
      assert.equal(
        resetFlagRes.status,
        0,
        `reset:demo --confirm-reset must succeed in development (stderr=${resetFlagRes.stderr})`
      );

      // Confirmed via strict env var
      const resetEnvRes = runCliScript('scripts/reset-demo-investments.ts', [], {
        ...devEnv,
        CONFIRM_DEMO_RESET: 'true',
      });
      assert.equal(
        resetEnvRes.status,
        0,
        `CONFIRM_DEMO_RESET=true reset:demo must succeed in development (stderr=${resetEnvRes.stderr})`
      );
    } finally {
      fs.rmSync(tmpPgliteDir, { recursive: true, force: true });
    }
  });

  it('3. Enforces fail-closed API and startup authorization on missing/invalid production configuration', async () => {
    const strongPassword = 'ProdDemo!StrongPass#2026';
    const strongSecret = crypto.randomBytes(24).toString('hex');
    const authSecret = crypto.randomBytes(32).toString('hex');

    // 3a. Startup validation rejects invalid ENABLE_DEMO_SEED or incomplete production demo config
    assert.throws(
      () =>
        validateProductionSecurityEnv({
          NODE_ENV: 'production',
          AUTH_SECRET: authSecret,
          AUTH_COOKIE_SECURE: 'true',
          ENABLE_DEMO_SEED: 'yes',
        }),
      /Invalid ENABLE_DEMO_SEED/i
    );
    assert.throws(
      () =>
        validateProductionSecurityEnv({
          NODE_ENV: 'production',
          AUTH_SECRET: authSecret,
          AUTH_COOKIE_SECURE: 'true',
          ENABLE_DEMO_SEED: 'true',
          DEMO_SEED_SECRET: strongSecret,
        }),
      /DEMO_USER_PASSWORD/i
    );
    assert.throws(
      () =>
        validateProductionSecurityEnv({
          NODE_ENV: 'production',
          AUTH_SECRET: authSecret,
          AUTH_COOKIE_SECURE: 'true',
          ENABLE_DEMO_SEED: 'true',
          DEMO_USER_PASSWORD: strongPassword,
        }),
      /DEMO_SEED_SECRET/i
    );
    assert.doesNotThrow(() =>
      validateProductionSecurityEnv({
        NODE_ENV: 'production',
        AUTH_SECRET: authSecret,
        AUTH_COOKIE_SECURE: 'true',
        ENABLE_DEMO_SEED: 'true',
        DEMO_USER_PASSWORD: strongPassword,
        DEMO_SEED_SECRET: strongSecret,
      })
    );

    const endpoints = [
      '/api/seed/demo',
      '/api/seed/demo-investments',
      '/api/seed/reset-demo-investments',
    ];

    // 3b. Missing, empty, placeholder, or unrecognized NODE_ENV fails closed with 403 across all /api/seed/* endpoints
    for (const badEnv of [undefined, '', 'NODE_ENV', 'staging', 'preview']) {
      if (badEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = badEnv;

      for (const endpoint of endpoints) {
        const res = await fetch(`${baseUrl}${endpoint}`, { method: 'POST' });
        assert.equal(
          res.status,
          403,
          `${endpoint} must fail closed with 403 when NODE_ENV=${String(badEnv)}`
        );
      }
    }

    // 3c. Uppercase PRODUCTION without opt-in fails closed with 403
    process.env.NODE_ENV = 'PRODUCTION';
    delete process.env.ENABLE_DEMO_SEED;
    for (const endpoint of endpoints) {
      const res = await fetch(`${baseUrl}${endpoint}`, { method: 'POST' });
      assert.equal(res.status, 403, `${endpoint} must reject NODE_ENV=PRODUCTION without opt-in`);
    }

    // 3d. Production with ENABLE_DEMO_SEED=true + strong credentials still rejects missing/wrong X-Demo-Seed-Secret on ALL 3 routes
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_DEMO_SEED = 'true';
    process.env.DEMO_USER_PASSWORD = strongPassword;
    process.env.DEMO_SEED_SECRET = strongSecret;

    for (const endpoint of endpoints) {
      const missingHeader = await fetch(`${baseUrl}${endpoint}`, { method: 'POST' });
      assert.equal(
        missingHeader.status,
        403,
        `${endpoint} must reject missing X-Demo-Seed-Secret in production`
      );

      const wrongHeader = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'X-Demo-Seed-Secret': 'wrong-secret-value-000000000000' },
      });
      assert.equal(
        wrongHeader.status,
        403,
        `${endpoint} must reject invalid X-Demo-Seed-Secret in production`
      );
    }

    // 3e. Weak password pattern rejected even if >= 12 chars
    process.env.DEMO_USER_PASSWORD = 'Demo@123456789';
    const weakPwRes = await fetch(`${baseUrl}/api/seed/demo`, {
      method: 'POST',
      headers: { 'X-Demo-Seed-Secret': strongSecret },
    });
    assert.equal(weakPwRes.status, 403, 'Predictable Demo@123456789 password must be rejected');
  });

  it('4. Removes hardcoded demo credentials from source code and generates ephemeral non-hardcoded dev passwords at runtime', async () => {
    const legacyPassword = ['Demo', '@12345'].join('');
    const filesToScan = [
      'backend/src/config/env.ts',
      'backend/src/db/seed.ts',
      'backend/src/routes/seed.routes.ts',
      'backend/src/utils/demo-seed-guard.ts',
      'scripts/seed-demo-investments.ts',
      'scripts/reset-demo-investments.ts',
    ];

    for (const relPath of filesToScan) {
      const content = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
      assert.equal(
        content.includes(legacyPassword),
        false,
        `${relPath} must not contain hardcoded legacy demo password`
      );
      assert.equal(
        content.includes("['Demo', '@12345']"),
        false,
        `${relPath} must not contain obfuscated legacy demo password`
      );
    }

    // Runtime dev password generation produces high-entropy non-hardcoded value when DEMO_USER_PASSWORD is unset
    process.env.NODE_ENV = 'development';
    delete process.env.DEMO_USER_PASSWORD;
    resetEphemeralDemoPasswordForTests();
    const first = resolveRuntimeDemoPassword(process.env);
    const sameProcessSecond = resolveRuntimeDemoPassword(process.env);
    assert.equal(first, sameProcessSecond, 'Same dev process reuses ephemeral runtime password');
    assert.notEqual(first, legacyPassword);
    assert.ok(first.length >= 24, 'Ephemeral dev password must be high entropy');

    resetEphemeralDemoPasswordForTests();
    const nextProcessPassword = resolveRuntimeDemoPassword(process.env);
    assert.notEqual(
      nextProcessPassword,
      first,
      'Ephemeral dev password must be dynamically generated per process'
    );

    // Explicit DEMO_USER_PASSWORD overrides ephemeral dev password
    process.env.DEMO_USER_PASSWORD = 'CustomDev!Pass#2026';
    assert.equal(getDemoCredentials().password, 'CustomDev!Pass#2026');

    // Newly created investment demo user does NOT get legacy hardcoded password hash
    delete process.env.DEMO_USER_PASSWORD;
    resetEphemeralDemoPasswordForTests();
    const client = await getRawPgClient();
    await client.query(`DELETE FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    await seedDemoInvestments(DEMO_USER_EMAIL);
    const createdUser = await client.query(
      `SELECT password_hash FROM users WHERE email = $1 LIMIT 1`,
      [DEMO_USER_EMAIL]
    );
    assert.equal(createdUser.rows.length, 1);
    const matchesLegacy = await bcrypt.compare(legacyPassword, createdUser.rows[0].password_hash);
    assert.equal(
      matchesLegacy,
      false,
      'Demo investment user password hash must NEVER match legacy hardcoded Demo@12345'
    );
  });

  it('5. Failed or rejected HTTP reset/seed requests NEVER trigger destructive CLI fallback', async () => {
    // Seed demo investments so we can also prove DB records remain untouched after failed HTTP resets
    process.env.NODE_ENV = 'development';
    await seedDemoInvestments(DEMO_USER_EMAIL);
    const client = await getRawPgClient();
    const demoUserRes = await client.query(`SELECT id FROM users WHERE email = $1`, [
      DEMO_USER_EMAIL,
    ]);
    const demoUserId = demoUserRes.rows[0].id;
    const beforeTxCount = (
      await client.query(
        `SELECT COUNT(*)::int AS count FROM investment_transactions WHERE user_id = $1`,
        [demoUserId]
      )
    ).rows[0].count;
    assert.equal(beforeTxCount, 20);

    // Spin up a mock local server returning 401, 403, and 500
    let statusToReturn = 401;
    const rejectingServer = await listenEphemeral((_req, res) => {
      res.writeHead(statusToReturn, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Rejected' }));
    });

    try {
      for (const rejectStatus of [401, 403, 500]) {
        statusToReturn = rejectStatus;
        let directResetCalled = false;
        await assert.rejects(
          () =>
            runResetDemoInvestmentsCli({
              argv: ['node', 'scripts/reset-demo-investments.ts', '--confirm-reset'],
              envMap: { NODE_ENV: 'development' },
              serverUrl: rejectingServer.baseUrl,
              resetFn: async () => {
                directResetCalled = true;
                return { purged: true };
              },
              closeDatabase: false,
            }),
          (err: any) =>
            err instanceof DemoSeedGuardError &&
            err.code === 'HTTP_FAILED' &&
            err.statusCode === rejectStatus
        );
        assert.equal(
          directResetCalled,
          false,
          `HTTP ${rejectStatus} reset rejection must NEVER trigger direct CLI reset fallback`
        );

        let directSeedCalled = false;
        await assert.rejects(
          () =>
            runSeedDemoInvestmentsCli({
              argv: ['node', 'scripts/seed-demo-investments.ts'],
              envMap: { NODE_ENV: 'development' },
              serverUrl: rejectingServer.baseUrl,
              seedFn: async () => {
                directSeedCalled = true;
                return { email: DEMO_USER_EMAIL };
              },
              closeDatabase: false,
            }),
          (err: any) =>
            err instanceof DemoSeedGuardError &&
            err.code === 'HTTP_FAILED' &&
            err.statusCode === rejectStatus
        );
        assert.equal(
          directSeedCalled,
          false,
          `HTTP ${rejectStatus} seed rejection must NEVER trigger direct CLI seed fallback`
        );
      }

      // Network failure during HTTP reset must also NEVER fall back to destructive CLI reset
      let networkFallbackCalled = false;
      await assert.rejects(
        () =>
          runResetDemoInvestmentsCli({
            argv: ['node', 'scripts/reset-demo-investments.ts', '--confirm-reset'],
            envMap: { NODE_ENV: 'development' },
            serverUrl: rejectingServer.baseUrl,
            fetchImpl: async () => {
              throw new Error('ECONNREFUSED');
            },
            resetFn: async () => {
              networkFallbackCalled = true;
              return { purged: true };
            },
            closeDatabase: false,
          }),
        (err: any) => err instanceof DemoSeedGuardError && err.code === 'HTTP_FAILED'
      );
      assert.equal(
        networkFallbackCalled,
        false,
        'Network failure in HTTP reset mode must NEVER fall back to direct DB reset'
      );

      // Non-loopback server URLs are strictly rejected to prevent SSRF or targeting remote prod hosts
      assert.throws(
        () => validateLocalDemoServerUrl('https://prod.financetracker.example.com'),
        (err: any) => err instanceof DemoSeedGuardError && err.code === 'INVALID_SERVER_URL'
      );
      assert.throws(
        () => validateLocalDemoServerUrl('http://user:pass@localhost:3000'),
        (err: any) => err instanceof DemoSeedGuardError && err.code === 'INVALID_SERVER_URL'
      );

      // Verify spawned CLI process with --server-url pointing at rejecting server exits 1 and leaves DB intact
      statusToReturn = 403;
      const spawnedHttpReject = runCliScript(
        'scripts/reset-demo-investments.ts',
        ['--confirm-reset', `--server-url=${rejectingServer.baseUrl}`],
        { NODE_ENV: 'development' }
      );
      assert.equal(
        spawnedHttpReject.status,
        1,
        'Spawned CLI reset must exit 1 when HTTP endpoint rejects with 403'
      );

      const afterTxCount = (
        await client.query(
          `SELECT COUNT(*)::int AS count FROM investment_transactions WHERE user_id = $1`,
          [demoUserId]
        )
      ).rows[0].count;
      assert.equal(
        afterTxCount,
        20,
        'Demo DB transactions must remain completely untouched after rejected HTTP reset'
      );
    } finally {
      await closeServer(rejectingServer.server);
    }
  });

  it('6. Requires explicit confirmation for destructive CLI reset operations', async () => {
    // Missing confirmation -> rejected
    assert.throws(
      () => assertCliResetConfirmed(['node', 'scripts/reset-demo-investments.ts'], {}),
      (err: any) => err instanceof DemoSeedGuardError && err.code === 'CONFIRMATION_REQUIRED'
    );

    // Weak/ambiguous values -> rejected
    for (const invalidVal of ['', 'false', '1', 'yes', 'TRUE', 'CONFIRM_DEMO_RESET']) {
      assert.throws(
        () =>
          assertCliResetConfirmed(['node', 'scripts/reset-demo-investments.ts'], {
            CONFIRM_DEMO_RESET: invalidVal,
          }),
        (err: any) => err instanceof DemoSeedGuardError && err.code === 'CONFIRMATION_REQUIRED',
        `CONFIRM_DEMO_RESET=${invalidVal} must be rejected`
      );
    }

    // Explicit confirmation accepted
    assert.doesNotThrow(() =>
      assertCliResetConfirmed(['node', 'scripts/reset-demo-investments.ts', '--confirm-reset'], {})
    );
    assert.doesNotThrow(() =>
      assertCliResetConfirmed(['node', 'scripts/reset-demo-investments.ts', '--confirm'], {})
    );
    assert.doesNotThrow(() =>
      assertCliResetConfirmed(['node', 'scripts/reset-demo-investments.ts'], {
        CONFIRM_DEMO_RESET: 'true',
      })
    );

    // Verify runResetDemoInvestmentsCli does NOT invoke resetFn when confirmation is omitted
    let resetInvoked = false;
    await assert.rejects(
      () =>
        runResetDemoInvestmentsCli({
          argv: ['node', 'scripts/reset-demo-investments.ts'],
          envMap: { NODE_ENV: 'development' },
          resetFn: async () => {
            resetInvoked = true;
          },
          closeDatabase: false,
        }),
      (err: any) => err instanceof DemoSeedGuardError && err.code === 'CONFIRMATION_REQUIRED'
    );
    assert.equal(resetInvoked, false, 'resetFn must not execute without confirmation');

    // Verify real spawned CLI process rejects without confirmation
    const unconfirmedCli = runCliScript('scripts/reset-demo-investments.ts', [], {
      NODE_ENV: 'development',
    });
    assert.equal(
      unconfirmedCli.status,
      1,
      'Unconfirmed reset:demo CLI process must exit with code 1'
    );
  });

  it('7. Prevents any accidental modification of non-demo user data across CLI, library, and API paths', async () => {
    process.env.NODE_ENV = 'development';
    const client = await getRawPgClient();

    // Create a real non-demo user with full financial + investment data
    const realEmail = `non-demo-${crypto.randomBytes(4).toString('hex')}@customer.example.com`;
    const realPassword = 'RealCustomer!Pass#2026';
    const realHash = await bcrypt.hash(realPassword, 10);
    const realUserId = crypto.randomUUID();
    await client.query(
      `INSERT INTO users (id, name, email, password_hash, currency, timezone)
       VALUES ($1, $2, $3, $4, 'INR', 'Asia/Kolkata')`,
      [realUserId, 'Real Customer', realEmail, realHash]
    );

    const realBank = await AccountsService.createAccount(realUserId, {
      name: 'Demo Bank Account', // Even with identical account name, non-demo user must remain untouched
      type: 'BANK',
      currency: 'INR',
      openingBalance: '987654.00',
    });

    const realInvAcc = await InvestmentAccountsService.createAccount(realUserId, {
      name: 'Customer Brokerage',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });

    const realInst = await InvestmentInstrumentsService.createInstrument(realUserId, {
      name: 'Infosys Limited',
      instrumentType: 'STOCK',
      symbol: 'INFY',
      isin: 'INE009A01021',
      exchange: 'NSE',
      currency: 'INR',
    });

    await InvestmentTransactionsService.recordTransaction(realUserId, {
      investmentAccountId: realInvAcc.id,
      instrumentId: realInst.id,
      sourceAccountId: realBank.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-15T10:00:00.000Z',
      quantity: '15',
      price: '1500.00',
      grossAmount: '22500.00',
      fees: '50.00',
      taxes: '0.00',
      netAmount: '22550.00',
      notes: 'Non-demo customer purchase',
    });

    await MarketDataService.recordPrice(realUserId, realInst.id, {
      price: '1650.00',
      currency: 'INR',
      source: 'NSE',
      priceTimestamp: new Date().toISOString(),
    });

    const bankBefore = (
      await client.query(`SELECT current_balance FROM accounts WHERE id = $1`, [realBank.id])
    ).rows[0].current_balance;

    // 7a. Direct library/CLI guard strictly rejects targeting any non-demo email
    assert.throws(
      () => assertAllowedDemoEmail(realEmail),
      (err: any) => err instanceof DemoSeedGuardError && err.code === 'INVALID_DEMO_EMAIL'
    );
    await assert.rejects(
      () => resetDemoInvestments(realEmail),
      (err: any) => err instanceof DemoSeedGuardError && err.code === 'INVALID_DEMO_EMAIL'
    );
    await assert.rejects(
      () => seedDemoInvestments(realEmail),
      (err: any) => err instanceof DemoSeedGuardError && err.code === 'INVALID_DEMO_EMAIL'
    );
    await assert.rejects(
      () =>
        runResetDemoInvestmentsCli({
          argv: ['node', 'scripts/reset-demo-investments.ts', '--confirm-reset'],
          envMap: { NODE_ENV: 'development' },
          demoEmail: realEmail,
          closeDatabase: false,
        }),
      (err: any) => err instanceof DemoSeedGuardError && err.code === 'INVALID_DEMO_EMAIL'
    );

    // 7b. Running legitimate demo seed + investment seed + reset leaves non-demo user completely untouched
    await runSeedDemoDataCli({ envMap: { NODE_ENV: 'development' }, closeDatabase: false });
    await seedDemoInvestments(DEMO_USER_EMAIL);
    await resetDemoInvestments(DEMO_USER_EMAIL);

    // 7c. Non-demo authenticated user calling API /api/seed/demo-investments and /api/seed/reset-demo-investments gets 403
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: { Origin: baseUrl },
    });
    const csrfJson: any = await csrfRes.json();
    const csrfCookies = parseSetCookies(csrfRes.headers);
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: `pft_csrf=${csrfCookies.pft_csrf}`,
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ email: realEmail, password: realPassword }),
    });
    assert.equal(loginRes.status, 200);
    const authCookies = parseSetCookies(loginRes.headers);
    const authCookieHeader = `pft_session=${authCookies.pft_session}; pft_csrf=${authCookies.pft_csrf}`;

    const apiSeedAsNonDemo = await fetch(`${baseUrl}/api/seed/demo-investments`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Cookie: authCookieHeader,
        'X-CSRF-Token': authCookies.pft_csrf,
      },
    });
    assert.equal(apiSeedAsNonDemo.status, 403);

    const apiResetAsNonDemo = await fetch(`${baseUrl}/api/seed/reset-demo-investments`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        Cookie: authCookieHeader,
        'X-CSRF-Token': authCookies.pft_csrf,
      },
    });
    assert.equal(apiResetAsNonDemo.status, 403);

    // 7d. Verify every single real customer record is completely intact
    const bankAfter = (
      await client.query(`SELECT current_balance FROM accounts WHERE id = $1`, [realBank.id])
    ).rows[0].current_balance;
    assert.equal(bankAfter, bankBefore, 'Non-demo bank balance must be unchanged');

    const holdingsAfter = await InvestmentHoldingsService.listHoldings(realUserId);
    assert.equal(holdingsAfter.length, 1);
    assert.equal(Number(holdingsAfter[0].quantity), 15);

    const txsAfter = await InvestmentTransactionsService.listTransactions(realUserId);
    assert.equal(txsAfter.total, 1);

    const accsAfter = await InvestmentAccountsService.listAccounts(realUserId);
    assert.equal(accsAfter.length, 1);

    // Verify environment classification helper directly as well
    assert.equal(classifyDemoEnvironment({ NODE_ENV: 'development' }).mode, 'development');
    assert.equal(classifyDemoEnvironment({ NODE_ENV: 'test' }).mode, 'test');
    assert.equal(classifyDemoEnvironment({ NODE_ENV: 'production' }).mode, 'production');
    assert.equal(classifyDemoEnvironment({ NODE_ENV: 'PRODUCTION' }).mode, 'production');
    assert.equal(classifyDemoEnvironment({ NODE_ENV: 'staging' }).mode, 'invalid');
    assert.equal(classifyDemoEnvironment({}).mode, 'invalid');
    assert.equal(assertAllowedDemoEmail(PRIMARY_DEMO_EMAIL), PRIMARY_DEMO_EMAIL);
    assert.equal(assertAllowedDemoEmail(DEMO_USER_EMAIL), DEMO_USER_EMAIL);
  });
});

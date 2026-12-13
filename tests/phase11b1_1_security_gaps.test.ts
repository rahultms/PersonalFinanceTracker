import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createApp } from '../backend/src/app.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { env } from '../backend/src/config/env.ts';
import { verifyToken } from '../backend/src/utils/auth.ts';
import { generateAuthenticatedCsrfToken } from '../backend/src/utils/csrf.ts';
import {
  createRateLimiter,
  getRateLimiterStoreSize,
  loginRateLimiter,
  resetAllRateLimiters,
} from '../backend/src/middleware/rate-limit.middleware.ts';
import {
  setOtpDeliveryProvider,
  resetOtpDeliveryProvider,
} from '../backend/src/services/password-reset.service.ts';
import { AuthScreen } from '../frontend/src/features/auth/pages/AuthScreen.tsx';
import { ForgotPasswordFlow } from '../frontend/src/features/auth/components/ForgotPasswordFlow.tsx';
import { AuthProvider } from '../frontend/src/context/AuthContext.tsx';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import { api, ApiRequestError } from '../frontend/src/services/api.ts';

let server: http.Server;
let baseUrl: string;
const createdEmails: string[] = [];
const touchedCooldownEmails: string[] = [];

function uniqueEmail(prefix: string): string {
  const email = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@sec-gap.local`;
  createdEmails.push(email);
  touchedCooldownEmails.push(email);
  return email;
}

function parseResponseCookies(headers: Headers): Record<string, string> {
  const cookies: Record<string, string> = {};
  const list =
    typeof (headers as any).getSetCookie === 'function'
      ? ((headers as any).getSetCookie() as string[])
      : [];
  for (const raw of list) {
    const first = (raw.split(';')[0] || '').trim();
    const eq = first.indexOf('=');
    if (eq > 0) {
      cookies[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
    }
  }
  return cookies;
}

async function fetchAnonCsrf(): Promise<{ cookieName: string; csrfToken: string }> {
  const res = await fetch(`${baseUrl}/api/auth/csrf`);
  const json: any = await res.json();
  const cookies = parseResponseCookies(res.headers);
  const cookieName = cookies['__Host-pft_csrf'] ? '__Host-pft_csrf' : 'pft_csrf';
  return { cookieName, csrfToken: json.csrfToken };
}

async function apiFetch(
  reqPath: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
) {
  const method = (options.method || 'GET').toUpperCase();
  const isProd = process.env.NODE_ENV === 'production';
  const authCookieName = isProd ? '__Host-pft_session' : 'pft_session';
  const csrfCookieName = isProd ? '__Host-pft_csrf' : 'pft_csrf';

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  const cookieParts: string[] = [];
  if (headers['Cookie']) {
    cookieParts.push(headers['Cookie']);
  }

  if (options.token) {
    cookieParts.push(`${authCookieName}=${options.token}`);
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !headers['X-CSRF-Token']) {
      const payload = verifyToken(options.token);
      if (payload?.jti) {
        const sessCsrf = generateAuthenticatedCsrfToken(payload.jti);
        cookieParts.push(`${csrfCookieName}=${sessCsrf}`);
        headers['X-CSRF-Token'] = sessCsrf;
        headers['Origin'] = headers['Origin'] || baseUrl;
      }
    }
  } else if (
    method !== 'GET' &&
    method !== 'HEAD' &&
    method !== 'OPTIONS' &&
    !headers['X-CSRF-Token'] &&
    (reqPath.startsWith('/api/auth/register') ||
      reqPath.startsWith('/api/auth/login') ||
      reqPath.startsWith('/api/auth/password-reset/') ||
      (reqPath === '/api/seed/demo' && !isProd))
  ) {
    const anon = await fetchAnonCsrf();
    cookieParts.push(`${anon.cookieName}=${anon.csrfToken}`);
    headers['X-CSRF-Token'] = anon.csrfToken;
    headers['Origin'] = headers['Origin'] || baseUrl;
  }

  if (cookieParts.length > 0) {
    headers['Cookie'] = cookieParts.join('; ');
  }

  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  const cookies = parseResponseCookies(res.headers);
  const authToken = cookies['__Host-pft_session'] || cookies['pft_session'];
  return { status: res.status, headers: res.headers, cookies, authToken, json, text };
}

describe('Phase 11B.1.1: Authentication Security Gap Closure', () => {
  const origAuthSecret = process.env.AUTH_SECRET;
  const testSigningSecret = crypto.randomBytes(32).toString('hex');

  before(async () => {
    // Use a deterministic strong test secret in memory so legacy JWT tests can sign with the active server key
    process.env.AUTH_SECRET = testSigningSecret;
    const dbReadyPromise = runMigrations();
    await dbReadyPromise;
    resetAllRateLimiters();

    const app = createApp({
      dbReadyPromise,
      isDbReady: () => true,
    });

    await new Promise<void>((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    resetOtpDeliveryProvider();
    resetAllRateLimiters();
    if (origAuthSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = origAuthSecret;

    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const client = await getRawPgClient();
    if (createdEmails.length > 0) {
      await client.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [createdEmails]);
    }
    if (touchedCooldownEmails.length > 0) {
      await client.query(`DELETE FROM password_reset_cooldowns WHERE email = ANY($1::text[])`, [
        touchedCooldownEmails,
      ]);
    }
  });

  it('1. Rejects legacy JWTs missing mandatory jti or ver claims (even when signed with the valid server key)', async () => {
    resetAllRateLimiters();
    const email = uniqueEmail('legacy_jwt');
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Legacy JWT User', email, password: 'ValidPassword123!' },
    });
    assert.equal(reg.status, 201);
    const userId = reg.json.data.user.id;
    assert.equal(reg.json.data.token, undefined);
    const validToken = reg.authToken!;

    // Fresh token works and contains mandatory jti + ver
    const verifiedFresh = verifyToken(validToken);
    assert.ok(verifiedFresh);
    assert.ok(verifiedFresh.jti);
    assert.equal(verifiedFresh.ver, 1);
    assert.equal((await apiFetch('/api/auth/me', { token: validToken })).status, 200);

    // Legacy token #1: Missing both jti and ver
    const missingBoth = jwt.sign({ userId, email }, testSigningSecret, {
      algorithm: 'HS256',
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      expiresIn: '1h',
    });
    assert.equal(verifyToken(missingBoth), null, 'Token missing jti and ver must be rejected');
    assert.equal((await apiFetch('/api/auth/me', { token: missingBoth })).status, 401);

    // Legacy token #2: Has ver but missing jti (would bypass logout revocation if accepted)
    const missingJti = jwt.sign({ userId, email, ver: 1 }, testSigningSecret, {
      algorithm: 'HS256',
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      expiresIn: '1h',
    });
    assert.equal(verifyToken(missingJti), null, 'Token missing jti must be rejected');
    assert.equal((await apiFetch('/api/auth/me', { token: missingJti })).status, 401);

    // Legacy token #3: Has jti but missing ver (must not silently default ver to 1)
    const missingVer = jwt.sign({ userId, email }, testSigningSecret, {
      algorithm: 'HS256',
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      jwtid: crypto.randomUUID(),
      expiresIn: '1h',
    });
    assert.equal(verifyToken(missingVer), null, 'Token missing ver must be rejected');
    assert.equal((await apiFetch('/api/auth/me', { token: missingVer })).status, 401);

    // Malformed jti (non-UUID) and invalid ver (0 / float)
    const nonUuidJti = jwt.sign({ userId, email, ver: 1 }, testSigningSecret, {
      algorithm: 'HS256',
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      jwtid: 'not-a-uuid',
      expiresIn: '1h',
    });
    assert.equal(verifyToken(nonUuidJti), null, 'Token with non-UUID jti must be rejected');
    assert.equal((await apiFetch('/api/auth/me', { token: nonUuidJti })).status, 401);

    const zeroVer = jwt.sign({ userId, email, ver: 0 }, testSigningSecret, {
      algorithm: 'HS256',
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      jwtid: crypto.randomUUID(),
      expiresIn: '1h',
    });
    assert.equal(verifyToken(zeroVer), null, 'Token with ver < 1 must be rejected');
    assert.equal((await apiFetch('/api/auth/me', { token: zeroVer })).status, 401);
  });

  it('2. Legacy session invalidation migration invalidates pre-upgrade sessions idempotently without modifying passwords or financial data', async () => {
    resetAllRateLimiters();
    const email = uniqueEmail('legacy_migration');
    const password = 'UserKeepPassword123!';
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Migration User', email, password },
    });
    assert.equal(reg.status, 201);
    const userId = reg.json.data.user.id;
    const preMigrationToken = reg.authToken!;

    // Create financial record to ensure migration does not touch user financial data
    const accRes = await apiFetch('/api/accounts', {
      method: 'POST',
      token: preMigrationToken,
      body: { name: 'Protected Bank Account', type: 'BANK', openingBalance: '75000.00' },
    });
    assert.equal(accRes.status, 201);
    const accountId = accRes.json.data.id;

    const client = await getRawPgClient();
    const beforeRow = await client.query(
      `SELECT password_hash, token_version FROM users WHERE id = $1`,
      [userId]
    );
    const originalPasswordHash = beforeRow.rows[0].password_hash;
    assert.equal(Number(beforeRow.rows[0].token_version), 1);

    // Simulate first-time execution of the Phase 11B.1.1 legacy session invalidation migration
    await client.query(
      `DELETE FROM schema_migrations WHERE name = 'phase_11b1_1_invalidate_legacy_sessions'`
    );
    await runMigrations();

    // User's token_version was bumped once (1 -> 2), invalidating pre-migration token
    const afterRow = await client.query(
      `SELECT password_hash, token_version FROM users WHERE id = $1`,
      [userId]
    );
    assert.equal(Number(afterRow.rows[0].token_version), 2);
    assert.equal(afterRow.rows[0].password_hash, originalPasswordHash, 'Password hash must remain untouched');
    assert.equal((await apiFetch('/api/auth/me', { token: preMigrationToken })).status, 401);

    // User can sign in immediately with existing password and access untouched financial data
    const loginRes = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(loginRes.status, 200);
    const freshToken = loginRes.authToken!;
    assert.equal(verifyToken(freshToken)?.ver, 2);

    const accAfter = await apiFetch(`/api/accounts/${accountId}`, { token: freshToken });
    assert.equal(accAfter.status, 200);
    assert.equal(Number(accAfter.json.data.currentBalance), 75000);

    // Idempotency: running runMigrations() again does NOT bump token_version again or revoke fresh sessions
    await runMigrations();
    const afterSecondRun = await client.query(`SELECT token_version FROM users WHERE id = $1`, [
      userId,
    ]);
    assert.equal(Number(afterSecondRun.rows[0].token_version), 2);
    assert.equal((await apiFetch('/api/auth/me', { token: freshToken })).status, 200);

    // Logout revokes only current token; logout-all invalidates every remaining active session
    const secondLogin = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    assert.equal(secondLogin.status, 200);
    const secondToken = secondLogin.authToken!;

    assert.equal((await apiFetch('/api/auth/logout', { method: 'POST', token: freshToken })).status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: freshToken })).status, 401);
    assert.equal((await apiFetch('/api/auth/me', { token: secondToken })).status, 200);

    assert.equal(
      (await apiFetch('/api/auth/logout-all', { method: 'POST', token: secondToken })).status,
      200
    );
    assert.equal((await apiFetch('/api/auth/me', { token: secondToken })).status, 401);
  });

  it('3. Prevents password-reset account enumeration across repeated requests for existing and nonexistent emails from the same IP', async () => {
    resetAllRateLimiters();
    const existingEmail = uniqueEmail('enum_existing');
    const nonexistentEmail = uniqueEmail('enum_nonexistent');

    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Existing User', email: existingEmail, password: 'Password123!' },
    });
    assert.equal(reg.status, 201);

    // 3a. With delivery provider UNCONFIGURED (default)
    resetOtpDeliveryProvider();
    const exUnconf1 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: existingEmail },
    });
    const nonExUnconf1 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: nonexistentEmail },
    });

    assert.equal(exUnconf1.status, 200);
    assert.equal(nonExUnconf1.status, 200);
    assert.equal(exUnconf1.json.message, nonExUnconf1.json.message);
    assert.deepEqual(exUnconf1.json.data, nonExUnconf1.json.data);
    assert.equal(exUnconf1.json.data.deliveryConfigured, false);
    assert.ok(exUnconf1.json.message.toLowerCase().includes('not configured'));

    // Immediate 2nd request from same IP MUST trigger identical 429 cooldown for BOTH existing and nonexistent emails
    const exUnconf2 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: existingEmail },
    });
    const nonExUnconf2 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: nonexistentEmail },
    });

    assert.equal(exUnconf2.status, 429);
    assert.equal(nonExUnconf2.status, 429);
    assert.ok(exUnconf2.headers.get('retry-after'), 'Existing email cooldown must include Retry-After');
    assert.ok(
      nonExUnconf2.headers.get('retry-after'),
      'Nonexistent email cooldown must include Retry-After'
    );
    assert.equal(typeof exUnconf2.json.retryAfterSeconds, 'number');
    assert.equal(typeof nonExUnconf2.json.retryAfterSeconds, 'number');

    // 3b. With delivery provider CONFIGURED
    resetAllRateLimiters();
    const existingEmail2 = uniqueEmail('enum_existing_cfg');
    const nonexistentEmail2 = uniqueEmail('enum_nonexistent_cfg');
    await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Existing User 2', email: existingEmail2, password: 'Password123!' },
    });

    const captured: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        captured.push(otp);
        return { delivered: true, provider: 'test-capture' };
      },
    });

    const exCfg1 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: existingEmail2 },
    });
    const nonExCfg1 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: nonexistentEmail2 },
    });

    assert.equal(exCfg1.status, 200);
    assert.equal(nonExCfg1.status, 200);
    assert.equal(exCfg1.json.message, nonExCfg1.json.message);
    assert.deepEqual(exCfg1.json.data, nonExCfg1.json.data);
    assert.equal(exCfg1.json.data.deliveryConfigured, true);
    assert.equal(captured.length, 1);
    assert.equal(exCfg1.text.includes(captured[0]), false, 'Raw OTP must never appear in response');

    // Repeated request for BOTH returns 429 with Retry-After
    const exCfg2 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: existingEmail2 },
    });
    const nonExCfg2 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: nonexistentEmail2 },
    });
    assert.equal(exCfg2.status, 429);
    assert.equal(nonExCfg2.status, 429);
    assert.ok(exCfg2.headers.get('retry-after'));
    assert.ok(nonExCfg2.headers.get('retry-after'));

    resetOtpDeliveryProvider();
  });

  it('4. Strengthens login rate limiting with independent IP-level, email-level, and bounded in-memory enforcement', async () => {
    resetAllRateLimiters();

    // 4a. IP-level protection: spraying across 26 distinct emails from the SAME IP hits 429
    let ipLimitTriggered = false;
    for (let i = 0; i < 28; i++) {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: {
          email: `spray_${i}_${Date.now()}@sec-gap.local`,
          password: 'WrongPassword123!',
        },
      });
      if (res.status === 429) {
        ipLimitTriggered = true;
        assert.ok(res.headers.get('retry-after'), 'IP-level 429 must include Retry-After');
        assert.equal(res.headers.get('x-ratelimit-remaining'), '0');
        break;
      }
    }
    assert.equal(
      ipLimitTriggered,
      true,
      'Login rate limiter must block spraying across multiple distinct emails from one IP'
    );

    // 4b. Account/email-level protection: rotating IP addresses against ONE email hits 429
    resetAllRateLimiters();
    const targetEmail = `rotating_ip_target_${Date.now()}@sec-gap.local`;
    let accountLimitTriggered = false;

    for (let i = 1; i <= 20; i++) {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let passedNext = false;

      const mockReq: any = {
        ip: `10.99.${Math.floor(i / 255)}.${i % 255}`,
        socket: { remoteAddress: `10.99.0.${i}` },
        body: { email: targetEmail },
      };
      const mockRes: any = {
        setHeader(k: string, v: string) {
          headers[k.toLowerCase()] = v;
        },
        status(code: number) {
          statusCode = code;
          return this;
        },
        json() {
          return this;
        },
      };

      loginRateLimiter(mockReq, mockRes, () => {
        passedNext = true;
      });

      if (!passedNext && statusCode === 429) {
        accountLimitTriggered = true;
        assert.ok(headers['retry-after'], 'Account-level 429 must include Retry-After');
        assert.equal(headers['x-ratelimit-remaining'], '0');
        break;
      }
    }
    assert.equal(
      accountLimitTriggered,
      true,
      'Account/email-level limiter must block brute force even when IP changes on every request'
    );

    // 4c. Bounded in-memory store size prevents unbounded key growth
    const boundedName = `test-bounded-${Date.now()}`;
    const boundedLimiter = createRateLimiter({
      name: boundedName,
      windowMs: 60_000,
      maxRequests: 5,
      maxEntries: 25,
      keyGenerator: (req) => String(req.body?.key || 'k'),
    });

    for (let i = 0; i < 100; i++) {
      const mockReq: any = { ip: '127.0.0.1', body: { key: `unique-key-${i}` } };
      const mockRes: any = {
        setHeader() {},
        status() {
          return this;
        },
        json() {
          return this;
        },
      };
      boundedLimiter(mockReq, mockRes, () => {});
    }
    assert.ok(
      getRateLimiterStoreSize(boundedName) <= 25,
      `Expected rate limiter store size <= 25, got ${getRateLimiterStoreSize(boundedName)}`
    );

    resetAllRateLimiters();
  });

  it('5. Hardens demo seed security in production for both ENABLE_DEMO_SEED=false and ENABLE_DEMO_SEED=true while keeping local seeding seed-only', async () => {
    resetAllRateLimiters();
    const origNodeEnv = process.env.NODE_ENV;
    const origEnableDemo = process.env.ENABLE_DEMO_SEED;
    const origDemoPassword = process.env.DEMO_USER_PASSWORD;
    const origDemoSeedSecret = process.env.DEMO_SEED_SECRET;

    const strongProdPassword = 'ProdDemo!StrongPass#2026';
    const strongSeedSecret = crypto.randomBytes(24).toString('hex');

    try {
      // 5a. Production + ENABLE_DEMO_SEED=false -> blocked with 403
      process.env.NODE_ENV = 'production';
      process.env.ENABLE_DEMO_SEED = 'false';
      delete process.env.DEMO_USER_PASSWORD;
      delete process.env.DEMO_SEED_SECRET;

      const blockedFalse = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(blockedFalse.status, 403);

      // 5b. Production + ENABLE_DEMO_SEED=true WITHOUT strong DEMO_USER_PASSWORD -> blocked with 403
      process.env.ENABLE_DEMO_SEED = 'true';
      const missingPw = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(missingPw.status, 403);

      // Default dev password must be rejected in production
      process.env.DEMO_USER_PASSWORD = ['Demo', '@12345'].join('');
      const defaultPw = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(defaultPw.status, 403);

      // 5c. Production + ENABLE_DEMO_SEED=true + strong password WITHOUT DEMO_SEED_SECRET -> blocked with 403
      process.env.DEMO_USER_PASSWORD = strongProdPassword;
      const missingSecret = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(missingSecret.status, 403);

      // 5d. Production + strong password + strong DEMO_SEED_SECRET WITHOUT header or WITH wrong header -> 403
      process.env.DEMO_SEED_SECRET = strongSeedSecret;
      const noHeader = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(noHeader.status, 403);

      const wrongHeader = await apiFetch('/api/seed/demo', {
        method: 'POST',
        headers: { 'X-Demo-Seed-Secret': 'wrong-secret-value-1234567890' },
      });
      assert.equal(wrongHeader.status, 403);

      // 5e. Production + valid X-Demo-Seed-Secret header -> 200 seeds dataset WITHOUT issuing JWT token
      const authorizedProdSeed = await apiFetch('/api/seed/demo', {
        method: 'POST',
        headers: { 'X-Demo-Seed-Secret': strongSeedSecret },
      });
      assert.equal(authorizedProdSeed.status, 200);
      assert.equal(authorizedProdSeed.json.data.seeded, true);
      assert.equal(
        authorizedProdSeed.json.data.token,
        undefined,
        'Production POST /api/seed/demo must never issue a JWT token directly'
      );
      assert.equal(
        authorizedProdSeed.authToken,
        undefined,
        'Production POST /api/seed/demo must never issue an auth cookie'
      );

      // Verify old dev default password fails login, while configured strong DEMO_USER_PASSWORD succeeds
      resetAllRateLimiters();
      const oldDefaultLogin = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { email: 'demo@financetracker.dev', password: ['Demo', '@12345'].join('') },
      });
      assert.equal(oldDefaultLogin.status, 401);

      const strongProdLogin = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { email: 'demo@financetracker.dev', password: strongProdPassword },
      });
      assert.equal(strongProdLogin.status, 200);
      assert.equal(strongProdLogin.json.data.token, undefined);
      assert.ok(strongProdLogin.authToken);

      // 5f. Non-production POST /api/seed/demo is strictly seed-only and never issues session cookies or auth data
      process.env.NODE_ENV = 'development';
      delete process.env.DEMO_USER_PASSWORD;
      delete process.env.DEMO_SEED_SECRET;
      resetAllRateLimiters();

      const localDemoSeed = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(localDemoSeed.status, 200);
      assert.equal(localDemoSeed.json.data.seeded, true);
      assert.equal(localDemoSeed.json.data.user, undefined);
      assert.equal(localDemoSeed.json.data.token, undefined);
      assert.equal(localDemoSeed.authToken, undefined);
    } finally {
      if (origNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = origNodeEnv;
      if (origEnableDemo === undefined) delete process.env.ENABLE_DEMO_SEED;
      else process.env.ENABLE_DEMO_SEED = origEnableDemo;
      if (origDemoPassword === undefined) delete process.env.DEMO_USER_PASSWORD;
      else process.env.DEMO_USER_PASSWORD = origDemoPassword;
      if (origDemoSeedSecret === undefined) delete process.env.DEMO_SEED_SECRET;
      else process.env.DEMO_SEED_SECRET = origDemoSeedSecret;
    }
  });

  it('6. Renders frontend Forgot Password flow truthfully and completes end-to-end password reset via frontend API client without localStorage storage', async () => {
    resetAllRateLimiters();

    // Install a spy localStorage in Node so AuthProvider renders and we can verify zero OTP/resetToken writes
    const storageWrites: Array<{ key: string; value: string }> = [];
    const origLocalStorage = (globalThis as any).localStorage;
    (globalThis as any).localStorage = {
      getItem: () => null,
      setItem: (key: string, value: string) => {
        storageWrites.push({ key, value });
      },
      removeItem: () => {},
      clear: () => {},
    };

    try {
      // 6a. AuthScreen login mode exposes Forgot password? entry and canonical card classes
      const authMarkup = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement(AuthProvider, null, React.createElement(AuthScreen))
        )
      );
      assert.ok(authMarkup.includes('Forgot password?'), 'Login screen must include Forgot password? entry');

      // 6b. ForgotPasswordFlow renders all steps cleanly and never claims false delivery when deliveryConfigured=false
      const emailStepMarkup = renderToStaticMarkup(
        React.createElement(ForgotPasswordFlow, {
          initialEmail: 'user@example.com',
          initialStep: 'email',
          onBackToLogin: () => {},
        })
      );
      assert.ok(emailStepMarkup.includes('Account Email Address'));
      assert.ok(emailStepMarkup.includes('Request Verification Code'));

      const unconfiguredOtpMarkup = renderToStaticMarkup(
        React.createElement(ForgotPasswordFlow, {
          initialEmail: 'user@example.com',
          initialStep: 'otp',
          initialDeliveryConfigured: false,
          onBackToLogin: () => {},
        })
      );
      assert.ok(
        unconfiguredOtpMarkup.includes('Verification code delivery is not configured yet'),
        'Must clearly explain delivery is not configured yet'
      );
      assert.ok(
        unconfiguredOtpMarkup.includes('No email or SMS was sent'),
        'Must explicitly clarify no email or SMS was sent'
      );
      assert.ok(unconfiguredOtpMarkup.includes('6-Digit Verification Code'));
      assert.ok(unconfiguredOtpMarkup.includes('maxLength="6"'));

      const newPwMarkup = renderToStaticMarkup(
        React.createElement(ForgotPasswordFlow, {
          initialEmail: 'user@example.com',
          initialStep: 'new-password',
          onBackToLogin: () => {},
        })
      );
      assert.ok(newPwMarkup.includes('New Password'));
      assert.ok(newPwMarkup.includes('Confirm New Password'));

      // 6c. Static check: ForgotPasswordFlow must never call localStorage/sessionStorage or console.log
      const flowSource = fs.readFileSync(
        path.resolve(process.cwd(), 'frontend/src/features/auth/components/ForgotPasswordFlow.tsx'),
        'utf8'
      );
      assert.equal(/\blocalStorage\s*[\.\[]/.test(flowSource), false, 'ForgotPasswordFlow must never use localStorage');
      assert.equal(/\bsessionStorage\s*[\.\[]/.test(flowSource), false, 'ForgotPasswordFlow must never use sessionStorage');
      assert.equal(/\bconsole\.log\s*\(/.test(flowSource), false, 'ForgotPasswordFlow must never console.log secrets');

      // 6d. End-to-end integration test of frontend api.auth password-reset client against live backend
      const email = uniqueEmail('frontend_reset_e2e');
      const reg = await apiFetch('/api/auth/register', {
        method: 'POST',
        body: { name: 'Frontend Reset User', email, password: 'InitialPassword123!' },
      });
      assert.equal(reg.status, 201);
      const oldSessionToken = reg.authToken!;

      const capturedOtps: string[] = [];
      setOtpDeliveryProvider({
        isConfigured: () => true,
        async sendPasswordResetOtp({ otp }) {
          capturedOtps.push(otp);
          return { delivered: true, provider: 'test-e2e' };
        },
      });

      const cookieJar = new Map<string, string>();
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: any, init?: any) => {
        if (typeof input === 'string' && input.startsWith('/api/')) {
          assert.equal(init?.credentials, 'include', `Expected credentials: 'include' for ${input}`);
          const nextHeaders: Record<string, string> = {
            ...(init?.headers || {}),
            Origin: baseUrl,
          };
          if (cookieJar.size > 0) {
            nextHeaders.Cookie = Array.from(cookieJar.entries())
              .map(([k, v]) => `${k}=${v}`)
              .join('; ');
          }
          const res = await originalFetch(`${baseUrl}${input}`, { ...init, headers: nextHeaders });
          const setCookies: string[] =
            typeof (res.headers as any).getSetCookie === 'function'
              ? (res.headers as any).getSetCookie()
              : res.headers.get('set-cookie')
                ? [res.headers.get('set-cookie')!]
                : [];
          for (const raw of setCookies) {
            const pair = raw.split(';')[0];
            const eq = pair.indexOf('=');
            if (eq > 0) {
              const name = pair.slice(0, eq).trim();
              const value = pair.slice(eq + 1).trim();
              if (!value || /Max-Age=0/i.test(raw)) {
                cookieJar.delete(name);
              } else {
                cookieJar.set(name, value);
              }
            }
          }
          return res;
        }
        return originalFetch(input, init);
      }) as typeof fetch;

      try {
        // Step 1: Request OTP
        const reqResult = await api.auth.requestPasswordReset(email);
        assert.equal(reqResult.deliveryConfigured, true);
        assert.ok(reqResult.resendCooldownSeconds >= 5);
        assert.equal(capturedOtps.length, 1);

        // Immediate resend via frontend client surfaces ApiRequestError with retryAfterSeconds
        let caughtCooldown: ApiRequestError | null = null;
        try {
          await api.auth.requestPasswordReset(email);
        } catch (err) {
          if (err instanceof ApiRequestError) caughtCooldown = err;
        }
        assert.ok(caughtCooldown, 'Expected ApiRequestError on immediate resend');
        assert.equal(caughtCooldown.status, 429);
        assert.ok(typeof caughtCooldown.retryAfterSeconds === 'number' && caughtCooldown.retryAfterSeconds > 0);

        // Step 2: Verify 6-digit OTP
        const verifyResult = await api.auth.verifyPasswordResetOtp(email, capturedOtps[0]);
        assert.ok(verifyResult.resetToken.length >= 64);

        // Step 3: Confirm new password
        const confirmResult = await api.auth.confirmPasswordReset({
          email,
          resetToken: verifyResult.resetToken,
          newPassword: 'UpdatedFrontendPass456!',
        });
        assert.ok(confirmResult.message.toLowerCase().includes('reset successfully'));
      } finally {
        globalThis.fetch = originalFetch;
        resetOtpDeliveryProvider();
      }

      // Assert zero writes to localStorage occurred across the entire password reset flow
      assert.equal(
        storageWrites.length,
        0,
        `Password reset flow must never write OTP or resetToken to localStorage (saw ${storageWrites.length} writes)`
      );

      // Old JWT is invalidated; new password logs in cleanly
      assert.equal((await apiFetch('/api/auth/me', { token: oldSessionToken })).status, 401);
      const newLogin = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { email, password: 'UpdatedFrontendPass456!' },
      });
      assert.equal(newLogin.status, 200);
    } finally {
      if (origLocalStorage === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = origLocalStorage;
    }
  });
});

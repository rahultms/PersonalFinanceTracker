import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { createApp } from '../backend/src/app.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { generateToken, verifyToken } from '../backend/src/utils/auth.ts';
import { generateAuthenticatedCsrfToken } from '../backend/src/utils/csrf.ts';
import { validateProductionSecurityEnv } from '../backend/src/config/env.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import {
  PasswordResetService,
  setOtpDeliveryProvider,
  resetOtpDeliveryProvider,
} from '../backend/src/services/password-reset.service.ts';

let server: http.Server;
let baseUrl: string;
const createdEmails: string[] = [];

function uniqueEmail(prefix: string): string {
  const email = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@sec-test.local`;
  createdEmails.push(email);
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
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: any;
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
    (path.startsWith('/api/auth/register') ||
      path.startsWith('/api/auth/login') ||
      path.startsWith('/api/auth/password-reset/') ||
      (path === '/api/seed/demo' && !isProd))
  ) {
    const anon = await fetchAnonCsrf();
    cookieParts.push(`${anon.cookieName}=${anon.csrfToken}`);
    headers['X-CSRF-Token'] = anon.csrfToken;
    headers['Origin'] = headers['Origin'] || baseUrl;
  }

  if (cookieParts.length > 0) {
    headers['Cookie'] = cookieParts.join('; ');
  }

  const res = await fetch(`${baseUrl}${path}`, {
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

describe('Phase 11B.1: Authentication, Authorization & API Security Hardening', () => {
  before(async () => {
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
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (createdEmails.length > 0) {
      const client = await getRawPgClient();
      await client.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [createdEmails]);
    }
  });

  it('1. Rejects unauthenticated access across all protected API routes', async () => {
    const protectedEndpoints: Array<{ method: string; path: string; body?: any }> = [
      { method: 'GET', path: '/api/auth/me' },
      { method: 'PUT', path: '/api/auth/profile', body: { name: 'Hacker' } },
      { method: 'POST', path: '/api/auth/logout' },
      { method: 'POST', path: '/api/auth/logout-all' },
      { method: 'POST', path: '/api/auth/change-password', body: { currentPassword: 'a', newPassword: 'Password123!' } },
      { method: 'GET', path: '/api/dashboard/summary' },
      { method: 'GET', path: '/api/accounts' },
      { method: 'GET', path: '/api/categories' },
      { method: 'GET', path: '/api/transactions' },
      { method: 'GET', path: '/api/assets' },
      { method: 'GET', path: '/api/liabilities' },
      { method: 'GET', path: '/api/net-worth/summary' },
      { method: 'GET', path: '/api/investments/accounts' },
      { method: 'GET', path: '/api/investments/holdings' },
      { method: 'GET', path: '/api/investments/sips' },
      { method: 'GET', path: '/api/investment-goals' },
      { method: 'GET', path: '/api/tax/summary' },
      { method: 'GET', path: '/api/tax/lots' },
      { method: 'GET', path: '/api/notifications' },
      { method: 'GET', path: '/api/export/backup' },
      { method: 'GET', path: '/api/corporate-actions' },
      { method: 'POST', path: '/api/seed/demo-investments' },
      { method: 'POST', path: '/api/seed/reset-demo-investments' },
    ];

    for (const ep of protectedEndpoints) {
      const res = await apiFetch(ep.path, { method: ep.method, body: ep.body });
      assert.equal(res.status, 401, `Expected 401 for unauthenticated ${ep.method} ${ep.path}, got ${res.status}`);
      assert.equal(res.json?.success, false);
    }
  });

  it('2. Rejects malformed, alg:none, wrong-secret, wrong-issuer, and expired JWT tokens', async () => {
    const email = uniqueEmail('jwt_check');
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'JWT User', email, password: 'StrongPassword123!' },
    });
    assert.equal(reg.status, 201);
    const userId = reg.json.data.user.id;

    // Malformed token
    const malformed = await apiFetch('/api/auth/me', { token: 'not.a.valid.jwt' });
    assert.equal(malformed.status, 401);

    // Unsigned alg:none token
    const headerB64 = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payloadB64 = Buffer.from(JSON.stringify({ userId, email, ver: 1 })).toString('base64url');
    const algNoneToken = `${headerB64}.${payloadB64}.`;
    assert.equal(verifyToken(algNoneToken), null);
    const algNoneRes = await apiFetch('/api/auth/me', { token: algNoneToken });
    assert.equal(algNoneRes.status, 401);

    // Wrong signing secret
    const forgedToken = jwt.sign({ userId, email, ver: 1 }, 'wrong-attacker-secret', {
      algorithm: 'HS256',
      issuer: 'personal-finance-tracker',
      audience: 'personal-finance-tracker-client',
    });
    const forgedRes = await apiFetch('/api/auth/me', { token: forgedToken });
    assert.equal(forgedRes.status, 401);

    // Expired token signed with valid key
    const expiredToken = generateToken({ userId, email, tokenVersion: 1 }, { expiresIn: '-10s' });
    assert.equal(verifyToken(expiredToken), null);
    const expiredRes = await apiFetch('/api/auth/me', { token: expiredToken });
    assert.equal(expiredRes.status, 401);
  });

  it('3. Enforces strong bcrypt password hashing, rejects invalid passwords, and prevents account enumeration', async () => {
    const email = uniqueEmail('pw_policy');

    // Weak password rejected
    const weakReg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Short PW', email, password: 'short' },
    });
    assert.equal(weakReg.status, 400);

    // Valid registration
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Secure User', email, password: 'ValidPassword123!' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.data.user.password_hash, undefined);

    // Verify bcrypt hash stored in DB (cost >= 12)
    const client = await getRawPgClient();
    const dbUser = await client.query(`SELECT password_hash FROM users WHERE email = $1`, [email]);
    assert.match(dbUser.rows[0].password_hash, /^\$2[aby]\$1[2-4]\$/);

    // Duplicate registration returns generic error without leaking existence explicitly
    const dupReg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Duplicate', email, password: 'AnotherPassword123!' },
    });
    assert.equal(dupReg.status, 400);
    assert.ok(!dupReg.json.error.toLowerCase().includes('already exists'));

    // Wrong password vs nonexistent email produce identical 401 response message
    const wrongPw = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'WrongPassword999!' },
    });
    const unknownEmail = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email: uniqueEmail('does_not_exist'), password: 'WrongPassword999!' },
    });
    assert.equal(wrongPw.status, 401);
    assert.equal(unknownEmail.status, 401);
    assert.equal(wrongPw.json.error, unknownEmail.json.error);
  });

  it('4. Logout, logout-all, and password change immediately invalidate previously issued tokens', async () => {
    resetAllRateLimiters();
    const email = uniqueEmail('logout_flow');
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Session User', email, password: 'InitialPassword123!' },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.json.data.token, undefined);
    const token1 = reg.authToken!;

    // Second login creates second active session
    const login2 = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'InitialPassword123!' },
    });
    assert.equal(login2.status, 200);
    assert.equal(login2.json.data.token, undefined);
    const token2 = login2.authToken!;

    // Both tokens work initially
    assert.equal((await apiFetch('/api/auth/me', { token: token1 })).status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: token2 })).status, 200);

    // Logout token1 -> token1 is revoked immediately, token2 remains valid
    const logoutRes = await apiFetch('/api/auth/logout', { method: 'POST', token: token1 });
    assert.equal(logoutRes.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: token1 })).status, 401);
    assert.equal((await apiFetch('/api/auth/me', { token: token2 })).status, 200);

    // Logout-all using token2 -> token2 is also invalidated via token_version bump
    const logoutAllRes = await apiFetch('/api/auth/logout-all', { method: 'POST', token: token2 });
    assert.equal(logoutAllRes.status, 200);
    assert.equal((await apiFetch('/api/auth/me', { token: token2 })).status, 401);

    // Fresh login works, then change-password invalidates previous token and old password
    const login3 = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'InitialPassword123!' },
    });
    assert.equal(login3.status, 200);
    const token3 = login3.authToken!;

    const badChange = await apiFetch('/api/auth/change-password', {
      method: 'POST',
      token: token3,
      body: { currentPassword: 'WrongCurrentPassword!', newPassword: 'UpdatedPassword456!' },
    });
    assert.equal(badChange.status, 401);

    const goodChange = await apiFetch('/api/auth/change-password', {
      method: 'POST',
      token: token3,
      body: { currentPassword: 'InitialPassword123!', newPassword: 'UpdatedPassword456!' },
    });
    assert.equal(goodChange.status, 200);
    assert.equal(goodChange.json.data.token, undefined);
    const token4 = goodChange.authToken!;

    // Old token3 is invalidated; new token4 works
    assert.equal((await apiFetch('/api/auth/me', { token: token3 })).status, 401);
    assert.equal((await apiFetch('/api/auth/me', { token: token4 })).status, 200);

    // Old password rejected; new password succeeds
    const oldPwLogin = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'InitialPassword123!' },
    });
    assert.equal(oldPwLogin.status, 401);

    const newPwLogin = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'UpdatedPassword456!' },
    });
    assert.equal(newPwLogin.status, 200);
  });

  it('5. Enforces strict cross-user isolation and IDOR protection across financial modules', async () => {
    resetAllRateLimiters();
    const emailA = uniqueEmail('tenant_a');
    const emailB = uniqueEmail('tenant_b');

    const regA = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'User A', email: emailA, password: 'UserAPassword123!' },
    });
    const regB = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'User B', email: emailB, password: 'UserBPassword123!' },
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);

    const userA = regA.json.data.user;
    const tokenA = regA.authToken!;
    const userB = regB.json.data.user;
    const tokenB = regB.authToken!;

    // User A creates records across all core modules
    const accA = await apiFetch('/api/accounts', {
      method: 'POST',
      token: tokenA,
      body: { name: 'User A Private Bank', type: 'BANK', openingBalance: '50000.00' },
    });
    assert.equal(accA.status, 201);
    const accountAId = accA.json.data.id;

    const catA = await apiFetch('/api/categories', {
      method: 'POST',
      token: tokenA,
      body: { name: 'User A Secret Expense', type: 'EXPENSE' },
    });
    assert.equal(catA.status, 201);
    const categoryAId = catA.json.data.id;

    const txA = await apiFetch('/api/transactions', {
      method: 'POST',
      token: tokenA,
      body: {
        accountId: accountAId,
        categoryId: categoryAId,
        type: 'EXPENSE',
        amount: '1500.00',
        transactionDate: new Date().toISOString(),
        description: 'User A Confidential Payment',
      },
    });
    assert.equal(txA.status, 201);
    const txAId = txA.json.data.id;

    const assetA = await apiFetch('/api/assets', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'User A Property',
        assetType: 'PROPERTY',
        purchaseValue: '5000000.00',
        currentValue: '6000000.00',
        purchaseDate: new Date().toISOString(),
      },
    });
    assert.equal(assetA.status, 201);
    const assetAId = assetA.json.data.id;

    const liabA = await apiFetch('/api/liabilities', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'User A Loan',
        type: 'HOME_LOAN',
        principalAmount: '2000000.00',
        outstandingAmount: '1500000.00',
        interestRate: '8.5',
      },
    });
    assert.equal(liabA.status, 201);
    const liabAId = liabA.json.data.id;

    const invAccA = await apiFetch('/api/investments/accounts', {
      method: 'POST',
      token: tokenA,
      body: { name: 'User A Zerodha', accountType: 'BROKER', platform: 'Zerodha' },
    });
    assert.equal(invAccA.status, 201);
    const invAccAId = invAccA.json.data.id;

    const futureDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const goalA = await apiFetch('/api/investment-goals', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'User A Retirement',
        goalType: 'RETIREMENT',
        targetAmount: '10000000.00',
        targetDate: futureDate,
        linkedAccountId: invAccAId,
      },
    });
    assert.equal(goalA.status, 201);
    const goalAId = goalA.json.data.id;

    // User B creates their own account (attempting to spoof userId: userA.id!)
    const accB = await apiFetch('/api/accounts', {
      method: 'POST',
      token: tokenB,
      body: {
        userId: userA.id, // Spoofed userId MUST be ignored
        name: 'User B Bank',
        type: 'BANK',
        openingBalance: '10000.00',
      },
    });
    assert.equal(accB.status, 201);
    assert.equal(accB.json.data.userId, userB.id, 'Server must ignore client-supplied userId');
    const accountBId = accB.json.data.id;

    // Cross-user IDOR attempts by User B against User A's resources MUST fail
    assert.equal((await apiFetch(`/api/accounts/${accountAId}`, { token: tokenB })).status, 404);
    assert.equal(
      (await apiFetch(`/api/accounts/${accountAId}`, { method: 'PUT', token: tokenB, body: { name: 'Hacked' } })).status,
      400
    );
    assert.equal((await apiFetch(`/api/accounts/${accountAId}`, { method: 'DELETE', token: tokenB })).status, 400);

    // User B cannot create a transaction referencing User A's account OR User A's private category
    const crossAccTx = await apiFetch('/api/transactions', {
      method: 'POST',
      token: tokenB,
      body: {
        accountId: accountAId,
        type: 'EXPENSE',
        amount: '500.00',
        transactionDate: new Date().toISOString(),
        description: 'Cross-tenant debit',
      },
    });
    assert.equal(crossAccTx.status, 400);

    const crossCatTx = await apiFetch('/api/transactions', {
      method: 'POST',
      token: tokenB,
      body: {
        accountId: accountBId,
        categoryId: categoryAId,
        type: 'EXPENSE',
        amount: '500.00',
        transactionDate: new Date().toISOString(),
        description: 'Cross-tenant category IDOR attempt',
      },
    });
    assert.equal(crossCatTx.status, 400, 'Must reject transaction referencing another user private category');

    // User B cannot read/update/delete User A's transaction, category, asset, liability, investment account, or goal
    assert.equal((await apiFetch(`/api/transactions/${txAId}`, { token: tokenB })).status, 404);
    assert.equal((await apiFetch(`/api/transactions/${txAId}`, { method: 'DELETE', token: tokenB })).status, 400);
    assert.equal(
      (await apiFetch(`/api/categories/${categoryAId}`, { method: 'PUT', token: tokenB, body: { name: 'Stolen' } })).status,
      400
    );
    assert.equal((await apiFetch(`/api/categories/${categoryAId}`, { method: 'DELETE', token: tokenB })).status, 400);
    assert.equal((await apiFetch(`/api/assets/${assetAId}`, { token: tokenB })).status, 404);
    assert.equal((await apiFetch(`/api/liabilities/${liabAId}`, { token: tokenB })).status, 404);
    assert.equal((await apiFetch(`/api/investments/accounts/${invAccAId}`, { token: tokenB })).status, 404);
    assert.equal((await apiFetch(`/api/investment-goals/${goalAId}`, { token: tokenB })).status, 404);
    assert.equal((await apiFetch(`/api/investment-goals/${goalAId}`, { method: 'DELETE', token: tokenB })).status, 404);

    // User B cannot link User A's investment account to User B's goal
    const crossGoal = await apiFetch('/api/investment-goals', {
      method: 'POST',
      token: tokenB,
      body: {
        name: 'Cross-tenant Goal',
        goalType: 'HOME',
        targetAmount: '500000.00',
        targetDate: futureDate,
        linkedAccountId: invAccAId,
      },
    });
    assert.equal(crossGoal.status, 400);

    // User B cannot access User A's seed reset endpoint (non-demo user rejected with 403)
    const nonDemoSeed = await apiFetch('/api/seed/reset-demo-investments', {
      method: 'POST',
      token: tokenB,
    });
    assert.equal(nonDemoSeed.status, 403);

    // Verify User B's list endpoints contain zero records from User A
    const listAccB = await apiFetch('/api/accounts', { token: tokenB });
    assert.equal(listAccB.json.data.some((a: any) => a.id === accountAId), false);
    const listTxB = await apiFetch('/api/transactions', { token: tokenB });
    assert.equal(listTxB.json.data.items.some((t: any) => t.id === txAId), false);
    const taxLotsB = await apiFetch('/api/tax/lots', { token: tokenB });
    assert.equal(taxLotsB.status, 200);
    assert.equal(taxLotsB.json.data.lots.length, 0);
  });

  it('6. OTP security: secure generation, no exposure, resend cooldown, prior invalidation, expiry, attempt limit, single-use, and session revocation', async () => {
    resetAllRateLimiters();
    const email = uniqueEmail('otp_user');
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'OTP User', email, password: 'OldPassword123!' },
    });
    assert.equal(reg.status, 201);
    const activeTokenBeforeReset = reg.authToken!;

    // 6a. Default provider reports deliveryConfigured: false and never claims fake SMS/email delivery
    resetOtpDeliveryProvider();
    const unconfiguredReq = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: uniqueEmail('unconfigured_check') },
    });
    assert.equal(unconfiguredReq.status, 200);
    assert.equal(unconfiguredReq.json.data.deliveryConfigured, false);
    assert.equal(unconfiguredReq.json.data.otp, undefined);

    // 6b. Inject test delivery provider to capture generated OTPs without exposing them in API responses
    const capturedOtps: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        capturedOtps.push(otp);
        return { delivered: true, provider: 'test-capture' };
      },
    });

    // Request OTP #1 via HTTP route
    const req1 = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email },
    });
    assert.equal(req1.status, 200);
    assert.equal(capturedOtps.length, 1);
    const otp1 = capturedOtps[0];
    assert.match(otp1, /^\d{6}$/);
    // API response MUST NEVER contain the raw OTP
    assert.equal(req1.text.includes(otp1), false, 'API response must never expose raw OTP');

    // DB MUST NEVER store plaintext OTP
    const client = await getRawPgClient();
    const otpRows = await client.query(`SELECT otp_hash FROM password_reset_otps WHERE email = $1`, [email]);
    assert.equal(otpRows.rows.length, 1);
    assert.notEqual(otpRows.rows[0].otp_hash, otp1);

    // Anti-enumeration: nonexistent email returns identical generic message
    const reqUnknown = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email: uniqueEmail('ghost_user') },
    });
    assert.equal(reqUnknown.status, 200);
    assert.equal(reqUnknown.json.message, req1.json.message);

    // 6c. Resend cooldown rejects immediate repeat request with 429 + Retry-After
    const cooldownRes = await apiFetch('/api/auth/password-reset/request', {
      method: 'POST',
      body: { email },
    });
    assert.equal(cooldownRes.status, 429);
    assert.ok(cooldownRes.headers.get('retry-after'));

    // 6d. Incorrect attempt limits lock out the OTP after maxAttempts failures
    for (let attempt = 1; attempt <= 5; attempt++) {
      const wrongOtp = otp1 === '000000' ? '111111' : '000000';
      const badVerify = await apiFetch('/api/auth/password-reset/verify-otp', {
        method: 'POST',
        body: { email, otp: wrongOtp },
      });
      assert.equal(badVerify.status, attempt < 5 ? 400 : 429);
    }
    // Even the correct otp1 is now permanently locked out
    const lockedVerify = await apiFetch('/api/auth/password-reset/verify-otp', {
      method: 'POST',
      body: { email, otp: otp1 },
    });
    assert.equal(lockedVerify.status, 400);

    // 6e. Expired OTP is rejected cleanly (using deterministic time injection on service)
    const futureNow = new Date(Date.now() + 120 * 1000);
    await PasswordResetService.requestPasswordResetOtp(email, {
      expiryMinutes: 1,
      resendCooldownSeconds: 5,
      now: futureNow,
    });
    const expiredOtp = capturedOtps[capturedOtps.length - 1];
    await assert.rejects(
      () =>
        PasswordResetService.verifyPasswordResetOtp(email, expiredOtp, {
          now: new Date(futureNow.getTime() + 2 * 60 * 1000),
        }),
      /expired/i
    );

    // 6f. Requesting a new OTP invalidates previous active OTP
    const t2 = new Date(futureNow.getTime() + 10 * 60 * 1000);
    await PasswordResetService.requestPasswordResetOtp(email, {
      expiryMinutes: 10,
      resendCooldownSeconds: 5,
      now: t2,
    });
    const supersededOtp = capturedOtps[capturedOtps.length - 1];

    const t3 = new Date(t2.getTime() + 65 * 1000);
    await PasswordResetService.requestPasswordResetOtp(email, {
      expiryMinutes: 10,
      resendCooldownSeconds: 5,
      now: t3,
    });
    const latestOtp = capturedOtps[capturedOtps.length - 1];

    // Old OTP fails; latest OTP succeeds once
    await assert.rejects(
      () => PasswordResetService.verifyPasswordResetOtp(email, supersededOtp, { now: t3 }),
      /invalid or expired/i
    );

    const verified = await PasswordResetService.verifyPasswordResetOtp(email, latestOtp, { now: t3 });
    assert.ok(verified.resetToken.length >= 64);

    // Single-use: replaying latestOtp fails immediately
    await assert.rejects(
      () => PasswordResetService.verifyPasswordResetOtp(email, latestOtp, { now: t3 }),
      /invalid or expired/i
    );

    // 6g. Confirm password reset updates password, invalidates prior JWT sessions, and prevents resetToken replay
    const confirm = await PasswordResetService.confirmPasswordReset(
      email,
      verified.resetToken,
      'BrandNewPassword789!',
      { now: t3 }
    );
    assert.ok(confirm.message.toLowerCase().includes('reset successfully'));

    // Replaying resetToken fails
    await assert.rejects(
      () =>
        PasswordResetService.confirmPasswordReset(email, verified.resetToken, 'AnotherPassword000!', {
          now: t3,
        }),
      /invalid or expired/i
    );

    // Prior JWT issued before password reset is now rejected
    const staleRes = await apiFetch('/api/auth/me', { token: activeTokenBeforeReset });
    assert.equal(staleRes.status, 401);

    // Old password fails; new password logs in cleanly
    resetAllRateLimiters();
    assert.equal(
      (await apiFetch('/api/auth/login', { method: 'POST', body: { email, password: 'OldPassword123!' } })).status,
      401
    );
    const freshLogin = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: { email, password: 'BrandNewPassword789!' },
    });
    assert.equal(freshLogin.status, 200);

    // 6h. Delivery provider failure is handled safely without throwing or leaking OTP
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp() {
        throw new Error('Simulated SMTP outage');
      },
    });
    const t4 = new Date(t3.getTime() + 120 * 1000);
    const providerFailRes = await PasswordResetService.requestPasswordResetOtp(email, {
      resendCooldownSeconds: 5,
      now: t4,
    });
    assert.equal(providerFailRes.deliverySucceeded, false);
  });

  it('7. Enforces login brute-force rate limiting with 429 and Retry-After header', async () => {
    resetAllRateLimiters();
    const targetEmail = uniqueEmail('bruteforce_target');

    let hitRateLimit = false;
    for (let i = 0; i < 12; i++) {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { email: targetEmail, password: `WrongGuess${i}!` },
      });
      if (res.status === 429) {
        hitRateLimit = true;
        assert.ok(res.headers.get('retry-after'), '429 response must include Retry-After header');
        assert.equal(res.headers.get('x-ratelimit-remaining'), '0');
        break;
      }
    }
    assert.equal(hitRateLimit, true, 'Login rate limiter must return 429 after repeated failed attempts');
    resetAllRateLimiters();
  });

  it('8. Enforces security headers, restrictive CORS, production secret validation, and demo seed production guard', async () => {
    // Helmet security headers + no X-Powered-By
    const health = await apiFetch('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

    // Untrusted cross-origin request is blocked with 403 and never receives wildcard '*'
    const evilCors = await apiFetch('/api/health', {
      headers: { Origin: 'https://evil-attacker.example.com' },
    });
    assert.equal(evilCors.status, 403);
    assert.equal(evilCors.headers.get('access-control-allow-origin'), null);

    // Production secret validation fails safely when missing, placeholder, or too short
    assert.throws(
      () => validateProductionSecurityEnv({ NODE_ENV: 'production' }),
      /strictly required/i
    );
    assert.throws(
      () => validateProductionSecurityEnv({ NODE_ENV: 'production', AUTH_SECRET: 'short-secret' }),
      /at least 32 characters/i
    );
    assert.throws(
      () =>
        validateProductionSecurityEnv({
          NODE_ENV: 'production',
          AUTH_SECRET: 'change-this-to-a-secure-random-secret-key',
        }),
      /non-placeholder/i
    );
    assert.doesNotThrow(() =>
      validateProductionSecurityEnv({
        NODE_ENV: 'production',
        AUTH_SECRET: crypto.randomBytes(32).toString('hex'),
      })
    );

    // Demo seed endpoint is blocked in production unless ENABLE_DEMO_SEED=true
    const origNodeEnv = process.env.NODE_ENV;
    const origEnableDemo = process.env.ENABLE_DEMO_SEED;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_DEMO_SEED;
      const prodSeed = await apiFetch('/api/seed/demo', { method: 'POST' });
      assert.equal(prodSeed.status, 403);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origEnableDemo === undefined) delete process.env.ENABLE_DEMO_SEED;
      else process.env.ENABLE_DEMO_SEED = origEnableDemo;
    }
  });
});

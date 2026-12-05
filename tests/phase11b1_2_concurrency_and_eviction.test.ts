import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../backend/src/app.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import {
  PasswordResetService,
  OtpSecurityError,
  setOtpDeliveryProvider,
  resetOtpDeliveryProvider,
} from '../backend/src/services/password-reset.service.ts';
import {
  createLoginRateLimiter,
  createRateLimiter,
  getRateLimiterStoreSize,
  resetAllRateLimiters,
} from '../backend/src/middleware/rate-limit.middleware.ts';

let server: http.Server;
let baseUrl: string;
const createdEmails: string[] = [];
const touchedCooldownEmails: string[] = [];

function uniqueEmail(prefix: string): string {
  const email = `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}@sec-p11b12.local`;
  createdEmails.push(email);
  touchedCooldownEmails.push(email);
  return email;
}

async function fetchAnonCsrf(): Promise<{ cookieHeader: string; csrfToken: string }> {
  const res = await fetch(`${baseUrl}/api/auth/csrf`);
  const json: any = await res.json();
  const setCookies =
    typeof (res.headers as any).getSetCookie === 'function'
      ? ((res.headers as any).getSetCookie() as string[])
      : [];
  const csrfPair = (setCookies[0] || '').split(';')[0] || `pft_csrf=${json.csrfToken}`;
  return { cookieHeader: csrfPair, csrfToken: json.csrfToken };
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
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (options.token) {
    headers['Cookie'] = `pft_session=${options.token}`;
  }
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS' && !headers['X-CSRF-Token']) {
    const anon = await fetchAnonCsrf();
    headers['Origin'] = headers['Origin'] || baseUrl;
    headers['X-CSRF-Token'] = anon.csrfToken;
    headers['Cookie'] = headers['Cookie']
      ? `${headers['Cookie']}; ${anon.cookieHeader}`
      : anon.cookieHeader;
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
  return { status: res.status, headers: res.headers, json, text };
}

function invokeMiddleware(
  middleware: (req: any, res: any, next: () => void) => void,
  req: { ip: string; body?: Record<string, unknown> }
): { passed: boolean; status: number; headers: Record<string, string>; body: any } {
  const headers: Record<string, string> = {};
  let status = 200;
  let body: any = null;
  let passed = false;

  const mockReq: any = {
    ip: req.ip,
    socket: { remoteAddress: req.ip },
    body: req.body ?? {},
  };
  const mockRes: any = {
    setHeader(key: string, value: string) {
      headers[key.toLowerCase()] = value;
    },
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: any) {
      body = payload;
      return this;
    },
  };

  middleware(mockReq, mockRes, () => {
    passed = true;
  });

  return { passed, status, headers, body };
}

describe('Phase 11B.1.2: Concurrent Password Reset & Rate-Limiter Eviction Hardening', () => {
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

  it('1. Serializes 12 parallel password-reset requests for a previously unused existing email so exactly 1 OTP is issued and delivered', async () => {
    resetAllRateLimiters();
    const email = uniqueEmail('conc_existing_direct');

    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Concurrent User', email, password: 'StrongPassword123!' },
    });
    assert.equal(reg.status, 201);

    const deliveredOtps: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        // Introduce slight async latency to verify serialization happens inside DB transaction, not delivery
        await new Promise((r) => setTimeout(r, 15));
        deliveredOtps.push(otp);
        return { delivered: true, provider: 'mock-concurrency-provider' };
      },
    });

    const parallelCount = 12;
    const results = await Promise.allSettled(
      Array.from({ length: parallelCount }, () =>
        PasswordResetService.requestPasswordResetOtp(email)
      )
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    assert.equal(fulfilled.length, 1, `Expected exactly 1 request to succeed, got ${fulfilled.length}`);
    assert.equal(rejected.length, parallelCount - 1);

    for (const rej of rejected) {
      assert.ok(rej.reason instanceof OtpSecurityError, 'Rejected concurrent calls must throw OtpSecurityError');
      assert.equal(rej.reason.statusCode, 429);
      assert.ok(
        typeof rej.reason.retryAfterSeconds === 'number' && rej.reason.retryAfterSeconds > 0,
        'Concurrent 429 error must include retryAfterSeconds'
      );
    }

    assert.equal(deliveredOtps.length, 1, 'Exactly one OTP message must be delivered per cooldown window');
    assert.match(deliveredOtps[0], /^\d{6}$/);

    // Verify database state: exactly 1 active OTP and 1 cooldown record
    const client = await getRawPgClient();
    const activeOtps = await client.query(
      `SELECT id FROM password_reset_otps WHERE email = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
      [email]
    );
    const totalOtps = await client.query(
      `SELECT id FROM password_reset_otps WHERE email = $1`,
      [email]
    );
    const cooldownRows = await client.query(
      `SELECT email FROM password_reset_cooldowns WHERE email = $1`,
      [email]
    );
    assert.equal(activeOtps.rows.length, 1, 'Exactly one active OTP must remain for the account');
    assert.equal(totalOtps.rows.length, 1, 'Exactly one OTP row must have been created');
    assert.equal(cooldownRows.rows.length, 1, 'Exactly one cooldown row must exist');

    resetOtpDeliveryProvider();
  });

  it('2. Produces identical externally observable concurrency behavior for existing and nonexistent emails over HTTP and direct service calls', async () => {
    resetAllRateLimiters();
    const existingEmail = uniqueEmail('conc_http_existing');
    const nonexistentEmail = uniqueEmail('conc_http_nonexistent');

    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'HTTP Race User', email: existingEmail, password: 'StrongPassword123!' },
    });
    assert.equal(reg.status, 201);

    const delivered: Array<{ email: string; otp: string }> = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ email, otp }) {
        await new Promise((r) => setTimeout(r, 10));
        delivered.push({ email, otp });
        return { delivered: true, provider: 'mock-http-concurrency' };
      },
    });

    // 2a. 12 parallel HTTP requests for previously unused EXISTING email
    resetAllRateLimiters();
    const existingResponses = await Promise.all(
      Array.from({ length: 12 }, () =>
        apiFetch('/api/auth/password-reset/request', {
          method: 'POST',
          body: { email: existingEmail },
        })
      )
    );

    const existing200 = existingResponses.filter((r) => r.status === 200);
    const existing429 = existingResponses.filter((r) => r.status === 429);
    assert.equal(existing200.length, 1, 'Exactly 1 parallel HTTP request must return 200 for existing email');
    assert.equal(existing429.length, 11, 'Remaining 11 parallel HTTP requests must return 429 for existing email');
    for (const r of existing429) {
      assert.ok(r.headers.get('retry-after'), '429 HTTP response must include Retry-After header');
    }
    assert.equal(delivered.length, 1);
    assert.equal(existing200[0].text.includes(delivered[0].otp), false, 'Raw OTP must never appear in HTTP body');

    // 2b. 12 parallel HTTP requests for previously unused NONEXISTENT email
    resetAllRateLimiters();
    const nonexistentResponses = await Promise.all(
      Array.from({ length: 12 }, () =>
        apiFetch('/api/auth/password-reset/request', {
          method: 'POST',
          body: { email: nonexistentEmail },
        })
      )
    );

    const nonEx200 = nonexistentResponses.filter((r) => r.status === 200);
    const nonEx429 = nonexistentResponses.filter((r) => r.status === 429);
    assert.equal(nonEx200.length, 1, 'Exactly 1 parallel HTTP request must return 200 for nonexistent email');
    assert.equal(nonEx429.length, 11, 'Remaining 11 parallel HTTP requests must return 429 for nonexistent email');
    for (const r of nonEx429) {
      assert.ok(r.headers.get('retry-after'), 'Nonexistent email 429 HTTP response must include Retry-After header');
    }

    // Externally observable 200 payload is identical between existing and nonexistent emails
    assert.equal(nonEx200[0].json.message, existing200[0].json.message);
    assert.deepEqual(nonEx200[0].json.data, existing200[0].json.data);
    assert.equal(delivered.length, 1, 'Nonexistent email must not trigger any OTP delivery');

    // 2c. 12 parallel direct service calls for a fresh nonexistent email (bypassing HTTP rate limiter)
    const directNonEx = uniqueEmail('conc_nonexistent_direct');
    const directResults = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        PasswordResetService.requestPasswordResetOtp(directNonEx)
      )
    );
    const directFulfilled = directResults.filter((r) => r.status === 'fulfilled');
    const directRejected = directResults.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(directFulfilled.length, 1);
    assert.equal(directRejected.length, 11);
    for (const rej of directRejected) {
      assert.ok(rej.reason instanceof OtpSecurityError);
      assert.equal(rej.reason.statusCode, 429);
      assert.ok((rej.reason.retryAfterSeconds ?? 0) > 0);
    }

    resetOtpDeliveryProvider();
  });

  it('3. Serializes concurrent normalized email variants with different casing and surrounding whitespace', async () => {
    resetAllRateLimiters();
    const canonicalEmail = uniqueEmail('conc_variants');

    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Variant User', email: canonicalEmail, password: 'StrongPassword123!' },
    });
    assert.equal(reg.status, 201);

    const deliveredOtps: string[] = [];
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp({ otp }) {
        await new Promise((r) => setTimeout(r, 10));
        deliveredOtps.push(otp);
        return { delivered: true, provider: 'mock-variant-provider' };
      },
    });

    const [localPart, domainPart] = canonicalEmail.split('@');
    const variants = [
      canonicalEmail,
      canonicalEmail.toUpperCase(),
      `  ${canonicalEmail}  `,
      ` ${canonicalEmail.toUpperCase()} `,
      `\t${localPart.toUpperCase()}@${domainPart.toLowerCase()}\t`,
      `  ${localPart.toLowerCase()}@${domainPart.toUpperCase()}  `,
      `   ${canonicalEmail}`,
      `${canonicalEmail}   `,
      `${localPart.charAt(0).toUpperCase()}${localPart.slice(1)}@${domainPart.toUpperCase()}`,
      ` ${localPart.toUpperCase()}@${domainPart.toUpperCase()}  `,
      `\n${canonicalEmail}\n`,
      `  ${localPart}@${domainPart} `,
    ];

    // 3a. Direct service concurrency across all 12 casing/whitespace variants
    const results = await Promise.allSettled(
      variants.map((variant) => PasswordResetService.requestPasswordResetOtp(variant))
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    assert.equal(fulfilled.length, 1, 'Exactly one casing/whitespace variant must succeed');
    assert.equal(rejected.length, variants.length - 1);
    for (const rej of rejected) {
      assert.ok(rej.reason instanceof OtpSecurityError);
      assert.equal(rej.reason.statusCode, 429);
    }
    assert.equal(deliveredOtps.length, 1, 'Only one OTP must be delivered across all email variants');

    const client = await getRawPgClient();
    const activeOtps = await client.query(
      `SELECT id FROM password_reset_otps WHERE email = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
      [canonicalEmail]
    );
    assert.equal(activeOtps.rows.length, 1);

    // 3b. Also verify HTTP endpoint handles mixed casing & whitespace variants identically
    const canonicalEmailHttp = uniqueEmail('conc_variants_http');
    await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Variant HTTP User', email: canonicalEmailHttp, password: 'StrongPassword123!' },
    });
    const httpVariants = [
      canonicalEmailHttp,
      canonicalEmailHttp.toUpperCase(),
      `  ${canonicalEmailHttp}  `,
      ` ${canonicalEmailHttp.toUpperCase()} `,
      `  ${canonicalEmailHttp}`,
      `${canonicalEmailHttp}  `,
      canonicalEmailHttp.toUpperCase(),
      `   ${canonicalEmailHttp.toUpperCase()}   `,
      canonicalEmailHttp,
      ` ${canonicalEmailHttp} `,
    ];
    resetAllRateLimiters();
    const httpResponses = await Promise.all(
      httpVariants.map((variant) =>
        apiFetch('/api/auth/password-reset/request', {
          method: 'POST',
          body: { email: variant },
        })
      )
    );
    assert.equal(httpResponses.filter((r) => r.status === 200).length, 1);
    assert.equal(httpResponses.filter((r) => r.status === 429).length, httpVariants.length - 1);

    resetOtpDeliveryProvider();
  });

  it('4. Ensures delivery provider failures still enforce cooldown and do not permit unrestricted OTP generation', async () => {
    resetAllRateLimiters();
    const email = uniqueEmail('conc_delivery_fail');
    const reg = await apiFetch('/api/auth/register', {
      method: 'POST',
      body: { name: 'Delivery Fail User', email, password: 'StrongPassword123!' },
    });
    assert.equal(reg.status, 201);

    let deliveryAttempts = 0;
    setOtpDeliveryProvider({
      isConfigured: () => true,
      async sendPasswordResetOtp() {
        deliveryAttempts += 1;
        throw new Error('Simulated downstream SMTP outage');
      },
    });

    const parallelResults = await Promise.allSettled(
      Array.from({ length: 10 }, () => PasswordResetService.requestPasswordResetOtp(email))
    );
    const fulfilled = parallelResults.filter((r) => r.status === 'fulfilled') as PromiseFulfilledResult<any>[];
    const rejected = parallelResults.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0].value.deliverySucceeded, false);
    assert.equal(rejected.length, 9);
    assert.equal(deliveryAttempts, 1, 'Delivery must be attempted only once during cooldown window');

    // Follow-up request immediately after failed delivery MUST still be blocked with 429
    await assert.rejects(
      () => PasswordResetService.requestPasswordResetOtp(email),
      (err: any) => err instanceof OtpSecurityError && err.statusCode === 429 && (err.retryAfterSeconds ?? 0) > 0
    );
    assert.equal(deliveryAttempts, 1, 'Failed delivery must not permit immediate re-generation');

    const client = await getRawPgClient();
    const otpCount = await client.query(`SELECT id FROM password_reset_otps WHERE email = $1`, [email]);
    assert.equal(otpCount.rows.length, 1);

    resetOtpDeliveryProvider();
  });

  it('5. Protects active target account buckets from high-cardinality eviction while preserving strictly bounded memory', async () => {
    resetAllRateLimiters();

    // 5a. High-cardinality flood (10x maxEntries) cannot evict a rate-limited target account bucket
    const prefixA = `test-evict-a-${Date.now()}`;
    const loginLimiterA = createLoginRateLimiter({
      prefix: prefixA,
      windowMs: 15 * 60 * 1000,
      ipMaxRequests: 10_000,
      ipMaxEntries: 10_000,
      emailMaxRequests: 5,
      emailMaxEntries: 20,
      ipEmailMaxRequests: 10_000,
      ipEmailMaxEntries: 10_000,
    });

    const victimEmail = 'victim.target@example.com';

    // Exhaust victim's account-level quota across 5 different IPs
    for (let i = 1; i <= 5; i++) {
      const res = invokeMiddleware(loginLimiterA, {
        ip: `10.10.0.${i}`,
        body: { email: victimEmail },
      });
      assert.equal(res.passed, true, `Attempt ${i} should be allowed before limit is exceeded`);
    }

    // Confirm victim is now blocked on 6th attempt from a fresh IP
    const blockedBeforeFlood = invokeMiddleware(loginLimiterA, {
      ip: '10.10.0.99',
      body: { email: victimEmail },
    });
    assert.equal(blockedBeforeFlood.passed, false);
    assert.equal(blockedBeforeFlood.status, 429);
    assert.ok(blockedBeforeFlood.headers['retry-after']);

    // Flood 200 distinct random emails (10x emailMaxEntries) from distinct IPs trying to evict victim
    let saturationBlocks = 0;
    for (let i = 0; i < 200; i++) {
      const floodRes = invokeMiddleware(loginLimiterA, {
        ip: `10.20.${Math.floor(i / 250)}.${(i % 250) + 1}`,
        body: { email: `flood_user_${i}@attacker.local` },
      });
      if (!floodRes.passed && floodRes.status === 429) {
        saturationBlocks += 1;
        assert.ok(floodRes.headers['retry-after'], 'Saturation 429 must preserve Retry-After header');
        assert.equal(floodRes.headers['x-ratelimit-remaining'], '0');
      }
    }

    // Store size must remain strictly bounded at <= 20 and overflow keys must fail closed
    assert.ok(
      getRateLimiterStoreSize(`${prefixA}-email`) <= 20,
      `Expected email store size <= 20, got ${getRateLimiterStoreSize(`${prefixA}-email`)}`
    );
    assert.ok(saturationBlocks > 150, 'Overflow flood keys beyond capacity must fail closed with 429');

    // Victim MUST STILL BE BLOCKED after the 200-key flood (not evicted!)
    const blockedAfterFlood = invokeMiddleware(loginLimiterA, {
      ip: '10.30.0.1',
      body: { email: victimEmail },
    });
    assert.equal(blockedAfterFlood.passed, false, 'Victim account bucket must NOT be evicted by flood');
    assert.equal(blockedAfterFlood.status, 429);
    assert.ok(blockedAfterFlood.headers['retry-after']);
    assert.equal(blockedAfterFlood.headers['x-ratelimit-remaining'], '0');

    // 5b. Interleaved 1-attempt-then-flood attack cannot reset victim from count=1 back to 0
    const prefixB = `test-evict-b-${Date.now()}`;
    const loginLimiterB = createLoginRateLimiter({
      prefix: prefixB,
      windowMs: 15 * 60 * 1000,
      ipMaxRequests: 10_000,
      ipMaxEntries: 10_000,
      emailMaxRequests: 5,
      emailMaxEntries: 15,
      ipEmailMaxRequests: 10_000,
      ipEmailMaxEntries: 10_000,
    });

    for (let round = 1; round <= 6; round++) {
      const targetRes = invokeMiddleware(loginLimiterB, {
        ip: `10.40.${round}.1`,
        body: { email: 'interleaved.victim@example.com' },
      });

      if (round <= 5) {
        assert.equal(targetRes.passed, true, `Interleaved round ${round} should pass`);
      } else {
        assert.equal(
          targetRes.passed,
          false,
          'Round 6 must hit 429 even when 40 junk emails are flooded between every single attempt'
        );
        assert.equal(targetRes.status, 429);
        assert.ok(targetRes.headers['retry-after']);
      }

      // Flood 40 random emails after every single attempt on the victim
      for (let j = 0; j < 40; j++) {
        invokeMiddleware(loginLimiterB, {
          ip: `10.50.${round}.${j + 1}`,
          body: { email: `noise_r${round}_${j}@attacker.local` },
        });
      }
      assert.ok(getRateLimiterStoreSize(`${prefixB}-email`) <= 15);
    }

    // 5c. protect-elevated policy recycles single-hit noise keys while protecting elevated/limited targets
    const elevatedName = `test-elevated-${Date.now()}`;
    const elevatedLimiter = createRateLimiter({
      name: elevatedName,
      windowMs: 60_000,
      maxRequests: 4,
      maxEntries: 10,
      evictionPolicy: 'protect-elevated',
      keyGenerator: (req) => String(req.body?.key || 'k'),
    });

    // Elevate target to count=4
    for (let i = 0; i < 4; i++) {
      assert.equal(invokeMiddleware(elevatedLimiter, { ip: '127.0.0.1', body: { key: 'hot-target' } }).passed, true);
    }
    // Flood 80 single-hit noise keys -> store remains <= 10 and hot-target is preserved
    for (let i = 0; i < 80; i++) {
      const r = invokeMiddleware(elevatedLimiter, { ip: '127.0.0.1', body: { key: `single-hit-${i}` } });
      assert.equal(r.passed, true, 'Single-hit noise keys should recycle under protect-elevated');
    }
    assert.ok(getRateLimiterStoreSize(elevatedName) <= 10);
    const hotTargetNext = invokeMiddleware(elevatedLimiter, {
      ip: '127.0.0.1',
      body: { key: 'hot-target' },
    });
    assert.equal(hotTargetNext.passed, false, 'Elevated target bucket must survive single-hit noise floods');
    assert.equal(hotTargetNext.status, 429);

    // 5d. Saturated store recovers automatically once window expires
    const expiryName = `test-expiry-recovery-${Date.now()}`;
    const shortWindowLimiter = createRateLimiter({
      name: expiryName,
      windowMs: 60,
      maxRequests: 3,
      maxEntries: 5,
      evictionPolicy: 'protect-active',
      keyGenerator: (req) => String(req.body?.key || 'k'),
    });

    for (let i = 0; i < 5; i++) {
      assert.equal(
        invokeMiddleware(shortWindowLimiter, { ip: '127.0.0.1', body: { key: `slot-${i}` } }).passed,
        true
      );
    }
    const overflowBeforeExpiry = invokeMiddleware(shortWindowLimiter, {
      ip: '127.0.0.1',
      body: { key: 'new-key-during-saturation' },
    });
    assert.equal(overflowBeforeExpiry.passed, false);
    assert.equal(overflowBeforeExpiry.status, 429);

    await new Promise((r) => setTimeout(r, 85));
    const recoveredAfterExpiry = invokeMiddleware(shortWindowLimiter, {
      ip: '127.0.0.1',
      body: { key: 'new-key-after-expiry' },
    });
    assert.equal(recoveredAfterExpiry.passed, true, 'Store must purge expired windows and admit new keys cleanly');

    resetAllRateLimiters();
  });
});

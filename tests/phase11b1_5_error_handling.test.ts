import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { z } from 'zod';

import {
  ApiError,
  asyncHandler,
  forwardRouteError,
  apiNotFoundHandler,
  centralizedErrorHandler,
  sanitizeSensitiveText,
  formatSafeServerLog,
} from '../backend/src/middleware/error.middleware.ts';
import { OtpSecurityError, PasswordResetService } from '../backend/src/services/password-reset.service.ts';
import { ImportExportService } from '../backend/src/services/import-export.service.ts';
import { createApp } from '../backend/src/app.ts';
import { generateToken, verifyToken } from '../backend/src/utils/auth.ts';
import { generateAuthenticatedCsrfToken } from '../backend/src/utils/csrf.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';

interface HttpResult {
  status: number;
  headers: http.IncomingHttpHeaders;
  rawBody: string;
  json: any;
}

async function withServer<T>(
  app: express.Express,
  fn: (baseUrl: string) => Promise<T>
): Promise<T> {
  const server = await new Promise<http.Server>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function rawRequest(
  baseUrl: string,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
): Promise<HttpResult> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers: options.headers,
    body: options.body,
  });
  const rawBody = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(rawBody);
  } catch {
    json = null;
  }
  const headers: http.IncomingHttpHeaders = {};
  res.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  return { status: res.status, headers, rawBody, json };
}

function buildTestErrorApp() {
  const app = express();
  app.use(express.json({ limit: '16kb' }));

  const api = express.Router();

  // 1. Unexpected runtime error via asyncHandler (no manual try/catch)
  api.get(
    '/boom-async',
    asyncHandler(async () => {
      throw new TypeError(
        'Cannot read properties of undefined at /app/applet/backend/src/services/internal.ts:42:9'
      );
    })
  );

  // 2. PostgreSQL driver error caught inside a route with defaultStatus: 400
  api.post('/db-leak-in-400', async (_req, _res, next) => {
    try {
      const pgErr: any = new Error(
        'relation "users_secrets" does not exist; query: SELECT password_hash FROM users WHERE id = $1 using postgresql://pgadmin:SuperSecretDbPass99@db.internal:5432/finance'
      );
      pgErr.code = '42P01';
      pgErr.severity = 'ERROR';
      pgErr.table = 'users_secrets';
      pgErr.routine = 'parserOpenTable';
      throw pgErr;
    } catch (err) {
      return forwardRouteError(err, next, {
        defaultStatus: 400,
        fallbackMessage: 'Failed to process request.',
      });
    }
  });

  // 3. PostgreSQL invalid UUID input (22P02)
  api.get('/invalid-uuid/:id', async (_req, _res, next) => {
    try {
      const pgErr: any = new Error('invalid input syntax for type uuid: "not-a-uuid"');
      pgErr.code = '22P02';
      throw pgErr;
    } catch (err) {
      return forwardRouteError(err, next, {
        defaultStatus: 500,
        fallbackMessage: 'Failed to fetch record.',
      });
    }
  });

  // 4. Zod validation error
  const schema = z.object({
    amount: z.number().positive('Amount must be greater than zero.'),
  });
  api.post('/zod-check', async (req, res, next) => {
    try {
      const parsed = schema.parse(req.body);
      return res.json({ success: true, data: parsed });
    } catch (err) {
      return forwardRouteError(err, next, { defaultStatus: 400 });
    }
  });

  // 5. Clean domain business validation error (400)
  api.post('/domain-validation', async (_req, _res, next) => {
    try {
      throw new Error('Insufficient balance in source account.');
    } catch (err) {
      return forwardRouteError(err, next, { defaultStatus: 400 });
    }
  });

  // 6. Auth (401) and Authorization (403)
  api.get('/needs-auth', (_req, _res, next) => {
    return next(new ApiError(401, 'Authentication required.'));
  });
  api.get('/forbidden', (_req, _res, next) => {
    return next(new ApiError(403, 'You do not have permission to perform this action.'));
  });

  // 7. Rate limit (429) via OtpSecurityError
  api.post('/rate-limited', (_req, _res, next) => {
    return forwardRouteError(
      new OtpSecurityError('Please wait before requesting another code.', 429, 45),
      next
    );
  });

  // 8. Domain not-found (404)
  api.get('/missing-item', (_req, _res, next) => {
    try {
      throw new Error('Investment account not found or access denied');
    } catch (err) {
      return forwardRouteError(err, next, { defaultStatus: 500, detectNotFound: true });
    }
  });

  // 9. Error containing secrets (password, JWT, OTP, bcrypt hash, DB URL, reset token)
  api.post('/secret-leak-err', (_req, _res, next) => {
    const fakeJwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiIxMjM0NTY3OCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const fakeHash = '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
    const err = new Error(
      `Upstream failure for postgresql://finuser:DbPass123!@pg.local:5432/pft ` +
        `Bearer ${fakeJwt} hash=${fakeHash} password=MyPlainPassword99! otp=482910 resetToken=rst_secret_token_xyz`
    );
    return forwardRouteError(err, next, { defaultStatus: 500 });
  });

  // 10. Unknown/arbitrary internal errors passed with defaultStatus 400 and 404
  api.post('/unknown-internal-400', (_req, _res, next) => {
    const err = new Error('Worker pool shard-07 panicked while acquiring mutex lock');
    return forwardRouteError(err, next, { defaultStatus: 400 });
  });

  api.get('/unknown-internal-404', (_req, _res, next) => {
    const err = new Error('Cache cluster node-12 closed transport stream unexpectedly');
    return forwardRouteError(err, next, { defaultStatus: 404 });
  });

  // 11. Safe resource not-found passed with defaultStatus 404
  api.get('/known-not-found-404', (_req, _res, next) => {
    const err = new Error('User not found.');
    return forwardRouteError(err, next, { defaultStatus: 404 });
  });

  api.get('/known-investment-account-not-found-404', (_req, _res, next) => {
    const err = new Error('Investment account not found.');
    return forwardRouteError(err, next, { defaultStatus: 404 });
  });

  // 11b. Infrastructure errors containing "not found" passed with defaultStatus 404 / detectNotFound
  api.get('/infra-not-found', (req, _res, next) => {
    const kind = String(req.query.kind || 'redis');
    const messages: Record<string, string> = {
      redis: 'Redis cache cluster node not found',
      dbpool: 'Database connection pool resource not found',
      storage: 'Internal storage service not found',
    };
    const err = new Error(messages[kind] || messages.redis);
    return forwardRouteError(err, next, { defaultStatus: 404, detectNotFound: true });
  });

  // 12. OtpSecurityError carrying an unsafe unexpected internal message
  api.post('/otp-unsafe-message', (_req, _res, next) => {
    const err = new OtpSecurityError('SMTP gateway internal relay host 10.0.1.9 rejected auth', 400);
    return forwardRouteError(err, next, { defaultStatus: 500 });
  });

  app.use('/api', api);
  app.use('/api', apiNotFoundHandler);
  app.use('/api', centralizedErrorHandler);

  return app;
}

describe('Phase 11B.1.5 — API Error Handling & Information Leakage Hardening', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAuthSecret = process.env.AUTH_SECRET;
  const originalConsoleError = console.error;

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    if (originalAuthSecret === undefined) {
      delete process.env.AUTH_SECRET;
    } else {
      process.env.AUTH_SECRET = originalAuthSecret;
    }
    console.error = originalConsoleError;
  });

  it('1 & 2. returns generic 500 without stack traces or filesystem paths in production', async () => {
    process.env.NODE_ENV = 'production';
    const logged: string[] = [];
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const res = await rawRequest(baseUrl, '/api/boom-async');
      assert.equal(res.status, 500);
      assert.deepEqual(res.json, {
        success: false,
        error: 'Internal server error.',
      });
      assert.equal('stack' in res.json, false);
      assert.doesNotMatch(res.rawBody, /\/app\/|internal\.ts|TypeError|at\s+\w+/i);
      assert.ok(logged.length >= 1, 'Expected server error to be logged');
    });
  });

  it('3. never exposes SQL, PostgreSQL metadata, or connection strings in production even from 400 catch blocks', async () => {
    process.env.NODE_ENV = 'production';
    const logged: string[] = [];
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const res = await rawRequest(baseUrl, '/api/db-leak-in-400', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });

      assert.equal(res.status, 500);
      assert.equal(res.json.success, false);
      assert.equal(res.json.error, 'Internal server error.');
      assert.doesNotMatch(
        res.rawBody,
        /SELECT|users_secrets|42P01|password_hash|postgresql:\/\/|SuperSecretDbPass99|parserOpenTable/i
      );
      // Verify server log also redacted the DB password
      const combinedLog = logged.join('\n');
      assert.doesNotMatch(combinedLog, /SuperSecretDbPass99/);
      assert.match(combinedLog, /postgresql:\/\/\*\*\*:\*\*\*@/);
    });
  });

  it('4. preserves HTTP 400 for Zod validation, malformed JSON, PostgreSQL 22P02, and clean domain validation errors', async () => {
    process.env.NODE_ENV = 'production';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      // ZodError -> 400 with friendly schema message
      const zodRes = await rawRequest(baseUrl, '/api/zod-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: -10 }),
      });
      assert.equal(zodRes.status, 400);
      assert.equal(zodRes.json.success, false);
      assert.equal(zodRes.json.error, 'Amount must be greater than zero.');

      // Malformed JSON -> 400
      const badJsonRes = await rawRequest(baseUrl, '/api/zod-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"amount": ',
      });
      assert.equal(badJsonRes.status, 400);
      assert.equal(badJsonRes.json.success, false);
      assert.equal(badJsonRes.json.error, 'Malformed JSON request body.');

      // PostgreSQL 22P02 invalid UUID -> safe 400 without PG error text
      const uuidRes = await rawRequest(baseUrl, '/api/invalid-uuid/not-a-uuid');
      assert.equal(uuidRes.status, 400);
      assert.equal(uuidRes.json.success, false);
      assert.equal(uuidRes.json.error, 'Invalid identifier or input format.');
      assert.doesNotMatch(uuidRes.rawBody, /invalid input syntax|22P02/i);

      // Clean domain validation error -> 400
      const domainRes = await rawRequest(baseUrl, '/api/domain-validation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(domainRes.status, 400);
      assert.equal(domainRes.json.success, false);
      assert.equal(domainRes.json.error, 'Insufficient balance in source account.');
    });
  });

  it('5. preserves HTTP 401 authentication and HTTP 403 authorization status codes', async () => {
    process.env.NODE_ENV = 'production';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const unauth = await rawRequest(baseUrl, '/api/needs-auth');
      assert.equal(unauth.status, 401);
      assert.deepEqual(unauth.json, {
        success: false,
        error: 'Authentication required.',
      });

      const forbidden = await rawRequest(baseUrl, '/api/forbidden');
      assert.equal(forbidden.status, 403);
      assert.deepEqual(forbidden.json, {
        success: false,
        error: 'You do not have permission to perform this action.',
      });
    });
  });

  it('6. preserves HTTP 429 rate-limit responses with Retry-After header', async () => {
    process.env.NODE_ENV = 'production';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const res = await rawRequest(baseUrl, '/api/rate-limited', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(res.status, 429);
      assert.equal(res.headers['retry-after'], '45');
      assert.equal(res.json.success, false);
      assert.equal(res.json.retryAfterSeconds, 45);
      assert.match(res.json.error, /Please wait/i);
    });
  });

  it('7. preserves HTTP 404 for both unmatched /api/* routes and domain not-found errors', async () => {
    process.env.NODE_ENV = 'production';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const unmatched = await rawRequest(baseUrl, '/api/non-existent-route-11b15');
      assert.equal(unmatched.status, 404);
      assert.deepEqual(unmatched.json, {
        success: false,
        error: 'API endpoint not found.',
      });

      const domainNotFound = await rawRequest(baseUrl, '/api/missing-item');
      assert.equal(domainNotFound.status, 404);
      assert.equal(domainNotFound.json.success, false);
      assert.match(domainNotFound.json.error, /not found/i);
    });
  });

  it('8. provides actionable diagnostic messages in development while still redacting secrets', async () => {
    process.env.NODE_ENV = 'development';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const res = await rawRequest(baseUrl, '/api/secret-leak-err', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });

      assert.equal(res.status, 500);
      assert.equal(res.json.success, false);
      // Still useful in development (contains context)
      assert.match(res.json.error, /Upstream failure/i);
      // But secrets are STILL redacted even in development!
      assert.doesNotMatch(res.rawBody, /DbPass123!/);
      assert.doesNotMatch(res.rawBody, /SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c/);
      assert.doesNotMatch(res.rawBody, /N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy/);
      assert.doesNotMatch(res.rawBody, /MyPlainPassword99!/);
      assert.doesNotMatch(res.rawBody, /482910/);
      assert.doesNotMatch(res.rawBody, /rst_secret_token_xyz/);
    });
  });

  it('9. redacts sensitive values (passwords, OTPs, JWTs, reset tokens, bcrypt hashes, query strings, Authorization headers) from server logs', async () => {
    process.env.NODE_ENV = 'production';
    const logged: string[] = [];
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const res = await rawRequest(baseUrl, '/api/secret-leak-err?token=query_secret_999&otp=777888', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer header_secret_jwt_token_value',
        },
        body: JSON.stringify({
          password: 'BodyPasswordSuperSecret1!',
          otp: '991122',
          resetToken: 'body_reset_token_secret',
        }),
      });

      assert.equal(res.status, 500);
      assert.equal(res.json.error, 'Internal server error.');

      const combinedLog = logged.join('\n');
      assert.ok(combinedLog.length > 0, 'Expected sanitized diagnostic log entry');
      // Must NOT contain any secret from error message, headers, query params, or body
      for (const secret of [
        'DbPass123!',
        'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
        'N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy',
        'MyPlainPassword99!',
        '482910',
        'rst_secret_token_xyz',
        'header_secret_jwt_token_value',
        'BodyPasswordSuperSecret1!',
        '991122',
        'body_reset_token_secret',
        'query_secret_999',
        '777888',
      ]) {
        assert.equal(
          combinedLog.includes(secret),
          false,
          `Server log leaked sensitive value: ${secret}`
        );
      }

      // Direct utility redaction check for JSON-serialized sensitive properties
      const sanitizedJson = sanitizeSensitiveText(
        JSON.stringify({
          password: 'TopSecretPassword123!',
          otp: '654321',
          resetToken: 'rt_99999',
          jwtSecret: 'jwt_signing_secret_abc',
        })
      );
      assert.doesNotMatch(sanitizedJson, /TopSecretPassword123!|654321|rt_99999|jwt_signing_secret_abc/);
      assert.match(
        formatSafeServerLog('TestCtx', new Error('failed'), {
          method: 'POST',
          path: '/api/auth/reset?resetToken=secret123',
          statusCode: 500,
        }),
        /POST \/api\/auth\/reset status=500/
      );
    });
  });

  it('10. prevents duplicate responses when res.headersSent is already true', () => {
    let statusCalled = false;
    let jsonCalled = false;
    let delegatedError: unknown = null;

    const fakeReq: any = { method: 'GET', path: '/api/stream', originalUrl: '/api/stream' };
    const fakeRes: any = {
      headersSent: true,
      status() {
        statusCalled = true;
        return fakeRes;
      },
      json() {
        jsonCalled = true;
        return fakeRes;
      },
    };
    const testErr = new Error('late stream failure');

    centralizedErrorHandler(testErr, fakeReq, fakeRes, (err?: unknown) => {
      delegatedError = err;
    });

    assert.equal(statusCalled, false, 'Must not call res.status() when headersSent is true');
    assert.equal(jsonCalled, false, 'Must not call res.json() when headersSent is true');
    assert.equal(delegatedError, testErr, 'Must delegate error to Express default handler via next(err)');
  });

  it('11. real createApp() serves consistent JSON errors for 404, 400 malformed JSON, 413 payload limit, and 401 unauthorized in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = 'phase11b15_test_production_auth_secret_minimum_48_chars_ok';
    console.error = () => {};

    const app = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
      }),
      defaultBodyLimit: '1kb',
    });
    await withServer(app, async (baseUrl) => {
      // Unmatched API endpoint -> JSON 404
      const notFound = await rawRequest(baseUrl, '/api/this-endpoint-does-not-exist-11b15');
      assert.equal(notFound.status, 404);
      assert.deepEqual(notFound.json, {
        success: false,
        error: 'API endpoint not found.',
      });

      // Protected route without auth -> JSON 401
      const unauth = await rawRequest(baseUrl, '/api/accounts');
      assert.equal(unauth.status, 401);
      assert.equal(unauth.json.success, false);
      assert.equal(typeof unauth.json.error, 'string');

      // Malformed JSON to auth route -> JSON 400 (no Express SyntaxError stack trace HTML!)
      const badJson = await rawRequest(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      });
      assert.equal(badJson.status, 400);
      assert.deepEqual(badJson.json, {
        success: false,
        error: 'Malformed JSON request body.',
      });
      assert.doesNotMatch(badJson.rawBody, /SyntaxError|body-parser|<html|at\s+/i);

      // Oversized payload -> JSON 413 (no Express PayloadTooLargeError stack trace HTML!)
      const oversized = await rawRequest(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.com', padding: 'x'.repeat(2048) }),
      });
      assert.equal(oversized.status, 413);
      assert.deepEqual(oversized.json, {
        success: false,
        error: 'Request payload exceeds the allowed size limit.',
      });
      assert.doesNotMatch(oversized.rawBody, /PayloadTooLargeError|raw-body|<html|at\s+/i);
    });
  });

  it('12. unknown internal errors passed with defaultStatus 400 or 404 become safe HTTP 500 in production', async () => {
    process.env.NODE_ENV = 'production';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const res400 = await rawRequest(baseUrl, '/api/unknown-internal-400', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(res400.status, 500);
      assert.deepEqual(res400.json, {
        success: false,
        error: 'Internal server error.',
      });
      assert.doesNotMatch(res400.rawBody, /Worker pool|shard-07|mutex/i);

      const res404 = await rawRequest(baseUrl, '/api/unknown-internal-404');
      assert.equal(res404.status, 500);
      assert.deepEqual(res404.json, {
        success: false,
        error: 'Internal server error.',
      });
      assert.doesNotMatch(res404.rawBody, /Cache cluster|node-12|transport stream/i);

      // Contrast: explicitly recognized resource-not-found error still returns 404
      const knownNotFound = await rawRequest(baseUrl, '/api/known-not-found-404');
      assert.equal(knownNotFound.status, 404);
      assert.deepEqual(knownNotFound.json, {
        success: false,
        error: 'User not found.',
      });
    });
  });

  it('13. OtpSecurityError only exposes safe curated messages and preserves 429 Retry-After on password-reset routes', async () => {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = 'phase11b15_test_production_auth_secret_minimum_48_chars_ok';
    console.error = () => {};

    // First verify unsafe OtpSecurityError message is replaced with generic safe OTP error
    await withServer(buildTestErrorApp(), async (baseUrl) => {
      const unsafeOtp = await rawRequest(baseUrl, '/api/otp-unsafe-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(unsafeOtp.status, 400);
      assert.deepEqual(unsafeOtp.json, {
        success: false,
        error: 'Verification failed.',
      });
      assert.doesNotMatch(unsafeOtp.rawBody, /SMTP|10\.0\.1\.9|relay/i);
    });

    // Now test real /api/auth/password-reset/* routes forwarding through centralized error handler
    const origRequest = PasswordResetService.requestPasswordResetOtp;
    const origVerify = PasswordResetService.verifyPasswordResetOtp;
    const origConfirm = PasswordResetService.confirmPasswordReset;

    try {
      const app = createApp({
        getReadinessState: () => ({
          databaseConnected: true,
          migrationsCompleted: true,
          applicationReady: true,
        }),
      });

      await withServer(app, async (baseUrl) => {
        const csrfBootstrap = await rawRequest(baseUrl, '/api/auth/csrf');
        assert.equal(csrfBootstrap.status, 200);
        const anonCsrfToken = csrfBootstrap.json.csrfToken as string;
        const preAuthHeaders = {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: `__Host-pft_csrf=${anonCsrfToken}`,
          'X-CSRF-Token': anonCsrfToken,
        };

        // 13a. /password-reset/request -> OtpSecurityError 429 preserves Retry-After + retryAfterSeconds
        PasswordResetService.requestPasswordResetOtp = async () => {
          throw new OtpSecurityError(
            'Please wait 52 seconds before requesting another verification code.',
            429,
            52
          );
        };
        const req429 = await rawRequest(baseUrl, '/api/auth/password-reset/request', {
          method: 'POST',
          headers: preAuthHeaders,
          body: JSON.stringify({ email: 'remediation11b15@example.com' }),
        });
        assert.equal(req429.status, 429);
        assert.equal(req429.headers['retry-after'], '52');
        assert.deepEqual(req429.json, {
          success: false,
          error: 'Please wait 52 seconds before requesting another verification code.',
          retryAfterSeconds: 52,
        });

        // 13b. /password-reset/request -> unexpected internal error becomes safe 500
        PasswordResetService.requestPasswordResetOtp = async () => {
          throw new Error('Internal mail queue broker unreachable at 10.2.0.55');
        };
        const req500 = await rawRequest(baseUrl, '/api/auth/password-reset/request', {
          method: 'POST',
          headers: preAuthHeaders,
          body: JSON.stringify({ email: 'remediation11b15b@example.com' }),
        });
        assert.equal(req500.status, 500);
        assert.deepEqual(req500.json, {
          success: false,
          error: 'Internal server error.',
        });
        assert.doesNotMatch(req500.rawBody, /mail queue|10\.2\.0\.55/i);

        // 13c. /password-reset/verify-otp -> OtpSecurityError 400 safe curated message
        PasswordResetService.verifyPasswordResetOtp = async () => {
          throw new OtpSecurityError('Invalid or expired verification code.', 400);
        };
        const ver400 = await rawRequest(baseUrl, '/api/auth/password-reset/verify-otp', {
          method: 'POST',
          headers: preAuthHeaders,
          body: JSON.stringify({ email: 'remediation11b15@example.com', otp: '123456' }),
        });
        assert.equal(ver400.status, 400);
        assert.deepEqual(ver400.json, {
          success: false,
          error: 'Invalid or expired verification code.',
        });

        // 13d. /password-reset/verify-otp -> unexpected error becomes safe 500 (never leaks raw message)
        PasswordResetService.verifyPasswordResetOtp = async () => {
          throw new Error('Unexpected crypto key derivation panic in worker 2');
        };
        const ver500 = await rawRequest(baseUrl, '/api/auth/password-reset/verify-otp', {
          method: 'POST',
          headers: preAuthHeaders,
          body: JSON.stringify({ email: 'remediation11b15@example.com', otp: '123456' }),
        });
        assert.equal(ver500.status, 500);
        assert.deepEqual(ver500.json, {
          success: false,
          error: 'Internal server error.',
        });
        assert.doesNotMatch(ver500.rawBody, /crypto key derivation|worker 2/i);

        // 13e. /password-reset/confirm -> OtpSecurityError 400 safe message + unexpected -> safe 500
        PasswordResetService.confirmPasswordReset = async () => {
          throw new OtpSecurityError('Password reset session has expired. Please start over.', 400);
        };
        const conf400 = await rawRequest(baseUrl, '/api/auth/password-reset/confirm', {
          method: 'POST',
          headers: preAuthHeaders,
          body: JSON.stringify({
            email: 'remediation11b15@example.com',
            resetToken: 'valid_format_reset_token_1234567890',
            newPassword: 'NewStrongPassword123!',
          }),
        });
        assert.equal(conf400.status, 400);
        assert.deepEqual(conf400.json, {
          success: false,
          error: 'Password reset session has expired. Please start over.',
        });

        PasswordResetService.confirmPasswordReset = async () => {
          throw new Error('Unexpected transaction coordinator deadlock on shard-2');
        };
        const conf500 = await rawRequest(baseUrl, '/api/auth/password-reset/confirm', {
          method: 'POST',
          headers: preAuthHeaders,
          body: JSON.stringify({
            email: 'remediation11b15@example.com',
            resetToken: 'valid_format_reset_token_1234567890',
            newPassword: 'NewStrongPassword123!',
          }),
        });
        assert.equal(conf500.status, 500);
        assert.deepEqual(conf500.json, {
          success: false,
          error: 'Internal server error.',
        });
        assert.doesNotMatch(conf500.rawBody, /transaction coordinator|shard-2/i);
      });
    } finally {
      PasswordResetService.requestPasswordResetOtp = origRequest;
      PasswordResetService.verifyPasswordResetOtp = origVerify;
      PasswordResetService.confirmPasswordReset = origConfirm;
    }
  });

  it('14. POST /api/import/commit strictly classifies known 400 validation, known 403 authorization, and safe 500 internal errors', async () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_SECRET = 'phase11b15_test_production_auth_secret_minimum_48_chars_ok';
    console.error = () => {};

    await runMigrations();
    const client = await getRawPgClient();
    const userId = crypto.randomUUID();
    const email = `import-err-11b15-${Date.now()}@example.com`;
    await client.query(
      `INSERT INTO users (id, name, email, password_hash, token_version)
       VALUES ($1, $2, $3, $4, 1)`,
      [userId, 'Import Test User', email, '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy']
    );

    // Switch to production mode for the actual API request verification
    process.env.NODE_ENV = 'production';
    const token = generateToken({ userId, email, tokenVersion: 1 });
    const origCommit = ImportExportService.commitImport;

    try {
      const app = createApp({
        getReadinessState: () => ({
          databaseConnected: true,
          migrationsCompleted: true,
          applicationReady: true,
        }),
      });

      await withServer(app, async (baseUrl) => {
        const verified = verifyToken(token);
        assert.ok(verified?.jti);
        const sessCsrf = generateAuthenticatedCsrfToken(verified.jti);
        const headers = {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: `__Host-pft_session=${token}; __Host-pft_csrf=${sessCsrf}`,
          'X-CSRF-Token': sessCsrf,
        };

        // 14a. Known validation error -> 400
        ImportExportService.commitImport = async () => {
          throw new Error('This preview has already been committed.');
        };
        const valRes = await rawRequest(baseUrl, '/api/import/commit', {
          method: 'POST',
          headers,
          body: JSON.stringify({ previewId: 'preview-1' }),
        });
        assert.equal(valRes.status, 400);
        assert.deepEqual(valRes.json, {
          success: false,
          error: 'This preview has already been committed.',
        });

        // 14b. Known authorization error -> 403
        ImportExportService.commitImport = async () => {
          throw new Error('Unauthorized import session: preview belongs to a different user.');
        };
        const authzRes = await rawRequest(baseUrl, '/api/import/commit', {
          method: 'POST',
          headers,
          body: JSON.stringify({ previewId: 'preview-2' }),
        });
        assert.equal(authzRes.status, 403);
        assert.deepEqual(authzRes.json, {
          success: false,
          error: 'Unauthorized import session: preview belongs to a different user.',
        });

        // 14c. Unknown internal/DB/filesystem error (even containing words like "expired" or "Unauthorized") -> safe 500
        ImportExportService.commitImport = async () => {
          throw new Error('Storage engine write failed: Unauthorized volume handle expired at /var/lib/pg/data');
        };
        const intRes = await rawRequest(baseUrl, '/api/import/commit', {
          method: 'POST',
          headers,
          body: JSON.stringify({ previewId: 'preview-3' }),
        });
        assert.equal(intRes.status, 500);
        assert.deepEqual(intRes.json, {
          success: false,
          error: 'Internal server error.',
        });
        assert.doesNotMatch(intRes.rawBody, /Storage engine|volume handle|\/var\/lib/i);
      });
    } finally {
      ImportExportService.commitImport = origCommit;
      await client.query(`DELETE FROM users WHERE id = $1`, [userId]);
    }
  });

  it('15. strict not-found allowlist preserves domain 404s and maps infrastructure not-found errors to safe HTTP 500', async () => {
    process.env.NODE_ENV = 'production';
    console.error = () => {};

    await withServer(buildTestErrorApp(), async (baseUrl) => {
      // Domain resources -> 404
      const userNotFound = await rawRequest(baseUrl, '/api/known-not-found-404');
      assert.equal(userNotFound.status, 404);
      assert.deepEqual(userNotFound.json, {
        success: false,
        error: 'User not found.',
      });

      const invAccountNotFound = await rawRequest(
        baseUrl,
        '/api/known-investment-account-not-found-404'
      );
      assert.equal(invAccountNotFound.status, 404);
      assert.deepEqual(invAccountNotFound.json, {
        success: false,
        error: 'Investment account not found.',
      });

      // Infrastructure / cache / DB pool / internal service "not found" -> safe 500
      for (const kind of ['redis', 'dbpool', 'storage']) {
        const infraRes = await rawRequest(baseUrl, `/api/infra-not-found?kind=${kind}`);
        assert.equal(
          infraRes.status,
          500,
          `Expected infrastructure not-found (${kind}) to fail closed with HTTP 500`
        );
        assert.deepEqual(infraRes.json, {
          success: false,
          error: 'Internal server error.',
        });
        assert.doesNotMatch(
          infraRes.rawBody,
          /Redis|cache cluster|Database connection pool|Internal storage service/i
        );
      }
    });
  });
});

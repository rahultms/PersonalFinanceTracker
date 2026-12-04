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
import { OtpSecurityError } from '../backend/src/services/password-reset.service.ts';
import { createApp } from '../backend/src/app.ts';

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
});

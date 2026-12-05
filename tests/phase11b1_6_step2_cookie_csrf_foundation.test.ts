import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import {
  parseCookieSecurityConfig,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import {
  DEV_AUTH_COOKIE_NAME,
  DEV_CSRF_COOKIE_NAME,
  SECURE_AUTH_COOKIE_NAME,
  SECURE_CSRF_COOKIE_NAME,
  getCookieNames,
  getValidatedCookie,
  parseCookieHeader,
  serializeAuthCookie,
  serializeClearAuthCookie,
  serializeClearCsrfCookie,
  serializeCsrfCookie,
} from '../backend/src/utils/cookies.ts';
import {
  CSRF_EXPECTED_TOKEN_LENGTH,
  CSRF_HEADER_NAME,
  constantTimeEqualCsrfToken,
  generateAnonymousCsrfToken,
  generateAuthenticatedCsrfToken,
  verifyAnonymousCsrfToken,
  verifyAuthenticatedCsrfToken,
} from '../backend/src/utils/csrf.ts';
import {
  createAuthenticatedCsrfMiddleware,
  createPreAuthCsrfMiddleware,
} from '../backend/src/middleware/csrf.middleware.ts';
import type { AuthRequest } from '../backend/src/middleware/auth.middleware.ts';
import {
  ApiError,
  centralizedErrorHandler,
  formatSafeServerLog,
  isInternalOrSensitiveError,
  sanitizeSensitiveText,
} from '../backend/src/middleware/error.middleware.ts';

describe('Phase 11B.1.6 Step 2: Backend Cookie & CSRF Foundation', () => {
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    AUTH_SECRET: process.env.AUTH_SECRET,
    JWT_SECRET: process.env.JWT_SECRET,
    CSRF_SECRET: process.env.CSRF_SECRET,
    AUTH_COOKIE_SECURE: process.env.AUTH_COOKIE_SECURE,
    AUTH_COOKIE_SAMESITE: process.env.AUTH_COOKIE_SAMESITE,
    ALLOW_BEARER_AUTH_FALLBACK: process.env.ALLOW_BEARER_AUTH_FALLBACK,
    CORS_ALLOW_CREDENTIALS: process.env.CORS_ALLOW_CREDENTIALS,
  };

  afterEach(() => {
    for (const [key, val] of Object.entries(originalEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  describe('1. Environment Cookie & CSRF Security Configuration', () => {
    it('enforces safe defaults in development and production', () => {
      const devCfg = parseCookieSecurityConfig({ NODE_ENV: 'development' });
      assert.deepEqual(devCfg, {
        secure: false,
        sameSite: 'lax',
        corsAllowCredentials: false,
        allowBearerAuthFallback: false,
        hasExplicitCsrfSecret: false,
      });

      const prodCfg = parseCookieSecurityConfig({ NODE_ENV: 'production' });
      assert.deepEqual(prodCfg, {
        secure: true,
        sameSite: 'lax',
        corsAllowCredentials: false,
        allowBearerAuthFallback: false,
        hasExplicitCsrfSecret: false,
      });

      // Container unset placeholder strings safely resolve to defaults
      const placeholderCfg = parseCookieSecurityConfig({
        NODE_ENV: 'development',
        AUTH_COOKIE_SECURE: 'AUTH_COOKIE_SECURE',
        AUTH_COOKIE_SAMESITE: 'AUTH_COOKIE_SAMESITE',
        CSRF_SECRET: 'CSRF_SECRET',
        ALLOW_BEARER_AUTH_FALLBACK: 'ALLOW_BEARER_AUTH_FALLBACK',
        CORS_ALLOW_CREDENTIALS: 'CORS_ALLOW_CREDENTIALS',
      });
      assert.deepEqual(placeholderCfg, devCfg);
    });

    it('enforces production Secure requirement and SameSite=None invariant', () => {
      const strongSecret = crypto.randomBytes(32).toString('hex');

      assert.throws(
        () =>
          parseCookieSecurityConfig({
            NODE_ENV: 'production',
            AUTH_COOKIE_SECURE: 'false',
          }),
        /AUTH_COOKIE_SECURE must be set to "true" in production/i
      );

      assert.throws(
        () =>
          validateProductionSecurityEnv({
            NODE_ENV: 'production',
            AUTH_SECRET: strongSecret,
            AUTH_COOKIE_SECURE: 'false',
          }),
        /AUTH_COOKIE_SECURE/i
      );

      // SameSite=None without Secure=true is rejected in every environment
      assert.throws(
        () =>
          parseCookieSecurityConfig({
            NODE_ENV: 'development',
            AUTH_COOKIE_SECURE: 'false',
            AUTH_COOKIE_SAMESITE: 'none',
          }),
        /strictly requires AUTH_COOKIE_SECURE=true/i
      );

      // SameSite=None WITH Secure=true is accepted
      const noneSecure = parseCookieSecurityConfig({
        NODE_ENV: 'production',
        AUTH_COOKIE_SECURE: 'true',
        AUTH_COOKIE_SAMESITE: 'NONE',
        CORS_ALLOW_CREDENTIALS: 'true',
      });
      assert.equal(noneSecure.secure, true);
      assert.equal(noneSecure.sameSite, 'none');
      assert.equal(noneSecure.corsAllowCredentials, true);

      // SameSite=Strict is accepted
      const strictCfg = parseCookieSecurityConfig({
        NODE_ENV: 'production',
        AUTH_COOKIE_SAMESITE: 'Strict',
      });
      assert.equal(strictCfg.sameSite, 'strict');
    });

    it('rejects invalid boolean and SameSite values without silent fallback', () => {
      for (const badBool of ['1', '0', 'yes', 'no', 'on', 'off', 'maybe', 'invalid']) {
        assert.throws(
          () =>
            parseCookieSecurityConfig({
              NODE_ENV: 'development',
              AUTH_COOKIE_SECURE: badBool,
            }),
          /Invalid AUTH_COOKIE_SECURE/i
        );
        assert.throws(
          () =>
            parseCookieSecurityConfig({
              NODE_ENV: 'production',
              ALLOW_BEARER_AUTH_FALLBACK: badBool,
            }),
          /Invalid ALLOW_BEARER_AUTH_FALLBACK/i
        );
        assert.throws(
          () =>
            parseCookieSecurityConfig({
              NODE_ENV: 'production',
              CORS_ALLOW_CREDENTIALS: badBool,
            }),
          /Invalid CORS_ALLOW_CREDENTIALS/i
        );
      }

      for (const badSameSite of ['auto', 'default', 'true', 'false', 'strict; Secure']) {
        assert.throws(
          () =>
            parseCookieSecurityConfig({
              NODE_ENV: 'production',
              AUTH_COOKIE_SAMESITE: badSameSite,
            }),
          /Invalid AUTH_COOKIE_SAMESITE/i
        );
      }
    });

    it('validates optional CSRF_SECRET without leaking its value in error messages', () => {
      const weakSecret = 'super-secret-too-short-123';
      let thrownMsg = '';
      try {
        parseCookieSecurityConfig({
          NODE_ENV: 'production',
          CSRF_SECRET: weakSecret,
        });
      } catch (err: any) {
        thrownMsg = err?.message || '';
      }
      assert.match(thrownMsg, /at least 32 characters/i);
      assert.equal(thrownMsg.includes(weakSecret), false, 'Error message must never echo CSRF_SECRET');

      assert.throws(
        () =>
          parseCookieSecurityConfig({
            NODE_ENV: 'production',
            CSRF_SECRET: 'change-this-to-a-secure-random-secret-key',
          }),
        /non-placeholder/i
      );

      const validCsrfSecret = crypto.randomBytes(32).toString('hex');
      const ok = parseCookieSecurityConfig({
        NODE_ENV: 'production',
        CSRF_SECRET: validCsrfSecret,
      });
      assert.equal(ok.hasExplicitCsrfSecret, true);
    });
  });

  describe('2. Cookie Parsing & Serialization Utilities', () => {
    it('selects fixed __Host- names for Secure mode and unprefixed names for HTTP dev mode', () => {
      assert.deepEqual(getCookieNames(true), {
        auth: SECURE_AUTH_COOKIE_NAME,
        csrf: SECURE_CSRF_COOKIE_NAME,
      });
      assert.deepEqual(getCookieNames(false), {
        auth: DEV_AUTH_COOKIE_NAME,
        csrf: DEV_CSRF_COOKIE_NAME,
      });
      assert.equal(SECURE_AUTH_COOKIE_NAME, '__Host-pft_session');
      assert.equal(SECURE_CSRF_COOKIE_NAME, '__Host-pft_csrf');
      assert.equal(DEV_AUTH_COOKIE_NAME, 'pft_session');
      assert.equal(DEV_CSRF_COOKIE_NAME, 'pft_csrf');
    });

    it('serializes auth and CSRF cookies with strict __Host-, HttpOnly, Path=/, SameSite, Max-Age, and omitted Domain invariants', () => {
      const sampleJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJ1MSJ9.sigvalue123';
      const sampleCsrf = generateAnonymousCsrfToken({ secret: crypto.randomBytes(32).toString('hex') });

      const secureAuth = serializeAuthCookie(sampleJwt, {
        secure: true,
        sameSite: 'lax',
        maxAgeSeconds: 86400,
      });
      assert.ok(secureAuth.startsWith(`__Host-pft_session=${sampleJwt}; `));
      assert.ok(secureAuth.includes('Path=/'));
      assert.ok(secureAuth.includes('Max-Age=86400'));
      assert.ok(secureAuth.includes('HttpOnly'));
      assert.ok(secureAuth.includes('Secure'));
      assert.ok(secureAuth.includes('SameSite=Lax'));
      assert.equal(/Domain=/i.test(secureAuth), false);

      const secureCsrf = serializeCsrfCookie(sampleCsrf, {
        secure: true,
        sameSite: 'strict',
        maxAgeSeconds: 86400,
      });
      assert.ok(secureCsrf.startsWith(`__Host-pft_csrf=${sampleCsrf}; `));
      assert.ok(secureCsrf.includes('Path=/'));
      assert.ok(secureCsrf.includes('Secure'));
      assert.ok(secureCsrf.includes('SameSite=Strict'));
      assert.equal(/HttpOnly/i.test(secureCsrf), false, 'CSRF cookie must have HttpOnly=false');
      assert.equal(/Domain=/i.test(secureCsrf), false);

      // HTTP development cookies omit Secure and __Host- prefix
      const devAuth = serializeAuthCookie(sampleJwt, {
        secure: false,
        sameSite: 'lax',
        maxAgeSeconds: 3600,
      });
      assert.ok(devAuth.startsWith(`pft_session=${sampleJwt}; `));
      assert.ok(devAuth.includes('HttpOnly'));
      assert.ok(devAuth.includes('Path=/'));
      assert.ok(devAuth.includes('Max-Age=3600'));
      assert.equal(/\bSecure\b/.test(devAuth), false);
      assert.equal(/Domain=/i.test(devAuth), false);

      // SameSite=None without Secure is rejected
      assert.throws(
        () =>
          serializeAuthCookie(sampleJwt, {
            secure: false,
            sameSite: 'none',
            maxAgeSeconds: 3600,
          }),
        /SameSite=None strictly requires Secure=true/i
      );

      // Invalid Max-Age values rejected
      for (const badMaxAge of [0, -60, 12.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(
          () =>
            serializeAuthCookie(sampleJwt, {
              secure: true,
              sameSite: 'lax',
              maxAgeSeconds: badMaxAge,
            }),
          /positive safe integer/i
        );
      }
    });

    it('clears cookies with exact matching attributes and Max-Age=0', () => {
      const clearSecureAuth = serializeClearAuthCookie({ secure: true, sameSite: 'none' });
      assert.ok(clearSecureAuth.startsWith('__Host-pft_session=; '));
      assert.ok(clearSecureAuth.includes('Path=/'));
      assert.ok(clearSecureAuth.includes('Max-Age=0'));
      assert.ok(clearSecureAuth.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
      assert.ok(clearSecureAuth.includes('HttpOnly'));
      assert.ok(clearSecureAuth.includes('Secure'));
      assert.ok(clearSecureAuth.includes('SameSite=None'));
      assert.equal(/Domain=/i.test(clearSecureAuth), false);

      const clearDevCsrf = serializeClearCsrfCookie({ secure: false, sameSite: 'lax' });
      assert.ok(clearDevCsrf.startsWith('pft_csrf=; '));
      assert.ok(clearDevCsrf.includes('Path=/'));
      assert.ok(clearDevCsrf.includes('Max-Age=0'));
      assert.equal(/HttpOnly/i.test(clearDevCsrf), false);
      assert.equal(/\bSecure\b/.test(clearDevCsrf), false);
      assert.ok(clearDevCsrf.includes('SameSite=Lax'));
    });

    it('prevents response-header injection and attribute smuggling on serialization', () => {
      const injectionPayloads = [
        'abc\r\nSet-Cookie: evil=1',
        'abc\nX-Injected: true',
        'abc; Domain=evil.com',
        'abc value',
        'abc"quoted"',
        'abc,comma',
        'abc\x00null',
        '',
      ];

      for (const payload of injectionPayloads) {
        assert.throws(() =>
          serializeAuthCookie(payload, { secure: true, sameSite: 'lax', maxAgeSeconds: 3600 })
        );
        assert.throws(() =>
          serializeCsrfCookie(payload, { secure: true, sameSite: 'lax' })
        );
      }
    });

    it('rejects duplicate and malformed security-sensitive cookies rather than picking an ambiguous value', () => {
      // Valid parse
      const valid = parseCookieHeader('theme=dark; __Host-pft_session=tok123; __Host-pft_csrf=csrf456');
      assert.equal(valid.cookies['__Host-pft_session'], 'tok123');
      assert.equal(valid.cookies['__Host-pft_csrf'], 'csrf456');
      assert.deepEqual(valid.duplicateSecurityCookies, []);
      assert.deepEqual(valid.malformedSecurityCookies, []);

      // Duplicate in same header -> fails closed
      const dupSame = getValidatedCookie(
        '__Host-pft_session=first_tok; __Host-pft_session=second_tok',
        '__Host-pft_session'
      );
      assert.equal(dupSame.present, true);
      assert.equal(dupSame.invalid, true);
      assert.equal(dupSame.value, null);
      assert.equal(dupSame.reason, 'duplicate');

      // Duplicate across multiple Cookie headers -> fails closed
      const dupArray = getValidatedCookie(
        ['pft_csrf=one', 'pft_csrf=two'],
        'pft_csrf'
      );
      assert.equal(dupArray.present, true);
      assert.equal(dupArray.invalid, true);
      assert.equal(dupArray.value, null);
      assert.equal(dupArray.reason, 'duplicate');

      // Malformed (missing '=', control chars, whitespace, bad percent encoding, empty value)
      for (const badHeader of [
        '__Host-pft_session',
        '__Host-pft_session=',
        '__Host-pft_session=bad value',
        '__Host-pft_session=bad\r\nvalue',
        '__Host-pft_session=%E0%A4%A',
      ]) {
        const res = getValidatedCookie(badHeader, '__Host-pft_session');
        assert.equal(res.present, true, `Expected present for ${JSON.stringify(badHeader)}`);
        assert.equal(res.invalid, true, `Expected invalid for ${JSON.stringify(badHeader)}`);
        assert.equal(res.value, null);
        assert.equal(res.reason, 'malformed');
      }
    });
  });

  describe('3. CSRF Cryptographic Utilities', () => {
    const testSecret = crypto.randomBytes(32).toString('hex');
    const jtiA = crypto.randomUUID();
    const jtiB = crypto.randomUUID();

    it('generates and verifies anonymous tokens with strict format and unique CSPRNG nonces', () => {
      const t1 = generateAnonymousCsrfToken({ secret: testSecret });
      const t2 = generateAnonymousCsrfToken({ secret: testSecret });

      assert.notEqual(t1, t2);
      assert.equal(t1.length, CSRF_EXPECTED_TOKEN_LENGTH);
      assert.match(t1, /^anon\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
      assert.equal(verifyAnonymousCsrfToken(t1, { secret: testSecret }), true);
      assert.equal(verifyAnonymousCsrfToken(t2, { secret: testSecret }), true);
    });

    it('generates and verifies authenticated tokens bound to jti and isolates scopes & jtis', () => {
      const anonToken = generateAnonymousCsrfToken({ secret: testSecret });
      const sessTokenA = generateAuthenticatedCsrfToken(jtiA, { secret: testSecret });
      const sessTokenB = generateAuthenticatedCsrfToken(jtiB, { secret: testSecret });

      assert.match(sessTokenA, /^sess\.[0-9a-f]{64}\.[0-9a-f]{64}$/);
      assert.equal(verifyAuthenticatedCsrfToken(sessTokenA, jtiA, { secret: testSecret }), true);
      assert.equal(verifyAuthenticatedCsrfToken(sessTokenB, jtiB, { secret: testSecret }), true);

      // Strict cross-scope isolation
      assert.equal(verifyAuthenticatedCsrfToken(anonToken, jtiA, { secret: testSecret }), false);
      assert.equal(verifyAnonymousCsrfToken(sessTokenA, { secret: testSecret }), false);

      // Strict jti isolation
      assert.equal(verifyAuthenticatedCsrfToken(sessTokenA, jtiB, { secret: testSecret }), false);
      assert.equal(verifyAuthenticatedCsrfToken(sessTokenB, jtiA, { secret: testSecret }), false);

      // Invalid jti rejected
      assert.throws(() => generateAuthenticatedCsrfToken('not-a-uuid', { secret: testSecret }));
      assert.equal(verifyAuthenticatedCsrfToken(sessTokenA, 'not-a-uuid', { secret: testSecret }), false);
      assert.equal(verifyAuthenticatedCsrfToken(sessTokenA, '', { secret: testSecret }), false);
    });

    it('rejects tampered, truncated, oversized, and malformed tokens and uses domain-separated key derivation', () => {
      const anonToken = generateAnonymousCsrfToken({ secret: testSecret });
      const sessToken = generateAuthenticatedCsrfToken(jtiA, { secret: testSecret });

      // Flip last hex char of signature
      const flipLast = (tok: string) =>
        tok.slice(0, -1) + (tok.endsWith('a') ? 'b' : 'a');

      assert.equal(verifyAnonymousCsrfToken(flipLast(anonToken), { secret: testSecret }), false);
      assert.equal(verifyAuthenticatedCsrfToken(flipLast(sessToken), jtiA, { secret: testSecret }), false);

      // Swap prefix while keeping nonce+sig
      assert.equal(
        verifyAuthenticatedCsrfToken(anonToken.replace(/^anon\./, 'sess.'), jtiA, { secret: testSecret }),
        false
      );
      assert.equal(
        verifyAnonymousCsrfToken(sessToken.replace(/^sess\./, 'anon.'), { secret: testSecret }),
        false
      );

      // Malformed / truncated / oversized
      const badTokens: unknown[] = [
        '',
        null,
        undefined,
        12345,
        anonToken.slice(0, -2),
        `${anonToken}00`,
        `${anonToken}.extra`,
        anonToken.toUpperCase(),
        'anon.' + 'z'.repeat(64) + '.' + 'a'.repeat(64),
        'anon.' + 'a'.repeat(500),
      ];
      for (const bad of badTokens) {
        assert.equal(verifyAnonymousCsrfToken(bad, { secret: testSecret }), false);
        assert.equal(verifyAuthenticatedCsrfToken(bad, jtiA, { secret: testSecret }), false);
      }

      // Domain-separated derivation from AUTH_SECRET vs explicit CSRF_SECRET
      const authSec = crypto.randomBytes(32).toString('hex');
      const csrfSec = crypto.randomBytes(32).toString('hex');
      process.env.NODE_ENV = 'production';
      process.env.AUTH_SECRET = authSec;
      delete process.env.CSRF_SECRET;

      const derivedToken = generateAnonymousCsrfToken();
      assert.equal(verifyAnonymousCsrfToken(derivedToken), true);

      // Different explicit CSRF_SECRET must not validate the AUTH_SECRET-derived token
      process.env.CSRF_SECRET = csrfSec;
      assert.equal(verifyAnonymousCsrfToken(derivedToken), false);
      const explicitToken = generateAnonymousCsrfToken();
      assert.equal(verifyAnonymousCsrfToken(explicitToken), true);
    });

    it('provides constant-time token equality helper with strict bounds', () => {
      const tok = generateAnonymousCsrfToken({ secret: testSecret });
      const diff = tok.slice(0, -1) + (tok.endsWith('0') ? '1' : '0');

      assert.equal(constantTimeEqualCsrfToken(tok, tok), true);
      assert.equal(constantTimeEqualCsrfToken(tok, diff), false);
      assert.equal(constantTimeEqualCsrfToken(tok, tok.slice(0, -1)), false);
      assert.equal(constantTimeEqualCsrfToken('', ''), false);
      assert.equal(constantTimeEqualCsrfToken('a'.repeat(250), 'a'.repeat(250)), false);
      assert.equal(constantTimeEqualCsrfToken(null, tok), false);
    });
  });

  describe('4. CSRF Middleware Primitives (Isolated Harness) & Structured Error Redaction', () => {
    const testSecret = crypto.randomBytes(32).toString('hex');
    const sessionJti = crypto.randomUUID();
    const otherJti = crypto.randomUUID();
    let server: http.Server;
    let baseUrl: string;

    before(async () => {
      const app = express();
      app.use(express.json());

      const preAuthCsrf = createPreAuthCsrfMiddleware({
        secure: false,
        allowedOrigins: ['https://trusted.example.com'],
        includeAppUrlOrigin: false,
        nodeEnv: 'production',
        secret: testSecret,
      });

      const authCsrf = createAuthenticatedCsrfMiddleware({
        secure: false,
        allowedOrigins: ['https://trusted.example.com'],
        includeAppUrlOrigin: false,
        nodeEnv: 'production',
        secret: testSecret,
      });

      // Pre-auth test routes (no req.authToken set)
      app.get('/pre-auth', preAuthCsrf, (_req, res) => res.json({ success: true, method: 'GET' }));
      app.head('/pre-auth', preAuthCsrf, (_req, res) => res.status(200).end());
      app.options('/pre-auth', preAuthCsrf, (_req, res) => res.status(204).end());
      app.post('/pre-auth', preAuthCsrf, (_req, res) => res.json({ success: true, scope: 'pre-auth' }));

      // Authenticated test route with valid req.authToken.jti
      app.post(
        '/auth-with-jti',
        (req: AuthRequest, _res, next) => {
          req.authToken = { jti: sessionJti, exp: Math.floor(Date.now() / 1000) + 3600, ver: 1 };
          next();
        },
        authCsrf,
        (_req, res) => res.json({ success: true, scope: 'auth' })
      );
      app.get(
        '/auth-with-jti',
        (req: AuthRequest, _res, next) => {
          req.authToken = { jti: sessionJti, exp: Math.floor(Date.now() / 1000) + 3600, ver: 1 };
          next();
        },
        authCsrf,
        (_req, res) => res.json({ success: true, method: 'GET' })
      );

      // Authenticated test route missing req.authToken.jti
      app.post('/auth-missing-jti', authCsrf, (_req, res) => res.json({ success: true }));

      app.use(centralizedErrorHandler);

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
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    async function sendReq(
      reqPath: string,
      options: { method?: string; headers?: Record<string, string> } = {}
    ) {
      const res = await fetch(`${baseUrl}${reqPath}`, {
        method: options.method || 'POST',
        headers: options.headers || {},
      });
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json, text };
    }

    it('exempts safe methods GET, HEAD, and OPTIONS without CSRF tokens or Origin/Referer', async () => {
      assert.equal((await sendReq('/pre-auth', { method: 'GET' })).status, 200);
      assert.equal((await sendReq('/pre-auth', { method: 'HEAD' })).status, 200);
      assert.equal((await sendReq('/pre-auth', { method: 'OPTIONS' })).status, 204);
      assert.equal((await sendReq('/auth-with-jti', { method: 'GET' })).status, 200);
    });

    it('validates pre-auth anonymous CSRF tokens, Origin, Referer fallback, and rejects missing/mismatched/tampered inputs', async () => {
      const anonToken = generateAnonymousCsrfToken({ secret: testSecret });
      const sessToken = generateAuthenticatedCsrfToken(sessionJti, { secret: testSecret });
      const tampered = anonToken.slice(0, -1) + (anonToken.endsWith('a') ? 'b' : 'a');

      // Valid Origin + matching cookie & header -> 200
      const okOrigin = await sendReq('/pre-auth', {
        headers: {
          Origin: baseUrl,
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(okOrigin.status, 200);

      // Allowed external origin -> 200
      const okAllowed = await sendReq('/pre-auth', {
        headers: {
          Origin: 'https://trusted.example.com',
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(okAllowed.status, 200);

      // Absent Origin + valid Referer fallback -> 200
      const okReferer = await sendReq('/pre-auth', {
        headers: {
          Referer: `${baseUrl}/login?next=/dashboard`,
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(okReferer.status, 200);

      // Missing Origin AND Referer -> 403 CSRF_INVALID
      const missingOriginAndRef = await sendReq('/pre-auth', {
        headers: {
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(missingOriginAndRef.status, 403);
      assert.equal(missingOriginAndRef.json?.code, 'CSRF_INVALID');

      // Untrusted Origin (even with valid Referer) -> 403 CSRF_INVALID
      const badOrigin = await sendReq('/pre-auth', {
        headers: {
          Origin: 'https://evil.example.com',
          Referer: `${baseUrl}/login`,
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(badOrigin.status, 403);
      assert.equal(badOrigin.json?.code, 'CSRF_INVALID');

      // Untrusted Referer when Origin absent -> 403 CSRF_INVALID
      const badReferer = await sendReq('/pre-auth', {
        headers: {
          Referer: 'https://evil.example.com/phish',
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(badReferer.status, 403);
      assert.equal(badReferer.json?.code, 'CSRF_INVALID');

      // Missing header / missing cookie / mismatch / duplicate cookie / invalid sig / session token in pre-auth
      const rejectedCases = [
        { Origin: baseUrl, Cookie: `pft_csrf=${anonToken}` },
        { Origin: baseUrl, [CSRF_HEADER_NAME]: anonToken },
        { Origin: baseUrl, Cookie: `pft_csrf=${anonToken}`, [CSRF_HEADER_NAME]: tampered },
        { Origin: baseUrl, Cookie: `pft_csrf=${anonToken}; pft_csrf=${anonToken}`, [CSRF_HEADER_NAME]: anonToken },
        { Origin: baseUrl, Cookie: `pft_csrf=${tampered}`, [CSRF_HEADER_NAME]: tampered },
        { Origin: baseUrl, Cookie: `pft_csrf=${sessToken}`, [CSRF_HEADER_NAME]: sessToken },
      ];

      for (const headers of rejectedCases) {
        const res = await sendReq('/pre-auth', { headers });
        assert.equal(res.status, 403);
        assert.equal(res.json?.success, false);
        assert.equal(res.json?.code, 'CSRF_INVALID');
      }
    });

    it('validates authenticated CSRF strictly against req.authToken.jti and rejects anonymous or missing jti', async () => {
      const anonToken = generateAnonymousCsrfToken({ secret: testSecret });
      const matchingSessToken = generateAuthenticatedCsrfToken(sessionJti, { secret: testSecret });
      const wrongJtiSessToken = generateAuthenticatedCsrfToken(otherJti, { secret: testSecret });

      // Valid matching jti -> 200
      const okAuth = await sendReq('/auth-with-jti', {
        headers: {
          Origin: baseUrl,
          Cookie: `pft_csrf=${matchingSessToken}`,
          [CSRF_HEADER_NAME]: matchingSessToken,
        },
      });
      assert.equal(okAuth.status, 200);

      // Anonymous token rejected in authenticated middleware -> 403 CSRF_INVALID
      const rejAnon = await sendReq('/auth-with-jti', {
        headers: {
          Origin: baseUrl,
          Cookie: `pft_csrf=${anonToken}`,
          [CSRF_HEADER_NAME]: anonToken,
        },
      });
      assert.equal(rejAnon.status, 403);
      assert.equal(rejAnon.json?.code, 'CSRF_INVALID');

      // Token bound to different jti rejected -> 403 CSRF_INVALID
      const rejWrongJti = await sendReq('/auth-with-jti', {
        headers: {
          Origin: baseUrl,
          Cookie: `pft_csrf=${wrongJtiSessToken}`,
          [CSRF_HEADER_NAME]: wrongJtiSessToken,
        },
      });
      assert.equal(rejWrongJti.status, 403);
      assert.equal(rejWrongJti.json?.code, 'CSRF_INVALID');

      // Missing req.authToken.jti rejected -> 403 CSRF_INVALID
      const rejMissingJti = await sendReq('/auth-missing-jti', {
        headers: {
          Origin: baseUrl,
          Cookie: `pft_csrf=${matchingSessToken}`,
          [CSRF_HEADER_NAME]: matchingSessToken,
        },
      });
      assert.equal(rejMissingJti.status, 403);
      assert.equal(rejMissingJti.json?.code, 'CSRF_INVALID');
    });

    it('redacts Cookie, Set-Cookie, X-CSRF-Token, csrfToken, Authorization, and JWTs from logs and errors', () => {
      const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJ1MSJ9.secretSig9999';
      const fakeCsrf = generateAuthenticatedCsrfToken(sessionJti, { secret: testSecret });

      const sensitiveLine = [
        `Cookie: __Host-pft_session=${fakeJwt}; __Host-pft_csrf=${fakeCsrf}`,
        `Set-Cookie: __Host-pft_session=${fakeJwt}; Path=/; HttpOnly; Secure`,
        `Authorization: Bearer ${fakeJwt}`,
        `X-CSRF-Token: ${fakeCsrf}`,
        `{"csrfToken":"${fakeCsrf}"}`,
      ].join('\n');

      const sanitized = sanitizeSensitiveText(sensitiveLine);
      assert.equal(sanitized.includes(fakeJwt), false, 'JWT must be redacted');
      assert.equal(sanitized.includes(fakeCsrf), false, 'CSRF token must be redacted');
      assert.equal(sanitized.includes('secretSig9999'), false);

      const logLine = formatSafeServerLog('CSRF Test', new Error(`Cookie: __Host-pft_session=${fakeJwt}`), {
        method: 'POST',
        path: '/api/transactions?foo=bar',
        statusCode: 403,
        code: 'CSRF_INVALID',
      });
      assert.equal(logLine.includes(fakeJwt), false);
      assert.equal(logLine.includes('foo=bar'), false);

      assert.equal(isInternalOrSensitiveError(`Set-Cookie: __Host-pft_session=${fakeJwt}`), true);
      assert.equal(isInternalOrSensitiveError(`X-CSRF-Token: ${fakeCsrf}`), true);
      assert.equal(isInternalOrSensitiveError('CSRF_SECRET missing'), true);
      assert.equal(isInternalOrSensitiveError(new ApiError(403, 'Invalid or missing CSRF token.', { code: 'CSRF_INVALID' })), false);
    });
  });
});

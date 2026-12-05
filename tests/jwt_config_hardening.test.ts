import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  DEFAULT_JWT_EXPIRES_IN,
  MAX_PRODUCTION_JWT_EXPIRY_SECONDS,
  MIN_JWT_EXPIRY_SECONDS,
  env,
  parseExplicitJwtExpiresIn,
  parseJwtExpiresIn,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import { generateToken, verifyToken } from '../backend/src/utils/auth.ts';
import { createApp } from '../backend/src/app.ts';

describe('JWT Configuration Hardening — Regression Suite', () => {
  const originalEnv = {
    NODE_ENV: process.env.NODE_ENV,
    AUTH_SECRET: process.env.AUTH_SECRET,
    JWT_SECRET: process.env.JWT_SECRET,
    JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN,
    CORS_ALLOWED_ORIGINS: process.env.CORS_ALLOWED_ORIGINS,
  };

  function restoreEnv(): void {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }

  afterEach(() => {
    restoreEnv();
  });

  it('1. Preserves jsonwebtoken semantics for valid numeric and string expiry values', () => {
    // Numeric inputs & pure integer strings return numeric seconds (not milliseconds)
    assert.equal(parseJwtExpiresIn(60, { isProduction: true }), 60);
    assert.equal(parseJwtExpiresIn(3600, { isProduction: true }), 3600);
    assert.equal(parseJwtExpiresIn('60', { isProduction: true }), 60);
    assert.equal(parseJwtExpiresIn(' 3600 ', { isProduction: true }), 3600);
    assert.equal(typeof parseJwtExpiresIn('3600', { isProduction: true }), 'number');

    // Valid unit strings are preserved accurately
    const validUnitCases: Array<{ input: string; expectedSeconds: number }> = [
      { input: '1000ms', expectedSeconds: 1 },
      { input: '30s', expectedSeconds: 30 },
      { input: '15m', expectedSeconds: 900 },
      { input: '1.5h', expectedSeconds: 5400 },
      { input: '24h', expectedSeconds: 86400 },
      { input: '2 hours', expectedSeconds: 7200 },
      { input: '1 day', expectedSeconds: 86400 },
      { input: '7d', expectedSeconds: 604800 },
      { input: '1w', expectedSeconds: 604800 },
    ];

    const strongSecret = crypto.randomBytes(32).toString('hex');
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = strongSecret;

    for (const { input, expectedSeconds } of validUnitCases) {
      assert.equal(parseJwtExpiresIn(input, { isProduction: true }), input);
      process.env.JWT_EXPIRES_IN = input;
      const token = generateToken({ userId: 'u-1', email: 'u1@example.com', tokenVersion: 1 });
      const decoded = jwt.decode(token) as jwt.JwtPayload;
      assert.ok(decoded && typeof decoded.iat === 'number' && typeof decoded.exp === 'number');
      assert.equal(
        decoded.exp - decoded.iat,
        expectedSeconds,
        `Expected ${input} to produce ${expectedSeconds}s token lifetime`
      );
    }

    // Verify numeric string "3600" yields 3600 seconds (1h), NOT 3600ms (3s)
    process.env.JWT_EXPIRES_IN = '3600';
    const numericToken = generateToken({ userId: 'u-2', email: 'u2@example.com', tokenVersion: 1 });
    const decodedNumeric = jwt.decode(numericToken) as jwt.JwtPayload;
    assert.equal(decodedNumeric.exp! - decodedNumeric.iat!, 3600);
  });

  it('2. Keeps safe 24h fallback for empty and container placeholder values', () => {
    const placeholderValues: Array<string | undefined> = [
      undefined,
      '',
      '   ',
      'JWT_EXPIRES_IN',
      'undefined',
      'null',
    ];

    const strongSecret = crypto.randomBytes(32).toString('hex');

    for (const val of placeholderValues) {
      assert.equal(
        parseJwtExpiresIn(val, { isProduction: false }),
        DEFAULT_JWT_EXPIRES_IN,
        `Dev fallback failed for ${JSON.stringify(val)}`
      );
      assert.equal(
        parseJwtExpiresIn(val, { isProduction: true }),
        DEFAULT_JWT_EXPIRES_IN,
        `Production fallback failed for ${JSON.stringify(val)}`
      );
      assert.doesNotThrow(() =>
        validateProductionSecurityEnv({
          NODE_ENV: 'production',
          AUTH_SECRET: strongSecret,
          JWT_EXPIRES_IN: val,
        })
      );
    }

    // End-to-end token generation with container placeholder falls back to 24h (86400s)
    process.env.NODE_ENV = 'development';
    process.env.JWT_EXPIRES_IN = 'JWT_EXPIRES_IN';
    const token = generateToken({ userId: 'u-ph', email: 'ph@example.com', tokenVersion: 1 });
    const decoded = jwt.decode(token) as jwt.JwtPayload;
    assert.equal(decoded.exp! - decoded.iat!, 86400);
  });

  it('3. Rejects invalid formats in production and falls back safely in non-production', () => {
    const invalidFormats = [
      'abc',
      '24x',
      '24hoursz',
      '1d 2h',
      'h',
      '1.2.3h',
      '24\th',
      '24\nh',
      '+60',
      '.5h',
      '1.h',
      '24h;',
      '100 seconds extra',
    ];

    for (const raw of invalidFormats) {
      assert.throws(
        () => parseJwtExpiresIn(raw, { isProduction: true }),
        /Invalid production JWT_EXPIRES_IN/i,
        `Expected production rejection for invalid format ${JSON.stringify(raw)}`
      );
      assert.equal(
        parseJwtExpiresIn(raw, { isProduction: false }),
        DEFAULT_JWT_EXPIRES_IN,
        `Expected non-production safe fallback for ${JSON.stringify(raw)}`
      );
    }
  });

  it('4. Rejects zero, negative, decimal numeric strings, sub-second durations, and unsafe integers', () => {
    const invalidNumericAndEdgeCases: Array<string | number> = [
      0,
      '0',
      '00',
      -1,
      -60,
      '-60',
      '-0',
      12.5,
      '12.5',
      '0.5',
      '0s',
      '0m',
      '0h',
      '0.0d',
      '-1h',
      '-15m',
      '500ms',
      '999ms',
      '0.01m',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      'NaN',
      'Infinity',
      '-Infinity',
      Number.MAX_SAFE_INTEGER + 1,
      '9007199254740992',
      '99999999999999999999',
      '99999999999999999999y',
    ];

    assert.equal(MIN_JWT_EXPIRY_SECONDS, 1);

    for (const raw of invalidNumericAndEdgeCases) {
      assert.throws(
        () => parseJwtExpiresIn(raw, { isProduction: true }),
        /Invalid production JWT_EXPIRES_IN/i,
        `Expected production rejection for ${JSON.stringify(raw)}`
      );
      assert.equal(
        parseJwtExpiresIn(raw, { isProduction: false }),
        DEFAULT_JWT_EXPIRES_IN,
        `Expected safe dev fallback for ${JSON.stringify(raw)}`
      );
    }
  });

  it('5. Enforces the documented maximum JWT expiry boundary (7d / 604800s) in production', () => {
    assert.equal(MAX_PRODUCTION_JWT_EXPIRY_SECONDS, 7 * 24 * 60 * 60);
    assert.equal(MAX_PRODUCTION_JWT_EXPIRY_SECONDS, 604800);

    // Exact boundary values MUST be accepted in production
    assert.equal(parseJwtExpiresIn(604800, { isProduction: true }), 604800);
    assert.equal(parseJwtExpiresIn('604800', { isProduction: true }), 604800);
    assert.equal(parseJwtExpiresIn('604800s', { isProduction: true }), '604800s');
    assert.equal(parseJwtExpiresIn('168h', { isProduction: true }), '168h');
    assert.equal(parseJwtExpiresIn('7d', { isProduction: true }), '7d');
    assert.equal(parseJwtExpiresIn('1w', { isProduction: true }), '1w');
    assert.equal(parseJwtExpiresIn('604800000ms', { isProduction: true }), '604800000ms');

    // Values exceeding boundary MUST be rejected in production
    const overMaxValues: Array<string | number> = [
      604801,
      '604801',
      '604801s',
      '604800.5s',
      '168.1h',
      '169h',
      '8d',
      '2w',
      '30d',
      '1y',
      '604801000ms',
    ];

    for (const raw of overMaxValues) {
      assert.throws(
        () => parseJwtExpiresIn(raw, { isProduction: true }),
        /exceeds the maximum allowed production expiry/i,
        `Expected over-max rejection in production for ${JSON.stringify(raw)}`
      );
    }

    // Non-production permits valid longer timespans (e.g. 30d) for local convenience
    assert.equal(parseJwtExpiresIn('30d', { isProduction: false }), '30d');
  });

  it('6. Fails fast in production via validateProductionSecurityEnv, createApp, and generateToken', () => {
    const strongSecret = crypto.randomBytes(32).toString('hex');

    // validateProductionSecurityEnv fails fast on invalid or over-limit JWT_EXPIRES_IN
    for (const badValue of ['invalid', '0', '-3600', '12.5', '9007199254740992', '8d', '30d']) {
      assert.throws(
        () =>
          validateProductionSecurityEnv({
            NODE_ENV: 'production',
            AUTH_SECRET: strongSecret,
            JWT_EXPIRES_IN: badValue,
          }),
        /Invalid production JWT_EXPIRES_IN/i,
        `validateProductionSecurityEnv must reject ${JSON.stringify(badValue)}`
      );
    }

    // validateProductionSecurityEnv accepts valid production JWT_EXPIRES_IN
    assert.doesNotThrow(() =>
      validateProductionSecurityEnv({
        NODE_ENV: 'production',
        AUTH_SECRET: strongSecret,
        JWT_EXPIRES_IN: '7d',
      })
    );

    // createApp() fails fast when NODE_ENV=production and JWT_EXPIRES_IN is invalid or over limit
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = strongSecret;
    process.env.JWT_EXPIRES_IN = 'not-a-duration';
    assert.throws(
      () => createApp({ dbReadyPromise: Promise.resolve(), isDbReady: () => true }),
      /Invalid production JWT_EXPIRES_IN/i
    );

    process.env.JWT_EXPIRES_IN = '30d';
    assert.throws(
      () => createApp({ dbReadyPromise: Promise.resolve(), isDbReady: () => true }),
      /exceeds the maximum allowed production expiry/i
    );

    // generateToken() also fails fast in production on invalid JWT_EXPIRES_IN
    process.env.JWT_EXPIRES_IN = 'bad-ttl';
    assert.throws(
      () => generateToken({ userId: 'u-prod', email: 'prod@example.com', tokenVersion: 1 }),
      /Invalid production JWT_EXPIRES_IN/i
    );
  });

  it('7. Preserves issuer, audience, and secret fallback behavior unchanged', () => {
    // Default issuer & audience constants remain unchanged
    assert.equal(env.jwtIssuer, 'personal-finance-tracker');
    assert.equal(env.jwtAudience, 'personal-finance-tracker-client');

    // Non-production secret fallback works seamlessly even when AUTH_SECRET/JWT_SECRET are unset or placeholders
    process.env.NODE_ENV = 'development';
    process.env.AUTH_SECRET = 'AUTH_SECRET';
    process.env.JWT_SECRET = 'JWT_SECRET';
    process.env.JWT_EXPIRES_IN = '24h';

    const ephemeralToken = generateToken({
      userId: 'user-fallback-1',
      email: 'fallback@example.com',
      tokenVersion: 2,
    });
    const decodedRaw = jwt.decode(ephemeralToken) as jwt.JwtPayload;
    assert.equal(decodedRaw.iss, env.jwtIssuer);
    assert.equal(decodedRaw.aud, env.jwtAudience);
    assert.equal(decodedRaw.ver, 2);
    assert.ok(typeof decodedRaw.jti === 'string' && decodedRaw.jti.length > 0);

    const verified = verifyToken(ephemeralToken);
    assert.ok(verified);
    assert.equal(verified.userId, 'user-fallback-1');
    assert.equal(verified.email, 'fallback@example.com');
    assert.equal(verified.ver, 2);

    // Wrong issuer or wrong audience is still strictly rejected by verifyToken
    const explicitSecret = crypto.randomBytes(32).toString('hex');
    process.env.AUTH_SECRET = explicitSecret;

    const wrongIssuerToken = jwt.sign(
      { userId: 'user-1', email: 'u@example.com', ver: 1 },
      explicitSecret,
      {
        algorithm: 'HS256',
        issuer: 'wrong-issuer',
        audience: env.jwtAudience,
        jwtid: crypto.randomUUID(),
        expiresIn: '1h',
      }
    );
    assert.equal(verifyToken(wrongIssuerToken), null);

    const wrongAudienceToken = jwt.sign(
      { userId: 'user-1', email: 'u@example.com', ver: 1 },
      explicitSecret,
      {
        algorithm: 'HS256',
        issuer: env.jwtIssuer,
        audience: 'wrong-audience',
        jwtid: crypto.randomUUID(),
        expiresIn: '1h',
      }
    );
    assert.equal(verifyToken(wrongAudienceToken), null);

    // Production still strictly rejects placeholder or missing AUTH_SECRET
    assert.throws(
      () =>
        validateProductionSecurityEnv({
          NODE_ENV: 'production',
          AUTH_SECRET: 'AUTH_SECRET',
          JWT_EXPIRES_IN: '24h',
        }),
      /strictly required/i
    );
  });

  it('8. Enforces production 7-day cap and strict validation on explicit generateToken options.expiresIn', () => {
    const strongSecret = crypto.randomBytes(32).toString('hex');
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = strongSecret;
    process.env.JWT_EXPIRES_IN = '24h';

    const payload = { userId: 'u-override', email: 'override@example.com', tokenVersion: 1 };

    // Explicit 30d and 8d (and other >7d values) MUST be rejected in production
    for (const overLimit of ['30d', '8d', '169h', '2w', '1y', 604801, '604801']) {
      assert.throws(
        () => generateToken(payload, { expiresIn: overLimit as any }),
        /exceeds the maximum allowed production expiry/i,
        `Explicit options.expiresIn=${JSON.stringify(overLimit)} must be rejected in production`
      );
    }

    // Explicit 7d (and exact boundary / valid <=7d values) MUST be accepted in production
    for (const { value, expectedSeconds } of [
      { value: '7d', expectedSeconds: 604800 },
      { value: 604800, expectedSeconds: 604800 },
      { value: '604800', expectedSeconds: 604800 },
      { value: '168h', expectedSeconds: 604800 },
      { value: '1w', expectedSeconds: 604800 },
      { value: '3600', expectedSeconds: 3600 },
      { value: 1800, expectedSeconds: 1800 },
      { value: '15m', expectedSeconds: 900 },
    ]) {
      const token = generateToken(payload, { expiresIn: value as any });
      const decoded = jwt.decode(token) as jwt.JwtPayload;
      assert.equal(
        decoded.exp! - decoded.iat!,
        expectedSeconds,
        `Explicit options.expiresIn=${JSON.stringify(value)} should yield ${expectedSeconds}s`
      );
    }

    // Explicit invalid, zero, negative, sub-second, unitless decimal, empty/placeholder, and unsafe integers MUST be rejected in production
    const invalidProductionOverrides: unknown[] = [
      0,
      '0',
      '00',
      '0s',
      '0h',
      -10,
      '-10',
      '-10s',
      '-1h',
      '500ms',
      '999ms',
      12.5,
      '12.5',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '9007199254740992',
      '99999999999999999999',
      'invalid',
      '24x',
      '1d 2h',
      '',
      '   ',
      'JWT_EXPIRES_IN',
      'undefined',
      'null',
      null,
    ];

    for (const badOverride of invalidProductionOverrides) {
      assert.throws(
        () => generateToken(payload, { expiresIn: badOverride as any }),
        /Invalid production JWT expiresIn option/i,
        `Explicit options.expiresIn=${JSON.stringify(badOverride)} must be rejected in production`
      );
    }

    // Environment-based expiry (when options.expiresIn is omitted) remains unchanged
    process.env.JWT_EXPIRES_IN = '2h';
    const envToken = generateToken(payload);
    const decodedEnv = jwt.decode(envToken) as jwt.JwtPayload;
    assert.equal(decodedEnv.exp! - decodedEnv.iat!, 7200);
  });

  it('9. Preserves compatible development custom expiry overrides while rejecting explicit invalid/zero values', () => {
    process.env.NODE_ENV = 'development';
    process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.JWT_EXPIRES_IN = '24h';

    const payload = { userId: 'u-dev-override', email: 'dev@example.com', tokenVersion: 1 };

    // Development custom durations (including >7d and numeric seconds) remain compatible
    const dev30d = generateToken(payload, { expiresIn: '30d' });
    const decoded30d = jwt.decode(dev30d) as jwt.JwtPayload;
    assert.equal(decoded30d.exp! - decoded30d.iat!, 30 * 86400);

    const devNumericStr = generateToken(payload, { expiresIn: '3600' as any });
    const decodedNumStr = jwt.decode(devNumericStr) as jwt.JwtPayload;
    assert.equal(decodedNumStr.exp! - decodedNumStr.iat!, 3600);

    // Expired-token testing with negative duration remains compatible in non-production
    const expiredDevToken = generateToken(payload, { expiresIn: '-10s' });
    const decodedExpired = jwt.decode(expiredDevToken) as jwt.JwtPayload;
    assert.equal(decodedExpired.exp! - decodedExpired.iat!, -10);
    assert.equal(verifyToken(expiredDevToken), null);

    // Explicit invalid and zero overrides are still rejected cleanly in non-production
    for (const badDevOverride of [0, '0', '0s', '-0', '500ms', '12.5', 12.5, 'invalid', '', '9007199254740992']) {
      assert.throws(
        () => generateToken(payload, { expiresIn: badDevOverride as any }),
        /Invalid JWT expiresIn option/i,
        `Explicit invalid/zero options.expiresIn=${JSON.stringify(badDevOverride)} must be rejected`
      );
      assert.throws(
        () => parseExplicitJwtExpiresIn(badDevOverride as any, { isProduction: false }),
        /Invalid JWT expiresIn option/i
      );
    }
  });
});

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type express from 'express';
import {
  parseAllowedOrigins,
  parseStrictOrigin,
  originsMatchStrictly,
  validateProductionSecurityEnv,
} from '../backend/src/config/env.ts';
import { createApp, type CreateAppOptions } from '../backend/src/app.ts';

interface RawHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function listenEphemeral(app: express.Express): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
    server.once('error', reject);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function sendRawRequest(
  port: number,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
  }
): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: options.method || 'GET',
        path: options.path || '/api/health',
        headers: options.headers || {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function assertNoPermissiveCorsHeaders(headers: http.IncomingHttpHeaders): void {
  assert.equal(headers['access-control-allow-origin'], undefined, 'Must not set Access-Control-Allow-Origin');
  assert.equal(headers['access-control-allow-methods'], undefined, 'Must not set Access-Control-Allow-Methods');
  assert.equal(headers['access-control-allow-headers'], undefined, 'Must not set Access-Control-Allow-Headers');
  assert.equal(
    headers['access-control-allow-credentials'],
    undefined,
    'Must not set Access-Control-Allow-Credentials'
  );
}

function buildTestApp(overrides: Partial<CreateAppOptions> = {}) {
  return createApp({
    getReadinessState: () => ({
      databaseConnected: true,
      migrationsCompleted: true,
      applicationReady: true,
    }),
    includeAppUrlOrigin: false,
    corsAllowedOrigins: [],
    trustProxy: false,
    ...overrides,
  });
}

describe('Phase 11B.1.4: CORS Origin Validation & Security Hardening', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAuthSecret = process.env.AUTH_SECRET;
  const originalCorsOrigins = process.env.CORS_ALLOWED_ORIGINS;

  afterEach(() => {
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;

    if (originalAuthSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = originalAuthSecret;

    if (originalCorsOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
    else process.env.CORS_ALLOWED_ORIGINS = originalCorsOrigins;
  });

  function enableProductionEnv() {
    process.env.NODE_ENV = 'production';
    process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  }

  it('1. Allows exact same-origin HTTP match (including explicit and normalized default port 80)', async () => {
    enableProductionEnv();
    const app = buildTestApp();
    const { server, port } = await listenEphemeral(app);
    try {
      // Exact match with explicit port
      const resExplicit = await sendRawRequest(port, {
        headers: {
          Host: `app.example.com:${port}`,
          Origin: `http://app.example.com:${port}`,
        },
      });
      assert.equal(resExplicit.status, 200);
      assert.equal(resExplicit.headers['access-control-allow-origin'], `http://app.example.com:${port}`);
      assert.equal(resExplicit.headers['vary'], 'Origin');

      // Exact match on default HTTP port 80 (Host with and without :80)
      const resDefault = await sendRawRequest(port, {
        headers: {
          Host: 'app.example.com',
          Origin: 'http://app.example.com',
        },
      });
      assert.equal(resDefault.status, 200);
      assert.equal(resDefault.headers['access-control-allow-origin'], 'http://app.example.com');

      const resNormalizedPort = await sendRawRequest(port, {
        headers: {
          Host: 'APP.EXAMPLE.COM:80',
          Origin: 'http://app.example.com',
        },
      });
      assert.equal(resNormalizedPort.status, 200);
      assert.equal(resNormalizedPort.headers['access-control-allow-origin'], 'http://app.example.com');
    } finally {
      await closeServer(server);
    }
  });

  it('2. Allows exact same-origin HTTPS match behind an explicit trusted proxy', async () => {
    enableProductionEnv();
    const app = buildTestApp({ trustProxy: 1 });
    const { server, port } = await listenEphemeral(app);
    try {
      const resHttps = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://finance.example.com',
        },
      });
      assert.equal(resHttps.status, 200);
      assert.equal(resHttps.headers['access-control-allow-origin'], 'https://finance.example.com');

      const resHttpsCustomPort = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com:8443',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://finance.example.com:8443',
        },
      });
      assert.equal(resHttpsCustomPort.status, 200);
      assert.equal(resHttpsCustomPort.headers['access-control-allow-origin'], 'https://finance.example.com:8443');
    } finally {
      await closeServer(server);
    }
  });

  it('3. Rejects HTTP versus HTTPS protocol mismatches in both directions', async () => {
    enableProductionEnv();
    const app = buildTestApp({ trustProxy: 1 });
    const { server, port } = await listenEphemeral(app);
    try {
      // HTTP Origin targeting HTTPS host
      const downgradeAttempt = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'http://finance.example.com',
        },
      });
      assert.equal(downgradeAttempt.status, 403);
      assertNoPermissiveCorsHeaders(downgradeAttempt.headers);

      // HTTPS Origin targeting plain HTTP host
      const upgradeMismatch = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com',
          'X-Forwarded-Proto': 'http',
          Origin: 'https://finance.example.com',
        },
      });
      assert.equal(upgradeMismatch.status, 403);
      assertNoPermissiveCorsHeaders(upgradeMismatch.headers);
    } finally {
      await closeServer(server);
    }
  });

  it('4. Rejects different port mismatches on the same hostname and protocol', async () => {
    enableProductionEnv();
    const app = buildTestApp({ trustProxy: 1 });
    const { server, port } = await listenEphemeral(app);
    try {
      const diffPort = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com:3000',
          'X-Forwarded-Proto': 'http',
          Origin: 'http://finance.example.com:4000',
        },
      });
      assert.equal(diffPort.status, 403);
      assertNoPermissiveCorsHeaders(diffPort.headers);

      const defaultVsExplicitPort = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://finance.example.com:8443',
        },
      });
      assert.equal(defaultVsExplicitPort.status, 403);
      assertNoPermissiveCorsHeaders(defaultVsExplicitPort.headers);
    } finally {
      await closeServer(server);
    }
  });

  it('5. Rejects different hostnames including prefix, suffix, and subdomain lookalikes', async () => {
    enableProductionEnv();
    const app = buildTestApp({
      trustProxy: 1,
      corsAllowedOrigins: ['https://finance.example.com'],
    });
    const { server, port } = await listenEphemeral(app);
    try {
      const spoofedOrigins = [
        'https://evil-finance.example.com',
        'https://finance.example.com.evil.com',
        'https://sub.finance.example.com',
        'https://example.com',
      ];

      for (const origin of spoofedOrigins) {
        const res = await sendRawRequest(port, {
          headers: {
            Host: 'finance.example.com',
            'X-Forwarded-Proto': 'https',
            Origin: origin,
          },
        });
        assert.equal(res.status, 403, `Must reject lookalike origin ${origin}`);
        assertNoPermissiveCorsHeaders(res.headers);
      }
    } finally {
      await closeServer(server);
    }
  });

  it('6. Rejects malformed Origin headers (paths, queries, fragments, userinfo, non-HTTP schemes, empty)', async () => {
    enableProductionEnv();
    const app = buildTestApp({ trustProxy: 1 });
    const { server, port } = await listenEphemeral(app);
    try {
      const malformedOrigins = [
        '',
        'not-a-url',
        'http://',
        'https://finance.example.com/path',
        'https://finance.example.com/',
        'https://finance.example.com?x=1',
        'https://finance.example.com#frag',
        'https://user:pass@finance.example.com',
        'ftp://finance.example.com',
        'javascript://finance.example.com',
        'ws://finance.example.com',
        'https://*.example.com',
      ];

      for (const origin of malformedOrigins) {
        assert.equal(parseStrictOrigin(origin), null, `parseStrictOrigin must reject "${origin}"`);
        const res = await sendRawRequest(port, {
          headers: {
            Host: 'finance.example.com',
            'X-Forwarded-Proto': 'https',
            Origin: origin,
          },
        });
        assert.equal(res.status, 403, `Must reject malformed origin "${origin}"`);
        assertNoPermissiveCorsHeaders(res.headers);
      }
    } finally {
      await closeServer(server);
    }
  });

  it('7. Rejects literal "null" Origin header on both standard and OPTIONS preflight requests', async () => {
    enableProductionEnv();
    const app = buildTestApp();
    const { server, port } = await listenEphemeral(app);
    try {
      for (const origin of ['null', 'NULL']) {
        const getRes = await sendRawRequest(port, {
          method: 'GET',
          headers: { Host: 'finance.example.com', Origin: origin },
        });
        assert.equal(getRes.status, 403);
        assertNoPermissiveCorsHeaders(getRes.headers);

        const optRes = await sendRawRequest(port, {
          method: 'OPTIONS',
          path: '/api/accounts',
          headers: { Host: 'finance.example.com', Origin: origin },
        });
        assert.equal(optRes.status, 403);
        assertNoPermissiveCorsHeaders(optRes.headers);
      }
    } finally {
      await closeServer(server);
    }
  });

  it('8. Accepts exact configured CORS origins and rejects malformed CORS_ALLOWED_ORIGINS at startup', async () => {
    // Startup normalization & validation
    assert.deepEqual(
      parseAllowedOrigins('HTTPS://Portal.Example.COM:443/, https://admin.example.com:8443'),
      ['https://portal.example.com', 'https://admin.example.com:8443']
    );
    assert.deepEqual(parseAllowedOrigins(undefined), []);
    assert.deepEqual(parseAllowedOrigins('CORS_ALLOWED_ORIGINS'), []);

    // Malformed configs MUST throw at startup rather than silently accepting
    const invalidConfigs = [
      '*',
      'null',
      'portal.example.com',
      'https://portal.example.com/api',
      'https://portal.example.com?foo=1',
      'https://portal.example.com#hash',
      'https://user:pass@portal.example.com',
      'ftp://portal.example.com',
      'https://*.example.com',
      'https://valid.example.com, not-a-url',
    ];
    for (const bad of invalidConfigs) {
      assert.throws(
        () => parseAllowedOrigins(bad),
        /Invalid CORS_ALLOWED_ORIGINS/i,
        `Must reject malformed CORS_ALLOWED_ORIGINS="${bad}"`
      );
      assert.throws(
        () =>
          validateProductionSecurityEnv({
            NODE_ENV: 'production',
            AUTH_SECRET: crypto.randomBytes(32).toString('hex'),
            CORS_ALLOWED_ORIGINS: bad,
          }),
        /Invalid CORS_ALLOWED_ORIGINS/i
      );
    }

    enableProductionEnv();
    const app = buildTestApp({
      corsAllowedOrigins: 'https://portal.example.com, https://admin.example.com:8443',
    });
    const { server, port } = await listenEphemeral(app);
    try {
      const ok1 = await sendRawRequest(port, {
        headers: { Host: 'api.example.com', Origin: 'https://portal.example.com' },
      });
      assert.equal(ok1.status, 200);
      assert.equal(ok1.headers['access-control-allow-origin'], 'https://portal.example.com');

      const ok2 = await sendRawRequest(port, {
        headers: { Host: 'api.example.com', Origin: 'https://admin.example.com:8443' },
      });
      assert.equal(ok2.status, 200);
      assert.equal(ok2.headers['access-control-allow-origin'], 'https://admin.example.com:8443');

      // Wrong protocol or wrong port on configured origin must be rejected
      const badProto = await sendRawRequest(port, {
        headers: { Host: 'api.example.com', Origin: 'http://portal.example.com' },
      });
      assert.equal(badProto.status, 403);
      assertNoPermissiveCorsHeaders(badProto.headers);

      const badPort = await sendRawRequest(port, {
        headers: { Host: 'api.example.com', Origin: 'https://admin.example.com' },
      });
      assert.equal(badPort.status, 403);
      assertNoPermissiveCorsHeaders(badPort.headers);
    } finally {
      await closeServer(server);
    }
  });

  it('9. Rejects unconfigured origins in production (including localhost)', async () => {
    enableProductionEnv();
    const app = buildTestApp({ trustProxy: 1 });
    const { server, port } = await listenEphemeral(app);
    try {
      for (const origin of ['https://unlisted.example.com', 'http://localhost:5173', 'http://127.0.0.1:3000']) {
        const res = await sendRawRequest(port, {
          headers: {
            Host: 'finance.example.com',
            'X-Forwarded-Proto': 'https',
            Origin: origin,
          },
        });
        assert.equal(res.status, 403, `Production must reject unconfigured origin ${origin}`);
        assertNoPermissiveCorsHeaders(res.headers);
      }
    } finally {
      await closeServer(server);
    }
  });

  it('10. Allows valid localhost origins in development while blocking non-HTTP schemes and lookalikes', async () => {
    process.env.NODE_ENV = 'development';
    const app = buildTestApp();
    const { server, port } = await listenEphemeral(app);
    try {
      for (const devOrigin of ['http://localhost:5173', 'http://127.0.0.1:5173', 'https://localhost:3000']) {
        const okRes = await sendRawRequest(port, {
          headers: { Host: `127.0.0.1:${port}`, Origin: devOrigin },
        });
        assert.equal(okRes.status, 200, `Dev mode should allow ${devOrigin}`);
        assert.equal(okRes.headers['access-control-allow-origin'], devOrigin);
      }

      // Lookalike localhost domain and non-HTTP schemes MUST still be rejected in dev
      for (const badDevOrigin of [
        'http://localhost.evil.com',
        'http://evil-localhost:5173',
        'ftp://localhost:5173',
        'https://external-attacker.example.com',
      ]) {
        const badRes = await sendRawRequest(port, {
          headers: { Host: `127.0.0.1:${port}`, Origin: badDevOrigin },
        });
        assert.equal(badRes.status, 403, `Dev mode must reject ${badDevOrigin}`);
        assertNoPermissiveCorsHeaders(badRes.headers);
      }
    } finally {
      await closeServer(server);
    }
  });

  it('11. Ignores X-Forwarded-Host and X-Forwarded-Proto when trusted proxy is disabled', async () => {
    enableProductionEnv();
    const app = buildTestApp({ trustProxy: false });
    const { server, port } = await listenEphemeral(app);
    try {
      const spoofed = await sendRawRequest(port, {
        headers: {
          Host: `127.0.0.1:${port}`,
          'X-Forwarded-Host': 'spoofed.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://spoofed.example.com',
        },
      });
      assert.equal(spoofed.status, 403);
      assertNoPermissiveCorsHeaders(spoofed.headers);

      // Even matching Host but spoofed HTTPS proto must be rejected when socket is plain HTTP and trustProxy=false
      const spoofedProto = await sendRawRequest(port, {
        headers: {
          Host: 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://finance.example.com',
        },
      });
      assert.equal(spoofedProto.status, 403);
      assertNoPermissiveCorsHeaders(spoofedProto.headers);
    } finally {
      await closeServer(server);
    }
  });

  it('12. Honors X-Forwarded-Host and X-Forwarded-Proto ONLY when connecting peer matches trusted proxy policy', async () => {
    enableProductionEnv();

    // Case A: trustProxy='loopback' trusts local reverse proxy (127.0.0.1)
    const trustedApp = buildTestApp({ trustProxy: 'loopback' });
    const trusted = await listenEphemeral(trustedApp);
    try {
      const okRes = await sendRawRequest(trusted.port, {
        headers: {
          Host: `127.0.0.1:${trusted.port}`,
          'X-Forwarded-Host': 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://finance.example.com',
        },
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers['access-control-allow-origin'], 'https://finance.example.com');

      // Protocol mismatch still rejected even when proxy is trusted
      const badProtoRes = await sendRawRequest(trusted.port, {
        headers: {
          Host: `127.0.0.1:${trusted.port}`,
          'X-Forwarded-Host': 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'http://finance.example.com',
        },
      });
      assert.equal(badProtoRes.status, 403);
      assertNoPermissiveCorsHeaders(badProtoRes.headers);
    } finally {
      await closeServer(trusted.server);
    }

    // Case B: trustProxy='10.0.0.1' does NOT trust connecting loopback peer (127.0.0.1)
    const untrustedPeerApp = buildTestApp({ trustProxy: '10.0.0.1' });
    const untrustedPeer = await listenEphemeral(untrustedPeerApp);
    try {
      const rejectedRes = await sendRawRequest(untrustedPeer.port, {
        headers: {
          Host: `127.0.0.1:${untrustedPeer.port}`,
          'X-Forwarded-Host': 'finance.example.com',
          'X-Forwarded-Proto': 'https',
          Origin: 'https://finance.example.com',
        },
      });
      assert.equal(rejectedRes.status, 403);
      assertNoPermissiveCorsHeaders(rejectedRes.headers);
    } finally {
      await closeServer(untrustedPeer.server);
    }
  });

  it('13. Never uses wildcard origin "*" (including when credentials are explicitly enabled)', async () => {
    enableProductionEnv();

    // Wildcard in CORS_ALLOWED_ORIGINS is rejected at startup
    assert.throws(
      () =>
        buildTestApp({
          corsAllowedOrigins: '*',
          corsAllowCredentials: true,
        }),
      /Invalid CORS_ALLOWED_ORIGINS/i
    );

    const credApp = buildTestApp({
      corsAllowedOrigins: ['https://portal.example.com'],
      corsAllowCredentials: true,
    });
    const { server, port } = await listenEphemeral(credApp);
    try {
      const okRes = await sendRawRequest(port, {
        headers: {
          Host: 'api.example.com',
          Origin: 'https://portal.example.com',
        },
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers['access-control-allow-origin'], 'https://portal.example.com');
      assert.notEqual(okRes.headers['access-control-allow-origin'], '*');
      assert.equal(okRes.headers['access-control-allow-credentials'], 'true');

      // Default app (Bearer token auth) does NOT emit wildcard or unnecessary Allow-Credentials
      const defaultApp = buildTestApp({
        corsAllowedOrigins: ['https://portal.example.com'],
      });
      const defaultSrv = await listenEphemeral(defaultApp);
      try {
        const defRes = await sendRawRequest(defaultSrv.port, {
          headers: { Host: 'api.example.com', Origin: 'https://portal.example.com' },
        });
        assert.equal(defRes.status, 200);
        assert.equal(defRes.headers['access-control-allow-origin'], 'https://portal.example.com');
        assert.equal(defRes.headers['access-control-allow-credentials'], undefined);
      } finally {
        await closeServer(defaultSrv.server);
      }
    } finally {
      await closeServer(server);
    }
  });

  it('14. Handles OPTIONS preflight requests properly for allowed and rejected origins', async () => {
    enableProductionEnv();
    const app = buildTestApp({
      corsAllowedOrigins: ['https://portal.example.com'],
    });
    const { server, port } = await listenEphemeral(app);
    try {
      const allowedPreflight = await sendRawRequest(port, {
        method: 'OPTIONS',
        path: '/api/accounts',
        headers: {
          Host: 'api.example.com',
          Origin: 'https://portal.example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'Authorization, Content-Type',
        },
      });
      assert.equal(allowedPreflight.status, 204);
      assert.equal(allowedPreflight.headers['access-control-allow-origin'], 'https://portal.example.com');
      assert.equal(allowedPreflight.headers['vary'], 'Origin');
      assert.ok(allowedPreflight.headers['access-control-allow-methods']?.includes('POST'));
      assert.ok(allowedPreflight.headers['access-control-allow-headers']?.includes('Authorization'));
      assert.equal(allowedPreflight.headers['access-control-max-age'], '600');

      const rejectedPreflight = await sendRawRequest(port, {
        method: 'OPTIONS',
        path: '/api/accounts',
        headers: {
          Host: 'api.example.com',
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(rejectedPreflight.status, 403);
      assertNoPermissiveCorsHeaders(rejectedPreflight.headers);
    } finally {
      await closeServer(server);
    }
  });

  it('15. Emits zero permissive CORS headers for any rejected origin and enforces strict tuple matching', async () => {
    // Direct unit check on originsMatchStrictly tuple equality
    const a = parseStrictOrigin('https://app.example.com')!;
    const b = parseStrictOrigin('https://app.example.com:443')!;
    const c = parseStrictOrigin('http://app.example.com')!;
    const d = parseStrictOrigin('https://app.example.com:8443')!;
    assert.equal(originsMatchStrictly(a, b), true);
    assert.equal(originsMatchStrictly(a, c), false);
    assert.equal(originsMatchStrictly(a, d), false);

    enableProductionEnv();
    const app = buildTestApp({
      corsAllowedOrigins: ['https://trusted.example.com'],
      corsAllowCredentials: true,
    });
    const { server, port } = await listenEphemeral(app);
    try {
      for (const method of ['GET', 'POST', 'OPTIONS']) {
        const res = await sendRawRequest(port, {
          method,
          path: '/api/health',
          headers: {
            Host: 'api.example.com',
            Origin: 'https://untrusted.example.com',
          },
        });
        assert.equal(res.status, 403);
        assert.equal(res.headers['vary'], 'Origin');
        assertNoPermissiveCorsHeaders(res.headers);
      }
    } finally {
      await closeServer(server);
    }
  });
});

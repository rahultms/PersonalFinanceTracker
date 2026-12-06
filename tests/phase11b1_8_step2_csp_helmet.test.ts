import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import express from 'express';
import { createApp } from '../backend/src/app.ts';
import {
  PERMISSIONS_POLICY_VALUE,
  buildHelmetOptions,
  createSecurityHeadersMiddleware,
  getCspDirectives,
  isProductionRuntime,
} from '../backend/src/config/security-headers.ts';
import { centralizedErrorHandler } from '../backend/src/middleware/error.middleware.ts';
import { mountProductionStaticAssets } from '../backend/src/server.ts';

interface RawHttpResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

const REPO_ROOT = path.resolve(process.cwd());
const FRONTEND_INDEX_PATH = path.join(REPO_ROOT, 'frontend', 'index.html');
const FRONTEND_THEME_INIT_PATH = path.join(REPO_ROOT, 'frontend', 'public', 'theme-init.js');
const DIST_CLIENT_DIR = path.join(REPO_ROOT, 'dist', 'client');
const DIST_INDEX_PATH = path.join(DIST_CLIENT_DIR, 'index.html');
const DIST_THEME_INIT_PATH = path.join(DIST_CLIENT_DIR, 'theme-init.js');

const EXPECTED_PRODUCTION_CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'script-src': ["'self'"],
  'script-src-attr': ["'none'"],
  'style-src': ["'self'"],
  'style-src-elem': ["'self'"],
  'style-src-attr': ["'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'form-action': ["'self'"],
  'frame-src': ["'none'"],
  'frame-ancestors': ["'none'"],
  'worker-src': ["'none'"],
  'media-src': ["'none'"],
  'upgrade-insecure-requests': [],
};

const EXPECTED_DEVELOPMENT_CSP_DIRECTIVES: Record<string, string[]> = {
  'default-src': ["'self'"],
  'base-uri': ["'self'"],
  'object-src': ["'none'"],
  'script-src': ["'self'", "'unsafe-inline'"],
  'script-src-attr': ["'none'"],
  'style-src': ["'self'"],
  'style-src-elem': ["'self'", "'unsafe-inline'"],
  'style-src-attr': ["'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'", 'ws:', 'wss:'],
  'form-action': ["'self'"],
  'frame-src': ["'none'"],
  'worker-src': ["'none'"],
  'media-src': ["'none'"],
};

const ENV_KEYS_TO_RESTORE = [
  'NODE_ENV',
  'AUTH_SECRET',
  'JWT_SECRET',
  'AUTH_COOKIE_SECURE',
  'COOKIE_SECURE',
  'CORS_ALLOWED_ORIGINS',
  'APP_URL',
  'DATABASE_SSL',
  'DATABASE_URL',
] as const;

const savedEnvSnapshot: Record<string, string | undefined> = {};
for (const key of ENV_KEYS_TO_RESTORE) {
  savedEnvSnapshot[key] = process.env[key];
}

function restoreEnv(): void {
  for (const key of ENV_KEYS_TO_RESTORE) {
    const original = savedEnvSnapshot[key];
    if (original === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  }
}

function configureProductionEnv(): void {
  process.env.NODE_ENV = 'production';
  process.env.AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  delete process.env.JWT_SECRET;
  delete process.env.AUTH_COOKIE_SECURE;
  delete process.env.COOKIE_SECURE;
}

function configureDevelopmentEnv(): void {
  process.env.NODE_ENV = 'development';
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
    body?: string;
  } = {}
): Promise<RawHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        method: options.method || 'GET',
        path: options.path || '/api/health/live',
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
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

function parseCspHeader(rawHeader: string | string[] | undefined): Map<string, string[]> {
  assert.equal(typeof rawHeader, 'string', 'Expected Content-Security-Policy header to be a string');
  const directives = new Map<string, string[]>();
  const segments = (rawHeader as string)
    .split(';')
    .map((segment) => segment.trim())
    .filter(Boolean);

  for (const segment of segments) {
    const tokens = segment.split(/\s+/).filter(Boolean);
    const name = tokens[0].toLowerCase();
    assert.equal(
      directives.has(name),
      false,
      `Duplicate CSP directive encountered: ${name}`
    );
    directives.set(name, tokens.slice(1));
  }
  return directives;
}

function assertExactCspMap(
  actual: Map<string, string[]>,
  expected: Record<string, string[]>
): void {
  const actualKeys = [...actual.keys()].sort();
  const expectedKeys = Object.keys(expected).sort();
  assert.deepEqual(actualKeys, expectedKeys, 'CSP directive names must match approved policy exactly');

  for (const [directive, expectedTokens] of Object.entries(expected)) {
    assert.deepEqual(
      actual.get(directive),
      expectedTokens,
      `CSP directive "${directive}" tokens mismatch`
    );
  }
}

function assertCommonSecurityHeaders(headers: http.IncomingHttpHeaders): void {
  assert.equal(headers['permissions-policy'], PERMISSIONS_POLICY_VALUE);
  assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.equal(headers['x-powered-by'], undefined);
  assert.equal(headers['cross-origin-embedder-policy'], undefined);
}

function assertProductionSecurityHeaders(headers: http.IncomingHttpHeaders): void {
  assertCommonSecurityHeaders(headers);
  const csp = parseCspHeader(headers['content-security-policy']);
  assertExactCspMap(csp, EXPECTED_PRODUCTION_CSP_DIRECTIVES);
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.equal(headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
}

function assertDevelopmentSecurityHeaders(headers: http.IncomingHttpHeaders): void {
  assertCommonSecurityHeaders(headers);
  const csp = parseCspHeader(headers['content-security-policy']);
  assertExactCspMap(csp, EXPECTED_DEVELOPMENT_CSP_DIRECTIVES);
  assert.equal(headers['x-frame-options'], undefined);
  assert.equal(headers['strict-transport-security'], undefined);
}

function createTempClientDistDir(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-h5-client-'));
  fs.mkdirSync(path.join(tmpDir, 'assets'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'index.html'),
    fs.readFileSync(FRONTEND_INDEX_PATH, 'utf8'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(tmpDir, 'theme-init.js'),
    fs.readFileSync(FRONTEND_THEME_INIT_PATH, 'utf8'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(tmpDir, 'assets', 'index-abc12345.js'),
    'console.log("asset");\n',
    'utf8'
  );
  return tmpDir;
}

function runThemeInitScript(options: {
  storedValue?: string | null;
  throwOnStorage?: boolean;
  prefersDark?: boolean;
  omitMatchMedia?: boolean;
}) {
  const scriptSource = fs.readFileSync(FRONTEND_THEME_INIT_PATH, 'utf8');
  const attributes = new Map<string, string>();
  const classes = new Set<string>(['pre-existing']);
  const style: Record<string, string> = {};
  let requestedStorageKey: string | null = null;
  let requestedMediaQuery: string | null = null;

  const sandboxWindow: Record<string, unknown> = {};
  if (!options.omitMatchMedia) {
    sandboxWindow.matchMedia = (query: string) => {
      requestedMediaQuery = query;
      return { matches: Boolean(options.prefersDark) };
    };
  }

  const sandbox = {
    window: sandboxWindow,
    localStorage: {
      getItem: (key: string) => {
        requestedStorageKey = key;
        if (options.throwOnStorage) {
          throw new Error('SecurityError: localStorage unavailable');
        }
        return options.storedValue ?? null;
      },
    },
    document: {
      documentElement: {
        setAttribute: (name: string, value: string) => {
          attributes.set(name, value);
        },
        classList: {
          add: (cls: string) => classes.add(cls),
          remove: (cls: string) => classes.delete(cls),
        },
        style,
      },
    },
  };

  vm.runInNewContext(scriptSource, sandbox, { filename: 'theme-init.js' });

  return {
    attributes,
    classes,
    style,
    requestedStorageKey,
    requestedMediaQuery,
  };
}

describe('Phase 11B.1.8 — Step 2: H-5 CSP, Helmet & External Theme Init Hardening', () => {
  afterEach(() => {
    restoreEnv();
  });

  it('1-5. Production emits exact approved CSP, no unsafe-inline/unsafe-eval in script-src, strict style directives, DENY frameguard, and HSTS', async () => {
    configureProductionEnv();

    const app = createApp({ isDbReady: () => true });
    const { server, port } = await listenEphemeral(app);

    try {
      const res = await sendRawRequest(port, { path: '/api/health/live' });
      assert.equal(res.status, 200);
      assertProductionSecurityHeaders(res.headers);

      const csp = parseCspHeader(res.headers['content-security-policy']);

      // Explicit negative assertions for script-src
      const scriptSrc = csp.get('script-src') ?? [];
      assert.deepEqual(scriptSrc, ["'self'"]);
      assert.equal(scriptSrc.includes("'unsafe-inline'"), false);
      assert.equal(scriptSrc.includes("'unsafe-eval'"), false);
      assert.equal(String(res.headers['content-security-policy']).includes('unsafe-eval'), false);

      // Explicit assertions for production style directives
      assert.deepEqual(csp.get('style-src'), ["'self'"]);
      assert.deepEqual(csp.get('style-src-elem'), ["'self'"]);
      assert.deepEqual(csp.get('style-src-attr'), ["'unsafe-inline'"]);
      assert.equal((csp.get('style-src') ?? []).includes("'unsafe-inline'"), false);
      assert.equal((csp.get('style-src-elem') ?? []).includes("'unsafe-inline'"), false);

      // Clickjacking & HSTS
      assert.deepEqual(csp.get('frame-ancestors'), ["'none'"]);
      assert.equal(res.headers['x-frame-options'], 'DENY');
      assert.equal(res.headers['strict-transport-security'], 'max-age=31536000; includeSubDomains');
      assert.deepEqual(csp.get('upgrade-insecure-requests'), []);
    } finally {
      await closeServer(server);
    }
  });

  it('6-8. Development emits Vite/HMR-compatible CSP without unsafe-eval, upgrade-insecure-requests, HSTS, X-Frame-Options, or frame-ancestors', async () => {
    configureDevelopmentEnv();

    const app = createApp({ isDbReady: () => true });
    const { server, port } = await listenEphemeral(app);

    try {
      const res = await sendRawRequest(port, { path: '/api/health/live' });
      assert.equal(res.status, 200);
      assertDevelopmentSecurityHeaders(res.headers);

      const csp = parseCspHeader(res.headers['content-security-policy']);
      assert.deepEqual(csp.get('script-src'), ["'self'", "'unsafe-inline'"]);
      assert.deepEqual(csp.get('style-src'), ["'self'"]);
      assert.deepEqual(csp.get('style-src-elem'), ["'self'", "'unsafe-inline'"]);
      assert.deepEqual(csp.get('style-src-attr'), ["'unsafe-inline'"]);
      assert.deepEqual(csp.get('connect-src'), ["'self'", 'ws:', 'wss:']);
      assert.equal(String(res.headers['content-security-policy']).includes('unsafe-eval'), false);
      assert.equal(csp.has('upgrade-insecure-requests'), false);
      assert.equal(csp.has('frame-ancestors'), false);
      assert.equal(res.headers['x-frame-options'], undefined);
      assert.equal(res.headers['strict-transport-security'], undefined);
    } finally {
      await closeServer(server);
    }
  });

  it('9. Permissions-Policy, Referrer-Policy, nosniff, no X-Powered-By, and COEP disabled apply identically in production and development', async () => {
    assert.equal(
      PERMISSIONS_POLICY_VALUE,
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
    );
    assert.equal(buildHelmetOptions(true).crossOriginEmbedderPolicy, false);
    assert.equal(buildHelmetOptions(false).crossOriginEmbedderPolicy, false);
    assert.deepEqual(getCspDirectives(true), EXPECTED_PRODUCTION_CSP_DIRECTIVES);
    assert.deepEqual(getCspDirectives(false), EXPECTED_DEVELOPMENT_CSP_DIRECTIVES);

    for (const mode of ['development', 'production'] as const) {
      if (mode === 'production') {
        configureProductionEnv();
      } else {
        configureDevelopmentEnv();
      }
      const app = createApp({ isDbReady: () => true });
      const { server, port } = await listenEphemeral(app);
      try {
        const res = await sendRawRequest(port, { path: '/api/health/live' });
        assert.equal(res.status, 200);
        assertCommonSecurityHeaders(res.headers);
      } finally {
        await closeServer(server);
      }
    }
  });

  it('10. Runtime NODE_ENV toggling dynamically updates Helmet/CSP/HSTS/frameguard behavior without module reload', async () => {
    configureDevelopmentEnv();
    assert.equal(isProductionRuntime(process.env), false);
    const devApp = createApp({ isDbReady: () => true });

    configureProductionEnv();
    assert.equal(isProductionRuntime(process.env), true);
    const prodApp = createApp({ isDbReady: () => true });

    configureDevelopmentEnv();
    assert.equal(isProductionRuntime(process.env), false);
    const devAppAfterToggleBack = createApp({ isDbReady: () => true });

    const [devSrv, prodSrv, devSrv2] = await Promise.all([
      listenEphemeral(devApp),
      listenEphemeral(prodApp),
      listenEphemeral(devAppAfterToggleBack),
    ]);

    try {
      const [devRes, prodRes, devRes2] = await Promise.all([
        sendRawRequest(devSrv.port, { path: '/api/health/live' }),
        sendRawRequest(prodSrv.port, { path: '/api/health/live' }),
        sendRawRequest(devSrv2.port, { path: '/api/health/live' }),
      ]);

      assertDevelopmentSecurityHeaders(devRes.headers);
      assertProductionSecurityHeaders(prodRes.headers);
      assertDevelopmentSecurityHeaders(devRes2.headers);
    } finally {
      await Promise.all([
        closeServer(devSrv.server),
        closeServer(prodSrv.server),
        closeServer(devSrv2.server),
      ]);
    }
  });

  it('11. Production security headers exist consistently on HTML, SPA fallback, static assets, API responses, API 404, CORS 403, and centralized error responses', async () => {
    configureProductionEnv();
    const tmpClientDir = createTempClientDistDir();
    const app = createApp({ isDbReady: () => true });
    mountProductionStaticAssets(app, tmpClientDir);

    // Also test an explicit thrown 500 error routed through createSecurityHeadersMiddleware + centralizedErrorHandler
    const errorApp = express();
    errorApp.disable('x-powered-by');
    for (const mw of createSecurityHeadersMiddleware(process.env)) {
      errorApp.use(mw);
    }
    errorApp.get('/api/boom', () => {
      throw new Error('Simulated unhandled internal failure');
    });
    errorApp.use('/api', centralizedErrorHandler);

    const [mainSrv, errSrv] = await Promise.all([
      listenEphemeral(app),
      listenEphemeral(errorApp),
    ]);

    try {
      // 1) Root HTML
      const rootHtml = await sendRawRequest(mainSrv.port, { path: '/' });
      assert.equal(rootHtml.status, 200);
      assert.match(String(rootHtml.headers['content-type']), /text\/html/i);
      assertProductionSecurityHeaders(rootHtml.headers);

      // 2) Direct /index.html
      const indexHtml = await sendRawRequest(mainSrv.port, { path: '/index.html' });
      assert.equal(indexHtml.status, 200);
      assertProductionSecurityHeaders(indexHtml.headers);

      // 3) SPA fallback route
      const spaFallback = await sendRawRequest(mainSrv.port, { path: '/portfolio/holdings' });
      assert.equal(spaFallback.status, 200);
      assert.match(String(spaFallback.headers['content-type']), /text\/html/i);
      assertProductionSecurityHeaders(spaFallback.headers);

      // 4) External theme-init.js static asset
      const themeScript = await sendRawRequest(mainSrv.port, { path: '/theme-init.js' });
      assert.equal(themeScript.status, 200);
      assert.match(String(themeScript.headers['content-type']), /javascript/i);
      assert.match(themeScript.body, /pft-theme-preference/);
      assertProductionSecurityHeaders(themeScript.headers);

      // 5) Hashed static JS bundle
      const hashedAsset = await sendRawRequest(mainSrv.port, {
        path: '/assets/index-abc12345.js',
      });
      assert.equal(hashedAsset.status, 200);
      assertProductionSecurityHeaders(hashedAsset.headers);

      // 6) Missing static asset 404
      const missingAsset = await sendRawRequest(mainSrv.port, {
        path: '/assets/does-not-exist-123456.js',
      });
      assert.equal(missingAsset.status, 404);
      assertProductionSecurityHeaders(missingAsset.headers);

      // 7) API liveness response
      const healthRes = await sendRawRequest(mainSrv.port, { path: '/api/health/live' });
      assert.equal(healthRes.status, 200);
      assertProductionSecurityHeaders(healthRes.headers);

      // 8) Auth/CSRF endpoint remains compatible and carries full headers
      const csrfRes = await sendRawRequest(mainSrv.port, { path: '/api/auth/csrf' });
      assert.equal(csrfRes.status, 200);
      assertProductionSecurityHeaders(csrfRes.headers);
      const csrfJson = JSON.parse(csrfRes.body);
      assert.equal(csrfJson.success, true);
      assert.equal(typeof csrfJson.csrfToken, 'string');
      assert.ok(csrfJson.csrfToken.length >= 32);

      // 9) Unmatched API 404 response
      const api404 = await sendRawRequest(mainSrv.port, { path: '/api/nonexistent-endpoint' });
      assert.equal(api404.status, 404);
      assertProductionSecurityHeaders(api404.headers);

      // 10) CORS 403 rejection
      const cors403 = await sendRawRequest(mainSrv.port, {
        path: '/api/health/live',
        headers: { Origin: 'https://untrusted.example.com' },
      });
      assert.equal(cors403.status, 403);
      assertProductionSecurityHeaders(cors403.headers);

      // 11) Centralized error handler via malformed JSON payload
      const malformedJson = await sendRawRequest(mainSrv.port, {
        method: 'POST',
        path: '/api/auth/login',
        headers: { 'Content-Type': 'application/json' },
        body: '{"broken":',
      });
      assert.equal(malformedJson.status, 400);
      assertProductionSecurityHeaders(malformedJson.headers);

      // 12) Centralized error handler via thrown 500 error
      const error500 = await sendRawRequest(errSrv.port, { path: '/api/boom' });
      assert.equal(error500.status, 500);
      assertProductionSecurityHeaders(error500.headers);
    } finally {
      await Promise.all([closeServer(mainSrv.server), closeServer(errSrv.server)]);
      fs.rmSync(tmpClientDir, { recursive: true, force: true });
    }
  });

  it('12-13. frontend/index.html has zero inline scripts and loads /theme-init.js synchronously in <head>', () => {
    const html = fs.readFileSync(FRONTEND_INDEX_PATH, 'utf8');

    // Inspect every <script ...>...</script> tag in the document
    const scriptMatches = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length >= 2, 'Expected /theme-init.js and module entry script tags');

    for (const [fullTag, attrs, inlineBody] of scriptMatches) {
      assert.equal(
        inlineBody.trim(),
        '',
        `Inline JavaScript is forbidden in frontend/index.html; found: ${fullTag}`
      );
      assert.match(attrs, /\bsrc\s*=\s*["'][^"']+["']/i, `Script tag must have src: ${fullTag}`);
    }

    assert.equal(html.includes('pft-theme-preference'), false);

    // Ensure <script src="/theme-init.js"></script> appears inside <head> synchronously (no async/defer)
    const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
    assert.ok(headMatch, 'Expected <head> section in frontend/index.html');
    const headContent = headMatch[1];

    const themeTagMatch = headContent.match(/<script\b([^>]*src=["']\/theme-init\.js["'][^>]*)><\/script>/i);
    assert.ok(themeTagMatch, 'Expected <script src="/theme-init.js"></script> in <head>');
    const themeTagAttrs = themeTagMatch[1];
    assert.equal(/\basync\b/i.test(themeTagAttrs), false, 'theme-init.js must not use async');
    assert.equal(/\bdefer\b/i.test(themeTagAttrs), false, 'theme-init.js must not use defer');
    assert.equal(/\btype\s*=\s*["']module["']/i.test(themeTagAttrs), false, 'theme-init.js must load synchronously');
  });

  it('14. frontend/public/theme-init.js preserves pft-theme-preference, dark/light/system, matchMedia, attributes, classes, colorScheme, and error fallback', () => {
    // Explicit dark preference overrides OS light
    const darkRes = runThemeInitScript({ storedValue: 'dark', prefersDark: false });
    assert.equal(darkRes.requestedStorageKey, 'pft-theme-preference');
    assert.equal(darkRes.attributes.get('data-theme'), 'dark');
    assert.equal(darkRes.attributes.get('data-theme-preference'), 'dark');
    assert.equal(darkRes.classes.has('dark'), true);
    assert.equal(darkRes.classes.has('light'), false);
    assert.equal(darkRes.classes.has('pre-existing'), true);
    assert.equal(darkRes.style.colorScheme, 'dark');

    // Explicit light preference overrides OS dark
    const lightRes = runThemeInitScript({ storedValue: 'light', prefersDark: true });
    assert.equal(lightRes.attributes.get('data-theme'), 'light');
    assert.equal(lightRes.attributes.get('data-theme-preference'), 'light');
    assert.equal(lightRes.classes.has('light'), true);
    assert.equal(lightRes.classes.has('dark'), false);
    assert.equal(lightRes.style.colorScheme, 'light');

    // System preference follows OS dark
    const sysDarkRes = runThemeInitScript({ storedValue: 'system', prefersDark: true });
    assert.equal(sysDarkRes.requestedMediaQuery, '(prefers-color-scheme: dark)');
    assert.equal(sysDarkRes.attributes.get('data-theme'), 'dark');
    assert.equal(sysDarkRes.attributes.get('data-theme-preference'), 'system');
    assert.equal(sysDarkRes.classes.has('dark'), true);
    assert.equal(sysDarkRes.classes.has('light'), false);
    assert.equal(sysDarkRes.style.colorScheme, 'dark');

    // System preference follows OS light
    const sysLightRes = runThemeInitScript({ storedValue: 'system', prefersDark: false });
    assert.equal(sysLightRes.requestedMediaQuery, '(prefers-color-scheme: dark)');
    assert.equal(sysLightRes.attributes.get('data-theme'), 'light');
    assert.equal(sysLightRes.attributes.get('data-theme-preference'), 'system');
    assert.equal(sysLightRes.classes.has('light'), true);
    assert.equal(sysLightRes.classes.has('dark'), false);
    assert.equal(sysLightRes.style.colorScheme, 'light');

    // Invalid or absent stored preference defaults to 'system'
    const invalidRes = runThemeInitScript({ storedValue: 'invalid-theme', prefersDark: true });
    assert.equal(invalidRes.attributes.get('data-theme'), 'dark');
    assert.equal(invalidRes.attributes.get('data-theme-preference'), 'system');

    // Missing matchMedia degrades cleanly to light
    const noMatchMediaRes = runThemeInitScript({ storedValue: null, omitMatchMedia: true });
    assert.equal(noMatchMediaRes.attributes.get('data-theme'), 'light');
    assert.equal(noMatchMediaRes.attributes.get('data-theme-preference'), 'system');
    assert.equal(noMatchMediaRes.classes.has('light'), true);
    assert.equal(noMatchMediaRes.style.colorScheme, 'light');

    // Restricted storage (SecurityError) falls back to dark without throwing
    const errorFallbackRes = runThemeInitScript({ throwOnStorage: true });
    assert.equal(errorFallbackRes.attributes.get('data-theme'), 'dark');
    assert.equal(errorFallbackRes.classes.has('dark'), true);
    assert.equal(errorFallbackRes.style.colorScheme, 'dark');
  });

  it('15. Production build output includes dist/client/theme-init.js and dist/client/index.html with no inline scripts', () => {
    assert.equal(
      fs.existsSync(DIST_THEME_INIT_PATH),
      true,
      'Expected dist/client/theme-init.js to exist after production build'
    );
    assert.equal(
      fs.existsSync(DIST_INDEX_PATH),
      true,
      'Expected dist/client/index.html to exist after production build'
    );

    const srcTheme = fs.readFileSync(FRONTEND_THEME_INIT_PATH, 'utf8');
    const distTheme = fs.readFileSync(DIST_THEME_INIT_PATH, 'utf8');
    assert.equal(distTheme, srcTheme, 'dist/client/theme-init.js must match frontend/public/theme-init.js');

    const distHtml = fs.readFileSync(DIST_INDEX_PATH, 'utf8');
    const scriptMatches = [...distHtml.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length >= 2, 'Expected theme-init.js and bundled Vite module script in dist/client/index.html');

    for (const [fullTag, attrs, inlineBody] of scriptMatches) {
      assert.equal(
        inlineBody.trim(),
        '',
        `Built dist/client/index.html must not contain inline scripts; found: ${fullTag}`
      );
      assert.match(attrs, /\bsrc\s*=\s*["'][^"']+["']/i);
    }

    const headMatch = distHtml.match(/<head>([\s\S]*?)<\/head>/i);
    assert.ok(headMatch, 'Expected <head> in dist/client/index.html');
    const themeTagMatch = headMatch[1].match(/<script\b([^>]*src=["']\/theme-init\.js["'][^>]*)><\/script>/i);
    assert.ok(themeTagMatch, 'Expected <script src="/theme-init.js"></script> in built <head>');
    assert.equal(/\basync\b/i.test(themeTagMatch[1]), false);
    assert.equal(/\bdefer\b/i.test(themeTagMatch[1]), false);
  });
});

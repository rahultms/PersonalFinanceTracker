import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer as createViteServer, type ViteDevServer } from 'vite';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase11b1_8_step3b_test_jwt_secret_minimum_64_characters_12345';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';

import { createApp } from '../backend/src/app.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { AuthScreen } from '../frontend/src/features/auth/pages/AuthScreen.tsx';
import { AuthProvider, executeDemoLoginSession } from '../frontend/src/context/AuthContext.tsx';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import {
  api,
  clearInMemoryCsrfToken,
  getInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';
import {
  getSafeErrorMessage,
  isDemoLoginEnabled,
  isDevelopmentBuild,
  isProductionBuild,
  type RuntimeBuildEnv,
} from '../frontend/src/utils/runtimeEnv.ts';

const REPO_ROOT = process.cwd();
const VITE_CONFIG_PATH = path.resolve(REPO_ROOT, 'vite.config.ts');

async function createIsolatedViteModuleLoader(mode: 'development' | 'production'): Promise<ViteDevServer> {
  return createViteServer({
    configFile: VITE_CONFIG_PATH,
    mode,
    logLevel: 'silent',
    server: {
      middlewareMode: true,
      hmr: false,
      watch: null,
    },
    appType: 'custom',
  });
}

describe('Phase 11B.1.8 — Step 3B / 3B.1: H-6.1 Production Demo Login Safety', () => {
  let server: http.Server;
  let baseUrl: string;
  let originalFetch: typeof fetch;
  let originalWindow: unknown;
  let cookieJar: Map<string, string>;
  let devVite: ViteDevServer;
  let prodVite: ViteDevServer;

  const uniqueEmail = (prefix: string) =>
    `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}@example.com`;

  function installLiveBrowserFetch() {
    cookieJar = new Map();
    (globalThis as any).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (!url.startsWith('/api/')) {
        return originalFetch(input, init);
      }

      const forwardedHeaders: Record<string, string> = {
        ...(init?.headers && !(init.headers instanceof Headers) && !Array.isArray(init.headers)
          ? (init.headers as Record<string, string>)
          : {}),
        Origin: baseUrl,
      };
      if (init?.credentials === 'include' && cookieJar.size > 0) {
        forwardedHeaders.Cookie = Array.from(cookieJar.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; ');
      }

      const res = await originalFetch(`${baseUrl}${url}`, {
        ...init,
        headers: forwardedHeaders,
      });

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
    }) as typeof fetch;
  }

  before(async () => {
    await runMigrations();
    const app = createApp({ isDbReady: () => true });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    originalFetch = globalThis.fetch;
    originalWindow = (globalThis as any).window;

    devVite = await createIsolatedViteModuleLoader('development');
    prodVite = await createIsolatedViteModuleLoader('production');
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;

    await devVite?.close();
    await prodVite?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    resetAllRateLimiters();
    clearInMemoryCsrfToken();
    installLiveBrowserFetch();
  });

  afterEach(() => {
    clearInMemoryCsrfToken();
  });

  it('1. Pure runtimeEnv helper enables Demo Login strictly in development and fails closed on production, missing, or ambiguous metadata', () => {
    const devEnv: RuntimeBuildEnv = { DEV: true, PROD: false, MODE: 'development' };
    assert.equal(isDevelopmentBuild(devEnv), true);
    assert.equal(isProductionBuild(devEnv), false);
    assert.equal(isDemoLoginEnabled(devEnv), true);

    const failClosedCases: Array<RuntimeBuildEnv | undefined> = [
      { DEV: false, PROD: true, MODE: 'production' },
      undefined,
      {},
      { DEV: true },
      { PROD: false },
      { DEV: true, PROD: true, MODE: 'development' },
      { DEV: true, PROD: false, MODE: 'production' },
      { DEV: true, PROD: false, MODE: 'staging' },
      { DEV: true, PROD: false, MODE: '' },
      { DEV: false, PROD: false, MODE: 'development' },
    ];

    for (const envCase of failClosedCases) {
      assert.equal(
        isDevelopmentBuild(envCase),
        false,
        `isDevelopmentBuild must fail closed for ${JSON.stringify(envCase)}`
      );
      assert.equal(
        isProductionBuild(envCase),
        true,
        `isProductionBuild must fail closed for ${JSON.stringify(envCase)}`
      );
      assert.equal(
        isDemoLoginEnabled(envCase),
        false,
        `isDemoLoginEnabled must fail closed for ${JSON.stringify(envCase)}`
      );
    }
  });

  it('2. AuthScreen hides Demo Login via the real fail-closed execution path (missing Vite env & Vite production mode)', async () => {
    // 2a. Direct Node execution where import.meta.env is absent (fails closed)
    const failClosedHtml = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(AuthProvider, null, React.createElement(AuthScreen))
      )
    );
    assert.equal(failClosedHtml.includes('Demo Login'), false);
    assert.equal(failClosedHtml.includes('Instant Evaluation'), false);
    assert.equal(failClosedHtml.includes('Try with realistic demo data'), false);
    assert.ok(failClosedHtml.includes('Sign In to Tracker'));

    // 2b. Real Vite production mode module graph (import.meta.env = { DEV: false, PROD: true, MODE: 'production' })
    const [prodAuthScreenMod, prodAuthCtxMod, prodToastMod] = await Promise.all([
      prodVite.ssrLoadModule('/src/features/auth/pages/AuthScreen.tsx'),
      prodVite.ssrLoadModule('/src/context/AuthContext.tsx'),
      prodVite.ssrLoadModule('/src/components/common/Toast.tsx'),
    ]);

    const prodHtml = renderToStaticMarkup(
      React.createElement(
        prodToastMod.ToastProvider,
        null,
        React.createElement(
          prodAuthCtxMod.AuthProvider,
          null,
          React.createElement(prodAuthScreenMod.AuthScreen)
        )
      )
    );
    assert.equal(prodHtml.includes('Demo Login'), false, 'Production Vite mode must hide Demo Login');
    assert.equal(
      prodHtml.includes('Instant Evaluation'),
      false,
      'Production Vite mode must hide Instant Evaluation banner'
    );
    assert.equal(
      prodHtml.includes('Try with realistic demo data'),
      false,
      'Production Vite mode must hide demo callout copy'
    );
    assert.ok(prodHtml.includes('Sign In to Tracker'));
  });

  it('3. AuthScreen renders Demo Login in real Vite development mode without any production override props', async () => {
    const [devAuthScreenMod, devAuthCtxMod, devToastMod] = await Promise.all([
      devVite.ssrLoadModule('/src/features/auth/pages/AuthScreen.tsx'),
      devVite.ssrLoadModule('/src/context/AuthContext.tsx'),
      devVite.ssrLoadModule('/src/components/common/Toast.tsx'),
    ]);

    const devHtml = renderToStaticMarkup(
      React.createElement(
        devToastMod.ToastProvider,
        null,
        React.createElement(
          devAuthCtxMod.AuthProvider,
          null,
          React.createElement(devAuthScreenMod.AuthScreen)
        )
      )
    );
    assert.ok(devHtml.includes('Demo Login'), 'Development Vite mode must render Demo Login button');
    assert.ok(
      devHtml.includes('Instant Evaluation'),
      'Development Vite mode must render Instant Evaluation banner'
    );
    assert.ok(devHtml.includes('Sign In to Tracker'), 'Normal login button must remain rendered');
  });

  it('4. Disabled executeDemoLoginSession (fail-closed Node & Vite production mode) makes zero network calls', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Network should never be called when demo login is disabled');
    }) as typeof fetch;

    // Direct fail-closed call (no arguments, no override)
    await assert.rejects(
      () => executeDemoLoginSession(),
      (err: unknown) =>
        err instanceof Error && err.message === getSafeErrorMessage('demo_disabled')
    );

    // Vite production-mode call (no arguments, no override)
    const prodAuthCtxMod = await prodVite.ssrLoadModule('/src/context/AuthContext.tsx');
    await assert.rejects(
      () => prodAuthCtxMod.executeDemoLoginSession(),
      (err: unknown) =>
        err instanceof Error && err.message === getSafeErrorMessage('demo_disabled')
    );

    assert.equal(fetchCalls, 0, 'Disabled demo login must make zero network calls');
  });

  it('5. Backend demo-disabled response (403/404) surfaces fixed safe demo_disabled error without leaking raw server text', async () => {
    const devAuthCtxMod = await devVite.ssrLoadModule('/src/context/AuthContext.tsx');
    const devApiMod = await devVite.ssrLoadModule('/src/services/api.ts');

    for (const status of [403, 404]) {
      devApiMod.clearInMemoryCsrfToken();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'anon.test_token', scope: 'anonymous' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/seed/demo') {
          return new Response(
            JSON.stringify({
              success: false,
              error: 'Internal backend detail: Demo seeding endpoints are disabled in production.',
            }),
            { status, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await assert.rejects(
        () => devAuthCtxMod.executeDemoLoginSession(),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message, getSafeErrorMessage('demo_disabled'));
          assert.equal(err.message.includes('Internal backend detail'), false);
          return true;
        }
      );
    }
  });

  it('6. Unexpected or malformed demo API responses fail safely with demo_failed and clear stray CSRF state', async () => {
    const devAuthCtxMod = await devVite.ssrLoadModule('/src/context/AuthContext.tsx');
    const devApiMod = await devVite.ssrLoadModule('/src/services/api.ts');

    const malformedPayloads: unknown[] = [
      { seeded: true, email: 'demo@financetracker.dev' },
      null,
      {},
      { user: null, csrfToken: 'sess.stray_token' },
      { user: { id: 'u1' }, csrfToken: 'sess.stray_token' },
      { user: { id: '', name: 'Demo', email: 'demo@financetracker.dev' }, csrfToken: 'sess.stray_token' },
      {
        user: {
          id: 'u1',
          name: 'Demo User',
          email: 'demo@financetracker.dev',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
        },
      },
    ];

    for (const dataPayload of malformedPayloads) {
      devApiMod.clearInMemoryCsrfToken();
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/auth/csrf') {
          return new Response(
            JSON.stringify({ success: true, csrfToken: 'anon.valid_token', scope: 'anonymous' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/seed/demo') {
          return new Response(JSON.stringify({ success: true, data: dataPayload }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await assert.rejects(
        () => devAuthCtxMod.executeDemoLoginSession(),
        (err: unknown) =>
          err instanceof Error && err.message === getSafeErrorMessage('demo_failed'),
        `Malformed payload should fail safely: ${JSON.stringify(dataPayload)}`
      );

      assert.equal(
        devApiMod.getInMemoryCsrfToken(),
        null,
        'Malformed demo response must clear any stray CSRF token in memory'
      );
    }

    // 500 Internal Server Error maps to fixed demo_failed without leaking raw text
    devApiMod.clearInMemoryCsrfToken();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/auth/csrf') {
        return new Response(
          JSON.stringify({ success: true, csrfToken: 'anon.valid_token', scope: 'anonymous' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === '/api/seed/demo') {
        return new Response(
          JSON.stringify({ success: false, error: 'SQL syntax error near secret_table' }),
          { status: 500, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await assert.rejects(
      () => devAuthCtxMod.executeDemoLoginSession(),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, getSafeErrorMessage('demo_failed'));
        assert.equal(err.message.includes('SQL'), false);
        return true;
      }
    );
  });

  it('7. Valid development demo login succeeds against live backend and preserves normal register/login flows', async () => {
    const devAuthCtxMod = await devVite.ssrLoadModule('/src/context/AuthContext.tsx');
    const devApiMod = await devVite.ssrLoadModule('/src/services/api.ts');
    devApiMod.clearInMemoryCsrfToken();

    const origNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const demoUser = await devAuthCtxMod.executeDemoLoginSession();
      assert.ok(demoUser.id.length > 0);
      assert.ok(demoUser.email.length > 0);
      assert.equal(devApiMod.getInMemoryCsrfScope(), 'authenticated');
      assert.ok(devApiMod.getInMemoryCsrfToken()?.startsWith('sess.'));

      await devApiMod.api.auth.logout();
      assert.equal(devApiMod.getInMemoryCsrfToken(), null);

      // Confirm normal registration and login via standard frontend API remain unchanged
      clearInMemoryCsrfToken();
      const email = uniqueEmail('step3b1_normal_auth');
      const password = 'NormalStrongPassword123!';

      const regRes = await api.auth.register({
        name: 'Standard User',
        email,
        password,
        currency: 'INR',
      });
      assert.equal(regRes.user.email, email);
      assert.ok(regRes.csrfToken.startsWith('sess.'));

      await api.auth.logout();
      assert.equal(getInMemoryCsrfToken(), null);

      const loginRes = await api.auth.login({ email, password });
      assert.equal(loginRes.user.email, email);
      assert.ok(loginRes.csrfToken.startsWith('sess.'));
    } finally {
      process.env.NODE_ENV = origNodeEnv;
    }
  });

  it('8. Built production client bundle excludes demo credentials and eliminates Demo Login UI copy', () => {
    const assetsDir = path.resolve(REPO_ROOT, 'dist', 'client', 'assets');
    assert.equal(fs.existsSync(assetsDir), true, 'Expected dist/client/assets to exist after build');

    const jsFiles = fs.readdirSync(assetsDir).filter((file) => file.endsWith('.js'));
    assert.ok(jsFiles.length > 0, 'Expected at least one built client JS bundle');

    const combinedBundle = jsFiles
      .map((file) => fs.readFileSync(path.join(assetsDir, file), 'utf8'))
      .join('\n');

    // Demo credentials / passwords must be absent
    assert.equal(
      combinedBundle.includes('demo@financetracker.dev'),
      false,
      'Production bundle must not contain demo email credentials'
    );
    assert.equal(
      combinedBundle.includes('demo@example.local'),
      false,
      'Production bundle must not contain investment demo email credentials'
    );
    assert.equal(
      combinedBundle.includes('Demo123!'),
      false,
      'Production bundle must not contain legacy demo passwords'
    );

    // Demo Login UI copy must be completely eliminated from the production bundle
    assert.equal(
      combinedBundle.includes('Demo Login'),
      false,
      'Production bundle must not contain "Demo Login" UI text'
    );
    assert.equal(
      combinedBundle.includes('Instant Evaluation'),
      false,
      'Production bundle must not contain "Instant Evaluation" banner text'
    );
    assert.equal(
      combinedBundle.includes('Try with realistic demo data'),
      false,
      'Production bundle must not contain "Try with realistic demo data" text'
    );
  });
});

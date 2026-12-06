import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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
  getInMemoryCsrfScope,
  getInMemoryCsrfToken,
} from '../frontend/src/services/api.ts';
import {
  getSafeErrorMessage,
  isDemoLoginEnabled,
  type RuntimeBuildEnv,
} from '../frontend/src/utils/runtimeEnv.ts';

const DEV_BUILD_ENV: RuntimeBuildEnv = { DEV: true, PROD: false, MODE: 'development' };
const PROD_BUILD_ENV: RuntimeBuildEnv = { DEV: false, PROD: true, MODE: 'production' };

function renderAuthScreen(buildEnv?: RuntimeBuildEnv): string {
  return renderToStaticMarkup(
    React.createElement(
      ToastProvider,
      null,
      React.createElement(
        AuthProvider,
        null,
        React.createElement(AuthScreen, buildEnv !== undefined ? { buildEnv } : null)
      )
    )
  );
}

describe('Phase 11B.1.8 — Step 3B: H-6.1 Production Demo Login Safety', () => {
  let server: http.Server;
  let baseUrl: string;
  let originalFetch: typeof fetch;
  let originalWindow: unknown;
  let cookieJar: Map<string, string>;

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
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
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

  it('1. Demo Login UI is visible only in development builds', () => {
    assert.equal(isDemoLoginEnabled(DEV_BUILD_ENV), true);

    const devHtml = renderAuthScreen(DEV_BUILD_ENV);
    assert.ok(devHtml.includes('Demo Login'), 'Development build must render Demo Login button');
    assert.ok(
      devHtml.includes('Instant Evaluation'),
      'Development build must render Instant Evaluation banner'
    );
    assert.ok(devHtml.includes('Sign In to Tracker'), 'Normal login button must remain rendered');
  });

  it('2. Demo Login UI is hidden in production builds', () => {
    assert.equal(isDemoLoginEnabled(PROD_BUILD_ENV), false);

    const prodHtml = renderAuthScreen(PROD_BUILD_ENV);
    assert.equal(prodHtml.includes('Demo Login'), false, 'Production build must hide Demo Login');
    assert.equal(
      prodHtml.includes('Instant Evaluation'),
      false,
      'Production build must hide Instant Evaluation banner'
    );
    assert.equal(
      prodHtml.includes('Try with realistic demo data'),
      false,
      'Production build must hide demo callout copy'
    );
    assert.ok(prodHtml.includes('Sign In to Tracker'), 'Production build must keep standard Sign In');
  });

  it('3. Demo Login UI fails closed and stays hidden when environment metadata is missing or ambiguous', () => {
    const failClosedEnvs: Array<RuntimeBuildEnv | undefined> = [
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

    for (const envCase of failClosedEnvs) {
      assert.equal(
        isDemoLoginEnabled(envCase),
        false,
        `Expected fail-closed false for env=${JSON.stringify(envCase)}`
      );
      const html = renderAuthScreen(envCase);
      assert.equal(
        html.includes('Demo Login'),
        false,
        `Demo Login must stay hidden for env=${JSON.stringify(envCase)}`
      );
      assert.equal(
        html.includes('Instant Evaluation'),
        false,
        `Instant Evaluation banner must stay hidden for env=${JSON.stringify(envCase)}`
      );
    }
  });

  it('4. executeDemoLoginSession refuses execution in production/ambiguous env without making network calls', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('Network should never be called when demo login is disabled');
    }) as typeof fetch;

    for (const disabledEnv of [PROD_BUILD_ENV, undefined, { DEV: true, PROD: true, MODE: 'development' }]) {
      await assert.rejects(
        () => executeDemoLoginSession({ buildEnv: disabledEnv }),
        (err: unknown) =>
          err instanceof Error && err.message === getSafeErrorMessage('demo_disabled')
      );
    }

    assert.equal(fetchCalls, 0, 'Disabled demo login must not invoke any network requests');
  });

  it('5. Backend demo-disabled response (403/404) surfaces fixed safe demo_disabled error without leaking raw server text', async () => {
    for (const status of [403, 404]) {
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
              error: 'Internal backend secret detail: Demo seeding endpoints are disabled in production.',
            }),
            { status, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await assert.rejects(
        () => executeDemoLoginSession({ buildEnv: DEV_BUILD_ENV }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.equal(err.message, getSafeErrorMessage('demo_disabled'));
          assert.equal(err.message.includes('Internal backend secret detail'), false);
          return true;
        }
      );
    }
  });

  it('6. Unexpected or malformed demo API responses fail safely with demo_failed and clear stray CSRF state', async () => {
    const malformedPayloads: unknown[] = [
      // Production non-session response shape (no user, no csrfToken)
      { seeded: true, email: 'demo@financetracker.dev' },
      null,
      {},
      { user: null, csrfToken: 'sess.stray_token' },
      { user: { id: 'u1' }, csrfToken: 'sess.stray_token' },
      { user: { id: '', name: 'Demo', email: 'demo@financetracker.dev' }, csrfToken: 'sess.stray_token' },
      // Valid user object but missing csrfToken
      { user: { id: 'u1', name: 'Demo User', email: 'demo@financetracker.dev', currency: 'INR', timezone: 'Asia/Kolkata' } },
    ];

    for (const dataPayload of malformedPayloads) {
      clearInMemoryCsrfToken();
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
        () => executeDemoLoginSession({ buildEnv: DEV_BUILD_ENV }),
        (err: unknown) =>
          err instanceof Error && err.message === getSafeErrorMessage('demo_failed'),
        `Malformed payload should fail safely: ${JSON.stringify(dataPayload)}`
      );

      assert.equal(
        getInMemoryCsrfToken(),
        null,
        'Malformed demo response must not leave an authenticated CSRF token in memory'
      );
    }

    // 500 Internal Server Error also maps to fixed demo_failed without leaking raw message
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
      () => executeDemoLoginSession({ buildEnv: DEV_BUILD_ENV }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, getSafeErrorMessage('demo_failed'));
        assert.equal(err.message.includes('SQL'), false);
        return true;
      }
    );
  });

  it('7. Valid development demo login succeeds against live backend and preserves normal register/login flows', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const demoUser = await executeDemoLoginSession({ buildEnv: DEV_BUILD_ENV });
      assert.ok(demoUser.id.length > 0);
      assert.ok(demoUser.email.length > 0);
      assert.equal(getInMemoryCsrfScope(), 'authenticated');
      assert.ok(getInMemoryCsrfToken()?.startsWith('sess.'));

      // Logout demo user and confirm normal registration + login remain unchanged
      await api.auth.logout();
      assert.equal(getInMemoryCsrfToken(), null);

      const email = uniqueEmail('step3b_normal_auth');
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

      const loginRes = await api.auth.login({ email, password });
      assert.equal(loginRes.user.email, email);
      assert.ok(loginRes.csrfToken.startsWith('sess.'));
    } finally {
      process.env.NODE_ENV = origNodeEnv;
    }
  });

  it('8. Built production client bundle contains zero demo credentials and folds Demo Login out', () => {
    const assetsDir = path.resolve(process.cwd(), 'dist', 'client', 'assets');
    assert.equal(fs.existsSync(assetsDir), true, 'Expected dist/client/assets to exist after build');

    const jsFiles = fs.readdirSync(assetsDir).filter((file) => file.endsWith('.js'));
    assert.ok(jsFiles.length > 0, 'Expected at least one built client JS bundle');

    const combinedBundle = jsFiles
      .map((file) => fs.readFileSync(path.join(assetsDir, file), 'utf8'))
      .join('\n');

    assert.equal(
      combinedBundle.includes('demo@financetracker.dev'),
      false,
      'Production bundle must never contain demo email credentials'
    );
    assert.equal(
      combinedBundle.includes('demo@example.local'),
      false,
      'Production bundle must never contain investment demo email credentials'
    );
    assert.equal(
      combinedBundle.includes('Demo123!'),
      false,
      'Production bundle must never contain legacy demo passwords'
    );
  });
});

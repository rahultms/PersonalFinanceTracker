import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { env } from '../backend/src/config/env.ts';
import { createApp } from '../backend/src/app.ts';
import {
  startServer,
  mountProductionStaticAssets,
  isHashedStaticAsset,
  HASHED_ASSET_CACHE_CONTROL,
  INDEX_HTML_CACHE_CONTROL,
  DEFAULT_STATIC_ASSET_CACHE_CONTROL,
} from '../backend/src/server.ts';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to resolve ephemeral port')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function rawHttpGet(
  port: number,
  rawPath: string
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: rawPath,
        method: 'GET',
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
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

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath));
    } else {
      results.push(fullPath);
    }
  }
  return results;
}

async function waitForHealth(port: number, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await rawHttpGet(port, '/api/health');
      if (res.status === 200) {
        return;
      }
      lastError = new Error(`Health status ${res.status}: ${res.body}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for server health on port ${port}: ${String(lastError)}`);
}

async function stopChildProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.killed) {
    return;
  }
  await new Promise<void>((resolve) => {
    const forceTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      resolve();
    }, 5000);
    forceTimer.unref();

    child.once('exit', () => {
      clearTimeout(forceTimer);
      resolve();
    });

    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(forceTimer);
      resolve();
    }
  });
}

describe('Phase 11B.1.7 Step 2 — Build Artifact Isolation, Static Caching & Lazy Vite Loading', () => {
  test('env paths isolate frontend client build output from backend server build output', () => {
    const expectedClientDir = path.resolve(process.cwd(), 'dist', 'client');
    const expectedServerDir = path.resolve(process.cwd(), 'dist', 'server');

    assert.equal(env.clientDistPath, expectedClientDir);
    assert.equal(env.serverDistPath, expectedServerDir);
    assert.equal(env.distPath, expectedClientDir);

    const relativeServerFromClient = path.relative(env.clientDistPath, env.serverDistPath);
    assert.ok(
      relativeServerFromClient.startsWith('..'),
      'serverDistPath must reside strictly outside clientDistPath'
    );
  });

  test('isHashedStaticAsset classifies hashed Vite assets vs index.html and non-hashed files', () => {
    assert.equal(isHashedStaticAsset('assets/index-CdP_gBjh.js'), true);
    assert.equal(isHashedStaticAsset('assets/index-Bilsqqbo.css'), true);
    assert.equal(isHashedStaticAsset('assets/chunk-1234abcd.woff2'), true);

    assert.equal(isHashedStaticAsset('index.html'), false);
    assert.equal(isHashedStaticAsset('robots.txt'), false);
    assert.equal(isHashedStaticAsset('favicon.ico'), false);
    assert.equal(isHashedStaticAsset('assets/logo.svg'), false);
  });

  test('production static middleware isolates client files, enforces Cache-Control policies, and protects API routes', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step2-static-'));
    const clientDir = path.join(tmpRoot, 'client');
    const assetsDir = path.join(clientDir, 'assets');
    const serverDir = path.join(tmpRoot, 'server');

    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(serverDir, { recursive: true });

    const htmlFixture = '<!doctype html><html><body><div id="root">SPA</div></body></html>';
    const jsFixture = 'console.log("frontend-bundle");';
    const robotsFixture = 'User-agent: *\nDisallow:\n';
    const backendSecretMarker = 'INTERNAL_BACKEND_BUNDLE_MARKER_DO_NOT_SERVE';

    fs.writeFileSync(path.join(clientDir, 'index.html'), htmlFixture, 'utf8');
    fs.writeFileSync(path.join(assetsDir, 'index-AbCd1234.js'), jsFixture, 'utf8');
    fs.writeFileSync(path.join(clientDir, 'robots.txt'), robotsFixture, 'utf8');
    fs.writeFileSync(path.join(serverDir, 'server.cjs'), `// ${backendSecretMarker}`, 'utf8');
    fs.writeFileSync(
      path.join(serverDir, 'server.cjs.map'),
      JSON.stringify({ version: 3, sources: ['secret.ts'], mappings: 'AAAA' }),
      'utf8'
    );

    const app = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
      }),
    });
    mountProductionStaticAssets(app, clientDir);

    const port = await getFreePort();
    const server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(port, '127.0.0.1', () => resolve(srv));
      srv.once('error', reject);
    });

    try {
      // 1. Root index.html gets no-cache, no-store, must-revalidate
      const rootRes = await rawHttpGet(port, '/');
      assert.equal(rootRes.status, 200);
      assert.equal(rootRes.headers['cache-control'], INDEX_HTML_CACHE_CONTROL);
      assert.ok(rootRes.body.includes('<div id="root">SPA</div>'));

      // 2. Direct /index.html also gets no-cache, no-store, must-revalidate
      const indexRes = await rawHttpGet(port, '/index.html');
      assert.equal(indexRes.status, 200);
      assert.equal(indexRes.headers['cache-control'], INDEX_HTML_CACHE_CONTROL);

      // 3. Hashed frontend asset gets immutable 1-year caching
      const hashedRes = await rawHttpGet(port, '/assets/index-AbCd1234.js');
      assert.equal(hashedRes.status, 200);
      assert.equal(hashedRes.headers['cache-control'], HASHED_ASSET_CACHE_CONTROL);
      assert.equal(hashedRes.body, jsFixture);

      // 4. Non-hashed static file gets safe non-immutable cache policy
      const robotsRes = await rawHttpGet(port, '/robots.txt');
      assert.equal(robotsRes.status, 200);
      assert.equal(robotsRes.headers['cache-control'], DEFAULT_STATIC_ASSET_CACHE_CONTROL);
      assert.ok(!String(robotsRes.headers['cache-control']).includes('immutable'));

      // 5. SPA routes (including /assets page route and unknown routes) serve index.html with no-store
      for (const spaPath of ['/dashboard', '/assets', '/investments/holdings', '/unknown-spa-view']) {
        const spaRes = await rawHttpGet(port, spaPath);
        assert.equal(spaRes.status, 200, `Expected 200 for SPA route ${spaPath}`);
        assert.equal(spaRes.headers['cache-control'], INDEX_HTML_CACHE_CONTROL);
        assert.ok(spaRes.body.includes('<div id="root">SPA</div>'));
      }

      // 6. Probed backend artifacts and traversal attempts must NEVER expose backend JS or sourcemaps
      const blockedPaths = [
        '/server.cjs',
        '/server.cjs.map',
        '/server/server.cjs',
        '/server/server.cjs.map',
        '/../server/server.cjs',
        '/%2e%2e/server/server.cjs',
        '/%2e%2e/server/server.cjs.map',
        '/assets/../../server/server.cjs',
        '/assets/missing-AbCd1234.js',
      ];

      for (const blockedPath of blockedPaths) {
        const res = await rawHttpGet(port, blockedPath);
        assert.notEqual(res.status, 200, `Blocked path ${blockedPath} must not return 200`);
        assert.ok(
          !res.body.includes(backendSecretMarker),
          `Blocked path ${blockedPath} leaked backend bundle marker`
        );
        assert.ok(
          !res.body.includes('"mappings"'),
          `Blocked path ${blockedPath} leaked source map content`
        );
      }

      // 7. Unknown /api/* routes return JSON 404 (never SPA HTML) and no static immutable headers
      const api404Res = await rawHttpGet(port, '/api/does-not-exist-step2');
      assert.equal(api404Res.status, 404);
      assert.match(String(api404Res.headers['content-type'] || ''), /application\/json/i);
      assert.ok(!api404Res.body.includes('<div id="root">'));
      assert.ok(!String(api404Res.headers['cache-control'] || '').includes('immutable'));

      // 8. /api/health is unaffected by static asset caching
      const healthRes = await rawHttpGet(port, '/api/health');
      assert.equal(healthRes.status, 200);
      assert.match(String(healthRes.headers['content-type'] || ''), /application\/json/i);
      assert.ok(!String(healthRes.headers['cache-control'] || '').includes('immutable'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('server.ts does not statically import Vite and only lazy-loads Vite in development mode', async () => {
    const serverSource = fs.readFileSync(
      path.resolve(process.cwd(), 'backend/src/server.ts'),
      'utf8'
    );
    assert.ok(
      !/^\s*import\s+[^;]*from\s+['"]vite['"]/m.test(serverSource),
      'backend/src/server.ts must not contain a top-level static import of vite'
    );

    // 1. Production startup must NOT call loadViteFn
    const tmpClientDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step2-vite-prod-'));
    fs.writeFileSync(path.join(tmpClientDir, 'index.html'), '<html>prod</html>', 'utf8');

    let prodViteCalls = 0;
    const prodPort = await getFreePort();
    const prodServer = await startServer({
      port: prodPort,
      host: '127.0.0.1',
      isProduction: true,
      clientDistPath: tmpClientDir,
      startSipScheduler: false,
      registerSignalHandlers: false,
      initDbFn: async () => {},
      runMigrationsFn: async () => {},
      closeDbFn: async () => {},
      loadViteFn: async () => {
        prodViteCalls += 1;
        throw new Error('Vite must never be loaded in production');
      },
    });

    try {
      assert.equal(prodViteCalls, 0);
      const res = await rawHttpGet(prodPort, '/');
      assert.equal(res.status, 200);
      assert.equal(res.body, '<html>prod</html>');
    } finally {
      await new Promise<void>((resolve) => prodServer.close(() => resolve()));
      fs.rmSync(tmpClientDir, { recursive: true, force: true });
    }

    // 2. Development startup MUST invoke loadViteFn and mount Vite middleware
    let devViteCalls = 0;
    const devPort = await getFreePort();
    const devServer = await startServer({
      port: devPort,
      host: '127.0.0.1',
      isProduction: false,
      startSipScheduler: false,
      registerSignalHandlers: false,
      initDbFn: async () => {},
      runMigrationsFn: async () => {},
      closeDbFn: async () => {},
      loadViteFn: async () => {
        devViteCalls += 1;
        return {
          createServer: (async () => ({
            middlewares: ((req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => {
              if (req.url === '/__vite_dev_probe') {
                res.statusCode = 200;
                res.end('vite-middleware-active');
                return;
              }
              next();
            }) as any,
          })) as any,
        };
      },
    });

    try {
      assert.equal(devViteCalls, 1);
      const res = await rawHttpGet(devPort, '/__vite_dev_probe');
      assert.equal(res.status, 200);
      assert.equal(res.body, 'vite-middleware-active');
    } finally {
      await new Promise<void>((resolve) => devServer.close(() => resolve()));
    }
  });

  test('compiled production build (dist/server/server.cjs) isolates artifacts, sets cache headers, and keeps API/CSRF intact', async () => {
    const clientDir = path.resolve(process.cwd(), 'dist', 'client');
    const serverBundlePath = path.resolve(process.cwd(), 'dist', 'server', 'server.cjs');

    assert.ok(fs.existsSync(path.join(clientDir, 'index.html')), 'dist/client/index.html must exist');
    assert.ok(fs.existsSync(serverBundlePath), 'dist/server/server.cjs must exist');
    assert.ok(
      !fs.existsSync(path.resolve(process.cwd(), 'dist', 'server.cjs')),
      'Legacy dist/server.cjs must not exist at dist root'
    );
    assert.ok(
      !fs.existsSync(path.resolve(process.cwd(), 'dist', 'server.cjs.map')),
      'Legacy dist/server.cjs.map must not exist at dist root'
    );
    assert.ok(
      !fs.existsSync(`${serverBundlePath}.map`),
      'Production server source map must not be emitted'
    );

    const clientFiles = listFilesRecursive(clientDir).map((f) => path.relative(clientDir, f));
    assert.ok(
      !clientFiles.some((f) => f.endsWith('.cjs') || f.endsWith('.map')),
      `dist/client must never contain .cjs or .map files; found: ${clientFiles.join(', ')}`
    );

    const hashedJsFile = clientFiles.find((f) => /^assets\/index-[A-Za-z0-9_-]+\.js$/.test(f));
    const hashedCssFile = clientFiles.find((f) => /^assets\/index-[A-Za-z0-9_-]+\.css$/.test(f));
    assert.ok(hashedJsFile, 'Expected hashed frontend JS bundle in dist/client/assets/');
    assert.ok(hashedCssFile, 'Expected hashed frontend CSS bundle in dist/client/assets/');

    // Verify compiled server bundle contains no eager require("vite")
    const compiledServerCode = fs.readFileSync(serverBundlePath, 'utf8');
    assert.ok(
      !compiledServerCode.includes('require("vite")') && !compiledServerCode.includes("require('vite')"),
      'Compiled dist/server/server.cjs must not eagerly require("vite")'
    );

    // Boot the actual compiled production server in an isolated subprocess
    const port = await getFreePort();
    const tmpPgliteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-step2-prod-smoke-'));
    const child = spawn(process.execPath, [serverBundlePath], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        JWT_SECRET: 'prod-smoke-test-jwt-secret-key-at-least-32-chars-long',
        CSRF_SECRET: 'prod-smoke-test-csrf-secret-key-at-least-32-chars-long',
        CORS_ALLOWED_ORIGINS: 'https://finance.example.com',
        AUTH_COOKIE_SECURE: 'true',
        AUTH_COOKIE_SAMESITE: 'lax',
        ALLOW_EMBEDDED_DB_IN_PRODUCTION: 'true',
        PGLITE_DATA_DIR: tmpPgliteDir,
        SIP_SCHEDULER_ENABLED: 'false',
        ENABLE_DEMO_SEED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrLogs = '';
    child.stderr?.on('data', (chunk) => {
      stderrLogs += chunk.toString('utf8');
    });

    try {
      await waitForHealth(port, 20000);

      // GET / -> frontend index.html with no-store/no-cache
      const rootRes = await rawHttpGet(port, '/');
      assert.equal(rootRes.status, 200);
      assert.equal(rootRes.headers['cache-control'], INDEX_HTML_CACHE_CONTROL);
      assert.match(rootRes.body, /<!doctype html>/i);

      // GET /assets/<hashed>.js & .css -> immutable long-term cache
      const jsRes = await rawHttpGet(port, `/${hashedJsFile}`);
      assert.equal(jsRes.status, 200);
      assert.equal(jsRes.headers['cache-control'], HASHED_ASSET_CACHE_CONTROL);
      assert.match(String(jsRes.headers['content-type'] || ''), /javascript/i);

      const cssRes = await rawHttpGet(port, `/${hashedCssFile}`);
      assert.equal(cssRes.status, 200);
      assert.equal(cssRes.headers['cache-control'], HASHED_ASSET_CACHE_CONTROL);
      assert.match(String(cssRes.headers['content-type'] || ''), /text\/css/i);

      // Unknown SPA route -> index.html with no-store
      const spaRes = await rawHttpGet(port, '/investments/analytics');
      assert.equal(spaRes.status, 200);
      assert.equal(spaRes.headers['cache-control'], INDEX_HTML_CACHE_CONTROL);
      assert.match(spaRes.body, /<!doctype html>/i);

      // Backend bundle, sourcemaps, and traversal paths must never be exposed
      for (const probe of [
        '/server.cjs',
        '/server.cjs.map',
        '/server/server.cjs',
        '/server/server.cjs.map',
        '/../server/server.cjs',
        '/%2e%2e/server/server.cjs',
      ]) {
        const probeRes = await rawHttpGet(port, probe);
        assert.equal(probeRes.status, 404, `Expected 404 for ${probe}, got ${probeRes.status}`);
        assert.ok(!probeRes.body.includes('validateProductionSecurityEnv'));
        assert.ok(!probeRes.body.includes('startServer'));
      }

      // Unknown /api/* returns JSON 404, never HTML
      const api404 = await rawHttpGet(port, '/api/unknown-prod-route');
      assert.equal(api404.status, 404);
      assert.match(String(api404.headers['content-type'] || ''), /application\/json/i);
      const parsed404 = JSON.parse(api404.body);
      assert.equal(parsed404.success, false);

      // Phase 11B.1.6 CSRF bootstrap contract remains intact under compiled prod server
      const csrfRes = await rawHttpGet(port, '/api/auth/csrf');
      assert.equal(csrfRes.status, 200);
      assert.match(String(csrfRes.headers['cache-control'] || ''), /no-store/i);
      const parsedCsrf = JSON.parse(csrfRes.body);
      assert.equal(parsedCsrf.success, true);
      assert.equal(parsedCsrf.scope, 'anonymous');
      assert.ok(typeof parsedCsrf.csrfToken === 'string' && parsedCsrf.csrfToken.length > 0);
    } catch (err) {
      throw new Error(`${err instanceof Error ? err.message : String(err)}\n[prod stderr]: ${stderrLogs}`);
    } finally {
      await stopChildProcess(child);
      fs.rmSync(tmpPgliteDir, { recursive: true, force: true });
    }
  });
});

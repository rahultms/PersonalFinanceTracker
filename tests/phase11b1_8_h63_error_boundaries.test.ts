import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer as createViteServer, type ViteDevServer } from 'vite';

import {
  RootErrorBoundary,
  type RootErrorBoundaryProps,
  type RootErrorBoundaryState,
} from '../frontend/src/components/common/RootErrorBoundary.tsx';
import {
  ErrorBoundary,
  MAX_VIEW_SOFT_RETRIES,
  type ErrorBoundaryProps,
  type ErrorBoundaryState,
} from '../frontend/src/components/common/ErrorBoundary.tsx';
import { getSafeErrorMessage } from '../frontend/src/utils/runtimeEnv.ts';

const REPO_ROOT = process.cwd();
const VITE_CONFIG_PATH = path.resolve(REPO_ROOT, 'vite.config.ts');

async function createIsolatedViteModuleLoader(
  mode: 'development' | 'production'
): Promise<ViteDevServer> {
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

/**
 * Recursively collects React elements from a rendered ReactNode tree so unit
 * tests can inspect and trigger button onClick handlers without jsdom/RTL.
 */
function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<any>) => boolean,
  acc: React.ReactElement<any>[] = []
): React.ReactElement<any>[] {
  if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
    return acc;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      findElements(child, predicate, acc);
    }
    return acc;
  }
  if (React.isValidElement(node)) {
    const element = node as React.ReactElement<Record<string, any>>;
    if (predicate(element)) {
      acc.push(element);
    }
    if (element.props && typeof element.props === 'object' && 'children' in element.props) {
      findElements(element.props.children as React.ReactNode, predicate, acc);
    }
  }
  return acc;
}

/**
 * Installs a synchronous setState harness on a React class component instance
 * for deterministic Node unit testing of state transitions and crash loops.
 */
function attachSyncSetState<P, S>(instance: React.Component<P, S>): void {
  (instance as any).setState = (
    updater: Partial<S> | ((prev: S, props: P) => Partial<S> | null) | null,
    callback?: () => void
  ) => {
    const patch =
      typeof updater === 'function' ? updater(instance.state, instance.props) : updater;
    if (patch !== null && patch !== undefined) {
      instance.state = { ...instance.state, ...patch };
    }
    if (typeof callback === 'function') {
      callback();
    }
  };
}

function makeSensitiveError(): {
  error: Error;
  errorInfo: React.ErrorInfo;
  sensitiveTokens: string[];
} {
  const error = new Error(
    'SECRET_JWT_TOKEN_999 failed at /srv/internal/ledger/accounts.ts account=ACC-987654321'
  );
  error.stack =
    'Error: SECRET_JWT_TOKEN_999\n    at LedgerEngine (/srv/internal/ledger/accounts.ts:42:11)\n    at SecretComponent';
  const errorInfo: React.ErrorInfo = {
    componentStack:
      '\n    at PrivateBalanceWidget (frontend/src/features/accounts/PrivateBalanceWidget.tsx:88:5)\n    at App',
  };
  return {
    error,
    errorInfo,
    sensitiveTokens: [
      'SECRET_JWT_TOKEN_999',
      '/srv/internal/ledger/accounts.ts',
      'ACC-987654321',
      'LedgerEngine',
      'PrivateBalanceWidget',
    ],
  };
}

describe('Phase 11B.1.8 — H-6.3: Root & View ErrorBoundary Hardening', () => {
  let devVite: ViteDevServer;
  let prodVite: ViteDevServer;
  let originalConsoleError: typeof console.error;
  let originalWindow: unknown;

  before(async () => {
    originalConsoleError = console.error;
    originalWindow = (globalThis as any).window;
    devVite = await createIsolatedViteModuleLoader('development');
    prodVite = await createIsolatedViteModuleLoader('production');
  });

  afterEach(() => {
    console.error = originalConsoleError;
    if (originalWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = originalWindow;
    }
  });

  after(async () => {
    await devVite?.close();
    await prodVite?.close();
  });

  describe('RootErrorBoundary', () => {
    it('1. Renders children normally when no error has occurred', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          RootErrorBoundary,
          null,
          React.createElement('div', { 'data-healthy': 'yes' }, 'Healthy Application Shell')
        )
      );

      assert.ok(html.includes('data-healthy="yes"'));
      assert.ok(html.includes('Healthy Application Shell'));
      assert.ok(!html.includes(getSafeErrorMessage('root_render')));
      assert.ok(!html.includes('Reload Page'));
    });

    it('2. getDerivedStateFromError activates fallback without storing raw Error details', () => {
      const { error } = makeSensitiveError();
      const derived: RootErrorBoundaryState = (
        RootErrorBoundary.getDerivedStateFromError as (err?: Error) => RootErrorBoundaryState
      )(error);

      assert.deepEqual(derived, { hasError: true });
      assert.deepEqual(Object.keys(derived), ['hasError']);
      assert.equal('error' in derived, false);
    });

    it('3. Fallback renders fixed root_render message, ARIA alert attributes, dark/light classes, no raw secrets, and no soft retry', () => {
      const { error, sensitiveTokens } = makeSensitiveError();
      const instance = new RootErrorBoundary({
        children: React.createElement('div', null, 'App'),
      } satisfies RootErrorBoundaryProps);

      const derived = (
        RootErrorBoundary.getDerivedStateFromError as (err?: Error) => RootErrorBoundaryState
      )(error);
      instance.state = { ...instance.state, ...derived };

      // Confirm instance state stores only safe primitive boolean
      assert.deepEqual(instance.state, { hasError: true });

      const tree = instance.render();
      const html = renderToStaticMarkup(React.createElement(React.Fragment, null, tree));

      assert.ok(html.includes(getSafeErrorMessage('root_render')));
      assert.ok(html.includes('role="alert"'));
      assert.ok(html.includes('aria-live="assertive"'));
      assert.ok(html.includes('<main'));
      assert.ok(html.includes('<section'));
      assert.ok(html.includes('<button type="button"'));
      assert.ok(html.includes('bg-slate-50'));
      assert.ok(html.includes('dark:bg-[#07080D]'));

      // Raw error message, stack, paths, and secret strings must never appear
      for (const secret of sensitiveTokens) {
        assert.ok(!html.includes(secret), `Root fallback leaked sensitive token: ${secret}`);
      }

      // Reload Page is the sole recovery action — no soft retry
      const buttons = findElements(tree, (el) => el.type === 'button');
      assert.equal(buttons.length, 1, 'RootErrorBoundary must render exactly one button');
      assert.ok(html.includes('Reload Page'));
      assert.ok(!html.includes('Try Again'));
      assert.ok(!html.includes('Reload View'));
    });

    it('4. componentDidCatch delegates to logUiError("root", ...) and strips raw errors in production', async () => {
      const { error, errorInfo, sensitiveTokens } = makeSensitiveError();

      // 4a. Fail-closed / Node execution
      const nodeCalls: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        nodeCalls.push(args);
      };
      const nodeInstance = new RootErrorBoundary({ children: null });
      nodeInstance.componentDidCatch(error, errorInfo);

      assert.equal(nodeCalls.length, 1);
      assert.deepEqual(nodeCalls[0], ['[UI Error] Unexpected error in root.']);
      const serializedNodeLog = JSON.stringify(nodeCalls);
      for (const secret of sensitiveTokens) {
        assert.ok(!serializedNodeLog.includes(secret), `Prod/Node log leaked: ${secret}`);
      }

      // 4b. Real Vite production mode module
      const prodMod = (await prodVite.ssrLoadModule(
        '/src/components/common/RootErrorBoundary.tsx'
      )) as { RootErrorBoundary: typeof RootErrorBoundary };
      const prodCalls: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        prodCalls.push(args);
      };
      const prodInstance = new prodMod.RootErrorBoundary({ children: null });
      prodInstance.componentDidCatch(error, errorInfo);

      assert.equal(prodCalls.length, 1);
      assert.deepEqual(prodCalls[0], ['[UI Error] Unexpected error in root.']);
      const serializedProdLog = JSON.stringify(prodCalls);
      for (const secret of sensitiveTokens) {
        assert.ok(!serializedProdLog.includes(secret), `Vite prod log leaked: ${secret}`);
      }

      // 4c. Real Vite development mode retains full diagnostics via logUiError
      const devMod = (await devVite.ssrLoadModule(
        '/src/components/common/RootErrorBoundary.tsx'
      )) as { RootErrorBoundary: typeof RootErrorBoundary };
      const devCalls: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        devCalls.push(args);
      };
      const devInstance = new devMod.RootErrorBoundary({ children: null });
      devInstance.componentDidCatch(error, errorInfo);

      assert.equal(devCalls.length, 1);
      assert.equal(devCalls[0][0], '[UI Error] root:');
      assert.equal(devCalls[0][1], error);
      assert.equal(devCalls[0][2], errorInfo.componentStack);
    });

    it('5. Reload button invokes onReload handler, defaults to window.location.reload(), and handles reload failures safely', () => {
      // 5a. Explicit onReload prop
      let reloadCount = 0;
      const withCallback = new RootErrorBoundary({
        children: null,
        onReload: () => {
          reloadCount += 1;
        },
      });
      withCallback.state = { hasError: true };
      const buttons = findElements(withCallback.render(), (el) => el.type === 'button');
      assert.equal(buttons.length, 1);
      buttons[0].props.onClick();
      assert.equal(reloadCount, 1);

      // 5b. Default window.location.reload()
      let windowReloadCount = 0;
      (globalThis as any).window = {
        location: {
          reload: () => {
            windowReloadCount += 1;
          },
        },
      };
      const withWindowReload = new RootErrorBoundary({ children: null });
      withWindowReload.state = { hasError: true };
      const defaultButtons = findElements(withWindowReload.render(), (el) => el.type === 'button');
      defaultButtons[0].props.onClick();
      assert.equal(windowReloadCount, 1);

      // 5c. Reload throws -> caught safely and logged via logUiError("root", ...) without throwing
      const errorLogs: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        errorLogs.push(args);
      };
      (globalThis as any).window = {
        location: {
          reload: () => {
            throw new Error('INTERNAL_RELOAD_SECRET_FAILURE');
          },
        },
      };
      const failingReload = new RootErrorBoundary({ children: null });
      failingReload.state = { hasError: true };
      const failButtons = findElements(failingReload.render(), (el) => el.type === 'button');
      assert.doesNotThrow(() => failButtons[0].props.onClick());
      assert.equal(errorLogs.length, 1);
      assert.deepEqual(errorLogs[0], ['[UI Error] Unexpected error in root.']);
    });

    it('6. RootErrorBoundary is self-contained with zero provider/UI/icon dependencies and no global listeners', () => {
      const source = fs.readFileSync(
        path.resolve(REPO_ROOT, 'frontend/src/components/common/RootErrorBoundary.tsx'),
        'utf8'
      );

      for (const forbidden of [
        'ThemeProvider',
        'ThemeContext',
        'ToastProvider',
        'Toast',
        'AuthProvider',
        'AuthContext',
        './Card',
        './Button',
        'motion/react',
        'lucide-react',
        'unhandledrejection',
        'window.onerror',
        "addEventListener('error'",
        'addEventListener("error"',
      ]) {
        assert.ok(
          !source.includes(forbidden),
          `RootErrorBoundary.tsx must not reference forbidden dependency/listener: ${forbidden}`
        );
      }
    });
  });

  describe('View-Level ErrorBoundary', () => {
    it('7. Renders children normally when no error exists and never stores raw Error in state', () => {
      const { error } = makeSensitiveError();
      const instance = new ErrorBoundary({
        children: React.createElement('section', null, 'Active Dashboard View'),
        fallbackTitle: 'Unable to load Dashboard',
      } satisfies ErrorBoundaryProps);

      assert.deepEqual(instance.state, { hasError: false, retryCount: 0 });
      assert.deepEqual(Object.keys(instance.state), ['hasError', 'retryCount']);
      assert.equal('error' in instance.state, false);

      const healthyHtml = renderToStaticMarkup(
        React.createElement(React.Fragment, null, instance.render())
      );
      assert.ok(healthyHtml.includes('Active Dashboard View'));

      const derived = (
        ErrorBoundary.getDerivedStateFromError as (err?: Error) => Partial<ErrorBoundaryState>
      )(error);
      assert.deepEqual(derived, { hasError: true });
      assert.equal('error' in derived, false);
      assert.equal('retryCount' in derived, false);
    });

    it('8. Fallback renders view_render safe copy, ARIA alert attributes, fallbackTitle, and suppresses raw error details', () => {
      const { error, sensitiveTokens } = makeSensitiveError();
      const instance = new ErrorBoundary({
        children: React.createElement('div', null, 'Child'),
        fallbackTitle: 'Unable to load Holdings',
      });

      const derived = (
        ErrorBoundary.getDerivedStateFromError as (err?: Error) => Partial<ErrorBoundaryState>
      )(error);
      instance.state = { ...instance.state, ...derived };

      const html = renderToStaticMarkup(
        React.createElement(React.Fragment, null, instance.render())
      );

      assert.ok(html.includes('Unable to load Holdings'));
      assert.ok(html.includes(getSafeErrorMessage('view_render')));
      assert.ok(html.includes('role="alert"'));
      assert.ok(html.includes('aria-live="assertive"'));
      assert.ok(html.includes('Reload View'));

      for (const secret of sensitiveTokens) {
        assert.ok(!html.includes(secret), `View fallback leaked sensitive token: ${secret}`);
      }
    });

    it('9. componentDidCatch delegates to logUiError("view", ...) with sanitized production logs and dev diagnostics', async () => {
      const { error, errorInfo, sensitiveTokens } = makeSensitiveError();

      // Production Vite module
      const prodMod = (await prodVite.ssrLoadModule(
        '/src/components/common/ErrorBoundary.tsx'
      )) as { ErrorBoundary: typeof ErrorBoundary };
      const prodCalls: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        prodCalls.push(args);
      };
      const prodInstance = new prodMod.ErrorBoundary({ children: null });
      prodInstance.componentDidCatch(error, errorInfo);

      assert.equal(prodCalls.length, 1);
      assert.deepEqual(prodCalls[0], ['[UI Error] Unexpected error in view.']);
      const serializedProd = JSON.stringify(prodCalls);
      for (const secret of sensitiveTokens) {
        assert.ok(!serializedProd.includes(secret), `View prod log leaked: ${secret}`);
      }

      // Development Vite module
      const devMod = (await devVite.ssrLoadModule(
        '/src/components/common/ErrorBoundary.tsx'
      )) as { ErrorBoundary: typeof ErrorBoundary };
      const devCalls: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        devCalls.push(args);
      };
      const devInstance = new devMod.ErrorBoundary({ children: null });
      devInstance.componentDidCatch(error, errorInfo);

      assert.equal(devCalls.length, 1);
      assert.equal(devCalls[0][0], '[UI Error] view:');
      assert.equal(devCalls[0][1], error);
      assert.equal(devCalls[0][2], errorInfo.componentStack);
    });

    it('10. Allows at most 2 soft retries, preserves retryCount across repeated crashes, then switches to Reload Page without calling onReset', () => {
      assert.equal(MAX_VIEW_SOFT_RETRIES, 2);

      let resetCalls = 0;
      let reloadCalls = 0;
      const instance = new ErrorBoundary({
        children: React.createElement('div', null, 'View Content'),
        fallbackTitle: 'Unable to load Analytics',
        onReset: () => {
          resetCalls += 1;
        },
        onReload: () => {
          reloadCalls += 1;
        },
      });
      attachSyncSetState(instance);

      const getActionButton = () => {
        const tree = instance.render();
        const html = renderToStaticMarkup(React.createElement(React.Fragment, null, tree));
        const buttons = findElements(tree, (el) => typeof el.props?.onClick === 'function');
        assert.equal(buttons.length, 1);
        return { button: buttons[0], html };
      };

      // Crash 1 -> retryCount 0 -> soft retry #1 allowed
      instance.state = { ...instance.state, ...ErrorBoundary.getDerivedStateFromError() };
      assert.deepEqual(instance.state, { hasError: true, retryCount: 0 });
      const crash1 = getActionButton();
      assert.ok(crash1.html.includes('Reload View'));
      assert.ok(!crash1.html.includes('Reload Page'));
      crash1.button.props.onClick();
      assert.equal(resetCalls, 1);
      assert.equal(reloadCalls, 0);
      assert.deepEqual(instance.state, { hasError: false, retryCount: 1 });

      // Crash 2 -> retryCount preserved at 1 -> soft retry #2 allowed
      instance.state = { ...instance.state, ...ErrorBoundary.getDerivedStateFromError() };
      assert.deepEqual(instance.state, { hasError: true, retryCount: 1 });
      const crash2 = getActionButton();
      assert.ok(crash2.html.includes('Reload View'));
      assert.ok(!crash2.html.includes('Reload Page'));
      crash2.button.props.onClick();
      assert.equal(resetCalls, 2);
      assert.equal(reloadCalls, 0);
      assert.deepEqual(instance.state, { hasError: false, retryCount: 2 });

      // Crash 3 -> retryCount preserved at 2 -> limit reached -> Reload Page only, no soft retry
      instance.state = { ...instance.state, ...ErrorBoundary.getDerivedStateFromError() };
      assert.deepEqual(instance.state, { hasError: true, retryCount: 2 });
      const crash3 = getActionButton();
      assert.ok(crash3.html.includes('Reload Page'));
      assert.ok(!crash3.html.includes('Reload View'));

      // Clicking action invokes Reload Page and does NOT call onReset
      crash3.button.props.onClick();
      assert.equal(resetCalls, 2, 'onReset must not be called once retry limit is reached');
      assert.equal(reloadCalls, 1);
      assert.deepEqual(instance.state, { hasError: true, retryCount: 2 });

      // Direct invocation of handleReset at limit also refuses soft retry and delegates to reload
      (instance as any).handleReset();
      assert.equal(resetCalls, 2);
      assert.equal(reloadCalls, 2);
      assert.deepEqual(instance.state, { hasError: true, retryCount: 2 });
    });

    it('11. Does not silently swallow synchronous errors thrown inside onReset and preserves safe fallback', () => {
      const logs: unknown[][] = [];
      console.error = (...args: unknown[]) => {
        logs.push(args);
      };

      const instance = new ErrorBoundary({
        children: React.createElement('div', null, 'View Content'),
        onReset: () => {
          throw new Error('SECRET_RESET_CALLBACK_FAILURE');
        },
      });
      attachSyncSetState(instance);
      instance.state = { ...instance.state, ...ErrorBoundary.getDerivedStateFromError() };

      const tree = instance.render();
      const buttons = findElements(tree, (el) => typeof el.props?.onClick === 'function');
      assert.doesNotThrow(() => buttons[0].props.onClick());

      assert.deepEqual(instance.state, { hasError: true, retryCount: 1 });
      assert.equal(logs.length, 1);
      assert.deepEqual(logs[0], ['[UI Error] Unexpected error in view.']);
    });
  });

  describe('Wiring & Coverage', () => {
    it('12. main.tsx places RootErrorBoundary inside StrictMode around App and guards missing #root', () => {
      const mainSource = fs.readFileSync(path.resolve(REPO_ROOT, 'frontend/src/main.tsx'), 'utf8');

      assert.ok(mainSource.includes("import { RootErrorBoundary } from './components/common/RootErrorBoundary.tsx';"));
      assert.ok(!mainSource.includes("getElementById('root')!"));
      assert.ok(mainSource.includes("const rootElement = document.getElementById('root');"));
      assert.ok(mainSource.includes('if (!rootElement)'));

      const strictStart = mainSource.indexOf('<StrictMode>');
      const boundaryStart = mainSource.indexOf('<RootErrorBoundary>');
      const appTag = mainSource.indexOf('<App />');
      const boundaryEnd = mainSource.indexOf('</RootErrorBoundary>');
      const strictEnd = mainSource.indexOf('</StrictMode>');

      assert.ok(strictStart !== -1, 'StrictMode opening tag missing');
      assert.ok(boundaryStart > strictStart, 'RootErrorBoundary must be inside StrictMode');
      assert.ok(appTag > boundaryStart, 'App must be inside RootErrorBoundary');
      assert.ok(boundaryEnd > appTag, 'RootErrorBoundary must wrap App');
      assert.ok(strictEnd > boundaryEnd, 'StrictMode must close after RootErrorBoundary');

      // Confirm no global error listeners were introduced
      assert.ok(!mainSource.includes('unhandledrejection'));
      assert.ok(!mainSource.includes("addEventListener('error'"));
      assert.ok(!mainSource.includes('window.onerror'));
    });

    it('13. AppRoutes.tsx wraps FutureModulePlaceholder and InsuranceView in ErrorBoundary and preserves navigation', () => {
      const routesSource = fs.readFileSync(
        path.resolve(REPO_ROOT, 'frontend/src/app/AppRoutes.tsx'),
        'utf8'
      );

      const insuranceIdx = routesSource.indexOf("currentView === 'insurance'");
      assert.ok(insuranceIdx !== -1, 'AppRoutes must define dedicated insurance view branch');
      const placeholderIdx = routesSource.indexOf("['reminders', 'reports', 'ai-assistant']");
      assert.ok(
        placeholderIdx !== -1,
        'AppRoutes must define FutureModulePlaceholder branch for reminders, reports, and ai-assistant'
      );

      const insuranceBranch = routesSource.slice(insuranceIdx, placeholderIdx);
      assert.ok(
        insuranceBranch.includes(
          '<ErrorBoundary fallbackTitle="Unable to load Insurance Policies" onReset={onTriggerRefresh}>'
        ),
        'InsuranceView must be wrapped in ErrorBoundary'
      );
      assert.ok(insuranceBranch.includes('<InsuranceView'));
      assert.ok(insuranceBranch.includes('</ErrorBoundary>'));

      const placeholderBranch = routesSource.slice(placeholderIdx);

      assert.ok(
        placeholderBranch.includes('<ErrorBoundary fallbackTitle="Unable to load module preview" onReset={onTriggerRefresh}>'),
        'FutureModulePlaceholder must be wrapped in ErrorBoundary'
      );
      assert.ok(placeholderBranch.includes('<FutureModulePlaceholder'));
      assert.ok(placeholderBranch.includes("onNavigateToDashboard={() => onNavigate('dashboard')}"));
      assert.ok(placeholderBranch.includes('</ErrorBoundary>'));
    });
  });
});

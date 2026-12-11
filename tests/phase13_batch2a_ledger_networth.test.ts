/**
 * Phase 13 — Step 4 (Sub-Batch 2A): Core Ledger Integrity & Historical Net Worth Regression Suite
 *
 * Covers the four Sub-Batch 2A findings end-to-end against live Express routes,
 * Zod validation, service layer, frontend UI guards, and isolated embedded PGlite DB:
 *  - HIGH-03: Transaction endDate same-day filtering, next-day boundary exclusion, ISO preservation, invalid date 400s
 *  - HIGH-04: Legacy investment-linked transaction mutation/delete 409 block, row/account locks, RETURNING id guard,
 *             concurrent delete/update/transfer integrity (NOTE: executed on single-connection embedded PGlite;
 *             true multi-connection PostgreSQL contention requires an external DATABASE_URL)
 *  - HIGH-05: Positive (> 0) transaction amount enforcement, active account/category checks with historical edit
 *             preservation, category-type match enforcement, TRANSFER category rejection
 *  - HIGH-08: Historical Net Worth trend includes investmentValue in both < 2 and >= 2 snapshot branches,
 *             Decimal.js precision, timezone-safe date-only labels, calendar-safe month-end cutoffs, null safety
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Decimal from 'decimal.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase13_batch2a_ledger_networth_jwt_secret_minimum_64_characters_long';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import {
  TransactionsService,
  parseTransactionDateFilter,
} from '../backend/src/services/transactions.service.ts';
import { NetWorthService } from '../backend/src/services/networth.service.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { ToastProvider } from '../frontend/src/components/common/Toast.tsx';
import { TransactionModal } from '../frontend/src/features/transactions/components/TransactionModal.tsx';
import { computeIstDatePresetRange } from '../frontend/src/features/transactions/pages/TransactionsView.tsx';

function getSetCookies(headers: Headers): string[] {
  return typeof (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie === 'function'
    ? (headers as unknown as { getSetCookie: () => string[] }).getSetCookie()
    : headers.get('set-cookie')
      ? [headers.get('set-cookie')!]
      : [];
}

interface AuthSession {
  userId: string;
  email: string;
  cookieHeader: string;
  csrfToken: string;
}

describe('Phase 13 — Sub-Batch 2A: Core Ledger Integrity & Historical Net Worth', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let session: AuthSession;

  async function apiRequest(
    method: string,
    urlPath: string,
    options: {
      auth?: AuthSession | null;
      body?: unknown;
      includeCsrf?: boolean;
    } = {}
  ): Promise<{ status: number; json: any }> {
    const auth = options.auth === undefined ? session : options.auth;
    const headers: Record<string, string> = { Origin: baseUrl };

    if (auth) {
      headers.Cookie = auth.cookieHeader;
      const shouldSendCsrf =
        options.includeCsrf !== undefined
          ? options.includeCsrf
          : !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
      if (shouldSendCsrf) {
        headers['X-CSRF-Token'] = auth.csrfToken;
      }
    }

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }

  async function registerAndAuthenticate(email: string, name: string): Promise<AuthSession> {
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl },
    });
    assert.strictEqual(csrfRes.status, 200);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const preAuthCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'Content-Type': 'application/json',
        Cookie: preAuthCookies.join('; '),
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        name,
        email,
        password: 'Batch2AStrongPassword!99',
        currency: 'INR',
      }),
    });
    assert.strictEqual(regRes.status, 201, `Expected 201 register, got ${regRes.status}`);
    const regJson = (await regRes.json()) as { data: { user: { id: string } } };

    const authCookies = getSetCookies(regRes.headers).map((c) => c.split(';')[0]);
    const cookieHeader = authCookies.join('; ');

    const authCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl, Cookie: cookieHeader },
    });
    assert.strictEqual(authCsrfRes.status, 200);
    const authCsrfJson = (await authCsrfRes.json()) as { csrfToken: string };

    const refreshedCookies = getSetCookies(authCsrfRes.headers).map((c) => c.split(';')[0]);
    const mergedMap = new Map<string, string>();
    for (const c of [...authCookies, ...refreshedCookies]) {
      const eq = c.indexOf('=');
      if (eq > 0) mergedMap.set(c.slice(0, eq), c);
    }

    return {
      userId: regJson.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: authCsrfJson.csrfToken,
    };
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase13-batch2a-'));
    delete process.env.DATABASE_URL;

    await initDb({ dataDir: tmpDir });
    await runMigrations();

    resetAllRateLimiters();
    const app = createApp({
      getReadinessState: () => ({
        databaseConnected: true,
        migrationsCompleted: true,
        applicationReady: true,
        phase: 'ready',
      }),
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    session = await registerAndAuthenticate('batch2a-user@example.com', 'Batch 2A User');
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // =========================================================================
  // HIGH-03: Transaction Date Filtering (Asia/Kolkata IST Boundaries & Validation)
  // =========================================================================
  describe('HIGH-03: Transaction IST Date Filtering & Validation', () => {
    let filterUser: AuthSession;
    let bankAccountId: string;
    let incomeCatId: string;
    let expenseCatId: string;

    before(async () => {
      filterUser = await registerAndAuthenticate('high03-user@example.com', 'HIGH-03 User');

      const accRes = await apiRequest('POST', '/api/accounts', {
        auth: filterUser,
        body: { name: 'Filter Checking', type: 'BANK', openingBalance: '50000.00' },
      });
      assert.strictEqual(accRes.status, 201);
      bankAccountId = accRes.json.data.id;

      const incCat = await apiRequest('POST', '/api/categories', {
        auth: filterUser,
        body: { name: 'Consulting Income', type: 'INCOME' },
      });
      assert.strictEqual(incCat.status, 201);
      incomeCatId = incCat.json.data.id;

      const expCat = await apiRequest('POST', '/api/categories', {
        auth: filterUser,
        body: { name: 'Dining Out', type: 'EXPENSE' },
      });
      assert.strictEqual(expCat.status, 201);
      expenseCatId = expCat.json.data.id;

      // Seed exact IST (UTC+05:30) boundary timestamps around 2026-12-11, leap day, month-end, and year-end
      const seedTxs = [
        // --- 2026-12-11 IST boundaries ---
        {
          type: 'EXPENSE',
          amount: '100.00',
          transactionDate: '2026-12-10T18:29:59.999Z', // 2026-12-10 23:59:59.999 IST (1 ms before Dec 11 IST)
          description: 'IST Dec 10 Last Millisecond',
          categoryId: expenseCatId,
        },
        {
          type: 'INCOME',
          amount: '2500.50',
          transactionDate: '2026-12-10T18:30:00.000Z', // 2026-12-11 00:00:00.000 IST (exact Dec 11 IST start)
          description: 'IST Dec 11 Exact Midnight',
          categoryId: incomeCatId,
        },
        {
          type: 'EXPENSE',
          amount: '120.25',
          transactionDate: '2026-12-10T23:59:59.999Z', // 2026-12-11 05:29:59.999 IST (early morning IST)
          description: 'IST Dec 11 Early Morning',
          categoryId: expenseCatId,
        },
        {
          type: 'EXPENSE',
          amount: '300.00',
          transactionDate: '2026-12-11T12:00:00.000Z', // 2026-12-11 17:30:00.000 IST (evening IST)
          description: 'IST Dec 11 Evening',
          categoryId: expenseCatId,
        },
        {
          type: 'EXPENSE',
          amount: '79.75',
          transactionDate: '2026-12-11T18:29:59.999Z', // 2026-12-11 23:59:59.999 IST (last ms of Dec 11 IST)
          description: 'IST Dec 11 Last Millisecond',
          categoryId: expenseCatId,
        },
        {
          type: 'INCOME',
          amount: '900.00',
          transactionDate: '2026-12-11T18:30:00.000Z', // 2026-12-12 00:00:00.000 IST (exact Dec 12 IST start)
          description: 'IST Dec 12 Exact Midnight',
          categoryId: incomeCatId,
        },
        // --- Leap-day IST boundary (2024-02-29 IST) ---
        {
          type: 'EXPENSE',
          amount: '29.00',
          transactionDate: '2024-02-29T18:29:59.999Z', // 2024-02-29 23:59:59.999 IST
          description: 'IST Leap Day Last Ms',
          categoryId: expenseCatId,
        },
        {
          type: 'EXPENSE',
          amount: '31.00',
          transactionDate: '2024-02-29T18:30:00.000Z', // 2024-03-01 00:00:00.000 IST
          description: 'IST Mar 1 Exact Midnight',
          categoryId: expenseCatId,
        },
        // --- Year-end IST boundary (2025-12-31 vs 2026-01-01 IST) ---
        {
          type: 'EXPENSE',
          amount: '310.00',
          transactionDate: '2025-12-31T18:29:59.999Z', // 2025-12-31 23:59:59.999 IST
          description: 'IST 2025 Year End Last Ms',
          categoryId: expenseCatId,
        },
        {
          type: 'INCOME',
          amount: '1000.00',
          transactionDate: '2025-12-31T18:30:00.000Z', // 2026-01-01 00:00:00.000 IST
          description: 'IST 2026 New Year Midnight',
          categoryId: incomeCatId,
        },
        // --- Month-end IST boundary (2026-04-30 vs 2026-05-01 IST) ---
        {
          type: 'EXPENSE',
          amount: '430.00',
          transactionDate: '2026-04-30T18:29:59.999Z', // 2026-04-30 23:59:59.999 IST
          description: 'IST Apr 30 Month End Last Ms',
          categoryId: expenseCatId,
        },
        {
          type: 'EXPENSE',
          amount: '501.00',
          transactionDate: '2026-04-30T18:30:00.000Z', // 2026-05-01 00:00:00.000 IST
          description: 'IST May 1 Exact Midnight',
          categoryId: expenseCatId,
        },
      ];

      for (const tx of seedTxs) {
        const res = await apiRequest('POST', '/api/transactions', {
          auth: filterUser,
          body: { accountId: bankAccountId, ...tx },
        });
        assert.strictEqual(res.status, 201, `Seed failed for ${tx.description}: ${JSON.stringify(res.json)}`);
      }
    });

    it('enforces exact Asia/Kolkata lower boundary for startDate=2026-12-11', async () => {
      const bound = parseTransactionDateFilter('2026-12-11', 'startDate');
      assert.strictEqual(bound.sqlParam, '2026-12-10T18:30:00.000Z');

      const res = await apiRequest('GET', '/api/transactions?startDate=2026-12-11&limit=50', {
        auth: filterUser,
      });
      assert.strictEqual(res.status, 200);
      const descriptions = res.json.data.items.map((t: any) => t.description);

      // Include >= 2026-12-10T18:30:00.000Z
      assert.ok(descriptions.includes('IST Dec 11 Exact Midnight'));
      assert.ok(descriptions.includes('IST Dec 11 Early Morning'));
      assert.ok(descriptions.includes('IST Dec 11 Evening'));
      assert.ok(descriptions.includes('IST Dec 11 Last Millisecond'));
      assert.ok(descriptions.includes('IST Dec 12 Exact Midnight'));
      // Exclude 2026-12-10T18:29:59.999Z
      assert.ok(!descriptions.includes('IST Dec 10 Last Millisecond'));
      assert.strictEqual(res.json.data.total, 5);
    });

    it('enforces exact Asia/Kolkata exclusive upper boundary for endDate=2026-12-11', async () => {
      const bound = parseTransactionDateFilter('2026-12-11', 'endDate');
      assert.strictEqual(bound.sqlParam, '2026-12-11T18:30:00.000Z');
      assert.strictEqual(bound.endOperator, '<');

      const res = await apiRequest('GET', '/api/transactions?endDate=2026-12-11&limit=50', {
        auth: filterUser,
      });
      assert.strictEqual(res.status, 200);
      const descriptions = res.json.data.items.map((t: any) => t.description);

      assert.ok(descriptions.includes('IST Dec 11 Exact Midnight'));
      assert.ok(descriptions.includes('IST Dec 11 Early Morning'));
      assert.ok(descriptions.includes('IST Dec 11 Evening'));
      assert.ok(descriptions.includes('IST Dec 11 Last Millisecond'));
      // Exclude 2026-12-11T18:30:00.000Z (2026-12-12 00:00 IST)
      assert.ok(!descriptions.includes('IST Dec 12 Exact Midnight'));
    });

    it('returns exact IST calendar day records, count, and filtered totals when startDate=endDate=2026-12-11', async () => {
      const res = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-12-11&endDate=2026-12-11&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(res.status, 200);
      const items = res.json.data.items;
      const descriptions = items.map((t: any) => t.description);

      assert.strictEqual(res.json.data.total, 4);
      assert.strictEqual(items.length, 4);
      assert.ok(descriptions.includes('IST Dec 11 Exact Midnight'));
      assert.ok(descriptions.includes('IST Dec 11 Early Morning'));
      assert.ok(descriptions.includes('IST Dec 11 Evening'));
      assert.ok(descriptions.includes('IST Dec 11 Last Millisecond'));
      assert.ok(!descriptions.includes('IST Dec 10 Last Millisecond'));
      assert.ok(!descriptions.includes('IST Dec 12 Exact Midnight'));

      // Verify filtered summary totals match exact returned IST-day rows
      const inflow = items
        .filter((t: any) => t.type === 'INCOME')
        .reduce((acc: Decimal, t: any) => acc.plus(t.amount), new Decimal(0));
      const outflow = items
        .filter((t: any) => t.type === 'EXPENSE')
        .reduce((acc: Decimal, t: any) => acc.plus(t.amount), new Decimal(0));
      assert.strictEqual(inflow.toFixed(2), '2500.50');
      assert.strictEqual(outflow.toFixed(2), '500.00'); // 120.25 + 300.00 + 79.75
      assert.strictEqual(inflow.minus(outflow).toFixed(2), '2000.50');
    });

    it('handles leap-day, month-end, and year-end IST boundaries accurately at API and helper levels', async () => {
      // Leap day: 2024-02-29 IST -> [2024-02-28T18:30:00.000Z, 2024-02-29T18:30:00.000Z)
      const leapEnd = parseTransactionDateFilter('2024-02-29', 'endDate');
      assert.strictEqual(leapEnd.sqlParam, '2024-02-29T18:30:00.000Z');
      assert.strictEqual(leapEnd.endOperator, '<');

      const leapRes = await apiRequest(
        'GET',
        '/api/transactions?startDate=2024-02-29&endDate=2024-02-29&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(leapRes.status, 200);
      assert.strictEqual(leapRes.json.data.total, 1);
      assert.strictEqual(leapRes.json.data.items[0].description, 'IST Leap Day Last Ms');

      // Year-end: 2025-12-31 IST excludes 2025-12-31T18:30:00.000Z (2026-01-01 00:00 IST)
      const yearEndRes = await apiRequest(
        'GET',
        '/api/transactions?startDate=2025-12-31&endDate=2025-12-31&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(yearEndRes.status, 200);
      assert.strictEqual(yearEndRes.json.data.total, 1);
      assert.strictEqual(yearEndRes.json.data.items[0].description, 'IST 2025 Year End Last Ms');

      const newYearRes = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-01-01&endDate=2026-01-01&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(newYearRes.status, 200);
      assert.strictEqual(newYearRes.json.data.total, 1);
      assert.strictEqual(newYearRes.json.data.items[0].description, 'IST 2026 New Year Midnight');

      // Month-end: 2026-04-30 IST excludes 2026-04-30T18:30:00.000Z (2026-05-01 00:00 IST)
      const monthEndRes = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-04-30&endDate=2026-04-30&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(monthEndRes.status, 200);
      assert.strictEqual(monthEndRes.json.data.total, 1);
      assert.strictEqual(monthEndRes.json.data.items[0].description, 'IST Apr 30 Month End Last Ms');
    });

    it('preserves exact instant semantics for offset-qualified ISO timestamps and validates mixed date-only + ISO ranges', async () => {
      // Exact Z-offset ISO timestamp range
      const isoZRes = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-12-11T10:00:00.000Z&endDate=2026-12-11T15:00:00.000Z&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(isoZRes.status, 200);
      assert.strictEqual(isoZRes.json.data.total, 1);
      assert.strictEqual(isoZRes.json.data.items[0].description, 'IST Dec 11 Evening');

      // Explicit +05:30 offset ISO timestamp range (17:00 IST to 18:00 IST on Dec 11)
      const isoOffsetRes = await apiRequest(
        'GET',
        `/api/transactions?startDate=${encodeURIComponent('2026-12-11T17:00:00+05:30')}&endDate=${encodeURIComponent('2026-12-11T18:00:00+05:30')}&limit=50`,
        { auth: filterUser }
      );
      assert.strictEqual(isoOffsetRes.status, 200);
      assert.strictEqual(isoOffsetRes.json.data.total, 1);
      assert.strictEqual(isoOffsetRes.json.data.items[0].description, 'IST Dec 11 Evening');

      // Mixed date-only startDate=2026-12-11 (18:30Z Dec 10) + ISO endDate=2026-12-10T23:59:59.999Z (05:29:59.999 IST Dec 11)
      // Must SUCCEED and return the two early-morning IST transactions
      const mixedValidRes = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-12-11&endDate=2026-12-10T23:59:59.999Z&limit=50',
        { auth: filterUser }
      );
      assert.strictEqual(mixedValidRes.status, 200);
      assert.strictEqual(mixedValidRes.json.data.total, 2);
      const mixedDescs = mixedValidRes.json.data.items.map((t: any) => t.description);
      assert.ok(mixedDescs.includes('IST Dec 11 Exact Midnight'));
      assert.ok(mixedDescs.includes('IST Dec 11 Early Morning'));

      // Mixed inverted: startDate=2026-12-11 (18:30:00.000Z Dec 10) > endDate=2026-12-10T18:29:59.999Z -> 400
      const mixedInvalidBefore = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-12-11&endDate=2026-12-10T18:29:59.999Z',
        { auth: filterUser }
      );
      assert.strictEqual(mixedInvalidBefore.status, 400);

      // Mixed inverted: startDate=2026-12-11T18:30:00.000Z (Dec 12 00:00 IST) > endDate=2026-12-11 (Dec 11 23:59:59.999 IST) -> 400
      const mixedInvalidAfter = await apiRequest(
        'GET',
        '/api/transactions?startDate=2026-12-11T18:30:00.000Z&endDate=2026-12-11',
        { auth: filterUser }
      );
      assert.strictEqual(mixedInvalidAfter.status, 400);
    });

    it('rejects malformed dates, nonexistent calendar dates, ambiguous offsetless datetimes, inverted ranges, and repeated query params with HTTP 400 (never 500)', async () => {
      const invalidQueries = [
        '/api/transactions?startDate=not-a-date',
        '/api/transactions?endDate=2026-02-30',
        '/api/transactions?startDate=2026-02-29', // 2026 is not a leap year
        '/api/transactions?startDate=2026-12-11T12:00:00', // ambiguous offsetless ISO datetime
        '/api/transactions?endDate=2026-12-11T12:00:00', // ambiguous offsetless ISO datetime
        '/api/transactions?startDate=2026-12-20&endDate=2026-12-11',
        '/api/transactions?startDate=2026-12-11T18:00:00Z&endDate=2026-12-11T12:00:00Z',
        '/api/transactions?startDate=2026-12-11&startDate=2026-12-12', // repeated startDate array param
        '/api/transactions?endDate=2026-12-11&endDate=2026-12-12', // repeated endDate array param
      ];

      for (const query of invalidQueries) {
        const res = await apiRequest('GET', query, { auth: filterUser });
        assert.strictEqual(
          res.status,
          400,
          `Expected 400 for ${query}, got ${res.status}: ${JSON.stringify(res.json)}`
        );
        assert.strictEqual(res.json.success, false);
      }
    });

    it('computes frontend date presets in Asia/Kolkata (IST) regardless of browser/server timezone', () => {
      // 2026-12-10T20:00:00.000Z is Dec 10 in UTC/PST, but already Friday 2026-12-11 01:30 IST
      const utcDec10NightIstDec11 = new Date('2026-12-10T20:00:00.000Z');

      assert.deepStrictEqual(computeIstDatePresetRange('today', utcDec10NightIstDec11), {
        computedStartDate: '2026-12-11',
        computedEndDate: '2026-12-11',
      });
      assert.deepStrictEqual(computeIstDatePresetRange('this_week', utcDec10NightIstDec11), {
        computedStartDate: '2026-12-07', // Monday of that IST week
        computedEndDate: '2026-12-11',
      });
      assert.deepStrictEqual(computeIstDatePresetRange('this_month', utcDec10NightIstDec11), {
        computedStartDate: '2026-12-01',
        computedEndDate: '2026-12-11',
      });
      assert.deepStrictEqual(computeIstDatePresetRange('last_month', utcDec10NightIstDec11), {
        computedStartDate: '2026-11-01',
        computedEndDate: '2026-11-30',
      });

      // Year rollover boundary: 2025-12-31T19:00:00.000Z is 2026-01-01 00:30 IST
      const istJan1 = new Date('2025-12-31T19:00:00.000Z');
      assert.deepStrictEqual(computeIstDatePresetRange('today', istJan1), {
        computedStartDate: '2026-01-01',
        computedEndDate: '2026-01-01',
      });
      assert.deepStrictEqual(computeIstDatePresetRange('last_month', istJan1), {
        computedStartDate: '2025-12-01',
        computedEndDate: '2025-12-31',
      });
    });
  });

  // =========================================================================
  // HIGH-04: Legacy Investment-Linked Guards & Transaction Locking / Integrity
  // =========================================================================
  describe('HIGH-04: Legacy Investment-Linked Protection & Concurrency Integrity', () => {
    let lockUser: AuthSession;
    let accountAId: string;
    let accountBId: string;
    let expenseCatId: string;

    before(async () => {
      lockUser = await registerAndAuthenticate('high04-user@example.com', 'HIGH-04 User');

      const accA = await apiRequest('POST', '/api/accounts', {
        auth: lockUser,
        body: { name: 'Account Alpha', type: 'BANK', openingBalance: '10000.00' },
      });
      assert.strictEqual(accA.status, 201);
      accountAId = accA.json.data.id;

      const accB = await apiRequest('POST', '/api/accounts', {
        auth: lockUser,
        body: { name: 'Account Beta', type: 'BANK', openingBalance: '5000.00' },
      });
      assert.strictEqual(accB.status, 201);
      accountBId = accB.json.data.id;

      const expCat = await apiRequest('POST', '/api/categories', {
        auth: lockUser,
        body: { name: 'General Expense', type: 'EXPENSE' },
      });
      assert.strictEqual(expCat.status, 201);
      expenseCatId = expCat.json.data.id;
    });

    it('blocks direct PUT and DELETE on legacy transactions with non-null investment_transaction_id (HTTP 409) without altering DB or balance', async () => {
      const client = await getRawPgClient();

      // Seed prerequisite investment account, instrument, investment_transaction, and legacy linked cash transaction row
      const invAccRes = await client.query(
        `INSERT INTO investment_accounts (user_id, name, account_type)
         VALUES ($1, 'Legacy Brokerage', 'BROKERAGE')
         RETURNING id`,
        [lockUser.userId]
      );
      const invAccId = invAccRes.rows[0].id;

      const instRes = await client.query(
        `INSERT INTO investment_instruments (user_id, symbol, name, instrument_type, currency)
         VALUES ($1, 'LEG01', 'Legacy Equity', 'STOCK', 'INR')
         RETURNING id`,
        [lockUser.userId]
      );
      const instId = instRes.rows[0].id;

      const invTxRes = await client.query(
        `INSERT INTO investment_transactions (
           user_id, investment_account_id, instrument_id, source_account_id,
           transaction_type, transaction_date, quantity, price, gross_amount, net_amount
         )
         VALUES ($1, $2, $3, $4, 'BUY', '2026-04-01T10:00:00Z', '10', '100.00', '1000.00', '1000.00')
         RETURNING id`,
        [lockUser.userId, invAccId, instId, accountAId]
      );
      const invTxId = invTxRes.rows[0].id;

      const legacyTxRes = await client.query(
        `INSERT INTO transactions (
           user_id, account_id, investment_transaction_id, type, amount, transaction_date, description
         )
         VALUES ($1, $2, $3, 'EXPENSE', '1000.00', '2026-04-01T10:00:00Z', 'Legacy Linked Equity Buy')
         RETURNING id`,
        [lockUser.userId, accountAId, invTxId]
      );
      const legacyTxId = legacyTxRes.rows[0].id;

      try {
        const balBefore = (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data
          .currentBalance;

        // Verify GET list exposes investmentTransactionId to frontend
        const listRes = await apiRequest('GET', `/api/transactions?accountId=${accountAId}`, { auth: lockUser });
        assert.strictEqual(listRes.status, 200);
        const listedLegacy = listRes.json.data.items.find((t: any) => t.id === legacyTxId);
        assert.ok(listedLegacy, 'Legacy transaction should appear in list');
        assert.strictEqual(listedLegacy.investmentTransactionId, invTxId);

        // PUT must fail with 409 Conflict
        const updateRes = await apiRequest('PUT', `/api/transactions/${legacyTxId}`, {
          auth: lockUser,
          body: { amount: '500.00', description: 'Tampered Description' },
        });
        assert.strictEqual(updateRes.status, 409);
        assert.match(String(updateRes.json.error), /Investment-linked transactions cannot be modified directly/i);

        // DELETE must fail with 409 Conflict
        const deleteRes = await apiRequest('DELETE', `/api/transactions/${legacyTxId}`, {
          auth: lockUser,
        });
        assert.strictEqual(deleteRes.status, 409);
        assert.match(String(deleteRes.json.error), /Investment-linked transactions cannot be deleted directly/i);

        // Verify transaction row and account balance are completely untouched
        const afterRow = await client.query(
          `SELECT amount::text, description FROM transactions WHERE id = $1`,
          [legacyTxId]
        );
        assert.strictEqual(afterRow.rows.length, 1);
        assert.strictEqual(afterRow.rows[0].amount, '1000.00');
        assert.strictEqual(afterRow.rows[0].description, 'Legacy Linked Equity Buy');

        const balAfter = (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data
          .currentBalance;
        assert.strictEqual(balAfter, balBefore);
      } finally {
        // Clean up seeded legacy row directly so later account balance checks stay clean
        await client.query(`DELETE FROM transactions WHERE id = $1`, [legacyTxId]);
      }
    });

    it('prevents double balance reversal on concurrent delete attempts (single-connection PGlite verification)', async () => {
      const balInitial = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );

      const created = await TransactionsService.createTransaction(lockUser.userId, {
        accountId: accountAId,
        categoryId: expenseCatId,
        type: 'EXPENSE',
        amount: '350.00',
        transactionDate: '2026-04-10T10:00:00.000Z',
        description: 'Concurrent Delete Target',
      });

      const balAfterCreate = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );
      assert.strictEqual(balAfterCreate.toFixed(2), balInitial.minus('350.00').toFixed(2));

      const results = await Promise.allSettled([
        TransactionsService.deleteTransaction(lockUser.userId, created.id),
        TransactionsService.deleteTransaction(lockUser.userId, created.id),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.strictEqual(fulfilled.length, 1, 'Exactly one concurrent delete must succeed');
      assert.strictEqual(rejected.length, 1, 'Second concurrent delete must reject as not found');

      // Balance must be reversed ONCE (back to balInitial, never +350 twice)
      const balAfterDelete = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );
      assert.strictEqual(balAfterDelete.toFixed(2), balInitial.toFixed(2));
    });

    it('keeps balance synchronized with final persisted amount across concurrent updates (single-connection PGlite verification)', async () => {
      const balBefore = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );

      const created = await TransactionsService.createTransaction(lockUser.userId, {
        accountId: accountAId,
        categoryId: expenseCatId,
        type: 'EXPENSE',
        amount: '100.00',
        transactionDate: '2026-04-11T10:00:00.000Z',
        description: 'Concurrent Update Target',
      });

      const [res1, res2] = await Promise.all([
        TransactionsService.updateTransaction(lockUser.userId, created.id, {
          amount: '225.50',
          description: 'Update One',
        }),
        TransactionsService.updateTransaction(lockUser.userId, created.id, {
          amount: '410.75',
          description: 'Update Two',
        }),
      ]);
      assert.ok(res1 && res2);

      const client = await getRawPgClient();
      const persisted = await client.query(`SELECT amount::text FROM transactions WHERE id = $1`, [created.id]);
      const finalAmount = new Decimal(persisted.rows[0].amount);

      const balAfter = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );
      assert.strictEqual(
        balAfter.toFixed(2),
        balBefore.minus(finalAmount).toFixed(2),
        'Account balance must match exact final persisted expense amount'
      );

      // Clean up
      await TransactionsService.deleteTransaction(lockUser.userId, created.id);
    });

    it('preserves exact balances across opposite-order transfers (A->B and B->A) and reconciles cleanly', async () => {
      const balABefore = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );
      const balBBefore = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountBId}`, { auth: lockUser })).json.data.currentBalance
      );

      const [txAB, txBA] = await Promise.all([
        TransactionsService.createTransaction(lockUser.userId, {
          accountId: accountAId,
          destinationAccountId: accountBId,
          type: 'TRANSFER',
          amount: '1200.25',
          transactionDate: '2026-04-12T09:00:00.000Z',
          description: 'Transfer A to B',
        }),
        TransactionsService.createTransaction(lockUser.userId, {
          accountId: accountBId,
          destinationAccountId: accountAId,
          type: 'TRANSFER',
          amount: '450.75',
          transactionDate: '2026-04-12T09:05:00.000Z',
          description: 'Transfer B to A',
        }),
      ]);

      // Net change: A = -1200.25 + 450.75 = -749.50; B = +1200.25 - 450.75 = +749.50
      const balAAfterCreate = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );
      const balBAfterCreate = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountBId}`, { auth: lockUser })).json.data.currentBalance
      );
      assert.strictEqual(balAAfterCreate.toFixed(2), balABefore.minus('749.50').toFixed(2));
      assert.strictEqual(balBAfterCreate.toFixed(2), balBBefore.plus('749.50').toFixed(2));

      // Update transfer direction and amount: reverse txAB to B -> A for 300.00
      await TransactionsService.updateTransaction(lockUser.userId, txAB.id, {
        accountId: accountBId,
        destinationAccountId: accountAId,
        amount: '300.00',
      });

      // Now both transfers are B -> A: total 450.75 + 300.00 = 750.75
      const balAAfterUpdate = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data.currentBalance
      );
      const balBAfterUpdate = new Decimal(
        (await apiRequest('GET', `/api/accounts/${accountBId}`, { auth: lockUser })).json.data.currentBalance
      );
      assert.strictEqual(balAAfterUpdate.toFixed(2), balABefore.plus('750.75').toFixed(2));
      assert.strictEqual(balBAfterUpdate.toFixed(2), balBBefore.minus('750.75').toFixed(2));

      // Reconcile against AccountsService.recalculateBalance
      const recalcA = await AccountsService.recalculateBalance(lockUser.userId, accountAId);
      const recalcB = await AccountsService.recalculateBalance(lockUser.userId, accountBId);
      assert.strictEqual(recalcA.currentBalance, balAAfterUpdate.toFixed(2));
      assert.strictEqual(recalcB.currentBalance, balBAfterUpdate.toFixed(2));

      // Rollback integrity check: failed update leaves balances & record untouched
      await assert.rejects(
        () =>
          TransactionsService.updateTransaction(lockUser.userId, txBA.id, {
            amount: '999.00',
            categoryId: expenseCatId, // Invalid: category on TRANSFER
          }),
        /cannot be assigned a category/i
      );

      const balAAfterFail = (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data
        .currentBalance;
      const balBAfterFail = (await apiRequest('GET', `/api/accounts/${accountBId}`, { auth: lockUser })).json.data
        .currentBalance;
      assert.strictEqual(balAAfterFail, balAAfterUpdate.toFixed(2));
      assert.strictEqual(balBAfterFail, balBAfterUpdate.toFixed(2));

      // Delete both transfers and verify full restoration
      await TransactionsService.deleteTransaction(lockUser.userId, txAB.id);
      await TransactionsService.deleteTransaction(lockUser.userId, txBA.id);

      const balARestored = (await apiRequest('GET', `/api/accounts/${accountAId}`, { auth: lockUser })).json.data
        .currentBalance;
      const balBRestored = (await apiRequest('GET', `/api/accounts/${accountBId}`, { auth: lockUser })).json.data
        .currentBalance;
      assert.strictEqual(balARestored, balABefore.toFixed(2));
      assert.strictEqual(balBRestored, balBBefore.toFixed(2));
    });
  });

  // =========================================================================
  // HIGH-05: Transaction Amount, Account, Category & Type Validation
  // =========================================================================
  describe('HIGH-05: Transaction Amount, Account, Category & Category-Type Guards', () => {
    let valUser: AuthSession;
    let activeBankId: string;
    let secondActiveBankId: string;
    let archivedBankId: string;
    let incomeCatId: string;
    let expenseCatId: string;
    let archivedExpenseCatId: string;

    before(async () => {
      valUser = await registerAndAuthenticate('high05-user@example.com', 'HIGH-05 User');

      activeBankId = (
        await apiRequest('POST', '/api/accounts', {
          auth: valUser,
          body: { name: 'Primary Active Bank', type: 'BANK', openingBalance: '20000.00' },
        })
      ).json.data.id;

      secondActiveBankId = (
        await apiRequest('POST', '/api/accounts', {
          auth: valUser,
          body: { name: 'Secondary Active Bank', type: 'BANK', openingBalance: '10000.00' },
        })
      ).json.data.id;

      archivedBankId = (
        await apiRequest('POST', '/api/accounts', {
          auth: valUser,
          body: { name: 'Soon Archived Bank', type: 'BANK', openingBalance: '5000.00' },
        })
      ).json.data.id;

      incomeCatId = (
        await apiRequest('POST', '/api/categories', {
          auth: valUser,
          body: { name: 'HIGH05 Custom Salary', type: 'INCOME' },
        })
      ).json.data.id;

      expenseCatId = (
        await apiRequest('POST', '/api/categories', {
          auth: valUser,
          body: { name: 'HIGH05 Custom Groceries', type: 'EXPENSE' },
        })
      ).json.data.id;

      archivedExpenseCatId = (
        await apiRequest('POST', '/api/categories', {
          auth: valUser,
          body: { name: 'HIGH05 Old Subscriptions', type: 'EXPENSE' },
        })
      ).json.data.id;
    });

    it('rejects zero and negative transaction amounts on create and update at both API and service layers', async () => {
      for (const badAmount of ['0', '0.00', '-0.01', '-150.00', 'abc', '']) {
        const createRes = await apiRequest('POST', '/api/transactions', {
          auth: valUser,
          body: {
            accountId: activeBankId,
            categoryId: expenseCatId,
            type: 'EXPENSE',
            amount: badAmount,
            transactionDate: '2026-04-15',
            description: 'Invalid Amount Test',
          },
        });
        assert.strictEqual(
          createRes.status,
          400,
          `Expected 400 for POST amount="${badAmount}", got ${createRes.status}`
        );
      }

      // Direct service-level guard
      await assert.rejects(
        () =>
          TransactionsService.createTransaction(valUser.userId, {
            accountId: activeBankId,
            categoryId: expenseCatId,
            type: 'EXPENSE',
            amount: '0.00',
            transactionDate: '2026-04-15',
            description: 'Direct Zero',
          }),
        /greater than zero/i
      );

      // Valid create, then reject zero/negative on PUT
      const validCreate = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: expenseCatId,
          type: 'EXPENSE',
          amount: '250.00',
          transactionDate: '2026-04-15',
          description: 'Valid Expense',
        },
      });
      assert.strictEqual(validCreate.status, 201);
      const txId = validCreate.json.data.id;

      for (const badAmount of ['0', '0.00', '-10.00']) {
        const putRes = await apiRequest('PUT', `/api/transactions/${txId}`, {
          auth: valUser,
          body: { amount: badAmount },
        });
        assert.strictEqual(putRes.status, 400, `Expected 400 for PUT amount="${badAmount}", got ${putRes.status}`);
      }
    });

    it('rejects inactive accounts & categories on create/reassignment while preserving unchanged archived references on historical edits', async () => {
      // Create historical expense and historical transfer BEFORE archiving account/category
      const histExpRes = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: archivedBankId,
          categoryId: archivedExpenseCatId,
          type: 'EXPENSE',
          amount: '150.00',
          transactionDate: '2026-04-10',
          description: 'Historical Expense Before Archive',
        },
      });
      assert.strictEqual(histExpRes.status, 201);
      const histExpId = histExpRes.json.data.id;

      const histTransferRes = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          destinationAccountId: archivedBankId,
          type: 'TRANSFER',
          amount: '500.00',
          transactionDate: '2026-04-11',
          description: 'Historical Transfer Before Archive',
        },
      });
      assert.strictEqual(histTransferRes.status, 201);
      const histTransferId = histTransferRes.json.data.id;

      // Archive the account and category
      const toggleAcc = await apiRequest('PUT', `/api/accounts/${archivedBankId}`, {
        auth: valUser,
        body: { isActive: false },
      });
      assert.strictEqual(toggleAcc.status, 200);
      assert.strictEqual(toggleAcc.json.data.isActive, false);

      const archiveCat = await apiRequest('DELETE', `/api/categories/${archivedExpenseCatId}`, {
        auth: valUser,
      });
      assert.strictEqual(archiveCat.status, 200);
      assert.strictEqual(archiveCat.json.action, 'ARCHIVED');

      // 1. New transaction on archived source account -> 400
      const inactiveSrcCreate = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: archivedBankId,
          categoryId: expenseCatId,
          type: 'EXPENSE',
          amount: '50.00',
          transactionDate: '2026-04-15',
          description: 'Blocked Archived Source',
        },
      });
      assert.strictEqual(inactiveSrcCreate.status, 400);
      assert.match(String(inactiveSrcCreate.json.error), /archived\/inactive/i);

      // 2. New transfer to archived destination account -> 400
      const inactiveDstCreate = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          destinationAccountId: archivedBankId,
          type: 'TRANSFER',
          amount: '50.00',
          transactionDate: '2026-04-15',
          description: 'Blocked Archived Destination',
        },
      });
      assert.strictEqual(inactiveDstCreate.status, 400);
      assert.match(String(inactiveDstCreate.json.error), /Destination account is archived\/inactive/i);

      // 3. New transaction with archived category -> 400
      const inactiveCatCreate = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: archivedExpenseCatId,
          type: 'EXPENSE',
          amount: '50.00',
          transactionDate: '2026-04-15',
          description: 'Blocked Archived Category',
        },
      });
      assert.strictEqual(inactiveCatCreate.status, 400);
      assert.match(String(inactiveCatCreate.json.error), /category is archived\/inactive/i);

      // 4. Historical edit preserving unchanged archived account & unchanged archived category -> 200
      const histEditRes = await apiRequest('PUT', `/api/transactions/${histExpId}`, {
        auth: valUser,
        body: {
          description: 'Updated Historical Expense Note',
          notes: 'Audit memo added after archive',
        },
      });
      assert.strictEqual(histEditRes.status, 200, `Expected 200 for historical edit, got ${histEditRes.status}: ${JSON.stringify(histEditRes.json)}`);
      assert.strictEqual(histEditRes.json.data.accountId, archivedBankId);
      assert.strictEqual(histEditRes.json.data.categoryId, archivedExpenseCatId);
      assert.strictEqual(histEditRes.json.data.description, 'Updated Historical Expense Note');

      // Historical transfer edit preserving unchanged archived destination -> 200
      const histTransferEditRes = await apiRequest('PUT', `/api/transactions/${histTransferId}`, {
        auth: valUser,
        body: {
          description: 'Updated Historical Transfer Note',
        },
      });
      assert.strictEqual(histTransferEditRes.status, 200);
      assert.strictEqual(histTransferEditRes.json.data.destinationAccountId, archivedBankId);

      // 5. Reassigning a DIFFERENT transaction onto the archived account or archived category -> 400
      const activeTx = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: expenseCatId,
          type: 'EXPENSE',
          amount: '75.00',
          transactionDate: '2026-04-15',
          description: 'Active Expense',
        },
      });
      assert.strictEqual(activeTx.status, 201);
      const activeTxId = activeTx.json.data.id;

      const reassignAccRes = await apiRequest('PUT', `/api/transactions/${activeTxId}`, {
        auth: valUser,
        body: { accountId: archivedBankId },
      });
      assert.strictEqual(reassignAccRes.status, 400);

      const reassignCatRes = await apiRequest('PUT', `/api/transactions/${activeTxId}`, {
        auth: valUser,
        body: { categoryId: archivedExpenseCatId },
      });
      assert.strictEqual(reassignCatRes.status, 400);
    });

    it('enforces category-type matching on create & update and rejects categoryId on TRANSFER', async () => {
      // INCOME category on EXPENSE -> 400
      const wrongExpRes = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: incomeCatId,
          type: 'EXPENSE',
          amount: '100.00',
          transactionDate: '2026-04-15',
          description: 'Mismatched Expense',
        },
      });
      assert.strictEqual(wrongExpRes.status, 400);
      assert.match(String(wrongExpRes.json.error), /does not match transaction type/i);

      // EXPENSE category on INCOME -> 400
      const wrongIncRes = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: expenseCatId,
          type: 'INCOME',
          amount: '100.00',
          transactionDate: '2026-04-15',
          description: 'Mismatched Income',
        },
      });
      assert.strictEqual(wrongIncRes.status, 400);
      assert.match(String(wrongIncRes.json.error), /does not match transaction type/i);

      // Category on TRANSFER create -> 400
      const transferWithCatRes = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          destinationAccountId: secondActiveBankId,
          categoryId: expenseCatId,
          type: 'TRANSFER',
          amount: '200.00',
          transactionDate: '2026-04-15',
          description: 'Transfer With Category',
        },
      });
      assert.strictEqual(transferWithCatRes.status, 400);
      assert.match(String(transferWithCatRes.json.error), /cannot be assigned a category/i);

      // Create valid EXPENSE, then attempt switching type to INCOME while keeping EXPENSE category -> 400
      const validExp = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: expenseCatId,
          type: 'EXPENSE',
          amount: '120.00',
          transactionDate: '2026-04-15',
          description: 'Switch Type Test',
        },
      });
      assert.strictEqual(validExp.status, 201);
      const switchTxId = validExp.json.data.id;

      const mismatchSwitchRes = await apiRequest('PUT', `/api/transactions/${switchTxId}`, {
        auth: valUser,
        body: { type: 'INCOME' },
      });
      assert.strictEqual(mismatchSwitchRes.status, 400);
      assert.match(String(mismatchSwitchRes.json.error), /does not match transaction type/i);

      // Valid switch to INCOME with matching INCOME category -> 200
      const validSwitchRes = await apiRequest('PUT', `/api/transactions/${switchTxId}`, {
        auth: valUser,
        body: { type: 'INCOME', categoryId: incomeCatId },
      });
      assert.strictEqual(validSwitchRes.status, 200);
      assert.strictEqual(validSwitchRes.json.data.type, 'INCOME');
      assert.strictEqual(validSwitchRes.json.data.categoryId, incomeCatId);

      // Valid system category transaction works cleanly
      const catsRes = await apiRequest('GET', '/api/categories', { auth: valUser });
      assert.strictEqual(catsRes.status, 200);
      const systemExpenseCat = catsRes.json.data.find((c: any) => c.isSystem && c.type === 'EXPENSE' && c.isActive);
      assert.ok(systemExpenseCat, 'Expected at least one active system EXPENSE category');

      const sysCatTxRes = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          categoryId: systemExpenseCat.id,
          type: 'EXPENSE',
          amount: '45.50',
          transactionDate: '2026-04-15',
          description: 'System Category Expense',
        },
      });
      assert.strictEqual(sysCatTxRes.status, 201);
      assert.strictEqual(sysCatTxRes.json.data.categoryId, systemExpenseCat.id);

      // Create valid TRANSFER, then attempt attaching categoryId on update -> 400
      const validTransfer = await apiRequest('POST', '/api/transactions', {
        auth: valUser,
        body: {
          accountId: activeBankId,
          destinationAccountId: secondActiveBankId,
          type: 'TRANSFER',
          amount: '300.00',
          transactionDate: '2026-04-15',
          description: 'Valid Transfer',
        },
      });
      assert.strictEqual(validTransfer.status, 201);

      const attachCatToTransfer = await apiRequest('PUT', `/api/transactions/${validTransfer.json.data.id}`, {
        auth: valUser,
        body: { categoryId: expenseCatId },
      });
      assert.strictEqual(attachCatToTransfer.status, 400);
      assert.match(String(attachCatToTransfer.json.error), /cannot be assigned a category/i);
    });

    it('renders TransactionModal amount input with min="0.01" and TransactionsView guards investment-linked rows', () => {
      const modalHtml = renderToStaticMarkup(
        React.createElement(
          ToastProvider,
          null,
          React.createElement(TransactionModal, {
            isOpen: true,
            onClose: () => {},
            onSuccess: () => {},
          })
        )
      );
      assert.ok(modalHtml.includes('min="0.01"'), 'TransactionModal amount input must enforce min="0.01"');

      // Verify TransactionsView source contains investment-linked lock guards for both desktop and mobile actions
      const viewSource = fs.readFileSync(
        path.resolve(process.cwd(), 'frontend/src/features/transactions/pages/TransactionsView.tsx'),
        'utf-8'
      );
      assert.ok(
        viewSource.includes('const isInvestmentLinked = Boolean(tx.investmentTransactionId)'),
        'TransactionsView must derive isInvestmentLinked from tx.investmentTransactionId'
      );
      assert.ok(
        viewSource.includes('Investment-linked'),
        'TransactionsView must display an Investment-linked badge for legacy linked rows'
      );
      assert.ok(
        viewSource.includes('disabled={isInvestmentLinked}'),
        'TransactionsView must disable Edit/Delete controls for investment-linked rows'
      );
    });
  });

  // =========================================================================
  // HIGH-08: Historical Net Worth Trend (investmentValue, Precision, Dates)
  // =========================================================================
  describe('HIGH-08: Historical Net Worth Trend Accuracy, Precision & Date Boundaries', () => {
    it('computes calendar-safe month-end cutoffs without JS setMonth overflow drift', () => {
      // Mar 31 minus 1 month -> Feb 28 (non-leap)
      assert.strictEqual(
        NetWorthService.subtractCalendarMonthsDateOnly(new Date('2026-03-31T15:00:00.000Z'), 1),
        '2026-02-28'
      );
      // Leap year Mar 31 minus 1 month -> Feb 29
      assert.strictEqual(
        NetWorthService.subtractCalendarMonthsDateOnly(new Date('2024-03-31T15:00:00.000Z'), 1),
        '2024-02-29'
      );
      // Mar 31 minus 6 months -> Sep 30 (NOT Oct 1!)
      assert.strictEqual(
        NetWorthService.subtractCalendarMonthsDateOnly(new Date('2026-03-31T15:00:00.000Z'), 6),
        '2025-09-30'
      );
      // Aug 31 minus 6 months -> Feb 28 (NOT Mar 3!)
      assert.strictEqual(
        NetWorthService.subtractCalendarMonthsDateOnly(new Date('2026-08-31T15:00:00.000Z'), 6),
        '2026-02-28'
      );
      // 1Y from leap day 2024-02-29 -> 2023-02-28
      assert.strictEqual(
        NetWorthService.subtractCalendarMonthsDateOnly(new Date('2024-02-29T12:00:00.000Z'), 12),
        '2023-02-28'
      );
    });

    it('formats date-only YYYY-MM-DD snapshot dates in UTC without timezone day-shift', () => {
      const formatted = NetWorthService.formatSnapshotDateLabels('2026-03-31');
      assert.strictEqual(formatted.month, 'Mar 31');
      assert.strictEqual(formatted.fullDate, 'Mar 31, 2026');

      const jan1 = NetWorthService.formatSnapshotDateLabels('2026-01-01');
      assert.strictEqual(jan1.month, 'Jan 1');
      assert.strictEqual(jan1.fullDate, 'Jan 1, 2026');
    });

    it('includes investmentValue in single-snapshot (< 2) branch and satisfies assets - liabilities = netWorth', async () => {
      const singleUser = await registerAndAuthenticate('high08-single@example.com', 'HIGH-08 Single');
      const client = await getRawPgClient();

      await client.query(
        `INSERT INTO net_worth_snapshots (
           user_id, snapshot_date, account_value, asset_value, investment_value, liability_value, net_worth
         )
         VALUES ($1, '2026-03-15', '100000.10', '50000.20', '25000.30', '20000.00', '155000.60')`,
        [singleUser.userId]
      );

      const trend = await NetWorthService.getNetWorthTrend(
        singleUser.userId,
        '6M',
        new Date('2026-03-31T12:00:00.000Z')
      );

      assert.strictEqual(trend.hasSufficientHistory, false);
      assert.strictEqual(trend.history.length, 1);
      const pt = trend.history[0];
      assert.strictEqual(pt.month, 'Mar 15');
      assert.strictEqual(pt.fullDate, 'Mar 15, 2026');
      // 100000.10 + 50000.20 + 25000.30 = 175000.60 (no IEEE-754 float drift)
      assert.strictEqual(pt.assets, 175000.6);
      assert.strictEqual(pt.liabilities, 20000);
      assert.strictEqual(pt.netWorth, 155000.6);
      assert.strictEqual(
        new Decimal(pt.assets).minus(pt.liabilities).toFixed(2),
        new Decimal(pt.netWorth).toFixed(2)
      );
    });

    it('includes investmentValue across multi-snapshot (>= 2) trend, applies month-end cutoff accurately, and serves via GET /api/net-worth/trend', async () => {
      const multiUser = await registerAndAuthenticate('high08-multi@example.com', 'HIGH-08 Multi');
      const client = await getRawPgClient();

      // Reference date = 2026-03-31; 6M cutoff = 2025-09-30
      // Snapshot on 2025-09-29 must be EXCLUDED; snapshot on 2025-09-30 must be INCLUDED!
      await client.query(
        `INSERT INTO net_worth_snapshots (
           user_id, snapshot_date, account_value, asset_value, investment_value, liability_value, net_worth
         )
         VALUES
           ($1, '2025-09-29', '50000.00', '10000.00', '10000.00', '5000.00', '65000.00'),
           ($1, '2025-09-30', '100000.10', '50000.20', '50000.30', '20000.60', '180000.00'),
           ($1, '2026-01-01', '120000.00', '50000.00', '80000.00', '15000.00', '235000.00'),
           ($1, '2026-03-31', '130000.00', '55000.00', '115000.00', '12000.00', '288000.00')`,
        [multiUser.userId]
      );

      const trend = await NetWorthService.getNetWorthTrend(
        multiUser.userId,
        '6M',
        new Date('2026-03-31T18:00:00.000Z')
      );

      assert.strictEqual(trend.hasSufficientHistory, true);
      assert.strictEqual(trend.history.length, 3, 'Should include 2025-09-30 through 2026-03-31 and exclude 2025-09-29');

      assert.strictEqual(trend.history[0].fullDate, 'Sep 30, 2025');
      assert.strictEqual(trend.history[0].assets, 200000.6); // 100000.10 + 50000.20 + 50000.30
      assert.strictEqual(trend.history[0].liabilities, 20000.6);
      assert.strictEqual(trend.history[0].netWorth, 180000);

      assert.strictEqual(trend.history[1].fullDate, 'Jan 1, 2026');
      assert.strictEqual(trend.history[1].assets, 250000); // 120k + 50k + 80k
      assert.strictEqual(trend.history[1].liabilities, 15000);
      assert.strictEqual(trend.history[1].netWorth, 235000);

      assert.strictEqual(trend.history[2].fullDate, 'Mar 31, 2026');
      assert.strictEqual(trend.history[2].assets, 300000); // 130k + 55k + 115k
      assert.strictEqual(trend.history[2].liabilities, 12000);
      assert.strictEqual(trend.history[2].netWorth, 288000);

      // Every point satisfies assets - liabilities === netWorth
      for (const pt of trend.history) {
        assert.strictEqual(
          new Decimal(pt.assets).minus(pt.liabilities).toFixed(2),
          new Decimal(pt.netWorth).toFixed(2),
          `Accounting identity failed for ${pt.fullDate}`
        );
      }

      // Percentage change: (288000 - 180000) / 180000 * 100 = 60.0%
      assert.strictEqual(trend.percentageChange, 60);
      assert.strictEqual(trend.isPositive, true);

      // Verify HTTP route returns valid payload with current date
      const apiRes = await apiRequest('GET', '/api/net-worth/trend?period=1Y', { auth: multiUser });
      assert.strictEqual(apiRes.status, 200);
      assert.strictEqual(apiRes.json.success, true);
      assert.ok(Array.isArray(apiRes.json.data.history));
    });

    it('handles zero/missing historical investment values safely without NaN', async () => {
      const safeUser = await registerAndAuthenticate('high08-nullsafe@example.com', 'HIGH-08 Safe');
      const client = await getRawPgClient();

      await client.query(
        `INSERT INTO net_worth_snapshots (
           user_id, snapshot_date, account_value, asset_value, investment_value, liability_value, net_worth
         )
         VALUES
           ($1, '2026-02-01', '10000.00', '0.00', '0.00', '2000.00', '8000.00'),
           ($1, '2026-03-01', '12000.00', '0.00', '0.00', '2000.00', '10000.00')`,
        [safeUser.userId]
      );

      const trend = await NetWorthService.getNetWorthTrend(
        safeUser.userId,
        '6M',
        new Date('2026-03-15T12:00:00.000Z')
      );
      assert.strictEqual(trend.hasSufficientHistory, true);
      assert.strictEqual(trend.history[0].assets, 10000);
      assert.strictEqual(trend.history[1].assets, 12000);
      assert.strictEqual(trend.percentageChange, 25);
    });
  });
});

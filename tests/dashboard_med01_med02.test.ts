/**
 * Final Targeted Remediation — MED-01 & MED-02 Dashboard Regression Tests
 *
 * Covers:
 *  - MED-01: Strict validation of `months` (1..24 integer) on GET /api/dashboard/income-expense-trend
 *            and `period` ('current_month' | 'last_30_days' | 'all_time') on GET /api/dashboard/expense-allocation
 *  - MED-02: Deterministic Asia/Kolkata (IST, +05:30) month boundary calculations, exclusive next-month
 *            upper bounds, future-dated transaction exclusion, and IST calendar-month trend grouping
 *            across IST/UTC rollover boundaries independent of server/DB session timezone.
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'dashboard_med01_med02_test_jwt_secret_minimum_64_characters_long_xx';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { DashboardService } from '../backend/src/services/dashboard.service.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';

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

describe('Dashboard MED-01 Query Validation & MED-02 IST Month Boundaries', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let session: AuthSession;
  let bankAccountId: string;
  let incomeCategoryId: string;
  let foodCategoryId: string;
  let travelCategoryId: string;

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
    resetAllRateLimiters();
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl },
    });
    assert.equal(csrfRes.status, 200);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const anonCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        Origin: baseUrl,
        'Content-Type': 'application/json',
        Cookie: anonCookies.join('; '),
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({
        name,
        email,
        password: 'DashboardTestPassword123!',
        currency: 'INR',
      }),
    });
    assert.equal(regRes.status, 201);
    const regJson = (await regRes.json()) as {
      success: boolean;
      data: { user: { id: string; email: string }; csrfToken: string };
    };
    const sessionCookies = getSetCookies(regRes.headers).map((c) => c.split(';')[0]);
    return {
      userId: regJson.data.user.id,
      email: regJson.data.user.email,
      cookieHeader: sessionCookies.join('; '),
      csrfToken: regJson.data.csrfToken,
    };
  }

  async function insertTx(params: {
    userId: string;
    accountId: string;
    categoryId: string;
    type: 'INCOME' | 'EXPENSE';
    amount: string;
    isoDate: string;
    description: string;
  }) {
    const client = await getRawPgClient();
    await client.query(
      `INSERT INTO transactions (id, user_id, account_id, category_id, type, amount, transaction_date, description)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6::timestamptz, $7)`,
      [
        params.userId,
        params.accountId,
        params.categoryId,
        params.type,
        params.amount,
        params.isoDate,
        params.description,
      ]
    );
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-dashboard-med-'));
    await closeDb();
    await initDb({ dataDir: tmpDir });
    await runMigrations();

    const app = createApp({
      isDbReady: () => true,
      checkDatabaseHealth: async () => true,
    });
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    session = await registerAndAuthenticate('dashboard-med@example.com', 'Dashboard Tester');

    const acc = await AccountsService.createAccount(session.userId, {
      name: 'Primary Savings',
      type: 'BANK',
      openingBalance: '100000.00',
      currency: 'INR',
    });
    bankAccountId = acc.id;

    const client = await getRawPgClient();
    const catRes = await client.query(
      `SELECT id, name, type FROM categories WHERE is_system = TRUE`
    );
    incomeCategoryId = catRes.rows.find((c: any) => c.type === 'INCOME')!.id;
    foodCategoryId = catRes.rows.find((c: any) => c.name === 'Food & Dining')!.id;
    travelCategoryId = catRes.rows.find((c: any) => c.name === 'Travel & Transport')!.id;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('MED-01 — Dashboard Query Parameter Validation', () => {
    it('1. GET /api/dashboard/income-expense-trend?months=0 returns HTTP 400', async () => {
      const res = await apiRequest('GET', '/api/dashboard/income-expense-trend?months=0');
      assert.equal(res.status, 400);
      assert.equal(res.json.success, false);
      assert.match(res.json.error, /months/i);
    });

    it('2. GET /api/dashboard/income-expense-trend?months=-1 returns HTTP 400', async () => {
      const res = await apiRequest('GET', '/api/dashboard/income-expense-trend?months=-1');
      assert.equal(res.status, 400);
      assert.equal(res.json.success, false);
    });

    it('3. GET /api/dashboard/income-expense-trend rejects non-numeric, decimal, NaN, empty, and duplicate months with HTTP 400', async () => {
      const invalidQueries = [
        'months=abc',
        'months=NaN',
        'months=6.5',
        'months=6abc',
        'months=',
        'months=6&months=12',
      ];
      for (const qs of invalidQueries) {
        const res = await apiRequest('GET', `/api/dashboard/income-expense-trend?${qs}`);
        assert.equal(res.status, 400, `Expected 400 for ?${qs}, got ${res.status}`);
        assert.equal(res.json.success, false);
      }
    });

    it('4. GET /api/dashboard/income-expense-trend?months=25 and excessively large values return HTTP 400', async () => {
      for (const value of ['25', '100', '1000000']) {
        const res = await apiRequest('GET', `/api/dashboard/income-expense-trend?months=${value}`);
        assert.equal(res.status, 400, `Expected 400 for months=${value}`);
        assert.equal(res.json.success, false);
      }
    });

    it('5. GET /api/dashboard/income-expense-trend accepts valid months=6 (plus 1, 24, and default) with unchanged response format', async () => {
      const resDefault = await apiRequest('GET', '/api/dashboard/income-expense-trend');
      assert.equal(resDefault.status, 200);
      assert.equal(resDefault.json.success, true);
      assert.equal(resDefault.json.data.length, 6);

      const res6 = await apiRequest('GET', '/api/dashboard/income-expense-trend?months=6');
      assert.equal(res6.status, 200);
      assert.equal(res6.json.success, true);
      assert.equal(res6.json.data.length, 6);

      const point = res6.json.data[0];
      assert.equal(typeof point.month, 'string');
      assert.equal(typeof point.fullLabel, 'string');
      assert.equal(typeof point.income, 'number');
      assert.equal(typeof point.expense, 'number');
      assert.equal(typeof point.savings, 'number');
      assert.equal(typeof point.savingsRate, 'number');

      const res1 = await apiRequest('GET', '/api/dashboard/income-expense-trend?months=1');
      assert.equal(res1.status, 200);
      assert.equal(res1.json.data.length, 1);

      const res24 = await apiRequest('GET', '/api/dashboard/income-expense-trend?months=24');
      assert.equal(res24.status, 200);
      assert.equal(res24.json.data.length, 24);
    });

    it('6. GET /api/dashboard/expense-allocation rejects invalid period values with HTTP 400 instead of returning all-time data', async () => {
      const invalidQueries = [
        'period=invalid',
        'period=ALL_TIME',
        'period=this_month',
        'period=',
        'period=current_month&period=all_time',
      ];
      for (const qs of invalidQueries) {
        const res = await apiRequest('GET', `/api/dashboard/expense-allocation?${qs}`);
        assert.equal(res.status, 400, `Expected 400 for ?${qs}, got ${res.status}`);
        assert.equal(res.json.success, false);
      }
    });

    it('7. GET /api/dashboard/expense-allocation supports all three valid periods and default with unchanged response format', async () => {
      const resDefault = await apiRequest('GET', '/api/dashboard/expense-allocation');
      assert.equal(resDefault.status, 200);
      assert.equal(resDefault.json.success, true);
      assert.equal(resDefault.json.data.period, 'current_month');
      assert.equal(typeof resDefault.json.data.totalExpense, 'string');
      assert.ok(Array.isArray(resDefault.json.data.categories));

      for (const period of ['current_month', 'last_30_days', 'all_time']) {
        const res = await apiRequest('GET', `/api/dashboard/expense-allocation?period=${period}`);
        assert.equal(res.status, 200, `Expected 200 for period=${period}`);
        assert.equal(res.json.success, true);
        assert.equal(res.json.data.period, period);
        assert.equal(typeof res.json.data.totalExpense, 'string');
        assert.ok(Array.isArray(res.json.data.categories));
      }
    });
  });

  describe('MED-02 — IST Month Boundary Accuracy & Future Transaction Exclusion', () => {
    it('8. Computes IST first-day month window deterministically during the 00:00–05:29 IST / prior-day UTC overlap', () => {
      // 2026-04-30T19:00:00.000Z == 2026-05-01 00:30:00 IST (1st day of May in IST, still Apr 30 in UTC)
      const refInstant = new Date('2026-04-30T19:00:00.000Z');
      const win = DashboardService.getCurrentIstMonthWindow(refInstant);

      assert.equal(win.year, 2026);
      assert.equal(win.month, 5);
      assert.equal(win.key, '2026-05');
      assert.equal(win.label, 'May');
      assert.equal(win.fullLabel, 'May 2026');
      assert.equal(win.startIso, '2026-04-30T18:30:00.000Z');
      assert.equal(win.nextMonthStartIso, '2026-05-31T18:30:00.000Z');

      // Year rollover: 2026-12-31T18:30:00.000Z == 2027-01-01 00:00:00 IST
      const newYearIst = DashboardService.getCurrentIstMonthWindow(new Date('2026-12-31T18:30:00.000Z'));
      assert.equal(newYearIst.key, '2027-01');
      assert.equal(newYearIst.startIso, '2026-12-31T18:30:00.000Z');
      assert.equal(newYearIst.nextMonthStartIso, '2027-01-31T18:30:00.000Z');
    });

    it('9 & 10. Enforces exact IST first-day, last-day, and exclusive next-month bounds and excludes future-dated transactions in getSummary and getExpenseAllocation', async () => {
      const boundaryUser = await registerAndAuthenticate(
        'dashboard-ist-bounds@example.com',
        'IST Bounds Tester'
      );
      const acc = await AccountsService.createAccount(boundaryUser.userId, {
        name: 'IST Checking',
        type: 'BANK',
        openingBalance: '50000.00',
        currency: 'INR',
      });

      // Deterministic reference instant: 2026-05-01 00:30:00 IST (still 2026-04-30 in UTC!)
      const refMay1EarlyIst = new Date('2026-04-30T19:00:00.000Z');

      // (a) Just before May 1 IST start: 2026-04-30 23:59:59.999 IST -> must be EXCLUDED from May
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '10000.00',
        isoDate: '2026-04-30T18:29:59.999Z',
        description: 'April Last Instant Income',
      });
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: foodCategoryId,
        type: 'EXPENSE',
        amount: '500.00',
        isoDate: '2026-04-30T18:29:59.999Z',
        description: 'April Last Instant Expense',
      });

      // (b) Exact May 1 IST start: 2026-05-01 00:00:00.000 IST -> must be INCLUDED in May
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '40000.00',
        isoDate: '2026-04-30T18:30:00.000Z',
        description: 'May First Instant Income',
      });
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: foodCategoryId,
        type: 'EXPENSE',
        amount: '1200.00',
        isoDate: '2026-04-30T18:30:00.000Z',
        description: 'May First Instant Food',
      });

      // (c) Last instant of May IST: 2026-05-31 23:59:59.999 IST -> must be INCLUDED in May
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: travelCategoryId,
        type: 'EXPENSE',
        amount: '800.00',
        isoDate: '2026-05-31T18:29:59.999Z',
        description: 'May Last Instant Travel',
      });

      // (d) Exact June 1 IST start (next month / future-dated): 2026-06-01 00:00:00.000 IST -> must be EXCLUDED from May
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '99999.00',
        isoDate: '2026-05-31T18:30:00.000Z',
        description: 'June First Instant Future Income',
      });
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: foodCategoryId,
        type: 'EXPENSE',
        amount: '7777.00',
        isoDate: '2026-05-31T18:30:00.000Z',
        description: 'June First Instant Future Expense',
      });

      // (e) Far future transaction (July 2026) -> must be EXCLUDED from May
      await insertTx({
        userId: boundaryUser.userId,
        accountId: acc.id,
        categoryId: foodCategoryId,
        type: 'EXPENSE',
        amount: '3333.00',
        isoDate: '2026-07-15T10:00:00.000Z',
        description: 'July Future Expense',
      });

      // Verify getSummary at refMay1EarlyIst
      const summary = await DashboardService.getSummary(boundaryUser.userId, refMay1EarlyIst);
      assert.equal(summary.monthlyIncome, '40000.00');
      assert.equal(summary.monthlyExpenses, '2000.00');
      assert.equal(summary.monthlySavings, '38000.00');
      assert.equal(summary.savingsRate, 95);

      // Verify getExpenseAllocation('current_month') at refMay1EarlyIst
      const currentMonthAlloc = await DashboardService.getExpenseAllocation(
        boundaryUser.userId,
        'current_month',
        refMay1EarlyIst
      );
      assert.equal(currentMonthAlloc.period, 'current_month');
      assert.equal(currentMonthAlloc.totalExpense, '2000.00');
      assert.equal(currentMonthAlloc.categories.length, 2);
      assert.equal(currentMonthAlloc.categories[0].categoryName, 'Food & Dining');
      assert.equal(currentMonthAlloc.categories[0].amount, 1200);
      assert.equal(currentMonthAlloc.categories[0].percentage, 60);
      assert.equal(currentMonthAlloc.categories[1].categoryName, 'Travel & Transport');
      assert.equal(currentMonthAlloc.categories[1].amount, 800);
      assert.equal(currentMonthAlloc.categories[1].percentage, 40);

      // Verify all_time still includes all historical + future expense records (500 + 1200 + 800 + 7777 + 3333 = 13610)
      const allTimeAlloc = await DashboardService.getExpenseAllocation(
        boundaryUser.userId,
        'all_time',
        refMay1EarlyIst
      );
      assert.equal(allTimeAlloc.period, 'all_time');
      assert.equal(allTimeAlloc.totalExpense, '13610.00');
    });

    it('11. Groups income-expense trend strictly by IST calendar month across IST/UTC boundaries and excludes future months', async () => {
      const trendUser = await registerAndAuthenticate(
        'dashboard-ist-trend@example.com',
        'IST Trend Tester'
      );
      const acc = await AccountsService.createAccount(trendUser.userId, {
        name: 'Trend Bank',
        type: 'BANK',
        openingBalance: '25000.00',
        currency: 'INR',
      });

      // Reference: 2026-02-01 01:00:00 IST == 2026-01-31T19:30:00.000Z (spans Dec 2025, Jan 2026, Feb 2026 for 3 months)
      const refFeb1EarlyIst = new Date('2026-01-31T19:30:00.000Z');

      // Dec 31 2025 23:30 IST (2025-12-31T18:00:00.000Z) -> Dec 2025
      await insertTx({
        userId: trendUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '30000.00',
        isoDate: '2025-12-31T18:00:00.000Z',
        description: 'Dec 2025 Late IST Salary',
      });

      // Jan 1 2026 00:15 IST (2025-12-31T18:45:00.000Z — still Dec 2025 in UTC!) -> must bucket into Jan 2026!
      await insertTx({
        userId: trendUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '50000.00',
        isoDate: '2025-12-31T18:45:00.000Z',
        description: 'Jan 2026 Midnight IST Bonus',
      });
      await insertTx({
        userId: trendUser.userId,
        accountId: acc.id,
        categoryId: foodCategoryId,
        type: 'EXPENSE',
        amount: '10000.00',
        isoDate: '2026-01-31T18:29:59.000Z', // Jan 31 2026 23:59:59 IST -> Jan 2026
        description: 'Jan 2026 Last Second IST Expense',
      });

      // Feb 1 2026 00:00 IST (2026-01-31T18:30:00.000Z — still Jan 2026 in UTC!) -> must bucket into Feb 2026!
      await insertTx({
        userId: trendUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '20000.00',
        isoDate: '2026-01-31T18:30:00.000Z',
        description: 'Feb 2026 First Instant IST Income',
      });
      await insertTx({
        userId: trendUser.userId,
        accountId: acc.id,
        categoryId: travelCategoryId,
        type: 'EXPENSE',
        amount: '4000.00',
        isoDate: '2026-02-28T18:29:59.000Z', // Feb 28 2026 23:59:59 IST -> Feb 2026
        description: 'Feb 2026 Last Second IST Expense',
      });

      // Mar 1 2026 00:00 IST (2026-02-28T18:30:00.000Z — future relative to Feb 2026) -> must be EXCLUDED
      await insertTx({
        userId: trendUser.userId,
        accountId: acc.id,
        categoryId: incomeCategoryId,
        type: 'INCOME',
        amount: '88888.00',
        isoDate: '2026-02-28T18:30:00.000Z',
        description: 'Mar 2026 Future Income',
      });

      const client = await getRawPgClient();
      // Deliberately set PostgreSQL session timezone to UTC to prove grouping does NOT depend on PG session TZ
      await client.query(`SET TIME ZONE 'UTC'`);

      const trend = await DashboardService.getIncomeExpenseTrend(trendUser.userId, 3, refFeb1EarlyIst);
      assert.equal(trend.length, 3);

      assert.deepEqual(trend[0], {
        month: 'Dec',
        fullLabel: 'December 2025',
        income: 30000,
        expense: 0,
        savings: 30000,
        savingsRate: 100,
      });
      assert.deepEqual(trend[1], {
        month: 'Jan',
        fullLabel: 'January 2026',
        income: 50000,
        expense: 10000,
        savings: 40000,
        savingsRate: 80,
      });
      assert.deepEqual(trend[2], {
        month: 'Feb',
        fullLabel: 'February 2026',
        income: 20000,
        expense: 4000,
        savings: 16000,
        savingsRate: 80,
      });
    });

    it('12. Preserves GET /api/dashboard/summary HTTP response contract completely', async () => {
      const res = await apiRequest('GET', '/api/dashboard/summary');
      assert.equal(res.status, 200);
      assert.equal(res.json.success, true);

      const d = res.json.data;
      const expectedStringFields = [
        'netWorth',
        'totalAssets',
        'totalLiabilities',
        'totalAccountBalance',
        'liquidAssets',
        'physicalAssetsValue',
        'investmentValue',
        'totalMonthlyEmi',
        'monthlyIncome',
        'monthlyExpenses',
        'monthlySavings',
      ];
      for (const field of expectedStringFields) {
        assert.equal(typeof d[field], 'string', `Expected string field ${field}`);
      }
      assert.equal(typeof d.savingsRate, 'number');
      assert.ok(Array.isArray(d.recentTransactions));
      assert.equal(typeof d.accountsCount, 'number');
      assert.equal(typeof d.assetsCount, 'number');
      assert.equal(typeof d.liabilitiesCount, 'number');
      assert.equal(typeof d.investmentsCount, 'number');
    });
  });
});

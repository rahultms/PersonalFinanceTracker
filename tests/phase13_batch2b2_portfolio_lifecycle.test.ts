/**
 * Phase 13 — Sub-Batch 2B.2: Portfolio Active Filter Parity & Holding Lifecycle Regression Suite
 *
 * Covers confirmed MED-06 findings M6-01, M6-02, and M6-03 across service layer, database state,
 * and live Express HTTP API routes:
 *  - M6-01: Active/inactive filtering parity for investment accounts & instruments across all
 *           active portfolio views (summary, account summary, allocation by type/account,
 *           holdings, account cards, analytics, yearly performance, net worth) while keeping
 *           historical transaction records fully accessible.
 *  - M6-02: Full SELL marks holding is_active = FALSE (Decimal-safe, including fractional units)
 *           without deleting the holding row or its transaction history; partial SELL keeps
 *           holding is_active = TRUE.
 *  - M6-03: Subsequent BUY (and RIGHTS_ISSUE / full-SELL deletion reversal) reactivates the
 *           existing inactive holding row (is_active = TRUE), recalculates cost basis via
 *           Decimal.js, creates zero duplicates, and restores it to active portfolio views.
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
  process.env.JWT_SECRET || 'phase13_batch2b2_portfolio_lifecycle_jwt_secret_minimum_64_chars';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';

import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';
import { InvestmentAnalyticsService } from '../backend/src/services/investment-analytics.service.ts';
import { NetWorthService } from '../backend/src/services/networth.service.ts';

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

describe('Phase 13 — Sub-Batch 2B.2: Portfolio Active Filter Parity & Holding Lifecycle (MED-06)', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let userA: AuthSession;
  let userB: AuthSession;

  async function apiRequest(
    method: string,
    urlPath: string,
    options: {
      auth?: AuthSession | null;
      body?: unknown;
      includeCsrf?: boolean;
    } = {}
  ): Promise<{ status: number; json: any }> {
    const auth = options.auth === undefined ? userA : options.auth;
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

  async function registerAndLogin(email: string, name: string): Promise<AuthSession> {
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl },
    });
    assert.equal(csrfRes.status, 200);
    const csrfJson = (await csrfRes.json()) as { csrfToken: string };
    const preAuthCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);

    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: preAuthCookies.join('; '),
        'X-CSRF-Token': csrfJson.csrfToken,
      },
      body: JSON.stringify({ email, password: 'StrongPassword#2026!', name, currency: 'INR' }),
    });
    assert.equal(res.status, 201, `register ${email} must succeed`);
    const body = (await res.json()) as any;
    const authCookies = getSetCookies(res.headers).map((c) => c.split(';')[0]);
    const cookieHeader = authCookies.join('; ');

    const authCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      method: 'GET',
      headers: { Origin: baseUrl, Cookie: cookieHeader },
    });
    assert.equal(authCsrfRes.status, 200);
    const authCsrfJson = (await authCsrfRes.json()) as { csrfToken: string };
    const refreshedCookies = getSetCookies(authCsrfRes.headers).map((c) => c.split(';')[0]);

    const mergedMap = new Map<string, string>();
    for (const c of [...authCookies, ...refreshedCookies]) {
      const eq = c.indexOf('=');
      if (eq > 0) mergedMap.set(c.slice(0, eq), c);
    }

    return {
      userId: body.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: authCsrfJson.csrfToken,
    };
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-batch2b2-'));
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

    userA = await registerAndLogin('batch2b2_user_a@example.com', 'Batch2B2 User A');
    userB = await registerAndLogin('batch2b2_user_b@example.com', 'Batch2B2 User B');
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // =========================================================================
  // 1 & 3. M6-01: Inactive Investment Accounts Excluded Consistently + History Preserved
  // =========================================================================
  it('1. M6-01: Archived investment account is excluded from all active portfolio queries while historical transactions remain accessible', async () => {
    const user = await registerAndLogin('m601_acc_user@example.com', 'M601 Account User');

    const activeBroker = await InvestmentAccountsService.createAccount(user.userId, {
      name: 'Zerodha Active',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });
    const archivedBroker = await InvestmentAccountsService.createAccount(user.userId, {
      name: 'Groww To Archive',
      platform: 'Groww',
      accountType: 'BROKER',
    });

    const instActive = await InvestmentInstrumentsService.createInstrument(user.userId, {
      name: 'Infosys Ltd',
      instrumentType: 'STOCK',
      symbol: 'INFY',
      exchange: 'NSE',
    });
    const instInArchivedAcc = await InvestmentInstrumentsService.createInstrument(user.userId, {
      name: 'TCS Ltd',
      instrumentType: 'STOCK',
      symbol: 'TCS',
      exchange: 'NSE',
    });

    // BUY on active broker: 10 * 1000 = 10000
    await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: activeBroker.id,
      instrumentId: instActive.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-10T06:00:00.000Z',
      quantity: '10',
      price: '1000.00',
      grossAmount: '10000.00',
      netAmount: '10000.00',
    });

    // BUY on soon-to-be-archived broker: 5 * 4000 = 20000 + dividend 500
    const archivedBuyTx = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: archivedBroker.id,
      instrumentId: instInArchivedAcc.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-12T06:00:00.000Z',
      quantity: '5',
      price: '4000.00',
      grossAmount: '20000.00',
      netAmount: '20000.00',
    });
    const archivedDivTx = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: archivedBroker.id,
      instrumentId: instInArchivedAcc.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2026-02-01T06:00:00.000Z',
      quantity: '0',
      price: '0',
      grossAmount: '500.00',
      netAmount: '500.00',
    });

    // Archive second broker via HTTP endpoint
    const archiveRes = await apiRequest('DELETE', `/api/investments/accounts/${archivedBroker.id}`, {
      auth: user,
    });
    assert.equal(archiveRes.status, 200);

    // Active portfolio summary excludes archived broker completely
    const summaryRes = await apiRequest('GET', '/api/investments/portfolio/summary', { auth: user });
    assert.equal(summaryRes.status, 200);
    assert.equal(summaryRes.json.data.totalInvested, '10000.00');
    assert.equal(summaryRes.json.data.currentValue, '10000.00');
    assert.equal(summaryRes.json.data.holdingsCount, 1);
    assert.equal(summaryRes.json.data.accountsCount, 1);
    assert.equal(summaryRes.json.data.dividendIncome, '0.00');

    // Allocation by type excludes archived broker
    const allocTypeRes = await apiRequest('GET', '/api/investments/portfolio/allocation-by-type', { auth: user });
    assert.equal(allocTypeRes.status, 200);
    assert.equal(allocTypeRes.json.data.totalInvested, '10000.00');
    assert.equal(allocTypeRes.json.data.currentValue, '10000.00');
    assert.equal(allocTypeRes.json.data.allocations.length, 1);
    assert.equal(allocTypeRes.json.data.allocations[0].count, 1);

    // Allocation by account excludes archived broker
    const allocAccRes = await apiRequest('GET', '/api/investments/portfolio/allocation-by-account', { auth: user });
    assert.equal(allocAccRes.status, 200);
    assert.equal(allocAccRes.json.data.totalValue, '10000.00');
    assert.equal(allocAccRes.json.data.accounts.length, 1);
    assert.equal(allocAccRes.json.data.accounts[0].accountId, activeBroker.id);

    // Active holdings & active accounts exclude archived broker
    const holdingsRes = await apiRequest('GET', '/api/investments/holdings', { auth: user });
    assert.equal(holdingsRes.status, 200);
    assert.equal(holdingsRes.json.data.length, 1);
    assert.equal(holdingsRes.json.data[0].investmentAccountId, activeBroker.id);

    const accountsRes = await apiRequest('GET', '/api/investments/accounts', { auth: user });
    assert.equal(accountsRes.status, 200);
    assert.equal(accountsRes.json.data.length, 1);
    assert.equal(accountsRes.json.data[0].id, activeBroker.id);

    // Analytics & yearly performance exclude archived broker
    const analytics = await InvestmentAnalyticsService.getPortfolioAnalytics(user.userId, { period: 'ALL' });
    assert.equal(analytics.summary.currentValue, '10000.00');
    assert.equal(analytics.activity.buyCount, 1);
    assert.equal(analytics.activity.dividendCount, 0);
    assert.equal(analytics.activity.totalContributions, '10000.00');
    assert.equal(analytics.assetAllocation.byAccount.accounts.length, 1);

    const yearly = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(user.userId, { year: 2026 });
    assert.equal(yearly.summary.totalContributions, '10000.00');
    assert.equal(yearly.summary.totalInvested, '10000.00');

    // Net worth excludes archived broker holdings
    const nw = await NetWorthService.calculateNetWorth(user.userId);
    assert.equal(nw.investmentAssets, '10000.00');
    assert.equal(nw.investmentsCount, 1);

    // Archived account summary request is rejected as not found
    const archivedAccSummary = await apiRequest('GET', `/api/investments/accounts/${archivedBroker.id}/summary`, {
      auth: user,
    });
    assert.equal(archivedAccSummary.status, 404);

    // Historical transactions remain fully accessible via list and single GET!
    const txListRes = await apiRequest('GET', '/api/investments/transactions?limit=50', { auth: user });
    assert.equal(txListRes.status, 200);
    assert.equal(txListRes.json.data.items.length, 3);
    const ids = txListRes.json.data.items.map((t: any) => t.id);
    assert.ok(ids.includes(archivedBuyTx.id), 'Archived account BUY transaction must remain in history');
    assert.ok(ids.includes(archivedDivTx.id), 'Archived account DIVIDEND transaction must remain in history');

    const singleTxRes = await apiRequest('GET', `/api/investments/transactions/${archivedBuyTx.id}`, { auth: user });
    assert.equal(singleTxRes.status, 200);
    assert.equal(singleTxRes.json.data.id, archivedBuyTx.id);
    assert.equal(singleTxRes.json.data.accountName, 'Groww To Archive');
  });

  // =========================================================================
  // 2 & 3. M6-01: Inactive Instruments Excluded Consistently Across All Active Portfolio Views
  // =========================================================================
  it('2. M6-01: Archived instrument is excluded from allocation-by-account, account totals, summary, analytics, and net worth while preserving history', async () => {
    const user = await registerAndLogin('m601_inst_user@example.com', 'M601 Instrument User');

    const broker = await InvestmentAccountsService.createAccount(user.userId, {
      name: 'Primary Demat',
      platform: 'Zerodha',
      accountType: 'DEMAT',
    });
    const emptyBroker = await InvestmentAccountsService.createAccount(user.userId, {
      name: 'Secondary Empty Demat',
      platform: 'Upstox',
      accountType: 'DEMAT',
    });

    const keepInst = await InvestmentInstrumentsService.createInstrument(user.userId, {
      name: 'HDFC Bank',
      instrumentType: 'STOCK',
      symbol: 'HDFCBANK',
      exchange: 'NSE',
    });
    const archiveInst = await InvestmentInstrumentsService.createInstrument(user.userId, {
      name: 'Delisted Legacy Co',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'LEGACYMF',
    });

    // Active instrument BUY: 10 * 1500 = 15000
    await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: broker.id,
      instrumentId: keepInst.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-05T06:00:00.000Z',
      quantity: '10',
      price: '1500.00',
      grossAmount: '15000.00',
      netAmount: '15000.00',
    });

    // Soon-to-be-archived instrument BUY: 100 * 250 = 25000 + dividend 1000 + partial sell with realized PnL
    const archivedInstBuy = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: broker.id,
      instrumentId: archiveInst.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-06T06:00:00.000Z',
      quantity: '100',
      price: '250.00',
      grossAmount: '25000.00',
      netAmount: '25000.00',
    });
    const archivedInstSell = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: broker.id,
      instrumentId: archiveInst.id,
      transactionType: 'SELL',
      transactionDate: '2026-01-20T06:00:00.000Z',
      quantity: '20',
      price: '300.00',
      grossAmount: '6000.00',
      netAmount: '6000.00',
    });
    await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: broker.id,
      instrumentId: archiveInst.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2026-02-10T06:00:00.000Z',
      quantity: '0',
      price: '0',
      grossAmount: '1000.00',
      netAmount: '1000.00',
    });

    // Archive instrument via HTTP endpoint
    const archiveInstRes = await apiRequest('DELETE', `/api/investments/instruments/${archiveInst.id}`, {
      auth: user,
    });
    assert.equal(archiveInstRes.status, 200);

    // 1. PortfolioService.getPortfolioSummary excludes archived instrument holdings AND tx aggregates
    const summary = await PortfolioService.getPortfolioSummary(user.userId);
    assert.equal(summary.totalInvested, '15000.00');
    assert.equal(summary.currentValue, '15000.00');
    assert.equal(summary.holdingsCount, 1);
    assert.equal(summary.realizedPnl, '0.00');
    assert.equal(summary.dividendIncome, '0.00');
    assert.equal(summary.totalCapitalContributed, '15000.00');

    // 2. PortfolioService.getAccountSummary excludes archived instrument holdings AND tx aggregates
    const accSummary = await PortfolioService.getAccountSummary(user.userId, broker.id);
    assert.equal(accSummary.totalInvested, '15000.00');
    assert.equal(accSummary.currentValue, '15000.00');
    assert.equal(accSummary.holdingsCount, 1);
    assert.equal(accSummary.realizedPnl, '0.00');
    assert.equal(accSummary.dividendIncome, '0.00');

    // 3. PortfolioService.getAllocationByAccount excludes archived instrument AND preserves empty active account!
    const allocByAcc = await PortfolioService.getAllocationByAccount(user.userId);
    assert.equal(allocByAcc.totalValue, '15000.00');
    assert.equal(allocByAcc.accounts.length, 2);
    const primaryAlloc = allocByAcc.accounts.find((a) => a.accountId === broker.id);
    const emptyAlloc = allocByAcc.accounts.find((a) => a.accountId === emptyBroker.id);
    assert.ok(primaryAlloc);
    assert.equal(primaryAlloc.investedAmount, '15000.00');
    assert.equal(primaryAlloc.currentValue, '15000.00');
    assert.equal(primaryAlloc.holdingsCount, 1);
    assert.equal(primaryAlloc.percentage, 100);
    assert.ok(emptyAlloc);
    assert.equal(emptyAlloc.investedAmount, '0.00');
    assert.equal(emptyAlloc.currentValue, '0.00');
    assert.equal(emptyAlloc.holdingsCount, 0);

    // 4. PortfolioService.getAllocationByType excludes archived instrument
    const allocByType = await PortfolioService.getAllocationByType(user.userId);
    assert.equal(allocByType.totalInvested, '15000.00');
    assert.equal(allocByType.currentValue, '15000.00');
    assert.equal(allocByType.allocations.length, 1);
    assert.equal(allocByType.allocations[0].instrumentType, 'STOCK');

    // 5. InvestmentAccountsService.listAccounts & getAccountById totals exclude archived instrument
    const accList = await InvestmentAccountsService.listAccounts(user.userId, false);
    const primaryCard = accList.find((a: any) => a.id === broker.id);
    assert.ok(primaryCard);
    assert.equal(primaryCard.holdingsCount, 1);
    assert.equal(Number(primaryCard.currentValue), 15000);
    assert.equal(Number(primaryCard.investedAmount), 15000);

    const primaryById = await InvestmentAccountsService.getAccountById(user.userId, broker.id);
    assert.equal(primaryById.holdingsCount, 1);
    assert.equal(Number(primaryById.currentValue), 15000);
    assert.equal(Number(primaryById.investedAmount), 15000);

    // 6. Active holdings list excludes archived instrument; includeInactive includes it
    const activeHoldings = await InvestmentHoldingsService.listHoldings(user.userId, { includeInactive: false });
    assert.equal(activeHoldings.length, 1);
    assert.equal(activeHoldings[0].instrumentId, keepInst.id);

    const allHoldings = await InvestmentHoldingsService.listHoldings(user.userId, { includeInactive: true });
    assert.equal(allHoldings.length, 2);

    // 7. Analytics & NetWorth exclude archived instrument
    const analytics = await InvestmentAnalyticsService.getPortfolioAnalytics(user.userId, { period: 'ALL' });
    assert.equal(analytics.summary.currentValue, '15000.00');
    assert.equal(analytics.activity.buyCount, 1);
    assert.equal(analytics.activity.sellCount, 0);
    assert.equal(analytics.activity.dividendCount, 0);
    assert.equal(analytics.assetAllocation.byInstrument.instruments.length, 1);

    const nw = await NetWorthService.calculateNetWorth(user.userId);
    assert.equal(nw.investmentAssets, '15000.00');
    assert.equal(nw.investmentsCount, 1);

    // 8. Historical transactions for the archived instrument remain completely intact!
    const txs = await InvestmentTransactionsService.listTransactions(user.userId, { limit: 50 });
    assert.equal(txs.items.length, 4);
    assert.ok(txs.items.some((t: any) => t.id === archivedInstBuy.id));
    assert.ok(txs.items.some((t: any) => t.id === archivedInstSell.id));
  });

  // =========================================================================
  // 4, 5, 6, 7, 8, 9. M6-02 & M6-03: Full Lifecycle (BUY -> Partial SELL -> Full SELL -> Subsequent BUY)
  // =========================================================================
  it('3. M6-02 & M6-03: Partial SELL keeps active, Full SELL deactivates without deleting, Subsequent BUY reactivates same row with zero duplicates', async () => {
    const user = await registerAndLogin('m602_m603_lifecycle@example.com', 'Lifecycle User');
    const client = await getRawPgClient();

    const broker = await InvestmentAccountsService.createAccount(user.userId, {
      name: 'Lifecycle Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(user.userId, {
      name: 'Reliance Industries',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      exchange: 'NSE',
    });

    // Step A: Initial BUY — 10 units @ 2500.00 = 25000.00
    const buy1Res = await apiRequest('POST', '/api/investments/transactions', {
      auth: user,
      body: {
        investmentAccountId: broker.id,
        instrumentId: stock.id,
        transactionType: 'BUY',
        transactionDate: '2026-01-10T06:00:00.000Z',
        quantity: '10',
        price: '2500.00',
        grossAmount: '25000.00',
        netAmount: '25000.00',
      },
    });
    assert.equal(buy1Res.status, 201);
    const holdingId = buy1Res.json.data.holdingId;
    assert.ok(holdingId, 'BUY must create and link a holding');

    let holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, true);
    assert.equal(holding.quantity, '10.00000000');
    assert.equal(holding.investedAmount, '25000.00');
    assert.equal(holding.averageCost, '2500.0000');
    assert.equal(holding.currentValue, '25000.00');

    // Step B: Partial SELL — 4 units @ 2750.00 = 11000.00 (realized PnL = 11000 - 10000 = +1000)
    const partialSellRes = await apiRequest('POST', '/api/investments/transactions', {
      auth: user,
      body: {
        investmentAccountId: broker.id,
        instrumentId: stock.id,
        transactionType: 'SELL',
        transactionDate: '2026-02-01T06:00:00.000Z',
        quantity: '4',
        price: '2750.00',
        grossAmount: '11000.00',
        netAmount: '11000.00',
      },
    });
    assert.equal(partialSellRes.status, 201);

    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, true, 'Partial SELL must keep holding active');
    assert.equal(holding.quantity, '6.00000000');
    assert.equal(holding.investedAmount, '15000.00');
    assert.equal(holding.averageCost, '2500.0000');
    assert.equal(holding.currentPrice, '2750.0000');
    assert.equal(holding.currentValue, '16500.00');

    let summary = await PortfolioService.getPortfolioSummary(user.userId);
    assert.equal(summary.holdingsCount, 1);
    assert.equal(summary.totalInvested, '15000.00');
    assert.equal(summary.currentValue, '16500.00');
    assert.equal(summary.realizedPnl, '1000.00');
    assert.equal(summary.unrealizedPnl, '1500.00');

    // Step C: Full SELL — remaining 6 units @ 3000.00 = 18000.00 (realized PnL = 18000 - 15000 = +3000)
    const fullSellRes = await apiRequest('POST', '/api/investments/transactions', {
      auth: user,
      body: {
        investmentAccountId: broker.id,
        instrumentId: stock.id,
        transactionType: 'SELL',
        transactionDate: '2026-03-01T06:00:00.000Z',
        quantity: '6',
        price: '3000.00',
        grossAmount: '18000.00',
        netAmount: '18000.00',
      },
    });
    assert.equal(fullSellRes.status, 201);

    // M6-02: Holding row STILL EXISTS in DB, is_active = FALSE, quantity/invested/avgCost/currentValue = 0
    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.ok(holding, 'Full SELL must NOT delete holding row');
    assert.equal(holding.id, holdingId);
    assert.equal(holding.isActive, false, 'Full SELL must set is_active = FALSE');
    assert.equal(holding.quantity, '0.00000000');
    assert.equal(holding.investedAmount, '0.00');
    assert.equal(holding.averageCost, '0.0000');
    assert.equal(holding.currentValue, '0.00');

    // Excluded from active holdings, allocation, account totals, and Net Worth
    const activeHoldingsAfterFullSell = await apiRequest('GET', '/api/investments/holdings', { auth: user });
    assert.equal(activeHoldingsAfterFullSell.status, 200);
    assert.equal(activeHoldingsAfterFullSell.json.data.length, 0);

    const inactiveHoldingsIncluded = await apiRequest('GET', '/api/investments/holdings?includeInactive=true', {
      auth: user,
    });
    assert.equal(inactiveHoldingsIncluded.status, 200);
    assert.equal(inactiveHoldingsIncluded.json.data.length, 1);
    assert.equal(inactiveHoldingsIncluded.json.data[0].id, holdingId);
    assert.equal(inactiveHoldingsIncluded.json.data[0].isActive, false);

    summary = await PortfolioService.getPortfolioSummary(user.userId);
    assert.equal(summary.holdingsCount, 0);
    assert.equal(summary.totalInvested, '0.00');
    assert.equal(summary.currentValue, '0.00');
    // Realized P&L from the sold active instrument is still preserved in portfolio P&L (1000 + 3000 = 4000)
    assert.equal(summary.realizedPnl, '4000.00');
    assert.equal(summary.unrealizedPnl, '0.00');

    const allocTypeAfterSell = await PortfolioService.getAllocationByType(user.userId);
    assert.equal(allocTypeAfterSell.allocations.length, 0);
    assert.equal(allocTypeAfterSell.currentValue, '0.00');

    const allocAccAfterSell = await PortfolioService.getAllocationByAccount(user.userId);
    assert.equal(allocAccAfterSell.totalValue, '0.00');
    assert.equal(allocAccAfterSell.accounts[0].holdingsCount, 0);
    assert.equal(allocAccAfterSell.accounts[0].currentValue, '0.00');

    const nwAfterSell = await NetWorthService.calculateNetWorth(user.userId);
    assert.equal(nwAfterSell.investmentAssets, '0.00');
    assert.equal(nwAfterSell.investmentsCount, 0);

    // All 3 historical transactions remain linked to holdingId
    const txsAfterSell = await InvestmentTransactionsService.listTransactions(user.userId, { limit: 50 });
    assert.equal(txsAfterSell.items.length, 3);
    assert.ok(txsAfterSell.items.every((t: any) => t.holdingId === holdingId));

    // Step D: M6-03 Subsequent BUY after full SELL — 5 units @ 3200.00 + 50.00 fee => net 16050.00
    const buy2Res = await apiRequest('POST', '/api/investments/transactions', {
      auth: user,
      body: {
        investmentAccountId: broker.id,
        instrumentId: stock.id,
        transactionType: 'BUY',
        transactionDate: '2026-04-01T06:00:00.000Z',
        quantity: '5',
        price: '3200.00',
        grossAmount: '16000.00',
        fees: '50.00',
        netAmount: '16050.00',
      },
    });
    assert.equal(buy2Res.status, 201);
    assert.equal(buy2Res.json.data.holdingId, holdingId, 'Subsequent BUY must reuse the exact existing holding ID');

    // Verify zero duplicate holding rows in DB
    const dbCountRes = await client.query(
      `SELECT COUNT(*)::int as cnt FROM investment_holdings
       WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3`,
      [user.userId, broker.id, stock.id]
    );
    assert.equal(dbCountRes.rows[0].cnt, 1, 'Must never create duplicate holding rows');

    // Verify reactivated holding state & Decimal.js math
    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, true, 'Subsequent BUY must reactivate holding (is_active = TRUE)');
    assert.equal(holding.quantity, '5.00000000');
    assert.equal(holding.investedAmount, '16050.00');
    assert.equal(holding.averageCost, '3210.0000'); // 16050 / 5 = 3210.0000
    assert.equal(holding.currentPrice, '3200.0000');
    assert.equal(holding.currentValue, '16000.00'); // 5 * 3200 = 16000.00

    // Holding is restored across ALL active portfolio views!
    const activeHoldingsAfterRebuy = await apiRequest('GET', '/api/investments/holdings', { auth: user });
    assert.equal(activeHoldingsAfterRebuy.status, 200);
    assert.equal(activeHoldingsAfterRebuy.json.data.length, 1);
    assert.equal(activeHoldingsAfterRebuy.json.data[0].id, holdingId);
    assert.equal(activeHoldingsAfterRebuy.json.data[0].isActive, true);

    summary = await PortfolioService.getPortfolioSummary(user.userId);
    assert.equal(summary.holdingsCount, 1);
    assert.equal(summary.totalInvested, '16050.00');
    assert.equal(summary.currentValue, '16000.00');
    assert.equal(summary.realizedPnl, '4000.00');
    assert.equal(summary.unrealizedPnl, '-50.00');

    const allocByTypeAfterRebuy = await PortfolioService.getAllocationByType(user.userId);
    assert.equal(allocByTypeAfterRebuy.allocations.length, 1);
    assert.equal(allocByTypeAfterRebuy.currentValue, '16000.00');

    const allocByAccAfterRebuy = await PortfolioService.getAllocationByAccount(user.userId);
    assert.equal(allocByAccAfterRebuy.totalValue, '16000.00');
    assert.equal(allocByAccAfterRebuy.accounts[0].holdingsCount, 1);

    const nwAfterRebuy = await NetWorthService.calculateNetWorth(user.userId);
    assert.equal(nwAfterRebuy.investmentAssets, '16000.00');
    assert.equal(nwAfterRebuy.investmentsCount, 1);

    // All 4 transactions preserved under the same holdingId
    const txsAfterRebuy = await InvestmentTransactionsService.listTransactions(user.userId, { limit: 50 });
    assert.equal(txsAfterRebuy.items.length, 4);
    assert.ok(txsAfterRebuy.items.every((t: any) => t.holdingId === holdingId));
  });

  // =========================================================================
  // 5 & 7. Fractional Decimal Units Full Sell, RIGHTS_ISSUE Reactivation, and Full Sell Deletion Reversal
  // =========================================================================
  it('4. M6-02 & M6-03: Fractional mutual fund full SELL deactivates cleanly, deleteTransaction reverses full SELL back to active, and RIGHTS_ISSUE reactivates inactive holding', async () => {
    const user = await registerAndLogin('m602_fractional@example.com', 'Fractional User');

    const mfAccount = await InvestmentAccountsService.createAccount(user.userId, {
      name: 'MF Direct',
      platform: 'Kuvera',
      accountType: 'MUTUAL_FUND',
    });

    const mf = await InvestmentInstrumentsService.createInstrument(user.userId, {
      name: 'Parag Parikh Flexi Cap',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'PPFAS',
    });

    // BUY fractional units: 12.34567890 units @ 75.50
    const buyTx = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: mfAccount.id,
      instrumentId: mf.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-15T06:00:00.000Z',
      quantity: '12.34567890',
      price: '75.50',
      grossAmount: '932.10',
      netAmount: '932.10',
    });
    const holdingId = buyTx.holdingId;

    // Partial SELL: 2.34567890 units -> 10.00000000 remaining (must stay active)
    await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: mfAccount.id,
      instrumentId: mf.id,
      transactionType: 'SELL',
      transactionDate: '2026-02-01T06:00:00.000Z',
      quantity: '2.34567890',
      price: '80.00',
      grossAmount: '187.65',
      netAmount: '187.65',
    });

    let holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, true);
    assert.equal(holding.quantity, '10.00000000');

    // Full SELL remaining 10.00000000 units -> 0.00000000 (must deactivate)
    const fullSellTx = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: mfAccount.id,
      instrumentId: mf.id,
      transactionType: 'SELL',
      transactionDate: '2026-02-15T06:00:00.000Z',
      quantity: '10.00000000',
      price: '85.00',
      grossAmount: '850.00',
      netAmount: '850.00',
    });

    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, false);
    assert.equal(holding.quantity, '0.00000000');

    // Deleting the full SELL transaction must restore quantity and reactivate holding!
    await InvestmentTransactionsService.deleteTransaction(user.userId, fullSellTx.id);

    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, true, 'Reversing a full SELL via deleteTransaction must reactivate holding');
    assert.equal(holding.quantity, '10.00000000');

    // Sell again to 0, then reactivate via RIGHTS_ISSUE (verifying parity with BUY)
    await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: mfAccount.id,
      instrumentId: mf.id,
      transactionType: 'SELL',
      transactionDate: '2026-02-20T06:00:00.000Z',
      quantity: '10.00000000',
      price: '86.00',
      grossAmount: '860.00',
      netAmount: '860.00',
    });

    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, false);

    const rightsTx = await InvestmentTransactionsService.recordTransaction(user.userId, {
      investmentAccountId: mfAccount.id,
      instrumentId: mf.id,
      transactionType: 'RIGHTS_ISSUE',
      transactionDate: '2026-03-01T06:00:00.000Z',
      quantity: '4.50000000',
      price: '80.00',
      grossAmount: '360.00',
      netAmount: '360.00',
    });
    assert.equal(rightsTx.holdingId, holdingId);

    holding = await InvestmentHoldingsService.getHoldingById(user.userId, holdingId);
    assert.equal(holding.isActive, true, 'RIGHTS_ISSUE must reactivate existing inactive holding');
    assert.equal(holding.quantity, '4.50000000');
    assert.equal(holding.investedAmount, '360.00');
    assert.equal(holding.averageCost, '80.0000');
  });

  // =========================================================================
  // 10. User Ownership Isolation Across Portfolio, Accounts, Holdings, and Transactions
  // =========================================================================
  it('5. Security & Ownership: User B cannot view, archive, trade on, or pollute User A portfolio or holdings', async () => {
    const brokerA = await InvestmentAccountsService.createAccount(userA.userId, {
      name: 'User A Private Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });
    const instA = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: 'User A Private Stock',
      instrumentType: 'STOCK',
      symbol: 'UAPRIV',
      exchange: 'NSE',
    });

    const buyA = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: brokerA.id,
      instrumentId: instA.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-10T06:00:00.000Z',
      quantity: '10',
      price: '500.00',
      grossAmount: '5000.00',
      netAmount: '5000.00',
    });

    // User B portfolio views must remain completely isolated (0 holdings, 0 value)
    const summaryB = await apiRequest('GET', '/api/investments/portfolio/summary', { auth: userB });
    assert.equal(summaryB.status, 200);
    assert.equal(summaryB.json.data.totalInvested, '0.00');
    assert.equal(summaryB.json.data.currentValue, '0.00');
    assert.equal(summaryB.json.data.holdingsCount, 0);

    const allocAccB = await apiRequest('GET', '/api/investments/portfolio/allocation-by-account', { auth: userB });
    assert.equal(allocAccB.status, 200);
    assert.equal(allocAccB.json.data.accounts.length, 0);

    const holdingsB = await apiRequest('GET', '/api/investments/holdings?includeInactive=true', { auth: userB });
    assert.equal(holdingsB.status, 200);
    assert.equal(holdingsB.json.data.length, 0);

    // User B cannot inspect User A's account, account summary, holding, or transaction
    const accGetB = await apiRequest('GET', `/api/investments/accounts/${brokerA.id}`, { auth: userB });
    assert.equal(accGetB.status, 404);

    const accSumB = await apiRequest('GET', `/api/investments/accounts/${brokerA.id}/summary`, { auth: userB });
    assert.equal(accSumB.status, 404);

    const txGetB = await apiRequest('GET', `/api/investments/transactions/${buyA.id}`, { auth: userB });
    assert.equal(txGetB.status, 404);

    // User B cannot archive User A's account or instrument or trade against them
    const archiveAccB = await apiRequest('DELETE', `/api/investments/accounts/${brokerA.id}`, { auth: userB });
    assert.equal(archiveAccB.status, 400);

    const archiveInstB = await apiRequest('DELETE', `/api/investments/instruments/${instA.id}`, { auth: userB });
    assert.equal(archiveInstB.status, 400);

    const tradeBOnA = await apiRequest('POST', '/api/investments/transactions', {
      auth: userB,
      body: {
        investmentAccountId: brokerA.id,
        instrumentId: instA.id,
        transactionType: 'SELL',
        transactionDate: '2026-01-20T06:00:00.000Z',
        quantity: '10',
        price: '500.00',
        grossAmount: '5000.00',
        netAmount: '5000.00',
      },
    });
    assert.ok(tradeBOnA.status >= 400 && tradeBOnA.status < 500, 'Cross-user trade must be rejected');

    // User A's holding and portfolio remain untouched
    const summaryA = await apiRequest('GET', '/api/investments/portfolio/summary', { auth: userA });
    assert.equal(summaryA.status, 200);
    assert.equal(summaryA.json.data.currentValue, '5000.00');
    assert.equal(summaryA.json.data.holdingsCount, 1);
  });
});

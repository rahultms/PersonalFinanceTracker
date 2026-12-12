/**
 * Phase 13 — Sub-Batch 2C — Step 2: HIGH-09 Financial Concurrency & Account Integrity Regression Suite
 *
 * Covers confirmed HIGH-09 findings across service layer, SQL lock ordering, and live Express HTTP API routes:
 *  - H9-01: Investment BUY / RIGHTS / FEE overdraft prevention under FOR UPDATE lock (no skipBalanceCheck bypass)
 *  - H9-02: Canonical deadlock-free lock hierarchy across recordTransaction, deleteTransaction, SIP executeSIP, and Corporate Actions
 *  - H9-03: Archived entity mutation rejection (HTTP 409) for investment accounts, instruments, bank accounts, and corporate actions
 *  - H9-04: Transaction-safe, FOR UPDATE locked AccountsService.recalculateBalance
 *  - H9-05: Race-safe InvestmentHoldingsService.getOrCreateHolding (FOR UPDATE + ON CONFLICT DO NOTHING fallback)
 *  - H9-06: Legacy transactions.investment_transaction_id delete protection (HTTP 409)
 *
 * Note: Tests run against embedded single-connection PGlite (DATABASE_URL unset). SQL lock-order traces and
 * Promise.allSettled tests deterministically verify query/lock structure and invariants, while true multi-connection
 * PostgreSQL row-lock contention requires native PostgreSQL validation.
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
  process.env.JWT_SECRET || 'phase13_batch2c_high09_jwt_secret_minimum_64_characters_long_abc';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';
process.env.SIP_SCHEDULER_ENABLED = 'false';

import { PGlite } from '@electric-sql/pglite';
import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { TransactionsService } from '../backend/src/services/transactions.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';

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

const CANONICAL_LOCK_RANK: Record<string, number> = {
  corporate_actions: 0,
  investment_accounts: 1,
  investment_instruments: 2,
  accounts: 3,
  sip_plans: 4,
  investment_holdings: 5,
  investment_transactions: 6,
  investment_cash_movements: 7,
};

function extractForUpdateTables(sqls: string[]): string[] {
  const locked: string[] = [];
  for (const sql of sqls) {
    if (!/\bFOR\s+UPDATE\b/i.test(sql)) continue;
    const match = sql.match(/\bFROM\s+([a-z_]+)\b/i);
    if (match?.[1]) {
      locked.push(match[1].toLowerCase());
    }
  }
  return locked;
}

describe('Phase 13 — Sub-Batch 2C — Step 2: HIGH-09 Financial Concurrency & Account Integrity', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let userA: AuthSession;
  let seq = 0;

  function nextTag(prefix: string): string {
    seq += 1;
    return `${prefix}_${seq}`;
  }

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

  async function registerAndAuthenticate(name: string, email: string): Promise<AuthSession> {
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, { headers: { Origin: baseUrl } });
    assert.strictEqual(csrfRes.status, 200);
    const anonCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);
    const csrfData = (await csrfRes.json()) as { csrfToken: string };

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: anonCookies.join('; '),
        'X-CSRF-Token': csrfData.csrfToken,
      },
      body: JSON.stringify({
        name,
        email,
        password: 'StrongPassword#2026!',
        currency: 'INR',
      }),
    });
    assert.strictEqual(regRes.status, 201, `Failed registering ${email}`);
    const regJson: any = await regRes.json();
    const sessionCookies = getSetCookies(regRes.headers).map((c) => c.split(';')[0]);

    const sessionCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: { Origin: baseUrl, Cookie: sessionCookies.join('; ') },
    });
    assert.strictEqual(sessionCsrfRes.status, 200);
    const sessionCsrfJson = (await sessionCsrfRes.json()) as { csrfToken: string };
    const finalCookies = getSetCookies(sessionCsrfRes.headers).map((c) => c.split(';')[0]);

    const mergedMap = new Map<string, string>();
    for (const c of [...sessionCookies, ...finalCookies]) {
      const eq = c.indexOf('=');
      if (eq > 0) mergedMap.set(c.slice(0, eq), c);
    }

    return {
      userId: regJson.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: sessionCsrfJson.csrfToken,
    };
  }

  /**
   * Captures all SQL statements and transaction boundaries executed via PGlite during `fn()`.
   */
  async function captureSql<T>(fn: () => Promise<T>): Promise<{ result: T; sqls: string[] }> {
    const sqls: string[] = [];
    const origQuery = PGlite.prototype.query;
    const origTransaction = PGlite.prototype.transaction;

    PGlite.prototype.query = async function (this: any, text: any, params?: any, options?: any) {
      if (typeof text === 'string') {
        sqls.push(text);
      }
      return await origQuery.call(this, text, params, options);
    };

    PGlite.prototype.transaction = async function (this: any, callback: (tx: any) => Promise<any>) {
      sqls.push('BEGIN');
      try {
        const res = await origTransaction.call(this, async (tx: any) => {
          const origTxQuery = tx.query.bind(tx);
          tx.query = async (text: any, params?: any, options?: any) => {
            if (typeof text === 'string') {
              sqls.push(text);
            }
            return await origTxQuery(text, params, options);
          };
          return await callback(tx);
        });
        sqls.push('COMMIT');
        return res;
      } catch (err) {
        sqls.push('ROLLBACK');
        throw err;
      }
    };

    try {
      const result = await fn();
      return { result, sqls };
    } finally {
      PGlite.prototype.query = origQuery;
      PGlite.prototype.transaction = origTransaction;
    }
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase13-2c-h9-'));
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
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;

    userA = await registerAndAuthenticate('High09 User', 'high09_user@example.com');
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

  // ============================================================================
  // H9-01: Investment BUY / RIGHTS / FEE Overdraft Prevention & Post-Lock Check
  // ============================================================================
  describe('H9-01: Post-lock balance validation & overdraft prevention', () => {
    it('prevents concurrent BUY transactions from overdrawing a bank account and keeps ledger balanced', async () => {
      const bank = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankOverdraft'),
        type: 'BANK',
        openingBalance: '10000.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerOverdraft'),
        accountType: 'BROKER',
      });
      const stock = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('StockOverdraft'),
        instrumentType: 'STOCK',
        symbol: nextTag('OVD').toUpperCase(),
      });

      const txDate = new Date().toISOString();
      const results = await Promise.allSettled([
        InvestmentTransactionsService.recordTransaction(userA.userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: txDate,
          quantity: '8',
          price: '1000.00',
        }),
        InvestmentTransactionsService.recordTransaction(userA.userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: txDate,
          quantity: '8',
          price: '1000.00',
        }),
      ]);

      const succeeded = results.filter((r) => r.status === 'fulfilled');
      const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

      assert.strictEqual(succeeded.length, 1, 'Exactly one BUY should succeed');
      assert.strictEqual(failed.length, 1, 'Second BUY must fail with insufficient balance');
      assert.match(failed[0].reason?.message || '', /Insufficient balance/i);

      const updatedBank = await AccountsService.getAccountById(userA.userId, bank.id);
      assert.strictEqual(updatedBank.currentBalance, '2000.00');

      const recalculated = await AccountsService.recalculateBalance(userA.userId, bank.id);
      assert.strictEqual(recalculated.currentBalance, '2000.00');
    });

    it('enforces post-lock balance checks consistently across RIGHTS_ISSUE, RIGHTS_SUBSCRIPTION, FEE, and direct recordCashMovement', async () => {
      const bank = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankOutflows'),
        type: 'BANK',
        openingBalance: '500.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerOutflows'),
        accountType: 'BROKER',
      });
      const stock = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('StockOutflows'),
        instrumentType: 'STOCK',
        symbol: nextTag('OFL').toUpperCase(),
      });
      const txDate = new Date().toISOString();

      await assert.rejects(
        () =>
          InvestmentTransactionsService.recordTransaction(userA.userId, {
            investmentAccountId: broker.id,
            instrumentId: stock.id,
            sourceAccountId: bank.id,
            transactionType: 'RIGHTS_ISSUE',
            transactionDate: txDate,
            quantity: '10',
            price: '100.00',
          }),
        /Insufficient balance/i
      );

      await assert.rejects(
        () =>
          InvestmentTransactionsService.recordTransaction(userA.userId, {
            investmentAccountId: broker.id,
            instrumentId: stock.id,
            sourceAccountId: bank.id,
            transactionType: 'RIGHTS_SUBSCRIPTION',
            transactionDate: txDate,
            quantity: '6',
            price: '100.00',
          }),
        /Insufficient balance/i
      );

      await assert.rejects(
        () =>
          InvestmentTransactionsService.recordTransaction(userA.userId, {
            investmentAccountId: broker.id,
            instrumentId: stock.id,
            sourceAccountId: bank.id,
            transactionType: 'FEE',
            transactionDate: txDate,
            fees: '600.00',
          }),
        /Insufficient balance/i
      );

      // Direct recordCashMovement must never bypass balance checks on OUT even if extra props are passed
      const seedTx = await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: stock.id,
        transactionType: 'BUY',
        transactionDate: txDate,
        quantity: '1',
        price: '100.00',
      });
      await assert.rejects(
        () =>
          InvestmentTransactionsService.recordCashMovement(userA.userId, {
            investmentTransactionId: seedTx.id,
            accountId: bank.id,
            direction: 'OUT',
            amount: '600.00',
            movementType: 'INVESTMENT_BUY',
            transactionDate: txDate,
            ...({ skipBalanceCheck: true } as any),
          }),
        /Insufficient balance/i
      );

      const finalBank = await AccountsService.getAccountById(userA.userId, bank.id);
      assert.strictEqual(finalBank.currentBalance, '500.00');
    });
  });

  // ============================================================================
  // H9-02: Canonical Lock Ordering Verification Across All Mutation Paths
  // ============================================================================
  describe('H9-02: Canonical lock ordering across investment, SIP, delete, and corporate action flows', () => {
    function assertMonotonicLocks(lockedTables: string[], label: string) {
      assert.ok(lockedTables.length > 0, `${label}: expected at least one FOR UPDATE lock`);
      // Deduplicate consecutive or re-entrant locks on already-held tables (e.g., executeSIP -> recordTransaction -> recordCashMovement)
      const firstSeenOrder: string[] = [];
      for (const tbl of lockedTables) {
        if (!firstSeenOrder.includes(tbl)) {
          firstSeenOrder.push(tbl);
        }
      }
      for (let i = 1; i < firstSeenOrder.length; i += 1) {
        const prev = firstSeenOrder[i - 1];
        const curr = firstSeenOrder[i];
        const prevRank = CANONICAL_LOCK_RANK[prev];
        const currRank = CANONICAL_LOCK_RANK[curr];
        assert.ok(
          prevRank !== undefined && currRank !== undefined && prevRank < currRank,
          `${label}: lock order violation — acquired "${curr}" (rank ${currRank}) after "${prev}" (rank ${prevRank}). Sequence: ${firstSeenOrder.join(' -> ')}`
        );
      }
    }

    it('acquires FOR UPDATE locks in canonical order in recordTransaction, deleteTransaction, SIP executeSIP, and applyCorporateAction', async () => {
      const bank = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankLockOrder'),
        type: 'BANK',
        openingBalance: '50000.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerLockOrder'),
        accountType: 'BROKER',
      });
      const instA = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('InstLockA'),
        instrumentType: 'STOCK',
        symbol: nextTag('LKA').toUpperCase(),
      });
      const instB = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('InstLockB'),
        instrumentType: 'STOCK',
        symbol: nextTag('LKB').toUpperCase(),
      });

      await MarketDataService.recordPrice(userA.userId, instA.id, {
        price: '100.00',
        priceTimestamp: new Date().toISOString(),
        source: 'MANUAL',
      });

      // 1. Standalone recordTransaction (BUY)
      const buyCapture = await captureSql(() =>
        InvestmentTransactionsService.recordTransaction(userA.userId, {
          investmentAccountId: broker.id,
          instrumentId: instA.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: '2025-01-10T10:00:00.000Z',
          quantity: '10',
          price: '100.00',
        })
      );
      const buyLocks = extractForUpdateTables(buyCapture.sqls);
      assertMonotonicLocks(buyLocks, 'recordTransaction');
      assert.ok(buyLocks.includes('investment_accounts'));
      assert.ok(buyLocks.includes('investment_instruments'));
      assert.ok(buyLocks.includes('accounts'));
      assert.ok(buyLocks.includes('investment_holdings'));
      assert.ok(
        buyLocks.indexOf('accounts') < buyLocks.indexOf('investment_holdings'),
        `recordTransaction must lock accounts before investment_holdings: ${buyLocks.join(' -> ')}`
      );

      // 2. deleteTransaction
      const txToDelete = await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: instA.id,
        sourceAccountId: bank.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-11T10:00:00.000Z',
        quantity: '5',
        price: '100.00',
      });

      const delCapture = await captureSql(() =>
        InvestmentTransactionsService.deleteTransaction(userA.userId, txToDelete.id)
      );
      const delLocks = extractForUpdateTables(delCapture.sqls);
      assertMonotonicLocks(delLocks, 'deleteTransaction');
      assert.ok(
        delLocks.indexOf('accounts') < delLocks.indexOf('investment_holdings'),
        `deleteTransaction must lock accounts before investment_holdings: ${delLocks.join(' -> ')}`
      );
      assert.ok(
        delLocks.indexOf('investment_holdings') < delLocks.indexOf('investment_transactions'),
        `deleteTransaction must lock investment_holdings before investment_transactions: ${delLocks.join(' -> ')}`
      );

      // 3. SIPService.executeSIP
      const sipPlan = await SIPService.createSIPPlan(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: instA.id,
        sourceAccountId: bank.id,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-01T00:00:00.000Z',
      });
      const sipCapture = await captureSql(() =>
        SIPService.executeSIP(userA.userId, sipPlan.id)
      );
      assert.strictEqual(sipCapture.result.success, true);
      const sipLocks = extractForUpdateTables(sipCapture.sqls);
      assertMonotonicLocks(sipLocks, 'SIPService.executeSIP');

      // 4. CorporateActionsService.applyCorporateAction (MERGER with CASH_IN_LIEU)
      const merger = await CorporateActionsService.createCorporateAction(userA.userId, {
        actionType: 'MERGER',
        instrumentId: instA.id,
        sourceInstrumentId: instA.id,
        targetInstrumentId: instB.id,
        effectiveDate: '2025-03-01T00:00:00.000Z',
        ratioNumerator: 1,
        ratioDenominator: 3,
        fractionalHandling: 'CASH_IN_LIEU',
        cashInLieuPrice: 120,
        sourceAccountId: bank.id,
      });
      const caCapture = await captureSql(() =>
        CorporateActionsService.applyCorporateAction(userA.userId, merger.id)
      );
      assert.strictEqual(caCapture.result.corporateAction.status, 'APPLIED');
      const caLocks = extractForUpdateTables(caCapture.sqls);
      assertMonotonicLocks(caLocks, 'CorporateActionsService.applyCorporateAction');
      assert.ok(
        caLocks.indexOf('investment_instruments') < caLocks.indexOf('accounts') &&
          caLocks.indexOf('accounts') < caLocks.indexOf('investment_holdings'),
        `applyCorporateAction must lock investment_instruments -> accounts -> investment_holdings: ${caLocks.join(' -> ')}`
      );
    });
  });

  // ============================================================================
  // H9-03: Archived Entity Mutation Guards (HTTP 409) & Historical Read Integrity
  // ============================================================================
  describe('H9-03: Archived entity mutation rejection (HTTP 409) without breaking historical reads', () => {
    it('rejects new investment transactions referencing archived investment account, instrument, or bank account with HTTP 409', async () => {
      const bank = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankArch'),
        type: 'BANK',
        openingBalance: '25000.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerArch'),
        accountType: 'BROKER',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('InstArch'),
        instrumentType: 'STOCK',
        symbol: nextTag('ARC').toUpperCase(),
      });

      // Record one valid historical transaction before archiving
      const histRes = await apiRequest('POST', '/api/investments/transactions', {
        body: {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: '2025-02-01T10:00:00.000Z',
          quantity: '10',
          price: '100.00',
        },
      });
      assert.strictEqual(histRes.status, 201);
      const histTxId = histRes.json.data.id;

      // 1. Archive investment account -> POST /api/investments/transactions returns 409
      await InvestmentAccountsService.archiveAccount(userA.userId, broker.id);
      const archAccRes = await apiRequest('POST', '/api/investments/transactions', {
        body: {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: '2025-02-05T10:00:00.000Z',
          quantity: '2',
          price: '100.00',
        },
      });
      assert.strictEqual(archAccRes.status, 409);
      assert.match(archAccRes.json.error, /archived\/inactive/i);

      // Re-activate broker, archive instrument -> returns 409
      await InvestmentAccountsService.updateAccount(userA.userId, broker.id, { isActive: true });
      await InvestmentInstrumentsService.archiveInstrument(userA.userId, inst.id);
      const archInstRes = await apiRequest('POST', '/api/investments/transactions', {
        body: {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: '2025-02-05T10:00:00.000Z',
          quantity: '2',
          price: '100.00',
        },
      });
      assert.strictEqual(archInstRes.status, 409);
      assert.match(archInstRes.json.error, /archived\/inactive/i);

      // Re-activate instrument, archive source bank account -> BUY, SELL, DIVIDEND, FEE all return 409
      await InvestmentInstrumentsService.updateInstrument(userA.userId, inst.id, { isActive: true });
      await AccountsService.updateAccount(userA.userId, bank.id, { isActive: false });

      for (const txPayload of [
        {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: '2025-02-06T10:00:00.000Z',
          quantity: '2',
          price: '100.00',
        },
        {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'SELL',
          transactionDate: '2025-02-06T10:00:00.000Z',
          quantity: '2',
          price: '120.00',
        },
        {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'DIVIDEND',
          transactionDate: '2025-02-06T10:00:00.000Z',
          grossAmount: '50.00',
        },
        {
          investmentAccountId: broker.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'FEE',
          transactionDate: '2025-02-06T10:00:00.000Z',
          fees: '25.00',
        },
      ]) {
        const res = await apiRequest('POST', '/api/investments/transactions', { body: txPayload });
        assert.strictEqual(res.status, 409, `Expected 409 for ${txPayload.transactionType} on archived bank`);
        assert.match(res.json.error, /archived\/inactive/i);
      }

      // Direct recordCashMovement with archived bank account also throws 409
      await assert.rejects(
        () =>
          InvestmentTransactionsService.recordCashMovement(userA.userId, {
            investmentTransactionId: histTxId,
            accountId: bank.id,
            direction: 'IN',
            amount: '10.00',
            movementType: 'DIVIDEND',
            transactionDate: '2025-02-07T10:00:00.000Z',
          }),
        (err: any) => err?.statusCode === 409 && /archived\/inactive/i.test(err?.message || '')
      );

      // Historical reads still succeed even while entities are archived
      await InvestmentAccountsService.archiveAccount(userA.userId, broker.id);
      const histGetRes = await apiRequest('GET', `/api/investments/transactions/${histTxId}`);
      assert.strictEqual(histGetRes.status, 200);
      assert.strictEqual(histGetRes.json.data.id, histTxId);

      const listRes = await apiRequest('GET', `/api/investments/transactions?investmentAccountId=${broker.id}`);
      assert.strictEqual(listRes.status, 200);
      assert.ok(listRes.json.data.items.some((t: any) => t.id === histTxId));

      const holdingsRes = await apiRequest('GET', `/api/investments/holdings?includeInactive=true&investmentAccountId=${broker.id}`);
      assert.strictEqual(holdingsRes.status, 200);
      assert.ok(holdingsRes.json.data.length >= 1);
    });

    it('rejects Corporate Action creation & application with archived target instrument or archived cash account (HTTP 409)', async () => {
      const bank = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankCAArch'),
        type: 'BANK',
        openingBalance: '20000.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerCAArch'),
        accountType: 'BROKER',
      });
      const srcInst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('SrcInstCA'),
        instrumentType: 'STOCK',
        symbol: nextTag('CAS').toUpperCase(),
      });
      const tgtInst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('TgtInstCA'),
        instrumentType: 'STOCK',
        symbol: nextTag('CAT').toUpperCase(),
      });

      await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: srcInst.id,
        sourceAccountId: bank.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-05T10:00:00.000Z',
        quantity: '10',
        price: '100.00',
      });

      // Create valid DRAFT merger while target is active, then archive target before apply
      const draftMergerRes = await apiRequest('POST', '/api/corporate-actions', {
        body: {
          actionType: 'MERGER',
          instrumentId: srcInst.id,
          sourceInstrumentId: srcInst.id,
          targetInstrumentId: tgtInst.id,
          effectiveDate: '2025-02-01T00:00:00.000Z',
          ratioNumerator: 1,
          ratioDenominator: 1,
        },
      });
      assert.strictEqual(draftMergerRes.status, 201);
      const mergerId = draftMergerRes.json.data.id;

      await InvestmentInstrumentsService.archiveInstrument(userA.userId, tgtInst.id);

      // Apply must fail with 409 and keep status DRAFT
      const applyArchivedTargetRes = await apiRequest('POST', `/api/corporate-actions/${mergerId}/apply`, {
        body: {},
      });
      assert.strictEqual(applyArchivedTargetRes.status, 409);
      assert.match(applyArchivedTargetRes.json.error, /Target instrument is archived\/inactive/i);

      const mergerAfter = await CorporateActionsService.getCorporateActionById(userA.userId, mergerId);
      assert.strictEqual(mergerAfter?.corporateAction.status, 'DRAFT');

      // Creating a new corporate action directly with archived target also returns 409
      const createArchivedTargetRes = await apiRequest('POST', '/api/corporate-actions', {
        body: {
          actionType: 'DEMERGER',
          instrumentId: srcInst.id,
          sourceInstrumentId: srcInst.id,
          targetInstrumentId: tgtInst.id,
          effectiveDate: '2025-02-01T00:00:00.000Z',
          ratioNumerator: 1,
          ratioDenominator: 1,
          allocationPercent: 25,
        },
      });
      assert.strictEqual(createArchivedTargetRes.status, 409);

      // Create valid DRAFT paid Rights Issue, then archive bank account before apply -> 409
      const draftRightsRes = await apiRequest('POST', '/api/corporate-actions', {
        body: {
          actionType: 'RIGHTS_ISSUE',
          instrumentId: srcInst.id,
          effectiveDate: '2025-02-15T00:00:00.000Z',
          recordDate: '2025-02-10T00:00:00.000Z',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 80,
          sourceAccountId: bank.id,
        },
      });
      assert.strictEqual(draftRightsRes.status, 201);
      const rightsId = draftRightsRes.json.data.id;

      await AccountsService.updateAccount(userA.userId, bank.id, { isActive: false });
      const applyArchivedBankRes = await apiRequest('POST', `/api/corporate-actions/${rightsId}/apply`, {
        body: {},
      });
      assert.strictEqual(applyArchivedBankRes.status, 409);
      assert.match(applyArchivedBankRes.json.error, /archived\/inactive/i);

      // Creating a new paid Rights Issue with archived bank account returns 409
      const createArchivedBankRes = await apiRequest('POST', '/api/corporate-actions', {
        body: {
          actionType: 'RIGHTS_ISSUE',
          instrumentId: srcInst.id,
          effectiveDate: '2025-02-20T00:00:00.000Z',
          recordDate: '2025-02-10T00:00:00.000Z',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 80,
          sourceAccountId: bank.id,
        },
      });
      assert.strictEqual(createArchivedBankRes.status, 409);
    });
  });

  // ============================================================================
  // H9-04: Transaction-Safe, FOR UPDATE Locked AccountsService.recalculateBalance
  // ============================================================================
  describe('H9-04: Transaction-safe AccountsService.recalculateBalance', () => {
    it('executes inside a transaction with FOR UPDATE row lock before aggregating and preserves exact balance math', async () => {
      const bankA = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankRecalcA'),
        type: 'BANK',
        openingBalance: '10000.00',
      });
      const bankB = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankRecalcB'),
        type: 'BANK',
        openingBalance: '5000.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerRecalc'),
        accountType: 'BROKER',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('InstRecalc'),
        instrumentType: 'STOCK',
        symbol: nextTag('RCL').toUpperCase(),
      });

      // Perform normal transactions (+2500 INCOME, -1000 EXPENSE, -500 TRANSFER OUT) => +1000
      await TransactionsService.createTransaction(userA.userId, {
        accountId: bankA.id,
        type: 'INCOME',
        amount: '2500.00',
        transactionDate: '2025-01-10T10:00:00.000Z',
        description: 'Salary bonus',
      });
      await TransactionsService.createTransaction(userA.userId, {
        accountId: bankA.id,
        type: 'EXPENSE',
        amount: '1000.00',
        transactionDate: '2025-01-11T10:00:00.000Z',
        description: 'Rent share',
      });
      await TransactionsService.createTransaction(userA.userId, {
        accountId: bankA.id,
        destinationAccountId: bankB.id,
        type: 'TRANSFER',
        amount: '500.00',
        transactionDate: '2025-01-12T10:00:00.000Z',
        description: 'Savings transfer',
      });

      // Perform investment cash movements (-2000 BUY, +150 DIVIDEND) => -1850
      await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: inst.id,
        sourceAccountId: bankA.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-15T10:00:00.000Z',
        quantity: '20',
        price: '100.00',
      });
      await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: inst.id,
        sourceAccountId: bankA.id,
        transactionType: 'DIVIDEND',
        transactionDate: '2025-01-20T10:00:00.000Z',
        grossAmount: '150.00',
      });

      // Expected balance: 10000 + 2500 - 1000 - 500 - 2000 + 150 = 9150.00
      // Intentionally corrupt stored balance to verify recalculation repairs it inside a locked transaction
      const rawClient = await getRawPgClient();
      await rawClient.query(`UPDATE accounts SET current_balance = '1.23' WHERE id = $1`, [bankA.id]);

      const recalcCapture = await captureSql(() =>
        AccountsService.recalculateBalance(userA.userId, bankA.id)
      );

      assert.strictEqual(recalcCapture.result.currentBalance, '9150.00');

      const hasBegin = recalcCapture.sqls.some((s) => /^\s*BEGIN\b/i.test(s));
      const hasCommit = recalcCapture.sqls.some((s) => /^\s*COMMIT\b/i.test(s));
      const lockIdx = recalcCapture.sqls.findIndex((s) => /FROM\s+accounts\b/i.test(s) && /\bFOR\s+UPDATE\b/i.test(s));
      const aggIdx = recalcCapture.sqls.findIndex((s) => /FROM\s+transactions\b/i.test(s));
      const updIdx = recalcCapture.sqls.findIndex((s) => /UPDATE\s+accounts\s+SET\s+current_balance/i.test(s));

      assert.strictEqual(hasBegin, true, 'recalculateBalance must run inside a transaction (BEGIN)');
      assert.strictEqual(hasCommit, true, 'recalculateBalance must commit its transaction (COMMIT)');
      assert.ok(lockIdx >= 0, 'recalculateBalance must acquire FOR UPDATE lock on accounts');
      assert.ok(lockIdx < aggIdx, 'FOR UPDATE lock on accounts must precede ledger aggregation');
      assert.ok(aggIdx < updIdx, 'Ledger aggregation must precede UPDATE accounts');
    });
  });

  // ============================================================================
  // H9-05: Race-Safe InvestmentHoldingsService.getOrCreateHolding
  // ============================================================================
  describe('H9-05: Race-safe InvestmentHoldingsService.getOrCreateHolding', () => {
    it('concurrent getOrCreateHolding calls resolve to the exact same holding without unique constraint errors', async () => {
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerHoldRace'),
        accountType: 'BROKER',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('InstHoldRace'),
        instrumentType: 'STOCK',
        symbol: nextTag('HLR').toUpperCase(),
      });

      const capture = await captureSql(() =>
        Promise.all([
          InvestmentHoldingsService.getOrCreateHolding(userA.userId, broker.id, inst.id),
          InvestmentHoldingsService.getOrCreateHolding(userA.userId, broker.id, inst.id),
          InvestmentHoldingsService.getOrCreateHolding(userA.userId, broker.id, inst.id),
        ])
      );

      const [h1, h2, h3] = capture.result;
      assert.strictEqual(h1.id, h2.id);
      assert.strictEqual(h2.id, h3.id);
      assert.ok(
        capture.sqls.some((s) => /ON\s+CONFLICT\s*\(user_id,\s*investment_account_id,\s*instrument_id\)\s*DO\s+NOTHING/i.test(s)),
        'getOrCreateHolding must use ON CONFLICT DO NOTHING for race-safe insertion'
      );

      const rawClient = await getRawPgClient();
      const countRes = await rawClient.query(
        `SELECT COUNT(id)::int as count FROM investment_holdings WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3`,
        [userA.userId, broker.id, inst.id]
      );
      assert.strictEqual(countRes.rows[0].count, 1);
    });
  });

  // ============================================================================
  // H9-06: Legacy transactions.investment_transaction_id Delete Protection
  // ============================================================================
  describe('H9-06: Block deleting investment transactions with legacy linked financial ledger rows (HTTP 409)', () => {
    it('returns HTTP 409 and preserves all balances/rows when legacy linked transactions reference the investment transaction', async () => {
      const bank = await AccountsService.createAccount(userA.userId, {
        name: nextTag('BankLegacyLink'),
        type: 'BANK',
        openingBalance: '15000.00',
      });
      const broker = await InvestmentAccountsService.createAccount(userA.userId, {
        name: nextTag('BrokerLegacyLink'),
        accountType: 'BROKER',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
        name: nextTag('InstLegacyLink'),
        instrumentType: 'STOCK',
        symbol: nextTag('LGL').toUpperCase(),
      });

      const buyTx = await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: inst.id,
        sourceAccountId: bank.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-10T10:00:00.000Z',
        quantity: '10',
        price: '500.00',
      });

      // Seed a legacy financial ledger transaction referencing buyTx.id via transactions.investment_transaction_id
      const rawClient = await getRawPgClient();
      const legacyInsert = await rawClient.query(
        `INSERT INTO transactions (
           user_id, account_id, investment_transaction_id, type, amount, transaction_date, description
         )
         VALUES ($1, $2, $3, 'EXPENSE', '5000.00', '2025-01-10T10:00:00.000Z', 'Legacy linked buy')
         RETURNING id`,
        [userA.userId, bank.id, buyTx.id]
      );
      const legacyTxId = legacyInsert.rows[0].id;

      // Attempt DELETE /api/investments/transactions/:id -> must return HTTP 409 Conflict
      const delRes = await apiRequest('DELETE', `/api/investments/transactions/${buyTx.id}`);
      assert.strictEqual(delRes.status, 409);
      assert.match(delRes.json.error, /legacy linked financial ledger/i);

      // Verify investment transaction, cash movement, holding, bank balance, and legacy link are completely untouched
      const txStillThere = await InvestmentTransactionsService.getTransactionById(userA.userId, buyTx.id);
      assert.ok(txStillThere, 'Investment transaction must remain persisted');

      const bankAfter = await AccountsService.getAccountById(userA.userId, bank.id);
      assert.strictEqual(bankAfter.currentBalance, '10000.00');

      const legacyCheck = await rawClient.query(
        `SELECT investment_transaction_id FROM transactions WHERE id = $1`,
        [legacyTxId]
      );
      assert.strictEqual(legacyCheck.rows[0].investment_transaction_id, buyTx.id);

      // Verify an unlinked investment transaction still deletes normally (HTTP 200)
      const normalTx = await InvestmentTransactionsService.recordTransaction(userA.userId, {
        investmentAccountId: broker.id,
        instrumentId: inst.id,
        sourceAccountId: bank.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-12T10:00:00.000Z',
        quantity: '2',
        price: '500.00',
      });
      const normalDelRes = await apiRequest('DELETE', `/api/investments/transactions/${normalTx.id}`);
      assert.strictEqual(normalDelRes.status, 200);
      const bankFinal = await AccountsService.getAccountById(userA.userId, bank.id);
      assert.strictEqual(bankFinal.currentBalance, '10000.00');
    });
  });
});

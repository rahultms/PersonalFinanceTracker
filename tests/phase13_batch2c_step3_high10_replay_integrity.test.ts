/**
 * Phase 13 — Sub-Batch 2C — Step 3: HIGH-10 Holdings Replay, Corporate-Action Integrity & Tax FIFO Regression Suite
 *
 * Covers confirmed HIGH-10 findings across service layer, TaxEngineService FIFO replay, and live Express HTTP API routes:
 *  - H10-01: Chronological single-holding replay for backdated BUY/SELL, effective-date SELL validation,
 *            and HTTP 409 rejection of backdated mutations conflicting with applied corporate actions
 *  - H10-02: Safe deletion (HTTP 409 for CA-generated transactions & pre-CA dependent transactions;
 *            chronological holding rebuild, tax replay, and rollback on invalid remaining history for permitted deletions)
 *  - H10-03: Manual SPLIT canonical multiplier metadata persistence + shared legacy metadata=NULL fallback
 *            across rebuildHolding, CorporateActionsService, and TaxEngineService
 *  - H10-04: Authoritative latest market_prices preservation across historical BUY, SELL, BONUS, and SPLIT
 *  - H10-05: DEMERGER/SPIN_OFF dynamic allocationPercent parent basis calculation + strict non-negative replay validation
 *  - H10-07: In-transaction TaxEngineService.replayUserTaxRealizations on manual BONUS, SPLIT, RIGHTS_ISSUE, RIGHTS_SUBSCRIPTION (create & delete)
 *
 * Note: Tests execute against embedded PGlite (DATABASE_URL unset).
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
  process.env.JWT_SECRET || 'phase13_batch2c_step3_high10_jwt_secret_minimum_64_characters_xyz';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';
process.env.SIP_SCHEDULER_ENABLED = 'false';

import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { createApp } from '../backend/src/app.ts';
import { resetAllRateLimiters } from '../backend/src/middleware/rate-limit.middleware.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { TaxEngineService } from '../backend/src/services/tax-engine.service.ts';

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

describe('Phase 13 — Sub-Batch 2C — Step 3: HIGH-10 Replay, Corporate-Action & Tax Integrity', () => {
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
    body?: any,
    session: AuthSession = userA
  ): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = {
      Origin: baseUrl,
      Cookie: session.cookieHeader,
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = session.csrfToken;
    }

    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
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

  async function registerUser(email: string, password: string, name: string): Promise<AuthSession> {
    const csrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: { Origin: baseUrl },
    });
    assert.equal(csrfRes.status, 200);
    const anonCookies = getSetCookies(csrfRes.headers).map((c) => c.split(';')[0]);
    const csrfData = (await csrfRes.json()) as { csrfToken: string };

    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: anonCookies.join('; '),
        'X-CSRF-Token': csrfData.csrfToken,
      },
      body: JSON.stringify({ email, password, name, currency: 'INR' }),
    });
    const json = await res.json();
    assert.equal(res.status, 201, `Expected 201 on register, got ${res.status}: ${JSON.stringify(json)}`);

    const sessionCookies = getSetCookies(res.headers).map((c) => c.split(';')[0]);
    const sessionCsrfRes = await fetch(`${baseUrl}/api/auth/csrf`, {
      headers: { Origin: baseUrl, Cookie: sessionCookies.join('; ') },
    });
    assert.equal(sessionCsrfRes.status, 200);
    const sessionCsrfJson = (await sessionCsrfRes.json()) as { csrfToken: string };
    const finalCookies = getSetCookies(sessionCsrfRes.headers).map((c) => c.split(';')[0]);

    const mergedMap = new Map<string, string>();
    for (const c of [...sessionCookies, ...finalCookies]) {
      const eq = c.indexOf('=');
      if (eq > 0) mergedMap.set(c.slice(0, eq), c);
    }

    return {
      userId: json.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: sessionCsrfJson.csrfToken,
    };
  }

  async function createFixture(initialBankBalance = '500000.00') {
    const tag = nextTag('h10');
    const bank = await AccountsService.createAccount(userA.userId, {
      name: `Bank ${tag}`,
      type: 'BANK',
      openingBalance: initialBankBalance,
      currency: 'INR',
    });
    const invAcc = await InvestmentAccountsService.createAccount(userA.userId, {
      name: `Demat ${tag}`,
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: `Stock ${tag}`,
      symbol: `ST${seq}`,
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
    });
    return { bank, invAcc, inst, tag };
  }

  async function getHoldingRow(investmentAccountId: string, instrumentId: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, quantity::text as "quantity", average_cost::text as "averageCost",
              invested_amount::text as "investedAmount", current_price::text as "currentPrice",
              current_value::text as "currentValue", is_active as "isActive"
       FROM investment_holdings
       WHERE user_id = $1 AND investment_account_id = $2 AND instrument_id = $3`,
      [userA.userId, investmentAccountId, instrumentId]
    );
    return res.rows[0] || null;
  }

  async function getTaxRealizationsForInstrument(instrumentId: string) {
    const client = await getRawPgClient();
    const res = await client.query(
      `SELECT id, sell_transaction_id as "sellTransactionId", buy_transaction_id as "buyTransactionId",
              matched_quantity::text as "matchedQuantity", cost_basis::text as "costBasis",
              sale_proceeds::text as "saleProceeds", realized_gain::text as "realizedGain",
              acquisition_date as "acquisitionDate", disposal_date as "disposalDate"
       FROM tax_realizations
       WHERE user_id = $1 AND instrument_id = $2
       ORDER BY disposal_date ASC, lot_index ASC, id ASC`,
      [userA.userId, instrumentId]
    );
    return res.rows;
  }

  before(async () => {
    await closeDb();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'high10-step3-test-'));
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
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    userA = await registerUser('high10_user@example.com', 'StrongPass!1234', 'High10 Tester');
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

  it('1. H10-01: backdated BUY replays only the affected holding chronologically, recalculates SELL realized_pnl, and syncs FIFO tax realizations', async () => {
    const { bank, invAcc, inst } = await createFixture('500000.00');

    // Create an unrelated holding to verify single-holding rebuild scope
    const otherInst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: `Unrelated ${nextTag('other')}`,
      symbol: `OTH${seq}`,
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
    });
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: otherInst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-05T10:00:00.000Z',
      quantity: '5',
      price: '500.00',
    });
    const otherBefore = await getHoldingRow(invAcc.id, otherInst.id);

    // Step 1: Record later BUY (2025-03-01, 10 units @ 200)
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-03-01T10:00:00.000Z',
      quantity: '10',
      price: '200.00',
    });

    // Step 2: Record SELL (2025-04-01, 10 units @ 300) -> initial realized_pnl = 3000 - 2000 = 1000
    const sellTx = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: '2025-04-01T10:00:00.000Z',
      quantity: '10',
      price: '300.00',
    });
    assert.equal(sellTx.realizedPnl, '1000.00');

    // Step 3: Insert backdated BUY (2025-01-01, 10 units @ 100)
    const backdatedBuy = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });

    // Chronological state:
    // 2025-01-01 BUY 10 @ 100 -> qty 10, invested 1000, avg 100
    // 2025-03-01 BUY 10 @ 200 -> qty 20, invested 3000, avg 150
    // 2025-04-01 SELL 10 @ 300 -> weighted-avg cost basis 1500, realized_pnl = 1500, remaining qty 10, invested 1500, avg 150
    const holding = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(holding.quantity, '10.00000000');
    assert.equal(holding.averageCost, '150.0000');
    assert.equal(holding.investedAmount, '1500.00');
    assert.equal(holding.isActive, true);

    const refreshedSell = await InvestmentTransactionsService.getTransactionById(userA.userId, sellTx.id);
    assert.equal(refreshedSell.realizedPnl, '1500.00');

    // Tax FIFO must match the backdated earlier BUY lot (10 @ 100 -> cost basis 1000, taxable gain 2000)
    const realizations = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(realizations.length, 1);
    assert.equal(realizations[0].buyTransactionId, backdatedBuy.id);
    assert.equal(realizations[0].costBasis, '1000.00');
    assert.equal(realizations[0].realizedGain, '2000.00');

    // Unrelated holding must remain completely untouched
    const otherAfter = await getHoldingRow(invAcc.id, otherInst.id);
    assert.deepEqual(otherAfter, otherBefore);
  });

  it('2. H10-01: SELL exceeding chronological available quantity at effective date or breaking a later SELL is rejected atomically', async () => {
    const { bank, invAcc, inst } = await createFixture('500000.00');

    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-03-01T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });

    const balanceBefore = (await AccountsService.getAccountById(userA.userId, bank.id)).currentBalance;

    // Backdated SELL on 2025-02-01 (before BUY on 2025-03-01) must be rejected
    await assert.rejects(
      () =>
        InvestmentTransactionsService.recordTransaction(userA.userId, {
          investmentAccountId: invAcc.id,
          instrumentId: inst.id,
          sourceAccountId: bank.id,
          transactionType: 'SELL',
          transactionDate: '2025-02-01T10:00:00.000Z',
          quantity: '5',
          price: '120.00',
        }),
      /Insufficient holding quantity on 2025-02-01/
    );

    // Verify rollback left bank balance and holding intact
    assert.equal((await AccountsService.getAccountById(userA.userId, bank.id)).currentBalance, balanceBefore);
    assert.equal((await getHoldingRow(invAcc.id, inst.id)).quantity, '10.00000000');

    // Add a second BUY (2025-05-01, 10 units) and SELL (2025-06-01, 15 units) -> 5 units remain
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-05-01T10:00:00.000Z',
      quantity: '10',
      price: '150.00',
    });
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-06-01T10:00:00.000Z',
      quantity: '15',
      price: '200.00',
    });

    // Intermediate SELL on 2025-04-01 of 8 units is valid on 2025-04-01 (10 held),
    // but leaves only 12 units on 2025-06-01 when 15 units are sold -> MUST fail and roll back!
    await assert.rejects(
      () =>
        InvestmentTransactionsService.recordTransaction(userA.userId, {
          investmentAccountId: invAcc.id,
          instrumentId: inst.id,
          transactionType: 'SELL',
          transactionDate: '2025-04-01T10:00:00.000Z',
          quantity: '8',
          price: '160.00',
        }),
      /Insufficient holding quantity on 2025-06-01/
    );

    // Holding quantity remains 5.00000000
    assert.equal((await getHoldingRow(invAcc.id, inst.id)).quantity, '5.00000000');
  });

  it('3. H10-01 & H10-02: backdated mutations and deletions conflicting with applied corporate actions or CA-generated rows return HTTP 409', async () => {
    const { bank, invAcc, inst } = await createFixture('500000.00');

    const buyTx = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });

    const ca = await CorporateActionsService.createCorporateAction(userA.userId, {
      instrumentId: inst.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2025-02-01',
    });
    const applied = await CorporateActionsService.applyCorporateAction(userA.userId, ca.id);
    assert.equal(applied.adjustments.length, 1);
    const caSplitTxId = applied.adjustments[0].investmentTransactionId;
    assert.ok(caSplitTxId);

    // Backdated BUY before applied split -> HTTP 409 + CORPORATE_ACTION_CONFLICT
    const buyConflictRes = await apiRequest('POST', '/api/investments/transactions', {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-20T10:00:00.000Z',
      quantity: '5',
      price: '110.00',
    });
    assert.equal(buyConflictRes.status, 409);
    assert.equal(buyConflictRes.json.success, false);
    assert.match(buyConflictRes.json.error, /applied STOCK_SPLIT corporate action/i);

    // Backdated SELL before applied split -> HTTP 409 + CORPORATE_ACTION_CONFLICT
    const sellConflictRes = await apiRequest('POST', '/api/investments/transactions', {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-01-25T10:00:00.000Z',
      quantity: '2',
      price: '120.00',
    });
    assert.equal(sellConflictRes.status, 409);
    assert.equal(sellConflictRes.json.success, false);
    assert.match(sellConflictRes.json.error, /applied STOCK_SPLIT corporate action/i);

    // Direct deletion of CA-generated SPLIT transaction -> HTTP 409 + CORPORATE_ACTION_TRANSACTION_PROTECTED
    const delCaTxRes = await apiRequest('DELETE', `/api/investments/transactions/${caSplitTxId}`);
    assert.equal(delCaTxRes.status, 409);
    assert.equal(delCaTxRes.json.success, false);
    assert.match(delCaTxRes.json.error, /corporate-action-generated transaction/i);
    await assert.rejects(
      () => InvestmentTransactionsService.deleteTransaction(userA.userId, caSplitTxId),
      (err: any) => err?.statusCode === 409 && err?.code === 'CORPORATE_ACTION_TRANSACTION_PROTECTED'
    );

    // Deletion of pre-CA BUY depended on by applied split -> HTTP 409 + CORPORATE_ACTION_CONFLICT
    const delPreCaBuyRes = await apiRequest('DELETE', `/api/investments/transactions/${buyTx.id}`);
    assert.equal(delPreCaBuyRes.status, 409);
    assert.equal(delPreCaBuyRes.json.success, false);
    assert.match(delPreCaBuyRes.json.error, /applied STOCK_SPLIT corporate action/i);
    await assert.rejects(
      () => InvestmentTransactionsService.deleteTransaction(userA.userId, buyTx.id),
      (err: any) => err?.statusCode === 409 && err?.code === 'CORPORATE_ACTION_CONFLICT'
    );

    // Non-holding-impacting DIVIDEND before split date is still permitted
    const divRes = await apiRequest('POST', '/api/investments/transactions', {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2025-01-15T10:00:00.000Z',
      quantity: '0',
      price: '50.00',
    });
    assert.equal(divRes.status, 201);

    // Post-CA SELL on or after effective date (same-day priority 3) is permitted
    const postSellRes = await apiRequest('POST', '/api/investments/transactions', {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-02-01T15:00:00.000Z',
      quantity: '5',
      price: '60.00',
    });
    assert.equal(postSellRes.status, 201);
    assert.equal((await getHoldingRow(invAcc.id, inst.id)).quantity, '15.00000000');
  });

  it('4. H10-02: permitted ordinary deletions rebuild holding chronologically, refresh tax realizations, and roll back if remaining history goes negative', async () => {
    const { bank, invAcc, inst } = await createFixture('100000.00');

    const buy1 = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });
    const buy2 = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-02-01T10:00:00.000Z',
      quantity: '10',
      price: '200.00',
    });
    const sell1 = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01T10:00:00.000Z',
      quantity: '5',
      price: '300.00',
    });
    // Initial: avg cost 150, sell1 realized_pnl = 1500 - 750 = 750
    assert.equal(sell1.realizedPnl, '750.00');
    // Bank balance: 100000 - 1000 - 2000 + 1500 = 98500
    assert.equal((await AccountsService.getAccountById(userA.userId, bank.id)).currentBalance, '98500.00');

    // Delete BUY #2 -> remaining ledger: BUY #1 (10 @ 100), SELL #1 (5 @ 300)
    await InvestmentTransactionsService.deleteTransaction(userA.userId, buy2.id);

    const holdingAfterBuy2Del = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(holdingAfterBuy2Del.quantity, '5.00000000');
    assert.equal(holdingAfterBuy2Del.averageCost, '100.0000');
    assert.equal(holdingAfterBuy2Del.investedAmount, '500.00');

    // SELL #1 realized_pnl must recalculate from 750.00 to 1000.00
    const sellAfterBuy2Del = await InvestmentTransactionsService.getTransactionById(userA.userId, sell1.id);
    assert.equal(sellAfterBuy2Del.realizedPnl, '1000.00');
    // Bank balance restored by +2000 -> 100500.00
    assert.equal((await AccountsService.getAccountById(userA.userId, bank.id)).currentBalance, '100500.00');

    // Attempt to delete BUY #1 while SELL #1 (5 units) still exists -> MUST fail & roll back completely
    await assert.rejects(
      () => InvestmentTransactionsService.deleteTransaction(userA.userId, buy1.id),
      /Insufficient holding quantity on 2025-03-01/
    );
    assert.ok(await InvestmentTransactionsService.getTransactionById(userA.userId, buy1.id));
    assert.equal((await AccountsService.getAccountById(userA.userId, bank.id)).currentBalance, '100500.00');
    assert.equal((await getHoldingRow(invAcc.id, inst.id)).quantity, '5.00000000');

    // Now delete SELL #1 -> holding rebuilds to 10 @ 100, bank balance reverses -1500 -> 99000, tax realizations cleared
    await InvestmentTransactionsService.deleteTransaction(userA.userId, sell1.id);
    const holdingAfterSellDel = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(holdingAfterSellDel.quantity, '10.00000000');
    assert.equal(holdingAfterSellDel.investedAmount, '1000.00');
    assert.equal((await AccountsService.getAccountById(userA.userId, bank.id)).currentBalance, '99000.00');
    assert.equal((await getTaxRealizationsForInstrument(inst.id)).length, 0);
  });

  it('5. H10-03: manual SPLIT persists canonical multiplier metadata and legacy NULL metadata replays identically across all three engines', async () => {
    const { invAcc, inst } = await createFixture();

    // Recording a SPLIT when quantity at effective date is 0 must fail
    await assert.rejects(
      () =>
        InvestmentTransactionsService.recordTransaction(userA.userId, {
          investmentAccountId: invAcc.id,
          instrumentId: inst.id,
          transactionType: 'SPLIT',
          transactionDate: '2025-01-01T10:00:00.000Z',
          quantity: '20',
          price: '0',
        }),
      /holding quantity at the effective date is 0/
    );

    // Record BUY 10 @ 100
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });

    // Record manual SPLIT -> post-split quantity 30 (3:1 split)
    const manualSplit = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SPLIT',
      transactionDate: '2025-02-01T10:00:00.000Z',
      quantity: '30',
      price: '0',
    });

    const parsedMeta =
      typeof manualSplit.metadata === 'string'
        ? JSON.parse(manualSplit.metadata)
        : manualSplit.metadata;
    assert.equal(parsedMeta.manualSplit, true);
    assert.equal(parsedMeta.multiplier, '3');
    assert.equal(parsedMeta.preQuantity, '10.00000000');
    assert.equal(parsedMeta.postQuantity, '30.00000000');

    const holdingWithMeta = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(holdingWithMeta.quantity, '30.00000000');
    assert.equal(holdingWithMeta.investedAmount, '1000.00');
    assert.equal(holdingWithMeta.averageCost, '33.3333');

    // Simulate a legacy manual SPLIT row with metadata = NULL and verify all 3 engines agree identically
    const client = await getRawPgClient();
    await client.query(
      `UPDATE investment_transactions SET metadata = NULL WHERE id = $1 AND user_id = $2`,
      [manualSplit.id, userA.userId]
    );

    // Engine 1: InvestmentHoldingsService.rebuildHolding
    const rebuiltLegacy = await InvestmentHoldingsService.rebuildHolding(
      userA.userId,
      invAcc.id,
      inst.id
    );
    assert.equal(rebuiltLegacy.quantity, '30.00000000');
    assert.equal(rebuiltLegacy.investedAmount, '1000.00');

    // Engine 2: CorporateActionsService.previewCorporateAction (e.g. a subsequent 1:1 BONUS on 2025-03-01)
    const preview = await CorporateActionsService.previewCorporateAction(userA.userId, {
      instrumentId: inst.id,
      actionType: 'BONUS',
      ratioNumerator: 1,
      ratioDenominator: 1,
      effectiveDate: '2025-03-01',
    });
    assert.equal(preview.isValid, true);
    assert.equal(preview.totalPreQuantity, '30.00000000');
    assert.equal(preview.totalPostQuantity, '60.00000000');

    // Engine 3: TaxEngineService FIFO replay on SELL of 15 units @ 50 -> cost basis 500, gain 250
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-04-01T10:00:00.000Z',
      quantity: '15',
      price: '50.00',
    });
    const taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].costBasis, '500.00');
    assert.equal(taxRows[0].realizedGain, '250.00');
  });

  it('6. H10-04: historical BUY, SELL, BONUS, and SPLIT transactions never overwrite authoritative latest market_prices', async () => {
    const { invAcc, inst } = await createFixture();

    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });

    // Record authoritative latest market price = 250.00
    await MarketDataService.recordPrice(userA.userId, inst.id, {
      price: '250.00',
      currency: 'INR',
      priceTimestamp: '2025-06-01T12:00:00.000Z',
      source: 'MANUAL',
    });
    assert.equal((await getHoldingRow(invAcc.id, inst.id)).currentPrice, '250.0000');

    // Historical backdated BUY @ 80 -> currentPrice must stay 250.0000
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2024-12-01T10:00:00.000Z',
      quantity: '10',
      price: '80.00',
    });
    let h = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(h.currentPrice, '250.0000');
    assert.equal(h.currentValue, '5000.00');

    // Historical SELL @ 120 -> currentPrice must stay 250.0000
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-02-01T10:00:00.000Z',
      quantity: '5',
      price: '120.00',
    });
    h = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(h.currentPrice, '250.0000');
    assert.equal(h.currentValue, '3750.00');

    // Historical BONUS @ 0 -> currentPrice must stay 250.0000
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BONUS',
      transactionDate: '2025-02-10T10:00:00.000Z',
      quantity: '5',
      price: '0',
    });
    h = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(h.currentPrice, '250.0000');
    assert.equal(h.currentValue, '5000.00');

    // Historical manual SPLIT (20 -> 40) @ 0 -> currentPrice must stay 250.0000
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SPLIT',
      transactionDate: '2025-02-20T10:00:00.000Z',
      quantity: '40',
      price: '0',
    });
    h = await getHoldingRow(invAcc.id, inst.id);
    assert.equal(h.quantity, '40.00000000');
    assert.equal(h.currentPrice, '250.0000');
    assert.equal(h.currentValue, '10000.00');
  });

  it('7. H10-05: DEMERGER/SPIN_OFF parent basis uses dynamic allocationPercent (ignoring stale remainingBasis) and invalid negative histories are rejected', async () => {
    const { invAcc, inst: parentInst } = await createFixture();
    const targetInst = await InvestmentInstrumentsService.createInstrument(userA.userId, {
      name: `Spinoff ${nextTag('spin')}`,
      symbol: `SPN${seq}`,
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
    });

    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: parentInst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });

    const demerger = await CorporateActionsService.createCorporateAction(userA.userId, {
      instrumentId: parentInst.id,
      sourceInstrumentId: parentInst.id,
      targetInstrumentId: targetInst.id,
      actionType: 'DEMERGER',
      ratioNumerator: 1,
      ratioDenominator: 1,
      allocationPercent: 30,
      effectiveDate: '2025-02-01',
    });
    const applied = await CorporateActionsService.applyCorporateAction(userA.userId, demerger.id);
    const parentAdj = applied.adjustments.find((a) => a.instrumentId === parentInst.id);
    assert.ok(parentAdj?.investmentTransactionId);

    // Corrupt remainingBasis to a stale hardcoded value while keeping allocationPercent = "30"
    const client = await getRawPgClient();
    const txRow = await client.query(
      `SELECT metadata FROM investment_transactions WHERE id = $1`,
      [parentAdj.investmentTransactionId]
    );
    const meta = typeof txRow.rows[0].metadata === 'string'
      ? JSON.parse(txRow.rows[0].metadata)
      : txRow.rows[0].metadata;
    meta.remainingBasis = '999.00';
    await client.query(
      `UPDATE investment_transactions SET metadata = $1 WHERE id = $2`,
      [JSON.stringify(meta), parentAdj.investmentTransactionId]
    );

    // rebuildHolding must derive parent invested dynamically from allocationPercent (1000 - 30% = 700.00)
    const rebuiltParent = await InvestmentHoldingsService.rebuildHolding(
      userA.userId,
      invAcc.id,
      parentInst.id
    );
    assert.equal(rebuiltParent.investedAmount, '700.00');
    assert.equal(rebuiltParent.averageCost, '70.0000');

    // Verify invalid negative chronological history (corrupted SELL > available qty) is rejected, never clamped to 0
    const badFixture = await createFixture();
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: badFixture.invAcc.id,
      instrumentId: badFixture.inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: '5',
      price: '100.00',
    });
    // Force an invalid oversized SELL directly in DB to simulate corrupted history
    await client.query(
      `INSERT INTO investment_transactions (
         user_id, investment_account_id, instrument_id, transaction_type,
         transaction_date, quantity, price, gross_amount, fees, taxes, net_amount, realized_pnl
       ) VALUES ($1, $2, $3, 'SELL', '2025-02-01T10:00:00.000Z', 10.00000000, 120.00, 1200.00, 0, 0, 1200.00, 0)`,
      [userA.userId, badFixture.invAcc.id, badFixture.inst.id]
    );

    await assert.rejects(
      () =>
        InvestmentHoldingsService.rebuildHolding(
          userA.userId,
          badFixture.invAcc.id,
          badFixture.inst.id
        ),
      /Insufficient holding quantity on 2025-02-01/
    );

    // CorporateActionsService.previewCorporateAction must also flag invalid negative history instead of silently clamping
    const badPreview = await CorporateActionsService.previewCorporateAction(userA.userId, {
      instrumentId: badFixture.inst.id,
      actionType: 'BONUS',
      ratioNumerator: 1,
      ratioDenominator: 1,
      effectiveDate: '2025-03-01',
    });
    assert.equal(badPreview.isValid, false);
    assert.ok(badPreview.errors.some((e) => /Invalid historical ledger/.test(e)));
  });

  it('8. H10-07: manual BONUS, SPLIT, RIGHTS_ISSUE, and RIGHTS_SUBSCRIPTION trigger in-transaction tax realization replay on create and delete', async () => {
    const { invAcc, inst } = await createFixture();

    // Baseline: BUY 10 @ 100 on 2025-01-01, SELL 10 @ 200 on 2025-06-01
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: '10',
      price: '100.00',
    });
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-06-01T10:00:00.000Z',
      quantity: '10',
      price: '200.00',
    });

    let taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].costBasis, '1000.00');
    assert.equal(taxRows[0].realizedGain, '1000.00');

    // 1. Backdated manual BONUS (10 units on 2025-03-01) -> FIFO still consumes earlier 2025-01-01 BUY lot,
    //    now add a manual SPLIT (2025-04-01, 20 -> 40 units = 2x multiplier) which halves unit cost of the 2025-01-01 lot!
    const manualBonus = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BONUS',
      transactionDate: '2025-03-01T10:00:00.000Z',
      quantity: '10',
      price: '0',
    });
    const manualSplit = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SPLIT',
      transactionDate: '2025-04-01T10:00:00.000Z',
      quantity: '40',
      price: '0',
    });

    // Without calling TaxEngineService.replayUserTaxRealizations manually, tax_realizations MUST already reflect 2x split:
    // 10 sold units from split-adjusted lot @ ₹50/unit -> cost basis 500.00, realized gain 1500.00!
    taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].costBasis, '500.00');
    assert.equal(taxRows[0].realizedGain, '1500.00');

    // Delete manual SPLIT -> tax_realizations MUST immediately revert to costBasis 1000.00, realizedGain 1000.00
    await InvestmentTransactionsService.deleteTransaction(userA.userId, manualSplit.id);
    taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].costBasis, '1000.00');
    assert.equal(taxRows[0].realizedGain, '1000.00');

    // Delete manual BONUS -> verify replay succeeds and holding returns to 0
    await InvestmentTransactionsService.deleteTransaction(userA.userId, manualBonus.id);
    assert.equal((await getHoldingRow(invAcc.id, inst.id)).quantity, '0.00000000');

    // 2. Backdated manual RIGHTS_ISSUE (2024-11-01, 5 @ 60) -> consumed first by FIFO before 2025-01-01 BUY!
    const rightsIssue = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'RIGHTS_ISSUE',
      transactionDate: '2024-11-01T10:00:00.000Z',
      quantity: '5',
      price: '60.00',
    });
    // FIFO now matches: 5 units @ 60 (cost 300) + 5 units @ 100 (cost 500) = total cost 800, total gain 1200
    taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 2);
    assert.equal(taxRows[0].buyTransactionId, rightsIssue.id);
    assert.equal(taxRows[0].costBasis, '300.00');
    assert.equal(taxRows[1].costBasis, '500.00');

    // 3. Backdated manual RIGHTS_SUBSCRIPTION (2024-12-01, 5 @ 80) -> fills remaining 5 units of SELL!
    const rightsSub = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'RIGHTS_SUBSCRIPTION',
      transactionDate: '2024-12-01T10:00:00.000Z',
      quantity: '5',
      price: '80.00',
    });
    // FIFO now matches: 5 units @ 60 (300) + 5 units @ 80 (400) = total cost 700, gain 1300
    taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 2);
    assert.equal(taxRows[0].buyTransactionId, rightsIssue.id);
    assert.equal(taxRows[0].costBasis, '300.00');
    assert.equal(taxRows[1].buyTransactionId, rightsSub.id);
    assert.equal(taxRows[1].costBasis, '400.00');

    // Delete both rights transactions -> FIFO reverts cleanly to the single 2025-01-01 BUY lot (cost 1000)
    await InvestmentTransactionsService.deleteTransaction(userA.userId, rightsSub.id);
    await InvestmentTransactionsService.deleteTransaction(userA.userId, rightsIssue.id);
    taxRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(taxRows.length, 1);
    assert.equal(taxRows[0].costBasis, '1000.00');
    assert.equal(taxRows[0].realizedGain, '1000.00');

    // Verify manual TaxEngineService.replayUserTaxRealizations agrees 100% with the auto-replayed rows
    await TaxEngineService.replayUserTaxRealizations(userA.userId);
    const recheckedRows = await getTaxRealizationsForInstrument(inst.id);
    assert.equal(recheckedRows.length, 1);
    assert.equal(recheckedRows[0].costBasis, '1000.00');
    assert.equal(recheckedRows[0].realizedGain, '1000.00');
  });
});

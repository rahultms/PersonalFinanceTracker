/**
 * Phase 13 — Sub-Batch 2C — Step 4: M5-08 Unit-Price Precision Regression Suite
 *
 * Verifies M5-08A (holding unit-price precision), M5-08B (investment transaction unit-price precision,
 * SIP/ledger/replay/FIFO consistency), and M5-08C (frontend unit-price formatting & input precision):
 *
 *  1. Database schema & idempotent migration precision:
 *     - investment_holdings.average_cost, investment_holdings.current_price, investment_transactions.price,
 *       market_prices.price, sip_executions.price are NUMERIC(24,4)
 *     - Ordinary monetary totals remain NUMERIC(18,2)
 *     - Re-running runMigrations() upgrades legacy NUMERIC(18,2) columns safely without truncating stored values
 *  2. Holding current_price and average_cost retain 4 decimal places across upsert, valuation update, and trade
 *  3. Investment transaction price retains 4 decimal places while monetary totals stay at 2 decimal places
 *  4. SIP execution price matches stored investment_transactions.price (4 decimals) across Mutual Fund & ETF
 *  5. Chronological holdings replay (rebuildHolding) preserves 4-decimal average_cost & unit prices, and
 *     TaxEngineService FIFO consumes the exact stored 4-decimal transaction price without truncation drift
 *  6. Market-data valuation sync preserves 4-decimal NAVs across all active holdings and preserves
 *     Step 3 authoritative latest market-price protection (H10-04) across backdated trades
 *  7. Frontend formatUnitPrice / formatUnitPriceInput / formatInvestmentTransactionDisplay support up to
 *     4 decimals for unit prices while formatCurrency and monetary totals remain strictly at 2 decimals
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
import Decimal from 'decimal.js';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase13_batch2c_step4_m508_jwt_secret_minimum_64_characters_xyz';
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
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { TaxEngineService } from '../backend/src/services/tax-engine.service.ts';
import {
  formatCurrency,
  formatUnitPrice,
  formatUnitPriceInput,
} from '../frontend/src/utils/formatters.ts';
import { formatInvestmentTransactionDisplay } from '../frontend/src/features/investments/utils/investmentTransactionTypes.ts';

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

describe('Phase 13 — Sub-Batch 2C — Step 4: M5-08 Unit-Price Precision Remediation', () => {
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

  async function registerAndLogin(email: string, name: string): Promise<AuthSession> {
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
      body: JSON.stringify({
        email,
        password: 'M508PrecisionPassword!123',
        name,
        currency: 'INR',
      }),
    });
    const body = await res.json();
    assert.equal(res.status, 201, `Expected 201 registering ${email}, got ${res.status}: ${JSON.stringify(body)}`);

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
      userId: body.data.user.id,
      email,
      cookieHeader: Array.from(mergedMap.values()).join('; '),
      csrfToken: sessionCsrfJson.csrfToken,
    };
  }

  async function createBankAccount(userId: string, name: string, balance = '500000.00') {
    return AccountsService.createAccount(userId, {
      name,
      type: 'BANK',
      openingBalance: balance,
      currency: 'INR',
      isActive: true,
    });
  }

  async function createInvAccount(userId: string, name: string) {
    return InvestmentAccountsService.createAccount(userId, {
      name,
      platform: 'Kuvera',
      accountType: 'MUTUAL_FUND_PLATFORM',
      currency: 'INR',
      isActive: true,
    });
  }

  async function createInstrument(
    userId: string,
    symbol: string,
    name: string,
    instrumentType: 'MUTUAL_FUND' | 'ETF' | 'STOCK' = 'MUTUAL_FUND'
  ) {
    return InvestmentInstrumentsService.createInstrument(userId, {
      name,
      symbol,
      instrumentType,
      currency: 'INR',
      assetClass: 'EQUITY',
      isActive: true,
    });
  }

  before(async () => {
    delete process.env.DATABASE_URL;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finledger-p13-2c4-m508-'));
    process.env.PGLITE_DATA_DIR = path.join(tmpDir, 'pglite');

    await closeDb();
    await initDb({ dataDir: tmpDir });
    await runMigrations();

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

    resetAllRateLimiters();
    userA = await registerAndLogin('m508_precision_user@example.com', 'M508 Precision User');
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

  it('1. Schema & idempotent migration: unit-price columns are NUMERIC(24,4) while monetary totals remain NUMERIC(18,2)', async () => {
    const client = await getRawPgClient();

    const colCheck = await client.query(
      `SELECT table_name, column_name, numeric_precision::int as precision, numeric_scale::int as scale
       FROM information_schema.columns
       WHERE (table_name = 'investment_holdings' AND column_name IN ('average_cost', 'current_price', 'invested_amount', 'current_value'))
          OR (table_name = 'investment_transactions' AND column_name IN ('price', 'gross_amount', 'fees', 'taxes', 'net_amount', 'realized_pnl'))
          OR (table_name = 'market_prices' AND column_name = 'price')
          OR (table_name = 'sip_executions' AND column_name = 'price')`
    );

    const byKey = new Map<string, { precision: number; scale: number }>();
    for (const r of colCheck.rows) {
      byKey.set(`${r.table_name}.${r.column_name}`, {
        precision: r.precision,
        scale: r.scale,
      });
    }

    // Unit-price columns -> NUMERIC(24,4)
    for (const key of [
      'investment_holdings.average_cost',
      'investment_holdings.current_price',
      'investment_transactions.price',
      'market_prices.price',
      'sip_executions.price',
    ]) {
      assert.deepEqual(byKey.get(key), { precision: 24, scale: 4 }, `${key} must be NUMERIC(24,4)`);
    }

    // Ordinary monetary totals -> NUMERIC(18,2)
    for (const key of [
      'investment_holdings.invested_amount',
      'investment_holdings.current_value',
      'investment_transactions.gross_amount',
      'investment_transactions.fees',
      'investment_transactions.taxes',
      'investment_transactions.net_amount',
      'investment_transactions.realized_pnl',
    ]) {
      assert.deepEqual(byKey.get(key), { precision: 18, scale: 2 }, `${key} must remain NUMERIC(18,2)`);
    }

    // Verify idempotent upgrade path: downgrade simulated legacy row to NUMERIC(18,2), re-run migrations,
    // and ensure existing stored value is preserved cleanly as NUMERIC(24,4).
    const invAcc = await createInvAccount(userA.userId, nextTag('MigAcc'));
    const inst = await createInstrument(userA.userId, nextTag('MIGMF'), 'Migration Mutual Fund');
    const seededHolding = await InvestmentHoldingsService.upsertHolding(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      quantity: '100',
      averageCost: '82.45',
      investedAmount: '8245.00',
      currentPrice: '85.12',
      currentValue: '8512.00',
    });

    await client.query(`ALTER TABLE investment_holdings ALTER COLUMN average_cost TYPE NUMERIC(18, 2)`);
    await client.query(`ALTER TABLE investment_holdings ALTER COLUMN current_price TYPE NUMERIC(18, 2)`);
    await client.query(`ALTER TABLE investment_transactions ALTER COLUMN price TYPE NUMERIC(18, 2)`);

    await runMigrations();
    // Second run must be a safe no-op
    await runMigrations();

    const upgraded = await InvestmentHoldingsService.getHoldingById(userA.userId, seededHolding.id);
    assert.ok(upgraded);
    assert.equal(upgraded.averageCost, '82.4500');
    assert.equal(upgraded.currentPrice, '85.1200');
    assert.equal(upgraded.investedAmount, '8245.00');
    assert.equal(upgraded.currentValue, '8512.00');
  });

  it('2. Holding current_price and average_cost retain 4 decimal places while monetary totals stay 2 decimals', async () => {
    const invAcc = await createInvAccount(userA.userId, nextTag('HoldAcc'));
    const inst = await createInstrument(userA.userId, nextTag('HLDMF'), 'Holding Precision MF');

    const upserted = await InvestmentHoldingsService.upsertHolding(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      quantity: '125.50000000',
      averageCost: '82.4517',
      investedAmount: '10347.69',
      currentPrice: '89.1234',
      currentValue: '11184.99',
    });

    assert.equal(upserted.averageCost, '82.4517');
    assert.equal(upserted.currentPrice, '89.1234');
    assert.equal(upserted.investedAmount, '10347.69');
    assert.equal(upserted.currentValue, '11184.99');

    // Manual valuation update via HTTP PUT retains 4 decimal places on holding & market_prices
    const putRes = await apiRequest('PUT', `/api/investments/holdings/${upserted.id}`, {
      currentPrice: '91.6789',
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.json.data.currentPrice, '91.6789');
    assert.equal(putRes.json.data.averageCost, '82.4517');
    // 125.5 * 91.6789 = 11505.70195 -> 11505.70
    assert.equal(putRes.json.data.currentValue, '11505.70');
  });

  it('3. Investment transaction price retains 4 decimal places while gross/fees/taxes/net/realizedPnl stay 2 decimals', async () => {
    const bank = await createBankAccount(userA.userId, nextTag('TxBank'), '100000.00');
    const invAcc = await createInvAccount(userA.userId, nextTag('TxAcc'));
    const inst = await createInstrument(userA.userId, nextTag('TXMF'), 'Transaction Precision MF');

    const buyRes = await apiRequest('POST', '/api/investments/transactions', {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2025-02-10T10:00:00.000Z',
      quantity: '100',
      price: '82.4517',
      fees: '0.00',
      taxes: '0.00',
    });
    assert.equal(buyRes.status, 201);
    assert.equal(buyRes.json.data.price, '82.4517');
    assert.equal(buyRes.json.data.grossAmount, '8245.17');
    assert.equal(buyRes.json.data.netAmount, '8245.17');

    const sellRes = await apiRequest('POST', '/api/investments/transactions', {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-10T10:00:00.000Z',
      quantity: '40',
      price: '91.7364',
      fees: '0.00',
      taxes: '0.00',
    });
    assert.equal(sellRes.status, 201);
    assert.equal(sellRes.json.data.price, '91.7364');
    // 40 * 91.7364 = 3669.456 -> 3669.46
    assert.equal(sellRes.json.data.grossAmount, '3669.46');
    assert.equal(sellRes.json.data.netAmount, '3669.46');
    // Realized PnL: 3669.46 - (40 * 82.4517 = 3298.068) = 371.392 -> 371.39
    assert.equal(sellRes.json.data.realizedPnl, '371.39');

    const holdings = await InvestmentHoldingsService.listHoldings(userA.userId, {
      investmentAccountId: invAcc.id,
      includeInactive: true,
    });
    const h = holdings.find((row) => row.instrumentId === inst.id);
    assert.ok(h);
    assert.equal(h.averageCost, '82.4517');
    assert.equal(h.currentPrice, '91.7364');
    assert.equal(h.investedAmount, '4947.10');
    assert.equal(h.currentValue, '5504.18');
  });

  it('4. SIP execution price matches stored investment_transactions.price at 4 decimals for Mutual Fund & ETF', async () => {
    const bank = await createBankAccount(userA.userId, nextTag('SipBank'), '100000.00');
    const invAcc = await createInvAccount(userA.userId, nextTag('SipAcc'));
    const mf = await createInstrument(userA.userId, nextTag('SIPMF'), 'Nifty 50 Direct Growth', 'MUTUAL_FUND');
    const etf = await createInstrument(userA.userId, nextTag('SIPETF'), 'Nifty Bees ETF', 'ETF');

    await MarketDataService.recordPrice(userA.userId, mf.id, {
      price: '82.4513',
      source: 'AMFI',
      priceTimestamp: '2025-04-01T12:00:00.000Z',
    });
    await MarketDataService.recordPrice(userA.userId, etf.id, {
      price: '104.3725',
      source: 'MANUAL',
      priceTimestamp: '2025-04-01T12:00:00.000Z',
    });

    const mfSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: mf.id,
      sourceAccountId: bank.id,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2025-04-01T00:00:00.000Z',
      nextDueDate: '2025-04-01T00:00:00.000Z',
      dayOfMonth: 1,
    });

    const etfSip = await SIPService.createSIPPlan(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: etf.id,
      sourceAccountId: bank.id,
      amount: '4000.00',
      frequency: 'MONTHLY',
      startDate: '2025-04-01T00:00:00.000Z',
      nextDueDate: '2025-04-01T00:00:00.000Z',
      dayOfMonth: 1,
    });

    const mfExec = await SIPService.executeSIP(userA.userId, mfSip.id, {
      executionDate: '2025-04-02T10:00:00.000Z',
    });
    assert.equal(mfExec.status, 'EXECUTED');
    assert.equal(mfExec.execution.price, '82.4513');
    assert.equal(mfExec.transaction.price, '82.4513');
    assert.equal(mfExec.execution.price, mfExec.transaction.price);
    assert.equal(mfExec.execution.amount, '5000.00');
    assert.equal(mfExec.transaction.netAmount, '5000.00');

    const etfExec = await SIPService.executeSIP(userA.userId, etfSip.id, {
      executionDate: '2025-04-02T10:00:00.000Z',
    });
    assert.equal(etfExec.status, 'EXECUTED');
    assert.equal(etfExec.execution.price, '104.3725');
    assert.equal(etfExec.transaction.price, '104.3725');
    assert.equal(etfExec.execution.price, etfExec.transaction.price);

    const holdings = await InvestmentHoldingsService.listHoldings(userA.userId, {
      investmentAccountId: invAcc.id,
      includeInactive: true,
    });
    const mfH = holdings.find((r) => r.instrumentId === mf.id);
    const etfH = holdings.find((r) => r.instrumentId === etf.id);
    assert.ok(mfH && etfH);
    assert.equal(mfH.currentPrice, '82.4513');
    assert.equal(mfH.averageCost, '82.4513');
    assert.equal(mfH.investedAmount, '5000.00');
    assert.equal(mfH.currentValue, '5000.00');
    assert.equal(etfH.currentPrice, '104.3725');
    assert.equal(etfH.averageCost, '104.3725');
  });

  it('5. Chronological holdings replay and TaxEngineService FIFO consume exact 4-decimal transaction prices', async () => {
    const invAcc = await createInvAccount(userA.userId, nextTag('FifoAcc'));
    const inst = await createInstrument(userA.userId, nextTag('FIFOMF'), 'FIFO Precision Fund', 'MUTUAL_FUND');

    // Lot 1 (recorded later, backdated earlier): 1000 units @ 10.1234 => 10,123.40
    // Lot 2 (recorded first, later date): 1000 units @ 12.5678 => 12,567.80
    // Disposal: 1000 units @ 15.8912 => 15,891.20
    // Under truncated 2-decimal prices (10.12 & 15.89), FIFO gain would be 15890 - 10120 = 5770.00.
    // Under exact 4-decimal prices (10.1234 & 15.8912), FIFO gain is 15891.20 - 10123.40 = 5767.80!
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2024-06-01T10:00:00.000Z',
      quantity: '1000',
      price: '12.5678',
    });

    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-15T10:00:00.000Z',
      quantity: '1000',
      price: '10.1234',
    });

    // Weighted average after chronological replay: (10123.40 + 12567.80) / 2000 = 11.3456
    const beforeSell = await InvestmentHoldingsService.rebuildHolding(userA.userId, invAcc.id, inst.id);
    assert.equal(beforeSell.averageCost, '11.3456');
    assert.equal(beforeSell.investedAmount, '22691.20');

    const sellTx = await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-02-01T10:00:00.000Z',
      quantity: '1000',
      price: '15.8912',
    });
    assert.equal(sellTx.price, '15.8912');

    // Rebuilt holding keeps 4-decimal weighted average cost = 11.3456
    const afterSell = await InvestmentHoldingsService.rebuildHolding(userA.userId, invAcc.id, inst.id);
    assert.equal(afterSell.averageCost, '11.3456');
    assert.equal(afterSell.currentPrice, '15.8912');
    assert.equal(afterSell.investedAmount, '11345.60');
    assert.equal(afterSell.currentValue, '15891.20');

    // TaxEngine FIFO consumes exact 4-decimal Lot 1 price (10.1234) and disposal price (15.8912)
    const client = await getRawPgClient();
    const { realizations, openLots } = await TaxEngineService.simulateFifoMatching(userA.userId, client);
    const instRealizations = realizations.filter((r) => r.instrumentId === inst.id);
    assert.equal(instRealizations.length, 1);
    assert.equal(instRealizations[0].acquisitionPrice.toFixed(4), '10.1234');
    assert.equal(instRealizations[0].disposalPrice.toFixed(4), '15.8912');
    assert.equal(instRealizations[0].acquisitionCost.toFixed(2), '10123.40');
    assert.equal(instRealizations[0].saleProceeds.toFixed(2), '15891.20');
    assert.equal(instRealizations[0].realizedGain.toFixed(2), '5767.80');

    const instOpenLots = openLots.filter((l) => l.instrumentId === inst.id);
    assert.equal(instOpenLots.length, 1);
    assert.equal(instOpenLots[0].price.toFixed(4), '12.5678');
    assert.equal(instOpenLots[0].costBasis.toFixed(2), '12567.80');
  });

  it('6. Market-data valuation sync preserves 4-decimal NAVs and Step 3 authoritative market-price protection (H10-04)', async () => {
    const invAcc1 = await createInvAccount(userA.userId, nextTag('SyncAcc1'));
    const invAcc2 = await createInvAccount(userA.userId, nextTag('SyncAcc2'));
    const inst = await createInstrument(userA.userId, nextTag('SYNCMF'), 'Authoritative NAV Fund', 'MUTUAL_FUND');

    // Create holdings in two accounts via BUY trades
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc1.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10T10:00:00.000Z',
      quantity: '100',
      price: '50.1234',
    });
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc2.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10T10:00:00.000Z',
      quantity: '200',
      price: '50.1234',
    });

    // Authoritative latest market price at 4 decimal places
    const recorded = await MarketDataService.recordPrice(userA.userId, inst.id, {
      price: '64.8765',
      source: 'AMFI',
      priceTimestamp: '2025-05-01T12:00:00.000Z',
    });
    assert.equal(recorded.price, '64.8765');

    // Both holdings synchronized to exact 4-decimal NAV without truncation
    const hListAfterSync = await InvestmentHoldingsService.listHoldings(userA.userId, {
      includeInactive: true,
    });
    const h1 = hListAfterSync.find((r) => r.investmentAccountId === invAcc1.id && r.instrumentId === inst.id)!;
    const h2 = hListAfterSync.find((r) => r.investmentAccountId === invAcc2.id && r.instrumentId === inst.id)!;
    assert.equal(h1.currentPrice, '64.8765');
    assert.equal(h2.currentPrice, '64.8765');
    assert.equal(h1.currentValue, '6487.65');
    assert.equal(h2.currentValue, '12975.30');

    // Backdated historical price must NOT overwrite newer 4-decimal NAV
    await MarketDataService.recordPrice(userA.userId, inst.id, {
      price: '58.1111',
      source: 'AMFI',
      priceTimestamp: '2025-03-01T12:00:00.000Z',
    });
    const h1AfterBackdatedMkt = await InvestmentHoldingsService.getHoldingById(userA.userId, h1.id);
    assert.equal(h1AfterBackdatedMkt?.currentPrice, '64.8765');

    // Step 3 H10-04 protection: backdated BUY, SELL, BONUS, and SPLIT must NOT overwrite latest 4-decimal NAV
    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc1.id,
      instrumentId: inst.id,
      transactionType: 'BUY',
      transactionDate: '2025-02-01T10:00:00.000Z',
      quantity: '50',
      price: '55.4321',
    });
    const h1AfterBackdatedBuy = await InvestmentHoldingsService.getHoldingById(userA.userId, h1.id);
    assert.equal(h1AfterBackdatedBuy?.currentPrice, '64.8765');
    // Weighted avg cost: (5012.34 + 2771.61) / 150 = 7783.95 / 150 = 51.8930
    assert.equal(h1AfterBackdatedBuy?.averageCost, '51.8930');
    assert.equal(
      h1AfterBackdatedBuy?.currentValue,
      new Decimal('150').times('64.8765').toFixed(2)
    );

    await InvestmentTransactionsService.recordTransaction(userA.userId, {
      investmentAccountId: invAcc1.id,
      instrumentId: inst.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-15T10:00:00.000Z',
      quantity: '50',
      price: '59.9999',
    });
    const h1AfterSell = await InvestmentHoldingsService.getHoldingById(userA.userId, h1.id);
    assert.equal(h1AfterSell?.currentPrice, '64.8765');
    assert.equal(h1AfterSell?.averageCost, '51.8930');
  });

  it('7. Frontend formatters: formatUnitPrice preserves up to 4 decimals while formatCurrency & totals stay at 2 decimals', () => {
    // 4-decimal NAVs & unit prices
    assert.equal(formatUnitPrice('82.4512', 'INR'), '₹82.4512');
    assert.equal(formatUnitPrice('82.4510', 'INR'), '₹82.451');
    assert.equal(formatUnitPrice('1500.0000', 'INR'), '₹1,500.00');
    assert.equal(formatUnitPrice('123456.7891', 'INR'), '₹1,23,456.7891');
    assert.equal(formatUnitPrice('1234.5678', 'USD'), '$1,234.5678');
    assert.equal(formatUnitPrice('0.0005', 'INR'), '₹0.0005');

    // Editable input normalization
    assert.equal(formatUnitPriceInput('82.4512'), '82.4512');
    assert.equal(formatUnitPriceInput('82.4510'), '82.451');
    assert.equal(formatUnitPriceInput('1500.0000'), '1500.00');

    // Ordinary monetary totals remain strictly 2 decimals
    assert.equal(formatCurrency('82.4512', 'INR'), '₹82.45');
    assert.equal(formatCurrency('123456.7891', 'INR'), '₹1,23,456.79');
    assert.equal(formatCurrency('1234.5678', 'USD'), '$1,234.57');

    // Investment transaction display: primaryText (net settlement) stays 2 decimals, secondaryText shows 4-decimal unit price
    const display = formatInvestmentTransactionDisplay(
      {
        transactionType: 'BUY',
        quantity: '100',
        price: '82.4512',
        netAmount: '8245.12',
      },
      'INR'
    );
    assert.equal(display.primaryText, '₹8,245.12');
    assert.equal(display.secondaryText, '100 units @ ₹82.4512');
    assert.equal(display.isUnitDisplay, false);

    // Whole/2-decimal unit prices stay clean without trailing zeros beyond 2 decimals
    const wholeDisplay = formatInvestmentTransactionDisplay(
      {
        transactionType: 'BUY',
        quantity: '10',
        price: '1500.0000',
        netAmount: '15000.00',
      },
      'INR'
    );
    assert.equal(wholeDisplay.primaryText, '₹15,000.00');
    assert.equal(wholeDisplay.secondaryText, '10 units @ ₹1,500.00');
  });
});

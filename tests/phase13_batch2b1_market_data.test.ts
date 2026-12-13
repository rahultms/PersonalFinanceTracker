/**
 * Phase 13 — Step 6 (Sub-Batch 2B.1): Market Data Integrity & Valuation Sync Regression Suite
 *
 * Covers MED-05 findings M5-01 through M5-07 across Zod validation, service layer,
 * Import/Export, Holdings manual valuation updates, live Express API routes, and frontend modal guards:
 *  - M5-01: Backdated/historical prices must not overwrite newer holding valuations
 *  - M5-02: Authoritative latest market price deterministic ordering (price_timestamp DESC, created_at DESC, id DESC)
 *  - M5-03: Historical sync & JSON import synchronize holdings to latest stored market price
 *  - M5-04: Atomic recordPrice + holding sync rollback on failure; structured error reporting in syncHistoricalPrices
 *  - M5-05: Inactive/archived instrument guards on recordPrice, refreshInstrumentPrice, syncHistoricalPrices
 *  - M5-06: Strict positive (> 0) market price enforcement across API, services, historical sync, import, and UI
 *  - M5-07: Single canonical VALID_PRICE_SOURCES allowlist (including IMPORT); explicit rejection without coercion to OTHER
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
  process.env.JWT_SECRET || 'phase13_batch2b1_market_data_jwt_secret_minimum_64_characters_long';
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
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { MarketDataManager } from '../backend/src/services/providers/market-data.manager.ts';
import { ImportExportService } from '../backend/src/services/import-export.service.ts';
import {
  VALID_PRICE_SOURCES,
  isValidPrice,
  normalizeAndValidatePriceSource,
} from '../backend/src/utils/instrument-utils.ts';
import {
  recordMarketPriceSchema,
  updateInvestmentHoldingSchema,
} from '../backend/src/utils/validation.ts';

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

describe('Phase 13 — Sub-Batch 2B.1: Market Data Integrity & Valuation Sync (MED-05)', () => {
  let tmpDir: string;
  let server: http.Server;
  let baseUrl: string;
  let session: AuthSession;
  let otherSession: AuthSession;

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
        password: 'Batch2B1StrongPassword!99',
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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pft-phase13-batch2b1-'));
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

    session = await registerAndAuthenticate('batch2b1-primary@example.com', 'Batch 2B1 User');
    otherSession = await registerAndAuthenticate('batch2b1-other@example.com', 'Batch 2B1 Other');
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // ==========================================================================
  // 1 & 2. Newer price updates valuation; backdated price does NOT overwrite it
  // ==========================================================================
  it('1-2. Newer price updates holding valuation, and backdated price preserves the newer valuation (M5-01, M5-02)', async () => {
    const acc = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Zerodha Primary',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Tata Consultancy Services',
      instrumentType: 'STOCK',
      symbol: 'TCS',
      exchange: 'NSE',
      currency: 'INR',
    });
    const holding = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc.id,
      instrumentId: inst.id,
      quantity: '10',
      averageCost: '3000.00',
      investedAmount: '30000.00',
      currentPrice: '3000.00',
      currentValue: '30000.00',
    });

    // Record newer price via HTTP API
    const newerRes = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
      body: {
        price: '4250.50',
        priceTimestamp: '2026-06-15T10:00:00.000Z',
        source: 'NSE',
      },
    });
    assert.strictEqual(newerRes.status, 201);
    assert.strictEqual(newerRes.json.data.price, '4250.5000');

    let updated = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
    assert.strictEqual(updated.currentPrice, '4250.5000');
    assert.strictEqual(updated.currentValue, '42505.00');
    assert.strictEqual(updated.priceSource, 'NSE');

    // Now record a backdated historical price (older timestamp, lower value)
    const olderRes = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
      body: {
        price: '3100.00',
        priceTimestamp: '2026-01-10T10:00:00.000Z',
        source: 'MANUAL',
      },
    });
    assert.strictEqual(olderRes.status, 201);

    // Backdated price MUST be stored in market_prices, but MUST NOT overwrite holding valuation
    updated = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
    assert.strictEqual(updated.currentPrice, '4250.5000', 'Backdated price must not overwrite newer holding price');
    assert.strictEqual(updated.currentValue, '42505.00', 'Backdated price must not overwrite newer holding value');
    assert.strictEqual(updated.priceSource, 'NSE');

    const latest = await MarketDataService.getLatestPrice(session.userId, inst.id);
    assert.ok(latest);
    assert.strictEqual(latest.price, '4250.5000');
    assert.strictEqual(latest.source, 'NSE');

    const history = await MarketDataService.getPriceHistory(session.userId, inst.id);
    assert.strictEqual(history.length, 2);
    assert.strictEqual(history[0].price, '4250.5000');
    assert.strictEqual(history[1].price, '3100.0000');
  });

  // ==========================================================================
  // 3. Multiple holdings for the same user/instrument across accounts sync consistently
  // ==========================================================================
  it('3. Multiple active holdings for the same user/instrument across accounts synchronize consistently', async () => {
    const accA = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Broker A Demat',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const accB = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Broker B Demat',
      accountType: 'DEMAT',
      platform: 'Groww',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Infosys Limited',
      instrumentType: 'STOCK',
      symbol: 'INFY',
      exchange: 'NSE',
      currency: 'INR',
    });

    const holdingA = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: accA.id,
      instrumentId: inst.id,
      quantity: '5',
      averageCost: '1400.00',
      investedAmount: '7000.00',
      currentPrice: '1400.00',
      currentValue: '7000.00',
    });
    const holdingB = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: accB.id,
      instrumentId: inst.id,
      quantity: '12.5',
      averageCost: '1450.00',
      investedAmount: '18125.00',
      currentPrice: '1450.00',
      currentValue: '18125.00',
    });

    await MarketDataService.recordPrice(session.userId, inst.id, {
      price: '1620.40',
      priceTimestamp: '2026-07-01T10:00:00.000Z',
      source: 'YAHOO_FINANCE',
    });

    const afterA = await InvestmentHoldingsService.getHoldingById(session.userId, holdingA.id);
    const afterB = await InvestmentHoldingsService.getHoldingById(session.userId, holdingB.id);

    assert.strictEqual(afterA.currentPrice, '1620.4000');
    assert.strictEqual(afterA.currentValue, '8102.00');
    assert.strictEqual(afterB.currentPrice, '1620.4000');
    assert.strictEqual(afterB.currentValue, '20255.00');
  });

  // ==========================================================================
  // 4. Historical sync (unsorted order + invalid points) syncs to latest stored price & surfaces failures
  // ==========================================================================
  it('4. Historical sync orders valuation by latest stored price (not array order), rejects invalid points, and reports failures (M5-03, M5-04)', async () => {
    const acc = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Sync Account',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'HDFC Bank Ltd',
      instrumentType: 'STOCK',
      symbol: 'HDFCBANK',
      exchange: 'NSE',
      currency: 'INR',
    });
    const holding = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc.id,
      instrumentId: inst.id,
      quantity: '20',
      averageCost: '1500.00',
      investedAmount: '30000.00',
      currentPrice: '1500.00',
      currentValue: '30000.00',
    });

    const originalFetchHistorical = MarketDataManager.fetchHistoricalPrices;
    try {
      // Stub provider returning unsorted dates (newest first, oldest last!) PLUS invalid zero & bad-source points
      MarketDataManager.fetchHistoricalPrices = async () => [
        {
          date: '2026-05-20',
          timestamp: new Date('2026-05-20T10:00:00.000Z'),
          price: '1750.25',
          source: 'YAHOO_FINANCE',
        },
        {
          date: '2026-05-10',
          timestamp: new Date('2026-05-10T10:00:00.000Z'),
          price: '0',
          source: 'YAHOO_FINANCE',
        }, // invalid zero price
        {
          date: '2026-05-12',
          timestamp: new Date('2026-05-12T10:00:00.000Z'),
          price: '1690.00',
          source: 'INVALID_SOURCE_XYZ',
        }, // invalid source
        {
          date: '2026-05-05',
          timestamp: new Date('2026-05-05T10:00:00.000Z'),
          price: '1600.00',
          source: 'YAHOO_FINANCE',
        }, // oldest point placed LAST
      ];

      const syncResult = await MarketDataService.syncHistoricalPrices(
        session.userId,
        inst.id,
        '2026-05-01',
        '2026-05-31'
      );

      assert.strictEqual(syncResult.count, 2);
      assert.strictEqual(syncResult.failedCount, 2);
      assert.strictEqual(syncResult.failedPoints.length, 2);
      assert.ok(
        syncResult.failedPoints.some((f) => f.date === '2026-05-10' && /greater than zero/i.test(f.reason)),
        'Zero-price point must be reported in failedPoints'
      );
      assert.ok(
        syncResult.failedPoints.some((f) => f.date === '2026-05-12' && /Unsupported market price source/i.test(f.reason)),
        'Unsupported source point must be reported in failedPoints'
      );
      assert.strictEqual(syncResult.updatedHoldingsCount, 1);
      assert.strictEqual(syncResult.latestPrice?.price, '1750.2500');

      // Holding MUST be valued at 1750.25 (2026-05-20), NOT 1600.00 (last element in array)
      const hAfterFirstSync = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
      assert.strictEqual(hAfterFirstSync.currentPrice, '1750.2500');
      assert.strictEqual(hAfterFirstSync.currentValue, '35005.00');

      // Second historical sync with strictly older dates MUST preserve the newer 1750.25 valuation
      MarketDataManager.fetchHistoricalPrices = async () => [
        {
          date: '2025-12-15',
          timestamp: new Date('2025-12-15T10:00:00.000Z'),
          price: '1410.00',
          source: 'YAHOO_FINANCE',
        },
      ];
      const olderSync = await MarketDataService.syncHistoricalPrices(
        session.userId,
        inst.id,
        '2025-12-01',
        '2025-12-31'
      );
      assert.strictEqual(olderSync.count, 1);
      assert.strictEqual(olderSync.failedCount, 0);

      const hAfterOlderSync = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
      assert.strictEqual(hAfterOlderSync.currentPrice, '1750.2500', 'Older historical sync must not regress newer holding price');
      assert.strictEqual(hAfterOlderSync.currentValue, '35005.00');
    } finally {
      MarketDataManager.fetchHistoricalPrices = originalFetchHistorical;
    }
  });

  // ==========================================================================
  // 5. Importing historical prices preserves newer prices, syncs holdings, accepts IMPORT, rejects invalid
  // ==========================================================================
  it('5. ImportExportService validates marketPrices (positive price, canonical source incl. IMPORT) and syncs holdings to latest price (M5-03, M5-06, M5-07)', async () => {
    const acc = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Import Price Account',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Reliance Industries',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      currency: 'INR',
    });
    const holding = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc.id,
      instrumentId: inst.id,
      quantity: '10',
      averageCost: '2500.00',
      investedAmount: '25000.00',
      currentPrice: '2500.00',
      currentValue: '25000.00',
    });

    // Seed an existing newer market price on 2026-06-20
    await MarketDataService.recordPrice(session.userId, inst.id, {
      price: '2950.00',
      priceTimestamp: '2026-06-20T10:00:00.000Z',
      source: 'NSE',
    });

    // 5a. Invalid import preview (zero price, negative price, unsupported source) MUST fail validation
    const badPreview = await ImportExportService.previewImport(session.userId, {
      marketPrices: [
        {
          instrumentSymbol: 'RELIANCE',
          instrumentType: 'STOCK',
          price: '0',
          currency: 'INR',
          priceTimestamp: '2026-02-01T10:00:00.000Z',
          source: 'IMPORT',
        },
        {
          instrumentSymbol: 'RELIANCE',
          instrumentType: 'STOCK',
          price: '-120.50',
          currency: 'INR',
          priceTimestamp: '2026-02-02T10:00:00.000Z',
          source: 'IMPORT',
        },
        {
          instrumentSymbol: 'RELIANCE',
          instrumentType: 'STOCK',
          price: '2600.00',
          currency: 'INR',
          priceTimestamp: '2026-02-03T10:00:00.000Z',
          source: 'BOGUS_FEED',
        },
      ],
    });
    assert.strictEqual(badPreview.canCommit, false);
    assert.strictEqual(badPreview.summary.errorCount, 3);
    assert.strictEqual(badPreview.entityCounts.marketPrices.errors, 3);

    // 5b. Importing an OLDER historical price with IMPORT source MUST preserve newer 2950.00 valuation
    const olderImportPreview = await ImportExportService.previewImport(session.userId, {
      marketPrices: [
        {
          instrumentSymbol: 'RELIANCE',
          instrumentType: 'STOCK',
          price: '2400.00',
          currency: 'INR',
          priceTimestamp: '2026-01-15T10:00:00.000Z',
          source: 'IMPORT',
        },
      ],
    });
    assert.strictEqual(olderImportPreview.canCommit, true);
    assert.strictEqual(olderImportPreview.summary.errorCount, 0);
    assert.strictEqual(olderImportPreview.entityCounts.marketPrices.toCreate, 1);

    const olderCommit = await ImportExportService.commitImport(session.userId, olderImportPreview.previewId);
    assert.strictEqual(olderCommit.success, true);
    assert.strictEqual(olderCommit.summary.marketPrices, 1);

    let h = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
    assert.strictEqual(h.currentPrice, '2950.0000', 'Importing older price must not overwrite newer holding valuation');
    assert.strictEqual(h.currentValue, '29500.00');

    // 5c. Importing a NEWER price with IMPORT source MUST synchronize holding valuation to the new latest price
    const newerImportPreview = await ImportExportService.previewImport(session.userId, {
      marketPrices: [
        {
          instrumentSymbol: 'RELIANCE',
          instrumentType: 'STOCK',
          price: '3125.75',
          currency: 'INR',
          priceTimestamp: '2026-07-10T10:00:00.000Z',
          source: 'IMPORT',
        },
      ],
    });
    assert.strictEqual(newerImportPreview.canCommit, true);
    const newerCommit = await ImportExportService.commitImport(session.userId, newerImportPreview.previewId);
    assert.strictEqual(newerCommit.success, true);
    assert.strictEqual(newerCommit.summary.marketPrices, 1);

    h = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
    assert.strictEqual(h.currentPrice, '3125.7500', 'Importing newer price must synchronize holding valuation');
    assert.strictEqual(h.currentValue, '31257.50');
    assert.strictEqual(h.priceSource, 'IMPORT');
  });

  // ==========================================================================
  // 6 & 7. Inactive/archived instrument guards (recordPrice, refresh, syncHistoricalPrices)
  // ==========================================================================
  it('6-7. Inactive/archived instruments reject recordPrice, refreshInstrumentPrice, and syncHistoricalPrices (M5-05)', async () => {
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Archived Stock Ltd',
      instrumentType: 'STOCK',
      symbol: 'ARCHIVED1',
      exchange: 'NSE',
      currency: 'INR',
    });

    await InvestmentInstrumentsService.archiveInstrument(session.userId, inst.id);

    // Service-level checks
    await assert.rejects(
      MarketDataService.recordPrice(session.userId, inst.id, {
        price: '125.00',
        source: 'MANUAL',
      }),
      /inactive or archived instrument/i
    );

    await assert.rejects(
      MarketDataService.refreshInstrumentPrice(session.userId, inst.id),
      /inactive or archived instrument/i
    );

    await assert.rejects(
      MarketDataService.syncHistoricalPrices(session.userId, inst.id, '2026-01-01', '2026-01-31'),
      /inactive or archived instrument/i
    );

    // HTTP API checks
    const recApi = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
      body: { price: '125.00', source: 'MANUAL' },
    });
    assert.strictEqual(recApi.status, 400);
    assert.match(String(recApi.json?.error || ''), /inactive or archived instrument/i);

    const refApi = await apiRequest('POST', `/api/investments/market-data/refresh/${inst.id}`);
    assert.strictEqual(refApi.status, 400);
    assert.match(String(refApi.json?.error || ''), /inactive or archived instrument/i);

    const syncApi = await apiRequest('POST', `/api/investments/instruments/${inst.id}/sync-history`, {
      body: { startDate: '2026-01-01', endDate: '2026-01-31' },
    });
    assert.strictEqual(syncApi.status, 400);
    assert.match(String(syncApi.json?.error || ''), /inactive or archived instrument/i);
  });

  // ==========================================================================
  // 8 & 9. Zero and negative price rejection across all layers
  // ==========================================================================
  it('8-9. Zero and negative prices are strictly rejected across Zod schemas, utilities, services, and API (M5-06)', async () => {
    const acc = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Zero Guard Account',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Zero Guard Stock',
      instrumentType: 'STOCK',
      symbol: 'ZGUARD',
      exchange: 'NSE',
      currency: 'INR',
    });
    const holding = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc.id,
      instrumentId: inst.id,
      quantity: '5',
      averageCost: '100.00',
      investedAmount: '500.00',
      currentPrice: '100.00',
      currentValue: '500.00',
    });

    // Utility checks
    for (const bad of ['0', '0.00', '0.0000', 0, '-0.01', '-100', -5, '', '   ', 'NaN', 'Infinity', null, undefined]) {
      assert.strictEqual(isValidPrice(bad), false, `isValidPrice(${JSON.stringify(bad)}) must be false`);
    }
    assert.strictEqual(isValidPrice('0.0001'), true);
    assert.strictEqual(isValidPrice('1234.56'), true);

    // Zod schema checks
    for (const badPrice of ['0', '0.00', '-1', '-0.01', 'abc', '']) {
      assert.strictEqual(
        recordMarketPriceSchema.safeParse({ price: badPrice, source: 'MANUAL' }).success,
        false,
        `recordMarketPriceSchema must reject "${badPrice}"`
      );
      assert.strictEqual(
        updateInvestmentHoldingSchema.safeParse({ currentPrice: badPrice }).success,
        false,
        `updateInvestmentHoldingSchema must reject "${badPrice}"`
      );
    }

    // Service-level checks
    await assert.rejects(
      MarketDataService.recordPrice(session.userId, inst.id, { price: '0', source: 'MANUAL' }),
      /positive number greater than zero/i
    );
    await assert.rejects(
      MarketDataService.recordPrice(session.userId, inst.id, { price: '-25.50', source: 'MANUAL' }),
      /positive number greater than zero/i
    );
    await assert.rejects(
      InvestmentHoldingsService.updateHoldingValuation(session.userId, holding.id, { currentPrice: '0' }),
      /positive number greater than zero/i
    );
    await assert.rejects(
      InvestmentHoldingsService.updateHoldingValuation(session.userId, holding.id, { currentPrice: '-10' }),
      /positive number greater than zero/i
    );

    // Live HTTP API checks
    const zeroPriceRes = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
      body: { price: '0', source: 'MANUAL' },
    });
    assert.strictEqual(zeroPriceRes.status, 400);

    const negPriceRes = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
      body: { price: '-50.00', source: 'MANUAL' },
    });
    assert.strictEqual(negPriceRes.status, 400);

    const zeroHoldingRes = await apiRequest('PUT', `/api/investments/holdings/${holding.id}`, {
      body: { currentPrice: '0.00' },
    });
    assert.strictEqual(zeroHoldingRes.status, 400);

    const negHoldingRes = await apiRequest('PUT', `/api/investments/holdings/${holding.id}`, {
      body: { currentPrice: '-1.00' },
    });
    assert.strictEqual(negHoldingRes.status, 400);
  });

  // ==========================================================================
  // 10, 11 & 14. Canonical VALID_PRICE_SOURCES allowlist (reject unsupported, accept IMPORT & all valid)
  // ==========================================================================
  it('10, 11 & 14. Canonical source allowlist rejects unsupported sources without coercion and accepts IMPORT + all 12 valid sources (M5-07)', async () => {
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Source Validation Stock',
      instrumentType: 'STOCK',
      symbol: 'SRCVAL',
      exchange: 'NSE',
      currency: 'INR',
    });

    // Verify IMPORT is explicitly in canonical allowlist
    assert.ok(VALID_PRICE_SOURCES.includes('IMPORT'));

    // Reject unsupported sources without coercion to OTHER
    for (const invalidSource of ['UNKNOWN_FEED', 'RANDOM_PROVIDER', '', '   ']) {
      assert.throws(
        () => normalizeAndValidatePriceSource(invalidSource),
        /Unsupported market price source/i,
        `normalizeAndValidatePriceSource must reject "${invalidSource}"`
      );

      assert.strictEqual(
        recordMarketPriceSchema.safeParse({ price: '100.00', source: invalidSource }).success,
        false,
        `recordMarketPriceSchema must reject source "${invalidSource}"`
      );

      await assert.rejects(
        MarketDataService.recordPrice(session.userId, inst.id, {
          price: '100.00',
          source: invalidSource,
        }),
        /Unsupported market price source/i
      );

      const apiRes = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
        body: { price: '100.00', source: invalidSource },
      });
      assert.strictEqual(apiRes.status, 400, `API must reject invalid source "${invalidSource}"`);
    }

    // Verify ALL 12 canonical sources (including IMPORT and case normalization) are accepted
    let minuteOffset = 0;
    for (const src of VALID_PRICE_SOURCES) {
      assert.strictEqual(normalizeAndValidatePriceSource(src), src);
      assert.strictEqual(normalizeAndValidatePriceSource(` ${src.toLowerCase()} `), src);

      const zodParsed = recordMarketPriceSchema.safeParse({
        price: '105.50',
        source: src.toLowerCase(),
      });
      assert.strictEqual(zodParsed.success, true, `Zod must accept canonical source "${src}"`);
      if (zodParsed.success) {
        assert.strictEqual(zodParsed.data.source, src);
      }

      minuteOffset++;
      const ts = new Date(Date.UTC(2026, 3, 1, 10, minuteOffset, 0)).toISOString();
      const apiRes = await apiRequest('POST', `/api/investments/instruments/${inst.id}/prices`, {
        body: {
          price: String(100 + minuteOffset),
          priceTimestamp: ts,
          source: src,
        },
      });
      assert.strictEqual(apiRes.status, 201, `API must accept canonical source "${src}"`);
      assert.strictEqual(apiRes.json.data.source, src);
    }
  });

  // ==========================================================================
  // 12. Atomic rollback when holding synchronization fails
  // ==========================================================================
  it('12. Holding synchronization failure rolls back market_prices upsert atomically (M5-04)', async () => {
    const acc = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Rollback Account',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'Atomic Rollback Stock',
      instrumentType: 'STOCK',
      symbol: 'ATOMIC1',
      exchange: 'NSE',
      currency: 'INR',
    });
    const holding = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc.id,
      instrumentId: inst.id,
      quantity: '8',
      averageCost: '500.00',
      investedAmount: '4000.00',
      currentPrice: '500.00',
      currentValue: '4000.00',
    });

    // Establish baseline valid price
    await MarketDataService.recordPrice(session.userId, inst.id, {
      price: '550.00',
      priceTimestamp: '2026-06-01T10:00:00.000Z',
      source: 'NSE',
    });

    const client = await getRawPgClient();
    await client.query(`
      CREATE OR REPLACE FUNCTION fail_holding_sync_test_trigger()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.instrument_id = '${inst.id}' THEN
          RAISE EXCEPTION 'Simulated holding valuation sync failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await client.query(`
      CREATE TRIGGER trg_fail_holding_sync_test
      BEFORE UPDATE ON investment_holdings
      FOR EACH ROW
      EXECUTE FUNCTION fail_holding_sync_test_trigger();
    `);

    try {
      await assert.rejects(
        MarketDataService.recordPrice(session.userId, inst.id, {
          price: '999.00',
          priceTimestamp: '2026-06-15T10:00:00.000Z',
          source: 'MANUAL',
        }),
        /Simulated holding valuation sync failure/i
      );

      // Verify the 999.00 market_prices insert was completely rolled back
      const history = await MarketDataService.getPriceHistory(session.userId, inst.id);
      assert.strictEqual(history.length, 1, 'Failed holding sync must roll back market_prices upsert');
      assert.strictEqual(history[0].price, '550.0000');

      const h = await InvestmentHoldingsService.getHoldingById(session.userId, holding.id);
      assert.strictEqual(h.currentPrice, '550.0000');
      assert.strictEqual(h.currentValue, '4400.00');
    } finally {
      await client.query(`DROP TRIGGER IF EXISTS trg_fail_holding_sync_test ON investment_holdings;`);
      await client.query(`DROP FUNCTION IF EXISTS fail_holding_sync_test_trigger();`);
    }
  });

  // ==========================================================================
  // 13. Manual holding price updates route through authoritative market-price path & preserve timestamps
  // ==========================================================================
  it('13. Manual holding price updates persist MANUAL in market_prices, sync sibling holdings, preserve explicit priceTimestamp, and match HoldingDetailsModal UI guards', async () => {
    const acc1 = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Manual Price Acc 1',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });
    const acc2 = await InvestmentAccountsService.createAccount(session.userId, {
      name: 'Manual Price Acc 2',
      accountType: 'DEMAT',
      platform: 'Kuvera',
      currency: 'INR',
    });
    const otherAcc = await InvestmentAccountsService.createAccount(otherSession.userId, {
      name: 'Other User Acc',
      accountType: 'DEMAT',
      platform: 'Zerodha',
      currency: 'INR',
    });

    const inst = await InvestmentInstrumentsService.createInstrument(session.userId, {
      name: 'ICICI Bank Ltd',
      instrumentType: 'STOCK',
      symbol: 'ICICIBANK',
      exchange: 'NSE',
      currency: 'INR',
    });
    const otherInst = await InvestmentInstrumentsService.createInstrument(otherSession.userId, {
      name: 'ICICI Bank Ltd',
      instrumentType: 'STOCK',
      symbol: 'ICICIBANK',
      exchange: 'NSE',
      currency: 'INR',
    });

    const h1 = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc1.id,
      instrumentId: inst.id,
      quantity: '10',
      averageCost: '1000.00',
      investedAmount: '10000.00',
      currentPrice: '1000.00',
      currentValue: '10000.00',
    });
    const h2 = await InvestmentHoldingsService.upsertHolding(session.userId, {
      investmentAccountId: acc2.id,
      instrumentId: inst.id,
      quantity: '4',
      averageCost: '1000.00',
      investedAmount: '4000.00',
      currentPrice: '1000.00',
      currentValue: '4000.00',
    });
    const otherHolding = await InvestmentHoldingsService.upsertHolding(otherSession.userId, {
      investmentAccountId: otherAcc.id,
      instrumentId: otherInst.id,
      quantity: '7',
      averageCost: '1000.00',
      investedAmount: '7000.00',
      currentPrice: '1000.00',
      currentValue: '7000.00',
    });

    // 13a. Live manual price update via PUT /api/investments/holdings/:id
    const putRes = await apiRequest('PUT', `/api/investments/holdings/${h1.id}`, {
      body: { currentPrice: '1285.50' },
    });
    assert.strictEqual(putRes.status, 200);
    assert.strictEqual(putRes.json.data.currentPrice, '1285.5000');
    assert.strictEqual(putRes.json.data.currentValue, '12855.00');

    // Sibling holding for same user/instrument MUST also be synchronized
    const h2After = await InvestmentHoldingsService.getHoldingById(session.userId, h2.id);
    assert.strictEqual(h2After.currentPrice, '1285.5000', 'Sibling holding must sync on manual price update');
    assert.strictEqual(h2After.currentValue, '5142.00');
    assert.strictEqual(h2After.priceSource, 'MANUAL');

    // Market price observation MUST be persisted in market_prices with MANUAL source
    const latestPrice = await MarketDataService.getLatestPrice(session.userId, inst.id);
    assert.ok(latestPrice);
    assert.strictEqual(latestPrice.price, '1285.5000');
    assert.strictEqual(latestPrice.source, 'MANUAL');

    // Other user's holding MUST remain isolated and untouched
    const otherAfter = await InvestmentHoldingsService.getHoldingById(otherSession.userId, otherHolding.id);
    assert.strictEqual(otherAfter.currentPrice, '1000.0000');
    assert.strictEqual(otherAfter.currentValue, '7000.00');

    // 13b. Explicit backdated priceTimestamp on updateHoldingValuation MUST be preserved (no fabricated NOW())
    // and MUST NOT overwrite the newer 1285.50 valuation
    const historicalTs = '2025-03-15T09:30:00.000Z';
    const histPutRes = await apiRequest('PUT', `/api/investments/holdings/${h1.id}`, {
      body: {
        currentPrice: '1100.00',
        priceTimestamp: historicalTs,
        source: 'MANUAL',
      },
    });
    assert.strictEqual(histPutRes.status, 200);
    assert.strictEqual(
      histPutRes.json.data.currentPrice,
      '1285.5000',
      'Backdated manual valuation update must preserve newer holding valuation'
    );

    const history = await MarketDataService.getPriceHistory(session.userId, inst.id);
    const backdatedRow = history.find((p) => p.price === '1100.0000');
    assert.ok(backdatedRow, 'Backdated manual price must be persisted in market_prices');
    assert.strictEqual(
      new Date(backdatedRow.priceTimestamp).toISOString(),
      historicalTs,
      'Explicit priceTimestamp must be preserved without fabricating a current timestamp'
    );

    // 13c. Verify HoldingDetailsModal.tsx uses authoritative api.investments.recordPrice and rejects <= 0
    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend/src/features/investments/components/HoldingDetailsModal.tsx'),
      'utf8'
    );
    assert.ok(
      modalSource.includes('api.investments.recordPrice(holding.instrumentId'),
      'HoldingDetailsModal must submit manual prices via api.investments.recordPrice'
    );
    assert.ok(
      modalSource.includes('p <= 0'),
      'HoldingDetailsModal must reject zero and negative prices on the frontend'
    );
    assert.ok(
      !modalSource.includes('p < 0'),
      'HoldingDetailsModal must not allow zero prices via p < 0 guard'
    );
    assert.ok(
      modalSource.includes("source: 'MANUAL'"),
      'HoldingDetailsModal must explicitly pass MANUAL source'
    );
  });
});

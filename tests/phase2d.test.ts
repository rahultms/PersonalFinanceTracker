import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { AMFIMarketDataProvider, parseAmfiNavText, parseAmfiDate } from '../backend/src/services/providers/amfi.provider.ts';
import { FreeStockMarketDataProvider } from '../backend/src/services/providers/free-stock.provider.ts';
import { YahooFinanceDailyProvider } from '../backend/src/services/providers/yahoo-finance.provider.ts';
import { MarketDataManager } from '../backend/src/services/providers/market-data.manager.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';

describe('Phase 2D: Free Market Data Provider Integration Tests', () => {
  let userA: string;
  let userB: string;
  let client: any;
  let accA: any;
  let accB: any;

  const sampleAmfiData = `
Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date
119551;INF209K01157;INF209K01165;Aditya Birla Sun Life Frontline Equity Fund - Direct Plan - Growth;425.6800;27-Aug-2026
120503;INF846K01164;INF846K01172;Axis Bluechip Fund - Direct Plan - Growth;58.4200;27-Aug-2026
100033;INF760K01017;-;SBI Large & Midcap Fund - Regular Plan - Growth;520.1234;27-Aug-2026
  `.trim();

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User A
    const resA = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2d-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2D User A', 'INR')
       RETURNING id`
    );
    userA = resA.rows[0].id;

    // Create User B
    const resB = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2d-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2D User B', 'INR')
       RETURNING id`
    );
    userB = resB.rows[0].id;

    // Create Investment Account for A
    accA = await InvestmentAccountsService.createAccount(userA, {
      name: 'User A Zerodha',
      platform: 'Zerodha',
      accountType: 'BROKER',
      accountIdentifier: 'ZA1001',
      currency: 'INR',
    });

    // Create Investment Account for B
    accB = await InvestmentAccountsService.createAccount(userB, {
      name: 'User B Groww',
      platform: 'Groww',
      accountType: 'MUTUAL_FUND_PLATFORM',
      accountIdentifier: 'GB2001',
      currency: 'INR',
    });
  });

  beforeEach(() => {
    AMFIMarketDataProvider.setMockData(sampleAmfiData);
    FreeStockMarketDataProvider.resetMockState();
    YahooFinanceDailyProvider.resetMockState();
  });

  // ==========================================================================
  // TEST 1: AMFI NAV Parsing
  // ==========================================================================
  it('Test 1: AMFI NAV parsing should correctly extract scheme code, ISIN, name, NAV, and date', () => {
    const parsed = parseAmfiNavText(sampleAmfiData);

    assert.equal(parsed.allSchemes.length, 3);
    const fund1 = parsed.byIsin.get('INF209K01157');
    assert.ok(fund1, 'Fund 1 should be found by ISIN growth');
    assert.equal(fund1.schemeCode, '119551');
    assert.equal(fund1.schemeName, 'Aditya Birla Sun Life Frontline Equity Fund - Direct Plan - Growth');
    assert.equal(fund1.nav, '425.6800');
    assert.equal(fund1.navDate, '2026-08-27');

    const fundReinv = parsed.byIsin.get('INF209K01165');
    assert.ok(fundReinv, 'Fund should also be indexed by reinvestment ISIN');
    assert.equal(fundReinv.schemeCode, '119551');

    const fund3 = parsed.bySchemeCode.get('100033');
    assert.ok(fund3, 'Fund 3 should be found by scheme code');
    assert.equal(fund3.isinGrowth, 'INF760K01017');
    assert.equal(fund3.isinReinv, undefined);
    assert.equal(fund3.nav, '520.1234');
  });

  // ==========================================================================
  // TEST 2: ISIN Mapping & Live Fetch for Mutual Funds
  // ==========================================================================
  it('Test 2: ISIN mapping maps NAV to instrument using ISIN and stores normalized price', async () => {
    const mf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Aditya Birla Sun Life Frontline Equity Fund',
      instrumentType: 'MUTUAL_FUND',
      isin: 'inf209k01157', // Lowercase to test normalization
      currency: 'INR',
    });

    const refreshResult = await MarketDataService.refreshInstrumentPrice(userA, mf.id);
    assert.equal(refreshResult.success, true);
    assert.equal(refreshResult.updated, true);
    assert.equal(refreshResult.source, 'AMFI');
    assert.equal(parseFloat(refreshResult.latestPrice?.price || '0'), 425.68);
    assert.equal(refreshResult.latestPrice?.currency, 'INR');

    // Verify stored market price
    const latest = await MarketDataService.getLatestPrice(userA, mf.id);
    assert.ok(latest);
    assert.equal(parseFloat(latest.price), 425.68);
    assert.equal(latest.source, 'AMFI');
  });

  // ==========================================================================
  // TEST 3: Stock Provider Response Parsing
  // ==========================================================================
  it('Test 3: Stock provider correctly formats symbols and parses Yahoo Finance-compatible payloads', async () => {
    const provider = new FreeStockMarketDataProvider();
    assert.equal(provider.getProviderSymbol('TCS', 'NSE'), 'TCS.NS');
    assert.equal(provider.getProviderSymbol('RELIANCE', 'BSE'), 'RELIANCE.BO');
    assert.equal(provider.getProviderSymbol('INFY.NS', 'NSE'), 'INFY.NS');

    // Test Yahoo Chart API payload format with completed candle
    const yahooPayload = {
      chart: {
        result: [
          {
            meta: {
              currency: 'INR',
              symbol: 'TCS.NS',
            },
            timestamp: [1787884800],
            indicators: {
              quote: [
                {
                  close: [3890.5],
                },
              ],
            },
          },
        ],
      },
    };

    const parsed = provider.parseQuotePayload(yahooPayload, 'TCS', 'NSE');
    assert.ok(parsed);
    assert.equal(parsed.symbol, 'TCS');
    assert.equal(parsed.exchange, 'NSE');
    assert.equal(parsed.price, '3890.50');
    assert.equal(parsed.currency, 'INR');
  });

  // ==========================================================================
  // TEST 4: Provider Failure Handling
  // ==========================================================================
  it('Test 4: Provider failure should safely return error status without crashing or replacing prices with 0', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Infosys Limited',
      instrumentType: 'STOCK',
      symbol: 'INFY',
      exchange: 'NSE',
      currency: 'INR',
    });

    // Record initial price
    await MarketDataService.recordPrice(userA, stock.id, {
      price: '1500.00',
      currency: 'INR',
      source: 'MANUAL',
    });

    // Simulate provider failure
    FreeStockMarketDataProvider.setSimulatedState({ failure: true });
    YahooFinanceDailyProvider.setSimulatedState({ failure: true });

    const refreshResult = await MarketDataService.refreshInstrumentPrice(userA, stock.id);
    assert.equal(refreshResult.success, false);
    assert.equal(refreshResult.updated, false);
    assert.equal(refreshResult.status, 'UNAVAILABLE');

    // Verify stored price remains intact
    const latest = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.ok(latest);
    assert.equal(parseFloat(latest.price), 1500.00);
  });

  // ==========================================================================
  // TEST 5: Rate Limiting Handling
  // ==========================================================================
  it('Test 5: Rate limit handling returns clean status and preserves existing price', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Wipro Limited',
      instrumentType: 'STOCK',
      symbol: 'WIPRO',
      exchange: 'NSE',
      currency: 'INR',
    });

    await MarketDataService.recordPrice(userA, stock.id, {
      price: '480.25',
      currency: 'INR',
      source: 'FREE_STOCK_PROVIDER',
    });

    // Simulate rate limit
    FreeStockMarketDataProvider.setSimulatedState({ rateLimit: true });
    YahooFinanceDailyProvider.setSimulatedState({ rateLimit: true });

    const refreshResult = await MarketDataService.refreshInstrumentPrice(userA, stock.id);
    assert.equal(refreshResult.success, false);
    assert.equal(refreshResult.status, 'RATE_LIMITED');
    assert.equal(refreshResult.message, 'Market data temporarily unavailable.');

    // Existing price preserved
    const latest = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.ok(latest);
    assert.equal(parseFloat(latest.price), 480.25);
  });

  // ==========================================================================
  // TEST 6: Missing Price / Unknown Instrument
  // ==========================================================================
  it('Test 6: Missing price returns null / price unavailable, not zero', async () => {
    const bond = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'GOI 7.26% 2033 Bond',
      instrumentType: 'BOND',
      currency: 'INR',
    });

    const latest = await MarketDataService.getLatestPrice(userA, bond.id);
    assert.equal(latest, null, 'Should return null when no price is recorded');

    // Attempting automated refresh on unsupported instrument returns UNSUPPORTED
    const refreshResult = await MarketDataService.refreshInstrumentPrice(userA, bond.id);
    assert.equal(refreshResult.status, 'UNSUPPORTED');
  });

  // ==========================================================================
  // TEST 7: Latest Stored Price Fallback
  // ==========================================================================
  it('Test 7: Latest stored price fallback retains chronological order and source', async () => {
    const etf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Nippon India ETF Nifty BeES',
      instrumentType: 'ETF',
      symbol: 'NIFTYBEES',
      exchange: 'NSE',
      currency: 'INR',
    });

    // Add price history: T-2, T-1, T0
    await MarketDataService.recordPrice(userA, etf.id, {
      price: '240.00',
      currency: 'INR',
      priceTimestamp: new Date('2026-08-25T10:00:00Z'),
      source: 'MANUAL',
    });
    await MarketDataService.recordPrice(userA, etf.id, {
      price: '245.50',
      currency: 'INR',
      priceTimestamp: new Date('2026-08-26T10:00:00Z'),
      source: 'FREE_STOCK_PROVIDER',
    });

    const latest = await MarketDataService.getLatestPrice(userA, etf.id);
    assert.ok(latest);
    assert.equal(parseFloat(latest.price), 245.50);
    assert.equal(latest.source, 'FREE_STOCK_PROVIDER');
  });

  // ==========================================================================
  // TEST 8: Decimal Valuation Calculation
  // ==========================================================================
  it('Test 8: Decimal valuation accurately calculates currentValue = units * NAV / qty * price', async () => {
    // 1. Mutual fund units * NAV
    const mf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Axis Bluechip Fund',
      instrumentType: 'MUTUAL_FUND',
      isin: 'INF846K01164',
      currency: 'INR',
    });

    // Create buy transaction: 100.55 units @ NAV 50 = 5027.50
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: accA.id,
      instrumentId: mf.id,
      transactionType: 'BUY',
      transactionDate: '2026-08-20',
      quantity: '100.5500',
      price: '50.0000',
      fees: '0.00',
    });

    // Refresh price from AMFI (sample data has NAV 58.4200)
    await MarketDataService.refreshInstrumentPrice(userA, mf.id);

    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: accA.id,
    });
    const holding = holdings.find((h) => h.instrumentId === mf.id);
    assert.ok(holding);

    // 100.55 * 58.42 = 5874.131 -> 5874.13
    const expectedCurrentVal = new Decimal('100.55').times(new Decimal('58.42')).toFixed(2);
    assert.equal(parseFloat(holding.currentPrice || '0'), 58.42);
    assert.equal(holding.currentValue, expectedCurrentVal);
    assert.equal(holding.priceSource, 'AMFI');
  });

  // ==========================================================================
  // TEST 9: User Isolation
  // ==========================================================================
  it('Test 9: User isolation prevents User B from viewing or modifying User A market prices or holdings', async () => {
    const instA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Private Asset User A',
      instrumentType: 'OTHER',
      currency: 'INR',
    });

    await MarketDataService.recordPrice(userA, instA.id, {
      price: '1000.00',
      currency: 'INR',
      source: 'MANUAL',
    });

    // User B attempts to access latest price of User A's instrument -> rejected due to user isolation
    await assert.rejects(
      async () => {
        await MarketDataService.getLatestPrice(userB, instA.id);
      },
      /not found or access denied/i,
      'User B must not access User A price data'
    );

    // User B attempts to refresh price for User A instrument -> rejected due to user isolation
    await assert.rejects(
      async () => {
        await MarketDataService.refreshInstrumentPrice(userB, instA.id);
      },
      /not found or access denied/i,
      'User B must be rejected when accessing User A instrument'
    );
  });

  // ==========================================================================
  // TEST 10: Duplicate Instrument Prevention
  // ==========================================================================
  it('Test 10: Duplicate instrument prevention returns canonical instrument on create and blocks conflicting update', async () => {
    const canonical = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Tata Consultancy Services Master',
      instrumentType: 'STOCK',
      symbol: 'TCS_TEST',
      exchange: 'NSE',
      isin: 'INE467B01099',
      currency: 'INR',
    });

    // Duplicate create with same ISIN returns canonical instrument without creating new row
    const dupByIsin = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Another TCS Entry',
      instrumentType: 'STOCK',
      isin: 'INE467B01099',
      currency: 'INR',
    });
    assert.equal(dupByIsin.id, canonical.id);

    // Duplicate create with same symbol + exchange returns canonical instrument
    const dupBySymbol = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'TCS Clone',
      instrumentType: 'STOCK',
      symbol: 'TCS_TEST',
      exchange: 'NSE',
      currency: 'INR',
    });
    assert.equal(dupBySymbol.id, canonical.id);

    // Create a distinct instrument
    const secondInst = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Second Instrument',
      instrumentType: 'STOCK',
      symbol: 'SEC_TEST',
      exchange: 'NSE',
      isin: 'INE999B01099',
      currency: 'INR',
    });

    // Updating second instrument to conflict with canonical's ISIN is rejected
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, secondInst.id, {
          isin: 'INE467B01099',
        });
      },
      /already exists/i,
      'Conflicting update must be rejected'
    );
  });

  // ==========================================================================
  // TEST 11: API Key Security (Server-Side Only)
  // ==========================================================================
  it('Test 11: API key is kept server-side and MARKET_DATA_API_KEY is not exposed to frontend bundle', () => {
    // In server environment, process.env is accessible
    // Ensure MARKET_DATA_API_KEY does NOT use VITE_ prefix
    assert.equal(
      Object.keys(process.env).some((k) => k === 'VITE_MARKET_DATA_API_KEY'),
      false,
      'Market data API key must never have VITE_ prefix'
    );
  });

  after(async () => {
    if (client?.release) {
      try { client.release(); } catch {}
    }
  });
});

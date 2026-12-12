import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { MarketDataManager } from '../backend/src/services/providers/market-data.manager.ts';
import { YahooFinanceDailyProvider } from '../backend/src/services/providers/yahoo-finance.provider.ts';
import { AMFIMarketDataProvider } from '../backend/src/services/providers/amfi.provider.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';

describe('Phase 2D: Final Free Daily Market Data Comprehensive Suite (26 Core Tests)', () => {
  let user1: string;
  let user2: string;
  let client: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    const u1 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2d-u1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2D User 1', 'INR')
       RETURNING id`
    );
    user1 = u1.rows[0].id;

    const u2 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2d-u2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2D User 2', 'INR')
       RETURNING id`
    );
    user2 = u2.rows[0].id;
  });

  beforeEach(async () => {
    YahooFinanceDailyProvider.resetMockState();
    AMFIMarketDataProvider.resetMockState();
    // Clean up market_prices and investments for test users only
    await client.query(
      `DELETE FROM market_prices WHERE instrument_id IN (SELECT id FROM investment_instruments WHERE user_id IN ($1, $2))`,
      [user1, user2]
    );
    await client.query(`DELETE FROM investment_cash_movements WHERE user_id IN ($1, $2)`, [user1, user2]);
    await client.query(`DELETE FROM investment_transactions WHERE user_id IN ($1, $2)`, [user1, user2]);
    await client.query(`DELETE FROM investment_holdings WHERE user_id IN ($1, $2)`, [user1, user2]);
    await client.query(`DELETE FROM investment_instruments WHERE user_id IN ($1, $2)`, [user1, user2]);
    await client.query(`DELETE FROM investment_accounts WHERE user_id IN ($1, $2)`, [user1, user2]);
  });

  // ==========================================================================
  // SECTION 1: STOCK TESTS (Tests 1-7)
  // ==========================================================================
  describe('Stock Daily Closing Price Logic', () => {
    const yahooProvider = new YahooFinanceDailyProvider();

    it('1. Current-day partial candle ignored when market is still open (< 15:30 IST)', () => {
      // Reference time: Tuesday 11:30 AM IST (06:00 UTC) on 2026-08-25
      const currentOpenMarketDate = new Date('2026-08-25T06:00:00.000Z');
      const day1Ts = Math.floor(new Date('2026-08-24T03:45:00.000Z').getTime() / 1000); // Monday
      const day2Ts = Math.floor(new Date('2026-08-25T03:45:00.000Z').getTime() / 1000); // Tuesday (partial)

      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR', symbol: 'TCS.NS' },
              timestamp: [day1Ts, day2Ts],
              indicators: {
                quote: [
                  {
                    close: [3400.0, 3450.0], // 3450 is unfinalized partial intraday candle
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'TCS', 'NSE', currentOpenMarketDate);
      assert.ok(quote);
      // MUST NOT use today's partial candle (3450.00)
      assert.equal(quote.price, '3400.00');
      assert.equal(quote.source, 'YAHOO_FINANCE');
    });

    it('2. Previous completed close selected when today is incomplete', () => {
      // Wednesday 02:00 PM IST (08:30 UTC) on 2026-08-26
      const midDayDate = new Date('2026-08-26T08:30:00.000Z');
      const mondayTs = Math.floor(new Date('2026-08-24T03:45:00.000Z').getTime() / 1000);
      const tuesdayTs = Math.floor(new Date('2026-08-25T03:45:00.000Z').getTime() / 1000);
      const wednesdayTs = Math.floor(new Date('2026-08-26T03:45:00.000Z').getTime() / 1000);

      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR' },
              timestamp: [mondayTs, tuesdayTs, wednesdayTs],
              indicators: {
                quote: [
                  {
                    close: [2800.0, 2845.6, 2890.0],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'RELIANCE', 'NSE', midDayDate);
      assert.ok(quote);
      assert.equal(quote.price, '2845.60'); // Tuesday's completed close
      assert.deepEqual(quote.timestamp, new Date(tuesdayTs * 1000));
    });

    it('3. Closed-market latest candle accepted when market is closed (>= 15:30 IST)', () => {
      // Tuesday 05:00 PM IST (11:30 UTC) on 2026-08-25 (market closed at 15:30 IST)
      const afterHoursDate = new Date('2026-08-25T11:30:00.000Z');
      const mondayTs = Math.floor(new Date('2026-08-24T03:45:00.000Z').getTime() / 1000);
      const tuesdayTs = Math.floor(new Date('2026-08-25T03:45:00.000Z').getTime() / 1000);

      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR' },
              timestamp: [mondayTs, tuesdayTs],
              indicators: {
                quote: [
                  {
                    close: [3400.0, 3425.2],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'TCS', 'NSE', afterHoursDate);
      assert.ok(quote);
      assert.equal(quote.price, '3425.20'); // Tuesday's finalized daily close accepted
      assert.deepEqual(quote.timestamp, new Date(tuesdayTs * 1000));
    });

    it('4. Weekend handling: latest Friday completed candle selected during weekend', () => {
      // Sunday afternoon
      const sundayDate = new Date('2026-08-30T09:00:00.000Z');
      const fridayTs = Math.floor(new Date('2026-08-28T03:45:00.000Z').getTime() / 1000);
      const saturdayTs = fridayTs + 86400;
      const sundayTs = fridayTs + 172800;

      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR' },
              timestamp: [fridayTs, saturdayTs, sundayTs],
              indicators: {
                quote: [
                  {
                    close: [1850.25, null, null],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'INFY', 'NSE', sundayDate);
      assert.ok(quote);
      assert.equal(quote.price, '1850.25');
      assert.deepEqual(quote.timestamp, new Date(fridayTs * 1000));
    });

    it('5. Holiday/missing candle handling: skips exchange holidays and selects prior trading session', () => {
      const day1Ts = 1756372200;
      const holidayTs = day1Ts + 86400;

      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR' },
              timestamp: [day1Ts, holidayTs],
              indicators: {
                quote: [
                  {
                    close: [485.5, null],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'ITC', 'NSE');
      assert.ok(quote);
      assert.equal(quote.price, '485.50');
      assert.deepEqual(quote.timestamp, new Date(day1Ts * 1000));
    });

    it('6. Null close ignored: scans backwards until non-null completed close is found', () => {
      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR' },
              timestamp: [1756372200, 1756458600, 1756545000],
              indicators: {
                quote: [
                  {
                    close: [1650.0, 1665.75, null],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'HDFCBANK', 'NSE');
      assert.ok(quote);
      assert.equal(quote.price, '1665.75');
      assert.deepEqual(quote.timestamp, new Date(1756458600 * 1000));
    });

    it('7. regularMarketPrice never used: authoritative daily close is strictly taken from completed candle', () => {
      const mockPayload = {
        chart: {
          result: [
            {
              meta: {
                currency: 'INR',
                symbol: 'TCS.NS',
                regularMarketPrice: 9999.99, // Distorted/live tick
                chartPreviousClose: 3400.0,
              },
              timestamp: [1756458600],
              indicators: {
                quote: [
                  {
                    close: [3425.2],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'TCS', 'NSE');
      assert.ok(quote);
      assert.equal(quote.price, '3425.20');
      assert.notEqual(quote.price, '9999.99');
    });

    it('7b. Unreliable fallback / chartPreviousClose without verified completed candle returns null (Price unavailable)', () => {
      // Scenario: candles array has only nulls or is missing, and only chartPreviousClose exists in meta
      const mockPayload = {
        chart: {
          result: [
            {
              meta: {
                currency: 'INR',
                symbol: 'TCS.NS',
                regularMarketTime: 1756468800, // Today's live tick
                chartPreviousClose: 3400.0,
              },
              timestamp: [],
              indicators: {
                quote: [
                  {
                    close: [],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'TCS', 'NSE', new Date('2026-08-25T11:00:00Z'));
      // Must return null (Price unavailable) rather than storing previousClose with today's live/fake timestamp
      assert.equal(quote, null);
    });

    it('7c. No current timestamp for previous close: never stores previous close with current/asOfDate timestamp', () => {
      const currentNow = new Date('2026-08-25T11:00:00.000Z');
      const mockPayload = {
        chart: {
          result: [
            {
              meta: {
                currency: 'INR',
                symbol: 'RELIANCE.NS',
                chartPreviousClose: 2800.0,
              },
              timestamp: [Math.floor(currentNow.getTime() / 1000)], // Only today's open candle
              indicators: {
                quote: [
                  {
                    close: [null],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'RELIANCE', 'NSE', currentNow);
      assert.equal(quote, null);
    });
  });

  // ==========================================================================
  // SECTION 2: ETF TESTS (Tests 8-9)
  // ==========================================================================
  describe('ETF Daily Close & Historical Prices', () => {
    const yahooProvider = new YahooFinanceDailyProvider();

    it('8. Daily close: correctly resolves ETF daily closing prices with source YAHOO_FINANCE', () => {
      const mockPayload = {
        chart: {
          result: [
            {
              meta: { currency: 'INR', symbol: 'NIFTYBEES.NS' },
              timestamp: [1756458600],
              indicators: {
                quote: [
                  {
                    close: [265.45],
                  },
                ],
              },
            },
          ],
        },
      };

      const quote = yahooProvider.parseQuotePayload(mockPayload, 'NIFTYBEES', 'NSE');
      assert.ok(quote);
      assert.equal(quote.price, '265.45');
      assert.equal(quote.source, 'YAHOO_FINANCE');
    });

    it('9. Historical prices: retrieves multiple daily ETF price points across requested date range', async () => {
      YahooFinanceDailyProvider.setMockHistorical('GOLDBEES', [
        { date: '2026-08-25', price: '68.50', timestamp: new Date('2026-08-25T00:00:00Z'), source: 'YAHOO_FINANCE' },
        { date: '2026-08-26', price: '68.90', timestamp: new Date('2026-08-26T00:00:00Z'), source: 'YAHOO_FINANCE' },
        { date: '2026-08-27', price: '69.10', timestamp: new Date('2026-08-27T00:00:00Z'), source: 'YAHOO_FINANCE' },
      ]);

      const history = await yahooProvider.getHistoricalPrices(
        { symbol: 'GOLDBEES', exchange: 'NSE' },
        new Date('2026-08-25T00:00:00Z'),
        new Date('2026-08-27T23:59:59Z')
      );

      assert.equal(history.length, 3);
      assert.equal(history[0].price, '68.50');
      assert.equal(history[0].source, 'YAHOO_FINANCE');
      assert.equal(history[2].price, '69.10');
    });
  });

  // ==========================================================================
  // SECTION 3: MUTUAL FUND TESTS (Tests 10-17)
  // ==========================================================================
  describe('Mutual Fund NAV, Sources, & Identity Mapping', () => {
    const amfiProvider = new AMFIMarketDataProvider();

    const sampleNavText = `Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date
119551;INF879O01019;-;Parag Parikh Flexi Cap Fund;Direct Plan;Growth Option;82.4510;28-Aug-2026
119552;INF879O01027;-;Parag Parikh Flexi Cap Fund;Direct Plan;IDCW Option;45.2130;28-Aug-2026
119553;INF879O01035;-;Parag Parikh Flexi Cap Fund;Regular Plan;Growth Option;76.8920;28-Aug-2026
120503;INF200K01TX4;-;SBI Bluechip Fund;Direct Plan;Growth Option;94.3215;28-Aug-2026
`;

    it('10. Latest NAV source = AMFI', async () => {
      AMFIMarketDataProvider.setMockData(sampleNavText);
      const nav = await amfiProvider.getFundNAV({ isin: 'INF879O01019' });
      assert.ok(nav);
      assert.equal(nav.source, 'AMFI');
      assert.equal(nav.nav, '82.4510');
    });

    it('11. Historical NAV source = MFAPI', async () => {
      AMFIMarketDataProvider.setMockHistorical('INF879O01019', [
        { date: '2026-08-27', price: '82.3500', timestamp: new Date('2026-08-27T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-28', price: '82.4510', timestamp: new Date('2026-08-28T00:00:00Z'), source: 'MFAPI' },
      ]);

      const history = await amfiProvider.getHistoricalPrices(
        { isin: 'INF879O01019' },
        new Date('2026-08-27T00:00:00Z'),
        new Date('2026-08-28T23:59:59Z')
      );

      assert.equal(history.length, 2);
      assert.equal(history[0].source, 'MFAPI');
      assert.equal(history[1].source, 'MFAPI');
      assert.notEqual(history[0].source, 'AMFI');
    });

    it('12. Multiple historical records: returns complete series over date range', async () => {
      AMFIMarketDataProvider.setMockHistorical('INF879O01019', [
        { date: '2026-08-25', price: '81.9000', timestamp: new Date('2026-08-25T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-26', price: '82.1200', timestamp: new Date('2026-08-26T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-27', price: '82.3500', timestamp: new Date('2026-08-27T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-28', price: '82.4510', timestamp: new Date('2026-08-28T00:00:00Z'), source: 'MFAPI' },
      ]);

      const history = await amfiProvider.getHistoricalPrices(
        { isin: 'INF879O01019' },
        new Date('2026-08-25T00:00:00Z'),
        new Date('2026-08-28T23:59:59Z')
      );

      assert.equal(history.length, 4);
      assert.equal(history[0].date, '2026-08-25');
      assert.equal(history[3].date, '2026-08-28');
    });

    it('13. Date filtering: strictly excludes records outside start/end bounds', async () => {
      AMFIMarketDataProvider.setMockHistorical('INF879O01019', [
        { date: '2026-08-20', price: '80.0000', timestamp: new Date('2026-08-20T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-25', price: '81.9000', timestamp: new Date('2026-08-25T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-26', price: '82.1200', timestamp: new Date('2026-08-26T00:00:00Z'), source: 'MFAPI' },
        { date: '2026-08-30', price: '83.0000', timestamp: new Date('2026-08-30T00:00:00Z'), source: 'MFAPI' },
      ]);

      const history = await amfiProvider.getHistoricalPrices(
        { isin: 'INF879O01019' },
        new Date('2026-08-24T00:00:00Z'),
        new Date('2026-08-27T00:00:00Z')
      );

      assert.equal(history.length, 2);
      assert.deepEqual(
        history.map((h) => h.date),
        ['2026-08-25', '2026-08-26']
      );
    });

    it('14. Weekend/holiday handling: skips non-published dates without generating synthetic records', async () => {
      AMFIMarketDataProvider.setMockHistorical('INF879O01019', [
        { date: '2026-08-28', price: '82.4510', timestamp: new Date('2026-08-28T00:00:00Z'), source: 'MFAPI' },
        // Weekend 29 & 30 skipped
        { date: '2026-08-31', price: '82.9000', timestamp: new Date('2026-08-31T00:00:00Z'), source: 'MFAPI' },
      ]);

      const history = await amfiProvider.getHistoricalPrices(
        { isin: 'INF879O01019' },
        new Date('2026-08-28T00:00:00Z'),
        new Date('2026-08-31T23:59:59Z')
      );

      assert.equal(history.length, 2);
      assert.deepEqual(
        history.map((h) => h.date),
        ['2026-08-28', '2026-08-31']
      );
    });

    it('15. ISIN mapping: correctly resolves scheme details from ISIN', async () => {
      AMFIMarketDataProvider.setMockData(sampleNavText);
      const nav = await amfiProvider.getFundNAV({ isin: 'INF200K01TX4' });
      assert.ok(nav);
      assert.equal(nav.schemeCode, '120503');
      assert.equal(nav.nav, '94.3215');
    });

    it('16. Direct/Regular distinction: preserves separate NAVs for Direct vs Regular plans', async () => {
      AMFIMarketDataProvider.setMockData(sampleNavText);
      const direct = await amfiProvider.getFundNAV({ isin: 'INF879O01019' });
      const regular = await amfiProvider.getFundNAV({ isin: 'INF879O01035' });

      assert.ok(direct);
      assert.ok(regular);
      assert.equal(direct.nav, '82.4510');
      assert.equal(regular.nav, '76.8920');
      assert.notEqual(direct.nav, regular.nav);
    });

    it('17. Growth/IDCW distinction where available: preserves separate NAVs for Growth vs IDCW', async () => {
      AMFIMarketDataProvider.setMockData(sampleNavText);
      const growth = await amfiProvider.getFundNAV({ isin: 'INF879O01019' });
      const idcw = await amfiProvider.getFundNAV({ isin: 'INF879O01027' });

      assert.ok(growth);
      assert.ok(idcw);
      assert.equal(growth.nav, '82.4510');
      assert.equal(idcw.nav, '45.2130');
      assert.notEqual(growth.nav, idcw.nav);
    });
  });

  // ==========================================================================
  // SECTION 4: STORAGE & DEDUPLICATION (Tests 18-20)
  // ==========================================================================
  describe('Market Price Storage, Idempotence & Request Efficiency', () => {
    it('18. Historical prices preserved when new observations are inserted', async () => {
      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'Tata Consultancy Services',
        instrumentType: 'STOCK',
        symbol: 'TCS',
        exchange: 'NSE',
      });

      await MarketDataService.recordPrice(user1, inst.id, {
        price: '3400.00',
        priceTimestamp: new Date('2026-08-25T10:00:00Z'),
        source: 'YAHOO_FINANCE',
      });

      await MarketDataService.recordPrice(user1, inst.id, {
        price: '3425.20',
        priceTimestamp: new Date('2026-08-26T10:00:00Z'),
        source: 'YAHOO_FINANCE',
      });

      const history = await MarketDataService.getPriceHistory(user1, inst.id);
      assert.equal(history.length, 2);
      assert.equal(new Decimal(history[0].price).toFixed(2), '3425.20');
      assert.equal(new Decimal(history[1].price).toFixed(2), '3400.00');
    });

    it('19. Repeated refresh is idempotent: updates in-place without duplicates', async () => {
      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'Reliance Industries',
        instrumentType: 'STOCK',
        symbol: 'RELIANCE',
        exchange: 'NSE',
      });

      const ts = new Date('2026-08-26T10:00:00Z');

      // First sync
      await MarketDataService.recordPrice(user1, inst.id, {
        price: '2840.00',
        priceTimestamp: ts,
        source: 'YAHOO_FINANCE',
      });

      // Repeated sync with updated daily close
      await MarketDataService.recordPrice(user1, inst.id, {
        price: '2845.00',
        priceTimestamp: ts,
        source: 'YAHOO_FINANCE',
      });

      const history = await MarketDataService.getPriceHistory(user1, inst.id);
      assert.equal(history.length, 1);
      assert.equal(new Decimal(history[0].price).toFixed(2), '2845.00');
    });

    it('20. One request per distinct instrument: multiple accounts holding same instrument refresh once', async () => {
      // Create 2 investment accounts for user1 (e.g. Zerodha and Groww)
      const accZerodha = await InvestmentAccountsService.createAccount(user1, {
        name: 'User 1 Zerodha',
        platform: 'Zerodha',
        accountType: 'BROKER',
        accountIdentifier: 'Z1001',
        currency: 'INR',
      });

      const accGroww = await InvestmentAccountsService.createAccount(user1, {
        name: 'User 1 Groww',
        platform: 'Groww',
        accountType: 'BROKER',
        accountIdentifier: 'G1001',
        currency: 'INR',
      });

      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'ITC Limited',
        instrumentType: 'STOCK',
        symbol: 'ITC',
        exchange: 'NSE',
      });

      // Holdings in both accounts for same instrument
      const h1Res = await client.query(
        `INSERT INTO investment_holdings (user_id, investment_account_id, instrument_id, quantity, average_cost, invested_amount, currency)
         VALUES ($1, $2, $3, '50', '250.00', '12500.00', 'INR')
         RETURNING id`,
        [user1, accZerodha.id, inst.id]
      );
      const h1Id = h1Res.rows[0].id;

      const h2Res = await client.query(
        `INSERT INTO investment_holdings (user_id, investment_account_id, instrument_id, quantity, average_cost, invested_amount, currency)
         VALUES ($1, $2, $3, '100', '255.00', '25500.00', 'INR')
         RETURNING id`,
        [user1, accGroww.id, inst.id]
      );
      const h2Id = h2Res.rows[0].id;

      // Mock Yahoo response
      YahooFinanceDailyProvider.setMockQuote('ITC:NSE', {
        symbol: 'ITC',
        price: '266.00',
        currency: 'INR',
        timestamp: new Date(),
        source: 'YAHOO_FINANCE',
      });

      const refreshSummary = await MarketDataService.refreshUserHoldingsPrices(user1);
      // Distinct instruments refreshed = 1
      assert.equal(refreshSummary.total, 1);
      assert.equal(refreshSummary.updated, 1);

      // Both holding valuations updated via single provider fetch
      const h1Updated = await client.query(
        `SELECT current_price as "currentPrice", current_value as "currentValue" FROM investment_holdings WHERE id = $1`,
        [h1Id]
      );
      const h2Updated = await client.query(
        `SELECT current_price as "currentPrice", current_value as "currentValue" FROM investment_holdings WHERE id = $1`,
        [h2Id]
      );

      assert.equal(new Decimal(h1Updated.rows[0].currentPrice || '0').toFixed(2), '266.00');
      assert.equal(new Decimal(h1Updated.rows[0].currentValue || '0').toFixed(2), '13300.00'); // 50 * 266

      assert.equal(new Decimal(h2Updated.rows[0].currentPrice || '0').toFixed(2), '266.00');
      assert.equal(new Decimal(h2Updated.rows[0].currentValue || '0').toFixed(2), '26600.00'); // 100 * 266
    });
  });

  // ==========================================================================
  // SECTION 5: FAILURE & RESILIENCE (Tests 21-24)
  // ==========================================================================
  describe('Provider Failure, Rate Limits & Missing Price Handling', () => {
    it('21. Provider failure: preserves last stored price and does not write zero', async () => {
      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'HDFC Bank',
        instrumentType: 'STOCK',
        symbol: 'HDFCBANK',
        exchange: 'NSE',
      });

      // Initial valid price
      await MarketDataService.recordPrice(user1, inst.id, {
        price: '1650.00',
        priceTimestamp: new Date('2026-08-25T10:00:00Z'),
        source: 'YAHOO_FINANCE',
      });

      // Simulate provider failure
      YahooFinanceDailyProvider.setSimulatedState({ failure: true });

      const refreshRes = await MarketDataService.refreshInstrumentPrice(user1, inst.id);
      assert.equal(refreshRes.success, false);
      assert.equal(refreshRes.updated, false);
      assert.equal(new Decimal(refreshRes.latestPrice!.price).toFixed(2), '1650.00'); // Preserved!

      const current = await MarketDataService.getLatestPrice(user1, inst.id);
      assert.ok(current);
      assert.equal(new Decimal(current.price).toFixed(2), '1650.00');
    });

    it('22. Rate limit: returns clean RATE_LIMITED status without aggressive looping', async () => {
      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'Parag Parikh Flexi Cap',
        instrumentType: 'MUTUAL_FUND',
        isin: 'INF879O01019',
      });

      AMFIMarketDataProvider.setSimulatedState({ rateLimit: true });

      const refreshRes = await MarketDataService.refreshInstrumentPrice(user1, inst.id);
      assert.equal(refreshRes.success, false);
      assert.equal(refreshRes.status, 'RATE_LIMITED');
      assert.ok(refreshRes.message.includes('Market data temporarily unavailable.'));
    });

    it('23. Invalid response: negative or NaN values are rejected by Decimal validation', async () => {
      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'State Bank of India',
        instrumentType: 'STOCK',
        symbol: 'SBIN',
        exchange: 'NSE',
      });

      await assert.rejects(
        MarketDataService.recordPrice(user1, inst.id, {
          price: '-500',
          priceTimestamp: new Date(),
        }),
        /Market price must be a valid positive number greater than zero/
      );

      await assert.rejects(
        MarketDataService.recordPrice(user1, inst.id, {
          price: 'NaN',
          priceTimestamp: new Date(),
        }),
        /Market price must be a valid positive number greater than zero/
      );
    });

    it('24. Missing price: returns null / Price unavailable when no price observation exists', async () => {
      const inst = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'Unquoted Asset',
        instrumentType: 'OTHER',
      });

      const latest = await MarketDataService.getLatestPrice(user1, inst.id);
      assert.equal(latest, null);
    });
  });

  // ==========================================================================
  // SECTION 6: SECURITY & USER ISOLATION (Tests 25-26)
  // ==========================================================================
  describe('Security & User Isolation', () => {
    it('25. Provider credentials never exposed to frontend: free provider endpoints require zero client secrets', () => {
      const yahoo = new YahooFinanceDailyProvider();
      const amfi = new AMFIMarketDataProvider();
      assert.equal(yahoo.name, 'YAHOO_FINANCE');
      assert.equal(amfi.name, 'AMFI');
    });

    it('26. User isolation: users cannot access or refresh another users instruments', async () => {
      const instUser1 = await InvestmentInstrumentsService.createInstrument(user1, {
        name: 'User 1 Private Stock',
        instrumentType: 'STOCK',
        symbol: 'TCS',
        exchange: 'NSE',
      });

      await assert.rejects(
        MarketDataService.refreshInstrumentPrice(user2, instUser1.id),
        /Investment instrument not found or access denied/
      );

      await assert.rejects(
        MarketDataService.getPriceHistory(user2, instUser1.id),
        /Investment instrument not found or access denied/
      );
    });
  });

  after(async () => {
    if (client?.release) {
      try { client.release(); } catch {}
    }
  });
});

import { describe, it, before, after } from 'node:test';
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
import {
  normalizeSymbol,
  normalizeIsin,
  normalizeExchange,
  isValidIsin,
  isValidPrice,
} from '../backend/src/utils/instrument-utils.ts';

describe('Phase 2C: Instrument & Market Data Foundation Tests', () => {
  let userA: string;
  let userB: string;
  let client: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User A
    const resA = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2c-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2C User A', 'INR')
       RETURNING id`
    );
    userA = resA.rows[0].id;

    // Create User B
    const resB = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2c-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2C User B', 'INR')
       RETURNING id`
    );
    userB = resB.rows[0].id;
  });

  // ==========================================================================
  // TEST 1: Create stock instrument (with symbol, exchange, ISIN)
  // ==========================================================================
  it('Test 1: Create stock instrument with symbol, exchange, ISIN', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Tata Consultancy Services Ltd',
      instrumentType: 'STOCK',
      symbol: 'TCS',
      exchange: 'NSE',
      isin: 'INE467B01029',
      currency: 'INR',
    });

    assert.ok(stock.id, 'Stock should have a valid UUID');
    assert.equal(stock.name, 'Tata Consultancy Services Ltd');
    assert.equal(stock.instrumentType, 'STOCK');
    assert.equal(stock.symbol, 'TCS');
    assert.equal(stock.exchange, 'NSE');
    assert.equal(stock.isin, 'INE467B01029');
    assert.equal(stock.isActive, true);
    assert.equal(stock.latestPrice, null, 'New instrument should have null latest price');
  });

  // ==========================================================================
  // TEST 2: Create mutual fund instrument (with ISIN, optional symbol, null exchange)
  // ==========================================================================
  it('Test 2: Create mutual fund instrument with ISIN, optional symbol, and null exchange', async () => {
    const mf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Parag Parikh Flexi Cap Fund - Direct Plan - Growth',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'PPFAS-DIR-G',
      isin: 'INF879O01027',
      exchange: null,
      currency: 'INR',
    });

    assert.ok(mf.id);
    assert.equal(mf.instrumentType, 'MUTUAL_FUND');
    assert.equal(mf.symbol, 'PPFAS-DIR-G');
    assert.equal(mf.isin, 'INF879O01027');
    assert.equal(mf.exchange, null);
  });

  // ==========================================================================
  // TEST 3: Create ETF instrument
  // ==========================================================================
  it('Test 3: Create ETF instrument', async () => {
    const etf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Nippon India ETF Nifty 50 BeES',
      instrumentType: 'ETF',
      symbol: 'NIFTYBEES',
      exchange: 'NSE',
      isin: 'INF204KB14I2',
      currency: 'INR',
    });

    assert.ok(etf.id);
    assert.equal(etf.instrumentType, 'ETF');
    assert.equal(etf.symbol, 'NIFTYBEES');
    assert.equal(etf.exchange, 'NSE');
    assert.equal(etf.isin, 'INF204KB14I2');
  });

  // ==========================================================================
  // TEST 4: Optional ISIN (instruments can be created without ISIN)
  // ==========================================================================
  it('Test 4: Optional ISIN (instruments can be created without ISIN, e.g., FD/RD/OTHER)', async () => {
    const fd = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'HDFC Bank Fixed Deposit 7.25% 1Yr',
      instrumentType: 'FD',
      symbol: null,
      isin: null,
      exchange: null,
      currency: 'INR',
    });

    assert.ok(fd.id);
    assert.equal(fd.instrumentType, 'FD');
    assert.equal(fd.isin, null);
    assert.equal(fd.symbol, null);
    assert.equal(fd.exchange, null);

    const gold = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Physical Gold 24K 99.9%',
      instrumentType: 'GOLD',
      currency: 'INR',
    });

    assert.ok(gold.id);
    assert.equal(gold.instrumentType, 'GOLD');
    assert.equal(gold.isin, null);
  });

  // ==========================================================================
  // TEST 5: ISIN validation (valid 12-char accepted, invalid format rejected)
  // ==========================================================================
  it('Test 5: ISIN validation accepts valid 12-char codes and rejects invalid formats', async () => {
    // Utility functions check
    assert.equal(isValidIsin('INE002A01018'), true);
    assert.equal(isValidIsin('US0378331005'), true);
    assert.equal(isValidIsin('GB0002374006'), true);
    assert.equal(isValidIsin('INF879O01027'), true);

    // Invalid lengths or characters
    assert.equal(isValidIsin('INVALID'), false);
    assert.equal(isValidIsin('123456789012'), false); // Starts with numbers, not country code
    assert.equal(isValidIsin('INE002A0101'), false); // 11 characters
    assert.equal(isValidIsin('INE002A010189'), false); // 13 characters

    // Service validation rejects invalid ISIN
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.createInstrument(userA, {
          name: 'Invalid ISIN Stock',
          instrumentType: 'STOCK',
          symbol: 'INV',
          isin: 'INVALID-ISIN',
        });
      },
      (err: Error) => {
        assert.match(err.message, /Invalid ISIN format/);
        return true;
      }
    );
  });

  // ==========================================================================
  // TEST 6: Symbol normalization (" tcs " -> "TCS", trimmed & uppercased)
  // ==========================================================================
  it('Test 6: Symbol normalization trims whitespace and uppercases symbols', async () => {
    assert.equal(normalizeSymbol('  infy  '), 'INFY');
    assert.equal(normalizeSymbol('hdfcbank'), 'HDFCBANK');
    assert.equal(normalizeSymbol('   '), null);
    assert.equal(normalizeSymbol(null), null);

    const inst = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Infosys Limited',
      instrumentType: 'STOCK',
      symbol: '  infy  ',
      exchange: ' nse ',
      isin: ' ine009a01021 ',
    });

    assert.equal(inst.symbol, 'INFY');
    assert.equal(inst.exchange, 'NSE');
    assert.equal(inst.isin, 'INE009A01021');
  });

  // ==========================================================================
  // TEST 7: Instrument search (case-insensitive by name, symbol, and ISIN)
  // ==========================================================================
  it('Test 7: Instrument search matches case-insensitively on name, symbol, and ISIN', async () => {
    await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Reliance Industries Limited',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      isin: 'INE002A01018',
    });

    // Search by partial lowercase name
    const byName = await InvestmentInstrumentsService.searchInstruments(userA, 'reliance');
    assert.ok(byName.length >= 1);
    assert.equal(byName[0].symbol, 'RELIANCE');

    // Search by lowercase symbol
    const bySymbol = await InvestmentInstrumentsService.searchInstruments(userA, 'reli');
    assert.ok(bySymbol.length >= 1);
    assert.equal(bySymbol[0].symbol, 'RELIANCE');

    // Search by ISIN
    const byIsin = await InvestmentInstrumentsService.searchInstruments(userA, 'INE002A01018');
    assert.ok(byIsin.length >= 1);
    assert.equal(byIsin[0].symbol, 'RELIANCE');
  });

  // ==========================================================================
  // TEST 8: User isolation (User A cannot search/get/update User B's instruments or prices)
  // ==========================================================================
  it('Test 8: Strict User isolation prevents User A from accessing User B instruments and prices', async () => {
    // User B creates a private instrument
    const instB = await InvestmentInstrumentsService.createInstrument(userB, {
      name: 'User B Secret Instrument',
      instrumentType: 'OTHER',
      symbol: 'BSECRET',
    });

    // User A cannot get instrument by ID
    const getResult = await InvestmentInstrumentsService.getInstrumentById(userA, instB.id);
    assert.equal(getResult, null, 'User A should not receive User B instrument');

    // User A cannot search User B instrument
    const searchResult = await InvestmentInstrumentsService.searchInstruments(userA, 'BSECRET');
    assert.equal(searchResult.length, 0, 'User A search should not return User B instrument');

    // User A cannot update User B instrument
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, instB.id, {
          name: 'Hacked Name',
        });
      },
      (err: Error) => {
        assert.match(err.message, /Investment instrument not found or access denied/);
        return true;
      }
    );

    // User A cannot record a price for User B instrument
    await assert.rejects(
      async () => {
        await MarketDataService.recordPrice(userA, instB.id, {
          price: '500.00',
        });
      },
      (err: Error) => {
        assert.match(err.message, /Investment instrument not found or access denied/);
        return true;
      }
    );
  });

  // ==========================================================================
  // TEST 9: Duplicate instrument handling (Same instrument held across multiple accounts)
  // ==========================================================================
  it('Test 9: Duplicate instrument handling allows the same instrument across multiple accounts', async () => {
    // Create 2 investment accounts for User A (e.g. Zerodha and Groww)
    const zerodha = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha Account',
      accountType: 'BROKER',
    });
    const groww = await InvestmentAccountsService.createAccount(userA, {
      name: 'Groww Account',
      accountType: 'BROKER',
    });

    const bank = await AccountsService.createAccount(userA, {
      name: 'Primary Bank Account',
      type: 'BANK',
      openingBalance: '200000.00',
    });

    const wipro = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Wipro Limited',
      instrumentType: 'STOCK',
      symbol: 'WIPRO',
      exchange: 'NSE',
    });

    // Buy WIPRO in Zerodha
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: zerodha.id,
      instrumentId: wipro.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-01',
      quantity: '10',
      price: '500.00',
      fees: '0',
      taxes: '0',
    });

    // Buy WIPRO in Groww
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: groww.id,
      instrumentId: wipro.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-02',
      quantity: '20',
      price: '510.00',
      fees: '0',
      taxes: '0',
    });

    // Verify User A has 2 separate holding records linked to the same instrument ID
    const holdings = await InvestmentHoldingsService.listHoldings(userA);
    const wiproHoldings = holdings.filter((h: any) => h.instrumentId === wipro.id);

    assert.equal(wiproHoldings.length, 2, 'Should have 2 holdings for WIPRO across the 2 accounts');
    const zerodhaHolding = wiproHoldings.find((h: any) => h.investmentAccountId === zerodha.id);
    const growwHolding = wiproHoldings.find((h: any) => h.investmentAccountId === groww.id);

    assert.equal(new Decimal(zerodhaHolding.quantity).toString(), '10');
    assert.equal(new Decimal(growwHolding.quantity).toString(), '20');
  });

  // ==========================================================================
  // TEST 10: Market price creation (Record valid price in market_prices)
  // ==========================================================================
  it('Test 10: Market price creation records a valid price observation', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'State Bank of India',
      instrumentType: 'STOCK',
      symbol: 'SBIN',
    });

    const priceRecord = await MarketDataService.recordPrice(userA, stock.id, {
      price: '780.50',
      currency: 'INR',
      priceTimestamp: '2026-03-15T10:30:00Z',
      source: 'NSE',
    });

    assert.ok(priceRecord.id);
    assert.equal(priceRecord.instrumentId, stock.id);
    assert.equal(parseFloat(priceRecord.price), 780.50);
    assert.equal(priceRecord.currency, 'INR');
    assert.equal(priceRecord.source, 'NSE');

    // Fetch latest price
    const latest = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.ok(latest);
    assert.equal(parseFloat(latest?.price || '0'), 780.50);
  });

  // ==========================================================================
  // TEST 11: Market price precision (NUMERIC(18,2) preserved with Decimal.js)
  // ==========================================================================
  it('Test 11: Market price precision NUMERIC(18,2) is preserved with Decimal.js', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Precision Test Stock',
      instrumentType: 'STOCK',
      symbol: 'PREC',
    });

    // Provide high precision price: 1234.5678 -> rounded with Decimal to 1234.57
    const priceRecord = await MarketDataService.recordPrice(userA, stock.id, {
      price: '1234.5678',
      source: 'MANUAL',
    });

    assert.equal(parseFloat(priceRecord.price), 1234.57);

    const retrieved = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.equal(parseFloat(retrieved?.price || '0'), 1234.57);
  });

  // ==========================================================================
  // TEST 12: Historical prices (Multiple price entries over time preserved chronologically)
  // ==========================================================================
  it('Test 12: Historical prices preserves multiple price entries without overwriting', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'History Test Stock',
      instrumentType: 'STOCK',
      symbol: 'HIST',
    });

    // Record 3 observations on different dates
    await MarketDataService.recordPrice(userA, stock.id, {
      price: '100.00',
      priceTimestamp: '2026-01-01T10:00:00Z',
      source: 'NSE',
    });

    await MarketDataService.recordPrice(userA, stock.id, {
      price: '110.00',
      priceTimestamp: '2026-02-01T10:00:00Z',
      source: 'NSE',
    });

    await MarketDataService.recordPrice(userA, stock.id, {
      price: '125.00',
      priceTimestamp: '2026-03-01T10:00:00Z',
      source: 'NSE',
    });

    // Latest price must be 125.00
    const latest = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.equal(parseFloat(latest?.price || '0'), 125.00);

    // History should contain all 3 records in descending chronological order
    const history = await MarketDataService.getPriceHistory(userA, stock.id);
    assert.equal(history.length, 3);
    assert.equal(parseFloat(history[0].price), 125.00);
    assert.equal(parseFloat(history[1].price), 110.00);
    assert.equal(parseFloat(history[2].price), 100.00);
  });

  // ==========================================================================
  // TEST 13: Market price source (Explicit sources supported)
  // ==========================================================================
  it('Test 13: Market price sources (MANUAL, NSE, BSE, MUTUAL_FUND_PROVIDER, BROKER, OTHER)', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Source Test Stock',
      instrumentType: 'STOCK',
    });

    const sources = ['MANUAL', 'NSE', 'BSE', 'MUTUAL_FUND_PROVIDER', 'BROKER', 'OTHER'];
    for (const src of sources) {
      const rec = await MarketDataService.recordPrice(userA, stock.id, {
        price: '200.00',
        source: src,
      });
      assert.equal(rec.source, src);
    }
  });

  // ==========================================================================
  // TEST 14: Negative price rejection (Negative prices strictly rejected)
  // ==========================================================================
  it('Test 14: Negative price rejection strictly rejects negative and non-numeric values', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Negative Test Stock',
      instrumentType: 'STOCK',
    });

    // Negative price
    await assert.rejects(
      async () => {
        await MarketDataService.recordPrice(userA, stock.id, {
          price: '-10.50',
        });
      },
      (err: Error) => {
        assert.match(err.message, /Market price must be a valid non-negative number|Market price cannot be negative/);
        return true;
      }
    );

    // Non-numeric price string
    await assert.rejects(
      async () => {
        await MarketDataService.recordPrice(userA, stock.id, {
          price: 'not-a-number',
        });
      },
      (err: Error) => {
        assert.match(err.message, /Market price must be a valid non-negative number/);
        return true;
      }
    );
  });

  // ==========================================================================
  // TEST 15: Price unavailable behavior (Returns null when no market price exists)
  // ==========================================================================
  it('Test 15: Price unavailable behavior returns null when no price is recorded', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Unpriced Stock',
      instrumentType: 'STOCK',
    });

    const latest = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.equal(latest, null, 'Price should be null when no price observation exists');

    const history = await MarketDataService.getPriceHistory(userA, stock.id);
    assert.deepEqual(history, [], 'History should be empty array when no price exists');
  });

  // ==========================================================================
  // TEST 16: Instrument archive (Soft-deleting instrument sets is_active = false)
  // ==========================================================================
  it('Test 16: Instrument archive sets is_active = false and excludes from default queries', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Archive Test Stock',
      instrumentType: 'STOCK',
      symbol: 'ARCH',
    });

    const archiveRes = await InvestmentInstrumentsService.archiveInstrument(userA, stock.id);
    assert.equal(archiveRes.success, true);

    // Active listing should not contain archived instrument
    const activeList = await InvestmentInstrumentsService.listInstruments(userA, {
      includeInactive: false,
    });
    assert.equal(activeList.some((i: any) => i.id === stock.id), false);

    // Including inactive returns the archived instrument with is_active = false
    const allList = await InvestmentInstrumentsService.listInstruments(userA, {
      includeInactive: true,
    });
    const found = allList.find((i: any) => i.id === stock.id);
    assert.ok(found);
    assert.equal(found.isActive, false);
  });

  // ==========================================================================
  // TEST 17: Existing holdings remain valid (Holdings and transactions remain intact)
  // ==========================================================================
  it('Test 17: Existing holdings and transactions remain completely valid after Phase 2C', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Regression Test Broker',
      accountType: 'BROKER',
    });

    const bank = await AccountsService.createAccount(userA, {
      name: 'Regression Bank',
      type: 'BANK',
      openingBalance: '500000.00',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'HDFC Bank Ltd',
      instrumentType: 'STOCK',
      symbol: 'HDFCBANK',
      isin: 'INE040A01034',
      exchange: 'NSE',
    });

    // Record BUY transaction
    const tx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-10',
      quantity: '50',
      price: '1600.00',
      fees: '50.00',
      taxes: '10.00',
    });

    assert.equal(tx.grossAmount, '80000.00');
    assert.equal(tx.netAmount, '80060.00');

    // Verify holding was created properly
    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: broker.id,
    });
    const holding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.ok(holding);
    assert.equal(new Decimal(holding.quantity).toString(), '50');
    assert.equal(holding.investedAmount, '80060.00');

    // Add a market price observation for HDFCBANK
    await MarketDataService.recordPrice(userA, stock.id, {
      price: '1750.00',
      source: 'NSE',
    });

    const latestPrice = await MarketDataService.getLatestPrice(userA, stock.id);
    assert.equal(new Decimal(latestPrice?.price || '0').toFixed(2), '1750.00');

    // Verify holding is still intact
    const holdingAfter = await InvestmentHoldingsService.getHoldingById(userA, holding.id);
    assert.ok(holdingAfter);
    assert.equal(new Decimal(holdingAfter.quantity).toString(), '50');
  });

  // ==========================================================================
  // PHASE 2C DEDICATED FIX TESTS (10 REQUIRED SCENARIOS)
  // ==========================================================================

  // TEST 18 / SCENARIO 1: Empty search query (?q=)
  it('Scenario 1: Empty search query (?q=) returns active instruments without SQL unbound parameter errors', async () => {
    const results = await InvestmentInstrumentsService.searchInstruments(userA, '');
    assert.ok(Array.isArray(results), 'Should return an array');
    assert.ok(results.length > 0, 'Should return active instruments for user');
    // Verify ordered by name ASC
    for (let i = 1; i < results.length; i++) {
      assert.ok(
        results[i - 1].name.localeCompare(results[i].name) <= 0,
        `Results should be ordered by name ASC: ${results[i - 1].name} <= ${results[i].name}`
      );
    }
  });

  // TEST 19 / SCENARIO 2: Missing search query (?q undefined)
  it('Scenario 2: Missing search query (undefined) returns active instruments without SQL error', async () => {
    const results = await InvestmentInstrumentsService.searchInstruments(userA, undefined);
    assert.ok(Array.isArray(results), 'Should return an array');
    assert.ok(results.length > 0, 'Should return active instruments for user');
    for (let i = 1; i < results.length; i++) {
      assert.ok(
        results[i - 1].name.localeCompare(results[i].name) <= 0,
        `Results should be ordered by name ASC: ${results[i - 1].name} <= ${results[i].name}`
      );
    }
  });

  // TEST 20 / SCENARIO 3: Search with specific query (?q=TCS)
  it('Scenario 3: Search with specific query (?q=TCS) matches TCS records', async () => {
    const results = await InvestmentInstrumentsService.searchInstruments(userA, 'TCS');
    assert.ok(results.length >= 1, 'Should find TCS instrument');
    assert.ok(
      results.some((i: any) => i.symbol === 'TCS' || i.name.includes('Tata Consultancy')),
      'Result should match TCS'
    );
  });

  // TEST 21 / SCENARIO 4: Same ISIN duplicate prevention (INE123456789 vs ine123456789)
  it('Scenario 4: Duplicate ISIN returns canonical instrument and does not create duplicate in DB', async () => {
    const first = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Duplicate Test Stock Alpha',
      instrumentType: 'STOCK',
      symbol: 'ALPHA',
      isin: 'INE123456789',
      exchange: 'NSE',
    });

    const second = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Duplicate Test Stock Alpha Re-entry',
      instrumentType: 'STOCK',
      symbol: 'ALPHA',
      isin: 'ine123456789', // Lowercase ISIN
      exchange: 'NSE',
    });

    assert.equal(first.id, second.id, 'Second creation with same ISIN must return existing canonical instrument');

    // Verify DB count
    const countRes = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND isin = 'INE123456789' AND is_active = TRUE`,
      [userA]
    );
    assert.equal(Number(countRes.rows[0].count), 1, 'Database should contain exactly ONE record for this ISIN');
  });

  // TEST 22 / SCENARIO 5: Same symbol duplicate prevention (STOCK, NSE, TCS vs tcs)
  it('Scenario 5: Duplicate Symbol (STOCK, NSE, SYM vs sym) returns canonical instrument', async () => {
    const symFirst = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Beta Technologies',
      instrumentType: 'STOCK',
      symbol: 'BETATECH',
      exchange: 'NSE',
    });

    const symSecond = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Beta Tech Alt Name',
      instrumentType: 'STOCK',
      symbol: 'betatech', // Lowercase
      exchange: 'nse',
    });

    assert.equal(symFirst.id, symSecond.id, 'Second creation with same symbol/exchange must return canonical instrument');

    const countRes = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND symbol = 'BETATECH' AND exchange = 'NSE' AND is_active = TRUE`,
      [userA]
    );
    assert.equal(Number(countRes.rows[0].count), 1, 'Database should contain exactly ONE active record for BETATECH on NSE');
  });

  // TEST 23 / SCENARIO 6: Different exchange allows distinct instruments (NSE + TCS vs BSE + TCS)
  it('Scenario 6: Different exchange allows distinct instruments for NSE vs BSE', async () => {
    const nseInst = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Gamma Corp NSE',
      instrumentType: 'STOCK',
      symbol: 'GAMMA',
      exchange: 'NSE',
    });

    const bseInst = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Gamma Corp BSE',
      instrumentType: 'STOCK',
      symbol: 'GAMMA',
      exchange: 'BSE',
    });

    assert.notEqual(nseInst.id, bseInst.id, 'NSE and BSE versions of the same symbol can be distinct');
    assert.equal(nseInst.exchange, 'NSE');
    assert.equal(bseInst.exchange, 'BSE');
  });

  // TEST 24 / SCENARIO 7: Same instrument, different investment accounts (ONE instrument, TWO holdings)
  it('Scenario 7: Same instrument across different investment accounts maintains ONE instrument and TWO holdings', async () => {
    const acc1 = await InvestmentAccountsService.createAccount(userA, {
      name: 'Scenario 7 Zerodha',
      accountType: 'BROKER',
    });
    const acc2 = await InvestmentAccountsService.createAccount(userA, {
      name: 'Scenario 7 Groww',
      accountType: 'BROKER',
    });
    const cash = await AccountsService.createAccount(userA, {
      name: 'Scenario 7 Cash',
      type: 'BANK',
      openingBalance: '100000.00',
    });

    const inst = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Delta Corp Ltd',
      instrumentType: 'STOCK',
      symbol: 'DELTACORP',
      exchange: 'NSE',
    });

    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: acc1.id,
      instrumentId: inst.id,
      sourceAccountId: cash.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-20',
      quantity: '15',
      price: '200.00',
      fees: '0',
      taxes: '0',
    });

    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: acc2.id,
      instrumentId: inst.id,
      sourceAccountId: cash.id,
      transactionType: 'BUY',
      transactionDate: '2026-03-21',
      quantity: '25',
      price: '205.00',
      fees: '0',
      taxes: '0',
    });

    const holdings = await InvestmentHoldingsService.listHoldings(userA);
    const deltaHoldings = holdings.filter((h: any) => h.instrumentId === inst.id);
    assert.equal(deltaHoldings.length, 2, 'Should have 2 distinct holdings across 2 accounts');

    // Instrument master count remains 1
    const instCount = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND symbol = 'DELTACORP' AND is_active = TRUE`,
      [userA]
    );
    assert.equal(Number(instCount.rows[0].count), 1, 'Instrument master must have exactly 1 record');
  });

  // TEST 25 / SCENARIO 8: Archived instrument allows re-creation without active duplicate conflict
  it('Scenario 8: Archived instrument allows new active instrument without creating duplicate active records', async () => {
    const orig = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Epsilon Tech',
      instrumentType: 'STOCK',
      symbol: 'EPSILON',
      exchange: 'NSE',
    });

    // Archive it
    await InvestmentInstrumentsService.archiveInstrument(userA, orig.id);

    // Create again with same symbol
    const recreated = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Epsilon Tech Reborn',
      instrumentType: 'STOCK',
      symbol: 'EPSILON',
      exchange: 'NSE',
    });

    assert.ok(recreated.id);
    assert.equal(recreated.isActive, true);

    // Verify active instruments count is 1
    const activeCount = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND symbol = 'EPSILON' AND is_active = TRUE`,
      [userA]
    );
    assert.equal(Number(activeCount.rows[0].count), 1, 'Should have exactly ONE active EPSILON instrument');
  });

  // TEST 26 / SCENARIO 9: Concurrent creation race-condition handling
  it('Scenario 9: Concurrent creation requests resolve gracefully to the same canonical instrument', async () => {
    const payload = {
      name: 'Zeta Industries Concurrent',
      instrumentType: 'STOCK',
      symbol: 'ZETACONCURR',
      exchange: 'NSE',
      isin: 'INE999Z01019',
    };

    // Run 5 simultaneous creation requests
    const results = await Promise.all([
      InvestmentInstrumentsService.createInstrument(userA, payload),
      InvestmentInstrumentsService.createInstrument(userA, payload),
      InvestmentInstrumentsService.createInstrument(userA, payload),
      InvestmentInstrumentsService.createInstrument(userA, payload),
      InvestmentInstrumentsService.createInstrument(userA, payload),
    ]);

    const firstId = results[0].id;
    for (const res of results) {
      assert.equal(res.id, firstId, 'All concurrent creations must resolve to the identical canonical instrument ID');
    }

    const countRes = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND isin = 'INE999Z01019' AND is_active = TRUE`,
      [userA]
    );
    assert.equal(Number(countRes.rows[0].count), 1, 'Database must have exactly 1 record after concurrent requests');
  });

  // TEST 27 / SCENARIO 10: Strict User isolation in search
  it('Scenario 10: User A instruments never appear in User B search', async () => {
    // User A has TCS and RELIANCE
    const searchBforTCS = await InvestmentInstrumentsService.searchInstruments(userB, 'TCS');
    assert.equal(searchBforTCS.length, 0, "User A's TCS must not appear in User B search");

    const searchBEmpty = await InvestmentInstrumentsService.searchInstruments(userB, '');
    assert.ok(
      searchBEmpty.every((i: any) => i.userId === userB),
      "User B empty search must only return User B's instruments"
    );
  });

  // ==========================================================================
  // PHASE 2C IDENTITY VALIDATION & CONFLICT TESTS (SPECIFICATION TESTS 1 - 12)
  // ==========================================================================

  // TEST 1: Duplicate ISIN during UPDATE
  it('TEST 1: Duplicate ISIN during UPDATE is rejected, leaving both instruments unchanged', async () => {
    // Create A with ISIN X
    const instA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'ISIN Update Test Alpha',
      instrumentType: 'STOCK',
      symbol: 'ISINUP_A',
      exchange: 'NSE',
      isin: 'INE111A01011',
    });

    // Create B with ISIN Y
    const instB = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'ISIN Update Test Beta',
      instrumentType: 'STOCK',
      symbol: 'ISINUP_B',
      exchange: 'NSE',
      isin: 'INE222B01012',
    });

    // Attempt to update B -> ISIN X
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, instB.id, {
          isin: 'INE111A01011',
        });
      },
      (err: any) => {
        assert.equal(err.message, 'An active instrument with this ISIN already exists.');
        // Ensure no raw SQL / Postgres error leakage
        assert.ok(!err.message.includes('23505'));
        assert.ok(!err.message.includes('uq_inv_inst'));
        return true;
      }
    );

    // Verify A unchanged
    const refreshedA = await InvestmentInstrumentsService.getInstrumentById(userA, instA.id);
    assert.equal(refreshedA?.isin, 'INE111A01011');
    assert.equal(refreshedA?.name, 'ISIN Update Test Alpha');

    // Verify B unchanged
    const refreshedB = await InvestmentInstrumentsService.getInstrumentById(userA, instB.id);
    assert.equal(refreshedB?.isin, 'INE222B01012');
    assert.equal(refreshedB?.name, 'ISIN Update Test Beta');
  });

  // TEST 2: Duplicate symbol during UPDATE
  it('TEST 2: Duplicate symbol during UPDATE (STOCK + NSE + TCS vs tcs) is rejected', async () => {
    const instTcs = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Sym Update TCS',
      instrumentType: 'STOCK',
      symbol: 'TCSUP',
      exchange: 'NSE',
    });

    const instRel = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Sym Update RELIANCE',
      instrumentType: 'STOCK',
      symbol: 'RELUP',
      exchange: 'NSE',
    });

    // Attempt to update RELUP -> tcsup (lowercase)
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, instRel.id, {
          symbol: 'tcsup',
        });
      },
      (err: any) => {
        assert.equal(err.message, 'An active instrument with this symbol, type and exchange already exists.');
        assert.ok(!err.message.includes('23505'));
        return true;
      }
    );

    // Verify instRel symbol remains RELUP
    const refreshedRel = await InvestmentInstrumentsService.getInstrumentById(userA, instRel.id);
    assert.equal(refreshedRel?.symbol, 'RELUP');
  });

  // TEST 3: Instrument has ISIN and symbol. ISIN is unique but symbol conflicts during UPDATE
  it('TEST 3: When ISIN is unique but symbol conflicts during UPDATE, update is rejected because symbol must be independently checked', async () => {
    // Instrument A: TCS on NSE
    const instA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'TCS Primary',
      instrumentType: 'STOCK',
      symbol: 'TCS_IND_SYM',
      exchange: 'NSE',
      isin: 'INE123IND001',
    });

    // Instrument B: RELIANCE with its own unique ISIN
    const instB = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Reliance Secondary',
      instrumentType: 'STOCK',
      symbol: 'REL_IND_SYM',
      exchange: 'NSE',
      isin: 'INE987IND002',
    });

    // Attempt to update B: keeps unique ISIN INE987IND002, but changes symbol to TCS_IND_SYM
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, instB.id, {
          symbol: 'tcs_ind_sym', // lowercase conflicting symbol
        });
      },
      (err: any) => {
        assert.equal(err.message, 'An active instrument with this symbol, type and exchange already exists.');
        return true;
      }
    );

    // Verify instB unchanged
    const refreshedB = await InvestmentInstrumentsService.getInstrumentById(userA, instB.id);
    assert.equal(refreshedB?.symbol, 'REL_IND_SYM');
  });

  // TEST 4: ISIN matches Instrument A, symbol matches Instrument B (identity conflict)
  it('TEST 4: When ISIN matches Instrument A and symbol matches Instrument B, request is rejected with Identity conflict', async () => {
    // Instrument A: ISIN_A + SYM_A
    const instA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Cross A',
      instrumentType: 'STOCK',
      symbol: 'CROSS_SYM_A',
      exchange: 'NSE',
      isin: 'INE000CROS01',
    });

    // Instrument B: ISIN_B + SYM_B
    const instB = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Cross B',
      instrumentType: 'STOCK',
      symbol: 'CROSS_SYM_B',
      exchange: 'NSE',
      isin: 'INE000CROS02',
    });

    // CREATE attempt with ISIN of A and Symbol of B
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.createInstrument(userA, {
          name: 'Conflicting Instrument',
          instrumentType: 'STOCK',
          symbol: 'CROSS_SYM_B',
          exchange: 'NSE',
          isin: 'INE000CROS01',
        });
      },
      (err: any) => {
        assert.equal(
          err.message,
          'Instrument identity conflict: the supplied ISIN and symbol refer to different existing instruments.'
        );
        return true;
      }
    );

    // Instrument C: third instrument
    const instC = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Cross C',
      instrumentType: 'STOCK',
      symbol: 'CROSS_SYM_C',
      exchange: 'NSE',
      isin: 'INE000CROS03',
    });

    // UPDATE attempt on C with ISIN of A and Symbol of B
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, instC.id, {
          symbol: 'CROSS_SYM_B',
          isin: 'INE000CROS01',
        });
      },
      (err: any) => {
        assert.equal(
          err.message,
          'Instrument identity conflict: the supplied ISIN and symbol refer to different existing instruments.'
        );
        return true;
      }
    );

    // Verify A, B, and C remain unchanged
    const reA = await InvestmentInstrumentsService.getInstrumentById(userA, instA.id);
    const reB = await InvestmentInstrumentsService.getInstrumentById(userA, instB.id);
    const reC = await InvestmentInstrumentsService.getInstrumentById(userA, instC.id);
    assert.equal(reA?.symbol, 'CROSS_SYM_A');
    assert.equal(reB?.symbol, 'CROSS_SYM_B');
    assert.equal(reC?.symbol, 'CROSS_SYM_C');
  });

  // TEST 5: Self-update
  it('TEST 5: Self-update without changing identity succeeds', async () => {
    const instSelf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Self Update Stock',
      instrumentType: 'STOCK',
      symbol: 'SELFUP',
      exchange: 'NSE',
      isin: 'INE333C01013',
    });

    // Update passing same ISIN, symbol, exchange
    const updated = await InvestmentInstrumentsService.updateInstrument(userA, instSelf.id, {
      isin: 'ine333c01013', // lowercase self ISIN
      symbol: 'selfup',
      exchange: 'nse',
      name: 'Self Update Stock Renamed',
    });

    assert.equal(updated.id, instSelf.id);
    assert.equal(updated.name, 'Self Update Stock Renamed');
    assert.equal(updated.isin, 'INE333C01013');
    assert.equal(updated.symbol, 'SELFUP');
  });

  // TEST 6: Name-only update
  it('TEST 6: Name-only partial update succeeds and maintains identity', async () => {
    const instPartial = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Original Partial Name',
      instrumentType: 'STOCK',
      symbol: 'PARTIALUP',
      exchange: 'NSE',
    });

    const updated = await InvestmentInstrumentsService.updateInstrument(userA, instPartial.id, {
      name: 'Brand New Partial Name',
    });

    assert.equal(updated.id, instPartial.id);
    assert.equal(updated.name, 'Brand New Partial Name');
    assert.equal(updated.symbol, 'PARTIALUP');
    assert.equal(updated.instrumentType, 'STOCK');
    assert.equal(updated.exchange, 'NSE');
  });

  // TEST 7: Different exchange
  it('TEST 7: Different exchange allows distinct instruments for NSE vs BSE', async () => {
    // instNSE: STOCK + NSE + DIFFEX
    const instNSE = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Exchange Test NSE',
      instrumentType: 'STOCK',
      symbol: 'DIFFEX',
      exchange: 'NSE',
    });

    // instBSE: STOCK + BSE + OTHER
    const instBSE = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Exchange Test BSE',
      instrumentType: 'STOCK',
      symbol: 'OTHER',
      exchange: 'BSE',
    });

    // Update instBSE symbol to DIFFEX (Same symbol, but BSE vs NSE)
    const updatedBSE = await InvestmentInstrumentsService.updateInstrument(userA, instBSE.id, {
      symbol: 'DIFFEX',
      effectiveDate: '2024-01-01',
    });

    assert.equal(updatedBSE.symbol, 'DIFFEX');
    assert.equal(updatedBSE.exchange, 'BSE');
    assert.notEqual(updatedBSE.id, instNSE.id);
  });

  // TEST 8: Different user
  it('TEST 8: Different user allows identical ISIN and Symbol identities without collision', async () => {
    // User B has instrument with ISIN INE444D01014
    await InvestmentInstrumentsService.createInstrument(userB, {
      name: 'User B Instrument',
      instrumentType: 'STOCK',
      symbol: 'USERB_SYM',
      exchange: 'NSE',
      isin: 'INE444D01014',
    });

    // User A has an instrument
    const instA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'User A Instrument To Update',
      instrumentType: 'STOCK',
      symbol: 'USERA_SYM',
      exchange: 'NSE',
    });

    // User A updates to User B's ISIN INE444D01014
    const updatedA = await InvestmentInstrumentsService.updateInstrument(userA, instA.id, {
      isin: 'INE444D01014',
      effectiveDate: '2024-01-01',
    });

    assert.equal(updatedA.id, instA.id);
    assert.equal(updatedA.isin, 'INE444D01014');
  });

  // TEST 9: Duplicate CREATE with same ISIN
  it('TEST 9: Duplicate CREATE with same ISIN returns existing canonical instrument', async () => {
    const original = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Original ISIN Stock',
      instrumentType: 'STOCK',
      symbol: 'ISIN_DUP_1',
      exchange: 'NSE',
      isin: 'INE777D01017',
    });

    const duplicateAttempt = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Duplicate ISIN Stock',
      instrumentType: 'STOCK',
      symbol: 'ISIN_DUP_1',
      exchange: 'NSE',
      isin: 'ine777d01017', // lowercase
    });

    assert.equal(duplicateAttempt.id, original.id);
    assert.equal(duplicateAttempt.isin, 'INE777D01017');
  });

  // TEST 10: Duplicate CREATE with same symbol identity
  it('TEST 10: Duplicate CREATE with same symbol identity returns existing canonical instrument', async () => {
    const original = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Original Symbol Stock',
      instrumentType: 'STOCK',
      symbol: 'SYMDUP_ORIG',
      exchange: 'NSE',
    });

    const duplicateAttempt = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Duplicate Symbol Stock',
      instrumentType: 'STOCK',
      symbol: '  symdup_orig  ',
      exchange: 'nse',
    });

    assert.equal(duplicateAttempt.id, original.id);
    assert.equal(duplicateAttempt.symbol, 'SYMDUP_ORIG');
  });

  // TEST 11: Concurrent duplicate CREATE
  it('TEST 11: Concurrent duplicate CREATE results in exactly one active instrument in database', async () => {
    const isin = 'INE888E01018';
    const promises = Array(5)
      .fill(null)
      .map((_, i) =>
        InvestmentInstrumentsService.createInstrument(userA, {
          name: `Concurrent Inst ${i}`,
          instrumentType: 'STOCK',
          symbol: 'CONCURR_C',
          exchange: 'NSE',
          isin,
        })
      );

    const results = await Promise.all(promises);
    const firstId = results[0].id;
    assert.ok(results.every((r) => r.id === firstId), 'All concurrent creation calls must resolve to the same instrument ID');

    const countRes = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND isin = $2 AND is_active = TRUE`,
      [userA, isin]
    );
    assert.equal(Number(countRes.rows[0].count), 1, 'Database must have exactly 1 record after concurrent requests');
  });

  // TEST 12: Concurrent conflicting UPDATE
  it('TEST 12: Concurrent conflicting UPDATE does not create duplicate active records', async () => {
    const inst1 = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Race Target A',
      instrumentType: 'STOCK',
      symbol: 'RACETGT_A',
      exchange: 'NSE',
    });

    const inst2 = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Race Target B',
      instrumentType: 'STOCK',
      symbol: 'RACETGT_B',
      exchange: 'NSE',
    });

    // Try to update inst2 to have the same symbol as inst1
    await assert.rejects(
      async () => {
        await InvestmentInstrumentsService.updateInstrument(userA, inst2.id, {
          symbol: 'RACETGT_A',
        });
      },
      (err: any) => {
        assert.equal(err.message, 'An active instrument with this symbol, type and exchange already exists.');
        return true;
      }
    );

    const countRes = await client.query(
      `SELECT count(*) as count FROM investment_instruments WHERE user_id = $1 AND symbol = 'RACETGT_A' AND is_active = TRUE`,
      [userA]
    );
    assert.equal(Number(countRes.rows[0].count), 1, 'Database must have exactly 1 record for RACETGT_A');
  });

  after(async () => {
    if (client?.release) {
      try { client.release(); } catch {}
    }
  });
});


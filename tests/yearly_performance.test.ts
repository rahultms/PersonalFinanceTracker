import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { InvestmentAnalyticsService } from '../backend/src/services/investment-analytics.service.ts';
import { getDb } from '../backend/src/db/index.ts';
import { users, investmentAccounts, investmentInstruments, investmentTransactions, marketPrices } from '../backend/src/db/schema.ts';
import { eq } from 'drizzle-orm';
import crypto from 'crypto';

describe('Yearly Investment Performance by Asset Category', () => {
  let db: Awaited<ReturnType<typeof getDb>>;
  let testUserId: string;
  let testAccountId: string;
  let testEquityId: string;

  before(async () => {
    await runMigrations();
    db = await getDb();
    testUserId = crypto.randomUUID();
    testAccountId = crypto.randomUUID();
    testEquityId = crypto.randomUUID();

    // Create test user
    await db.insert(users).values({
      id: testUserId,
      name: 'Yearly Performance Test User',
      email: `test-yearly-${Date.now()}@example.com`,
      passwordHash: 'hashed',
      currency: 'INR',
    });

    // 1. Create investment account
    await db.insert(investmentAccounts).values({
      id: testAccountId,
      userId: testUserId,
      name: 'Zerodha Test Account',
      accountType: 'BROKERAGE',
      currency: 'INR',
    });

    // 2. Create Equity instrument
    await db.insert(investmentInstruments).values({
      id: testEquityId,
      userId: testUserId,
      name: 'Nifty 50 ETF Test',
      symbol: 'NIFTYBEES',
      instrumentType: 'ETF',
      assetClass: 'Equity',
      category: 'Large Cap',
      currency: 'INR',
    });

    // 3. Insert transaction in 2024
    await db.insert(investmentTransactions).values({
      id: crypto.randomUUID(),
      userId: testUserId,
      investmentAccountId: testAccountId,
      instrumentId: testEquityId,
      transactionType: 'BUY',
      transactionDate: new Date('2024-03-15T10:00:00Z'),
      quantity: '100',
      price: '200.00',
      grossAmount: '20000.00',
      netAmount: '20000.00',
      fees: '0.00',
      taxes: '0.00',
    });

    // 4. Insert historical price for 2024-12-31 via marketPrices
    await db.insert(marketPrices).values({
      id: crypto.randomUUID(),
      instrumentId: testEquityId,
      price: '250.00',
      currency: 'INR',
      priceTimestamp: new Date('2024-12-31T15:30:00Z'),
      source: 'MANUAL',
    });
  });

  after(async () => {
    if (db && testUserId) {
      await db.delete(marketPrices).where(eq(marketPrices.instrumentId, testEquityId));
      await db.delete(investmentTransactions).where(eq(investmentTransactions.userId, testUserId));
      await db.delete(investmentInstruments).where(eq(investmentInstruments.userId, testUserId));
      await db.delete(investmentAccounts).where(eq(investmentAccounts.userId, testUserId));
      await db.delete(users).where(eq(users.id, testUserId));
    }
  });

  it('calculates point-in-time yearly category performance and returns', async () => {
    const result = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(testUserId, {
      year: 2024,
      accountId: testAccountId,
    });

    assert.equal(result.selectedYear, 2024);
    assert.ok(result.availableYears.includes(2024));
    assert.ok(result.categories.length > 0);

    const equityCat = result.categories.find((c) => c.assetClass === 'Equity');
    assert.ok(equityCat, 'Should find Equity asset class');
    assert.equal(equityCat.category, 'Large Cap');
    assert.equal(equityCat.instrumentsCount, 1);
    assert.equal(equityCat.historicalPriceAvailable, true);
    assert.equal(equityCat.yearEndValue, '25000.00'); // 100 * 250
    assert.equal(equityCat.contributions, '20000.00');
    assert.equal(equityCat.withdrawals, '0.00');
    assert.equal(equityCat.endingCostBasis, '20000.00');
    assert.ok(equityCat.returnPercent !== null);
    assert.ok(equityCat.returnPercent! > 0, 'Return percent should be positive');

    // Verify summary
    assert.equal(result.summary.totalContributions, '20000.00');
    assert.equal(result.summary.totalWithdrawals, '0.00');
    assert.equal(result.summary.totalEndingCostBasis, '20000.00');
    assert.equal(result.summary.totalInvested, '20000.00');
    assert.equal(result.summary.totalYearEndValue, '25000.00');
    assert.equal(result.summary.allPricesAvailable, true);
  });

  it('marks historicalPriceAvailable false and returnPercent null when year-end quotes are unavailable', async () => {
    const resultNoPrice = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(testUserId, {
      year: 2025,
      accountId: testAccountId,
    });

    if (resultNoPrice.categories.length > 0) {
      const cat2025 = resultNoPrice.categories[0];
      assert.equal(cat2025.historicalPriceAvailable, false);
      assert.equal(cat2025.yearEndValue, null);
      assert.equal(cat2025.returnPercent, null);
    }
  });

  it('accurately isolates prior year holdings in subsequent year without lifetime cost bias', async () => {
    // Add 2025 year-end market price for the equity instrument
    const p2025Id = crypto.randomUUID();
    await db.insert(marketPrices).values({
      id: p2025Id,
      instrumentId: testEquityId,
      price: '300.00', // Gain from 250.00 to 300.00 in 2025
      currency: 'INR',
      priceTimestamp: new Date('2025-12-31T15:30:00Z'),
      source: 'MANUAL',
    });

    const result2025 = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(testUserId, {
      year: 2025,
      accountId: testAccountId,
    });

    const eq2025 = result2025.categories.find((c) => c.assetClass === 'Equity');
    assert.ok(eq2025);
    // V0 at start of 2025 is 100 * 250 = 25000
    assert.equal(eq2025.yearStartValue, '25000.00');
    // V1 at end of 2025 is 100 * 300 = 30000
    assert.equal(eq2025.yearEndValue, '30000.00');
    // Contributions and Withdrawals in 2025 are 0
    assert.equal(eq2025.contributions, '0.00');
    assert.equal(eq2025.withdrawals, '0.00');
    assert.equal(eq2025.endingCostBasis, '20000.00');
    // 2025 Profit/Loss should be 30000 - 25000 = 5000 (NOT lifetime gain of 10000)
    assert.equal(eq2025.profitLoss, '5000.00');
    // Return percent should be 5000 / 25000 = 20.00%
    assert.equal(eq2025.returnPercent, 20);
    assert.equal(eq2025.returnMethod, 'MODIFIED_DIETZ');

    await db.delete(marketPrices).where(eq(marketPrices.id, p2025Id));
  });

  it('correctly resolves instrument classification without blindly defaulting ETF to Equity', async () => {
    const { resolveInstrumentClassification } = await import('../backend/src/services/investment-analytics.service.ts');

    // 1. Explicit asset class
    assert.deepEqual(
      resolveInstrumentClassification({ assetClass: 'Gold', category: 'Commodity', instrumentType: 'ETF' }),
      { assetClass: 'Gold', category: 'Commodity' }
    );

    // 2. Metadata underlying commodity hint
    assert.deepEqual(
      resolveInstrumentClassification({ instrumentType: 'ETF', metadata: JSON.stringify({ underlyingAsset: 'Gold ETF' }) }),
      { assetClass: 'Gold', category: 'Unclassified' }
    );

    // 3. Stock defaults to Equity
    assert.deepEqual(
      resolveInstrumentClassification({ instrumentType: 'STOCK' }),
      { assetClass: 'Equity', category: 'Unclassified' }
    );

    // 4. ETF without metadata or asset class remains Unclassified
    assert.deepEqual(
      resolveInstrumentClassification({ instrumentType: 'ETF' }),
      { assetClass: 'Unclassified', category: 'Unclassified' }
    );
  });

  it('proves byAssetClass filter isolates to active filter while allAssetClasses provides portfolio baseline', async () => {
    const testGoldId = crypto.randomUUID();
    await db.insert(investmentInstruments).values({
      id: testGoldId,
      userId: testUserId,
      name: 'Nippon India Gold ETF',
      symbol: 'GOLDBEES',
      instrumentType: 'ETF',
      assetClass: 'Gold',
      category: 'Sovereign / Physical Gold',
      currency: 'INR',
    });
    const goldTxId = crypto.randomUUID();
    await db.insert(investmentTransactions).values({
      id: goldTxId,
      userId: testUserId,
      investmentAccountId: testAccountId,
      instrumentId: testGoldId,
      transactionType: 'BUY',
      transactionDate: new Date('2024-04-10T10:00:00Z'),
      quantity: '50',
      price: '100.00',
      grossAmount: '5000.00',
      netAmount: '5000.00',
      fees: '0.00',
      taxes: '0.00',
    });
    const goldPriceId = crypto.randomUUID();
    await db.insert(marketPrices).values({
      id: goldPriceId,
      instrumentId: testGoldId,
      price: '120.00',
      currency: 'INR',
      priceTimestamp: new Date('2024-12-31T15:30:00Z'),
      source: 'MANUAL',
    });

    try {
      const goldFiltered = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(testUserId, {
        year: 2024,
        accountId: testAccountId,
        assetClass: 'Gold',
      });

      // byAssetClass must contain ONLY Gold
      assert.ok(goldFiltered.byAssetClass);
      assert.ok('Gold' in goldFiltered.byAssetClass, 'Gold must be present in byAssetClass');
      assert.equal('Equity' in goldFiltered.byAssetClass, false, 'Equity must NOT be present in byAssetClass when filtered by Gold');
      assert.equal(goldFiltered.categories.length, 1);
      assert.equal(goldFiltered.categories[0].assetClass, 'Gold');

      // allAssetClasses must preserve the portfolio-wide breakdown
      assert.ok(goldFiltered.allAssetClasses);
      assert.ok('Gold' in goldFiltered.allAssetClasses);
      assert.ok('Equity' in goldFiltered.allAssetClasses, 'Equity must remain in allAssetClasses baseline');
    } finally {
      await db.delete(marketPrices).where(eq(marketPrices.id, goldPriceId));
      await db.delete(investmentTransactions).where(eq(investmentTransactions.id, goldTxId));
      await db.delete(investmentInstruments).where(eq(investmentInstruments.id, testGoldId));
    }
  });

  it('enforces multi-tenancy isolation so User B cannot access User A account or data', async () => {
    const userBId = crypto.randomUUID();
    await db.insert(users).values({
      id: userBId,
      name: 'User B Cross-Tenant',
      email: `user-b-${Date.now()}@example.com`,
      passwordHash: 'hashed',
      currency: 'INR',
    });

    try {
      // User B querying User A accountId must be denied
      await assert.rejects(
        async () => {
          await InvestmentAnalyticsService.getYearlyPerformanceByCategory(userBId, {
            year: 2024,
            accountId: testAccountId,
          });
        },
        /access denied/i
      );

      // User B querying their own portfolio without accountId should see empty data
      const userBResult = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(userBId, {
        year: 2024,
      });
      assert.equal(userBResult.categories.length, 0);
      assert.equal(userBResult.summary.totalEndingCostBasis, '0.00');
    } finally {
      await db.delete(users).where(eq(users.id, userBId));
    }
  });

  it('accurately tracks multiple purchases and partial sells with proportional cost basis reduction', async () => {
    const testDebtId = crypto.randomUUID();
    await db.insert(investmentInstruments).values({
      id: testDebtId,
      userId: testUserId,
      name: 'Corporate Bond Fund',
      symbol: 'CORPBOND',
      instrumentType: 'MUTUAL_FUND',
      assetClass: 'Debt',
      category: 'Corporate Bond',
      currency: 'INR',
    });

    // Purchase 1: 100 @ 100 = 10,000
    const tx1Id = crypto.randomUUID();
    await db.insert(investmentTransactions).values({
      id: tx1Id,
      userId: testUserId,
      investmentAccountId: testAccountId,
      instrumentId: testDebtId,
      transactionType: 'BUY',
      transactionDate: new Date('2024-01-10T10:00:00Z'),
      quantity: '100',
      price: '100.00',
      grossAmount: '10000.00',
      netAmount: '10000.00',
      fees: '0.00',
      taxes: '0.00',
    });

    // Purchase 2: 100 @ 200 = 20,000 (Total cost = 30,000, Total qty = 200, Avg cost = 150)
    const tx2Id = crypto.randomUUID();
    await db.insert(investmentTransactions).values({
      id: tx2Id,
      userId: testUserId,
      investmentAccountId: testAccountId,
      instrumentId: testDebtId,
      transactionType: 'BUY',
      transactionDate: new Date('2024-02-10T10:00:00Z'),
      quantity: '100',
      price: '200.00',
      grossAmount: '20000.00',
      netAmount: '20000.00',
      fees: '0.00',
      taxes: '0.00',
    });

    // Partial Sell: 50 @ 250 = 12,500
    // Fraction sold = 50 / 200 = 0.25 -> Cost sold = 30,000 * 0.25 = 7,500
    // Realized PnL = 12,500 - 7,500 = 5,000
    // Remaining cost basis = 22,500, Remaining qty = 150
    const tx3Id = crypto.randomUUID();
    await db.insert(investmentTransactions).values({
      id: tx3Id,
      userId: testUserId,
      investmentAccountId: testAccountId,
      instrumentId: testDebtId,
      transactionType: 'SELL',
      transactionDate: new Date('2024-06-10T10:00:00Z'),
      quantity: '50',
      price: '250.00',
      grossAmount: '12500.00',
      netAmount: '12500.00',
      realizedPnl: '5000.00',
      fees: '0.00',
      taxes: '0.00',
    });

    // Year-end price: 200.00 -> Ending value = 150 * 200 = 30,000
    const debtPriceId = crypto.randomUUID();
    await db.insert(marketPrices).values({
      id: debtPriceId,
      instrumentId: testDebtId,
      price: '200.00',
      currency: 'INR',
      priceTimestamp: new Date('2024-12-31T15:30:00Z'),
      source: 'MANUAL',
    });

    try {
      const debtResult = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(testUserId, {
        year: 2024,
        accountId: testAccountId,
        assetClass: 'Debt',
      });

      assert.equal(debtResult.categories.length, 1);
      const debtCat = debtResult.categories[0];
      assert.equal(debtCat.contributions, '30000.00');
      assert.equal(debtCat.withdrawals, '12500.00');
      assert.equal(debtCat.endingCostBasis, '22500.00');
      assert.equal(debtCat.realizedPnl, '5000.00');
      assert.equal(debtCat.yearEndValue, '30000.00');
      // Net gain = V1 (30000) - V0 (0) - netCashFlow (30000 - 12500 = 17500) = 12500
      assert.equal(debtCat.profitLoss, '12500.00');
    } finally {
      await db.delete(marketPrices).where(eq(marketPrices.id, debtPriceId));
      await db.delete(investmentTransactions).where(eq(investmentTransactions.id, tx3Id));
      await db.delete(investmentTransactions).where(eq(investmentTransactions.id, tx2Id));
      await db.delete(investmentTransactions).where(eq(investmentTransactions.id, tx1Id));
      await db.delete(investmentInstruments).where(eq(investmentInstruments.id, testDebtId));
    }
  });

  it('includes dividends in profit/loss without inflating cost basis or external capital', async () => {
    const divTxId = crypto.randomUUID();
    await db.insert(investmentTransactions).values({
      id: divTxId,
      userId: testUserId,
      investmentAccountId: testAccountId,
      instrumentId: testEquityId,
      transactionType: 'DIVIDEND',
      transactionDate: new Date('2024-08-15T10:00:00Z'),
      quantity: '0',
      price: '0.00',
      grossAmount: '1000.00',
      netAmount: '1000.00',
      fees: '0.00',
      taxes: '0.00',
    });

    try {
      const divResult = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(testUserId, {
        year: 2024,
        accountId: testAccountId,
        assetClass: 'Equity',
      });

      const eqCat = divResult.categories.find((c) => c.assetClass === 'Equity');
      assert.ok(eqCat);
      assert.equal(eqCat.dividendIncome, '1000.00');
      // Ending cost basis must NOT be inflated by dividend
      assert.equal(eqCat.endingCostBasis, '20000.00');
      // Contributions must NOT include dividend
      assert.equal(eqCat.contributions, '20000.00');
      // Net gain = V1 (25000) - V0 (0) - NetCashFlow (20000) + Dividend (1000) = 6000
      assert.equal(eqCat.profitLoss, '6000.00');
    } finally {
      await db.delete(investmentTransactions).where(eq(investmentTransactions.id, divTxId));
    }
  });
});

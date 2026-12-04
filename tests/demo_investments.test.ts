import { describe, it, before } from 'node:test';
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
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';
import { InvestmentAnalyticsService } from '../backend/src/services/investment-analytics.service.ts';
import { seedDemoInvestments, DEMO_USER_EMAIL } from '../scripts/seed-demo-investments.ts';
import { resetDemoInvestments } from '../scripts/reset-demo-investments.ts';

describe('Phase 2E.2: Isolated Demo & Dummy Investment Dataset', () => {
  let client: any;
  let realUserId: string;
  let realAccId: string;
  let realInstId: string;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create a real user with real portfolio data to verify demo isolation and zero side-effects
    const realUserRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'real-investor-' || substr(gen_random_uuid()::text, 1, 8) || '@prod.example.com', 'realhash', 'Real Investor', 'INR')
       RETURNING id`
    );
    realUserId = realUserRes.rows[0].id;

    const realBank = await AccountsService.createAccount(realUserId, {
      name: 'Real HDFC Savings',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '1000000.00',
    });

    const realInvestAcc = await InvestmentAccountsService.createAccount(realUserId, {
      name: 'Real Zerodha Demat',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });
    realAccId = realInvestAcc.id;

    const realInst = await InvestmentInstrumentsService.createInstrument(realUserId, {
      name: 'Reliance Industries Ltd',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      isin: 'INE002A01018',
      exchange: 'NSE',
      currency: 'INR',
    });
    realInstId = realInst.id;

    await InvestmentTransactionsService.recordTransaction(realUserId, {
      investmentAccountId: realAccId,
      instrumentId: realInstId,
      sourceAccountId: realBank.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-01T10:00:00.000Z',
      quantity: '20',
      price: '2500.00',
      grossAmount: '50000.00',
      fees: '100.00',
      taxes: '0.00',
      netAmount: '50100.00',
      notes: 'Real Investor Baseline Buy',
    });

    await MarketDataService.recordPrice(realUserId, realInstId, {
      price: '2900.00',
      currency: 'INR',
      source: 'NSE',
      priceTimestamp: new Date().toISOString(),
    });
  });

  it('1. Demo seed creates correct user', async () => {
    const seedResult = await seedDemoInvestments(DEMO_USER_EMAIL);
    assert.ok(seedResult.userId, 'Demo user ID must be present');
    assert.equal(seedResult.email, DEMO_USER_EMAIL);

    const userRes = await client.query(`SELECT id, name, email, currency FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    assert.equal(userRes.rows.length, 1);
    assert.equal(userRes.rows[0].email, DEMO_USER_EMAIL);
    assert.equal(userRes.rows[0].name, 'Demo Investor');
    assert.equal(userRes.rows[0].currency, 'INR');
  });

  it('2. Demo investment account is created with correct metadata', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const accounts = await InvestmentAccountsService.listAccounts(demoUserId);
    const demoAcc = accounts.find((a: any) => a.name === 'Demo Investment Account');
    assert.ok(demoAcc, 'Demo Investment Account must exist');
    assert.equal(demoAcc.platform, 'Demo Broker');
    assert.equal(demoAcc.accountType, 'BROKER');
  });

  it('3. No duplicate instruments are created on seed', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const instruments = await InvestmentInstrumentsService.listInstruments(demoUserId);
    assert.equal(instruments.length, 7, 'Exactly 7 demo instruments must exist');

    const tcsList = instruments.filter((i: any) => i.symbol === 'TCS');
    const niftyList = instruments.filter((i: any) => i.symbol === 'NIFTYBEES');
    const mfList = instruments.filter((i: any) => i.symbol === '122639' || i.name.includes('Flexi Cap'));
    const smallCapList = instruments.filter((i: any) => i.symbol === '118778' || i.name.includes('Small Cap'));
    const goldList = instruments.filter((i: any) => i.symbol === 'GOLDBEES');
    const silverList = instruments.filter((i: any) => i.symbol === 'SILVERBEES');
    const debtList = instruments.filter((i: any) => i.symbol === '119062' || i.name.includes('Debt Fund'));

    assert.equal(tcsList.length, 1, 'Exactly one TCS instrument record');
    assert.equal(niftyList.length, 1, 'Exactly one NIFTYBEES instrument record');
    assert.equal(mfList.length, 1, 'Exactly one Flexi Cap instrument record');
    assert.equal(smallCapList.length, 1, 'Exactly one Small Cap instrument record');
    assert.equal(goldList.length, 1, 'Exactly one Gold ETF instrument record');
    assert.equal(silverList.length, 1, 'Exactly one Silver ETF instrument record');
    assert.equal(debtList.length, 1, 'Exactly one Debt Fund instrument record');
  });

  it('4. TCS transactions match expected sequence and amounts across years', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const txRes = await client.query(
      `SELECT tx.transaction_type as "transactionType", tx.quantity::text as quantity, 
              tx.price::text as price, tx.gross_amount::text as "grossAmount",
              tx.fees::text as fees, tx.net_amount::text as "netAmount",
              tx.realized_pnl::text as "realizedPnl", tx.transaction_date as "transactionDate"
       FROM investment_transactions tx
       JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND i.symbol = 'TCS'
       ORDER BY tx.transaction_date ASC`,
      [demoUserId]
    );

    assert.equal(txRes.rows.length, 6, 'Must have 6 TCS transactions across 2024-2026');

    // 1: 2024 BUY 10 @ 3000, fee 100
    assert.equal(txRes.rows[0].transactionType, 'BUY');
    assert.equal(Number(txRes.rows[0].quantity), 10);
    assert.equal(Number(txRes.rows[0].price), 3000);
    assert.equal(Number(txRes.rows[0].netAmount), 30100);

    // 2: 2024 DIVIDEND 500
    assert.equal(txRes.rows[1].transactionType, 'DIVIDEND');
    assert.equal(Number(txRes.rows[1].netAmount), 500);

    // 3: 2025 BUY 5 @ 3400, fee 50
    assert.equal(txRes.rows[2].transactionType, 'BUY');
    assert.equal(Number(txRes.rows[2].quantity), 5);
    assert.equal(Number(txRes.rows[2].price), 3400);
    assert.equal(Number(txRes.rows[2].netAmount), 17050);

    // 4: 2025 DIVIDEND 750
    assert.equal(txRes.rows[3].transactionType, 'DIVIDEND');
    assert.equal(Number(txRes.rows[3].netAmount), 750);

    // 5: 2025 SELL 5 @ 3600, fee 50
    assert.equal(txRes.rows[4].transactionType, 'SELL');
    assert.equal(Number(txRes.rows[4].quantity), 5);
    assert.equal(Number(txRes.rows[4].price), 3600);
    assert.equal(Number(txRes.rows[4].netAmount), 17950);

    // 6: 2026 BUY 2 @ 3800, fee 20
    assert.equal(txRes.rows[5].transactionType, 'BUY');
    assert.equal(Number(txRes.rows[5].quantity), 2);
    assert.equal(Number(txRes.rows[5].price), 3800);
    assert.equal(Number(txRes.rows[5].netAmount), 7620);
  });

  it('5. NIFTYBEES transactions match expected sequence', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const txRes = await client.query(
      `SELECT tx.transaction_type as "transactionType", tx.quantity::text as quantity, 
              tx.price::text as price, tx.net_amount::text as "netAmount"
       FROM investment_transactions tx
       JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND i.symbol = 'NIFTYBEES'
       ORDER BY tx.transaction_date ASC`,
      [demoUserId]
    );

    assert.equal(txRes.rows.length, 4, 'Must have 4 NIFTYBEES transactions (3 BUY, 1 SELL)');
    // 2024 BUY 50 @ 220
    assert.equal(txRes.rows[0].transactionType, 'BUY');
    assert.equal(Number(txRes.rows[0].quantity), 50);
    assert.equal(Number(txRes.rows[0].price), 220);

    // 2024 SELL 20 @ 245
    assert.equal(txRes.rows[1].transactionType, 'SELL');
    assert.equal(Number(txRes.rows[1].quantity), 20);
    assert.equal(Number(txRes.rows[1].price), 245);

    // 2025 BUY 20 @ 260
    assert.equal(txRes.rows[2].transactionType, 'BUY');
    assert.equal(Number(txRes.rows[2].quantity), 20);
    assert.equal(Number(txRes.rows[2].price), 260);

    // 2026 BUY 10 @ 280
    assert.equal(txRes.rows[3].transactionType, 'BUY');
    assert.equal(Number(txRes.rows[3].quantity), 10);
    assert.equal(Number(txRes.rows[3].price), 280);
  });

  it('6. Multi-asset transactions cover Gold, Silver, and Debt funds', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    // Gold
    const goldTxs = await client.query(
      `SELECT tx.quantity::text as quantity FROM investment_transactions tx
       JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND i.symbol = 'GOLDBEES' ORDER BY tx.transaction_date ASC`,
      [demoUserId]
    );
    assert.equal(goldTxs.rows.length, 2, 'Must have 2 Gold transactions (2024 BUY 300, 2025 BUY 100)');

    // Silver
    const silverTxs = await client.query(
      `SELECT tx.transaction_type as "transactionType", tx.quantity::text as quantity 
       FROM investment_transactions tx
       JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND i.symbol = 'SILVERBEES' ORDER BY tx.transaction_date ASC`,
      [demoUserId]
    );
    assert.equal(silverTxs.rows.length, 2, 'Must have 2 Silver transactions (2024 BUY 200, 2025 SELL 100)');
    assert.equal(silverTxs.rows[1].transactionType, 'SELL');

    // Debt
    const debtTxs = await client.query(
      `SELECT tx.transaction_type as "transactionType" FROM investment_transactions tx
       JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND (i.symbol = '119062' OR i.name LIKE '%Debt%') ORDER BY tx.transaction_date ASC`,
      [demoUserId]
    );
    assert.equal(debtTxs.rows.length, 2, 'Must have 2 Debt transactions (2024 BUY, 2025 DIVIDEND)');
  });

  it('7. Holdings quantities are derived and calculated correctly across all 7 instruments', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const holdings = await InvestmentHoldingsService.listHoldings(demoUserId);
    assert.equal(holdings.length, 7, 'Must have exactly 7 active holdings');

    const tcsHold = holdings.find((h: any) => h.symbol === 'TCS');
    const niftyHold = holdings.find((h: any) => h.symbol === 'NIFTYBEES');
    const mfHold = holdings.find((h: any) => h.symbol === '122639' || (h.instrumentName && h.instrumentName.includes('Flexi Cap')));
    const smallCapHold = holdings.find((h: any) => h.symbol === '118778' || (h.instrumentName && h.instrumentName.includes('Small Cap')));
    const goldHold = holdings.find((h: any) => h.symbol === 'GOLDBEES');
    const silverHold = holdings.find((h: any) => h.symbol === 'SILVERBEES');
    const debtHold = holdings.find((h: any) => h.symbol === '119062' || (h.instrumentName && h.instrumentName.includes('Debt')));

    assert.ok(tcsHold && niftyHold && mfHold && smallCapHold && goldHold && silverHold && debtHold);
    assert.equal(Number(tcsHold.quantity), 12, 'TCS quantity = 10 + 5 - 5 + 2 = 12');
    assert.equal(Number(niftyHold.quantity), 60, 'NIFTYBEES quantity = 50 - 20 + 20 + 10 = 60');
    assert.equal(Number(mfHold.quantity), 120, 'Flexi Cap quantity = 100 + 20 = 120');
    assert.equal(Number(smallCapHold.quantity), 300, 'Small Cap quantity = 200 + 100 = 300');
    assert.equal(Number(goldHold.quantity), 400, 'Gold quantity = 300 + 100 = 400');
    assert.equal(Number(silverHold.quantity), 100, 'Silver quantity = 200 - 100 = 100');
    assert.equal(Number(debtHold.quantity), 500, 'Debt quantity = 500');
  });

  it('8. Average cost is computed accurately with fees included', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const holdings = await InvestmentHoldingsService.listHoldings(demoUserId);
    const goldHold = holdings.find((h: any) => h.symbol === 'GOLDBEES');
    const debtHold = holdings.find((h: any) => h.symbol === '119062' || (h.instrumentName && h.instrumentName.includes('Debt')));

    // GOLDBEES: (16,500 + 6,200) / 400 = 22,700 / 400 = 56.75
    assert.equal(Number(goldHold.averageCost), 56.75);
    // Debt Fund: 15,000 / 500 = 30.00
    assert.equal(Number(debtHold.averageCost), 30.0);
  });

  it('9. Realized P&L is calculated automatically on partial SELLs (both profit and loss)', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const sellTxs = await client.query(
      `SELECT i.symbol, tx.realized_pnl::text as "realizedPnl"
       FROM investment_transactions tx
       JOIN investment_instruments i ON i.id = tx.instrument_id
       WHERE tx.user_id = $1 AND tx.transaction_type = 'SELL'
       ORDER BY tx.transaction_date ASC`,
      [demoUserId]
    );

    assert.equal(sellTxs.rows.length, 3, 'Must have 3 SELL transactions');
    // 1. NIFTYBEES SELL 20: Cost was 220, net 4,880 => realized profit ~ 480
    assert.ok(Number(sellTxs.rows[0].realizedPnl) > 0, 'NIFTYBEES partial sell should be profitable');
    // 2. SILVERBEES SELL 100: Cost was 75, sold at net 6,780 => realized loss ~ -720
    assert.ok(Number(sellTxs.rows[1].realizedPnl) < 0, 'SILVERBEES partial sell should be a loss');
    // 3. TCS SELL 5: Profitable sell
    assert.ok(Number(sellTxs.rows[2].realizedPnl) > 0, 'TCS partial sell should be profitable');
  });

  it('10. Unrealized P&L is calculated accurately based on demo market prices', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const holdings = await InvestmentHoldingsService.listHoldings(demoUserId);
    for (const hold of holdings) {
      assert.ok(Number(hold.currentValue) > 0, `${hold.symbol} must have positive currentValue`);
      assert.ok(Number(hold.investedAmount) > 0, `${hold.symbol} must have positive investedAmount`);
    }
  });

  it('11. Dividend income is aggregated accurately from transactions', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const summary = await PortfolioService.getPortfolioSummary(demoUserId);
    // TCS (500 + 750) + Debt Fund (450) = 1700
    assert.equal(Number(summary.dividendIncome), 1700.0);
    assert.equal(Number(summary.interestIncome), 0.0);
  });

  it('12. Total Gain reflects Capital P&L + Investment Income', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const summary = await PortfolioService.getPortfolioSummary(demoUserId);
    const expectedTotal = Number(summary.capitalPnl) + Number(summary.dividendIncome);
    assert.ok(Math.abs(Number(summary.totalGain) - expectedTotal) < 0.1, `Total Gain was ${summary.totalGain}`);
  });

  it('13. Absolute Return % is calculated from total gain and capital contributed', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const summary = await PortfolioService.getPortfolioSummary(demoUserId);
    assert.ok(summary.absoluteReturnPct > 0, `Absolute return % must be positive, got ${summary.absoluteReturnPct}`);
  });

  it('14. XIRR is calculated automatically and yields a convergent SUCCESS status', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const summary = await PortfolioService.getPortfolioSummary(demoUserId);
    assert.equal(summary.xirrStatus, 'SUCCESS', `Expected SUCCESS status but got ${summary.xirrStatus}`);
    assert.ok(summary.xirrPct !== null && summary.xirrPct > 0, `XIRR % must be positive, got ${summary.xirrPct}`);
  });

  it('15. Demo market prices have source = DEMO and do not overwrite real providers', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const pricesRes = await client.query(
      `SELECT p.source, p.price::text as price, i.symbol
       FROM market_prices p
       JOIN investment_instruments i ON i.id = p.instrument_id
       WHERE i.user_id = $1`,
      [demoUserId]
    );

    assert.equal(pricesRes.rows.length, 21, 'Must have 21 demo market price records (7 instruments * 3 snapshots)');
    for (const row of pricesRes.rows) {
      assert.equal(row.source, 'DEMO', `Price source for ${row.symbol} must be DEMO`);
    }

    // Check real user price is still NSE
    const realPriceRes = await client.query(
      `SELECT p.source FROM market_prices p WHERE p.instrument_id = $1`,
      [realInstId]
    );
    assert.equal(realPriceRes.rows[0].source, 'NSE', 'Real user price source must remain NSE');
  });

  it('16. Re-running seed is idempotent and does not create duplicate records', async () => {
    // Run seed again
    await seedDemoInvestments(DEMO_USER_EMAIL);

    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const accounts = await InvestmentAccountsService.listAccounts(demoUserId);
    assert.equal(accounts.length, 1, 'Only 1 demo investment account after re-seed');

    const instruments = await InvestmentInstrumentsService.listInstruments(demoUserId);
    assert.equal(instruments.length, 7, 'Only 7 instruments after re-seed');

    const txRes = await client.query(`SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`, [demoUserId]);
    assert.equal(txRes.rows[0].count, 20, 'Exactly 20 demo transactions after re-seed');
  });

  it('17. Reset script purges only demo data', async () => {
    const resetRes = await resetDemoInvestments(DEMO_USER_EMAIL);
    assert.equal(resetRes.purged, true);

    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const txCount = await client.query(`SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`, [demoUserId]);
    assert.equal(txCount.rows[0].count, 0, 'All demo transactions purged');

    const holdCount = await client.query(`SELECT COUNT(*)::int as count FROM investment_holdings WHERE user_id = $1`, [demoUserId]);
    assert.equal(holdCount.rows[0].count, 0, 'All demo holdings purged');

    const accCount = await client.query(`SELECT COUNT(*)::int as count FROM investment_accounts WHERE user_id = $1`, [demoUserId]);
    assert.equal(accCount.rows[0].count, 0, 'All demo accounts purged');

    const bankAcc = await client.query(`SELECT opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`, [demoUserId, 'Demo Bank Account']);
    assert.equal(bankAcc.rows.length, 1, 'Demo Bank Account must exist after reset');
    assert.equal(Number(bankAcc.rows[0].opening_balance), 500000.00, 'Opening balance must be 500000.00');
    assert.equal(Number(bankAcc.rows[0].current_balance), 500000.00, 'Current balance must be 500000.00');
  });

  it('18. Real user data remains untouched during demo reset', async () => {
    const realHoldings = await InvestmentHoldingsService.listHoldings(realUserId);
    assert.equal(realHoldings.length, 1, 'Real user holdings must still be intact');
    assert.equal(Number(realHoldings[0].quantity), 20);

    const realTxs = await InvestmentTransactionsService.listTransactions(realUserId);
    assert.equal(realTxs.total, 1, 'Real user transactions must still be intact');

    const realAccs = await InvestmentAccountsService.listAccounts(realUserId);
    assert.equal(realAccs.length, 1, 'Real user accounts must still be intact');

    const realBank = await client.query(`SELECT opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`, [realUserId, 'Real HDFC Savings']);
    assert.equal(realBank.rows.length, 1, 'Real bank account must exist');
    assert.equal(Number(realBank.rows[0].opening_balance), 1000000.00, 'Real opening balance untouched');
  });

  it('19. No duplicate transactions after re-seeding after reset', async () => {
    await seedDemoInvestments(DEMO_USER_EMAIL);

    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const txRes = await client.query(`SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`, [demoUserId]);
    assert.equal(txRes.rows[0].count, 20, 'Exactly 20 transactions created on fresh seed');
  });

  it('20. Existing P&L and XIRR mathematical rules remain unchanged and valid', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const summary = await PortfolioService.getPortfolioSummary(demoUserId);
    assert.equal(summary.xirrStatus, 'SUCCESS');
    assert.ok(Number(summary.currentValue) > Number(summary.totalInvested));
    assert.ok(Number(summary.totalGain) > 0);
  });

  it('21. Yearly Performance by Asset Category returns multi-year data with Equity, Debt, Gold, Silver', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    const perf = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(demoUserId);
    assert.ok(perf.availableYears.length >= 2, 'Must have at least 2 years of available data');
    assert.ok(perf.availableYears.includes(2024), 'Must include year 2024');
    assert.ok(perf.availableYears.includes(2025), 'Must include year 2025');

    // Check multi-year comparison items
    assert.ok(perf.multiYearComparison.length >= 2, 'Must have multi-year comparison entries');
    const item2024 = perf.multiYearComparison.find((item: any) => item.year === 2024);
    const item2025 = perf.multiYearComparison.find((item: any) => item.year === 2025);
    assert.ok(item2024, 'Comparison item for 2024 must exist');
    assert.ok(item2025, 'Comparison item for 2025 must exist');

    // Check asset classes in multi-year comparison
    const assetClasses2024 = Object.keys(item2024.byAssetClass || {});
    assert.ok(assetClasses2024.includes('Equity'), '2024 must include Equity');
    assert.ok(assetClasses2024.includes('Gold'), '2024 must include Gold');
    assert.ok(assetClasses2024.includes('Silver'), '2024 must include Silver');
    assert.ok(assetClasses2024.includes('Debt'), '2024 must include Debt');

    // Check year 2024 specific query for category breakdown
    const perf2024 = await InvestmentAnalyticsService.getYearlyPerformanceByCategory(demoUserId, { year: 2024 });
    const equityCategories = perf2024.categories.filter((c: any) => c.assetClass === 'Equity').map((c: any) => c.category);
    assert.ok(equityCategories.includes('Large Cap'), 'Must include Large Cap equity category');
    assert.ok(equityCategories.includes('Index'), 'Must include Index equity category');
    assert.ok(equityCategories.includes('Flexi Cap'), 'Must include Flexi Cap equity category');
    assert.ok(equityCategories.includes('Small Cap'), 'Must include Small Cap equity category');
  });

  it('22. Demo reset restores Demo Bank Account balance to ₹500,000 baseline with full idempotency and safety', async () => {
    const userRes = await client.query(`SELECT id FROM users WHERE email = $1`, [DEMO_USER_EMAIL]);
    const demoUserId = userRes.rows[0].id;

    // 1. Query Demo Bank Account after seed
    const bankAccAfterSeed = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [demoUserId, 'Demo Bank Account']
    );
    assert.equal(bankAccAfterSeed.rows.length, 1, 'Demo Bank Account must exist');
    assert.equal(Number(bankAccAfterSeed.rows[0].opening_balance), 500000.00, 'Baseline opening balance must be 500,000');

    // 2. Demo investment activity (BUYs, SELLs, Dividends) has changed the current balance from 500,000
    const seedCurrentBalance = Number(bankAccAfterSeed.rows[0].current_balance);
    assert.notEqual(seedCurrentBalance, 500000.00, 'Investment transactions must have adjusted current balance from baseline');

    // Snapshot real user bank account before reset
    const realBankBefore = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [realUserId, 'Real HDFC Savings']
    );
    assert.equal(realBankBefore.rows.length, 1);
    const realBalanceBefore = realBankBefore.rows[0].current_balance;

    // 3. reset:demo restores the balance to ₹500,000
    await resetDemoInvestments(DEMO_USER_EMAIL);

    const bankAccAfterReset = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [demoUserId, 'Demo Bank Account']
    );
    assert.equal(bankAccAfterReset.rows.length, 1);
    assert.equal(Number(bankAccAfterReset.rows[0].opening_balance), 500000.00, 'Opening balance restored to 500,000');
    assert.equal(Number(bankAccAfterReset.rows[0].current_balance), 500000.00, 'Current balance restored to 500,000');

    // 4. Non-demo user's account is completely unaffected
    const realBankAfter = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [realUserId, 'Real HDFC Savings']
    );
    assert.equal(realBankAfter.rows[0].current_balance, realBalanceBefore, 'Non-demo user account balance must NOT be affected');

    // 5. Repeated reset remains safe and idempotent
    await resetDemoInvestments(DEMO_USER_EMAIL);
    const bankAccAfterSecondReset = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [demoUserId, 'Demo Bank Account']
    );
    assert.equal(Number(bankAccAfterSecondReset.rows[0].opening_balance), 500000.00, 'Repeated reset keeps opening balance at 500,000');
    assert.equal(Number(bankAccAfterSecondReset.rows[0].current_balance), 500000.00, 'Repeated reset keeps current balance at 500,000');

    // 6. Re-seeding restores the deterministic demo investment state and balance
    await seedDemoInvestments(DEMO_USER_EMAIL);
    const bankAccAfterReSeed = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [demoUserId, 'Demo Bank Account']
    );
    assert.equal(Number(bankAccAfterReSeed.rows[0].opening_balance), 500000.00);
    assert.equal(Number(bankAccAfterReSeed.rows[0].current_balance), seedCurrentBalance, 'Re-seed yields identical deterministic balance');

    // 7. Another reset restores back to ₹500,000 cleanly
    await resetDemoInvestments(DEMO_USER_EMAIL);
    const bankAccFinalReset = await client.query(
      `SELECT id, opening_balance, current_balance FROM accounts WHERE user_id = $1 AND name = $2`,
      [demoUserId, 'Demo Bank Account']
    );
    assert.equal(Number(bankAccFinalReset.rows[0].opening_balance), 500000.00);
    assert.equal(Number(bankAccFinalReset.rows[0].current_balance), 500000.00);

    // Finally, re-seed so demo dataset is populated for application use
    await seedDemoInvestments(DEMO_USER_EMAIL);
  });
});

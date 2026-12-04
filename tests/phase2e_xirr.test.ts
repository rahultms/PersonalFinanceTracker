import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { calculateXirr, buildInvestmentXirrCashFlows, normalizeDateToUtcMidnight } from '../backend/src/utils/xirr.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';

describe('Phase 2E.2: Hardened Investment XIRR Engine & Integration Test Suite', () => {
  // ==========================================================================
  // 1. PURE ENGINE MATHEMATICAL & TIMING UNIT TESTS
  // ==========================================================================
  describe('1. Pure XIRR Algorithm & Timing Unit Tests', () => {
    it('1.1 Standard 1-Year Reference Case 1: -100k to +110k in 1 year = 10.00%', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2026-01-01', amount: 110000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.equal(res.xirrPct, 10.0);
    });

    it('1.2 Standard 1-Year Reference Case 2: -100k to +120k in 1 year = 20.00%', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2026-01-01', amount: 120000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.equal(res.xirrPct, 20.0);
    });

    it('1.3 Reference Case 3: Negative Return: -100k to +50k in 6 months (~ -75.0% p.a.)', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2025-07-01', amount: 50000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.ok(res.xirrPct < 0);
      assert.ok(res.xirrPct >= -77.0 && res.xirrPct <= -73.0);
    });

    it('1.4 Reference Case 4: Only negative cash flows returns null and INSUFFICIENT_CASH_FLOWS', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2025-06-01', amount: -50000 },
      ]);
      assert.equal(res.status, 'INSUFFICIENT_CASH_FLOWS');
      assert.equal(res.xirr, null);
      assert.equal(res.xirrPct, null);
    });

    it('1.5 Reference Case 5: Only positive cash flows returns null and INSUFFICIENT_CASH_FLOWS', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: 100000 },
        { date: '2025-06-01', amount: 50000 },
      ]);
      assert.equal(res.status, 'INSUFFICIENT_CASH_FLOWS');
      assert.equal(res.xirr, null);
      assert.equal(res.xirrPct, null);
    });

    it('1.6 Single Cash Flow returns INSUFFICIENT_CASH_FLOWS', () => {
      const res = calculateXirr([{ date: '2025-01-01', amount: -100000 }]);
      assert.equal(res.status, 'INSUFFICIENT_CASH_FLOWS');
      assert.equal(res.xirr, null);
      assert.equal(res.xirrPct, null);
    });

    it('1.7 Same-day Cash Flows return SAME_DAY_CASH_FLOWS', () => {
      const res = calculateXirr([
        { date: '2025-01-01T10:00:00Z', amount: -100000 },
        { date: '2025-01-01T15:30:00Z', amount: 110000 },
      ]);
      assert.equal(res.status, 'SAME_DAY_CASH_FLOWS');
      assert.equal(res.xirr, null);
      assert.equal(res.xirrPct, null);
    });

    it('1.8 1-Month Timing: -100k to +101k in 31 days (~ 12.4% - 12.6% p.a.)', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2025-02-01', amount: 101000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.ok(res.xirrPct >= 12.0 && res.xirrPct <= 13.0);
    });

    it('1.9 6-Month Timing: -100k to +105k in 181 days (~ 10.3% p.a.)', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2025-07-01', amount: 105000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.ok(res.xirrPct >= 10.0 && res.xirrPct <= 10.6);
    });

    it('1.10 3-Year Compounding: -100k to +133.1k in 3 years = 10.00%', () => {
      const res = calculateXirr([
        { date: '2022-01-01', amount: -100000 },
        { date: '2025-01-01', amount: 133100 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.ok(Math.abs(res.xirrPct - 10.0) < 0.05);
    });

    it('1.11 Long Holding Period: 10 years 10% compounding (-100k to +259.37k)', () => {
      const res = calculateXirr([
        { date: '2015-01-01', amount: -100000 },
        { date: '2025-01-01', amount: 259374.25 }, // (1.1)^10 * 100k
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.ok(Math.abs(res.xirrPct - 10.0) < 0.05);
    });

    it('1.12 Adaptive Bracketing: High Return 500% (-100k to +600k in 1 year)', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2026-01-01', amount: 600000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.equal(res.xirrPct, 500.0);
    });

    it('1.13 Severe Loss -90.00% (-100k to +10k in 1 year)', () => {
      const res = calculateXirr([
        { date: '2025-01-01', amount: -100000 },
        { date: '2026-01-01', amount: 10000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.equal(res.xirrPct, -90.0);
    });

    it('1.14 Irregular Cash Flow Dates with Multiple Staggered Inflows', () => {
      const res = calculateXirr([
        { date: '2024-01-15', amount: -100000 },
        { date: '2024-04-20', amount: -50000 },
        { date: '2024-09-10', amount: 30000 },
        { date: '2025-01-15', amount: 140000 },
      ]);
      assert.equal(res.status, 'SUCCESS');
      assert.ok(res.xirrPct !== null);
      assert.ok(res.xirrPct > 10.0 && res.xirrPct < 25.0);
    });

    it('1.15 Date Normalization prevents Timezone Offsets from altering date', () => {
      const ts1 = normalizeDateToUtcMidnight('2025-01-01');
      const ts2 = normalizeDateToUtcMidnight('2025-01-01T23:59:59+05:30');
      const ts3 = normalizeDateToUtcMidnight('2025-01-01T00:00:00Z');
      assert.equal(ts1, ts3);
      // Explicit YYYY-MM-DD string produces clean UTC midnight
      const d = new Date(ts1);
      assert.equal(d.getUTCFullYear(), 2025);
      assert.equal(d.getUTCMonth(), 0);
      assert.equal(d.getUTCDate(), 1);
    });
  });

  // ==========================================================================
  // 2. FEE DOUBLE-COUNTING & CASH FLOW BUILDER UNIT TESTS
  // ==========================================================================
  describe('2. Canonical Fee Double-Counting & Cash Flow Builder Tests', () => {
    it('2.1 Scenario A: BUY ₹100,000 with embedded ₹100 fee in net_amount = ₹100,100 creates ONE -₹100,100 cash flow', () => {
      const flows = buildInvestmentXirrCashFlows({
        transactions: [
          {
            transactionType: 'BUY',
            transactionDate: '2025-01-01',
            grossAmount: '100000.00',
            fees: '100.00',
            taxes: '0',
            netAmount: '100100.00', // netAmount already includes fee
          },
        ],
        terminalValuation: '110000.00',
        evaluationDate: '2026-01-01',
      });

      // Must have exactly 2 flows: 1 BUY outflow and 1 terminal valuation
      assert.equal(flows.length, 2);
      assert.equal(flows[0].amount, -100100);
      assert.equal(flows[1].amount, 110000);

      // Fee is NOT added as a second separate cash flow
      const separateFeeFlows = flows.filter((f) => f.amount === -100);
      assert.equal(separateFeeFlows.length, 0);
    });

    it('2.2 Scenario B: BUY ₹100,000 and separate standalone FEE ₹100 creates TWO distinct outflows (-100,000 and -100)', () => {
      const flows = buildInvestmentXirrCashFlows({
        transactions: [
          {
            transactionType: 'BUY',
            transactionDate: '2025-01-01',
            grossAmount: '100000.00',
            fees: '0',
            taxes: '0',
            netAmount: '100000.00',
          },
          {
            transactionType: 'FEE',
            transactionDate: '2025-03-01',
            grossAmount: '100.00',
            fees: '0',
            taxes: '0',
            netAmount: '100.00',
          },
        ],
        terminalValuation: '110000.00',
        evaluationDate: '2026-01-01',
      });

      assert.equal(flows.length, 3);
      assert.equal(flows[0].amount, -100000);
      assert.equal(flows[1].amount, -100);
      assert.equal(flows[2].amount, 110000);
    });

    it('2.3 Scenario C: SELL ₹100,000 with deducted fee ₹100 yields single net inflow of +₹99,900', () => {
      const flows = buildInvestmentXirrCashFlows({
        transactions: [
          {
            transactionType: 'BUY',
            transactionDate: '2025-01-01',
            netAmount: '90000.00',
          },
          {
            transactionType: 'SELL',
            transactionDate: '2026-01-01',
            grossAmount: '100000.00',
            fees: '100.00',
            taxes: '0',
            netAmount: '99900.00', // netAmount reflects deducted fee
          },
        ],
        terminalValuation: 0, // Fully liquidated position
      });

      assert.equal(flows.length, 2);
      assert.equal(flows[0].amount, -90000);
      assert.equal(flows[1].amount, 99900);
    });

    it('2.4 Fully liquidated position does NOT add terminal valuation flow', () => {
      const flows = buildInvestmentXirrCashFlows({
        transactions: [
          { transactionType: 'BUY', transactionDate: '2025-01-01', netAmount: '50000.00' },
          { transactionType: 'SELL', transactionDate: '2026-01-01', netAmount: '60000.00' },
        ],
        terminalValuation: 0,
      });

      assert.equal(flows.length, 2);
    });

    it('2.5 Embedded fee in BUY is counted exactly once and genuinely distinct standalone fees are NOT falsely deduplicated', () => {
      // 1. BUY ₹50,000 + ₹75 fee (netAmount = ₹50,075)
      // 2. Separate Q1 AMC Fee ₹150 on 2025-03-31
      // 3. Separate Q2 AMC Fee ₹150 on 2025-06-30 (distinct fee event, same amount)
      const flows = buildInvestmentXirrCashFlows({
        transactions: [
          {
            transactionType: 'BUY',
            transactionDate: '2025-01-01',
            grossAmount: '50000.00',
            fees: '75.00',
            netAmount: '50075.00',
          },
          {
            transactionType: 'FEE',
            transactionDate: '2025-03-31',
            grossAmount: '150.00',
            netAmount: '150.00',
          },
          {
            transactionType: 'FEE',
            transactionDate: '2025-06-30',
            grossAmount: '150.00',
            netAmount: '150.00',
          },
        ],
        terminalValuation: '60000.00',
        evaluationDate: '2026-01-01',
      });

      // Total flows: 1 BUY outflow (-50075), 2 distinct standalone FEE outflows (-150, -150), 1 terminal valuation (+60000)
      assert.equal(flows.length, 4);
      assert.equal(flows[0].amount, -50075);
      assert.equal(flows[1].amount, -150);
      assert.equal(flows[2].amount, -150);
      assert.equal(flows[3].amount, 60000);

      // Embedded ₹75 fee is NOT added as a separate cash flow
      const embeddedFeeDups = flows.filter((f) => f.amount === -75);
      assert.equal(embeddedFeeDups.length, 0);

      // The two distinct AMC fees are preserved without fuzzy removal
      const standaloneFeeFlows = flows.filter((f) => f.amount === -150);
      assert.equal(standaloneFeeFlows.length, 2);
    });
  });

  // ==========================================================================
  // 3. END-TO-END DATABASE INTEGRATION & REVERSAL TESTS
  // ==========================================================================
  describe('3. End-to-End Investment XIRR Database Integration & Reversals', () => {
    let client: any;
    let userId1: string;
    let userId2: string;
    let bankAccount1: any;
    let invAccount1A: any;
    let invAccount1B: any;
    let tcsInstrument: any;
    let infyInstrument: any;

    before(async () => {
      await runMigrations();
      client = await getRawPgClient();

      // Create primary test user
      const userRes1 = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'xirr-user1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'XIRR Tester 1', 'INR')
         RETURNING id`
      );
      userId1 = userRes1.rows[0].id;

      // Create second test user for isolation checks
      const userRes2 = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'xirr-user2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'XIRR Tester 2', 'INR')
         RETURNING id`
      );
      userId2 = userRes2.rows[0].id;

      bankAccount1 = await AccountsService.createAccount(userId1, {
        name: 'HDFC Main Bank',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '1000000.00',
      });

      invAccount1A = await InvestmentAccountsService.createAccount(userId1, {
        name: 'Zerodha Account A',
        platform: 'Zerodha',
        accountType: 'BROKER',
        currency: 'INR',
      });

      invAccount1B = await InvestmentAccountsService.createAccount(userId1, {
        name: 'Groww Account B',
        platform: 'Groww',
        accountType: 'MUTUAL_FUND',
        currency: 'INR',
      });

      tcsInstrument = await InvestmentInstrumentsService.createInstrument(userId1, {
        name: 'Tata Consultancy Services',
        instrumentType: 'STOCK',
        symbol: 'TCS',
        exchange: 'NSE',
        currency: 'INR',
      });

      infyInstrument = await InvestmentInstrumentsService.createInstrument(userId1, {
        name: 'Infosys Limited',
        instrumentType: 'STOCK',
        symbol: 'INFY',
        exchange: 'NSE',
        currency: 'INR',
      });
    });

    it('3.1 BUY Stock in Account A with Dividend and Open Holding Valuation', async () => {
      // BUY 100 TCS @ 1,000 on 2024-01-01
      const buyTx = await InvestmentTransactionsService.recordTransaction(userId1, {
        investmentAccountId: invAccount1A.id,
        instrumentId: tcsInstrument.id,
        sourceAccountId: bankAccount1.id,
        transactionType: 'BUY',
        transactionDate: '2024-01-01',
        quantity: '100',
        price: '1000.00',
        fees: '100.00',
        taxes: '50.00',
      });
      assert.ok(buyTx.id);

      // DIVIDEND payout +5,000 on 2024-07-01
      const divTx = await InvestmentTransactionsService.recordTransaction(userId1, {
        investmentAccountId: invAccount1A.id,
        instrumentId: tcsInstrument.id,
        sourceAccountId: bankAccount1.id,
        transactionType: 'DIVIDEND',
        transactionDate: '2024-07-01',
        quantity: '0',
        price: '0',
        grossAmount: '5000.00',
        fees: '0',
        taxes: '0',
      });
      assert.ok(divTx.id);

      // Update Holding Valuation (current price 1,200)
      const holdings = await InvestmentHoldingsService.listHoldings(userId1, {
        investmentAccountId: invAccount1A.id,
      });
      assert.equal(holdings.length, 1);
      await InvestmentHoldingsService.updateHoldingValuation(userId1, holdings[0].id, '1200.00');

      const accSummary = await PortfolioService.getAccountSummary(userId1, invAccount1A.id);
      assert.equal(accSummary.dividendIncome, '5000.00');
      assert.equal(accSummary.xirrStatus, 'SUCCESS');
      assert.ok(accSummary.xirrPct !== null && accSummary.xirrPct > 0);

      const portSummary = await PortfolioService.getPortfolioSummary(userId1);
      assert.equal(portSummary.dividendIncome, '5000.00');
      assert.equal(portSummary.xirrStatus, 'SUCCESS');
      assert.ok(portSummary.xirrPct !== null && portSummary.xirrPct > 0);
    });

    it('3.2 Partial SELL and Realized Cash Flow in XIRR', async () => {
      // SELL 50 TCS @ 1,300 on 2024-10-01
      const sellTx = await InvestmentTransactionsService.recordTransaction(userId1, {
        investmentAccountId: invAccount1A.id,
        instrumentId: tcsInstrument.id,
        sourceAccountId: bankAccount1.id,
        transactionType: 'SELL',
        transactionDate: '2024-10-01',
        quantity: '50',
        price: '1300.00',
        fees: '50.00',
        taxes: '25.00',
      });
      assert.ok(sellTx.id);
      assert.ok(parseFloat(sellTx.realizedPnl || '0') > 0);

      const accSummary = await PortfolioService.getAccountSummary(userId1, invAccount1A.id);
      assert.ok(parseFloat(accSummary.realizedPnl) > 0);
      assert.equal(accSummary.xirrStatus, 'SUCCESS');
      assert.ok(accSummary.xirrPct !== null);
    });

    it('3.3 Multi-Account Isolation: Account A & Account B calculate XIRR independently', async () => {
      // Buy 50 INFY in Account B on 2024-03-01 @ 1,500
      await InvestmentTransactionsService.recordTransaction(userId1, {
        investmentAccountId: invAccount1B.id,
        instrumentId: infyInstrument.id,
        sourceAccountId: bankAccount1.id,
        transactionType: 'BUY',
        transactionDate: '2024-03-01',
        quantity: '50',
        price: '1500.00',
        fees: '50.00',
        taxes: '20.00',
      });

      const bHoldings = await InvestmentHoldingsService.listHoldings(userId1, {
        investmentAccountId: invAccount1B.id,
      });
      assert.equal(bHoldings.length, 1);
      await InvestmentHoldingsService.updateHoldingValuation(userId1, bHoldings[0].id, '1600.00');

      const accASummary = await PortfolioService.getAccountSummary(userId1, invAccount1A.id);
      const accBSummary = await PortfolioService.getAccountSummary(userId1, invAccount1B.id);

      assert.notEqual(accASummary.totalInvested, accBSummary.totalInvested);
      assert.equal(accBSummary.dividendIncome, '0.00');
      assert.equal(accBSummary.xirrStatus, 'SUCCESS');

      // Combined portfolio
      const portSummary = await PortfolioService.getPortfolioSummary(userId1);
      assert.equal(portSummary.accountsCount, 2);
      assert.equal(portSummary.holdingsCount, 2);
      assert.equal(portSummary.xirrStatus, 'SUCCESS');
    });

    it('3.4 Complete Liquidation: When all positions sold, terminal valuation is 0', async () => {
      const userRes3 = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'xirr-user3-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'XIRR Tester 3', 'INR')
         RETURNING id`
      );
      const userId3 = userRes3.rows[0].id;

      const bankAcc3 = await AccountsService.createAccount(userId3, {
        name: 'Bank 3',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '100000.00',
      });

      const invAcc3 = await InvestmentAccountsService.createAccount(userId3, {
        name: 'Closed Trade Account',
        accountType: 'BROKER',
        currency: 'INR',
      });

      const inst3 = await InvestmentInstrumentsService.createInstrument(userId3, {
        name: 'Liquidated Asset',
        instrumentType: 'STOCK',
        symbol: 'LIQ',
        currency: 'INR',
      });

      // BUY on 2025-01-01
      await InvestmentTransactionsService.recordTransaction(userId3, {
        investmentAccountId: invAcc3.id,
        instrumentId: inst3.id,
        sourceAccountId: bankAcc3.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: '10',
        price: '1000.00',
        fees: '0',
        taxes: '0',
      });

      // SELL 100% on 2026-01-01 @ 1,200
      await InvestmentTransactionsService.recordTransaction(userId3, {
        investmentAccountId: invAcc3.id,
        instrumentId: inst3.id,
        sourceAccountId: bankAcc3.id,
        transactionType: 'SELL',
        transactionDate: '2026-01-01',
        quantity: '10',
        price: '1200.00',
        fees: '0',
        taxes: '0',
      });

      const u3Summary = await PortfolioService.getPortfolioSummary(userId3);
      assert.equal(u3Summary.holdingsCount, 0);
      assert.equal(u3Summary.currentValue, '0.00');
      assert.equal(u3Summary.realizedPnl, '2000.00');
      assert.equal(u3Summary.xirrStatus, 'SUCCESS');
      // 10,000 to 12,000 in 1 year = 20.00%
      assert.equal(u3Summary.xirrPct, 20.0);
    });

    it('3.5 Comprehensive Reversals: BUY, SELL, DIVIDEND, INTEREST, FEE deletions recalculate XIRR cleanly', async () => {
      // Create dedicated User 5 for reversal regression testing
      const userRes5 = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'xirr-user5-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'XIRR Tester 5', 'INR')
         RETURNING id`
      );
      const userId5 = userRes5.rows[0].id;

      const bankAcc5 = await AccountsService.createAccount(userId5, {
        name: 'Bank 5',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '500000.00',
      });

      const invAcc5 = await InvestmentAccountsService.createAccount(userId5, {
        name: 'Reversal Broker Account',
        accountType: 'BROKER',
        currency: 'INR',
      });

      const inst5 = await InvestmentInstrumentsService.createInstrument(userId5, {
        name: 'Reversal Stock',
        instrumentType: 'STOCK',
        symbol: 'REV5',
        currency: 'INR',
      });

      // 1. BUY 20 units @ 1,000 on 2025-01-01
      const buyTx = await InvestmentTransactionsService.recordTransaction(userId5, {
        investmentAccountId: invAcc5.id,
        instrumentId: inst5.id,
        sourceAccountId: bankAcc5.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: '20',
        price: '1000.00',
        fees: '0',
        taxes: '0',
      });

      // 2. DIVIDEND payout +1,000 on 2025-04-01
      const divTx = await InvestmentTransactionsService.recordTransaction(userId5, {
        investmentAccountId: invAcc5.id,
        instrumentId: inst5.id,
        sourceAccountId: bankAcc5.id,
        transactionType: 'DIVIDEND',
        transactionDate: '2025-04-01',
        grossAmount: '1000.00',
        fees: '0',
        taxes: '0',
      });

      // 3. INTEREST payout +500 on 2025-06-01
      const intTx = await InvestmentTransactionsService.recordTransaction(userId5, {
        investmentAccountId: invAcc5.id,
        instrumentId: inst5.id,
        sourceAccountId: bankAcc5.id,
        transactionType: 'INTEREST',
        transactionDate: '2025-06-01',
        grossAmount: '500.00',
        fees: '0',
        taxes: '0',
      });

      // 4. Standalone FEE outflow -200 on 2025-07-01
      const feeTx = await InvestmentTransactionsService.recordTransaction(userId5, {
        investmentAccountId: invAcc5.id,
        instrumentId: inst5.id,
        sourceAccountId: bankAcc5.id,
        transactionType: 'FEE',
        transactionDate: '2025-07-01',
        grossAmount: '200.00',
        fees: '0',
        taxes: '0',
      });

      // 5. Partial SELL 10 units @ 1,200 on 2025-09-01
      const sellTx = await InvestmentTransactionsService.recordTransaction(userId5, {
        investmentAccountId: invAcc5.id,
        instrumentId: inst5.id,
        sourceAccountId: bankAcc5.id,
        transactionType: 'SELL',
        transactionDate: '2025-09-01',
        quantity: '10',
        price: '1200.00',
        fees: '0',
        taxes: '0',
      });

      // Update remaining 10 units to price 1,200
      const h5 = await InvestmentHoldingsService.listHoldings(userId5, { investmentAccountId: invAcc5.id });
      await InvestmentHoldingsService.updateHoldingValuation(userId5, h5[0].id, '1200.00');

      const fullSummary = await PortfolioService.getPortfolioSummary(userId5);
      assert.equal(fullSummary.xirrStatus, 'SUCCESS');
      assert.equal(fullSummary.dividendIncome, '1000.00');
      assert.equal(fullSummary.interestIncome, '500.00');
      assert.equal(fullSummary.totalFees, '200.00');
      const initialXirr = fullSummary.xirrPct;

      // REVERSAL 1: Delete Dividend -> dividendIncome drops to 0.00 and XIRR adjusts
      await InvestmentTransactionsService.deleteTransaction(userId5, divTx.id);
      const afterDivDel = await PortfolioService.getPortfolioSummary(userId5);
      assert.equal(afterDivDel.dividendIncome, '0.00');
      assert.notEqual(afterDivDel.xirrPct, initialXirr);

      // REVERSAL 2: Delete Interest -> interestIncome drops to 0.00
      await InvestmentTransactionsService.deleteTransaction(userId5, intTx.id);
      const afterIntDel = await PortfolioService.getPortfolioSummary(userId5);
      assert.equal(afterIntDel.interestIncome, '0.00');

      // REVERSAL 3: Delete Fee -> totalFees drops to 0.00
      await InvestmentTransactionsService.deleteTransaction(userId5, feeTx.id);
      const afterFeeDel = await PortfolioService.getPortfolioSummary(userId5);
      assert.equal(afterFeeDel.totalFees, '0.00');

      // REVERSAL 4: Delete Partial Sell -> holding restored to 20 units
      await InvestmentTransactionsService.deleteTransaction(userId5, sellTx.id);
      const afterSellDel = await PortfolioService.getPortfolioSummary(userId5);
      assert.equal(afterSellDel.realizedPnl, '0.00');
      assert.equal(afterSellDel.totalInvested, '20000.00');

      // REVERSAL 5: Delete BUY -> holding liquidated, capital contributed is 0
      await InvestmentTransactionsService.deleteTransaction(userId5, buyTx.id);
      const afterBuyDel = await PortfolioService.getPortfolioSummary(userId5);
      assert.equal(afterBuyDel.totalInvested, '0.00');
      assert.equal(afterBuyDel.xirrStatus, 'INSUFFICIENT_CASH_FLOWS');
      assert.equal(afterBuyDel.xirrPct, null);
    });
  });
});

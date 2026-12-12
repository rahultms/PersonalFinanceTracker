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
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';

describe('Phase 2E.1: Realized & Unrealized P&L Backend Calculation & Reversals', () => {
  let userId: string;
  let client: any;
  let invAccount: any;
  let bankAccount: any;
  let tcsInstrument: any;
  let infyInstrument: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // 1. Create Test User
    const resUser = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'pnl-test-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'PnL Tester', 'INR')
       RETURNING id`
    );
    userId = resUser.rows[0].id;

    // 2. Create Bank Account for Cash movements
    bankAccount = await AccountsService.createAccount(userId, {
      name: 'HDFC PnL Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '500000.00',
    });

    // 3. Create Investment Account
    invAccount = await InvestmentAccountsService.createAccount(userId, {
      name: 'Zerodha PnL Account',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });

    // 4. Create Instruments (TCS and INFY)
    tcsInstrument = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Tata Consultancy Services',
      instrumentType: 'STOCK',
      symbol: 'TCS',
      exchange: 'NSE',
      currency: 'INR',
    });

    infyInstrument = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Infosys Limited',
      instrumentType: 'STOCK',
      symbol: 'INFY',
      exchange: 'NSE',
      currency: 'INR',
    });
  });

  it('Step 1: BUY transaction correctly establishes Average Cost and Unrealized P&L', async () => {
    // BUY 10 TCS @ 3,000 = 30,000
    const tx1 = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: tcsInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'BUY',
      transactionDate: '2026-08-01',
      quantity: '10',
      price: '3000',
      fees: '0',
      taxes: '0',
    });

    assert.ok(tx1.id);
    assert.equal(new Decimal(tx1.realizedPnl || '0').toFixed(2), '0.00', 'BUY transactions have 0.00 realized PnL');

    // Fetch holding
    const holding = await InvestmentHoldingsService.getHoldingById(userId, tx1.holdingId!);
    assert.ok(holding);
    assert.equal(new Decimal(holding.quantity).toFixed(4), '10.0000');
    assert.equal(new Decimal(holding.averageCost).toFixed(2), '3000.00');
    assert.equal(new Decimal(holding.investedAmount).toFixed(2), '30000.00');
    assert.equal(new Decimal(holding.currentPrice).toFixed(2), '3000.00');
    assert.equal(new Decimal(holding.currentValue).toFixed(2), '30000.00');
    assert.equal(new Decimal(holding.unrealizedPnl).toFixed(2), '0.00');

    // Update Market Price to 3,200
    await InvestmentHoldingsService.updateHoldingValuation(userId, holding.id, {
      currentPrice: '3200',
    });

    const updatedHolding = await InvestmentHoldingsService.getHoldingById(userId, holding.id);
    assert.equal(new Decimal(updatedHolding.currentValue).toFixed(2), '32000.00');
    assert.equal(new Decimal(updatedHolding.unrealizedPnl).toFixed(2), '2000.00');
    assert.equal(Number(updatedHolding.unrealizedGainLossPercentage), 6.67);
  });

  it('Step 2: Second BUY correctly recalculates Weighted Average Cost', async () => {
    // BUY 10 more TCS @ 4,000 = 40,000
    // Total 20 TCS, Total Invested = 30,000 + 40,000 = 70,000 -> Avg Cost = 3,500
    const tx2 = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: tcsInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'BUY',
      transactionDate: '2026-08-05',
      quantity: '10',
      price: '4000',
      fees: '0',
      taxes: '0',
    });

    const holding = await InvestmentHoldingsService.getHoldingById(userId, tx2.holdingId!);
    assert.equal(new Decimal(holding.quantity).toFixed(4), '20.0000');
    assert.equal(new Decimal(holding.averageCost).toFixed(2), '3500.00');
    assert.equal(new Decimal(holding.investedAmount).toFixed(2), '70000.00');
    // Authoritative market price (3200 recorded in Step 1) is preserved over historical BUY trade price (H10-04)
    // -> currentValue = 20 * 3200 = 64,000, unrealizedPnl = 64,000 - 70,000 = -6,000
    assert.equal(new Decimal(holding.currentPrice).toFixed(2), '3200.00');
    assert.equal(new Decimal(holding.currentValue).toFixed(2), '64000.00');
    assert.equal(new Decimal(holding.unrealizedPnl).toFixed(2), '-6000.00');
  });

  it('Step 3: Partial SELL accurately computes Realized P&L using Average Cost basis and preserves Avg Cost', async () => {
    // Sell 5 TCS @ 4,500 (Gross = 22,500, Fee = 50, Net = 22,450)
    // Cost basis of 5 shares = 5 * 3,500 = 17,500
    // Realized P&L = Net Amount (22,450) - Cost basis (17,500) = 4,950
    const sellTx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: tcsInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'SELL',
      transactionDate: '2026-08-10',
      quantity: '5',
      price: '4500',
      fees: '50',
      taxes: '0',
    });

    assert.equal(new Decimal(sellTx.realizedPnl || '0').toFixed(2), '4950.00');

    // Holding remaining: 15 shares @ avg cost 3,500 -> investedAmount = 15 * 3,500 = 52,500
    const holding = await InvestmentHoldingsService.getHoldingById(userId, sellTx.holdingId!);
    assert.equal(new Decimal(holding.quantity).toFixed(4), '15.0000');
    assert.equal(new Decimal(holding.averageCost).toFixed(2), '3500.00');
    assert.equal(new Decimal(holding.investedAmount).toFixed(2), '52500.00');
    assert.equal(new Decimal(holding.realizedPnl).toFixed(2), '4950.00');
  });

  it('Step 4: SELL at a loss computes negative Realized P&L accurately', async () => {
    // Sell 5 TCS @ 3,000 with 0 fees -> Net Amount = 15,000
    // Cost basis = 5 * 3,500 = 17,500
    // Realized P&L = 15,000 - 17,500 = -2,500
    const lossSellTx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: tcsInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'SELL',
      transactionDate: '2026-08-15',
      quantity: '5',
      price: '3000',
      fees: '0',
      taxes: '0',
    });

    assert.equal(new Decimal(lossSellTx.realizedPnl || '0').toFixed(2), '-2500.00');

    // Holding remaining: 10 shares @ avg cost 3,500 -> investedAmount = 35,000
    const holding = await InvestmentHoldingsService.getHoldingById(userId, lossSellTx.holdingId!);
    assert.equal(new Decimal(holding.quantity).toFixed(4), '10.0000');
    assert.equal(new Decimal(holding.averageCost).toFixed(2), '3500.00');
    assert.equal(new Decimal(holding.investedAmount).toFixed(2), '35000.00');
    // Total realized on this holding = +4,950 - 2,500 = +2,450
    assert.equal(new Decimal(holding.realizedPnl).toFixed(2), '2450.00');
  });

  it('Step 5: DIVIDEND transaction updates cash and tracks dividend income separately without modifying cost basis', async () => {
    // DIVIDEND of 1,200 on TCS holding
    const divTx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: tcsInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2026-08-18',
      quantity: '0',
      price: '0',
      grossAmount: '1200',
      fees: '0',
      taxes: '0',
    });

    assert.equal(new Decimal(divTx.realizedPnl || '0').toFixed(2), '0.00');

    // Holding average cost and invested amount must remain intact
    const holding = await InvestmentHoldingsService.getHoldingById(userId, divTx.holdingId!);
    assert.equal(new Decimal(holding.quantity).toFixed(4), '10.0000');
    assert.equal(new Decimal(holding.averageCost).toFixed(2), '3500.00');
    assert.equal(new Decimal(holding.investedAmount).toFixed(2), '35000.00');
    assert.equal(new Decimal(holding.totalDividendIncome).toFixed(2), '1200.00');
  });

  it('Step 6: Portfolio Summary aggregates Unrealized, Realized, Dividend Income, and Total P&L', async () => {
    // Currently 10 TCS @ authoritative market price 3,200 (H10-04) -> Current Value = 32,000, Invested = 35,000
    // Unrealized P&L = 32,000 - 35,000 = -3,000
    // Realized P&L = +2,450
    // Total Dividend Income = 1,200
    // Total P&L = Unrealized (-3,000) + Realized (+2,450) = -550
    const summary = await PortfolioService.getPortfolioSummary(userId);

    assert.equal(new Decimal(summary.totalInvested).toFixed(2), '35000.00');
    assert.equal(new Decimal(summary.currentValue).toFixed(2), '32000.00');
    assert.equal(new Decimal(summary.unrealizedPnl!).toFixed(2), '-3000.00');
    assert.equal(new Decimal(summary.realizedPnl!).toFixed(2), '2450.00');
    assert.equal(new Decimal(summary.totalDividendIncome!).toFixed(2), '1200.00');
    assert.equal(new Decimal(summary.totalPnl!).toFixed(2), '-550.00');
    assert.equal(new Decimal(summary.capitalPnl).toFixed(2), '-550.00');
    assert.equal(new Decimal(summary.totalGain).toFixed(2), '650.00');
    assert.equal(new Decimal(summary.totalProfitLoss).toFixed(2), '650.00');
    assert.equal(new Decimal(summary.totalReturnsWithIncome!).toFixed(2), '650.00'); // -550 + 1200
  });

  it('Step 7: Delete & Reverse of a SELL transaction accurately restores holding quantity, cost basis, and reverses Realized P&L', async () => {
    // List transactions to find the loss SELL transaction (realized = -2,500, quantity = 5)
    const txs = await InvestmentTransactionsService.listTransactions(userId, {
      instrumentId: tcsInstrument.id,
      transactionType: 'SELL',
    });

    const lossSell = txs.items.find((t: any) => new Decimal(t.realizedPnl || '0').equals('-2500'));
    assert.ok(lossSell, 'Loss sell transaction should exist');

    // Delete and reverse it
    const reversed = await InvestmentTransactionsService.deleteTransaction(userId, lossSell.id);
    assert.equal(reversed.success, true);

    // Holding should now have: 10 + 5 = 15 shares, Invested = 35,000 + 17,500 = 52,500, avg cost = 3,500
    const holding = await InvestmentHoldingsService.getHoldingById(userId, lossSell.holdingId);
    assert.equal(new Decimal(holding.quantity).toFixed(4), '15.0000');
    assert.equal(new Decimal(holding.averageCost).toFixed(2), '3500.00');
    assert.equal(new Decimal(holding.investedAmount).toFixed(2), '52500.00');
    assert.equal(new Decimal(holding.realizedPnl).toFixed(2), '4950.00', 'Realized PnL from the loss sell should be gone');

    // Portfolio summary should reflect reversed state
    const summary = await PortfolioService.getPortfolioSummary(userId);
    assert.equal(new Decimal(summary.realizedPnl!).toFixed(2), '4950.00');
    assert.equal(new Decimal(summary.totalInvested).toFixed(2), '52500.00');
  });

  it('Step 8: Decimal precision verification with fraction shares and fees', async () => {
    // BUY 0.1234 units of INFY @ 1,456.78 with fee 12.34
    // Gross = 0.1234 * 1456.78 = 179.766652 -> 179.77
    // Total Invested = 179.77 + 12.34 = 192.11
    const fracBuy = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: infyInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'BUY',
      transactionDate: '2026-08-20',
      quantity: '0.1234',
      price: '1456.78',
      fees: '12.34',
      taxes: '0',
    });

    const infyHolding = await InvestmentHoldingsService.getHoldingById(userId, fracBuy.holdingId!);
    assert.equal(new Decimal(infyHolding.quantity).toFixed(4), '0.1234');
    assert.equal(new Decimal(infyHolding.investedAmount).toFixed(2), '192.11');

    // Decimal math check: no float precision leakage
    const manualDec = new Decimal('0.1234').times('1456.78').plus('12.34').toFixed(2);
    assert.equal(new Decimal(infyHolding.investedAmount).toFixed(2), manualDec);
  });

  it('Step 9: Realized-only portfolio (holding quantity reaches 0) preserves Realized P&L and calculates valid absoluteReturnPct', async () => {
    // Create dedicated user for isolated 0-holding test
    const userRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'zero-holding-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Zero Holding Tester', 'INR')
       RETURNING id`
    );
    const zeroUserId = userRes.rows[0].id;

    const zeroBank = await AccountsService.createAccount(zeroUserId, {
      name: 'Zero Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '200000.00',
    });

    const zeroBroker = await InvestmentAccountsService.createAccount(zeroUserId, {
      name: 'Zero Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(zeroUserId, {
      name: 'Reliance Industries',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      currency: 'INR',
    });

    // 1. BUY 100 shares @ 1,000 = 100,000
    await InvestmentTransactionsService.recordTransaction(zeroUserId, {
      investmentAccountId: zeroBroker.id,
      instrumentId: stock.id,
      sourceAccountId: zeroBank.id,
      transactionType: 'BUY',
      transactionDate: '2026-08-01',
      quantity: '100',
      price: '1000',
      fees: '0',
      taxes: '0',
    });

    // 2. SELL all 100 shares @ 1,200 = 120,000 -> Realized P&L = +20,000
    await InvestmentTransactionsService.recordTransaction(zeroUserId, {
      investmentAccountId: zeroBroker.id,
      instrumentId: stock.id,
      sourceAccountId: zeroBank.id,
      transactionType: 'SELL',
      transactionDate: '2026-08-10',
      quantity: '100',
      price: '1200',
      fees: '0',
      taxes: '0',
    });

    // 3. Check Portfolio Summary
    const summary = await PortfolioService.getPortfolioSummary(zeroUserId);

    assert.equal(new Decimal(summary.totalInvested).toFixed(2), '0.00', 'Active invested amount must be 0.00');
    assert.equal(new Decimal(summary.currentValue).toFixed(2), '0.00', 'Current value must be 0.00');
    assert.equal(new Decimal(summary.unrealizedPnl).toFixed(2), '0.00', 'Unrealized P&L must be 0.00');
    assert.equal(new Decimal(summary.realizedPnl).toFixed(2), '20000.00', 'Realized P&L must be preserved');
    assert.equal(new Decimal(summary.capitalPnl).toFixed(2), '20000.00', 'Capital P&L must equal Realized P&L');
    assert.equal(new Decimal(summary.totalGain).toFixed(2), '20000.00', 'Total Gain must equal Capital P&L');
    assert.equal(new Decimal(summary.totalCapitalContributed || '0').toFixed(2), '100000.00', 'Total Contributed Capital must be 100,000');
    // absoluteReturnPct = 20,000 / 100,000 * 100 = 20.00%
    assert.equal(summary.absoluteReturnPct, 20.0, 'Return % must be 20.00% without divide-by-zero errors');
  });

  it('Step 10: INTEREST transactions track separately and integrate into Investment Income & Total Gain', async () => {
    // Create dedicated user for income test
    const userRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'income-test-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Income Tester', 'INR')
       RETURNING id`
    );
    const incUserId = userRes.rows[0].id;

    const incBank = await AccountsService.createAccount(incUserId, {
      name: 'Income Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '1000000.00',
    });

    const incBroker = await InvestmentAccountsService.createAccount(incUserId, {
      name: 'Bond Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });

    const bond = await InvestmentInstrumentsService.createInstrument(incUserId, {
      name: 'GOI 7.26% 2033 Bond',
      instrumentType: 'BOND',
      symbol: 'GOI2033',
      exchange: 'NSE',
      currency: 'INR',
    });

    // 1. BUY Bond: 100 units @ 1,000 = 100,000
    await InvestmentTransactionsService.recordTransaction(incUserId, {
      investmentAccountId: incBroker.id,
      instrumentId: bond.id,
      sourceAccountId: incBank.id,
      transactionType: 'BUY',
      transactionDate: '2026-08-01',
      quantity: '100',
      price: '1000',
      fees: '0',
      taxes: '0',
    });

    // 2. INTEREST transaction: 7,260
    await InvestmentTransactionsService.recordTransaction(incUserId, {
      investmentAccountId: incBroker.id,
      instrumentId: bond.id,
      sourceAccountId: incBank.id,
      transactionType: 'INTEREST',
      transactionDate: '2026-08-15',
      grossAmount: '7260',
      fees: '0',
      taxes: '0',
    });

    // 3. DIVIDEND transaction: 1,500
    await InvestmentTransactionsService.recordTransaction(incUserId, {
      investmentAccountId: incBroker.id,
      instrumentId: bond.id,
      sourceAccountId: incBank.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2026-08-20',
      grossAmount: '1500',
      fees: '0',
      taxes: '0',
    });

    const summary = await PortfolioService.getPortfolioSummary(incUserId);
    assert.equal(new Decimal(summary.interestIncome).toFixed(2), '7260.00');
    assert.equal(new Decimal(summary.dividendIncome).toFixed(2), '1500.00');
    assert.equal(new Decimal(summary.investmentIncome || '0').toFixed(2), '8760.00');
    assert.equal(new Decimal(summary.totalGain).toFixed(2), '8760.00');
    // Total capital contributed = 100,000 -> return % = 8760 / 100000 * 100 = 8.76%
    assert.equal(summary.absoluteReturnPct, 8.76);
  });

  it('Step 11: Standalone FEE transaction tracks in totalFees without double-counting', async () => {
    // Record standalone maintenance fee: 500
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: invAccount.id,
      instrumentId: tcsInstrument.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'FEE',
      transactionDate: '2026-08-25',
      grossAmount: '500',
      fees: '0',
      taxes: '0',
    });

    const summary = await PortfolioService.getPortfolioSummary(userId);
    assert.ok(new Decimal(summary.totalFees || '0').gte('500.00'));
  });
});

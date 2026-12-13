import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient, closeDb } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { AccountBalanceReconciliationService } from '../backend/src/services/reconciliation.service.ts';

describe('Phase 2B: Final Financial Integrity & Authoritative Calculations Tests', () => {
  let userId: string;
  let client: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    const res = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'phase2b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Phase 2B User', 'INR')
       RETURNING id`
    );
    userId = res.rows[0].id;
  });

  after(async () => {
    // Teardown
  });

  // ==========================================================================
  // SCENARIO 1: BACKEND DERIVES GROSS AND NET ON BUY (CLIENT AMOUNTS IGNORED)
  // ==========================================================================
  it('Scenario 1: BUY derives gross and net server-side, ignoring client-provided amounts', async () => {
    const bank = await AccountsService.createAccount(userId, {
      name: 'Bank for Scenario 1',
      type: 'BANK',
      openingBalance: '100000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Broker for Scenario 1',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Stock Scenario 1',
      instrumentType: 'STOCK',
      symbol: 'SCEN1',
    });

    // Client passes fake/corrupted grossAmount and netAmount: "999999.99"
    // Raw inputs: quantity="10.25", price="123.45", fees="2.50", taxes="0.25"
    // Expected gross: 10.25 * 123.45 = 1265.3625 -> 1265.36
    // Expected net: 1265.36 + 2.50 + 0.25 = 1268.11
    const tx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10.25',
      price: '123.45',
      grossAmount: '999999.99', // should be IGNORED
      fees: '2.50',
      taxes: '0.25',
      netAmount: '999999.99', // should be IGNORED
    });

    assert.strictEqual(tx.grossAmount, '1265.36');
    assert.strictEqual(tx.fees, '2.50');
    assert.strictEqual(tx.taxes, '0.25');
    assert.strictEqual(tx.netAmount, '1268.11');

    // Bank should be deducted by exactly 1268.11 -> 100000 - 1268.11 = 98731.89
    const updatedBank = await AccountsService.getAccountById(userId, bank.id);
    assert.strictEqual(updatedBank.currentBalance, '98731.89');

    // Cash movement should match 1268.11
    const movements = await InvestmentTransactionsService.getCashMovements(userId, {
      investmentTransactionId: tx.id,
    });
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].amount, '1268.11');
    assert.strictEqual(movements[0].direction, 'OUT');
  });

  // ==========================================================================
  // SCENARIO 2: BACKEND DERIVES GROSS AND NET ON SELL (CLIENT AMOUNTS IGNORED)
  // ==========================================================================
  it('Scenario 2: SELL derives gross and net server-side (gross - fees - taxes)', async () => {
    const bank = await AccountsService.createAccount(userId, {
      name: 'Bank for Scenario 2',
      type: 'BANK',
      openingBalance: '5000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Broker for Scenario 2',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Stock Scenario 2',
      instrumentType: 'STOCK',
    });

    // Initial BUY of 20 units @ 100
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '20',
      price: '100.00',
    });

    // SELL 5.5 units @ 150.00 with fees 15.00 and taxes 3.50
    // Expected gross: 5.5 * 150.00 = 825.00
    // Expected net: 825.00 - 15.00 - 3.50 = 806.50
    const sellTx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '5.5',
      price: '150.00',
      grossAmount: '0.00', // should be IGNORED
      fees: '15.00',
      taxes: '3.50',
      netAmount: '0.00', // should be IGNORED
    });

    assert.strictEqual(sellTx.grossAmount, '825.00');
    assert.strictEqual(sellTx.fees, '15.00');
    assert.strictEqual(sellTx.taxes, '3.50');
    assert.strictEqual(sellTx.netAmount, '806.50');

    // Bank credited by 806.50 -> 5000 + 806.50 = 5806.50
    const updatedBank = await AccountsService.getAccountById(userId, bank.id);
    assert.strictEqual(updatedBank.currentBalance, '5806.50');
  });

  // ==========================================================================
  // SCENARIO 3: REJECT NEGATIVE QUANTITY, PRICE, FEES, OR TAXES
  // ==========================================================================
  it('Scenario 3: Reject negative price, quantity, fees, or taxes', async () => {
    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Broker Scenario 3',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Stock Scenario 3',
      instrumentType: 'STOCK',
    });

    // Negative quantity
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '-5',
          price: '100.00',
        });
      },
      /non-negative|greater than 0/i
    );

    // Negative price
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '5',
          price: '-100.00',
        });
      },
      /non-negative/i
    );

    // Negative fees
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '5',
          price: '100.00',
          fees: '-20.00',
        });
      },
      /non-negative/i
    );

    // Negative taxes
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '5',
          price: '100.00',
          taxes: '-5.00',
        });
      },
      /non-negative/i
    );
  });

  // ==========================================================================
  // SCENARIO 4: REJECT NON-NUMERIC VALUES AND NAN
  // ==========================================================================
  it('Scenario 4: Reject non-numeric strings and NaN inputs', async () => {
    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Broker Scenario 4',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Stock Scenario 4',
      instrumentType: 'STOCK',
    });

    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: 'invalid_number',
          price: '100.00',
        });
      },
      /invalid|non-numeric/i
    );
  });

  // ==========================================================================
  // SCENARIO 5: DIVIDEND AND INTEREST CALCULATIONS
  // ==========================================================================
  it('Scenario 5: DIVIDEND & INTEREST calculations derive net amount and credit bank atomically', async () => {
    const bank = await AccountsService.createAccount(userId, {
      name: 'Dividend Cash Bank',
      type: 'BANK',
      openingBalance: '1000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Dividend Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Dividend Paying Stock',
      instrumentType: 'STOCK',
    });

    // Dividend of 500 gross, 50 tax, 10 fee = 440 net credited
    const divTx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'DIVIDEND',
      transactionDate: new Date().toISOString(),
      price: '500.00',
      fees: '10.00',
      taxes: '50.00',
    });

    assert.strictEqual(divTx.grossAmount, '500.00');
    assert.strictEqual(divTx.netAmount, '440.00');

    // Bank credited by 440 -> 1000 + 440 = 1440.00
    const bankCheck = await AccountsService.getAccountById(userId, bank.id);
    assert.strictEqual(bankCheck.currentBalance, '1440.00');
  });

  // ==========================================================================
  // SCENARIO 6: FRACTIONAL SHARES PRECISION RETENTION
  // ==========================================================================
  it('Scenario 6: Fractional share precision retained up to 8 decimal places without drift', async () => {
    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Fractional Shares Broker',
      accountType: 'BROKER',
    });

    const fund = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Fractional Fund',
      instrumentType: 'MUTUAL_FUND',
    });

    // 1st purchase: 0.12345678 units @ 100.00
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: fund.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '0.12345678',
      price: '100.00',
    });

    // 2nd purchase: 0.87654322 units @ 100.00
    // Sum = exactly 1.00000000
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: fund.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '0.87654322',
      price: '100.00',
    });

    const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: broker.id });
    const h = holdings.find((item: any) => item.instrumentId === fund.id);
    assert.ok(h);
    assert.strictEqual(Number(h.quantity), 1);
    assert.strictEqual(h.quantity.startsWith('1.00000000') || h.quantity === '1', true);
  });

  // ==========================================================================
  // SCENARIO 7: ATOMICITY VERIFICATION (ROLLBACK ON INSUFFICIENT BALANCE)
  // ==========================================================================
  it('Scenario 7: Atomicity on BUY when bank has insufficient funds (Zero partial DB records)', async () => {
    const bank = await AccountsService.createAccount(userId, {
      name: 'Low Balance Bank',
      type: 'BANK',
      openingBalance: '100.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Broker for Scenario 7',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Expensive Stock',
      instrumentType: 'STOCK',
    });

    // Attempt to buy ₹5,000 worth of stock with only ₹100 in bank
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '50',
          price: '100.00',
        });
      },
      /Insufficient balance/i
    );

    // Bank balance must remain 100.00
    const bankCheck = await AccountsService.getAccountById(userId, bank.id);
    assert.strictEqual(bankCheck.currentBalance, '100.00');

    // Holding must NOT exist or have quantity 0
    const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: broker.id });
    const h = holdings.find((item: any) => item.instrumentId === stock.id);
    assert.strictEqual(!h || Number(h.quantity) === 0, true);
  });

  // ==========================================================================
  // SCENARIO 8: CASH RECONCILIATION ACCURACY
  // ==========================================================================
  it('Scenario 8: Cash movements reconcile 100% with bank balance without drift', async () => {
    const bank = await AccountsService.createAccount(userId, {
      name: 'Reconciliation Precision Bank',
      type: 'BANK',
      openingBalance: '20000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Reconciliation Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Reconciled Stock',
      instrumentType: 'STOCK',
    });

    // BUY 1: 10 units @ 123.45 + 5.50 fees + 1.20 taxes = 1241.20 net out
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '123.45',
      fees: '5.50',
      taxes: '1.20',
    });

    // SELL 1: 5 units @ 150.00 - 2.00 fees - 0.50 taxes = 747.50 net in
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '150.00',
      fees: '2.00',
      taxes: '0.50',
    });

    // Expected final bank balance: 20000 - 1241.20 + 747.50 = 19506.30
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userId, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.difference, '0.00');
    assert.strictEqual(rec.storedBalance, '19506.30');
    assert.strictEqual(rec.expectedBalance, '19506.30');
  });

  // ==========================================================================
  // SCENARIO 9: MULTI-STEP TRADING UPDATES COST BASIS WITHOUT FLOATING POINT DRIFT
  // ==========================================================================
  it('Scenario 9: Multi-step trading tracks cost basis and remaining quantity precisely', async () => {
    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Cost Basis Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Cost Basis Stock',
      instrumentType: 'STOCK',
    });

    // Step 1: BUY 10 @ 100 with fees 20 -> invested = 1020, avgCost = 102
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '100.00',
      fees: '20.00',
    });

    // Step 2: BUY 10 @ 200 with fees 0 -> net = 2000, total invested = 3020, total qty = 20, avgCost = 151
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '200.00',
    });

    let holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: broker.id });
    let h = holdings.find((item: any) => item.instrumentId === stock.id);
    assert.strictEqual(Number(h.quantity), 20);
    assert.strictEqual(h.investedAmount, '3020.00');
    assert.strictEqual(h.averageCost, '151.0000');

    // Step 3: SELL 5 @ 300 -> cost basis deducted = 5 * 151 = 755, remaining invested = 2265, remaining qty = 15, avgCost = 151
    await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '300.00',
    });

    holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: broker.id });
    h = holdings.find((item: any) => item.instrumentId === stock.id);
    assert.strictEqual(Number(h.quantity), 15);
    assert.strictEqual(h.investedAmount, '2265.00');
    assert.strictEqual(h.averageCost, '151.0000');
  });

  // ==========================================================================
  // SCENARIO 10: ACCOUNT-LEVEL FEE CALCULATION
  // ==========================================================================
  it('Scenario 10: FEE transaction deducts bank balance and creates cash movement (OUT)', async () => {
    const bank = await AccountsService.createAccount(userId, {
      name: 'Fee Test Bank',
      type: 'BANK',
      openingBalance: '5000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userId, {
      name: 'Annual Maintenance Fee Broker',
      accountType: 'BROKER',
    });

    const feeInst = await InvestmentInstrumentsService.createInstrument(userId, {
      name: 'Account AMC Fee',
      instrumentType: 'OTHER',
    });

    // Record Annual Maintenance Fee of 354.00 (300 fee + 54 tax)
    const feeTx = await InvestmentTransactionsService.recordTransaction(userId, {
      investmentAccountId: broker.id,
      instrumentId: feeInst.id,
      sourceAccountId: bank.id,
      transactionType: 'FEE',
      transactionDate: new Date().toISOString(),
      fees: '300.00',
      taxes: '54.00',
      notes: 'Annual Demat Maintenance Charge',
    });

    assert.strictEqual(feeTx.netAmount, '354.00');

    // Bank should be deducted by 354.00 -> 5000 - 354 = 4646.00
    const updatedBank = await AccountsService.getAccountById(userId, bank.id);
    assert.strictEqual(updatedBank.currentBalance, '4646.00');

    const movements = await InvestmentTransactionsService.getCashMovements(userId, {
      investmentTransactionId: feeTx.id,
    });
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].amount, '354.00');
    assert.strictEqual(movements[0].direction, 'OUT');
    assert.strictEqual(movements[0].movementType, 'FEE');
  });
});

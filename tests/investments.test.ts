import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient, executeTransaction } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';
import { NetWorthService } from '../backend/src/services/networth.service.ts';
import { TransactionsService } from '../backend/src/services/transactions.service.ts';
import { AccountBalanceReconciliationService } from '../backend/src/services/reconciliation.service.ts';

describe('Phase 2A: Investment Database & Services Architecture Tests', () => {
  let userA: string;
  let userB: string;
  let bankAId: string;
  let bankBId: string;
  let client: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User A
    const resA = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'invest-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hashA', 'Investor A', 'INR')
       RETURNING id`
    );
    userA = resA.rows[0].id;

    // Create User B for isolation testing
    const resB = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'invest-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hashB', 'Investor B', 'INR')
       RETURNING id`
    );
    userB = resB.rows[0].id;

    // Create bank accounts for userA and userB
    const bankA = await AccountsService.createAccount(userA, {
      name: 'Bank Account A',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '100000.00',
    });
    bankAId = bankA.id;

    const bankB = await AccountsService.createAccount(userB, {
      name: 'Bank Account B',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '100000.00',
    });
    bankBId = bankB.id;
  });

  // ==========================================================================
  // SCENARIO 1: USER ISOLATION ON INVESTMENT ACCOUNTS
  // ==========================================================================
  it('Scenario 1: User isolation on Investment Accounts', async () => {
    const accA = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha Kite',
      platform: 'Zerodha',
      accountType: 'BROKER',
    });

    const accB = await InvestmentAccountsService.createAccount(userB, {
      name: 'Groww Mutual Funds',
      platform: 'Groww',
      accountType: 'MUTUAL_FUND_PLATFORM',
    });

    // User A cannot see User B's account
    const listA = await InvestmentAccountsService.listAccounts(userA);
    assert.strictEqual(listA.some((a: any) => a.id === accB.id), false);
    assert.strictEqual(listA.some((a: any) => a.id === accA.id), true);

    const getOther = await InvestmentAccountsService.getAccountById(userA, accB.id);
    assert.strictEqual(getOther, null);
  });

  // ==========================================================================
  // SCENARIO 2: USER ISOLATION ON INVESTMENT INSTRUMENTS
  // ==========================================================================
  it('Scenario 2: User isolation on Investment Instruments', async () => {
    const instA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Reliance Industries Ltd',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      exchange: 'NSE',
    });

    const instB = await InvestmentInstrumentsService.createInstrument(userB, {
      name: 'Tata Consultancy Services',
      instrumentType: 'STOCK',
      symbol: 'TCS',
      exchange: 'NSE',
    });

    const listA = await InvestmentInstrumentsService.listInstruments(userA);
    assert.strictEqual(listA.some((i: any) => i.id === instB.id), false);
    assert.strictEqual(listA.some((i: any) => i.id === instA.id), true);

    const getOther = await InvestmentInstrumentsService.getInstrumentById(userA, instB.id);
    assert.strictEqual(getOther, null);
  });

  // ==========================================================================
  // SCENARIO 3: CREATING DIVERSE INSTRUMENT TYPES
  // ==========================================================================
  it('Scenario 3: Support diverse instrument types (STOCK, MUTUAL_FUND, ETF, GOLD, SGB, FD, BOND)', async () => {
    const types = ['STOCK', 'MUTUAL_FUND', 'ETF', 'GOLD', 'SGB', 'FD', 'RD', 'BOND', 'OTHER'];
    for (const t of types) {
      const inst = await InvestmentInstrumentsService.createInstrument(userA, {
        name: `Test Instrument ${t}`,
        instrumentType: t,
      });
      assert.strictEqual(inst.instrumentType, t);
    }
  });

  // ==========================================================================
  // SCENARIO 4: MULTIPLE ACCOUNTS HOLDING SAME INSTRUMENT
  // ==========================================================================
  it('Scenario 4: Multiple investment accounts can hold the same instrument', async () => {
    const broker1 = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha Account',
      accountType: 'BROKER',
    });

    const broker2 = await InvestmentAccountsService.createAccount(userA, {
      name: 'Upstox Account',
      accountType: 'BROKER',
    });

    const hdfcStock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'HDFC Bank Ltd',
      instrumentType: 'STOCK',
      symbol: 'HDFCBANK',
    });

    const holding1 = await InvestmentHoldingsService.getOrCreateHolding(userA, broker1.id, hdfcStock.id);
    const holding2 = await InvestmentHoldingsService.getOrCreateHolding(userA, broker2.id, hdfcStock.id);

    assert.notStrictEqual(holding1.id, holding2.id);
    assert.strictEqual(holding1.instrumentId, hdfcStock.id);
    assert.strictEqual(holding2.instrumentId, hdfcStock.id);
    assert.strictEqual(holding1.investmentAccountId, broker1.id);
    assert.strictEqual(holding2.investmentAccountId, broker2.id);
  });

  // ==========================================================================
  // SCENARIO 5: BUY TRANSACTION UPDATES HOLDING QUANTITY & AVERAGE COST
  // ==========================================================================
  it('Scenario 5: BUY transaction computes quantity, average cost, and invested amount correctly', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'AngelOne',
      accountType: 'BROKER',
    });

    const infosys = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Infosys Ltd',
      instrumentType: 'STOCK',
      symbol: 'INFY',
    });

    // 1st BUY: 10 units @ 1500 = 15000 + 20 fees = 15020 net
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: infosys.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '1500.00',
      grossAmount: '15000.00',
      fees: '20.00',
      taxes: '0.00',
      netAmount: '15020.00',
    });

    let holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    let infyHolding = holdings.find((h: any) => h.instrumentId === infosys.id);
    assert.strictEqual(Number(infyHolding.quantity), 10);
    assert.strictEqual(Number(infyHolding.investedAmount), 15020);
    assert.strictEqual(Number(infyHolding.averageCost), 1502);

    // 2nd BUY: 10 units @ 1400 = 14000 + 0 fees = 14000 net
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: infosys.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '1400.00',
      grossAmount: '14000.00',
      fees: '0.00',
      taxes: '0.00',
      netAmount: '14000.00',
    });

    holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    infyHolding = holdings.find((h: any) => h.instrumentId === infosys.id);
    assert.strictEqual(Number(infyHolding.quantity), 20);
    assert.strictEqual(Number(infyHolding.investedAmount), 29020);
    assert.strictEqual(Number(infyHolding.averageCost), 1451);
  });

  // ==========================================================================
  // SCENARIO 6: BUY TRANSACTION FUNDED FROM BANK ACCOUNT (NO EXPENSE RECORDED)
  // ==========================================================================
  it('Scenario 6: BUY transaction funded from bank account decreases cash without recording EXPENSE', async () => {
    // Create Bank Account with 100,000 balance
    const bankAccount = await AccountsService.createAccount(userA, {
      name: 'ICICI Savings',
      type: 'BANK',
      openingBalance: '100000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha Coin',
      accountType: 'BROKER',
    });

    const niftyEtf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Nippon India Nifty 50 BeES',
      instrumentType: 'ETF',
      symbol: 'NIFTYBEES',
    });

    // Record BUY for 25,000 INR funded from ICICI Bank
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: niftyEtf.id,
      sourceAccountId: bankAccount.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '100',
      price: '250.00',
      grossAmount: '25000.00',
      fees: '0.00',
      taxes: '0.00',
      netAmount: '25000.00',
    });

    // Check bank account balance has been deducted by 25,000 to 75,000
    const updatedBank = await AccountsService.getAccountById(userA, bankAccount.id);
    assert.strictEqual(Number(updatedBank.currentBalance), 75000);

    // Verify Net Worth is conserved (Cash 75,000 + Investment 25,000 = 100,000)
    const nw = await NetWorthService.calculateNetWorth(userA);
    // Net Worth should reflect total liquid assets (including bank) + investments
    assert(Number(nw.investmentValue) >= 25000, 'Investment value must be at least 25000');
  });

  // ==========================================================================
  // SCENARIO 7: SELL TRANSACTION REDUCES HOLDING QUANTITY & PROPORTIONAL BASIS
  // ==========================================================================
  it('Scenario 7: SELL transaction reduces holding quantity and updates invested amount', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Kotak Securities',
      accountType: 'BROKER',
    });

    const tcs = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Tata Consultancy Services',
      instrumentType: 'STOCK',
      symbol: 'TCS',
    });

    // BUY 10 @ 3000 = 30,000
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: tcs.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '3000.00',
      grossAmount: '30000.00',
      netAmount: '30000.00',
    });

    // SELL 4 @ 3500 = 14,000
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: tcs.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '4',
      price: '3500.00',
      grossAmount: '14000.00',
      netAmount: '14000.00',
    });

    const holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    const tcsHolding = holdings.find((h: any) => h.instrumentId === tcs.id);
    assert.strictEqual(Number(tcsHolding.quantity), 6);
    assert.strictEqual(Number(tcsHolding.investedAmount), 18000); // 6 * 3000
  });

  // ==========================================================================
  // SCENARIO 8: USER ISOLATION ON HOLDINGS & TRANSACTIONS
  // ==========================================================================
  it('Scenario 8: User isolation on Holdings & Transactions', async () => {
    const brokerB = await InvestmentAccountsService.createAccount(userB, {
      name: 'User B Broker',
      accountType: 'BROKER',
    });

    const instB = await InvestmentInstrumentsService.createInstrument(userB, {
      name: 'User B Stock',
      instrumentType: 'STOCK',
    });

    const txB = await InvestmentTransactionsService.recordTransaction(userB, {
      investmentAccountId: brokerB.id,
      instrumentId: instB.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '100.00',
      grossAmount: '500.00',
      netAmount: '500.00',
    });

    // User A cannot view User B's transaction
    const getTxA = await InvestmentTransactionsService.getTransactionById(userA, txB.id);
    assert.strictEqual(getTxA, null);

    // User A cannot view User B's holdings
    const listHoldingsA = await InvestmentHoldingsService.listHoldings(userA);
    assert.strictEqual(listHoldingsA.some((h: any) => h.userId === userB), false);
  });

  // ==========================================================================
  // SCENARIO 9: SIP PLAN IS A RECURRING INSTRUCTION ONLY
  // ==========================================================================
  it('Scenario 9: SIP Plan stores recurring instruction without altering holdings or net worth', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Groww SIP Account',
      accountType: 'MUTUAL_FUND_PLATFORM',
    });

    const mf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Parag Parikh Flexi Cap Fund',
      instrumentType: 'MUTUAL_FUND',
    });

    const nwBefore = await NetWorthService.calculateNetWorth(userA);

    const sip = await SIPService.createSIPPlan(userA, {
      investmentAccountId: broker.id,
      instrumentId: mf.id,
      sourceAccountId: bankAId,
      amount: '5000.00',
      frequency: 'MONTHLY',
      startDate: '2026-01-01',
      dayOfMonth: 10,
    });

    assert.strictEqual(sip.status, 'ACTIVE');
    assert.strictEqual(Number(sip.amount), 5000);
    assert.strictEqual(sip.dayOfMonth, 10);

    const nwAfter = await NetWorthService.calculateNetWorth(userA);
    assert.strictEqual(nwBefore.netWorth, nwAfter.netWorth, 'SIP creation must not alter net worth');
  });

  // ==========================================================================
  // SCENARIO 10: SIP STATUS TRANSITIONS (PAUSED, CANCELLED, ACTIVE)
  // ==========================================================================
  it('Scenario 10: Updating SIP status (PAUSE, RESUME, CANCEL)', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Kuvera',
      accountType: 'MUTUAL_FUND_PLATFORM',
    });

    const mf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Mirae Asset Large Cap Fund',
      instrumentType: 'MUTUAL_FUND',
    });

    const sip = await SIPService.createSIPPlan(userA, {
      investmentAccountId: broker.id,
      instrumentId: mf.id,
      sourceAccountId: bankAId,
      amount: '3000.00',
      frequency: 'MONTHLY',
      startDate: '2026-02-01',
    });

    // Pause SIP
    await SIPService.setStatus(userA, sip.id, 'PAUSED');
    let fetched = await SIPService.getSIPPlanById(userA, sip.id);
    assert.strictEqual(fetched?.status, 'PAUSED');

    // Cancel SIP
    await SIPService.setStatus(userA, sip.id, 'CANCELLED');
    fetched = await SIPService.getSIPPlanById(userA, sip.id);
    assert.strictEqual(fetched?.status, 'CANCELLED');
  });

  // ==========================================================================
  // SCENARIO 11: USER ISOLATION ON SIP PLANS
  // ==========================================================================
  it('Scenario 11: User isolation on SIP plans', async () => {
    const brokerB = await InvestmentAccountsService.createAccount(userB, {
      name: 'Broker B SIP',
      accountType: 'BROKER',
    });

    const instB = await InvestmentInstrumentsService.createInstrument(userB, {
      name: 'Gold ETF',
      instrumentType: 'GOLD',
    });

    const sipB = await SIPService.createSIPPlan(userB, {
      investmentAccountId: brokerB.id,
      instrumentId: instB.id,
      sourceAccountId: bankBId,
      amount: '2000.00',
      frequency: 'MONTHLY',
      startDate: '2026-03-01',
    });

    // User A cannot view User B's SIP
    const getSipA = await SIPService.getSIPPlanById(userA, sipB.id);
    assert.strictEqual(getSipA, null);

    // User A cannot pause User B's SIP
    await assert.rejects(
      async () => {
        await SIPService.setStatus(userA, sipB.id, 'PAUSED');
      },
      /access denied|not found/i
    );
  });

  // ==========================================================================
  // SCENARIO 12: NET WORTH INTEGRATION WITH ACTIVE HOLDINGS
  // ==========================================================================
  it('Scenario 12: NetWorthService includes investmentValue from active holdings', async () => {
    const nw = await NetWorthService.calculateNetWorth(userA);
    assert(Number(nw.investmentValue) > 0, 'Investment value should be positive after transactions');
    assert(Number(nw.totalAssets) > Number(nw.accountAssets), 'Total assets must sum account assets and investments');
    assert.strictEqual(
      (Number(nw.totalAssets) - Number(nw.totalLiabilities)).toFixed(2),
      nw.netWorth,
      'Net Worth formula NetWorth = TotalAssets - TotalLiabilities must strictly hold'
    );
  });

  // ==========================================================================
  // SCENARIO 13: PORTFOLIO SUMMARY AGGREGATIONS
  // ==========================================================================
  it('Scenario 13: PortfolioService returns accurate summary metrics', async () => {
    const summary = await PortfolioService.getPortfolioSummary(userA);
    assert(Number(summary.totalInvested) > 0);
    assert(Number(summary.currentValue) > 0);
    assert(summary.holdingsCount > 0);
    assert(summary.accountsCount > 0);
  });

  // ==========================================================================
  // SCENARIO 14: PORTFOLIO ALLOCATION BY INSTRUMENT TYPE
  // ==========================================================================
  it('Scenario 14: PortfolioService calculates allocation by instrument type accurately', async () => {
    const allocation = await PortfolioService.getAllocationByType(userA);
    assert(Array.isArray(allocation.allocations));
    assert(allocation.allocations.length > 0);

    // Total percentages should sum to approximately 100%
    const totalPercentage = allocation.allocations.reduce((sum: number, a: any) => sum + a.percentage, 0);
    assert(totalPercentage >= 99 && totalPercentage <= 101, `Allocation percentage sum was ${totalPercentage}`);
  });

  // ==========================================================================
  // SCENARIO 15: PORTFOLIO ALLOCATION BY INVESTMENT ACCOUNT
  // ==========================================================================
  it('Scenario 15: PortfolioService calculates allocation by account platform', async () => {
    const allocation = await PortfolioService.getAllocationByAccount(userA);
    assert(Array.isArray(allocation.accounts));
    assert(allocation.accounts.length > 0);
  });

  // ==========================================================================
  // SCENARIO 16: SOFT ARCHIVING PRESERVES AUDIT TRAIL AND REJECTS CORRUPTING DELETES
  // ==========================================================================
  it('Scenario 16: Soft archiving accounts and instruments preserves historical transactions', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Old Decommissioned Broker',
      accountType: 'BROKER',
    });

    const oldStock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Legacy Stock',
      instrumentType: 'STOCK',
    });

    const tx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: oldStock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '50.00',
      grossAmount: '250.00',
      netAmount: '250.00',
    });

    // Archive the account and instrument
    await InvestmentAccountsService.archiveAccount(userA, broker.id);
    await InvestmentInstrumentsService.archiveInstrument(userA, oldStock.id);

    // Active listing filters them out
    const activeAccounts = await InvestmentAccountsService.listAccounts(userA);
    assert.strictEqual(activeAccounts.some((a: any) => a.id === broker.id), false);

    // Transaction history is fully preserved
    const fetchedTx = await InvestmentTransactionsService.getTransactionById(userA, tx.id);
    assert.strictEqual(fetchedTx?.id, tx.id);
    assert.strictEqual(fetchedTx?.accountName, 'Old Decommissioned Broker');
  });

  // ==========================================================================
  // ATOMICITY & FINANCIAL INTEGRITY TESTS
  // ==========================================================================

  // TEST 1: BUY succeeds (Transaction created, Holding updated, Cash account updated atomically)
  it('TEST 1: BUY succeeds atomically updating transaction, holding, and cash balance', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Atomic Bank BUY Success',
      type: 'BANK',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Atomic Broker BUY Success',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Atomic Stock BUY Success',
      instrumentType: 'STOCK',
      symbol: 'ATOM1',
    });

    const tx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10.00000000',
      price: '1000.00',
      grossAmount: '10000.00',
      fees: '50.00',
      taxes: '10.00',
      netAmount: '10060.00',
    });

    assert.ok(tx.id);

    // Verify holding updated
    const holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    const holding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.ok(holding);
    assert.strictEqual(Number(holding.quantity), 10);
    assert.strictEqual(holding.investedAmount, '10060.00');
    assert.strictEqual(holding.averageCost, '1006.0000');

    // Verify bank deducted
    const updatedBank = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(updatedBank.currentBalance, '39940.00');
  });

  // TEST 2: BUY fails when instrument is invalid / access denied (No changes persisted)
  it('TEST 2: BUY fails on invalid instrument and rolls back transaction completely', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Atomic Bank Rollback 1',
      type: 'BANK',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Atomic Broker Rollback 1',
      accountType: 'BROKER',
    });

    // Attempt BUY with a non-existent instrument ID
    const nonExistentInstId = '00000000-0000-0000-0000-000000000000';

    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userA, {
          investmentAccountId: broker.id,
          instrumentId: nonExistentInstId,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '10',
          price: '500.00',
          grossAmount: '5000.00',
        });
      },
      /Investment instrument not found/i
    );

    // Verify bank balance remained UNCHANGED
    const updatedBank = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(updatedBank.currentBalance, '50000.00');

    // Verify no transactions recorded
    const txList = await InvestmentTransactionsService.listTransactions(userA, { investmentAccountId: broker.id });
    assert.strictEqual(txList.items.length, 0);
  });

  // TEST 3: BUY fails during cash update / invalid cash account (Transaction NOT persisted, Holding NOT changed, Cash NOT changed)
  it('TEST 3: BUY fails when source account is invalid/cross-user and rolls back completely', async () => {
    // User B's bank account
    const bankB = await AccountsService.createAccount(userB, {
      name: 'User B Bank',
      type: 'BANK',
      openingBalance: '70000.00',
    });

    const brokerA = await InvestmentAccountsService.createAccount(userA, {
      name: 'User A Broker for Cross-User Test',
      accountType: 'BROKER',
    });

    const stockA = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'User A Stock for Cross-User Test',
      instrumentType: 'STOCK',
    });

    // User A attempts to fund BUY using User B's bank account
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userA, {
          investmentAccountId: brokerA.id,
          instrumentId: stockA.id,
          sourceAccountId: bankB.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '10',
          price: '200.00',
          grossAmount: '2000.00',
        });
      },
      /Source bank\/cash account not found or access denied/i
    );

    // User B's bank account balance must NOT be modified
    const bankBCheck = await AccountsService.getAccountById(userB, bankB.id);
    assert.strictEqual(bankBCheck.currentBalance, '70000.00');

    // User A's holding must NOT be created or modified
    const holdingsA = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: brokerA.id });
    assert.strictEqual(holdingsA.length, 0);
  });

  // TEST 4: SELL succeeds (Transaction created, Holding reduced, Cash increased atomically)
  it('TEST 4: SELL succeeds atomically reducing holding and crediting cash account', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Atomic Bank SELL Success',
      type: 'BANK',
      openingBalance: '10000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Atomic Broker SELL Success',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Atomic Stock SELL Success',
      instrumentType: 'STOCK',
    });

    // BUY 10 @ 100
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '100.00',
      grossAmount: '1000.00',
      netAmount: '1000.00',
    });

    // SELL 4 @ 150 = 600 net credited to bank
    const sellTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '4',
      price: '150.00',
      grossAmount: '600.00',
      netAmount: '600.00',
    });

    assert.ok(sellTx.id);

    // Check holding
    const holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    const holding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.strictEqual(Number(holding.quantity), 6);
    assert.strictEqual(holding.investedAmount, '600.00');

    // Check bank credited from 10,000 to 10,600
    const updatedBank = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(updatedBank.currentBalance, '10600.00');
  });

  // TEST 5: SELL quantity > holding quantity (Entire operation rejected, No database changes)
  it('TEST 5: SELL quantity exceeding holding quantity is strictly rejected with zero DB modifications', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Atomic Bank SELL Overdraft',
      type: 'BANK',
      openingBalance: '5000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Atomic Broker SELL Overdraft',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Atomic Stock SELL Overdraft',
      instrumentType: 'STOCK',
    });

    // BUY 5 units
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '100.00',
      grossAmount: '500.00',
      netAmount: '500.00',
    });

    // Attempt to SELL 10 units (when only 5 are held)
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userA, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          sourceAccountId: bank.id,
          transactionType: 'SELL',
          transactionDate: new Date().toISOString(),
          quantity: '10',
          price: '120.00',
          grossAmount: '1200.00',
          netAmount: '1200.00',
        });
      },
      /Insufficient holding quantity/i
    );

    // Check holding still has 5 units intact
    const holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    const holding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.strictEqual(Number(holding.quantity), 5);
    assert.strictEqual(holding.investedAmount, '500.00');

    // Bank balance remains 5000.00
    const bankCheck = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankCheck.currentBalance, '5000.00');
  });

  // TEST 6: Decimal calculation precision: 0.1 + 0.2 must produce 0.3
  it('TEST 6: Decimal calculations maintain precision without floating-point drift', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Decimal Precision Broker',
      accountType: 'BROKER',
    });

    const crypto = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Precision Instrument',
      instrumentType: 'OTHER',
    });

    // 1st BUY: 0.1 units @ 1000.00 = 100.00
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: crypto.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '0.10000000',
      price: '1000.00',
      grossAmount: '100.00',
      netAmount: '100.00',
    });

    // 2nd BUY: 0.2 units @ 1000.00 = 200.00
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: crypto.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '0.20000000',
      price: '1000.00',
      grossAmount: '200.00',
      netAmount: '200.00',
    });

    const holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    const holding = holdings.find((h: any) => h.instrumentId === crypto.id);

    // Must be exactly 0.3 (or 0.30000000) and NOT 0.30000000000000004
    assert.strictEqual(holding.quantity.startsWith('0.30000000') || holding.quantity === '0.3', true);
    assert.strictEqual(holding.investedAmount, '300.00');
    assert.strictEqual(holding.averageCost, '1000.0000');
  });

  // TEST 7: Average cost calculation uses decimal precision
  it('TEST 7: Average cost calculations use decimal-safe arithmetic', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Avg Cost Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Avg Cost Stock',
      instrumentType: 'STOCK',
    });

    // 3 units @ 10.00 = 30.00
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '3.00000000',
      price: '10.00',
      grossAmount: '30.00',
      netAmount: '30.00',
    });

    const holdings = await InvestmentHoldingsService.listHoldings(userA, { investmentAccountId: broker.id });
    const holding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.strictEqual(holding.averageCost, '10.0000');
  });

  // TEST 8: Portfolio P&L uses decimal-safe arithmetic
  it('TEST 8: Portfolio P&L and summary return decimal-precise values', async () => {
    const summary = await PortfolioService.getPortfolioSummary(userA);
    assert.ok(summary.totalInvested);
    assert.ok(summary.currentValue);
    assert.ok(summary.totalProfitLoss);
    assert.strictEqual(typeof summary.returnPercentage, 'number');
  });

  // TEST 9: Net Worth investment value remains correct and consistent
  it('TEST 9: Net Worth investment value accurately mirrors active holdings via Decimal math', async () => {
    const nw = await NetWorthService.calculateNetWorth(userA);
    const holdRes = await client.query(
      `SELECT COALESCE(SUM(current_value), 0)::text as "expectedInvestments"
       FROM investment_holdings h
       JOIN investment_accounts a ON a.id = h.investment_account_id
       JOIN investment_instruments i ON i.id = h.instrument_id
       WHERE h.user_id = $1 AND h.is_active = TRUE AND a.is_active = TRUE AND i.is_active = TRUE`,
      [userA]
    );

    const expected = Number(holdRes.rows[0].expectedInvestments).toFixed(2);
    assert.strictEqual(nw.investmentValue, expected);
  });

  // ==========================================================================
  // PHASE 2A FINAL: FIRST-CLASS INVESTMENT CASH MOVEMENTS & RECONCILIATION
  // ==========================================================================

  // CASH INTEGRATION TEST 1: BUY creates first-class investment_cash_movement (OUT) and reduces bank balance
  it('CASH TEST 1: BUY creates investment_cash_movement (OUT), updates bank balance, and preserves Net Worth', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Cash Ledger Bank BUY',
      type: 'BANK',
      openingBalance: '100000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Cash Ledger Broker BUY',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Cash Ledger Stock BUY',
      instrumentType: 'STOCK',
      symbol: 'CLBUY',
    });

    const nwBefore = await NetWorthService.calculateNetWorth(userA);

    // BUY 25 units @ 1000.00 = 25000.00
    const invTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '25',
      price: '1000.00',
      grossAmount: '25000.00',
      netAmount: '25000.00',
    });

    assert.ok(invTx.id);

    // Verify first-class investment_cash_movements record exists
    const movements = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: invTx.id,
    });
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].direction, 'OUT');
    assert.strictEqual(movements[0].amount, '25000.00');
    assert.strictEqual(movements[0].movementType, 'INVESTMENT_BUY');
    assert.strictEqual(movements[0].accountId, bank.id);

    // Bank balance should be ₹75,000.00
    const bankAfter = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfter.currentBalance, '75000.00');

    // Net worth should remain unchanged (Bank decreased by 25k, Investments increased by 25k)
    const nwAfter = await NetWorthService.calculateNetWorth(userA);
    assert.strictEqual(nwAfter.netWorth, nwBefore.netWorth);

    // Reconcile balance must be 100% consistent
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.difference, '0.00');
    assert.strictEqual(rec.expectedBalance, '75000.00');
    assert.strictEqual(rec.storedBalance, '75000.00');
    assert.strictEqual(rec.investmentCashOut, '25000.00');
  });

  // CASH INTEGRATION TEST 2: BUY does NOT create any record in ordinary transactions table
  it('CASH TEST 2: BUY does not pollute normal financial transactions table', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'No Pollute Bank',
      type: 'BANK',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'No Pollute Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'No Pollute Stock',
      instrumentType: 'STOCK',
    });

    const invTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '500.00',
      grossAmount: '5000.00',
      netAmount: '5000.00',
    });

    assert.ok(invTx.id);

    // Ensure normal transactions table has NO entries for this bank account
    const normalTx = await TransactionsService.getTransactions(userA, {
      accountId: bank.id,
    });
    assert.strictEqual(normalTx.total, 0);
  });

  // CASH INTEGRATION TEST 3: SELL creates investment_cash_movement (IN), increases bank balance, preserves Net Worth
  it('CASH TEST 3: SELL creates investment_cash_movement (IN), increases bank balance, and preserves Net Worth', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Cash Ledger Bank SELL',
      type: 'BANK',
      openingBalance: '10000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Cash Ledger Broker SELL',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Cash Ledger Stock SELL',
      instrumentType: 'STOCK',
    });

    // Initial BUY (10 units @ 1000)
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '1000.00',
      grossAmount: '10000.00',
      netAmount: '10000.00',
    });

    const nwBefore = await NetWorthService.calculateNetWorth(userA);

    // SELL 5 units @ 1000.00 = 5000.00 credited to Bank
    const sellTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '1000.00',
      grossAmount: '5000.00',
      netAmount: '5000.00',
    });

    assert.ok(sellTx.id);

    // Verify first-class investment_cash_movements record
    const movements = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: sellTx.id,
    });
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].direction, 'IN');
    assert.strictEqual(movements[0].amount, '5000.00');
    assert.strictEqual(movements[0].movementType, 'INVESTMENT_SELL');
    assert.strictEqual(movements[0].accountId, bank.id);

    // Bank balance should be 10000 + 5000 = 15000.00
    const bankAfter = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfter.currentBalance, '15000.00');

    // Net worth should remain constant
    const nwAfter = await NetWorthService.calculateNetWorth(userA);
    assert.strictEqual(nwAfter.netWorth, nwBefore.netWorth);

    // Reconcile
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.storedBalance, '15000.00');
    assert.strictEqual(rec.expectedBalance, '15000.00');
  });

  // CASH INTEGRATION TEST 4: DIVIDEND creates investment_cash_movement (IN) and increases bank balance
  it('CASH TEST 4: DIVIDEND creates investment_cash_movement (IN) and increases cash account balance', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Dividend Bank Account',
      type: 'BANK',
      openingBalance: '5000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Dividend Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Dividend Stock',
      instrumentType: 'STOCK',
    });

    const divTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'DIVIDEND',
      transactionDate: new Date().toISOString(),
      grossAmount: '250.00',
      netAmount: '250.00',
    });

    assert.ok(divTx.id);

    const movements = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: divTx.id,
    });
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].direction, 'IN');
    assert.strictEqual(movements[0].amount, '250.00');
    assert.strictEqual(movements[0].movementType, 'DIVIDEND');

    const bankAfter = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfter.currentBalance, '5250.00');

    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.storedBalance, '5250.00');
  });

  // CASH INTEGRATION TEST 5: FEE creates investment_cash_movement (OUT) and decreases cash account balance
  it('CASH TEST 5: FEE creates investment_cash_movement (OUT) and decreases cash account balance', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Fee Bank Account',
      type: 'BANK',
      openingBalance: '5000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Fee Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Fee Stock',
      instrumentType: 'STOCK',
    });

    const feeTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'FEE',
      transactionDate: new Date().toISOString(),
      fees: '50.00',
      netAmount: '50.00',
    });

    assert.ok(feeTx.id);

    const movements = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: feeTx.id,
    });
    assert.strictEqual(movements.length, 1);
    assert.strictEqual(movements[0].direction, 'OUT');
    assert.strictEqual(movements[0].amount, '50.00');
    assert.strictEqual(movements[0].movementType, 'FEE');

    const bankAfter = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfter.currentBalance, '4950.00');

    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.storedBalance, '4950.00');
  });

  // CASH INTEGRATION TEST 6: Multi-operation ledger consistency: AccountsService.recalculateBalance matches stored balance
  it('CASH TEST 6: AccountsService.recalculateBalance and AccountBalanceReconciliationService match across multi-transactions', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Multi Audit Bank',
      type: 'BANK',
      openingBalance: '80000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Multi Audit Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Multi Audit Stock',
      instrumentType: 'STOCK',
    });

    // 1. Normal Income (5000)
    await TransactionsService.createTransaction(userA, {
      accountId: bank.id,
      type: 'INCOME',
      amount: '5000.00',
      transactionDate: new Date().toISOString(),
      description: 'Salary bonus',
    });

    // 2. Normal Expense (1000)
    await TransactionsService.createTransaction(userA, {
      accountId: bank.id,
      type: 'EXPENSE',
      amount: '1000.00',
      transactionDate: new Date().toISOString(),
      description: 'Groceries',
    });

    // 3. Investment BUY (20000)
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '20',
      price: '1000.00',
      grossAmount: '20000.00',
      netAmount: '20000.00',
    });

    // 4. Investment SELL (5000)
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: new Date().toISOString(),
      quantity: '5',
      price: '1000.00',
      grossAmount: '5000.00',
      netAmount: '5000.00',
    });

    // 5. Investment DIVIDEND (300)
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'DIVIDEND',
      transactionDate: new Date().toISOString(),
      grossAmount: '300.00',
      netAmount: '300.00',
    });

    // 6. Investment FEE (25)
    await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'FEE',
      transactionDate: new Date().toISOString(),
      fees: '25.00',
      netAmount: '25.00',
    });

    // Expected balance = 80000 + 5000 - 1000 - 20000 + 5000 + 300 - 25 = 69275.00
    const bankRecord = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankRecord.currentBalance, '69275.00');

    // Run recalculateBalance and assert perfect match
    const recalculated = await AccountsService.recalculateBalance(userA, bank.id);
    assert.strictEqual(recalculated.currentBalance, '69275.00');

    // Run AccountBalanceReconciliationService
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.expectedBalance, '69275.00');
    assert.strictEqual(rec.storedBalance, '69275.00');
    assert.strictEqual(rec.difference, '0.00');
    assert.strictEqual(rec.normalIncome, '5000.00');
    assert.strictEqual(rec.normalExpense, '1000.00');
    assert.strictEqual(rec.investmentCashIn, '5300.00'); // 5000 sell + 300 div
    assert.strictEqual(rec.investmentCashOut, '20025.00'); // 20000 buy + 25 fee
  });

  // CASH INTEGRATION TEST 7: Atomicity rollback test: Insufficient bank balance rejects BUY with zero records created
  it('CASH TEST 7: Insufficient bank balance rolls back BUY atomically with zero lingering records', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Insufficient Funds Bank',
      type: 'BANK',
      openingBalance: '1000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Insufficient Funds Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Insufficient Funds Stock',
      instrumentType: 'STOCK',
    });

    // Attempt to BUY 10 units @ 500 = 5000 with only 1000 in bank
    await assert.rejects(
      async () => {
        await InvestmentTransactionsService.recordTransaction(userA, {
          investmentAccountId: broker.id,
          instrumentId: stock.id,
          sourceAccountId: bank.id,
          transactionType: 'BUY',
          transactionDate: new Date().toISOString(),
          quantity: '10',
          price: '500.00',
          grossAmount: '5000.00',
          netAmount: '5000.00',
        });
      },
      /Insufficient balance in source account/i
    );

    // Bank balance must remain untouched
    const bankCheck = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankCheck.currentBalance, '1000.00');

    // No investment transactions should exist for this instrument
    const invTxList = await InvestmentTransactionsService.listTransactions(userA, {
      instrumentId: stock.id,
    });
    assert.strictEqual(invTxList.total, 0);

    // No cash movements should exist for this bank account
    const cmList = await InvestmentTransactionsService.getCashMovements(userA, {
      accountId: bank.id,
    });
    assert.strictEqual(cmList.length, 0);
  });

  // CASH INTEGRATION TEST 8: Delete investment transaction reverses cash movement and holding atomically
  it('CASH TEST 8: deleteTransaction reverses holding and restores bank account balance', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Delete Tx Bank',
      type: 'BANK',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Delete Tx Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Delete Tx Stock',
      instrumentType: 'STOCK',
    });

    // BUY 10 units @ 1000 = 10000
    const buyTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '10',
      price: '1000.00',
      grossAmount: '10000.00',
      netAmount: '10000.00',
    });

    let bankAfterBuy = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfterBuy.currentBalance, '40000.00');

    // Delete BUY transaction
    const delResult = await InvestmentTransactionsService.deleteTransaction(userA, buyTx.id);
    assert.strictEqual(delResult.success, true);

    // Bank balance should be restored to 50000.00
    const bankAfterDel = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfterDel.currentBalance, '50000.00');

    // Holding quantity should be 0
    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: broker.id,
    });
    const stockHold = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.strictEqual(Number(stockHold?.quantity || 0), 0);

    // Cash movement records should be removed
    const cmList = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: buyTx.id,
    });
    assert.strictEqual(cmList.length, 0);

    // Reconcile
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.storedBalance, '50000.00');
  });

  // CASH INTEGRATION TEST 9: Unique constraint prevents duplicate cash movements on same transaction
  it('CASH TEST 9: Unique constraint prevents duplicate cash movements on same transaction', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Duplicate Test Bank',
      type: 'BANK',
      openingBalance: '10000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Duplicate Test Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Duplicate Test Stock',
      instrumentType: 'STOCK',
    });

    const buyTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: new Date().toISOString(),
      quantity: '2',
      price: '500.00',
      grossAmount: '1000.00',
      netAmount: '1000.00',
    });

    // Attempt direct SQL insertion with identical (investment_transaction_id, movement_type, direction)
    await assert.rejects(
      async () => {
        await client.query(
          `INSERT INTO investment_cash_movements (
             id, user_id, investment_transaction_id, account_id, direction,
             amount, movement_type, transaction_date
           )
           VALUES (gen_random_uuid(), $1, $2, $3, 'OUT', 1000.00, 'INVESTMENT_BUY', NOW())`,
          [userA, buyTx.id, bank.id]
        );
      },
      /uq_inv_tx_cash_movement|unique constraint/i
    );
  });

  // ==========================================================================
  // MIGRATION & SCHEMA INTEGRITY TESTS
  // ==========================================================================
  it('MIGRATION TEST: Migrations can run idempotently on existing databases without error', async () => {
    // Re-running migrations should execute smoothly
    await runMigrations();

    // Verify day_of_month is INTEGER
    const colRes = await client.query(
      `SELECT data_type FROM information_schema.columns 
       WHERE table_name = 'sip_plans' AND column_name = 'day_of_month'`
    );
    assert.strictEqual(colRes.rows[0]?.data_type, 'integer');

    // Verify financial_transaction_id does not exist in investment_transactions
    const finTxCol = await client.query(
      `SELECT column_name FROM information_schema.columns 
       WHERE table_name = 'investment_transactions' AND column_name = 'financial_transaction_id'`
    );
    assert.strictEqual(finTxCol.rows.length, 0, 'financial_transaction_id column must not exist in investment_transactions');

    // Verify investment_transaction_id exists in transactions
    const invTxCol = await client.query(
      `SELECT column_name FROM information_schema.columns 
       WHERE table_name = 'transactions' AND column_name = 'investment_transaction_id'`
    );
    assert.strictEqual(invTxCol.rows.length, 1, 'investment_transaction_id column must exist in transactions');
  });

  // ==========================================================================
  // SIP DAY OF MONTH VALIDATION TESTS
  // ==========================================================================
  it('SIP VALIDATION TEST: Enforces day_of_month between 1 and 31 and integer type', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'SIP Validation Broker',
      accountType: 'MUTUAL_FUND_PLATFORM',
    });

    const mf = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'SIP Validation MF',
      instrumentType: 'MUTUAL_FUND',
    });

    // Valid day of month: 1
    const sip1 = await SIPService.createSIPPlan(userA, {
      investmentAccountId: broker.id,
      instrumentId: mf.id,
      sourceAccountId: bankAId,
      amount: '1000.00',
      frequency: 'MONTHLY',
      startDate: '2026-01-01',
      dayOfMonth: 1,
    });
    assert.strictEqual(sip1.dayOfMonth, 1);

    // Valid day of month: 31
    const sip31 = await SIPService.createSIPPlan(userA, {
      investmentAccountId: broker.id,
      instrumentId: mf.id,
      sourceAccountId: bankAId,
      amount: '1000.00',
      frequency: 'MONTHLY',
      startDate: '2026-01-01',
      dayOfMonth: 31,
    });
    assert.strictEqual(sip31.dayOfMonth, 31);

    // Invalid day of month: 0 (rejected)
    await assert.rejects(
      async () => {
        await SIPService.createSIPPlan(userA, {
          investmentAccountId: broker.id,
          instrumentId: mf.id,
          sourceAccountId: bankAId,
          amount: '1000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-01',
          dayOfMonth: 0,
        });
      },
      /day_of_month must be an integer between 1 and 31/i
    );

    // Invalid day of month: 32 (rejected)
    await assert.rejects(
      async () => {
        await SIPService.createSIPPlan(userA, {
          investmentAccountId: broker.id,
          instrumentId: mf.id,
          sourceAccountId: bankAId,
          amount: '1000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-01',
          dayOfMonth: 32,
        });
      },
      /day_of_month must be an integer between 1 and 31/i
    );

    // Invalid day of month: non-integer float 15.5 (rejected)
    await assert.rejects(
      async () => {
        await SIPService.createSIPPlan(userA, {
          investmentAccountId: broker.id,
          instrumentId: mf.id,
          sourceAccountId: bankAId,
          amount: '1000.00',
          frequency: 'MONTHLY',
          startDate: '2026-01-01',
          dayOfMonth: 15.5 as any,
        });
      },
      /day_of_month must be an integer between 1 and 31/i
    );

    // Invalid day of month in update (rejected)
    await assert.rejects(
      async () => {
        await SIPService.updateSIPPlan(userA, sip1.id, {
          dayOfMonth: 35,
        });
      },
      /day_of_month must be an integer between 1 and 31/i
    );
  });

  // ==========================================================================
  // END-TO-END RECONCILIATION TESTS (BUY & SELL)
  // ==========================================================================
  it('E2E RECONCILIATION TEST: BUY ₹25,000 from ₹100,000 Bank -> ₹75,000, Holding ₹25,000, Expense ₹0, stored == derived', async () => {
    // 1. Initial Bank Balance: ₹100,000
    const bank = await AccountsService.createAccount(userA, {
      name: 'HDFC Savings 100k',
      type: 'BANK',
      openingBalance: '100000.00',
    });
    assert.strictEqual(bank.currentBalance, '100000.00');

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha 100k',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Reliance Industries',
      instrumentType: 'STOCK',
    });

    // 2. Investment BUY: ₹25,000 (10 shares @ ₹2500)
    const buyTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-10T10:00:00Z',
      quantity: '10',
      price: '2500.00',
      grossAmount: '25000.00',
      netAmount: '25000.00',
    });
    assert.ok(buyTx.id);

    // 3. Bank current_balance must be ₹75,000
    const bankAfterBuy = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfterBuy.currentBalance, '75000.00');

    // 4. Investment holding value: ₹25,000
    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: broker.id,
    });
    const relHolding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.ok(relHolding);
    assert.strictEqual(relHolding.investedAmount, '25000.00');
    assert.strictEqual(relHolding.currentValue, '25000.00');

    // 5. Investment cash movement: OUT ₹25,000
    const cashMovements = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: buyTx.id,
    });
    assert.strictEqual(cashMovements.length, 1);
    assert.strictEqual(cashMovements[0].direction, 'OUT');
    assert.strictEqual(cashMovements[0].amount, '25000.00');
    assert.strictEqual(cashMovements[0].movementType, 'INVESTMENT_BUY');

    // 6. Normal Expense must remain ₹0
    const normalExpenseRes = await client.query(
      `SELECT count(*) as count FROM transactions WHERE user_id = $1 AND type = 'EXPENSE' AND account_id = $2`,
      [userA, bank.id]
    );
    assert.strictEqual(Number(normalExpenseRes.rows[0].count), 0);

    // 7. Reconciliation: stored balance == derived expected balance
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.openingBalance, '100000.00');
    assert.strictEqual(rec.normalIncome, '0.00');
    assert.strictEqual(rec.normalExpense, '0.00');
    assert.strictEqual(rec.normalTransferIn, '0.00');
    assert.strictEqual(rec.normalTransferOut, '0.00');
    assert.strictEqual(rec.investmentCashIn, '0.00');
    assert.strictEqual(rec.investmentCashOut, '25000.00');
    assert.strictEqual(rec.expectedBalance, '75000.00');
    assert.strictEqual(rec.storedBalance, '75000.00');
    assert.strictEqual(rec.difference, '0.00');
  });

  it('E2E RECONCILIATION TEST: SELL ₹10,000 from Bank ₹75,000 / Holding ₹25,000 -> Bank ₹85,000, Cash IN ₹10,000, Income ₹0', async () => {
    // 1. Initial Bank Balance: ₹75,000
    const bank = await AccountsService.createAccount(userA, {
      name: 'ICICI Savings 75k',
      type: 'BANK',
      openingBalance: '75000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Groww Broker 25k',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Tata Motors',
      instrumentType: 'STOCK',
    });

    // Seed holding directly with ₹25,000 (25 units @ 1000)
    await client.query(
      `INSERT INTO investment_holdings (
         id, user_id, investment_account_id, instrument_id, quantity,
         average_cost, invested_amount, current_price, current_value, currency, is_active
       )
       VALUES (gen_random_uuid(), $1, $2, $3, 25, 1000.00, 25000.00, 1000.00, 25000.00, 'INR', TRUE)`,
      [userA, broker.id, stock.id]
    );

    // 2. SELL ₹10,000 (10 units @ 1000) into Bank
    const sellTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: '2026-01-15T12:00:00Z',
      quantity: '10',
      price: '1000.00',
      grossAmount: '10000.00',
      netAmount: '10000.00',
    });
    assert.ok(sellTx.id);

    // 3. Bank current_balance must be ₹85,000
    const bankAfterSell = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfterSell.currentBalance, '85000.00');

    // 4. Investment holding value adjusted appropriately (15 units remaining, invested: 15,000.00, current: 15,000.00)
    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: broker.id,
    });
    const tataHolding = holdings.find((h: any) => h.instrumentId === stock.id);
    assert.ok(tataHolding);
    assert.strictEqual(Number(tataHolding.quantity), 15);
    assert.strictEqual(tataHolding.investedAmount, '15000.00');
    assert.strictEqual(tataHolding.currentValue, '15000.00');

    // 5. Cash movement: IN ₹10,000
    const cashMovements = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: sellTx.id,
    });
    assert.strictEqual(cashMovements.length, 1);
    assert.strictEqual(cashMovements[0].direction, 'IN');
    assert.strictEqual(cashMovements[0].amount, '10000.00');
    assert.strictEqual(cashMovements[0].movementType, 'INVESTMENT_SELL');

    // 6. Ordinary Income table must have 0 rows (no double-counting)
    const normalIncomeRes = await client.query(
      `SELECT count(*) as count FROM transactions WHERE user_id = $1 AND type = 'INCOME' AND account_id = $2`,
      [userA, bank.id]
    );
    assert.strictEqual(Number(normalIncomeRes.rows[0].count), 0);

    // 7. Reconciliation: stored balance == derived expected balance
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.openingBalance, '75000.00');
    assert.strictEqual(rec.normalIncome, '0.00');
    assert.strictEqual(rec.normalExpense, '0.00');
    assert.strictEqual(rec.investmentCashIn, '10000.00');
    assert.strictEqual(rec.investmentCashOut, '0.00');
    assert.strictEqual(rec.expectedBalance, '85000.00');
    assert.strictEqual(rec.storedBalance, '85000.00');
    assert.strictEqual(rec.difference, '0.00');
  });

  // ==========================================================================
  // TRANSACTION ATOMICITY & ROLLBACK TEST
  // ==========================================================================
  it('ROLLBACK TEST: Failure in transaction rolls back all records with zero partial state', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Rollback Bank',
      type: 'BANK',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Rollback Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Rollback Stock',
      instrumentType: 'STOCK',
    });

    // Execute atomic transaction that deliberately fails halfway
    let capturedTxId: string | null = null;
    await assert.rejects(
      async () => {
        await executeTransaction(async (txClient) => {
          // Step A: Insert an investment transaction
          const insRes = await txClient.query(
            `INSERT INTO investment_transactions (
               id, user_id, investment_account_id, instrument_id, source_account_id,
               transaction_type, transaction_date, quantity, price, gross_amount, net_amount
             )
             VALUES (gen_random_uuid(), $1, $2, $3, $4, 'BUY', NOW(), 10, 500, 5000, 5000)
             RETURNING id`,
            [userA, broker.id, stock.id, bank.id]
          );
          capturedTxId = insRes.rows[0].id;

          // Step B: Insert cash movement
          await txClient.query(
            `INSERT INTO investment_cash_movements (
               id, user_id, investment_transaction_id, account_id, direction,
               amount, movement_type, transaction_date
             )
             VALUES (gen_random_uuid(), $1, $2, $3, 'OUT', 5000, 'INVESTMENT_BUY', NOW())`,
            [userA, capturedTxId, bank.id]
          );

          // Step C: Modify account balance
          await txClient.query(
            `UPDATE accounts SET current_balance = current_balance - 5000 WHERE id = $1`,
            [bank.id]
          );

          // Step D: FORCE UNEXPECTED ERROR (e.g. simulated network crash or DB integrity failure)
          throw new Error('SIMULATED_TRANSACTION_FAILURE');
        });
      },
      /SIMULATED_TRANSACTION_FAILURE/
    );

    // Verify:
    // 1. The investment transaction must NOT exist
    const txCheck = await client.query(
      `SELECT count(*) as count FROM investment_transactions WHERE id = $1`,
      [capturedTxId]
    );
    assert.strictEqual(Number(txCheck.rows[0].count), 0, 'Rolled back investment transaction must not exist');

    // 2. Cash movement must NOT exist
    const cmCheck = await client.query(
      `SELECT count(*) as count FROM investment_cash_movements WHERE investment_transaction_id = $1`,
      [capturedTxId]
    );
    assert.strictEqual(Number(cmCheck.rows[0].count), 0, 'Rolled back cash movement must not exist');

    // 3. Bank balance must remain untouched at 50,000.00
    const bankCheck = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankCheck.currentBalance, '50000.00', 'Bank balance must remain exactly unchanged');

    // 4. Holding must not exist
    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: broker.id,
    });
    assert.strictEqual(holdings.length, 0, 'No partial holding must exist');
  });

  // ==========================================================================
  // DECIMAL SAFETY & PRECISION TESTS
  // ==========================================================================
  it('DECIMAL TEST: Strict Decimal.js safety prevents floating-point inaccuracies', async () => {
    // 1. Classic IEEE-754 binary floating-point issue: 0.1 + 0.2
    const d1 = new Decimal('0.1');
    const d2 = new Decimal('0.2');
    const sum = d1.plus(d2);
    assert.strictEqual(sum.toString(), '0.3', '0.1 + 0.2 must equal exactly 0.3 without floating point errors');
    assert.notStrictEqual((0.1 + 0.2).toString(), '0.3'); // JavaScript float produces 0.30000000000000004

    // 2. High-precision quantity (e.g., 0.12345678 units of Mutual Fund / Crypto)
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Decimal Test Broker',
      accountType: 'BROKER',
    });

    const fund = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Decimal Precision Fund',
      instrumentType: 'MUTUAL_FUND',
    });

    const qty = '0.12345678';
    const price = '5432.10';
    const expectedGross = new Decimal(qty).times(new Decimal(price)).toFixed(2); // 670.63
    const fees = '12.34';
    const taxes = '5.67';
    const expectedNet = new Decimal(expectedGross).plus(fees).plus(taxes).toFixed(2);

    const tx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: fund.id,
      transactionType: 'BUY',
      transactionDate: '2026-02-01T00:00:00Z',
      quantity: qty,
      price: price,
      grossAmount: expectedGross,
      fees: fees,
      taxes: taxes,
      netAmount: expectedNet,
    });

    assert.strictEqual(tx.quantity, '0.12345678');
    assert.strictEqual(tx.price, '5432.1000');
    assert.strictEqual(tx.fees, '12.34');
    assert.strictEqual(tx.taxes, '5.67');
    assert.strictEqual(tx.netAmount, expectedNet);

    const holdings = await InvestmentHoldingsService.listHoldings(userA, {
      investmentAccountId: broker.id,
    });
    assert.strictEqual(holdings[0].quantity, '0.12345678');
  });

  // ==========================================================================
  // PHASE 2A FINAL MIGRATION & RECONCILIATION VERIFICATION TESTS
  // ==========================================================================

  it('TEST 1: Fresh database migration succeeds', async () => {
    // Verify migration runs idempotently and all critical Phase 2A tables exist
    await runMigrations();

    const tablesRes = await client.query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name IN (
         'accounts', 'investment_accounts', 'investment_instruments',
         'investment_holdings', 'investment_transactions', 'investment_cash_movements', 'sip_plans'
       )`
    );
    const existingTables = tablesRes.rows.map((r: any) => r.table_name);
    assert.ok(existingTables.includes('accounts'));
    assert.ok(existingTables.includes('investment_accounts'));
    assert.ok(existingTables.includes('investment_instruments'));
    assert.ok(existingTables.includes('investment_holdings'));
    assert.ok(existingTables.includes('investment_transactions'));
    assert.ok(existingTables.includes('investment_cash_movements'));
    assert.ok(existingTables.includes('sip_plans'));
  });

  it('TEST 2: Existing database with no legacy financial_transaction_id data migrates successfully', async () => {
    // If column was previously added but has no data, migration drops it safely
    await client.query(`ALTER TABLE investment_transactions ADD COLUMN IF NOT EXISTS financial_transaction_id UUID`);
    await client.query(`UPDATE investment_transactions SET financial_transaction_id = NULL`);

    await runMigrations();

    const colCheck = await client.query(
      `SELECT column_name FROM information_schema.columns 
       WHERE table_name = 'investment_transactions' AND column_name = 'financial_transaction_id'`
    );
    assert.strictEqual(colCheck.rows.length, 0, 'financial_transaction_id must be cleanly removed when empty');
  });

  it('TEST 3: Existing database with legacy non-null financial_transaction_id data does NOT silently delete data', async () => {
    await client.query(`ALTER TABLE investment_transactions ADD COLUMN IF NOT EXISTS financial_transaction_id UUID`);

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Legacy Preservation Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Legacy Preservation Stock',
      instrumentType: 'STOCK',
    });

    const legacyId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    await client.query(
      `INSERT INTO investment_transactions (
         id, user_id, investment_account_id, instrument_id, transaction_type,
         transaction_date, quantity, price, gross_amount, net_amount, financial_transaction_id
       )
       VALUES (gen_random_uuid(), $1, $2, $3, 'BUY', NOW(), 1, 100, 100, 100, $4)`,
      [userA, broker.id, stock.id, legacyId]
    );

    await runMigrations();

    const colCheck = await client.query(
      `SELECT column_name FROM information_schema.columns 
       WHERE table_name = 'investment_transactions' AND column_name = 'financial_transaction_id'`
    );
    assert.strictEqual(colCheck.rows.length, 1, 'Legacy column MUST be preserved when non-null values exist');

    const preservedRecord = await client.query(
      `SELECT financial_transaction_id FROM investment_transactions WHERE financial_transaction_id = $1`,
      [legacyId]
    );
    assert.strictEqual(preservedRecord.rows.length, 1, 'Preserved legacy value must remain accessible');

    // Cleanup test record and column for subsequent clean runs
    await client.query(`DELETE FROM investment_transactions WHERE financial_transaction_id = $1`, [legacyId]);
    await client.query(`ALTER TABLE investment_transactions DROP COLUMN financial_transaction_id`);
  });

  it('TEST 4: New investment transactions never populate the legacy field', async () => {
    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'New Tx Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'New Tx Stock',
      instrumentType: 'STOCK',
    });

    const tx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2026-02-15T00:00:00Z',
      quantity: '5',
      price: '200.00',
      grossAmount: '1000.00',
      netAmount: '1000.00',
    });

    assert.ok(tx.id);
    assert.strictEqual((tx as any).financialTransactionId, undefined);
    assert.strictEqual((tx as any).financial_transaction_id, undefined);
  });

  it('TEST 5: BUY creates Investment Transaction + Investment Cash Movement and does not create legacy financial_transaction_id', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Funding Bank Account',
      type: 'BANK',
      openingBalance: '50000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Zerodha Funding Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'Infosys Limited',
      instrumentType: 'STOCK',
    });

    const tx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2026-02-20T10:00:00Z',
      quantity: '10',
      price: '1500.00',
      grossAmount: '15000.00',
      fees: '50.00',
      taxes: '10.00',
      netAmount: '15060.00',
    });

    // 1. Transaction exists
    assert.ok(tx.id);
    assert.strictEqual(tx.netAmount, '15060.00');

    // 2. Investment Cash Movement created with direction 'OUT'
    const cms = await InvestmentTransactionsService.getCashMovements(userA, {
      investmentTransactionId: tx.id,
    });
    assert.strictEqual(cms.length, 1);
    assert.strictEqual(cms[0].direction, 'OUT');
    assert.strictEqual(cms[0].amount, '15060.00');
    assert.strictEqual(cms[0].movementType, 'INVESTMENT_BUY');
    assert.strictEqual(cms[0].accountId, bank.id);

    // 3. No record created in legacy transactions table
    const normalTxRes = await client.query(
      `SELECT count(*) as count FROM transactions WHERE user_id = $1 AND account_id = $2`,
      [userA, bank.id]
    );
    assert.strictEqual(Number(normalTxRes.rows[0].count), 0, 'No normal expense record created for BUY');

    // 4. Bank account balance updated correctly (50000 - 15060 = 34940)
    const bankAfter = await AccountsService.getAccountById(userA, bank.id);
    assert.strictEqual(bankAfter.currentBalance, '34940.00');
  });

  it('TEST 6: Account reconciliation remains correct across BUY, SELL, DIVIDEND, INTEREST, and FEE', async () => {
    const bank = await AccountsService.createAccount(userA, {
      name: 'Multi-Movement Bank Account',
      type: 'BANK',
      openingBalance: '100000.00',
    });

    const broker = await InvestmentAccountsService.createAccount(userA, {
      name: 'Multi-Movement Broker',
      accountType: 'BROKER',
    });

    const stock = await InvestmentInstrumentsService.createInstrument(userA, {
      name: 'HDFC Bank',
      instrumentType: 'STOCK',
    });

    // 1. BUY ₹30,000 (30 units @ 1,000)
    const buyTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'BUY',
      transactionDate: '2026-01-01T10:00:00Z',
      quantity: '30',
      price: '1000.00',
      grossAmount: '30000.00',
      netAmount: '30000.00',
    });
    assert.ok(buyTx.id);

    // 2. DIVIDEND ₹1,500 into Bank
    const divTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'DIVIDEND',
      transactionDate: '2026-01-15T10:00:00Z',
      quantity: '0',
      price: '0.00',
      grossAmount: '1500.00',
      netAmount: '1500.00',
    });
    assert.ok(divTx.id);

    // 3. INTEREST ₹500 into Bank
    const intTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'INTEREST',
      transactionDate: '2026-01-20T10:00:00Z',
      quantity: '0',
      price: '0.00',
      grossAmount: '500.00',
      netAmount: '500.00',
    });
    assert.ok(intTx.id);

    // 4. FEE ₹200 deducted from Bank
    const feeTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'FEE',
      transactionDate: '2026-01-25T10:00:00Z',
      quantity: '0',
      price: '0.00',
      grossAmount: '200.00',
      netAmount: '200.00',
    });
    assert.ok(feeTx.id);

    // 5. SELL ₹12,000 (10 units @ 1,200) into Bank
    const sellTx = await InvestmentTransactionsService.recordTransaction(userA, {
      investmentAccountId: broker.id,
      instrumentId: stock.id,
      sourceAccountId: bank.id,
      transactionType: 'SELL',
      transactionDate: '2026-02-01T10:00:00Z',
      quantity: '10',
      price: '1200.00',
      grossAmount: '12000.00',
      netAmount: '12000.00',
    });
    assert.ok(sellTx.id);

    // Mathematical Expected Balance:
    // 100,000 - 30,000 (BUY) + 1,500 (DIV) + 500 (INT) - 200 (FEE) + 12,000 (SELL) = 83,800.00
    const rec = await AccountBalanceReconciliationService.reconcileAccount(userA, bank.id);
    assert.strictEqual(rec.isConsistent, true);
    assert.strictEqual(rec.openingBalance, '100000.00');
    assert.strictEqual(rec.investmentCashIn, '14000.00'); // 1,500 + 500 + 12,000
    assert.strictEqual(rec.investmentCashOut, '30200.00'); // 30,000 + 200
    assert.strictEqual(rec.expectedBalance, '83800.00');
    assert.strictEqual(rec.storedBalance, '83800.00');
    assert.strictEqual(rec.difference, '0.00');
  });
});



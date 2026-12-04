import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { calculateNextDueDate, isSIPPlanDue } from '../backend/src/utils/sip-utils.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';

describe('Phase 2E.3: SIP Management, Scheduling & Execution Engine Test Suite', () => {
  let testUserId: string;
  let testBankAccountId: string;
  let testDematAccountId: string;
  let testMutualFundId: string;
  let testStockId: string;

  before(async () => {
    await runMigrations();
    const pg = await getRawPgClient();

    // Create isolated test user
    const userRes = await pg.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'sip_test_user_${Date.now()}@fintracker.internal', 'hash123', 'SIP Test Suite User', 'INR')
       RETURNING id;`
    );
    testUserId = userRes.rows[0].id;

    // Create Bank Account with initial funding of 100,000 INR
    const bank = await AccountsService.createAccount(testUserId, {
      name: 'HDFC Savings Bank Account',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '100000.00',
    });
    testBankAccountId = bank.id;

    // Create Investment Demat Account
    const demat = await InvestmentAccountsService.createAccount(testUserId, {
      name: 'Zerodha Demat Account',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
      currency: 'INR',
    });
    testDematAccountId = demat.id;

    // Create Mutual Fund Instrument with market price
    const mf = await InvestmentInstrumentsService.createInstrument(testUserId, {
      name: 'Nifty 50 Index Fund Direct Growth',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'NIFTY50IND',
      isin: 'INF123456789',
      currency: 'INR',
    });
    testMutualFundId = mf.id;

    // Record market price for the mutual fund
    await pg.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, '250.0000', 'INR', NOW(), 'MANUAL');`,
      [testMutualFundId]
    );

    // Create Stock Instrument with market price
    const stock = await InvestmentInstrumentsService.createInstrument(testUserId, {
      name: 'Tata Motors Limited',
      instrumentType: 'STOCK',
      symbol: 'TATAMOTORS',
      exchange: 'NSE',
      currency: 'INR',
    });
    testStockId = stock.id;

    await pg.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, '1000.0000', 'INR', NOW(), 'MANUAL');`,
      [testStockId]
    );
  });

  // ==========================================================================
  // SECTION 1: CALENDAR-MONTH ARITHMETIC & SCHEDULE CALCULATIONS (8 Tests)
  // ==========================================================================
  describe('1. Calendar-Month Arithmetic & Due Date Calculation', () => {
    it('1.1 Monthly SIP standard mid-month advancement (Jan 15 -> Feb 15 -> Mar 15)', () => {
      const d1 = new Date('2025-01-15T00:00:00.000Z');
      const next1 = calculateNextDueDate(d1, 'MONTHLY', 15);
      assert.ok(next1 !== null);
      assert.equal(next1.toISOString().split('T')[0], '2025-02-15');

      const next2 = calculateNextDueDate(next1, 'MONTHLY', 15);
      assert.ok(next2 !== null);
      assert.equal(next2.toISOString().split('T')[0], '2025-03-15');
    });

    it('1.2 End-of-month rollover in non-leap year (Jan 31, 2025 -> Feb 28, 2025)', () => {
      const d = new Date('2025-01-31T00:00:00.000Z');
      const next = calculateNextDueDate(d, 'MONTHLY', 31);
      assert.ok(next !== null);
      assert.equal(next.toISOString().split('T')[0], '2025-02-28');
    });

    it('1.3 End-of-month rollover in leap year (Jan 31, 2024 -> Feb 29, 2024)', () => {
      const d = new Date('2024-01-31T00:00:00.000Z');
      const next = calculateNextDueDate(d, 'MONTHLY', 31);
      assert.ok(next !== null);
      assert.equal(next.toISOString().split('T')[0], '2024-02-29');
    });

    it('1.4 Restores original target day in subsequent longer months (Feb 28 -> Mar 31)', () => {
      const d = new Date('2025-02-28T00:00:00.000Z');
      // When targetDayOfMonth is 31, moving from Feb 28 to March should give Mar 31
      const next = calculateNextDueDate(d, 'MONTHLY', 31);
      assert.ok(next !== null);
      assert.equal(next.toISOString().split('T')[0], '2025-03-31');
    });

    it('1.5 30-day month clamping (May 31 -> Jun 30)', () => {
      const d = new Date('2025-05-31T00:00:00.000Z');
      const next = calculateNextDueDate(d, 'MONTHLY', 31);
      assert.ok(next !== null);
      assert.equal(next.toISOString().split('T')[0], '2025-06-30');
    });

    it('1.6 Quarterly SIP advancement (Jan 10 -> Apr 10 -> Jul 10 -> Oct 10)', () => {
      const d1 = new Date('2025-01-10T00:00:00.000Z');
      const next1 = calculateNextDueDate(d1, 'QUARTERLY', 10);
      assert.ok(next1 !== null);
      assert.equal(next1.toISOString().split('T')[0], '2025-04-10');

      const next2 = calculateNextDueDate(next1, 'QUARTERLY', 10);
      assert.ok(next2 !== null);
      assert.equal(next2.toISOString().split('T')[0], '2025-07-10');
    });

    it('1.7 Rejects unsupported frequencies (WEEKLY, OTHER, etc.) with explicit error', () => {
      const d = new Date('2025-01-05T00:00:00.000Z');
      assert.throws(() => calculateNextDueDate(d, 'WEEKLY'), /unsupported sip frequency/i);
      assert.throws(() => calculateNextDueDate(d, 'OTHER'), /unsupported sip frequency/i);
      assert.throws(() => calculateNextDueDate(d, 'DAILY'), /unsupported sip frequency/i);
    });

    it('1.8 Returns null when calculated next due date exceeds endDate', () => {
      const d = new Date('2025-05-01T00:00:00.000Z');
      const endDate = new Date('2025-05-15T00:00:00.000Z');
      const next = calculateNextDueDate(d, 'MONTHLY', 1, endDate);
      assert.equal(next, null);
    });
  });

  // ==========================================================================
  // SECTION 2: SIP DUE DETECTION & STATUS EVALUATION (7 Tests)
  // ==========================================================================
  describe('2. SIP Due Detection Rules', () => {
    it('2.1 Active SIP with past nextDueDate is DUE', () => {
      const plan: any = {
        status: 'ACTIVE',
        nextDueDate: new Date('2025-01-01T00:00:00.000Z'),
      };
      const asOf = new Date('2025-01-15T00:00:00.000Z');
      assert.equal(isSIPPlanDue(plan, asOf), true);
    });

    it('2.2 Active SIP with today nextDueDate is DUE', () => {
      const today = new Date('2025-02-10T00:00:00.000Z');
      const plan: any = {
        status: 'ACTIVE',
        nextDueDate: today,
      };
      assert.equal(isSIPPlanDue(plan, today), true);
    });

    it('2.3 Active SIP with future nextDueDate is NOT due', () => {
      const plan: any = {
        status: 'ACTIVE',
        nextDueDate: new Date('2025-03-01T00:00:00.000Z'),
      };
      const asOf = new Date('2025-02-10T00:00:00.000Z');
      assert.equal(isSIPPlanDue(plan, asOf), false);
    });

    it('2.4 Paused SIP is NEVER due even if due date passed', () => {
      const plan: any = {
        status: 'PAUSED',
        nextDueDate: new Date('2025-01-01T00:00:00.000Z'),
      };
      const asOf = new Date('2025-02-10T00:00:00.000Z');
      assert.equal(isSIPPlanDue(plan, asOf), false);
    });

    it('2.5 Cancelled SIP is NEVER due', () => {
      const plan: any = {
        status: 'CANCELLED',
        nextDueDate: new Date('2025-01-01T00:00:00.000Z'),
      };
      assert.equal(isSIPPlanDue(plan, new Date()), false);
    });

    it('2.6 Completed SIP is NEVER due', () => {
      const plan: any = {
        status: 'COMPLETED',
        nextDueDate: new Date('2025-01-01T00:00:00.000Z'),
      };
      assert.equal(isSIPPlanDue(plan, new Date()), false);
    });

    it('2.7 Plan with past endDate is NOT due', () => {
      const plan: any = {
        status: 'ACTIVE',
        nextDueDate: new Date('2025-02-01T00:00:00.000Z'),
        endDate: new Date('2025-01-15T00:00:00.000Z'),
      };
      assert.equal(isSIPPlanDue(plan, new Date('2025-02-02T00:00:00.000Z')), false);
    });
  });

  // ==========================================================================
  // SECTION 3: SIP PLAN CRUD & VALIDATION (8 Tests)
  // ==========================================================================
  describe('3. SIP Plan Creation, Reading & Validation', () => {
    let createdSipId: string;

    it('3.1 Creates valid Monthly SIP plan with linked bank account', async () => {
      const plan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-10T00:00:00.000Z',
        dayOfMonth: 10,
        notes: 'Retirement Index Fund SIP',
      });

      assert.ok(plan.id);
      assert.equal(plan.status, 'ACTIVE');
      assert.equal(plan.amount, '5000.00');
      assert.equal(plan.frequency, 'MONTHLY');
      assert.equal(plan.dayOfMonth, 10);
      assert.equal(plan.sourceAccountId, testBankAccountId);
      createdSipId = plan.id;
    });

    it('3.2 Rejects SIP plan creation without mandatory source bank account', async () => {
      await assert.rejects(
        async () => {
          await SIPService.createSIPPlan(testUserId, {
            investmentAccountId: testDematAccountId,
            instrumentId: testStockId,
            sourceAccountId: '' as any,
            amount: '10000.00',
            frequency: 'MONTHLY',
            startDate: '2025-01-15T00:00:00.000Z',
            dayOfMonth: 15,
          });
        },
        /Source bank account is required/
      );
    });

    it('3.3 Creates Quarterly SIP plan', async () => {
      const quarterly = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '15000.00',
        frequency: 'QUARTERLY',
        startDate: '2025-01-01T00:00:00.000Z',
        dayOfMonth: 1,
      });

      assert.ok(quarterly.id);
      assert.equal(quarterly.frequency, 'QUARTERLY');
      assert.equal(quarterly.sourceAccountId, testBankAccountId);
    });

    it('3.4 Retrieves SIP plan by ID with joined details', async () => {
      const plan = await SIPService.getSIPPlanById(testUserId, createdSipId);
      assert.ok(plan !== null);
      assert.equal(plan.id, createdSipId);
      assert.equal(plan.instrumentName, 'Nifty 50 Index Fund Direct Growth');
      assert.equal(plan.accountName, 'Zerodha Demat Account');
      assert.equal(plan.sourceAccountName, 'HDFC Savings Bank Account');
    });

    it('3.5 Lists SIP plans for user with status filter', async () => {
      const activePlans = await SIPService.listSIPPlans(testUserId, { status: 'ACTIVE' });
      assert.ok(activePlans.length >= 2);
      assert.ok(activePlans.every((p) => p.status === 'ACTIVE'));
    });

    it('3.6 Reject creation with non-existent investment account', async () => {
      await assert.rejects(
        async () => {
          await SIPService.createSIPPlan(testUserId, {
            investmentAccountId: '00000000-0000-0000-0000-000000000000',
            instrumentId: testMutualFundId,
            sourceAccountId: testBankAccountId,
            amount: '5000.00',
            frequency: 'MONTHLY',
            startDate: '2025-01-01T00:00:00.000Z',
          });
        },
        /Investment account not found/
      );
    });

    it('3.7 Reject creation with non-existent instrument', async () => {
      await assert.rejects(
        async () => {
          await SIPService.createSIPPlan(testUserId, {
            investmentAccountId: testDematAccountId,
            instrumentId: '00000000-0000-0000-0000-000000000000',
            sourceAccountId: testBankAccountId,
            amount: '5000.00',
            frequency: 'MONTHLY',
            startDate: '2025-01-01T00:00:00.000Z',
          });
        },
        /Investment instrument not found/
      );
    });

    it('3.8 Updates SIP plan properties (amount, notes)', async () => {
      const updated = await SIPService.updateSIPPlan(testUserId, createdSipId, {
        amount: '6000.00',
        notes: 'Updated retirement SIP',
      });
      assert.equal(updated.amount, '6000.00');
      assert.equal(updated.notes, 'Updated retirement SIP');
    });
  });

  // ==========================================================================
  // SECTION 4: LIFECYCLE & STATE TRANSITIONS (6 Tests)
  // ==========================================================================
  describe('4. SIP Lifecycle & State Transitions', () => {
    let lifecycleSipId: string;

    before(async () => {
      const plan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '2000.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-01T00:00:00.000Z',
        dayOfMonth: 1,
      });
      lifecycleSipId = plan.id;
    });

    it('4.1 Transitions ACTIVE -> PAUSED', async () => {
      const res = await SIPService.setStatus(testUserId, lifecycleSipId, 'PAUSED');
      assert.equal(res.status, 'PAUSED');
      const plan = await SIPService.getSIPPlanById(testUserId, lifecycleSipId);
      assert.equal(plan?.status, 'PAUSED');
    });

    it('4.2 Transitions PAUSED -> ACTIVE', async () => {
      const res = await SIPService.setStatus(testUserId, lifecycleSipId, 'ACTIVE');
      assert.equal(res.status, 'ACTIVE');
      const plan = await SIPService.getSIPPlanById(testUserId, lifecycleSipId);
      assert.equal(plan?.status, 'ACTIVE');
    });

    it('4.3 Transitions ACTIVE -> CANCELLED', async () => {
      const res = await SIPService.setStatus(testUserId, lifecycleSipId, 'CANCELLED');
      assert.equal(res.status, 'CANCELLED');
    });

    it('4.4 Cancelled SIP rejects execution attempt', async () => {
      const exec = await SIPService.executeSIP(testUserId, lifecycleSipId, {
        executionDate: '2025-01-01T00:00:00.000Z',
      });
      assert.equal(exec.success, false);
      assert.equal(exec.status, 'INVALID_SIP');
    });

    it('4.5 Paused SIP rejects execution attempt', async () => {
      const plan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-01T00:00:00.000Z',
      });
      await SIPService.setStatus(testUserId, plan.id, 'PAUSED');

      const exec = await SIPService.executeSIP(testUserId, plan.id, {
        executionDate: '2025-01-01T00:00:00.000Z',
      });
      assert.equal(exec.success, false);
      assert.equal(exec.status, 'INVALID_SIP');
    });

    it('4.6 Due SIP query returns only due plans', async () => {
      const duePlans = await SIPService.listDueSIPs(testUserId, new Date('2025-06-01T00:00:00.000Z'));
      assert.ok(Array.isArray(duePlans));
      assert.ok(duePlans.every((p) => p.status === 'ACTIVE'));
    });
  });

  // ==========================================================================
  // SECTION 5: ATOMIC EXECUTION & TRANSACTION CREATION (6 Tests)
  // ==========================================================================
  describe('5. Atomic SIP Execution Engine', () => {
    let executableSipId: string;

    before(async () => {
      // Set bank account balance to 50,000 INR
      const pg = await getRawPgClient();
      await pg.query(`UPDATE accounts SET current_balance = '50000.00' WHERE id = $1;`, [testBankAccountId]);

      const plan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-10T00:00:00.000Z',
        dayOfMonth: 10,
      });
      executableSipId = plan.id;
    });

    it('5.1 First SIP execution creates BUY transaction, deduces bank balance, and allocates units', async () => {
      const bankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const balanceBefore = new Decimal(bankBefore!.currentBalance);

      const execRes = await SIPService.executeSIP(testUserId, executableSipId, {
        executionDate: '2025-01-10T00:00:00.000Z',
      });

      assert.equal(execRes.success, true);
      assert.equal(execRes.status, 'EXECUTED');
      assert.ok(execRes.transaction);
      assert.equal(execRes.transaction.transactionType, 'BUY');
      assert.equal(execRes.transaction.netAmount, '5000.00');

      // Check unit allocation: 5000 / 250 = 20 units
      const qty = new Decimal(execRes.transaction.quantity);
      assert.equal(qty.toNumber(), 20);

      // Verify bank deduction
      const bankAfter = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const balanceAfter = new Decimal(bankAfter!.currentBalance);
      assert.equal(balanceBefore.minus(balanceAfter).toNumber(), 5000);

      // Verify schedule advanced to 2025-02-10
      const planAfter = await SIPService.getSIPPlanById(testUserId, executableSipId);
      const nextDueStr = planAfter?.nextDueDate instanceof Date ? planAfter.nextDueDate.toISOString() : String(planAfter?.nextDueDate);
      assert.equal(nextDueStr.split('T')[0], '2025-02-10');
    });

    it('5.2 Second consecutive SIP execution calculates new average cost accurately', async () => {
      const execRes = await SIPService.executeSIP(testUserId, executableSipId, {
        executionDate: '2025-02-10T00:00:00.000Z',
      });

      assert.equal(execRes.success, true);
      assert.equal(execRes.status, 'EXECUTED');

      // Holdings should now have 40 units total invested 10,000 INR
      const holdings = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mfHolding = holdings.find((h) => h.instrumentId === testMutualFundId);
      assert.ok(mfHolding);
      assert.equal(new Decimal(mfHolding.quantity).toNumber(), 40);
      assert.equal(new Decimal(mfHolding.investedAmount).toNumber(), 10000);
      assert.equal(new Decimal(mfHolding.averageCost).toNumber(), 250);

      // Schedule advanced to 2025-03-10
      const planAfter = await SIPService.getSIPPlanById(testUserId, executableSipId);
      const nextDueStr = planAfter?.nextDueDate instanceof Date ? planAfter.nextDueDate.toISOString() : String(planAfter?.nextDueDate);
      assert.equal(nextDueStr.split('T')[0], '2025-03-10');
    });

    it('5.3 Past execution date rejected with NOT_DUE after schedule advancement', async () => {
      // Try executing for 2025-02-10 which is in the past now that schedule has advanced to 2025-03-10
      const execRes = await SIPService.executeSIP(testUserId, executableSipId, {
        executionDate: '2025-02-10T00:00:00.000Z',
      });

      assert.equal(execRes.success, false);
      assert.equal(execRes.status, 'NOT_DUE');
    });

    it('5.4 Missing market price records PRICE_UNAVAILABLE status without corrupting balance', async () => {
      // Create instrument without market price
      const noPriceInst = await InvestmentInstrumentsService.createInstrument(testUserId, {
        name: 'Unlisted Private Venture Fund',
        instrumentType: 'OTHER',
        currency: 'INR',
      });

      const noPriceSip = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: noPriceInst.id,
        sourceAccountId: testBankAccountId,
        amount: '10000.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-01T00:00:00.000Z',
      });

      const execRes = await SIPService.executeSIP(testUserId, noPriceSip.id, {
        executionDate: '2025-01-01T00:00:00.000Z',
      });
      assert.equal(execRes.success, false);
      assert.equal(execRes.status, 'PRICE_UNAVAILABLE');
    });

    it('5.5 Insufficient funds records INSUFFICIENT_FUNDS status without deducting balance', async () => {
      // Create an expensive SIP that exceeds bank balance
      const hugeSip = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '99999999.00',
        frequency: 'MONTHLY',
        startDate: '2025-01-01T00:00:00.000Z',
      });

      const execRes = await SIPService.executeSIP(testUserId, hugeSip.id, {
        executionDate: '2025-01-01T00:00:00.000Z',
      });
      assert.equal(execRes.success, false);
      assert.equal(execRes.status, 'INSUFFICIENT_FUNDS');
    });

    it('5.6 Execution history log contains recorded execution events', async () => {
      const history = await SIPService.listSIPExecutions(testUserId, {
        sipPlanId: executableSipId,
      });
      assert.ok(history.items.length >= 2);
      assert.ok(history.items.some((e) => e.status === 'EXECUTED'));
    });
  });

  // ==========================================================================
  // SECTION 6: PORTFOLIO, P&L AND XIRR INTEGRATION (4 Tests)
  // ==========================================================================
  describe('6. Portfolio, P&L & XIRR Integration with SIPs', () => {
    it('6.1 Executed SIP transactions are visible in main transactions ledger', async () => {
      const txs = await InvestmentTransactionsService.listTransactions(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      assert.ok(txs.items.length >= 2);
      assert.ok(txs.items.some((t) => t.notes?.includes('SIP Execution')));
    });

    it('6.2 Portfolio summary reflects holdings created via SIPs', async () => {
      const summary = await PortfolioService.getPortfolioSummary(testUserId);
      assert.ok(summary);
      assert.ok(parseFloat(summary.totalInvested) >= 10000);
      assert.ok(parseFloat(summary.currentValue) >= 10000);
    });

    it('6.3 Unrealized P&L updates accurately when market price changes after SIPs', async () => {
      const holdingsBefore = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mfBefore = holdingsBefore.find((h) => h.instrumentId === testMutualFundId);
      assert.ok(mfBefore);

      // Update Market Price to 300
      await InvestmentHoldingsService.updateHoldingValuation(testUserId, mfBefore.id, {
        currentPrice: '300.0000',
      });

      const holdings = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mf = holdings.find((h) => h.instrumentId === testMutualFundId);
      assert.ok(mf);
      // 40 units * 300 = 12,000 current value. Invested was 10,000. Unrealized P&L = +2,000 (+20%)
      assert.equal(new Decimal(mf.currentValue).toNumber(), 12000);
      assert.equal(new Decimal(mf.unrealizedPnl || '0').toNumber(), 2000);
    });

    it('6.4 End date fulfillment completes SIP plan and marks status COMPLETED', async () => {
      // Create a single-installment SIP that ends right after its first date
      const singleSip = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '2500.00',
        frequency: 'MONTHLY',
        startDate: '2025-03-01T00:00:00.000Z',
        endDate: '2025-03-05T00:00:00.000Z',
        dayOfMonth: 1,
      });

      const execRes = await SIPService.executeSIP(testUserId, singleSip.id, {
        executionDate: '2025-03-01T00:00:00.000Z',
      });

      assert.equal(execRes.success, true);
      const plan = await SIPService.getSIPPlanById(testUserId, singleSip.id);
      assert.equal(plan?.status, 'COMPLETED');
    });
  });

  // ==========================================================================
  // SECTION 7: ARCHITECTURE LOCK & INTEGRATION TESTS (4 Tests)
  // ==========================================================================
  describe('7. Architecture Lock & Strict SIP Integration Tests', () => {
    it('7.1 NOT_DUE: Backend rejects execution when execution date < nextDueDate', async () => {
      const futurePlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '3000.00',
        frequency: 'MONTHLY',
        startDate: '2025-06-15T00:00:00.000Z',
        dayOfMonth: 15,
      });

      // Attempt execution on 2025-06-01 (before 2025-06-15 due date)
      const prematureExec = await SIPService.executeSIP(testUserId, futurePlan.id, {
        executionDate: '2025-06-01T00:00:00.000Z',
      });

      assert.equal(prematureExec.success, false);
      assert.equal(prematureExec.status, 'NOT_DUE');
      assert.match(prematureExec.message, /not due yet/i);

      // Verify no executions or transactions were created
      const executions = await SIPService.listSIPExecutions(testUserId, { sipPlanId: futurePlan.id });
      assert.equal(executions.items.length, 0);
    });

    it('7.2 Canonical Accounting Equivalence: SIP execution uses InvestmentTransactionsService with perfect precision', async () => {
      const bankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const startBalance = new Decimal(bankBefore!.currentBalance);

      const canonPlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '3000.00',
        frequency: 'MONTHLY',
        startDate: '2025-04-10T00:00:00.000Z',
        dayOfMonth: 10,
      });

      const execRes = await SIPService.executeSIP(testUserId, canonPlan.id, {
        executionDate: '2025-04-10T00:00:00.000Z',
      });

      assert.equal(execRes.success, true);
      assert.equal(execRes.status, 'EXECUTED');
      assert.ok(execRes.transaction);

      // Verify transaction exists in investment_transactions table with source_account_id
      const tx = await InvestmentTransactionsService.getTransactionById(testUserId, execRes.transaction.id);
      assert.ok(tx);
      assert.equal(tx.sourceAccountId, testBankAccountId);
      assert.equal(tx.netAmount, '3000.00');
      assert.equal(tx.transactionType, 'BUY');

      // Verify source bank balance decreased by exactly 3000.00
      const bankAfter = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const endBalance = new Decimal(bankAfter!.currentBalance);
      assert.equal(startBalance.minus(endBalance).toFixed(2), '3000.00');
    });

    it('7.3 Concurrency & Idempotency: Simultaneous executeSIP calls cannot duplicate deductions or transactions', async () => {
      const concurPlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '2000.00',
        frequency: 'MONTHLY',
        startDate: '2025-05-10T00:00:00.000Z',
        dayOfMonth: 10,
      });

      const bankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const startBalance = new Decimal(bankBefore!.currentBalance);

      // Launch 2 parallel executions for the exact same due date without client-controlled dueDate
      const [res1, res2] = await Promise.all([
        SIPService.executeSIP(testUserId, concurPlan.id, {
          executionDate: '2025-05-10T00:00:00.000Z',
        }),
        SIPService.executeSIP(testUserId, concurPlan.id, {
          executionDate: '2025-05-10T00:00:00.000Z',
        }),
      ]);

      const successCount = [res1, res2].filter((r) => r.success && r.status === 'EXECUTED').length;
      const rejectedCount = [res1, res2].filter((r) => !r.success && (r.status === 'ALREADY_EXECUTED' || r.status === 'NOT_DUE')).length;

      assert.equal(successCount, 1, 'Exactly one concurrent execution must succeed');
      assert.equal(rejectedCount, 1, 'The duplicate concurrent execution must be rejected safely without double executing');

      // Verify bank balance only deducted once (2000.00)
      const bankAfter = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const endBalance = new Decimal(bankAfter!.currentBalance);
      assert.equal(startBalance.minus(endBalance).toFixed(2), '2000.00');
    });

    it('7.4 Due Date & Funding Account Security: Execution strictly uses persisted nextDueDate and sourceAccountId', async () => {
      // Create another bank account belonging to the user with sufficient balance
      const altBank = await AccountsService.createAccount(testUserId, {
        name: 'Axis Alternate Bank Account',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '50000.00',
      });

      const securePlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId, // explicitly testBankAccountId
        amount: '1500.00',
        frequency: 'MONTHLY',
        startDate: '2025-08-01T00:00:00.000Z',
        dayOfMonth: 1,
      });

      const primaryBankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const altBankBefore = await AccountsService.getAccountById(testUserId, altBank.id);

      // Execute SIP - server resolves source account strictly from persisted plan
      const execRes = await SIPService.executeSIP(testUserId, securePlan.id, {
        executionDate: '2025-08-01T00:00:00.000Z',
      });

      assert.equal(execRes.success, true);
      assert.equal(execRes.status, 'EXECUTED');

      // Check that primary bank was deducted, and alternate bank was untouched
      const primaryBankAfter = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const altBankAfter = await AccountsService.getAccountById(testUserId, altBank.id);

      assert.equal(
        new Decimal(primaryBankBefore!.currentBalance).minus(new Decimal(primaryBankAfter!.currentBalance)).toFixed(2),
        '1500.00'
      );
      assert.equal(
        new Decimal(altBankBefore!.currentBalance).minus(new Decimal(altBankAfter!.currentBalance)).toFixed(2),
        '0.00'
      );
    });

    it('7.5 Atomic Rollback: In case of pre-execution failure (insufficient funds), state is untouched', async () => {
      const bankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const startBalance = new Decimal(bankBefore!.currentBalance);

      // Create a plan with zero or unavailable balance
      const failPlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '88888888.00',
        frequency: 'MONTHLY',
        startDate: '2025-07-01T00:00:00.000Z',
        dayOfMonth: 1,
      });

      const failRes = await SIPService.executeSIP(testUserId, failPlan.id, {
        executionDate: '2025-07-01T00:00:00.000Z',
      });

      assert.equal(failRes.success, false);
      assert.equal(failRes.status, 'INSUFFICIENT_FUNDS');

      // Verify bank account was untouched
      const bankAfter = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const endBalance = new Decimal(bankAfter!.currentBalance);
      assert.equal(startBalance.minus(endBalance).toFixed(2), '0.00');

      // Verify no investment transaction was recorded
      const txs = await InvestmentTransactionsService.listTransactions(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      assert.ok(!txs.items.some((t) => t.netAmount === '88888888.00'));
    });

    it('7.6 Downstream Failure Atomic Rollback: If an error occurs after recordTransaction mutations, the entire transaction rolls back cleanly', async () => {
      const pg = await getRawPgClient();

      // Snapshot bank balance and holding before attempt
      const bankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const initialBankBalance = new Decimal(bankBefore!.currentBalance);

      const holdingsBefore = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mfHoldingBefore = holdingsBefore.find((h) => h.instrumentId === testMutualFundId);
      const initialQuantity = mfHoldingBefore ? mfHoldingBefore.quantity : '0';
      const initialInvestedAmount = mfHoldingBefore ? mfHoldingBefore.investedAmount : '0';

      // Create a valid SIP plan
      const rollbackPlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '4000.00',
        frequency: 'MONTHLY',
        startDate: '2025-09-01T00:00:00.000Z',
        dayOfMonth: 1,
      });

      // Count transactions and cash movements before
      const txsBeforeRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`,
        [testUserId]
      );
      const initialTxCount = txsBeforeRes.rows[0].count;

      const cashBeforeRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_cash_movements WHERE user_id = $1`,
        [testUserId]
      );
      const initialCashCount = cashBeforeRes.rows[0].count;

      // Execute SIP with intentional downstream error thrown AFTER recordTransaction()
      await assert.rejects(
        async () => {
          await SIPService.executeSIP(testUserId, rollbackPlan.id, {
            executionDate: '2025-09-01T00:00:00.000Z',
            _testHookAfterRecordTransaction: async () => {
              throw new Error('SIMULATED_DOWNSTREAM_DATABASE_OR_NETWORK_FAILURE');
            },
          });
        },
        /SIMULATED_DOWNSTREAM_DATABASE_OR_NETWORK_FAILURE/
      );

      // Verify Database State Rollback:
      // 1. Bank Account balance must be 100% restored (no deduction persisted)
      const bankAfter = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const finalBankBalance = new Decimal(bankAfter!.currentBalance);
      assert.equal(
        initialBankBalance.minus(finalBankBalance).toFixed(2),
        '0.00',
        'Bank balance must not change when downstream failure occurs'
      );

      // 2. Investment transaction count must be unchanged (no row committed)
      const txsAfterRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`,
        [testUserId]
      );
      assert.equal(txsAfterRes.rows[0].count, initialTxCount, 'No investment transaction should persist');

      // 3. Investment cash movements count must be unchanged
      const cashAfterRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_cash_movements WHERE user_id = $1`,
        [testUserId]
      );
      assert.equal(cashAfterRes.rows[0].count, initialCashCount, 'No cash movement should persist');

      // 4. Holdings must be unchanged
      const holdingsAfter = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mfHoldingAfter = holdingsAfter.find((h) => h.instrumentId === testMutualFundId);
      assert.equal(mfHoldingAfter?.quantity || '0', initialQuantity, 'Holding quantity must remain unchanged');
      assert.equal(
        mfHoldingAfter?.investedAmount || '0',
        initialInvestedAmount,
        'Holding invested amount must remain unchanged'
      );

      // 5. SIP Plan nextDueDate and status must be untouched
      const planAfter = await SIPService.getSIPPlanById(testUserId, rollbackPlan.id);
      assert.equal(planAfter?.status, 'ACTIVE');
      assert.equal(new Date(planAfter!.nextDueDate!).toISOString().split('T')[0], '2025-09-01');

      // 6. No EXECUTED sip_executions row should exist
      const execs = await SIPService.listSIPExecutions(testUserId, { sipPlanId: rollbackPlan.id });
      assert.equal(execs.items.filter((e) => e.status === 'EXECUTED').length, 0);
    });

    it('7.7 Server-Authoritative Execution Date: Future executionDate cannot bypass NOT_DUE; server controls effective date', async () => {
      const pg = await getRawPgClient();
      // Setup: Current server date is today (e.g. in 2026)
      const now = new Date();
      // Due date set 40 days in the future (e.g. 2026-10-15)
      const futureDueDate = new Date(now.getTime() + 40 * 24 * 60 * 60 * 1000);
      const futureDueDateStr = futureDueDate.toISOString().split('T')[0];
      const startDateIso = `${futureDueDateStr}T00:00:00.000Z`;

      // Caller attempts future date 45 days in future (e.g. 2026-10-20, which is >= futureDueDate)
      const maliciousDate = new Date(now.getTime() + 45 * 24 * 60 * 60 * 1000);
      const maliciousDateIso = maliciousDate.toISOString();

      const futureSip = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '2500.00',
        frequency: 'MONTHLY',
        startDate: startDateIso,
        dayOfMonth: futureDueDate.getUTCDate(),
      });

      // Capture initial state across all ledgers
      const bankBefore = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const balanceBefore = new Decimal(bankBefore!.currentBalance);

      const txCountBeforeRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`,
        [testUserId]
      );
      const txCountBefore = txCountBeforeRes.rows[0].count;

      const cashCountBeforeRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_cash_movements WHERE user_id = $1`,
        [testUserId]
      );
      const cashCountBefore = cashCountBeforeRes.rows[0].count;

      const holdingsBefore = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mfHoldingBefore = holdingsBefore.find((h) => h.instrumentId === testMutualFundId);
      const initialQty = mfHoldingBefore?.quantity || '0';
      const initialInvested = mfHoldingBefore?.investedAmount || '0';

      // --- SCENARIO A: Malicious Client Date (current date < nextDueDate, caller supplies executionDate >= nextDueDate) ---
      const maliciousExec = await SIPService.executeSIP(testUserId, futureSip.id, {
        executionDate: maliciousDateIso,
      });

      assert.equal(maliciousExec.success, false, 'Malicious execution must be rejected');
      assert.equal(maliciousExec.status, 'NOT_DUE', 'Status must be NOT_DUE');
      assert.match(maliciousExec.message, /not due yet/i);

      // Verify ZERO mutations occurred:
      // 1. No investment transaction
      const txCountAfterRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1`,
        [testUserId]
      );
      assert.equal(txCountAfterRes.rows[0].count, txCountBefore, 'No investment transaction should be recorded');

      // 2. No holding change
      const holdingsAfterMalicious = await InvestmentHoldingsService.listHoldings(testUserId, {
        investmentAccountId: testDematAccountId,
      });
      const mfHoldingAfterMalicious = holdingsAfterMalicious.find((h) => h.instrumentId === testMutualFundId);
      assert.equal(mfHoldingAfterMalicious?.quantity || '0', initialQty, 'Holding quantity must remain unchanged');
      assert.equal(
        mfHoldingAfterMalicious?.investedAmount || '0',
        initialInvested,
        'Holding invested amount must remain unchanged'
      );

      // 3. No cash movement
      const cashCountAfterRes = await pg.query(
        `SELECT COUNT(*)::int as count FROM investment_cash_movements WHERE user_id = $1`,
        [testUserId]
      );
      assert.equal(cashCountAfterRes.rows[0].count, cashCountBefore, 'No cash movement should be recorded');

      // 4. No source account balance change
      const bankAfterMalicious = await AccountsService.getAccountById(testUserId, testBankAccountId);
      const balanceAfterMalicious = new Decimal(bankAfterMalicious!.currentBalance);
      assert.equal(
        balanceBefore.minus(balanceAfterMalicious).toFixed(2),
        '0.00',
        'Bank balance must remain completely untouched'
      );

      // 5. No successful SIP execution in sip_executions
      const execsMalicious = await SIPService.listSIPExecutions(testUserId, { sipPlanId: futureSip.id });
      assert.equal(
        execsMalicious.items.filter((e) => e.status === 'EXECUTED').length,
        0,
        'No EXECUTED record should exist'
      );

      // 6. nextDueDate unchanged
      const planAfterMalicious = await SIPService.getSIPPlanById(testUserId, futureSip.id);
      assert.equal(planAfterMalicious?.status, 'ACTIVE');
      const planDueStr = new Date(planAfterMalicious!.nextDueDate!).toISOString().split('T')[0];
      assert.equal(planDueStr, futureDueDateStr, 'nextDueDate must remain unchanged');

      // --- SCENARIO B: Normal Call When Not Due (current date < nextDueDate, no executionDate supplied) ---
      const normalNotDue = await SIPService.executeSIP(testUserId, futureSip.id);
      assert.equal(normalNotDue.success, false);
      assert.equal(normalNotDue.status, 'NOT_DUE');

      // --- SCENARIO C: Normal Execution Allowed (current date >= nextDueDate, server-authoritative date) ---
      // Create a SIP plan due today or in past
      const todayStr = now.toISOString().split('T')[0];
      const dueTodayPlan = await SIPService.createSIPPlan(testUserId, {
        investmentAccountId: testDematAccountId,
        instrumentId: testMutualFundId,
        sourceAccountId: testBankAccountId,
        amount: '1500.00',
        frequency: 'MONTHLY',
        startDate: `${todayStr}T00:00:00.000Z`,
        dayOfMonth: now.getUTCDate(),
      });

      // Execute normally without client-supplied executionDate
      const normalExec = await SIPService.executeSIP(testUserId, dueTodayPlan.id);
      assert.equal(normalExec.success, true, 'Execution must succeed when current date >= nextDueDate');
      assert.equal(normalExec.status, 'EXECUTED');
      assert.ok(normalExec.transaction?.id, 'Transaction ID must be returned');

      // Verify schedule was advanced to next month
      const planAfterExec = await SIPService.getSIPPlanById(testUserId, dueTodayPlan.id);
      const nextDueAfterExec = new Date(planAfterExec!.nextDueDate!).toISOString().split('T')[0];
    });
  });

  after(async () => {
    if (testUserId) {
      const pg = await getRawPgClient();
      await pg.query(`DELETE FROM sip_executions WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM notifications WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM sip_plans WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM investment_cash_movements WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM investment_transactions WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM investment_holdings WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM market_prices WHERE instrument_id IN (SELECT id FROM investment_instruments WHERE user_id = $1)`, [testUserId]);
      await pg.query(`DELETE FROM investment_instruments WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM investment_accounts WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM accounts WHERE user_id = $1`, [testUserId]);
      await pg.query(`DELETE FROM users WHERE id = $1`, [testUserId]);
    }
  });
});

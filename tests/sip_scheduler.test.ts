import { describe, it, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { SIPSchedulerService } from '../backend/src/services/sip-scheduler.service.ts';

describe('Automatic SIP Scheduler - Production Implementation Test Suite', () => {
  let user1Id: string;
  let user2Id: string;
  let user1BankId: string;
  let user2BankId: string;
  let user1DematId: string;
  let user2DematId: string;
  let mutualFundId: string;
  let stockId: string;

  before(async () => {
    await runMigrations();
    const pg = await getRawPgClient();

    // Create User 1
    const u1Res = await pg.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'sip_sched_user1_${Date.now()}@fintracker.test', 'hash123', 'SIP Scheduler User 1', 'INR')
       RETURNING id;`
    );
    user1Id = u1Res.rows[0].id;

    // Create User 2 (for multi-user isolation tests)
    const u2Res = await pg.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'sip_sched_user2_${Date.now()}@fintracker.test', 'hash123', 'SIP Scheduler User 2', 'INR')
       RETURNING id;`
    );
    user2Id = u2Res.rows[0].id;

    // User 1 Bank Account with 100,000 INR
    const b1 = await AccountsService.createAccount(user1Id, {
      name: 'User 1 HDFC Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '100000.00',
    });
    user1BankId = b1.id;

    // User 2 Bank Account with 50,000 INR
    const b2 = await AccountsService.createAccount(user2Id, {
      name: 'User 2 ICICI Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '50000.00',
    });
    user2BankId = b2.id;

    // User 1 Demat
    const d1 = await InvestmentAccountsService.createAccount(user1Id, {
      name: 'User 1 Zerodha',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
      currency: 'INR',
    });
    user1DematId = d1.id;

    // User 2 Demat
    const d2 = await InvestmentAccountsService.createAccount(user2Id, {
      name: 'User 2 Groww',
      accountType: 'BROKERAGE',
      platform: 'Groww',
      currency: 'INR',
    });
    user2DematId = d2.id;

    // Instruments for User 1 & User 2
    const mf = await InvestmentInstrumentsService.createInstrument(user1Id, {
      name: 'SBI Nifty 50 Index Fund',
      instrumentType: 'MUTUAL_FUND',
      symbol: 'SBINIFTY50',
      currency: 'INR',
    });
    mutualFundId = mf.id;

    // Record market price: 200.0000 INR
    await pg.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, '200.0000', 'INR', NOW(), 'MANUAL');`,
      [mutualFundId]
    );

    const stock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      name: 'Reliance Industries',
      instrumentType: 'STOCK',
      symbol: 'RELIANCE',
      exchange: 'NSE',
      currency: 'INR',
    });
    stockId = stock.id;

    await pg.query(
      `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
       VALUES ($1, '2500.0000', 'INR', NOW(), 'MANUAL');`,
      [stockId]
    );
  });

  afterEach(() => {
    // Ensure background timers are cleaned up between tests
    SIPSchedulerService.stop();
  });

  // ==========================================================================
  // SECTION 1: DUE SIP DISCOVERY (4 Tests)
  // ==========================================================================
  describe('1. Due SIP Discovery Rules', () => {
    it('1.1 Discovers due active SIPs whose nextDueDate is <= server time', async () => {
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const plan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '2000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      const due = await SIPService.findDueSIPsForScheduler();
      assert.ok(due.length > 0);
      assert.ok(due.some((p) => p.id === plan.id));
    });

    it('1.2 Ignores future SIPs whose nextDueDate is > server time', async () => {
      const futureDate = new Date(Date.now() + 86400 * 1000 * 30).toISOString(); // 30 days in future
      const futurePlan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '2500.00',
        frequency: 'MONTHLY',
        startDate: futureDate,
        nextDueDate: futureDate,
      });

      const due = await SIPService.findDueSIPsForScheduler();
      assert.ok(!due.some((p) => p.id === futurePlan.id), 'Future SIP must not be included in due list');
    });

    it('1.3 Ignores completed, paused, and cancelled SIPs', async () => {
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const planPaused = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });
      await SIPService.setStatus(user1Id, planPaused.id, 'PAUSED');

      const planCancelled = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });
      await SIPService.setStatus(user1Id, planCancelled.id, 'CANCELLED');

      const due = await SIPService.findDueSIPsForScheduler();
      assert.ok(!due.some((p) => p.id === planPaused.id), 'PAUSED SIP must not be due');
      assert.ok(!due.some((p) => p.id === planCancelled.id), 'CANCELLED SIP must not be due');
    });

    it('1.4 Ignores SIPs whose nextDueDate has exceeded the plan endDate', async () => {
      const pastDate = new Date(Date.now() - 86400 * 1000 * 60).toISOString(); // 60 days ago
      const expiredEndDate = new Date(Date.now() - 86400 * 1000 * 10).toISOString(); // 10 days ago
      const futureDuePastEnd = new Date(Date.now() - 86400 * 1000 * 5).toISOString(); // 5 days ago (> endDate)

      const pg = await getRawPgClient();
      const planRes = await pg.query(
        `INSERT INTO sip_plans (
           user_id, investment_account_id, instrument_id, source_account_id,
           amount, frequency, start_date, next_due_date, end_date, status
         )
         VALUES ($1, $2, $3, $4, '1500.00', 'MONTHLY', $5, $6, $7, 'ACTIVE')
         RETURNING id;`,
        [user1Id, user1DematId, mutualFundId, user1BankId, pastDate, futureDuePastEnd, expiredEndDate]
      );
      const expiredPlanId = planRes.rows[0].id;

      const due = await SIPService.findDueSIPsForScheduler();
      assert.ok(!due.some((p) => p.id === expiredPlanId), 'SIP past endDate must not be due');
    });
  });

  // ==========================================================================
  // SECTION 2: EXECUTION & ACCOUNTING INTEGRATION (5 Tests)
  // ==========================================================================
  describe('2. Canonical Execution, Accounting & Schedule Advancement', () => {
    it('2.1 Due SIP executes successfully via scheduler and updates ledger with precision', async () => {
      const execBank = await AccountsService.createAccount(user1Id, {
        name: 'Dedicated Execution Bank Account',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '50000.00',
      });

      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const plan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: execBank.id,
        amount: '4000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
        dayOfMonth: 5,
      });

      const bankBefore = await AccountsService.getAccountById(user1Id, execBank.id);
      const startBalance = new Decimal(bankBefore!.currentBalance);

      // Run scheduler cycle
      const cycleRes = await SIPSchedulerService.runCycle();
      assert.ok(cycleRes.executed >= 1);
      const detail = cycleRes.details.find((d) => d.sipPlanId === plan.id);
      assert.ok(detail);
      assert.equal(detail.status, 'EXECUTED');

      // Verify Bank Balance was deducted by exactly 4,000.00
      const bankAfter = await AccountsService.getAccountById(user1Id, execBank.id);
      const endBalance = new Decimal(bankAfter!.currentBalance);
      assert.equal(startBalance.minus(endBalance).toFixed(2), '4000.00');

      // Verify Holding allocation: 4000 / 200 = 20 units
      const holdings = await InvestmentHoldingsService.listHoldings(user1Id, {
        investmentAccountId: user1DematId,
      });
      const holding = holdings.find((h) => h.instrumentId === mutualFundId);
      assert.ok(holding);
      assert.ok(new Decimal(holding.quantity).gte(20));

      // Verify Next Due Date was advanced to next month
      const planAfter = await SIPService.getSIPPlanById(user1Id, plan.id);
      assert.ok(planAfter);
      assert.ok(planAfter.nextDueDate);
      assert.ok(new Date(planAfter.nextDueDate) > new Date(pastDate));
    });

    it('2.2 Execution history entry is recorded in sip_executions table', async () => {
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const plan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      await SIPSchedulerService.runCycle();

      const execHistory = await SIPService.listSIPExecutions(user1Id, { sipPlanId: plan.id });
      assert.ok(execHistory.items.length >= 1);
      assert.equal(execHistory.items[0].status, 'EXECUTED');
      assert.equal(execHistory.items[0].amount, '1000.00');
      assert.ok(execHistory.items[0].investmentTransactionId);
    });
  });

  // ==========================================================================
  // SECTION 3: INSUFFICIENT BALANCE & NON-BLOCKING BEHAVIOR (3 Tests)
  // ==========================================================================
  describe('3. Insufficient Balance Safety & Non-Blocking Scheduler', () => {
    it('3.1 Fails safely when balance is insufficient, without partial accounting', async () => {
      // Create poor bank account with only 100 INR
      const poorBank = await AccountsService.createAccount(user1Id, {
        name: 'Empty Bank Account',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '100.00',
      });

      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const largeSip = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: poorBank.id,
        amount: '50000.00', // Far exceeds 100 INR
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      const cycleRes = await SIPSchedulerService.runCycle();
      const sipDetail = cycleRes.details.find((d) => d.sipPlanId === largeSip.id);
      assert.ok(sipDetail);
      assert.equal(sipDetail.status, 'INSUFFICIENT_FUNDS');

      // Verify poor bank balance remains exactly 100.00 INR (no deduction)
      const bankAfter = await AccountsService.getAccountById(user1Id, poorBank.id);
      assert.equal(bankAfter!.currentBalance, '100.00');

      // Verify execution record logged as INSUFFICIENT_FUNDS
      const execs = await SIPService.listSIPExecutions(user1Id, { sipPlanId: largeSip.id });
      assert.ok(execs.items.length >= 1);
      assert.equal(execs.items[0].status, 'INSUFFICIENT_FUNDS');
    });

    it('3.2 One SIP failing due to insufficient balance does NOT abort other due SIPs in the batch', async () => {
      // Create poor bank account
      const emptyBank = await AccountsService.createAccount(user1Id, {
        name: 'Zero Bank',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '0.00',
      });

      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();

      // SIP 1: will fail (insufficient balance)
      const failSip = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: emptyBank.id,
        amount: '2000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      // SIP 2: will succeed (funded by primary user1BankId which has 90,000+ INR)
      const successSip = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1500.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      const cycleRes = await SIPSchedulerService.runCycle();

      const failDetail = cycleRes.details.find((d) => d.sipPlanId === failSip.id);
      const successDetail = cycleRes.details.find((d) => d.sipPlanId === successSip.id);

      assert.ok(failDetail, 'Failing SIP must be attempted');
      assert.equal(failDetail.status, 'INSUFFICIENT_FUNDS');

      assert.ok(successDetail, 'Subsequent SIP must be executed successfully despite prior failure');
      assert.equal(successDetail.status, 'EXECUTED');
    });

    it('3.3 Failed SIP advances schedule monotonically and is not repeatedly re-attempted in subsequent cycles', async () => {
      // Create empty bank account
      const retryBank = await AccountsService.createAccount(user1Id, {
        name: 'Retry Prevention Bank',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '0.00',
      });

      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const failPlan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: retryBank.id,
        amount: '10000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      // Cycle 1: Attempts execution and fails due to INSUFFICIENT_FUNDS
      const cycle1 = await SIPSchedulerService.runCycle();
      const d1 = cycle1.details.find((d) => d.sipPlanId === failPlan.id);
      assert.ok(d1, 'Failed plan must be attempted in cycle 1');
      assert.equal(d1.status, 'INSUFFICIENT_FUNDS');

      // Verify schedule was advanced to future interval
      const planAfter1 = await SIPService.getSIPPlanById(user1Id, failPlan.id);
      assert.ok(planAfter1?.nextDueDate);
      assert.ok(new Date(planAfter1.nextDueDate) > new Date(pastDate));

      // Cycle 2: Subsequent scheduler run must NOT re-attempt this SIP
      const cycle2 = await SIPSchedulerService.runCycle();
      const d2 = cycle2.details.find((d) => d.sipPlanId === failPlan.id);
      assert.ok(!d2, 'Failed SIP must not be repeatedly re-discovered or re-attempted');

      // Verify execution history contains exactly 1 failed execution record
      const history = await SIPService.listSIPExecutions(user1Id, {
        sipPlanId: failPlan.id,
      });
      assert.equal(history.items.length, 1);
      assert.equal(history.items[0].status, 'INSUFFICIENT_FUNDS');
    });
  });

  // ==========================================================================
  // SECTION 4: IDEMPOTENCY & DUPLICATE PREVENTION (2 Tests)
  // ==========================================================================
  describe('4. Idempotency & Duplicate Prevention', () => {
    it('4.1 Running scheduler twice does not duplicate execution for already-executed due period', async () => {
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const plan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1200.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      // Tick 1: Executes
      const cycle1 = await SIPSchedulerService.runCycle();
      const d1 = cycle1.details.find((d) => d.sipPlanId === plan.id);
      assert.ok(d1);
      assert.equal(d1.status, 'EXECUTED');

      // Tick 2: Must NOT re-execute
      const cycle2 = await SIPSchedulerService.runCycle();
      const d2 = cycle2.details.find((d) => d.sipPlanId === plan.id);
      // Because nextDueDate was advanced to next month, it's not even in due list
      assert.ok(!d2 || d2.status === 'ALREADY_EXECUTED' || d2.status === 'NOT_DUE');

      // Total executed count in sip_executions table must be exactly 1
      const history = await SIPService.listSIPExecutions(user1Id, {
        sipPlanId: plan.id,
        status: 'EXECUTED',
      });
      assert.equal(history.items.length, 1);
    });
  });

  // ==========================================================================
  // SECTION 5: CONCURRENCY SAFETY (2 Tests)
  // ==========================================================================
  describe('5. Concurrency Safety (Simultaneous Workers)', () => {
    it('5.1 Two workers attempting the same SIP concurrently results in exactly one execution', async () => {
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
      const concurPlan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '2200.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      const bankBefore = await AccountsService.getAccountById(user1Id, user1BankId);
      const startBalance = new Decimal(bankBefore!.currentBalance);

      // Simulate Worker A and Worker B simultaneously executing the exact same SIP
      const [resA, resB] = await Promise.all([
        SIPService.executeSIP(user1Id, concurPlan.id),
        SIPService.executeSIP(user1Id, concurPlan.id),
      ]);

      const successCount = [resA, resB].filter((r) => r.success && r.status === 'EXECUTED').length;
      const skippedCount = [resA, resB].filter(
        (r) => !r.success && (r.status === 'ALREADY_EXECUTED' || r.status === 'NOT_DUE')
      ).length;

      assert.equal(successCount, 1, 'Exactly one concurrent worker must execute the SIP');
      assert.equal(skippedCount, 1, 'The duplicate concurrent worker must be safely rejected');

      // Verify Bank balance was deducted only once
      const bankAfter = await AccountsService.getAccountById(user1Id, user1BankId);
      const endBalance = new Decimal(bankAfter!.currentBalance);
      assert.equal(startBalance.minus(endBalance).toFixed(2), '2200.00');

      // Verify exactly one EXECUTED record exists
      const executions = await SIPService.listSIPExecutions(user1Id, {
        sipPlanId: concurPlan.id,
        status: 'EXECUTED',
      });
      assert.equal(executions.items.length, 1);
    });
  });

  // ==========================================================================
  // SECTION 6: RESTART & MISSED SIP BEHAVIOR (2 Tests)
  // ==========================================================================
  describe('6. Restart & Missed SIP Behavior', () => {
    it('6.1 Missed SIP executes single due installment and advances schedule monotonically', async () => {
      // Simulate server was offline: SIP became due 3 days ago
      const threeDaysAgo = new Date(Date.now() - 86400 * 1000 * 3).toISOString();
      const missedPlan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1800.00',
        frequency: 'MONTHLY',
        startDate: threeDaysAgo,
        nextDueDate: threeDaysAgo,
        dayOfMonth: new Date(threeDaysAgo).getUTCDate(),
      });

      // Application starts today and scheduler runs
      const cycle = await SIPSchedulerService.runCycle();
      const detail = cycle.details.find((d) => d.sipPlanId === missedPlan.id);
      assert.ok(detail);
      assert.equal(detail.status, 'EXECUTED');

      // Verify that exactly ONE execution occurred (conservative policy)
      const execs = await SIPService.listSIPExecutions(user1Id, {
        sipPlanId: missedPlan.id,
        status: 'EXECUTED',
      });
      assert.equal(execs.items.length, 1);

      // Verify schedule was advanced to the next scheduled interval
      const updated = await SIPService.getSIPPlanById(user1Id, missedPlan.id);
      assert.ok(updated?.nextDueDate);
      assert.ok(new Date(updated.nextDueDate) > new Date(threeDaysAgo));
    });
  });

  // ==========================================================================
  // SECTION 7: USER ISOLATION (2 Tests)
  // ==========================================================================
  describe('7. User & Account Data Isolation', () => {
    it('7.1 Executes SIPs for multiple distinct users in the same cycle without cross-account contamination', async () => {
      const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();

      // Create a mutual fund instrument for User 2
      const u2Inst = await InvestmentInstrumentsService.createInstrument(user2Id, {
        name: 'User 2 Nifty ETF',
        instrumentType: 'MUTUAL_FUND',
        symbol: 'U2NIFTY',
        currency: 'INR',
      });
      const pg = await getRawPgClient();
      await pg.query(
        `INSERT INTO market_prices (instrument_id, price, currency, price_timestamp, source)
         VALUES ($1, '100.0000', 'INR', NOW(), 'MANUAL');`,
        [u2Inst.id]
      );

      // Plan for User 1
      const u1Plan = await SIPService.createSIPPlan(user1Id, {
        investmentAccountId: user1DematId,
        instrumentId: mutualFundId,
        sourceAccountId: user1BankId,
        amount: '1000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      // Plan for User 2
      const u2Plan = await SIPService.createSIPPlan(user2Id, {
        investmentAccountId: user2DematId,
        instrumentId: u2Inst.id,
        sourceAccountId: user2BankId,
        amount: '2000.00',
        frequency: 'MONTHLY',
        startDate: pastDate,
        nextDueDate: pastDate,
      });

      const u1BankBefore = await AccountsService.getAccountById(user1Id, user1BankId);
      const u2BankBefore = await AccountsService.getAccountById(user2Id, user2BankId);

      // Run scheduler cycle
      const cycle = await SIPSchedulerService.runCycle();

      const u1Detail = cycle.details.find((d) => d.sipPlanId === u1Plan.id);
      const u2Detail = cycle.details.find((d) => d.sipPlanId === u2Plan.id);

      assert.ok(u1Detail && u1Detail.status === 'EXECUTED');
      assert.ok(u2Detail && u2Detail.status === 'EXECUTED');
      assert.equal(u1Detail.userId, user1Id);
      assert.equal(u2Detail.userId, user2Id);

      // Verify User 1 bank was deducted by exactly 1000
      const u1BankAfter = await AccountsService.getAccountById(user1Id, user1BankId);
      assert.equal(
        new Decimal(u1BankBefore!.currentBalance).minus(new Decimal(u1BankAfter!.currentBalance)).toFixed(2),
        '1000.00'
      );

      // Verify User 2 bank was deducted by exactly 2000
      const u2BankAfter = await AccountsService.getAccountById(user2Id, user2BankId);
      assert.equal(
        new Decimal(u2BankBefore!.currentBalance).minus(new Decimal(u2BankAfter!.currentBalance)).toFixed(2),
        '2000.00'
      );
    });
  });

  // ==========================================================================
  // SECTION 8: SCHEDULER LIFECYCLE & CONFIGURATION (3 Tests)
  // ==========================================================================
  describe('8. Scheduler Lifecycle & Configuration', () => {
    it('8.1 Starts scheduler once and ignores duplicate start calls', () => {
      assert.equal(SIPSchedulerService.isSchedulerRunning(), false);

      const started1 = SIPSchedulerService.start();
      assert.equal(started1, true);
      assert.equal(SIPSchedulerService.isSchedulerRunning(), true);

      // Duplicate start call must be ignored
      const started2 = SIPSchedulerService.start();
      assert.equal(started2, false);
      assert.equal(SIPSchedulerService.isSchedulerRunning(), true);

      // Stop cleanly
      const stopped = SIPSchedulerService.stop();
      assert.equal(stopped, true);
      assert.equal(SIPSchedulerService.isSchedulerRunning(), false);
    });

    it('8.2 Respects SIP_SCHEDULER_INTERVAL_MS environment configuration', () => {
      const prev = process.env.SIP_SCHEDULER_INTERVAL_MS;
      try {
        process.env.SIP_SCHEDULER_INTERVAL_MS = '600000'; // 10 minutes
        assert.equal(SIPSchedulerService.getIntervalMs(), 600000);
      } finally {
        process.env.SIP_SCHEDULER_INTERVAL_MS = prev;
      }
    });

    it('8.3 Respects SIP_SCHEDULER_ENABLED=false flag', () => {
      const prev = process.env.SIP_SCHEDULER_ENABLED;
      try {
        process.env.SIP_SCHEDULER_ENABLED = 'false';
        assert.equal(SIPSchedulerService.isEnabled(), false);
        const started = SIPSchedulerService.start();
        assert.equal(started, false, 'Disabled scheduler must not start');
        assert.equal(SIPSchedulerService.isSchedulerRunning(), false);
      } finally {
        process.env.SIP_SCHEDULER_ENABLED = prev;
      }
    });
  });

  after(async () => {
    SIPSchedulerService.stop();
    const pg = await getRawPgClient();
    for (const uid of [user1Id, user2Id]) {
      if (!uid) continue;
      await pg.query(`DELETE FROM sip_executions WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM notifications WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM sip_plans WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_cash_movements WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_transactions WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_holdings WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM market_prices WHERE instrument_id IN (SELECT id FROM investment_instruments WHERE user_id = $1)`, [uid]);
      await pg.query(`DELETE FROM investment_instruments WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM investment_accounts WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM accounts WHERE user_id = $1`, [uid]);
      await pg.query(`DELETE FROM users WHERE id = $1`, [uid]);
    }
  });
});

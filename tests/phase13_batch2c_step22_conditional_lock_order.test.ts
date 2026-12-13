/**
 * Phase 13 — Sub-Batch 2C — Step 2.2: Targeted Conditional Lock-Order Remediation Regression Suite
 *
 * Covers the five confirmed conditional and cross-caller lock-order inversions from Step 2.1:
 *  1. SIPService.executeSIP: bounded rollback-and-retry (max 3 attempts) when linked entities change before sip_plans FOR UPDATE
 *  2. CorporateActionsService.applyCorporateAction (RIGHTS_ISSUE): aligned DEMERGER/SPIN_OFF replay + ascending accounts pre-locking before holdings locks + no unrelated account locks
 *  3. InvestmentTransactionsService.deleteTransaction: bounded rollback-and-retry (max 3 attempts) instead of in-place lower-ranked locks
 *  4. MarketDataService.syncInstrumentHoldingsToLatestPrice & InvestmentHoldingsService.updateHoldingValuation: deterministic multi-holding lock ordering (investment_account_id ASC, instrument_id ASC, id ASC)
 *  5. ImportExportService.commitImport: canonical pre-locking of investment_accounts, investment_instruments, accounts, and existing holdings before repeated transaction processing
 *  6. Retry exhaustion and rollback guarantees without duplicate financial mutations
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'phase13_batch2c_step22_jwt_secret_minimum_64_characters_long_xyz';
process.env.AUTH_COOKIE_SECURE = 'false';
process.env.AUTH_COOKIE_SAMESITE = 'lax';
process.env.ALLOW_BEARER_AUTH_FALLBACK = 'false';
process.env.SIP_SCHEDULER_ENABLED = 'false';

import { PGlite } from '@electric-sql/pglite';
import { closeDb, getRawPgClient, initDb } from '../backend/src/db/index.ts';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { MarketDataService } from '../backend/src/services/market-data.service.ts';
import { SIPService } from '../backend/src/services/sip.service.ts';
import { ImportExportService } from '../backend/src/services/import-export.service.ts';

interface TracedQuery {
  sql: string;
  params: any[];
}

function extractForUpdateEvents(trace: TracedQuery[]): Array<{ table: string; sql: string; params: any[] }> {
  const events: Array<{ table: string; sql: string; params: any[] }> = [];
  for (const item of trace) {
    if (!/\bFOR\s+UPDATE\b/i.test(item.sql)) continue;
    const match = item.sql.match(/\bFROM\s+([a-z_]+)\b/i);
    if (match?.[1]) {
      events.push({
        table: match[1].toLowerCase(),
        sql: item.sql,
        params: item.params,
      });
    }
  }
  return events;
}

async function withQueryTrace<T>(fn: (trace: TracedQuery[]) => Promise<T>): Promise<{ result: T; trace: TracedQuery[] }> {
  const trace: TracedQuery[] = [];
  const origQuery = PGlite.prototype.query;
  const origTransaction = PGlite.prototype.transaction;

  (PGlite.prototype as any).query = async function (sql: string, params?: any[], options?: any) {
    trace.push({ sql: String(sql), params: Array.isArray(params) ? [...params] : [] });
    return origQuery.call(this, sql, params, options);
  };

  (PGlite.prototype as any).transaction = async function (callback: (tx: any) => Promise<any>) {
    trace.push({ sql: 'BEGIN', params: [] });
    try {
      const res = await origTransaction.call(this, async (tx: any) => {
        const origTxQuery = tx.query.bind(tx);
        tx.query = async (sql: string, params?: any[], options?: any) => {
          trace.push({ sql: String(sql), params: Array.isArray(params) ? [...params] : [] });
          return origTxQuery(sql, params, options);
        };
        return callback(tx);
      });
      trace.push({ sql: 'COMMIT', params: [] });
      return res;
    } catch (err) {
      trace.push({ sql: 'ROLLBACK', params: [] });
      throw err;
    }
  };

  try {
    const result = await fn(trace);
    return { result, trace };
  } finally {
    PGlite.prototype.query = origQuery;
    PGlite.prototype.transaction = origTransaction;
  }
}

describe('Phase 13 — Sub-Batch 2C — Step 2.2: Targeted Conditional Lock-Order Remediation', () => {
  let tmpDir: string;
  let userId: string;
  let seq = 0;

  function nextTag(prefix: string): string {
    seq += 1;
    return `${prefix}_${seq}`;
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'step22-lock-order-'));
    process.env.PGLITE_DATA_DIR = tmpDir;
    delete process.env.DATABASE_URL;
    await initDb();
    await runMigrations();

    const pg = await getRawPgClient();
    const res = await pg.query(
      `INSERT INTO users (email, password_hash, name, currency)
       VALUES ($1, $2, $3, 'INR')
       RETURNING id`,
      ['step22.lockorder@test.local', 'hashed_password_placeholder', 'Step 2.2 Lock Audit User']
    );
    userId = res.rows[0].id;
  });

  after(async () => {
    await closeDb();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // =========================================================================
  // 1. SIPService.executeSIP — Concurrent Entity Mutation & Bounded Retry
  // =========================================================================
  describe('Area 1: SIPService.executeSIP bounded rollback-and-retry', () => {
    it('rolls back without acquiring lower-ranked locks after sip_plans when source_account_id changes concurrently, then succeeds on retry with zero duplicates', async () => {
      const bank1 = await AccountsService.createAccount(userId, {
        name: nextTag('SIP_Bank1'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const bank2 = await AccountsService.createAccount(userId, {
        name: nextTag('SIP_Bank2'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('SIP_Demat'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('SIP_MF'),
        symbol: nextTag('SIPMF'),
        instrumentType: 'MUTUAL_FUND',
        currency: 'INR',
      });
      await MarketDataService.recordPrice(userId, inst.id, { price: '100.0000', source: 'MANUAL' });

      const dueDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      const sip = await SIPService.createSIPPlan(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bank1.id,
        amount: '2500.00',
        frequency: 'MONTHLY',
        startDate: dueDate,
      });

      const attemptsSeen: number[] = [];
      const { result, trace } = await withQueryTrace(() =>
        SIPService.executeSIP(userId, sip.id, {
          _testHookBeforeSipLock: async (txClient, attempt) => {
            attemptsSeen.push(attempt);
            if (attempt === 1) {
              // Simulate a concurrent change to source_account_id before sip_plans FOR UPDATE
              await txClient.query(
                `UPDATE sip_plans SET source_account_id = $1 WHERE id = $2 AND user_id = $3`,
                [bank2.id, sip.id, userId]
              );
            }
          },
        })
      );

      assert.deepEqual(attemptsSeen, [1, 2], 'Should rollback on attempt 1 and succeed on attempt 2');
      assert.equal(result.success, true);
      assert.equal(result.status, 'EXECUTED');

      // Inspect attempt 1 SQL segment (before first ROLLBACK): NO lower-ranked FOR UPDATE after sip_plans!
      const rollbackIdx = trace.findIndex((q) => /^\s*ROLLBACK\b/i.test(q.sql));
      assert.ok(rollbackIdx > 0, 'Attempt 1 must explicitly ROLLBACK on entity mismatch');
      const attempt1Locks = extractForUpdateEvents(trace.slice(0, rollbackIdx)).map((e) => e.table);
      assert.deepEqual(
        attempt1Locks,
        ['investment_accounts', 'investment_instruments', 'accounts', 'sip_plans'],
        'Attempt 1 must NOT acquire any lower-ranked lock after sip_plans'
      );

      // Verify exact single financial mutation (no duplicate execution, transaction, or cash movement)
      const pg = await getRawPgClient();
      const execCnt = await pg.query(`SELECT COUNT(*)::int as cnt FROM sip_executions WHERE sip_plan_id = $1`, [sip.id]);
      const txCnt = await pg.query(`SELECT COUNT(*)::int as cnt FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2`, [userId, inst.id]);
      const cmCnt = await pg.query(`SELECT COUNT(*)::int as cnt FROM investment_cash_movements WHERE user_id = $1 AND account_id IN ($2, $3)`, [userId, bank1.id, bank2.id]);
      const bank1After = await AccountsService.getAccountById(userId, bank1.id);
      const bank2After = await AccountsService.getAccountById(userId, bank2.id);

      assert.equal(execCnt.rows[0].cnt, 1);
      assert.equal(txCnt.rows[0].cnt, 1);
      assert.equal(cmCnt.rows[0].cnt, 1);
      assert.equal(bank1After?.currentBalance, '7500.00');
      assert.equal(bank2After?.currentBalance, '10000.00');
    });

    it('exhausts cleanly at maximum 3 attempts with HTTP 409 and zero financial mutations when concurrent entity changes persist', async () => {
      const bank1 = await AccountsService.createAccount(userId, {
        name: nextTag('SIP_Exhaust_B1'),
        type: 'BANK',
        openingBalance: '8000.00',
        currency: 'INR',
      });
      const bank2 = await AccountsService.createAccount(userId, {
        name: nextTag('SIP_Exhaust_B2'),
        type: 'BANK',
        openingBalance: '8000.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('SIP_Exhaust_Demat'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('SIP_Exhaust_MF'),
        symbol: nextTag('SIPEXH'),
        instrumentType: 'MUTUAL_FUND',
        currency: 'INR',
      });
      await MarketDataService.recordPrice(userId, inst.id, { price: '50.0000', source: 'MANUAL' });

      const dueDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      const sip = await SIPService.createSIPPlan(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bank1.id,
        amount: '1500.00',
        frequency: 'MONTHLY',
        startDate: dueDate,
      });

      const attemptsSeen: number[] = [];
      let caughtErr: any = null;

      try {
        await SIPService.executeSIP(userId, sip.id, {
          _testHookBeforeSipLock: async (txClient, attempt) => {
            attemptsSeen.push(attempt);
            await txClient.query(
              `UPDATE sip_plans SET source_account_id = $1 WHERE id = $2 AND user_id = $3`,
              [bank2.id, sip.id, userId]
            );
          },
        });
      } catch (err) {
        caughtErr = err;
      }

      assert.deepEqual(attemptsSeen, [1, 2, 3], 'Must stop at exactly 3 bounded attempts');
      assert.ok(caughtErr, 'Must throw on retry exhaustion');
      assert.equal(caughtErr.statusCode, 409);
      assert.equal(caughtErr.code, 'CONCURRENT_LOCK_ORDER_CONFLICT');

      const pg = await getRawPgClient();
      const execCnt = await pg.query(`SELECT COUNT(*)::int as cnt FROM sip_executions WHERE sip_plan_id = $1`, [sip.id]);
      const txCnt = await pg.query(`SELECT COUNT(*)::int as cnt FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2`, [userId, inst.id]);
      const bank1After = await AccountsService.getAccountById(userId, bank1.id);
      assert.equal(execCnt.rows[0].cnt, 0);
      assert.equal(txCnt.rows[0].cnt, 0);
      assert.equal(bank1After?.currentBalance, '8000.00');
    });

    it('does not retry non-retryable SIP validation failures (e.g. insufficient funds)', async () => {
      const bank = await AccountsService.createAccount(userId, {
        name: nextTag('SIP_LowBal'),
        type: 'BANK',
        openingBalance: '100.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('SIP_LowBal_Demat'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('SIP_LowBal_MF'),
        symbol: nextTag('SIPLOW'),
        instrumentType: 'MUTUAL_FUND',
        currency: 'INR',
      });
      await MarketDataService.recordPrice(userId, inst.id, { price: '50.0000', source: 'MANUAL' });

      const dueDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      const sip = await SIPService.createSIPPlan(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bank.id,
        amount: '5000.00',
        frequency: 'MONTHLY',
        startDate: dueDate,
      });

      const attemptsSeen: number[] = [];
      const res = await SIPService.executeSIP(userId, sip.id, {
        _testHookBeforeSipLock: async (_txClient, attempt) => {
          attemptsSeen.push(attempt);
        },
      });

      assert.deepEqual(attemptsSeen, [1], 'Validation failure must NOT trigger retries');
      assert.equal(res.success, false);
      assert.equal(res.status, 'INSUFFICIENT_FUNDS');
    });
  });

  // =========================================================================
  // 2. CorporateActionsService.applyCorporateAction — RIGHTS_ISSUE on DEMERGER/SPIN_OFF
  // =========================================================================
  describe('Area 2: CorporateActionsService RIGHTS_ISSUE with DEMERGER/SPIN_OFF holdings', () => {
    it('pre-locks all funding accounts (global + accountSourceAccounts) in ascending UUID order BEFORE investment_holdings for DEMERGER-derived holdings, without locking unrelated accounts', async () => {
      const bankA = await AccountsService.createAccount(userId, {
        name: nextTag('CA_FundA'),
        type: 'BANK',
        openingBalance: '50000.00',
        currency: 'INR',
      });
      const bankB = await AccountsService.createAccount(userId, {
        name: nextTag('CA_FundB'),
        type: 'BANK',
        openingBalance: '50000.00',
        currency: 'INR',
      });
      const unrelatedBank = await AccountsService.createAccount(userId, {
        name: nextTag('CA_Unrelated'),
        type: 'BANK',
        openingBalance: '50000.00',
        currency: 'INR',
      });
      const invAcc1 = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('CA_Inv1'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const invAcc2 = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('CA_Inv2'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const parentInst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('ParentCo'),
        symbol: nextTag('PRNT'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });
      const demergedInst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('DemergedCo'),
        symbol: nextTag('DMRG'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // Buy parent shares in both investment accounts (no direct BUY on demergedInst!)
      await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc1.id,
        instrumentId: parentInst.id,
        sourceAccountId: bankA.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-10',
        quantity: '20',
        price: '100.00',
      });
      await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc2.id,
        instrumentId: parentInst.id,
        sourceAccountId: bankB.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-10',
        quantity: '10',
        price: '100.00',
      });

      // Apply DEMERGER 1:1 -> creates demergedInst holdings purely from DEMERGER transactions
      const demergerAction = await CorporateActionsService.createCorporateAction(userId, {
        instrumentId: parentInst.id,
        targetInstrumentId: demergedInst.id,
        actionType: 'DEMERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: '1',
        ratioDenominator: '1',
        allocationPercent: '40',
        fractionalHandling: 'ROUND_DOWN',
      });
      await CorporateActionsService.applyCorporateAction(userId, demergerAction.id);

      // Now apply RIGHTS_ISSUE 1:2 @ 50 on demergedInst (invAcc1 -> 10 rights = 500 from bankA; invAcc2 -> 5 rights = 250 from bankB)
      // Also attach unrelatedBank to an ineligible account key to confirm it is NOT locked
      const rightsAction = await CorporateActionsService.createCorporateAction(userId, {
        instrumentId: demergedInst.id,
        actionType: 'RIGHTS_ISSUE',
        effectiveDate: '2025-03-15',
        recordDate: '2025-03-10',
        ratioNumerator: '1',
        ratioDenominator: '2',
        subscriptionPrice: '50.00',
        sourceAccountId: bankA.id,
        metadata: {
          sourceAccountId: bankA.id,
          accountSourceAccounts: {
            [invAcc2.id]: bankB.id,
            '00000000-0000-0000-0000-000000000099': unrelatedBank.id,
          },
        },
      });

      const { result, trace } = await withQueryTrace(() =>
        CorporateActionsService.applyCorporateAction(userId, rightsAction.id)
      );

      assert.equal(result.corporateAction.status, 'APPLIED');
      assert.equal(result.cashMovements.length, 2);

      const lockEvents = extractForUpdateEvents(trace);
      const firstAccountLockIdx = lockEvents.findIndex((e) => e.table === 'accounts');
      const firstHoldingLockIdx = lockEvents.findIndex((e) => e.table === 'investment_holdings');
      assert.ok(firstAccountLockIdx >= 0, 'accounts FOR UPDATE must occur');
      assert.ok(firstHoldingLockIdx >= 0, 'investment_holdings FOR UPDATE must occur');
      assert.ok(
        firstAccountLockIdx < firstHoldingLockIdx,
        `accounts (Rank 3) MUST be pre-locked BEFORE investment_holdings (Rank 5); got order: ${lockEvents.map((e) => e.table).join(' -> ')}`
      );

      // Verify pre-lock batch locked ONLY [bankA, bankB] in ascending UUID order and NEVER unrelatedBank
      const preLockAccountEvent = lockEvents[firstAccountLockIdx];
      assert.match(preLockAccountEvent.sql, /ORDER\s+BY\s+id\s+ASC\s+FOR\s+UPDATE/i);
      const lockedAccountIdsParam: string[] = preLockAccountEvent.params[1] || [];
      assert.deepEqual(lockedAccountIdsParam, [bankA.id, bankB.id].sort());
      assert.ok(!lockedAccountIdsParam.includes(unrelatedBank.id), 'Must not lock unrelated bank accounts');

      // Verify balances debited accurately
      const bankAAfter = await AccountsService.getAccountById(userId, bankA.id);
      const bankBAfter = await AccountsService.getAccountById(userId, bankB.id);
      assert.equal(bankAAfter?.currentBalance, '47500.00'); // 50000 - 2000 (parent buy) - 500 (10 * 50)
      assert.equal(bankBAfter?.currentBalance, '48750.00'); // 50000 - 1000 (parent buy) - 250 (5 * 50)
    });

    it('recognizes SPIN_OFF-derived holdings and fails safely without partial mutation on missing or insufficient funding account', async () => {
      const bank = await AccountsService.createAccount(userId, {
        name: nextTag('SpinOff_Bank'),
        type: 'BANK',
        openingBalance: '1600.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('SpinOff_Inv'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const parentInst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('SpinParent'),
        symbol: nextTag('SPPR'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });
      const spinInst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('SpinTarget'),
        symbol: nextTag('SPTG'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // Buy 10 parent shares @ 100 = 1000 -> bank left with 600.00 (sufficient at action creation time)
      await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: parentInst.id,
        sourceAccountId: bank.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-05',
        quantity: '10',
        price: '100.00',
      });

      const spinAction = await CorporateActionsService.createCorporateAction(userId, {
        instrumentId: parentInst.id,
        targetInstrumentId: spinInst.id,
        actionType: 'SPIN_OFF',
        effectiveDate: '2025-02-01',
        ratioNumerator: '1',
        ratioDenominator: '1',
        allocationPercent: '30',
        fractionalHandling: 'ROUND_DOWN',
      });
      await CorporateActionsService.applyCorporateAction(userId, spinAction.id);

      // 1) Missing funding account on a pending RIGHTS_ISSUE must fail BEFORE locking holdings or mutating anything
      const rightsNoFund = await CorporateActionsService.createCorporateAction(userId, {
        instrumentId: spinInst.id,
        actionType: 'RIGHTS_ISSUE',
        effectiveDate: '2025-03-15',
        recordDate: '2025-03-10',
        ratioNumerator: '1',
        ratioDenominator: '1',
        subscriptionPrice: '50.00',
        sourceAccountId: bank.id,
      });
      const pgSetup = await getRawPgClient();
      await pgSetup.query(`UPDATE corporate_actions SET metadata = '{}'::jsonb WHERE id = $1`, [rightsNoFund.id]);
      await assert.rejects(
        () => CorporateActionsService.applyCorporateAction(userId, rightsNoFund.id),
        /Source account is required for paid Rights Issue subscription/i
      );

      // 2) Insufficient balance at apply time (create while balance is 600, then reduce balance to 200 before apply)
      const rightsLowBal = await CorporateActionsService.createCorporateAction(userId, {
        instrumentId: spinInst.id,
        actionType: 'RIGHTS_ISSUE',
        effectiveDate: '2025-03-16',
        recordDate: '2025-03-10',
        ratioNumerator: '1',
        ratioDenominator: '1',
        subscriptionPrice: '50.00',
        sourceAccountId: bank.id,
      });
      await pgSetup.query(`UPDATE accounts SET current_balance = '200.00' WHERE id = $1`, [bank.id]);

      await assert.rejects(
        () => CorporateActionsService.applyCorporateAction(userId, rightsLowBal.id),
        /Insufficient balance in source account/i
      );

      // Verify zero mutations occurred
      const pg = await getRawPgClient();
      const statusRes = await pg.query(`SELECT status FROM corporate_actions WHERE id = $1`, [rightsLowBal.id]);
      const rightsTxCnt = await pg.query(
        `SELECT COUNT(*)::int as cnt FROM investment_transactions WHERE corporate_action_id = $1`,
        [rightsLowBal.id]
      );
      const bankAfter = await AccountsService.getAccountById(userId, bank.id);
      assert.equal(statusRes.rows[0].status, 'DRAFT');
      assert.equal(rightsTxCnt.rows[0].cnt, 0);
      assert.equal(bankAfter?.currentBalance, '200.00');
    });
  });

  // =========================================================================
  // 3. InvestmentTransactionsService.deleteTransaction — Bounded Retry
  // =========================================================================
  describe('Area 3: InvestmentTransactionsService.deleteTransaction defensive fallback retry', () => {
    it('rolls back instead of acquiring lower-ranked accounts lock after Rank 6/7, then succeeds on retry with exact single reversal', async () => {
      const bank1 = await AccountsService.createAccount(userId, {
        name: nextTag('Del_Bank1'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const bank2 = await AccountsService.createAccount(userId, {
        name: nextTag('Del_Bank2'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('Del_InvAcc'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('Del_Stock'),
        symbol: nextTag('DELS'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const buyTx = await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bank1.id,
        transactionType: 'BUY',
        transactionDate: '2025-04-01',
        quantity: '10',
        price: '200.00',
      });

      const attemptsSeen: number[] = [];
      const { result, trace } = await withQueryTrace(() =>
        InvestmentTransactionsService.deleteTransaction(userId, buyTx.id, {
          _testHookBeforeTransactionLock: async (txClient, attempt) => {
            attemptsSeen.push(attempt);
            if (attempt === 1) {
              // Simulate a concurrent cash movement referencing an unseen bank account (bank2)
              await txClient.query(
                `INSERT INTO investment_cash_movements
                   (id, user_id, investment_transaction_id, account_id, direction, amount, movement_type, transaction_date)
                 VALUES (gen_random_uuid(), $1, $2, $3, 'OUT', '50.00', 'FEE', NOW())`,
                [userId, buyTx.id, bank2.id]
              );
            }
          },
        })
      );

      assert.deepEqual(attemptsSeen, [1, 2], 'Must roll back on attempt 1 and succeed on attempt 2');
      assert.equal(result.success, true);

      // Verify attempt 1 rolled back WITHOUT acquiring any accounts/investment_holdings lock after investment_transactions/investment_cash_movements
      const rollbackIdx = trace.findIndex((q) => /^\s*ROLLBACK\b/i.test(q.sql));
      assert.ok(rollbackIdx > 0, 'Attempt 1 must explicitly ROLLBACK');
      const attempt1Locks = extractForUpdateEvents(trace.slice(0, rollbackIdx)).map((e) => e.table);
      assert.deepEqual(
        attempt1Locks,
        ['accounts', 'investment_holdings', 'investment_transactions', 'investment_cash_movements'],
        'Attempt 1 must never acquire a lower-ranked accounts/holdings lock after Rank 6/7'
      );

      // Verify exact reversal (no double credit)
      const bank1After = await AccountsService.getAccountById(userId, bank1.id);
      assert.equal(bank1After?.currentBalance, '10000.00');
      const holdingAfter = await InvestmentHoldingsService.getOrCreateHolding(userId, invAcc.id, inst.id);
      assert.equal(Number(holdingAfter.quantity), 0);
    });

    it('exhausts at 3 attempts with HTTP 409 and preserves transaction/balance/holding without partial mutations', async () => {
      const bank1 = await AccountsService.createAccount(userId, {
        name: nextTag('DelExh_B1'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const bank2 = await AccountsService.createAccount(userId, {
        name: nextTag('DelExh_B2'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('DelExh_Inv'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('DelExh_Inst'),
        symbol: nextTag('DELEX'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const buyTx = await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bank1.id,
        transactionType: 'BUY',
        transactionDate: '2025-04-02',
        quantity: '5',
        price: '400.00',
      });

      const attemptsSeen: number[] = [];
      let caughtErr: any = null;
      try {
        await InvestmentTransactionsService.deleteTransaction(userId, buyTx.id, {
          _testHookBeforeTransactionLock: async (txClient, attempt) => {
            attemptsSeen.push(attempt);
            await txClient.query(
              `INSERT INTO investment_cash_movements
                 (id, user_id, investment_transaction_id, account_id, direction, amount, movement_type, transaction_date)
               VALUES (gen_random_uuid(), $1, $2, $3, 'OUT', '10.00', 'FEE', NOW())`,
              [userId, buyTx.id, bank2.id]
            );
          },
        });
      } catch (err) {
        caughtErr = err;
      }

      assert.deepEqual(attemptsSeen, [1, 2, 3], 'Must exhaust cleanly at exactly 3 attempts');
      assert.ok(caughtErr);
      assert.equal(caughtErr.statusCode, 409);
      assert.equal(caughtErr.code, 'CONCURRENT_LOCK_ORDER_CONFLICT');

      // Verify zero partial mutations
      const pg = await getRawPgClient();
      const txStillThere = await pg.query(`SELECT id FROM investment_transactions WHERE id = $1`, [buyTx.id]);
      const cmStillThere = await pg.query(
        `SELECT COUNT(*)::int as cnt FROM investment_cash_movements WHERE investment_transaction_id = $1`,
        [buyTx.id]
      );
      const bank1After = await AccountsService.getAccountById(userId, bank1.id);
      assert.equal(txStillThere.rows.length, 1);
      assert.equal(cmStillThere.rows[0].cnt, 1);
      assert.equal(bank1After?.currentBalance, '8000.00');
    });

    it('preserves H9-06 legacy linked financial transaction HTTP 409 guard without retrying', async () => {
      const bank = await AccountsService.createAccount(userId, {
        name: nextTag('DelLegacy_Bank'),
        type: 'BANK',
        openingBalance: '10000.00',
        currency: 'INR',
      });
      const invAcc = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('DelLegacy_Inv'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('DelLegacy_Inst'),
        symbol: nextTag('DELLG'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const buyTx = await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc.id,
        instrumentId: inst.id,
        sourceAccountId: bank.id,
        transactionType: 'BUY',
        transactionDate: '2025-04-03',
        quantity: '2',
        price: '500.00',
      });

      const pg = await getRawPgClient();
      await pg.query(
        `INSERT INTO transactions (user_id, account_id, type, amount, transaction_date, description, investment_transaction_id)
         VALUES ($1, $2, 'EXPENSE', '1000.00', NOW(), 'Legacy Linked Tx', $3)`,
        [userId, bank.id, buyTx.id]
      );

      const attemptsSeen: number[] = [];
      let caughtErr: any = null;
      try {
        await InvestmentTransactionsService.deleteTransaction(userId, buyTx.id, {
          _testHookBeforeTransactionLock: async (_txClient, attempt) => {
            attemptsSeen.push(attempt);
          },
        });
      } catch (err) {
        caughtErr = err;
      }

      assert.deepEqual(attemptsSeen, [1], 'Legacy-link 409 error must NOT be retried');
      assert.equal(caughtErr?.statusCode, 409);
      assert.equal(caughtErr?.code, 'LEGACY_LINKED_TRANSACTIONS_EXIST');
    });
  });

  // =========================================================================
  // 4. MarketDataService & InvestmentHoldingsService — Deterministic Multi-Holding Lock Order
  // =========================================================================
  describe('Area 4: Deterministic multi-holding lock ordering in MarketDataService and InvestmentHoldingsService', () => {
    it('locks and updates multiple active holdings in investment_account_id ASC, instrument_id ASC order during recordPrice and updateHoldingValuation', async () => {
      const invAccs = await Promise.all([
        InvestmentAccountsService.createAccount(userId, { name: nextTag('MH_InvA'), accountType: 'DEMAT', currency: 'INR' }),
        InvestmentAccountsService.createAccount(userId, { name: nextTag('MH_InvB'), accountType: 'DEMAT', currency: 'INR' }),
        InvestmentAccountsService.createAccount(userId, { name: nextTag('MH_InvC'), accountType: 'DEMAT', currency: 'INR' }),
      ]);
      const inst = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('MH_Stock'),
        symbol: nextTag('MHST'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const holdingByAccId = new Map<string, any>();
      for (const acc of invAccs) {
        await InvestmentTransactionsService.recordTransaction(userId, {
          investmentAccountId: acc.id,
          instrumentId: inst.id,
          transactionType: 'BUY',
          transactionDate: '2025-05-01',
          quantity: '10',
          price: '100.00',
        });
        const h = await InvestmentHoldingsService.getOrCreateHolding(userId, acc.id, inst.id);
        holdingByAccId.set(acc.id, h);
      }

      const sortedAccIds = invAccs.map((a) => a.id).sort();
      const expectedHoldingUpdateOrder = sortedAccIds.map((accId) => holdingByAccId.get(accId).id);

      // A) MarketDataService.recordPrice -> syncInstrumentHoldingsToLatestPrice
      const { trace: mpTrace } = await withQueryTrace(() =>
        MarketDataService.recordPrice(userId, inst.id, { price: '125.00', source: 'MANUAL' })
      );

      const mpHoldingLock = extractForUpdateEvents(mpTrace).find((e) => e.table === 'investment_holdings');
      assert.ok(mpHoldingLock, 'syncInstrumentHoldingsToLatestPrice must lock investment_holdings FOR UPDATE');
      assert.match(
        mpHoldingLock.sql,
        /ORDER\s+BY\s+investment_account_id\s+ASC\s*,\s*instrument_id\s+ASC\s*,\s*id\s+ASC\s+FOR\s+UPDATE/i
      );

      const mpUpdatedHoldingIds = mpTrace
        .filter((q) => /^\s*UPDATE\s+investment_holdings\b/i.test(q.sql))
        .map((q) => q.params[2]);
      assert.deepEqual(
        mpUpdatedHoldingIds,
        expectedHoldingUpdateOrder,
        'syncInstrumentHoldingsToLatestPrice must update holdings in ascending investment_account_id order'
      );

      // B) InvestmentHoldingsService.updateHoldingValuation targeting the HIGHEST investment_account_id holding
      // with combined quantity + currentPrice edit
      const highestHoldingId = expectedHoldingUpdateOrder[expectedHoldingUpdateOrder.length - 1];
      const { result: updatedHolding, trace: uhTrace } = await withQueryTrace(() =>
        InvestmentHoldingsService.updateHoldingValuation(userId, highestHoldingId, {
          quantity: '15',
          currentPrice: '150.00',
        })
      );

      const firstHoldingLockIdx = uhTrace.findIndex(
        (q) =>
          /\bFROM\s+investment_holdings\b/i.test(q.sql) &&
          /ORDER\s+BY\s+investment_account_id\s+ASC\s*,\s*instrument_id\s+ASC\s*,\s*id\s+ASC\s+FOR\s+UPDATE/i.test(q.sql)
      );
      const firstHoldingUpdateIdx = uhTrace.findIndex((q) => /^\s*UPDATE\s+investment_holdings\b/i.test(q.sql));
      assert.ok(firstHoldingLockIdx >= 0, 'updateHoldingValuation must pre-lock holdings in deterministic order');
      assert.ok(
        firstHoldingLockIdx < firstHoldingUpdateIdx,
        'Deterministic multi-holding FOR UPDATE must occur BEFORE mutating the target holding'
      );

      // Verify updated valuations across all 3 holdings
      assert.equal(Number(updatedHolding.quantity), 15);
      assert.equal(updatedHolding.currentPrice, '150.0000');
      assert.equal(updatedHolding.currentValue, '2250.00');

      const lowestHoldingAfter = await InvestmentHoldingsService.getHoldingById(userId, expectedHoldingUpdateOrder[0]);
      assert.equal(lowestHoldingAfter?.currentPrice, '150.0000');
      assert.equal(lowestHoldingAfter?.currentValue, '1500.00');
    });
  });

  // =========================================================================
  // 5. ImportExportService.commitImport — Canonical Pre-Locking Across Multiple Entities
  // =========================================================================
  describe('Area 5: ImportExportService canonical pre-locking for multi-account/instrument imports', () => {
    it('pre-locks all referenced investment_accounts, investment_instruments, accounts, and holdings in canonical order before repeated recordTransaction and market-price sync calls', async () => {
      const bank1 = await AccountsService.createAccount(userId, {
        name: nextTag('Imp_Bank1'),
        type: 'BANK',
        openingBalance: '50000.00',
        currency: 'INR',
      });
      const bank2 = await AccountsService.createAccount(userId, {
        name: nextTag('Imp_Bank2'),
        type: 'BANK',
        openingBalance: '50000.00',
        currency: 'INR',
      });
      const invAcc1 = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('Imp_Inv1'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const invAcc2 = await InvestmentAccountsService.createAccount(userId, {
        name: nextTag('Imp_Inv2'),
        accountType: 'DEMAT',
        currency: 'INR',
      });
      const inst1 = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('Imp_Stock1'),
        symbol: nextTag('IMPS1'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });
      const inst2 = await InvestmentInstrumentsService.createInstrument(userId, {
        name: nextTag('Imp_Stock2'),
        symbol: nextTag('IMPS2'),
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // Seed an existing holding on the higher-UUID pair to verify holdings pre-lock catches pre-existing rows
      await InvestmentTransactionsService.recordTransaction(userId, {
        investmentAccountId: invAcc2.id,
        instrumentId: inst2.id,
        sourceAccountId: bank2.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: '5',
        price: '100.00',
      });

      // Arrange entities in deliberately descending UUID order across chronological dates
      const [invLow, invHigh] = invAcc1.id < invAcc2.id ? [invAcc1, invAcc2] : [invAcc2, invAcc1];
      const [instLow, instHigh] = inst1.id < inst2.id ? [inst1, inst2] : [inst2, inst1];
      const [bankLow, bankHigh] = bank1.id < bank2.id ? [bank1, bank2] : [bank2, bank1];

      const backupPayload = {
        metadata: { version: '2.0', exportedAt: new Date().toISOString() },
        accounts: [],
        categories: [],
        transactions: [
          {
            accountName: bankHigh.name,
            type: 'INCOME',
            amount: '1000.00',
            transactionDate: '2025-06-01',
            description: 'Import Bonus Credit',
            externalId: nextTag('imp-tx'),
          },
        ],
        investmentTransactions: [
          {
            investmentAccountName: invHigh.name,
            instrumentSymbol: instHigh.symbol,
            instrumentType: 'STOCK',
            sourceBankName: bankHigh.name,
            transactionType: 'BUY',
            transactionDate: '2025-06-02',
            quantity: '10',
            price: '100.00',
            fees: '0',
            taxes: '0',
            externalId: nextTag('imp-invtx'),
          },
          {
            investmentAccountName: invLow.name,
            instrumentSymbol: instLow.symbol,
            instrumentType: 'STOCK',
            sourceBankName: bankLow.name,
            transactionType: 'BUY',
            transactionDate: '2025-06-03',
            quantity: '20',
            price: '50.00',
            fees: '0',
            taxes: '0',
            externalId: nextTag('imp-invtx'),
          },
        ],
        marketPrices: [
          {
            instrumentSymbol: instHigh.symbol,
            instrumentType: 'STOCK',
            price: '120.00',
            currency: 'INR',
            priceTimestamp: '2025-06-05T10:00:00.000Z',
            source: 'MANUAL',
          },
          {
            instrumentSymbol: instLow.symbol,
            instrumentType: 'STOCK',
            price: '60.00',
            currency: 'INR',
            priceTimestamp: '2025-06-05T10:00:00.000Z',
            source: 'MANUAL',
          },
        ],
      };

      const preview = await ImportExportService.previewImport(userId, backupPayload);
      assert.equal(preview.canCommit, true, `Preview summary: ${JSON.stringify(preview.summary)}`);

      const { result: commitRes, trace } = await withQueryTrace(() =>
        ImportExportService.commitImport(userId, preview.previewId)
      );

      assert.equal(commitRes.summary.transactions, 1);
      assert.equal(commitRes.summary.investmentTransactions, 2);
      assert.equal(commitRes.summary.marketPrices, 2);

      // Analyze SQL trace inside the atomic BEGIN..COMMIT block
      const beginIdx = trace.findIndex((q) => /^\s*BEGIN\b/i.test(q.sql));
      assert.ok(beginIdx >= 0, 'commitImport must execute inside a transaction');
      const txTrace = trace.slice(beginIdx);
      const lockEvents = extractForUpdateEvents(txTrace);

      // First 4 FOR UPDATE locks MUST be the canonical pre-lock sequence:
      // (1) investment_accounts ASC -> (2) investment_instruments ASC -> (3) accounts ASC -> (5) investment_holdings ASC
      assert.deepEqual(
        lockEvents.slice(0, 4).map((e) => e.table),
        ['investment_accounts', 'investment_instruments', 'accounts', 'investment_holdings'],
        `Pre-lock sequence must be strictly canonical; got: ${lockEvents.slice(0, 6).map((e) => e.table).join(' -> ')}`
      );

      const preLockedInvAccs = new Set<string>(lockEvents[0].params[1] || []);
      const preLockedInsts = new Set<string>(lockEvents[1].params[1] || []);
      const preLockedAccounts = new Set<string>(lockEvents[2].params[1] || []);

      assert.deepEqual(Array.from(preLockedInvAccs), [invLow.id, invHigh.id]);
      assert.deepEqual(Array.from(preLockedInsts), [instLow.id, instHigh.id]);
      assert.deepEqual(Array.from(preLockedAccounts), [bankLow.id, bankHigh.id]);

      // Every subsequent FOR UPDATE on Ranks 1/2/3 inside Step 8/9 MUST target ONLY already pre-locked IDs (re-entrant no-ops)
      const firstTaxOrHoldingMutationIdx = txTrace.findIndex(
        (q) => /\bDELETE\s+FROM\s+tax_realizations\b/i.test(q.sql) || /^\s*INSERT\s+INTO\s+investment_transactions\b/i.test(q.sql)
      );
      assert.ok(firstTaxOrHoldingMutationIdx > 0);
      const postMutationLocks = extractForUpdateEvents(txTrace.slice(firstTaxOrHoldingMutationIdx));
      for (const ev of postMutationLocks) {
        if (ev.table === 'investment_accounts') {
          assert.ok(preLockedInvAccs.has(ev.params[0]), `Unheld investment_accounts lock after mutation: ${ev.params[0]}`);
        } else if (ev.table === 'investment_instruments') {
          assert.ok(preLockedInsts.has(ev.params[0]), `Unheld investment_instruments lock after mutation: ${ev.params[0]}`);
        } else if (ev.table === 'accounts') {
          const ids = Array.isArray(ev.params[1]) ? ev.params[1] : [ev.params[0]];
          for (const id of ids) {
            assert.ok(preLockedAccounts.has(id), `Unheld accounts lock after mutation: ${id}`);
          }
        }
      }

      // Verify idempotent re-import creates 0 duplicates
      const preview2 = await ImportExportService.previewImport(userId, backupPayload);
      const commitRes2 = await ImportExportService.commitImport(userId, preview2.previewId);
      assert.equal(commitRes2.summary.transactions, 0);
      assert.equal(commitRes2.summary.investmentTransactions, 0);
    });
  });
});

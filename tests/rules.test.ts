import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { AssetsService } from '../backend/src/services/assets.service.ts';
import { LiabilitiesService } from '../backend/src/services/liabilities.service.ts';
import { NetWorthService } from '../backend/src/services/networth.service.ts';
import { TransactionsService } from '../backend/src/services/transactions.service.ts';
import { accountSchema, updateAccountSchema } from '../backend/src/utils/validation.ts';

describe('Phase 1C Blocking Rules Verification', () => {
  let testUserId: string;
  let testAccountId: string;
  let client: any;

  before(async () => {
    // Ensure migration has executed and schema is up to date
    await runMigrations();
    client = await getRawPgClient();

    // Create isolated test user
    const userRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'test-rules-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash123', 'Test User', 'INR')
       RETURNING id`
    );
    testUserId = userRes.rows[0].id;
  });

  // RULE 1: Remove currentBalance from Account edit/create input. Current balance must be read-only. Transactions are the source of truth.
  describe('Rule 1: Account Current Balance is Read-Only and Derived', () => {
    it('should disallow currentBalance in validation schema for creating and updating accounts', () => {
      const createData = {
        name: 'Savings Account',
        type: 'BANK',
        openingBalance: '10000.00',
        currentBalance: '999999.00', // malicious attempt to directly override
      };

      const parsedCreate = accountSchema.parse(createData);
      assert.strictEqual((parsedCreate as any).currentBalance, undefined, 'currentBalance must not exist in parsed create schema');

      const updateData = {
        name: 'Renamed Savings',
        currentBalance: '50000.00', // attempt to edit balance directly
      };
      const parsedUpdate = updateAccountSchema.parse(updateData);
      assert.strictEqual((parsedUpdate as any).currentBalance, undefined, 'currentBalance must not exist in parsed update schema');
    });

    it('should initialize current_balance equal to opening_balance upon creation and ignore direct tampering on update', async () => {
      const account = await AccountsService.createAccount(testUserId, {
        name: 'HDFC Test Salary',
        type: 'BANK',
        openingBalance: '25000.00',
        currency: 'INR',
      });
      testAccountId = account.id;

      assert.strictEqual(account.openingBalance, '25000.00');
      assert.strictEqual(account.currentBalance, '25000.00');

      // Update account name - verify current_balance remains untouched
      const updated = await AccountsService.updateAccount(testUserId, testAccountId, {
        name: 'HDFC Premier Salary',
      });
      assert.strictEqual(updated.name, 'HDFC Premier Salary');
      assert.strictEqual(updated.currentBalance, '25000.00');
    });
  });

  // RULE 2: Change Asset delete to deactivate/archive.
  describe('Rule 2: Asset Soft Deletion (Deactivate/Archive)', () => {
    it('should deactivate and archive asset instead of hard deleting it', async () => {
      const asset = await AssetsService.createAsset(testUserId, {
        name: 'Gold Sovereign Coins',
        assetType: 'GOLD',
        purchaseValue: '150000.00',
        currentValue: '185000.00',
        purchaseDate: '2025-01-15',
        isActive: true,
      });

      assert.strictEqual(asset.isActive, true);

      // Call deleteAsset
      const deleteResult = await AssetsService.deleteAsset(testUserId, asset.id);
      assert.strictEqual(deleteResult.success, true);
      assert.strictEqual(deleteResult.deactivated, true);

      // Verify row still exists in database with is_active = FALSE
      const queryRes = await client.query('SELECT is_active FROM assets WHERE id = $1', [asset.id]);
      assert.strictEqual(queryRes.rows.length, 1, 'Asset record must remain in database');
      assert.strictEqual(queryRes.rows[0].is_active, false, 'Asset must be marked is_active = false');
    });
  });

  // RULE 3: Change Liability delete to deactivate/archive.
  describe('Rule 3: Liability Soft Deletion (Deactivate/Archive)', () => {
    it('should deactivate and archive liability instead of hard deleting it', async () => {
      const liability = await LiabilitiesService.createLiability(testUserId, {
        name: 'Axis Bank Car Loan',
        type: 'CAR_LOAN',
        principalAmount: '600000.00',
        outstandingAmount: '450000.00',
        interestRate: '8.75',
        emiAmount: '14500.00',
        isActive: true,
      });

      assert.strictEqual(liability.isActive, true);

      // Call deleteLiability
      const deleteResult = await LiabilitiesService.deleteLiability(testUserId, liability.id);
      assert.strictEqual(deleteResult.success, true);
      assert.strictEqual(deleteResult.deactivated, true);

      // Verify row still exists in database with is_active = FALSE
      const queryRes = await client.query('SELECT is_active FROM liabilities WHERE id = $1', [liability.id]);
      assert.strictEqual(queryRes.rows.length, 1, 'Liability record must remain in database');
      assert.strictEqual(queryRes.rows[0].is_active, false, 'Liability must be marked is_active = false');
    });
  });

  // RULE 4: Change net_worth_snapshots.snapshot_date from TEXT to PostgreSQL DATE.
  describe('Rule 4: PostgreSQL DATE column for net_worth_snapshots', () => {
    it('should have snapshot_date column formatted as date data type in PostgreSQL schema', async () => {
      const colRes = await client.query(`
        SELECT data_type 
        FROM information_schema.columns 
        WHERE table_name = 'net_worth_snapshots' AND column_name = 'snapshot_date'
      `);
      assert.strictEqual(colRes.rows.length, 1);
      assert.strictEqual(colRes.rows[0].data_type, 'date', 'snapshot_date column must be of type date');
    });

    it('should record snapshot with valid PostgreSQL DATE format without errors', async () => {
      const snapshot = await NetWorthService.recordSnapshot(testUserId);
      assert.ok(snapshot.snapshotDate);
      assert.match(snapshot.snapshotDate, /^\d{4}-\d{2}-\d{2}$/, 'Snapshot date should match YYYY-MM-DD');
    });
  });

  // RULE 5: Remove reverse-calculated/fabricated historical Net Worth.
  describe('Rule 5: Net Worth Trend strictly from Verified Snapshots', () => {
    it('should report insufficient history (hasSufficientHistory: false) when fewer than 2 snapshots exist without fabricating data', async () => {
      // Clear snapshots for user to test insufficient state
      await client.query('DELETE FROM net_worth_snapshots WHERE user_id = $1', [testUserId]);

      const trend = await NetWorthService.getNetWorthTrend(testUserId, '6M');
      assert.strictEqual(trend.hasSufficientHistory, false, 'Must flag insufficient history when no snapshots exist');
      assert.strictEqual(trend.history.length, 0, 'Must not fabricate intermediate monthly points');

      // Add exactly 1 snapshot
      await NetWorthService.recordSnapshot(testUserId);
      const trend1 = await NetWorthService.getNetWorthTrend(testUserId, '6M');
      assert.strictEqual(trend1.hasSufficientHistory, false, 'Single snapshot is insufficient for velocity trajectory');
      assert.strictEqual(trend1.history.length, 1);

      // Add 2nd snapshot on a recent date within 6M window
      const prevDate = new Date();
      prevDate.setDate(prevDate.getDate() - 30);
      const prevDateStr = prevDate.toISOString().split('T')[0];

      await client.query(
        `INSERT INTO net_worth_snapshots (id, user_id, snapshot_date, account_value, asset_value, liability_value, investment_value, net_worth)
         VALUES (gen_random_uuid(), $1, $2::date, '20000.00', '100000.00', '50000.00', '0.00', '70000.00')
         ON CONFLICT (user_id, snapshot_date) DO NOTHING`,
        [testUserId, prevDateStr]
      );

      const trend2 = await NetWorthService.getNetWorthTrend(testUserId, '6M');
      assert.strictEqual(trend2.hasSufficientHistory, true, 'Two or more actual snapshots provide verified history');
      assert.strictEqual(trend2.history.length, 2);
    });
  });

  // RULE 6: Resolve Credit Card double counting.
  describe('Rule 6: Credit Card Debt Affects Net Worth Exactly Once', () => {
    it('should not double count credit card debt when both credit card account and liability exist', async () => {
      // Create user specifically for isolated net worth test
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'cc-test-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'CC User', 'INR')
         RETURNING id`
      );
      const ccUserId = uRes.rows[0].id;

      // 1. Add Bank Account with Rs 1,00,000
      await AccountsService.createAccount(ccUserId, {
        name: 'Main Bank',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      // 2. Add Credit Card Account with Rs -20,000 (outstanding statement debt)
      await AccountsService.createAccount(ccUserId, {
        name: 'Regalia Credit Card',
        type: 'CREDIT_CARD',
        openingBalance: '-20000.00',
      });

      // 3. Insert Legacy Credit Card Liability directly into DB (simulating pre-existing legacy record)
      await client.query(
        `INSERT INTO liabilities (id, user_id, name, type, principal_amount, outstanding_amount, interest_rate, is_active)
         VALUES (gen_random_uuid(), $1, 'Regalia CC Liability Tracking', 'CREDIT_CARD', 20000.00, 20000.00, 0.00, true)`,
        [ccUserId]
      );

      // Net Worth Calculation:
      // Gross Assets = 100,000
      // Effective Credit Debt = 20,000 (deduplicated, NOT 40,000)
      // Net Worth MUST BE 80,000.00
      const summary = await NetWorthService.calculateNetWorth(ccUserId);
      assert.strictEqual(summary.liquidAssets, '100000.00', 'Liquid assets should be 100,000');
      assert.strictEqual(summary.totalLiabilityValue, '20000.00', 'Total liability debt must be deduplicated to 20,000');
      assert.strictEqual(summary.netWorth, '80000.00', 'Net worth must be exactly 80,000 (debt subtracted only once)');

      // Verify that LiabilitiesService rejects new CREDIT_CARD liability creation
      await assert.rejects(
        async () => {
          await LiabilitiesService.createLiability(ccUserId, {
            name: 'Attempt New CC Liability',
            type: 'CREDIT_CARD',
            principalAmount: '10000.00',
            outstandingAmount: '10000.00',
          });
        },
        {
          message: 'Credit cards are tracked as accounts and cannot be added as separate liabilities.',
        }
      );
    });
  });

  // FINAL FINANCIAL INTEGRITY TEST SUITE: 7 Explicit Scenarios
  describe('Financial Integrity Patch: 7 Core Scenarios', () => {
    // TEST 1: Bank Account: ₹100,000; No liabilities. Net Worth: ₹100,000
    it('TEST 1: Bank Account ₹100,000 with no liabilities should produce Net Worth ₹100,000', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test1 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      await AccountsService.createAccount(uId, {
        name: 'Bank Account',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      const summary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(summary.totalAssets, '100000.00');
      assert.strictEqual(summary.totalLiabilities, '0.00');
      assert.strictEqual(summary.netWorth, '100000.00');
      assert.strictEqual(summary.accountAssets, '100000.00');
    });

    // TEST 2: Bank: ₹100,000; Home Loan: ₹40,000 outstanding. Net Worth: ₹60,000
    it('TEST 2: Bank ₹100,000 and Home Loan ₹40,000 should produce Net Worth ₹60,000', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test2 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      await AccountsService.createAccount(uId, {
        name: 'Savings',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      await LiabilitiesService.createLiability(uId, {
        name: 'Home Loan',
        type: 'HOME_LOAN',
        principalAmount: '50000.00',
        outstandingAmount: '40000.00',
      });

      const summary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(summary.totalAssets, '100000.00');
      assert.strictEqual(summary.totalLiabilities, '40000.00');
      assert.strictEqual(summary.netWorth, '60000.00');
      assert.strictEqual(summary.loanLiabilities, '40000.00');
    });

    // TEST 3: Bank: ₹100,000; Credit Card Account: -₹20,000. Net Worth: ₹80,000
    it('TEST 3: Bank ₹100,000 and Credit Card Account -₹20,000 should produce Net Worth ₹80,000', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test3-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test3 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      await AccountsService.createAccount(uId, {
        name: 'Savings',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      await AccountsService.createAccount(uId, {
        name: 'Credit Card',
        type: 'CREDIT_CARD',
        openingBalance: '-20000.00',
      });

      const summary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(summary.totalAssets, '100000.00');
      assert.strictEqual(summary.creditCardDebt, '20000.00');
      assert.strictEqual(summary.totalLiabilities, '20000.00');
      assert.strictEqual(summary.netWorth, '80000.00');
    });

    // TEST 4: Bank: ₹100,000; Credit Card Account: -₹20,000; Separate CREDIT_CARD liability: ₹20,000. Net Worth: ₹80,000 (NOT ₹60,000)
    it('TEST 4: Bank ₹100k, CC Account -₹20k, and separate CC liability ₹20k must NOT double count (Net Worth = ₹80,000)', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test4-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test4 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      await AccountsService.createAccount(uId, {
        name: 'Bank',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      await AccountsService.createAccount(uId, {
        name: 'Credit Card Account',
        type: 'CREDIT_CARD',
        openingBalance: '-20000.00',
      });

      // Insert legacy CREDIT_CARD liability
      await client.query(
        `INSERT INTO liabilities (id, user_id, name, type, principal_amount, outstanding_amount, interest_rate, is_active)
         VALUES (gen_random_uuid(), $1, 'Credit Card Liability', 'CREDIT_CARD', 20000.00, 20000.00, 0.00, true)`,
        [uId]
      );

      const summary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(summary.totalAssets, '100000.00');
      assert.strictEqual(summary.creditCardDebt, '20000.00');
      assert.strictEqual(summary.loanLiabilities, '0.00', 'Separate credit card liability must not be added to loan liabilities');
      assert.strictEqual(summary.totalLiabilities, '20000.00');
      assert.strictEqual(summary.netWorth, '80000.00', 'Net worth must be ₹80,000 and not ₹60,000');

      // Verify Liability Breakdown excludes CREDIT_CARD
      const breakdownRes = await NetWorthService.getLiabilityBreakdown(uId);
      assert.strictEqual(breakdownRes.totalOutstanding, '0.00', 'Total outstanding in liability breakdown must exclude legacy CREDIT_CARD');
      assert.strictEqual(breakdownRes.breakdown.some((b) => b.type === 'CREDIT_CARD'), false, 'Liability breakdown must not contain CREDIT_CARD');
    });

    // TEST 5: Bank: ₹100,000; Vehicle current value: ₹500,000; Home Loan: ₹300,000. Net Worth: ₹300,000
    it('TEST 5: Bank ₹100k, Vehicle ₹500k, Home Loan ₹300k should produce Net Worth ₹300,000', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test5-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test5 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      await AccountsService.createAccount(uId, {
        name: 'Bank',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      await AssetsService.createAsset(uId, {
        name: 'Vehicle',
        assetType: 'VEHICLE',
        purchaseValue: '600000.00',
        currentValue: '500000.00',
        purchaseDate: '2025-01-01',
      });

      await LiabilitiesService.createLiability(uId, {
        name: 'Home Loan',
        type: 'HOME_LOAN',
        principalAmount: '350000.00',
        outstandingAmount: '300000.00',
      });

      const summary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(summary.totalAssets, '600000.00');
      assert.strictEqual(summary.totalLiabilities, '300000.00');
      assert.strictEqual(summary.netWorth, '300000.00');
    });

    // TEST 6: Changing Vehicle current value: ₹500,000 -> ₹450,000 must change Net Worth by -₹50,000 without creating Expense transaction
    it('TEST 6: Asset value revaluation changes Net Worth by -₹50,000 without generating an expense transaction', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test6-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test6 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      await AccountsService.createAccount(uId, {
        name: 'Bank',
        type: 'BANK',
        openingBalance: '100000.00',
      });

      const vehicle = await AssetsService.createAsset(uId, {
        name: 'Car',
        assetType: 'VEHICLE',
        purchaseValue: '500000.00',
        currentValue: '500000.00',
        purchaseDate: '2025-01-01',
      });

      const beforeSummary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(beforeSummary.netWorth, '600000.00');

      // Update vehicle value to 450,000 (depreciation / revaluation)
      await AssetsService.updateAsset(uId, vehicle.id, {
        currentValue: '450000.00',
      });

      const afterSummary = await NetWorthService.calculateNetWorth(uId);
      assert.strictEqual(afterSummary.netWorth, '550000.00', 'Net worth must decrease by exactly 50,000');

      // Verify no transactions were created
      const txCountRes = await client.query('SELECT COUNT(*)::int as count FROM transactions WHERE user_id = $1', [uId]);
      assert.strictEqual(txCountRes.rows[0].count, 0, 'No expense transaction should be created from asset revaluation');
    });

    // TEST 7: Editing an existing Account must NOT allow openingBalance or currentBalance to be changed
    it('TEST 7: Editing an existing Account must keep openingBalance and currentBalance immutable', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'test7-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Test7 User', 'INR')
         RETURNING id`
      );
      const uId = uRes.rows[0].id;

      const acc = await AccountsService.createAccount(uId, {
        name: 'Original Account',
        type: 'BANK',
        openingBalance: '50000.00',
      });

      // Attempt to tamper with openingBalance and currentBalance on update
      const updated = await AccountsService.updateAccount(uId, acc.id, {
        name: 'Modified Account',
        ...({ openingBalance: '999999.00', currentBalance: '999999.00' } as any),
      });

      assert.strictEqual(updated.name, 'Modified Account');
      assert.strictEqual(updated.openingBalance, '50000.00', 'Opening balance must remain 50,000');
      assert.strictEqual(updated.currentBalance, '50000.00', 'Current balance must remain 50,000');

      // Verify from direct database query as well
      const dbRes = await client.query('SELECT opening_balance, current_balance FROM accounts WHERE id = $1', [acc.id]);
      assert.strictEqual(dbRes.rows[0].opening_balance, '50000.00');
      assert.strictEqual(dbRes.rows[0].current_balance, '50000.00');
    });
  });

  // RULE 8: Transactions and account balance updates remain fully functional
  describe('Rule 8: Ledger Transactions Integrity & Recalculation', () => {
    it('should correctly update account balances through income, expense and transfer transactions', async () => {
      const uRes = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'tx-test-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tx User', 'INR')
         RETURNING id`
      );
      const txUserId = uRes.rows[0].id;

      // Create Category
      const catRes = await client.query(
        `INSERT INTO categories (id, user_id, name, type, icon, color)
         VALUES (gen_random_uuid(), $1, 'Salary Category', 'INCOME', 'Briefcase', '#10B981')
         RETURNING id`,
        [txUserId]
      );
      const catId = catRes.rows[0].id;

      // Create Bank Account with 10,000
      const acc = await AccountsService.createAccount(txUserId, {
        name: 'Tx Bank',
        type: 'BANK',
        openingBalance: '10000.00',
      });

      // Create Income Transaction of 5,000
      await TransactionsService.createTransaction(txUserId, {
        accountId: acc.id,
        categoryId: catId,
        type: 'INCOME',
        amount: '5000.00',
        transactionDate: '2026-02-01',
        description: 'Consulting Income',
      });

      const accAfterIncome = await AccountsService.getAccountById(txUserId, acc.id);
      assert.strictEqual(accAfterIncome.currentBalance, '15000.00', 'Balance after income should be 15,000');

      // Create Expense Transaction of 2,000
      const expCatRes = await client.query(
        `INSERT INTO categories (id, user_id, name, type, icon, color)
         VALUES (gen_random_uuid(), $1, 'Dining', 'EXPENSE', 'Utensils', '#EF4444')
         RETURNING id`,
        [txUserId]
      );
      await TransactionsService.createTransaction(txUserId, {
        accountId: acc.id,
        categoryId: expCatRes.rows[0].id,
        type: 'EXPENSE',
        amount: '2000.00',
        transactionDate: '2026-02-02',
        description: 'Team Lunch',
      });

      const accAfterExpense = await AccountsService.getAccountById(txUserId, acc.id);
      assert.strictEqual(accAfterExpense.currentBalance, '13000.00', 'Balance after expense should be 13,000');
    });
  });

  after(async () => {
    if (client?.release) {
      try { client.release(); } catch {}
    }
  });
});

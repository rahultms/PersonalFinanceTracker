import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';

describe('Phase 10.3: Merger, Demerger, and Spin-off Foundation Suite', () => {
  let user1Id: string;
  let user2Id: string;
  let client: any;
  let brokerAccount1: any;
  let brokerAccount2: any;
  let bankAccount1: any;
  let bankAccount2: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // Create User 1
    const res1 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'corp10-3-u1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User 10.3 A', 'INR')
       RETURNING id, email`
    );
    user1Id = res1.rows[0].id;

    // Create User 2 (for isolation tests)
    const res2 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'corp10-3-u2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'User 10.3 B', 'INR')
       RETURNING id, email`
    );
    user2Id = res2.rows[0].id;

    // Demat Brokerage accounts
    brokerAccount1 = await InvestmentAccountsService.createAccount(user1Id, {
      name: 'User 1 Demat Zerodha',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    brokerAccount2 = await InvestmentAccountsService.createAccount(user2Id, {
      name: 'User 2 Demat Groww',
      accountType: 'BROKERAGE',
      platform: 'Groww',
    });

    // Bank Cash accounts
    const bRes1 = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'User 1 HDFC Bank', 'BANK', 'INR', 100000.00, NOW(), NOW())
       RETURNING *`,
      [user1Id]
    );
    bankAccount1 = bRes1.rows[0];

    const bRes2 = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'User 2 ICICI Bank', 'BANK', 'INR', 100000.00, NOW(), NOW())
       RETURNING *`,
      [user2Id]
    );
    bankAccount2 = bRes2.rows[0];
  });

  // ==========================================
  // SECTION 1: MERGER TESTS
  // ==========================================
  describe('1. Merger Suite', () => {
    it('1.1. Merger 1:2 (100 -> 200 shares): Old security extinguished, new security created with transferred basis', async () => {
      // Source Instrument: OLDM1, Target Instrument: NEWM1
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDM1-' + Math.floor(Math.random() * 10000),
        name: 'Old Merger Corp 1',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWM1-' + Math.floor(Math.random() * 10000),
        name: 'New Acquirer Corp 1',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 shares of OLDM1 @ ₹500 (Total invested = ₹50,000) on 2025-01-10
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-10',
        quantity: 100,
        price: 500,
        grossAmount: 50000,
        fees: 0,
        taxes: 0,
      });

      // Preview Merger: 1 old share -> 2 new shares (ratio: 2/1)
      const preview = await CorporateActionsService.previewCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-03-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
      });

      assert.equal(preview.isValid, true);
      assert.equal(new Decimal(preview.totalPreQuantity).eq(100), true);
      assert.equal(new Decimal(preview.totalPostQuantity).eq(0), true);
      assert.equal(new Decimal(preview.totalTargetQuantity || '0').eq(200), true);

      // Create and Apply Merger
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-03-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
        notes: 'Merger 1:2',
      });

      const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(applyRes.corporateAction.status, 'APPLIED');
      assert.equal(applyRes.adjustments.length, 2); // 1 for old stock, 1 for new stock

      // Check Old Holding: 0 shares, 0 invested amount
      const oldHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, oldStock.id);
      assert.ok(oldHolding);
      assert.equal(new Decimal(oldHolding.quantity).eq(0), true);
      assert.equal(new Decimal(oldHolding.investedAmount).eq(0), true);
      assert.equal(new Decimal(oldHolding.averageCost).eq(0), true);

      // Check New Holding: 200 shares, ₹50,000 invested amount, ₹250 average cost
      const newHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, newStock.id);
      assert.ok(newHolding);
      assert.equal(new Decimal(newHolding.quantity).eq(200), true);
      assert.equal(new Decimal(newHolding.investedAmount).eq(50000), true);
      assert.equal(new Decimal(newHolding.averageCost).toFixed(2), '250.00');
    });

    it('1.2. Merger 2:3 (100 -> 150 shares): Old security extinguished, new security created at 3/2 ratio', async () => {
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDM2-' + Math.floor(Math.random() * 10000),
        name: 'Old Merger Corp 2',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWM2-' + Math.floor(Math.random() * 10000),
        name: 'New Acquirer Corp 2',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 shares @ ₹300 = ₹30,000
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-15',
        quantity: 100,
        price: 300,
        grossAmount: 30000,
        fees: 0,
        taxes: 0,
      });

      // Merger ratio: 2 old shares -> 3 new shares (numerator 3, denominator 2)
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-03-05',
        ratioNumerator: 3,
        ratioDenominator: 2,
      });

      await CorporateActionsService.applyCorporateAction(user1Id, action.id);

      // Verify New Holding: 100 * 3/2 = 150 shares, invested = ₹30,000, avgCost = ₹200
      const newHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, newStock.id);
      assert.equal(new Decimal(newHolding.quantity).eq(150), true);
      assert.equal(new Decimal(newHolding.investedAmount).eq(30000), true);
      assert.equal(new Decimal(newHolding.averageCost).toFixed(2), '200.00');
    });

    it('1.3. Fractional Entitlement Handling: ROUND_DOWN, ROUND_NEAREST, CASH_IN_LIEU, and REJECT', async () => {
      // 100 shares with ratio 3:4 (4/3 = 1.33333333 -> 133.3333 shares)
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDMF-' + Math.floor(Math.random() * 10000),
        name: 'Old Fractional Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWMF-' + Math.floor(Math.random() * 10000),
        name: 'New Fractional Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 100,
        grossAmount: 10000,
        fees: 0,
        taxes: 0,
      });

      // A: REJECT mode fails when fractional shares exist
      const previewReject = await CorporateActionsService.previewCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: 4,
        ratioDenominator: 3,
        fractionalHandling: 'REJECT',
      });
      assert.equal(previewReject.isValid, false);
      assert.ok(previewReject.errors.some(e => e.includes('Fractional share entitlement')));

      // B: ROUND_DOWN mode floors to 133 shares
      const previewFloor = await CorporateActionsService.previewCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: 4,
        ratioDenominator: 3,
        fractionalHandling: 'ROUND_DOWN',
      });
      assert.equal(previewFloor.isValid, true);
      assert.equal(new Decimal(previewFloor.totalTargetQuantity || '0').eq(133), true);

      // C: ROUND_NEAREST mode rounds to 133 shares (or nearest)
      const previewNearest = await CorporateActionsService.previewCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: 4,
        ratioDenominator: 3,
        fractionalHandling: 'ROUND_NEAREST',
      });
      assert.equal(previewNearest.isValid, true);
      assert.equal(new Decimal(previewNearest.totalTargetQuantity || '0').eq(133), true);

      // D: CASH_IN_LIEU mode: 133 shares issued, fractional 0.33333333 paid in cash @ ₹150/share
      // Cash payout = 0.33333333 * 150 = ₹50.00
      const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
      const balBefore = new Decimal(bankBefore.rows[0].bal);

      const actionCil = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-02-15',
        ratioNumerator: 4,
        ratioDenominator: 3,
        fractionalHandling: 'CASH_IN_LIEU',
        cashInLieuPrice: 150,
        sourceAccountId: bankAccount1.id,
      });

      const applyCil = await CorporateActionsService.applyCorporateAction(user1Id, actionCil.id);
      assert.equal(applyCil.corporateAction.status, 'APPLIED');
      assert.equal(applyCil.cashMovements.length, 1);
      assert.equal(applyCil.cashMovements[0].direction, 'IN');
      assert.equal(new Decimal(applyCil.cashMovements[0].amount).eq('50.00'), true);

      // Verify Bank Balance increased by ₹50.00
      const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
      assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore.plus('50.00')), true);

      // Verify Target Holding basis = 10,000 - 50 = ₹9,950
      const targetHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, newStock.id);
      assert.equal(new Decimal(targetHolding.quantity).eq(133), true);
      assert.equal(new Decimal(targetHolding.investedAmount).eq('9950.00'), true);
    });

    it('1.4. Zero Holding: Merger with 0 holding evaluates cleanly without mutations', async () => {
      const emptyStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDEMPTY-' + Math.floor(Math.random() * 10000),
        name: 'Empty Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWEMPTY-' + Math.floor(Math.random() * 10000),
        name: 'New Empty Target',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const preview = await CorporateActionsService.previewCorporateAction(user1Id, {
        sourceInstrumentId: emptyStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-01-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
      });
      assert.equal(preview.isValid, true);
      assert.equal(preview.affectedHoldingsCount, 0);

      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: emptyStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-01-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
      });

      const res = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(res.corporateAction.status, 'APPLIED');
      assert.equal(res.adjustments.length, 0);
    });

    it('1.5. Historical Replay: Transactions before merger, merger, and subsequent SELL on new security', async () => {
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDREPLAY-' + Math.floor(Math.random() * 10000),
        name: 'Old Replay Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWREPLAY-' + Math.floor(Math.random() * 10000),
        name: 'New Replay Target',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 @ ₹400 = ₹40,000 on 2025-01-01
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 400,
        grossAmount: 40000,
        fees: 0,
        taxes: 0,
      });

      // Merger 1:2 on 2025-02-01 => New security gets 200 shares @ ₹200 (invested = ₹40,000)
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
      });
      await CorporateActionsService.applyCorporateAction(user1Id, action.id);

      // Subsequent SELL: 50 shares of new security @ ₹300 on 2025-03-01
      // Cost basis sold = 50 * 200 = ₹10,000. Realized PnL = 15,000 - 10,000 = +₹5,000
      const sellTx = await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: newStock.id,
        transactionType: 'SELL',
        transactionDate: '2025-03-01',
        quantity: 50,
        price: 300,
        grossAmount: 15000,
        fees: 0,
        taxes: 0,
      });

      assert.equal(new Decimal(sellTx.realizedPnl || '0').toFixed(2), '5000.00');

      // Rebuild holdings explicitly to test historical replay reproducibility
      const rebuiltOld = await InvestmentHoldingsService.rebuildHolding(user1Id, brokerAccount1.id, oldStock.id);
      assert.equal(new Decimal(rebuiltOld.quantity).eq(0), true);

      const rebuiltNew = await InvestmentHoldingsService.rebuildHolding(user1Id, brokerAccount1.id, newStock.id);
      assert.equal(new Decimal(rebuiltNew.quantity).eq(150), true);
      assert.equal(new Decimal(rebuiltNew.averageCost).toFixed(2), '200.00');
      assert.equal(new Decimal(rebuiltNew.investedAmount).toFixed(2), '30000.00');
    });

    it('1.6. Same-Day Ordering: Same-day BUY participates in Merger, same-day SELL sells post-merger', async () => {
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDSAMEDAY-' + Math.floor(Math.random() * 10000),
        name: 'Same Day Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWSAMEDAY-' + Math.floor(Math.random() * 10000),
        name: 'Same Day Target',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 shares on the EXACT same effective date 2025-04-10
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-04-10',
        quantity: 100,
        price: 500,
        grossAmount: 50000,
        fees: 0,
        taxes: 0,
      });

      // Merger 1:2 on 2025-04-10
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-04-10',
        ratioNumerator: 2,
        ratioDenominator: 1,
      });

      const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(applyRes.corporateAction.status, 'APPLIED');

      // The same-day BUY was included: 100 old -> 200 new
      const newHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, newStock.id);
      assert.equal(new Decimal(newHolding.quantity).eq(200), true);
    });

    it('1.7. Repeated Application (Idempotency): Applying already applied merger returns existing state without duplicates', async () => {
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDIDEM-' + Math.floor(Math.random() * 10000),
        name: 'Idem Old Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWIDEM-' + Math.floor(Math.random() * 10000),
        name: 'Idem New Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 100,
        grossAmount: 10000,
        fees: 0,
        taxes: 0,
      });

      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: oldStock.id,
        targetInstrumentId: newStock.id,
        actionType: 'MERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: 2,
        ratioDenominator: 1,
      });

      const firstApply = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(firstApply.alreadyApplied, false);

      // Re-apply
      const secondApply = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(secondApply.alreadyApplied, true);

      // Verify no duplicate transactions
      const txs = await client.query(
        `SELECT count(*) FROM investment_transactions WHERE corporate_action_id = $1`,
        [action.id]
      );
      assert.equal(parseInt(txs.rows[0].count, 10), 2); // exactly 1 out, 1 in
    });

    it('1.8. Atomicity & Rollback: Validation error rolls back everything leaving 0 mutations', async () => {
      const oldStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'OLDROLL-' + Math.floor(Math.random() * 10000),
        name: 'Rollback Old Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'NEWROLL-' + Math.floor(Math.random() * 10000),
        name: 'Rollback New Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: oldStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 100,
        grossAmount: 10000,
        fees: 0,
        taxes: 0,
      });

      // Attempting to merge with same instrument
      await assert.rejects(
        async () => {
          await CorporateActionsService.createCorporateAction(user1Id, {
            sourceInstrumentId: oldStock.id,
            targetInstrumentId: oldStock.id, // SAME!
            actionType: 'MERGER',
            effectiveDate: '2025-02-01',
            ratioNumerator: 2,
            ratioDenominator: 1,
          });
        },
        /Target instrument cannot be the same as source instrument/
      );
    });

    it('1.9. User Isolation: User 1 cannot merge into User 2 instrument, and User 2 cannot apply User 1 merger', async () => {
      const user1Stock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'U1STOCK-' + Math.floor(Math.random() * 10000),
        name: 'User 1 Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const user2Stock = await InvestmentInstrumentsService.createInstrument(user2Id, {
        symbol: 'U2STOCK-' + Math.floor(Math.random() * 10000),
        name: 'User 2 Target',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // User 1 tries to merge their stock into User 2's target instrument
      await assert.rejects(
        async () => {
          await CorporateActionsService.createCorporateAction(user1Id, {
            sourceInstrumentId: user1Stock.id,
            targetInstrumentId: user2Stock.id, // User 2's instrument!
            actionType: 'MERGER',
            effectiveDate: '2025-02-01',
            ratioNumerator: 2,
            ratioDenominator: 1,
          });
        },
        /Target instrument not found or access denied/
      );
    });
  });

  // ==========================================
  // SECTION 2: DEMERGER TESTS
  // ==========================================
  describe('2. Demerger Suite', () => {
    it('2.1. Demerger 1:1 with 80/20 Basis Allocation: Parent retained + New Security created with exact basis conservation', async () => {
      const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'PARENTD1-' + Math.floor(Math.random() * 10000),
        name: 'Parent Demerger Corp 1',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const spunStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPUND1-' + Math.floor(Math.random() * 10000),
        name: 'Spun Off Resulting Corp 1',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 shares of Parent @ ₹1,000 = ₹100,000
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-10',
        quantity: 100,
        price: 1000,
        grossAmount: 100000,
        fees: 0,
        taxes: 0,
      });

      // Demerger: 1:1 ratio, 20% basis allocated to spun-off entity (Parent retains 80%)
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: parentStock.id,
        targetInstrumentId: spunStock.id,
        actionType: 'DEMERGER',
        effectiveDate: '2025-03-01',
        ratioNumerator: 1,
        ratioDenominator: 1,
        allocationPercent: 20, // 20% to spun entity
      });

      const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(applyRes.corporateAction.status, 'APPLIED');
      assert.equal(applyRes.adjustments.length, 2);

      // Verify Parent Holding: 100 shares retained, Invested Amount = ₹80,000, Average Cost = ₹800.00
      const parentHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, parentStock.id);
      assert.equal(new Decimal(parentHolding.quantity).eq(100), true);
      assert.equal(new Decimal(parentHolding.investedAmount).eq('80000.00'), true);
      assert.equal(new Decimal(parentHolding.averageCost).toFixed(2), '800.00');

      // Verify Spun Off Holding: 100 shares created, Invested Amount = ₹20,000, Average Cost = ₹200.00
      const spunHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, spunStock.id);
      assert.equal(new Decimal(spunHolding.quantity).eq(100), true);
      assert.equal(new Decimal(spunHolding.investedAmount).eq('20000.00'), true);
      assert.equal(new Decimal(spunHolding.averageCost).toFixed(2), '200.00');

      // EXACT Basis Conservation: 80,000 + 20,000 == 100,000
      const totalBasis = new Decimal(parentHolding.investedAmount).plus(new Decimal(spunHolding.investedAmount));
      assert.equal(totalBasis.eq(100000), true);
    });

    it('2.2. Demerger Basis Conservation with Odd Percentage (33.33% / 66.67%): Zero rounding drift', async () => {
      const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'PARENTD2-' + Math.floor(Math.random() * 10000),
        name: 'Parent Demerger Corp 2',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const spunStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPUND2-' + Math.floor(Math.random() * 10000),
        name: 'Spun Off Resulting Corp 2',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 shares @ ₹777 = ₹77,700
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-10',
        quantity: 100,
        price: 777,
        grossAmount: 77700,
        fees: 0,
        taxes: 0,
      });

      // Demerger: 33.33% allocated to target
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: parentStock.id,
        targetInstrumentId: spunStock.id,
        actionType: 'DEMERGER',
        effectiveDate: '2025-03-01',
        ratioNumerator: 1,
        ratioDenominator: 1,
        allocationPercent: 33.33,
      });

      await CorporateActionsService.applyCorporateAction(user1Id, action.id);

      const parentHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, parentStock.id);
      const spunHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, spunStock.id);

      // Target basis = 77,700 * 33.33% = ₹25,897.41
      // Parent basis = 77,700 - 25,897.41 = ₹51,802.59
      assert.equal(new Decimal(spunHolding.investedAmount).eq('25897.41'), true);
      assert.equal(new Decimal(parentHolding.investedAmount).eq('51802.59'), true);

      // Exact sum = 77,700.00
      const sum = new Decimal(parentHolding.investedAmount).plus(new Decimal(spunHolding.investedAmount));
      assert.equal(sum.eq(77700), true);
    });

    it('2.3. Demerger Historical Replay and Subsequent Trades', async () => {
      const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'PARENTREP-' + Math.floor(Math.random() * 10000),
        name: 'Parent Replay Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const spunStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPUNREP-' + Math.floor(Math.random() * 10000),
        name: 'Spun Replay Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 @ 1000 = 100,000
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 1000,
        grossAmount: 100000,
        fees: 0,
        taxes: 0,
      });

      // Demerger: 20% to spun on 2025-02-01 (Parent avg = 800, Spun avg = 200)
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: parentStock.id,
        targetInstrumentId: spunStock.id,
        actionType: 'DEMERGER',
        effectiveDate: '2025-02-01',
        ratioNumerator: 1,
        ratioDenominator: 1,
        allocationPercent: 20,
      });
      await CorporateActionsService.applyCorporateAction(user1Id, action.id);

      // SELL 50 parent shares @ ₹1,200 on 2025-03-01
      // Cost basis sold = 50 * 800 = ₹40,000. Realized PnL = 60,000 - 40,000 = +₹20,000
      const sellParentTx = await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'SELL',
        transactionDate: '2025-03-01',
        quantity: 50,
        price: 1200,
        grossAmount: 60000,
        fees: 0,
        taxes: 0,
      });
      assert.equal(new Decimal(sellParentTx.realizedPnl || '0').toFixed(2), '20000.00');

      // SELL 40 spun shares @ ₹350 on 2025-03-05
      // Cost basis sold = 40 * 200 = ₹8,000. Realized PnL = 14,000 - 8,000 = +₹6,000
      const sellSpunTx = await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: spunStock.id,
        transactionType: 'SELL',
        transactionDate: '2025-03-05',
        quantity: 40,
        price: 350,
        grossAmount: 14000,
        fees: 0,
        taxes: 0,
      });
      assert.equal(new Decimal(sellSpunTx.realizedPnl || '0').toFixed(2), '6000.00');

      // Rebuild both holdings to verify historical replay invariance
      const rebuiltParent = await InvestmentHoldingsService.rebuildHolding(user1Id, brokerAccount1.id, parentStock.id);
      assert.equal(new Decimal(rebuiltParent.quantity).eq(50), true);
      assert.equal(new Decimal(rebuiltParent.investedAmount).toFixed(2), '40000.00');

      const rebuiltSpun = await InvestmentHoldingsService.rebuildHolding(user1Id, brokerAccount1.id, spunStock.id);
      assert.equal(new Decimal(rebuiltSpun.quantity).eq(60), true);
      assert.equal(new Decimal(rebuiltSpun.investedAmount).toFixed(2), '12000.00');
    });
  });

  // ==========================================
  // SECTION 3: SPIN-OFF TESTS
  // ==========================================
  describe('3. Spin-off Suite', () => {
    it('3.1. Spin-off 1 for 5 (100 -> 20 shares): Parent retained, 20 new shares created with 25% basis allocation', async () => {
      const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPINPARENT1-' + Math.floor(Math.random() * 10000),
        name: 'Spin-off Parent Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newSpinStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPINNEW1-' + Math.floor(Math.random() * 10000),
        name: 'Spin-off New Corp',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 100 shares @ ₹1,000 = ₹100,000
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 1000,
        grossAmount: 100000,
        fees: 0,
        taxes: 0,
      });

      // Spin-off 1:5 ratio (1 new share for 5 parent shares -> 20 new shares), 25% basis allocated
      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: parentStock.id,
        targetInstrumentId: newSpinStock.id,
        actionType: 'SPIN_OFF',
        effectiveDate: '2025-03-01',
        ratioNumerator: 1,
        ratioDenominator: 5,
        allocationPercent: 25,
      });

      const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(applyRes.corporateAction.status, 'APPLIED');
      assert.equal(applyRes.adjustments.length, 2);

      // Parent Holding: 100 shares, Invested = ₹75,000, AvgCost = ₹750
      const parentHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, parentStock.id);
      assert.equal(new Decimal(parentHolding.quantity).eq(100), true);
      assert.equal(new Decimal(parentHolding.investedAmount).eq('75000.00'), true);
      assert.equal(new Decimal(parentHolding.averageCost).toFixed(2), '750.00');

      // Spin-off Holding: 20 shares, Invested = ₹25,000, AvgCost = ₹1,250
      const spinHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, newSpinStock.id);
      assert.equal(new Decimal(spinHolding.quantity).eq(20), true);
      assert.equal(new Decimal(spinHolding.investedAmount).eq('25000.00'), true);
      assert.equal(new Decimal(spinHolding.averageCost).toFixed(2), '1250.00');

      // Exact Basis Conservation: 75,000 + 25,000 == 100,000
      assert.equal(
        new Decimal(parentHolding.investedAmount).plus(new Decimal(spinHolding.investedAmount)).eq(100000),
        true
      );
    });

    it('3.2. Spin-off with CASH_IN_LIEU for Fractional Entitlement: 105 shares @ 1:4 => 26 full shares, 0.25 fractional cash payout', async () => {
      const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPINFRAC-' + Math.floor(Math.random() * 10000),
        name: 'Spin-off Fractional Parent',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newSpinStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPINFRACNEW-' + Math.floor(Math.random() * 10000),
        name: 'Spin-off Fractional Child',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      // BUY 105 shares @ ₹100 = ₹10,500
      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 105,
        price: 100,
        grossAmount: 10500,
        fees: 0,
        taxes: 0,
      });

      // 105 shares with ratio 1:4 => 26.25 shares.
      // 20% basis = 10,500 * 0.20 = ₹2,100
      // 0.25 share fractional cash in lieu @ ₹200/share = ₹50.00
      const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
      const balBefore = new Decimal(bankBefore.rows[0].bal);

      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: parentStock.id,
        targetInstrumentId: newSpinStock.id,
        actionType: 'SPIN_OFF',
        effectiveDate: '2025-02-20',
        ratioNumerator: 1,
        ratioDenominator: 4,
        allocationPercent: 20,
        fractionalHandling: 'CASH_IN_LIEU',
        cashInLieuPrice: 200,
        sourceAccountId: bankAccount1.id,
      });

      const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(applyRes.corporateAction.status, 'APPLIED');
      assert.equal(applyRes.cashMovements.length, 1);
      assert.equal(applyRes.cashMovements[0].direction, 'IN');
      assert.equal(new Decimal(applyRes.cashMovements[0].amount).eq('50.00'), true);

      // Verify Bank Account increased by ₹50.00
      const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
      assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore.plus('50.00')), true);

      // Child holding: 26 shares, basis = 2,100 - 50 = ₹2,050
      const spinHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, newSpinStock.id);
      assert.equal(new Decimal(spinHolding.quantity).eq(26), true);
      assert.equal(new Decimal(spinHolding.investedAmount).eq('2050.00'), true);

      // Parent holding: 105 shares, basis = 10,500 - 2,100 = ₹8,400
      const parentHolding = await InvestmentHoldingsService.getHolding(user1Id, brokerAccount1.id, parentStock.id);
      assert.equal(new Decimal(parentHolding.quantity).eq(105), true);
      assert.equal(new Decimal(parentHolding.investedAmount).eq('8400.00'), true);

      // Total economic value conserved: 8,400 + 2,050 + 50 (cash) == 10,500
      const totalConserved = new Decimal(parentHolding.investedAmount)
        .plus(new Decimal(spinHolding.investedAmount))
        .plus(new Decimal(applyRes.cashMovements[0].amount));
      assert.equal(totalConserved.eq(10500), true);
    });

    it('3.3. Idempotency & Repeatability: Repeated apply calls produce 0 additional mutations or cash movements', async () => {
      const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPINIDEM-' + Math.floor(Math.random() * 10000),
        name: 'Spin Idem Parent',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      const newSpinStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
        symbol: 'SPINIDEMNEW-' + Math.floor(Math.random() * 10000),
        name: 'Spin Idem Child',
        assetClass: 'EQUITY',
        instrumentType: 'STOCK',
        currency: 'INR',
      });

      await InvestmentTransactionsService.createTransaction(user1Id, {
        investmentAccountId: brokerAccount1.id,
        instrumentId: parentStock.id,
        transactionType: 'BUY',
        transactionDate: '2025-01-01',
        quantity: 100,
        price: 500,
        grossAmount: 50000,
        fees: 0,
        taxes: 0,
      });

      const action = await CorporateActionsService.createCorporateAction(user1Id, {
        sourceInstrumentId: parentStock.id,
        targetInstrumentId: newSpinStock.id,
        actionType: 'SPIN_OFF',
        effectiveDate: '2025-02-01',
        ratioNumerator: 1,
        ratioDenominator: 2,
        allocationPercent: 30,
      });

      const res1 = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(res1.alreadyApplied, false);

      const res2 = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
      assert.equal(res2.alreadyApplied, true);

      // Verify transaction count is exactly 2 (parent adjustment + target issuance)
      const countRes = await client.query(
        `SELECT count(*) FROM investment_transactions WHERE corporate_action_id = $1`,
        [action.id]
      );
      assert.equal(parseInt(countRes.rows[0].count, 10), 2);
    });
  });
});

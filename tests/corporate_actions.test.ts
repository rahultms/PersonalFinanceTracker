import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { TaxReportingService } from '../backend/src/services/tax-reporting.service.ts';
import { TaxEngineService } from '../backend/src/services/tax-engine.service.ts';
import { InvestmentHoldingsService } from '../backend/src/services/investment-holdings.service.ts';
import { PortfolioService } from '../backend/src/services/portfolio.service.ts';

describe('Phase 10.1: Corporate Actions Foundation', () => {
  let userAId: string;
  let userBId: string;
  let client: any;
  let accountA: any;
  let accountB: any;
  let stockInfy: any;
  let stockTcs: any;
  let stockAbc: any;
  let stockBonus: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // 1. Create User A
    const resA = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'corp-user-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Corp User A', 'INR')
       RETURNING id, email`
    );
    userAId = resA.rows[0].id;

    // 2. Create User B (for isolation tests)
    const resB = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'corp-user-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Corp User B', 'INR')
       RETURNING id, email`
    );
    userBId = resB.rows[0].id;

    // 3. Create investment accounts
    accountA = await InvestmentAccountsService.createAccount(userAId, {
      name: 'User A Demat Zerodha',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    accountB = await InvestmentAccountsService.createAccount(userBId, {
      name: 'User B Demat Groww',
      accountType: 'BROKERAGE',
      platform: 'Groww',
    });

    // 4. Create instruments for User A
    stockInfy = await InvestmentInstrumentsService.createInstrument(userAId, {
      symbol: 'INFY-' + Math.floor(Math.random() * 10000),
      name: 'Infosys Ltd',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    stockTcs = await InvestmentInstrumentsService.createInstrument(userAId, {
      symbol: 'TCS-' + Math.floor(Math.random() * 10000),
      name: 'Tata Consultancy Services',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    stockAbc = await InvestmentInstrumentsService.createInstrument(userAId, {
      symbol: 'ABC-' + Math.floor(Math.random() * 10000),
      name: 'ABC Micro Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    stockBonus = await InvestmentInstrumentsService.createInstrument(userAId, {
      symbol: 'RIL-' + Math.floor(Math.random() * 10000),
      name: 'Reliance Industries Ltd',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });
  });

  it('1. Preview & Validate Corporate Action with zero holding', async () => {
    // stockAbc has 0 holdings currently
    const preview = await CorporateActionsService.previewCorporateAction(userAId, {
      instrumentId: stockAbc.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2024-01-15',
    });

    assert.equal(preview.isValid, true);
    assert.equal(preview.affectedHoldingsCount, 0);
    assert.equal(new Decimal(preview.totalPreQuantity).eq(0), true);
    assert.equal(new Decimal(preview.totalPostQuantity).eq(0), true);
  });

  it('2. Apply Stock Split (1:2) - quantity doubles, average cost halves, invested amount preserved', async () => {
    // Buy 100 shares of INFY @ ₹1,500 = ₹150,000
    await InvestmentTransactionsService.createTransaction(userAId, {
      investmentAccountId: accountA.id,
      instrumentId: stockInfy.id,
      transactionType: 'BUY',
      transactionDate: '2023-01-10',
      quantity: 100,
      price: 1500,
      grossAmount: 150000,
      fees: 0,
      taxes: 0,
    });

    // Check pre-holding
    const preHoldings = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, stockInfy.id]
    );
    assert.equal(preHoldings.rows.length, 1);
    assert.equal(new Decimal(preHoldings.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(preHoldings.rows[0].averageCost).eq(1500), true);
    assert.equal(new Decimal(preHoldings.rows[0].investedAmount).eq(150000), true);

    // Create Corporate Action (Split 2:1)
    const draft = await CorporateActionsService.createCorporateAction(userAId, {
      instrumentId: stockInfy.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2023-06-15',
      notes: 'INFY 1:2 Split',
    });
    assert.equal(draft.status, 'DRAFT');

    // Apply Corporate Action
    const result = await CorporateActionsService.applyCorporateAction(userAId, draft.id);
    assert.equal(result.corporateAction.status, 'APPLIED');
    assert.equal(result.alreadyApplied, false);
    assert.equal(result.adjustments.length, 1);

    const adj = result.adjustments[0];
    assert.equal(new Decimal(adj.preQuantity).eq(100), true);
    assert.equal(new Decimal(adj.postQuantity).eq(200), true);
    assert.equal(new Decimal(adj.quantityChange).eq(100), true);
    assert.equal(new Decimal(adj.preAverageCost).eq(1500), true);
    assert.equal(new Decimal(adj.postAverageCost).eq(750), true);
    assert.equal(new Decimal(adj.preInvestedAmount).eq(150000), true);
    assert.equal(new Decimal(adj.postInvestedAmount).eq(150000), true); // INVESTED AMOUNT UNCHANGED!

    // Verify holding table reflects the update
    const postHoldings = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, stockInfy.id]
    );
    assert.equal(new Decimal(postHoldings.rows[0].quantity).eq(200), true);
    assert.equal(new Decimal(postHoldings.rows[0].averageCost).eq(750), true);
    assert.equal(new Decimal(postHoldings.rows[0].investedAmount).eq(150000), true);

    // Verify SPLIT transaction recorded in investment_transactions
    const txs = await client.query(
      `SELECT transaction_type, quantity::text as "quantity", price::text as "price", corporate_action_id
       FROM investment_transactions
       WHERE user_id = $1 AND instrument_id = $2 AND transaction_type = 'SPLIT'`,
      [userAId, stockInfy.id]
    );
    assert.equal(txs.rows.length, 1);
    assert.equal(txs.rows[0].corporate_action_id, draft.id);
    assert.equal(new Decimal(txs.rows[0].quantity).eq(200), true);
  });

  it('3. Idempotency - Re-applying corporate action does NOT duplicate mutations', async () => {
    // Find the applied corporate action for INFY
    const actions = await CorporateActionsService.getCorporateActions(userAId, {
      instrumentId: stockInfy.id,
      status: 'APPLIED',
    });
    assert.equal(actions.length, 1);
    const actionId = actions[0].id;

    // Apply it again
    const secondResult = await CorporateActionsService.applyCorporateAction(userAId, actionId);
    assert.equal(secondResult.alreadyApplied, true);
    assert.equal(secondResult.corporateAction.status, 'APPLIED');

    // Verify holding has NOT mutated a second time
    const holdings = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, stockInfy.id]
    );
    assert.equal(new Decimal(holdings.rows[0].quantity).eq(200), true);
    assert.equal(new Decimal(holdings.rows[0].averageCost).eq(750), true);
    assert.equal(new Decimal(holdings.rows[0].investedAmount).eq(150000), true);

    // Verify no additional SPLIT transaction was created
    const txs = await client.query(
      `SELECT COUNT(*)::int as count FROM investment_transactions
       WHERE user_id = $1 AND instrument_id = $2 AND transaction_type = 'SPLIT'`,
      [userAId, stockInfy.id]
    );
    assert.equal(txs.rows[0].count, 1);
  });

  it('4. Reverse Stock Split (1:10) - fractional share preservation and average cost scaling', async () => {
    // Buy 25 shares of ABC @ ₹40 = ₹1,000
    await InvestmentTransactionsService.createTransaction(userAId, {
      investmentAccountId: accountA.id,
      instrumentId: stockAbc.id,
      transactionType: 'BUY',
      transactionDate: '2023-02-01',
      quantity: 25,
      price: 40,
      grossAmount: 1000,
      fees: 0,
      taxes: 0,
    });

    // 1:10 Reverse Split (ratioNumerator = 1, ratioDenominator = 10)
    const draft = await CorporateActionsService.createCorporateAction(userAId, {
      instrumentId: stockAbc.id,
      actionType: 'REVERSE_SPLIT',
      ratioNumerator: 1,
      ratioDenominator: 10,
      effectiveDate: '2023-07-01',
      notes: 'ABC 1:10 Consolidation',
    });

    const result = await CorporateActionsService.applyCorporateAction(userAId, draft.id);
    assert.equal(result.corporateAction.status, 'APPLIED');

    // Verify holding: 25 * 0.1 = 2.5 shares, average cost = 1000 / 2.5 = 400
    const holding = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, stockAbc.id]
    );
    assert.equal(new Decimal(holding.rows[0].quantity).eq('2.5'), true);
    assert.equal(new Decimal(holding.rows[0].averageCost).eq(400), true);
    assert.equal(new Decimal(holding.rows[0].investedAmount).eq(1000), true);
  });

  it('5. Bonus Shares (1:1) - zero cost basis & acquisition date semantics', async () => {
    // Buy 100 shares of RIL on 2022-01-10 @ ₹2,000 = ₹200,000
    await InvestmentTransactionsService.createTransaction(userAId, {
      investmentAccountId: accountA.id,
      instrumentId: stockBonus.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-10',
      quantity: 100,
      price: 2000,
      grossAmount: 200000,
      fees: 0,
      taxes: 0,
    });

    // Bonus 1:1 (ratioNumerator = 1, ratioDenominator = 1) on 2023-01-10
    const draft = await CorporateActionsService.createCorporateAction(userAId, {
      instrumentId: stockBonus.id,
      actionType: 'BONUS',
      ratioNumerator: 1,
      ratioDenominator: 1,
      effectiveDate: '2023-01-10',
      notes: '1:1 Bonus Issue',
    });

    const result = await CorporateActionsService.applyCorporateAction(userAId, draft.id);
    assert.equal(result.corporateAction.status, 'APPLIED');

    // Total quantity: 100 + 100 = 200. Average cost: 200,000 / 200 = ₹1,000
    const holding = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, stockBonus.id]
    );
    assert.equal(new Decimal(holding.rows[0].quantity).eq(200), true);
    assert.equal(new Decimal(holding.rows[0].averageCost).eq(1000), true);
    assert.equal(new Decimal(holding.rows[0].investedAmount).eq(200000), true);

    // Verify BONUS transaction recorded in investment_transactions with price 0.00
    const bonusTx = await client.query(
      `SELECT transaction_type, quantity::text as "quantity", price::text as "price", corporate_action_id
       FROM investment_transactions
       WHERE user_id = $1 AND instrument_id = $2 AND transaction_type = 'BONUS'`,
      [userAId, stockBonus.id]
    );
    assert.equal(bonusTx.rows.length, 1);
    assert.equal(new Decimal(bonusTx.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(bonusTx.rows[0].price).eq(0), true); // Nil cost of acquisition
  });

  it('6. FIFO Preservation across Split + Multiple Lots + Subsequent SELL', async () => {
    // Buy Lot 1: 50 shares of TCS on 2022-01-01 @ ₹400 = ₹20,000
    await InvestmentTransactionsService.createTransaction(userAId, {
      investmentAccountId: accountA.id,
      instrumentId: stockTcs.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 50,
      price: 400,
      grossAmount: 20000,
      fees: 0,
      taxes: 0,
    });

    // Buy Lot 2: 50 shares of TCS on 2022-06-01 @ ₹600 = ₹30,000
    await InvestmentTransactionsService.createTransaction(userAId, {
      investmentAccountId: accountA.id,
      instrumentId: stockTcs.id,
      transactionType: 'BUY',
      transactionDate: '2022-06-01',
      quantity: 50,
      price: 600,
      grossAmount: 30000,
      fees: 0,
      taxes: 0,
    });

    // Split 1:2 on 2023-01-01 (ratioNumerator = 2, ratioDenominator = 1)
    const draft = await CorporateActionsService.createCorporateAction(userAId, {
      instrumentId: stockTcs.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2023-01-01',
      notes: 'TCS 1:2 Split',
    });
    await CorporateActionsService.applyCorporateAction(userAId, draft.id);

    // After Split:
    // Lot 1 adjusted: 100 shares @ ₹200 (acquisitionDate: 2022-01-01)
    // Lot 2 adjusted: 100 shares @ ₹300 (acquisitionDate: 2022-06-01)
    // Total: 200 shares @ ₹250

    // Now Sell 120 shares of TCS on 2023-06-15 @ ₹500
    // FIFO should consume:
    // - 100 shares from Lot 1 (cost ₹200, proceeds ₹500, gain ₹300 * 100 = ₹30,000)
    // - 20 shares from Lot 2 (cost ₹300, proceeds ₹500, gain ₹200 * 20 = ₹4,000)
    // Total gain = ₹34,000 LTCG (held > 12 months)
    await InvestmentTransactionsService.createTransaction(userAId, {
      investmentAccountId: accountA.id,
      instrumentId: stockTcs.id,
      transactionType: 'SELL',
      transactionDate: '2023-06-15',
      quantity: 120,
      price: 500,
      grossAmount: 60000,
      fees: 0,
      taxes: 0,
    });

    // Verify Tax Realizations generated
    const realizations = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "buyPrice", disposal_price::text as "sellPrice",
              cost_basis::text as "costBasis", sale_proceeds::text as "saleProceeds",
              realized_gain::text as "gainLoss", classification
       FROM tax_realizations
       WHERE user_id = $1 AND instrument_id = $2
       ORDER BY acquisition_date ASC`,
      [userAId, stockTcs.id]
    );

    assert.equal(realizations.rows.length, 2);

    // Lot 1 realization
    assert.equal(new Decimal(realizations.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(realizations.rows[0].buyPrice).eq(200), true);
    assert.equal(new Decimal(realizations.rows[0].costBasis).eq(20000), true);
    assert.equal(new Decimal(realizations.rows[0].saleProceeds).eq(50000), true);
    assert.equal(new Decimal(realizations.rows[0].gainLoss).eq(30000), true);
    assert.equal(realizations.rows[0].classification, 'LONG_TERM');

    // Lot 2 realization
    assert.equal(new Decimal(realizations.rows[1].quantity).eq(20), true);
    assert.equal(new Decimal(realizations.rows[1].buyPrice).eq(300), true);
    assert.equal(new Decimal(realizations.rows[1].costBasis).eq(6000), true);
    assert.equal(new Decimal(realizations.rows[1].saleProceeds).eq(10000), true);
    assert.equal(new Decimal(realizations.rows[1].gainLoss).eq(4000), true);
    assert.equal(realizations.rows[1].classification, 'LONG_TERM');

    // Remaining holding: 80 shares @ ₹300 = ₹24,000
    const remainingHolding = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userAId, stockTcs.id]
    );
    assert.equal(new Decimal(remainingHolding.rows[0].quantity).eq(80), true);
  });

  it('7. User Isolation - User B cannot view or apply User A corporate action', async () => {
    // Get an action created by User A
    const actions = await CorporateActionsService.getCorporateActions(userAId);
    assert.ok(actions.length > 0);
    const userAActionId = actions[0].id;

    // User B attempts to view it
    const viewResult = await CorporateActionsService.getCorporateActionById(userBId, userAActionId);
    assert.equal(viewResult, null);

    // User B attempts to apply it
    await assert.rejects(
      async () => {
        await CorporateActionsService.applyCorporateAction(userBId, userAActionId);
      },
      /Corporate action not found or unauthorized/
    );

    // User B attempts to create corporate action on User A instrument
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userBId, {
          instrumentId: stockInfy.id,
          actionType: 'STOCK_SPLIT',
          ratioNumerator: 2,
          ratioDenominator: 1,
          effectiveDate: '2024-01-01',
        });
      },
      /Corporate action validation failed: Instrument not found or access denied/
    );
  });

  it('8. Audit Log Verification - Corporate Action Adjustments table records exact pre/post values', async () => {
    const actions = await CorporateActionsService.getCorporateActions(userAId, {
      instrumentId: stockInfy.id,
    });
    assert.ok(actions.length > 0);
    const infyActionId = actions[0].id;

    const adjustments = await CorporateActionsService.getCorporateActionAdjustments(userAId, infyActionId);
    assert.equal(adjustments.length, 1);
    assert.equal(adjustments[0].actionType, 'STOCK_SPLIT');
    assert.equal(new Decimal(adjustments[0].preQuantity).eq(100), true);
    assert.equal(new Decimal(adjustments[0].postQuantity).eq(200), true);
    assert.equal(new Decimal(adjustments[0].preAverageCost).eq(1500), true);
    assert.equal(new Decimal(adjustments[0].postAverageCost).eq(750), true);
    assert.equal(new Decimal(adjustments[0].preInvestedAmount).eq(150000), true);
    assert.equal(new Decimal(adjustments[0].postInvestedAmount).eq(150000), true);
  });
});

describe('Phase 10.1: Historical Corporate Action Consistency Fix (Regression Tests A-J)', () => {
  let userId: string;
  let userOtherId: string;
  let client: any;
  let account: any;
  let accountOther: any;

  before(async () => {
    client = await getRawPgClient();

    const resA = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'corp-replay-a-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Replay User A', 'INR')
       RETURNING id`
    );
    userId = resA.rows[0].id;

    const resOther = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'corp-replay-b-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Replay User B', 'INR')
       RETURNING id`
    );
    userOtherId = resOther.rows[0].id;

    account = await InvestmentAccountsService.createAccount(userId, {
      name: 'Replay Account A',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    accountOther = await InvestmentAccountsService.createAccount(userOtherId, {
      name: 'Replay Account Other',
      accountType: 'BROKERAGE',
      platform: 'Groww',
    });
  });

  it('A. Historical split before historical SELL (exact scenario from problem statement)', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'TEST-A-' + Math.floor(Math.random() * 10000),
      name: 'Test Stock A',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // 1. BUY 100 on 2022-01-01 @ 1000
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // 2. SELL 50 on 2022-08-01 @ 600 (before split is applied in system)
    const sellTx = await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-08-01',
      quantity: 50,
      price: 600,
      grossAmount: 30000,
      fees: 0,
      taxes: 0,
    });

    // Verify initial state before split: 50 shares @ 1000, realized PnL = -20000
    assert.equal(new Decimal(sellTx.realizedPnl || '0').eq(-20000), true);

    // 3. Now retroactively apply SPLIT 2:1 on 2022-06-01
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2022-06-01',
      notes: 'Retroactive Split 2:1',
    });

    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // Verify:
    // holding quantity = 150 (100 * 2 - 50)
    // average cost = 500
    // invested amount = 75000 (150 * 500)
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(150), true);
    assert.equal(new Decimal(holdingRes.rows[0].averageCost).eq(500), true);
    assert.equal(new Decimal(holdingRes.rows[0].investedAmount).eq(75000), true);

    // Verify: SELL transaction realized PnL is recomputed to 50 * (600 - 500) = +5000
    const updatedSellTx = await client.query(
      `SELECT realized_pnl::text as "realizedPnl" FROM investment_transactions WHERE id = $1`,
      [sellTx.id]
    );
    assert.equal(new Decimal(updatedSellTx.rows[0].realizedPnl).eq(5000), true);

    // Verify: tax realization has cost basis 25000 (50 * 500) and gain 5000
    const taxRealizations = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "buyPrice",
              cost_basis::text as "costBasis", realized_gain::text as "realizedGain"
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(taxRealizations.rows.length, 1);
    assert.equal(new Decimal(taxRealizations.rows[0].quantity).eq(50), true);
    assert.equal(new Decimal(taxRealizations.rows[0].buyPrice).eq(500), true);
    assert.equal(new Decimal(taxRealizations.rows[0].costBasis).eq(25000), true);
    assert.equal(new Decimal(taxRealizations.rows[0].realizedGain).eq(5000), true);
  });

  it('B. Historical split after historical SELL', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'TEST-B-' + Math.floor(Math.random() * 10000),
      name: 'Test Stock B',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 on 2022-01-01 @ 1000
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // SELL 50 on 2022-03-01 @ 1200 (realized PnL = 50 * (1200 - 1000) = 10000)
    const sellTx = await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-03-01',
      quantity: 50,
      price: 1200,
      grossAmount: 60000,
      fees: 0,
      taxes: 0,
    });
    assert.equal(new Decimal(sellTx.realizedPnl || '0').eq(10000), true);

    // SPLIT 2:1 on 2022-06-01 (effective date after March SELL)
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2022-06-01',
      notes: 'Split 2:1 on 2022-06-01',
    });

    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // Verify holding: remaining 50 split to 100 @ 500, invested amount = 50000
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(holdingRes.rows[0].averageCost).eq(500), true);
    assert.equal(new Decimal(holdingRes.rows[0].investedAmount).eq(50000), true);

    // Verify realized PnL of March SELL unchanged at 10000
    const postSellTx = await client.query(
      `SELECT realized_pnl::text as "realizedPnl" FROM investment_transactions WHERE id = $1`,
      [sellTx.id]
    );
    assert.equal(new Decimal(postSellTx.rows[0].realizedPnl).eq(10000), true);
  });

  it('C. Multiple FIFO lots with split in between', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'TEST-C-' + Math.floor(Math.random() * 10000),
      name: 'Test Stock C',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY Lot 1: 100 on 2021-01-01 @ 1000
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2021-01-01',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // SPLIT 2:1 on 2022-01-01
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2022-01-01',
    });
    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // BUY Lot 2: 100 on 2022-06-01 @ 600
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-06-01',
      quantity: 100,
      price: 600,
      grossAmount: 60000,
      fees: 0,
      taxes: 0,
    });

    // SELL 250 on 2023-01-01 @ 800
    // Lot 1 (200 @ 500) all sold -> gain = 200 * (800 - 500) = 60000
    // Lot 2 (50 of 100 @ 600) sold -> gain = 50 * (800 - 600) = 10000
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2023-01-01',
      quantity: 250,
      price: 800,
      grossAmount: 200000,
      fees: 0,
      taxes: 0,
    });

    // Verify holding: 50 shares with weighted average cost: 160,000 / 300 = 533.33
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(50), true);
    assert.equal(new Decimal(holdingRes.rows[0].averageCost).toDecimalPlaces(2).eq('533.33'), true);
    assert.ok(
      new Decimal(holdingRes.rows[0].investedAmount).toDecimalPlaces(2).eq('26666.67') ||
      new Decimal(holdingRes.rows[0].investedAmount).toDecimalPlaces(2).eq('26666.50'),
      'invested amount matches'
    );

    // Verify tax realizations
    const trRes = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "buyPrice",
              cost_basis::text as "costBasis", realized_gain::text as "gain"
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2
       ORDER BY acquisition_date ASC`,
      [userId, stock.id]
    );
    assert.equal(trRes.rows.length, 2);
    assert.equal(new Decimal(trRes.rows[0].quantity).eq(200), true);
    assert.equal(new Decimal(trRes.rows[0].buyPrice).eq(500), true);
    assert.equal(new Decimal(trRes.rows[0].gain).eq(60000), true);

    assert.equal(new Decimal(trRes.rows[1].quantity).eq(50), true);
    assert.equal(new Decimal(trRes.rows[1].buyPrice).eq(600), true);
    assert.equal(new Decimal(trRes.rows[1].gain).eq(10000), true);
  });

  it('D. Reverse split with historical transactions', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'TEST-D-' + Math.floor(Math.random() * 10000),
      name: 'Test Stock D',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 1000 on 2022-01-01 @ 10
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 1000,
      price: 10,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    // REVERSE_SPLIT 1:10 on 2022-06-01
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'REVERSE_SPLIT',
      ratioNumerator: 1,
      ratioDenominator: 10,
      effectiveDate: '2022-06-01',
    });
    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // SELL 50 on 2022-08-01 @ 150
    const sellTx = await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-08-01',
      quantity: 50,
      price: 150,
      grossAmount: 7500,
      fees: 0,
      taxes: 0,
    });

    // Verify holding: 50 @ 100
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(50), true);
    assert.equal(new Decimal(holdingRes.rows[0].averageCost).eq(100), true);

    // Realized PnL = 50 * (150 - 100) = 2500
    assert.equal(new Decimal(sellTx.realizedPnl || '0').eq(2500), true);
  });

  it('E. Bonus shares with historical transactions', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'TEST-E-' + Math.floor(Math.random() * 10000),
      name: 'Test Stock E',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 on 2022-01-01 @ 1000
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // BONUS 1:1 on 2022-06-01 (100 bonus shares @ 0)
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'BONUS',
      ratioNumerator: 1,
      ratioDenominator: 1,
      effectiveDate: '2022-06-01',
    });
    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // SELL 150 on 2022-08-01 @ 800
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-08-01',
      quantity: 150,
      price: 800,
      grossAmount: 120000,
      fees: 0,
      taxes: 0,
    });

    // Verify FIFO:
    // 100 original shares sold @ cost 1000 -> PnL = 100 * (800 - 1000) = -20000
    // 50 bonus shares sold @ cost 0 -> PnL = 50 * (800 - 0) = 40000
    const trRes = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "buyPrice",
              realized_gain::text as "gain"
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2
       ORDER BY acquisition_date ASC`,
      [userId, stock.id]
    );
    assert.equal(trRes.rows.length, 2);
    assert.equal(new Decimal(trRes.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(trRes.rows[0].buyPrice).eq(1000), true);
    assert.equal(new Decimal(trRes.rows[0].gain).eq(-20000), true);

    assert.equal(new Decimal(trRes.rows[1].quantity).eq(50), true);
    assert.equal(new Decimal(trRes.rows[1].buyPrice).eq(0), true);
    assert.equal(new Decimal(trRes.rows[1].gain).eq(40000), true);

    // Holding average cost = 100000 / 200 = 500, holding quantity = 50, invested = 25000
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost", invested_amount::text as "investedAmount"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(50), true);
    assert.equal(new Decimal(holdingRes.rows[0].averageCost).eq(500), true);
    assert.equal(new Decimal(holdingRes.rows[0].investedAmount).eq(25000), true);
  });

  it('F. Repeated application (idempotency)', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'TEST-F-' + Math.floor(Math.random() * 10000),
      name: 'Test Stock F',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2023-01-01',
      quantity: 100,
      price: 50,
      grossAmount: 5000,
      fees: 0,
      taxes: 0,
    });

    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2023-06-01',
    });

    const firstResult = await CorporateActionsService.applyCorporateAction(userId, draft.id);
    assert.equal(firstResult.alreadyApplied, false);

    const secondResult = await CorporateActionsService.applyCorporateAction(userId, draft.id);
    assert.equal(secondResult.alreadyApplied, true);

    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity" FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(200), true);
  });

  it('G. Cross-user isolation', async () => {
    const sym = 'ISO-' + Math.floor(Math.random() * 10000);
    const stockA = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: sym,
      name: 'Isolation Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    const stockOther = await InvestmentInstrumentsService.createInstrument(userOtherId, {
      symbol: sym,
      name: 'Isolation Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stockA.id,
      transactionType: 'BUY',
      transactionDate: '2023-01-01',
      quantity: 100,
      price: 100,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    await InvestmentTransactionsService.createTransaction(userOtherId, {
      investmentAccountId: accountOther.id,
      instrumentId: stockOther.id,
      transactionType: 'BUY',
      transactionDate: '2023-01-01',
      quantity: 100,
      price: 100,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    // Apply split for User A only
    const draftA = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stockA.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2023-06-01',
    });
    await CorporateActionsService.applyCorporateAction(userId, draftA.id);

    // User A holding is 200
    const holdingA = await client.query(
      `SELECT quantity::text as "quantity" FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stockA.id]
    );
    assert.equal(new Decimal(holdingA.rows[0].quantity).eq(200), true);

    // User Other holding is strictly 100
    const holdingOther = await client.query(
      `SELECT quantity::text as "quantity" FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userOtherId, stockOther.id]
    );
    assert.equal(new Decimal(holdingOther.rows[0].quantity).eq(100), true);
  });

  it('H. Atomic rollback on failure', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'ROLL-' + Math.floor(Math.random() * 10000),
      name: 'Rollback Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2023-01-01',
      quantity: 100,
      price: 100,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    // Create draft
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2023-06-01',
    });

    // Corrupt the corporate action record numerator to -1 directly in db
    await client.query(
      `UPDATE corporate_actions SET ratio_numerator = -1 WHERE id = $1`,
      [draft.id]
    );

    // Applying should reject
    await assert.rejects(
      async () => {
        await CorporateActionsService.applyCorporateAction(userId, draft.id);
      },
      /must be positive numbers/
    );

    // Verify holding was NOT mutated
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity" FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(100), true);

    // Verify no SPLIT transaction was recorded
    const txCount = await client.query(
      `SELECT COUNT(*)::int as count FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2 AND transaction_type = 'SPLIT'`,
      [userId, stock.id]
    );
    assert.equal(txCount.rows[0].count, 0);

    // Verify no adjustments were recorded
    const adjCount = await client.query(
      `SELECT COUNT(*)::int as count FROM corporate_action_adjustments WHERE corporate_action_id = $1`,
      [draft.id]
    );
    assert.equal(adjCount.rows[0].count, 0);
  });

  it('J. Same-day deterministic ordering: BUY processed before SPLIT', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'SAMEDAY-' + Math.floor(Math.random() * 10000),
      name: 'Same Day Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 on 2023-05-01 @ 1000
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2023-05-01',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // SPLIT on the exact same date 2023-05-01
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2023-05-01',
    });

    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // Verify holding: BUY was processed before SPLIT, so quantity is 200 @ 500
    const holdingRes = await client.query(
      `SELECT quantity::text as "quantity", average_cost::text as "averageCost"
       FROM investment_holdings WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(new Decimal(holdingRes.rows[0].quantity).eq(200), true);
    assert.equal(new Decimal(holdingRes.rows[0].averageCost).eq(500), true);
  });
});

describe('Phase 10.1: Final FIFO / Realized P&L Hardening Suite', () => {
  let userId: string;
  let client: any;
  let account: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    const userRes = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'fifo-hardening-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'FIFO Hardening User', 'INR')
       RETURNING id`
    );
    userId = userRes.rows[0].id;

    account = await InvestmentAccountsService.createAccount(userId, {
      name: 'FIFO Hardening Demat',
      accountType: 'BROKERAGE',
      currency: 'INR',
    });
  });

  it('1. Mandatory Regression: BUY 100 @ 500, BUY 100 @ 900, SPLIT 1:2, SELL 100', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'SPLIT-FIFO-' + Math.floor(Math.random() * 10000),
      name: 'Split FIFO Hardening Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true, isEquityEligible112a: true, sttPaid: true },
    });

    // 1. BUY 100 @ 500 on 2022-01-10
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-10',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });

    // 2. BUY 100 @ 900 on 2022-02-10
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-02-10',
      quantity: 100,
      price: 900,
      grossAmount: 90000,
      fees: 0,
      taxes: 0,
    });

    // 3. 1:2 SPLIT on 2022-03-01
    const draft = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'STOCK_SPLIT',
      ratioNumerator: 2,
      ratioDenominator: 1,
      effectiveDate: '2022-03-01',
      notes: '1:2 Stock Split (Multiplier 2)',
    });
    await CorporateActionsService.applyCorporateAction(userId, draft.id);

    // Verify post-split state before sale:
    // Portfolio: 400 shares, invested 140,000, average cost 350
    const preSaleHolding = await InvestmentHoldingsService.getHolding(userId, account.id, stock.id);
    assert.ok(preSaleHolding);
    assert.equal(new Decimal(preSaleHolding.quantity).eq(400), true);
    assert.equal(new Decimal(preSaleHolding.averageCost).eq(350), true);
    assert.equal(new Decimal(preSaleHolding.investedAmount).eq(140000), true);

    // Tax Engine open lots:
    // Lot 1: 200 @ 250
    // Lot 2: 200 @ 450
    const preSaleFifoLots = await TaxEngineService.getOpenFifoLots(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
    });
    assert.equal(preSaleFifoLots.length, 2);
    assert.equal(new Decimal(preSaleFifoLots[0].remainingQuantity).eq(200), true);
    assert.equal(new Decimal(preSaleFifoLots[0].price).eq(250), true);
    assert.equal(new Decimal(preSaleFifoLots[1].remainingQuantity).eq(200), true);
    assert.equal(new Decimal(preSaleFifoLots[1].price).eq(450), true);

    // Parity before sale:
    const preSaleFifoQty = preSaleFifoLots.reduce((sum, l) => sum.plus(l.remainingQuantity), new Decimal(0));
    assert.equal(preSaleFifoQty.eq(preSaleHolding.quantity), true);

    // 4. SELL 100 @ 600 on 2022-04-01 (Gross = 60,000, Fees = 0, Taxes = 0)
    const sellTx = await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-04-01',
      quantity: 100,
      price: 600,
      grossAmount: 60000,
      fees: 0,
      taxes: 0,
    });

    // 5. Assert Portfolio Layer (Weighted-Average Accounting Convention):
    // Cost basis sold = 100 * 350 = 35,000
    // Portfolio Realized P&L = 60,000 - 35,000 = 25,000
    assert.equal(new Decimal(sellTx.realizedPnl || '0').eq(25000), true);

    const postSaleHolding = await InvestmentHoldingsService.getHolding(userId, account.id, stock.id);
    assert.ok(postSaleHolding);
    assert.equal(new Decimal(postSaleHolding.quantity).eq(300), true);
    assert.equal(new Decimal(postSaleHolding.averageCost).eq(350), true);
    assert.equal(new Decimal(postSaleHolding.investedAmount).eq(105000), true);

    // 6. Assert Tax Layer (Statutory FIFO Convention):
    // Consumes 100 from Lot 1 (which had 200 @ 250)
    // Tax FIFO cost basis of sale = 100 * 250 = 25,000
    // Tax Realized Gain = 60,000 - 25,000 = 35,000
    const taxRealizations = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "acquisitionPrice",
              cost_basis::text as "costBasis", sale_proceeds::text as "saleProceeds",
              realized_gain::text as "realizedGain", classification
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2`,
      [userId, stock.id]
    );
    assert.equal(taxRealizations.rows.length, 1);
    assert.equal(new Decimal(taxRealizations.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(taxRealizations.rows[0].acquisitionPrice).eq(250), true);
    assert.equal(new Decimal(taxRealizations.rows[0].costBasis).eq(25000), true);
    assert.equal(new Decimal(taxRealizations.rows[0].saleProceeds).eq(60000), true);
    assert.equal(new Decimal(taxRealizations.rows[0].realizedGain).eq(35000), true);
    assert.equal(taxRealizations.rows[0].classification, 'SHORT_TERM');

    // 7. Assert Remaining Tax FIFO Lots:
    // Lot 1 remaining: 100 @ 250 (Cost basis = 25,000)
    // Lot 2 remaining: 200 @ 450 (Cost basis = 90,000)
    const postSaleFifoLots = await TaxEngineService.getOpenFifoLots(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
    });
    assert.equal(postSaleFifoLots.length, 2);
    assert.equal(new Decimal(postSaleFifoLots[0].remainingQuantity).eq(100), true);
    assert.equal(new Decimal(postSaleFifoLots[0].price).eq(250), true);
    assert.equal(new Decimal(postSaleFifoLots[0].costBasis).eq(25000), true);

    assert.equal(new Decimal(postSaleFifoLots[1].remainingQuantity).eq(200), true);
    assert.equal(new Decimal(postSaleFifoLots[1].price).eq(450), true);
    assert.equal(new Decimal(postSaleFifoLots[1].costBasis).eq(90000), true);

    // 8. Cross-Layer Mathematical Invariant Assertions:
    // a) Quantity Sold Parity:
    assert.equal(new Decimal(sellTx.quantity).eq(taxRealizations.rows[0].quantity), true);

    // b) Remaining Quantity Parity:
    const totalRemainingFifoQty = postSaleFifoLots.reduce((sum, l) => sum.plus(l.remainingQuantity), new Decimal(0));
    assert.equal(totalRemainingFifoQty.eq(postSaleHolding.quantity), true);
    assert.equal(totalRemainingFifoQty.eq(300), true);

    // c) Capital Conservation in FIFO Tax Engine:
    // Total Remaining Cost Basis (115,000) + Tax Cost Basis Sold (25,000) === Historical Total Invested (140,000)
    const totalRemainingFifoCost = postSaleFifoLots.reduce((sum, l) => sum.plus(l.costBasis), new Decimal(0));
    assert.equal(totalRemainingFifoCost.eq(115000), true);
    assert.equal(totalRemainingFifoCost.plus(taxRealizations.rows[0].costBasis).eq(140000), true);

    // d) Capital Conservation in Portfolio Accounting:
    // Remaining Invested (105,000) + Portfolio Cost Basis Sold (35,000) === Historical Total Invested (140,000)
    const portfolioCostBasisSold = new Decimal(sellTx.quantity).times(350);
    assert.equal(new Decimal(postSaleHolding.investedAmount).plus(portfolioCostBasisSold).eq(140000), true);

    // e) Explicit Divergence Documentation:
    // Portfolio Realized P&L (25,000) != Tax Realized Gain (35,000)
    // Difference is strictly (Weighted Avg Cost - FIFO Lot 1 Cost) * Quantity = (350 - 250) * 100 = 10,000
    const divergence = new Decimal(taxRealizations.rows[0].realizedGain).minus(sellTx.realizedPnl || '0');
    assert.equal(divergence.eq(10000), true);
  });

  it('2. API Labeling & Invariance: Portfolio Realized P&L vs Tax Capital Gain Schedule', async () => {
    // Check Portfolio Summary
    const portfolioSummary = await PortfolioService.getPortfolioSummary(userId, account.id);
    assert.equal(portfolioSummary.realizedPnl, '25000.00');

    // Check Tax Summary
    const taxSummary = await TaxReportingService.getTaxSummary(userId, 'FY 2022-23');
    assert.equal(taxSummary.totalRealizedGain, '35000.00');
    assert.equal(taxSummary.totalCostBasis, '25000.00');
    assert.equal(taxSummary.totalProceeds, '60000.00');
    assert.equal(taxSummary.stcgGross, '35000.00');

    // Portfolio Realized P&L and Tax Realized Gain are unambiguously separated
    assert.notEqual(portfolioSummary.realizedPnl, taxSummary.totalRealizedGain);
  });

  it('3. Multi-Lot Reverse Split + FIFO Sell Divergence', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'REV-FIFO-' + Math.floor(Math.random() * 10000),
      name: 'Reverse Split Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 @ 100 on 2022-01-01 (Cost: 10,000)
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 100,
      price: 100,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    // BUY 100 @ 300 on 2022-02-01 (Cost: 30,000)
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-02-01',
      quantity: 100,
      price: 300,
      grossAmount: 30000,
      fees: 0,
      taxes: 0,
    });

    // REVERSE SPLIT 1:2 on 2022-03-01 (Multiplier 0.5)
    // Post-reverse split:
    // Lot 1: 50 @ 200 (Cost: 10,000)
    // Lot 2: 50 @ 600 (Cost: 30,000)
    // Portfolio: 100 @ 400 (Invested: 40,000)
    const revAction = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'REVERSE_SPLIT',
      ratioNumerator: 1,
      ratioDenominator: 2,
      effectiveDate: '2022-03-01',
    });
    await CorporateActionsService.applyCorporateAction(userId, revAction.id);

    // SELL 70 @ 500 on 2022-04-01 (Proceeds: 35,000)
    // FIFO matching:
    // Consumes 50 from Lot 1 @ 200 (Cost basis = 10,000, Proceeds = 25,000, Gain = 15,000)
    // Consumes 20 from Lot 2 @ 600 (Cost basis = 12,000, Proceeds = 10,000, Loss = -2,000)
    // Total Tax FIFO Cost Basis = 22,000, Total Tax Gain = 13,000
    //
    // Portfolio (Weighted-Average):
    // Cost basis sold = 70 * 400 = 28,000
    // Realized P&L = 35,000 - 28,000 = 7,000
    const sellRev = await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-04-01',
      quantity: 70,
      price: 500,
      grossAmount: 35000,
      fees: 0,
      taxes: 0,
    });

    assert.equal(new Decimal(sellRev.realizedPnl || '0').eq(7000), true);

    const taxRealizations = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "acquisitionPrice",
              cost_basis::text as "costBasis", realized_gain::text as "realizedGain"
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2
       ORDER BY lot_index ASC`,
      [userId, stock.id]
    );
    assert.equal(taxRealizations.rows.length, 2);
    assert.equal(new Decimal(taxRealizations.rows[0].quantity).eq(50), true);
    assert.equal(new Decimal(taxRealizations.rows[0].costBasis).eq(10000), true);
    assert.equal(new Decimal(taxRealizations.rows[0].realizedGain).eq(15000), true);

    assert.equal(new Decimal(taxRealizations.rows[1].quantity).eq(20), true);
    assert.equal(new Decimal(taxRealizations.rows[1].costBasis).eq(12000), true);
    assert.equal(new Decimal(taxRealizations.rows[1].realizedGain).eq(-2000), true);

    // Remaining open FIFO lots: Lot 2 has 30 remaining @ 600 (cost basis = 18,000)
    const openLots = await TaxEngineService.getOpenFifoLots(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
    });
    assert.equal(openLots.length, 1);
    assert.equal(new Decimal(openLots[0].remainingQuantity).eq(30), true);
    assert.equal(new Decimal(openLots[0].price).eq(600), true);
    assert.equal(new Decimal(openLots[0].costBasis).eq(18000), true);

    // Parity:
    const holding = await InvestmentHoldingsService.getHolding(userId, account.id, stock.id);
    assert.ok(holding);
    assert.equal(new Decimal(holding.quantity).eq(30), true);
    assert.equal(new Decimal(holding.averageCost).eq(400), true);
    assert.equal(new Decimal(holding.investedAmount).eq(12000), true);
  });

  it('4. Bonus Shares (Sec 55(2)(aa) nil cost) + Multi-Lot FIFO Sell', async () => {
    const stock = await InvestmentInstrumentsService.createInstrument(userId, {
      symbol: 'BONUS-FIFO-' + Math.floor(Math.random() * 10000),
      name: 'Bonus FIFO Stock',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 @ 500 on 2022-01-01 (Cost: 50,000)
    await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'BUY',
      transactionDate: '2022-01-01',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });

    // BONUS 1:1 on 2022-02-01 (Allotment of 100 shares @ 0)
    // Post-bonus:
    // Lot 1: 100 @ 500
    // Lot 2: 100 @ 0 (nil cost)
    // Portfolio: 200 shares @ 250 (Invested: 50,000)
    const bonusAction = await CorporateActionsService.createCorporateAction(userId, {
      instrumentId: stock.id,
      actionType: 'BONUS',
      ratioNumerator: 1,
      ratioDenominator: 1,
      effectiveDate: '2022-02-01',
    });
    await CorporateActionsService.applyCorporateAction(userId, bonusAction.id);

    // SELL 150 @ 400 on 2022-03-01 (Proceeds: 60,000)
    // FIFO:
    // 100 from Lot 1 @ 500: Cost basis = 50,000, Proceeds = 40,000, Gain = -10,000
    // 50 from Lot 2 @ 0: Cost basis = 0, Proceeds = 20,000, Gain = +20,000
    // Total Tax FIFO Cost Basis = 50,000, Total Tax Gain = +10,000
    //
    // Portfolio (Weighted-Average):
    // Cost basis sold = 150 * 250 = 37,500
    // Realized P&L = 60,000 - 37,500 = 22,500
    const sellBonus = await InvestmentTransactionsService.createTransaction(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
      transactionType: 'SELL',
      transactionDate: '2022-03-01',
      quantity: 150,
      price: 400,
      grossAmount: 60000,
      fees: 0,
      taxes: 0,
    });

    assert.equal(new Decimal(sellBonus.realizedPnl || '0').eq(22500), true);

    const taxRealizations = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "acquisitionPrice",
              cost_basis::text as "costBasis", realized_gain::text as "realizedGain"
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2
       ORDER BY lot_index ASC`,
      [userId, stock.id]
    );
    assert.equal(taxRealizations.rows.length, 2);
    assert.equal(new Decimal(taxRealizations.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(taxRealizations.rows[0].acquisitionPrice).eq(500), true);
    assert.equal(new Decimal(taxRealizations.rows[0].costBasis).eq(50000), true);
    assert.equal(new Decimal(taxRealizations.rows[0].realizedGain).eq(-10000), true);

    assert.equal(new Decimal(taxRealizations.rows[1].quantity).eq(50), true);
    assert.equal(new Decimal(taxRealizations.rows[1].acquisitionPrice).eq(0), true);
    assert.equal(new Decimal(taxRealizations.rows[1].costBasis).eq(0), true);
    assert.equal(new Decimal(taxRealizations.rows[1].realizedGain).eq(20000), true);

    // Remaining open FIFO lots: 50 bonus shares @ 0 (cost basis = 0)
    const openLots = await TaxEngineService.getOpenFifoLots(userId, {
      investmentAccountId: account.id,
      instrumentId: stock.id,
    });
    assert.equal(openLots.length, 1);
    assert.equal(new Decimal(openLots[0].remainingQuantity).eq(50), true);
    assert.equal(new Decimal(openLots[0].price).eq(0), true);
    assert.equal(new Decimal(openLots[0].costBasis).eq(0), true);

    // Parity:
    const holding = await InvestmentHoldingsService.getHolding(userId, account.id, stock.id);
    assert.ok(holding);
    assert.equal(new Decimal(holding.quantity).eq(50), true);
    assert.equal(new Decimal(holding.averageCost).eq(250), true);
    assert.equal(new Decimal(holding.investedAmount).eq(12500), true);
  });

  it('5. Idempotent Replay Invariance: repeated replay does not drift or duplicate', async () => {
    // Replay tax realizations 3 times
    const rep1 = await TaxEngineService.replayUserTaxRealizations(userId);
    const rep2 = await TaxEngineService.replayUserTaxRealizations(userId);
    const rep3 = await TaxEngineService.replayUserTaxRealizations(userId);

    assert.equal(rep1.length, rep2.length);
    assert.equal(rep2.length, rep3.length);

    // Rebuild holding for account & instrument
    const holdings = await InvestmentHoldingsService.listHoldings(userId, { investmentAccountId: account.id });
    for (const h of holdings) {
      const rebuilt = await InvestmentHoldingsService.rebuildHolding(userId, account.id, h.instrumentId);
      assert.equal(new Decimal(rebuilt.quantity).eq(h.quantity), true);
      assert.equal(new Decimal(rebuilt.averageCost).eq(h.averageCost), true);
    }
  });
});

describe('Phase 10.2: Rights Issue Comprehensive Suite', () => {
  let userRId: string;
  let userIsoId: string;
  let client: any;
  let account1: any;
  let account2: any;
  let bankAccountR: any;
  let stockR: any;

  before(async () => {
    client = await getRawPgClient();

    // Create User R
    const resR = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'rights-user-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Rights User', 'INR')
       RETURNING id, email`
    );
    userRId = resR.rows[0].id;

    // Create User Iso (for isolation testing)
    const resIso = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'rights-iso-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Rights Iso User', 'INR')
       RETURNING id, email`
    );
    userIsoId = resIso.rows[0].id;

    // Accounts for User R
    account1 = await InvestmentAccountsService.createAccount(userRId, {
      name: 'User R Brokerage 1',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    account2 = await InvestmentAccountsService.createAccount(userRId, {
      name: 'User R Brokerage 2',
      accountType: 'BROKERAGE',
      platform: 'Groww',
    });

    // Bank account for User R
    const bankResR = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'User R HDFC Bank', 'BANK', 'INR', 500000.00, NOW(), NOW())
       RETURNING *`,
      [userRId]
    );
    bankAccountR = bankResR.rows[0];

    // Instrument
    stockR = await InvestmentInstrumentsService.createInstrument(userRId, {
      symbol: 'RIGHTSCORP-' + Math.floor(Math.random() * 10000),
      name: 'Rights Corp Ltd',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });
  });

  it('1. Preview Rights Issue: entitlement calculation, record date filtering, and cost calculation', async () => {
    // Initial Buy before record date: 100 shares @ ₹500 on 2025-01-10
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockR.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10T10:00:00.000Z',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });

    // Buy after record date but before effective date: 50 shares @ ₹520 on 2025-02-05
    // Record date: 2025-01-20. Effective date: 2025-02-15.
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockR.id,
      transactionType: 'BUY',
      transactionDate: '2025-02-05T10:00:00.000Z',
      quantity: 50,
      price: 520,
      grossAmount: 26000,
      fees: 0,
      taxes: 0,
    });

    // Preview Rights Issue 1:2 (1 right for every 2 held) @ ₹300
    // Based on record date 2025-01-20, eligible quantity must be 100 (NOT 150)
    const preview = await CorporateActionsService.previewCorporateAction(userRId, {
      instrumentId: stockR.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-15',
      recordDate: '2025-01-20',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 300,
    });

    assert.equal(preview.isValid, true);
    assert.equal(preview.errors.length, 0);
    assert.equal(new Decimal(preview.holdings[0].eligibleQuantity || '0').eq(100), true);
    assert.equal(new Decimal(preview.holdings[0].entitlement || '0').eq(50), true);
    assert.equal(new Decimal(preview.holdings[0].subscribedQuantity || '0').eq(50), true);
    assert.equal(new Decimal(preview.holdings[0].subscriptionCost || '0').eq(15000), true);
  });

  it('2. Over-subscription Rejection in preview and create', async () => {
    // Attempting to subscribe to 60 units when entitlement is 50
    const preview = await CorporateActionsService.previewCorporateAction(userRId, {
      instrumentId: stockR.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-15',
      recordDate: '2025-01-20',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 300,
      subscribedQuantity: 60,
    });

    assert.equal(preview.isValid, false);
    assert.ok(preview.errors.some(e => e.includes('exceeds entitlement')));

    // createCorporateAction must also throw
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userRId, {
          instrumentId: stockR.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-02-15',
          recordDate: '2025-01-20',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 300,
          subscribedQuantity: 60,
        });
      },
      /exceeds entitlement/
    );
  });

  it('3. Full Rights Subscription: ledger transaction, FIFO lot creation, and subsequent SELL divergence', async () => {
    // Create new instrument for a pristine isolated full subscription scenario
    const stockFull = await InvestmentInstrumentsService.createInstrument(userRId, {
      symbol: 'RIGHTSFULL-' + Math.floor(Math.random() * 10000),
      name: 'Rights Full Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 shares @ ₹500 (Invested = ₹50,000) on 2025-01-05
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockFull.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-05T10:00:00.000Z',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });

    // Rights Issue: 1:2 @ ₹300 on effectiveDate 2025-02-10 (recordDate 2025-01-25)
    // Entitlement = 50 shares. Full subscription = 50 shares @ ₹300 = ₹15,000.
    const createdAction = await CorporateActionsService.createCorporateAction(userRId, {
      instrumentId: stockFull.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-10',
      recordDate: '2025-01-25',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 300,
      subscribedQuantity: 50,
      sourceAccountId: bankAccountR.id,
      notes: 'Full subscription to Rights Issue',
    });

    assert.equal(createdAction.status, 'DRAFT');
    assert.equal(new Decimal(createdAction.subscriptionPrice || '0').eq(300), true);

    // Apply corporate action
    const applyResult = await CorporateActionsService.applyCorporateAction(userRId, createdAction.id);
    assert.equal(applyResult.corporateAction.status, 'APPLIED');
    assert.equal(applyResult.adjustments.length, 1);

    const adj = applyResult.adjustments[0];
    assert.equal(new Decimal(adj.preQuantity).eq(100), true);
    assert.equal(new Decimal(adj.postQuantity).eq(150), true);
    assert.equal(new Decimal(adj.quantityChange).eq(50), true);
    assert.equal(new Decimal(adj.preInvestedAmount).eq(50000), true);
    assert.equal(new Decimal(adj.postInvestedAmount).eq(65000), true);
    // Post average cost = 65,000 / 150 = 433.33
    assert.equal(new Decimal(adj.postAverageCost).eq(433.33), true);

    // Verify holding state in database
    const holdingAfterRights = await InvestmentHoldingsService.getHolding(userRId, account1.id, stockFull.id);
    assert.ok(holdingAfterRights);
    assert.equal(new Decimal(holdingAfterRights.quantity).eq(150), true);
    assert.equal(new Decimal(holdingAfterRights.investedAmount).eq(65000), true);
    assert.equal(new Decimal(holdingAfterRights.averageCost).toFixed(2), '433.33');

    // Verify FIFO tax lots:
    // Lot 1: 100 shares @ 500
    // Lot 2: 50 shares @ 300
    const openLotsBeforeSell = await TaxEngineService.getOpenFifoLots(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockFull.id,
    });
    assert.equal(openLotsBeforeSell.length, 2);
    assert.equal(new Decimal(openLotsBeforeSell[0].remainingQuantity).eq(100), true);
    assert.equal(new Decimal(openLotsBeforeSell[0].price).eq(500), true);
    assert.equal(new Decimal(openLotsBeforeSell[1].remainingQuantity).eq(50), true);
    assert.equal(new Decimal(openLotsBeforeSell[1].price).eq(300), true);

    // Subsequent SELL: 120 shares @ ₹600 on 2025-03-01
    // Portfolio Realized P&L (weighted avg): 120 * (600 - 433.33333333) = ₹20,000
    // Tax Realized Gains (FIFO):
    // Lot 1 (100 shares): 100 * (600 - 500) = ₹10,000
    // Lot 2 (20 shares): 20 * (600 - 300) = ₹6,000
    // Total Tax Realized Gain = ₹16,000
    const sellTx = await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockFull.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01T10:00:00.000Z',
      quantity: 120,
      price: 600,
      grossAmount: 72000,
      fees: 0,
      taxes: 0,
    });

    // Verify Portfolio Realized P&L
    assert.equal(new Decimal(sellTx.realizedPnl || '0').toFixed(2), '20000.00');

    // Verify Tax Engine Realizations
    const taxRealizations = await client.query(
      `SELECT matched_quantity::text as "quantity", acquisition_price::text as "acquisitionPrice",
              cost_basis::text as "costBasis", realized_gain::text as "realizedGain"
       FROM tax_realizations WHERE user_id = $1 AND instrument_id = $2
       ORDER BY lot_index ASC`,
      [userRId, stockFull.id]
    );
    assert.equal(taxRealizations.rows.length, 2);
    // Lot 1: 100 @ 500, cost basis 50,000, gain +10,000
    assert.equal(new Decimal(taxRealizations.rows[0].quantity).eq(100), true);
    assert.equal(new Decimal(taxRealizations.rows[0].acquisitionPrice).eq(500), true);
    assert.equal(new Decimal(taxRealizations.rows[0].costBasis).eq(50000), true);
    assert.equal(new Decimal(taxRealizations.rows[0].realizedGain).eq(10000), true);

    // Lot 2: 20 @ 300, cost basis 6,000, gain +6,000
    assert.equal(new Decimal(taxRealizations.rows[1].quantity).eq(20), true);
    assert.equal(new Decimal(taxRealizations.rows[1].acquisitionPrice).eq(300), true);
    assert.equal(new Decimal(taxRealizations.rows[1].costBasis).eq(6000), true);
    assert.equal(new Decimal(taxRealizations.rows[1].realizedGain).eq(6000), true);

    // Remaining open FIFO lots: 30 shares @ ₹300 (cost basis = ₹9,000)
    const openLotsAfterSell = await TaxEngineService.getOpenFifoLots(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockFull.id,
    });
    assert.equal(openLotsAfterSell.length, 1);
    assert.equal(new Decimal(openLotsAfterSell[0].remainingQuantity).eq(30), true);
    assert.equal(new Decimal(openLotsAfterSell[0].price).eq(300), true);
    assert.equal(new Decimal(openLotsAfterSell[0].costBasis).eq(9000), true);

    // Remaining Portfolio holding: 30 shares, invested = ₹13,000 (30 * 433.33333333), avgCost = 433.33
    const holdingFinal = await InvestmentHoldingsService.getHolding(userRId, account1.id, stockFull.id);
    assert.ok(holdingFinal);
    assert.equal(new Decimal(holdingFinal.quantity).eq(30), true);
    assert.equal(new Decimal(holdingFinal.investedAmount).toFixed(2), '13000.00');
    assert.equal(new Decimal(holdingFinal.averageCost).toFixed(2), '433.33');
  });

  it('4. Partial Subscription: user subscribes to partial entitlement (unsubscribed lapses)', async () => {
    const stockPart = await InvestmentInstrumentsService.createInstrument(userRId, {
      symbol: 'RIGHTSPART-' + Math.floor(Math.random() * 10000),
      name: 'Rights Partial Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 200 shares @ ₹400 = ₹80,000
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockPart.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: 200,
      price: 400,
      grossAmount: 80000,
      fees: 0,
      taxes: 0,
    });

    // Rights 1:2 @ ₹250. Entitlement = 100 shares. User only subscribes to 40 shares.
    const partAction = await CorporateActionsService.createCorporateAction(userRId, {
      instrumentId: stockPart.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-01',
      recordDate: '2025-01-15',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 250,
      subscribedQuantity: 40,
      sourceAccountId: bankAccountR.id,
    });

    const res = await CorporateActionsService.applyCorporateAction(userRId, partAction.id);
    assert.equal(res.corporateAction.status, 'APPLIED');
    const adj = res.adjustments[0];
    assert.equal(new Decimal(adj.preQuantity).eq(200), true);
    assert.equal(new Decimal(adj.postQuantity).eq(240), true);
    assert.equal(new Decimal(adj.quantityChange).eq(40), true);
    // Subscription cost = 40 * 250 = 10,000. Post invested = 90,000
    assert.equal(new Decimal(adj.postInvestedAmount).eq(90000), true);
    // Post avg cost = 90,000 / 240 = 375
    assert.equal(new Decimal(adj.postAverageCost).eq(375), true);

    const holding = await InvestmentHoldingsService.getHolding(userRId, account1.id, stockPart.id);
    assert.ok(holding);
    assert.equal(new Decimal(holding.quantity).eq(240), true);
    assert.equal(new Decimal(holding.averageCost).eq(375), true);
  });

  it('5. Zero Subscription (Full Renunciation / Lapse): no new shares or cash outflow', async () => {
    const stockZero = await InvestmentInstrumentsService.createInstrument(userRId, {
      symbol: 'RIGHTSZERO-' + Math.floor(Math.random() * 10000),
      name: 'Rights Zero Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // BUY 100 shares @ ₹500
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockZero.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });

    // Rights Issue with 0 subscribed quantity
    const zeroAction = await CorporateActionsService.createCorporateAction(userRId, {
      instrumentId: stockZero.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-01',
      recordDate: '2025-01-15',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 200,
      subscribedQuantity: 0,
    });

    const res = await CorporateActionsService.applyCorporateAction(userRId, zeroAction.id);
    assert.equal(res.corporateAction.status, 'APPLIED');
    const adj = res.adjustments[0];
    assert.equal(new Decimal(adj.preQuantity).eq(100), true);
    assert.equal(new Decimal(adj.postQuantity).eq(100), true);
    assert.equal(new Decimal(adj.quantityChange).eq(0), true);
    assert.equal(new Decimal(adj.postInvestedAmount).eq(50000), true);
    assert.equal(new Decimal(adj.postAverageCost).eq(500), true);

    // No new transaction in ledger
    const txs = await client.query(
      `SELECT count(*) as count FROM investment_transactions WHERE corporate_action_id = $1`,
      [zeroAction.id]
    );
    assert.equal(Number(txs.rows[0].count), 0);
  });

  it('6. Multi-Account Subscription Isolation: account-specific subscription overrides', async () => {
    const stockMulti = await InvestmentInstrumentsService.createInstrument(userRId, {
      symbol: 'RIGHTSMULTI-' + Math.floor(Math.random() * 10000),
      name: 'Rights Multi Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // Account 1: 100 shares @ ₹400
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account1.id,
      instrumentId: stockMulti.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: 100,
      price: 400,
      grossAmount: 40000,
      fees: 0,
      taxes: 0,
    });

    // Account 2: 200 shares @ ₹400
    await InvestmentTransactionsService.createTransaction(userRId, {
      investmentAccountId: account2.id,
      instrumentId: stockMulti.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01T10:00:00.000Z',
      quantity: 200,
      price: 400,
      grossAmount: 80000,
      fees: 0,
      taxes: 0,
    });

    // Entitlements: Account 1 = 50 shares; Account 2 = 100 shares
    // User subscribes: Account 1 = 50 (full); Account 2 = 25 (partial)
    const multiAction = await CorporateActionsService.createCorporateAction(userRId, {
      instrumentId: stockMulti.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-01',
      recordDate: '2025-01-15',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 200,
      sourceAccountId: bankAccountR.id,
      accountSubscriptions: {
        [account1.id]: 50,
        [account2.id]: 25,
      },
    });

    const res = await CorporateActionsService.applyCorporateAction(userRId, multiAction.id);
    assert.equal(res.corporateAction.status, 'APPLIED');
    assert.equal(res.adjustments.length, 2);

    const adj1 = res.adjustments.find(a => a.investmentAccountId === account1.id);
    const adj2 = res.adjustments.find(a => a.investmentAccountId === account2.id);
    assert.ok(adj1 && adj2);

    assert.equal(new Decimal(adj1.quantityChange).eq(50), true);
    assert.equal(new Decimal(adj1.postQuantity).eq(150), true);

    assert.equal(new Decimal(adj2.quantityChange).eq(25), true);
    assert.equal(new Decimal(adj2.postQuantity).eq(225), true);
  });

  it('7. Idempotency: re-applying already APPLIED Rights Issue does not duplicate transactions', async () => {
    const list = await CorporateActionsService.getCorporateActions(userRId, { status: 'APPLIED' });
    const appliedAction = list[0];
    assert.ok(appliedAction);

    const reapply = await CorporateActionsService.applyCorporateAction(userRId, appliedAction.id);
    assert.equal(reapply.alreadyApplied, true);
    assert.equal(reapply.corporateAction.status, 'APPLIED');
  });

  it('8. Cross-User Isolation: User Iso cannot preview, apply or view User R corporate actions', async () => {
    const list = await CorporateActionsService.getCorporateActions(userRId);
    const actionR = list[0];
    assert.ok(actionR);

    // User Iso should not see User R's actions
    const isoList = await CorporateActionsService.getCorporateActions(userIsoId);
    assert.equal(isoList.length, 0);

    const single = await CorporateActionsService.getCorporateActionById(userIsoId, actionR.id);
    assert.equal(single, null);

    // User Iso cannot apply User R's action
    await assert.rejects(
      async () => {
        await CorporateActionsService.applyCorporateAction(userIsoId, actionR.id);
      },
      /Corporate action not found or unauthorized/
    );
  });
});

describe('PHASE 10.2: Rights Issue Cash Movement Suite', () => {
  let user1Id: string;
  let user2Id: string;
  let bankAccount1: any;
  let bankAccount2: any;
  let invAccount1: any;
  let stockTest: any;

  before(async () => {
    const client = await getRawPgClient();
    const userRes1 = await client.query(
      `INSERT INTO users (id, email, name, password_hash, currency, created_at, updated_at)
       VALUES (gen_random_uuid(), 'cash-user-' || substr(gen_random_uuid()::text, 1, 8) || '@test.com', 'Cash User', 'hash', 'INR', NOW(), NOW())
       RETURNING id`
    );
    user1Id = userRes1.rows[0].id;

    const userRes2 = await client.query(
      `INSERT INTO users (id, email, name, password_hash, currency, created_at, updated_at)
       VALUES (gen_random_uuid(), 'other-user-' || substr(gen_random_uuid()::text, 1, 8) || '@test.com', 'Other User', 'hash', 'INR', NOW(), NOW())
       RETURNING id`
    );
    user2Id = userRes2.rows[0].id;

    // Create bank account for user 1 with ₹100,000 initial balance
    const bankRes1 = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'HDFC Bank', 'BANK', 'INR', 100000.00, NOW(), NOW())
       RETURNING *`,
      [user1Id]
    );
    bankAccount1 = bankRes1.rows[0];

    // Create bank account for user 2 with ₹50,000 balance
    const bankRes2 = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'Other Bank', 'BANK', 'INR', 50000.00, NOW(), NOW())
       RETURNING *`,
      [user2Id]
    );
    bankAccount2 = bankRes2.rows[0];

    // Create investment account for user 1
    invAccount1 = await InvestmentAccountsService.createAccount(user1Id, {
      name: 'Zerodha Main',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    // Create equity instrument
    stockTest = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'RIGHTS-CASH-' + Math.floor(Math.random() * 10000),
      name: 'Rights Cash Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // Buy initial 100 shares @ ₹500 = ₹50,000
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: invAccount1.id,
      instrumentId: stockTest.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });
  });

  it('1. Basic Cash Movement: Subscribing rights issue records OUT movement and deducts bank account', async () => {
    const client = await getRawPgClient();

    // Rights 1:2 @ ₹200. Entitlement = 50 shares. Subscribe = 50 shares. Cost = ₹10,000.
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      instrumentId: stockTest.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-01',
      recordDate: '2025-01-15',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 200,
      subscribedQuantity: 50,
      sourceAccountId: bankAccount1.id,
    });

    const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
    assert.equal(applyRes.corporateAction.status, 'APPLIED');
    assert.equal(applyRes.alreadyApplied, false);
    assert.ok(applyRes.cashMovements && applyRes.cashMovements.length === 1);

    const cm = applyRes.cashMovements[0];
    assert.equal(cm.direction, 'OUT');
    assert.equal(cm.movementType, 'INVESTMENT_BUY');
    assert.equal(new Decimal(cm.amount).eq(10000), true);
    assert.equal(cm.accountId, bankAccount1.id);

    // Verify bank account balance reduced from 100,000 to 90,000
    const bankRes = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    assert.equal(new Decimal(bankRes.rows[0].bal).eq(90000), true);

    // Verify holding updated: 100 + 50 = 150 shares
    const holding = await InvestmentHoldingsService.getHolding(user1Id, invAccount1.id, stockTest.id);
    assert.ok(holding);
    assert.equal(new Decimal(holding.quantity).eq(150), true);
    assert.equal(new Decimal(holding.investedAmount).eq(60000), true);

    // Verify getCorporateActionById returns cash movements
    const fetched = await CorporateActionsService.getCorporateActionById(user1Id, action.id);
    assert.ok(fetched);
    assert.ok(fetched.cashMovements && fetched.cashMovements.length === 1);
    assert.equal(fetched.cashMovements[0].direction, 'OUT');
    assert.equal(new Decimal(fetched.cashMovements[0].amount).eq(10000), true);
  });

  it('2. Zero Subscription: Subscribing 0 units creates NO cash movement and leaves balance unchanged', async () => {
    const client = await getRawPgClient();

    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    const balanceBefore = new Decimal(bankBefore.rows[0].bal);

    // Rights 1:10 @ ₹100. Entitlement = 15 shares. Subscribed = 0
    const actionZero = await CorporateActionsService.createCorporateAction(user1Id, {
      instrumentId: stockTest.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-15',
      recordDate: '2025-02-10',
      ratioNumerator: 1,
      ratioDenominator: 10,
      subscriptionPrice: 100,
      subscribedQuantity: 0,
      sourceAccountId: bankAccount1.id,
    });

    const applyRes = await CorporateActionsService.applyCorporateAction(user1Id, actionZero.id);
    assert.equal(applyRes.corporateAction.status, 'APPLIED');
    assert.equal(applyRes.cashMovements.length, 0);

    // Verify bank balance is unchanged
    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balanceBefore), true);
  });

  it('3. Insufficient Funds: Fails and rolls back atomically if source account lacks balance', async () => {
    const client = await getRawPgClient();

    // Create a bank account with only ₹500 balance
    const poorBankRes = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'Poor Bank', 'BANK', 'INR', 500.00, NOW(), NOW())
       RETURNING *`,
      [user1Id]
    );
    const poorBank = poorBankRes.rows[0];

    // Preview should fail validation due to insufficient funds
    const preview = await CorporateActionsService.previewCorporateAction(user1Id, {
      instrumentId: stockTest.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-03-01',
      recordDate: '2025-02-20',
      ratioNumerator: 1,
      ratioDenominator: 5,
      subscriptionPrice: 300,
      subscribedQuantity: 30, // 30 * 300 = ₹9,000 required > ₹500 available
      sourceAccountId: poorBank.id,
    });
    assert.equal(preview.isValid, false);
    assert.ok(preview.errors.some(e => e.includes('Insufficient balance')));

    // Attempting to create should throw error
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(user1Id, {
          instrumentId: stockTest.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-03-01',
          recordDate: '2025-02-20',
          ratioNumerator: 1,
          ratioDenominator: 5,
          subscriptionPrice: 300,
          subscribedQuantity: 30,
          sourceAccountId: poorBank.id,
        });
      },
      /Corporate action validation failed/
    );

    // Verify balance is completely untouched
    const checkBank = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [poorBank.id]);
    assert.equal(new Decimal(checkBank.rows[0].bal).eq(500), true);
  });

  it('4. Idempotency: Re-applying action does not re-deduct source account or create duplicate cash movements', async () => {
    const client = await getRawPgClient();

    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    const balanceBefore = new Decimal(bankBefore.rows[0].bal);

    // Rights 1:10 @ ₹150. Entitlement >= 10 shares. Subscribed = 10 shares. Cost = ₹1,500.
    const actionIdemp = await CorporateActionsService.createCorporateAction(user1Id, {
      instrumentId: stockTest.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-03-10',
      recordDate: '2025-03-05',
      ratioNumerator: 1,
      ratioDenominator: 10,
      subscriptionPrice: 150,
      subscribedQuantity: 10,
      sourceAccountId: bankAccount1.id,
    });

    const res1 = await CorporateActionsService.applyCorporateAction(user1Id, actionIdemp.id);
    assert.equal(res1.alreadyApplied, false);
    assert.equal(res1.cashMovements.length, 1);

    const bankAfterFirst = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    const balanceAfterFirst = new Decimal(bankAfterFirst.rows[0].bal);
    assert.equal(balanceAfterFirst.eq(balanceBefore.minus(1500)), true);

    // Count cash movements before re-apply
    const cmCount1 = await client.query(
      `SELECT count(*) FROM investment_cash_movements cm
       JOIN investment_transactions tx ON tx.id = cm.investment_transaction_id
       WHERE tx.corporate_action_id = $1`,
      [actionIdemp.id]
    );
    assert.equal(parseInt(cmCount1.rows[0].count, 10), 1);

    // Re-apply the corporate action
    const res2 = await CorporateActionsService.applyCorporateAction(user1Id, actionIdemp.id);
    assert.equal(res2.alreadyApplied, true);
    assert.equal(res2.cashMovements.length, 1);

    // Bank balance must remain identical
    const bankAfterSecond = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    assert.equal(new Decimal(bankAfterSecond.rows[0].bal).eq(balanceAfterFirst), true);

    // Cash movements count must remain 1 (no duplicate)
    const cmCount2 = await client.query(
      `SELECT count(*) FROM investment_cash_movements cm
       JOIN investment_transactions tx ON tx.id = cm.investment_transaction_id
       WHERE tx.corporate_action_id = $1`,
      [actionIdemp.id]
    );
    assert.equal(parseInt(cmCount2.rows[0].count, 10), 1);
  });

  it('5. User Isolation: Cannot use another user bank account as source account', async () => {
    // User 1 attempts to use User 2's bankAccount2
    const preview = await CorporateActionsService.previewCorporateAction(user1Id, {
      instrumentId: stockTest.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-04-01',
      recordDate: '2025-03-25',
      ratioNumerator: 1,
      ratioDenominator: 20,
      subscriptionPrice: 100,
      subscribedQuantity: 5,
      sourceAccountId: bankAccount2.id, // User 2's bank account!
    });
    assert.equal(preview.isValid, false);
    assert.ok(preview.errors.some(e => e.includes('Source bank/cash account not found or access denied')));

    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(user1Id, {
          instrumentId: stockTest.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-04-01',
          recordDate: '2025-03-25',
          ratioNumerator: 1,
          ratioDenominator: 20,
          subscriptionPrice: 100,
          subscribedQuantity: 5,
          sourceAccountId: bankAccount2.id,
        });
      },
      /Corporate action validation failed/
    );
  });

  it('6. Portfolio & Cash Conservation: Cash out matches transaction gross amount and holding invested amount increases identically', async () => {
    const client = await getRawPgClient();

    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    const balanceBefore = new Decimal(bankBefore.rows[0].bal);

    const holdingBefore = await InvestmentHoldingsService.getHolding(user1Id, invAccount1.id, stockTest.id);
    assert.ok(holdingBefore);
    const investedBefore = new Decimal(holdingBefore.investedAmount);
    const qtyBefore = new Decimal(holdingBefore.quantity);

    // Rights 1:4 @ ₹250. Subscribe 10 units = ₹2,500
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      instrumentId: stockTest.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-04-15',
      recordDate: '2025-04-10',
      ratioNumerator: 1,
      ratioDenominator: 4,
      subscriptionPrice: 250,
      subscribedQuantity: 10,
      sourceAccountId: bankAccount1.id,
    });

    const res = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
    assert.equal(res.corporateAction.status, 'APPLIED');
    assert.equal(res.cashMovements.length, 1);

    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAccount1.id]);
    const balanceAfter = new Decimal(bankAfter.rows[0].bal);

    const holdingAfter = await InvestmentHoldingsService.getHolding(user1Id, invAccount1.id, stockTest.id);
    assert.ok(holdingAfter);
    const investedAfter = new Decimal(holdingAfter.investedAmount);
    const qtyAfter = new Decimal(holdingAfter.quantity);

    const cashDeduction = balanceBefore.minus(balanceAfter);
    const investedIncrease = investedAfter.minus(investedBefore);
    const qtyIncrease = qtyAfter.minus(qtyBefore);

    assert.equal(cashDeduction.eq(2500), true);
    assert.equal(investedIncrease.eq(2500), true);
    assert.equal(qtyIncrease.eq(10), true);
    // Exact cash-to-invested conservation:
    assert.equal(cashDeduction.eq(investedIncrease), true);
  });
});

describe('Phase 10.2: Final Rights Issue Validation Hardening Suite', () => {
  let userHardId: string;
  let userHardIsoId: string;
  let client: any;
  let brokerAcc: any;
  let bankAcc: any;
  let isoBankAcc: any;
  let stockHard: any;

  before(async () => {
    client = await getRawPgClient();

    // Create Main Test User
    const resUser = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'hard-rights-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Hard Rights User', 'INR')
       RETURNING id`
    );
    userHardId = resUser.rows[0].id;

    // Create Iso User (for cross-user isolation test)
    const resIso = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'hard-iso-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Hard Iso User', 'INR')
       RETURNING id`
    );
    userHardIsoId = resIso.rows[0].id;

    // Brokerage account for User
    brokerAcc = await InvestmentAccountsService.createAccount(userHardId, {
      name: 'Hard Brokerage',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    // Bank account with ₹50,000 for User
    const bankRes = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'Hard Bank', 'BANK', 'INR', 50000.00, NOW(), NOW())
       RETURNING *`,
      [userHardId]
    );
    bankAcc = bankRes.rows[0];

    // Bank account for Iso User with ₹20,000
    const isoBankRes = await client.query(
      `INSERT INTO accounts (id, user_id, name, type, currency, current_balance, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, 'Iso Bank', 'BANK', 'INR', 20000.00, NOW(), NOW())
       RETURNING *`,
      [userHardIsoId]
    );
    isoBankAcc = isoBankRes.rows[0];

    // Instrument
    stockHard = await InvestmentInstrumentsService.createInstrument(userHardId, {
      symbol: 'HARDCORP-' + Math.floor(Math.random() * 10000),
      name: 'Hardening Corp Ltd',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
      metadata: { isListed: true },
    });

    // Initial BUY of 40 shares @ ₹500 = ₹20,000
    // With 1:2 ratio, Entitlement will be 20 shares.
    await InvestmentTransactionsService.createTransaction(userHardId, {
      investmentAccountId: brokerAcc.id,
      instrumentId: stockHard.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 40,
      price: 500,
      grossAmount: 20000,
      fees: 0,
      taxes: 0,
    });
  });

  it('Test A — Missing source account: Subscribing > 0 with null sourceAccountId is rejected with 0 mutations', async () => {
    // Entitlement = 20, Subscribe = 10, Issue price = ₹200, sourceAccountId = null
    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    const balBefore = new Decimal(bankBefore.rows[0].bal);

    const holdingBefore = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    const qtyBefore = new Decimal(holdingBefore.quantity);

    const txsBeforeCount = await client.query(
      `SELECT count(*) FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2`,
      [userHardId, stockHard.id]
    );
    const initialTxs = parseInt(txsBeforeCount.rows[0].count, 10);

    const cmBeforeCount = await client.query(
      `SELECT count(*) FROM investment_cash_movements WHERE user_id = $1`,
      [userHardId]
    );
    const initialCms = parseInt(cmBeforeCount.rows[0].count, 10);

    // Attempt creation without sourceAccountId
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userHardId, {
          instrumentId: stockHard.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-02-01',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 200,
          subscribedQuantity: 10,
          sourceAccountId: null as any,
        });
      },
      /Source account is required for paid Rights Issue subscription/
    );

    // Verify 0 investment transactions created
    const txsAfterCount = await client.query(
      `SELECT count(*) FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2`,
      [userHardId, stockHard.id]
    );
    assert.equal(parseInt(txsAfterCount.rows[0].count, 10), initialTxs);

    // Verify 0 cash movements created
    const cmAfterCount = await client.query(
      `SELECT count(*) FROM investment_cash_movements WHERE user_id = $1`,
      [userHardId]
    );
    assert.equal(parseInt(cmAfterCount.rows[0].count, 10), initialCms);

    // Verify 0 holding increase
    const holdingAfter = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    assert.equal(new Decimal(holdingAfter.quantity).eq(qtyBefore), true);

    // Verify 0 account balance change
    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore), true);

    // Verify 0 applied state (no applied corporate action exists for this action)
    const appliedList = await CorporateActionsService.getCorporateActions(userHardId, { status: 'APPLIED' });
    const appliedHard = appliedList.filter((a: any) => a.instrumentId === stockHard.id);
    assert.equal(appliedHard.length, 0);
  });

  it('Test B — Zero subscription without source account: Succeeds with 0 financial transactions', async () => {
    // Entitlement = 20, Subscribe = 0, Issue price = ₹200, sourceAccountId = null
    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    const balBefore = new Decimal(bankBefore.rows[0].bal);

    const holdingBefore = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    const qtyBefore = new Decimal(holdingBefore.quantity);

    const txsBeforeCount = await client.query(
      `SELECT count(*) FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2`,
      [userHardId, stockHard.id]
    );
    const initialTxs = parseInt(txsBeforeCount.rows[0].count, 10);

    const actionZero = await CorporateActionsService.createCorporateAction(userHardId, {
      instrumentId: stockHard.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-05',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 200,
      subscribedQuantity: 0,
      sourceAccountId: null as any,
    });
    assert.ok(actionZero);

    const applyRes = await CorporateActionsService.applyCorporateAction(userHardId, actionZero.id);
    assert.equal(applyRes.corporateAction.status, 'APPLIED');
    assert.equal(applyRes.cashMovements.length, 0);

    // Verify 0 new transactions
    const txsAfterCount = await client.query(
      `SELECT count(*) FROM investment_transactions WHERE user_id = $1 AND instrument_id = $2`,
      [userHardId, stockHard.id]
    );
    assert.equal(parseInt(txsAfterCount.rows[0].count, 10), initialTxs);

    // Verify balance untouched
    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore), true);

    // Verify holding quantity unchanged
    const holdingAfter = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    assert.equal(new Decimal(holdingAfter.quantity).eq(qtyBefore), true);
  });

  it('Test C — Zero subscription with zero price: Succeeds because no purchase occurs', async () => {
    // Entitlement = 20, Subscribe = 0, Issue price = 0, sourceAccountId = null
    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    const balBefore = new Decimal(bankBefore.rows[0].bal);

    const actionZeroPrice = await CorporateActionsService.createCorporateAction(userHardId, {
      instrumentId: stockHard.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-08',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 0,
      subscribedQuantity: 0,
      sourceAccountId: null as any,
    });
    assert.ok(actionZeroPrice);

    const applyRes = await CorporateActionsService.applyCorporateAction(userHardId, actionZeroPrice.id);
    assert.equal(applyRes.corporateAction.status, 'APPLIED');
    assert.equal(applyRes.cashMovements.length, 0);

    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore), true);
  });

  it('Test D — Zero subscription price with paid subscription: Rejected with no financial mutation', async () => {
    // Subscribe = 10, Price = ₹0
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userHardId, {
          instrumentId: stockHard.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-02-10',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 0,
          subscribedQuantity: 10,
          sourceAccountId: bankAcc.id,
        });
      },
      /Subscription price must be greater than 0/
    );
  });

  it('Test E — Negative subscription price: Rejected with no financial mutation', async () => {
    // Subscribe = 10, Price = -₹100
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userHardId, {
          instrumentId: stockHard.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-02-12',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: -100,
          subscribedQuantity: 10,
          sourceAccountId: bankAcc.id,
        });
      },
      /Subscription price cannot be negative/
    );
  });

  it('Test F — Valid paid subscription regression: 50,000 balance, subscribe 15 @ 200 => -3000 cash, 47,000 balance, +15 shares', async () => {
    // Reset bank account balance to ₹50,000
    await client.query(`UPDATE accounts SET current_balance = 50000.00 WHERE id = $1`, [bankAcc.id]);

    const holdingBefore = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    const qtyBefore = new Decimal(holdingBefore.quantity);

    // Entitlement = 20, Subscribe = 15, Issue price = ₹200. Cost = ₹3,000
    const actionPaid = await CorporateActionsService.createCorporateAction(userHardId, {
      instrumentId: stockHard.id,
      actionType: 'RIGHTS_ISSUE',
      effectiveDate: '2025-02-15',
      ratioNumerator: 1,
      ratioDenominator: 2,
      subscriptionPrice: 200,
      subscribedQuantity: 15,
      sourceAccountId: bankAcc.id,
    });

    const res = await CorporateActionsService.applyCorporateAction(userHardId, actionPaid.id);
    assert.equal(res.corporateAction.status, 'APPLIED');
    assert.equal(res.cashMovements.length, 1);

    const cm = res.cashMovements[0];
    assert.equal(cm.direction, 'OUT');
    assert.equal(new Decimal(cm.amount).eq(3000), true);

    // Ending balance = ₹47,000
    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(47000), true);

    // New shares = 15
    const holdingAfter = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    assert.equal(new Decimal(holdingAfter.quantity).eq(qtyBefore.plus(15)), true);
  });

  it('Test G — Idempotency regression: Executing applied action twice yields 0 additional shares and 0 additional cash', async () => {
    const list = await CorporateActionsService.getCorporateActions(userHardId, { status: 'APPLIED' });
    const appliedAction = list.find((a: any) => new Decimal(a.subscriptionPrice || '0').gt(0) && a.instrumentId === stockHard.id);
    assert.ok(appliedAction);

    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    const balBefore = new Decimal(bankBefore.rows[0].bal);

    const holdingBefore = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    const qtyBefore = new Decimal(holdingBefore.quantity);

    // Second execution
    const reapply = await CorporateActionsService.applyCorporateAction(userHardId, appliedAction.id);
    assert.equal(reapply.alreadyApplied, true);

    // Verify balance unchanged
    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore), true);

    // Verify holding quantity unchanged
    const holdingAfter = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    assert.equal(new Decimal(holdingAfter.quantity).eq(qtyBefore), true);
  });

  it('Test H — Insufficient funds regression: Balance 2000, cost 4000 is rejected with 0 mutations', async () => {
    // Set bank balance to ₹2,000
    await client.query(`UPDATE accounts SET current_balance = 2000.00 WHERE id = $1`, [bankAcc.id]);

    const bankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    const balBefore = new Decimal(bankBefore.rows[0].bal);

    const holdingBefore = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    const qtyBefore = new Decimal(holdingBefore.quantity);

    // Subscribe 20 @ 200 = ₹4,000 > ₹2,000 balance
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userHardId, {
          instrumentId: stockHard.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-02-20',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 200,
          subscribedQuantity: 20,
          sourceAccountId: bankAcc.id,
        });
      },
      /Insufficient balance in source account/
    );

    // Verify balance unchanged
    const bankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [bankAcc.id]);
    assert.equal(new Decimal(bankAfter.rows[0].bal).eq(balBefore), true);

    // Verify holding unchanged
    const holdingAfter = await InvestmentHoldingsService.getHolding(userHardId, brokerAcc.id, stockHard.id);
    assert.equal(new Decimal(holdingAfter.quantity).eq(qtyBefore), true);
  });

  it('Test I — Cross-user source account regression: User cannot use another user bank account', async () => {
    const isoBankBefore = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [isoBankAcc.id]);
    const isoBalBefore = new Decimal(isoBankBefore.rows[0].bal);

    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(userHardId, {
          instrumentId: stockHard.id,
          actionType: 'RIGHTS_ISSUE',
          effectiveDate: '2025-02-25',
          ratioNumerator: 1,
          ratioDenominator: 2,
          subscriptionPrice: 200,
          subscribedQuantity: 10,
          sourceAccountId: isoBankAcc.id, // User Iso's bank account!
        });
      },
      /Source bank\/cash account not found or access denied/
    );

    // Verify Iso user balance unchanged
    const isoBankAfter = await client.query(`SELECT current_balance::text as bal FROM accounts WHERE id = $1`, [isoBankAcc.id]);
    assert.equal(new Decimal(isoBankAfter.rows[0].bal).eq(isoBalBefore), true);
  });
});



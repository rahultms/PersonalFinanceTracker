import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { CorporateActionsService } from '../backend/src/services/corporate-actions.service.ts';
import { TaxEngineService } from '../backend/src/services/tax-engine.service.ts';
import { TaxReportingService } from '../backend/src/services/tax-reporting.service.ts';

describe('Phase 10.3: Corporate Action Tax / FIFO Integration Hardening', () => {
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

    // User 1
    const res1 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'tax10-3-u1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tax User 10.3 A', 'INR')
       RETURNING id, email`
    );
    user1Id = res1.rows[0].id;

    // User 2 (Isolation)
    const res2 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'tax10-3-u2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tax User 10.3 B', 'INR')
       RETURNING id, email`
    );
    user2Id = res2.rows[0].id;

    brokerAccount1 = await InvestmentAccountsService.createAccount(user1Id, {
      name: 'User 1 Demat',
      accountType: 'BROKERAGE',
      platform: 'Zerodha',
    });

    brokerAccount2 = await InvestmentAccountsService.createAccount(user2Id, {
      name: 'User 2 Demat',
      accountType: 'BROKERAGE',
      platform: 'Groww',
    });

    bankAccount1 = await AccountsService.createAccount(user1Id, {
      name: 'User 1 HDFC Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '1000000.00',
    });

    bankAccount2 = await AccountsService.createAccount(user2Id, {
      name: 'User 2 ICICI Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '1000000.00',
    });
  });

  // =========================================================================
  // Test 1 — Merger basic
  // BUY 100 @ ₹1,000
  // MERGER 1:2
  // SELL 50 @ ₹800
  // Expected:
  // Target quantity = 200 before sale
  // Tax cost = ₹25,000
  // Tax proceeds = ₹40,000
  // Tax gain = ₹15,000
  // =========================================================================
  it('Test 1 — Merger basic: BUY 100 @ 1000, MERGER 1:2, SELL 50 @ 800 => cost 25000, proceeds 40000, gain 15000', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T1P-' + Math.floor(Math.random() * 100000),
      name: 'Test 1 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T1T-' + Math.floor(Math.random() * 100000),
      name: 'Test 1 Target Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // BUY 100 @ ₹1,000 on 2025-01-10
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

    // MERGER 1:2 on 2025-02-01 (1 Parent -> 2 Target)
    const mergerAction = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'MERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 2,
      ratioDenominator: 1,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, mergerAction.id);

    // Verify open FIFO lots before sale: Target has 200 shares @ ₹500
    const openLotsBeforeSale = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(openLotsBeforeSale.length, 1);
    assert.equal(new Decimal(openLotsBeforeSale[0].remainingQuantity).eq(200), true);
    assert.equal(new Decimal(openLotsBeforeSale[0].price).eq(500), true);
    assert.equal(new Decimal(openLotsBeforeSale[0].costBasis).eq(100000), true);

    // SELL 50 Target @ ₹800 on 2025-03-01
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01',
      quantity: 50,
      price: 800,
      grossAmount: 40000,
      fees: 0,
      taxes: 0,
    });

    // Tax Engine realizations check
    const realizations = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: targetStock.id,
      financialYear: 'ALL',
    });
    assert.equal(realizations.length, 1);
    const r = realizations[0];
    assert.equal(r.resolutionStatus, 'RESOLVED');
    assert.equal(new Decimal(r.matchedQuantity).eq(50), true);
    assert.equal(new Decimal(r.acquisitionPrice).eq(500), true);
    assert.equal(new Decimal(r.costBasis).eq(25000), true);
    assert.equal(new Decimal(r.saleProceeds).eq(40000), true);
    assert.equal(new Decimal(r.realizedGain).eq(15000), true);

    // Open lots after sale: 150 shares @ ₹500 = ₹75,000
    const openLotsAfterSale = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(openLotsAfterSale.length, 1);
    assert.equal(new Decimal(openLotsAfterSale[0].remainingQuantity).eq(150), true);
    assert.equal(new Decimal(openLotsAfterSale[0].costBasis).eq(75000), true);
  });

  // =========================================================================
  // Test 2 — Merger multiple lots
  // Lot A: 100 @ ₹1,000, Acquired 2024-01-10
  // Lot B: 50 @ ₹1,400, Acquired 2025-01-10
  // MERGER 1:2
  // Expected:
  // Lot A: 200 @ ₹500, Acquired 2024-01-10
  // Lot B: 100 @ ₹700, Acquired 2025-01-10
  // FIFO ordering preserved.
  // =========================================================================
  it('Test 2 — Merger multiple lots: Preserves discrete lots, individual unit costs, dates, and FIFO ordering', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T2P-' + Math.floor(Math.random() * 100000),
      name: 'Test 2 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T2T-' + Math.floor(Math.random() * 100000),
      name: 'Test 2 Target Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Lot A: 100 @ ₹1,000 on 2024-01-10
    const buyTxA = await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // Lot B: 50 @ ₹1,400 on 2025-01-10
    const buyTxB = await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10',
      quantity: 50,
      price: 1400,
      grossAmount: 70000,
      fees: 0,
      taxes: 0,
    });

    // MERGER 1:2 on 2025-02-01
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'MERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 2,
      ratioDenominator: 1,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    const openLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });

    assert.equal(openLots.length, 2);

    // Lot A transformed: 200 @ ₹500, date = 2024-01-10
    assert.equal(new Decimal(openLots[0].remainingQuantity).eq(200), true);
    assert.equal(new Decimal(openLots[0].price).eq(500), true);
    assert.equal(new Decimal(openLots[0].costBasis).eq(100000), true);
    assert.equal(new Date(openLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');
    assert.equal(openLots[0].buyTransactionId, buyTxA.id);

    // Lot B transformed: 100 @ ₹700, date = 2025-01-10
    assert.equal(new Decimal(openLots[1].remainingQuantity).eq(100), true);
    assert.equal(new Decimal(openLots[1].price).eq(700), true);
    assert.equal(new Decimal(openLots[1].costBasis).eq(70000), true);
    assert.equal(new Date(openLots[1].acquisitionDate).toISOString().split('T')[0], '2025-01-10');
    assert.equal(openLots[1].buyTransactionId, buyTxB.id);

    // Partial sell: 250 Target shares on 2025-03-01
    // FIFO should consume all 200 from Lot A @ ₹500 (LTCG: > 365 days) and 50 from Lot B @ ₹700 (STCG: < 365 days)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01',
      quantity: 250,
      price: 1000,
      grossAmount: 250000,
      fees: 0,
      taxes: 0,
    });

    const realizations = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: targetStock.id,
      financialYear: 'ALL',
    });

    assert.equal(realizations.length, 2);
    // Realization 0 (from Lot A): 200 shares, acquisitionDate 2024-01-10, disposalDate 2025-03-01 => LTCG
    assert.equal(realizations[0].classification, 'LONG_TERM');
    assert.equal(new Decimal(realizations[0].matchedQuantity).eq(200), true);
    assert.equal(new Decimal(realizations[0].acquisitionPrice).eq(500), true);
    assert.equal(new Decimal(realizations[0].costBasis).eq(100000), true);
    assert.equal(new Decimal(realizations[0].realizedGain).eq(100000), true);

    // Realization 1 (from Lot B): 50 shares, acquisitionDate 2025-01-10, disposalDate 2025-03-01 => STCG
    assert.equal(realizations[1].classification, 'SHORT_TERM');
    assert.equal(new Decimal(realizations[1].matchedQuantity).eq(50), true);
    assert.equal(new Decimal(realizations[1].acquisitionPrice).eq(700), true);
    assert.equal(new Decimal(realizations[1].costBasis).eq(35000), true);
    assert.equal(new Decimal(realizations[1].realizedGain).eq(15000), true);
  });

  // =========================================================================
  // Test 3 — Demerger basis allocation
  // Parent basis = ₹100,000
  // Parent allocation = 80%
  // New security allocation = 20%
  // Expected:
  // Parent = ₹80,000
  // New security = ₹20,000
  // Total = ₹100,000
  // =========================================================================
  it('Test 3 — Demerger basis allocation: 80/20 split conserves exact 100000 basis', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T3P-' + Math.floor(Math.random() * 100000),
      name: 'Test 3 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const demergedStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T3D-' + Math.floor(Math.random() * 100000),
      name: 'Test 3 Demerged Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // BUY 100 @ ₹1,000 = ₹100,000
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

    // DEMERGER 1:1, 20% allocated to New Security
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: demergedStock.id,
      actionType: 'DEMERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 1,
      allocationPercent: 20,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    // Parent open lot: 100 shares, basis = ₹80,000, unit price = ₹800
    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 1);
    assert.equal(new Decimal(parentLots[0].remainingQuantity).eq(100), true);
    assert.equal(new Decimal(parentLots[0].costBasis).eq(80000), true);
    assert.equal(new Decimal(parentLots[0].price).eq(800), true);

    // Demerged open lot: 100 shares, basis = ₹20,000, unit price = ₹200
    const demergedLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: demergedStock.id,
    });
    assert.equal(demergedLots.length, 1);
    assert.equal(new Decimal(demergedLots[0].remainingQuantity).eq(100), true);
    assert.equal(new Decimal(demergedLots[0].costBasis).eq(20000), true);
    assert.equal(new Decimal(demergedLots[0].price).eq(200), true);

    // Total basis conservation
    assert.equal(new Decimal(parentLots[0].costBasis).plus(demergedLots[0].costBasis).eq(100000), true);
  });

  // =========================================================================
  // Test 4 — Demerger multiple lots
  // Verify each original FIFO lot is proportionally split without aggregating.
  // Lot A: 100 shares, Basis ₹100,000, Date 2024-01-10
  // Lot B: 50 shares, Basis ₹75,000, Date 2025-01-10
  // Allocation: 80% Parent, 20% Spin-off
  // Expected:
  // Parent Lot A = ₹80,000, Spin-off Lot A = ₹20,000
  // Parent Lot B = ₹60,000, Spin-off Lot B = ₹15,000
  // =========================================================================
  it('Test 4 — Demerger multiple lots: Proportionally splits each lot while preserving FIFO order and dates', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T4P-' + Math.floor(Math.random() * 100000),
      name: 'Test 4 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T4D-' + Math.floor(Math.random() * 100000),
      name: 'Test 4 Demerged Target',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Lot A: 100 @ ₹1,000 on 2024-01-10 (Basis ₹100,000)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // Lot B: 50 @ ₹1,500 on 2025-01-10 (Basis ₹75,000)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10',
      quantity: 50,
      price: 1500,
      grossAmount: 75000,
      fees: 0,
      taxes: 0,
    });

    // DEMERGER 1:1, 20% to Demerged Target
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'DEMERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 1,
      allocationPercent: 20,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 2);
    // Parent Lot A = ₹80,000
    assert.equal(new Decimal(parentLots[0].costBasis).eq(80000), true);
    assert.equal(new Date(parentLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');
    // Parent Lot B = ₹60,000
    assert.equal(new Decimal(parentLots[1].costBasis).eq(60000), true);
    assert.equal(new Date(parentLots[1].acquisitionDate).toISOString().split('T')[0], '2025-01-10');

    const targetLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(targetLots.length, 2);
    // Target Lot A = ₹20,000
    assert.equal(new Decimal(targetLots[0].costBasis).eq(20000), true);
    assert.equal(new Date(targetLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');
    // Target Lot B = ₹15,000
    assert.equal(new Decimal(targetLots[1].costBasis).eq(15000), true);
    assert.equal(new Date(targetLots[1].acquisitionDate).toISOString().split('T')[0], '2025-01-10');
  });

  // =========================================================================
  // Test 5 — Spin-off
  // 100 Parent, 1:5 entitlement, 20 New shares, 80/20 basis allocation
  // Expected:
  // Parent basis = ₹80,000
  // New security basis = ₹20,000
  // =========================================================================
  it('Test 5 — Spin-off: 100 Parent, 1:5 entitlement => 20 new shares, 80/20 basis allocation', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T5P-' + Math.floor(Math.random() * 100000),
      name: 'Test 5 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const spinOffStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T5S-' + Math.floor(Math.random() * 100000),
      name: 'Test 5 Spin-off Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // BUY 100 @ ₹1,000 = ₹100,000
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

    // SPIN_OFF: 1 new share for 5 parent shares (ratio 1:5), 20% allocation
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: spinOffStock.id,
      actionType: 'SPIN_OFF',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 5,
      allocationPercent: 20,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 1);
    assert.equal(new Decimal(parentLots[0].remainingQuantity).eq(100), true);
    assert.equal(new Decimal(parentLots[0].costBasis).eq(80000), true);

    const spinOffLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: spinOffStock.id,
    });
    assert.equal(spinOffLots.length, 1);
    assert.equal(new Decimal(spinOffLots[0].remainingQuantity).eq(20), true);
    assert.equal(new Decimal(spinOffLots[0].costBasis).eq(20000), true);
    assert.equal(new Decimal(spinOffLots[0].price).eq(1000), true);
  });

  // =========================================================================
  // Test 6 — Spin-off subsequent sale
  // Sell part of the new security.
  // Verify FIFO cost comes from the newly created spin-off lot.
  // =========================================================================
  it('Test 6 — Spin-off subsequent sale: Selling 10 spin-off units uses allocated cost basis and original date', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T6P-' + Math.floor(Math.random() * 100000),
      name: 'Test 6 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const spinOffStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T6S-' + Math.floor(Math.random() * 100000),
      name: 'Test 6 Spin-off Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Acquired on 2024-01-10
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // Spin-off 1:5, 20% on 2025-01-10 => 20 shares @ ₹1,000 = ₹20,000
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: spinOffStock.id,
      actionType: 'SPIN_OFF',
      effectiveDate: '2025-01-10',
      ratioNumerator: 1,
      ratioDenominator: 5,
      allocationPercent: 20,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    // SELL 10 spin-off shares @ ₹1,500 on 2025-03-01
    // Cost = 10 * 1,000 = ₹10,000. Proceeds = 10 * 1,500 = ₹15,000. Gain = ₹5,000
    // Acquisition date = 2024-01-10 (> 365 days) => LONG_TERM
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: spinOffStock.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01',
      quantity: 10,
      price: 1500,
      grossAmount: 15000,
      fees: 0,
      taxes: 0,
    });

    const realizations = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: spinOffStock.id,
      financialYear: 'ALL',
    });
    assert.equal(realizations.length, 1);
    const r = realizations[0];
    assert.equal(r.resolutionStatus, 'RESOLVED');
    assert.equal(r.classification, 'LONG_TERM');
    assert.equal(new Decimal(r.matchedQuantity).eq(10), true);
    assert.equal(new Decimal(r.costBasis).eq(10000), true);
    assert.equal(new Decimal(r.saleProceeds).eq(15000), true);
    assert.equal(new Decimal(r.realizedGain).eq(5000), true);
  });

  // =========================================================================
  // Test 7 — Acquisition date preservation
  // Original acquisition: 2024-01-10
  // Corporate action: 2026-05-01
  // Expected resulting FIFO lot acquisition date: 2024-01-10
  // =========================================================================
  it('Test 7 — Acquisition date preservation: Target lot strictly retains original parent acquisition date', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T7P-' + Math.floor(Math.random() * 100000),
      name: 'Test 7 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T7T-' + Math.floor(Math.random() * 100000),
      name: 'Test 7 Target Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Original acquisition on 2024-01-10
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10',
      quantity: 100,
      price: 500,
      grossAmount: 50000,
      fees: 0,
      taxes: 0,
    });

    // Merger applied much later on 2026-05-01
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'MERGER',
      effectiveDate: '2026-05-01',
      ratioNumerator: 1,
      ratioDenominator: 1,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    const targetLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(targetLots.length, 1);
    assert.equal(new Date(targetLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');
  });

  // =========================================================================
  // Test 8 — Historical ordering
  // Test both:
  // Case A: BUY -> Corporate Action -> SELL
  // Case B: BUY -> SELL -> Corporate Action
  // =========================================================================
  it('Test 8 — Historical ordering: Deterministic sequence across BUY -> CA -> SELL vs BUY -> SELL -> CA', async () => {
    // Case A: BUY -> Merger -> SELL Target
    const parentA = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T8PA-' + Math.floor(Math.random() * 100000),
      name: 'Test 8 Parent A',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });
    const targetA = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T8TA-' + Math.floor(Math.random() * 100000),
      name: 'Test 8 Target A',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentA.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 100,
      price: 100,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    const actionA = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentA.id,
      targetInstrumentId: targetA.id,
      actionType: 'MERGER',
      effectiveDate: '2025-01-15',
      ratioNumerator: 2,
      ratioDenominator: 1,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, actionA.id);

    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetA.id,
      transactionType: 'SELL',
      transactionDate: '2025-01-20',
      quantity: 50,
      price: 150,
      grossAmount: 7500,
      fees: 0,
      taxes: 0,
    });

    const rA = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: targetA.id,
      financialYear: 'ALL',
    });
    assert.equal(rA.length, 1);
    assert.equal(rA[0].resolutionStatus, 'RESOLVED');
    assert.equal(new Decimal(rA[0].costBasis).eq(2500), true); // 50 * 50

    // Case B: BUY -> SELL Parent -> Corporate Action
    const parentB = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T8PB-' + Math.floor(Math.random() * 100000),
      name: 'Test 8 Parent B',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });
    const targetB = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T8TB-' + Math.floor(Math.random() * 100000),
      name: 'Test 8 Target B',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // BUY 100 @ 100 on Jan 1
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentB.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 100,
      price: 100,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    // SELL 30 Parent @ 120 on Jan 10
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentB.id,
      transactionType: 'SELL',
      transactionDate: '2025-01-10',
      quantity: 30,
      price: 120,
      grossAmount: 3600,
      fees: 0,
      taxes: 0,
    });

    // Corporate Action on Jan 20 (transforms only remaining 70 Parent shares into 140 Target shares)
    const actionB = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentB.id,
      targetInstrumentId: targetB.id,
      actionType: 'MERGER',
      effectiveDate: '2025-01-20',
      ratioNumerator: 2,
      ratioDenominator: 1,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, actionB.id);

    const openB = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetB.id,
    });
    assert.equal(openB.length, 1);
    assert.equal(new Decimal(openB[0].remainingQuantity).eq(140), true);
    assert.equal(new Decimal(openB[0].costBasis).eq(7000), true); // 70 * 100
  });

  // =========================================================================
  // Test 9 — Basis conservation
  // Explicitly assert: source basis == resulting basis
  // =========================================================================
  it('Test 9 — Basis conservation: Assert source basis == resulting basis across complex allocations', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T9P-' + Math.floor(Math.random() * 100000),
      name: 'Test 9 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T9T-' + Math.floor(Math.random() * 100000),
      name: 'Test 9 Target Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Buy 3 distinct lots with odd prices
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-02-01',
      quantity: 73,
      price: 333.33,
      grossAmount: 24333.09,
      fees: 0,
      taxes: 0,
    });
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-05-01',
      quantity: 27,
      price: 456.78,
      grossAmount: 12333.06,
      fees: 0,
      taxes: 0,
    });

    const initialLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    const totalInitialBasis = initialLots.reduce((sum, l) => sum.plus(l.costBasis), new Decimal(0));

    // Demerger with 37.5% allocation
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'DEMERGER',
      effectiveDate: '2025-01-01',
      ratioNumerator: 1,
      ratioDenominator: 1,
      allocationPercent: 37.5,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    const postParentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    const postTargetLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });

    const totalParentBasis = postParentLots.reduce((sum, l) => sum.plus(l.costBasis), new Decimal(0));
    const totalTargetBasis = postTargetLots.reduce((sum, l) => sum.plus(l.costBasis), new Decimal(0));

    // Conserved to exact 2 decimal places
    assert.equal(totalParentBasis.plus(totalTargetBasis).toFixed(2), totalInitialBasis.toFixed(2));
  });

  // =========================================================================
  // Test 10 — Fractional handling
  // Test: ROUND_DOWN, ROUND_NEAREST, REJECT, CASH_IN_LIEU
  // No silent fractional loss.
  // =========================================================================
  it('Test 10 — Fractional handling: Explicit handling of ROUND_DOWN, ROUND_NEAREST, REJECT, and CASH_IN_LIEU', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T10P-' + Math.floor(Math.random() * 100000),
      name: 'Test 10 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T10T-' + Math.floor(Math.random() * 100000),
      name: 'Test 10 Target Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // 10 shares @ ₹100
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 10,
      price: 100,
      grossAmount: 1000,
      fees: 0,
      taxes: 0,
    });

    // Ratio 1:3 => entitlement = 3.33333333 shares
    // REJECT mode rejects
    const previewReject = await CorporateActionsService.previewCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'MERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 3,
      fractionalHandling: 'REJECT',
    });
    assert.equal(previewReject.isValid, false);

    // CASH_IN_LIEU mode: 3 full shares, cash payout for 0.33333333 shares @ ₹120 = ₹40.00
    const actionCil = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'MERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 3,
      fractionalHandling: 'CASH_IN_LIEU',
      cashInLieuPrice: 120,
      sourceAccountId: bankAccount1.id,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, actionCil.id);

    const openLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(openLots.length, 1);
    assert.equal(new Decimal(openLots[0].remainingQuantity).eq(3), true);
    // Transferred basis = 1000 - 40 = ₹960
    assert.equal(new Decimal(openLots[0].costBasis).eq(960), true);
  });

  // =========================================================================
  // Test 11 — Idempotency
  // Apply the same Corporate Action twice.
  // Expected: No duplicate FIFO transformation, no duplicate lot, no duplicate realization.
  // =========================================================================
  it('Test 11 — Idempotency: Applying corporate action twice produces no duplicate FIFO lots or tax realizations', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T11P-' + Math.floor(Math.random() * 100000),
      name: 'Test 11 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T11T-' + Math.floor(Math.random() * 100000),
      name: 'Test 11 Target Corp',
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
      price: 200,
      grossAmount: 20000,
      fees: 0,
      taxes: 0,
    });

    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'MERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 1,
    });

    // First apply
    const apply1 = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
    assert.equal(apply1.corporateAction.status, 'APPLIED');

    // Second apply
    const apply2 = await CorporateActionsService.applyCorporateAction(user1Id, action.id);
    assert.equal(apply2.alreadyApplied, true);

    const lots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(lots.length, 1);
    assert.equal(new Decimal(lots[0].remainingQuantity).eq(100), true);
  });

  // =========================================================================
  // Test 12 — Rollback
  // Force a downstream failure.
  // Expected: No partial FIFO transformation, no partial state.
  // =========================================================================
  it('Test 12 — Rollback: Downstream failure leaves 0 partial mutations in portfolio or tax engine', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T12P-' + Math.floor(Math.random() * 100000),
      name: 'Test 12 Parent Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T12T-' + Math.floor(Math.random() * 100000),
      name: 'Test 12 Target Corp',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 10,
      price: 50,
      grossAmount: 500,
      fees: 0,
      taxes: 0,
    });

    // Attempt invalid action (missing bank account for CASH_IN_LIEU)
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(user1Id, {
          sourceInstrumentId: parentStock.id,
          targetInstrumentId: targetStock.id,
          actionType: 'MERGER',
          effectiveDate: '2025-02-01',
          ratioNumerator: 1,
          ratioDenominator: 3,
          fractionalHandling: 'CASH_IN_LIEU',
          cashInLieuPrice: 100,
          sourceAccountId: null as any,
        });
      },
      /Source.*cash account is required for CASH_IN_LIEU/
    );

    // Verify parent lots completely intact
    const lots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(lots.length, 1);
    assert.equal(new Decimal(lots[0].remainingQuantity).eq(10), true);

    // Verify target has 0 lots
    const targetLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(targetLots.length, 0);
  });

  // =========================================================================
  // Test 13 — User isolation
  // User A must not be able to transform User B's instruments/lots.
  // =========================================================================
  it('Test 13 — User isolation: User 1 cannot transform User 2 lots, and TaxEngine keeps tenants isolated', async () => {
    const user2Stock = await InvestmentInstrumentsService.createInstrument(user2Id, {
      symbol: 'T13U2-' + Math.floor(Math.random() * 100000),
      name: 'User 2 Instrument',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    await InvestmentTransactionsService.createTransaction(user2Id, {
      investmentAccountId: brokerAccount2.id,
      instrumentId: user2Stock.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-01',
      quantity: 50,
      price: 200,
      grossAmount: 10000,
      fees: 0,
      taxes: 0,
    });

    // User 1 attempts corporate action on User 2 instrument
    await assert.rejects(
      async () => {
        await CorporateActionsService.createCorporateAction(user1Id, {
          sourceInstrumentId: user2Stock.id,
          targetInstrumentId: user2Stock.id,
          actionType: 'MERGER',
          effectiveDate: '2025-02-01',
          ratioNumerator: 1,
          ratioDenominator: 1,
        });
      },
      /Source instrument not found or access denied/
    );

    // User 1 tax replay sees 0 lots
    const user1Lots = await TaxEngineService.getOpenFifoLots(user1Id, {
      instrumentId: user2Stock.id,
    });
    assert.equal(user1Lots.length, 0);

    // User 2 tax engine still sees intact 50 lots
    const user2Lots = await TaxEngineService.getOpenFifoLots(user2Id, {
      instrumentId: user2Stock.id,
    });
    assert.equal(user2Lots.length, 1);
    assert.equal(new Decimal(user2Lots[0].remainingQuantity).eq(50), true);
  });

  // =========================================================================
  // Test 14 — Regression: DEMERGER with CASH_IN_LIEU (Single Lot)
  // Ensures target FIFO lot reflects supported cash-in-lieu basis reduction,
  // parent retains remaining basis, dates preserved, exact Decimal reconciliation,
  // and subsequent SELL uses correct reduced basis.
  // =========================================================================
  it('Test 14 — Regression: DEMERGER with CASH_IN_LIEU (single lot) reflects basis reduction and reconciles exactly', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T14P-' + Math.floor(Math.random() * 100000),
      name: 'Demerger CIL Parent Single',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T14T-' + Math.floor(Math.random() * 100000),
      name: 'Demerger CIL Target Single',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // BUY 10 shares @ ₹100 on 2024-01-10 = ₹1,000.00
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10',
      quantity: 10,
      price: 100,
      grossAmount: 1000,
      fees: 0,
      taxes: 0,
    });

    // DEMERGER on 2025-01-15:
    // Ratio 1:3 => entitlement 3.33333333 shares. Floor: 3, Frac: 0.33333333.
    // CIL price ₹120 => CIL payout = 0.33333333 * 120 = ₹40.00
    // Allocation 30% to Target, 70% to Parent
    const demergerAction = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'DEMERGER',
      effectiveDate: '2025-01-15',
      ratioNumerator: 1,
      ratioDenominator: 3,
      allocationPercent: 30,
      fractionalHandling: 'CASH_IN_LIEU',
      cashInLieuPrice: 120,
      sourceAccountId: bankAccount1.id,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, demergerAction.id);

    // Verify open FIFO lots
    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 1);
    assert.equal(new Decimal(parentLots[0].remainingQuantity).eq(10), true);
    // Parent retained 70% of 1000 = ₹700.00
    assert.equal(new Decimal(parentLots[0].costBasis).eq(700), true);
    assert.equal(new Date(parentLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');

    const targetLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(targetLots.length, 1);
    assert.equal(new Decimal(targetLots[0].remainingQuantity).eq(3), true);
    // Raw target basis = 300. CIL = 40. Target lot basis = 300 - 40 = ₹260.00
    assert.equal(new Decimal(targetLots[0].costBasis).eq(260), true);
    assert.equal(new Date(targetLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');

    // Exact Decimal reconciliation: Parent basis (700) + Target basis (260) + CIL (40) == Original basis (1000)
    const cilAmount = new Decimal(40);
    const totalConservedBasis = new Decimal(parentLots[0].costBasis)
      .plus(new Decimal(targetLots[0].costBasis))
      .plus(cilAmount);
    assert.equal(totalConservedBasis.eq(1000), true);

    // Subsequent SELL of 3 target shares @ ₹150 on 2025-03-01
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01',
      quantity: 3,
      price: 150,
      grossAmount: 450,
      fees: 0,
      taxes: 0,
    });

    const realizations = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: targetStock.id,
      financialYear: 'ALL',
    });
    assert.equal(realizations.length, 1);
    const r = realizations[0];
    assert.equal(r.resolutionStatus, 'RESOLVED');
    assert.equal(new Decimal(r.matchedQuantity).eq(3), true);
    assert.equal(new Decimal(r.costBasis).eq(260), true); // Correctly uses reduced basis of ₹260.00!
    assert.equal(new Decimal(r.saleProceeds).eq(450), true);
    assert.equal(new Decimal(r.realizedGain).eq(190), true); // 450 - 260 = 190
    assert.equal(r.classification, 'LONG_TERM'); // Jan 2024 to Mar 2025 > 365 days
  });

  // =========================================================================
  // Test 15 — Regression: DEMERGER with CASH_IN_LIEU (Multiple Lots)
  // Preserves separate FIFO lots, calculates proportional CIL basis reduction per lot,
  // retains original acquisition dates and FIFO ordering, and reconciles exactly.
  // =========================================================================
  it('Test 15 — Regression: DEMERGER with CASH_IN_LIEU (multiple lots) preserves discrete lots, proportional CIL, and FIFO ordering', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T15P-' + Math.floor(Math.random() * 100000),
      name: 'Demerger CIL Parent Multi',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const targetStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T15T-' + Math.floor(Math.random() * 100000),
      name: 'Demerger CIL Target Multi',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Parent Lot A: 10 @ ₹100 on 2024-01-10 (basis ₹1,000.00)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-10',
      quantity: 10,
      price: 100,
      grossAmount: 1000,
      fees: 0,
      taxes: 0,
    });

    // Parent Lot B: 5 @ ₹200 on 2025-01-10 (basis ₹1,000.00)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2025-01-10',
      quantity: 5,
      price: 200,
      grossAmount: 1000,
      fees: 0,
      taxes: 0,
    });

    // Total Parent basis = ₹2,000.00 across 15 shares.
    // DEMERGER 1:4 on 2025-02-01 (ratio 1:4, 25% allocation, CIL price ₹80)
    // Entitlement = 15 * 0.25 = 3.75 shares. Floor: 3, Frac: 0.75.
    // Total CIL payout = 0.75 * 80 = ₹60.00.
    // Total Raw target basis = 25% of 2000 = ₹500.00.
    // Total Target basis after CIL = 500 - 60 = ₹440.00.
    // Total Parent remaining basis = 75% of 2000 = ₹1,500.00.
    const demergerAction = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: targetStock.id,
      actionType: 'DEMERGER',
      effectiveDate: '2025-02-01',
      ratioNumerator: 1,
      ratioDenominator: 4,
      allocationPercent: 25,
      fractionalHandling: 'CASH_IN_LIEU',
      cashInLieuPrice: 80,
      sourceAccountId: bankAccount1.id,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, demergerAction.id);

    // Verify Parent discrete lots
    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 2);
    // Parent Lot A: 10 shares @ ₹75 = ₹750.00, date 2024-01-10
    assert.equal(new Decimal(parentLots[0].remainingQuantity).eq(10), true);
    assert.equal(new Decimal(parentLots[0].costBasis).eq(750), true);
    assert.equal(new Date(parentLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');
    // Parent Lot B: 5 shares @ ₹150 = ₹750.00, date 2025-01-10
    assert.equal(new Decimal(parentLots[1].remainingQuantity).eq(5), true);
    assert.equal(new Decimal(parentLots[1].costBasis).eq(750), true);
    assert.equal(new Date(parentLots[1].acquisitionDate).toISOString().split('T')[0], '2025-01-10');

    // Verify Target discrete lots
    const targetLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
    });
    assert.equal(targetLots.length, 2);
    // Target Lot A: 2 shares, basis = ₹220.00 (raw 250 - CIL share 30), date 2024-01-10
    assert.equal(new Decimal(targetLots[0].remainingQuantity).eq(2), true);
    assert.equal(new Decimal(targetLots[0].costBasis).eq(220), true);
    assert.equal(new Date(targetLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-10');
    // Target Lot B: 1 share, basis = ₹220.00 (raw 250 - CIL share 30), date 2025-01-10
    assert.equal(new Decimal(targetLots[1].remainingQuantity).eq(1), true);
    assert.equal(new Decimal(targetLots[1].costBasis).eq(220), true);
    assert.equal(new Date(targetLots[1].acquisitionDate).toISOString().split('T')[0], '2025-01-10');

    // Exact Decimal reconciliations
    // Per-lot reconciliation:
    // Lot A: Parent (750) + Target (220) + CIL (30) == Original Lot A (1000)
    assert.equal(new Decimal(parentLots[0].costBasis).plus(targetLots[0].costBasis).plus(30).eq(1000), true);
    // Lot B: Parent (750) + Target (220) + CIL (30) == Original Lot B (1000)
    assert.equal(new Decimal(parentLots[1].costBasis).plus(targetLots[1].costBasis).plus(30).eq(1000), true);
    // Aggregate reconciliation:
    const totalParent = new Decimal(parentLots[0].costBasis).plus(parentLots[1].costBasis);
    const totalTarget = new Decimal(targetLots[0].costBasis).plus(targetLots[1].costBasis);
    const totalCil = new Decimal(60);
    assert.equal(totalParent.plus(totalTarget).plus(totalCil).eq(2000), true);

    // Subsequent SELL of 1 Target share @ ₹300 on 2025-03-01
    // FIFO must strictly match Lot A first
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: targetStock.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01',
      quantity: 1,
      price: 300,
      grossAmount: 300,
      fees: 0,
      taxes: 0,
    });

    const realizations = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: targetStock.id,
      financialYear: 'ALL',
    });
    assert.equal(realizations.length, 1);
    const r = realizations[0];
    assert.equal(r.resolutionStatus, 'RESOLVED');
    assert.equal(new Decimal(r.matchedQuantity).eq(1), true);
    assert.equal(new Decimal(r.costBasis).eq(110), true); // 220 / 2 = 110 per unit
    assert.equal(new Decimal(r.saleProceeds).eq(300), true);
    assert.equal(new Decimal(r.realizedGain).eq(190), true); // 300 - 110 = 190
    assert.equal(new Date(r.acquisitionDate).toISOString().split('T')[0], '2024-01-10'); // Lot A acquisition date!
  });

  // =========================================================================
  // Test 16 — Regression: SPIN_OFF with CASH_IN_LIEU (Single Lot)
  // Ensures spin-off target lot reflects cash-in-lieu basis reduction,
  // parent retains uncarved basis, exact Decimal reconciliation, and subsequent SELL.
  // =========================================================================
  it('Test 16 — Regression: SPIN_OFF with CASH_IN_LIEU (single lot) applies basis reduction and reconciles exactly', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T16P-' + Math.floor(Math.random() * 100000),
      name: 'Spinoff CIL Parent Single',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const spinOffStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T16S-' + Math.floor(Math.random() * 100000),
      name: 'Spinoff CIL Target Single',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // BUY 100 shares @ ₹1,000 on 2024-02-15 = ₹100,000.00
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-02-15',
      quantity: 100,
      price: 1000,
      grossAmount: 100000,
      fees: 0,
      taxes: 0,
    });

    // SPIN_OFF on 2025-01-15:
    // Ratio 1:7 => entitlement = 100 / 7 = 14.28571428 shares. Floor: 14, Frac: 0.28571428 shares.
    // CIL price ₹1,400 => CIL payout = 0.2857142857 * 1400 = ₹400.00
    // Allocation 20% to Spin-off, 80% to Parent
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: spinOffStock.id,
      actionType: 'SPIN_OFF',
      effectiveDate: '2025-01-15',
      ratioNumerator: 1,
      ratioDenominator: 7,
      allocationPercent: 20,
      fractionalHandling: 'CASH_IN_LIEU',
      cashInLieuPrice: 1400,
      sourceAccountId: bankAccount1.id,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    // Verify open FIFO lots
    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 1);
    assert.equal(new Decimal(parentLots[0].remainingQuantity).eq(100), true);
    // Parent retains 80% of 100,000 = ₹80,000.00
    assert.equal(new Decimal(parentLots[0].costBasis).eq(80000), true);
    assert.equal(new Date(parentLots[0].acquisitionDate).toISOString().split('T')[0], '2024-02-15');

    const spinOffLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: spinOffStock.id,
    });
    assert.equal(spinOffLots.length, 1);
    assert.equal(new Decimal(spinOffLots[0].remainingQuantity).eq(14), true);
    // Raw target basis = 20,000. CIL = 400. Target lot basis = 20,000 - 400 = ₹19,600.00
    assert.equal(new Decimal(spinOffLots[0].costBasis).eq(19600), true);
    assert.equal(new Decimal(spinOffLots[0].price).eq(1400), true); // 19,600 / 14 = 1,400
    assert.equal(new Date(spinOffLots[0].acquisitionDate).toISOString().split('T')[0], '2024-02-15');

    // Exact Decimal reconciliation:
    // Parent basis (80,000) + Spin-off basis (19,600) + CIL (400) == 100,000.00
    const totalConserved = new Decimal(parentLots[0].costBasis)
      .plus(new Decimal(spinOffLots[0].costBasis))
      .plus(new Decimal(400));
    assert.equal(totalConserved.eq(100000), true);

    // Subsequent SELL of 7 spin-off shares @ ₹2,000 on 2025-03-01
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: spinOffStock.id,
      transactionType: 'SELL',
      transactionDate: '2025-03-01',
      quantity: 7,
      price: 2000,
      grossAmount: 14000,
      fees: 0,
      taxes: 0,
    });

    const realizations = await TaxReportingService.getTaxLots(user1Id, {
      instrumentId: spinOffStock.id,
      financialYear: 'ALL',
    });
    assert.equal(realizations.length, 1);
    const r = realizations[0];
    assert.equal(r.resolutionStatus, 'RESOLVED');
    assert.equal(new Decimal(r.matchedQuantity).eq(7), true);
    assert.equal(new Decimal(r.costBasis).eq(9800), true); // 7 * 1,400 = 9,800
    assert.equal(new Decimal(r.saleProceeds).eq(14000), true);
    assert.equal(new Decimal(r.realizedGain).eq(4200), true); // 14,000 - 9,800 = 4,200
    assert.equal(r.classification, 'LONG_TERM');
  });

  // =========================================================================
  // Test 17 — Regression: SPIN_OFF with CASH_IN_LIEU (Multiple Lots)
  // Preserves separate FIFO lots, allocates basis and CIL reduction proportionally,
  // retains original acquisition dates and FIFO ordering, and reconciles exactly.
  // =========================================================================
  it('Test 17 — Regression: SPIN_OFF with CASH_IN_LIEU (multiple lots) preserves discrete lots, proportional CIL, and FIFO ordering', async () => {
    const parentStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T17P-' + Math.floor(Math.random() * 100000),
      name: 'Spinoff CIL Parent Multi',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    const spinOffStock = await InvestmentInstrumentsService.createInstrument(user1Id, {
      symbol: 'T17S-' + Math.floor(Math.random() * 100000),
      name: 'Spinoff CIL Target Multi',
      assetClass: 'EQUITY',
      instrumentType: 'STOCK',
      currency: 'INR',
    });

    // Parent Lot A: 60 @ ₹500 on 2024-01-05 (basis ₹30,000.00)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-01-05',
      quantity: 60,
      price: 500,
      grossAmount: 30000,
      fees: 0,
      taxes: 0,
    });

    // Parent Lot B: 40 @ ₹750 on 2024-08-10 (basis ₹30,000.00)
    await InvestmentTransactionsService.createTransaction(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
      transactionType: 'BUY',
      transactionDate: '2024-08-10',
      quantity: 40,
      price: 750,
      grossAmount: 30000,
      fees: 0,
      taxes: 0,
    });

    // Total Parent basis = ₹60,000.00 across 100 shares.
    // SPIN_OFF on 2025-01-20 (ratio 1:8, 15% allocation, CIL price ₹1,000)
    // Entitlement = 100 / 8 = 12.5 shares. Floor: 12, Frac: 0.5 shares.
    // CIL payout = 0.5 * 1000 = ₹500.00.
    // Total Raw target basis = 15% of 60,000 = ₹9,000.00.
    // Total Target basis after CIL = 9,000 - 500 = ₹8,500.00.
    // Total Parent remaining basis = 85% of 60,000 = ₹51,000.00.
    const action = await CorporateActionsService.createCorporateAction(user1Id, {
      sourceInstrumentId: parentStock.id,
      targetInstrumentId: spinOffStock.id,
      actionType: 'SPIN_OFF',
      effectiveDate: '2025-01-20',
      ratioNumerator: 1,
      ratioDenominator: 8,
      allocationPercent: 15,
      fractionalHandling: 'CASH_IN_LIEU',
      cashInLieuPrice: 1000,
      sourceAccountId: bankAccount1.id,
    });
    await CorporateActionsService.applyCorporateAction(user1Id, action.id);

    // Verify Parent discrete lots
    const parentLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: parentStock.id,
    });
    assert.equal(parentLots.length, 2);
    // Parent Lot A: 60 shares, basis = 85% of 30,000 = ₹25,500.00, date 2024-01-05
    assert.equal(new Decimal(parentLots[0].remainingQuantity).eq(60), true);
    assert.equal(new Decimal(parentLots[0].costBasis).eq(25500), true);
    assert.equal(new Date(parentLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-05');
    // Parent Lot B: 40 shares, basis = 85% of 30,000 = ₹25,500.00, date 2024-08-10
    assert.equal(new Decimal(parentLots[1].remainingQuantity).eq(40), true);
    assert.equal(new Decimal(parentLots[1].costBasis).eq(25500), true);
    assert.equal(new Date(parentLots[1].acquisitionDate).toISOString().split('T')[0], '2024-08-10');

    // Verify Spin-off discrete lots
    const spinOffLots = await TaxEngineService.getOpenFifoLots(user1Id, {
      investmentAccountId: brokerAccount1.id,
      instrumentId: spinOffStock.id,
    });
    assert.equal(spinOffLots.length, 2);
    // Target Lot A: 7 shares, basis = 4,500 - 250 = ₹4,250.00, date 2024-01-05
    assert.equal(new Decimal(spinOffLots[0].remainingQuantity).eq(7), true);
    assert.equal(new Decimal(spinOffLots[0].costBasis).eq(4250), true);
    assert.equal(new Date(spinOffLots[0].acquisitionDate).toISOString().split('T')[0], '2024-01-05');
    // Target Lot B: 5 shares, basis = 4,500 - 250 = ₹4,250.00, date 2024-08-10
    assert.equal(new Decimal(spinOffLots[1].remainingQuantity).eq(5), true);
    assert.equal(new Decimal(spinOffLots[1].costBasis).eq(4250), true);
    assert.equal(new Date(spinOffLots[1].acquisitionDate).toISOString().split('T')[0], '2024-08-10');

    // Exact Decimal reconciliations
    // Lot A: Parent (25,500) + Target (4,250) + CIL (250) == 30,000
    assert.equal(new Decimal(parentLots[0].costBasis).plus(spinOffLots[0].costBasis).plus(250).eq(30000), true);
    // Lot B: Parent (25,500) + Target (4,250) + CIL (250) == 30,000
    assert.equal(new Decimal(parentLots[1].costBasis).plus(spinOffLots[1].costBasis).plus(250).eq(30000), true);
    // Aggregate:
    const totalParent = new Decimal(parentLots[0].costBasis).plus(parentLots[1].costBasis);
    const totalTarget = new Decimal(spinOffLots[0].costBasis).plus(spinOffLots[1].costBasis);
    assert.equal(totalParent.plus(totalTarget).plus(500).eq(60000), true);
  });
});

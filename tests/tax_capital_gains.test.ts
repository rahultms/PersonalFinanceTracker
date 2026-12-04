import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import Decimal from 'decimal.js';
import { runMigrations } from '../backend/src/db/migrate.ts';
import { getRawPgClient } from '../backend/src/db/index.ts';
import { AccountsService } from '../backend/src/services/accounts.service.ts';
import { InvestmentAccountsService } from '../backend/src/services/investment-accounts.service.ts';
import { InvestmentInstrumentsService } from '../backend/src/services/investment-instruments.service.ts';
import { InvestmentTransactionsService } from '../backend/src/services/investment-transactions.service.ts';
import { TaxEngineService } from '../backend/src/services/tax-engine.service.ts';
import { TaxReportingService } from '../backend/src/services/tax-reporting.service.ts';
import {
  classifyTaxLot,
  getFinancialYearForDate,
  getLtcgExemptionLimit,
  getSection50AARuleDetail,
  inferTaxAssetType,
  isSection50AAEligible,
  getTaxRule,
  MANDATORY_TAX_DISCLAIMER,
} from '../backend/src/utils/tax-rules.ts';

describe('Phase 9: Capital Gains & Tax Engine Module', () => {
  let userId1: string;
  let userId2: string;
  let client: any;
  let invAccount1: any;
  let bankAccount1: any;
  let equityStock: any;
  let goldEtf: any;
  let debtFund: any;

  before(async () => {
    await runMigrations();
    client = await getRawPgClient();

    // 1. Create User 1
    const res1 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'tax-test1-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tax Tester 1', 'INR')
       RETURNING id`
    );
    userId1 = res1.rows[0].id;

    // 2. Create User 2 (for tenant isolation test)
    const res2 = await client.query(
      `INSERT INTO users (id, email, password_hash, name, currency)
       VALUES (gen_random_uuid(), 'tax-test2-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tax Tester 2', 'INR')
       RETURNING id`
    );
    userId2 = res2.rows[0].id;

    // Accounts for User 1
    bankAccount1 = await AccountsService.createAccount(userId1, {
      name: 'HDFC Tax Bank',
      type: 'BANK',
      currency: 'INR',
      openingBalance: '1000000.00',
    });

    invAccount1 = await InvestmentAccountsService.createAccount(userId1, {
      name: 'Zerodha Tax Broker',
      platform: 'Zerodha',
      accountType: 'BROKER',
      currency: 'INR',
    });

    // Instruments for User 1
    equityStock = await InvestmentInstrumentsService.createInstrument(userId1, {
      name: 'Reliance Industries Ltd',
      symbol: 'RELIANCE',
      instrumentType: 'STOCK',
      exchange: 'NSE',
      currency: 'INR',
      assetClass: 'EQUITY',
      category: 'Large Cap',
    });

    goldEtf = await InvestmentInstrumentsService.createInstrument(userId1, {
      name: 'Nippon India Gold ETF',
      symbol: 'GOLDBEES',
      instrumentType: 'ETF',
      exchange: 'NSE',
      currency: 'INR',
      assetClass: 'COMMODITY',
      category: 'Precious Metals',
    });

    debtFund = await InvestmentInstrumentsService.createInstrument(userId1, {
      name: 'HDFC Short Term Debt Fund',
      symbol: 'HDFCSTDF',
      instrumentType: 'MUTUAL_FUND',
      exchange: null,
      currency: 'INR',
      assetClass: 'DEBT',
      category: 'Short Duration Debt',
    });
  });

  describe('1. Tax Rules & Regulatory Registry Verification', () => {
    it('correctly resolves Indian Financial Years across calendar year boundaries', () => {
      assert.strictEqual(getFinancialYearForDate(new Date('2024-03-31T23:59:59Z')), 'FY 2023-24');
      assert.strictEqual(getFinancialYearForDate(new Date('2024-04-01T00:00:00Z')), 'FY 2024-25');
      assert.strictEqual(getFinancialYearForDate(new Date('2024-07-23T12:00:00Z')), 'FY 2024-25');
      assert.strictEqual(getFinancialYearForDate(new Date('2025-01-15T10:00:00Z')), 'FY 2024-25');
      assert.strictEqual(getFinancialYearForDate(new Date('2025-03-31T18:00:00Z')), 'FY 2024-25');
      assert.strictEqual(getFinancialYearForDate(new Date('2025-04-01T02:00:00Z')), 'FY 2025-26');
    });

    it('applies Section 112A LTCG exemption limit dynamically based on financial year', () => {
      assert.strictEqual(getLtcgExemptionLimit('FY 2023-24').toNumber(), 100000);
      assert.strictEqual(getLtcgExemptionLimit('FY 2024-25').toNumber(), 125000);
      assert.strictEqual(getLtcgExemptionLimit('FY 2025-26').toNumber(), 125000);
    });

    it('classifies Equity STCG vs LTCG based on 12-month threshold (365 days)', () => {
      const acq = new Date('2024-01-01T00:00:00Z');
      const sellShort = new Date('2024-12-30T00:00:00Z'); // 364 days
      const sellLong = new Date('2025-01-05T00:00:00Z'); // 370 days

      const resShort = classifyTaxLot('EQUITY_LISTED', acq, sellShort);
      assert.strictEqual(resShort.classification, 'SHORT_TERM');
      assert.strictEqual(resShort.taxRuleVersion, 'IN_TAX_POST_JULY_2024');
      assert.strictEqual(resShort.rule.stcgRateDescription, '20% (Sec 111A)');

      const resLong = classifyTaxLot('EQUITY_LISTED', acq, sellLong);
      assert.strictEqual(resLong.classification, 'LONG_TERM');
      assert.strictEqual(resLong.taxRuleVersion, 'IN_TAX_POST_JULY_2024');
      assert.strictEqual(resLong.rule.ltcgRateDescription, '12.5% exceeding ₹1,25,000 exemption (Sec 112A)');
    });

    it('applies pre-July 23, 2024 rates if equity disposal occurred before the cutoff', () => {
      const acq = new Date('2023-01-01T00:00:00Z');
      const sellPreCutoff = new Date('2024-05-15T00:00:00Z');

      const res = classifyTaxLot('EQUITY_LISTED', acq, sellPreCutoff);
      assert.strictEqual(res.classification, 'LONG_TERM');
      assert.strictEqual(res.taxRuleVersion, 'IN_TAX_PRE_JULY_2024');
      assert.strictEqual(res.rule.ltcgRateDescription, '10% exceeding ₹1,00,000 exemption (Sec 112A)');
    });

    it('correctly models Gold/Silver ETF Section 50AA removal under Finance (No. 2) Act, 2024', () => {
      const acq = new Date('2023-01-01T00:00:00Z');

      // Sale BEFORE July 23, 2024: 36-month holding period required for LTCG -> 17 months is SHORT_TERM
      const sellPre = new Date('2024-06-01T00:00:00Z');
      const resPre = classifyTaxLot('GOLD_ETF', acq, sellPre);
      assert.strictEqual(resPre.taxRuleVersion, 'IN_TAX_PRE_JULY_2024');
      assert.strictEqual(resPre.classification, 'SHORT_TERM');
      assert.strictEqual(resPre.rule.holdingPeriodMonthsThreshold, 36);

      // Sale ON OR AFTER July 23, 2024: Section 50AA removed, 12 months for LTCG @ 12.5% -> 19 months is LONG_TERM
      const sellPost = new Date('2024-08-15T00:00:00Z');
      const resPost = classifyTaxLot('GOLD_ETF', acq, sellPost);
      assert.strictEqual(resPost.taxRuleVersion, 'IN_TAX_POST_JULY_2024');
      assert.strictEqual(resPost.classification, 'LONG_TERM');
      assert.strictEqual(resPost.rule.holdingPeriodMonthsThreshold, 12);
      assert.strictEqual(resPost.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');
    });

    it('models Debt Mutual Funds as deemed short term at investor slab rates under Section 50AA', () => {
      const acq = new Date('2023-06-01T00:00:00Z');
      const sell = new Date('2025-02-01T00:00:00Z');

      const res = classifyTaxLot('DEBT_MUTUAL_FUND', acq, sell, { section50AAEligible: true });
      assert.strictEqual(res.classification, 'SHORT_TERM');
      assert.ok(res.rule.stcgRateDescription.includes('Slab Rate'));
    });

    it('infers tax asset type accurately from instrument metadata', () => {
      assert.strictEqual(inferTaxAssetType({ instrumentType: 'STOCK' }), 'EQUITY_LISTED');
      assert.strictEqual(inferTaxAssetType({ instrumentType: 'ETF', symbol: 'NIFTYBEES' }), 'EQUITY_ETF');
      assert.strictEqual(inferTaxAssetType({ instrumentType: 'ETF', symbol: 'GOLDBEES' }), 'GOLD_ETF');
      assert.strictEqual(inferTaxAssetType({ instrumentType: 'MUTUAL_FUND', name: 'Axis Bluechip Equity Fund' }), 'EQUITY_MUTUAL_FUND');
      assert.strictEqual(inferTaxAssetType({ instrumentType: 'MUTUAL_FUND', name: 'SBI Liquid Debt Fund' }), 'DEBT_MUTUAL_FUND');
    });
  });

  describe('2. Deterministic FIFO Cost-Basis Matching & PnL Engine', () => {
    it('accurately matches multiple BUY lots against SELL in strict FIFO order', async () => {
      // User 1 buys RELIANCE in two separate tranches:
      // Lot 1: 2023-05-10, 10 shares @ 2000 INR (Fees: 20 INR)
      await InvestmentTransactionsService.createTransaction(userId1, {
        investmentAccountId: invAccount1.id,
        instrumentId: equityStock.id,
        transactionType: 'BUY',
        transactionDate: '2023-05-10T10:00:00Z',
        quantity: '10.00000000',
        price: '2000.00',
        fees: '20.00',
        sourceAccountId: bankAccount1.id,
      });

      // Lot 2: 2024-02-15, 10 shares @ 2500 INR (Fees: 25 INR)
      await InvestmentTransactionsService.createTransaction(userId1, {
        investmentAccountId: invAccount1.id,
        instrumentId: equityStock.id,
        transactionType: 'BUY',
        transactionDate: '2024-02-15T10:00:00Z',
        quantity: '10.00000000',
        price: '2500.00',
        fees: '25.00',
        sourceAccountId: bankAccount1.id,
      });

      // User 1 sells 15 shares on 2024-08-20 @ 3000 INR (Fees: 30 INR)
      // FIFO Expectation:
      // Realization 1: 10 shares from Lot 1 (Acq: 2023-05-10, Disp: 2024-08-20, Holding: 467 days -> LONG_TERM)
      //   Cost basis: 10 * 2000 = 20,000 INR
      //   Sale proceeds: 10 * 3000 = 30,000 INR
      //   Applicable fees: 20 (buy) + 20 (pro-rata sell 10/15 of 30) = 40 INR
      //   Gain: 30,000 - 20,000 - 40 = 9,960.00 INR
      // Realization 2: 5 shares from Lot 2 (Acq: 2024-02-15, Disp: 2024-08-20, Holding: 187 days -> SHORT_TERM)
      //   Cost basis: 5 * 2500 = 12,500 INR
      //   Sale proceeds: 5 * 3000 = 15,000 INR
      //   Applicable fees: 12.50 (buy 5/10 of 25) + 10 (pro-rata sell 5/15 of 30) = 22.50 INR
      //   Gain: 15,000 - 12,500 - 22.50 = 2,477.50 INR
      const sellTx = await InvestmentTransactionsService.createTransaction(userId1, {
        investmentAccountId: invAccount1.id,
        instrumentId: equityStock.id,
        transactionType: 'SELL',
        transactionDate: '2024-08-20T10:00:00Z',
        quantity: '15.00000000',
        price: '3000.00',
        fees: '30.00',
        sourceAccountId: bankAccount1.id,
      });

      assert.ok(sellTx.id);

      // Verify tax realizations in database
      const lots = await TaxReportingService.getTaxLots(userId1, {
        financialYear: 'FY 2024-25',
      });

      assert.strictEqual(lots.length, 2);

      const lot1 = lots.find((l: any) => l.lotIndex === 0);
      const lot2 = lots.find((l: any) => l.lotIndex === 1);

      assert.ok(lot1, 'Lot 1 must exist');
      assert.ok(lot2, 'Lot 2 must exist');

      // Lot 1 checks
      assert.strictEqual(new Decimal(lot1.matchedQuantity).toNumber(), 10);
      assert.strictEqual(lot1.classification, 'LONG_TERM');
      assert.strictEqual(new Decimal(lot1.acquisitionCost).toFixed(2), '20000.00');
      assert.strictEqual(new Decimal(lot1.acquisitionExpenses).toFixed(2), '20.00');
      assert.strictEqual(new Decimal(lot1.costBasis).toFixed(2), '20020.00');
      assert.strictEqual(new Decimal(lot1.saleProceeds).toFixed(2), '30000.00');
      assert.strictEqual(new Decimal(lot1.transferExpenses).toFixed(2), '20.00');
      assert.strictEqual(new Decimal(lot1.realizedGain).toFixed(2), '9960.00');
      assert.strictEqual(lot1.taxYear, 'FY 2024-25');
      assert.strictEqual(lot1.taxRuleVersion, 'IN_TAX_POST_JULY_2024');

      // Lot 2 checks
      assert.strictEqual(new Decimal(lot2.matchedQuantity).toNumber(), 5);
      assert.strictEqual(lot2.classification, 'SHORT_TERM');
      assert.strictEqual(new Decimal(lot2.acquisitionCost).toFixed(2), '12500.00');
      assert.strictEqual(new Decimal(lot2.acquisitionExpenses).toFixed(2), '12.50');
      assert.strictEqual(new Decimal(lot2.costBasis).toFixed(2), '12512.50');
      assert.strictEqual(new Decimal(lot2.saleProceeds).toFixed(2), '15000.00');
      assert.strictEqual(new Decimal(lot2.transferExpenses).toFixed(2), '10.00');
      assert.strictEqual(new Decimal(lot2.realizedGain).toFixed(2), '2477.50');
    });

    it('generates accurate tax summary with quarterly advance tax schedule and Section 112A exemption', async () => {
      const summary = await TaxReportingService.getTaxSummary(userId1, 'FY 2024-25');

      assert.strictEqual(summary.financialYear, 'FY 2024-25');
      assert.strictEqual(summary.lotsCount, 2);
      assert.strictEqual(summary.disclaimer, MANDATORY_TAX_DISCLAIMER);

      // Gains
      assert.strictEqual(summary.stcgGross, '2477.50');
      assert.strictEqual(summary.equityLtcgGross, '9960.00');
      assert.strictEqual(summary.equityLtcgExemptionLimit, '125000.00');
      // Equity LTCG is 9960, which is below 125,000 exemption -> taxable equity LTCG is 0!
      assert.strictEqual(summary.equityLtcgExemptionApplied, '9960.00');
      assert.strictEqual(summary.equityLtcgTaxable, '0.00');
      assert.strictEqual(summary.totalTaxableLtcg, '0.00');

      // Disposal was in August (Q2: Jul-Sep)
      assert.strictEqual(summary.quarterlyBreakdown.q2_jul_sep.stcg, '2477.50');
      assert.strictEqual(summary.quarterlyBreakdown.q2_jul_sep.ltcg, '9960.00');
      assert.strictEqual(summary.quarterlyBreakdown.q1_apr_jun.total, '0.00');
    });

    it('preserves strict tenant isolation between users', async () => {
      // User 2 has no transactions -> report should be completely empty with 0 gains
      const summaryUser2 = await TaxReportingService.getTaxSummary(userId2, 'FY 2024-25');
      assert.strictEqual(summaryUser2.lotsCount, 0);
      assert.strictEqual(summaryUser2.totalRealizedGain, '0.00');

      const lotsUser2 = await TaxReportingService.getTaxLots(userId2, { financialYear: 'FY 2024-25' });
      assert.strictEqual(lotsUser2.length, 0);
    });

    it('recalculates tax realizations deterministically upon transaction reversal or replay', async () => {
      // Running recalculate must yield identical values (idempotence)
      const freshSummary = await TaxReportingService.recalculateAndGetSummary(userId1, 'FY 2024-25');
      assert.strictEqual(freshSummary.lotsCount, 2);
      assert.strictEqual(freshSummary.stcgGross, '2477.50');
      assert.strictEqual(freshSummary.equityLtcgGross, '9960.00');
    });
  });

  describe('3. Section 50AA & Debt Mutual Fund Classification Hardening', () => {
    it('correctly classifies specified mutual funds under Section 50AA vs general mutual funds', () => {
      const acqPostApril2023 = new Date('2023-05-01T00:00:00Z');
      const disposal2025 = new Date('2025-01-15T00:00:00Z');

      // Specified Mutual Fund (>65% in debt) acquired after April 1, 2023 with verified Section 50AA eligibility -> deemed short term
      const res50AA = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposal2025, {
        section50AAEligible: true,
      });
      assert.strictEqual(res50AA.classification, 'SHORT_TERM');
      assert.strictEqual(res50AA.taxRuleVersion, 'IN_TAX_POST_JULY_2024');
      assert.ok(res50AA.rule.stcgRateDescription.includes('Slab Rate'));
      assert.ok(res50AA.rule.notes.includes('Section 50AA'));

      // If Section 50AA eligibility metadata is missing, it must be placed into suspense
      const resMissing = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposal2025);
      assert.strictEqual(resMissing.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(resMissing.unresolvedReason, 'MISSING_SECTION_50AA_ELIGIBILITY');

      // Unresolved taxonomy: if asset requires classification confirmation
      const resUnresolved = classifyTaxLot('UNRESOLVED_TAX_CLASSIFICATION' as any, acqPostApril2023, disposal2025);
      assert.strictEqual(resUnresolved.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
    });

    it('infers UNLISTED_BOND and UNLISTED_DEBENTURE accurately and applies statutory rules', () => {
      assert.strictEqual(
        inferTaxAssetType({ instrumentType: 'BOND', metadata: { isListed: false } }),
        'UNLISTED_BOND'
      );
      assert.strictEqual(
        inferTaxAssetType({ instrumentType: 'DEBENTURE', metadata: { isListed: false } }),
        'UNLISTED_DEBENTURE'
      );
      assert.strictEqual(
        inferTaxAssetType({ instrumentType: 'BOND', metadata: { isListed: true } }),
        'DEBT_OTHER'
      );

      const acq = new Date('2020-06-01T00:00:00Z');

      // Boundary tests for Unlisted Bond / Debenture under Finance (No. 2) Act, 2024 cutoff (2024-07-23):
      // 1. 2024-07-22: Transferred prior to July 23, 2024 -> NOT Section 50AA
      const dispBeforeCutoff = new Date('2024-07-22T00:00:00Z');
      const resBefore50AA = classifyTaxLot('UNLISTED_BOND', acq, dispBeforeCutoff);
      assert.strictEqual(resBefore50AA.classification, 'LONG_TERM');
      assert.strictEqual(resBefore50AA.rule.holdingPeriodMonthsThreshold, 36);
      assert.strictEqual(resBefore50AA.rule.ltcgRateDescription, '20% with indexation (Sec 112)');
      assert.strictEqual(resBefore50AA.rule.indexationAllowed, true);

      // Short holding period prior to cutoff (< 36 months) -> SHORT_TERM under normal rules
      const acqRecent = new Date('2024-01-01T00:00:00Z');
      const resShortBefore = classifyTaxLot('UNLISTED_BOND', acqRecent, dispBeforeCutoff);
      assert.strictEqual(resShortBefore.classification, 'SHORT_TERM');
      assert.strictEqual(resShortBefore.rule.holdingPeriodMonthsThreshold, 36);
      assert.strictEqual(resShortBefore.rule.stcgRateDescription, 'Slab Rate');

      // 2. 2024-07-23: Exact cutoff date -> Governed by Section 50AA (deemed STCG)
      const dispExactCutoff = new Date('2024-07-23T00:00:00Z');
      const resExact50AA = classifyTaxLot('UNLISTED_BOND', acq, dispExactCutoff);
      assert.strictEqual(resExact50AA.classification, 'SHORT_TERM');
      assert.strictEqual(resExact50AA.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resExact50AA.rule.stcgRateDescription.includes('Section 50AA'));

      // 3. 2024-07-24: Post cutoff date -> Governed by Section 50AA (deemed STCG)
      const dispAfterCutoff = new Date('2024-07-24T00:00:00Z');
      const resAfter50AA = classifyTaxLot('UNLISTED_DEBENTURE', acq, dispAfterCutoff);
      assert.strictEqual(resAfter50AA.classification, 'SHORT_TERM');
      assert.strictEqual(resAfter50AA.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resAfter50AA.rule.stcgRateDescription.includes('Section 50AA'));

      // Long holding period (4+ years) post cutoff must NOT be overridden by generic 24-month LTCG logic
      const acqOld = new Date('2019-01-01T00:00:00Z');
      const resLongHoldingPostCutoff = classifyTaxLot('UNLISTED_BOND', acqOld, dispAfterCutoff);
      assert.strictEqual(resLongHoldingPostCutoff.classification, 'SHORT_TERM');
      assert.strictEqual(resLongHoldingPostCutoff.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resLongHoldingPostCutoff.rule.stcgRateDescription.includes('Section 50AA'));

      // Short holding period (2 months) post cutoff
      const resShortHoldingPostCutoff = classifyTaxLot('UNLISTED_BOND', new Date('2024-05-01T00:00:00Z'), dispAfterCutoff);
      assert.strictEqual(resShortHoldingPostCutoff.classification, 'SHORT_TERM');
      assert.strictEqual(resShortHoldingPostCutoff.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resShortHoldingPostCutoff.rule.stcgRateDescription.includes('Section 50AA'));

      // Redemption / maturity of unlisted bond post cutoff
      const resRedemptionPostCutoff = classifyTaxLot('UNLISTED_BOND', acqOld, new Date('2025-03-31T00:00:00Z'));
      assert.strictEqual(resRedemptionPostCutoff.classification, 'SHORT_TERM');
      assert.strictEqual(resRedemptionPostCutoff.rule.holdingPeriodMonthsThreshold, 0);

      // General debt instrument (DEBT_OTHER) held > 24 months post July 23, 2024 gets 12.5% without indexation
      const resDebtOther = classifyTaxLot('DEBT_OTHER', acq, dispAfterCutoff);
      assert.strictEqual(resDebtOther.classification, 'LONG_TERM');
      assert.strictEqual(resDebtOther.rule.holdingPeriodMonthsThreshold, 24);
      assert.strictEqual(resDebtOther.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');
    });
  });

  describe('4. Section 48 Statutory Expense Separation & STT Disallowance', () => {
    it('strictly separates acquisition expenses into cost basis and keeps STT non-deductible', async () => {
      // Create user 3 for clean isolated ledger verification
      const res3 = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'tax-test3-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tax Tester 3', 'INR')
         RETURNING id`
      );
      const userId3 = res3.rows[0].id;

      const bank3 = await AccountsService.createAccount(userId3, {
        name: 'Axis Bank 3',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '500000.00',
      });

      const broker3 = await InvestmentAccountsService.createAccount(userId3, {
        name: 'Groww Broker 3',
        platform: 'Groww',
        accountType: 'BROKER',
        currency: 'INR',
      });

      const stock3 = await InvestmentInstrumentsService.createInstrument(userId3, {
        name: 'Infosys Ltd',
        symbol: 'INFY',
        instrumentType: 'STOCK',
        exchange: 'NSE',
        currency: 'INR',
        assetClass: 'EQUITY',
      });

      // Buy transaction:
      // Price = 1000 * 10 = 10,000 INR
      // Fees = 50 INR (Brokerage/GST on purchase) -> Section 48 cost of acquisition
      // Cost Basis = 10,050 INR
      await InvestmentTransactionsService.createTransaction(userId3, {
        investmentAccountId: broker3.id,
        instrumentId: stock3.id,
        transactionType: 'BUY',
        transactionDate: '2024-05-01T10:00:00Z',
        quantity: '10.00000000',
        price: '1000.00',
        fees: '50.00',
        sourceAccountId: bank3.id,
      });

      // Sell transaction:
      // Quantity = 10 @ 1500 INR -> Proceeds = 15,000 INR
      // Fees = 30 INR (allowable transfer expenses under Section 48(i))
      // Taxes = 15 INR (STT paid under Chapter VII Finance Act 2004 - NON-DEDUCTIBLE per Section 48 Proviso)
      // Realized Gain = 15,000 - 10,050 - 30 = 4,920.00 INR (STT 15 is NOT deducted!)
      await InvestmentTransactionsService.createTransaction(userId3, {
        investmentAccountId: broker3.id,
        instrumentId: stock3.id,
        transactionType: 'SELL',
        transactionDate: '2024-09-01T10:00:00Z',
        quantity: '10.00000000',
        price: '1500.00',
        fees: '30.00',
        taxes: '15.00',
        sourceAccountId: bank3.id,
      });

      // Verify Tax Realizations
      const lots = await TaxReportingService.getTaxLots(userId3, {
        financialYear: 'FY 2024-25',
      });

      assert.strictEqual(lots.length, 1);
      const lot = lots[0];

      assert.strictEqual(new Decimal(lot.acquisitionPrice).toFixed(2), '1000.00');
      assert.strictEqual(new Decimal(lot.acquisitionCost).toFixed(2), '10000.00');
      assert.strictEqual(new Decimal(lot.acquisitionExpenses).toFixed(2), '50.00');
      assert.strictEqual(new Decimal(lot.costBasis).toFixed(2), '10050.00');
      assert.strictEqual(new Decimal(lot.saleProceeds).toFixed(2), '15000.00');
      assert.strictEqual(new Decimal(lot.transferExpenses).toFixed(2), '30.00');
      assert.strictEqual(new Decimal(lot.nonDeductibleStt).toFixed(2), '15.00');
      assert.strictEqual(new Decimal(lot.realizedGain).toFixed(2), '4920.00');

      // Verify Tax Summary
      const summary = await TaxReportingService.getTaxSummary(userId3, 'FY 2024-25');
      assert.strictEqual(summary.totalProceeds, '15000.00');
      assert.strictEqual(summary.totalCostBasis, '10050.00');
      assert.strictEqual(summary.totalAcquisitionExpenses, '50.00');
      assert.strictEqual(summary.totalAcquisitionCost, '10000.00');
      assert.strictEqual(summary.totalTransferExpenses, '30.00');
      assert.strictEqual(summary.totalNonDeductibleStt, '15.00');
      assert.strictEqual(summary.totalRealizedGain, '4920.00');
      assert.strictEqual(summary.capitalGainsSummary?.totalGains, '4920.00');
      assert.strictEqual(summary.unresolvedTaxClassifications?.count, 0);
    });

    it('holds lots with UNRESOLVED_TAX_CLASSIFICATION in suspense without fabricating gains', async () => {
      // Create user 4
      const res4 = await client.query(
        `INSERT INTO users (id, email, password_hash, name, currency)
         VALUES (gen_random_uuid(), 'tax-test4-' || substr(gen_random_uuid()::text, 1, 8) || '@example.com', 'hash', 'Tax Tester 4', 'INR')
         RETURNING id`
      );
      const userId4 = res4.rows[0].id;

      const bank4 = await AccountsService.createAccount(userId4, {
        name: 'HDFC Bank 4',
        type: 'BANK',
        currency: 'INR',
        openingBalance: '100000.00',
      });

      const broker4 = await InvestmentAccountsService.createAccount(userId4, {
        name: 'Zerodha 4',
        platform: 'Zerodha',
        accountType: 'BROKER',
        currency: 'INR',
      });

      // An instrument flagged as requiring tax classification confirmation
      const unclassifiedInst = await InvestmentInstrumentsService.createInstrument(userId4, {
        name: 'Hybrid Unknown Fund',
        symbol: 'HYBRIDUNK',
        instrumentType: 'MUTUAL_FUND',
        currency: 'INR',
        assetClass: 'OTHER',
        metadata: { requiresTaxClassificationConfirmation: true },
      });

      await InvestmentTransactionsService.createTransaction(userId4, {
        investmentAccountId: broker4.id,
        instrumentId: unclassifiedInst.id,
        transactionType: 'BUY',
        transactionDate: '2024-04-10T10:00:00Z',
        quantity: '50.00000000',
        price: '100.00',
        fees: '10.00',
        sourceAccountId: bank4.id,
      });

      await InvestmentTransactionsService.createTransaction(userId4, {
        investmentAccountId: broker4.id,
        instrumentId: unclassifiedInst.id,
        transactionType: 'SELL',
        transactionDate: '2024-10-15T10:00:00Z',
        quantity: '50.00000000',
        price: '120.00',
        fees: '15.00',
        sourceAccountId: bank4.id,
      });

      const lots = await TaxReportingService.getTaxLots(userId4, {
        financialYear: 'FY 2024-25',
      });

      assert.strictEqual(lots.length, 1);
      const lot = lots[0];
      assert.strictEqual(lot.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(new Decimal(lot.realizedGain).toFixed(2), '0.00');

      const summary = await TaxReportingService.getTaxSummary(userId4, 'FY 2024-25');
      assert.strictEqual(summary.unresolvedTaxClassifications?.count, 1);
      assert.strictEqual(summary.unresolvedTaxClassifications?.status, 'ACTION_REQUIRED');
      // Gain is 0 because lot is in suspense pending classification
      assert.strictEqual(summary.totalRealizedGain, '0.00');
    });
  });

  describe('7. Section 50AA Eligibility Tri-State Logic (Eligible, Not Eligible, Unknown Suspense)', () => {
    it('applies Section 50AA when eligibility is explicitly known as true', () => {
      const acqPostApril2023 = new Date('2023-06-01T00:00:00Z');
      const disposal2025 = new Date('2025-01-15T00:00:00Z');

      // Case A: explicitly flagged section50AAEligible: true
      const resA = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposal2025, {
        section50AAEligible: true,
      });
      assert.strictEqual(resA.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resA.classification, 'SHORT_TERM');
      assert.strictEqual(resA.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resA.rule.stcgRateDescription.includes('Section 50AA'));

      // Case B: equityAllocationPercent <= 35%
      const resB = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposal2025, {
        equityAllocationPercent: 20,
      });
      assert.strictEqual(resB.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resB.classification, 'SHORT_TERM');
      assert.strictEqual(resB.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resB.rule.notes.includes('Section 50AA'));
    });

    it('applies normal applicable tax rules when eligibility is known as false', () => {
      const acqPostApril2023 = new Date('2023-06-01T00:00:00Z');
      // Held > 24 months (e.g. 26 months)
      const disposalLong = new Date('2025-08-15T00:00:00Z');

      // Case A: section50AAEligible: false
      const resA = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposalLong, {
        section50AAEligible: false,
      });
      assert.strictEqual(resA.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resA.classification, 'LONG_TERM');
      assert.strictEqual(resA.rule.holdingPeriodMonthsThreshold, 24);
      assert.strictEqual(resA.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');

      // Case B: equityAllocationPercent > 35% (e.g. 50% dynamic asset allocation fund)
      const resB = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposalLong, {
        equityAllocationPercent: 50,
      });
      assert.strictEqual(resB.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resB.classification, 'LONG_TERM');
      assert.strictEqual(resB.rule.holdingPeriodMonthsThreshold, 24);
      assert.strictEqual(resB.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');
    });

    it('flags UNRESOLVED_TAX_CLASSIFICATION and suspends tax when Section 50AA eligibility is unknown', () => {
      const acqPostApril2023 = new Date('2023-06-01T00:00:00Z');
      const disposal2025 = new Date('2025-01-15T00:00:00Z');

      // Missing all metadata for post-April 2023 debt mutual fund
      const res = classifyTaxLot('DEBT_MUTUAL_FUND', acqPostApril2023, disposal2025);
      assert.strictEqual(res.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(res.unresolvedReason, 'MISSING_SECTION_50AA_ELIGIBILITY');

      // Unlisted bond/debenture without isListed confirmation
      const resBond = classifyTaxLot('DEBT_OTHER', acqPostApril2023, disposal2025, {
        instrumentType: 'BOND',
        // isListed omitted/undefined
      });
      assert.strictEqual(resBond.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(resBond.unresolvedReason, 'MISSING_LISTING_STATUS_FOR_SECTION_50AA');
    });

    it('grandfathers units acquired before April 1, 2023 from Section 50AA deeming', () => {
      const acqPreApril2023 = new Date('2022-05-01T00:00:00Z');
      const disposal2025 = new Date('2025-01-15T00:00:00Z');

      // Even if debt fund with <=35% equity, pre-April 2023 acquisitions are grandfathered
      const res = classifyTaxLot('DEBT_MUTUAL_FUND', acqPreApril2023, disposal2025, {
        equityAllocationPercent: 10,
      });
      assert.strictEqual(res.resolutionStatus, 'RESOLVED');
      assert.strictEqual(res.classification, 'LONG_TERM');
      assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 24);
      assert.strictEqual(res.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');
    });
  });

  describe('8. FY 2026-27 Section 50AA Rule Behavior & Statutory Documentation', () => {
    it('applies statutory Section 50AA classification in FY 2026-27 with rule versioning', () => {
      const acq = new Date('2024-05-01T00:00:00Z');
      const disposalFY27 = new Date('2026-06-15T00:00:00Z');

      const res = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        section50AAEligible: true,
      });

      assert.strictEqual(res.resolutionStatus, 'RESOLVED');
      assert.strictEqual(res.classification, 'SHORT_TERM');
      assert.strictEqual(res.taxRuleVersion, 'IN_TAX_FY_2026_27');
      assert.ok(res.rule.stcgRateDescription.includes('Section 50AA'));
      assert.ok(res.rule.notes.includes('Section 50AA'));
    });

    it('enforces FY 2026-27 statutory threshold tests (>65% debt and money market, >=65% qualifying fund-of-funds)', () => {
      const acq = new Date('2024-05-01T00:00:00Z');
      const disposalFY27 = new Date('2026-06-15T00:00:00Z');

      // --- DIRECT DEBT / MONEY-MARKET TESTS (> 65.00% strictly) ---
      // Direct Debt Test 1: Exactly 65.00% debt/money-market -> NOT Section 50AA (statutory requirement is MORE THAN 65%)
      const resExact65Debt = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        debtMoneyMarketAllocationPercent: 65.00,
      });
      assert.strictEqual(resExact65Debt.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resExact65Debt.classification, 'LONG_TERM'); // Held > 24 months
      assert.strictEqual(resExact65Debt.rule.holdingPeriodMonthsThreshold, 24);
      assert.strictEqual(resExact65Debt.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');

      // Direct Debt Test 2: < 65.00% debt/money-market (e.g. 60.00%) -> NOT Section 50AA
      const resUnder65Debt = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        debtMoneyMarketAllocationPercent: 60.00,
      });
      assert.strictEqual(resUnder65Debt.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resUnder65Debt.classification, 'LONG_TERM');
      assert.strictEqual(resUnder65Debt.rule.holdingPeriodMonthsThreshold, 24);

      // Direct Debt Test 3: > 65.00% debt/money-market (e.g. 65.01%) -> Section 50AA eligible
      const resJustOver65Debt = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        debtMoneyMarketAllocationPercent: 65.01,
      });
      assert.strictEqual(resJustOver65Debt.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resJustOver65Debt.classification, 'SHORT_TERM');
      assert.strictEqual(resJustOver65Debt.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resJustOver65Debt.rule.stcgRateDescription.includes('Section 50AA'));

      // Direct Debt Test 4: > 65.00% debt/money-market (e.g. 80.00%) -> Section 50AA eligible
      const resOver65Debt = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        debtMoneyMarketAllocationPercent: 80.00,
      });
      assert.strictEqual(resOver65Debt.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resOver65Debt.classification, 'SHORT_TERM');
      assert.strictEqual(resOver65Debt.rule.holdingPeriodMonthsThreshold, 0);

      // --- QUALIFYING FUND-OF-FUNDS (FOF) TESTS (>= 65.00% strictly) ---
      // FOF Test 1: 64.99% qualifying fund-of-funds -> NOT ELIGIBLE (< 65%)
      const resFOF64_99 = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        qualifyingSpecifiedFundAllocationPercent: 64.99,
      });
      assert.strictEqual(resFOF64_99.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resFOF64_99.classification, 'LONG_TERM');
      assert.strictEqual(resFOF64_99.rule.holdingPeriodMonthsThreshold, 24);
      assert.strictEqual(resFOF64_99.rule.ltcgRateDescription, '12.5% without indexation (Sec 112)');

      // FOF Test 2: 65.00% qualifying fund-of-funds -> ELIGIBLE (65% or more)
      const resFOF65_00 = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        qualifyingSpecifiedFundAllocationPercent: 65.00,
      });
      assert.strictEqual(resFOF65_00.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resFOF65_00.classification, 'SHORT_TERM');
      assert.strictEqual(resFOF65_00.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resFOF65_00.rule.stcgRateDescription.includes('Section 50AA'));

      // FOF Test 3: 65.01% qualifying fund-of-funds -> ELIGIBLE (65% or more)
      const resFOF65_01 = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        qualifyingSpecifiedFundAllocationPercent: 65.01,
      });
      assert.strictEqual(resFOF65_01.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resFOF65_01.classification, 'SHORT_TERM');
      assert.strictEqual(resFOF65_01.rule.holdingPeriodMonthsThreshold, 0);
      assert.ok(resFOF65_01.rule.stcgRateDescription.includes('Section 50AA'));

      // FOF Test 4: 70.00% qualifying fund-of-funds -> ELIGIBLE
      const resFOF70 = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        qualifyingSpecifiedFundAllocationPercent: 70.00,
      });
      assert.strictEqual(resFOF70.resolutionStatus, 'RESOLVED');
      assert.strictEqual(resFOF70.classification, 'SHORT_TERM');
      assert.strictEqual(resFOF70.rule.holdingPeriodMonthsThreshold, 0);

      // --- MISSING METADATA / UNRESOLVED TESTS ---
      // Missing allocation metadata returns UNRESOLVED_TAX_CLASSIFICATION
      const resMissingFY27 = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27);
      assert.strictEqual(resMissingFY27.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(resMissingFY27.unresolvedReason, 'MISSING_SECTION_50AA_ELIGIBILITY');

      // FOF allocation explicitly null/undefined returns UNRESOLVED_TAX_CLASSIFICATION
      const resNullFOF = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        qualifyingSpecifiedFundAllocationPercent: null,
      });
      assert.strictEqual(resNullFOF.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(resNullFOF.unresolvedReason, 'MISSING_SECTION_50AA_ELIGIBILITY');

      // Legacy equityAllocationPercent <= 35 alone does NOT make it eligible in FY 2026-27 without debt allocation
      const resLegacyShortcut = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposalFY27, {
        equityAllocationPercent: 20,
      });
      assert.strictEqual(resLegacyShortcut.resolutionStatus, 'UNRESOLVED_TAX_CLASSIFICATION');
      assert.strictEqual(resLegacyShortcut.unresolvedReason, 'MISSING_SECTION_50AA_ELIGIBILITY');
    });

    it('exposes comprehensive statutory Section 50AA rule details and citations', () => {
      const detail = getSection50AARuleDetail();
      assert.ok(detail.ruleName.includes('Section 50AA'));
      assert.strictEqual(detail.effectiveDate, '2026-04-01');
      assert.ok(detail.applicableInstruments.some(inst => inst.includes('Specified Mutual Funds')));
      assert.ok(detail.applicableInstruments.some(inst => inst.includes('Unlisted Bonds and Debentures')));
      assert.ok(detail.measurementMethod.includes('debtMoneyMarketAllocationPercent > 65.00%'));
      assert.ok(detail.measurementMethod.includes('qualifyingSpecifiedFundAllocationPercent >= 65.00%'));
      assert.strictEqual(
        detail.taxTreatment,
        'Deemed Short-Term Capital Gains (STCG) taxable at applicable investor income slab rates without indexation benefit.'
      );
      assert.ok(detail.statutoryAct.includes('Finance Act, 2023'));
      assert.ok(detail.statutoryAct.includes('Finance (No. 2) Act, 2024'));
      assert.strictEqual(detail.officialSource, 'Income Tax Department, Government of India (Ministry of Finance)');
      assert.ok(detail.documentationNotes.length >= 3);
    });
  });

  describe('9. API Contract Hardening & Isolation (capitalGainsSummary, statutoryRateBenchmark, user isolation)', () => {
    it('ensures API contract adheres strictly to statutory names and excludes estimatedTaxLiability', async () => {
      const summary = await TaxReportingService.getTaxSummary(userId1, 'FY 2024-25');

      // capitalGainsSummary contract
      assert.ok(summary.capitalGainsSummary, 'capitalGainsSummary must be present');
      assert.ok('section111AGains' in summary.capitalGainsSummary);
      assert.ok('section112AGains' in summary.capitalGainsSummary);
      assert.ok('section112Gains' in summary.capitalGainsSummary);
      assert.ok('section50AAGains' in summary.capitalGainsSummary);
      assert.ok('otherSTCG' in summary.capitalGainsSummary);
      assert.ok('otherLTCG' in summary.capitalGainsSummary);
      assert.ok('capitalLosses' in summary.capitalGainsSummary);
      assert.ok('dividendIncome' in summary.capitalGainsSummary);
      assert.ok('unresolvedAmount' in summary.capitalGainsSummary);
      assert.ok('totalTaxRelevantGains' in summary.capitalGainsSummary);

      // statutoryRateBenchmark contract
      assert.ok(summary.statutoryRateBenchmark, 'statutoryRateBenchmark must be present');
      assert.ok('stcgBenchmark' in summary.statutoryRateBenchmark);
      assert.ok('ltcgBenchmark' in summary.statutoryRateBenchmark);
      assert.ok('totalBenchmark' in summary.statutoryRateBenchmark);
      assert.ok('disclaimer' in summary.statutoryRateBenchmark);
      assert.ok(summary.statutoryRateBenchmark.disclaimer.includes('NOT FINAL TAX LIABILITY'));

      // HARD CONTRACT CHECK: estimatedTaxLiability must NOT exist on the returned object
      assert.strictEqual(
        (summary as any).estimatedTaxLiability,
        undefined,
        'estimatedTaxLiability must be completely removed from API summary'
      );
    });

    it('strictly isolates tax calculations and reporting between users', async () => {
      // User 1 summary
      const summaryUser1 = await TaxReportingService.getTaxSummary(userId1, 'FY 2024-25');
      // User 2 summary
      const summaryUser2 = await TaxReportingService.getTaxSummary(userId2, 'FY 2024-25');

      // User 1 has real transactions from earlier tests
      assert.notStrictEqual(summaryUser1.totalProceeds, '0.00');

      // User 2 has no transactions and should be completely empty and 0.00
      assert.strictEqual(summaryUser2.totalProceeds, '0.00');
      assert.strictEqual(summaryUser2.totalRealizedGain, '0.00');
      assert.strictEqual(summaryUser2.capitalGainsSummary.section111AGains, '0.00');
      assert.strictEqual(summaryUser2.capitalGainsSummary.totalTaxRelevantGains, '0.00');
      assert.strictEqual(summaryUser2.statutoryRateBenchmark.totalBenchmark, '0.00');

      // Tax lots isolation
      const lotsUser1 = await TaxReportingService.getTaxLots(userId1, { financialYear: 'FY 2024-25' });
      const lotsUser2 = await TaxReportingService.getTaxLots(userId2, { financialYear: 'FY 2024-25' });
      assert.ok(lotsUser1.length > 0);
      assert.strictEqual(lotsUser2.length, 0);
    });
  });

  describe('10. Statutory Date Gates & Mandatory Asset Matrix (SMF, Unlisted Debt, MLD)', () => {
    describe('A. Specified Mutual Funds (SMF)', () => {
      it('statutory grandfathering: units acquired before 2023-04-01 are NOT Section 50AA even if section50AAEligible is true', () => {
        const acq = new Date('2022-05-01T00:00:00Z'); // Acquired pre-April 1, 2023, held > 24 months
        const disposal = new Date('2024-08-01T00:00:00Z');

        // Explicit section50AAEligible: true must NOT override the statutory cutoff (April 1, 2023)
        const check = isSection50AAEligible(
          { taxAssetType: 'DEBT_MUTUAL_FUND', section50AAEligible: true },
          acq,
          disposal
        );
        assert.strictEqual(check.eligible, false, 'Pre-2023-04-01 acquisition cannot be deemed under Section 50AA');
        assert.strictEqual(check.unresolvedReason, null);

        // classifyTaxLot verification
        const res = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposal, { section50AAEligible: true });
        assert.strictEqual(res.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res.classification, 'LONG_TERM');
        assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 24);
        assert.notStrictEqual(res.rule.holdingPeriodMonthsThreshold, 0);
      });

      it('units acquired on or after 2023-04-01 with explicit metadata or >65% debt allocation are Section 50AA eligible', () => {
        const acq = new Date('2023-05-10T00:00:00Z');
        const disposal = new Date('2024-08-01T00:00:00Z');

        const check = isSection50AAEligible(
          { taxAssetType: 'DEBT_MUTUAL_FUND', section50AAEligible: true },
          acq,
          disposal
        );
        assert.strictEqual(check.eligible, true);

        const res = classifyTaxLot('DEBT_MUTUAL_FUND', acq, disposal, { section50AAEligible: true });
        assert.strictEqual(res.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res.classification, 'SHORT_TERM');
        assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 0);
      });

      it('units acquired on or after 2023-04-01 with debtAlloc <= 65% and fofAlloc < 65% are NOT Section 50AA', () => {
        const acq = new Date('2023-05-10T00:00:00Z');
        const disposal = new Date('2026-06-01T00:00:00Z'); // FY 2026-27

        const check = isSection50AAEligible(
          {
            taxAssetType: 'DEBT_MUTUAL_FUND',
            debtMoneyMarketAllocationPercent: 60,
            qualifyingSpecifiedFundAllocationPercent: 50,
          },
          acq,
          disposal
        );
        assert.strictEqual(check.eligible, false);
      });
    });

    describe('B. Unlisted Bonds & Debentures Statutory Date Gate (2024-07-23)', () => {
      it('statutory date gate: disposal before 2024-07-23 is NOT Section 50AA even if section50AAEligible is true', () => {
        const acq = new Date('2023-01-10T00:00:00Z');
        const dispBeforeJuly23 = new Date('2024-07-22T23:59:59Z');

        // Context with explicit section50AAEligible: true
        const check = isSection50AAEligible(
          { taxAssetType: 'UNLISTED_BOND', section50AAEligible: true },
          acq,
          dispBeforeJuly23
        );
        assert.strictEqual(check.eligible, false, 'Statutory cutoff 2024-07-23 must override explicit metadata');

        // classifyTaxLot test
        const res = classifyTaxLot('UNLISTED_BOND', acq, dispBeforeJuly23, { section50AAEligible: true });
        assert.strictEqual(res.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res.taxRuleVersion, 'IN_TAX_PRE_JULY_2024');
        assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 36);
        assert.strictEqual(res.rule.ltcgRateDescription, '20% with indexation (Sec 112)');
      });

      it('statutory date gate: disposal on or after 2024-07-23 IS Section 50AA even if section50AAEligible is false', () => {
        const acq = new Date('2023-01-10T00:00:00Z');
        const dispOnCutoff = new Date('2024-07-23T00:00:00Z');
        const dispAfterCutoff = new Date('2024-11-15T00:00:00Z');

        // 2024-07-23 boundary test
        const checkOnCutoff = isSection50AAEligible(
          { taxAssetType: 'UNLISTED_BOND', section50AAEligible: false },
          acq,
          dispOnCutoff
        );
        assert.strictEqual(checkOnCutoff.eligible, true, 'July 23, 2024 disposal falls under Section 50AA by statute');

        const checkAfterCutoff = isSection50AAEligible(
          { taxAssetType: 'UNLISTED_DEBENTURE', section50AAEligible: false },
          acq,
          dispAfterCutoff
        );
        assert.strictEqual(checkAfterCutoff.eligible, true, 'Post-July 23, 2024 disposal falls under Section 50AA by statute');

        // classifyTaxLot verification
        const res = classifyTaxLot('UNLISTED_DEBENTURE', acq, dispAfterCutoff, { section50AAEligible: false });
        assert.strictEqual(res.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res.classification, 'SHORT_TERM');
        assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 0);
        assert.ok(res.rule.stcgRateDescription.includes('Section 50AA'));
      });

      it('listed bond/debenture is NOT eligible for Section 50AA', () => {
        const check = isSection50AAEligible(
          { taxAssetType: 'BOND', isListed: true },
          new Date('2023-01-01T00:00:00Z'),
          new Date('2024-08-01T00:00:00Z')
        );
        assert.strictEqual(check.eligible, false);
      });

      it('missing listing status returns UNRESOLVED with MISSING_LISTING_STATUS_FOR_SECTION_50AA', () => {
        const check = isSection50AAEligible(
          { taxAssetType: 'DEBENTURE' },
          new Date('2023-01-01T00:00:00Z'),
          new Date('2024-08-01T00:00:00Z')
        );
        assert.strictEqual(check.eligible, null);
        assert.strictEqual(check.unresolvedReason, 'MISSING_LISTING_STATUS_FOR_SECTION_50AA');
      });
    });

    describe('C. Market Linked Debentures (MLD) Statutory Logic & Classification', () => {
      it('statutory date gate: MLD transferred before 2023-04-01 is NOT Section 50AA even if section50AAEligible is true', () => {
        const acq = new Date('2021-01-10T00:00:00Z');
        const dispBeforeApril2023 = new Date('2023-03-31T23:59:59Z');

        const check = isSection50AAEligible(
          { taxAssetType: 'MARKET_LINKED_DEBENTURE', section50AAEligible: true },
          acq,
          dispBeforeApril2023
        );
        assert.strictEqual(check.eligible, false, 'Pre-2023-04-01 disposal of MLD was not under Section 50AA');

        const res = classifyTaxLot('MARKET_LINKED_DEBENTURE', acq, dispBeforeApril2023, { section50AAEligible: true });
        assert.strictEqual(res.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 12);
        assert.strictEqual(res.rule.ltcgRateDescription, '10% without indexation (Sec 112)');
      });

      it('MLD transferred on or after 2023-04-01 is deemed STCG at slab rates under Section 50AA', () => {
        const acq = new Date('2022-01-10T00:00:00Z');
        const dispPostApril2023 = new Date('2023-04-01T00:00:00Z');
        const disp2024 = new Date('2024-05-15T00:00:00Z');
        const dispFY27 = new Date('2026-07-20T00:00:00Z');

        // On cutoff (2023-04-01)
        const checkCutoff = isSection50AAEligible(
          { taxAssetType: 'MARKET_LINKED_DEBENTURE' },
          acq,
          dispPostApril2023
        );
        assert.strictEqual(checkCutoff.eligible, true);

        // Post cutoff with section50AAEligible: false (cannot disable statute)
        const checkFalse = isSection50AAEligible(
          { taxAssetType: 'MARKET_LINKED_DEBENTURE', section50AAEligible: false },
          acq,
          disp2024
        );
        assert.strictEqual(checkFalse.eligible, true);

        // classifyTaxLot on MLD in FY 2024-25
        const res2024 = classifyTaxLot('MARKET_LINKED_DEBENTURE', acq, disp2024);
        assert.strictEqual(res2024.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res2024.classification, 'SHORT_TERM');
        assert.strictEqual(res2024.rule.holdingPeriodMonthsThreshold, 0);
        assert.ok(res2024.rule.notes.includes('Market Linked Debentures'));

        // classifyTaxLot on MLD in FY 2026-27
        const resFY27 = classifyTaxLot('MARKET_LINKED_DEBENTURE', acq, dispFY27);
        assert.strictEqual(resFY27.resolutionStatus, 'RESOLVED');
        assert.strictEqual(resFY27.classification, 'SHORT_TERM');
        assert.strictEqual(resFY27.rule.holdingPeriodMonthsThreshold, 0);
        assert.strictEqual(resFY27.taxRuleVersion, 'IN_TAX_FY_2026_27');
      });

      it('MLD is strictly distinct: MLD ≠ UNLISTED_BOND ≠ UNLISTED_DEBENTURE', () => {
        // inferTaxAssetType checks
        const inferredFromItype = inferTaxAssetType({ instrumentType: 'MLD', name: 'ABC Capital MLD Series 1' });
        assert.strictEqual(inferredFromItype, 'MARKET_LINKED_DEBENTURE');

        const inferredFromExplicitMLD = inferTaxAssetType({ taxAssetType: 'MLD' });
        assert.strictEqual(inferredFromExplicitMLD, 'MARKET_LINKED_DEBENTURE');

        const inferredFromName = inferTaxAssetType({
          instrumentType: 'DEBENTURE',
          name: 'HDFC Market Linked Debenture 2025',
        });
        assert.strictEqual(inferredFromName, 'MARKET_LINKED_DEBENTURE');

        // Ensure distinct from UNLISTED_DEBENTURE
        const inferredUnlistedDeb = inferTaxAssetType({
          instrumentType: 'UNLISTED_DEBENTURE',
          name: 'Tata Steel Unlisted Debenture',
        });
        assert.strictEqual(inferredUnlistedDeb, 'UNLISTED_DEBENTURE');
        assert.notStrictEqual(inferredUnlistedDeb, 'MARKET_LINKED_DEBENTURE');

        // Verify distinct rules exist across all versions
        const ruleFY27 = getTaxRule('IN_TAX_FY_2026_27', 'MARKET_LINKED_DEBENTURE');
        assert.strictEqual(ruleFY27.assetType, 'MARKET_LINKED_DEBENTURE');
        assert.ok(ruleFY27.notes.includes('Market Linked Debentures'));

        const rulePostJuly = getTaxRule('IN_TAX_POST_JULY_2024', 'MARKET_LINKED_DEBENTURE');
        assert.strictEqual(rulePostJuly.assetType, 'MARKET_LINKED_DEBENTURE');
        assert.ok(rulePostJuly.notes.includes('Market Linked Debentures'));

        const rulePreJuly = getTaxRule('IN_TAX_PRE_JULY_2024', 'MARKET_LINKED_DEBENTURE');
        assert.strictEqual(rulePreJuly.assetType, 'MARKET_LINKED_DEBENTURE');
        assert.ok(rulePreJuly.notes.includes('Market Linked Debentures'));
      });
    });

    describe('D. MLD Precedence Over Stale Tax Asset Type (Phase 9 Final Fix)', () => {
      it('Test 1: instrumentType = MLD, taxAssetType = UNLISTED_BOND -> MARKET_LINKED_DEBENTURE', () => {
        const inferred = inferTaxAssetType({
          instrumentType: 'MLD',
          taxAssetType: 'UNLISTED_BOND',
        });
        assert.strictEqual(inferred, 'MARKET_LINKED_DEBENTURE');
      });

      it('Test 2: instrumentType = MLD, taxAssetType = UNLISTED_DEBENTURE -> MARKET_LINKED_DEBENTURE', () => {
        const inferred = inferTaxAssetType({
          instrumentType: 'MLD',
          taxAssetType: 'UNLISTED_DEBENTURE',
        });
        assert.strictEqual(inferred, 'MARKET_LINKED_DEBENTURE');
      });

      it('Test 3: instrumentType = MARKET_LINKED_DEBENTURE, taxAssetType = UNLISTED_DEBENTURE -> MARKET_LINKED_DEBENTURE', () => {
        const inferred = inferTaxAssetType({
          instrumentType: 'MARKET_LINKED_DEBENTURE',
          taxAssetType: 'UNLISTED_DEBENTURE',
        });
        assert.strictEqual(inferred, 'MARKET_LINKED_DEBENTURE');
      });

      it('Test 4: verify MLD still receives its existing Section 50AA treatment after classification', () => {
        const inferred = inferTaxAssetType({
          instrumentType: 'MLD',
          taxAssetType: 'UNLISTED_BOND',
        });
        assert.strictEqual(inferred, 'MARKET_LINKED_DEBENTURE');

        const acq = new Date('2023-01-10T00:00:00Z');
        const dispPostApril2023 = new Date('2024-05-15T00:00:00Z');
        const res = classifyTaxLot(inferred, acq, dispPostApril2023, { instrumentType: 'MLD' });

        assert.strictEqual(res.resolutionStatus, 'RESOLVED');
        assert.strictEqual(res.classification, 'SHORT_TERM');
        assert.strictEqual(res.rule.holdingPeriodMonthsThreshold, 0);
        assert.strictEqual(res.rule.stcgRateDescription, 'Slab Rate (Section 50AA deemed STCG)');
        assert.ok(res.rule.notes.includes('Market Linked Debentures'));
      });

      it('Test 5: verify ordinary instrumentType = UNLISTED_BOND, taxAssetType = UNLISTED_BOND still follows the unlisted-bond rule', () => {
        const inferred = inferTaxAssetType({
          instrumentType: 'UNLISTED_BOND',
          taxAssetType: 'UNLISTED_BOND',
        });
        assert.strictEqual(inferred, 'UNLISTED_BOND');

        // Pre-July 23, 2024 disposal: 36 months threshold, 20% with indexation
        const dispPreJuly = new Date('2024-07-20T00:00:00Z');
        const resPre = classifyTaxLot(inferred, new Date('2021-01-01T00:00:00Z'), dispPreJuly);
        assert.strictEqual(resPre.resolutionStatus, 'RESOLVED');
        assert.strictEqual(resPre.classification, 'LONG_TERM');
        assert.strictEqual(resPre.rule.holdingPeriodMonthsThreshold, 36);
        assert.strictEqual(resPre.rule.ltcgRateDescription, '20% with indexation (Sec 112)');

        // Post-July 23, 2024 disposal: Section 50AA deemed STCG
        const dispPostJuly = new Date('2024-07-25T00:00:00Z');
        const resPost = classifyTaxLot(inferred, new Date('2021-01-01T00:00:00Z'), dispPostJuly);
        assert.strictEqual(resPost.resolutionStatus, 'RESOLVED');
        assert.strictEqual(resPost.classification, 'SHORT_TERM');
        assert.strictEqual(resPost.rule.holdingPeriodMonthsThreshold, 0);
        assert.ok(resPost.rule.stcgRateDescription.includes('Section 50AA'));
      });

      it('Test 6: verify ordinary instrumentType = UNLISTED_DEBENTURE, taxAssetType = UNLISTED_DEBENTURE still follows the unlisted-debenture rule', () => {
        const inferred = inferTaxAssetType({
          instrumentType: 'UNLISTED_DEBENTURE',
          taxAssetType: 'UNLISTED_DEBENTURE',
        });
        assert.strictEqual(inferred, 'UNLISTED_DEBENTURE');

        // Pre-July 23, 2024 disposal: 36 months threshold, 20% with indexation
        const dispPreJuly = new Date('2024-07-20T00:00:00Z');
        const resPre = classifyTaxLot(inferred, new Date('2021-01-01T00:00:00Z'), dispPreJuly);
        assert.strictEqual(resPre.resolutionStatus, 'RESOLVED');
        assert.strictEqual(resPre.classification, 'LONG_TERM');
        assert.strictEqual(resPre.rule.holdingPeriodMonthsThreshold, 36);
        assert.strictEqual(resPre.rule.ltcgRateDescription, '20% with indexation (Sec 112)');

        // Post-July 23, 2024 disposal: Section 50AA deemed STCG
        const dispPostJuly = new Date('2024-07-25T00:00:00Z');
        const resPost = classifyTaxLot(inferred, new Date('2021-01-01T00:00:00Z'), dispPostJuly);
        assert.strictEqual(resPost.resolutionStatus, 'RESOLVED');
        assert.strictEqual(resPost.classification, 'SHORT_TERM');
        assert.strictEqual(resPost.rule.holdingPeriodMonthsThreshold, 0);
        assert.ok(resPost.rule.stcgRateDescription.includes('Section 50AA'));
      });
    });
  });
});

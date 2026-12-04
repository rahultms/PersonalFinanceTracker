import Decimal from 'decimal.js';
import { getRawPgClient } from '../db/index.ts';
import { TaxEngineService } from './tax-engine.service.ts';
import {
  MANDATORY_TAX_DISCLAIMER,
  getFinancialYearForDate,
  getCurrentIndianFinancialYear,
  getLtcgExemptionLimit,
} from '../utils/tax-rules.ts';

export interface TaxYearSummary {
  financialYear: string;
  totalProceeds: string;
  totalCostBasis: string;
  totalAcquisitionExpenses: string;
  totalAcquisitionCost: string;
  totalTransferExpenses: string;
  totalApplicableFees: string;
  totalDeductibleExpenses: string;
  totalNonDeductibleStt: string;
  totalRealizedGain: string;
  stcgGross: string;
  ltcgGross: string;
  equityLtcgGross: string;
  equityLtcgExemptionLimit: string;
  equityLtcgExemptionApplied: string;
  equityLtcgTaxable: string;
  otherLtcgGross: string;
  totalTaxableLtcg: string;
  // Specific statutory capital gains breakdown
  capitalGainsSchedule: {
    stcgSec111A: {
      gains: string;
      applicableRate: string;
      statutorySection: string;
      description: string;
    };
    stcgSec50AA: {
      gains: string;
      applicableRate: string;
      statutorySection: string;
      description: string;
    };
    stcgOtherSlab: {
      gains: string;
      applicableRate: string;
      statutorySection: string;
      description: string;
    };
    ltcgSec112A: {
      grossGains: string;
      exemptionLimit: string;
      exemptionApplied: string;
      taxableGains: string;
      applicableRate: string;
      statutorySection: string;
      description: string;
    };
    ltcgSec112: {
      grossGains: string;
      taxableGains: string;
      applicableRate: string;
      statutorySection: string;
      description: string;
    };
    expenseSummary: {
      allowableAcquisitionExpensesSec48: string;
      allowableTransferExpensesSec48: string;
      allowableDeductionsSec48: string;
      nonDeductibleSttChapterVII: string;
      notes: string;
    };
  };
  // Separate Dividend Income under Section 56(2)(i)
  dividendIncome: {
    totalDividends: string;
    count: number;
    statutorySection: string;
    taxTreatment: string;
  };
  // Auditable Unresolved Lots Tracking
  unresolvedAcquisitions: {
    count: number;
    unallocatedQuantity: string;
    unallocatedProceeds: string;
    status: 'CLEAN' | 'ACTION_REQUIRED';
    auditNote: string;
  };
  unresolvedTaxClassifications: {
    count: number;
    status: 'CLEAN' | 'ACTION_REQUIRED';
    auditNote: string;
  };
  // Indicative tax schedule reference (without fabricated surcharges/cess)
  taxRelevantGainsSummary: {
    stcg20PercentBase: string;
    stcgSlabRateBase: string;
    ltcg12_5PercentBase: string;
    exemptEquityLtcg: string;
    totalTaxRelevantGains: string;
    inclusionsExclusionsNote: string;
  };
  // Capital gains summary with explicit statutory gain bases
  capitalGainsSummary: {
    section111AGains: string;
    section112AGains: string;
    section112Gains: string;
    section50AAGains: string;
    otherSTCG: string;
    otherLTCG: string;
    capitalLosses: string;
    dividendIncome: string;
    unresolvedAmount: string;
    stcgGross: string;
    ltcgGross: string;
    totalGains: string;
    totalTaxableLtcg: string;
    exemptEquityLtcg: string;
    totalTaxRelevantGains: string;
  };
  // Indicative Statutory Rate Benchmark (NOT FINAL TAX LIABILITY)
  statutoryRateBenchmark: {
    stcgBenchmark: string;
    ltcgBenchmark: string;
    totalBenchmark: string;
    disclaimer: string;
  };
  quarterlyBreakdown: {
    q1_apr_jun: { stcg: string; ltcg: string; total: string };
    q2_jul_sep: { stcg: string; ltcg: string; total: string };
    q3_oct_dec: { stcg: string; ltcg: string; total: string };
    q4_jan_mar: { stcg: string; ltcg: string; total: string };
  };
  assetClassBreakdown: Array<{
    assetClass: string;
    taxAssetType: string;
    stcg: string;
    ltcg: string;
    totalGain: string;
    lotsCount: number;
  }>;
  lotsCount: number;
  resolvedLotsCount: number;
  unresolvedLotsCount: number;
  disclaimer: string;
}

export class TaxReportingService {
  /**
   * List all financial years available for the user
   */
  static async getAvailableFinancialYears(userId: string): Promise<string[]> {
    const client = await getRawPgClient();
    
    // Check years from tax_realizations and transactions
    const res = await client.query(
      `SELECT DISTINCT tax_year as "taxYear"
       FROM tax_realizations
       WHERE user_id = $1
       ORDER BY tax_year DESC`,
      [userId]
    );

    const years = res.rows.map((r: any) => r.taxYear).filter(Boolean);
    const currentFY = getCurrentIndianFinancialYear();

    if (!years.includes(currentFY)) {
      years.unshift(currentFY);
    }

    return Array.from(new Set(years));
  }

  /**
   * Get detailed lots report for a specific financial year
   */
  static async getTaxLots(
    userId: string,
    options: {
      financialYear?: string;
      classification?: 'SHORT_TERM' | 'LONG_TERM';
      assetClass?: string;
      instrumentId?: string;
      limit?: number;
      offset?: number;
    } = {}
  ) {
    const client = await getRawPgClient();
    const financialYear = options.financialYear || getCurrentIndianFinancialYear();

    const conditions: string[] = ['tr.user_id = $1'];
    const params: any[] = [userId];

    if (financialYear && financialYear !== 'ALL') {
      params.push(financialYear);
      conditions.push(`tr.tax_year = $${params.length}`);
    }

    if (options.classification) {
      params.push(options.classification);
      conditions.push(`tr.classification = $${params.length}`);
    }

    if (options.assetClass) {
      params.push(options.assetClass);
      conditions.push(`tr.asset_class = $${params.length}`);
    }

    if (options.instrumentId) {
      params.push(options.instrumentId);
      conditions.push(`tr.instrument_id = $${params.length}`);
    }

    const query = `
      SELECT tr.id,
             tr.user_id as "userId",
             tr.investment_account_id as "investmentAccountId",
             acc.name as "accountName",
             tr.instrument_id as "instrumentId",
             inst.name as "instrumentName",
             inst.symbol,
             inst.isin,
             inst.instrument_type as "instrumentType",
             tr.sell_transaction_id as "sellTransactionId",
             tr.buy_transaction_id as "buyTransactionId",
             tr.lot_index as "lotIndex",
             tr.matched_quantity::text as "matchedQuantity",
             tr.acquisition_date as "acquisitionDate",
             tr.disposal_date as "disposalDate",
             tr.acquisition_price::text as "acquisitionPrice",
             tr.acquisition_expenses::text as "acquisitionExpenses",
             tr.acquisition_cost::text as "acquisitionCost",
             tr.disposal_price::text as "disposalPrice",
             tr.cost_basis::text as "costBasis",
             tr.sale_proceeds::text as "saleProceeds",
             tr.transfer_expenses::text as "transferExpenses",
             tr.applicable_fees::text as "applicableFees",
             tr.deductible_expenses::text as "deductibleExpenses",
             tr.non_deductible_stt::text as "nonDeductibleStt",
             tr.realized_gain::text as "realizedGain",
             tr.holding_period_days as "holdingPeriodDays",
             tr.classification,
             tr.tax_asset_type as "taxAssetType",
             tr.asset_class as "assetClass",
             tr.tax_year as "taxYear",
             tr.tax_rule_version as "taxRuleVersion",
             tr.applicable_tax_rate as "applicableTaxRate",
             tr.resolution_status as "resolutionStatus",
             tr.unresolved_reason as "unresolvedReason"
      FROM tax_realizations tr
      LEFT JOIN investment_instruments inst ON tr.instrument_id = inst.id
      LEFT JOIN accounts acc ON tr.investment_account_id = acc.id
      WHERE ${conditions.join(' AND ')}
      ORDER BY tr.disposal_date DESC, tr.lot_index ASC
      LIMIT ${options.limit || 500}
      OFFSET ${options.offset || 0}
    `;

    const res = await client.query(query, params);
    return res.rows;
  }

  /**
   * Get full aggregated tax summary for a given financial year
   */
  static async getTaxSummary(
    userId: string,
    financialYear?: string
  ): Promise<TaxYearSummary> {
    const targetFY = financialYear || getCurrentIndianFinancialYear();
    const client = await getRawPgClient();

    // Query all tax realizations for this user and financial year
    const res = await client.query(
      `SELECT tr.matched_quantity::text as "matchedQuantity",
              tr.acquisition_date as "acquisitionDate",
              tr.disposal_date as "disposalDate",
              tr.acquisition_price::text as "acquisitionPrice",
              tr.acquisition_expenses::text as "acquisitionExpenses",
              tr.acquisition_cost::text as "acquisitionCost",
              tr.disposal_price::text as "disposalPrice",
              tr.cost_basis::text as "costBasis",
              tr.sale_proceeds::text as "saleProceeds",
              tr.transfer_expenses::text as "transferExpenses",
              tr.applicable_fees::text as "applicableFees",
              tr.deductible_expenses::text as "deductibleExpenses",
              tr.non_deductible_stt::text as "nonDeductibleStt",
              tr.realized_gain::text as "realizedGain",
              tr.holding_period_days as "holdingPeriodDays",
              tr.classification,
              tr.tax_asset_type as "taxAssetType",
              tr.asset_class as "assetClass",
              tr.tax_rule_version as "taxRuleVersion",
              tr.applicable_tax_rate as "applicableTaxRate",
              tr.resolution_status as "resolutionStatus",
              tr.unresolved_reason as "unresolvedReason"
       FROM tax_realizations tr
       WHERE tr.user_id = $1 AND tr.tax_year = $2`,
      [userId, targetFY]
    );

    let totalProceeds = new Decimal(0);
    let totalCostBasis = new Decimal(0);
    let totalAcquisitionExpenses = new Decimal(0);
    let totalAcquisitionCost = new Decimal(0);
    let totalTransferExpenses = new Decimal(0);
    let totalFees = new Decimal(0);
    let totalDeductibleExpenses = new Decimal(0);
    let totalNonDeductibleStt = new Decimal(0);
    let totalGain = new Decimal(0);

    let stcgGross = new Decimal(0);
    let ltcgGross = new Decimal(0);
    let equityLtcgGross = new Decimal(0);
    let otherLtcgGross = new Decimal(0);

    // Statutory schedules
    let stcgSec111AGains = new Decimal(0);
    let stcgSec50AAGains = new Decimal(0);
    let stcgOtherSlabGains = new Decimal(0);
    let ltcgSec112AGains = new Decimal(0);
    let ltcgSec112Gains = new Decimal(0);

    // Unresolved lot tracking
    let unresolvedAcquisitionsCount = 0;
    let unresolvedClassificationsCount = 0;
    let unresolvedQty = new Decimal(0);
    let unresolvedProceeds = new Decimal(0);
    let capitalLosses = new Decimal(0);

    // Quarterly breakdown for advance tax
    const quarters = {
      q1: { stcg: new Decimal(0), ltcg: new Decimal(0) }, // Apr 1 - Jun 30
      q2: { stcg: new Decimal(0), ltcg: new Decimal(0) }, // Jul 1 - Sep 30
      q3: { stcg: new Decimal(0), ltcg: new Decimal(0) }, // Oct 1 - Dec 31
      q4: { stcg: new Decimal(0), ltcg: new Decimal(0) }, // Jan 1 - Mar 31
    };

    // Asset class breakdown map
    const assetClassMap = new Map<string, {
      assetClass: string;
      taxAssetType: string;
      stcg: Decimal;
      ltcg: Decimal;
      totalGain: Decimal;
      lotsCount: number;
    }>();

    for (const row of res.rows) {
      if (row.resolutionStatus === 'UNRESOLVED_ACQUISITION') {
        unresolvedAcquisitionsCount += 1;
        unresolvedQty = unresolvedQty.plus(new Decimal(row.matchedQuantity || '0'));
        unresolvedProceeds = unresolvedProceeds.plus(new Decimal(row.saleProceeds || '0'));
        // Excluded from taxable realized gains until buy records are matched
        continue;
      }

      if (row.resolutionStatus === 'UNRESOLVED_TAX_CLASSIFICATION') {
        unresolvedClassificationsCount += 1;
        unresolvedQty = unresolvedQty.plus(new Decimal(row.matchedQuantity || '0'));
        unresolvedProceeds = unresolvedProceeds.plus(new Decimal(row.saleProceeds || '0'));
        // Excluded from taxable realized gains until tax classification metadata is resolved
        continue;
      }

      const proceeds = new Decimal(row.saleProceeds || '0');
      const cost = new Decimal(row.costBasis || '0');
      const acqExpenses = new Decimal(row.acquisitionExpenses || '0');
      const acqCost = new Decimal(row.acquisitionCost || row.costBasis || '0');
      const transExpenses = new Decimal(row.transferExpenses || '0');
      const fee = new Decimal(row.applicableFees || '0');
      const deductibleExp = new Decimal(row.deductibleExpenses || row.transferExpenses || '0');
      const nonDedStt = new Decimal(row.nonDeductibleStt || '0');
      const gain = new Decimal(row.realizedGain || '0');
      const isLTCG = row.classification === 'LONG_TERM';
      const dispDate = new Date(row.disposalDate);
      const dispMonth = dispDate.getMonth(); // 0-indexed: 0=Jan, 3=Apr, 6=Jul, 9=Oct

      totalProceeds = totalProceeds.plus(proceeds);
      totalCostBasis = totalCostBasis.plus(cost);
      totalAcquisitionExpenses = totalAcquisitionExpenses.plus(acqExpenses);
      totalAcquisitionCost = totalAcquisitionCost.plus(acqCost);
      totalTransferExpenses = totalTransferExpenses.plus(transExpenses);
      totalFees = totalFees.plus(fee);
      totalDeductibleExpenses = totalDeductibleExpenses.plus(deductibleExp);
      totalNonDeductibleStt = totalNonDeductibleStt.plus(nonDedStt);
      totalGain = totalGain.plus(gain);
      if (gain.lt(0)) {
        capitalLosses = capitalLosses.plus(gain.abs());
      }

      if (isLTCG) {
        ltcgGross = ltcgGross.plus(gain);
        if (
          row.taxAssetType === 'EQUITY_LISTED' ||
          row.taxAssetType === 'EQUITY_ETF' ||
          row.taxAssetType === 'EQUITY_MUTUAL_FUND'
        ) {
          if ((row.applicableTaxRate || '').includes('112A')) {
            equityLtcgGross = equityLtcgGross.plus(gain);
            ltcgSec112AGains = ltcgSec112AGains.plus(gain);
          } else {
            otherLtcgGross = otherLtcgGross.plus(gain);
            ltcgSec112Gains = ltcgSec112Gains.plus(gain);
          }
        } else {
          otherLtcgGross = otherLtcgGross.plus(gain);
          ltcgSec112Gains = ltcgSec112Gains.plus(gain);
        }
      } else {
        stcgGross = stcgGross.plus(gain);
        if (row.taxAssetType === 'DEBT_MUTUAL_FUND' || (row.applicableTaxRate || '').includes('50AA')) {
          stcgSec50AAGains = stcgSec50AAGains.plus(gain);
        } else if ((row.applicableTaxRate || '').includes('111A')) {
          stcgSec111AGains = stcgSec111AGains.plus(gain);
        } else {
          stcgOtherSlabGains = stcgOtherSlabGains.plus(gain);
        }
      }

      // Quarter calculation (April-March financial year)
      let qKey: 'q1' | 'q2' | 'q3' | 'q4' = 'q1';
      if (dispMonth >= 3 && dispMonth <= 5) qKey = 'q1';
      else if (dispMonth >= 6 && dispMonth <= 8) qKey = 'q2';
      else if (dispMonth >= 9 && dispMonth <= 11) qKey = 'q3';
      else qKey = 'q4';

      if (isLTCG) {
        quarters[qKey].ltcg = quarters[qKey].ltcg.plus(gain);
      } else {
        quarters[qKey].stcg = quarters[qKey].stcg.plus(gain);
      }

      // Breakdown by asset class & type
      const groupKey = `${row.assetClass}:${row.taxAssetType}`;
      if (!assetClassMap.has(groupKey)) {
        assetClassMap.set(groupKey, {
          assetClass: row.assetClass,
          taxAssetType: row.taxAssetType,
          stcg: new Decimal(0),
          ltcg: new Decimal(0),
          totalGain: new Decimal(0),
          lotsCount: 0,
        });
      }
      const acGroup = assetClassMap.get(groupKey)!;
      acGroup.lotsCount += 1;
      acGroup.totalGain = acGroup.totalGain.plus(gain);
      if (isLTCG) {
        acGroup.ltcg = acGroup.ltcg.plus(gain);
      } else {
        acGroup.stcg = acGroup.stcg.plus(gain);
      }
    }

    // Exemption rules for Section 112A (Equity LTCG)
    // ₹1.25 Lakhs from FY 2024-25 onwards, ₹1.00 Lakh for prior years
    const maxExemption = getLtcgExemptionLimit(targetFY);
    const positiveEquityLtcg = Decimal.max(0, equityLtcgGross);
    const equityExemptionApplied = Decimal.min(positiveEquityLtcg, maxExemption);
    const equityLtcgTaxable = Decimal.max(0, equityLtcgGross.minus(equityExemptionApplied));
    const totalTaxableLtcg = equityLtcgTaxable.plus(Decimal.max(0, otherLtcgGross));

    // Indicative tax liability computation for backward compatibility
    const stcgEstimatedTax = Decimal.max(0, stcgSec111AGains).times(0.20);
    const ltcgEstimatedTax = totalTaxableLtcg.times(0.125);
    const totalEstTax = stcgEstimatedTax.plus(ltcgEstimatedTax);

    // Query Dividend Income under Section 56(2)(i)
    let totalDividends = new Decimal(0);
    let dividendCount = 0;
    try {
      const match = targetFY.match(/FY\s*(\d{4})-(\d{2})/);
      if (match) {
        const startYear = parseInt(match[1], 10);
        const fyStart = new Date(`${startYear}-04-01T00:00:00.000Z`);
        const fyEnd = new Date(`${startYear + 1}-03-31T23:59:59.999Z`);
        const divRes = await client.query(
          `SELECT COALESCE(SUM(amount), 0)::text as "total", COUNT(*)::int as "cnt"
           FROM investment_transactions
           WHERE user_id = $1
             AND transaction_type = 'DIVIDEND'
             AND transaction_date >= $2
             AND transaction_date <= $3`,
          [userId, fyStart, fyEnd]
        );
        if (divRes.rows.length > 0) {
          totalDividends = new Decimal(divRes.rows[0].total || '0');
          dividendCount = divRes.rows[0].cnt || 0;
        }
      }
    } catch {
      // ignore dividend query errors if table schema differs
    }

    const unresolvedTotalCount = unresolvedAcquisitionsCount + unresolvedClassificationsCount;
    const resolvedLotsCount = res.rows.length - unresolvedTotalCount;

    return {
      financialYear: targetFY,
      totalProceeds: totalProceeds.toFixed(2),
      totalCostBasis: totalCostBasis.toFixed(2),
      totalAcquisitionExpenses: totalAcquisitionExpenses.toFixed(2),
      totalAcquisitionCost: totalAcquisitionCost.toFixed(2),
      totalTransferExpenses: totalTransferExpenses.toFixed(2),
      totalApplicableFees: totalFees.toFixed(2),
      totalDeductibleExpenses: totalDeductibleExpenses.toFixed(2),
      totalNonDeductibleStt: totalNonDeductibleStt.toFixed(2),
      totalRealizedGain: totalGain.toFixed(2),
      stcgGross: stcgGross.toFixed(2),
      ltcgGross: ltcgGross.toFixed(2),
      equityLtcgGross: equityLtcgGross.toFixed(2),
      equityLtcgExemptionLimit: maxExemption.toFixed(2),
      equityLtcgExemptionApplied: equityExemptionApplied.toFixed(2),
      equityLtcgTaxable: equityLtcgTaxable.toFixed(2),
      otherLtcgGross: otherLtcgGross.toFixed(2),
      totalTaxableLtcg: totalTaxableLtcg.toFixed(2),
      capitalGainsSchedule: {
        stcgSec111A: {
          gains: stcgSec111AGains.toFixed(2),
          applicableRate: '20% (Section 111A)',
          statutorySection: 'Section 111A, Income Tax Act, 1961',
          description: 'Short-term capital gains on listed equity shares, equity-oriented mutual funds, and equity ETFs with STT paid.',
        },
        stcgSec50AA: {
          gains: stcgSec50AAGains.toFixed(2),
          applicableRate: 'Investor Slab Rates',
          statutorySection: 'Section 50AA, Income Tax Act, 1961',
          description: 'Deemed short-term capital gains on specified debt mutual funds (>65% in debt) acquired on or after April 1, 2023.',
        },
        stcgOtherSlab: {
          gains: stcgOtherSlabGains.toFixed(2),
          applicableRate: 'Investor Slab Rates',
          statutorySection: 'Section 2(42A) & general rates',
          description: 'Other short-term capital assets taxed at applicable income tax slab rates.',
        },
        ltcgSec112A: {
          grossGains: equityLtcgGross.toFixed(2),
          exemptionLimit: maxExemption.toFixed(2),
          exemptionApplied: equityExemptionApplied.toFixed(2),
          taxableGains: equityLtcgTaxable.toFixed(2),
          applicableRate: '12.5% exceeding ₹1,25,000 exemption limit',
          statutorySection: 'Section 112A, Income Tax Act, 1961',
          description: 'Long-term capital gains on equity shares, equity funds, and equity ETFs with STT paid, exceeding statutory exemption limit.',
        },
        ltcgSec112: {
          grossGains: otherLtcgGross.toFixed(2),
          taxableGains: Decimal.max(0, otherLtcgGross).toFixed(2),
          applicableRate: '12.5% without indexation',
          statutorySection: 'Section 112, Income Tax Act, 1961',
          description: 'Long-term capital gains on Gold/Silver ETFs, unlisted shares, and other non-equity assets without indexation benefit.',
        },
        expenseSummary: {
          allowableAcquisitionExpensesSec48: totalAcquisitionExpenses.toFixed(2),
          allowableTransferExpensesSec48: totalTransferExpenses.toFixed(2),
          allowableDeductionsSec48: totalDeductibleExpenses.toFixed(2),
          nonDeductibleSttChapterVII: totalNonDeductibleStt.toFixed(2),
          notes: 'Allowable acquisition and transfer expenses deducted under Section 48. Securities Transaction Tax (STT) is strictly non-deductible per the Proviso to Section 48.',
        },
      },
      dividendIncome: {
        totalDividends: totalDividends.toFixed(2),
        count: dividendCount,
        statutorySection: 'Section 56(2)(i), Income Tax Act, 1961',
        taxTreatment: 'Taxable as Income from Other Sources at applicable investor slab rates. Excluded from capital gains.',
      },
      unresolvedAcquisitions: {
        count: unresolvedAcquisitionsCount,
        unallocatedQuantity: unresolvedQty.toFixed(8),
        unallocatedProceeds: unresolvedProceeds.toFixed(2),
        status: unresolvedAcquisitionsCount > 0 ? 'ACTION_REQUIRED' : 'CLEAN',
        auditNote: unresolvedAcquisitionsCount > 0
          ? `${unresolvedAcquisitionsCount} lot(s) sold without prior acquisition records. Cost basis cannot be determined under Section 48. These proceeds are held in suspense and excluded from taxable capital gains.`
          : 'All disposal lots successfully matched with historical acquisition records under FIFO.',
      },
      unresolvedTaxClassifications: {
        count: unresolvedClassificationsCount,
        status: unresolvedClassificationsCount > 0 ? 'ACTION_REQUIRED' : 'CLEAN',
        auditNote: unresolvedClassificationsCount > 0
          ? `${unresolvedClassificationsCount} lot(s) require additional tax classification metadata (e.g. debt fund equity allocation % under Section 50AA). Excluded from taxable capital gains.`
          : 'All tax lots successfully classified under statutory rules.',
      },
      taxRelevantGainsSummary: {
        stcg20PercentBase: stcgSec111AGains.toFixed(2),
        stcgSlabRateBase: stcgSec50AAGains.plus(stcgOtherSlabGains).toFixed(2),
        ltcg12_5PercentBase: totalTaxableLtcg.toFixed(2),
        exemptEquityLtcg: equityExemptionApplied.toFixed(2),
        totalTaxRelevantGains: stcgSec111AGains.plus(stcgSec50AAGains).plus(stcgOtherSlabGains).plus(totalTaxableLtcg).toFixed(2),
        inclusionsExclusionsNote:
          'Includes realized capital gains and allowable Section 48 expenses. Excludes surcharges (10%-25%), 4% Health & Education cess, individual slab tax computations, deductions under Chapter VI-A, and unrealized portfolio gains.',
      },
      capitalGainsSummary: {
        section111AGains: stcgSec111AGains.toFixed(2),
        section112AGains: equityLtcgTaxable.toFixed(2),
        section112Gains: ltcgSec112Gains.toFixed(2),
        section50AAGains: stcgSec50AAGains.toFixed(2),
        otherSTCG: stcgOtherSlabGains.toFixed(2),
        otherLTCG: otherLtcgGross.toFixed(2),
        capitalLosses: capitalLosses.toFixed(2),
        dividendIncome: totalDividends.toFixed(2),
        unresolvedAmount: unresolvedProceeds.toFixed(2),
        stcgGross: stcgGross.toFixed(2),
        ltcgGross: ltcgGross.toFixed(2),
        totalGains: totalGain.toFixed(2),
        totalTaxableLtcg: totalTaxableLtcg.toFixed(2),
        exemptEquityLtcg: equityExemptionApplied.toFixed(2),
        totalTaxRelevantGains: stcgSec111AGains.plus(stcgSec50AAGains).plus(stcgOtherSlabGains).plus(totalTaxableLtcg).toFixed(2),
      },
      statutoryRateBenchmark: {
        stcgBenchmark: stcgEstimatedTax.toFixed(2),
        ltcgBenchmark: ltcgEstimatedTax.toFixed(2),
        totalBenchmark: totalEstTax.toFixed(2),
        disclaimer:
          'NOT FINAL TAX LIABILITY — Indicative statutory rate benchmark only. Does not compute individual slab taxes, surcharges, 4% Health & Education cess, Section 87A rebate, Chapter VI-A deductions, or loss carry-forward.',
      },
      quarterlyBreakdown: {
        q1_apr_jun: {
          stcg: quarters.q1.stcg.toFixed(2),
          ltcg: quarters.q1.ltcg.toFixed(2),
          total: quarters.q1.stcg.plus(quarters.q1.ltcg).toFixed(2),
        },
        q2_jul_sep: {
          stcg: quarters.q2.stcg.toFixed(2),
          ltcg: quarters.q2.ltcg.toFixed(2),
          total: quarters.q2.stcg.plus(quarters.q2.ltcg).toFixed(2),
        },
        q3_oct_dec: {
          stcg: quarters.q3.stcg.toFixed(2),
          ltcg: quarters.q3.ltcg.toFixed(2),
          total: quarters.q3.stcg.plus(quarters.q3.ltcg).toFixed(2),
        },
        q4_jan_mar: {
          stcg: quarters.q4.stcg.toFixed(2),
          ltcg: quarters.q4.ltcg.toFixed(2),
          total: quarters.q4.stcg.plus(quarters.q4.ltcg).toFixed(2),
        },
      },
      assetClassBreakdown: Array.from(assetClassMap.values()).map((ac) => ({
        assetClass: ac.assetClass,
        taxAssetType: ac.taxAssetType,
        stcg: ac.stcg.toFixed(2),
        ltcg: ac.ltcg.toFixed(2),
        totalGain: ac.totalGain.toFixed(2),
        lotsCount: ac.lotsCount,
      })),
      lotsCount: res.rows.length,
      resolvedLotsCount,
      unresolvedLotsCount: unresolvedTotalCount,
      disclaimer: MANDATORY_TAX_DISCLAIMER,
    };
  }

  /**
   * Replay user tax realizations and return fresh summary
   */
  static async recalculateAndGetSummary(userId: string, financialYear?: string) {
    await TaxEngineService.replayUserTaxRealizations(userId);
    return await this.getTaxSummary(userId, financialYear);
  }
}
